// lib/posting-times.mjs - the times each network posts at (beta "Fixed posting times") and the time
// that did better so far (beta "Suggest a time"), for the Studio (REST) and agents (MCP).
//
// The times stand in posting.planner.times; lib/slots.mjs finds the free slot with them. Changing
// them never moves a planned post: the answer names the ones that stand at a time that is gone.
import { errorBody } from './util.mjs';
import { agentMay } from './agent-permission.mjs';
import { getConfig, getPosting, setConfig, betaOn, isNetworkTimes, CONFIG_OWNER_ACTION, POSTING_TIMES_MAX } from './config.mjs';
import { DAYS, TIME_OF_DAY_RE, clockOf, openLanes, postLabel, slotBook, slotKey, wallClock } from './slots.mjs';
import { projectBook, slotCampaigns, slotSettings, withSlotLock } from './slot-store.mjs';
import { suggestTime, timeBin } from './best-time.mjs';
import { METERED_READ_LANES } from './insights.mjs';
import { readNumbers, reactionsOf } from './numbers-store.mjs';
import { loadState } from './state.mjs';
import { resolveMode } from './mode.mjs';
import { boundClientId } from './context.mjs';
import { allPostPlatforms } from './drivers/interface.mjs';

const bad = (message) => errorBody('invalid_input', message);
const NETWORK_RE = /^[a-z][a-z0-9-]{0,31}$/;
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const inOrder = (days) => WEEK.filter((d) => days.includes(d));
const slotsOff = () => errorBody('disabled', 'Fixed posting times are switched off in this project. The next free slot goes by the times the posts used. The owner switches them on in the Planner settings.');

// ---------- the suggestion ----------

const ON_TIME_MS = 15 * 60_000;
// What each network's posts brought, for suggestTime. The one place that reads numbers for it.
function measured(network, campaigns, book) {
  const lane = network === 'instagram' || network === 'facebook' ? 'meta' : network;
  const mock = resolveMode(lane) === 'mock';
  const kept = readNumbers({ mock });
  const latest = loadState().insights?.data || {};
  let readAt = kept.read[network] ? kept.read[network] * 1000 : null;
  const posts = [];
  for (const c of campaigns) {
    if (c.internal) continue; // tests, as for the times themselves
    for (const p of c.posts) {
      if (p?.status !== 'posted' || p.radarReplyTo || p.xReplyTo) continue; // a thread is one post
      const now = latest[`${c.id}/${p.id}/${network}`];
      const mark = kept.posts[`${c.id}/${p.id}/${network}`]?.d7;
      const at = Date.parse(now?.fetchedAt || '');
      if (Number.isFinite(at)) readAt = Math.max(readAt || 0, at);
      const out = Date.parse(p.postedAt || '');
      const planned = Date.parse(p.scheduledAt || '');
      const reactions = reactionsOf(now?.metrics);
      const day7 = reactionsOf(mark?.metrics);
      if (!Number.isFinite(out) || (reactions === null && day7 === null)) continue;
      // A post goes out a minute or two after its slot; one that went out late counts where it did.
      const ms = Number.isFinite(planned) && Math.abs(out - planned) <= ON_TIME_MS ? planned : out;
      const w = wallClock(ms, book.zoneOf(c.id));
      posts.push({ ms, minute: w.hh * 60 + w.mm, type: p.type || '', reactions: reactions ?? NaN, day7: day7 ?? NaN });
    }
  }
  return { posts, readAt };
}

export function bestOf(network, { campaigns = slotCampaigns(), book = projectBook(), now = Date.now() } = {}) {
  const posting = getPosting();
  const { posts, readAt } = measured(network, campaigns, book);
  return suggestTime(posts, { network, now, need: posting.planner?.bestPosts || 10, readAt, billed: METERED_READ_LANES.has(network) && !(posting.insights?.meteredAuto || []).includes(network) });
}

