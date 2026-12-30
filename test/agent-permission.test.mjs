#!/usr/bin/env node
// test/agent-permission.test.mjs - what the owner lets his agents do, and that nobody else can widen it
// (docs/planning/briefs/s3-agent-build.md). Against a real server over HTTP.
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-agent-perm-'));
const WS = path.join(TMP, 'ws');
const TOKENS = path.join(TMP, 'tokens');
fs.mkdirSync(WS); fs.mkdirSync(TOKENS);
let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PENDPOST_ROOT: WS, PENDPOST_PORT: String(port), PENDPOST_MODE: 'mock', PENDPOST_STUDIO_TOKEN_DIR: TOKENS, PENDPOST_AGENT_KEY: '', PENDPOST_REVIEW_PORT: '0' };
let log = '';
const server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env });
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });

const parse = (r) => { const res = r.result || {}; return { error: res.isError === true, ...(res.structuredContent || JSON.parse(res.content?.[0]?.text || '{}')) }; };
const call = (name, args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const mcp = async (name, args, headers = {}) => parse(await (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(call(name, args)) })).json());
const key = (k) => ({ 'x-pendpost-agent-key': k });
let studio = {};
const rest = async (method, p, body, headers = studio) => { const r = await fetch(base + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, ...(await r.json()) }; };
const when = new Date(Date.now() + 9 * 864e5).toISOString();
const post = (id) => ({ id, type: 'text', platforms: ['telegram'], caption: `Text ${id}`, scheduledAt: when });
const perm = (body, h = studio) => rest('POST', '/api/agent-permission', body, h);
const state = async (h = studio) => { const r = await fetch(`${base}/api/agent-permission`, { headers: h }); return r.json(); };
const FILE = path.join(WS, 'data', 'agent-permissions.json');
let n = 0;
const mk = async (who, x = {}) => { n += 1; const id = `p${n}`; const r = await mcp('plan_create_post', { campaign: 'c', post: { ...post(id), ...x }, actor: 'agent:x' }, who); assert.ok(!r.error, r.message); return id; };
const approve = (id, who, extra = {}) => mcp('approve_post', { campaign: 'c', postId: id, actor: 'agent:x', ...extra }, who);
const row = async (id) => (await mcp('plan_get', { campaign: 'c' })).posts.find((p) => p.id === id);
const setCfg = async (posting, who, actor = 'agent:x') => mcp('config_set', { ifRev: (await mcp('config_get', {})).rev, actor, set: { posting } }, who);
const cfg = async () => (await mcp('config_get', {})).posting;
const openCalls = async () => (await state()).requests;
const answer = async (reply, pick = (r) => r[0]) => rest('POST', '/api/agent-permission/answer', { id: pick(await openCalls()).id, answer: reply });

