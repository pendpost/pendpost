#!/usr/bin/env node
// test/bluesky-posts.test.mjs - posts on Bluesky up to the approval: what is off while the switch is
// off, what fits, what an approval covers, and that the cloud never gets such a post. The sending is
// in bluesky-posts-engine.test.mjs.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bskyposts-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
Object.assign(process.env, { PENDPOST_ROOT: WS, PENDPOST_MODE: 'mock' });
const planFile = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
const MEDIA = path.join(WS, 'data', 'media');
fs.mkdirSync(path.dirname(planFile), { recursive: true });
fs.mkdirSync(MEDIA, { recursive: true });
const REPLY = { id: 'reply', type: 'text', platforms: ['bluesky'], status: 'planned', approval: 'draft', executionMode: 'fully-scheduled', scheduledAt: '2026-01-01T00:00:00Z', caption: 'Wax works.', radarReplyTo: { source: 'bluesky', externalId: 'at://did:plc:ann/app.bsky.feed.post/1', url: 'https://bsky.app/profile/ann/post/1' } };
// Written into the file by hand, from before there were posts on Bluesky.
const STRAY = { id: 'stray', type: 'text', platforms: ['bluesky'], status: 'planned', approval: 'approved', executionMode: 'fully-scheduled', scheduledAt: '2026-01-01T00:00:00Z', caption: 'Old.' };
fs.writeFileSync(planFile, JSON.stringify({ campaign: 'c', posts: [REPLY, STRAY] }));
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
fs.writeFileSync(path.join(WS, '.env'), 'BLUESKY_IDENTIFIER=me.example\nBLUESKY_APP_PASSWORD=x\n', { mode: 0o600 });
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) fs.writeFileSync(path.join(MEDIA, `${n}.jpg`), JPG);
fs.writeFileSync(path.join(MEDIA, 'v.mp4'), Buffer.alloc(40));
fs.writeFileSync(path.join(MEDIA, 'w.mp4'), Buffer.alloc(40));

const W = await import('../lib/writes.mjs');
const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { loadPlanStore, clearPlanStoreCache, postContentHash } = await import('../lib/plans.mjs');
const { cloudFiresPost } = await import('../lib/cloud-client.mjs');
const { cloudWithdrawReason, lanesOwed, CLOUD_LANES } = await import('../lib/scheduler.mjs');
const { blueskyLength, blueskyBytes } = await import('../lib/caption.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { blueskyWebUrl, blueskyCardLink, postFacets } = await import('../lib/bluesky-post.mjs');

const beta = (on) => assert.ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { blueskyPosts: on } } }, [CONFIG_OWNER_ACTION]: true }).ok);
const later = () => new Date(Date.now() + 86400000).toISOString();
const raw = (id) => JSON.parse(fs.readFileSync(planFile, 'utf8')).posts.find((p) => p.id === id);
const view = (id) => { clearPlanStoreCache(); return loadPlanStore().campaigns[0].posts.find((p) => p.id === id); };
const create = (post) => W.createPost({ campaign: 'c', actor: 'agent:test', post: { type: 'text', platforms: ['bluesky'], caption: 'Hello', scheduledAt: later(), ...post } });
const edit = (id, fields) => W.updatePost({ campaign: 'c', postId: id, ifRev: view(id).rev, fields, actor: 'owner' });
const approve = (id, more) => W.approvePost({ campaign: 'c', postId: id, actor: 'owner', ...more });
const check = async (id) => (await W.platformValidate({ campaign: 'c', postId: id })).platforms.bluesky;
const codes = (r) => r.problemCodes.map((c) => c?.code);

