// agent-runner.mjs - spawn the OPERATOR'S OWN agent CLI and let it do the judging
// (spec 41). Zero-dep, and deliberately at lib/radar.mjs's layer: lib/writes.mjs imports
// this, so this must NEVER import writes.mjs (that cycle is why lib/radar-sweep.mjs
// exists as its own module).
//
// THE INVARIANT THIS PRESERVES: pendpost still never constructs a model API call
// (spec 39). All intelligence and all cost live in the spawned CLI, running on the
// OPERATOR's subscription. What changed vs spec 39's posture is narrower than it looks:
// pendpost now HOLDS a CLI credential, but it still never CALLS a model with it - it
// hands it to the operator's own binary and gets out of the way.
//
// EVERY flag, value and failure mode below was proven against claude v2.1.201 on
// 2026-07-15 (spec 41 §8 step 1), not read off --help. Three things --help would have
// told you wrong; see PROVEN, below.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEnv, mcpUrl } from './util.mjs';
import { activeRoot } from './context.mjs';

// ---------------------------------------------------------------------------
// PROVEN (2026-07-15, claude v2.1.201, against the live daemon + a recording proxy):
//
//  1. `--tools <list>` restricts the BUILT-IN set and, when passed at all, HIDES EVERY
//     MCP TOOL from the model - including the radar_ingest this feature exists to call.
//     The child reports "I don't have a pendpost_health tool available". Naming the MCP
//     tool in --tools does not help (it only accepts built-in names). So --tools is NOT
//     passed. Spec 41 §4.3's `--tools WebSearch,WebFetch` would have shipped a feature
//     that silently cannot work.
//  2. `--allowed-tools` + `--permission-mode dontAsk` IS a real, enforced fence, and is
//     therefore the WHOLE containment story now that --tools is gone. Proven by making a
//     child try to run Bash: it was denied, the attempt was recorded in the envelope's
//     `permission_denials`, and the canary file was never written. Unlisted tools are
//     DENIED, not prompted - `dontAsk` means "deny if not pre-approved", which is exactly
//     what a headless child with no human to answer needs. (`default`, which the spec
//     asked for, means "prompt for dangerous operations" - wrong here.)
//  3. The result envelope carries NO record of which tools were called. `is_error:false`
//     and a cheerful "OK" are both perfectly consistent with the child having called
//     NOTHING. Detecting "the tool call landed" therefore cannot be done from the
//     envelope at all - it needs a server-side witness (see witnessAgentTool()).
//     A model answering "OK" having called nothing is not hypothetical: it is what
//     happened on the first run of this probe.
//  4. The exit code is 0 even on `Not logged in`. Exit code proves nothing.
//  5. The child's auth refusal ("Not logged in · Please run /login") arrives on STDOUT,
//     not stderr - unlike every lane engine, whose probe detail comes off stderr.
//  6. The child waits 3s for stdin unless it is closed. stdio[0] must be 'ignore'.
// ---------------------------------------------------------------------------

// A research job is bounded by TIME and by maxPerRun, not by a config knob: a timeout is
// a safety property, and a safety property an agent could widen is not one.
// 15 minutes (L6, audit 2026-08-31: raised from 600s - live runs sat chronically at
// 580-600s and two died at exactly the old bound with exit 143 / reason timeout; the
// successful 2026-08-31 run had 19s of headroom). Still a hard safety cap, still not a
// config knob - a timeout an agent could widen is not a safety property.
const AGENT_TIMEOUT_MS = 900_000;
const PROBE_TIMEOUT_MS = 120_000;

// THE PER-LANE BUDGET FOLLOWS THE WORK (incident 2026-09-04, a second client). A manual scan isolates
// one research spawn per agent-found source, and the hard cap used to be divided evenly:
// 5 lanes -> 180s each, whatever the queries. When the saved queries grew from 4 to 7 every lane
// child was told to research all seven in three minutes, tried to fan out to subagents it does
// not have, and died at its slice: five timeouts, accepted 0, 15 minutes of operator spend for
// nothing. What one lane needs scales with the QUERY COUNT, so the planner starts from that:
//   need = max(AGENT_LANE_MIN_MS, queries x AGENT_LANE_MS_PER_QUERY)
// then packs the lanes into as many spawns as fit under AGENT_TIMEOUT_MS (spawns = cap / need).
// The cap stays the hard per-spawn safety bound AND the bound on the whole job: the packed
// spawns never sum past it, so a manual scan still finishes (or is stale-repaired) on the same
// clock as before. When not even two spawns fit, the scan is ONE combined spawn at the cap,
// exactly the shape the scheduler runs daily in ~5 minutes.
// 60s per query per lane is the measured order: on 2026-09-04 the lanes that DID finish four
// queries did so inside their 180s slice, and the two that died were the search-heavy ones.
const AGENT_LANE_MS_PER_QUERY = 60_000;
const AGENT_LANE_MIN_MS = 120_000;

/**
 * Plan the research spawns for one radar agent scan.
 * @param {object} p
 * @param {string} p.actor - who asked; kept for the caller's symmetry, NOT a packing input (see below).
 * @param {string[]} p.scanLanes - the agent-found sources to research.
 * @param {number} p.queryCount - how many saved queries every lane child must cover.
 * @param {number} [p.timeoutMs] - the hard cap (tests only; production passes nothing).
 * @returns {{ lanes: string[][], perLaneMs: number }} lanes = one entry per spawn.
 */
// THE SCHEDULER PACKS LIKE A MANUAL RUN (Wave 1 R1, 2026-09-04). The daily path used to force ONE
// combined spawn so the "1 job/day" budget label could not hide N spawns. But the budget counts
// JOBS (agentJobsToday reads rows, and a packed job is still one row), so the exception only
// bought the scheduled run the exact failure mode the packing fixes: every lane crammed into one
// child at the cap, dying at the cap. `actor` is accepted and ignored on purpose, so a caller
// that still passes it keeps compiling and the daily budget keeps counting jobs unchanged.
export function planAgentScanLanes({ actor, scanLanes, queryCount, timeoutMs = AGENT_TIMEOUT_MS } = {}) {
  void actor;
  const sources = Array.isArray(scanLanes) ? scanLanes.filter(Boolean) : [];
  if (sources.length <= 1) return { lanes: [sources], perLaneMs: timeoutMs };
  const n = Number.isInteger(queryCount) && queryCount > 0 ? queryCount : 1;
  const need = Math.max(AGENT_LANE_MIN_MS, n * AGENT_LANE_MS_PER_QUERY);
  const spawns = Math.max(1, Math.min(sources.length, Math.floor(timeoutMs / need)));
  if (spawns === 1) return { lanes: [sources], perLaneMs: timeoutMs };
  // Pack contiguously so the lane order (and thus which lane carries the GEO fold) is stable.
  const per = Math.ceil(sources.length / spawns);
  const lanes = [];
  for (let i = 0; i < sources.length; i += per) lanes.push(sources.slice(i, i + per));
  return { lanes, perLaneMs: Math.floor(timeoutMs / lanes.length) };
}
 // the liveness probe is one trivial turn; it must not hang for 10 min

// THE COMPUTER MUST STAY AWAKE FOR THE CHILD (incident 2026-09-02..04, three daily scans in a
// row dead with exit 143 / reason timeout / accepted 0). pmset's log told the story the job rows
// could not: the MacBook was ASLEEP at the scheduled hour and only surfaced for 45-180 second
// Power Nap "DarkWake" maintenance windows every ~16 minutes. The scheduler tick fired inside
// one window, spawned the child, and 60-100 seconds later the machine went back to sleep with
// the child mid-request ("API Error: Your computer went to sleep mid-response"). The 15-minute
// kill timer then fired on the NEXT wake window. Nothing was slow, nothing was stuck on auth:
// the child simply never got fifteen contiguous awake minutes.
//
// So while a child runs, pendpost holds a system-sleep assertion through the OS's own tool:
// `caffeinate -i -s -w <child pid>`. -s (PreventSystemSleep) is the one assertion macOS honours
// FROM a dark wake, and it is honoured only on AC power - on battery the OS still sleeps, and
// the honest report below is all pendpost can do. -w releases the assertion the moment the child
// exits, so there is nothing to clean up and nothing that can outlive the job. Fail-soft: no
// caffeinate (Linux, an unusual install) => the job runs exactly as before.
//
// And because a sleeping computer cannot be told apart from a stuck child by looking at stdout,
// a 5-second heartbeat measures wall-clock jumps: a tick that arrives 30+ seconds late is the
// process having been frozen. That total is reported as `sleptMs` and, on a timeout, becomes the
// job's detail - the operator reads "the computer slept" instead of "ran too long".
const HEARTBEAT_MS = 5_000;
const SLEEP_GAP_MIN_MS = 30_000;
export const KEEP_AWAKE_BIN_VAR = 'PENDPOST_KEEP_AWAKE_BIN';
const KEEP_AWAKE_DEFAULT_BIN = '/usr/bin/caffeinate';
const KILL_GRACE_MS = 5_000;      // SIGTERM, then SIGKILL - a child that ignores TERM still dies
const STDOUT_CAP = 4 * 1024 * 1024;
const STDERR_CAP = 64 * 1024;     // we only ever surface `tail`; keeping more just costs memory
export const AGENT_TAIL_MAX = 500; // spec 41 §4.5

// The agent's closing line is rendered in pendpost's own UI, so it lands under pendpost's own copy
// rules - and "no em dashes" is a Tier 1 rule here, not a preference. A model writes them freely, so
// a real tail arrived reading "(all Hacker News — Reddit/Mastodon searches...)" and put one on screen.
//
// This normalizes TYPOGRAPHY only, and that is the whole line it must not cross: an em dash becomes
// the house " - " and nothing else changes. The words stay the agent's own, verbatim, because the
// tail exists precisely so the operator reads what the agent actually said.
export const normalizeTail = (text) => String(text || '').replace(/\s*[—–]\s*/g, ' - ');

