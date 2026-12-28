#!/usr/bin/env node
// test/youtube-upload-pacing.test.mjs - YouTube native uploads are paced under the channel's
// rolling 24h upload limit (posting.youtube.dailyUploadCap, default 6).
//
// The incident (12.12.2026): 13 TILL videos approved at once fired 13 videos.insert calls within
// minutes; YouTube answered HTTP 400 "The user has exceeded the number of videos they may upload"
// and the posts were held. This pins the prevention:
//   (A) the pure planner: at most `cap` uploads per rolling 24h, nearest slot first, the window
//       frees 24h after each upload, and a waiting video that would miss its slot is marked late;
//   (B) the REAL scheduler fire path (runDueExclusive -> the real yt engine -> mock driver):
//       13 approved videos produce exactly 6 uploads, the 6 nearest slots, the rest held with a
//       visible activity row; a second tick uploads nothing more;
//   (C) pendpost_health names a held video whose slot would be missed by waiting;
//   (D) config: posting.youtube.dailyUploadCap defaults to 6, a partial write merges, bad
//       values are refused.
//
// Zero-dep node:assert. Fresh temp PENDPOST_ROOT set BEFORE importing lib.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-ytpace-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_MOCK_FAIL;

fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));
const CLIP = Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
fs.writeFileSync(path.join(WS, 'data', 'media', 'clip.mp4'), CLIP);

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const pacing = await import('../lib/youtube-pacing.mjs');
const { createCampaign, createPost, approvePost, reschedulePost, pendpostHealth } = await import('../lib/writes.mjs');
const { runDueExclusive, laneOutcomeRows } = await import('../lib/scheduler.mjs');
const { loadPlanStore } = await import('../lib/plans.mjs');
const { loadState } = await import('../lib/state.mjs');
const { getConfig, setConfig, getPosting } = await import('../lib/config.mjs');

