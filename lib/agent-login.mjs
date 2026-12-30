// agent-login.mjs - the button "Connect Claude Code" on the Setup page.
//
// The agent pendpost spawns needs its own token, and Claude Code hands one out in exactly one
// way: `claude setup-token`, an interactive program that opens the browser and prints the token
// once. This runs that program for the owner after their click, so nobody has to open a terminal.
//
// THE RULES IT KEEPS:
//   - The command is a constant. The only thing that varies is the path of the program, found by
//     lib/agent-runner.mjs from its frozen table, and it travels as an env variable, never as
//     shell text. The one typed input (the code the sign-in page can show) is checked against a
//     strict alphabet and typed into the program, never into a shell.
//   - The token goes from the program's output into .env and nowhere else. No route returns it,
//     no log line holds it, and the output is dropped the moment the run ends. A failure answers
//     with a code from this file, never with a line the program printed.
//   - One run per project. Starting again ends the one before.
//
// WHY `script`: the program refuses to work without a terminal, and Node cannot open one without
// a dependency. macOS and Linux both ship /usr/bin/script, which can. Windows has no such thing,
// so there the button is not offered (available: false).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_PROVIDERS, isSupportedProvider, resolveAgentBin } from './agent-runner.mjs';
import { boundClientId } from './context.mjs';

// The wide terminal keeps the token and the address on one line each.
// Its process id comes first, so that ending the run ends the program too: it sits in a session of its own.
const INNER = 'echo pendpost-login-pid $$ .; stty cols 500 rows 50; exec "$PENDPOST_LOGIN_BIN" setup-token';
const END_MARK = 'pendpost-login-ended';
// `cat |` in front: Node's stdin pipe is a socket, and script on macOS refuses a socket.
const COMMANDS = Object.freeze({
  darwin: `cat | { "$PENDPOST_SCRIPT_BIN" -q /dev/null /bin/sh -c '${INNER}'; echo; echo ${END_MARK}; }`,
  linux: `cat | { "$PENDPOST_SCRIPT_BIN" -qec '${INNER}' /dev/null; echo; echo ${END_MARK}; }`,
});
const SIGN_IN_HOSTS = new Set(['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com']);
const TOKEN_RE = /(sk-ant-oat\d\d-[A-Za-z0-9_-]{60,})(?=\s)/;
const CODE_RE = /^[A-Za-z0-9_#.~-]{8,1024}$/;
const OUTPUT_CAP = 64 * 1024;
export const LOGIN_TIMEOUT_MS = 10 * 60_000;

const runs = new Map(); // client id -> { state, code, authUrl, at, child, output, timer }

const scriptBin = () => {
  const p = process.env.PENDPOST_SCRIPT_BIN || '/usr/bin/script';
  try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { return null; }
};

/** Can the button work here? { available, reason: null | 'unsupported' | 'not_installed' | 'no_terminal' } */
export function agentLoginAvailable(provider = 'claude-code') {
  if (!isSupportedProvider(provider) || AGENT_PROVIDERS[provider].authCmd !== 'claude setup-token') return { available: false, reason: 'unsupported' };
  if (!resolveAgentBin(provider)) return { available: false, reason: 'not_installed' };
  if (!COMMANDS[process.platform] || !scriptBin()) return { available: false, reason: 'no_terminal' };
  return { available: true, reason: null };
}

// What a terminal draws with, taken out: titles and links (OSC), then colours and moves (CSI).
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '');

export function findToken(output) {
  const m = TOKEN_RE.exec(plain(output));
  return m ? m[1] : null;
}
export function findSignInUrl(output) {
  for (const m of plain(output).matchAll(/(https:\/\/\S+)(?=\s)/g)) {
    try { if (SIGN_IN_HOSTS.has(new URL(m[1]).host)) return m[1]; } catch { /* not an address */ }
  }
  return null;
}