// A usage-limit refusal ("You've hit your weekly limit · resets 5am") exits non-zero and used
// to classify as a generic 'exit' - "your agent exited unexpectedly", which is wrong twice: the
// exit is neither unexpected nor a crash, and the operator's recovery (wait for the reset, or
// retry later) is nothing like a crash's. This pattern is CONSERVATIVE on purpose: it matches
// the stable words of quota refusals across CLI versions, and anything it misses falls back to
// today's 'exit' - a silent no-regression path, never a wrong 'limit'. Deliberately no bare
// "429" (URLs and ids false-positive) and no parsing of the free-text reset time (CLI-version-
// dependent prose; the operator reads it verbatim in the labeled tail).
export const AGENT_LIMIT_RE = /\b(usage|weekly|session|daily|5-hour)\s+limit\b|\brate.?limit/i;

// The child's PATH is BUILT, never inherited. Under launchd the daemon's PATH is
// /usr/bin:/bin:/usr/sbin:/sbin (verified) - no Homebrew - so an inherited PATH would
// leave `claude` unable to find git/rg and would have made resolveAgentBin fail outright.
const AGENT_PATH_DIRS = Object.freeze([
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
]);

// THE REGISTRY IS THE FENCE. A config can only ever name a KEY of this frozen object;
// pendpost maps that id to a fixed bin + argv from here. pendpost NEVER executes a
// command string that came from config - that is why `provider` is an enum id and not a
// path, and it is the same reason the deleted autoScan was parameters-only.
export const AGENT_PROVIDERS = Object.freeze({
  'claude-code': Object.freeze({
    label: 'Claude Code',
    bin: 'claude',
    // Ordered candidates FIRST, PATH last: under launchd the candidates are the only
    // thing that works, and in a dev shell they resolve identically. (lib/writes.mjs:117
    // reaches for process.execPath for this same reason - but that only works for a node
    // script; an agent provider is a foreign binary, so it needs its own resolution.)
    binCandidates: Object.freeze([
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      path.join(os.homedir(), '.local/bin/claude'),
      path.join(os.homedir(), '.claude/local/claude'),
    ]),
    // The OPERATOR runs this in their own terminal; pendpost never runs it for them.
    authCmd: 'claude setup-token',
    // Whichever the owner stored via the ceremony. Injected into the CHILD's env only,
    // first match wins - never two credentials, never read back by any tool or route.
    credentialVars: Object.freeze(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']),
    argv: ({ prompt, mcpConfigPath, allowedTools, model, stream }) => ([
      // -p FIRST: --allowed-tools/--mcp-config are variadic (<tools...>), so a trailing
      // positional prompt would be swallowed as another value.
      '-p', prompt,
      '--mcp-config', mcpConfigPath,
      // The operator's own claude config may connect servers that send email or move
      // files. A research child must never inherit them.
      '--strict-mcp-config',
      // The fence. In -p mode with dontAsk, every unlisted tool is DENIED (proven).
      '--allowed-tools', allowedTools.join(','),
      // Belt to the allow-list's braces (Wave 1 R2, 2026-09-04): the CLI's built-in Agent/Task
      // tools spawn SUBAGENTS, and a research child that tries to fan out has already lost the
      // lane (incident 2026-09-04: "tried to fan out to subagents it does not have, and died at
      // its slice"). The allow-list denies them; naming them here denies them by NAME as well,
      // so a future CLI that treats built-ins as implicitly allowed still cannot delegate.
      // Flag name verified 2026-09-04: `claude --help` prints `--disallowedTools, --disallowed-tools <tools...>`.
      '--disallowed-tools', 'Agent,Task',
      '--permission-mode', 'dontAsk',
      // stream-json emits one NDJSON event per line (assistant turns carry tool_use blocks,
      // the closing `result` event carries the same envelope fields as plain json). --verbose
      // is REQUIRED with it in -p mode - the CLI refuses the pair without it (proven
      // 2026-07-20, v2.1.201: "Error: When using --print, --output-format=stream-json
      // requires --verbose"). Plain json stays the default for the probe and any caller
      // that does not ask to observe.
      ...(stream ? ['--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']),
      // Spec C: an OPTIONAL model override. Only the DRAFT spawn passes one (drafting a reply is
      // light; research keeps the operator's default). Absent -> whatever the operator's CLI
      // defaults to, exactly as before. pendpost still never constructs a model API call.
      ...(model ? ['--model', String(model)] : []),
    ]),
    verified: '2026-07-15 (claude v2.1.201: proven end-to-end - a launchd-PATH child with the token in its env landed a real pendpost tools/call, and a Bash escalation attempt was denied and recorded)',
  }),
  // UNVERIFIED. Present so the shape is provider-agnostic, and REFUSED at config-set time
  // until a maintainer confirms the headless + MCP flags against the real binary. Guessing
  // a CLI flag is how a feature ships broken for everyone who is not the author - which is
  // precisely what --tools would have done above.
  'gemini-cli': Object.freeze({ label: 'Gemini CLI', bin: 'gemini', binCandidates: Object.freeze([]), credentialVars: Object.freeze([]), argv: null, verified: null }),
  codex: Object.freeze({ label: 'OpenAI Codex CLI', bin: 'codex', binCandidates: Object.freeze([]), credentialVars: Object.freeze([]), argv: null, verified: null }),
});

export const AGENT_PROVIDER_IDS = Object.freeze(Object.keys(AGENT_PROVIDERS));
// A provider is only offerable once someone has PROVEN its flags. isRadarAgent refuses
// the others at the door rather than letting a config name a spawn that cannot work.
export const isSupportedProvider = (id) => Boolean(AGENT_PROVIDERS[id]?.argv && AGENT_PROVIDERS[id]?.verified);

// The child's tool surface. WebSearch/WebFetch because without web tools the child could
// only re-run the regex engine and ingest its output - the exact dead end spec 41 deletes.
// radar_ingest because that is the one thing it is here to do. Nothing else: the child
// reads UNTRUSTED external threads, and a child holding pendpost's full ~96-tool surface
// could be talked into plan_delete_post by a Reddit comment. This list IS the enforcement,
// not a hint.
export const AGENT_SCAN_TOOLS = Object.freeze(['WebSearch', 'WebFetch', 'mcp__pendpost__radar_ingest']);

// --- Radar 2.0 step 4 (spec 55): bring-your-own READ-ONLY research tools ---------------------
//
// posting.radar.agent.extraTools names extra MCP tools the scan child may call next to
// AGENT_SCAN_TOOLS (an Exa search, X's own xmcp search, a Hacker News reader). pendpost builds no
// adapter for any of them: the operator installs the server in their OWN Claude config and lists
// the exact tool names here. Five fences, each one on its own sufficient for what it guards:
//   1. EXACT names only, `mcp__<server>__<tool>`. No wildcard, no whole-server form, no built-in
//      (Bash, Write, Edit, NotebookEdit, a second WebFetch): a pattern that matches today's read
//      tools also matches tomorrow's write tool, and --allowed-tools is the WHOLE containment
//      story (PROVEN #2 above).
//   2. Never our own server (pendpost) and never `browser` (the engage child's Playwright server,
//      which clicks and types): radar_ingest stays the scan child's one write, via AGENT_SCAN_TOOLS.
//   3. A tool whose name carries a write verb (create, delete, post_..., send, reply, like, ...) is
//      refused as a backstop. A backstop, not a guarantee: the owner lists read tools only.
//   4. The value is owner-only twice over: `agent` is in RADAR_OWNER_ONLY_KEYS, and config_set
//      refuses a CHANGE to extraTools from any caller without the server-verified owner marker
//      (lib/config.mjs CONFIG_OWNER_ACTION, set only by the Studio REST route). An MCP caller that
//      names itself "owner" still cannot widen what an unattended child reading untrusted threads
//      may call.
//   5. Only HTTP/SSE servers reach the child. PROVEN 2026-10-29 (claude 2.1.266): a stdio MCP
//      server inherits the child's WHOLE environment - a canary variable set on the child showed up
//      in the server's own env - and that environment holds the agent credential
//      (CLAUDE_CODE_OAUTH_TOKEN). A stdio server is therefore never copied in; run it as an HTTP
//      server (Exa is hosted, xmcp and hn-mcp-server both serve Streamable HTTP).
// The spawn re-validates every entry (a hand-edited config.json is not trusted either), so an
// invalid entry is dropped at spawn time, never passed.
export const EXTRA_TOOLS_MAX = 20;
const EXTRA_TOOL_NAME_MAX = 128;
const EXTRA_TOOL_RE = /^mcp__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*)__([A-Za-z0-9][A-Za-z0-9_-]*)$/;
const EXTRA_TOOL_RESERVED_SERVERS = Object.freeze(['pendpost', 'browser']);
// Verbs that name a write. Matched against the tool's name tokens (snake, kebab and camelCase all
// split): `createPosts`, `delete_item`, `send-message`. The first set refuses a tool wherever the
// verb sits; the second only when the verb LEADS the name (post_tweet, reply_to, set_title),
// because as a noun the same word is read vocabulary (get_post, get_tweet, list_comment_replies,
// get_report, searchPostsRecent).
const EXTRA_TOOL_WRITE_VERBS = new Set([
  'create', 'delete', 'remove', 'destroy', 'update', 'edit', 'modify', 'write', 'insert', 'upsert',
  'send', 'publish', 'repost', 'retweet', 'unlike', 'follow', 'unfollow', 'block', 'unblock', 'mute',
  'unmute', 'unhide', 'unpin', 'upvote', 'downvote', 'upload', 'submit', 'approve', 'execute', 'exec',
  'eval', 'shell', 'bash', 'install', 'purchase', 'transfer',
]);
const EXTRA_TOOL_LEADING_WRITE_VERBS = new Set([
  'post', 'like', 'share', 'mark', 'save', 'star', 'react', 'reply', 'comment', 'quote', 'tweet', 'dm',
  'message', 'email', 'report', 'command', 'set', 'add', 'put', 'patch', 'hide', 'pin', 'bookmark', 'vote',
  'schedule', 'cancel', 'move', 'rename', 'archive', 'invite', 'ban', 'run', 'login', 'logout', 'authorize',
  'buy', 'pay', 'reject',
]);
const nameTokens = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/).filter(Boolean);

