#!/usr/bin/env node
// test/own-text-lanes.test.mjs - own text for Instagram, Facebook and LinkedIn (igCaption,
// fbCaption, liCaption): what each engine sends, the approval fingerprint, the cloud, pre-flight.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-own-text-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;
delete process.env.PENDPOST_DISABLED_PLATFORMS;
delete process.env.META_PUBLISHING_PAUSED;
fs.mkdirSync(path.join(WS, 'data', 'plans', 'fb'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
// Facebook is deny-by-default: this workspace opts in (config.platforms.facebook=true).
fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ platforms: { facebook: true } }));
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
for (const f of ['a.jpg', 'b.jpg', 'c.jpg', 'single.jpg']) fs.writeFileSync(path.join(WS, 'data', 'media', f), JPG);
fs.writeFileSync(path.join(WS, 'data', 'media', 'clip.mp4'), Buffer.from('fake-video'));
// 4 MB + 1 byte: over Meta's documented Page photo cap (sparse, so it costs no disk).
const BIG = path.join(WS, 'data', 'media', 'big.jpg');
fs.writeFileSync(BIG, JPG);
fs.truncateSync(BIG, 4 * 1024 * 1024 + 1);

const { envPath } = await import('../lib/util.mjs');
fs.writeFileSync(envPath(), 'META_PAGE_ID=111\nMETA_PAGE_TOKEN=tok\nMETA_IG_USER_ID=222\n', { mode: 0o600 });

const meta = await import('../scripts/meta-social.mjs');
const { isTransientFailure, isTerminalRefusal } = await import('../lib/publish-hold.mjs');
const { RUN } = meta;

const planPath = path.join(WS, 'data', 'plans', 'fb', 'post-plan.json');
const writePlan = (posts) => fs.writeFileSync(planPath, JSON.stringify({ campaign: 'fb', timezone: 'UTC', posts }, null, 2));
const readPost = (id) => JSON.parse(fs.readFileSync(planPath, 'utf8')).posts.find((p) => p.id === id);
const PAST = '2020-01-01T00:00:00Z';
const base = (over) => ({
  scheduledAt: PAST, approval: 'approved', status: 'planned', executionMode: 'fully-scheduled', caption: 'Neue Geige', ...over,
});

// ---- the fetch stub: records every call, answers by URL ----
let calls = [];
let script = null; // optional per-test override: (call) => response | undefined
const json = (body, status = 200) => ({ ok: status < 400, status, headers: new Map([['content-type', 'application/json']]), json: async () => body, text: async () => JSON.stringify(body) });
const fieldsOf = (body) => {
  if (!body) return {};
  if (typeof body.entries === 'function') {
    const o = {};
    for (const [k, v] of body.entries()) o[k] = (typeof v === 'string') ? v : { blob: true, name: v.name, size: v.size, type: v.type };
    return o;
  }
  return {};
};
let photoSeq = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const call = { url: u.toString(), path: u.pathname, method: init.method || 'GET', fields: fieldsOf(init.body), query: Object.fromEntries(u.searchParams) };
  calls.push(call);
  if (script) { const r = await script(call); if (r) return r; }
  if (call.method === 'HEAD') return { ok: true, status: 200, headers: new Map([['content-type', 'image/jpeg']]) };
  if (call.path.endsWith('/111/photos')) {
    photoSeq += 1;
    return json(call.fields.published === 'true' ? { id: `ph${photoSeq}`, post_id: `111_${900 + photoSeq}` } : { id: `ph${photoSeq}` });
  }
  if (call.path.endsWith('/111/feed')) return json({ id: '111_777' });
  if (/\/111_\d+$/.test(call.path) && call.method === 'GET') return json({ id: call.path.split('/').pop(), permalink_url: `https://www.facebook.com/111/posts/${call.path.split('_').pop()}` });
  if (call.path.endsWith('/insights')) return json({ data: [{ name: 'post_media_view', values: [{ value: 42 }] }, { name: 'post_total_media_view_unique', values: [{ value: 30 }] }] });
  if (call.path.endsWith('/222/media')) return json({ id: `igc${calls.length}` });
  if (call.path.endsWith('/222/media_publish')) return json({ id: 'igm1' });
  if (/\/igc\d+$/.test(call.path)) return json({ status_code: 'FINISHED' });
  return json({ error: { message: `unstubbed ${call.method} ${call.path}`, code: 1 } }, 500);
};
const reset = () => { calls = []; script = null; RUN.results.length = 0; RUN.blocked368 = false; };
const graphCalls = () => calls.filter((c) => c.url.startsWith('https://graph.facebook.com/'));

