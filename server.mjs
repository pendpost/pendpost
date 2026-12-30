#!/usr/bin/env node
/**
 * pendpost - local-first, MCP-native social planner.
 *
 * One process, four faces:
 *   /api/*    JSON API over the plan store + asset scanner + account health
 *   /mcp      MCP streamable-HTTP endpoint (JSON-RPC 2.0, zero-dep)
 *   /media    range-request streaming of local renders (data/ only)
 *   /         the built dashboard SPA (app/dist)
 *
 * Binds 127.0.0.1 only - this is a local tool; publishing is inherently local
 * (renders are gitignored local files, no hosting layer by design).
 * Phase A surface: read routes + the Meta-368 block recorder. The scheduler
 * daemon arrives in Phase B; publishing stays with the CLI siblings
 * (scripts/meta-social.mjs etc.) until then.
 */
import http from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { sendJson, errorBody, logLine, VERSION, daemonPort } from './lib/util.mjs';
import { REPO_ROOT } from './lib/dashboard.mjs';
import { handleApi } from './lib/api.mjs';
import { selfUpdate } from './lib/self-update.mjs';
import { handleMcp } from './lib/mcp.mjs';
import { serveMedia } from './lib/media.mjs';
import { serveStatic } from './lib/static.mjs';
import { absorbMetaBlockSentinel } from './lib/accounts.mjs';
import { initMultiClient } from './lib/multi-client.mjs';
import { seedSeen } from './lib/whats-new.mjs';
import { bootInstallPing } from './lib/install-ping.mjs';
import { bootScheduler } from './lib/scheduler.mjs';
import { startFresh } from './lib/agent-permission-api.mjs';
import { backfillClientIds, bootCoverBackfill, bootScheduleBackfill } from './lib/writes.mjs';
import { bootChangeHeal } from './lib/bulk-edit.mjs';
import { bootDemoPark } from './lib/demo.mjs';
import { bootNotifier } from './lib/notify.mjs';
import { bootReviewServer } from './lib/review-server.mjs';
import { healConnection, resealChangedBrands } from './lib/cloud-client.mjs';
import { startHealthSchedule } from './lib/health.mjs';
import { authGateEnabled, checkAuth, bindRefusal } from './lib/flags.mjs';
import { assertMockRootAllowed } from './lib/mode.mjs';
import { setSessionOrigins, writeStudioTokenFile, STUDIO_TOKEN_HEADER } from './lib/studio-token.mjs';

// Mock-mode root fence: refuse to boot PENDPOST_MODE=mock against a live
// workspace (the mock driver would write fake platform ids into real client
// data). Fail fast, before anything binds or mutates state.
try { assertMockRootAllowed(); } catch (err) {
  logLine('err', err.message);
  process.exit(1);
}

// Resolved by lib/util.mjs so the default lives in ONE place: lib/agent-runner.mjs must
// tell a spawned agent which port to dial, and a second `|| 8090` here would be a silent
// drift the day someone changes it.
const PORT = daemonPort();
// Loopback by default - this is a local tool. PENDPOST_HOST exists ONLY so the
// container image can bind 0.0.0.0 inside its own network namespace; the host
// still exposes it on 127.0.0.1 (docker-compose maps 127.0.0.1:8090:8090).
const HOST = process.env.PENDPOST_HOST || '127.0.0.1';

// Fail closed: a non-loopback bind with no PENDPOST_AUTH_TOKEN would leave every
// face open to any network peer (the Host allowlist is a header the peer sets).
// Refuse to start unless the operator opted out for a loopback-published container.
{
  const refusal = bindRefusal(HOST.trim().toLowerCase());
  if (refusal) {
    logLine('err', refusal);
    process.exit(1);
  }
}

// SEC-1: loopback binding does NOT stop a malicious website in the owner's
// browser from reading this API cross-origin. Only pendpost's own origins
// (and the Vite dev server) get CORS; requests without an Origin header
// (MCP clients, curl) pass untouched; any other Origin is rejected.
const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  'http://127.0.0.1:5179',
  'http://localhost:5179',
  // The mock Studio (launch.json app-mock, port 5181): same loopback dev affordance as 5179.
  'http://127.0.0.1:5181',
  'http://localhost:5181',
]);

// DNS-rebinding defense: a malicious site can rebind its hostname to
// 127.0.0.1, making the browser send SAME-ORIGIN requests (no Origin header,
// which the CORS check deliberately passes for curl/MCP clients) with
// Host: attacker.com:8090. Rejecting unknown Hosts closes that hole. The
// :5179 entries cover the Vite dev proxy, which forwards the original Host.
const ALLOWED_HOSTS = new Set([
  `127.0.0.1:${PORT}`,
  `localhost:${PORT}`,
  '127.0.0.1:5179',
  'localhost:5179',
  '127.0.0.1:5181',
  'localhost:5181',
]);

