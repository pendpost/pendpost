#!/usr/bin/env node
// test/owner-data-routes.test.mjs - messages, backup and download over HTTP and MCP: only the owner
// changes or reads them, agents see what was told and when the last copy was made. Mock server in a
// temp folder, no network. `node test/owner-data-routes.test.mjs`
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-owner-data-'));
process.env.PENDPOST_ROOT = path.join(TMP, 'ws');
process.env.PENDPOST_MODE = 'mock';
process.env.PENDPOST_STUDIO_TOKEN_DIR = path.join(TMP, 'token');
fs.mkdirSync(path.join(TMP, 'ws', 'data', 'clients', 'default', 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(TMP, 'ws', 'data', 'clients', 'default', 'data', 'plans', 'active-plans.json'), '{"plans":[]}');
fs.writeFileSync(path.join(TMP, 'ws', 'data', 'clients.json'), JSON.stringify({ version: 1, activeClientId: 'default', clients: [{ id: 'default', displayName: 'Alpenrad', status: 'active' }] }));
fs.writeFileSync(path.join(TMP, 'ws', 'data', 'clients', 'default', '.env'), 'TELEGRAM_BOT_TOKEN=1:x\n');
const { handleApi } = await import('../lib/api.mjs');
const { studioToken, STUDIO_TOKEN_HEADER } = await import('../lib/studio-token.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { exportDone } = await import('../lib/export.mjs');
const { runBackup } = await import('../lib/backup.mjs');
const server = http.createServer((req, res) => handleApi(req, res, new URL(req.url, 'http://127.0.0.1')));
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const callTool = (name, args) => handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, p, body, owner = true) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(owner ? { [STUDIO_TOKEN_HEADER]: studioToken() } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, ...(await res.json()) };
};
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
try {
  const src = fs.readFileSync(new URL('../lib/api.mjs', import.meta.url), 'utf8');
  const routes = [...src.matchAll(/method: '(\w+)', path: '(\/api\/(?:messages|backup|export)[^']*)'/g)].map((m) => [m[1], m[2]]);
  ok(routes.length === 19, '19 routes');
  for (const [m, p] of routes) assert.equal((await call(m, p, m === 'POST' ? { failures: false, on: false, folder: TMP } : null, false)).code, 'owner_token_required', `${m} ${p}`);
  ok(true, 'none of them answers without the owner, reads included');
  ok((await call('GET', '/api/messages')).settings.failures === false, 'the owner reads the switches');
  ok((await call('POST', '/api/messages', { failures: true })).settings.failures === true, 'and changes them');
  ok((await call('POST', '/api/messages/test', {})).places.mac.ok, 'a test message says where it arrived');
  const chat = await call('POST', '/api/messages/telegram/find', {});
  const on = await call('POST', '/api/messages/telegram/confirm', { ref: chat.chats[0].ref });
  ok(on.telegram.connected && on.settings.telegram, 'Telegram is connected after "that is me"');
  const places = await call('GET', '/api/backup/folders');
  ok(places.folders.length === 3, 'folders are suggested');
  ok((await call('POST', '/api/backup', { folder: places.folders[0].path, keep: 30 })).on, 'the backup starts');
  await runBackup();
  const copies = await call('POST', '/api/backup/copies', {});
  ok(copies.copies.length === 1, 'the copy is listed');
  const back = await call('POST', '/api/backup/restore', { copy: copies.copies[0].name, project: 'default' });
  ok(back.ok && (await call('GET', '/api/backup')).restored.length === 1, 'a project comes back');
  ok((await call('POST', '/api/scheduler', { running: true, clientId: back.id })).code === 'restored_hold', 'the ordinary switch does not start it');
  ok((await call('POST', '/api/backup/restore/delete', { id: back.id })).ok, 'and can be deleted again');
  ok((await call('GET', '/api/export?project=default')).posts === 0 && (await call('POST', '/api/export', { project: 'default' })).ok, 'a download starts');
  ok((await exportDone()).state === 'done' && (await call('GET', '/api/export')).job.file.startsWith(TMP), 'and lies in the downloads folder');
  const h = JSON.stringify(await callTool('pendpost_health', {}));
  ok(h.includes('lastCopyAt') && h.includes('messages') && !h.includes(places.folders[0].path) && !h.includes('Nora') && !h.includes('1000001'), 'agents see the times, not the folder, the name or the chat');
  const rev = JSON.parse((await callTool('config_get', {})).result.content[0].text).rev;
  const w = JSON.stringify(await callTool('config_set', { actor: 'owner', ifRev: rev, set: { posting: { notify: { telegramChatId: '' } } } }));
  ok(/An agent never counts as the owner/.test(w) && (await call('GET', '/api/messages')).telegram.connected, 'an agent that says it is the owner cannot remove the chat');
  const cfg = JSON.stringify([await callTool('config_get', {}), await (await fetch(`${base}/api/config`)).json()]);
  ok(/contentLanguage/.test(cfg) && !cfg.includes('1000001'), 'nobody reads the chat id out of the settings');
  for (const [what, posting] of Object.entries({ 'Respond for me': { radar: { engage: { mode: 'live' } } }, 'its networks': { radar: { engage: { lanes: { x: { enabled: true } } } } }, 'the watched accounts': { radar: { watchlist: { x: ['someone'] } } }, 'unread answers': { autoApprove: { radarReplies: { enabled: true, lanes: ['x'] } } } })) {
    const tool = JSON.stringify(await callTool('config_set', { actor: 'owner', ifRev: rev, set: { posting } }));
    const http = await (await fetch(`${base}/api/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor: 'owner', ifRev: rev, set: { posting } }) })).json();
    ok(/An agent never counts as the owner/.test(tool) && /An agent never counts as the owner/.test(http.message), `an agent that says it is the owner cannot change ${what}`);
  }
  const off = await call('POST', '/api/config', { actor: 'owner', ifRev: rev, set: { posting: { digest: { notify: false } } } });
  const kept = await call('POST', '/api/config', { actor: 'owner', ifRev: off.rev, set: { posting: { digest: {} } } });
  ok(kept.posting.digest.notify === false, 'an empty object does not switch the daily summary on again');
  console.log(`\n${pass} passed`);
} finally { server.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
process.exit(0);