/**
 * Why one extraTools entry is refused, or null when it is a valid read-only MCP tool name.
 * @param {unknown} name
 * @returns {string|null}
 */
export function extraToolProblem(name) {
  if (typeof name !== 'string' || !name.trim()) return 'not a tool name';
  const t = name.trim();
  if (t.length > EXTRA_TOOL_NAME_MAX) return `longer than ${EXTRA_TOOL_NAME_MAX} characters`;
  if (t.includes('*')) return 'wildcards are not allowed: list each read-only tool by its exact name';
  const m = EXTRA_TOOL_RE.exec(t);
  if (!m) return 'must be an exact MCP tool name mcp__<server>__<tool> (built-in tools such as Bash, Write, Edit or WebFetch are never added)';
  const [, server, tool] = m;
  if (EXTRA_TOOL_RESERVED_SERVERS.includes(server.toLowerCase())) return `the ${server} server is reserved: the scan child's only pendpost tool is radar_ingest`;
  const toks = nameTokens(tool);
  const verb = toks.find((x) => EXTRA_TOOL_WRITE_VERBS.has(x)) || (EXTRA_TOOL_LEADING_WRITE_VERBS.has(toks[0]) ? toks[0] : null);
  if (verb) return `looks like a write tool ("${verb}"): only read-only research tools may be added`;
  return null;
}

/**
 * Split an extraTools list into the usable names (trimmed, deduped, capped) and the refused ones.
 * Never throws; anything that is not an array is an empty list.
 * @returns {{ tools: string[], rejected: { tool: string, reason: string }[] }}
 */
export function validExtraTools(list) {
  const tools = [];
  const rejected = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const why = extraToolProblem(raw);
    if (why) { rejected.push({ tool: String(raw).slice(0, EXTRA_TOOL_NAME_MAX), reason: why }); continue; }
    const t = raw.trim();
    if (tools.includes(t)) continue;
    if (tools.length >= EXTRA_TOOLS_MAX) { rejected.push({ tool: t, reason: `more than ${EXTRA_TOOLS_MAX} extra tools` }); continue; }
    tools.push(t);
  }
  return { tools, rejected };
}

// The server segment of a valid tool name (mcp__<server>__<tool>).
export const extraToolServer = (name) => (EXTRA_TOOL_RE.exec(String(name || '').trim()) || [])[1] || null;

// Claude Code names a tool mcp__<server>__<tool> after normalising the server's config key; the
// same normalisation maps a config key back to the server segment.
const normServerName = (k) => String(k).replace(/[^A-Za-z0-9_-]/g, '_');

// Where the operator's own Claude config keeps its user-scope servers (`claude mcp add --scope
// user` writes the top-level mcpServers of this file). PENDPOST_CLAUDE_USER_CONFIG overrides it
// (an operator with a custom location, and the tests); else $CLAUDE_CONFIG_DIR/.claude.json when
// the daemon runs with one; else ~/.claude.json.
export function claudeUserConfigPath() {
  const override = String(process.env.PENDPOST_CLAUDE_USER_CONFIG || '').trim();
  if (override) return override;
  const dir = String(process.env.CLAUDE_CONFIG_DIR || '').trim();
  if (dir) return path.join(dir, '.claude.json');
  return path.join(os.homedir(), '.claude.json');
}

/**
 * Resolve the MCP servers behind a list of (already validated) extra tool names from the
 * operator's own Claude config, for the child's per-job --mcp-config. Only http/sse servers with
 * an http(s) url are copied (fence 5); the copy keeps type, url and headers and nothing else.
 * The server definitions may carry an API key (a url query or a header): they are written only
 * into the 0600 per-job file, never returned to a caller, logged or stored.
 * @param {string[]} tools
 * @param {{ file?: string }} [opts]
 * @returns {{ servers: object, tools: string[], unavailable: { tool: string, reason: string }[] }}
 */
export function extraMcpServersFor(tools, { file = claudeUserConfigPath() } = {}) {
  const out = { servers: {}, tools: [], unavailable: [] };
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length) return out;
  let defs = {};
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.mcpServers && typeof j.mcpServers === 'object' && !Array.isArray(j.mcpServers)) defs = j.mcpServers;
  } catch { /* no config, or unreadable: every tool is unavailable below */ }
  const byNorm = new Map(Object.keys(defs).map((k) => [normServerName(k), k]));
  for (const tool of list) {
    const server = extraToolServer(tool);
    const key = server ? byNorm.get(server) : null;
    const def = key ? defs[key] : null;
    if (!def || typeof def !== 'object') { out.unavailable.push({ tool, reason: `no MCP server "${server}" in your Claude user config (claude mcp add --scope user)` }); continue; }
    const type = String(def.type || (def.url ? 'http' : 'stdio')).toLowerCase();
    if (type !== 'http' && type !== 'sse') { out.unavailable.push({ tool, reason: `server "${server}" is a ${type} server; only http/sse servers reach the scan child (a stdio server would inherit its credential)` }); continue; }
    const url = typeof def.url === 'string' ? def.url.trim() : '';
    if (!/^https?:\/\//i.test(url) || url.length > 2048) { out.unavailable.push({ tool, reason: `server "${server}" has no http(s) url` }); continue; }
    if (!out.servers[server]) {
      const headers = def.headers && typeof def.headers === 'object' && !Array.isArray(def.headers)
        ? Object.fromEntries(Object.entries(def.headers).filter(([, v]) => typeof v === 'string'))
        : null;
      out.servers[server] = { type, url, ...(headers && Object.keys(headers).length ? { headers } : {}) };
    }
    out.tools.push(tool);
  }
  return out;
}

// The probe needs exactly one read, and must not be able to write anything at all.
export const AGENT_PROBE_TOOLS = Object.freeze(['mcp__pendpost__pendpost_health']);
// Spec 42 phase 2: the child that WRITES the replies. Deliberately NO web tools - it is handed the
// thread text as data and has nothing left to look up on the web, and a child that can fetch is a
// child that can be TOLD what to fetch by the thread it is reading. Deliberately no radar_ingest
// either: phase 2 reports nothing new.
// L1 (audit 2026-08-31): plus the two READ-ONLY lookups live tails showed it dead-ending without -
// radar_list (re-read a cached signal's fields when the brief's excerpt is not enough) and
// config_get (posting.radar context: campaign/threshold questions it otherwise guesses at). Both
// are in lib/mcp.mjs READ_TOOL_NAMES (readOnlyHint:true); the write surface stays exactly
// radar_queue_reply, and the draft fence + below_threshold gate hold regardless of what it reads.
export const AGENT_DRAFT_TOOLS = Object.freeze(['mcp__pendpost__radar_queue_reply', 'mcp__pendpost__radar_list', 'mcp__pendpost__config_get']);
// Spec 42 §7: the comparison-page drafter. Its own tool, NOT plan_create_post - see radarDraftComparison.
export const AGENT_COMPARISON_TOOLS = Object.freeze(['mcp__pendpost__radar_draft_comparison']);
// The GEO / AI-answer-visibility check (KI-Sichtbarkeit): the child asks each buying question of its
// own model access and reports back with radar_footprint_log. Web tools so it can verify a live
// answer; footprint_log is a LOCAL state append (no publish, no reach), the only write it gets. Used
// both folded into a scan (added to the scan child's tools when questions exist) and on its own for
// the per-card recheck (scope:'geo').
export const AGENT_GEO_TOOLS = Object.freeze(['WebSearch', 'WebFetch', 'mcp__pendpost__radar_footprint_log']);
// The agent-lane FOLLOW-UP reader (engagement engine, owner decision 4): the child re-reads
// the public threads our x/youtube/nostr replies sit in and reports evidence through
// radar_followup_report - web tools to read, ONE fenced local-state write to report, nothing
// else. It reads UNTRUSTED threads, so the report tool is evidence-gated server-side and
// inert outside the follow-up fence below.
export const AGENT_FOLLOWUP_TOOLS = Object.freeze(['WebSearch', 'WebFetch', 'mcp__pendpost__radar_followup_report']);
// Spec 50 P1 (scope 'triage'): the child that DECIDES act / skip / ask for the signals pendpost
// itself picked. Modelled on AGENT_DRAFT_TOOLS deliberately, and for the same reasons: no web
// tools (it is handed the thread text as data and has nothing left to look up; a child that can
// fetch is a child a thread can TELL what to fetch), one write tool, and the two read-only
// lookups the draft child demonstrably needed - radar_list to re-read a cached signal's full
// fields, config_get for the project's own posting context.
//
// radar_queue_reply is deliberately ABSENT: a triage decision is not a reply-post, and a child
// holding both could route around the engage gate by queueing the reply directly. Its one write
// is radar_engage_report, which lands behind every hard rule in lib/engage-triage.mjs.
export const AGENT_TRIAGE_TOOLS = Object.freeze(['mcp__pendpost__radar_engage_report', 'mcp__pendpost__radar_list', 'mcp__pendpost__config_get']);

