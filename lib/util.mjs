// util.mjs - shared helpers for the pendpost server (zero-dep).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Two distinct roots:
//  - INSTALL_ROOT / REPO_ROOT: where the code + built assets live (lib/, scripts/,
//    app/dist, the shipped default rules.json). Always resolved from this file.
//  - WORKSPACE_ROOT: where the OWNER'S data lives (.env, config.json, state.json,
//    data/). Defaults to the install dir so a plain checkout just works, but is
//    overridable via PENDPOST_ROOT so one install can serve a separate workspace
//    (npx, docker, multi-tenant). STUDIO_ROOT stays an alias for WORKSPACE_ROOT.
const INSTALL_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = INSTALL_ROOT;
// PENDPOST_MODE=mock with no PENDPOST_ROOT runs in a per-user temp workspace, not
// the install dir: under npx the install dir is the npm cache and in a checkout it
// holds real client data, so the mock-root fence (lib/mode.mjs) refused the bare
// `PENDPOST_MODE=mock npx pendpost` the docs give as the risk-free first run. The
// path is deterministic (not mkdtemp) so every process of one run agrees on it;
// seedMockDemoRoot (lib/multi-client.mjs) creates it empty on first boot.
const MOCK_REQUESTED = String(process.env.PENDPOST_MODE || '').trim().toLowerCase() === 'mock';
export const MOCK_AUTO_ROOT = MOCK_REQUESTED && !process.env.PENDPOST_ROOT;
export const WORKSPACE_ROOT = path.resolve(
  process.env.PENDPOST_ROOT
    || (MOCK_AUTO_ROOT ? path.join(os.tmpdir(), `pendpost-mock-${process.getuid?.() ?? 'user'}`) : INSTALL_ROOT),
);
export const STUDIO_ROOT = WORKSPACE_ROOT;
export const DATA_ROOT = path.join(WORKSPACE_ROOT, 'data');
export const VERSION = '2.18.1';

// The .env now lives in the ACTIVE client subtree, not at WORKSPACE_ROOT.
// envPath() resolves it from activeRoot() at call time (lib/context.mjs): the
// bound client's root when withClient() is active, the active client's root once
// migrated, or the legacy WORKSPACE_ROOT in the un-migrated single-workspace
// fallback - so existing behavior is preserved when no clients.json exists.
// Imported lazily to avoid an import-time cycle (context.mjs imports util.mjs);
// the binding is only ever read inside these function bodies, never at top level.
import { activeRoot } from './context.mjs';
export function envPath() {
  return path.join(activeRoot(), '.env');
}
// Back-compat alias: some modules import ENV_PATH. It is a FUNCTION returning the
// activeRoot()-resolved path (a value snapshot would freeze the wrong root). Call
// it: ENV_PATH(). Internal readers use envPath() directly.
export const ENV_PATH = envPath;

// The INSTALL-GLOBAL .env (WORKSPACE_ROOT/.env), independent of the active client.
// Reserved for install-global secrets - today only the managed-cloud api key, which
// authenticates the ONE install-global workspace (data/cloud.json) and so must resolve
// the same for every brand. PER-CLIENT secrets (platform tokens) stay at envPath().
// In the un-migrated single-workspace fallback activeRoot() IS WORKSPACE_ROOT, so this
// COINCIDES with envPath() - centralizing the cloud key is a no-op for single-client
// installs and only separates the locations once clients.json exists.
export function globalEnvPath() {
  return path.join(WORKSPACE_ROOT, '.env');
}

// The daemon's OWN port + the URL a LOCAL child process dials to reach its MCP face.
// server.mjs imports DAEMON_PORT for its listen() call, so the 8090 default has exactly
// one definition here and cannot drift from what spec 41's spawned agent is told to dial.
// lib/ must not import server.mjs (server.mjs imports lib/*), so the resolution lives at
// the leaf instead.
export const daemonPort = () => Number(process.env.PENDPOST_PORT || 8090);
// ALWAYS loopback, never the bind host. PENDPOST_HOST=0.0.0.0 (the container case) is a
// WILDCARD meaning "every interface", not a dialable address - echoing it into a URL
// would hand a child something it cannot connect to. A child on this host reaches the
// daemon via loopback whatever it bound to, and 127.0.0.1:<port> is what server.mjs's
// Host allow-list (the DNS-rebinding guard) accepts.
export const mcpUrl = () => `http://127.0.0.1:${daemonPort()}/mcp`;

