#!/usr/bin/env node
// test/two-networks-one-post.test.mjs - one post, several networks, this Mac publishes. Each network
// has its own engine, and every engine used to write status "posted" as soon as ITS part was out, so
// the engines after it skipped the post without a word. Real engines, a stubbed network, live mode.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-two-nets-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'live';
const LOG = path.join(WS, 'calls.log');
const STUB = path.join(WS, 'stub.mjs');
fs.writeFileSync(STUB, `import fs from 'node:fs';
globalThis.fetch = async (url, init = {}) => {
  const u = String(url); const method = init.method || 'GET';
  fs.appendFileSync(${JSON.stringify(LOG)}, method + ' ' + new URL(u).host + '\\n');
  const down = fs.existsSync(${JSON.stringify(path.join(WS, 'discord-down'))});
  if (u.includes('discord')) return new Response(JSON.stringify(down ? { message: 'no' } : { id: '555' }), { status: down ? 400 : 200, headers: { 'content-type': 'application/json' } });
  if (u.includes('telegram')) return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('{}', { status: 404 });
};`);
process.env.NODE_OPTIONS = `--import ${STUB}`;
const planFile = path.join(WS, 'data', 'plans', 'two', 'post-plan.json');
fs.mkdirSync(path.dirname(planFile), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'two', path: 'data/plans/two/post-plan.json', active: true }] }));
fs.writeFileSync(path.join(WS, '.env'), 'TELEGRAM_BOT_TOKEN=1:aa\nTELEGRAM_CHANNEL_ID=@example\nDISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/1/x\n', { mode: 0o600 });
const { runDueExclusive } = await import('../lib/scheduler.mjs');
const { postContentHash } = await import('../lib/plans.mjs');
const seed = () => {
  const post = { id: 'p1', type: 'text', platforms: ['telegram', 'discord'], caption: 'Hello both', scheduledAt: new Date(Date.now() - 60000).toISOString(), status: 'planned', executionMode: 'fully-scheduled', approval: 'approved', approvalBy: 'owner', approvalAt: new Date().toISOString() };
  post.approvedContentHash = postContentHash(post);
  fs.writeFileSync(planFile, JSON.stringify({ campaign: 'two', posts: [post] }));
  fs.rmSync(LOG, { force: true });
};
const read = () => JSON.parse(fs.readFileSync(planFile, 'utf8')).posts[0];
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n') : []);

test('both networks get the post, and only then is it posted', async () => {
  seed();
  await runDueExclusive('test');
  const p = read();
  assert.ok(p.tgMessageId && p.dcMessageId, JSON.stringify({ tg: p.tgMessageId, dc: p.dcMessageId, status: p.status, calls: calls() }));
  assert.equal(p.status, 'posted');
  assert.ok(p.postedAt);
});

test('one fails: it alone is tried again, the other never goes out twice', async () => {
  seed();
  fs.writeFileSync(path.join(WS, 'discord-down'), '');
  await runDueExclusive('test');
  assert.ok(read().tgMessageId);
  assert.equal(read().dcMessageId, undefined);
  assert.notEqual(read().status, 'posted');
  fs.rmSync(path.join(WS, 'discord-down'));
  await runDueExclusive('test');
  assert.ok(read().dcMessageId);
  assert.equal(read().status, 'posted');
  assert.equal(calls().filter((c) => c.includes('telegram')).length, 1);
});

test('a post closed on purpose is not opened again, and never sent twice', async () => {
  const { openForLane, settleAfterLane } = await import('../lib/open-lanes.mjs');
  const put = (x) => fs.writeFileSync(planFile, JSON.stringify({ campaign: 'two', posts: [{ id: 'p1', platforms: ['telegram', 'discord', 'x'], ...x }] }));
  // Telegram took it and gave no id: closed for all, also after the next networks had their turn.
  put({ status: 'planned' });
  let before = await openForLane(planFile, 'p1');
  put({ status: 'posted', postedAt: 'T' });
  await settleAfterLane(planFile, 'p1', { before, platforms: ['telegram'] });
  assert.equal(read().status, 'posted');
  before = await openForLane(planFile, 'p1');
  assert.equal(read().status, 'posted');
  await settleAfterLane(planFile, 'p1', { before, platforms: ['discord'] });
  assert.equal(read().status, 'posted');
  assert.equal(read().postedAt, 'T');
  // With an id it opens for the rest.
  put({ status: 'planned' });
  before = await openForLane(planFile, 'p1');
  put({ status: 'posted', postedAt: 'T', tgMessageId: '7' });
  await settleAfterLane(planFile, 'p1', { before, platforms: ['telegram'] });
  assert.equal(read().status, 'planned');
  assert.equal(read().postedAt, undefined);
});

test('a network that holds the post until its time does not close it for the others', async () => {
  const { openForLane, settleAfterLane } = await import('../lib/open-lanes.mjs');
  const later = new Date(Date.now() + 3600_000).toISOString();
  fs.writeFileSync(planFile, JSON.stringify({ campaign: 'two', posts: [{ id: 'p1', platforms: ['youtube', 'mastodon'], status: 'scheduled', ytVideoId: 'v', scheduledAt: later }] }));
  const before = await openForLane(planFile, 'p1');
  assert.equal(before, 'scheduled');
  assert.equal(read().status, 'planned');
  await settleAfterLane(planFile, 'p1', { before, platforms: ['mastodon'] });
  assert.equal(read().status, 'scheduled');
  // The app died between the two: the next run finds "planned" and still puts it right.
  await openForLane(planFile, 'p1');
  const again = await openForLane(planFile, 'p1');
  assert.equal(again, 'planned');
  await settleAfterLane(planFile, 'p1', { before: again, platforms: ['mastodon'] });
  assert.equal(read().status, 'scheduled');
});
