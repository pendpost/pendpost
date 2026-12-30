#!/usr/bin/env node
// test/late-approved-hold.test.mjs - an APPROVED post never goes out late by surprise.
//
// Approving a late post already asks (test/late-approval.test.mjs). This is the other half:
// a post that was approved in good time and then could not go out (no login, a credential
// hold, the Mac off, the cloud down) used to fire on the first tick that could send it, even
// weeks later. Proves, with a fake engine that only records its spawn:
//   1. the pure helpers: the grace (45 min floor, 3 h cap, from the two existing settings) and
//      what counts as "the owner decided" (approval, reschedule, a running retry);
//   2. a post inside the grace still goes out; an old one is not sent and goes back to review,
//      once, and approving it asks the existing question;
//   3. the same after connecting a lane and after releaseCredentialHolds;
//   4. lateApproval 'now' sends as before; 'next-slot' moves it and keeps the approval;
//   5. a client- or policy-approved post moves instead of asking (nobody is there to answer);
//   6. a post that is partly out, or held natively by a network, keeps its approval and the
//      rest is held; the network's own copy is not touched;
//   7. an explicit "publish this post" is the owner's answer and always goes out;
//   8. the cloud push, the stale-held handoff and the cloud retry all leave an old post alone.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };
const MIN = 60_000;
const H = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-late-hold-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE; // LIVE
delete process.env.PENDPOST_DEV_READONLY;
for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHANNEL_ID', 'DISCORD_WEBHOOK_URL']) delete process.env[k];

