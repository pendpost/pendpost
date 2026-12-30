// agent-permission.mjs - what the owner's agents may do (docs/planning/briefs/s3-agent-build.md).
//
// Seven kinds of action, each on or off per project, and "Everything" (full permission) on top. Every
// check that used to ask "is it the owner?" asks ownerMay(kind, actor) instead.
//
//   data/agent-permissions.json   (0600, belongs to this installation)
//   { v: 1, cost: 'inc'|'ask', back: 'wait'|'go',
//     all: { since, until } | null,                         full permission in every project
//     projects: { <id>: { kinds: { w, c, t, p, d, m }, full: { since, until } | null,
//                         ask: true (a new project: ask once per network), asked: { linkedin: true },
//                         told: true (the owner has seen what is new), before: { <setting>: value } } } }
//
// "a" (approve) is not stored here: it IS posting.autoApprove, so an existing project keeps what it has.
// The file is in no config_get, no backup and no project copy: a permission does not travel. Changing it
// needs the Studio token, and there is no tool for it: only the owner widens what an agent may do.
// Only a connection with a key (lib/caller.mjs) gets more than today; a kind that is off is off for all.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, atomicWriteJson } from './util.mjs';
import { boundClientId, withClient } from './context.mjs';
import { clientRoot } from './multi-client.mjs';
import { currentCaller, NO_KEY } from './caller.mjs';
import { getPosting } from './config.mjs';
import { inAutoApproveScope } from './auto-approve.mjs';

export const KINDS = Object.freeze(['w', 'c', 'a', 't', 'p', 'd', 'm']);
const START = Object.freeze({ w: true, c: true, t: false, p: false, d: false, m: false }); // "You approve", as always
const VERSION = 1;
const FILE = () => path.join(DATA_ROOT, 'agent-permissions.json');

export const rowOf = (file, id) => (Object.hasOwn(file.projects, id) ? file.projects[id] : {});
export const withRow = (file, id, change) => ({ ...file, projects: { ...file.projects, [id]: { ...rowOf(file, id), ...change } } });

// A new project starts within limits, with no network: the Studio asks once per network.
export function startPermission(id) {
  const { file } = readPermissions();
  if (!file) return;
  try { writePermissions(withRow(file, id, { ask: true, told: true })); } catch { /* it starts at "You approve" then */ }
}

// Who an approval that rests on a permission stands for: the owner's word given beforehand, like
// policy:auto-approve. Which agent gave it stands beside it, in approvalAgent.
export const PERMISSION_ACTOR = 'policy:agent-permission';
export const ONCE_ACTOR = 'policy:allowed-once';

// { file } or { file: null, broken: true }: a file that exists and cannot be used gives nobody more.
export function readPermissions() {
  let raw;
  try { raw = fs.readFileSync(FILE(), 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? { file: { v: VERSION, projects: {} } } : { file: null, broken: true };
  }
  try {
    const f = JSON.parse(raw);
    if (f && typeof f === 'object' && !Array.isArray(f) && !(f.v > VERSION) && f.projects && typeof f.projects === 'object' && !Array.isArray(f.projects)) return { file: f };
  } catch { /* half written or edited by hand */ }
  return { file: null, broken: true };
}

export function writePermissions(file) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  atomicWriteJson(FILE(), { ...file, v: VERSION });
  try { fs.chmodSync(FILE(), 0o600); } catch { /* a volume without modes */ }
}

// "until" is a time or null (until the owner takes it back). Anything unreadable counts as over.
const running = (full, now) => Boolean(full && typeof full === 'object' && (full.until === null || Date.parse(full.until) > now));

export function permissionOf(project = boundClientId(), now = Date.now()) {
  const { file, broken } = readPermissions();
  const row = (file && Object.hasOwn(file.projects, project) && file.projects[project]) || {};
  const full = running(file?.all, now) ? { ...file.all, reach: 'all' } : running(row.full, now) ? { ...row.full, reach: 'one' } : null;
  // The time is over and pendpost has not tidied up yet (settle): nothing is left of it.
  const over = !full && Boolean(row.full);
  let auto = {};
  try { auto = (project === boundClientId() ? getPosting() : withClient(clientRoot(project), () => getPosting())).autoApprove || {}; } catch { /* unknown project */ }
  const kinds = { ...START };
  for (const k of Object.keys(START)) if (typeof row.kinds?.[k] === 'boolean') kinds[k] = row.kinds[k];
  if (over) Object.assign(kinds, { t: false, p: false, d: false, m: false });
  // A new project starts within limits, but with no network yet, so nothing is approved by this.
  kinds.a = (auto.enabled === true || (row.ask === true && row.kinds?.a !== false)) && !over;
  if (full) for (const k of KINDS) kinds[k] = true;
  const ended = over || (!full && Date.parse(row.ended) > now - 7 * 86_400_000);
  return {
    project, kinds, full, ended, broken: broken === true, networks: Array.isArray(auto.platforms) ? auto.platforms : [],
    cost: file?.cost === 'ask' ? 'ask' : 'inc', back: file?.back === 'go' ? 'go' : 'wait',
    ask: row.ask === true, asked: row.asked || {}, told: row.told === true, known: Boolean(file && Object.hasOwn(file.projects, project)),
  };
}