// Optional always-on hardening (site-docs/always-on.mdx). When the auth gate is
// ACTIVE (non-loopback bind + PENDPOST_AUTH_TOKEN set), the bearer token is the
// security boundary, so the public host(s) the deployment is reached at are
// allowed too. PENDPOST_PUBLIC_HOST is a comma-list of host[:port] (e.g.
// "pendpost.example.com" or "100.64.0.2:8090"). With the loopback default the gate
// is OFF and these allowlists stay byte-for-byte unchanged.
if (authGateEnabled()) {
  for (const h of String(process.env.PENDPOST_PUBLIC_HOST || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    ALLOWED_HOSTS.add(h);
    ALLOWED_ORIGINS.add(`https://${h}`);
    ALLOWED_ORIGINS.add(`http://${h}`);
  }
}

// Spec 56: GET /api/session hands the Studio token to these same Origins (plus same-origin
// fetch metadata), so the SPA served by the Vite dev server gets it too.
setSessionOrigins(ALLOWED_ORIGINS);

const server = http.createServer(async (req, res) => {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    sendJson(res, 421, errorBody('invalid_input', `host not allowed: ${host || '(missing)'}`));
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    if (!ALLOWED_ORIGINS.has(origin)) {
      sendJson(res, 403, errorBody('invalid_input', `origin not allowed: ${origin}`));
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, ${STUDIO_TOKEN_HEADER}`);
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  } catch {
    sendJson(res, 400, errorBody('invalid_input', 'bad url'));
    return;
  }
  // Optional auth gate (off by default; see lib/flags.mjs). A no-op on the loopback
  // default - checkAuth returns ok without reading the request - so the local
  // posture is byte-for-byte unchanged. When active it fail-closes every face (api,
  // mcp, media, spa) on a missing/wrong bearer token. The readiness probe
  // (GET /api/health) is exempt so always-on platform health checks (Fly, Render,
  // Railway) work without the token; it returns only setup/readiness status.
  if (!(req.method === 'GET' && url.pathname === '/api/health')) {
    const gate = checkAuth(req);
    if (!gate.ok) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      sendJson(res, gate.status, errorBody('invalid_input', gate.message));
      return;
    }
  }
  try {
    if (url.pathname === '/mcp') return await handleMcp(req, res);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname === '/media') return serveMedia(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    logLine('err', `${req.method} ${url.pathname}: ${err.stack || err.message}`);
    if (!res.headersSent) sendJson(res, 500, errorBody('engine_failure', err.message));
    return undefined;
  }
});

// Under launchd KeepAlive an unhandled EADDRINUSE would crash-loop the agent
// (SCHED-2). Exit 0 = clean for launchd; ThrottleInterval paces any retries.
// EXCEPT in stdio mode (bin/pendpost.mjs --stdio sets PENDPOST_STDIO=1): there an
// exit would hand the MCP client a dead server, so the process keeps serving MCP
// over stdio in-process with no dashboard. It runs only the idempotent client
// migration, never the scheduler or the other boot jobs: whoever holds the port
// (usually another pendpost) owns publishing, and two schedulers would double-fire.
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && process.env.PENDPOST_STDIO === '1') {
    logLine('warn', `port ${PORT} already in use - stdio mode keeps serving MCP in-process WITHOUT the dashboard or the scheduler (set PENDPOST_PORT to a free port for a dashboard; when a pendpost holds the port, PENDPOST_STDIO_ATTACH=auto attaches to it instead)`);
    try { initMultiClient(); } catch (e) { logLine('warn', `client registry init failed: ${e.message}`); }
    return;
  }
  if (err.code === 'EADDRINUSE') {
    logLine('err', `port ${PORT} already in use - another pendpost instance is running; exiting cleanly`);
    process.exit(0);
  }
  logLine('err', `server error: ${err.stack || err.message}`);
  process.exit(1);
});

// Opt-in periodic GitHub update check: refresh the update status (the SPA's
// "update available" prompt reads it via /api/health) shortly after boot and
// every 30 min, by spawning the READ-ONLY git-check. Gated on the .build-on-boot
// sentinel so shipped installs stay dormant; a no-op off a git checkout. Both
// timers are unref'd so they never keep the process alive.
function startUpdateCheckSchedule() {
  if (!existsSync(path.join(REPO_ROOT, '.build-on-boot'))) return;
  const script = path.join(REPO_ROOT, 'scripts', 'dashboard-build.mjs');
  const run = () => execFile(process.execPath, [script, 'git-check'], { cwd: REPO_ROOT }, () => {});
  setTimeout(run, 12_000).unref();
  setInterval(run, 30 * 60 * 1000).unref();
  // The quiet local update (lib/self-update.mjs): commits merged into this checkout
  // with no version change apply by themselves once HEAD is stable and nothing runs.
  // PENDPOST_QUIET_UPDATES=0 switches it off.
  selfUpdate.start();
}

server.listen(PORT, HOST, () => {
  logLine('ok', `pendpost ${VERSION} on http://${HOST}:${PORT} (dashboard / · api /api · mcp /mcp) pid ${process.pid}`);
  // Idempotent, zero-loss boot migration of any legacy single workspace into
  // data/clients/default/ - MUST run before the scheduler/sentinel touch state,
  // so they read the migrated per-client files (activeRoot()), not the originals.
  // What's new (lib/whats-new.mjs): with no seen record yet, decide fresh install vs
  // existing one BEFORE initMultiClient creates data/clients.json. Best-effort.
  try { seedSeen(); } catch (err) { logLine('warn', `could not seed the what's new marker: ${err.message}`); }
  initMultiClient();
  // A fresh installation starts "within limits"; every other one keeps what it has.
  try { startFresh(); } catch (e) { logLine('warn', `agent permission: ${e.message}`); }
  // Spec 56: the owner's CLI/curl path to the per-process Studio token (~/.pendpost/studio-token,
  // 0600, overwritten on every boot, outside the served workspace). Best-effort: without the file the Studio still works, only hand-run owner
  // calls lose their token source, so a write failure is logged, never fatal.
  try { logLine('ok', `studio token written to ${writeStudioTokenFile()}`); } catch (err) {
    logLine('warn', `could not write the studio token file: ${err.message}`);
  }
  absorbMetaBlockSentinel();
  bootScheduler();
  bootNotifier();
  // Spec 48 (R10): the client review link listener. A SEPARATE http.createServer
  // (its own host/port from PENDPOST_REVIEW_HOST/PORT, /review/* only, never a path
  // to /api or /mcp), fail-closed: it runs only while an active reviewer exists.
  bootReviewServer();
  startHealthSchedule();
  startUpdateCheckSchedule();
  // The opt-in anonymous weekly install ping (lib/install-ping.mjs). Off by default, so this
  // only arms an unref'd timer that reads one small file; it sends nothing unless the owner
  // turned the ping on in Settings. Never throws, never delays boot.
  bootInstallPing();
  // US-ASSET-13 follow-up: one-time, best-effort first-frame cover backfill for
  // every active client's cover-less media. Fire-and-forget so it never delays
  // listen; idempotent, so it is a near-no-op on every boot after the first.
  bootCoverBackfill();
  // The repair half of the Termin invariant: createPost fences every write path, but
  // cannot reach rows already on disk (written before the gate, hand-edited, restored
  // from a backup). A dateless post mints zero publish lanes and rots as 'waiting-due'
  // forever, so heal it here. Same posture as the cover backfill - fire-and-forget,
  // idempotent, a near-no-op once clean - but refuses in dev:live (schedule state).
  bootScheduleBackfill();
  // A change of many posts that a stopped engine broke off: into Activity, with its undo.
  bootChangeHeal(backfillClientIds());
  // Demo safety (lib/demo.mjs): an install from before 2.13.1 may still hold the example
  // campaign with its pre-approved Instagram teaser. Set that unmodified post back to draft
  // and mark it demo, so it never publishes to a real account. The publish gate already
  // refuses it before this runs; this makes the Studio show it honestly. Fire-and-forget.
  bootDemoPark();
  // Heal a half-written cloud connection (api key present, workspaceId lost from
  // cloud.json): one authenticated read re-links the install. Fire-and-forget and a
  // no-op when connected or keyless, so it never delays boot or touches brand flags.
  // Then hand the cloud any sign-in written while pendpost was down (a hand-run CLI auth):
  // each cloud-managed brand whose .env changed since its last seal is resealed once.
  healConnection().then(
    (r) => { if (r.healed) logLine('ok', `cloud connection healed (workspace ${r.workspaceId})`); },
    () => { /* best-effort: the Cloud page's reconnect action retries on demand */ },
  ).then(() => resealChangedBrands()).then(
    (rows) => {
      for (const r of rows || []) {
        if (r.ok) logLine('ok', `cloud: resealed ${r.clientId} (its .env changed since the last seal)`);
        else logLine('warn', `cloud: could not reseal ${r.clientId} at boot (${r.reason}); Re-sync now on the cloud page retries`);
      }
    },
    () => { /* best-effort */ },
  );
});