// Stable error codes shared by the JSON API and the MCP tools. Every error
// reply is { code, message, hint?, retryAfter? } so agents can branch on code.
export const ERROR_CODES = new Set([
  'unknown_campaign', 'unknown_post', 'media_missing', 'not_approved',
  'needs_confirm', 'blocked_368', 'stale_write', 'in_flight',
  'invalid_input', 'engine_failure', 'manifest_error', 'unknown_route',
  // Spec 48 (client review link): a review decision whose carried contentHash no
  // longer matches the current approvable post - refused IN FRONT of setApproval so
  // a reviewer never approves copy they did not see. Distinct from stale_write (an
  // optimistic-concurrency rev clash on an operator edit).
  'stale_content',
  // `npm run dev:live` READ/COMPOSE-ONLY guard (lib/dev-mode.mjs): a publish/approval
  // write refused because this is the dev instance, not the live daemon.
  'dev_readonly',
  // Owner decision 2026-10-14: a publish run (local tick / Check now / the MCP due-runner, and
  // the cloud push) refused because this client's config.json exists but cannot be read or
  // parsed - nothing fires on guessed settings (lib/config.mjs postingConfigError).
  'config_unreadable',
  // Spec 20 (nostr zaps, the money path): a pay request that was published but never
  // confirmed - DISTINCT from engine_failure so the operator checks their wallet
  // instead of blindly retrying a possibly-settled payment.
  'payment_status_unknown',
  // An answer (comment, review, X event) whose engine hit its time limit: it may already be
  // public. DISTINCT from engine_failure so nobody sends the same answer twice.
  'reply_unconfirmed',
  // The same answer has already gone out, or one to the same message is on its way: nothing was
  // sent a second time (lib/comment-watch.mjs sendOnce).
  'already_answered', 'answer_in_flight',
  // Owner round 3 (radar_queue_reply): the signal's agent score is below the owner's
  // draft threshold (posting.radar.autoReply.minScore). A FINAL skip, never a retry -
  // distinct from invalid_input so the drafting child logs it as a decision, not an error.
  'below_threshold',
  // Spec 48 R10 (client review link): review.hosted was asked to enable, but the
  // pendpost-cloud receiver that serves the always-on hosted link is flagged not built
  // (§9.4). A fail-closed refusal DISTINCT from invalid_input so the operator reads
  // "not yet available" (the local review link still works), not "you sent a bad value".
  'review_hosted_unavailable',
  // Enforced pre-flight gate: setApproval refused because a targeted lane carries a
  // content-integrity blocker (caption over cap, av-sync, poll/carousel shape, ...) the
  // platform WILL reject. Carries blocked:[{platform, problems}]. DISTINCT from
  // not_approved (that is the publish-side "this post was never blessed") - this is the
  // approve-side "this post is not fit to bless yet". The owner can pass force:true.
  'not_ready',
  // Issue #40: setApproval refused because a targeted lane's caption has a brand-lint
  // ERROR, which the publish fence would drop at fire time. Carries
  // findings:[{platform, rule, match, hint}]. NOT force-overridable (owner decision
  // 2026-10-28): the fix is to edit the caption or remove that platform.
  'lint_blocked',
  // Inbound-reply round-trip (spec 23): the operator answers one inbound X Activity
  // event from the inbox. not_repliable = a reaction/follow event has no thread to
  // answer (a FINAL skip, not a retry); not_found = the eventId is not in the local
  // inbound-event store. needs_scope/credits/target_gone are the mapped engine
  // failures the inbox surfaces distinctly (authorize a write scope / top up X API
  // credits / the tweet or DM conversation is gone), never a blind retry.
  'not_repliable', 'not_found', 'needs_scope', 'credits', 'target_gone',
  // Managed-cloud transport/config codes — JSON-API/operator-only (NOT MCP tools).
  // Mirror of CLOUD_ERROR_STATUS in lib/api.mjs; a CloudError code must be here or
  // errorBody() throws on it.
  'no_api_key', 'not_configured', 'disabled',
  'http_error', 'network_error', 'presign_failed', 'upload_failed',
  // Guarded retry (B3): a "retry now" reschedule was refused because the post's PUBLIC
  // media URL is probe-confirmed dead (404/non-image) - re-arming would just re-fail at
  // the platform's server-side fetch. DISTINCT from media_missing (the local render IS on
  // disk) so the UI shows the re-mirror recovery, not "add a file". A future reschedule is
  // still allowed; the message carries the actionable diagnosis (public-media.mjs).
  'media_url_dead',
  // P1: approving a post whose slot has passed needs an answer (late: now | next-slot).
  'late_choice',
  // A new post was aimed at an archived campaign (lib/writes.mjs archivedCampaign).
  'campaign_archived',
  // A new campaign has the name or id of one that exists (createCampaign names it in the reply).
  'campaign_exists',
  // Saved texts (lib/saved-texts.mjs): the name is taken; the file cannot be read, nothing is written over it.
  'name_taken', 'store_unreadable',
  // The MCP job-client pin (audit 2026-08-31): while a radar agent job is in flight, the
  // child-facing radar write tools are pinned to the job's client - a call naming a client
  // with no running job is refused with this code (lib/mcp.mjs callTool). A spawned child
  // should re-read the clientId from its brief; an operator retries after the scan settles.
  'client_mismatch',
  // Spec 50 P3 (§7.9, risk 5): engage_undo was asked to take back something the platform
  // genuinely cannot recall - a Reddit PM, a Mastodon direct-visibility status, a Bluesky chat
  // message, a Nostr reaction. Its OWN code, not invalid_input, because the GUI renders a
  // specific sentence ("Cannot be recalled on {platform}") and hides the Delete control instead
  // of showing a generic error. Nothing is changed when it is returned.
  'no_recall',
  // Spec 50 P3 (§8): a platform said "you're doing that too much" (or answered 429). DISTINCT
  // from engine_failure because the response is the opposite: cool the lane down for 24 hours
  // rather than climb the retry ladder into a ban.
  'platform_limit',
  // Spec 50 P3 (§7.2): the capability table routes this (lane, kind) to the API, but this
  // build's credential tier has no such API - nostr kind-3 follows, kind-6 reposts and NIP-17
  // DMs. DISTINCT from engine_failure ("it broke") and from a silent success: the operator is
  // told plainly that the capability does not exist here, and what to do instead.
  'not_available',
  // Spec 56 (Studio session token): an owner-only REST route (POST /api/dashboard-update) was
  // called without the per-process Studio token, or a request carried a token that does not
  // match this process (stale after a daemon restart, or a guess). Distinct codes so the SPA
  // refetches GET /api/session and retries once, and a CLI caller reads ~/.pendpost/studio-token.
  'owner_token_required', 'studio_token_invalid',
  // Studio fix flow (2026-11-01, lib/agent-fix.mjs): the agent fix job. agent_unavailable = no
  // usable agent (none chosen, not installed, no credential) - nothing was spawned;
  // agent_busy = an agent job already runs for this project (or a fix runs in another), the
  // route's 409; not_fixable = the post has no content problem an agent may fix (a missing
  // connection is the owner's, never the agent's); target_fenced = a fix child's write named a
  // post other than the one it was given (lib/agent-runner.mjs fixFenceRefusal).
  'agent_unavailable', 'agent_busy', 'not_fixable', 'target_fenced',
  // The agent's first look at a failure (lib/agent-diagnose.mjs): not_diagnosable = the post has
  // no publish failure waiting on the owner, so there is nothing to look at.
  'not_diagnosable', 'restored_hold',
  // Post trash (planner bulk contract 2026-11-01, lib/writes.mjs restorePost): not_in_trash =
  // the post was never deleted, is already restored, or is past its 30-day window (404);
  // conflict = a post with that id exists in the plan again, nothing changed (409).
  'not_in_trash', 'conflict',
  // Beta features (posting.beta): disabled = the feature is switched off in this project, nothing was
  // read or written; owner_only = the owner has not allowed agents to change this.
  'disabled', 'owner_only',
  // An agent sent a key pendpost does not know (lib/agent-keys.mjs): removed, or copied incompletely.
  'agent_key_unknown',
]);

