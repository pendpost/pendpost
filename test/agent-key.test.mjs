#!/usr/bin/env node
// test/agent-key.test.mjs - who calls is decided by the connection, never by the typed name
// (docs/planning/briefs/s3-agent-key.md). Against a real server over HTTP and a real `--stdio`.
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-agent-key-'));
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
const stdio = (args, extra) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['bin/pendpost.mjs', '--stdio'], { cwd: ROOT, env: { ...env, ...extra } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) { child.kill(); resolve(parse(JSON.parse(out.split('\n')[0]))); } });
  child.on('error', reject);
  setTimeout(() => { child.kill(); reject(new Error('no stdio answer')); }, 20000).unref();
  child.stdin.write(`${JSON.stringify(call(...args))}\n`);
});
const when = new Date(Date.now() + 9 * 864e5).toISOString();
const post = (id) => ({ id, type: 'text', platforms: ['telegram'], caption: `Text ${id}`, scheduledAt: when });

try {
  for (let i = 0; ; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error(`no server\n${log}`);
    await new Promise((r) => { setTimeout(r, 100); });
  }
  const tokenFile = fs.readdirSync(path.join(TOKENS), { recursive: true }).map((f) => path.join(TOKENS, String(f))).find((f) => /studio-token/.test(path.basename(f)));
  studio = { 'x-pendpost-studio-token': fs.readFileSync(tokenFile, 'utf8').trim() };
  await rest('POST', '/api/campaigns', { id: 'c', name: 'c', actor: 'owner' });
  const create = (id, actor, h) => mcp('plan_create_post', { campaign: 'c', post: post(id), actor }, h);
  const approve = (id, actor, h) => mcp('approve_post', { campaign: 'c', postId: id, actor }, h);
  const row = async (id) => (await mcp('plan_get', { campaign: 'c' })).posts.find((p) => p.id === id);

  // the keys themselves
  ok((await rest('POST', '/api/agent-keys', { name: 'Sneaky' }, {})).status === 403 && (await rest('GET', '/api/agent-keys', null, {})).status === 403, 'without the Studio token nobody makes or reads a key');
  const a = await rest('POST', '/api/agent-keys', { name: 'Claude Code' });
  const b = await rest('POST', '/api/agent-keys', { name: 'Codex' });
  ok(/^pp_[\w-]{43}$/.test(a.key) && a.agent.actor === 'agent:claude-code', 'the owner makes a key for a name');
  ok((await rest('POST', '/api/agent-keys', { name: 'claude  code' })).code === 'conflict' && (await rest('POST', '/api/agent-keys', { name: 'Owner' })).code === 'conflict' && (await rest('POST', '/api/agent-keys', { name: '!!' })).code === 'invalid_input', 'a second one with that name, "Owner" or no letter is refused');
  const file = path.join(WS, 'data', 'agent-keys.json');
  ok(!fs.readFileSync(file, 'utf8').includes(a.key) && (process.platform === 'win32' || (fs.statSync(file).mode & 0o777) === 0o600), 'only the fingerprint is stored, readable for the owner alone');
  ok(!JSON.stringify(await rest('GET', '/api/agent-keys')).includes('fingerprint') && !JSON.stringify(await mcp('config_get', {})).includes('claude-code'), 'neither the list nor config_get shows it');
  ok(!(await (await fetch(`${base}/media?p=data/agent-keys.json`)).text()).includes('fingerprint'), 'and no address serves the file');

  // the name
  await create('byA', 'agent:somebody-else', key(a.key));
  ok((await row('byA')).createdBy === 'agent:claude-code', 'with a key the name is the name of the key, whatever is typed');
  await create('bearer', 'x', { authorization: `Bearer ${b.key}` });
  ok((await row('bearer')).createdBy === 'agent:codex', 'a client that can only send a bearer token works too');
  await create('plain', 'agent:old-setup');
  ok((await row('plain')).createdBy === 'agent:old-setup', 'without a key the typed name stays as a label: an old set-up goes on working');
  await create('typed', 'owner');
  ok((await row('typed')).createdBy === 'agent:unnamed', 'an ordinary write with "owner" goes on, but not in his name');
  await create('worn', 'agent:claude-code');
  ok((await row('worn')).createdBy === 'agent:claude-code (no key)', 'nobody wears the name of a key without the key');
  ok((await create('nobody', undefined)).error && !(await create('byKeyOnly', undefined, key(a.key))).error, 'without a key a name is still asked for, with one it is known');

  // approving
  for (const actor of ['agent:old-setup', 'agent:second', 'owner', ' Owner ', 'OWNER', 'policy:auto-approve', 'reviewer:default/x', 'scheduler']) {
    ok((await approve('plain', actor)).error && (await row('plain')).approval === 'draft', `without a key, "${actor}" does not approve what an agent wrote`);
  }
  ok((await approve('byA', 'agent:codex', key(a.key))).error, 'an agent does not approve its own post under the name of another');
  ok((await approve('byA', 'agent:claude-code')).error, 'nor by leaving its key out');
  ok((await approve('plain', 'x', key(a.key))).error, 'a post by an agent without a key could be its own, so its key does not approve it');
  const checked = await approve('byA', 'x', key(b.key));
  ok(!checked.error && checked.post.approvalBy === 'agent:codex', 'a second agent with its own key approves it, in its own name');
  await rest('POST', '/api/plans/c/posts', { post: post('mine'), actor: 'owner' });
  await rest('POST', '/api/plans/c/posts', { post: post('mine2'), actor: 'owner' });
  ok(!(await approve('mine', 'agent:old-setup')).error, 'what the owner wrote, an agent approves on his word, as before');
  const edit = await mcp('plan_update_post', { campaign: 'c', postId: 'mine2', ifRev: (await row('mine2')).rev, fields: { caption: 'Buy now' }, actor: 'agent:old-setup' });
  ok(!edit.error && (await approve('mine2', 'agent:second')).error, 'but not after an agent changed the text');
  const again = await mcp('plan_update_post', { campaign: 'c', postId: 'mine2', ifRev: edit.rev, fields: { caption: 'Buy now!' }, actor: 'agent:old-setup' });
  ok(!again.error, 'the rev an agent gets back is good for the next change');
  const his = await rest('POST', '/api/plans/c/posts/plain/approve', { actor: 'owner' });
  ok(his.ok && his.post.approvalBy === 'owner', 'the owner approves in the Studio, as before');

  // owner-only
  const rev = (await mcp('config_get', {})).rev;
  for (const h of [{}, key(a.key), studio]) {
    const c = await mcp('config_set', { ifRev: rev, actor: 'owner', set: { posting: { autoApprove: { enabled: true, platforms: ['telegram'] } } } }, h);
    ok(c.error && /never counts as the owner/.test(c.message), `/mcp never changes an owner setting (${Object.keys(h)[0] || 'nothing sent'})`);
  }
  ok((await rest('POST', '/api/config', { ifRev: rev, actor: 'owner', set: { posting: { autoApprove: { enabled: true, platforms: ['telegram'] } } } }, {})).status === 400, '/api without the Studio token does not either');
  ok((await rest('POST', '/api/plans/c/posts/typed/approve', { actor: 'owner' }, {})).status === 400, 'nor does it approve');
  ok((await mcp('client_create', { id: 'x', displayName: 'X', actor: 'owner', confirm: true })).error && (await mcp('reviewer_create', { name: 'X', actor: 'owner' })).error, 'no project and no review link');
  for (const [m, p2] of [['POST', '/api/clients'], ['POST', '/api/clients/active'], ['PATCH', '/api/clients/default'], ['POST', '/api/clients/default/archive']]) {
    ok((await rest(m, p2, { id: 'zz', displayName: 'Z', actor: 'owner' }, {})).code === 'owner_token_required', `${m} ${p2} is the owner's, also over the plain route`);
  }
  ok(!(await rest('POST', '/api/config', { ifRev: rev, actor: 'owner', set: { posting: { autoApprove: { enabled: false, platforms: [] } } } })).code, 'the Studio changes the same setting');
  const acts = JSON.stringify(await mcp('activity_log', { limit: 100 }));
  ok(/owner-word-refused/.test(acts), 'the refusal stands in the activity log');

  ok((await rest('POST', '/api/clients', { id: 'zwei', displayName: 'Zwei', actor: 'owner' })).client?.id === 'zwei', 'the Studio makes a project');

  // the cover goes out too, so changing it counts as writing
  await rest('POST', '/api/plans/c/posts', { post: { ...post('cover'), type: 'image' }, actor: 'owner' });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const cover = await mcp('set_cover', { campaign: 'c', postId: 'cover', base64: png, actor: 'x' }, key(b.key));
  // Making the cover needs ffmpeg, which GitHub's machines do not have. Then nothing was changed.
  if (cover.error && /ffmpeg/.test(cover.message || '')) console.log('  skip - no ffmpeg here, so no cover was changed');
  else {
    ok(!cover.error, 'an agent changes the cover');
    ok((await approve('cover', 'x', key(b.key))).error, 'and cannot approve the owner\'s post after that');
  }

  // --stdio
  ok((await stdio(['plan_create_post', { campaign: 'c', post: post('viaStdio'), actor: 'owner' }], { PENDPOST_AGENT_KEY: b.key })).createdBy !== 'owner' && (await row('viaStdio')).createdBy === 'agent:codex', '--stdio attached to a running pendpost passes the key on');
  ok(!(await stdio(['plan_create_post', { campaign: 'c', post: post('stdioPlain'), actor: 'agent:old' }], {})).error && (await row('stdioPlain')).createdBy === 'agent:old', 'and works without one');
  ok(!(await stdio(['plan_create_post', { campaign: 'c', post: post('stdioOwn'), actor: 'owner' }], { PENDPOST_AGENT_KEY: b.key, PENDPOST_STDIO_ATTACH: 'off' })).error && (await row('stdioOwn')).createdBy === 'agent:codex', '--stdio by itself knows the key too');

  // gone
  ok((await rest('POST', '/api/agent-keys/remove', { id: a.agent.id })).ok, 'the owner removes a key');
  const gone = await create('late', 'agent:claude-code', key(a.key));
  ok(gone.error && gone.code === 'agent_key_unknown', 'its agent is refused, not taken for one without a key');
  ok((await rest('POST', '/api/plans/c/posts', { post: post('late2'), actor: 'x' }, key(a.key))).status === 403, 'on /api too');
  ok((await approve('byKeyOnly', 'x', key(b.key))).error === false, 'its posts can still be checked by another agent');
  ok(!log.includes(a.key) && !log.includes(b.key), 'no key was ever written to the log');
  console.log(`\n[agent-key] ${pass} passed`);
} catch (err) {
  console.error(err); console.error(log.split('\n').slice(-15).join('\n')); process.exitCode = 1;
} finally {
  server.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
