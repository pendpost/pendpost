#!/usr/bin/env node
// test/bluesky-posts-engine.test.mjs - a post on Bluesky is sent once, whole, and as approved. The
// network is a stub that keeps records the way a Bluesky server does: one per key.
import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// The pictures of this test are drawn by ffmpeg, and so is the smaller copy Bluesky gets.
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch {
  console.log('  skip - no ffmpeg on this machine');
  process.exit(0);
}

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bskysend-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
Object.assign(process.env, { PENDPOST_ROOT: WS, PENDPOST_MODE: 'live' });
const env = (id = 'me.example') => fs.writeFileSync(path.join(WS, '.env'), id ? `BLUESKY_IDENTIFIER=${id}\nBLUESKY_APP_PASSWORD=x\nBLUESKY_PDS_URL=https://pds.example\n` : '');
env();
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
const pic = (name, args) => execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', ...args, '-frames:v', '1', path.join(WS, 'data', 'media', name)]);
pic('small.jpg', ['-i', 'color=red:s=300x200']);
pic('huge.jpg', ['-i', 'testsrc2=s=3000x2000,noise=alls=70:allf=t', '-q:v', '1']);
{ // The same small picture, turned on its side by the camera, with the place in its notes.
  const jpg = fs.readFileSync(path.join(WS, 'data', 'media', 'small.jpg'));
  const u16 = (n) => Buffer.from([n >> 8, n & 255]);
  const tiff = Buffer.concat([Buffer.from('MM\0*\0\0\0\x08', 'latin1'), u16(1), u16(0x112), u16(3), Buffer.from([0, 0, 0, 1]), u16(6), u16(0), Buffer.from('\0\0\0\0GPS 47.37 8.54', 'latin1')]);
  const seg = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  fs.writeFileSync(path.join(WS, 'data', 'media', 'phone.jpg'), Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1]), u16(seg.length + 2), seg, jpg.subarray(2)]));
}
fs.writeFileSync(path.join(WS, 'data', 'media', 'not.jpg'), 'words');

const { RUN, cmdPublishDue, newRecordKey } = await import('../scripts/bluesky-social.mjs');
const { postContentHash } = await import('../lib/plans.mjs');
const { cardOf, readLinkCard } = await import('../lib/link-card.mjs');
const { isTransientFailure, isTerminalRefusal, pendingLane } = await import('../lib/publish-hold.mjs');

const records = new Map();
const blobs = [];
let net = {};
const json = (status, body) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const verb = u.pathname.split('/').pop();
  net.calls.push(verb);
  if (net.down) throw new TypeError('fetch failed');
  if (verb === 'com.atproto.server.createSession') return net.login ? json(net.login, { error: 'x' }) : json(200, { accessJwt: 'j', did: `did:plc:${JSON.parse(init.body).identifier.split('.')[0]}` });
  if (verb === 'com.atproto.identity.resolveHandle') return u.searchParams.get('handle') === 'luca.example' ? json(200, { did: 'did:plc:luca' }) : json(400, { error: 'x' });
  if (verb === 'com.atproto.repo.uploadBlob') {
    if (net.upload) return json(net.upload, { message: 'no' });
    blobs.push({ type: init.headers['Content-Type'], bytes: Buffer.from(init.body) });
    return json(200, { blob: { $type: 'blob', ref: { $link: `b${blobs.length}` }, size: init.body.length } });
  }
  const at = (repo, key) => `at://${repo}/app.bsky.feed.post/${key}`;
  if (verb === 'com.atproto.repo.getRecord') {
    if (net.blind && net.calls.filter((c) => c === verb).length >= net.blind) throw new Error('fetch failed');
    const a = at(u.searchParams.get('repo'), u.searchParams.get('rkey'));
    return records.has(a) ? json(200, { uri: a, value: records.get(a) }) : json(400, { error: 'RecordNotFound' });
  }
  assert.equal(verb, 'com.atproto.repo.createRecord');
  if (net.refuse) return json(net.refuse, { error: 'InvalidRequest', message: 'bad' });
  if (net.lose === 'request') throw new Error('fetch failed');
  const b = JSON.parse(init.body);
  const a = at(b.repo, b.rkey);
  if (records.has(a)) return json(500, { error: 'InternalServerError' });
  records.set(a, b.record);
  if (net.crash) throw Object.assign(new Error('crash'), { crash: true });
  if (net.lose === 'answer') throw new Error('socket hang up');
  return json(200, { uri: a, cid: 'c' });
};