try {
  for (let i = 0; ; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error(`no server\n${log}`);
    await new Promise((r) => { setTimeout(r, 100); });
  }
  const tokenFile = fs.readdirSync(TOKENS, { recursive: true }).map((f) => path.join(TOKENS, String(f))).find((f) => /studio-token/.test(path.basename(f)));
  studio = { 'x-pendpost-studio-token': fs.readFileSync(tokenFile, 'utf8').trim() };
  let s = await state();
  ok(s.askNetworks === true && s.showIntro === false && s.networks.length === 0, 'a fresh installation starts within limits, with no network');
  // From here on as an existing project: no file at all.
  fs.rmSync(FILE);
  s = await state();
  ok(s.showIntro && !s.askNetworks && s.kinds.w && s.kinds.c && !['a', 't', 'p', 'd', 'm'].some((k) => s.kinds[k]), 'an existing project keeps what it has and is told once');
  await rest('POST', '/api/campaigns', { id: 'c', name: 'c', actor: 'owner' });
  const A = key((await rest('POST', '/api/agent-keys', { name: 'Claude Code' })).key);
  const B = key((await rest('POST', '/api/agent-keys', { name: 'Codex' })).key);
  const none = {};

  // refused, asked, allowed once
  let id = await mk(A);
  let r = await approve(id, A);
  ok(r.error && r.askedOwner && /top of every page/.test(r.message), 'without permission an agent is refused and told where the owner sees it');
  await approve(id, A);
  let q = await openCalls();
  ok(q.length === 1 && q[0].name === 'Claude Code' && q[0].calls[0].title && q[0].calls.length === 1 && q[0].agent === 'agent:claude-code' && q[0].kind === 'a' && q[0].keyed, 'the owner sees one request, also when it asks twice');
  ok((await rest('POST', '/api/agent-permission/answer', { id: q[0].id, answer: 'always' }, A)).status === 403 && (await perm({ full: true }, A)).status === 403 && (await perm({ full: true }, none)).status === 403, 'an agent cannot answer for the owner');
  ok((await answer('once')).ok, 'the owner allows it once');
  ok((await approve(id, none)).error, 'another agent cannot use that');
  await rest('POST', '/api/agent-permission/answer', { id: (await openCalls())[0].id, answer: 'no' });
  r = await approve(id, A);
  ok(!r.error && r.post.approvalBy === 'policy:allowed-once', 'the same call goes through');
  ok((await row(id)).approvalAgent === 'agent:claude-code', 'under the name of the agent');
  id = await mk(A);
  await approve(id, A);
  await answer('once');
  r = await mcp('plan_update_post', { campaign: 'c', postId: id, ifRev: (await row(id)).rev, fields: { caption: 'Other words' }, actor: 'agent:x' }, A);
  ok(!r.error && (await approve(id, A)).error, '"once" is worth nothing after the text changed');
  for (const x of await openCalls()) await rest('POST', '/api/agent-permission/answer', { id: x.id, answer: 'no' }); // eslint-disable-line no-await-in-loop
  ok((await openCalls()).length === 0, 'no takes the request away');
  id = await mk(none);
  await approve(id, none);
  ok((await answer('always')).code === 'invalid_input', 'an agent without a key gets nothing from now on');
  ok((await answer('once')).ok && !(await approve(id, none)).error, 'but once');

  id = await mk(A, { platforms: ['linkedin'] });
  await approve(id, A);
  ok((await openCalls())[0].networks.join() === 'linkedin', 'the owner sees for which network');
  s = await answer('always');
  ok(s.ok && s.kinds.a && s.networks.join() === 'linkedin' && !(await approve(id, A)).error, 'from now on: approving is on, for the network of that post only');
  await perm({ networks: [] });
  await perm({ kind: 'a', on: false });

  // approve, on chosen networks
  r = await perm({ kind: 'a', on: true });
  ok(r.ok && r.kinds.a, 'approving is switched on');
  id = await mk(A);
  ok((await approve(id, A)).error, 'with no network chosen nothing is approved');
  ok((await perm({ networks: ['telegram', 'reddit'] })).networks.join() === 'telegram', 'the owner chooses networks, never Reddit');
  ok((await approve(id, A)).post?.approvalBy === 'policy:agent-permission', 'then the agent approves its own post');
  id = await mk(A, { platforms: ['telegram', 'mastodon'] });
  ok((await approve(id, A)).error, 'not a post that also goes elsewhere');
  ok((await row(id)).approval === 'draft', 'it waits for the owner');
  id = await mk(A, { platforms: ['reddit'], title: 'T', subreddit: 'bikes' });
  ok((await approve(id, A)).error, 'nor one for Reddit');
  ok(!(await mk(none)).error && (await row(`p${n}`)).approvalBy === 'policy:auto-approve', 'the approval by rule goes on as before, also without a key');
  r = await setCfg({ autoApprove: { platforms: ['telegram', 'mastodon'] } }, A);
  ok(r.error && r.askedOwner, 'the agent cannot add a network for itself');
  q = await openCalls();
  ok((await rest('POST', '/api/agent-permission/answer', { id: q.find((x) => x.fullOnly).id, answer: 'always' })).code === 'needs_confirm', 'what widens an agent needs full permission, with its question');
  const mine = await mk(A, { platforms: ['mastodon'] });

  // kinds by themselves
  ok((await setCfg({ lateApproval: 'now' }, A)).error === false, 'with approving comes the rule for late posts');
  for (const [k, posting, back] of [['p', { review: { required: true } }, { review: { required: false } }], ['p', { beta: { slots: true } }], ['m', { agent: { autoDiagnose: false } }], ['t', { radar: { watchlist: { x: ['someone'] } } }]]) {
    r = await setCfg(posting, A);
    ok(r.error, `${JSON.stringify(posting)} is refused without ${k}`);
    await perm({ kind: k, on: true });
    r = await setCfg(posting, none);
    ok(r.error, 'also with it for an agent without a key');
    r = await setCfg(posting, A);
    ok(!r.error, `and works with it${r.error ? `: ${r.message}` : ''}`);
    if (back) await setCfg(back, A);
    await perm({ kind: k, on: false });
  }
  ok(!(await cfg()).radar.watchlist?.x?.length, 'whom Radar follows is as the owner had it once the kind is off');
  ok((await mcp('client_create', { id: 'zwei', displayName: 'Zwei', actor: 'agent:x', confirm: true }, A)).error, 'no project without its kind');
  ok((await rest('POST', '/api/clients', { id: 'zwei', displayName: 'Zwei', actor: 'agent:x' }, A)).askedOwner, 'the plain route asks the owner too');
  await perm({ kind: 'p', on: true });
  ok(!(await mcp('client_create', { id: 'zwei', displayName: 'Zwei', actor: 'agent:x', confirm: true }, A)).error, 'a project with it');
  ok((await mcp('client_update', { id: 'zwei', displayName: 'Two', ifRev: 'x', actor: 'agent:x', confirm: true }, A)).askedOwner, 'the permission counts in its own project only');
  ok(!(await mcp('reviewer_create', { name: 'Lea', actor: 'agent:x' }, A)).error, 'and a review link');
  await perm({ kind: 'w', on: false });
  ok((await mcp('plan_create_post', { campaign: 'c', post: post('nope'), actor: 'x' }, A)).code === 'owner_only' && (await mcp('plan_create_post', { campaign: 'c', post: post('nope'), actor: 'x' }, none)).code === 'owner_only', 'writing switched off is off for every agent');
  ok((await rest('POST', '/api/plans/c/posts', { post: post('nope'), actor: 'x' }, A)).code === 'owner_only', 'on the plain route too');
  await perm({ kind: 'w', on: true });

  // full permission
  for (const k of ['t', 'd']) await perm({ kind: k, on: true }); // eslint-disable-line no-await-in-loop
  ok((await perm({ kind: 'm', on: true })).code === 'needs_confirm', 'the last switch is full permission, so it is asked');
  r = await perm({ full: true, lasts: 'ever', reach: 'one' });
  ok(r.ok && r.full && r.full.until === null && Object.values(r.kinds).every(Boolean), 'full permission is on');
  ok((await approve(mine, A)).post?.approvalBy === 'policy:agent-permission', 'it approves on every network');
  ok((await approve(await mk(none), none)).error !== undefined && (await approve(await mk(none, { platforms: ['mastodon'] }), none)).error, 'an agent without a key still does not');
  ok(!(await setCfg({ autoApprove: { platforms: ['telegram', 'mastodon', 'x'], radarReplies: { enabled: true, lanes: ['mastodon'] } }, savedTexts: { agentSave: false } }, A)).error, 'it changes the rules');
  ok((await perm({ full: true, reach: 'all' }, A)).status === 403, 'but never its own permission');
  const seen = await mcp('agent_permission', {}, A);
  ok(seen.fullPermission && seen.may.spendMoney && (await mcp('agent_permission', {}, none)).fullPermission === false, 'the agent can read what it may do');
  await perm({ cost: 'ask' });
  ok((await setCfg({ insights: { meteredAuto: ['x'] } }, A)).askedOwner, 'things that cost money ask first when he says so');
  await perm({ cost: 'inc' });
  ok(!JSON.stringify(await mcp('config_get', {})).includes('agent-permission') && !JSON.stringify(await mcp('config_get', {})).includes('"back"'), 'the permission is in no config_get');

  // one approval taken back by itself
  id = await mk(A, { platforms: ['linkedin'] });
  await approve(id, A);
  s = await state();
  ok(s.hasAgent && s.approved.some((p) => p.postId === id && p.agent === 'agent:claude-code') && s.names['agent:claude-code'] === 'Claude Code', 'the owner sees what the agent approved');
  ok((await perm({ undo: { campaign: 'c', postId: id } })).posts === 1 && (await row(id)).approval !== 'approved' && (await row(mine)).approval === 'approved', 'and takes back just that one');

  // take back
  r = await perm({ full: false });
  ok(r.ok && r.posts >= 1 && r.held && !r.full && !r.kinds.a && !r.kinds.p, 'taken back: everything waits for the owner again');
  ok((await row(mine)).approval === 'draft' && !(await row(mine)).approvalAgent, 'also the posts it had approved');
  const after = await cfg();
  ok(after.autoApprove.enabled === false && after.autoApprove.radarReplies.enabled === false && after.autoApprove.platforms.join() === 'telegram' && after.savedTexts.agentSave === true, 'and what it had widened for itself');
  ok((await approve(mine, A)).error, 'it cannot approve any more');
  await perm({ back: 'go' });
  await perm({ full: true });
  await approve(mine, A);
  r = await perm({ full: false });
  ok(r.held === false && r.posts === 1 && (await row(mine)).approval === 'approved', 'or its posts still go out, as he chose');
  ok((await perm({ posts: 'hold' })).posts === 1 && (await row(mine)).approval === 'draft', 'and he can still hold them back');
  await perm({ back: 'wait' });

  // every project, and time
  await perm({ clientId: 'zwei', kind: 'p', on: true });
  await perm({ full: true, lasts: 'week', reach: 'all' });
  s = await rest('GET', '/api/agent-permission?clientId=zwei');
  ok(s.full?.reach === 'all' && Date.parse(s.full.until) - Date.now() > 6.9 * 864e5, 'it counts in every project, for 7 days');
  await perm({ kind: 'm', on: false });
  ok((await state()).full === null && (await state()).kinds.t && (await rest('GET', '/api/agent-permission?clientId=zwei')).full, 'one switch off ends it here, not elsewhere');
  await perm({ clientId: 'zwei', full: false });
  ok((await rest('GET', '/api/agent-permission?clientId=zwei')).full === null, 'taken back there');
  await perm({ full: true, lasts: 'night' });
  await approve(mine, A);
  const f = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  f.projects.default.full.until = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(FILE, JSON.stringify(f));
  ok((await approve(await mk(A), A)).error && !(await state()).kinds.a, 'the time is over: nothing goes at once, before anything is tidied up');
  fs.writeFileSync(FILE, '{ broken');
  ok((await state()).broken && (await approve(await mk(A), A)).error && (await perm({ full: true })).code === 'config_unreadable', 'a file that cannot be read gives nobody more');
  fs.rmSync(FILE);

  // a new project asks once per network
  s = await rest('POST', '/api/clients', { id: 'neu', displayName: 'Neu', actor: 'owner' });
  s = await rest('GET', '/api/agent-permission?clientId=neu');
  ok(s.askNetworks && !s.showIntro && s.kinds.a && s.networks.length === 0, 'a new project starts within limits, with no network');
  s = await perm({ clientId: 'neu', network: 'linkedin', allow: true });
  ok(s.networks.join() === 'linkedin' && s.asked.join() === 'linkedin', 'yes to one network');
  s = await perm({ clientId: 'neu', network: 'x', allow: false });
  ok(s.networks.join() === 'linkedin' && s.asked.length === 2, 'no is remembered');
  ok((await perm({ clientId: 'neu', network: 'reddit', allow: true })).code === 'invalid_input', 'never Reddit');
  console.log(`\n[agent-permission] ${pass} passed`);
} catch (err) {
  console.error(err); console.error(log.split('\n').slice(-15).join('\n')); process.exitCode = 1;
} finally {
  server.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