test('off is off: nothing new for Bluesky, by no way in, and the answer names the switch', async () => {
  const made = await create({ id: 'off1' });
  assert.equal(made.code, 'disabled');
  assert.match(made.message, /posting\.beta\.blueskyPosts/);
  assert.equal(raw('off1'), undefined);
  assert.ok((await create({ id: 'x1', platforms: ['x'] })).ok);
  assert.equal((await edit('x1', { platforms: ['x', 'bluesky'] })).code, 'disabled');
  assert.deepEqual(raw('x1').platforms, ['x']);
  const bulk = await W.bulkWrite({ campaign: 'c', actor: 'agent:test', create: [{ id: 'off2', type: 'text', platforms: ['bluesky'], caption: 'x', scheduledAt: later() }] });
  assert.equal(bulk.results[0].code, 'disabled');
  const rpc = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan_create_post', arguments: { campaign: 'c', actor: 'agent:test', post: { id: 'off3', type: 'text', platforms: ['bluesky'], caption: 'x', scheduledAt: later() } } } });
  assert.match(JSON.stringify(rpc), /disabled/);
  assert.equal(raw('off2') || raw('off3'), undefined);
});

test('an answer from Radar needs no switch, and a stray post from before never goes out', async () => {
  assert.ok((await approve('reply', { late: 'now' })).ok);
  assert.deepEqual(lanesOwed(view('reply')), ['bluesky']);
  assert.equal(raw('reply').approvedBetas, undefined);
  assert.deepEqual(codes(await check('reply')).filter((c) => /bsky|beta/i.test(c)), []);
  for (const on of [false, true]) { beta(on); assert.deepEqual(lanesOwed(view('stray')), [], `switch ${on}`); }
});

test('on: a post goes to Bluesky like to any other network', async () => {
  assert.ok((await create({ id: 'p1', platforms: ['x', 'bluesky'], bskyCaption: 'Short' })).ok);
  assert.equal(raw('p1').bskyCaption, 'Short');
  assert.equal('bskyCard' in raw('p1'), false);
  const r = await check('p1');
  assert.deepEqual(r.problems, []);
  assert.ok((await approve('p1', { force: true })).ok);
  assert.deepEqual(raw('p1').approvedBetas, ['blueskyPosts']);
  assert.ok(lanesOwed(view('p1')).includes('bluesky'));
});

test('what an approval covers: its own text and the card', async () => {
  assert.ok((await edit('p1', { bskyCaption: 'Another' })).ok);
  assert.equal(raw('p1').editedSinceApproval, true);
  assert.ok(!lanesOwed(view('p1')).includes('bluesky'));
  assert.ok((await approve('p1', { force: true })).ok);
  assert.ok((await edit('p1', { bskyCard: false })).ok);
  assert.equal(raw('p1').editedSinceApproval, true);
  assert.equal((await edit('p1', { bskyCard: 'no' })).code, 'invalid_input');
  // A post without them has the fingerprint it had before there was Bluesky.
  const old = { caption: 'a', platforms: ['x'], type: 'text' };
  assert.equal(postContentHash({ ...old, bskyCaption: '', bskyCard: true }), postContentHash(old));
});

test('switched off again: an approved post still goes, an unapproved one says why not', async () => {
  assert.ok((await edit('p1', { bskyCard: null })).ok);
  assert.ok((await approve('p1', { force: true })).ok);
  assert.ok((await create({ id: 'p2', platforms: ['x', 'bluesky'] })).ok);
  beta(false);
  assert.ok(lanesOwed(view('p1')).includes('bluesky'));
  assert.deepEqual(codes(await check('p1')), []);
  assert.deepEqual(codes(await check('p2')), ['validate.betaOff']);
  assert.ok((await edit('p2', { platforms: ['x', 'bluesky'], caption: 'still editable' })).ok);
  assert.ok((await edit('p2', { platforms: ['x'] })).ok);
  assert.equal((await edit('p2', { platforms: ['x', 'bluesky'] })).code, 'disabled');
  beta(true);
});

test('300 characters, counted as a reader sees them', async () => {
  assert.equal(blueskyLength('🇨🇭👩‍👩‍👧é'), 3);
  assert.equal(blueskyLength(' abc '), 3);
  assert.ok((await create({ id: 'long', caption: '🚲'.repeat(300) })).ok);
  assert.deepEqual(codes(await check('long')), []);
  assert.ok((await edit('long', { caption: '🚲'.repeat(312) })).ok);
  const r = await check('long');
  assert.deepEqual(codes(r), ['validate.bskyTooLong']);
  assert.deepEqual(r.problemCodes[0].params, { over: 12, length: 312, max: 300 });
  assert.ok((await edit('long', { bskyCaption: 'Shorter' })).ok);
  assert.deepEqual(codes(await check('long')), []);
  const family = '👩‍👩‍👧‍👦'.repeat(200);
  assert.ok(blueskyBytes(family) > 3000 && blueskyLength(family) === 200);
  assert.ok((await edit('long', { bskyCaption: family })).ok);
  assert.deepEqual(codes(await check('long')), ['validate.bskyTooManyBytes']);
});