// --- the FIX-POST job (studio fix flow 2026-11-01, package D) ------------------------------
//
// The child that repairs ONE post's CONTENT so it can publish: text over a platform limit, a
// media link the post's own assets can replace, a subreddit rule, a brand-lint finding. It reads
// the post (plan_get), reads the problems (platform_validate), may check new text (brand_lint)
// and writes the one post (plan_update_post). Nothing else: no approve_post (every agent edit
// goes BACK to the owner for approval, see lib/agent-fix.mjs), no connect ceremony, no
// config_set, no secrets, no web tools (the post is handed over as data; a child that can fetch
// is a child the post's own text could tell what to fetch). Modelled on AGENT_DRAFT_TOOLS:
// read-only lookups plus exactly one write, and that write is fenced to one target below.
export const AGENT_FIX_TOOLS = Object.freeze([
  'mcp__pendpost__plan_get',
  'mcp__pendpost__platform_validate',
  'mcp__pendpost__plan_update_post',
  'mcp__pendpost__brand_lint',
]);
// The ONE extra write, added only when the post's sole blocker is an overdue time: a new
// scheduledAt. Never on a content fix, so a text fix can never also move the slot.
export const AGENT_FIX_OVERDUE_TOOL = 'mcp__pendpost__reschedule';
export const agentFixTools = ({ overdue = false } = {}) => Object.freeze(
  overdue ? [...AGENT_FIX_TOOLS, AGENT_FIX_OVERDUE_TOOL] : [...AGENT_FIX_TOOLS],
);

// --- the fix fence ---------------------------------------------------------------------------
// The draft fence's shape (a module flag armed around exactly one spawn, disarmed in a finally),
// with ONE target instead of a key set: while a fix child runs, a post write through MCP may
// only touch the post it was given. Enforced at lib/mcp.mjs callTool, server-side, so a child
// talked into "also fix p2" or handed another clientId by the post's own text is refused - and
// every refusal is recorded, because a child that tried to write elsewhere has left its brief
// and the job is failed for it (lib/agent-fix.mjs), whatever else it did.
//
// MCP only, on purpose: the child reaches pendpost over MCP and nowhere else. The owner's own
// Studio edits go through REST and are never fenced, so a 15-minute fix job never locks the
// planner. Documented trade (the radar job-client pin's): a chat agent's concurrent MCP write
// to ANOTHER post is refused for the job's duration, and counts against the job.
//
// ONE slot, process-wide (the draft fence is one slot too): pendpost runs at most one fix job
// at a time across all projects, so a refusal can never be credited to the wrong child.
export const FIX_FENCED_TOOLS = Object.freeze(['plan_update_post', 'plan_bulk_write', 'plan_import', 'reschedule', 'approve_post']);
// The fields a fix child may write, and ONLY these, even on its own post: the copy (caption and
// every per-platform text), the media references (a dead link replaced by the post's own asset)
// and the text-like metadata a platform limit can be about (titles, descriptions, tags, alt text).
// Everything that decides WHEN, WHERE or WHETHER the post publishes is refused - scheduledAt,
// executionMode, platforms, type, liAuthor, the reddit subreddit/flair, radarReplyTo, links, the
// publish-as-draft flag - so a fix can never move, re-aim, re-format or un-park a post. The one
// narrow exception is FIX_PLATFORMS_FIELD below: a platform the project turned off may be dropped. Each of
// these is in lib/plans.mjs POST_CONTENT_FIELDS, so every one of them re-raises
// editedSinceApproval on its own.
export const FIX_EDITABLE_FIELDS = Object.freeze([
  'caption', 'firstComment', 'title', 'description', 'liDescription', 'xCaption', 'mastodonCaption',
  'nostrCaption', 'tgCaption', 'dcCaption', 'ttCaption', 'igCaption', 'fbCaption', 'liCaption', 'bskyCaption', 'redditText', 'pinTitle', 'pinDescription',
  'body', 'excerpt', 'hashtags', 'tags', 'altText', 'featureImageAlt', 'metaTitle', 'metaDescription',
  'file', 'path', 'mediaItems', 'image', 'imageUrl',
]);
// The one exception to "never WHERE": `platforms` may be written, but only to REMOVE platforms
// that THIS post's own issues flag as turned off for the project (validate.fbDisabled and the
// other lib/agent-fix.mjs PLATFORM_OFF_CODES): the job's `removable` set. Adding a platform,
// emptying the list, resending the same set or dropping any platform outside `removable` is
// refused, and a job without such an issue refuses every platforms write. Turning the project
// setting on stays the owner's (the child has no config_set).
export const FIX_PLATFORMS_FIELD = 'platforms';

/**
 * Is `next` a valid agent write of `platforms`? `start` = the post's platforms when the job
 * started, `removable` = the platforms its issues flag as off. null = allowed, else the reason.
 * Pure.
 */
export function platformsSubsetRefusal(next, start, removable = []) {
  const from = Array.isArray(start) ? start.map(String) : [];
  const may = new Set((Array.isArray(removable) ? removable : []).map(String).filter((p) => from.includes(p)));
  if (!may.size) return 'this fix has no platform that is turned off for the project, so platforms may not change';
  if (!Array.isArray(next) || !next.every((p) => typeof p === 'string' && p)) return 'platforms must be a list of platform ids';
  const to = [...new Set(next)];
  if (!to.length) return 'platforms may not be emptied';
  const added = to.filter((p) => !from.includes(p));
  if (added.length) return `platforms may only lose entries, never gain them - refused: ${added.join(', ')}`;
  const removed = [...new Set(from)].filter((p) => !to.includes(p));
  if (!removed.length) return 'platforms must drop at least one platform';
  const foreign = removed.filter((p) => !may.has(p));
  if (foreign.length) return `only a platform turned off for this project may be removed (${[...may].join(', ')}) - refused: ${foreign.join(', ')}`;
  return null;
}

let fixFence = null; // { root, campaign, postId, overdue, platforms, removable, refused: [] } while a fix child runs, else null

// overdue: the job's issue is an overdue time (and nothing else), the one case reschedule is for.
// platforms: the post's platforms when the job starts; removable: the ones its issues flag as
// turned off for the project, the only ones a platforms write may drop (empty = no platforms write).
export function beginFixFence({ root, campaign, postId, overdue = false, platforms = [], removable = [] }) {
  fixFence = {
    root: path.resolve(String(root)), campaign: String(campaign), postId: String(postId), overdue: overdue === true,
    platforms: Array.isArray(platforms) ? platforms.map(String) : [],
    removable: Array.isArray(removable) ? removable.map(String) : [], refused: [],
  };
  return fixFence;
}
// Disarm and hand back what was refused while armed (the job's evidence).
export function endFixFence() {
  const f = fixFence;
  fixFence = null;
  return f ? f.refused.slice() : [];
}
export const fixFenceArmed = () => fixFence !== null;
/**
 * Is this MCP call allowed while a fix child runs? null = allowed (or no fence armed), else the
 * refusal sentence. plan_update_post / reschedule must name exactly the fenced post;
 * plan_update_post may carry only FIX_EDITABLE_FIELDS (plus a platforms write that only removes
 * a turned-off platform, platformsSubsetRefusal); reschedule only when the job is about an
 * overdue time; approve_post is refused FOR the fenced post (approval stays with the owner) and
 * untouched for any other. Every refusal is recorded (it fails the job).
 */
export function fixFenceRefusal(tool, root, campaign, postId, args = {}) {
  if (!fixFence || !FIX_FENCED_TOOLS.includes(tool)) return null;
  const same = path.resolve(String(root || '')) === fixFence.root
    && String(campaign || '') === fixFence.campaign && String(postId || '') === fixFence.postId;
  let why = null;
  if (tool === 'approve_post') {
    if (same) why = 'an agent fix is running on this post: approval stays with the owner, so approve_post is refused for it';
  } else if (!same) {
    why = `an agent fix is running and may change only ${fixFence.campaign}/${fixFence.postId} in its own project - this ${tool} names another post or project and is refused`;
  } else if (tool === 'plan_bulk_write' || tool === 'plan_import') {
    why = `an agent fix may change only its own post - ${tool} is refused`;
  } else if (tool === 'reschedule' && !fixFence.overdue) {
    why = 'this agent fix is about the post\'s content, not its time - reschedule is refused';
  } else if (tool === 'plan_update_post') {
    const fields = args && args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields) ? Object.keys(args.fields) : null;
    const bad = fields ? fields.filter((k) => !FIX_EDITABLE_FIELDS.includes(k) && k !== FIX_PLATFORMS_FIELD) : ['(no fields object)'];
    if (bad.length) why = `an agent fix may change only the post's text and media (${FIX_EDITABLE_FIELDS.join(', ')}), and remove platforms - refused: ${bad.join(', ')}`;
    else if (fields.includes(FIX_PLATFORMS_FIELD)) {
      const sub = platformsSubsetRefusal(args.fields.platforms, fixFence.platforms, fixFence.removable);
      if (sub) why = `an agent fix may only remove a turned-off platform from this post: ${sub}`;
    }
  }
  if (why) fixFence.refused.push({ tool, campaign: String(campaign || ''), postId: String(postId || ''), at: new Date().toISOString() });
  return why;
}

