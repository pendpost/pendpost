#!/usr/bin/env node
// test/planner-faces.test.mjs - what the Studio and agents ask the slot rules over REST and MCP, and
// the plan as a calendar file (docs/ux/calendar-frame.md, N5, V, K3, X).
import assert from 'node:assert/strict';
import test, { beforeEach, after } from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-faces-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_HOST;
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
initMultiClient();
const PLANS = path.join(clientRoot('default'), 'data/plans');
const DAY = 86_400_000;
const day = new Date(); day.setUTCHours(0, 0, 0, 0);
const at = (d, hh = 9, mm = 0) => new Date(day.getTime() + d * DAY + hh * 3_600_000 + mm * 60_000).toISOString();
const ymd = (d) => at(d).slice(0, 10);
const post = (id, scheduledAt, over = {}) => ({ id, type: 'text', platforms: ['x'], caption: `Post ${id}`, scheduledAt, executionMode: 'fully-scheduled', status: 'planned', approval: 'draft', createdBy: 'owner', ...over });
function seed(campaigns, manifest = {}) {
  fs.rmSync(PLANS, { recursive: true, force: true });
  fs.mkdirSync(PLANS, { recursive: true });
  fs.writeFileSync(path.join(PLANS, 'active-plans.json'), JSON.stringify({ plans: Object.keys(campaigns).map((id) => ({ id, path: `data/plans/${id}.json`, active: true, ...manifest[id] })) }));
  for (const [id, posts] of Object.entries(campaigns)) fs.writeFileSync(path.join(PLANS, `${id}.json`), JSON.stringify({ campaign: id, timezone: 'UTC', posts }));
}
fs.mkdirSync(PLANS, { recursive: true });
const { handleApi } = await import('../lib/api.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { withClient } = await import('../lib/context.mjs');
const { clearPlanStoreCache } = await import('../lib/plans.mjs');
const { loadState } = await import('../lib/state.mjs');
const { getConfig, setConfig } = await import('../lib/config.mjs');
const { buildCalendar, calendarEntries } = await import('../lib/ics.mjs');
const { STUDIO_TOKEN_HEADER, studioToken } = await import('../lib/studio-token.mjs');
const server = http.createServer((req, res) => handleApi(req, res, new URL(req.url, 'http://127.0.0.1')));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type'), text: await r.text() }; };
const json = async (p) => JSON.parse((await get(p)).text);
const send = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', [STUDIO_TOKEN_HEADER]: studioToken() }, body: JSON.stringify(body) }); return r.json(); };
const planner = (p) => { const r = withClient(clientRoot('default'), () => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { planner: p } } })); assert.ok(r.ok, r.message); };
const lines = (ics) => ics.replace(/\r\n /g, '').split('\r\n');
const events = (ics) => lines(ics).filter((l) => l.startsWith('SUMMARY:')).map((l) => l.slice(8));
const nines = () => [post('h1', at(-3), { status: 'posted', xPostId: '1' }), post('h2', at(-2), { status: 'posted', xPostId: '2' })];
beforeEach(() => { clearPlanStoreCache(); withClient(clientRoot('default'), () => { delete loadState().clashKept; }); });
after(() => { server.close(); fs.rmSync(WS, { recursive: true, force: true }); });

test('N1/V: the next slot and the times of a day', async () => {
  seed({ a: nines(), b: [post('b1', at(2))] });
  const r = await json(`/api/slots?campaign=a&platforms=x&after=${at(1, 10)}&date=${ymd(2)}`);
  assert.equal(r.at, at(3)); assert.equal(r.source, 'campaign'); assert.equal(r.timeZone, 'UTC');
  assert.deepEqual(r.slots.map((s) => [s.at, s.taken?.postId || null]), [[at(2), 'b1']]);
  assert.equal((await json(`/api/slots?campaign=b&postId=b1&after=${at(1, 10)}`)).at, at(2), 'its own time is not in its way');
  assert.equal((await json('/api/slots?campaign=nope')).code, 'unknown_campaign');
  assert.equal((await json('/api/slots?campaign=a&postId=nope')).code, 'unknown_post');
  assert.equal((await json('/api/slots?date=2026-02-31')).code, 'invalid_input');
  assert.equal((await json('/api/slots?date=2026-02-20&days=400')).code, 'invalid_input');
});

