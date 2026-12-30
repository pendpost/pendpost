// lib.mjs - the pure parts of the Linux and Windows desktop shell (main.mjs), free of
// Electron so test/desktop-electron.test.mjs can run them with plain Node.
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = 8090;

// Where the app keeps its state, which port it serves on and where it logs.
//
// The workspace is ~/.pendpost/workspace on BOTH systems, on purpose not %APPDATA%: a
// Microsoft Store app gets a private, per-app copy of AppData, so `npx pendpost connect
// --root <workspace>` in a terminal would write its sign-in where the app never sees it,
// and uninstalling the app could delete the owner's posts. PENDPOST_ROOT and
// PENDPOST_PORT override both, as everywhere else in pendpost.
export function resolveConfig({ env = process.env, home = os.homedir() } = {}) {
  const port = Number(env.PENDPOST_PORT);
  const base = path.join(home, '.pendpost');
  return {
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT,
    root: env.PENDPOST_ROOT ? path.resolve(env.PENDPOST_ROOT) : path.join(base, 'workspace'),
    stateDir: base,
    logFile: path.join(base, 'desktop.log'),
    // Written 0600 by the server on every boot; the name rule is lib/studio-token.mjs's.
    tokenFile: path.join(env.PENDPOST_STUDIO_TOKEN_DIR ? path.resolve(env.PENDPOST_STUDIO_TOKEN_DIR) : base,
      (Number(env.PENDPOST_PORT) || DEFAULT_PORT) === DEFAULT_PORT ? 'studio-token' : `studio-token-${env.PENDPOST_PORT}`),
  };
}

// Does this /api/health answer look like pendpost's? The shape only: main.mjs also proves
// whose server it is before the window loads anything.
export function isPendpostHealth(body) {
  return Boolean(body) && body.ok === true && typeof body.version === 'string'
    && Number.isInteger(body.pid) && typeof body.schedulerRunning === 'boolean';
}

// What the window does with a navigation:
//   'studio'   our own dashboard, stays in the window
//   'restart'  the app's own Restart button on its message page
//   'external' http(s) and mailto, handed to the system browser or mail program
//   'inline'   about:, blob:, data: (the message page, in-page files)
//   'block'    everything else: a link in remote content (a feed item, a comment) must
//              never start an arbitrary URL scheme handler
export function classifyNavigation(url, port) {
  let u;
  try { u = new URL(url); } catch { return 'block'; }
  switch (u.protocol) {
    case 'pendpost-app:': return u.hostname === 'restart' ? 'restart' : 'block';
    case 'http:':
      return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && Number(u.port || 80) === port
        ? 'studio' : 'external';
    case 'https:':
    case 'mailto:': return 'external';
    case 'about:':
    case 'blob:':
    case 'data:': return 'inline';
    default: return 'block';
  }
}

const escapeHtml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The app's own page: starting, port in use, server stopped.
export function messageHtml(title, body = '', action = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>pendpost</title><style>
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;font:15px/1.5 system-ui,"Segoe UI",sans-serif}
main{max-width:32rem;padding:24px}
h1{font-size:22px;font-weight:600;margin:0 0 8px}
p{margin:0 0 12px;opacity:.75;overflow-wrap:anywhere}
a{color:inherit}
</style></head><body><main><h1>${escapeHtml(title)}</h1>${body ? `<p>${escapeHtml(body)}</p>` : ''}${
  action ? `<a href="pendpost-app://restart">${escapeHtml(action)}</a>` : ''}</main></body></html>`;
}
