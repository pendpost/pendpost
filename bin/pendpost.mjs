#!/usr/bin/env node
// bin/pendpost.mjs - the `pendpost` / `npx pendpost` entry point. Builds the
// dashboard on first run if it is not present, then boots the server. The runtime
// is live by default (lanes publish for real once a credential is connected; a lane
// without one fails honestly at use); mock is an explicit opt-in via
// PENDPOST_MODE=mock (lib/mode.mjs). `--stdio` speaks MCP over stdio and, when a
// pendpost already runs on the port, attaches to it (PENDPOST_STDIO_ATTACH).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSTALL_ROOT = path.resolve(__dirname, '..');

const arg = process.argv[2];

if (arg === '--help' || arg === '-h') {
  console.log(`pendpost - agent-operated social ops with a human approval gate

Usage: pendpost [--help] [--version] [--stdio]
       pendpost connect <platform> [--client <id>] [--root <dir>] [flags...]
       pendpost run <platform> <subcommand> [args...]

Starts the local pendpost server (dashboard + REST /api + MCP /mcp) on
http://127.0.0.1:8090. The runtime is live: a lane publishes for real once its
credential is connected (mock is opt-in with PENDPOST_MODE=mock).

  connect <platform>   run a platform's credential ceremony from any folder:
                       youtube|yt, meta|facebook|fb|instagram|ig, linkedin|li,
                       x|twitter, telegram, discord, reddit, pinterest, tiktok,
                       mastodon, wordpress|wp, ghost, nostr, gbp|google-business.
                       The credential lands in the workspace .env (--root <dir>
                       picks the workspace, --client <id> the client). Run
                       'pendpost connect' with no platform for details.
  run <platform> <sub> run any other engine verb, e.g.
                       'pendpost run nostr keygen --save' or
                       'pendpost run reddit radar --query "..."'
                       (also the radar lanes bluesky, hacker-news|hn, github, feed).
  --stdio              speak MCP over stdio (Claude Desktop, Cursor, .mcpb). If a
                       pendpost already answers on the port, stdio attaches to it
                       (one engine, one dashboard) instead of starting a second
                       server; if the port is taken by something else, MCP is
                       still served in-process, without the dashboard.

Environment:
  PENDPOST_PORT          port to bind and to attach to (default 8090)
  PENDPOST_ROOT          workspace dir for .env + config.json + data/. Set it:
                         otherwise drafts live in the npm cache under npx
  PENDPOST_MODE          "live" (default) or "mock" (every lane simulated)
  PENDPOST_HOST          bind host (default 127.0.0.1; the docker image sets 0.0.0.0)
  PENDPOST_CLI_STYLE     form of the connect commands pendpost shows: auto
                         (default) | npx | node
  PENDPOST_STDIO_ATTACH  --stdio attaches to a running pendpost: auto (default) | off
  PENDPOST_AGENT_KEY     --stdio: the key of this agent, from Setup, "Your agent"
  PENDPOST_TOOLSET       which MCP tools tools/list returns: full (default) | core |
                         a comma list of groups and/or tool names

Connect platforms with 'pendpost connect <platform>' or the dashboard Setup tab.
Docs: https://docs.pendpost.com`);
  process.exit(0);
}

if (arg === '--version' || arg === '-v') {
  const pkg = JSON.parse(fs.readFileSync(path.join(INSTALL_ROOT, 'package.json'), 'utf8'));
  console.log(pkg.version);
  process.exit(0);
}