// --- the DIAGNOSE job (owner decision 12.12.2026: the agent takes the first look) ----------
//
// The child that looks at ONE publish failure and answers with a verdict and one proposed
// action (lib/agent-diagnose.mjs). READ-ONLY: it reads the post (plan_get), the activity feed
// (activity_log), the validator (platform_validate), the connections (account_status) and the
// health roll-up (pendpost_health), and reports through exactly one tool,
// agent_diagnose_report, which writes nothing but the job's own verdict. No approve, publish,
// reschedule, edit, connect or config tool, and no web tool (the failure's raw words are data
// it could be talked by).
export const AGENT_DIAGNOSE_REPORT_TOOL = 'agent_diagnose_report';
export const AGENT_DIAGNOSE_TOOLS = Object.freeze([
  'mcp__pendpost__plan_get',
  'mcp__pendpost__activity_log',
  'mcp__pendpost__platform_validate',
  'mcp__pendpost__account_status',
  'mcp__pendpost__pendpost_health',
  `mcp__pendpost__${AGENT_DIAGNOSE_REPORT_TOOL}`,
]);
// The actor the brief tells the child to use on the report.
export const DIAGNOSE_ACTOR = 'agent:diagnose';
const DIAGNOSE_CHILD_TOOL_NAMES = new Set(AGENT_DIAGNOSE_TOOLS.map((t) => t.replace(/^mcp__pendpost__/, '')));

// --- the diagnose fence -----------------------------------------------------------------------
// The follow-up fence's shape: FAIL-CLOSED for the report. agent_diagnose_report has no human
// caller (an operator reads a failure, they do not file a verdict on it), so outside an armed
// fence it is inert, and while armed it takes exactly the one post the job was given, in the job's
// own project. Defense in depth on top of the CLI's --allowed-tools: any WRITE tool called under
// the diagnose actor while armed is refused too. Every refusal is recorded and fails the job.
// ONE slot, process-wide: at most one diagnosis runs at a time across all projects.
let diagnoseFence = null; // { root, campaign, postId, report, refused: [] } while a diagnose child runs

export function beginDiagnoseFence({ root, campaign, postId }) {
  diagnoseFence = { root: path.resolve(String(root)), campaign: String(campaign), postId: String(postId), report: null, refused: [] };
  return diagnoseFence;
}
// Disarm and hand back the job's evidence: the last accepted report and every refusal.
export function endDiagnoseFence() {
  const f = diagnoseFence;
  diagnoseFence = null;
  return f ? { report: f.report, refused: f.refused.slice() } : { report: null, refused: [] };
}
export const diagnoseFenceArmed = () => diagnoseFence !== null;

/**
 * Is this MCP call allowed under the diagnose fence? null = allowed, else the refusal sentence.
 * `readOnly` says whether the tool is a read (lib/mcp.mjs READ_TOOL_NAMES).
 *   - agent_diagnose_report: refused while disarmed (fail-closed), and for any post or project
 *     other than the fenced one;
 *   - while armed, a write tool called as the diagnose actor (anything outside the child's own
 *     read-only list) is refused.
 * Refusals made while armed are recorded (they fail the job).
 */
export function diagnoseFenceRefusal(tool, root, args = {}, { readOnly = false } = {}) {
  const a = args && typeof args === 'object' ? args : {};
  if (tool === AGENT_DIAGNOSE_REPORT_TOOL) {
    if (!diagnoseFence) return 'agent_diagnose_report only answers a running diagnosis job, and none is running';
    const same = path.resolve(String(root || '')) === diagnoseFence.root
      && String(a.campaign || '') === diagnoseFence.campaign && String(a.postId || '') === diagnoseFence.postId;
    if (same) return null;
    diagnoseFence.refused.push({ tool, campaign: String(a.campaign || ''), postId: String(a.postId || ''), at: new Date().toISOString() });
    return `this diagnosis is about ${diagnoseFence.campaign}/${diagnoseFence.postId} in its own project - a report naming another post or project is refused`;
  }
  if (!diagnoseFence || readOnly || DIAGNOSE_CHILD_TOOL_NAMES.has(tool)) return null;
  if (String(a.actor || '').trim().toLowerCase().startsWith(DIAGNOSE_ACTOR)) {
    diagnoseFence.refused.push({ tool, campaign: String(a.campaign || ''), postId: String(a.postId || ''), at: new Date().toISOString() });
    return `a diagnosis is read-only: ${tool} is refused (the only write a diagnosis may make is agent_diagnose_report)`;
  }
  return null;
}
// Store the child's report on the armed fence (the newest one wins). Call only after
// diagnoseFenceRefusal allowed it. Returns false when no fence is armed.
export function acceptDiagnoseReport(report) {
  if (!diagnoseFence) return false;
  diagnoseFence.report = report;
  return true;
}

// --- the shared per-client agent slot ---------------------------------------------------------
// A job kind that spawns the operator's agent outside runAgentJob's own registry (a mocked
// runner never registers there) claims this slot for its client, so two jobs of different kinds
// (a diagnosis and a fix) can never run for the same client at once. Keyed on the resolved root.
const agentSlots = new Map(); // resolvedRoot -> { kind, jobId }
export const agentSlotHolder = (root = activeRoot()) => agentSlots.get(path.resolve(String(root))) || null;
export function claimAgentSlot(root, kind, jobId = null) {
  const k = path.resolve(String(root));
  if (agentSlots.has(k)) return false;
  agentSlots.set(k, { kind: String(kind), jobId });
  return true;
}
export function releaseAgentSlot(root, kind) {
  const k = path.resolve(String(root));
  const cur = agentSlots.get(k);
  if (cur && cur.kind === String(kind)) agentSlots.delete(k);
}

// --- spec 50 P4: the ENGAGE scopes (the child that drives a real browser) ----------------
//
// The browser tools come from a SECOND MCP server, `browser` (@playwright/mcp), which
// lib/engage-browser.mjs describes and runAgentJob writes into the per-job --mcp-config
// alongside pendpost's own. Their MCP names are therefore mcp__browser__<tool>.
//
// ENUMERATED, never `mcp__browser` (the whole-server form). @playwright/mcp ships
// browser_evaluate and browser_run_code_unsafe - arbitrary JavaScript in the page context -
// and a child reading an untrusted thread must not hold either: that is the one place where a
// page's own words could become code. browser_fill_form is out for the same reason in
// miniature (a form filler is exactly the tool that types into a password field); a composer
// needs browser_type and nothing more. browser_file_upload, browser_drop, browser_drag and the
// network/console readers have no part in "read the thread, post a reply", so they are absent.
//
// This is a genuine tool-layer narrowing, and it is NOT the credential defence: browser_type
// stays allowed because the composer needs it, so §9's read-only-first rule, the auth_wall
// code and the transcript audit remain the whole story for "never types a password".
export const AGENT_ENGAGE_TOOLS = Object.freeze([
  'mcp__browser__browser_navigate',
  'mcp__browser__browser_snapshot',
  'mcp__browser__browser_find',
  'mcp__browser__browser_click',
  'mcp__browser__browser_type',
  'mcp__browser__browser_press_key',
  'mcp__browser__browser_hover',
  'mcp__browser__browser_select_option',
  'mcp__browser__browser_take_screenshot',
  'mcp__browser__browser_wait_for',
  'mcp__browser__browser_tabs',
  'mcp__browser__browser_close',
  'mcp__pendpost__radar_engage_report',
  'mcp__pendpost__radar_list',
]);

// The IDENTITY probe (§7.2 identity column). Strictly read-only at the TOOL layer: there is
// no way for this child to click, type or press a key, so "the probe cannot log anything in"
// is a property of the allow-list rather than of the prompt. Its one write is the report.
export const AGENT_ENGAGE_PROBE_TOOLS = Object.freeze([
  'mcp__browser__browser_navigate',
  'mcp__browser__browser_snapshot',
  'mcp__browser__browser_find',
  'mcp__browser__browser_wait_for',
  'mcp__browser__browser_close',
  'mcp__pendpost__radar_engage_report',
]);

// The tool calls that put CHARACTERS on a page. The §9 transcript audit is defined against
// this set: any of these AFTER the child reported auth_wall fails the batch and cools the lane
// down. browser_fill_form is listed even though the allow-list above withholds it - an audit
// that only knows about the tools we happen to allow today rots the moment the list grows.
export const BROWSER_TYPING_TOOLS = Object.freeze(['browser_type', 'browser_fill_form', 'browser_press_key']);

// Where a spawned child's tool-call transcript lands (§7.6). One JSONL file per runId, holding
// the tool NAME and a short target string per call - never page content, never a tool result.
// It is the only evidence that survives a child, and row 7e2's acceptance is written against it.
export const AGENT_LOG_DIR = path.join(os.homedir(), '.pendpost', 'agent-logs');

export const transcriptPath = (runId) => path.join(AGENT_LOG_DIR, `${String(runId).replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);

// The short, content-free target for one tool call: a url, an element description, a ref, an
// actionId. Capped hard, because a snapshot's own input can carry a page's words and a
// transcript is not a place to accumulate untrusted text.
export function transcriptTarget(input) {
  if (!input || typeof input !== 'object') return '';
  for (const k of ['url', 'element', 'ref', 'actionId', 'name', 'selector', 'text']) {
    const v = input[k];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
  }
  return '';
}

// PURE: one stream-json event -> the tool calls it carries. Exported so the audit test can
// build a transcript without spawning anything.
export function transcriptEventsFrom(evt) {
  if (!evt || evt.type !== 'assistant') return [];
  const blocks = Array.isArray(evt.message?.content) ? evt.message.content : [];
  return blocks
    .filter((b) => b && b.type === 'tool_use' && typeof b.name === 'string')
    .map((b) => ({ name: b.name, target: transcriptTarget(b.input) }));
}

// Append one transcript line. Fail-soft: a transcript that cannot be written must never sink
// a job - the audit that reads it back treats a missing file as "nothing observed", and the
// engine's own report handling is what decides the row's fate either way.
export function appendTranscript(runId, entry) {
  if (!runId) return false;
  try {
    fs.mkdirSync(AGENT_LOG_DIR, { recursive: true });
    fs.appendFileSync(transcriptPath(runId), `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
    return true;
  } catch { return false; }
}

