#!/usr/bin/env node
// test/held-preslot-not-late.test.mjs - a HELD failure before the slot is a failure, not late.
//
// 2026-12-12: a YouTube post due 2027-01-20 uploads natively ahead of its slot. Three
// "exceeded the number of videos they may upload" refusals stamped publishHold, and the
// post read the calm 'waiting-due'. deriveState now reads it 'publish-failed' before its
// slot (lib/plans.mjs). Every "late / overdue / past due" consumer must NOT start counting
// it as late because of that:
//   - pendpost_health per-post blockers: no blocker.overdue, a blocker.publishHeld instead;
//   - pendpost_health blocker.overdueUnpublished: not raised for a future slot; a TOP-LEVEL
//     blocker.publishHeld names it instead (with the agent's first look), so the tray lists it;
//   - clientsOverview overdue count: not counted (still counted as pending);
//   - the digest's "Overdue: n" line: not counted.
// A PAST-due held post stays late everywhere (no regression).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-held-preslot-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_DISABLED_PLATFORMS;
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });

const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
const { withClient, activeRoot } = await import('../lib/context.mjs');
const { createCampaign, createPost, approvePost, pendpostHealth, clientsOverview } = await import('../lib/writes.mjs');
const { generateDigest } = await import('../lib/insights.mjs');
const { loadPlanStore } = await import('../lib/plans.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');

const DAY = 24 * 3_600_000;
const FUTURE = new Date(Date.now() + 30 * DAY).toISOString();
const PAST = new Date(Date.now() - 2 * 3_600_000).toISOString();
const MSG = 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload.","errors":[{"message":"The user has exceeded the number of videos they may upload.","domain":"youtube.video","reason":"uploadLimitExceeded"}]}}';

const fail = (ts) => ({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: MSG });

