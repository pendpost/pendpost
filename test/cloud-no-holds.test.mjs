#!/usr/bin/env node
// test/cloud-no-holds.test.mjs - a No holds, also while the cloud has the post.
//
// The cloud fires its own pushed copy with the approval of that day. It cannot know that the owner
// said No since. So every request that makes it send (a held job lifted, a failed one tried again, a
// push) has to look at the plan at that very moment. Before this repair the lists of held and failed
// jobs were read before the push took a job back, and the same tick then asked the cloud to send it.
// Mock mode, a stand-in for the cloud, no network, nothing is published.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-noholds-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
fs.writeFileSync(path.join(WS, '.env'), 'PENDPOST_CLOUD_API_KEY=ppc_test_fake\nLINKEDIN_ACCESS_TOKEN=fake\nLINKEDIN_ORG_URN=urn:li:organization:1\n');

const { createCampaign, createPost, approvePost, rejectPost, updatePost, deletePost } = await import('../lib/writes.mjs');
const { activeClientId } = await import('../lib/multi-client.mjs');
const { setBrandAlwaysOn } = await import('../lib/cloud-config.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const { loadPlanStore } = await import('../lib/plans.mjs');
const cloud = await import('../lib/cloud-client.mjs');
const { runDueExclusive } = await import('../lib/scheduler.mjs');

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const C = 'no-holds';
const CLIENT = activeClientId();
const jobId = (id) => `${CLIENT}:${C}:${id}:linkedin`;
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const LONG_AGO = ago(25);

// The stand-in: withdraw parks a job as refused/withdrawn, retrigger sends failed|refused|stale_held,
// exactly as the cloud of today does.
let jobs = {};
let sent = [];      // jobs the cloud was asked to send again
let pushed = [];    // jobs handed over
let withdrawDown = false;
let on = {};        // { withdraw|vault|presign: fn } runs in the middle of that call
const json = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
const hook = async (name) => { const f = on[name]; if (f) { delete on[name]; await f(); } };
global.fetch = async (input, init) => {
  const url = String(input);
  const b = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  if (url.endsWith('/v1/health')) return json({ ok: true });
  if (url.endsWith('/v1/subscription')) return json({ alwaysOn: true, status: 'active', postsIncluded: 50, postsUsed: 1, syncStopped: false, stopReason: null });
  if (url.includes('/v1/brands')) return json({ ok: true, brands: [] });
  if (url.includes('/v1/vault/')) { await hook('vault'); return json({ ok: true }); }
  if (url.endsWith('/v1/content/presign')) { await hook('presign'); return json({ alreadyPresent: true }); }
  if (url.endsWith('/v1/sync/push')) {
    for (const j of b.jobs) { pushed.push(j.jobId); jobs[j.jobId] ??= { state: 'queued' }; }
    return json({ accepted: b.jobs.map((j) => ({ jobId: j.jobId })), refused: [] });
  }
  if (url.endsWith('/v1/sync/withdraw')) {
    await hook('withdraw');
    if (withdrawDown) return { ok: false, status: 503, text: async () => '{"error":"down"}' };
    for (const id of b.jobIds) if (jobs[id]) jobs[id] = { state: 'refused', code: 'withdrawn' };
    return json({ withdrawn: b.jobIds, skipped: [] });
  }
  if (url.includes('/v1/sync/results')) {
    return json({ results: Object.entries(jobs).filter(([, j]) => ['stale_held', 'failed', 'refused'].includes(j.state)).map(([id, j]) => ({
      jobId: id, clientId: CLIENT, campaign: C, postId: id.split(':')[2], lane: 'linkedin', state: j.state,
      firedAt: LONG_AGO, refusedCode: j.code || null, failureMessage: j.state === 'failed' ? 'HTTP 500' : null, results: [],
    })) });
  }
  if (url.endsWith('/v1/sync/retrigger')) {
    const ids = b.jobIds.filter((id) => ['failed', 'refused', 'stale_held'].includes(jobs[id]?.state));
    for (const id of ids) { sent.push(id); jobs[id] = { state: 'queued' }; }
    return json({ requeued: ids, skipped: [] });
  }
  return { ok: false, status: 404, text: async () => '{}' };
};

let n = 0;
async function approved({ min = 25 } = {}) {
  const id = `p${n += 1}`;
  await createPost({ campaign: C, post: { id, type: 'text', platforms: ['linkedin'], scheduledAt: ago(min), caption: `post number ${n} with words of its own` }, actor: 'agent:a' });
  const r = await approvePost({ campaign: C, postId: id, actor: 'owner', late: 'now' });
  assert.equal(r.post?.approval, 'approved', JSON.stringify(r).slice(0, 400));
  return id;
}
const raw = (id, change) => {
  const abs = path.resolve(WS, loadPlanStore().campaigns.find((c) => c.id === C).path);
  const plan = JSON.parse(fs.readFileSync(abs, 'utf8'));
  change(plan.posts.find((p) => p.id === id));
  fs.writeFileSync(abs, JSON.stringify(plan, null, 2));
};
// a refused change would prove nothing, so every one has to have worked
const did = (r) => { assert.ok(r && !r.code, JSON.stringify(r)?.slice(0, 300)); return r; };
const rev = (id) => loadPlanStore().campaigns.find((c) => c.id === C).posts.find((p) => p.id === id).rev;
const no = async (id) => did(await rejectPost({ campaign: C, postId: id, actor: 'owner', note: 'no' }));
const CASES = {
  declined: no,
  'taken back to draft': (id) => raw(id, (p) => { p.approval = 'draft'; delete p.approvalBy; delete p.approvalAt; }),
  'edited since the approval': async (id) => did(await updatePost({ campaign: C, postId: id, ifRev: rev(id), fields: { caption: 'other words now' }, actor: 'agent:a' })),
  'moved to a later time': (id) => raw(id, (p) => { p.scheduledAt = ago(-600); }),
  deleted: async (id) => did(await deletePost({ campaign: C, postId: id, actor: 'owner', force: true })),
};
const held = (id) => ({ jobId: jobId(id), campaign: C, postId: id, lane: 'linkedin' });
const failed = (id) => ({ jobId: jobId(id), campaign: C, postId: id, lane: 'linkedin', firedAt: LONG_AGO, errorCode: null });
const reset = () => { sent = []; pushed = []; jobs = {}; on = {}; withdrawDown = false; };

try {
  await createCampaign({ id: C, note: 'x', timezone: 'UTC', actor: 'owner' });
  await cloud.connectWorkspace({ baseUrl: 'https://cloud.test', workspaceId: 'ws' });
  setBrandAlwaysOn(CLIENT, true);

  console.log('one request at a time');
  for (const [what, change] of Object.entries(CASES)) {
    for (const [kind, ask, entry, state] of [
      ['held', cloud.retriggerHeldJobs, held, 'stale_held'],
      ['failed', cloud.remediateCloudFailures, failed, 'failed'],
    ]) {
      reset();
      const id = await approved();
      const keep = await approved();
      jobs = { [jobId(id)]: { state }, [jobId(keep)]: { state } };
      await change(id);
      const r = await ask([entry(id), entry(keep)]);
      ok(!sent.includes(jobId(id)), `${kind}, ${what}: the cloud is not asked to send it`);
      ok(sent.includes(jobId(keep)) && r.retriggered.includes(jobId(keep)), `${kind}: the approved one beside it is sent again`);
      ok(!loadState().cloudRetriggered?.[`${C}:${id}:linkedin`], `${kind}, ${what}: no hand-over is noted for it`);
    }
  }

  console.log('the No arrives between reading the list and asking');
  reset();
  {
    const id = await approved();
    const keep = await approved();
    jobs = { [jobId(id)]: { state: 'failed' }, [jobId(keep)]: { state: 'failed' } };
    let came = false;
    on.vault = async () => { came = true; await no(id); };
    await cloud.remediateCloudFailures([failed(id), failed(keep)]);
    ok(came, 'failed: the No came while the logins were being handed over');
    ok(!sent.includes(jobId(id)) && sent.includes(jobId(keep)), 'failed: that one is not sent, the other one is');
  }

  console.log('a whole tick');
  for (const state of ['stale_held', 'failed']) {
    for (const down of [false, true]) {
      reset();
      const id = await approved();
      await approved({ min: 1 }); // another one waits, so the cloud is asked at all
      await cloud.pushApprovedJobs();
      jobs[jobId(id)] = { state };
      withdrawDown = down;
      await no(id);
      sent = []; pushed = [];
      for (let i = 0; i < 3; i += 1) await runDueExclusive('test');
      ok(!sent.includes(jobId(id)) && !pushed.includes(jobId(id)), `${state}, declined, taking back ${down ? 'fails' : 'works'}: nothing asks the cloud to send it`);
    }
    reset();
    const id = await approved();
    const other = await approved();
    await cloud.pushApprovedJobs();
    jobs[jobId(id)] = { state };
    jobs[jobId(other)] = { state };
    await no(other); // so that this tick takes something back
    jobs[jobId(other)] = { state };
    { const s = loadState(); s.cloudRetriggered = {}; saveState(); }
    let came = false;
    on.withdraw = async () => { came = true; await no(id); };
    sent = []; pushed = [];
    await runDueExclusive('test');
    ok(!came || (!sent.includes(jobId(id)) && !pushed.includes(jobId(id))), `${state}: a No in the middle of the tick holds${came ? '' : ' (nothing was taken back)'}`);
    ok(!sent.includes(jobId(other)), `${state}: nor is the one that was being taken back sent`);
  }

  console.log('a push whose upload takes long');
  for (const [what, change] of Object.entries({
    ...CASES,
    'moved and still due': (id) => raw(id, (p) => { p.scheduledAt = ago(3); }),
    'edited and approved again': async (id) => {
      await CASES['edited since the approval'](id);
      did(await approvePost({ campaign: C, postId: id, actor: 'owner', late: 'now' }));
    },
  })) {
    reset();
    const id = await approved({ min: 2 });
    const keep = await approved({ min: 2 });
    let came = false;
    on.presign = async () => { came = true; await change(id); };
    const r = await cloud.pushApprovedJobs();
    ok(came && !pushed.includes(jobId(id)), `${what} during the upload: not handed over`);
    ok(r.skipped.some((s) => s.postId === id && s.reason === 'changed_meanwhile'), `${what}: the answer says why`);
    ok(pushed.includes(jobId(keep)), `${what}: the one beside it is handed over`);
  }
  reset();
  {
    const id = await approved({ min: 2 });
    await CASES['edited since the approval'](id);
    did(await approvePost({ campaign: C, postId: id, actor: 'owner', late: 'now' }));
    await cloud.pushApprovedJobs();
    ok(pushed.includes(jobId(id)), 'approved again: the next push hands it over');
  }

  console.log(`\n${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
process.exit(0);
