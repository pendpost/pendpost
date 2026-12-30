// agent-permission-api.mjs - the owner's side of lib/agent-permission.mjs: what the Studio shows and
// changes. Every write here needs the Studio token (lib/api.mjs ownerOnly) and has no MCP tool: only
// the owner widens what an agent may do. An agent reads its own permission with agent_permission.
import { errorBody, logLine } from './util.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { boundClientId, withClient } from './context.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { CONFIG_OWNER_ACTION, getConfig, getPosting, putBackPosting, setConfig } from './config.mjs';
import { KINDS, KEPT, ONCE_ACTOR, PERMISSION_ACTOR, permissionOf, readPermissions, rowOf, startPermission, withRow, writePermissions } from './agent-permission.mjs';
import { openRequests, readRequests, writeRequests } from './agent-requests.mjs';
import { listAgentKeys } from './agent-keys.mjs';
import { NO_KEY, currentCaller } from './caller.mjs';
import { MANUAL_LANES } from './lane-readiness.mjs';
import { appendActivity } from './scheduler.mjs';
import { loadPlanStore } from './plans.mjs';

export const LASTS = Object.freeze(['ever', 'night', 'week']);
const untilOf = (lasts, now) => {
  if (lasts === 'ever') return null;
  const d = new Date(now);
  if (lasts === 'night') d.setHours(24, 0, 0, 0); // the computer's own midnight
  else d.setDate(d.getDate() + 7);
  return d.toISOString();
};
const inProject = (id, fn) => withClient(clientRoot(id), fn);
const log = (action, reason = null) => appendActivity({ campaign: null, postId: null, platform: null, action, ok: true, errorCode: null, errorMessage: null, reason, lateMin: null, actor: 'owner' });
const broken = () => errorBody('config_unreadable', 'data/agent-permissions.json cannot be read, so nothing was changed. Until it can, every agent only writes and you approve. Repair or remove the file.');

const allProjects = () => { const ids = (readRegistry()?.clients || []).map((c) => c.id); return ids.length ? ids : [boundClientId()]; };

// posting.autoApprove is the switch "Approve posts" (lib/agent-permission.mjs).
function setApprove(change) {
  const cur = getPosting().autoApprove || {};
  const next = { ...cur, ...change };
  if (JSON.stringify(next) === JSON.stringify(cur)) return { ok: true };
  return setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { autoApprove: change } }, [CONFIG_OWNER_ACTION]: true });
}

const nameOf = (actor, keys) => keys.find((k) => k.actor === actor)?.name || String(actor || '').replace(/^agent:/, '') || 'agent';

// The networks "From now on" would add for these posts: theirs, never one that always waits.
function networksOf(group) {
  const posts = postsOf(group.project);
  const mine = group.calls.flatMap((c) => posts.find((p) => p.campaign === c.campaign && p.id === c.postId)?.platforms || []);
  return [...new Set(mine)].filter((n) => !MANUAL_LANES.has(n));
}

export function permissionStatus(project = boundClientId()) {
  const p = permissionOf(project);
  const posts = postsOf(project);
  const keys = listAgentKeys().keys || [];
  // For the Studio's sentence: the name the owner gave the agent, and the title of the post.
  const titles = new Map();
  const titleOf = (id, c) => {
    if (!c.postId) return null;
    if (!titles.has(id)) titles.set(id, id === project ? posts : postsOf(id));
    const post = titles.get(id).find((x) => x.campaign === c.campaign && x.id === c.postId);
    return post ? String(post.title || post.caption || post.id).split('\n')[0].slice(0, 80) : null;
  };
  const requests = openRequests().map((g) => ({ ...g, networks: g.kind === 'a' ? networksOf(g) : [], name: nameOf(g.agent, keys), calls: g.calls.map((c) => ({ ...c, title: titleOf(g.project, c) })) }));
  return {
    ok: true, project, kinds: p.kinds, networks: p.networks, full: p.full, ended: p.ended, broken: p.broken, cost: p.cost, back: p.back,
    // An existing project is asked once what its agents may do; a new one once per network.
    showIntro: !p.told && !p.ask, askNetworks: p.ask, asked: Object.keys(p.asked), requests,
    // An agent is or was at work here: only then the questions above make sense.
    hasAgent: keys.length > 0 || posts.some((x) => /^agent:/.test(x.createdBy || '')),
    names: Object.fromEntries(keys.map((k) => [k.actor, k.name])),
    // Its approvals that can still be taken back one by one.
    approved: posts.filter((x) => x.approvalAgent && waitsToGo(x)).map((x) => ({ campaign: x.campaign, postId: x.id, agent: x.approvalAgent })),
  };
}

