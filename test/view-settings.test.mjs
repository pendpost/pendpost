#!/usr/bin/env node
// test/view-settings.test.mjs - what a user sees on the numbers page (lib/view-settings.mjs), the
// table as a file (lib/numbers-table.mjs), and both over HTTP and MCP.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-view-'));
process.env.PENDPOST_ROOT = WS; process.env.PENDPOST_MODE = 'mock';
let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const same = (a, b, m) => { const x = JSON.stringify(a); const y = JSON.stringify(b); ok(x === y, `${m}${x === y ? '' : ` (${x}, wanted ${y})`}`); };
const V = await import('../lib/view-settings.mjs');
const FILE = path.join(WS, 'data', 'view-settings.json');
const on = (r) => Object.entries(r.sections).filter(([, v]) => v).map(([k]) => k);
const FIRST = ['answer', 'networks', 'best', 'posts', 'audience', 'digest'];

try {
  same([on(V.getViewSettings()), V.getViewSettings().period, V.getViewSettings().first], [FIRST, '30', 'views'], 'at first: what you published, 30 days, views');
  ok(!fs.existsSync(FILE), 'reading writes nothing');
  V.setViewSettings({ sections: { tiles: true } }); V.setViewSettings({ sections: { posts: false } }); const r = V.setViewSettings({ period: '90' });
  same([on(r), r.period], [['answer', 'networks', 'best', 'tiles', 'audience', 'digest'], '90'], 'two windows: each write changes what it names, the rest stays');
  same(JSON.parse(fs.readFileSync(FILE, 'utf8')).users.owner.numbers, { sections: { tiles: true, posts: false }, period: '90' }, 'only what was changed is stored, under a user');
  for (const bad of [{ page: 'x' }, { page: 'constructor' }, { sections: { nope: true } }, { sections: { tiles: 'yes' } }, { sections: [] }, { period: '31' }, { first: 'likes' }, { colour: 1 }]) same(V.setViewSettings(bad).code, 'invalid_input', `refused: ${JSON.stringify(bad)}`);
  same(on(V.setViewSettings({ sections: Object.fromEntries(Object.keys(V.NUMBERS_SECTIONS).map((k) => [k, false])) })), [], 'everything can be off');
  const doc = JSON.parse(fs.readFileSync(FILE, 'utf8')); doc.users.owner.numbers.sections.future = true; doc.users.anna = { numbers: {} }; fs.writeFileSync(FILE, JSON.stringify(doc));
  ok(!('future' in V.getViewSettings().sections), 'a section this version does not know is not shown');
  const back = V.setViewSettings({ reset: true });
  same([on(back), back.period], [FIRST, '90'], 'back to the default: the sections, not the period');
  const kept = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  same([kept.users.owner.numbers.sections, Object.keys(kept.users)], [{ future: true }, ['owner', 'anna']], 'and nothing of a newer version or another user is lost');
  fs.writeFileSync(FILE, '{ broken'); same(on(V.getViewSettings()), FIRST, 'a broken file opens the page as at first');
  ok(fs.readdirSync(path.join(WS, 'data')).some((f) => f.includes('corrupt')), 'and is put aside');
  fs.writeFileSync(FILE, JSON.stringify({ v: 2, users: {} })); same(V.setViewSettings({ period: '7' }).error, 'not_stored', 'a file of a newer pendpost is left alone, and it says so');
  fs.rmSync(FILE); fs.mkdirSync(FILE); same(V.setViewSettings({ period: '7' }).error, 'not_stored', 'cannot be stored: said, not swallowed'); fs.rmdirSync(FILE);
  V.setViewSettings({ sections: { table: true } }); const snap = V.snapshotViewSettings();
  ok(!V.bringBackViewSettings(snap), 'a backup does not write over settings that are here'); fs.rmSync(FILE);
  ok(V.bringBackViewSettings(snap) && V.getViewSettings().sections.table, 'on a new computer it brings them back');

  // ---- the table
  const { withClient } = await import('../lib/context.mjs'); const ROOT = path.join(WS, 'data', 'clients', 'default');
  fs.mkdirSync(path.join(ROOT, 'data', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: true }] }));
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const posts = [{ id: 'a', type: 'image', title: '=SUM(A1)', platforms: ['facebook'], fbPostId: '1', postedAt: ago(20) }, { id: 'b', type: 'text', caption: 'Zwei\nZeilen', platforms: ['reddit'], redditPostId: '2', postedAt: ago(1) }];
  fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'c.json'), JSON.stringify({ campaign: 'c', name: 'Winter', posts: posts.map((p) => ({ status: 'posted', scheduledAt: p.postedAt, ...p })) }));
  fs.writeFileSync(path.join(ROOT, 'state.json'), JSON.stringify({ insights: { data: { 'c/a/facebook': { campaign: 'c', postId: 'a', platform: 'facebook', metrics: { views: 0, likes: 3 }, fetchedAt: ago(0.5), history: [] } } } }));
  const { handleApi } = await import('../lib/api.mjs'); const { handleMcp } = await import('../lib/mcp.mjs');
  const Tab = await import('../lib/numbers-table.mjs');
  const T = { ...Tab, saveNumbersTable: (o) => withClient(ROOT, () => Tab.saveNumbersTable(o)) };
  const saved = T.saveNumbersTable({ period: '30' });
  const rows = fs.readFileSync(saved.file).toString('utf16le').slice(1).trim().split('\r\n').map((l) => l.split('\t'));
  const cell = (i, name) => rows[i][rows[0].indexOf(name)];
  same([saved.posts, rows.length, rows.every((x) => x.length === rows[0].length)], [2, 3, true], 'one row per post and network, every row as wide as the head');
  same([cell(1, 'title'), cell(1, 'views so far'), cell(1, 'views after 7 days'), cell(1, 'likes')], ["'=SUM(A1)", '0', '', '3'], 'a real 0 is a 0, a missing number an empty cell, a formula is text');
  ok(/from before pendpost kept/.test(cell(1, 'note')) && /not 7 days old/.test(cell(2, 'note')) && /does not give/.test(cell(2, 'note')), `each empty cell has its reason (${cell(2, 'note')})`);
  const again = T.saveNumbersTable({ period: '30' }); ok(again.file !== saved.file && again.name.endsWith('-2.csv'), 'a file that is there is not replaced');
  same(T.saveNumbersTable({ from: '2020-01-01', to: '2020-01-02' }).error, 'empty', 'nothing to save');
  same(T.saveNumbersTable({ period: '30', dir: path.join(WS, 'gone') }).error, 'failed', 'a folder that is gone');
  ok(T.revealNumbersTable().ok, 'shown in the folder');

  // ---- HTTP and MCP
  const call = (method, url, body) => new Promise((resolve) => {
    const req = { method, url, headers: { 'content-type': 'application/json', host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' }, on(e, f) { if (e === 'data' && body) f(Buffer.from(JSON.stringify(body))); if (e === 'end') setImmediate(f); return this; }, async* [Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); }, destroy() {}, removeListener() {} };
    let status = 200; const res = { setHeader() {}, getHeader() {}, writeHead(s) { status = s; return this; }, end(x) { resolve({ status, body: JSON.parse(String(x || '{}')) }); } };
    handleApi(req, res, new URL(url, 'http://127.0.0.1'));
  });
  let a = await call('GET', '/api/insights?period=30'); same([a.status, a.body.posts.length, a.body.networks.map((n) => n.platform)], [200, 2, ['facebook', 'reddit']], 'GET /api/insights with a period');
  a = await call('GET', '/api/insights'); ok(Array.isArray(a.body.items), 'without one, as before');
  a = await call('GET', '/api/insights?from=2026-13-01&to=2026-13-02'); same([a.status, a.body.code], [400, 'invalid_input'], 'a day that does not exist is refused with the form it needs');
  a = await call('POST', '/api/view-settings', { sections: { tiles: true } }); same([a.status, a.body.sections.tiles], [200, true], 'POST /api/view-settings');
  const tool = async (args) => { let out; const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_insights', arguments: args } })); const { handleRpc } = await import('../lib/mcp.mjs'); out = await handleRpc(JSON.parse(body)); return JSON.parse(out.result.content[0].text); };
  let m = await tool({ period: '30', postsLimit: 1 }); same([m.posts.length, m.postsTotal, 'over' in m.networks[0], m.networks[0].views.state], [1, 2, false, 'before_build'], 'the agent gets the same numbers, and only as many posts as it asks for');
  m = await tool({ course: 'c/a/facebook' }); same(m.course.length, 1, 'and the course of one post'); ok(typeof handleMcp === 'function', 'mcp is there');
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
console.log(`${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