test('K1: the answer names who holds the picked time, before the post exists', async () => {
  seed({ a: nines(), b: [post('b1', at(2)), post('b2', at(2), { platforms: ['linkedin'] })] });
  const ask = (q) => json(`/api/slots?campaign=a&platforms=x&${q}`);
  assert.deepEqual((await ask(`after=${at(2)}`)).clash.map((c) => [c.campaign, c.postId, c.platforms]), [['b', 'b1', ['x']]]);
  assert.deepEqual((await ask(`after=${at(2, 9, 1)}`)).clash, []);
  assert.equal((await json(`/api/slots?campaign=b&postId=b1&after=${at(2)}`)).clash.length, 0, 'a post never clashes with itself');
  assert.equal('clash' in await ask(''), false);
  planner({ warnClash: false });
  assert.equal('clash' in await ask(`after=${at(2)}`), false);
  planner({ warnClash: true });
});

test('N4: where many posts would go; nothing is written', async () => {
  seed({ a: [...nines(), post('p', at(20)), post('q', at(21)), post('gone', at(-1), { status: 'posted', xPostId: '3' })] });
  const before = fs.readFileSync(path.join(PLANS, 'a.json'), 'utf8');
  const posts = ['p', 'q', 'gone'].map((postId) => ({ campaign: 'a', postId }));
  const r = await send('/api/slots/moves', { posts, mode: 'days', days: 2 });
  assert.deepEqual(r.moves.map((m) => m.scheduledAt), [at(22), at(23)]);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['posted']);
  const d = await send('/api/slots/moves', { posts: posts.slice(0, 2), mode: 'date', date: ymd(9) });
  assert.equal(d.moves.length, 2); assert.notEqual(d.moves[0].scheduledAt, d.moves[1].scheduledAt); assert.equal(d.spread, 1);
  assert.equal((await send('/api/slots/moves', { posts: [] })).code, 'invalid_input');
  assert.equal(fs.readFileSync(path.join(PLANS, 'a.json'), 'utf8'), before);
});

test('K3: "Keep both" ends the warning for this pair only', async () => {
  seed({ a: [post('p', at(5)), post('q', at(5)), post('r', at(6))] });
  const clash = async () => (await json('/api/plans/a')).posts.find((p) => p.id === 'p').clash;
  assert.equal((await clash())?.[0].postId, 'q');
  assert.equal((await send('/api/slots/keep', { campaign: 'a', postId: 'p', other: { campaign: 'a', postId: 'r' }, actor: 'owner' })).code, 'invalid_input');
  assert.equal((await send('/api/slots/keep', { campaign: 'a', postId: 'p', other: { campaign: 'a', postId: 'q' } })).code, 'invalid_input');
  assert.ok((await send('/api/slots/keep', { campaign: 'a', postId: 'p', other: { campaign: 'a', postId: 'q' }, actor: 'owner' })).ok);
  clearPlanStoreCache();
  assert.equal(await clash() || null, null);
});

const book = () => ({
  a: [
    post('ok', at(3), { approval: 'approved', caption: 'Erste Zeile, mit Komma; und mehr\nZweite Zeile' }), post('draft', at(4)),
    post('paused', at(4), { executionMode: 'parked' }), post('no', at(4), { approval: 'rejected' }),
    post('old', at(-100), { status: 'posted', xPostId: '1' }), post('done', at(-2), { status: 'posted', xPostId: '2' }),
    post('t2', at(3), { xReplyTo: 'ok', approval: 'approved' }),
  ],
  inside: [post('secret', at(3), { approval: 'approved' })],
});

test('X: the address follows the plan and shows what goes out', async () => {
  seed(book(), { inside: { internal: true } });
  const r = await get('/api/calendar.ics');
  assert.equal(r.status, 200); assert.match(r.type, /^text\/calendar/);
  assert.deepEqual(events(r.text), ['X: Post done', 'X: Erste Zeile\\, mit Komma\\; und mehr', 'X: Post draft (Draft)']);
  assert.ok(r.text.split('\r\n').every((l) => Buffer.byteLength(l) <= 75) && r.text.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!r.text.includes('Zweite Zeile'), 'the whole text only when the setting says so');
  const all = lines(r.text);
  assert.equal(all.filter((l) => l === 'TRANSP:TRANSPARENT').length, 3);
  assert.equal(new Set(all.filter((l) => l.startsWith('UID:'))).size, 3);
  assert.deepEqual(events((await get('/api/calendar.ics?drafts=0')).text).length, 2);
  planner({ calendarDrafts: false, calendarEntry: 'full' });
  const full = lines((await get('/api/calendar.ics')).text);
  assert.ok(full.some((l) => l.includes('und mehr\\nZweite Zeile\\n\\nApproved')));
  assert.equal(full.filter((l) => l.startsWith('SUMMARY')).length, 2);
  assert.equal(events((await get('/api/calendar.ics?drafts=1')).text).length, 3, 'the switch in the menu wins over the setting');
  planner({ calendarDrafts: true, calendarEntry: 'short' });
});

