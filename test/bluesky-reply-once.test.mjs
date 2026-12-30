#!/usr/bin/env node
// test/bluesky-reply-once.test.mjs - a Bluesky reply whose answer is lost is not sent a second time,
// and its links can be clicked (r1-repairs, 18 and 19). The network is a stub that keeps records the
// way a Bluesky server does: one per key, a second one under the same key is refused.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bsky-once-'));
Object.assign(process.env, { PENDPOST_ROOT: WS, PENDPOST_MODE: 'live' });
fs.writeFileSync(path.join(WS, '.env'), 'BLUESKY_IDENTIFIER=me.example\nBLUESKY_APP_PASSWORD=x\nBLUESKY_PDS_URL=https://pds.example\n');
const { RUN, cmdPublishDue, linkFacets, replyRecordKey } = await import('../scripts/bluesky-social.mjs');

const records = new Map(); // key or a random one -> record
let lose = null; // 'answer': stored but the connection breaks. 'request': never arrives.
let blind = false; // getRecord does not answer either
const json = (status, body) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const verb = u.pathname.split('/').pop();
  if (verb === 'com.atproto.server.createSession') return json(200, { accessJwt: 'j', did: 'did:plc:me' });
  if (verb === 'app.bsky.feed.getPosts') return json(200, { posts: [{ uri: u.searchParams.get('uris'), cid: 'cid1', record: {} }] });
  if (verb === 'com.atproto.repo.getRecord') {
    if (blind) throw new Error('fetch failed');
    const key = u.searchParams.get('rkey');
    return records.has(key) ? json(200, { uri: `at://did:plc:me/app.bsky.feed.post/${key}`, value: records.get(key) }) : json(400, { error: 'RecordNotFound' });
  }
  assert.equal(verb, 'com.atproto.repo.createRecord');
  if (lose === 'request') throw new Error('fetch failed');
  const body = JSON.parse(init.body);
  const key = body.rkey || `random-${records.size}`;
  if (records.has(key)) return json(500, { error: 'InternalServerError' });
  records.set(key, body.record);
  if (lose === 'answer') throw new Error('socket hang up');
  return json(200, { uri: `at://did:plc:me/app.bsky.feed.post/${key}`, cid: 'c' });
};
const PLAN = path.join(WS, 'plan.json');
const ID = 'radar-bluesky-mjr2k1abzz';
const seed = (x = {}) => { records.clear(); RUN.results.length = 0; lose = null; blind = false; fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', posts: [{ id: ID, type: 'text', platforms: ['bluesky'], approval: 'approved', status: 'planned', executionMode: 'fully-scheduled', scheduledAt: '2026-01-01T00:00:00Z', caption: 'Wax works.', radarReplyTo: { source: 'bluesky', externalId: 'at://did:plc:ann/app.bsky.feed.post/1', url: 'https://bsky.app/x' }, ...x }] })); };
const stored = () => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts[0];
const run = async () => { await cmdPublishDue({ plan: PLAN }); return RUN.results.at(-1); };

try {
  seed(); lose = 'answer';
  ok((await run()).ok && records.size === 1 && stored().status === 'posted', 'the answer is lost, the reply is found under its key and counts as sent');
  ok(stored().blueskyPostId === `at://did:plc:me/app.bsky.feed.post/${replyRecordKey(ID)}`, 'with its real address');
  seed(); lose = 'answer'; blind = true;
  ok((await run()).ok === false && records.size === 1, 'nothing answers any more: it counts as failed for now');
  lose = null; blind = false;
  ok((await run()).ok && records.size === 1 && stored().status === 'posted', 'the next try finds it and sends nothing');
  seed(); lose = 'answer'; blind = true; await run(); lose = null;
  ok((await run()).ok === false && records.size === 1, 'even when nobody can look, the server refuses a second one under the same key');
  seed(); lose = 'request';
  ok((await run()).ok === false && records.size === 0, 'a request that never arrived is a failure');
  lose = null;
  ok((await run()).ok && records.size === 1, 'and the next try sends it');

  const key = replyRecordKey(ID);
  ok(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(key) && key === replyRecordKey(ID), `the key is a valid TID and always the same (${key})`);
  ok(new Set(['a', 'b', 'radar-bluesky-mjr2k1abzy', ID].map(replyRecordKey)).size === 4, 'another post has another key');
  ok(['a', 'x'.repeat(80), 'radar-bluesky-zzzzzzzzzz', ''].every((id) => /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(replyRecordKey(id))), 'any post id gives a valid key');

  // ---- 19: links ----
  const links = (text) => linkFacets(text).map((f) => [f.features[0].uri, Buffer.from(text).subarray(f.index.byteStart, f.index.byteEnd).toString()]);
  const text = 'Für Öl 🌲: https://example.com/a?b=1. Und (https://example.org/x_(y)), fertig.';
  ok(JSON.stringify(links(text)) === JSON.stringify([['https://example.com/a?b=1', 'https://example.com/a?b=1'], ['https://example.org/x_(y)', 'https://example.org/x_(y)']]), `umlauts, a picture sign and brackets: the marks sit on the bytes of the address (${JSON.stringify(links(text))})`);
  ok(linkFacets('no link, example.com neither').length === 0, 'no address, no mark');
  seed({ caption: 'See https://example.com/guide' }); await run();
  const sent = [...records.values()][0];
  ok(sent.facets?.[0].features[0].$type === 'app.bsky.richtext.facet#link' && sent.facets[0].index.byteStart === 4, 'the reply carries the mark');
  seed(); await run();
  ok(!('facets' in [...records.values()][0]), 'a reply without a link stays as it was');
  console.log(`[bluesky-reply-once] OK (${pass} assertions).`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
