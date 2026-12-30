#!/usr/bin/env node
// smoke.mjs - start a BUILT desktop app for real and prove it works, on any system.
//
//   node packaging/desktop/electron/smoke.mjs <app executable> [--screenshot out.png] [-- extra app args]
//
// In a throwaway home folder and on a spare port it checks that
//   1. the app starts its bundled server and the server answers /api/health,
//   2. the window shows the dashboard with real content on it (not a blank page),
//   3. a first start seeded the workspace in ~/.pendpost/workspace,
//   4. closing the window stops the server.
// It talks to the window over Chromium's own debugging port, so the app needs no test hook.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split === -1 ? argv : argv.slice(0, split);
const extra = split === -1 ? [] : argv.slice(split + 1);
const exe = own[0];
const shotAt = own.indexOf('--screenshot');
const screenshot = shotAt === -1 ? null : own[shotAt + 1];
if (!exe) {
  console.error('usage: smoke.mjs <app executable> [--screenshot out.png] [-- extra app args]');
  process.exit(2);
}

const PORT = 18090;
const DEBUG_PORT = 19333;
const base = `http://127.0.0.1:${PORT}`;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-smoke-'));
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const getJson = async (url) => {
  try { return await (await fetch(url, { signal: AbortSignal.timeout(3000) })).json(); } catch { return null; }
};
async function until(what, seconds, check) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) { console.log(`  ok - ${what}`); return value; }
    await sleep(500);
  }
  throw new Error(`timed out after ${seconds}s: ${what}`);
}

const env = {
  ...process.env, HOME: home, USERPROFILE: home, PENDPOST_PORT: String(PORT), XDG_CONFIG_HOME: path.join(home, '.config'),
};
for (const key of ['PENDPOST_ROOT', 'PENDPOST_STUDIO_TOKEN_DIR', 'ELECTRON_RUN_AS_NODE']) delete env[key];
const app = spawn(path.resolve(exe), [
  `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${path.join(home, 'profile')}`, ...extra,
], { env, stdio: 'inherit' });
let exited = false;
app.on('exit', () => { exited = true; });
app.on('error', (err) => { console.error(err.message); exited = true; });

// One DevTools call at a time is all this needs.
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no DevTools connection')); });
  let id = 0;
  return (method, params = {}) => new Promise((resolve, reject) => {
    const mine = id += 1;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 10_000);
    ws.addEventListener('message', function onMessage(event) {
      const msg = JSON.parse(event.data);
      if (msg.id !== mine) return;
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    });
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
}

let failed = false;
try {
  if (await getJson(`${base}/api/health`)) throw new Error(`port ${PORT} is already in use`);
  const health = await until('the bundled server answers', 90, async () => {
    if (exited) throw new Error('the app ended before its server answered');
    return getJson(`${base}/api/health`);
  });
  console.log(`       pendpost ${health.version} on Node ${health.node}, ${health.os}`);
  const target = await until('the window loads the dashboard', 30, async () => (await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`))
    ?.find((t) => t.type === 'page' && t.url.startsWith(`${base}/`)));
  const send = await connect(target);
  await until('the dashboard has content', 30, async () => {
    const { result } = await send('Runtime.evaluate', { expression: 'document.getElementById("root")?.innerText.trim().length || 0' });
    return result.value > 100;
  });
  if (screenshot) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(screenshot, Buffer.from(data, 'base64'));
  }
  // The server moves the seeded example into its first project on boot.
  if (!fs.existsSync(path.join(home, '.pendpost', 'workspace', 'data', 'clients', 'default'))) throw new Error('the workspace was not seeded');
  console.log('  ok - the workspace is seeded in the home folder');
  if (process.platform !== 'win32' && (fs.statSync(path.join(home, '.pendpost')).mode & 0o077) !== 0) throw new Error('~/.pendpost is readable by other users');
  await send('Page.close').catch(() => {});
  await until('closing the window ends the app', 20, async () => exited);
  await until('the server stopped with it', 10, async () => !(await getJson(`${base}/api/health`)));
  if (fs.existsSync(path.join(home, '.pendpost', `studio-token-${PORT}`))) throw new Error('the stopped server left its token behind');
  console.log('[desktop smoke] OK');
} catch (err) {
  failed = true;
  console.error(`[desktop smoke] FAILED: ${err.message}`);
  try { console.error(fs.readFileSync(path.join(home, '.pendpost', 'desktop.log'), 'utf8').slice(-4000)); } catch { console.error('(no desktop.log)'); }
} finally {
  if (!exited) { app.kill('SIGTERM'); await sleep(7000); if (!exited) app.kill('SIGKILL'); }
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* Windows may still hold a file */ }
}
process.exit(failed ? 1 : 0);
