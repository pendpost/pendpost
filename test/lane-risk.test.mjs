#!/usr/bin/env node
// test/lane-risk.test.mjs - P11 (owner decision 19.11.2026): when a lane's most recent publish
// failed, its upcoming posts are marked at risk, with the reason and the failed post, in the
// read model (planner, post detail, plan_get) and in pendpost_health (Needs you). The mark
// clears on the lane's next success. Proves:
//   1. failingLanes: newest record per platform wins; a failure marks, a newer success clears;
//      terminal and non-terminal failures both count; cloud failures count (meta = ig + fb),
//      a cloud failure for a future post is an echo and does not; a posted post without
//      publishedVia is a success, a hand-posted one (publishedVia) says nothing; a tie favours
//      success; non-publish actions are ignored;
//   2. atRiskFor: only upcoming posts (not posted, not rejected, not parked, slot ahead) on a
//      failing lane, never the failed post itself;
//   3. loadPlanStore marks post.atRisk end to end from real plan files and clears it on a
//      newer success; pendpost_health carries ONE blocker.laneAtRisk row per lane with the
//      count and the failed post.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
let failures = 0;
function ok(cond, msg) {
  if (cond) { pass += 1; console.log(`  ok - ${msg}`); } else { failures += 1; console.error(`  FAIL - ${msg}`); }
}

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-lane-risk-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });

const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