// For an agent: what it may do here, in words it can act on.
export function permissionForAgent() {
  const p = permissionOf();
  const c = currentCaller();
  const keyed = c?.kind !== 'agent' || c.connection !== NO_KEY;
  const may = Object.fromEntries(KINDS.map((k) => [k, k === 'w' || k === 'c' ? p.kinds[k] : keyed && !p.broken && p.kinds[k] && !(k === 'm' && p.cost === 'ask')]));
  return {
    ok: true, project: p.project, hasKey: keyed, fullPermission: keyed && Boolean(p.full) && !p.broken, until: p.full?.until ?? null,
    may: { writePosts: may.w, answerComments: may.c, approvePosts: may.a, answerStrangers: may.t, rulesProjectsPeople: may.p, connectionsData: may.d, spendMoney: may.m },
    approvesOn: may.a ? (p.full ? 'every network' : p.networks) : [],
    note: 'Only the owner changes this, in pendpost, Settings, "What your agents may do". When a tool refuses you, the owner sees the request in pendpost.',
  };
}

// The approvals an agent gave on a permission and that are not out yet.
async function holdApprovals(id, only = null) {
  const { returnApprovals } = await import('./writes.mjs');
  const back = [];
  // One post at a time also takes back what was allowed once.
  for (const by of only ? [PERMISSION_ACTOR, ONCE_ACTOR] : [PERMISSION_ACTOR]) {
    back.push(...await inProject(id, () => returnApprovals({ by, only, actor: 'owner', action: 'agent-approval-return' }))); // eslint-disable-line no-await-in-loop
  }
  return back.map((p) => ({ ...p, project: id }));
}
const postsOf = (id) => { try { return inProject(id, () => loadPlanStore().campaigns.flatMap((c) => (c.posts || []).map((p) => ({ ...p, campaign: c.id })))); } catch { return []; } };
const waitsToGo = (p) => p.approval === 'approved' && p.derivedState !== 'posted';
const standing = (id) => postsOf(id).filter((p) => p.approvalBy === PERMISSION_ACTOR && waitsToGo(p)).length;

// What an agent changed for itself while it was allowed to goes back to how the owner had it.
function restoreSettings(id, only = null) {
  const { file } = readPermissions();
  const before = file ? rowOf(file, id).before || {} : {};
  const keys = Object.keys(before).filter((k) => KEPT[k] && (!only || only.includes(k)));
  if (!keys.length) return;
  inProject(id, () => {
    const done = putBackPosting(Object.fromEntries(keys.map((k) => [k, before[k]])));
    if (!done.ok) logLine('warn', `agent permission: settings of ${id} could not be put back: ${done.message}`);
  });
}

// End full permission in these projects. Those in `clear` go back to "You approve"; the others only
// had the permission for every project, and keep the switches they had of their own. `hold` = its
// approvals wait for the owner again. The permission ends first; the posts follow, one plan at a time.
async function endFull(ids, { file, hold, why, clear, all, over = false }) {
  let next = all ? { ...file, all: null } : file;
  for (const id of clear) {
    const kinds = rowOf(file, id).kinds || {};
    next = withRow(next, id, { full: null, ended: null, kinds: { w: kinds.w !== false, c: kinds.c !== false, a: false, t: false, p: false, d: false, m: false } });
  }
  // The Studio says for a week that the time was over; the owner's own word ends that.
  if (over) for (const id of ids) next = withRow(next, id, { ended: new Date().toISOString() });
  writePermissions(next);
  let posts = 0;
  const returned = [];
  for (const id of ids) {
    restoreSettings(id);
    inProject(id, () => { if (clear.includes(id)) setApprove({ enabled: false }); log(why); });
    if (hold) returned.push(...await holdApprovals(id)); // eslint-disable-line no-await-in-loop
    else posts += standing(id);
  }
  return { posts: posts + returned.length, returned };
}

let line = Promise.resolve(); // one change after the other
const inLine = (fn) => { const run = line.then(fn, fn); line = run.catch(() => {}); return run; };

