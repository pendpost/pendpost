// lib/slot-store.mjs - feeds the pure slot rules (lib/slots.mjs) with the bound project's plans,
// clock and settings, and serialises every write that picks a slot on its own.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot, boundClientId } from './context.mjs';
import { readRegistry } from './multi-client.mjs';
import { loadManifest } from './plans.mjs';
import { getPosting, betaOn, isNetworkTimes } from './config.mjs';
import { withPlanLock } from './planWrite.mjs';
import { loadState, saveState } from './state.mjs';
import { slotBook, keptKey, slotKey } from './slots.mjs';

// The project's clock: client registry, then posting.defaultTimezone, then UTC (the resolver the
// scheduler gates use).
export function projectZone() {
  try {
    const id = boundClientId();
    const entry = (readRegistry()?.clients || []).find((c) => c && c.id === id);
    const tz = entry && typeof entry.timezone === 'string' ? entry.timezone.trim() : '';
    if (tz) return tz;
  } catch { /* registry unreadable -> posting fallback */ }
  const posting = getPosting();
  return (posting && typeof posting.defaultTimezone === 'string' && posting.defaultTimezone) || 'UTC';
}

// A network whose times were broken by hand in the file goes by its posts.
const sound = (times) => Object.fromEntries(Object.entries(times || {}).filter(([, t]) => isNetworkTimes(t)));
export function slotSettings() {
  const planner = getPosting().planner || {};
  return { projectZone: projectZone(), firstTime: planner.firstTime, postingTimes: planner.postingTimes, fixed: betaOn('slots') ? { times: sound(planner.times), campaignTimes: planner.campaignTimes === true } : null };
}

// Every campaign of the project with its RAW posts. `fresh` = { [campaignId]: plan }: a plan the
// caller holds under its lock and may have changed already. An unreadable plan holds no slot; the
// planner shows that error in its own place.
export function slotCampaigns(fresh = {}) {
  return loadManifest().plans.map((entry) => {
    let plan = fresh[entry.id] || null;
    if (!plan) {
      try { plan = JSON.parse(fs.readFileSync(path.resolve(activeRoot(), entry.path), 'utf8')); } catch { /* holds nothing */ }
    }
    return {
      id: entry.id,
      active: entry.active !== false,
      internal: entry.internal === true,
      timezone: plan?.timezone || 'UTC',
      posts: Array.isArray(plan?.posts) ? plan.posts : [],
    };
  });
}

export function projectBook({ fresh = {}, now = Date.now() } = {}) {
  return slotBook(slotCampaigns(fresh), { now, ...slotSettings() });
}

// One slot pick at a time per project, held until its post is written, so two of them can never
// name the same free slot. In this process by a queue, across processes by the plan lock protocol
// on a path of its own. Always taken BEFORE a plan or manifest lock, never inside one.
const queues = new Map();
export function withSlotLock(fn) {
  const root = activeRoot();
  const run = (queues.get(root) || Promise.resolve()).then(() => {
    fs.mkdirSync(path.join(root, 'data', 'plans'), { recursive: true });
    return withPlanLock(path.join(root, 'data', 'plans', 'slots'), fn);
  });
  const settled = run.catch(() => {});
  queues.set(root, settled);
  settled.then(() => { if (queues.get(root) === settled) queues.delete(root); });
  return run;
}

// ---------- "Keep both" ----------

export const clashWarningOn = () => getPosting().planner?.warnClash !== false;
export const clashKept = () => loadState().clashKept || {};

// Remember that these two posts may share this minute. Not a post field: it is about a pair, and
// neither post's approval has anything to do with it.
export function keepClash(a, b, ms, now = Date.now()) {
  const st = loadState();
  const kept = {};
  for (const [k, v] of Object.entries(st.clashKept || {})) if (Number(k.slice(k.lastIndexOf('@') + 1)) * 60_000 > now) kept[k] = v;
  kept[keptKey(a, b, ms)] = new Date(now).toISOString();
  st.clashKept = kept;
  saveState();
}

// A post that got a new time forgets its pairs, also when it comes back to the old one.
export function dropKept(keys) {
  const st = loadState();
  if (!st.clashKept) return;
  const gone = new Set(keys);
  let changed = false;
  for (const k of Object.keys(st.clashKept)) {
    if (k.slice(0, k.lastIndexOf('@')).split('|').some((x) => gone.has(x))) { delete st.clashKept[k]; changed = true; }
  }
  if (changed) saveState();
}

// What a write that set a time tells its caller: the posts that share the minute, and the next
// free slot after it. {} when nothing clashes or the project does not want the warning.
// The write is done when this runs, so it never throws.
export function clashReport(campaign, posts) {
  try { return report(campaign, posts); } catch { return {}; }
}
function report(campaign, posts) {
  if (!clashWarningOn()) return {};
  const book = projectBook();
  const kept = clashKept();
  const list = [];
  for (const post of posts) {
    const key = slotKey(campaign, post.id);
    const clash = book.clashesOf(key, kept);
    if (!clash.length) continue;
    const next = book.next({ campaign, platforms: post.platforms || [], exclude: new Set(book.threadOf(key)), after: Date.parse(post.scheduledAt) });
    list.push({ postId: post.id, clash, nextFree: next?.at || null });
  }
  return list.length ? { clashes: list } : {};
}