// `connect <platform>` / `run <platform> <subcommand>`: one command, runnable from ANY
// folder (an npx install has no scripts/ in the operator's folder), that runs an engine
// verb without booting the server. `connect` shells out to the platform's existing
// connect ceremony (the SAME one the GUI Setup page runs); `run` reaches any other engine
// verb (nostr keygen, reddit radar, ...). The lane table is lib/cli-command.mjs CLI_LANES,
// the same one that renders surfaced ceremony commands, so the two cannot drift. The
// engine self-roots on the active client (envPath() -> activeRoot()), so the credential
// lands in the active client's .env regardless of where this is run from; `--root <dir>`
// points it at another workspace (sets PENDPOST_ROOT for the child). Every other flag
// (--client, --client-id, --system-user-token, ...) passes straight through.
if (arg === 'connect' || arg === 'run') {
  const { resolveLane, laneList, CLI_LANES } = await import(pathToFileURL(path.join(INSTALL_ROOT, 'lib', 'cli-command.mjs')).href);
  const isRun = arg === 'run';
  const name = String(process.argv[3] || '');
  const lane = name.startsWith('-') ? null : resolveLane(name);
  const connectHelp = `pendpost connect <platform> [--client <id>] [--root <dir>] [flags...]
  run the platform's credential ceremony from any folder.

Platforms (aliases after |):
  ${laneList({ connectOnly: true }).join('\n  ')}

  --client <id>   the client whose .env receives the credential (multi-client workspaces)
  --root <dir>    the pendpost workspace (sets PENDPOST_ROOT; default: the install's own)

Examples:
  pendpost connect youtube                 mint a YouTube credential (opens your browser)
  pendpost connect meta --system-user-token <TOKEN> --page-id <ID>
  pendpost connect telegram --client acme  validate a bot token + channel for client acme

Credentials are written to the target client's .env on this machine, never sent anywhere.
Portal values pass straight through, e.g. pendpost connect youtube --client-id ... --client-secret ...
Any other engine verb: pendpost run <platform> <subcommand> [args...] (pendpost run for the list).`;
  const runHelp = `pendpost run <platform> <subcommand> [--root <dir>] [args...]
  run any engine verb from any folder (the npx-safe form of node scripts/<x>-social.mjs <subcommand>).

Platforms (aliases after |):
  ${laneList().join('\n  ')}

Examples:
  pendpost run nostr keygen --save
  pendpost run reddit radar --query '{"keywords":["buffer alternative"]}'
  pendpost run telegram owner-chat --client acme

Run 'pendpost run <platform>' with no subcommand to see that engine's own usage.`;
  if (!name || name === '--help' || name === '-h' || name === 'help') {
    console.log(isRun ? runHelp : connectHelp);
    process.exit(0);
  }
  if (!lane || (!isRun && !lane.connect)) {
    const why = lane ? `'${name}' has no connect ceremony (use: pendpost run ${lane.platform} <subcommand>)` : `unknown platform '${name}'`;
    console.error(`pendpost ${arg}: ${why}.\n`);
    console.error(isRun ? runHelp : connectHelp);
    process.exit(1);
  }
  // Strip --root <dir> / --root=<dir> from the passthrough; it becomes PENDPOST_ROOT.
  const rest = process.argv.slice(4);
  const passthrough = [];
  const env = { ...process.env };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    let dir;
    if (a === '--root') { dir = rest[i + 1]; i += 1; }
    else if (a.startsWith('--root=')) dir = a.slice('--root='.length);
    else { passthrough.push(a); continue; }
    if (!dir || dir.startsWith('--')) {
      console.error(`pendpost ${arg}: --root needs a directory.`);
      process.exit(1);
    }
    env.PENDPOST_ROOT = path.resolve(dir);
  }
  const script = path.join(INSTALL_ROOT, 'scripts', CLI_LANES[lane.platform].script);
  // connect -> the lane's ceremony subcommand; run -> the caller's subcommand verbatim
  // (none prints the engine's own usage).
  const argv = isRun ? passthrough : [lane.connect, ...passthrough];
  const res = spawnSync(process.execPath, [script, ...argv], { stdio: 'inherit', env });
  process.exit(res.status == null ? 1 : res.status);
}

// `--stdio`: speak MCP over stdio (the one-click .mcpb path) IN ADDITION to the
// local dashboard. stdout is the JSON-RPC channel, so every log must go to stderr;
// redirect console.* BEFORE booting the server so no banner can corrupt the
// protocol. childStdio routes the (rare) first-run dashboard build to stderr too.
const STDIO = arg === '--stdio';
if (STDIO) {
  console.log = (...a) => console.error(...a);
  console.info = (...a) => console.error(...a);
  console.debug = (...a) => console.error(...a);
}
const childStdio = STDIO ? ['ignore', 2, 2] : 'inherit';

// Attach-or-boot (PENDPOST_STDIO_ATTACH = auto (default) | off). A second stdio
// client, or a client started while `npx pendpost` already serves the dashboard,
// used to hit EADDRINUSE and exit 0, leaving the MCP client a dead server. Now:
//   - auto + a pendpost answers GET /api/health on loopback: proxy every JSON-RPC
//     line to its POST /mcp (lib/stdio.mjs runStdioProxy). One engine, one
//     scheduler, one dashboard; no second server is booted.
//   - the port is taken by something else (or attach is off): boot in-process
//     anyway. PENDPOST_STDIO=1 tells server.mjs to keep serving MCP over stdio on
//     EADDRINUSE (no dashboard) instead of its launchd-friendly exit 0, and the
//     dashboard build is skipped since nothing could serve it.
//   - the port is free: boot in-process exactly as before (dashboard + stdio).
// The probe always dials 127.0.0.1: PENDPOST_HOST may be 0.0.0.0, which still
// answers on loopback.
let ATTACHED = false;
let PORT_TAKEN = false;
if (STDIO) {
  process.env.PENDPOST_STDIO = '1';
  const rawAttach = String(process.env.PENDPOST_STDIO_ATTACH || 'auto').trim().toLowerCase();
  const attachOff = ['off', '0', 'false', 'no'].includes(rawAttach);
  if (!attachOff && !['auto', 'on', '1', 'true', 'yes', ''].includes(rawAttach)) {
    console.error(`[pendpost] PENDPOST_STDIO_ATTACH="${rawAttach}" is not auto or off; using auto`);
  }
  const stdioPort = Number(process.env.PENDPOST_PORT || 8090);
  const loopback = `http://127.0.0.1:${stdioPort}`;
  const stdioLib = await import(pathToFileURL(path.join(INSTALL_ROOT, 'lib', 'stdio.mjs')).href);
  const probe = await stdioLib.probePendpost(loopback, { timeoutMs: 1000 });
  if (probe.pendpost && !attachOff) {
    console.error(`[pendpost] stdio attached to the running pendpost ${probe.version} (pid ${probe.pid}): MCP calls go to ${loopback}/mcp, dashboard at ${loopback}/`);
    // transformReply is the hook for a reply rewrite on this face (e.g. a
    // tools/list filter); none is applied here, the instance answers as it is.
    stdioLib.runStdioProxy(loopback);
    ATTACHED = true;
  } else if (probe.busy) {
    PORT_TAKEN = true;
    const who = probe.pendpost
      ? `a running pendpost ${probe.version} (attach is off: PENDPOST_STDIO_ATTACH=off)`
      : `something that is not pendpost (${probe.reason})`;
    console.error(`[pendpost] port ${stdioPort} is taken by ${who}; serving MCP over stdio in-process WITHOUT the dashboard or the scheduler`);
  }
}