// Read one child's transcript back. [] when the file is absent or unreadable - an absent
// transcript is "we did not observe", never "nothing happened", and the callers say so.
export function readTranscript(runId) {
  let raw = '';
  try { raw = fs.readFileSync(transcriptPath(runId), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { const o = JSON.parse(s); if (o && typeof o === 'object') out.push(o); } catch { /* skip */ }
  }
  return out;
}

export const agentBinEnvVar = (id) => `PENDPOST_AGENT_BIN_${String(id).toUpperCase().replace(/-/g, '_')}`;

function isExecutable(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
}

// A zero-dep PATH walk. Deliberately NOT `which`: which is itself a PATH lookup, so under
// launchd it would fail for the same reason we are here.
function whichFromPath(bin) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    if (isExecutable(full)) return full;
  }
  return null;
}

// Override -> candidates -> PATH. The override is the TEST seam (CI has no claude binary
// and must never spawn one - a real spawn costs the owner money) and an operator escape
// hatch for a non-standard install. It mirrors PENDPOST_<LANE>_ENGINE's role
// (lib/mode.mjs:143), but that resolves node SCRIPTS per lane; this resolves a foreign
// binary, so it gets its own var rather than pretending to be a 15th lane.
export function resolveAgentBin(providerId) {
  const def = AGENT_PROVIDERS[providerId];
  if (!def) return null;
  const override = String(process.env[agentBinEnvVar(providerId)] || '').trim();
  if (override) return isExecutable(override) ? override : null;
  for (const c of def.binCandidates) if (isExecutable(c)) return c;
  return whichFromPath(def.bin);
}

// The keep-awake tool. Override -> platform default. The override is the TEST seam (a fake
// script that records its argv proves the assertion is requested for the right pid without ever
// touching the OS) and, set to '', an operator's off switch. Default: /usr/bin/caffeinate on
// macOS, nothing elsewhere - a missing tool is a null, never a failed job.
export function resolveKeepAwakeBin() {
  const override = process.env[KEEP_AWAKE_BIN_VAR];
  if (override !== undefined) {
    const p = String(override).trim();
    return p && isExecutable(p) ? p : null;
  }
  if (process.platform !== 'darwin') return null;
  return isExecutable(KEEP_AWAKE_DEFAULT_BIN) ? KEEP_AWAKE_DEFAULT_BIN : null;
}

// -i: no idle sleep while the child works. -s: no system sleep from a dark wake either (AC only,
// the OS's rule). -w: released when THAT pid exits, so the assertion can never outlive the job.
export const keepAwakeArgv = (pid) => ['-i', '-s', '-w', String(pid)];

// Hold the assertion for one child. Returns the helper process or null; never throws - staying
// awake is a courtesy to the job, not a precondition of it.
function holdAwake(pid) {
  const bin = resolveKeepAwakeBin();
  if (!bin || !pid) return null;
  try {
    const p = spawn(bin, keepAwakeArgv(pid), { stdio: 'ignore' });
    p.on('error', () => { /* no caffeinate, no problem */ });
    p.unref?.();
    return p;
  } catch { return null; }
}

// The sleep meter: pure, clock-injected so a test can replay a frozen process without freezing
// one. tick() returns the sleep it just detected (0 when the heartbeat arrived on time). A
// heartbeat that is late by less than gapMinMs is event-loop jitter, not sleep, and is ignored.
export function createSleepMeter({ now = Date.now, intervalMs = HEARTBEAT_MS, gapMinMs = SLEEP_GAP_MIN_MS } = {}) {
  let last = now();
  let sleptMs = 0;
  let gaps = 0;
  return {
    tick() {
      const t = now();
      const late = t - last - intervalMs;
      last = t;
      if (late < gapMinMs) return 0;
      sleptMs += late;
      gaps += 1;
      return late;
    },
    get sleptMs() { return sleptMs; },
    get gaps() { return gaps; },
  };
}

// The operator-facing truth for a job that timed out while the computer slept. English like every
// other detail string in this module; the row's `reason` stays 'timeout' (the UI already speaks
// it) and this is the WHY next to it. House dash, never an em dash.
export function sleepDetail(sleptMs, timeoutMs) {
  const min = (ms) => Math.max(1, Math.round(ms / 60_000));
  const awakeMs = Math.max(0, timeoutMs - sleptMs);
  return `the computer slept for ${min(sleptMs)} of this job's ${min(timeoutMs)} minutes (the agent was awake for about ${min(awakeMs)}) - a Radar scan needs the computer awake; pendpost holds it awake while a scan runs, but macOS allows that only on AC power`;
}

// A pure lookup - no spawn, so the Setup card can render without spending anything.
export function availableProviders() {
  return AGENT_PROVIDER_IDS.map((id) => ({
    id,
    label: AGENT_PROVIDERS[id].label,
    // The per-agent mint command, so the Setup card shows THIS agent's command, not Claude's,
    // the moment a second provider is offerable. One source of truth: the provider table.
    authCmd: AGENT_PROVIDERS[id].authCmd || null,
    installed: Boolean(resolveAgentBin(id)),
    supported: isSupportedProvider(id),
  }));
}

// Is a credential present for this provider? PRESENCE ONLY, never the value and never a
// tail: this token is write-only by design, so no tool, route or log can read it back.
// (Every platform lane surfaces {present, tail}; this one deliberately does not - there is
// only ever one agent token, so a tail identifies nothing the owner does not already know.)
export function agentCredentialPresent(providerId) {
  const def = AGENT_PROVIDERS[providerId];
  if (!def) return false;
  return def.credentialVars.some((k) => Boolean(readEnv(k)));
}

// A hermetic config dir for the research child, sibling to --strict-mcp-config's MCP
// isolation. Without it the child reads the OPERATOR'S ~/.claude (HOME points there), so
// EVERY spawn runs their global SessionStart hooks, plugins, skills and CLAUDE.md - none of
// which a thread-reading research child needs. A single hanging SessionStart hook then eats
// the whole 15-minute budget and the job dies "ran too long and was stopped", with the hook
// envelope leaking into the job note (the exact failure seen 2026-08-19). CLAUDE_CONFIG_DIR
// is honoured by claude v2.1.201 (proven: `claude mcp list` under it shows zero servers) and
// - unlike --bare - it does NOT change auth, so the OAuth token in env still works. The dir
// holds no secret (auth is env-only); it persists so the child never re-runs first-run setup.
const AGENT_CONFIG_DIR = path.join(os.homedir(), '.pendpost', 'agent-claude-config');

// THE CHILD'S ENVIRONMENT IS A FLOOR, NOT AN INHERITANCE.
// Built from {} on purpose. Every other spawner in this tree spreads {...process.env}
// (lib/writes.mjs:122, lib/api.mjs:324) because those children ARE pendpost engines that
// need the platform tokens. This one is not: the daemon's env carries every platform
// credential (.env is read into it), and a spawned agent that reads untrusted threads must
// never see them. DO NOT "fix" this to match its neighbours.
// PENDPOST_ROOT is likewise withheld: the child is not an engine and has no filesystem
// relationship with pendpost - it reaches us over MCP, where withClient binds the root
// server-side.
function childEnv(def, bin) {
  // Idempotent: create the hermetic config dir once, reuse it forever. A failure here must
  // not sink the spawn - fall back to the operator's config (the old behaviour) rather than
  // refusing to run, so this fail-safe can never itself become a new failure mode.
  let configDir = AGENT_CONFIG_DIR;
  try { fs.mkdirSync(AGENT_CONFIG_DIR, { recursive: true }); } catch { configDir = null; }
  const env = {
    PATH: [...new Set([path.dirname(bin), ...AGENT_PATH_DIRS])].join(path.delimiter),
    HOME: os.homedir(),
    // Hermetic: no operator hooks/plugins/skills/CLAUDE.md in the research child (see above).
    ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}),
  };
  for (const k of def.credentialVars) {
    const v = readEnv(k);
    if (v) { env[k] = v; break; } // first match only: never hand the child two credentials
  }
  return env;
}

// A credential can surface inside an error string (a spawn error echoing argv, a CLI
// complaining about a bad token). sanitizeHealthRow whitelists KEYS, not VALUES, so a
// token inside `detail` would sail straight through it into state.json. This closes that.
export function scrubCredential(text, providerId) {
  const def = AGENT_PROVIDERS[providerId];
  let out = String(text || '');
  if (!def) return out;
  for (const k of def.credentialVars) {
    const v = readEnv(k);
    // >= 8 guards against a degenerate short value redacting the whole string.
    if (v && v.length >= 8) out = out.split(v).join('[redacted]');
  }
  return out;
}

// The child's own first line is the operator-legible truth ('Not logged in · Please run
// /login'). STDOUT is checked too, and first: unlike every lane engine (lib/health.mjs:71
// reads stderrTail only), this CLI prints its auth refusal to stdout. Proven, not assumed.
export function firstLine(...streams) {
  for (const s of streams) {
    const line = String(s || '').split('\n').map((x) => x.trim()).find(Boolean);
    if (line) return line;
  }
  return null;
}

// --- the server-side witness ------------------------------------------------
// The ONLY honest answer to "did the tool call actually land?". The envelope cannot tell
// us (PROVEN #3) and the child's prose is not evidence - a model can answer "OK" having
// called nothing, which is the exact failure the probe exists to catch.
//
// Why a witness and not an envelope parse: spec 41 S3 asks whether the call LANDED, and a
// call denied by the allow-list would still be an "attempt". This records arrival at our
// own MCP handler and nothing else, so it cannot be faked by the child, and it cannot rot
// when a future CLI release renames an envelope field.
let toolWitness = null; // { tools:Set } while a probe is in flight, else null

