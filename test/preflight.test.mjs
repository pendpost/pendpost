#!/usr/bin/env node
// test/preflight.test.mjs - P10 (owner decision 19.11.2026): a pre-flight check a set time
// before each slot (posting.preflightLeadMinutes, default 120). X media uploads had been broken
// since August and nothing said so until a launch post failed. Proves:
//   1. mediaProblems: the documented hard limits per platform (type, size, pixels, aspect,
//      duration, count, a whole-message cap), X's base-tier video cap vs Premium, and that a
//      file inside every limit raises nothing;
//   2. inWindow: approved, unposted, scheduled, due within the lead window, not yet due;
//   3. checkPost with injected seams: a failed read-only token probe, a missing file, a
//      platform-validate problem, a not-connected lane not asked twice, one probe per Meta pair;
//   4. preflightSweep end to end: only posts in the window are checked, problems land in
//      state.preflight, pendpost_health carries ONE blocker.preflight row per post, the run is
//      throttled to 10 minutes, a passing re-check clears it, 0 turns it off, and nothing is
//      ever published or written to a plan.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
let failures = 0;
function ok(cond, msg) {
  if (cond) { pass += 1; console.log(`  ok - ${msg}`); } else { failures += 1; console.error(`  FAIL - ${msg}`); }
}

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-preflight-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });

const MB = 1_000_000;
const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

