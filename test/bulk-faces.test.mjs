#!/usr/bin/env node
// Posts from a table and one change in many posts, through the two outer faces: the API of the Studio
// and the tools of an agent (docs/ux/s3-bulk-frame.md, B-3, T-22, C-13). The rules themselves are
// tested in import-posts.test.mjs and bulk-edit.test.mjs.
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bulkfaces-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const CLIENT = path.join(WS, 'data/clients/default');
const PLAN = path.join(CLIENT, 'data/plans/c/post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(CLIENT, 'data/plans/active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
const config = (beta) => fs.writeFileSync(path.join(CLIENT, 'config.json'), JSON.stringify({ defaultTimezone: 'Europe/Zurich', beta }));
const T = new Date(Date.now() + 9 * 86_400_000).toISOString();
const seed = () => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', timezone: 'Europe/Zurich', posts: ['a', 'b'].map((id) => ({ id, type: 'text', platforms: ['x'], scheduledAt: T, caption: `Sale ${id}`, status: 'planned', approval: 'draft' })) }));
const posts = () => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts;
const Y = new Date().getUTCFullYear() + 2;
let server;
try {
  const { handleRpc, TOOLS } = await import('../lib/mcp.mjs');
  const { handleApi } = await import('../lib/api.mjs');
  const { approvePost } = await import('../lib/writes.mjs');
  const { withClient } = await import('../lib/context.mjs');
  const { beginFixFence, endFixFence } = await import('../lib/agent-runner.mjs');
  const { CORE_TOOLS, TOOLSET_GROUPS } = await import('../lib/toolsets.mjs');
  const call = async (name, args) => { const r = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { actor: 'agent:claude', ...args } } })).result; const text = r.content[0].text; let json = null; try { json = JSON.parse(text); } catch { /* an error line */ } return { error: r.isError === true, text, json }; };
  server = http.createServer((req, res) => handleApi(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const rest = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  const rows = [{ date: `${Y}-06-01`, time: '09:00', network: 'x', text: 'From a row' }, { date: 'soon', network: 'x', text: 'Bad date' }];
  const edit = { postIds: ['a', 'b'], replace: { find: 'sale', with: 'offer' } };

  // B-3: both switches off
  seed(); config({});
  ok(/disabled/.test((await call('plan_import', { campaign: 'c', rows })).text) && /disabled/.test((await call('plan_bulk_write', { campaign: 'c', edit })).text), 'an agent that calls them while they are off gets "disabled"');
  ok((await rest('/api/import', { campaign: 'c', table: 'x', actor: 'owner' })).json.code === 'disabled' && (await rest('/api/bulk-edit', { posts: [{ campaign: 'c', postId: 'a' }], edit: { append: 'x' }, actor: 'owner' })).json.code === 'disabled', 'so does the Studio');
  ok(!(await call('plan_bulk_write', { campaign: 'c', move: [{ postId: 'a', scheduledAt: T }] })).error, 'moving many goes on working');
  config({ bulkImport: true, bulkEdit: true });

  // T-22
  const c1 = await call('plan_import', { campaign: 'c', rows, check: true });
  ok(c1.json.counts.add === 1 && c1.json.rows[1].n === 2 && c1.json.rows[1].faults[0].code === 'date' && c1.json.rows[0].text === undefined && posts().length === 2, 'check: every fault with its row number, short, and nothing is written');
  const w1 = await call('plan_import', { campaign: 'c', rows, mark: c1.json.mark });
  ok(w1.json.added.length === 1 && posts().at(-1).approval === 'draft' && posts().at(-1).createdBy === 'agent:claude', 'then the good row is a draft of the agent');
  ok((await call('plan_import', { campaign: 'c', file: '/etc/hosts' })).error && (await call('plan_import', { campaign: 'c', file: 'config.json' })).error, 'a file outside, or one that is no table, is refused');
  ok((await call('plan_import', { undo: w1.json.importId })).json.removed.length === 1 && posts().length === 2, 'and it can take its import back');

  // C-13
  await withClient(CLIENT, () => approvePost({ campaign: 'c', postId: 'a', actor: 'owner', force: true }));
  const c2 = await call('plan_bulk_write', { campaign: 'c', edit, check: true });
  ok(c2.json.approvals === 1 && c2.json.posts[0].places[0].before === 'Sale a' && c2.json.posts[0].places[0].after === 'Offer a', 'check: every text before and after, and the approvals it costs');
  const no = await call('plan_bulk_write', { campaign: 'c', edit });
  ok(no.error && /needs_confirm/.test(no.text) && posts()[0].caption === 'Sale a', 'without the number nothing is written');
  const w2 = await call('plan_bulk_write', { campaign: 'c', edit, approvals: 1 });
  ok(!w2.error && posts()[0].caption === 'Offer a' && posts()[0].editedSinceApproval === true, 'with it the texts change and the post waits for the owner');
  for (const bad of [{ edit, move: [{ postId: 'a', scheduledAt: T }] }, { edit, undo: 'x' }, { edit: { postIds: [] , append: 'x' } }, { edit: { append: 'x' } }, { move: [{ postId: 'a', scheduledAt: T }], approvals: 1 }, { edit: { postIds: ['../a'], append: 'x' } }]) ok((await call('plan_bulk_write', { campaign: 'c', ...bad })).error, `refused: ${JSON.stringify(bad).slice(0, 60)}`);
  const part = await call('plan_bulk_write', { campaign: 'c', edit: { postIds: ['a', 'gone'], append: 'More' }, approvals: 0 });
  ok(part.error && !posts()[0].caption.includes('More'), 'one post that is not there stops the call');

  // the agent that fixes one post
  beginFixFence({ root: CLIENT, campaign: 'c', postId: 'b' });
  const f = [await call('plan_bulk_write', { campaign: 'c', edit }), await call('plan_bulk_write', { campaign: 'c', undo: w2.json.changeId }), await call('plan_import', { campaign: 'c', undo: w1.json.importId })];
  ok(f.every((r) => /target_fenced/.test(r.text)) && endFixFence().length === 3, 'the agent that fixes one post can use neither, not even the way back');
  beginFixFence({ root: CLIENT, campaign: 'c', postId: 'b' });
  ok(!(await call('plan_import', { campaign: 'c', rows })).error && endFixFence().length === 0, 'another agent may add drafts meanwhile');
  ok((await call('plan_bulk_write', { campaign: 'c', undo: w2.json.changeId })).json.back.length === 2 && posts()[0].caption === 'Sale a' && !posts()[0].editedSinceApproval, 'undo brings text and approval back');

  // the API
  const csv = `Date,Time,Network,Text\n${Y}-07-01,09:00,X,From the Studio`;
  const r1 = await rest('/api/import', { campaign: 'c', name: 'plan.csv', data: Buffer.from(csv).toString('base64'), check: true, actor: 'owner' });
  ok(r1.status === 200 && r1.json.rows[0].text === 'From the Studio' && r1.json.how.separator === ',', 'the Studio sends the file and gets every row in full');
  const r2 = await rest('/api/import', { campaign: 'c', name: 'plan.csv', data: Buffer.from(csv).toString('base64'), mark: r1.json.mark, actor: 'owner' });
  ok(r2.json.added.length === 1 && (await rest('/api/import/undo', { importId: r2.json.importId, actor: 'owner' })).json.removed.length === 1, 'adds it and takes it back');
  const e1 = await rest('/api/bulk-edit', { posts: [{ campaign: 'c', postId: 'a' }], edit: { append: 'x' }, actor: 'owner', strict: 'x' });
  ok(e1.status === 428 && e1.json.approvals === 1, 'a change that costs approvals asks with its own status');
  const e2 = await rest('/api/bulk-edit', { posts: [{ campaign: 'c', postId: 'a' }], edit: { append: 'x' }, approvals: 1, actor: 'owner' });
  ok(e2.json.ok && (await rest('/api/bulk-edit/undo', { changeId: e2.json.changeId, actor: 'owner' })).json.back[0].approved, 'change and undo');
  const big = await rest('/api/import', { campaign: 'c', name: 'big.csv', data: Buffer.alloc(2_900_000, 97).toString('base64'), check: true, actor: 'owner' });
  ok(big.status === 400 && big.json.reason, 'a file just under the limit arrives');
  for (const [lang, name] of [['en', 'pendpost-template.xlsx'], ['de', 'pendpost-vorlage.xlsx']]) {
    const t = await fetch(`${base}/api/import/template?lang=${lang}`);
    ok(t.headers.get('content-disposition').includes(name) && Buffer.from(await t.arrayBuffer()).toString('latin1', 0, 2) === 'PK', `the template comes as ${name}`);
  }
  ok(TOOLSET_GROUPS.posts.includes('plan_import') && !CORE_TOOLS.includes('plan_import') && TOOLS.find((t) => t.name === 'plan_import').inputSchema.additionalProperties === false, 'the tool is in the posts group, not in the core list');
  console.log(`\n${pass} checks passed`);
} finally {
  server?.close();
  fs.rmSync(WS, { recursive: true, force: true });
}
