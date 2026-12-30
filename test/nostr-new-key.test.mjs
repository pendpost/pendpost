#!/usr/bin/env node
// test/nostr-new-key.test.mjs - "I have no key yet, create one" in Setup: the key is made by the
// engine, saved once, never shown to the Studio or an agent, and never replaces a stored one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { Readable } from 'node:stream';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-nostr-new-key-'));
process.env.PENDPOST_ROOT = WS;
const ENV = path.join(WS, 'data', 'clients', 'default', '.env');
fs.mkdirSync(path.dirname(ENV), { recursive: true });
fs.writeFileSync(ENV, 'X_HANDLE=keep\n');

const { handleApi } = await import('../lib/api.mjs');
const { studioToken, STUDIO_TOKEN_HEADER } = await import('../lib/studio-token.mjs');
const seen = [];
for (const k of ['log', 'error', 'warn']) { const real = console[k]; console[k] = (...a) => { seen.push(a.join(' ')); real(...a); }; }

async function call(method, target, body, owner = true) {
  const r = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  r.method = method;
  r.headers = { host: '127.0.0.1:8090', 'content-type': 'application/json', ...(owner ? { [STUDIO_TOKEN_HEADER]: studioToken() } : {}) };
  const res = { statusCode: 0, body: '', writeHead(s) { this.statusCode = s; return this; }, setHeader() {}, end(b) { this.body = String(b || ''); } };
  await handleApi(r, res, new URL(`http://127.0.0.1:8090${target}`));
  seen.push(res.body);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
const connect = (body, owner) => call('POST', '/api/connect', { platform: 'nostr', createKey: true, ...body }, owner);
const env = () => fs.readFileSync(ENV, 'utf8');
const stored = () => /^NOSTR_PRIVATE_KEY=(.+)$/m.exec(env())?.[1];
const RELAY = 'ws://127.0.0.1:9'; // nothing listens there

try {
  assert.equal((await connect({ relays: RELAY }, false)).status, 403, 'an agent cannot create a key');
  assert.equal((await connect({})).status, 400, 'the relays are checked before a key is made');
  assert.equal(stored(), undefined, 'so nothing was saved');

  assert.equal((await connect({ relays: RELAY })).body.ok, true);
  const key = stored();
  assert.ok(key && key.length >= 60, 'the key is saved');
  assert.match(env(), /^X_HANDLE=keep$/m, 'the rest of .env stays');
  for (let i = 0; i < 100; i++) {
    if ((await call('GET', '/api/connect/status?platform=nostr')).body.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 100));
  }

  assert.equal((await connect({ relays: RELAY })).body.code, 'conflict', 'a stored key is an account: never replaced');
  assert.equal(stored(), key);
  assert.ok(!seen.join('\n').includes(key), 'no answer and no log line holds the key');
  console.log('[nostr-new-key] OK - created once, saved, shown to nobody');
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