try {
  const { failingLanes, atRiskFor, isUpcoming } = await import('../lib/lane-risk.mjs');
  const now = Date.parse('2026-11-19T12:00:00Z');
  const att = (platform, ok2, hoursAgo, extra = {}) => ({ ts: iso(now - hoursAgo * H), platform, action: 'publish', ok: ok2, errorCode: ok2 ? null : 'engine_failure', errorMessage: ok2 ? null : `${platform} upload failed`, ...extra });

  // ===== (1) failingLanes =====
  let lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', true, 5), att('x', false, 2)] },
    { id: 'b', platforms: ['linkedin'], attempts: [att('linkedin', false, 5), att('linkedin', true, 1)] },
  ] }] });
  ok(lanes.x && lanes.x.postId === 'a' && lanes.x.campaign === 'c' && /upload failed/.test(lanes.x.message), 'a failure newer than the last success marks the lane, naming the failed post and reason');
  ok(!lanes.linkedin, 'a success newer than the failure clears the lane');

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 3)] },
    { id: 'b', platforms: ['x'], attempts: [att('x', true, 1)] },
  ] }] });
  ok(!lanes.x, 'a success on ANOTHER post of the lane clears the mark (the lane works again)');

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 1, { errorCode: 'needs_scope' })], publishHold: { lane: 'x' } },
  ] }] });
  ok(lanes.x && lanes.x.code === 'needs_scope', 'a terminal failure (held) counts too');

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 1, { action: 'post-comment' })] },
  ] }] });
  ok(!lanes.x, 'a non-publish action (a first comment) is not a publish');

  // ===== (1b) fail-risk: every action name the engines really record =====
  // Read from the source, so an engine that starts recording a new name fails here instead of
  // silently leaving its lane unmarked (Instagram and Facebook were invisible that way).
  const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const recorded = new Map(); // action -> files
  const literals = (src) => [...src.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  for (const f of fs.readdirSync(path.join(REPO, 'scripts')).filter((n) => n.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join(REPO, 'scripts', f), 'utf8');
    for (const m of src.matchAll(/(?:appendAttempt|recordAttempt)\(post, \{([^\n]*)/g)) {
      const named = m[1].match(/\baction: ([^,]+),/);
      // `action,` shorthand: the nearest `const action = ...` above it.
      const expr = named ? named[1].replace(/^.*\?/, '') : (src.slice(0, m.index).match(/const action = [^\n]*\?([^\n]*)/g) || []).pop()?.replace(/^.*\?/, '') || '';
      for (const a of literals(expr)) recorded.set(a, (recorded.get(a) || new Set()).add(f));
    }
  }
  const NOT_A_PUBLISH = new Set(['post-comment', 'resolve', 'edit', 'set-thumbnail', 'set-caption']);
  const publishNames = [...recorded.keys()].filter((a) => !NOT_A_PUBLISH.has(a)).sort();
  for (const a of ['publish-carousel', 'publish-image', 'publish-photo', 'publish-reel', 'publish-story']) {
    ok(recorded.get(a)?.has('meta-social.mjs'), `the Meta engine records '${a}' in attempts`);
  }
  ok(!recorded.has('fbreel'), "'fbreel' is a command name, never a recorded attempt");
  for (const action of publishNames) {
    const L = failingLanes({ now, plans: [{ id: 'c', posts: [{ id: 'a', platforms: ['instagram'], attempts: [att('instagram', true, 5), att('instagram', false, 2, { action })] }] }] });
    ok(L.instagram?.postId === 'a', `a failed '${action}' marks its lane`);
    const C = failingLanes({ now, plans: [{ id: 'c', posts: [{ id: 'a', platforms: ['instagram'], attempts: [att('instagram', false, 5), att('instagram', true, 2, { action })] }] }] });
    ok(!C.instagram, `a later successful '${action}' clears it`);
  }
  for (const action of NOT_A_PUBLISH) {
    ok(!failingLanes({ now, plans: [{ id: 'c', posts: [{ id: 'a', platforms: ['x'], attempts: [att('x', false, 1, { action })] }] }] }).x, `'${action}' is not a publish`);
  }
  // pendpost's own holds say nothing about the platform.
  for (const errorCode of ['late_held', 'mock_publish', 'story_cut_failed']) {
    lanes = failingLanes({ now, plans: [{ id: 'c', posts: [{ id: 'a', platforms: ['facebook'], attempts: [att('facebook', true, 5), att('facebook', false, 1, { errorCode })] }] }] });
    ok(!lanes.facebook, `a post pendpost held itself (${errorCode}) does not put the lane at risk`);
  }

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 2)] },
    { id: 'b', platforms: ['x'], status: 'posted', postedAt: iso(now - 1 * H) },
  ] }] });
  ok(!lanes.x, 'a newer posted post (cloud success, no attempt row) clears the lane');
  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 2)] },
    { id: 'b', platforms: ['x'], status: 'posted', postedAt: iso(now - 1 * H), publishedVia: 'manual' },
  ] }] });
  ok(lanes.x, 'a post the owner posted by hand (publishedVia) says nothing about the lane');

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'a', platforms: ['x'], attempts: [att('x', false, 1), att('x', true, 1)] },
  ] }] });
  ok(!lanes.x, 'on a tie a success wins (never an alarm on an ambiguous order)');

  lanes = failingLanes({ now, plans: [{ id: 'c', posts: [
    { id: 'm', platforms: ['instagram', 'facebook', 'x'], scheduledAt: iso(now - 2 * H) },
    { id: 'f', platforms: ['linkedin'], scheduledAt: iso(now + 5 * H) },
  ] }], cloudFailures: {
    'c:m': { lane: 'meta', at: iso(now - 1 * H), message: 'cloud fire failed', errorCode: 'x' },
    'c:f': { lane: 'linkedin', at: iso(now - 1 * H), message: 'stale echo' },
  } });
  ok(lanes.instagram && lanes.facebook && !lanes.x, 'a cloud meta failure marks instagram and facebook (the post\'s own meta platforms), not x');
  ok(!lanes.linkedin, 'a cloud failure for a post scheduled in the future is an echo, not a failure');

  // ===== (2) atRiskFor =====
  const L2 = { x: { campaign: 'c', postId: 'a', at: iso(now - H), code: 'engine_failure', message: 'x upload failed' } };
  const up = (extra) => ({ id: 'u', platforms: ['x', 'linkedin'], scheduledAt: iso(now + 3 * H), approval: 'approved', ...extra });
  const r = atRiskFor(up(), 'c', L2, now);
  ok(Array.isArray(r) && r.length === 1 && r[0].platform === 'x' && r[0].postId === 'a', 'an upcoming post on the failing lane is at risk, per platform, with the failed post');
  ok(atRiskFor(up({ approval: 'draft' }), 'c', L2, now), 'an unapproved upcoming post is at risk too (it will hit the same lane)');
  ok(atRiskFor(up({ status: 'posted' }), 'c', L2, now) === null, 'a posted post is not at risk');
  ok(atRiskFor(up({ approval: 'rejected' }), 'c', L2, now) === null, 'a rejected post is not at risk');
  ok(atRiskFor(up({ executionMode: 'parked' }), 'c', L2, now) === null, 'a parked post is not at risk');
  ok(atRiskFor(up({ scheduledAt: iso(now - H) }), 'c', L2, now) === null && !isUpcoming(up({ scheduledAt: iso(now - H) }), now), 'a post whose slot passed is not "upcoming"');
  ok(atRiskFor(up({ id: 'a' }), 'c', L2, now) === null, 'the failed post itself is never "at risk"');
  ok(atRiskFor(up({ platforms: ['linkedin'] }), 'c', L2, now) === null, 'a post on a healthy lane is not at risk');

  // ===== (2b) cleanFailureReason: a clean one-line reason for the blocker params =====
  const { cleanFailureReason } = await import('../lib/lane-risk.mjs');
  const YT = 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload.","errors":[{"message":"The user has exceeded the number of videos they may upload.","domain":"youtube.video","reason":"uploadLimitExceeded"}]}}';
  const LIMIT = 'The user has exceeded the number of videos they may upload.';
  ok(cleanFailureReason(YT) === LIMIT, 'a full JSON error body reads as its error.message');
  ok(cleanFailureReason(YT.slice(0, 160)) === LIMIT, 'a body cut mid-JSON (the engines slice at 300) still yields the first "message"');
  ok(cleanFailureReason('Meta POST /x: HTTP 400 {"error":{"message":"Invalid \\"media\\" id","type":"OAuthException"}}') === 'Invalid "media" id', 'JSON string escapes are decoded');
  ok(cleanFailureReason('X media upload failed (HTTP 400)') === 'X media upload failed (HTTP 400)', 'a plain message is kept as is');
  ok(cleanFailureReason('line one\n   line two') === 'line one line two', 'whitespace and newlines collapse to one line');
  ok(cleanFailureReason('weird {not json at all') === 'weird {not json at all', 'a brace with no message field keeps the raw line');
  ok(cleanFailureReason(null) === null && cleanFailureReason('') === null, 'nothing in, null out');

  // ===== (3) end to end =====
  const { initMultiClient } = await import('../lib/multi-client.mjs');
  const { createClient, setActiveClient } = await import('../lib/clients.mjs');
  const w = await import('../lib/writes.mjs');
  const { loadPlanStore, loadManifest } = await import('../lib/plans.mjs');
  const { activeRoot } = await import('../lib/context.mjs');
  const { mutatePlan } = await import('../lib/planWrite.mjs');
  initMultiClient();
  createClient({ id: 'acme', displayName: 'Acme Co', actor: 'owner' });
  setActiveClient({ id: 'acme', actor: 'owner' });
  await w.createCampaign({ id: 'c1', note: 'c1', timezone: 'UTC', actor: 'owner' });
  const base = Date.now();
  const mk = (id, h, platforms) => w.createPost({ campaign: 'c1', post: { id, type: 'text', platforms, caption: 'a plain and tidy caption', scheduledAt: iso(base + h * H) }, actor: 'agent:claude' });
  await mk('failed', -2, ['x']);
  await mk('next1', 3, ['x']);
  await mk('next2', 27, ['x', 'linkedin']);
  await mk('li', 5, ['linkedin']);
  const planAbs = path.resolve(activeRoot(), loadManifest().plans.find((p) => p.id === 'c1').path);
  await mutatePlan(planAbs, (plan) => {
    const p = plan.posts.find((x) => x.id === 'failed');
    p.attempts = [{ ts: iso(base - H), platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: 'X media upload failed (HTTP 400)' }];
    return p;
  });
  const post = (id) => loadPlanStore().campaigns.find((c) => c.id === 'c1').posts.find((p) => p.id === id);
  ok(post('next1').atRisk?.[0]?.platform === 'x' && post('next1').atRisk[0].postId === 'failed', 'loadPlanStore marks the next x post at risk, naming the failed post');
  ok(post('next2').atRisk?.length === 1 && post('next2').atRisk[0].platform === 'x', 'a cross-post is at risk on x only');
  ok(post('li').atRisk === null, 'the linkedin-only post is not at risk');
  ok(post('failed').atRisk === null, 'the failed post is not marked at risk');

  const health = await w.pendpostHealth();
  const rows = (health.blockerCodes || []).filter((b) => b.code === 'blocker.laneAtRisk');
  ok(rows.length === 1 && rows[0].params.platform === 'x' && rows[0].params.count === 2 && rows[0].params.postId === 'failed' && /HTTP 400/.test(rows[0].params.reason),
    `pendpost_health carries ONE at-risk row for x with count 2 and the failed post (got ${JSON.stringify(rows)})`);
  ok((health.blockers || []).some((b) => /^at risk: the last x publish failed/.test(b)), 'the English blocker line names the lane for agents');
  ok(!(health.blockers || []).some((b) => /—/.test(b)), 'no em dash in the blocker line');

  // The next success on x clears it.
  await mutatePlan(planAbs, (plan) => {
    const p = plan.posts.find((x) => x.id === 'failed');
    p.attempts.push({ ts: iso(Date.now()), platform: 'x', action: 'publish', ok: true, errorCode: null, errorMessage: null });
    return p;
  });
  ok(post('next1').atRisk === null && post('next2').atRisk === null, 'a newer success on x clears every at-risk mark');
  const health2 = await w.pendpostHealth();
  ok(!(health2.blockerCodes || []).some((b) => b.code === 'blocker.laneAtRisk'), 'and the Needs you row is gone');

  console.log(`\n[lane-risk] ${pass} passed, ${failures} failed`);
  if (failures) process.exit(1);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