export function errorBody(code, message, extra = {}) {
  if (!ERROR_CODES.has(code)) throw new Error(`unknown error code: ${code}`);
  return { code, message, ...extra };
}

// All four .env helpers take an OPTIONAL absolute path, defaulting to the active
// client's .env (envPath()). Callers pass globalEnvPath() to read/write the
// install-global cloud api key; everything else keeps the per-client default.
export function readEnvRaw(p = envPath()) {
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

export function readEnv(name, p = envPath()) {
  const m = readEnvRaw(p).match(new RegExp(`^${name}=(.+)$`, 'm'));
  return m ? m[1].trim() : null;
}

// undici's fetch rejects EVERY transport failure with the same bare TypeError('fetch
// failed') and keeps the real reason (getaddrinfo ENOTFOUND, ECONNREFUSED, ECONNRESET,
// UND_ERR_CONNECT_TIMEOUT, ...) on `err.cause`. Render "fetch failed (<code>: <detail>)" so
// a log line or activity row says WHY. The leading "fetch failed" is kept verbatim so
// lib/publish-hold.mjs isTransientFailure keeps classifying the row as transient. A cause
// message from undici names a host/address at most (measured on Node 25: never a header or
// a query string), and the detail is capped at 160 chars.
// An error without a cause renders its plain message, unchanged.
export function describeFetchFailure(e) {
  // Never throws: a null-prototype rejection or a throwing getter must not turn a CloudError
  // into a plain TypeError (that would skip the cloudContact stamp).
  try { return describeCause(e); } catch { return 'fetch failed'; }
}

function describeCause(e) {
  const base = (e && e.message) || String(e);
  const c = e && e.cause;
  if (!c || typeof c !== 'object') return base;
  // Happy-eyeballs: every address failed -> an AggregateError with an empty message; its
  // first inner error carries the useful text.
  const inner = Array.isArray(c.errors) && c.errors.length ? c.errors[0] : null;
  const code = c.code || (inner && inner.code) || (c.cause && c.cause.code) || (c.name && c.name !== 'Error' ? c.name : '');
  const detail = String(c.message || (inner && inner.message) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const parts = [code, detail && detail !== code ? detail : ''].filter(Boolean);
  return parts.length ? `${base} (${parts.join(': ')})` : base;
}

// The cause codes that mean THIS machine had no usable network (no DNS answer, no route, the
// interface down), as opposed to a platform that answered badly or refused. The Mac sleeping on
// battery wakes for DarkWake windows with no network, and every fetch then fails this way: that
// is "we were offline", never "the lane is broken" (lib/insights.mjs reads it so).
export const OFFLINE_CAUSE_CODES = Object.freeze(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH']);
const OFFLINE_CODE_RE = new RegExp(`\\b(?:${OFFLINE_CAUSE_CODES.join('|')})\\b`);

// The offline cause code named in a rendered failure text ("fetch failed (ENOTFOUND: ...)"),
// else null.
export function offlineCauseCode(text) {
  const m = String(text || '').match(OFFLINE_CODE_RE);
  return m ? m[0] : null;
}

// True for undici's transport rejection (TypeError 'fetch failed'): nothing came back from the
// other side, so it says nothing about a credential or a permission.
export function isFetchFailure(e) {
  try { return /^fetch failed\b/.test(String((e && e.message) || '')); } catch { return false; }
}

// Last 4 chars of a secret for display - never the value itself.
export function tokenTail(value) {
  return value ? `...${value.slice(-4)}` : null;
}

// Hardened .env writer for the pendpost config surface: function-replacer (a value
// containing '$NN' would be mangled by String#replace), atomic tmp+rename, 0600
// perms. Rejects '=' / newline in a value (they corrupt the line parser). It does
// NOT gate on key name - the CALLER must whitelist which keys are writable and
// must NEVER pass a secret here (the pendpost config surface writes non-secret
// identifiers only; secrets stay an interactive CLI ceremony).
export function writeEnvVars(updates, p = envPath()) {
  let raw = readEnvRaw(p);
  for (const [k, v] of Object.entries(updates)) {
    if (v == null) continue;
    const val = String(v);
    if (/[=\n\r]/.test(val)) throw new Error(`value for ${k} contains '=' or a newline`);
    if (new RegExp(`^${k}=`, 'm').test(raw)) {
      raw = raw.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${val}`);
    } else {
      raw += `${raw.endsWith('\n') || raw === '' ? '' : '\n'}${k}=${val}\n`;
    }
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, p);
}

// Remove the given .env keys entirely (line + trailing newline), cleanly dropping a
// secret rather than leaving a dangling `KEY=`. Atomic tmp+rename + 0600, mirroring
// writeEnvVars. Accepts a name or an array of names; a missing key is a no-op. Like
// writeEnvVars, it does NOT gate on key name - the CALLER whitelists which keys to drop.
export function removeEnvVars(names, p = envPath()) {
  const list = Array.isArray(names) ? names : [names];
  let raw = readEnvRaw(p);
  if (!raw) return;
  for (const k of list) {
    raw = raw.replace(new RegExp(`^${k}=.*\\n?`, 'm'), '');
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, p);
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

// Raw Buffer body reader (UPLOAD-1). Binary uploads (cover JPEGs) MUST come
// through here - the utf8 decode in readBody() corrupts binary bytes.
//
// The body is cached on the request (req[BODY_CACHE]) so it can be read more
// than once: lib/api.mjs peeks the body in its dispatcher to resolve a per-call
// clientId, then the route handler reads it again. A Node request stream is
// single-use, so without this cache the second read would hang/return empty.
const BODY_CACHE = Symbol('pendpost.bodyCache');
export function readBodyRaw(req, limit = 4 * 1024 * 1024) {
  if (req[BODY_CACHE]) return req[BODY_CACHE];
  const p = new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
  req[BODY_CACHE] = p;
  return p;
}

export function readBody(req, limit = 4 * 1024 * 1024) {
  return readBodyRaw(req, limit).then((buf) => buf.toString('utf8'));
}

// Atomic JSON write: tmp file + rename, so a crash mid-write never leaves a
// half-written file behind (STATE-1). Same-directory tmp keeps rename atomic.
export function atomicWriteJson(absPath, data) {
  const tmp = `${absPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, absPath);
}

export function logLine(tag, msg) {
  console.log(`${new Date().toISOString()} [${tag}] ${msg}`);
}

// Spec 30 (Ghost members-import), fixed post-review: a zero-dep RFC-4180 CSV
// parser (comma-delimited, double-quoted fields with embedded commas/newlines
// and escaped "" -> ", CRLF or LF line endings, blank-line skipping, a missing
// trailing newline). A real Ghost/Mailchimp/Excel member export quotes every
// field that contains a comma or newline - the PRIOR naive split(',') silently
// corrupted that data before it was written into Ghost: `jane@x.com,"Doe,
// Jane"` split into a phantom extra cell (name became `"Doe`), `"bob@x.com"
// ,Bob` round-tripped the email WITH its literal quote characters (a 422 from
// Ghost), and an embedded newline inside a quoted note split one row into two.
// Malformed input (e.g. an unterminated quote) DEGRADES rather than throws -
// the unclosed field just consumes to EOF as its own content instead of
// crashing the whole import. Shared between the live engine
// (scripts/ghost-social.mjs) and the mock driver (lib/drivers/mock-driver.mjs)
// so the row-splitting logic never drifts between the two - both import it
// from here rather than each other (they already import each other in one
// direction, so a shared neutral home avoids a cycle). The header row is
// lower-cased so `Email,Name` and `email,name` both resolve to the same row
// keys; a blank/whitespace-only file returns [].
function parseCsvRecords(text) {
  const s = String(text || '');
  const n = s.length;
  const records = [];
  let row = [];
  let field = '';
  let quoted = false; // did the CURRENT field open with a leading "?
  let inQuotes = false;
  const pushField = () => { row.push(quoted ? field : field.trim()); field = ''; quoted = false; };
  const pushRow = () => {
    pushField();
    if (!(row.length === 1 && row[0] === '')) records.push(row); // drop blank lines
    row = [];
  };
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; } // escaped "" -> "
        inQuotes = false; // the closing quote
        i += 1;
        continue;
      }
      field += c; // any byte, including a literal comma or newline, inside quotes
      i += 1;
      continue;
    }
    if (c === '"' && field === '') { inQuotes = true; quoted = true; i += 1; continue; }
    if (c === ',') { pushField(); i += 1; continue; }
    if (c === '\r') { if (s[i + 1] === '\n') i += 1; pushRow(); i += 1; continue; }
    if (c === '\n') { pushRow(); i += 1; continue; }
    field += c;
    i += 1;
  }
  if (field !== '' || row.length > 0 || quoted) pushRow(); // trailing row with no final newline
  return records;
}

export function parseCsvRows(csvText) {
  const records = parseCsvRecords(csvText);
  if (!records.length) return [];
  const headers = records[0].map((h) => h.trim().toLowerCase());
  return records.slice(1).map((cells) => {
    const row = {};
    headers.forEach((h, i) => { row[h] = cells[i] ?? ''; });
    return row;
  });
}

// launchd agents run with a minimal PATH (/usr/bin:/bin:...) that excludes
// Homebrew, so a bare execFile('ffprobe') dies with spawn ENOENT under the
// installed agent while working fine in a dev shell. Resolve known install
// locations first, fall back to PATH.
export function resolveBin(name) {
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return name;
}

// Long work on many posts lets everything else have its turn: publishing must not wait for it.
export function breather(everyMs = 25) {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < everyMs) return;
    await new Promise((r) => { setImmediate(r); });
    since = Date.now();
  };
}
