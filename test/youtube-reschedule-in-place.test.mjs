#!/usr/bin/env node
// test/youtube-reschedule-in-place.test.mjs - a new time for a video YouTube already holds as
// scheduled moves that SAME video (videos.update status.publishAt). It used to delete the video
// and upload it again, which spent one of the channel's daily uploads and was refused outright
// once the cleanup had removed the local file.
//   (A) reschedulePost -> the real engine CLI -> mock driver: id kept, no delete, no upload,
//       with and without the local file; a failure keeps the old slot; what still needs a new
//       upload keeps the delete path and its confirm;
//   (B) the live engine code against a stubbed fetch: the status part is read first and sent
//       back, a public video is refused, a refusal or an ignored publishAt is a failure.
//
// Zero-dep node:assert, temp PENDPOST_ROOT, no network.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-ytmove-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_MOCK_FAIL;
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
const CLIP = path.join(WS, 'data', 'media', 'clip.mp4');
fs.writeFileSync(CLIP, Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));

const DAY = 24 * 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const realFetch = globalThis.fetch;

const { createCampaign, createPost, approvePost, reschedulePost } = await import('../lib/writes.mjs');
const { runDueExclusive } = await import('../lib/scheduler.mjs');
const { youtubeUploadTimes } = await import('../lib/youtube-pacing.mjs');
const { loadState } = await import('../lib/state.mjs');
const { DATA_ROOT } = await import('../lib/util.mjs');

const planAbs = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
const readPlan = () => JSON.parse(fs.readFileSync(planAbs, 'utf8'));
const postOf = (id) => readPlan().posts.find((p) => p.id === id);
const edit = (id, fn) => { const d = readPlan(); fn(d.posts.find((p) => p.id === id)); fs.writeFileSync(planAbs, JSON.stringify(d, null, 2)); };
const ledger = (action) => JSON.parse(fs.readFileSync(path.join(DATA_ROOT, '.mock-ledger.json'), 'utf8')).filter((e) => e.platform === 'youtube' && e.action === action);
const deletes = () => ledger('delete').length;
const uploads = () => youtubeUploadTimes([{ posts: readPlan().posts }]).length;
const move = (postId, at, extra = {}) => reschedulePost({ campaign: 'c', postId, scheduledAt: at, actor: 'owner', ...extra });