const round1 = (x) => Math.round(x * 10) / 10;
// The next free date at the time that did better, for a post on these networks:
//   { at, time, networks, ratio, posts, same? }   same = the next free slot is that time already
//   { silent: true, why }                         why: the reason per network, 'disagree' or 'full'
// null while the feature is off. Offered only: nothing in pendpost takes it unasked.
export function suggestionFor({ book, campaigns, campaign = null, platforms, exclude, slot = null, now = Date.now() }) {
  if (!betaOn('bestTime') || !platforms.length) return null;
  const all = [...new Set(platforms)].map((network) => ({ network, ...bestOf(network, { campaigns, book, now }) }));
  const speak = all.filter((s) => s.minute !== undefined);
  const silent = (why) => ({ silent: true, why });
  if (!speak.length) return silent(Object.fromEntries(all.map((s) => [s.network, s.why])));
  if (new Set(speak.map((s) => timeBin(s.minute))).size > 1) return silent('disagree');
  const [{ minute, ratio, from }] = speak;
  const networks = speak.map((s) => s.network);
  const found = { time: clockOf(minute), networks, ratio: round1(ratio), posts: from };
  if (slot) {
    const w = wallClock(Date.parse(slot), book.zoneOf(campaign));
    if (timeBin(w.hh * 60 + w.mm) === timeBin(minute)) return { at: slot, ...found, time: clockOf(w.hh * 60 + w.mm), same: true };
  }
  const at = book.nextAt({ minute, campaign, platforms, keep: networks, exclude });
  if (!at) return silent('full');
  const w = wallClock(Date.parse(at), book.zoneOf(campaign));
  return { at, ...found, time: clockOf(w.hh * 60 + w.mm) }; // his own time of that half hour, where he has one
}

// ---------- the times ----------

const rowsOut = (rows) => Object.fromEntries([...rows].map(([minute, days]) => [clockOf(minute), WEEK.filter((d) => days.has(DAYS.indexOf(d)))]));

// The times of one network as the project uses them: { network, source, times, perWeek, guess?, best? }.
// guess = where the times would come from without the fixed ones: 'project' (its posts) or 'first'.
function networkView(network, { book, campaigns, now }) {
  const out = { network };
  if (betaOn('slots')) {
    const { rows, source } = book.laneTimes(null, network);
    const times = rowsOut(rows);
    Object.assign(out, { source, times, perWeek: Object.values(times).reduce((n, d) => n + d.length, 0) });
    if (source === 'fixed') out.guess = slotBook(campaigns, { now, ...slotSettings(), fixed: { times: {} } }).laneTimes(null, network).source;
  }
  if (betaOn('bestTime')) {
    const b = bestOf(network, { campaigns, book, now });
    out.best = {
      ...(b.minute === undefined ? { silent: true, why: b.why, ...(b.since ? { since: b.since } : {}) } : { time: clockOf(b.minute), ratio: round1(b.ratio), posts: b.from }),
      measured: b.posts,
      need: b.need,
      byTime: Object.fromEntries(Object.entries(b.by).sort((x, y) => x[0] - y[0]).map(([bin, v]) => [clockOf(Number(bin)), { time: clockOf(v.minute), posts: v.posts, ...(v.posts >= b.need ? { ratio: round1(v.ratio) } : {}) }])),
    };
  }
  return out;
}

// GET /api/slots/times and the tool posting_times. `networks` = ask for these too, also when no post
// uses them yet.
export function postingTimes({ networks = null } = {}) {
  const on = { slots: betaOn('slots'), bestTime: betaOn('bestTime') };
  if (!on.slots && !on.bestTime) return slotsOff();
  if (networks !== null && !(Array.isArray(networks) && networks.length <= 40 && networks.every((n) => typeof n === 'string' && NETWORK_RE.test(n)))) return bad('networks must be a list of networks');
  const planner = getPosting().planner || {};
  const campaigns = slotCampaigns();
  const book = projectBook();
  const now = Date.now();
  const used = campaigns.filter((c) => c.active && !c.internal).flatMap((c) => c.posts.filter((p) => p && !p.radarReplyTo).flatMap((p) => p.platforms || []));
  const all = [...new Set([...(networks || []), ...(on.slots ? Object.keys(planner.times || {}) : []), ...used])];
  return {
    ok: true,
    project: boundClientId(),
    on,
    timeZone: book.zoneOf(null),
    firstTime: planner.firstTime,
    agentMayChange: on.slots && planner.agentTimes === true,
    campaignsMayKeepTheirs: planner.campaignTimes === true,
    networks: all.map((n) => networkView(n, { book, campaigns, now })),
  };
}