// { kind, on } one switch; { networks } where agents approve; { full: true, lasts, reach } or
// { full: false }; { cost }, { back }; { posts: 'hold' } after a take-back that let them go;
// { told: true }; { network, allow } the answer to the question per network.
export function setPermission(body = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'this pendpost is read only');
  return inLine(() => change(body));
}
async function change({ kind, on, networks, full, lasts = 'ever', reach = 'one', cost, back, posts, told, network, allow, undo }) {
  const id = boundClientId();
  const { file } = readPermissions();
  if (!file) return broken();
  const now = Date.now();
  const done = (extra = {}) => ({ ...inProject(id, () => permissionStatus(id)), ...extra });
  const store = (next) => { try { writePermissions(next); return null; } catch (err) { return errorBody('engine_failure', `the change could not be stored: ${err.code || 'write failed'}`); } };

  if (full === true) {
    if (!LASTS.includes(lasts) || !['one', 'all'].includes(reach)) return errorBody('invalid_input', 'lasts is ever, night or week; reach is one or all');
    const given = { since: new Date(now).toISOString(), until: untilOf(lasts, now) };
    const err = store(reach === 'all' ? { ...withRow(file, id, { told: true, ended: null }), all: given } : withRow(file, id, { full: given, told: true, ended: null }));
    if (err) return err;
    inProject(id, () => log('agent-full-on', reach));
    return done();
  }
  if (full === false) {
    const ids = file.all ? allProjects() : [id];
    const hold = (file.back || 'wait') === 'wait';
    const clear = ids.filter((x) => x === id || (!file.all && rowOf(file, x).full));
    const { posts: n, returned } = await endFull(ids, { file, hold, why: 'agent-full-off', clear, all: true });
    return done({ posts: n, held: hold, returned });
  }
  if (posts === 'hold') return done({ posts: (await Promise.all(allProjects().map(holdApprovals))).flat().length, held: true });
  if (posts === 'release') return errorBody('invalid_input', 'approve the posts in Approvals');
  if (undo !== undefined) {
    if (typeof undo?.campaign !== 'string' || typeof undo?.postId !== 'string') return errorBody('invalid_input', 'undo needs campaign and postId');
    const back = await holdApprovals(id, { campaign: undo.campaign, postId: undo.postId });
    return back.length ? done({ posts: back.length }) : errorBody('not_found', 'this post is out already, or it waits for you');
  }
  if (cost !== undefined) {
    if (!['inc', 'ask'].includes(cost)) return errorBody('invalid_input', 'cost is inc or ask');
    return store({ ...file, cost }) || done();
  }
  if (back !== undefined) {
    if (!['wait', 'go'].includes(back)) return errorBody('invalid_input', 'back is wait or go');
    return store({ ...file, back }) || done();
  }
  if (told === true) return store(withRow(file, id, { told: true })) || done();
  if (network !== undefined) {
    if (typeof network !== 'string' || !/^[a-z]{1,20}$/.test(network) || typeof allow !== 'boolean') return errorBody('invalid_input', 'network and allow are required');
    if (allow && MANUAL_LANES.has(network)) return errorBody('invalid_input', `${network} always waits for you`);
    if (allow) {
      const list = getPosting().autoApprove?.platforms || [];
      const saved = setApprove({ enabled: true, platforms: [...new Set([...list, network])] });
      if (!saved.ok) return saved;
    }
    const row = rowOf(readPermissions().file || file, id);
    const err = store(withRow(readPermissions().file || file, id, { asked: { ...row.asked, [network]: allow }, ...(allow ? { kinds: { ...row.kinds, a: true } } : {}) }));
    if (!err) log(allow ? 'agent-network-yes' : 'agent-network-no', network);
    return err || done();
  }
  if (networks !== undefined) {
    if (!Array.isArray(networks) || networks.some((n) => typeof n !== 'string')) return errorBody('invalid_input', 'networks must be a list');
    restoreSettings(id, ['autoApprove']); // his list counts, not what an agent made of it
    const saved = setApprove({ platforms: networks.filter((n) => !MANUAL_LANES.has(n)) });
    return saved.ok ? done() : saved;
  }
  if (!KINDS.includes(kind) || typeof on !== 'boolean') return errorBody('invalid_input', `kind is one of ${KINDS.join(', ')} and on is true or false`);
  const p = permissionOf(id);
  if (p.full && on) return done();
  let n = 0;
  let next = file;
  if (p.full && !on) {
    // One kind off ends "Everything" and leaves the other six on, in this project. The posts it
    // approved wait again when approving is what goes.
    if (p.full.reach === 'all') {
      next = { ...next, all: null };
      for (const other of allProjects()) if (other !== id && !rowOf(file, other).full) next = withRow(next, other, { full: file.all });
    }
    next = withRow(next, id, { full: null, kinds: Object.fromEntries(KINDS.map((k) => [k, k !== kind])) });
  } else next = withRow(next, id, { ended: null, kinds: { ...rowOf(file, id).kinds, [kind]: on } });
  if (on && KINDS.every((k) => k === kind || p.kinds[k])) return errorBody('needs_confirm', 'this was the last switch: that is full permission, so give it as such', { full: true });
  const err = store(next);
  if (err) return err;
  // What an agent allowed itself with what ends here goes back first, then the switch itself counts.
  if (!on) {
    if (p.full) restoreSettings(id, ['autoApprove', 'relationshipMemory', 'savedTexts', 'agentTimes']);
    if (kind === 't') restoreSettings(id, ['engage', 'watchlist']);
  }
  if (kind === 'a' || p.full) {
    const saved = setApprove({ enabled: kind === 'a' ? on : true });
    if (!saved.ok) return saved;
  }
  if (!on) {
    if (kind === 'a' && (file.back || 'wait') === 'wait') n = (await holdApprovals(id)).length;
  }
  log(on ? 'agent-kind-on' : 'agent-kind-off', kind);
  return done(!on && kind === 'a' ? { posts: n, held: n > 0 } : {});
}