try {
  initMultiClient();
  withClient(clientRoot('default'), () => {
    const plans = path.join(activeRoot(), 'data', 'plans');
    fs.mkdirSync(plans, { recursive: true });
    fs.writeFileSync(path.join(plans, 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));
  });

  await withClient(clientRoot('default'), async () => {
    const c = await createCampaign({ id: 'camp', timezone: 'UTC', actor: 'owner' });
    assert.ok(c.ok, `createCampaign: ${JSON.stringify(c)}`);
    for (const [id, when] of [['heldfuture', FUTURE], ['heldpast', PAST]]) {
      assert.ok((await createPost({ campaign: 'camp', post: { id, type: 'text', platforms: ['x'], caption: `note ${id}`, scheduledAt: when }, actor: 'agent:claude' })).ok);
      assert.ok((await approvePost({ late: 'now', campaign: 'camp', postId: id, actor: 'owner' })).ok);
    }
    // Stamp the three refusals + the hold straight onto the plan file (the engine's write).
    const absPlan = path.join(activeRoot(), 'data', 'plans', 'camp', 'post-plan.json');
    const plan = JSON.parse(fs.readFileSync(absPlan, 'utf8'));
    const now = Date.now();
    for (const p of plan.posts) {
      const ts = [3, 2, 1].map((m) => new Date(now - m * 60_000).toISOString());
      p.attempts = ts.map(fail);
      p.publishHold = { at: ts[2], lane: 'x', code: 'engine_failure', message: MSG };
    }
    fs.writeFileSync(absPlan, JSON.stringify(plan, null, 2));
  });

  const posts = withClient(clientRoot('default'), () => loadPlanStore().campaigns.flatMap((c) => c.posts));
  const byPost = Object.fromEntries(posts.map((p) => [p.id, p]));
  ok(byPost.heldfuture.derivedState === 'publish-failed', `held future post derives publish-failed (got ${byPost.heldfuture.derivedState})`);
  ok(byPost.heldpast.derivedState === 'publish-failed', `held past post derives publish-failed (got ${byPost.heldpast.derivedState})`);

  const sh = withClient(clientRoot('default'), () => pendpostHealth({ horizon: 20 }));
  const byId = Object.fromEntries((sh.nextDue || []).map((r) => [r.postId, r]));
  ok(byId.heldfuture, 'the held future post is still in the due preview (it needs the owner)');
  ok(!byId.heldfuture.blockerCodes.some((b) => b.code === 'blocker.overdue'), 'held future post -> NO blocker.overdue');
  ok(byId.heldfuture.blockerCodes.some((b) => b.code === 'blocker.publishHeld'), 'held future post -> blocker.publishHeld');
  const heldCode = byId.heldfuture.blockerCodes.find((b) => b.code === 'blocker.publishHeld');
  ok(heldCode && heldCode.params && heldCode.params.reason === 'The user has exceeded the number of videos they may upload.', `publishHeld carries the clean one-line reason (got ${JSON.stringify(heldCode && heldCode.params)})`);
  ok(byId.heldfuture.blockers.length === byId.heldfuture.blockerCodes.length, 'per-post blockers stay parallel to blockerCodes');
  ok(byId.heldpast.blockerCodes.some((b) => b.code === 'blocker.overdue'), 'held PAST post -> blocker.overdue (no regression)');

  const unpub = sh.blockerCodes.filter((b) => b.code === 'blocker.overdueUnpublished');
  ok(!unpub.some((b) => b.params.postId === 'heldfuture'), 'no overdueUnpublished for the future slot');
  const pastUnpub = unpub.find((b) => b.params.postId === 'heldpast');
  ok(pastUnpub, 'the past-due held post still raises overdueUnpublished');
  ok(pastUnpub && /The user has exceeded the number of videos they may upload\.$/.test(pastUnpub.params.reason) && !pastUnpub.params.reason.includes('{'), `overdueUnpublished reason is a clean line, no raw JSON (got ${pastUnpub && pastUnpub.params.reason})`);

  // The Needs you tray (owner, 12.12.2026): a held post before its slot is in no overdue count,
  // so a TOP-LEVEL blocker.publishHeld names it, like overdueUnpublished does for a late one.
  const topHeld = sh.blockerCodes.filter((b) => b.code === 'blocker.publishHeld');
  ok(topHeld.length === 1 && topHeld[0].params.campaign === 'camp' && topHeld[0].params.postId === 'heldfuture' && topHeld[0].params.platform === 'x',
    `one top-level blocker.publishHeld for the held future post, none for the late one (got ${JSON.stringify(topHeld)})`);
  ok(topHeld[0] && topHeld[0].params.reason === 'The user has exceeded the number of videos they may upload.', 'the top-level row carries the clean reason');
  ok(topHeld[0] && !('diagnosis' in topHeld[0].params), 'no diagnosis key before the agent looked');
  ok(sh.ready === false && sh.blockers.length === sh.blockerCodes.length, 'the held post makes health not ready, blockers stay parallel');
  withClient(clientRoot('default'), () => {
    const st = loadState();
    st.agentDiagnose = { 'camp/heldfuture': { id: 'd1', campaign: 'camp', postId: 'heldfuture', lane: 'x', state: 'done', verdict: 'The daily upload limit, not the video.', action: { type: 'wait' }, finishedAt: new Date().toISOString() } };
    saveState();
  });
  const withDx = withClient(clientRoot('default'), () => pendpostHealth({ horizon: 20 })).blockerCodes.find((b) => b.code === 'blocker.publishHeld');
  ok(withDx && withDx.params.diagnosis && withDx.params.diagnosis.state === 'done' && withDx.params.diagnosis.action.type === 'wait' && /upload limit/.test(withDx.params.diagnosis.verdict),
    `blocker.publishHeld carries the agent's first look like overdueUnpublished (got ${JSON.stringify(withDx && withDx.params)})`);

  const row = clientsOverview().clients.find((c) => c.id === 'default');
  ok(row && row.pending === 2, `both held posts are pending (got ${row && row.pending})`);
  ok(row && row.overdue === 1, `only the past-due held post is overdue (got ${row && row.overdue})`);

  const digest = withClient(clientRoot('default'), () => generateDigest({ locale: 'en' }));
  const text = typeof digest === 'string' ? digest : (digest.text || digest.markdown || JSON.stringify(digest));
  ok(/Overdue: 1\b/.test(text), `digest counts only the past-due held post as overdue (got ${(text.match(/Overdue: \d+/) || [])[0]})`);

  console.log(`[held-preslot-not-late] OK (${pass} assertions).`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
