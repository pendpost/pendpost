#!/usr/bin/env node
// test/agent-login.test.mjs - the button that runs `claude setup-token` for the owner.
// A stand-in program plays Claude Code: it needs a terminal, prints a sign-in address, waits for
// a code or signs in by itself, and prints a token once. No real sign-in, no network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-agent-login-'));
const FAKE = path.join(WS, 'claude');
const TOKEN = `sk-ant-oat01-${'Ab1_-'.repeat(18)}`;
const SECRET = 'platform-secret-must-not-travel';
process.env.PENDPOST_ROOT = WS;
process.env.LINKEDIN_CLIENT_SECRET = SECRET;
process.env.PENDPOST_AGENT_BIN_CLAUDE_CODE = FAKE;
const ENV = path.join(WS, 'data', 'clients', 'default', '.env');
fs.mkdirSync(path.dirname(ENV), { recursive: true });
fs.writeFileSync(ENV, 'X_HANDLE=keep\n');

const fake = (body) => { fs.writeFileSync(FAKE, `#!${process.execPath}\n${body}`, { mode: 0o755 }); };
const HEAD = `
const fs = require('fs');
if (!process.stdout.isTTY || !process.stdin.isTTY) { console.log('needs a terminal'); process.exit(3); }
fs.writeFileSync(${JSON.stringify(path.join(WS, 'seen.json'))}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cols: process.stdout.columns }));
const url = 'https://claude.ai/oauth/authorize?code=true&state=abc';
process.stdout.write('\\x1b]8;id=1;' + url + '\\x07' + url + '\\x1b]8;;\\x07\\r\\n');
const done = () => { process.stdout.write('\\x1b[32mYour OAuth token (valid for 1 year):\\x1b[39m\\r\\n\\r\\n\\x1b[33m${TOKEN.slice(0, 40)}'); setTimeout(() => { process.stdout.write('${TOKEN.slice(40)}\\x1b[39m\\r\\n'); process.exit(0); }, 60); };
`;

const { handleApi } = await import('../lib/api.mjs');
const { studioToken, STUDIO_TOKEN_HEADER } = await import('../lib/studio-token.mjs');
const { agentLoginAvailable } = await import('../lib/agent-login.mjs');
const { Readable } = await import('node:stream');