// Build the dashboard on first run if missing (a published package ships
// app/dist; a fresh git checkout does not). Not needed when stdio attached to a
// running instance or the port is taken (nothing in this process could serve it).
const distIndex = path.join(INSTALL_ROOT, 'app', 'dist', 'index.html');
if (!ATTACHED && !PORT_TAKEN && !fs.existsSync(distIndex)) {
  const appDir = path.join(INSTALL_ROOT, 'app');
  console.error('[pendpost] building the dashboard (one time)...');
  if (!fs.existsSync(path.join(appDir, 'node_modules'))) {
    const install = spawnSync('npm', ['install'], { cwd: appDir, stdio: childStdio, shell: process.platform === 'win32' });
    if (install.status !== 0) { console.error('[pendpost] npm install failed in app/ - cannot build the dashboard.'); process.exit(1); }
  }
  const build = spawnSync('npm', ['run', 'build'], { cwd: appDir, stdio: childStdio, shell: process.platform === 'win32' });
  if (build.status !== 0) { console.error('[pendpost] dashboard build failed.'); process.exit(1); }
}

// Boot the server in THIS process (server.mjs runs server.listen() at module load).
if (!ATTACHED) await import(pathToFileURL(path.join(INSTALL_ROOT, 'server.mjs')).href);

// In --stdio mode, attach the stdio MCP transport once the in-process state is up.
// It dispatches through the SAME handler as POST /mcp (lib/mcp.mjs handleRpc), so
// the .mcpb stdio face and the HTTP face stay in lockstep. Non-blocking.
if (STDIO && !ATTACHED) {
  const { runStdio } = await import(pathToFileURL(path.join(INSTALL_ROOT, 'lib', 'stdio.mjs')).href);
  runStdio();
}

// Concise ready banner, printed once the server answers. The URL is built from
// the SAME env defaults server.mjs binds (PENDPOST_PORT / PENDPOST_HOST), so
// it always matches the listening socket. We poll /api/health (bounded, ~6s) so
// the banner appears only after the server is actually up, not before it binds.
// Under --stdio the console.* redirect sends this to stderr (the human still sees
// where to open the approval dashboard; stdout stays a clean protocol channel).
const PORT = Number(process.env.PENDPOST_PORT || 8090);
const HOST = process.env.PENDPOST_HOST || '127.0.0.1';
const URL_BASE = `http://${HOST}:${PORT}`;
// The SAME derivation as lib/mode.mjs resolveMode(): mock is an explicit
// opt-in (PENDPOST_MODE=mock); everything else is live. There is no auto
// fallback - a lane with no credential is live-but-unauthenticated and fails
// honestly at use.
const MODE = String(process.env.PENDPOST_MODE || '').trim().toLowerCase() === 'mock' ? 'mock' : 'live';
const modeNote = MODE === 'mock'
  ? 'Mode: mock - every lane is simulated; no real API calls.'
  : 'Mode: live - lanes publish for real where a credential is connected (mock is opt-in via PENDPOST_MODE=mock).';

async function waitListening() {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${URL_BASE}/api/health`);
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// No banner when stdio attached or the port was taken: this process serves no
// dashboard, and the health poll would answer from the OTHER listener.
if (!ATTACHED && !PORT_TAKEN && await waitListening()) {
  console.log(`\npendpost is ready at ${URL_BASE}`);
  console.log('Open the Setup tab to connect platforms (or skip the ones you do not use).');
  console.log(modeNote);
}
