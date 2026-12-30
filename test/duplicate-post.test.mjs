#!/usr/bin/env node
// test/duplicate-post.test.mjs - write-dup: a copy brings everything the owner wrote along and
// nothing of the original's life. It is always a draft, also under an auto-approve policy.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-dup-'));
process.env.PENDPOST_ROOT = WS;
const planFile = (c) => path.join(WS, 'data', 'plans', c, 'post-plan.json');
const write = (rel, body = 'x') => { const p = path.join(WS, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
write('data/plans/active-plans.json', JSON.stringify({ plans: ['c1', 'c2'].map((id) => ({ id, path: `data/plans/${id}/post-plan.json`, active: true })) }));
for (const f of ['a/one.mp4', 'a/s1.jpg', 'a/s2.jpg', 'other.mp4']) write(`data/media/${f}`);
write('data/covers/c1/src.jpg', 'cover');
write('config.json', JSON.stringify({ autoApprove: { enabled: true, platforms: ['instagram', 'facebook', 'youtube', 'telegram'] } }));

const { POST_CONTENT_FIELDS, ALL_PLATFORM_ID_FIELDS } = await import('../lib/plans.mjs');
// The life of the original: whatever of this shows up on the copy is a defect.
const LIFE = {
  approval: 'approved', approvalBy: 'owner', approvalAt: '2026-01-01T00:00:00Z', approvalNote: 'ok', approvedContentHash: 'abc',
  status: 'posted', postedAt: '2026-01-02T00:00:00Z', attempts: [{ platform: 'facebook', ok: true }], verify: { at: 'x', platforms: {} },
  attestation: { facebook: {} }, receipt: { facebook: {} }, lateAcceptedAt: 'x', slotConfirmedAt: 'x', failureResetAt: 'x',
  publishHold: { code: 'X' }, lateHold: { code: 'X' }, editedSinceApproval: true, executionMode: 'parked', origin: 'radar-theme',
  radarReplyTo: { url: 'https://x.com/a/status/1', source: 'x', externalId: '1' },
  ...Object.fromEntries(ALL_PLATFORM_ID_FIELDS.map((k) => [k, 'native-1'])),
};
const TEXT = {
  id: 'src', type: 'reel', platforms: ['instagram', 'facebook', 'youtube'], caption: 'Hello', title: 'A title', description: 'Long',
  firstComment: 'First', xCaption: 'For X', mastodonCaption: 'For Mastodon', altText: 'A picture', tags: 'a,b', file: 'one.mp4',
  youtubeCategoryId: '22', containsSyntheticMedia: true, madeForKids: true, language: 'de', captionPath: 'a.srt', captionLang: 'de', audience: 'all',
  interactiveStory: { stickers: [{ kind: 'mention', handle: '@a' }] }, hashtags: ['a'], alsoStory: true, xReplyTo: 'parent', mediaGraceDays: 3,
};
const posts = [
  { ...TEXT, ...LIFE, scheduledAt: '2026-01-02T00:00:00Z', cover: { source: 'frame', offsetMs: 500, path: 'data/covers/c1/src.jpg' } },
  { id: 'album', type: 'carousel', platforms: ['instagram'], caption: 'Slides', mediaItems: [{ file: 's1.jpg', url: 'https://a.example/1.jpg' }, { file: 's2.jpg' }], scheduledAt: '2026-01-02T00:00:00Z' },
];
for (const [c, list] of [['c1', posts], ['c2', []]]) write(`data/plans/${c}/post-plan.json`, JSON.stringify({ campaign: c, timezone: 'UTC', folder: c === 'c1' ? 'data/media/a' : 'data/media/b', posts: list }));

const w = await import('../lib/writes.mjs');
const read = (c, id) => JSON.parse(fs.readFileSync(planFile(c), 'utf8')).posts.find((p) => p.id === id);
const at = new Date(Date.now() + 86400e3).toISOString();
const copy = (campaign, post, actor = 'owner') => w.createPost({ campaign, actor, post: { scheduledAt: at, ...post } });

try {
  const before = JSON.stringify(read('c1', 'src'));
  let r = await copy('c1', { id: 'd1', copyOf: { id: 'src' } });
  ok(r.ok, `copied (${r.message || 'ok'})`);
  let d = read('c1', 'd1');
  for (const k of Object.keys(TEXT).filter((x) => x !== 'id')) eq(d[k], TEXT[k], `${k} comes along`);
  eq(d.approval, 'draft', 'the copy is a draft');
  eq(r.autoApproved, false, 'also under an auto-approve policy');
  eq([d.status, d.executionMode, d.scheduledAt, d.createdBy], ['planned', 'fully-scheduled', at, 'owner'], 'with a life of its own');
  eq(Object.keys(LIFE).filter((k) => !['approval', 'status', 'executionMode'].includes(k) && d[k] !== undefined), [], 'nothing of the original\'s life: no approval, record, hold or native id');
  const known = new Set([...POST_CONTENT_FIELDS, 'id', 'scheduledAt', 'executionMode', 'status', 'approval', 'createdBy', 'createdAt', 'mediaGraceDays', 'mediaAfterPost', 'cover']);
  eq(Object.keys(d).filter((k) => !known.has(k)), [], 'and no other field either');
  eq(JSON.stringify(read('c1', 'src')), before, 'the original is untouched');
  ok(d.cover.offsetMs === 500 && d.cover.path !== 'data/covers/c1/src.jpg' && fs.readFileSync(path.join(WS, d.cover.path), 'utf8') === 'cover', 'the cover is a file of its own');

  // Every content field reaches the copy, so a field added later cannot be forgotten here.
  const src = fs.readFileSync(new URL('../lib/writes.mjs', import.meta.url), 'utf8');
  const make = src.slice(src.indexOf('const fresh = {'), src.indexOf('Object.keys(fresh)'));
  eq(POST_CONTENT_FIELDS.filter((k) => !new RegExp(`\\b${k}:`).test(make)), [], 'createPost keeps every content field');

  r = await copy('c1', { id: 'plain', type: 'text', platforms: ['telegram'], caption: 'Hi' }, 'agent:claude');
  eq(r.autoApproved, true, 'the policy in this test does approve a post that is not a copy');

  // What the caller sends wins, null clears.
  await copy('c1', { id: 'd2', copyOf: { campaign: 'c1', id: 'src' }, caption: 'New words', xCaption: null, path: 'data/media/other.mp4' });
  d = read('c1', 'd2');
  eq([d.caption, d.xCaption, d.path, d.file, d.title], ['New words', undefined, 'data/media/other.mp4', undefined, 'A title'], 'own fields win, null clears, another video replaces the old one');
  eq(d.cover, undefined, 'and the cover of the old video stays behind');

  // Into another campaign: a file name is read from the campaign folder, so it becomes a path.
  await copy('c2', { id: 'd3', copyOf: { campaign: 'c1', id: 'src' } });
  d = read('c2', 'd3');
  eq([d.path, d.file, d.xReplyTo], [path.join('data', 'media', 'a', 'one.mp4'), undefined, undefined], 'the video is found from the other campaign, the X reply target stays behind');
  await copy('c2', { id: 'd4', copyOf: { campaign: 'c1', id: 'album' } });
  eq(read('c2', 'd4').mediaItems, [{ url: 'https://a.example/1.jpg', path: path.join('data', 'media', 'a', 's1.jpg') }, { path: path.join('data', 'media', 'a', 's2.jpg') }], 'all slides come along');

  for (const [post, code] of [[{ id: 'e1', copyOf: { id: 'nope' } }, 'unknown_post'], [{ id: 'e2', copyOf: { campaign: 'zz', id: 'src' } }, 'unknown_campaign'], [{ id: 'e3', copyOf: 'src' }, 'invalid_input'], [{ id: 'd1', copyOf: { id: 'src' } }, 'invalid_input'], [{ id: 'e4', copyOf: { id: 'src' }, scheduledAt: null }, 'invalid_input']]) {
    r = await copy('c1', post);
    eq(r.code, code, `refused: ${JSON.stringify(post)}`);
  }
  console.log(`[duplicate-post] OK - ${pass} assertions.`);
} catch (err) {
  console.error('FAIL:', err.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
