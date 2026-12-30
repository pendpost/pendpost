// stdio.mjs - native MCP stdio transport. Reads newline-delimited JSON-RPC from
// stdin, dispatches through the SAME handleRpc the HTTP face (POST /mcp) uses, and
// writes responses to stdout. This is the one-click Claude Desktop / .mcpb path.
//
// stdout is the protocol channel: callers MUST keep every log on stderr
// (bin/pendpost.mjs redirects console.* in --stdio mode). MCP stdio framing is
// newline-delimited JSON; JSON.stringify emits no raw newlines, so one reply is
// one line.
//
// Two transports live here:
//   - runStdio(): the in-process face (handleRpc from lib/mcp.mjs, loaded lazily so
//     the proxy below never boots the engine it does not need).
//   - runStdioProxy(baseUrl): the ATTACH face (PENDPOST_STDIO_ATTACH=auto, the
//     default). When a pendpost already serves the dashboard on this machine, the
//     stdio process forwards every JSON-RPC line to that instance's POST /mcp
//     instead of booting a second server, so one engine (one scheduler, one state)
//     answers both faces.
import http from 'node:http';

// The key of this agent connection (lib/agent-keys.mjs), given in the MCP client's own settings:
// passed on as a header when attached, used directly when served in-process.
const agentKey = () => String(process.env.PENDPOST_AGENT_KEY || '').trim();

let handleRpcFn = null;
async function handleRpc(msg) {
  if (!handleRpcFn) ({ handleRpc: handleRpcFn } = await import('./mcp.mjs'));
  return handleRpcFn(msg, { agentKey: agentKey() });
}

// Dispatch one parsed JSON-RPC message, never throwing. A thrown handler becomes
// a -32603 for requests and is swallowed for notifications (no id), mirroring the
// per-message isolation in lib/mcp.mjs handleMcp.
async function safe(msg) {
  try {
    return await handleRpc(msg);
  } catch (err) {
    return msg && typeof msg === 'object' && msg.id !== undefined && msg.id !== null
      ? { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `internal error: ${err.message}` } }
      : null;
  }
}

// Process one input line -> array of reply objects to write (zero or more).
// Handles JSON parse errors and JSON-RPC batches independently. Exported so
// test/stdio-parity.test.mjs can exercise framing without spawning a process.
export async function processLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return [{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }];
  }
  if (Array.isArray(msg)) {
    return (await Promise.all(msg.map(safe))).filter(Boolean);
  }
  const reply = await safe(msg);
  return reply ? [reply] : [];
}

// Wire stdin -> handleRpc -> stdout. Non-blocking: attaches listeners and returns.
// Responses are id-tagged, so out-of-order completion is fine (JSON-RPC allows it).
export function runStdio() {
  let buf = '';
  let inFlight = 0;
  let ended = false;
  // stdout to a pipe is ASYNC in Node: exiting straight after write() cuts any
  // reply larger than the pipe buffer (~64 KB, e.g. a full tools/list). The empty
  // write's callback fires once every earlier write has been flushed.
  const maybeExit = () => { if (ended && inFlight === 0) process.stdout.write('', () => process.exit(0)); };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      inFlight += 1;
      processLine(line).then((replies) => {
        for (const r of replies) process.stdout.write(`${JSON.stringify(r)}\n`);
      }).finally(() => { inFlight -= 1; maybeExit(); });
    }
  });
  // When the client closes stdin, shut down once the replies already asked for are
  // written (this also stops the dashboard server, tying pendpost's lifecycle to the
  // MCP client that launched it).
  process.stdin.on('end', () => { ended = true; maybeExit(); });
  process.stdin.resume();
}

// ---------------------------------------------------------------------------
// Attach mode: stdio -> HTTP proxy to a running pendpost.