// The answer to a request: "no", "once" (exactly these calls, one time), "always" (the kind goes on).
export function answerRequest({ id, answer } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'this pendpost is read only');
  return inLine(async () => {
    const group = openRequests().find((g) => g.id === id || g.calls.some((c) => c.id === id));
    if (!group) return errorBody('not_found', 'this request is gone: the agent asked again, or it is older than a week');
    const mine = new Set(group.calls.map((c) => c.id));
    if (!['no', 'once', 'always'].includes(answer)) return errorBody('invalid_input', 'answer is no, once or always');
    if (answer === 'always') {
      if (!group.keyed && group.kind !== 'w' && group.kind !== 'c') return errorBody('invalid_input', 'this agent has no key: connect it with its own key first');
      if (group.fullOnly) return errorBody('needs_confirm', 'this needs full permission', { full: true });
      const turned = await inProject(group.project, () => (group.asksCost ? change({ cost: 'inc' }) : change({ kind: group.kind, on: true })));
      if (!turned.ok) return turned;
      const more = group.kind === 'a' ? networksOf(group) : [];
      if (more.length) {
        const saved = inProject(group.project, () => setApprove({ platforms: [...new Set([...(getPosting().autoApprove?.platforms || []), ...more])] }));
        if (!saved.ok) return saved;
      }
    }
    const at = new Date().toISOString();
    const rows = readRequests();
    // "From now on" lets the refused calls through as well: the owner has just seen and allowed them,
    // also on a network that is not chosen.
    writeRequests(answer === 'no' ? rows.filter((r) => !mine.has(r.id)) : rows.map((r) => (mine.has(r.id) ? { ...r, once: at } : r)));
    inProject(group.project, () => log(`agent-request-${answer}`, `${group.agent}: ${group.calls[0].tool}`));
    return { ...permissionStatus(), answered: answer };
  });
}

// At the start of pendpost and once a minute: a time that is over is tidied up. A fresh installation
// (no post anywhere yet) counts as new.
export async function settlePermissions(now = Date.now()) {
  if (isDevReadonly()) return;
  await inLine(async () => {
    const { file } = readPermissions();
    if (!file) return;
    const over = (f) => Boolean(f) && !(f.until === null || Date.parse(f.until) > now);
    const ids = allProjects();
    const all = over(file.all);
    const clear = file.all && !all ? [] : ids.filter((id) => over(rowOf(file, id).full));
    // A project whose own permission still runs keeps it when the one for every project is over.
    const ended = all ? ids.filter((id) => !rowOf(file, id).full || clear.includes(id)) : clear;
    if (!all && !clear.length) return;
    await endFull(ended, { file, hold: (file.back || 'wait') === 'wait', why: 'agent-full-over', clear, all, over: true });
  });
}
export function startFresh() {
  const { file } = readPermissions();
  if (!file || Object.keys(file.projects).length || isDevReadonly()) return;
  const ids = allProjects();
  if (ids.length !== 1 || ids[0] !== 'default') return;
  try {
    if (inProject('default', () => loadPlanStore({ includePosts: false }).campaigns.length === 0 && !getPosting().autoApprove?.enabled)) startPermission('default');
  } catch { /* an unreadable plan store is not a new project */ }
}