test('X1.3, X2.1: not reachable from outside, and nothing planned says so', async () => {
  seed(book(), { inside: { internal: true } });
  const local = await json('/api/calendar');
  assert.match(local.address, /^http:\/\/127\.0\.0\.1:\d+\/api\/calendar\.ics\?clientId=/);
  assert.deepEqual([local.posts, local.drafts], [2, 1]);
  process.env.PENDPOST_HOST = '0.0.0.0';
  try {
    assert.equal((await json('/api/calendar')).address, null);
    assert.equal((await get('/api/calendar.ics')).status, 403);
    process.env.PENDPOST_AUTH_TOKEN = 'synthetic';
    assert.equal((await get('/api/calendar.ics')).status, 200, 'behind the sign-in the Studio still fetches the file');
    assert.equal((await json('/api/calendar')).address, null);
  } finally { delete process.env.PENDPOST_HOST; delete process.env.PENDPOST_AUTH_TOKEN; }
  seed({ a: [] }); clearPlanStoreCache();
  assert.equal((await json('/api/calendar')).posts, 0);
});

test('X4: a file any reader takes', () => {
  const c = [{ id: 'a', posts: [post('e', at(1), { caption: `${'Grüezi 🎿 '.repeat(20)}\u0007`, platforms: ['x', 'linkedin'] })] }];
  const ics = buildCalendar(calendarEntries(c), { name: 'Test', projectId: 'p', full: true, t: (k) => k });
  assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75) && !ics.includes('\u0007') && !ics.includes('\ufffd'));
  assert.ok(lines(ics).some((l) => l.includes('Grüezi 🎿 '.repeat(15))), 'unfolding gives the text back');
  assert.ok(lines(ics).some((l) => l.startsWith('SUMMARY:platform.x\\, platform.linkedin: Grüezi')));
  assert.ok(lines(ics).includes(`DTSTART:${at(1).replace(/[-:]|\.\d{3}/g, '')}`));
});

test('X: a thread is one entry, and what still waits of it stays in the calendar', async () => {
  const { calendarEntries } = await import('../lib/ics.mjs');
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  const part = (id, xReplyTo, status = 'planned') => ({ id, platforms: ['x'], caption: id, scheduledAt: soon, status, approval: 'approved', ...(xReplyTo ? { xReplyTo } : {}) });
  const ids = (posts) => calendarEntries([{ id: 'a', posts }]).map((e) => e.post.id);
  assert.deepEqual(ids([part('1'), part('2', '1'), part('3', '2')]), ['1']);
  assert.deepEqual(ids([part('1', null, 'posted'), part('2', '1'), part('3', '2')]), ['1', '2']);
  assert.deepEqual(ids([part('1', null, 'posted'), part('2', '1', 'posted')]), ['1']);
});

test('the same over MCP', async () => {
  seed({ a: nines(), b: [post('p', at(5)), post('q', at(5))] });
  const call = async (name, args) => { const { result: r } = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); return r.structuredContent || JSON.parse(r.content[0].text); };
  assert.equal((await call('plan_next_slot', { campaign: 'a' })).ok, true);
  assert.equal((await call('plan_next_slot', { posts: [{ campaign: 'b', postId: 'q' }], mode: 'days', days: 1 })).moves[0].scheduledAt, at(6));
  assert.ok((await call('plan_keep_both', { campaign: 'b', postId: 'p', other: { campaign: 'b', postId: 'q' }, actor: 'agent:x' })).ok);
  const c = await call('plan_calendar', { file: true });
  assert.equal(events(c.file).length, 4);
  assert.equal((await call('campaign_create', { name: 'Grüne Woche', actor: 'agent:x' })).campaign?.id, 'gruene-woche');
  const again = await call('campaign_create', { name: 'Grüne Woche', actor: 'agent:x' });
  assert.equal((again.error || again).campaign?.id, 'gruene-woche');
  const check = await call('campaign_set_active', { id: 'b', active: false, check: true, actor: 'agent:x' });
  assert.equal(check.check, true);
});
