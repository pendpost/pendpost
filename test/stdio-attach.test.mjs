#!/usr/bin/env node
// test/stdio-attach.test.mjs - F2 (aeo-audit-2026-11-28): `pendpost --stdio` used to
// exit 0 with "port already in use" whenever the dashboard (or another stdio client)
// already held the port, so the MCP client saw a dead server. Now (lib/stdio.mjs +
// bin/pendpost.mjs, PENDPOST_STDIO_ATTACH):
//   1. auto (default) + a pendpost on the port: stdio attaches and proxies to its
//      POST /mcp; initialize + tools/list answer with the SAME tool count as HTTP,
//      and the process stays up until stdin ends.
//   2. PENDPOST_STDIO_ATTACH=off + busy port: still answers over stdio in-process.
//   3. the port is busy with something that is NOT pendpost: in-process, logged.
//   4. the attached instance goes away mid-session: a well-formed -32603, and the
//      proxy keeps serving.
// Plus F4: INSTRUCTIONS name all 11 live platforms with no `node scripts/` command,
// and --help no longer claims a MOCK default.
//
// Every child is killed in a finally/exit hook and a watchdog bounds the whole run,
// so the test cannot hang.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(REPO, 'bin', 'pendpost.mjs');
const SERVER = path.join(REPO, 'server.mjs');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-stdio-attach-'));

const children = new Set();
const killAll = () => { for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } } };
process.on('exit', () => { killAll(); fs.rmSync(ROOT, { recursive: true, force: true }); });
const watchdog = setTimeout(() => { console.error('[stdio-attach] FAIL - watchdog: test exceeded 120s'); killAll(); process.exit(1); }, 120_000);

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  ok - ${name}`); } catch (e) { failures += 1; console.error(`  FAIL - ${name}: ${e.stack || e.message}`); }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function baseEnv(port, extra = {}) {
  const env = { ...process.env, PENDPOST_PORT: String(port), PENDPOST_ROOT: ROOT, PENDPOST_MODE: 'mock', PENDPOST_STUDIO_TOKEN_DIR: ROOT, ...extra };
  for (const k of ['PENDPOST_HOST', 'PENDPOST_AUTH_TOKEN', 'PENDPOST_TOOLSET']) if (!(k in extra)) delete env[k];
  if (!('PENDPOST_STDIO_ATTACH' in extra)) delete env.PENDPOST_STDIO_ATTACH;
  return env;
}

function track(child) {
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function waitHealth(port, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server on ${port} did not answer /api/health within ${ms}ms`);
}

async function httpToolCount(port) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const j = await r.json();
  return j.result.tools.length;
}

// A spawned `pendpost --stdio` with a line reader: send(obj) writes one line,
// reply(id) resolves the reply carrying that id (bounded).
function stdioClient(env) {
  const child = track(spawn(process.execPath, [BIN, '--stdio'], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'] }));
  const lines = [];
  const waiters = [];
  let stderr = '';
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line); // a non-JSON stdout line would be a protocol break
      lines.push(msg);
      for (const w of [...waiters]) if (w.id === msg.id) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { stderr += c; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return {
    child,
    lines,
    exited,
    get stderr() { return stderr; },
    send(obj) { child.stdin.write(`${JSON.stringify(obj)}\n`); },
    reply(id, ms = 30_000) {
      const hit = lines.find((l) => l.id === id);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { id, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error(`no reply for id ${id} within ${ms}ms; stderr: ${stderr.slice(-800)}`)), ms).unref();
      });
    },
  };
}

const INIT = (id) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio-attach-test', version: '0' } } });
const LIST = (id) => ({ jsonrpc: '2.0', id, method: 'tools/list' });