// --- may the current call do this? ----------------------------------------------------------------
// Pure decision: `post` (raw) and `campaign` narrow "a" to the networks the owner chose.
export function allows(perm, kind, { keyed, post = null, campaign = null, fullOnly = false } = {}) {
  if (kind === 'w' || kind === 'c') return perm.kinds[kind] !== false;
  if (!keyed || perm.broken) return false;
  if (kind === 'm' && perm.cost === 'ask') return false;
  if (perm.full) return true;
  if (fullOnly || perm.kinds[kind] !== true) return false;
  if (kind !== 'a' || !post) return true;
  // Somebody else's thread belongs to "Answer strangers". Reddit needs full permission.
  if (post.radarReplyTo) return perm.kinds.t === true;
  return inAutoApproveScope(post, getPosting().autoApprove, campaign).match;
}

// The same answer without asking the owner for anything (plan_get's agentCan).
export function agentCould(kind, opts = {}) {
  const c = currentCaller();
  return c?.kind === 'agent' && allows(permissionOf(), kind, { ...opts, keyed: c.connection !== NO_KEY });
}

// null = the caller is not an agent, so the plain rule ("is the actor the owner?") decides.
export function agentMay(kind, opts = {}) {
  const c = currentCaller();
  if (!c || c.kind !== 'agent') return null;
  if (c.once === kind) return 'once';
  const yes = allows(permissionOf(opts.project || undefined), kind, { ...opts, keyed: c.connection !== NO_KEY });
  if (yes) return 'permission';
  c.wants = { kind, project: opts.project || boundClientId(), fullOnly: opts.fullOnly === true, about: opts.about || null };
  return false;
}

// The one question every owner check asks. `actor` "owner" is only ever the owner behind the door.
export const ownerMay = (kind, actor, opts) => {
  const agent = agentMay(kind, opts);
  return agent === null ? String(actor || '').trim() === 'owner' : Boolean(agent);
};

// Full permission of the calling agent, asked without leaving a request behind.
export function agentHasAll() {
  const c = currentCaller();
  if (!c || c.kind !== 'agent' || c.connection === NO_KEY) return false;
  const perm = permissionOf();
  return Boolean(perm.full) && !perm.broken;
}

// --- the settings -----------------------------------------------------------------------------------
// Which kind a setting belongs to. `fullOnly`: it gives agents more, so one switched-on kind is not
// enough to change it (only the owner widens); `keep`: its value from before the agent's change is
// kept and comes back when the permission ends (restoreBefore).
const TOP = {
  autoApprove: ['a', 'full'], approvalExpiryHours: ['a'], slotSlipMinutes: ['a'], lateApproval: ['a'], igNameRefused: ['a'], overdueGraceSeconds: ['a'],
  demoLiveGuard: ['p'], carouselViaCloud: ['p'], relationshipMemory: ['p', 'full'], savedTexts: ['p', 'full'], notify: ['p'], digest: ['p'],
  insights: ['m'], agent: ['m'],
};
const RADAR = { agent: 'm', x: 'm', xEnterprise: 't', drafting: 't', engage: 't', watchlist: 't', feedAllowPrivate: 't' };
export const KEPT = Object.freeze({
  autoApprove: (p) => p.autoApprove, relationshipMemory: (p) => p.relationshipMemory, savedTexts: (p) => p.savedTexts,
  engage: (p) => p.radar?.engage, watchlist: (p) => p.radar?.watchlist, agentTimes: (p) => p.planner?.agentTimes ?? false,
});
export const mayTop = (key, actor) => ownerMay((TOP[key] || ['p'])[0], actor, { fullOnly: TOP[key]?.[1] === 'full', about: key });
export const mayRadar = (key, actor) => ownerMay(RADAR[key] || 'p', actor, { about: `radar.${key}` });

// Called with the settings before and after a write. The agent's first change keeps the old value, the
// owner's own change ends that: what he set himself is never taken back.
export function noteSettings(before, after) {
  const agent = currentCaller()?.kind === 'agent';
  const { file } = readPermissions();
  const project = boundClientId();
  if (!file) return;
  const row = rowOf(file, project);
  if (!agent && !row.before) return;
  const kept = { ...row.before };
  let changed = false;
  for (const [key, of] of Object.entries(KEPT)) {
    const was = of(before) ?? null;
    if (JSON.stringify(was) === JSON.stringify(of(after) ?? null)) continue;
    if (agent && !Object.hasOwn(kept, key)) { kept[key] = was; changed = true; }
    if (!agent && Object.hasOwn(kept, key)) { delete kept[key]; changed = true; }
  }
  if (changed) writePermissions(withRow(file, project, { before: kept }));
}