try {
  // ============================ (A) the pure planner ============================
  const now = Date.parse('2026-12-12T09:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  // 13 videos, one per day, handed over in a shuffled order.
  const order = [7, 2, 12, 0, 9, 4, 11, 1, 6, 10, 3, 8, 5];
  const daily = order.map((i) => ({ campaign: 'series', postId: `ep${String(i + 1).padStart(2, '0')}`, scheduledAt: iso(now + (i + 1) * DAY) }));
  const a1 = pacing.planYoutubeUploads({ candidates: daily, uploads: [], cap: 6, now });
  ok(a1.allowed.size === 6, '13 waiting videos, cap 6, empty window: exactly 6 may upload now');
  ok([...a1.allowed].sort().join(',') === 'series/ep01,series/ep02,series/ep03,series/ep04,series/ep05,series/ep06', 'the 6 allowed are the 6 nearest slots, whatever the input order');
  ok(a1.queue.map((q) => q.postId).join(',') === Array.from({ length: 13 }, (_, i) => `ep${String(i + 1).padStart(2, '0')}`).join(','), 'the queue is ordered nearest slot first');
  ok(a1.queue.filter((q) => q.late).length === 0, 'daily slots: nobody is late (the next 6 go out 24h later, still days before their slots)');
  const ep7 = a1.queue.find((q) => q.postId === 'ep07');
  ok(ep7.projectedAt > now + DAY - 1000 && ep7.projectedAt <= now + DAY + 1000, 'the 7th video is projected for when the window frees, 24h after the first batch');

  const a2 = pacing.planYoutubeUploads({ candidates: daily, uploads: [now - 2 * HOUR, now - 3 * HOUR, now - 4 * HOUR, now - 5 * HOUR], cap: 6, now });
  ok(a2.used === 4 && a2.allowed.size === 2, 'four uploads in the last 24h leave room for two');
  ok(a2.allowed.has('series/ep01') && a2.allowed.has('series/ep02'), 'the two that go are the nearest slots');

  const a3 = pacing.planYoutubeUploads({ candidates: daily, uploads: [now - 25 * HOUR, now - 26 * HOUR, now - 30 * HOUR], cap: 6, now });
  ok(a3.used === 0 && a3.allowed.size === 6, 'uploads older than 24h no longer count');

  const full = Array.from({ length: 6 }, (_, i) => now - 23 * HOUR + i * 60_000);
  const a4 = pacing.planYoutubeUploads({ candidates: daily, uploads: full, cap: 6, now });
  ok(a4.allowed.size === 0, 'a full window holds every upload');
  const first = a4.queue[0];
  ok(first.projectedAt > now + HOUR - 1000 && first.projectedAt <= now + HOUR + 1000, 'the nearest held video is projected for when the oldest upload leaves the window (1h from now)');

  // Late: 13 videos two hours apart. 6 go now, the 7th (slot +14h) waits until +24h: late.
  const tight = Array.from({ length: 13 }, (_, i) => ({ campaign: 'burst', postId: `b${String(i + 1).padStart(2, '0')}`, scheduledAt: iso(now + (i + 1) * 2 * HOUR) }));
  const a5 = pacing.planYoutubeUploads({ candidates: tight, uploads: [], cap: 6, now });
  const late = a5.queue.filter((q) => q.late).map((q) => q.postId);
  ok(late.length === 7 && late[0] === 'b07' && late[6] === 'b13', 'two-hourly slots: the 7 videos past the cap are marked late (they would wait past their slot)');
  ok(a5.queue.filter((q) => q.allowedNow).every((q) => !q.late), 'a video uploading now is never late');

  // A post in a publishRetry backoff is not ready before readyAt and keeps its place in line.
  const a6 = pacing.planYoutubeUploads({ candidates: [{ ...daily[3], readyAt: now + 2 * HOUR }], uploads: [], cap: 6, now });
  ok(a6.allowed.size === 0 && a6.queue[0].projectedAt === now + 2 * HOUR, 'a video in a retry backoff is projected at its retry time, not now');

  ok(pacing.youtubeUploadCap({}) === 6 && pacing.youtubeUploadCap({ youtube: { dailyUploadCap: 10 } }) === 10, 'youtubeUploadCap reads posting.youtube.dailyUploadCap, default 6');
  ok(pacing.youtubeUploadCap({ youtube: { dailyUploadCap: 0 } }) === 6 && pacing.youtubeUploadCap({ youtube: { dailyUploadCap: 'x' } }) === 6, 'an invalid stored cap falls back to the default');

  // ============================ (D) config ============================
  ok(getPosting().youtube.dailyUploadCap === 6, 'posting.youtube.dailyUploadCap defaults to 6');
  ok(getPosting().youtube.defaultCategoryId === '27', 'the existing youtube default is untouched');
  const s1 = setConfig({ ifRev: getConfig().rev, actor: 'agent:claude', set: { posting: { youtube: { defaultCategoryId: '22' } } } });
  ok(s1.ok === true, 'fixture: set a non-default category first');
  const s2 = setConfig({ ifRev: getConfig().rev, actor: 'agent:claude', set: { posting: { youtube: { dailyUploadCap: 9 } } } });
  ok(s2.ok === true, `an agent may set posting.youtube.dailyUploadCap (${JSON.stringify(s2)})`);
  ok(getPosting().youtube.dailyUploadCap === 9 && getPosting().youtube.defaultCategoryId === '22', 'a partial posting.youtube write merges (the category survives)');
  for (const bad of [0, -1, 1.5, '6', 501]) {
    ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { youtube: { dailyUploadCap: bad } } } }).ok !== true, `dailyUploadCap ${JSON.stringify(bad)} is refused`);
  }
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { youtube: { dailyUploadCap: 6, defaultCategoryId: '27' } } } }).ok === true, 'fixture: back to the defaults');

  // ============================ (B) the real scheduler path ============================
  const nowReal = Date.now();
  const c1 = await createCampaign({ id: 'video-series', note: 'series', timezone: 'UTC', actor: 'owner' });
  assert.ok(c1.ok, JSON.stringify(c1));
  for (const i of order) {
    const id = `ep${String(i + 1).padStart(2, '0')}`;
    const cp = await createPost({ campaign: 'video-series', post: { id, type: 'video', platforms: ['youtube'], scheduledAt: iso(nowReal + (i + 1) * DAY), path: 'data/media/clip.mp4', title: `Episode ${i + 1}`, description: 'D' }, actor: 'agent:claude' });
    assert.ok(cp.ok, `createPost ${id}: ${JSON.stringify(cp)}`);
    const ap = await approvePost({ late: 'now', campaign: 'video-series', postId: id, actor: 'owner' });
    assert.ok(ap.ok, `approvePost ${id}: ${JSON.stringify(ap)}`);
  }
  const uploaded = () => loadPlanStore().campaigns.find((c) => c.id === 'video-series').posts.filter((p) => p.ids?.ytVideoId).map((p) => p.id).sort();
  await runDueExclusive('owner');
  ok(uploaded().length === 6, `13 approved videos at once: exactly 6 upload in the first tick (got ${uploaded().length})`);
  ok(uploaded().join(',') === 'ep01,ep02,ep03,ep04,ep05,ep06', 'the 6 uploads are the 6 nearest slots');
  const deferRows = (loadState().activity || []).filter((e) => e.campaign === 'video-series' && e.action === 'upload-pacing-defer');
  ok(deferRows.length === 7 && deferRows.every((e) => e.platform === 'youtube' && /24h/.test(e.errorMessage || '')), 'each held video gets one visible upload-pacing-defer row');
  const held = loadPlanStore().campaigns.find((c) => c.id === 'video-series').posts.find((p) => p.id === 'ep07');
  ok(held.approval === 'approved' && !held.publishHold && !held.lastFailure, 'a held video stays approved, with no hold and no failure');

  await runDueExclusive('owner');
  ok(uploaded().length === 6, 'a second tick inside the window uploads nothing more');
  ok((loadState().activity || []).filter((e) => e.campaign === 'video-series' && e.action === 'upload-pacing-defer').length === 7, 'the standing defer is not re-logged every tick');

  // Daily slots: nobody misses a slot by waiting, so health stays quiet about pacing.
  const h1 = pendpostHealth({ includeSetup: false });
  ok(!(h1.blockerCodes || []).some((b) => b.code === 'blocker.youtubeUploadPacing'), 'daily slots: no pacing blocker in pendpost_health');

  // ============================ (C) the late-slot warning ============================
  // The window is full (6 uploads above). A new video due in 3h must wait ~24h: it would miss.
  const c2 = await createCampaign({ id: 'urgent', note: 'urgent', timezone: 'UTC', actor: 'owner' });
  assert.ok(c2.ok, JSON.stringify(c2));
  await createPost({ campaign: 'urgent', post: { id: 'soon', type: 'video', platforms: ['youtube'], scheduledAt: iso(Date.now() + 3 * HOUR), path: 'data/media/clip.mp4', title: 'Soon', description: 'D' }, actor: 'agent:claude' });
  await approvePost({ late: 'now', campaign: 'urgent', postId: 'soon', actor: 'owner' });
  await runDueExclusive('owner');
  const soon = loadPlanStore().campaigns.find((c) => c.id === 'urgent').posts.find((p) => p.id === 'soon');
  ok(!soon.ids?.ytVideoId, 'with the window full, the urgent video is held too');
  const h2 = pendpostHealth({ includeSetup: false });
  const code = (h2.blockerCodes || []).find((b) => b.code === 'blocker.youtubeUploadPacing' && b.params?.postId === 'soon');
  ok(code && code.params.campaign === 'urgent' && code.params.cap === 6, 'pendpost_health carries a youtubeUploadPacing blocker for the video that would miss its slot');
  ok(h2.blockers.some((b) => /urgent\/soon/.test(b) && /dailyUploadCap/.test(b)), 'the English blocker names the post and the setting to raise');
  ok(h2.ready === false, 'a video that would miss its slot makes health not ready');
  ok(!(h2.blockerCodes || []).some((b) => b.code === 'blocker.youtubeUploadPacing' && b.params?.campaign === 'video-series'), 'the daily-slot videos are not flagged');

  // ============================ (E) a click on a paced video says when it uploads ============================
  const click = await runDueExclusive('ui', { campaign: 'video-series', postId: 'ep07' });
  const mark = (click.ran || []).find((r) => r.postId === 'ep07');
  ok(mark && mark.ok === false && mark.errorCode === 'upload_paced' && mark.cap === 6, 'Publish now on a paced video returns the upload_paced marker, not an empty run');
  ok(Date.parse(mark.retryAt) > Date.now(), 'the marker carries the projected upload time');

  // ============================ (F) stale upload-limit holds release themselves ============================
  const planAbs = path.join(WS, 'data', 'plans', 'video-series', 'post-plan.json');
  const edit = (fn) => { const d = JSON.parse(fs.readFileSync(planAbs, 'utf8')); fn(d.posts); fs.writeFileSync(planAbs, JSON.stringify(d, null, 2)); };
  const LIMIT = 'videos.insert (start session): HTTP 400 {"error":{"message":"The user has exceeded the number of videos they may upload."}}';
  edit((posts) => {
    posts.find((p) => p.id === 'ep08').publishHold = { at: iso(Date.now() - 16 * DAY), lane: 'youtube', code: 'engine_failure', message: LIMIT };
    posts.find((p) => p.id === 'ep09').publishHold = { at: iso(Date.now() - 16 * DAY), lane: 'youtube', code: 'engine_failure', message: 'HTTP 400 Bad request' };
    // Yesterday's uploads left the window, so there is room for the released one.
    for (const p of posts) for (const a of p.attempts || []) a.ts = iso(Date.now() - 2 * DAY);
  });
  await runDueExclusive('scheduler');
  ok(uploaded().includes('ep08'), 'a video held 16 days by the reset limit is released and uploads on the next tick');
  const ep09 = JSON.parse(fs.readFileSync(planAbs, 'utf8')).posts.find((p) => p.id === 'ep09');
  ok(ep09.publishHold && !ep09.ytVideoId, 'a hold with another cause stays for the owner');

  // ============================ (G) the only copy of a video is never deleted ============================
  const clip = path.join(WS, 'data', 'media', 'clip.mp4');
  fs.renameSync(clip, `${clip}.away`);
  const before = JSON.parse(fs.readFileSync(planAbs, 'utf8')).posts.find((p) => p.id === 'ep01');
  ok(before.status === 'scheduled' && before.ytVideoId, 'fixture: ep01 is on YouTube and its local file is gone');
  // Content that changed since the upload has to go up again, so this move would delete the video.
  edit((posts) => { posts.find((p) => p.id === 'ep01').editedSinceApproval = true; });
  for (const confirm of [false, true]) {
    const r = await reschedulePost({ campaign: 'video-series', postId: 'ep01', scheduledAt: iso(Date.now() + 40 * DAY), confirm, actor: 'owner' });
    ok(r.code === 'media_missing' && r.error === 'only_copy_on_platform', `reschedule (confirm ${confirm}) is refused`);
  }
  const after = JSON.parse(fs.readFileSync(planAbs, 'utf8')).posts.find((p) => p.id === 'ep01');
  ok(after.ytVideoId === before.ytVideoId && after.scheduledAt === before.scheduledAt, 'and nothing changed: same video, same slot');
  fs.renameSync(`${clip}.away`, clip);

  // ============================ (H) a failed extra never fails the publish ============================
  const rowsOf = (...a) => laneOutcomeRows(a).map((r) => r.action);
  ok(rowsOf({ action: 'schedule-native', ok: true }, { action: 'set-thumbnail', ok: false }, { action: 'set-caption', ok: true }).join() === 'schedule-native', 'the upload decides the outcome, not the thumbnail');
  ok(rowsOf({ action: 'post-comment', ok: false }).join() === 'post-comment', 'a run of only extras keeps its own outcome');

  console.log(`\n${pass} passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