const sameTimes = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// One change on what stands there now, so that two windows both keep theirs. Returns the stored form
// of the network, or null for "goes by its posts".
function applied(change, now) {
  const current = rowsOut(now.rows);
  if (change.guessIf && now.source === 'fixed' && sameTimes(change.guessIf, current)) return null;
  if ('rows' in change) return change.rows && Object.fromEntries(Object.entries(change.rows).map(([time, days]) => [time, inOrder(days)]));
  const next = { ...current };
  for (const [time, { add = [], remove = [] }] of Object.entries(change.days || {})) {
    const days = [...(current[time] || []).filter((d) => !remove.includes(d)), ...add];
    if (days.length) next[time] = inOrder(days);
    else delete next[time];
  }
  for (const [time, days] of Object.entries(change.set || {})) {
    if (days.length) next[time] = inOrder(days);
    else delete next[time];
  }
  return next;
}

// What leads from one week back to the other, day by day: whatever somebody changes in between stays.
function wayBack(from, to) {
  const days = {};
  for (const time of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const add = (to[time] || []).filter((d) => !from[time]?.includes(d));
    const remove = (from[time] || []).filter((d) => !to[time]?.includes(d));
    if (add.length || remove.length) days[time] = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  }
  return days;
}

const isDays = (days) => Array.isArray(days) && new Set(days).size === days.length && days.every((d) => DAYS.includes(d));
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function checked(change, known) {
  if (!change || typeof change !== 'object') return 'each change must be { network, set } or { network, rows }';
  if (typeof change.network !== 'string' || !known.includes(change.network)) return `network must be one of ${known.join(', ')}`;
  const { set, rows, days: patch } = change;
  if (['set', 'rows', 'days'].filter((k) => k in change).length !== 1) return 'send one of set (only these times change), days (only these days change) or rows (all times of the network, null = go by its posts again)';
  if ('rows' in change) return rows === null || isNetworkTimes(rows) ? null : `rows must be { "HH:MM": ["mon", ...] } with at most ${POSTING_TIMES_MAX} times, or null`;
  if (change.guessIf !== undefined && !isNetworkTimes(change.guessIf)) return 'guessIf comes from undo, send it as it was';
  if ('days' in change) {
    if (!isPlain(patch)) return 'days must be { "HH:MM": { add: ["mon"], remove: ["tue"] } }';
    for (const [time, d] of Object.entries(patch)) {
      if (!TIME_OF_DAY_RE.test(time)) return `"${time}" is not a time, for example 14:45`;
      if (!isPlain(d) || Object.keys(d).some((k) => k !== 'add' && k !== 'remove') || !isDays(d.add ?? []) || !isDays(d.remove ?? [])) return `days of ${time} must be { add: ["mon"], remove: ["tue"] }`;
    }
    return null;
  }
  if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) return 'set must be { "HH:MM": ["mon", ...] }, [] takes the time away';
  for (const [time, days] of Object.entries(set)) {
    if (!TIME_OF_DAY_RE.test(time)) return `"${time}" is not a time, for example 14:45`;
    if (!isDays(days)) return `the days of ${time} must be a list of mon, tue, wed, thu, fri, sat, sun`;
  }
  return null;
}