const PLAN = path.join(WS, 'plan.json');
const stored = () => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts[0];
const write = (post) => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', posts: [post] }));
const approved = (post) => ({ ...post, approval: 'approved', approvedBetas: ['blueskyPosts'], approvedContentHash: postContentHash(post) });
const seed = (x = {}) => write(approved({ id: 'p', type: 'text', platforms: ['bluesky'], status: 'planned', executionMode: 'fully-scheduled', scheduledAt: '2026-01-01T00:00:00Z', caption: 'Wax works.', ...x }));
const run = async () => { net.calls = []; const n = RUN.results.length; await cmdPublishDue({ plan: PLAN }); return RUN.results.slice(n)[0] || null; };
// The call was cut off a while ago, so it can no longer arrive.
const later = () => { const p = stored(); for (const m of Object.values(p.publishSent || {})) { m.at = '2026-01-01T00:00:00Z'; if (m.lost) m.lost = m.at; } write(p); };
const only = () => { assert.equal(records.size, 1); return [...records.values()][0]; };
beforeEach(() => { records.clear(); blobs.length = 0; net = { calls: [] }; env(); });

test('only a due, approved post that was approved for Bluesky is sent', async () => {
  for (const x of [{ approval: 'draft' }, { approvedBetas: [] }, { editedSinceApproval: true }, { caption: 'changed after' }, { publishHold: { code: 'x' } }, { status: 'posted' }, { blueskyPostId: 'at://x' }, { scheduledAt: '2099-01-01T00:00:00Z' }, { executionMode: 'parked' }]) {
    seed(); write({ ...stored(), ...x });
    assert.equal(await run(), null, JSON.stringify(x));
    assert.deepEqual(net.calls, [], `asked nobody: ${JSON.stringify(x)}`);
  }
});

test('text, language, marks', async () => {
  seed({ caption: 'Shared', bskyCaption: 'Für @luca.example und @nobody.example #Velo', language: 'de-CH' });
  const r = await run();
  assert.ok(r.ok, JSON.stringify(r));
  const rec = only();
  assert.equal(rec.text, 'Für @luca.example und @nobody.example #Velo');
  assert.deepEqual(rec.langs, ['de-CH']);
  assert.deepEqual(rec.facets.map((f) => f.features[0].did || f.features[0].tag), ['did:plc:luca', 'Velo']);
  assert.equal(rec.embed, undefined);
  assert.equal(stored().status, 'posted');
  assert.equal(stored().publishSent, undefined);
  assert.equal(await run(), null);
  assert.equal(records.size, 1);
});

test('pictures: up to four, small enough, turned the right way, without the place, with their description', async () => {
  const items = ['huge.jpg', 'phone.jpg', 'small.jpg', 'small.jpg', 'small.jpg'].map((f) => ({ path: `data/media/${f}` }));
  seed({ type: 'carousel', mediaItems: [items[0], { path: 'data/media/v.mp4' }, ...items.slice(1)], altText: 'A chain', caption: 'See https://alpenrad.example' });
  assert.ok((await run()).ok);
  const e = only().embed;
  assert.equal(e.$type, 'app.bsky.embed.images');
  assert.equal(e.images.length, 4);
  assert.ok(e.images.every((i) => i.alt === 'A chain'));
  assert.ok(blobs.every((b) => b.bytes.length <= 2_000_000 && b.type === 'image/jpeg'));
  assert.deepEqual(e.images[0].aspectRatio, { width: 2000, height: 1333 });
  assert.deepEqual(e.images[1].aspectRatio, { width: 200, height: 300 });
  assert.ok(!blobs[1].bytes.includes('GPS'));
  assert.ok(fs.readFileSync(path.join(WS, 'data', 'media', 'phone.jpg')).includes('GPS'), 'the file in the library is not touched');
});

test('a picture that is gone or is none stops the post before anything is sent', async () => {
  for (const [f, code] of [['nope.jpg', 'media_missing'], ['not.jpg', 'invalid_media']]) {
    seed({ type: 'image', path: `data/media/${f}` });
    assert.equal((await run()).errorCode, code);
    assert.equal(records.size, 0);
    assert.equal(pendingLane(stored()), null);
  }
  seed({ type: 'image', path: 'data/media/small.jpg' }); net.upload = 503;
  assert.ok(isTransientFailure({ ok: false, ...(await run()) }));
  assert.equal(records.size, 0);
});