test('what kind of post: four pictures, no videos, and it says what stays behind', async () => {
  const media = (...f) => f.map((x) => ({ path: `data/media/${x}` }));
  assert.ok((await create({ id: 'six', type: 'carousel', mediaItems: media('a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg') })).ok);
  let r = await check('six');
  assert.deepEqual(codes(r), []);
  assert.deepEqual(r.warningCodes, [{ code: 'advise.bskyFirstPictures', params: { sent: 4, count: 6 } }]);
  assert.ok((await create({ id: 'mix', type: 'carousel', mediaItems: media('a.jpg', 'v.mp4', 'b.jpg') })).ok);
  r = await check('mix');
  assert.deepEqual([codes(r), r.warningCodes[0].code], [[], 'advise.bskyNoMix']);
  assert.ok((await create({ id: 'vids', type: 'carousel', mediaItems: media('v.mp4', 'w.mp4') })).ok);
  assert.deepEqual(codes(await check('vids')), ['validate.bskyType']);
  assert.ok((await create({ id: 'reel', type: 'reel', path: 'data/media/v.mp4' })).ok);
  assert.ok(codes(await check('reel')).includes('validate.bskyType'));
  assert.ok((await create({ id: 'pic', type: 'image', path: 'data/media/a.jpg' })).ok);
  assert.deepEqual(codes(await check('pic')), []);
  assert.ok((await create({ id: 'none', caption: ' ' })).ok);
  assert.deepEqual(codes(await check('none')), ['validate.bskyTextMissing']);
});

test('not connected is said before the time, with the way to Setup', async () => {
  const env = fs.readFileSync(path.join(WS, '.env'), 'utf8');
  fs.writeFileSync(path.join(WS, '.env'), '');
  const r = await check('pic');
  fs.writeFileSync(path.join(WS, '.env'), env);
  assert.deepEqual([codes(r), r.needsSetup], [['validate.laneNotConnected'], true]);
});

test('the cloud never gets such a post, whatever it says it can do', async () => {
  assert.ok(!CLOUD_LANES.includes('bluesky'));
  const all = [true, true, true, ['instagram', 'facebook', 'linkedin', 'bluesky']];
  assert.equal(cloudFiresPost({ ...view('x1') }, ...all), true);
  assert.equal(cloudFiresPost(view('p1'), ...all), false);
  assert.equal(view('p1').cloudFires, false);
  assert.equal(cloudWithdrawReason({ ...view('p1'), executionMode: 'fully-scheduled' }, 'x'), 'new_part');
});

test('marks, card and the web address', () => {
  const text = 'Für @luca.bsky.social und a@b.ch: #Velo #42 https://alpenrad.example/#wachs';
  const f = postFacets(text, { 'luca.bsky.social': 'did:plc:luca' });
  assert.deepEqual(f.map((x) => Buffer.from(text).subarray(x.index.byteStart, x.index.byteEnd).toString()), ['@luca.bsky.social', '#Velo', 'https://alpenrad.example/#wachs']);
  assert.equal(postFacets('@nobody.example hi').length, 0, 'a name nobody knows stays plain');
  assert.equal(blueskyCardLink({ type: 'text', caption: 'See https://a.example/x.' }), 'https://a.example/x');
  assert.equal(blueskyCardLink({ type: 'text', caption: 'See', link: 'https://b.example' }), 'https://b.example');
  assert.equal(blueskyCardLink({ type: 'text', caption: 'See https://a.example', bskyCard: false }), null);
  assert.equal(blueskyCardLink({ type: 'image', caption: 'See https://a.example' }), null);
  assert.equal(blueskyWebUrl('at://did:plc:me/app.bsky.feed.post/3k'), 'https://bsky.app/profile/did:plc:me/post/3k');
  assert.equal(blueskyWebUrl('mock_bluesky_1'), null);
});