const logged = [];
for (const k of ['log', 'error', 'warn']) { const real = console[k]; console[k] = (...a) => { logged.push(a.join(' ')); real(...a); }; }
const answers = [];
async function call(method, body, { owner = true } = {}) {
  const r = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  r.method = method;
  r.headers = { host: '127.0.0.1:8090', 'content-type': 'application/json', ...(owner ? { [STUDIO_TOKEN_HEADER]: studioToken() } : {}) };
  const res = { statusCode: 0, body: '', writeHead(s) { this.statusCode = s; return this; }, setHeader() {}, end(b) { this.body = String(b || ''); } };
  await handleApi(r, res, new URL('http://127.0.0.1:8090/api/agent/login'));
  answers.push(res.body);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
const until = async (test) => { for (let i = 0; i < 100; i++) { const s = (await call('GET')).body; if (test(s)) return s; await new Promise((r) => setTimeout(r, 50)); } throw new Error('waited too long'); };
const env = () => fs.readFileSync(ENV, 'utf8');

if (!agentLoginAvailable().available && agentLoginAvailable().reason === 'no_terminal') {
  console.log('[agent-login] SKIP - no `script` program here'); process.exit(0);
}

try {
  // 1. not installed: said so, nothing started
  let r = await call('POST', {});
  assert.equal(r.body.reason, 'not_installed');

  // 2. an agent (no Studio token) cannot press it
  fake(`${HEAD} done();`);
  r = await call('POST', {}, { owner: false });
  assert.equal(r.status, 403);
  assert.equal(fs.existsSync(path.join(WS, 'seen.json')), false, 'nothing ran for a caller without the Studio token');

  // 3. the sign-in finishes by itself
  r = await call('POST', { command: 'rm -rf /', bin: '/bin/false' });
  assert.equal(r.body.state, 'running');
  await until((s) => s.state === 'connected');
  assert.match(env(), new RegExp(`^CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}$`, 'm'), 'the whole token is stored');
  assert.match(env(), /^X_HANDLE=keep$/m, 'the rest of .env stays');
  assert.match(fs.readFileSync(path.join(path.dirname(ENV), 'config.json'), 'utf8'), /"provider": ?"claude-code"/, 'and the project now uses this agent');
  const seen = JSON.parse(fs.readFileSync(path.join(WS, 'seen.json'), 'utf8'));
  assert.deepEqual(seen.argv, ['setup-token'], 'the command is fixed, whatever the request says');
  assert.ok(!JSON.stringify(seen.env).includes(SECRET), 'no platform secret reaches the program');

  // 4. with a code from the sign-in page; a bad one is never typed
  fs.writeFileSync(ENV, '');
  fake(`${HEAD} process.stdin.setRawMode(true); let got = ''; process.stdin.on('data', (d) => { got += d; if (got === 'good-code#state1\\r') done(); });`);
  await call('POST', {});
  const wait = await until((s) => s.authUrl);
  assert.equal(wait.authUrl, 'https://claude.ai/oauth/authorize?code=true&state=abc');
  r = await call('POST', { code: 'x; touch /tmp/owned' });
  assert.equal(r.body.reason, 'bad_code');
  await new Promise((res) => setTimeout(res, 300));
  await call('POST', { code: 'good-code#state1' });
  await until((s) => s.state === 'connected');
  assert.ok(env().includes(TOKEN));

  // a code the sign-in page's owner refuses ends the run with its own reason
  fake(`${HEAD} process.stdin.setRawMode(true); process.stdin.once('data', () => process.stdout.write('OAuth error: not accepted\\r\\nPress Enter to retry'));`);
  await call('POST', {});
  await until((s) => s.authUrl);
  await call('POST', { code: 'wrong-code#state1' });
  assert.equal((await until((s) => s.state === 'failed')).code, 'refused');

  // 5. cancel ends the program, a program that gives up is a plain failure
  fake(`${HEAD} fs.writeFileSync(${JSON.stringify(path.join(WS, 'pid'))}, String(process.pid)); setInterval(() => {}, 1000);`);
  await call('POST', {});
  await until((s) => s.authUrl);
  r = await call('POST', { cancel: true });
  assert.deepEqual([r.body.state, r.body.code], ['failed', 'canceled']);
  const pid = fs.readFileSync(path.join(WS, 'pid'), 'utf8');
  // A dead process nobody collected yet (state Z) counts as gone.
  const alive = () => { try { return !/^Z/.test(execFileSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).trim()); } catch { return false; } };
  for (let i = 0; i < 40 && alive(); i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(alive(), false, 'the program is gone');
  fake(`${HEAD} console.log('some words ' + ${JSON.stringify(SECRET)}); process.exit(1);`);
  await call('POST', {});
  assert.equal((await until((s) => s.state === 'failed')).code, 'ended');

  // 6. the token is in no answer and no log line, and neither is anything the program printed
  for (const text of [...answers, ...logged]) assert.ok(!text.includes('sk-ant-') && !text.includes(SECRET), `leaked: ${text.slice(0, 80)}`);
  const act = path.join(WS, 'data');
  if (fs.existsSync(act)) for (const f of fs.readdirSync(act, { recursive: true })) { const p = path.join(act, f); if (p !== ENV && fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'utf8').includes('sk-ant-')); }
  console.log('[agent-login] OK - the button runs one fixed command, stores the token and shows it to nobody');
  process.exit(0);
} catch (err) {
  console.error(`[agent-login] FAIL: ${err.message}`);
  process.exit(1);
}
