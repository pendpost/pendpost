#!/usr/bin/env node
// Two gaps a reviewer proved (docs/ux/s3-phone-review.md, findings 2 and 3):
//  1. an agent that approves an already approved, unchanged post must not take the owner's place;
//  2. while a post is being sent, its files are locked like its text and time (in_flight).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const failures = [];
const ok = (cond, msg) => { if (cond) { console.log(`  ok - ${msg}`); pass += 1; } else { console.log(`  NOT OK - ${msg}`); failures.push(msg); } };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-ownerlock-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const MEDIA = path.join(WS, 'data', 'media');
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(MEDIA, { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
const MP4 = Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
for (const f of ['clip.mp4', 'free.mp4', 'gone.mp4']) fs.writeFileSync(path.join(MEDIA, f), MP4);
for (const f of ['one.jpg', 'two.jpg', 'clip.jpg']) fs.writeFileSync(path.join(MEDIA, f), JPG);

const w = await import('../lib/writes.mjs');
const { inFlight, getActivity } = await import('../lib/scheduler.mjs');
const { REVIEWER_TRUST } = await import('../lib/reviewers.mjs');
const { postRev } = await import('../lib/plans.mjs');
const { setCover, clearCover } = await import('../lib/covers.mjs');

const planAbs = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
assert.ok((await w.createCampaign({ id: 'c', note: 'c', timezone: 'UTC', actor: 'owner' })).ok);
const raw = (id) => JSON.parse(fs.readFileSync(planAbs, 'utf8')).posts.find((p) => p.id === id);
const at = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const add = async (post) => { const r = await w.createPost({ campaign: 'c', actor: 'agent:a', post }); assert.ok(r.ok, JSON.stringify(r)); };
const approve = (postId, actor, extra = {}) => w.approvePost({ campaign: 'c', postId, actor, ...extra });

try {
  // --- 1. the approver ---
  await add({ id: 't1', type: 'text', platforms: ['x'], scheduledAt: at(3), caption: 'hello' });
  assert.ok((await approve('t1', 'owner', { note: 'mine' })).ok);
  const first = JSON.stringify(raw('t1'));
  const rows = () => getActivity(200).filter((e) => e.postId === 't1' && e.action === 'approve').length;
  const rowsBefore = rows();
  const again = await approve('t1', 'agent:b', { note: 'theirs' });
  ok(again.ok && again.unchanged === true && again.post.approvalBy === 'owner', `an agent approving it again gets a yes that changed nothing (${JSON.stringify(again.post)})`);
  ok(JSON.stringify(raw('t1')) === first, 'the owner stays the approver: the stored post is the same, byte for byte');
  ok(rows() === rowsBefore, 'no second approval appears in the activity');

  const owner = await approve('t1', 'owner');
  ok(owner.ok && !owner.unchanged && raw('t1').approvalAt !== JSON.parse(first).approvalAt, 'the owner may approve again');

  const r = await approve('t1', 'reviewer:acme/martina', { [REVIEWER_TRUST]: true });
  ok(r.ok && raw('t1').approvalBy === 'reviewer:acme/martina', 'the client still signs off a post the owner approved');
  await approve('t1', 'agent:b');
  ok(raw('t1').approvalBy === 'reviewer:acme/martina', "an agent does not replace the client's sign-off");

  await w.updatePost({ campaign: 'c', postId: 't1', ifRev: postRev(raw('t1')), fields: { caption: 'other words' }, actor: 'agent:a' });
  ok(raw('t1').editedSinceApproval === true, 'fixture: the text was changed after the approval');
  ok((await approve('t1', 'agent:b')).ok && raw('t1').approvalBy === 'agent:b', 'a changed post is approved anew, as before');

  await add({ id: 't2', type: 'text', platforms: ['x'], scheduledAt: at(4), caption: 'late one' });
  assert.ok((await approve('t2', 'owner')).ok);
  const doc = JSON.parse(fs.readFileSync(planAbs, 'utf8'));
  doc.posts.find((p) => p.id === 't2').scheduledAt = at(-1);
  fs.writeFileSync(planAbs, JSON.stringify(doc));
  const lateBefore = JSON.stringify(raw('t2'));
  for (const late of [undefined, 'now', 'next-slot']) await approve('t2', 'agent:b', { late });
  ok(JSON.stringify(raw('t2')) === lateBefore, 'nor can an agent move or release an approved late post by approving it again');

  // --- 2. the files ---
  await add({ id: 'v1', type: 'reel', platforms: ['instagram'], scheduledAt: at(5), caption: 'v', path: 'data/media/clip.mp4' });
  await add({ id: 'k1', type: 'carousel', platforms: ['instagram'], scheduledAt: at(6), caption: 'k', mediaItems: [{ path: 'data/media/one.jpg' }, { path: 'data/media/two.jpg' }] });
  await add({ id: 'g1', type: 'reel', platforms: ['instagram'], scheduledAt: at(7), caption: 'g', path: 'data/media/gone.mp4' });
  const b64 = MP4.toString('base64');
  const free = (f) => fs.existsSync(path.join(MEDIA, f));
  const locked = (r, post) => r.ok !== true && r.code === 'in_flight' && r.message === `c/${post} is being published right now` && r.retryAfter === 60;

  inFlight.add('c/v1');
  const text = await w.updatePost({ campaign: 'c', postId: 'v1', ifRev: postRev(raw('v1')), fields: { caption: 'x' }, actor: 'agent:b' });
  ok(locked(text, 'v1'), 'fixture: text is locked while it is being sent');
  ok(locked(await w.deleteAsset({ file: 'clip.mp4', actor: 'agent:b', confirm: true }), 'v1') && free('clip.mp4'), 'its video cannot be deleted, with the same words');
  ok(locked(await w.renameAsset({ file: 'clip.mp4', toName: 'moved.mp4', actor: 'agent:b', confirm: true }), 'v1') && free('clip.mp4'), 'nor renamed');
  ok(locked(await w.deleteAsset({ file: 'clip.jpg', actor: 'agent:b', confirm: true }), 'v1') && free('clip.jpg'), 'nor the cover picture beside it');
  ok(locked(await setCover({ campaign: 'c', postId: 'v1', coverUrl: 'https://example.com/a.jpg' }), 'v1') && !raw('v1').cover, 'nor a new cover set');
  ok(locked(await clearCover({ campaign: 'c', postId: 'v1' }), 'v1'), 'nor the cover cleared');
  ok((await w.deleteAsset({ file: 'free.mp4', actor: 'agent:b' })).ok, 'a file of no post is free');
  inFlight.clear();

  inFlight.add('c/g1');
  fs.unlinkSync(path.join(MEDIA, 'gone.mp4'));
  ok(locked(await w.uploadAsset({ filename: 'gone.mp4', base64: b64, actor: 'agent:b' }), 'g1') && !free('gone.mp4'), 'no other file comes in under the name of a file that is being sent');
  ok(locked(await w.renameAsset({ file: 'clip.mp4', toName: 'gone.mp4', actor: 'agent:b', confirm: true }), 'g1') && !free('gone.mp4'), 'nor by a rename to that name');
  ok((await w.uploadAsset({ filename: 'fresh.mp4', base64: b64, actor: 'agent:b' })).ok, 'another name is free');
  inFlight.clear();

  inFlight.add('c/k1');
  ok(locked(await w.deleteAsset({ file: 'two.jpg', actor: 'agent:b', confirm: true }), 'k1') && free('two.jpg'), 'every picture of a carousel is locked');
  inFlight.clear();
  ok((await w.deleteAsset({ file: 'two.jpg', actor: 'agent:b', confirm: true })).ok, 'and free again once it is sent');
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
console.log(`[approval-owner-and-file-lock] ${pass} ok, ${failures.length} not ok`);
if (failures.length) process.exit(1);