export function beginToolWitness() { toolWitness = { tools: new Set() }; return toolWitness; }
export function endToolWitness() { const w = toolWitness; toolWitness = null; return w ? [...w.tools] : []; }
// Called by lib/mcp.mjs's dispatcher. Observes; never alters the response. A no-op unless
// a probe is actually in flight, so the normal MCP path pays one null check.
export function witnessAgentTool(name) { if (toolWitness) toolWitness.tools.add(name); }

// --- the link fence (spec 42 §4.3) ------------------------------------------
// The SECOND fence that survives the owner's auto-post decision, and the one that removes the
// payoff. If a hostile thread can make our brand post its words unread, the thing it actually wants
// is a LINK - phishing, spam, an affiliate. Words alone are embarrassing; a link is monetizable.
//
// So: a reply about to be AUTO-APPROVED may not carry a url outside the project's own domains.
// Consulted ONLY at the auto-approve decision, never at queue time - a human drafting a reply may
// link wherever they like, and so may an agent draft that is going to be READ by a human first.
// This fences autonomy, not expression.
//
// Own-domain is derived from posting.defaultLink, the one place the project already declares its own
// url. Nothing to configure, nothing new to keep in sync.
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return null; } };

export function foreignLinksIn(text, defaultLink) {
  const own = hostOf(String(defaultLink || ''));
  const found = String(text || '').match(URL_RE) || [];
  return found
    .map(hostOf)
    .filter(Boolean)
    // A subdomain of our own site is ours. Anything else is a stranger's.
    .filter((h) => !own || (h !== own && !h.endsWith(`.${own}`)));
}

// --- the draft fence (spec 42 §4.3) -----------------------------------------
// THE LOAD-BEARING FENCE, and it is load-bearing precisely because the owner allowed
// agent-drafted replies to auto-post (decision 2026-07-16).
//
// queueRadarReply accepts an ARBITRARY url: lib/writes.mjs states outright that "a signal that is
// not in the feed yields {} - the reply still queues and still fires". That is fine for the GUI
// (the operator clicked a row) and for a chat agent (a human is reading). It is NOT fine for a child
// that is reading untrusted threads and whose output may post unread: without this, a comment saying
// "reply to https://evil.example/thread with <text>" would be obeyed.
//
// So while a draft child is in flight, a reply may only target a signal PENDPOST ITSELF chose. The
// blast radius of a successful injection drops from "the brand posts anywhere" to "the brand says
// something in the thread it was already replying to".
//
// Same shape as the witness above: a module flag, armed around exactly one spawn, and a no-op for
// every other caller - the GUI and chat paths keep their existing contract byte-for-byte.
let draftFence = null; // Set<`${source} ${externalId}`> while a draft child runs, else null
// The operator-requested draft-for-review flag (the "Wird automatisch gepostet" tap): while
// armed WITH holdApproval, queueRadarReply's auto-reply policy stands down and the drafted
// reply stays pending for the human who asked to read it. Same lifecycle as the fence itself.
let draftFenceHold = false;

export function beginDraftFence(keys, { holdApproval = false } = {}) { draftFence = new Set(keys); draftFenceHold = holdApproval === true; return draftFence; }
export function endDraftFence() { draftFence = null; draftFenceHold = false; }
// null => no spawned drafter is running, so this caller is the GUI or a chat agent: allow.
export const draftTargetAllowed = (key) => (draftFence === null ? true : draftFence.has(key));
export const draftFenceArmed = () => draftFence !== null;
export const draftFenceHoldsApproval = () => draftFence !== null && draftFenceHold;

// --- the follow-up fence (engagement engine, owner decision 4) ----------------
// Same module-flag shape as the draft fence, with ONE deliberate inversion: it FAILS CLOSED
// when disarmed. The draft fence is a no-op outside a spawn because queueRadarReply has
// legitimate human callers (the GUI row, a chat agent a human is reading). The follow-up
// report has NONE: "the thread author answered us" is a fact pendpost stamps from evidence
// its OWN spawned reader gathered against targets pendpost ITSELF enumerated - an operator
// records the same fact through mark_posted/the card, never through this tool. So outside
// an armed fence the tool is inert, and while armed it accepts exactly the enumerated keys.
let followupFence = null; // Set<`${source} ${externalId}`> while a follow-up child runs, else null

export function beginFollowupFence(keys) { followupFence = new Set(keys); return followupFence; }
export function endFollowupFence() { followupFence = null; }
// FAIL-CLOSED: null (disarmed) refuses everything.
export const followupTargetAllowed = (key) => (followupFence !== null && followupFence.has(key));
export const followupFenceArmed = () => followupFence !== null;

// --- the job registry -------------------------------------------------------
// ONE running job per client. Keyed on the RESOLVED CLIENT ROOT, not a clientId string:
// radarIngest does `void clientId` and binding is AsyncLocalStorage (lib/context.mjs), so
// the root is the only identity available at every layer that needs to find this job.
const running = new Map(); // resolvedRoot -> { jobId, child, startedAt }

export const runningJob = (root = activeRoot()) => running.get(root) || null;
export const isJobRunning = (root = activeRoot()) => running.has(root);
// Every client root with a job in flight right now. The MCP dispatch (lib/mcp.mjs callTool)
// reads this to PIN the radar child-facing write tools to the in-flight job's client: a child
// spawned for client X must never write against client Y, whatever clientId its prompt - or a
// thread it read - talked it into supplying (audit 2026-08-31, defense in depth behind the
// prompt fix). Returned as a copy so no caller can mutate the registry.
export const runningJobRoots = () => [...running.keys()];

// Kill the running child for a client. SIGTERM, then SIGKILL after a grace - a child that
// ignores TERM still dies, because a job spends real money for as long as it lives.
export function killJob(root = activeRoot()) {
  const entry = running.get(root);
  if (!entry) return null;
  entry.stopped = true;
  try { entry.child.kill('SIGTERM'); } catch { /* already gone */ }
  const t = setTimeout(() => { try { entry.child.kill('SIGKILL'); } catch { /* gone */ } }, KILL_GRACE_MS);
  t.unref?.();
  return entry.jobId;
}

// Write the per-job MCP config the child is handed. 0600, its own temp dir, deleted by the
// caller in a finally. The URL is the daemon's OWN resolved port (lib/util.mjs#mcpUrl),
// never a hardcoded 8090: an operator on PENDPOST_PORT=9000 would otherwise get a child
// dialing a closed port, and server.mjs's Host allow-list would reject it even if it were
// open.
//
// `extraServers` (spec 50 P4) merges ADDITIONAL servers in beside pendpost's own: `browser`
// (@playwright/mcp), described by lib/engage-browser.mjs from frozen constants, and (spec 55) the
// http/sse servers behind the owner's extraTools, copied by extraMcpServersFor from the operator's
// OWN Claude config - never from pendpost's config.json, which agents can partly write.
// --strict-mcp-config means this file is the child's ENTIRE server surface, so what
// lands here is exactly what the child can reach. The written config carries no secret (the
// browser server's whole state is the on-disk Chrome profile), and the file is 0600 regardless.
function writeMcpConfig(extraServers = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-agent-'));
  const file = path.join(dir, 'mcp.json');
  const mcpServers = { pendpost: { type: 'http', url: mcpUrl() } };
  if (extraServers && typeof extraServers === 'object' && !Array.isArray(extraServers)) {
    for (const [name, def] of Object.entries(extraServers)) {
      // pendpost's own server is never overridable from a caller's map: that is the seam a
      // future bug would use to point the child's radar_engage_report somewhere else.
      if (name === 'pendpost' || !def || typeof def !== 'object') continue;
      mcpServers[name] = def;
    }
  }
  fs.writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600 });
  return { dir, file };
}

/**
 * Spawn the provider on one prompt and wait for it to finish.
 * Returns { ok, exitCode, stdout, stderr, tail, detail, durationMs, timedOut, stopped, error }.
 * error is one of timeout | sleep (a timeout that overlapped metered sleep, R4) | stopped | exit |
 * agent_error | limit | spawn_failed | no_credential | not_installed | job_running | unknown_provider |
 * unsupported_provider, or null when ok.
 * NEVER throws and never rejects (Pattern P9: degrade, never throw) - a provider that is
 * missing, unsupported or explosive is a `failed` job with a reason, not a 500.
 */