// The planned posts that stand at a time this change took away. A post by hand at an odd time is none
// of them, nor one that stands at a time another of its networks still has.
function postsLeft(campaigns, before, after, now) {
  const stands = (book, c, lane, w) => { const t = book.laneTimes(c, lane); return t.source !== 'first' && Boolean(t.rows.get(w.hh * 60 + w.mm)?.has(w.wd)); };
  const out = [];
  for (const c of campaigns) {
    for (const p of c.posts) {
      const lanes = openLanes(p);
      const ms = Date.parse(p?.scheduledAt || '');
      if (!lanes.length || !(ms > now)) continue;
      const w = wallClock(ms, after.zoneOf(c.id));
      if (lanes.some((l) => stands(before, c.id, l, w)) && !lanes.some((l) => stands(after, c.id, l, w))) out.push({ campaign: c.id, postId: p.id, title: postLabel(p), scheduledAt: p.scheduledAt, approved: p.approval === 'approved', networks: lanes, time: clockOf(w.hh * 60 + w.mm), day: DAYS[w.wd] });
    }
  }
  return out.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || slotKey(a.campaign, a.postId).localeCompare(slotKey(b.campaign, b.postId)));
}

// POST /api/slots/times and the tool posting_times_set. Stored at once. The answer has the new times,
// `left` (planned posts at a time that is gone, none of them moved) and `undo`, to be sent as changes.
export async function setPostingTimes({ network, set, rows, days, changes = null, actor, [CONFIG_OWNER_ACTION]: owner } = {}) {
  if (!betaOn('slots')) return slotsOff();
  if (typeof actor !== 'string' || !actor.trim()) return bad('actor is required (who is doing this - e.g. "owner", "agent:claude")');
  if (owner !== true && getPosting().planner?.agentTimes !== true && !agentMay('p', { about: 'planner.times' })) {
    return errorBody('owner_only', 'The owner has not allowed agents to change the posting times. Tell the owner what you would change; they set it in the Planner settings, or allow it there.');
  }
  const list = changes ?? [{ network, ...(set !== undefined ? { set } : {}), ...(rows !== undefined ? { rows } : {}), ...(days !== undefined ? { days } : {}) }];
  if (!Array.isArray(list) || !list.length || list.length > 40) return bad('changes must be a list of changes');
  const known = [...new Set([...allPostPlatforms(), ...slotCampaigns().flatMap((c) => c.posts.flatMap((p) => p?.platforms || [])), ...Object.keys(getPosting().planner?.times || {})])];
  for (const c of list) { const err = checked(c, known); if (err) return bad(err); }
  return withSlotLock(() => {
    const now = Date.now();
    const campaigns = slotCampaigns();
    const stored = getPosting().planner?.times || {};
    const next = { ...stored };
    const bookOf = (times) => slotBook(campaigns, { now, ...slotSettings(), fixed: { ...slotSettings().fixed, times } });
    const undo = [];
    for (const change of list) {
      const lane = change.network;
      const was = bookOf(next).laneTimes(null, lane);
      const before = rowsOut(was.rows);
      const to = applied(change, was);
      // Nothing new. (An empty `days` keeps the times that are read from the posts as fixed ones.)
      if (to === null ? was.source !== 'fixed' : !('rows' in change) && sameTimes(to, before) && (was.source === 'fixed' || Object.keys(change.set || change.days).length)) continue;
      if (to === null) {
        delete next[lane];
        undo.unshift({ network: lane, days: wayBack(rowsOut(bookOf(next).laneTimes(null, lane).rows), before) });
        continue;
      }
      if (Object.keys(to).length > POSTING_TIMES_MAX) return bad(`a network can have at most ${POSTING_TIMES_MAX} posting times`);
      next[lane] = to;
      undo.unshift({ network: lane, days: wayBack(to, before), ...(was.source === 'fixed' ? {} : { guessIf: to }) });
    }
    const after = bookOf(next);
    if (undo.length) {
      const saved = setConfig({ ifRev: getConfig().rev, actor, set: { posting: { planner: { times: next } } }, [CONFIG_OWNER_ACTION]: true });
      if (!saved.ok) return saved;
    }
    return {
      ok: true,
      project: boundClientId(),
      changed: undo.length > 0,
      networks: [...new Set(list.map((c) => c.network))].map((n) => networkView(n, { book: after, campaigns, now })),
      left: undo.length ? postsLeft(campaigns, bookOf(stored), after, now) : [],
      undo: { changes: undo },
    };
  }).catch((err) => errorBody('engine_failure', err.message));
}