try {
  const P = await import('../lib/preflight.mjs');
  const f = (file, kind, bytes, extra = {}) => ({ file, ext: path.extname(file).slice(1), kind, bytes, width: null, height: null, durationSec: null, ...extra });
  const codes = (rows) => rows.map((r) => r.code);

  // ===== (1) mediaProblems =====
  ok(P.mediaProblems('x', [f('a.jpg', 'image', 4 * MB)]).length === 0, 'X: a 4 MB JPEG is inside every limit');
  ok(codes(P.mediaProblems('x', [f('a.jpg', 'image', 6 * MB)])).includes('preflight.fileTooBig'), 'X: a 6 MB image is over the 5 MB cap');
  ok(P.mediaProblems('x', [f('a.gif', 'gif', 10 * MB)]).length === 0, 'X: a 10 MB GIF is fine (15 MB cap)');
  ok(codes(P.mediaProblems('x', [1, 2, 3, 4, 5].map((i) => f(`${i}.jpg`, 'image', MB)))).includes('preflight.tooManyItems'), 'X: five images is over the four-per-post cap');
  const long = [f('v.mp4', 'video', 50 * MB, { durationSec: 25 * 60 })];
  ok(codes(P.mediaProblems('x', long)).includes('preflight.tooLong'), 'X base tier: a 25-minute video is over the 20-minute cap');
  ok(!codes(P.mediaProblems('x', long, {}, { xBaseTier: false })).includes('preflight.tooLong'), 'X Premium: a 25-minute video is fine');
  ok(codes(P.mediaProblems('instagram', [f('a.png', 'image', MB, { width: 1080, height: 1350 })])).includes('preflight.fileType'), 'Instagram: a PNG feed image is refused (JPEG only)');
  ok(codes(P.mediaProblems('instagram', [f('a.jpg', 'image', MB, { width: 1080, height: 1920 })])).includes('preflight.aspect'), 'Instagram: a 9:16 feed image is outside 4:5 to 1.91:1');
  ok(P.mediaProblems('instagram', [f('a.jpg', 'image', MB, { width: 1080, height: 1350 })]).length === 0, 'Instagram: a 4:5 JPEG is fine');
  ok(codes(P.mediaProblems('instagram', [f('s.mp4', 'video', 50 * MB, { durationSec: 90 })], { type: 'story' })).includes('preflight.tooLong'), 'Instagram story: a 90 s video is over 60 s');
  ok(P.mediaProblems('instagram', [f('r.mp4', 'video', 50 * MB, { durationSec: 90 })], { type: 'reel' }).length === 0, 'Instagram reel: 90 s is fine');
  ok(codes(P.mediaProblems('facebook', [f('r.mp4', 'video', 50 * MB, { durationSec: 120, width: 1080, height: 1920 })], { type: 'reel' })).includes('preflight.tooLong'), 'Facebook reel: 120 s is over 90 s');
  ok(codes(P.mediaProblems('linkedin', [f('v.mp4', 'video', 5 * MB, { durationSec: 2 })])).includes('preflight.tooShort'), 'LinkedIn: a 2 s video is under 3 s');
  ok(codes(P.mediaProblems('telegram', [f('v.mp4', 'video', 60 * MB)])).includes('preflight.fileTooBig'), 'Telegram: a 60 MB video is over the 50 MB upload cap');
  ok(P.mediaProblems('bluesky', [f('a.jpg', 'image', 2_500_000)]).length === 0, 'Bluesky: a picture over 2 MB is made smaller on the way (lib/fit-picture.mjs)');
  ok(codes(P.mediaProblems('discord', [f('a.mp4', 'video', 15 * 1_048_576), f('b.mp4', 'video', 15 * 1_048_576)])).includes('preflight.totalTooBig'), 'Discord: two 15 MiB files break the 25 MiB per-message cap');
  ok(codes(P.mediaProblems('gbp', [f('a.jpg', 'image', 50 * 1024, { width: 200, height: 400 })])).includes('preflight.tooSmallImage'), 'Google Business Profile: a 200 px short edge is under 250');
  ok(P.mediaProblems('youtube', [f('v.mp4', 'video', 500 * MB, { durationSec: 600 })]).length === 0, 'a platform with no hard limit we enforce raises nothing');
  ok(P.mediaProblems('x', [f('a.jpg', 'image', 6 * MB)]).every((r) => !/—/.test(r.text) && r.params.platform === 'X'), 'rows carry the platform name and no em dash');

  // ===== (2) inWindow =====
  const now = Date.parse('2026-11-19T12:00:00Z');
  const lead = 120 * 60_000;
  const wp = (extra) => ({ approval: 'approved', status: 'planned', executionMode: 'fully-scheduled', scheduledAt: iso(now + H), ...extra });
  ok(P.inWindow(wp(), now, lead), 'an approved post due in 1 h is in the 2 h window');
  ok(!P.inWindow(wp({ scheduledAt: iso(now + 3 * H) }), now, lead), 'a post due in 3 h is not yet');
  ok(!P.inWindow(wp({ scheduledAt: iso(now - 60_000) }), now, lead), 'a due post is the scheduler\'s, not the pre-flight\'s');
  ok(!P.inWindow(wp({ approval: 'draft' }), now, lead), 'an unapproved post is not checked (it will not fire)');
  ok(!P.inWindow(wp({ editedSinceApproval: true }), now, lead), 'a post edited since approval is not checked (it will not fire)');
  ok(!P.inWindow(wp({ status: 'posted' }), now, lead), 'a posted post is not checked');
  ok(!P.inWindow(wp({ executionMode: 'parked' }), now, lead), 'a parked post is not checked');

  // ===== (3) checkPost =====
  const mediaFile = path.join(WS, 'clip.jpg');
  fs.writeFileSync(mediaFile, Buffer.alloc(6 * MB));
  const probeCalls = [];
  const deps = (over = {}) => ({
    lanePreflight: () => ({ problems: [], problemCodes: [], needsSetup: false }),
    ctx: { accounts: {} },
    probeLane: async (lane) => { probeCalls.push(lane); return { ok: true }; },
    probeFile: async () => ({ kind: 'image', width: 1080, height: 1350 }),
    idFields: { x: ['xPostId'], instagram: ['igMediaId'], facebook: ['fbPostId'] },
    ...over,
  });
  const post = { id: 'p', type: 'image', platforms: ['x'], ids: {}, media: { path: mediaFile, exists: true, file: 'clip.jpg' } };
  let rows = await P.checkPost(post, deps());
  ok(codes(rows).join() === 'preflight.fileTooBig', `a 6 MB image for X fails on size only (got ${codes(rows)})`);
  rows = await P.checkPost(post, deps({ probeLane: async () => ({ ok: false, detail: 'HTTP 401 token expired' }) }));
  ok(rows[0].code === 'preflight.tokenInvalid' && /401/.test(rows[0].text), 'a failed read-only token probe is the first problem, with its detail');
  rows = await P.checkPost({ ...post, media: { path: path.join(WS, 'gone.jpg'), exists: false, file: 'gone.jpg' } }, deps());
  ok(rows[0].code === 'preflight.mediaMissing' && rows[0].params.file === 'gone.jpg', 'a media file missing on disk is named');
  rows = await P.checkPost({ ...post, media: {} }, deps({ lanePreflight: () => ({ problems: ['caption too long'], problemCodes: [{ code: 'validate.xTooLong', params: { count: 300, max: 280 } }], needsSetup: false }) }));
  ok(rows.length === 1 && rows[0].code === 'validate.xTooLong' && rows[0].params.max === 280, 'a platform-validate problem rides with its code and params');
  rows = await P.checkPost({ ...post, media: {} }, deps({ lanePreflight: () => ({ problems: ['X is not connected'], problemCodes: [{ code: 'validate.notConnected' }], needsSetup: true }) }));
  ok(rows.length === 0, 'a lane that is simply not connected is not asked twice (it is already its own Connect cause)');
  probeCalls.length = 0;
  await P.checkPost({ ...post, platforms: ['instagram', 'facebook'], media: {} }, deps());
  ok(probeCalls.join() === 'meta', 'Instagram + Facebook share ONE Meta token probe');
  probeCalls.length = 0;
  await P.checkPost({ ...post, platforms: ['x', 'instagram'], ids: { xPostId: '123' }, media: {} }, deps());
  ok(probeCalls.join() === 'meta', 'a lane already published (its id minted) is not checked again');

  // ===== (3b) fail-link: the public image link is opened before the slot, not only at it =====
  const small = path.join(WS, 'small.jpg');
  fs.writeFileSync(small, Buffer.alloc(200_000));
  const igPost = { id: 'p', type: 'image', platforms: ['instagram'], ids: {}, media: { path: small, exists: true, file: 'small.jpg' } };
  const link = (over = {}) => ({ url: 'https://cdn.example.com/a.jpg', diagnosis: null, notOnlineYet: false, ...over });
  const DEAD = 'the public media URL https://cdn.example.com/a.jpg returned 404 text/html (not an image/video) - re-mirror the render or set imageUrl';
  rows = await P.checkPost(igPost, deps({ probeLinks: async () => [link()] }));
  ok(rows.length === 0, 'an image link that loads raises nothing');
  rows = await P.checkPost(igPost, deps({ probeLinks: async () => [link(), link({ diagnosis: DEAD })] }));
  ok(codes(rows).join() === 'preflight.mediaUrlDead' && rows[0].params.host === 'cdn.example.com' && rows[0].platform === 'instagram', `a dead link is named hours before the slot (got ${JSON.stringify(rows)})`);
  rows = await P.checkPost(igPost, deps({ probeLinks: async () => [link({ diagnosis: DEAD, notOnlineYet: true })] }));
  ok(codes(rows).join() === 'preflight.mediaNotOnline', 'an image on the own site that is not there yet says so, not "replace the image"');
  let asked = 0;
  await P.checkPost({ ...igPost, platforms: ['x', 'linkedin'] }, deps({ probeLinks: async () => { asked += 1; return []; } }));
  await P.checkPost({ ...igPost, ids: { igMediaId: '1' } }, deps({ probeLinks: async () => { asked += 1; return []; } }));
  ok(asked === 0, 'no link is opened for a network that takes the file, or for a lane already out');

  // ===== (4) the sweep end to end =====
  const { initMultiClient } = await import('../lib/multi-client.mjs');
  const { createClient, setActiveClient } = await import('../lib/clients.mjs');
  const w = await import('../lib/writes.mjs');
  const { loadState } = await import('../lib/state.mjs');
  const { loadManifest } = await import('../lib/plans.mjs');
  const { activeRoot } = await import('../lib/context.mjs');
  const { getConfig, setConfig } = await import('../lib/config.mjs');
  initMultiClient();
  createClient({ id: 'acme', displayName: 'Acme Co', actor: 'owner' });
  setActiveClient({ id: 'acme', actor: 'owner' });
  await w.createCampaign({ id: 'c1', note: 'c1', timezone: 'UTC', actor: 'owner' });
  ok(getConfig().posting.preflightLeadMinutes === 120, 'posting.preflightLeadMinutes defaults to 120');
  const base = Date.now();
  const mk = async (id, h) => {
    await w.createPost({ campaign: 'c1', post: { id, type: 'text', platforms: ['linkedin'], caption: 'a plain and tidy caption', scheduledAt: iso(base + h * H) }, actor: 'agent:claude' });
    const a = await w.approvePost({ campaign: 'c1', postId: id, actor: 'owner' });
    if (!a.ok) throw new Error(`approve ${id}: ${JSON.stringify(a)}`);
  };
  await mk('soon', 1);
  await mk('later', 5);
  const planPath = path.resolve(activeRoot(), loadManifest().plans.find((p) => p.id === 'c1').path);
  const planBefore = fs.readFileSync(planPath, 'utf8');
  let tokenOk = false;
  const sweepDeps = {
    lanePreflight: w.lanePreflight,
    preflightContext: w.preflightContext,
    idFields: (await import('../lib/plans.mjs')).PLATFORM_ID_FIELDS,
    probeFile: async () => null,
    probeLane: async () => (tokenOk ? { ok: true } : { ok: false, detail: 'token expired' }),
  };
  let r = await P.preflightSweep({ deps: sweepDeps });
  ok(r.ok && r.checked === 1 && r.flagged === 1, `only the post due within 2 h is checked, and it is flagged (got ${JSON.stringify(r)})`);
  const entry = loadState().preflight?.['c1:soon'];
  ok(entry && entry.problems[0].code === 'preflight.tokenInvalid' && entry.dueAt, 'state.preflight holds the post, its slot and the reason');
  ok(!loadState().preflight?.['c1:later'], 'the post due in 5 h is not checked yet');
  let health = await w.pendpostHealth();
  let pre = (health.blockerCodes || []).filter((b) => b.code === 'blocker.preflight');
  ok(pre.length === 1 && pre[0].params.postId === 'soon' && pre[0].params.problem.code === 'preflight.tokenInvalid' && pre[0].params.platform === 'linkedin',
    `pendpost_health carries ONE pre-flight row for the post with its first problem (got ${JSON.stringify(pre)})`);
  ok((health.blockers || []).some((b) => /^pre-flight: c1\/soon/.test(b)), 'the English blocker line names the post for agents');

  r = await P.preflightSweep({ deps: sweepDeps });
  ok(r.throttled === true, 'a second run within 10 minutes is throttled');
  tokenOk = true;
  r = await P.preflightSweep({ deps: sweepDeps, force: true });
  ok(r.flagged === 0 && !loadState().preflight?.['c1:soon'], 'a passing re-check clears the entry');
  health = await w.pendpostHealth();
  ok(!(health.blockerCodes || []).some((b) => b.code === 'blocker.preflight'), 'and the Needs you row is gone');

  // A stale entry for a post moved since the check never asks for nothing.
  tokenOk = false;
  await P.preflightSweep({ deps: sweepDeps, force: true });
  await w.reschedulePost({ campaign: 'c1', postId: 'soon', scheduledAt: iso(base + 30 * H), actor: 'owner' });
  health = await w.pendpostHealth();
  ok(!(health.blockerCodes || []).some((b) => b.code === 'blocker.preflight'), 'a post rescheduled since the check drops its row at once');

  ok(setConfig({ ifRev: getConfig().rev, actor: 'agent:claude', set: { posting: { preflightLeadMinutes: 0 } } }).ok === true, 'the lead time is a check, not autonomy: an agent may set it');
  r = await P.preflightSweep({ deps: sweepDeps, force: true });
  ok(r.enabled === false && !Object.keys(loadState().preflight || {}).length, '0 turns the check off and clears its rows');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { preflightLeadMinutes: 2000 } } }).ok !== true, 'an out-of-range lead time is refused');

  // fail-link end to end against a local server: nothing but a HEAD request.
  {
    const { createServer } = await import('node:http');
    let status = 200;
    const methods = [];
    const srv = createServer((req, res) => { methods.push(req.method); res.writeHead(status, { 'content-type': status === 200 ? 'image/jpeg' : 'text/html' }); res.end(); });
    await new Promise((r2) => { srv.listen(0, '127.0.0.1', r2); });
    const imageUrl = `http://127.0.0.1:${srv.address().port}/a.jpg`;
    process.env.PENDPOST_MODE = 'live';
    const { deadMediaUrlDiagnosis } = await import('../lib/public-media.mjs');
    ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { preflightLeadMinutes: 120 } } }).ok === true, 'the check is on again');
    fs.mkdirSync(path.join(activeRoot(), 'data', 'media'), { recursive: true });
    fs.copyFileSync(small, path.join(activeRoot(), 'data', 'media', 'small.jpg'));
    const c = await w.createPost({ campaign: 'c1', post: { id: 'ig', type: 'image', platforms: ['instagram'], caption: 'a plain and tidy caption', media: { path: 'data/media/small.jpg' }, imageUrl, scheduledAt: iso(Date.now() + 1.9 * H) }, actor: 'agent:claude' });
    if (!c.ok) throw new Error(JSON.stringify(c));
    const a = await w.approvePost({ campaign: 'c1', postId: 'ig', actor: 'owner', force: true });
    if (!a.ok) throw new Error(JSON.stringify(a));
    const linkDeps = { ...sweepDeps, lanePreflight: () => ({ problems: [], problemCodes: [], needsSetup: false }), probeLane: async () => ({ ok: true }), probeFile: async () => null,
      probeLinks: async (post) => Promise.all(w.postPublicMediaUrls(w.rawPostOf(post.campaign, post.id)).map(async (url) => ({ url, diagnosis: await deadMediaUrlDiagnosis(url), notOnlineYet: false }))) };
    methods.length = 0;
    await P.preflightSweep({ deps: linkDeps, force: true });
    ok(methods.length === 1 && methods[0] === 'HEAD' && !loadState().preflight?.['c1:ig'], `the link is opened once with HEAD and a live one stays quiet (${methods})`);
    status = 404;
    await P.preflightSweep({ deps: linkDeps, force: true });
    ok(loadState().preflight?.['c1:ig']?.problems?.[0]?.code === 'preflight.mediaUrlDead', 'a link that broke since the approval lands in Needs you before the slot');
    status = 503;
    await P.preflightSweep({ deps: linkDeps, force: true });
    ok(!loadState().preflight?.['c1:ig'], 'a busy host is no verdict on the link');
    status = 404;
    await P.preflightSweep({ force: true });
    ok(loadState().preflight?.['c1:ig']?.problems?.some((p) => p.code === 'preflight.mediaUrlDead'), 'the live seams open the same link');
    process.env.PENDPOST_MODE = 'mock';
    srv.close();
  }

  // Nothing was ever published or written to a plan by the check (the reschedule above is ours).
  const after = JSON.parse(fs.readFileSync(planPath, 'utf8')).posts;
  ok(after.every((p) => !p.attempts && p.status !== 'posted' && !p.liPostId), 'the check never publishes, never records an attempt');
  ok(after.find((p) => p.id === 'later').scheduledAt === JSON.parse(planBefore).posts.find((p) => p.id === 'later').scheduledAt, 'and never edits a post');

  console.log(`\n[preflight] ${pass} passed, ${failures} failed`);
  if (failures) process.exit(1);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