try {
  // ============================ (A) the reschedule verb ============================
  assert.ok((await createCampaign({ id: 'c', note: 'c', timezone: 'UTC', actor: 'owner' })).ok);
  for (const [i, id] of ['v1', 'v2', 'v3', 'v4'].entries()) {
    const c = await createPost({ campaign: 'c', post: { id, type: 'video', platforms: ['youtube'], scheduledAt: iso(Date.now() + (i + 3) * DAY), path: 'data/media/clip.mp4', title: id, description: 'D' }, actor: 'agent:claude' });
    assert.ok(c.ok, JSON.stringify(c));
    assert.ok((await approvePost({ campaign: 'c', postId: id, actor: 'owner' })).ok);
  }
  await runDueExclusive('owner');
  ok(uploads() === 4 && postOf('v1').status === 'scheduled', 'fixture: 4 videos are scheduled on YouTube');

  // success
  const v1 = postOf('v1');
  const t1 = iso(Date.now() + 20 * DAY);
  edit('v1', (p) => { p.verify = { at: iso(Date.now()), platforms: { youtube: { live: false, state: 'private-overdue' } } }; });
  const r1 = await move('v1', t1);
  ok(r1.ok === true && r1.nativeMoved === 'youtube' && r1.nativeCancelled === null, `a date change needs no confirm and cancels nothing (${JSON.stringify(r1)})`);
  ok(postOf('v1').ytVideoId === v1.ytVideoId && postOf('v1').status === 'scheduled' && postOf('v1').scheduledAt === t1, 'same video id, still scheduled, new slot');
  const row = ledger('reschedule').at(-1);
  ok(row.id === v1.ytVideoId && row.publishAt === t1, 'YouTube got the new publishAt for that id');
  ok(!postOf('v1').verify, 'the read-back of the old slot is dropped');
  await runDueExclusive('owner');
  ok(deletes() === 0 && uploads() === 4 && postOf('v1').ytVideoId === v1.ytVideoId, 'nothing was deleted and the next tick uploads nothing');

  // missing local file
  fs.renameSync(CLIP, `${CLIP}.away`);
  const v2 = postOf('v2');
  const t2 = iso(Date.now() + 21 * DAY);
  const r2 = await move('v2', t2);
  ok(r2.ok === true && postOf('v2').ytVideoId === v2.ytVideoId && postOf('v2').scheduledAt === t2, 'the move works when the local file was cleaned up');

  // failure (file still gone, then back): never a fallback to delete
  for (const confirm of [false, true]) {
    process.env.PENDPOST_MOCK_FAIL = 'youtube:quota:quota exceeded';
    const before = JSON.stringify(postOf('v3'));
    const r3 = await move('v3', iso(Date.now() + 22 * DAY), { confirm });
    delete process.env.PENDPOST_MOCK_FAIL;
    ok(r3.code === 'engine_failure' && r3.error === 'youtube_move_failed' && /quota exceeded/.test(r3.message), `a refused move (confirm ${confirm}) reports YouTube's reason`);
    ok(JSON.stringify(postOf('v3')) === before && deletes() === 0, 'and the post keeps its video and its old time');
    if (!confirm) fs.renameSync(`${CLIP}.away`, CLIP);
  }
  ok((loadState().activity || []).some((e) => e.postId === 'v3' && e.action === 'reschedule' && e.ok === false), 'the failure is in the activity feed');

  // YouTube moved but the plan cannot be written: YouTube goes back to the old time
  const lock = `${planAbs}.lock.d`;
  const v3 = postOf('v3');
  fs.mkdirSync(lock);
  const r4 = await move('v3', iso(Date.now() + 23 * DAY));
  fs.rmdirSync(lock);
  ok(r4.ok !== true && ledger('reschedule').at(-1).publishAt === iso(Date.parse(v3.scheduledAt)) && postOf('v3').scheduledAt === v3.scheduledAt, `a failed plan write moves YouTube back (${JSON.stringify(r4)})`);

  // a retry at a slot already reached touches nothing on YouTube
  const past = iso(Date.now() - 3600_000);
  edit('v3', (p) => { p.scheduledAt = past; });
  const moves = ledger('reschedule').length;
  const r5 = await move('v3', past);
  ok(r5.ok === true && ledger('reschedule').length === moves && deletes() === 0 && postOf('v3').ytVideoId === v3.ytVideoId, 'a same-time retry past the slot leaves the video alone');

  // changed content still takes the delete path, behind its confirm
  const v4 = postOf('v4');
  const cases = {
    'edited since approval': (p) => { p.editedSinceApproval = true; },
    're-approved after the upload': (p) => { p.approvalAt = iso(Date.now() + 1000); },
    'not approved': (p) => { p.approval = 'draft'; },
    'a second native object': (p) => { p.mastodonScheduledId = 'mock_masto_1'; },
  };
  for (const [name, change] of Object.entries(cases)) {
    edit('v4', change);
    const r = await move('v4', iso(Date.now() + 24 * DAY));
    ok(r.code === 'needs_confirm' && postOf('v4').ytVideoId === v4.ytVideoId, `${name}: asks before deleting`);
    edit('v4', (p) => { for (const k of Object.keys(p)) delete p[k]; Object.assign(p, v4); });
  }
  edit('v4', cases['edited since approval']);
  const r6 = await move('v4', iso(Date.now() + 24 * DAY), { confirm: true });
  ok(r6.ok === true && r6.nativeCancelled === 'youtube' && !postOf('v4').ytVideoId && deletes() === 1, 'confirmed: deleted and queued for a new upload, as before');

  // ============================ (B) the live engine, fetch stubbed ============================
  delete process.env.PENDPOST_MODE;
  const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
  initMultiClient();
  fs.mkdirSync(clientRoot('default'), { recursive: true });
  const { envPath } = await import('../lib/util.mjs');
  for (const f of new Set([envPath(), path.join(clientRoot('default'), '.env')])) fs.writeFileSync(f, 'YT_CLIENT_ID=cid\nYT_CLIENT_SECRET=csec\nYT_REFRESH_TOKEN=rtok\n');
  const { cmdReschedule, RUN } = await import('../scripts/yt-social.mjs');
  const planFile = path.join(WS, 'live-plan.json');
  const writeLive = (extra = {}) => fs.writeFileSync(planFile, JSON.stringify({ posts: [{ id: 'p', platforms: ['youtube'], type: 'video', ytVideoId: 'VID', status: 'scheduled', ...extra }] }));
  const target = iso(Date.now() + 9 * DAY);
  const CURRENT = { privacyStatus: 'private', publishAt: iso(Date.now() + DAY), uploadStatus: 'processed', madeForKids: false, embeddable: true, license: 'creativeCommon', publicStatsViewable: true, selfDeclaredMadeForKids: true };
  let calls;
  const run = async ({ current = CURRENT, put, at = target }) => {
    calls = [];
    RUN.results.length = 0;
    let onYoutube = current;
    const answer = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).includes('oauth2.googleapis.com')) return answer({ access_token: 'tok', expires_in: 3600 });
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ method, url: String(url), body });
      if (method === 'GET') return answer({ items: onYoutube ? [{ id: 'VID', status: onYoutube }] : [] });
      return put(body, answer, (s) => { onYoutube = s; });
    };
    try { await cmdReschedule({ plan: planFile, only: 'p', 'publish-at': at }); return null; } catch (e) { return e; }
  };
  const accept = (body, answer) => answer({ id: 'VID', status: body.status });
  const puts = () => calls.filter((c) => c.method !== 'GET');

  writeLive();
  ok(await run({ put: accept }) === null && RUN.results[0]?.ok === true && RUN.results[0].id === 'VID', 'live: the move succeeds for the same id');
  ok(calls.map((c) => c.method).join() === 'GET,PUT' && /part=status/.test(calls[1].url), 'live: one read, one videos.update; no delete, no upload');
  assert.deepStrictEqual(calls[1].body, { id: 'VID', status: { privacyStatus: 'private', license: 'creativeCommon', embeddable: true, publicStatsViewable: true, selfDeclaredMadeForKids: true, publishAt: target } });
  ok(true, 'live: the other mutable status fields go back unchanged, read-only ones do not');

  writeLive({ containsSyntheticMedia: true, madeForKids: true });
  await run({ put: accept });
  ok(calls[1].body.status.selfDeclaredMadeForKids === true, 'live: the answer for made for kids comes from the plan');
  ok(calls[1].body.status.containsSyntheticMedia === true, 'live: the disclosure (never returned by videos.list) comes from the plan');
  writeLive();

  await run({ put: accept, at: iso(Date.now() - DAY) });
  ok(Date.parse(calls[1].body.status.publishAt) > Date.now(), 'live: a past time is clamped to shortly from now');

  ok(/already public/.test((await run({ current: { ...CURRENT, privacyStatus: 'public' }, put: accept }))?.message) && !puts().length, 'live: a public video is refused and never made private');
  ok(/not on YouTube any more/.test((await run({ current: null, put: accept }))?.message) && !puts().length, 'live: a video deleted on YouTube is reported');
  ok(/HTTP 403/.test((await run({ put: (b, answer) => answer({ error: { message: 'no', errors: [{ reason: 'forbidden' }] } }, 403) }))?.message) && puts().length === 1, 'live: a refused update throws, with nothing after it');
  ok(/did not take the new time/.test((await run({ put: (b, answer) => answer({ status: CURRENT }) }))?.message), 'live: an ignored publishAt is a failure');
  ok(await run({ put: (b, answer, set) => { set(b.status); throw new TypeError('fetch failed'); } }) === null, 'live: a lost response is read back, and the move that worked counts');
  ok(/fetch failed/.test((await run({ put: () => { throw new TypeError('fetch failed'); } }))?.message), 'live: a lost request that changed nothing is a failure');

  console.log(`\n${pass} passed`);
} finally {
  globalThis.fetch = realFetch;
  fs.rmSync(WS, { recursive: true, force: true });
}
