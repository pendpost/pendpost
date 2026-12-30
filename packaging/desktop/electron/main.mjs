// main.mjs - the pendpost desktop app for Linux and Windows.
//
// The counterpart of packaging/desktop/macos/PendpostApp.swift; when one changes
// behaviour, the other follows. It:
//   - starts the bundled server (bundled Node + scripts/desktop-start.mjs), or uses the
//     pendpost that already answers on the port (`npx pendpost`, a second user session);
//   - loads the dashboard at http://127.0.0.1:<port> only from a server proven to be this user's;
//   - stops the server it started when the app quits, never one it merely found;
//   - restarts a crashed server at most once a minute, then says so and offers Restart;
//   - keeps the window on the dashboard: other links open in the system browser.
// The page gets no bridge to the app: no preload, no Node, sandbox on.
import { app, BrowserWindow, Menu, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyNavigation, isPendpostHealth, messageHtml, resolveConfig } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const isWindows = process.platform === 'win32';
const config = resolveConfig();
const base = `http://127.0.0.1:${config.port}`;

// A dev run (`npm start`) uses the bundle build-bundle.mjs staged in the repo.
const runtimeDir = app.isPackaged
  ? path.join(process.resourcesPath, 'runtime')
  : path.resolve(here, '..', '..', '..', 'build',
    { win32: 'desktop-win', darwin: 'desktop-mac' }[process.platform] || 'desktop-linux', 'runtime');

const BOOT_TIMEOUT_MS = 60_000; // a first start seeds the workspace
const KILL_GRACE_MS = 5_000;
const RESTART_WINDOW_MS = 60_000;

let win = null;
let server = null; // only ever a server THIS app started
let serverToken = ''; // that server's token, once proven
let lastRestart = 0;
let starting = false;
let quitting = false;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function log(line) {
  try {
    fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(config.logFile, `[desktop] ${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* the log is best effort */ }
}

// ---- the server --------------------------------------------------------------

// Whose server is it? Another user of this computer could hold the port with a look-alike,
// so a server must hand out the very token that lies in this user's owner-only token file,
// which pendpost writes fresh once it holds the port. Nothing secret is ever sent to it.
async function isOwnServer(health) {
  if (server && health.pid !== server.pid) return false;
  try {
    const known = fs.readFileSync(config.tokenFile, 'utf8').trim();
    const res = await fetch(`${base}/api/session`, { headers: { origin: base }, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (known === '' || (await res.json()).token !== known) return false;
    if (server) serverToken = known;
    return true;
  } catch {
    return false;
  }
}

// A killed server cannot remove its own token file (on Windows every stop is a kill): do it
// here, so a dead server's token proves nothing. Another pendpost's file is left alone.
function forgetToken() {
  try {
    if (serverToken && fs.readFileSync(config.tokenFile, 'utf8').trim() === serverToken) fs.unlinkSync(config.tokenFile);
  } catch { /* already gone */ }
  serverToken = '';
}

// 'free' (nothing answers), 'foreign' (not this user's pendpost), or 'ours'.
async function probe() {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json().catch(() => null);
    return isPendpostHealth(body) && await isOwnServer(body) ? 'ours' : 'foreign';
  } catch (err) {
    return err?.name === 'TimeoutError' ? 'foreign' : 'free';
  }
}

function startServer() {
  // Owner-only: posts, drafts and platform sign-ins live here.
  for (const dir of [config.stateDir, config.root]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(config.stateDir, 0o700);
  let out = 'ignore';
  try {
    out = fs.openSync(config.logFile, 'w', 0o600); // one log per start, so it never grows without end
  } catch { /* run without a log */ }
  const child = spawn(
    path.join(runtimeDir, isWindows ? 'node.exe' : 'node'),
    [path.join(runtimeDir, 'scripts', 'desktop-start.mjs')],
    {
      cwd: runtimeDir,
      env: { ...process.env, PENDPOST_ROOT: config.root, PENDPOST_PORT: String(config.port) },
      stdio: ['ignore', out, out],
      windowsHide: true,
    },
  );
  if (typeof out === 'number') fs.closeSync(out);
  server = child;
  child.on('error', (err) => {
    log(`could not start the server: ${err.message}`);
    if (server === child) server = null;
  });
  child.on('exit', (code, signal) => {
    forgetToken();
    if (server !== child) return;
    server = null;
    log(`server exited (${signal || code})`);
    // While starting, startAndLoad notices by itself.
    if (!quitting && !starting) recover();
  });
}

function recover() {
  if (Date.now() - lastRestart < RESTART_WINDOW_MS) { showStopped(); return; }
  lastRestart = Date.now();
  startAndLoad();
}

async function startAndLoad() {
  if (starting) return;
  starting = true;
  try {
    showMessage('Starting pendpost …');
    let state = await probe();
    if (state === 'free') startServer();
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (state === 'free' && server && Date.now() < deadline && !quitting) {
      await sleep(250);
      const answer = await probe();
      // Our own server may answer slowly while it boots: only a real answer ends the wait.
      if (answer !== 'foreign') state = answer;
    }
    if (quitting) return;
    if (state === 'foreign') {
      showMessage(`Port ${config.port} is in use.`, 'Another program is using it. Quit that program, then try again.', 'Try again');
    } else if (state === 'free') {
      showStopped();
    } else {
      await win?.loadURL(`${base}/`).catch(() => {}); // did-fail-load reports it
    }
  } finally {
    starting = false;
  }
}

async function stopServer() {
  const child = server;
  server = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => { child.once('exit', resolve); });
  child.kill('SIGTERM'); // Windows has no gentler signal; pendpost writes its files atomically
  await Promise.race([gone, sleep(KILL_GRACE_MS)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

// ---- the window ----------------------------------------------------------------

function showMessage(title, body, action) {
  win?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(messageHtml(title, body, action))}`).catch(() => {});
}

const showStopped = () => showMessage('pendpost is not running.', `Details are in ${config.logFile}`, 'Restart');

const openExternally = (url) => { shell.openExternal(url).catch((err) => log(`could not open a link: ${err.message}`)); };

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'pendpost',
    icon: path.join(here, 'assets', 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
  });
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('closed', () => { win = null; });

  const wc = win.webContents;
  const guard = (event) => {
    if (!event.isMainFrame) return;
    const kind = classifyNavigation(event.url, config.port);
    if (kind === 'studio' || kind === 'inline') return;
    event.preventDefault();
    if (kind === 'external') openExternally(event.url);
    else if (kind === 'restart') startAndLoad();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.setWindowOpenHandler(({ url }) => {
    const kind = classifyNavigation(url, config.port);
    // A dashboard link meant for a new tab opens in the browser too, as on the Mac.
    if (kind === 'external' || kind === 'studio') openExternally(url);
    return { action: 'deny' };
  });
  wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 = aborted, a navigation another one replaced.
    if (quitting || !isMainFrame || code === -3 || classifyNavigation(url, config.port) !== 'studio') return;
    log(`the dashboard did not load: ${description}`);
    showStopped();
  });
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ]));
}

// ---- lifecycle -----------------------------------------------------------------

// One window per user: a second launch brings the first one forward.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  // Closing the window quits, as on the Mac: the app and its server share one lifetime.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    stopServer().finally(() => app.exit(0));
  });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => app.quit());

  app.whenReady().then(() => {
    // The dashboard needs no browser permission beyond its Copy buttons.
    const allowed = (permission) => permission === 'clipboard-sanitized-write';
    session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(allowed(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission));
    buildMenu();
    createWindow();
    return startAndLoad();
  });
}