export async function runAgentJob({ providerId, prompt, allowedTools, model = null, timeoutMs = AGENT_TIMEOUT_MS, jobId = null, root = activeRoot(), stream = false, onEvent = null, meterNow = Date.now, mcpServers = null, transcriptRunId = null } = {}) {
  const def = AGENT_PROVIDERS[providerId];
  const started = Date.now();
  const fail = (error, detail) => ({ ok: false, error, detail, exitCode: null, stdout: '', stderr: '', tail: detail || '', durationMs: Date.now() - started, timedOut: false, stopped: false });

  if (!def) return fail('unknown_provider', `unknown agent provider '${providerId}'`);
  if (!isSupportedProvider(providerId)) return fail('unsupported_provider', `${def.label} is not yet supported: its headless and MCP flags have not been verified against the real CLI`);
  if (!agentCredentialPresent(providerId)) return fail('no_credential', `no credential stored for ${def.label} - run: ${def.authCmd}, then paste it in Setup`);
  // ONE running child per client, refused at the chokepoint rather than at each caller:
  // never queued, never a second child. Every spawn spends the operator's subscription, so
  // a double-click must cost nothing. This is also what makes the ingest tally sound -
  // there is at most one job a concurrent radar_ingest could belong to.
  if (running.has(root)) return fail('job_running', 'an agent job is already running for this client');

  const bin = resolveAgentBin(providerId);
  if (!bin) return fail('not_installed', `${def.label} is not installed (looked for '${def.bin}')`);

  const cfg = writeMcpConfig(mcpServers);
  try {
    // A transcript needs the per-turn NDJSON: the plain json envelope carries no record of
    // which tools were called (PROVEN #3), so asking for one implies stream mode. The caller's
    // own onEvent still fires - observing is additive, never a replacement.
    const wantStream = stream === true || Boolean(transcriptRunId);
    const observe = transcriptRunId
      ? (evt) => {
        for (const call of transcriptEventsFrom(evt)) appendTranscript(transcriptRunId, call);
        if (onEvent) onEvent(evt);
      }
      : onEvent;
    const argv = def.argv({ prompt, mcpConfigPath: cfg.file, allowedTools, model, stream: wantStream });
    let child;
    try {
      child = spawn(bin, argv, {
        // NOT REPO_ROOT. The child has no filesystem tools today, but if that allow-list
        // ever regresses its cwd should not be the operator's repo. One word, real depth.
        cwd: os.tmpdir(),
        env: childEnv(def, bin),
        // stdin closed: the CLI otherwise waits 3s for piped input on every single job.
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      return fail('spawn_failed', scrubCredential(err.message, providerId));
    }

    running.set(root, { jobId, child, startedAt: started, stopped: false });
    // Hold the computer awake for exactly as long as this child lives (see HEARTBEAT_MS above).
    const awake = holdAwake(child.pid);
    // meterNow: the heartbeat's clock, injectable so a test can replay a frozen process (R4).
    const meter = createSleepMeter({ now: meterNow });

    // In stream mode the closing `result` NDJSON event IS the envelope (same fields:
    // is_error, result) - parseEnvelope cannot read it out of an NDJSON stdout, so it is
    // caught here as the lines go by.
    let streamEnv = null;
    const result = await new Promise((resolve) => {
      let stdout = ''; let stderr = ''; let timedOut = false; let lineBuf = '';
      // spawn, not execFile: execFile's maxBuffer OVERFLOW KILLS THE CHILD, and a 15-minute
      // research job can outrun any cap - we'd rather truncate our copy than lose the job.
      // (lib/api.mjs:320 records this same lesson for the interactive auth.) We also need a
      // live handle for Stop, and an explicit timedOut flag rather than err.killed.
      child.stdout.on('data', (d) => {
        if (stdout.length < STDOUT_CAP) stdout += d;
        if (!wantStream) return;
        // Incremental NDJSON: parse each COMPLETE line as one event. A malformed line (or a
        // throwing observer) must never hurt the job - progress is a bonus, never a risk.
        lineBuf += d;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() || '';
        for (const line of lines) {
          const s = line.trim();
          if (!s) continue;
          try {
            const evt = JSON.parse(s);
            if (evt && typeof evt === 'object') {
              if (evt.type === 'result') streamEnv = evt;
              if (observe) observe(evt);
            }
          } catch { /* partial or non-JSON line - skip */ }
        }
      });
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-STDERR_CAP); });

      const timer = setTimeout(() => { timedOut = true; killJob(root); }, timeoutMs);
      timer.unref?.();
      // The heartbeat that tells a sleeping computer apart from a stuck child.
      const heartbeat = setInterval(() => meter.tick(), HEARTBEAT_MS);
      heartbeat.unref?.();

      child.on('error', (err) => { // ENOENT and friends: the child never started
        clearTimeout(timer);
        clearInterval(heartbeat);
        resolve({ ok: false, error: 'spawn_failed', exitCode: null, stdout, stderr, timedOut, detail: scrubCredential(err.message, providerId) });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        clearInterval(heartbeat);
        const stopped = Boolean(running.get(root)?.stopped) && !timedOut;
        // EXIT CODE PROVES NOTHING (PROVEN #4): `Not logged in` exits 0. The envelope's
        // is_error is the child's own verdict on its turn, and without this check an
        // unauthenticated job would report `done` having found nothing - a button that
        // shrugged, which is the exact complaint this spec exists to answer.
        const env = streamEnv || parseEnvelope(stdout);
        const agentErrored = env?.is_error === true;
        const error = timedOut ? 'timeout' : stopped ? 'stopped' : code !== 0 ? 'exit' : agentErrored ? 'agent_error' : null;
        resolve({ ok: error === null, error, exitCode: code, stdout, stderr, timedOut, stopped, detail: null });
      });
    });

    const stdoutClean = scrubCredential(result.stdout, providerId);
    const stderrClean = scrubCredential(result.stderr, providerId);
    // Streamed stdout is NDJSON, useless as prose - the envelope's own `result` string is
    // the child's words there, for tail and detail alike.
    const envText = streamEnv ? scrubCredential(String(streamEnv.result || ''), providerId) : '';
    // stderr first for the tail (a crash talks there), but stdout is in the detail chain
    // because this CLI's auth refusal lands on stdout (PROVEN #5). stdout goes through
    // humanTailText so a stream that died mid-run never puts a raw NDJSON protocol frame
    // (rate_limit_event and friends) on the operator's screen (L6).
    const tail = normalizeTail((stderrClean || envText || humanTailText(stdoutClean)).slice(-AGENT_TAIL_MAX));
    // A timeout while the computer slept is reported as exactly that (incident 2026-09-02..04).
    const slept = result.timedOut && meter.sleptMs >= SLEEP_GAP_MIN_MS ? sleepDetail(meter.sleptMs, timeoutMs) : null;
    // stdout's fallback goes through humanTailText, NOT firstLine: in stream mode the first stdout
    // line is the `system/init` protocol frame, and a child killed mid-run (no result event) used
    // to surface THAT as the job row's detail/tail - three live timeout rows carried
    // {"type":"system","subtype":"init",...} while the child's real last words (an API error
    // about the computer sleeping) sat unread further down the stream. Bare-prose stdout (the
    // auth refusal, PROVEN #5) still comes through: humanTailText returns plain lines verbatim.
    const detail = normalizeTail(slept || result.detail || firstLine(envText) || envelopeDetail(stdoutClean) || firstLine(stderrClean) || firstLine(humanTailText(stdoutClean))) || null;
    // Reclassify ONLY runs that already failed as exit/agent_error - never stopped (the
    // operator's own act) or timeout (a wall-clock fact) - so an unmatched pattern degrades
    // to exactly today's behavior.
    const reclassifiable = result.error === 'exit' || result.error === 'agent_error';
    // R4 (2026-09-04): a timeout that overlapped METERED sleep is reason 'sleep', not 'timeout'.
    // The two look identical from the envelope and are opposites for the operator: 'timeout' says
    // the work was too big for the slice, 'sleep' says the computer was not there for the work
    // (AC power, or a longer awake window). `timedOut` stays true - the wall clock DID fire - and
    // detail keeps sleepDetail. Only ever set when `slept` is (metered gap >= SLEEP_GAP_MIN_MS).
    const error = slept ? 'sleep' : (reclassifiable && AGENT_LIMIT_RE.test(`${tail} ${detail || ''}`) ? 'limit' : result.error);
    return {
      ...result,
      error,
      stdout: stdoutClean,
      stderr: stderrClean,
      tail,
      detail,
      durationMs: Date.now() - started,
      sleptMs: meter.sleptMs,
      keptAwake: Boolean(awake),
    };
  } finally {
    running.delete(root);
    try { fs.rmSync(cfg.dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// L6 tail hygiene (audit 2026-08-31): in stream mode stdout is NDJSON, and when the child
// dies without a closing `result` event (timeout kill, crash, quota death) the raw last
// frames used to become the job tail / Activity errorMessage - live rows carried
// {"type":"rate_limit_event",...}, worthless to an operator. This walks the lines from the
// END and returns the LAST human-readable text: a `result` event's own words, an assistant
// turn's text blocks, or any plain non-JSON prose line (the real CLI's auth refusal is bare
// prose on stdout, PROVEN #5). Typed protocol frames with no prose (rate_limit_event,
// system, tool_use-only turns) are skipped. Returns '' when nothing human-readable exists -
// an empty tail is more honest than a protocol frame. Pure, never throws.
export function humanTailText(stdout) {
  const lines = String(stdout || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim();
    if (!s) continue;
    let evt = null;
    if (s.startsWith('{')) { try { evt = JSON.parse(s); } catch { evt = null; } }
    if (evt && typeof evt === 'object') {
      if (typeof evt.type !== 'string') return s; // JSON but not a stream frame - keep verbatim
      if (evt.type === 'result') {
        const t = String(evt.result || '').trim();
        if (t) return t;
        continue;
      }
      if (evt.type === 'assistant') {
        const blocks = Array.isArray(evt.message?.content) ? evt.message.content : [];
        const t = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
        if (t) return t;
        continue;
      }
      continue; // any other typed frame carries no operator-legible prose - skip
    }
    return s; // plain prose (a crash line, the auth refusal) - the child's own words
  }
  return '';
}

// --output-format json prints ONE envelope object. Its `result` field carries the child's
// own words - which is exactly the operator-legible line we want for `detail` ("Not logged
// in · Please run /login"). It is used for PROSE ONLY: the envelope says nothing about
// which tools were called (PROVEN #3), and `is_error:false` + subtype:'success' are both
// true of a child that did nothing at all.
export function parseEnvelope(stdout) {
  try {
    const env = JSON.parse(String(stdout).trim());
    return env && typeof env === 'object' ? env : null;
  } catch { return null; }
}

function envelopeDetail(stdout) {
  const env = parseEnvelope(stdout);
  if (!env) return null;
  const line = firstLine(String(env.result || ''));
  return line || null;
}

export { AGENT_TIMEOUT_MS, PROBE_TIMEOUT_MS, AGENT_LANE_MS_PER_QUERY, AGENT_LANE_MIN_MS };