let server;
try {
  const port = await freePort();
  server = track(spawn(process.execPath, [SERVER], { cwd: ROOT, env: baseEnv(port), stdio: ['ignore', 'ignore', 'pipe'] }));
  let serverErr = '';
  server.stderr.on('data', (c) => { serverErr += c; });
  await waitHealth(port).catch((e) => { throw new Error(`${e.message}\n${serverErr}`); });
  const httpCount = await httpToolCount(port);
  let instructions = '';

  let attached;
  await check('auto: stdio attaches to the running pendpost and matches the HTTP tool count', async () => {
    attached = stdioClient(baseEnv(port));
    attached.send(INIT(1));
    const init = await attached.reply(1);
    assert.equal(init.result.serverInfo.name, 'pendpost');
    instructions = init.result.instructions;
    attached.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    attached.send(LIST(2));
    const list = await attached.reply(2);
    assert.equal(list.result.tools.length, httpCount);
    assert.match(attached.stderr, /stdio attached to the running pendpost/);
    assert.match(attached.stderr, new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.doesNotMatch(attached.stderr, /already in use/);
  });

  await check('auto: the attached stdio process does not exit early and wrote no reply for the notification', async () => {
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(attached.child.exitCode, null, 'stdio process exited while stdin is open');
    assert.deepEqual(attached.lines.map((l) => l.id), [1, 2]);
  });

  await check('PENDPOST_STDIO_ATTACH=off with a busy port still answers tools/list over stdio', async () => {
    const off = stdioClient(baseEnv(port, { PENDPOST_STDIO_ATTACH: 'off' }));
    off.send(INIT(1));
    await off.reply(1, 60_000);
    off.send(LIST(2));
    const list = await off.reply(2, 60_000);
    assert.equal(list.result.tools.length, httpCount);
    assert.match(off.stderr, /in-process WITHOUT the dashboard/);
    assert.equal(off.child.exitCode, null);
    off.child.stdin.end();
    assert.equal(await off.exited, 0, 'stdin end exits 0');
  });

  await check('a port held by a non-pendpost service: stdio serves in-process and says so', async () => {
    const otherPort = await freePort();
    const other = http.createServer((req, res) => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not here'); });
    await new Promise((r) => other.listen(otherPort, '127.0.0.1', r));
    try {
      const c = stdioClient(baseEnv(otherPort));
      c.send(LIST(5));
      const list = await c.reply(5, 60_000);
      assert.equal(list.result.tools.length, httpCount);
      assert.match(c.stderr, /not pendpost/);
      assert.doesNotMatch(c.stderr, /stdio attached/);
      c.child.kill('SIGKILL');
    } finally {
      other.close();
    }
  });

  await check('the attached instance going away yields a well-formed -32603 and the proxy keeps serving', async () => {
    server.kill('SIGKILL');
    if (server.exitCode === null && server.signalCode === null) await new Promise((r) => server.once('exit', r));
    attached.send(LIST(9));
    const err = await attached.reply(9);
    assert.equal(err.jsonrpc, '2.0');
    assert.equal(err.error.code, -32603);
    assert.match(err.error.message, /not reachable/);
    assert.equal(attached.child.exitCode, null, 'proxy must keep serving');
    attached.child.stdin.end();
    assert.equal(await attached.exited, 0, 'stdin end exits 0');
  });

  await check('INSTRUCTIONS name all 11 live platforms and carry no `node scripts/` command', async () => {
    for (const p of ['Instagram', 'Facebook', 'LinkedIn', 'YouTube', 'X', 'Telegram', 'Discord', 'Mastodon', 'Nostr', 'WordPress', 'Ghost']) {
      assert.ok(new RegExp(`\\b${p}\\b`).test(instructions), `instructions miss ${p}`);
    }
    assert.ok(!instructions.includes('node scripts/'), 'instructions still carry a node scripts/ command');
    assert.ok(instructions.includes('setup.platforms[]'), 'instructions describe the setup.platforms[] array');
    assert.ok(!instructions.includes('setup.<p>.'), 'instructions still index setup by platform key');
  });

  await check('--help drops the MOCK default claim and lists connect, run, --stdio and the env vars', async () => {
    const r = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(r.status, 0);
    const help = r.stdout;
    assert.doesNotMatch(help, /runs in MOCK mode/i);
    assert.doesNotMatch(help, /\.env\.example/);
    for (const s of ['connect <platform>', 'run <platform> <subcommand>', '--stdio', 'https://docs.pendpost.com',
      'PENDPOST_PORT', 'PENDPOST_ROOT', 'PENDPOST_MODE', 'PENDPOST_HOST', 'PENDPOST_CLI_STYLE', 'PENDPOST_STDIO_ATTACH', 'PENDPOST_TOOLSET']) {
      assert.ok(help.includes(s), `--help misses ${s}`);
    }
  });
} catch (err) {
  failures += 1;
  console.error(`[stdio-attach] FAIL - setup: ${err.stack || err.message}`);
} finally {
  clearTimeout(watchdog);
  killAll();
}

if (failures) {
  console.error(`[stdio-attach] FAIL - ${failures} check(s) failed`);
  process.exit(1);
}
console.log('[stdio-attach] OK - stdio attaches to a running pendpost, falls back in-process on a busy port, and never exits silently.');
process.exit(0);