// One small HTTP exchange on loopback with node:http (not fetch: undici's default
// header timeout would cut a long tool call such as fetch_insights at 5 minutes).
// timeoutMs 0 = no timeout. Resolves { status, headers, body }; rejects on a
// network error (refused, reset, timed out).
function httpExchange(url, { method = 'GET', body, headers = {}, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: false }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (timeoutMs > 0) req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error(`timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' })));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// Is a pendpost answering at baseUrl? Reads GET /api/health (exempt from the auth
// gate) and checks its SHAPE, so some other service on the same port is never
// mistaken for pendpost. Resolves { pendpost: true, version, pid } or
// { pendpost: false, busy, reason }, where busy says whether the port is taken at
// all (a refused connection means it is free).
export async function probePendpost(baseUrl, { timeoutMs = 1000 } = {}) {
  let res;
  try {
    res = await httpExchange(`${baseUrl}/api/health`, { timeoutMs });
  } catch (err) {
    const busy = !/ECONNREFUSED|EADDRNOTAVAIL|ENOTFOUND/.test(`${err.code || ''} ${err.message}`);
    return { pendpost: false, busy, reason: err.code || err.message };
  }
  let body = null;
  try { body = JSON.parse(res.body); } catch { /* not JSON: not pendpost */ }
  const looksLikePendpost = res.status === 200 && body && typeof body === 'object'
    && body.ok === true && typeof body.version === 'string'
    && typeof body.pid === 'number' && 'schedulerRunning' in body;
  if (looksLikePendpost) return { pendpost: true, busy: true, version: body.version, pid: body.pid };
  return { pendpost: false, busy: true, reason: `GET /api/health answered HTTP ${res.status} without the pendpost health shape` };
}

const hasId = (m) => m && typeof m === 'object' && m.id !== undefined && m.id !== null;
const rpcError = (id, message) => ({ jsonrpc: '2.0', id, error: { code: -32603, message } });
const isRpc = (b) => b && typeof b === 'object' && !Array.isArray(b) && b.jsonrpc === '2.0';

// Error replies for every request in `msg` (a single message or a batch);
// notifications get none, exactly as a live server would answer.
function errorsFor(msg, message) {
  if (Array.isArray(msg)) return msg.filter(hasId).map((m) => rpcError(m.id, message));
  return hasId(msg) ? [rpcError(msg.id, message)] : [];
}

// Forward one stdin line to POST <baseUrl>/mcp and return the reply objects to
// write. Exported for tests. Never throws:
//   - 200 JSON (object or batch array) -> those replies (through transformReply);
//   - 202 (notification, or a batch of only notifications) -> nothing;
//   - a JSON-RPC error body on 400/415 (parse error, wrong content type) -> relayed;
//   - anything else (401 from the auth gate, a 500 page, the instance gone) ->
//     -32603 per request id, with a message that says what happened.
export async function proxyLine(line, baseUrl, { transformReply, authToken = process.env.PENDPOST_AUTH_TOKEN } = {}) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return [{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }];
  }
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  if (agentKey()) headers['x-pendpost-agent-key'] = agentKey();
  let res;
  try {
    // The stdio client's own PENDPOST_TOOLSET follows it onto the attached
    // instance (POST /mcp?toolset=...), so an attached session lists the same
    // profile an in-process one would. Unset = the instance's default (full).
    const toolset = String(process.env.PENDPOST_TOOLSET || '').trim();
    const mcpPath = toolset ? `/mcp?toolset=${encodeURIComponent(toolset)}` : '/mcp';
    res = await httpExchange(`${baseUrl}${mcpPath}`, { method: 'POST', body: line, headers });
  } catch (err) {
    return errorsFor(msg, `the pendpost instance this stdio session attached to (${baseUrl}) is not reachable (${err.code || err.message}). Start pendpost again (npx -y pendpost) and retry: this session retries it on every call.`);
  }
  if (res.status === 202) return [];
  let body;
  try { body = JSON.parse(res.body); } catch { body = undefined; }
  let replies;
  if (Array.isArray(body) && body.every(isRpc)) replies = body;
  else if (isRpc(body)) replies = [body];
  else return errorsFor(msg, `the pendpost instance at ${baseUrl} answered POST /mcp with HTTP ${res.status}${body && body.message ? `: ${body.message}` : ''}`);
  if (typeof transformReply !== 'function') return replies;
  const requests = Array.isArray(msg) ? msg : [msg];
  const out = [];
  for (const reply of replies) {
    const request = requests.find((r) => hasId(r) && r.id === reply.id) || (Array.isArray(msg) ? undefined : msg);
    let next = reply;
    try {
      const t = await transformReply(reply, request);
      if (t !== undefined) next = t;
    } catch (err) {
      next = hasId(reply) ? rpcError(reply.id, `internal error: ${err.message}`) : null;
    }
    if (next) out.push(next);
  }
  return out;
}

// Wire stdin -> POST <baseUrl>/mcp -> stdout. Non-blocking: attaches listeners and
// returns. If the attached instance goes away mid-session, each request gets a
// well-formed -32603 naming the instance and the proxy KEEPS SERVING: every later
// line retries the instance, so a dashboard restart (self-update, launchd) heals the
// session by itself. It deliberately does not take the port over itself, which would
// race the restarting dashboard. stdin end -> onEnd (exit 0) once the in-flight
// replies are written. transformReply(reply, request) may rewrite (return a new
// object) or drop (return null) each reply; returning undefined keeps it as is.
export function runStdioProxy(baseUrl, {
  transformReply, input = process.stdin, output = process.stdout, onEnd = () => process.exit(0),
} = {}) {
  let buf = '';
  let inFlight = 0;
  let ended = false;
  const maybeEnd = () => { if (ended && inFlight === 0) output.write('', () => onEnd()); }; // flush first (see runStdio)
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      inFlight += 1;
      proxyLine(line, baseUrl, { transformReply }).then((replies) => {
        for (const r of replies) output.write(`${JSON.stringify(r)}\n`);
      }).finally(() => { inFlight -= 1; maybeEnd(); });
    }
  });
  input.on('end', () => { ended = true; maybeEnd(); });
  input.resume();
}