const { effectiveLaneText, laneCaption, cloudFiresPostFor } = await import('../lib/capabilities.mjs');
const { postContentHash } = await import('../lib/plans.mjs');
const { cloudWithdrawReason } = await import('../lib/scheduler.mjs');
const { lanePreflight } = await import('../lib/writes.mjs');

try {
  // ---- the resolver ----
  const p3 = ['instagram', 'facebook', 'linkedin'];
  const OWN = { igCaption: 'IG text', fbCaption: 'FB text', liCaption: 'LI text' };
  for (const [lane, field] of [['instagram', 'igCaption'], ['facebook', 'fbCaption'], ['linkedin', 'liCaption']]) {
    ok(effectiveLaneText({ caption: 'all', ...OWN }, lane) === OWN[field], `${lane}: its own text wins`);
    ok(effectiveLaneText({ caption: 'all', [field]: '  ' }, lane) === 'all', `${lane}: a blank own text means the shared one`);
    ok(laneCaption({ caption: ' all ' }, lane) === ' all ', `${lane}: without an own text the engine sends the caption byte for byte`);
  }

  // ---- approval fingerprint: old approvals stay valid ----
  const old = { caption: 'hi', platforms: ['x'], type: 'text' };
  ok(postContentHash(old) === 'd2ce277896a4', 'the pinned fingerprint of a post without own texts is unchanged');
  ok(postContentHash({ ...old, igCaption: '', fbCaption: null, liCaption: ' ' }) === postContentHash(old), 'empty own texts leave the fingerprint alone');
  for (const f of Object.keys(OWN)) ok(postContentHash({ ...old, [f]: 'x' }) !== postContentHash(old), `${f}: setting it changes the fingerprint`);

  // ---- the cloud never gets, and gives back, a post with an own text ----
  const open = { platforms: p3, type: 'reel', approval: 'approved', status: 'planned', executionMode: 'fully-scheduled', caption: 'all' };
  ok(cloudFiresPostFor(open) === true && cloudWithdrawReason(open, 'meta') === null, 'cloud: a post without own texts is the cloud\'s, as before');
  ok(cloudFiresPostFor({ ...open, igCaption: 'x' }) === false, 'cloud: a post with an own text stays local');
  ok(cloudWithdrawReason({ ...open, igCaption: 'x' }, 'meta') === 'own_text', 'cloud: a job it already holds is taken back');
  ok(cloudFiresPostFor({ ...open, platforms: ['x'], igCaption: 'x' }) === true, 'cloud: an own text of a platform that is not targeted changes nothing');
  const all3 = ['instagram', 'facebook', 'linkedin'];
  ok(cloudFiresPostFor({ ...open, igCaption: 'x', liCaption: 'y' }, false, false, false, all3) === true && cloudWithdrawReason({ ...open, igCaption: 'x' }, 'meta', { ownTexts: all3 }) === null, 'cloud: once it sends own texts, the post goes there and stays there');
  ok(cloudFiresPostFor({ ...open, igCaption: 'x', liCaption: 'y' }, false, false, false, ['instagram']) === false, 'cloud: one own text it does not send keeps the whole post local');
  const { refreshCloudCapabilities, cloudFiresPost } = await import('../lib/cloud-client.mjs');
  await refreshCloudCapabilities({ capabilities: async () => ({ source: 'cloud', ownTextPlatforms: [...all3, 'x', 7] }) });
  ok(cloudFiresPost({ ...open, fbCaption: 'x' }, false) === true, 'cloud: its answer (ownTextPlatforms) is remembered');
  await refreshCloudCapabilities({ capabilities: async () => ({ source: 'local' }) });
  ok(cloudFiresPost({ ...open, fbCaption: 'x' }, false) === true, 'cloud: offline, the last answer stands');
  await refreshCloudCapabilities({ capabilities: async () => ({ source: 'cloud' }) });
  ok(cloudFiresPost({ ...open, fbCaption: 'x' }, false) === false, 'cloud: an older cloud answers without it, the post is local again');

  // The answer has to survive the fetch itself, not only the reader above.
  const { laneCapabilities, resetCapabilitiesCache } = await import('../lib/capabilities.mjs');
  const answer = (body) => laneCapabilities({ fetchImpl: async () => ({ ok: true, json: async () => body }) });
  resetCapabilitiesCache();
  const live = await answer({ version: 1, lanes: { meta: 'cloud' }, facebookText: true, ownTextPlatforms: ['linkedin', 'instagram', 'nope'] });
  ok(live.source === 'cloud' && live.facebookText === true && live.ownTextPlatforms.join() === 'instagram,linkedin', 'capability: facebookText and ownTextPlatforms arrive from GET /v1/capabilities');
  resetCapabilitiesCache();
  const old2 = await answer({ version: 1, lanes: { meta: 'cloud' } });
  ok(old2.facebookText === false && old2.ownTextPlatforms.length === 0, 'capability: an older cloud claims neither');
  resetCapabilitiesCache();

  // ---- pre-flight measures the text that goes out ----
  const ctx = { accounts: { meta: { configured: true } }, state: {}, now: Date.now(), metaBlocked: false, captionLen: 2300 };
  const long = 'a'.repeat(2300);
  const tooLong = (post, lane) => lanePreflight({ id: 'l', type: 'image', platforms: p3, media: { exists: true, path: 'data/media/single.jpg', bytes: 4 }, ...post }, lane, ctx).problemCodes.some((c) => c && c.code === 'validate.captionTooLong');
  ok(tooLong({ caption: long }, 'instagram'), 'pre-flight: a long shared text blocks Instagram');
  ok(!tooLong({ caption: long, igCaption: 'short' }, 'instagram'), 'pre-flight: a short own text frees Instagram');
  ok(tooLong({ caption: 'short', igCaption: long }, 'instagram'), 'pre-flight: a long own text blocks Instagram');
  ok(!tooLong({ caption: 'short', igCaption: long }, 'facebook'), 'pre-flight: and only Instagram');

  // ---- the Meta engine: feed photo to both, each its text ----
  reset();
  writePlan([base({ id: 'own1', type: 'image', platforms: ['facebook', 'instagram'], path: 'data/media/single.jpg', imageUrl: 'https://cdn.example/single.jpg', caption: 'all', igCaption: 'IG text', fbCaption: 'FB text' })]);
  await meta.cmdPublishDue({ plan: planPath });
  const sent = () => graphCalls().filter((c) => c.method === 'POST').map((c) => c.fields.caption || c.fields.message || c.fields.description).filter(Boolean);
  ok(sent().includes('IG text') && sent().includes('FB text') && !sent().includes('all'), `engine, photo: Instagram and Facebook each get their text (${JSON.stringify(sent())})`);

  reset();
  writePlan([base({ id: 'own2', type: 'carousel', platforms: ['facebook'], scheduledAt: new Date(Date.now() + 3600e3).toISOString(), caption: 'all', fbCaption: 'FB text', mediaItems: [{ path: 'data/media/a.jpg' }, { path: 'data/media/b.jpg' }] })]);
  await meta.cmdSchedule({ plan: planPath });
  ok(sent().includes('FB text') && !sent().includes('all'), 'engine, scheduled album: the Facebook text');

  reset();
  writePlan([base({ id: 'own3', type: 'text', platforms: ['facebook'], caption: '', fbCaption: 'FB text' })]);
  await meta.cmdPublishDue({ plan: planPath });
  ok(sent().includes('FB text'), 'engine, text post: an own text alone is enough');

  // ---- no engine reads the shared caption past the resolver ----
  for (const f of ['meta-social', 'linkedin-social']) {
    const src = fs.readFileSync(new URL(`../scripts/${f}.mjs`, import.meta.url), 'utf8');
    ok(!/\bpost\.caption\b/.test(src), `${f}.mjs: no direct read of post.caption`);
  }

  console.log(`\n[own-text-lanes] OK (${pass} assertions).`);
} finally {
  delete globalThis.fetch;
  fs.rmSync(WS, { recursive: true, force: true });
}