test('the answer is lost: looked for, and never sent a second time', async () => {
  seed(); net.lose = 'answer';
  assert.ok((await run()).ok);
  assert.equal(records.size, 1);

  records.clear(); seed(); net = { calls: [], lose: 'answer', blind: 1 };
  let r = await run();
  assert.equal(r.errorCode, 'publish_pending_check');
  assert.ok(isTransientFailure(r) && !isTerminalRefusal(r));
  assert.equal(pendingLane(stored()), 'bluesky');
  net.lose = null;
  r = await run();
  assert.equal(r.errorCode, 'publish_pending_check', 'while nobody can look, nothing is sent');
  assert.ok(!net.calls.includes('com.atproto.repo.createRecord'));
  net.blind = 0;
  assert.ok((await run()).ok);
  assert.equal(records.size, 1);
  assert.equal(pendingLane(stored()), null);
});

test('a crash between the post and the plan, and one before the post', async () => {
  seed(); net.lose = 'answer'; net.blind = 1;
  await run();
  net = { calls: [] };
  assert.ok((await run()).ok);
  assert.equal(records.size, 1);
  seed(); records.clear();
  const ref = { rkey: newRecordKey(), did: 'did:plc:me' };
  write({ ...stored(), blueskyRecord: { ...ref, at: '2026-01-01T00:00:00Z' }, publishSent: { blueskyPostId: { lane: 'bluesky', at: new Date().toISOString(), ref } } });
  assert.equal((await run()).errorCode, 'publish_pending_check', 'the call may still be on its way');
  assert.equal(records.size, 0);
  later();
  assert.ok((await run()).ok, 'the mark was written, the post never left');
  assert.deepEqual([...records.keys()].map((k) => k.split('/').pop()), [ref.rkey], 'under the same key');
});

test('edited or connected to another account after a lost answer: the owner decides, nothing goes out by itself', async () => {
  seed(); net.lose = 'answer'; net.blind = 1; await run(); net = { calls: [] };
  const lost = stored();
  write(approved({ ...lost, caption: 'Wax works well.' }));
  let r = await run();
  assert.equal(r.errorCode, 'publish_unconfirmed');
  assert.match(r.errorMessage, /earlier version/);
  assert.equal(records.size, 1);
  const released = stored(); delete released.publishSent; write(released);
  assert.equal((await run()).errorCode, 'publish_unconfirmed', 'Try again while the old one still stands there');
  records.clear(); // he deleted it there
  assert.ok((await run()).ok);
  assert.equal(only().text, 'Wax works well.');

  // The same words with something else under them is another post too.
  records.clear(); seed(); net.lose = 'answer'; net.blind = 1; await run(); net = { calls: [] };
  write(approved({ ...stored(), altText: 'Another picture' }));
  r = await run();
  assert.equal(r.errorCode, 'publish_unconfirmed');
  assert.match(r.errorMessage, /another picture or link/);
  assert.equal(records.size, 1);

  records.clear(); write(lost); env('other.example');
  r = await run();
  assert.equal(r.errorCode, 'publish_unconfirmed');
  assert.equal(records.size, 0);
  write({ ...lost, publishSent: undefined });
  assert.ok((await run()).ok, 'he looked and said it is not there');
});

test('a clear no is a no', async () => {
  seed(); net.refuse = 400;
  let r = await run();
  assert.equal(r.errorCode, 'engine_failure');
  assert.equal(pendingLane(stored()), null);
  net = { calls: [], lose: 'request' }; seed();
  r = await run();
  assert.ok(isTransientFailure(r));
  assert.equal(records.size, 0);
  net = { calls: [], login: 401 }; env('third.example'); seed();
  assert.equal((await run()).errorCode, 'needs_scope');
  net = { calls: [], down: true };
  assert.ok(isTransientFailure(await run()), 'no network at all is not a withdrawn password');
  env('');
  assert.equal((await run()).errorCode, 'not_connected');
  env(); net = { calls: [] }; seed({ caption: 'a'.repeat(301) });
  assert.equal((await run()).errorCode, 'invalid_content');
  seed({ type: 'reel', path: 'data/media/v.mp4' });
  assert.equal((await run()).errorCode, 'invalid_content');
  assert.equal(records.size, 0);
});

