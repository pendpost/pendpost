#!/usr/bin/env node
// test/beta-config.test.mjs - posting.beta: one switch per feature that is still being tried out.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-beta-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_HOST;
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
initMultiClient();
const { withClient } = await import('../lib/context.mjs');
const { getConfig, getPosting, setConfig, betaOn, CONFIG_PATH: configPath, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { handleApi } = await import('../lib/api.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { STUDIO_TOKEN_HEADER, studioToken } = await import('../lib/studio-token.mjs');
const server = http.createServer((req, res) => handleApi(req, res, new URL(req.url, 'http://127.0.0.1')));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.close(); fs.rmSync(WS, { recursive: true, force: true }); });
const inProject = (fn) => withClient(clientRoot('default'), fn);
const save = (posting, mark = { [CONFIG_OWNER_ACTION]: true }) => inProject(() => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting }, ...mark }));
const stored = () => inProject(() => JSON.parse(fs.readFileSync(configPath(), 'utf8')));

test('everything is off until it is switched on', () => {
  assert.deepEqual(inProject(() => getPosting().beta), {});
  assert.equal(inProject(() => betaOn('slots')), false);
  assert.equal(inProject(() => betaOn('constructor')), false, 'no name is on by accident');
});

test('a save of one switch leaves every other one alone, also one this version does not know', () => {
  assert.ok(save({ beta: { fromTomorrow: true } }).ok);
  assert.ok(save({ beta: { slots: true } }).ok);
  assert.ok(save({ beta: { bestTime: true } }).ok);
  assert.ok(save({ beta: { slots: false } }).ok);
  assert.ok(save({ locale: 'de-CH' }).ok);
  assert.deepEqual(stored().beta, { fromTomorrow: true, slots: false, bestTime: true });
  assert.deepEqual(inProject(() => [betaOn('fromTomorrow'), betaOn('slots'), betaOn('bestTime')]), [true, false, true]);
});

test('only true and false, only names', () => {
  for (const beta of [{ slots: 'yes' }, { slots: null }, { 'a.b': true }, { Slots: true }, [], true, null]) assert.equal(save({ beta }).code, 'invalid_input', JSON.stringify(beta));
  assert.deepEqual(stored().beta, { fromTomorrow: true, slots: false, bestTime: true });
});

test('a broken value in the file is off, and the next save repairs it', () => {
  const doc = stored();
  inProject(() => fs.writeFileSync(configPath(), JSON.stringify({ ...doc, beta: 'all' })));
  assert.equal(inProject(() => betaOn('bestTime')), false);
  assert.ok(save({ beta: { slots: true } }).ok);
  assert.deepEqual(stored().beta, { slots: true });
});

test('the owner only: the typed name "owner" is not enough, over MCP and over HTTP', async () => {
  for (const mark of [{}, { [CONFIG_OWNER_ACTION]: false }]) {
    assert.equal(save({ beta: { bestTime: true } }, mark).code, 'owner_token_required');
    assert.equal(save({ beta: { slots: false } }, mark).code, 'owner_token_required', 'switching off neither');
    assert.ok(save({ beta: { slots: true, bestTime: false } }, mark).ok, 'sending back what stands there is no change');
  }
  const call = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'config_set', arguments: { ifRev: inProject(() => getConfig().rev), actor: 'owner', set: { posting: { beta: { bestTime: true } } } } } });
  assert.match(JSON.stringify(call), /owner_token_required/);
  const post = async (headers) => (await fetch(`http://127.0.0.1:${server.address().port}/api/config`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ ifRev: inProject(() => getConfig().rev), actor: 'owner', set: { posting: { beta: { bestTime: true } } } }) })).json();
  assert.equal((await post({})).code, 'owner_token_required');
  assert.equal(inProject(() => betaOn('bestTime')), false);
  assert.ok((await post({ [STUDIO_TOKEN_HEADER]: studioToken() })).ok);
  assert.equal(inProject(() => betaOn('bestTime')), true);
});