const MARK = path.join(WS, 'spawned.log');
for (const lane of ['TELEGRAM', 'DISCORD', 'MASTODON', 'MASTODON-RESOLVE']) {
  const f = path.join(WS, `fake-${lane}.mjs`);
  fs.writeFileSync(f, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(MARK)}, '${lane} ' + process.argv[process.argv.indexOf('--only') + 1] + ' ' + process.argv[2] + '\\n');\nconsole.log(JSON.stringify({ ok: true, results: [] }));\n`);
  process.env[`PENDPOST_${lane}_ENGINE`] = f;
}
const spawns = () => (fs.existsSync(MARK) ? fs.readFileSync(MARK, 'utf8').trim().split('\n').filter(Boolean) : []);
const PLAN = path.join(WS, 'data', 'plans', 'c1', 'post-plan.json');
const ENV = path.join(WS, '.env');
const CONNECTED = 'TELEGRAM_BOT_TOKEN=test-token\nTELEGRAM_CHANNEL_ID=@test\nDISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/1/test\nMASTODON_BASE_URL=https://example.social\nMASTODON_ACCESS_TOKEN=test\n';
const config = (o) => fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify(o));
const post = (id, over = {}) => ({
  id, type: 'text', platforms: ['telegram'], caption: `Hello from ${id}`, status: 'planned', approval: 'approved',
  executionMode: 'fully-scheduled', createdBy: 'agent:claude', approvalBy: 'owner',
  scheduledAt: iso(Date.now() - 72 * H), approvalAt: iso(Date.now() - 96 * H), ...over,
});
const seed = (...posts) => {
  fs.rmSync(MARK, { force: true });
  fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'C1', timezone: 'UTC', posts }, null, 2));
};
const read = (id) => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts.find((p) => p.id === id);

fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] }));
fs.writeFileSync(ENV, CONNECTED, { mode: 0o600 });
config({});

const L = await import('../lib/late-approval.mjs');
const { runDueExclusive } = await import('../lib/scheduler.mjs');
const w = await import('../lib/writes.mjs');
const { loadState } = await import('../lib/state.mjs');
const tick = () => runDueExclusive('scheduler', {});

try {
  // ===== (1) pure helpers =====
  const now = Date.now();
  ok(L.lateSendGraceMs({}) === 45 * MIN, 'the grace is 45 minutes by default (the cloud hold, the backstop and one engine run)');
  ok(L.lateSendGraceMs({ overdueGraceSeconds: 3600 }) === 60 * MIN, 'a longer overdueGraceSeconds lengthens it');
  ok(L.lateSendGraceMs({ slotSlipMinutes: 90 }) === 90 * MIN, 'so does slotSlipMinutes');
  ok(L.lateSendGraceMs({ slotSlipMinutes: 10080 }) === 3 * H, 'never past 3 hours');
  const g = 45 * MIN;
  const lateMin = (p) => L.lateSendMinutes(p, { now, graceMs: g });
  ok(lateMin(post('a', { scheduledAt: iso(now - 20 * MIN) })) === 0, '20 minutes after the slot is still on time');
  ok(lateMin(post('a', { scheduledAt: iso(now - 2 * H) })) === 120, '2 hours after the slot is late');
  ok(lateMin(post('a', { approvalAt: iso(now - 5 * MIN) })) === 0, 'approved 5 minutes ago for an old slot: the owner has just decided');
  ok(lateMin(post('a', { slotConfirmedAt: iso(now - 5 * MIN) })) === 0, 'rescheduled to the same old slot 5 minutes ago: decided too');
  ok(lateMin(post('a', { scheduledAt: iso(now - 2 * H), publishRetry: { firstAt: iso(now - 2 * H), nextAt: iso(now - MIN), attempts: 5 } })) === 0, 'a retry that is running keeps its own 3-hour window');
  ok(lateMin(post('a', { publishRetry: { firstAt: iso(now - 72 * H), nextAt: iso(now - 71 * H), attempts: 1 } })) > 0, 'a retry the Mac slept through is late');
  ok(lateMin(post('a', { publishRetry: { kind: 'uploadLimit', firstAt: iso(now - 24 * H), nextAt: iso(now - MIN), attempts: 1 } })) > 0, 'a 24-hour upload-limit wait past the slot is late');
  ok(lateMin(post('a', { scheduledAt: iso(now + H) })) === 0 && lateMin(post('a', { scheduledAt: 'nope' })) === 0, 'a future or unreadable slot is never late');

  // ===== (2) a plain outage =====
  seed(post('fresh', { scheduledAt: iso(Date.now() - 10 * MIN) }), post('old'));
  await tick();
  ok(spawns().join() === 'TELEGRAM fresh publish-due', 'only the post inside the grace is sent');
  const old = read('old');
  ok(old.approval === 'draft' && !old.approvalBy && !old.approvalAt && !old.approvedContentHash, 'the old one is back in review');
  ok(/late/i.test(old.approvalNote || '') && !(old.attempts || []).length && !old.publishHold, 'with a note that says why, and no failure recorded');
  const heldRows = () => (loadState().activity || []).filter((e) => e.action === 'late-held' && e.postId === 'old');
  ok(heldRows().length === 1 && heldRows()[0].lateMin >= 72 * 60 - 1, 'one activity row says how late it was');
  await tick();
  ok(heldRows().length === 1 && spawns().filter((s) => s.includes('old')).length === 0, 'the next tick neither sends nor logs it again');
  const asked = await w.approvePost({ campaign: 'c1', postId: 'old', actor: 'owner' })
  ok(!asked.ok && asked.code === 'late_choice' && asked.nextSlot, 'approving it asks the existing late question');
  const nowRes = await w.approvePost({ campaign: 'c1', postId: 'old', actor: 'owner', late: 'now' });
  ok(nowRes.ok === true && !read('old').approvalNote, '"now" approves it and clears the note');
  await tick();
  ok(spawns().includes('TELEGRAM old publish-due'), 'and the next tick sends it');

  // ===== (3) first connect and reconnect =====
  fs.rmSync(ENV);
  seed(post('waits'));
  await tick();
  ok(read('waits').approval === 'approved' && !spawns().length, 'without a login the post keeps waiting, approved, unasked');
  fs.writeFileSync(ENV, CONNECTED, { mode: 0o600 });
  await tick();
  ok(read('waits').approval === 'draft' && !spawns().length, 'connecting the network does not send it: it asks');
  seed(post('held', { publishHold: { at: iso(now - 70 * H), lane: 'telegram', code: 'needs_scope', message: 'token revoked' } }));
  ok(await w.releaseCredentialHolds('telegram') === 1, 'the credential hold is released after a passing recheck');
  await tick();
  ok(read('held').approval === 'draft' && !spawns().length, 'and the old post asks instead of going out');
  seed(post('soon', { scheduledAt: iso(Date.now() - 10 * MIN), publishHold: { at: iso(now - 9 * MIN), lane: 'telegram', code: 'needs_scope', message: 'token revoked' } }));
  await w.releaseCredentialHolds('telegram');
  await tick();
  ok(spawns().length === 1, 'reconnected within the grace, it still goes out');

  // ===== (4) the two other settings =====
  config({ lateApproval: 'now' });
  seed(post('n'));
  await tick();
  ok(spawns().length === 1 && read('n').approval === 'approved', 'lateApproval "now" sends an old post as before');
  config({ lateApproval: 'next-slot' });
  seed(post('m1'), post('m2'));
  await tick();
  const [m1, m2] = [read('m1'), read('m2')];
  ok(!spawns().length && m1.approval === 'approved' && Date.parse(m1.scheduledAt) > Date.now(), '"next-slot" moves it forward and keeps the approval');
  ok(Date.parse(m2.scheduledAt) > Date.now() && m2.scheduledAt !== m1.scheduledAt, 'two old posts do not land on the same slot');
  ok((loadState().activity || []).some((e) => e.action === 'late-moved' && e.postId === 'm1' && e.errorMessage.includes(m1.scheduledAt)), 'the activity row names the new time');

  // ===== (5) approvals nobody can be asked about =====
  config({ lateApproval: 'ask' });
  seed(post('client', { approvalBy: 'reviewer:acme/jo' }), post('policy', { approvalBy: 'policy:auto-approve' }), post('reply', { approvalBy: 'policy:auto-approve', radarReplyTo: { source: 'telegram', url: 'https://example.com/t/1' } }));
  await tick();
  ok(read('client').approval === 'approved' && read('client').approvalBy === 'reviewer:acme/jo' && Date.parse(read('client').scheduledAt) > Date.now(), 'a client-signed post keeps the signature and moves');
  ok(read('policy').approval === 'approved' && Date.parse(read('policy').scheduledAt) > Date.now(), 'a policy-approved post moves');
  ok(read('reply').approval === 'draft' && !spawns().length, 'an old Radar reply goes back to review');

  // ===== (6) partly out / held natively =====
  seed(
    post('partly', { platforms: ['telegram', 'discord'], tgMessageId: '11' }),
    post('native', { platforms: ['mastodon', 'telegram'], status: 'scheduled', mastodonScheduledId: '77' }),
    post('onlynative', { platforms: ['mastodon'], status: 'scheduled', mastodonScheduledId: '78' }),
  );
  await tick();
  const partly = read('partly');
  ok(partly.approval === 'approved' && partly.publishHold?.code === 'late_held' && partly.publishHold.lane === 'discord', 'a post that is partly out keeps its approval; the rest is held');
  const native = read('native');
  ok(native.approval === 'approved' && native.mastodonScheduledId === '77' && native.publishHold?.code === 'late_held', 'a natively held post keeps the network copy and its approval');
  ok(spawns().some((s) => s === 'MASTODON-RESOLVE native resolve') && !spawns().some((s) => s.startsWith('TELEGRAM') || s.startsWith('DISCORD')), 'the network read-back still runs; nothing new is sent');
  ok(!read('onlynative').publishHold && read('onlynative').approval === 'approved', 'a post only the network holds is not touched at all');
  const { loadPlanStore } = await import('../lib/plans.mjs');
  const view = loadPlanStore().campaigns[0].posts.find((p) => p.id === 'partly');
  ok(view.derivedState === 'publish-failed' && view.lastFailure?.code === 'late_held' && view.lastFailure.terminal === true, 'the Studio shows it under "Needs you"');
  const again = await w.reschedulePost({ campaign: 'c1', postId: 'partly', scheduledAt: partly.scheduledAt, actor: 'owner' });
  ok(again.ok, 'Try again releases the hold');
  await tick();
  ok(spawns().includes('DISCORD partly publish-due') && read('partly').publishHold == null, 'and the next tick sends the rest, unasked');

  // ===== (7) an explicit publish =====
  seed(post('click'), post('bystander'));
  await runDueExclusive('ui', { campaign: 'c1', postId: 'click' });
  ok(spawns().join() === 'TELEGRAM click publish-due', 'Publish now on one old post sends it');
  const run = await runDueExclusive('ui', {});
  ok(run.ran.some((r) => r.postId === 'bystander' && r.errorCode === 'late_choice') && read('bystander').approval === 'draft', 'Check now over everything asks about the old ones');

  // ===== (7b) what the first break attempt proved =====
  const base = post('b', { scheduledAt: iso(now - 8 * H) });
  ok(lateMin({ ...base, publishRetry: { lane: 'discord', firstAt: iso(now - 6 * MIN), nextAt: iso(now - MIN), attempts: 1 } }) > 0, 'two failing lanes that keep restarting the retry do not stop the late clock');
  ok(lateMin(post('b', { scheduledAt: iso(now - 3.4 * H), publishRetry: { firstAt: iso(now - 3.4 * H), nextAt: iso(now - MIN), attempts: 10 } })) === 0, 'the last retry of a 3-hour bad spell still runs, so the post is parked with the real cause');
  ok(lateMin(post('b', { approvalAt: iso(now + 20_000) })) === 0, 'an approval given while the run was under way counts');
  ok(lateMin(post('b', { lateAcceptedAt: iso(now - 5 * H) })) === 0 && lateMin(post('b', { lateAcceptedAt: iso(now - 25 * H) })) > 0, '"send it now" stays valid for a day while pendpost itself holds the post, not for ever');

  seed(post('ans', { approval: 'draft', approvalBy: undefined, approvalAt: undefined }));
  await w.approvePost({ campaign: 'c1', postId: 'ans', actor: 'owner', late: 'now' });
  ok(read('ans').lateAcceptedAt === read('ans').approvalAt, 'the answer is stored on the post');
  await w.reschedulePost({ campaign: 'c1', postId: 'ans', scheduledAt: iso(Date.now() + 5 * H), actor: 'owner' });
  ok(!read('ans').lateAcceptedAt, 'and gone once the post gets a new time');

  // The owner answers between the run's read and the gate's write: the answer wins.
  config({ lateApproval: 'next-slot' });
  seed(post('race'));
  {
    const chosen = iso(Date.now() + 9 * H);
    const mine = w.reschedulePost({ campaign: 'c1', postId: 'race', scheduledAt: chosen, actor: 'owner' });
    const auto = w.holdLateApproved({ campaign: 'c1', postId: 'race', lane: 'telegram' });
    const [a, b] = await Promise.all([mine, auto]);
    ok(a.ok && b.ok && b.action === null && read('race').scheduledAt === chosen, 'the automatic move never overwrites a time the owner has just chosen');
  }
  config({ lateApproval: 'ask' });

  seed(post('fbq', { platforms: ['facebook', 'telegram'], fbPublishPending: { at: iso(Date.now() - 3 * H), kind: 'photo' } }));
  await w.holdLateApproved({ campaign: 'c1', postId: 'fbq', lane: 'telegram' });
  ok(read('fbq').publishHold?.code === 'publish_unconfirmed' && read('fbq').publishHold.lane === 'facebook' && /may|Look at the Page/.test(read('fbq').publishHold.message) && read('fbq').fbPublishPending, 'a Facebook publish nobody confirmed is parked as "look at the Page", never reported as not sent');

  config({ lateApproval: 'ask', slotSlipMinutes: 60 });
  seed(post('slip', { scheduledAt: iso(Date.now() - 30 * H) }));
  await tick();
  const slipAt = read('slip').scheduledAt;
  await w.sweepSlotSlip({});
  ok(read('slip').approval === 'draft' && read('slip').scheduledAt === slipAt, 'slot slip leaves a late post alone while it waits for its answer');
  config({ lateApproval: 'ask' });

  // ===== (8) the cloud =====
  const calls = [];
  global.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    const json = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    const jobs = init?.body && url.endsWith('/v1/sync/push') ? JSON.parse(init.body).jobs : [];
    return json({ ok: true, alwaysOn: true, alreadyPresent: true, accepted: jobs.map((j) => ({ jobId: j.jobId })), refused: [], requeued: ['j1'], results: [], granted: true });
  };
  const { setBrandAlwaysOn } = await import('../lib/cloud-config.mjs');
  const { activeClientId } = await import('../lib/multi-client.mjs');
  const cc = await import('../lib/cloud-client.mjs');
  fs.appendFileSync(ENV, 'PENDPOST_CLOUD_API_KEY=ppc_test_secret_abcdef0123456789\n');
  await cc.connectWorkspace({ baseUrl: 'https://cloud.test', workspaceId: 'ws_test' });
  setBrandAlwaysOn(activeClientId(), true);
  seed(post('cl-old'), post('cl-new', { scheduledAt: iso(Date.now() + 2 * H) }));
  calls.length = 0;
  const pushed = await cc.pushApprovedJobs();
  ok(!pushed.pushed.some((p) => p.postId === 'cl-old') && pushed.pushed.some((p) => p.postId === 'cl-new'), 'the push never hands an old post to the cloud');
  calls.length = 0;
  await cc.retriggerHeldJobs([{ jobId: 'j1', campaign: 'c1', postId: 'cl-old', lane: 'telegram' }]);
  ok(!calls.some((c) => /retrigger/.test(c)), 'a job the cloud parked as stale is not released for an old post');
  await cc.remediateCloudFailures([{ jobId: 'j1', campaign: 'c1', postId: 'cl-old', lane: 'telegram', firedAt: iso(Date.now() - 72 * H) }]);
  ok(!calls.some((c) => /retrigger/.test(c)), 'nor is a failed cloud job fired again');
  await tick();
  ok(read('cl-old').approval === 'draft' && !spawns().length, 'the tick of a cloud brand asks about it too, and the local backstop does not send it');

  // A post the cloud may already have published is not judged before the cloud has answered.
  const okFetch = global.fetch;
  const { saveState } = await import('../lib/state.mjs');
  seed(post('cl-maybe', { platforms: ['telegram', 'mastodon'], scheduledAt: iso(Date.now() - 2 * H) }));
  {
    const st = loadState();
    st.cloudEverAcked = { ...(st.cloudEverAcked || {}), 'c1:cl-maybe:telegram': { jobId: 'j9', at: iso(Date.now() - 5 * H) } };
    saveState(st);
  }
  global.fetch = async () => { throw new Error('fetch failed'); };
  await tick();
  ok(read('cl-maybe').approval === 'approved' && !read('cl-maybe').publishHold && !spawns().length, 'cloud unreachable: nothing is sent, held or un-approved');
  global.fetch = okFetch;
  await tick();
  ok(read('cl-maybe').approval === 'draft' && !spawns().length, 'once the cloud says it was not published, the owner is asked');

  console.log(`\n# late-approved-hold: ${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