test('two posts with the same id in two campaigns have two keys', async () => {
  seed(); await run(); seed({ caption: 'Other campaign' }); await run();
  assert.equal(records.size, 2);
  const keys = new Set(Array.from({ length: 200 }, () => newRecordKey()));
  assert.ok(keys.size > 195 && [...keys].every((k) => /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(k)));
});

test('the card: the words of the page, as plain text, and no private address', async () => {
  const page = '<html><head><title>Plain &amp; simple</title><meta content="Winter&#39;s <b>service</b>" property="og:title"><meta name="description" content="At Alpenrad"><meta property="og:image" content="/pic.jpg"></head>';
  assert.deepEqual(cardOf(page, 'https://alpenrad.example/a'), { title: "Winter's <b>service</b>", description: 'At Alpenrad', image: 'https://alpenrad.example/pic.jpg' });
  assert.equal(cardOf('<title>Only this</title>', 'https://a.example').title, 'Only this');
  const t = Date.now();
  cardOf(`<meta ${'a="b" '.repeat(60000)}`, 'https://a.example');
  assert.ok(Date.now() - t < 1000, 'a page made to be slow is not slow');
  let asked = 0;
  const srv = http.createServer((q, s) => { asked += 1; s.end(page); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const { port } = srv.address();
  const bare = await readLinkCard(`http://127.0.0.1:${port}/`);
  srv.close();
  assert.deepEqual([asked, bare.title, bare.read], [0, '127.0.0.1', false]);
  const seam = { resolve: async () => ['93.184.216.34'], get: async () => ({ status: 200, header: () => null, body: page }) };
  assert.equal((await readLinkCard('https://alpenrad.example/a', { seam })).title, "Winter's <b>service</b>");
});

test('a link without a picture gets a card, also when the page does not answer', async () => {
  seed({ caption: 'See https://127.0.0.1/guide' });
  assert.ok((await run()).ok);
  assert.deepEqual(only().embed, { $type: 'app.bsky.embed.external', external: { uri: 'https://127.0.0.1/guide', title: '127.0.0.1', description: '' } });
  records.clear(); seed({ caption: 'See https://127.0.0.1/guide', bskyCard: false });
  await run();
  assert.equal(only().embed, undefined);
  assert.equal(only().facets.length, 1);
});

test('"It is there" answers the question for Bluesky alone, and the other network goes on', async () => {
  const { markPosted } = await import('../lib/writes.mjs');
  const { loadPlanStore } = await import('../lib/plans.mjs');
  fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'plan.json', active: true }] }));
  seed();
  const dto = () => loadPlanStore().campaigns.flatMap((c) => c.posts).find((p) => p.id === stored().id);
  const record = { rkey: newRecordKey(), did: 'did:plc:me', at: '2026-01-01T00:00:00Z' };
  write({ ...stored(), platforms: ['telegram', 'bluesky'], blueskyRecord: record, publishSent: { blueskyPostId: { lane: 'bluesky', at: '2026-01-01T00:00:00Z', ref: record } }, publishHold: { lane: 'bluesky', code: 'publish_unconfirmed', message: 'x', at: '2026-01-01T00:00:00Z' } });
  assert.equal(dto().lookUrl, `https://bsky.app/profile/did:plc:me/post/${record.rkey}`, 'the address to look at');
  const r = await markPosted({ campaign: dto().campaign, postId: stored().id, actor: 'owner', platform: 'bluesky', externalUrl: dto().lookUrl });
  assert.ok(r.ok, r.message);
  assert.deepEqual(r.pendingPlatforms, ['telegram']);
  assert.equal(stored().publishHold, null);
  assert.equal(pendingLane(stored()), null);
  assert.equal(stored().status, 'planned');
});

test('the account shows only while the beta is on, and never an email address', async () => {
  const { accountStatus } = await import('../lib/accounts.mjs');
  const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
  const flip = (on) => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { blueskyPosts: on } } }, [CONFIG_OWNER_ACTION]: true });
  flip(false); env();
  assert.equal(accountStatus().bluesky, undefined);
  flip(true);
  assert.equal(accountStatus().bluesky.authenticated, true);
  assert.equal(accountStatus().bluesky.handle, 'me.example');
  env('me@mail.example');
  assert.equal(accountStatus().bluesky.handle, '');
  env('');
  assert.equal(accountStatus().bluesky.authenticated, false);
});