// Built from {}, like the agent's own (lib/agent-runner.mjs childEnv): the daemon's environment
// carries every platform's credentials, and this program needs none of them. The display names
// are what a Linux desktop needs to open the browser.
function loginEnv(bin) {
  const env = {
    HOME: os.homedir(),
    PATH: [...new Set([path.dirname(bin), path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(path.delimiter),
    TERM: 'xterm-256color',
    PENDPOST_LOGIN_BIN: bin,
    PENDPOST_SCRIPT_BIN: scriptBin(),
  };
  for (const k of ['USER', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return env;
}

const PID_RE = /pendpost-login-pid (\d+) \./;

function stop(run) {
  clearTimeout(run.timer);
  run.output = '';
  const { child } = run;
  run.child = null;
  if (!child) return;
  try { child.stdin.end(); } catch { /* gone */ }
  // The whole group: sh, cat, script. The program itself loses its terminal and ends with it.
  // Killed outright: script on Linux can sit on a SIGTERM while its program is closing.
  for (const pid of [run.pid, child.pid]) if (pid > 1) try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
}

function settle(run, state, code = null) {
  if (run.state !== 'running') return;
  run.state = state;
  run.code = code;
  run.authUrl = null;
  stop(run);
}

/**
 * Start the sign-in for the bound project. `onToken(token)` stores it and may throw; it is called
 * at most once. Returns the public status, or { error: reason } when it cannot run here.
 */
export function startAgentLogin({ provider = 'claude-code', onToken, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const can = agentLoginAvailable(provider);
  if (!can.available) return { error: can.reason };
  const id = boundClientId();
  const prior = runs.get(id);
  if (prior) settle(prior, 'failed', 'canceled');

  const child = spawn('/bin/sh', ['-c', COMMANDS[process.platform]], {
    env: loginEnv(resolveAgentBin(provider)), cwd: os.homedir(), detached: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const run = { state: 'running', code: null, authUrl: null, at: new Date().toISOString(), child, pid: null, output: '', timer: null };
  runs.set(id, run);
  child.stdin.on('error', () => { /* the program ended first */ });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (run.state !== 'running') return;
    run.output = (run.output + chunk).slice(-OUTPUT_CAP);
    run.pid = run.pid || Number(PID_RE.exec(run.output)?.[1]) || null;
    run.authUrl = run.authUrl || findSignInUrl(run.output);
    const token = findToken(run.output);
    if (token) {
      let stored = false;
      try { onToken(token); stored = true; } catch { /* the code below says it; the reason could quote the value */ }
      settle(run, stored ? 'connected' : 'failed', stored ? null : 'not_saved');
    } else if (/OAuth\s*error/.test(plain(run.output))) settle(run, 'failed', 'refused');
    else if (run.output.includes(END_MARK)) settle(run, 'failed', 'ended');
  });
  child.on('error', () => settle(run, 'failed', 'ended'));
  child.on('exit', () => settle(run, 'failed', 'ended'));
  run.timer = setTimeout(() => settle(run, 'failed', 'timeout'), timeoutMs);
  run.timer.unref?.();
  return readAgentLogin();
}

/** The status of the bound project's run. Never the output, never the token. */
export function readAgentLogin() {
  const run = runs.get(boundClientId());
  if (!run) return { state: 'idle', code: null, authUrl: null, at: null };
  return { state: run.state, code: run.code, authUrl: run.authUrl, at: run.at };
}

/** The code the sign-in page shows when it cannot reach the program by itself. */
export function typeAgentLoginCode(code) {
  const run = runs.get(boundClientId());
  if (!run || run.state !== 'running') return { error: 'not_running' };
  const v = String(code || '').trim();
  if (!CODE_RE.test(v)) return { error: 'bad_code' };
  run.child.stdin.write(v);
  // Enter on its own: together with the code it would count as part of the pasted text.
  setTimeout(() => { try { run.child?.stdin.write('\r'); } catch { /* ended */ } }, 300);
  return readAgentLogin();
}

export function cancelAgentLogin() {
  const run = runs.get(boundClientId());
  if (run) settle(run, 'failed', 'canceled');
  return readAgentLogin();
}
