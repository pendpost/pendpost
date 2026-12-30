// numbers.mjs - how a period went (docs/ux/numbers-frame.md, engine rules 2 to 4). The one source for
// the Insights page, the table file and an agent: they cannot tell different stories.
//
// Two questions, never mixed:
//   published   how the posts of a period did, each after its first 3 or 7 days (setting). Typical is
//               the middle post. Percent only with 3 counted posts on both sides.
//   came in     what all posts brought during the period, old ones too, from the daily readings.
// Networks count a view differently, so nothing is ever summed over networks.
//
// A number that is missing says why, and is never a 0:
//   young        not old enough to count yet; `from` says when it will
//   not_read     the network was not read when it would have counted
//   not_given    the network does not give this number
//   off          X, while reading it is switched off
//   before_build older than the day pendpost began to keep these numbers
//   no_data      the network was asked and has no number for this post
//   changed      the network counts this differently since; the old number is not comparable
//   first        published after the last reading
//   campaign_off the campaign was no longer active when it would have counted, so it was not read
//   gone         deleted at the network before it counted
// Reads only what is stored: no network, no engine, no write.
import { boundClientId, withClient } from './context.mjs';
import { activeClientId, activeProjectIds, clientRoot, readRegistry } from './multi-client.mjs';
import { getPosting } from './config.mjs';
import { errorBody } from './util.mjs';
import { loadPlanStore } from './plans.mjs';
import { loadState } from './state.mjs';
import { resolveMode } from './mode.mjs';
import { projectZone } from './slot-store.mjs';
import { wallClock, zonedInstant } from './slots.mjs';
import { NUMBERS_PERIODS as PERIODS } from './view-settings.mjs';
import { linkOf } from './export.mjs';
import { restoredHeld, rootProject } from './restored.mjs';
import { staleLanes } from './insights.mjs';
import { MARKS, POST_IDS, hasGains, oldZero, postIdOf, reactionKind, reactionsOf, readNumbers, viewKey, viewsOf } from './numbers-store.mjs';

const DAY_MS = 24 * 3600e3;
const MIN = 3; // counted posts on each side before a percentage says anything
const SAME = 5; // percent; less than this is "about the same"
const SMALL = 0.05; // of the whole; less than this may be missing before a period counts as partly known
const LONG = 36 * 3600; // s; a gain over more than this belongs to no single day
export { PERIODS };

// What each network gives per post.
const NETWORKS = {
  instagram: { lane: 'meta', views: 1, reactions: 1 },
  facebook: { lane: 'meta', views: 1, reactions: 1 },
  linkedin: { lane: 'linkedin', views: 1, reactions: 1 },
  youtube: { lane: 'youtube', views: 1, reactions: 1 },
  x: { lane: 'x', views: 1, reactions: 1, days: 14 },
  reddit: { lane: 'reddit', reactions: 1, days: 14 },
  mastodon: { lane: 'mastodon', reactions: 1, days: 14 },
  nostr: { lane: 'nostr', reactions: 1 },
  pinterest: { lane: 'pinterest', views: 1, reactions: 1, last30: true },
  gbp: { lane: 'gbp', views: 1, last30: true },
  ghost: { lane: 'ghost', views: 1 },
};
export const isMeasured = (platform) => Object.hasOwn(NETWORKS, platform);
const METRICS = ['views', 'reactions'];
// The number a network is told by where only one stands: views where it gives them.
export const mainMetric = (platform) => (NETWORKS[platform]?.views ? 'views' : 'reactions');

// The parts of the reactions, and the clicks, under one name each.
const PARTS = {
  likes: ['likes', 'favourites', 'reactions', 'post_reactions_by_type_total', 'score'], comments: ['comments', 'replies', 'num_comments'],
  shares: ['shares', 'reblogs'], saved: ['saved', 'SAVE', 'bookmarks'], clicks: ['clicks', 'post_clicks', 'ctaClicks', 'OUTBOUND_CLICK'],
};
const partsOf = (m) => Object.fromEntries(Object.entries(PARTS).map(([k, keys]) => [k, keys.map((x) => m?.[x]).find((v) => typeof v === 'number') ?? null]));

// ---------- days ----------
const pad = (n) => String(n).padStart(2, '0');
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const utc = (day) => { const [, y, m, d] = DAY_RE.exec(day); return Date.UTC(+y, m - 1, +d); };
const fromUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day, n) => fromUtc(utc(day) + n * DAY_MS);
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY_MS);
export function isDay(s) { return typeof s === 'string' && DAY_RE.test(s) && fromUtc(utc(s)) === s; }
const dayCache = new Map();
// The day of an instant in a zone. The formatter is slow, and thousands of posts share few hours.
export function dayOf(ms, zone) {
  const k = `${zone}|${Math.floor(ms / 900e3)}`;
  let d = dayCache.get(k);
  if (!d) { const w = wallClock(ms, zone); d = `${w.y}-${pad(w.m)}-${pad(w.d)}`; if (dayCache.size > 50000) dayCache.clear(); dayCache.set(k, d); }
  return d;
}
const dayStart = (day, zone) => { const [, y, m, d] = DAY_RE.exec(day); return zonedInstant({ y: +y, m: +m, d: +d, hh: 0, mm: 0 }, zone); };

// A named period in full dates, and the one before it: the same number of days, for a month the month
// before, for a year the year before, both cut at the same day.
export function periodOf(name, today) {
  const y = +today.slice(0, 4); const m = +today.slice(5, 7); const d = +today.slice(8);
  const first = (yy, mm) => fromUtc(Date.UTC(yy, mm - 1, 1)); const lastOf = (yy, mm) => fromUtc(Date.UTC(yy, mm, 0));
  const upTo = (yy, mm) => { const l = lastOf(yy, mm); return +l.slice(8) < d ? l : `${l.slice(0, 8)}${pad(d)}`; };
  if (name === 'this_month') return { from: first(y, m), to: today, before: { from: first(y, m - 1), to: upTo(y, m - 1) } };
  if (name === 'last_month') return { from: first(y, m - 1), to: lastOf(y, m - 1), before: { from: first(y, m - 2), to: lastOf(y, m - 2) } };
  if (name === 'this_year') return { from: first(y, 1), to: today, before: { from: first(y - 1, 1), to: upTo(y - 1, m) } };
  const cal = CALENDAR_RE.exec(name);
  if (cal) {
    // A month ("2026-11") or a quarter ("2026-Q4") beside the one before it. While it runs, both are cut alike.
    const n = cal[3] ? 3 : 1; const yy = +cal[1]; const mm = cal[3] ? cal[3] * 3 - 2 : +cal[2];
    const from = first(yy, mm); const end = lastOf(yy, mm + n - 1); const bFrom = first(yy, mm - n); const bEnd = addDays(from, -1);
    if (from > today) return null;
    if (end < today || (end === today && n === 3)) return { from, to: end, before: { from: bFrom, to: bEnd } };
    if (n === 1) return periodOf('this_month', today);
    const cut = addDays(bFrom, daysBetween(from, today));
    return { from, to: today, before: { from: bFrom, to: cut < bEnd ? cut : bEnd } };
  }
  return PERIODS.includes(name) ? spanOf(addDays(today, 1 - Number(name)), today) : null;
}
const CALENDAR_RE = /^(\d{4})-(?:(0[1-9]|1[0-2])|Q([1-4]))$/;
export const isCalendar = (name) => typeof name === 'string' && CALENDAR_RE.test(name);
// The month or quarter these days are, "2026-11" or "2026-Q4", also while it runs; else null.
export function calendarOf(from, to, today) {
  const y = from.slice(0, 4); const m = +from.slice(5, 7);
  return [`${y}-${pad(m)}`, `${y}-Q${Math.ceil(m / 3)}`].find((name) => { const p = periodOf(name, today); return p && p.from === from && p.to === to; }) || null;
}
// Two days somebody chose. A whole month or quarter is compared with the one before it.
function chosen(from, to, today) { const name = calendarOf(from, to, today); return name ? periodOf(name, today) : spanOf(from, to); }
function spanOf(from, to) { const n = daysBetween(from, to) + 1; return { from, to, before: { from: addDays(from, -n), to: addDays(from, -1) } }; }

const median = (l) => { const s = [...l].sort((a, b) => a - b); const h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const compare = (now, before) => { const p = Math.round((now / before - 1) * 100); return { percent: p, state: Math.abs(p) < SAME ? 'same' : p > 0 ? 'up' : 'down' }; };
const between = (d, a, b) => d >= a && d <= b;

// ---------- one project, as stored ----------
// What was kept under this key, if it is this post: the same time, or the same id at the network after
// its time was corrected. Then it counts from when it was first out.
const ownKept = (kept, t, id) => (kept && (kept.p === Math.floor(t / 1000) || (id && kept.n === id)) ? kept : null);
const bornAt = (post) => (post.kept?.p ? Math.min(post.t, post.kept.p * 1000) : post.t);
// Must run inside withClient. `now` is injected by tests.
function collect(project, now) {
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) throw Object.assign(new Error(manifestError), { code: 'manifest_error' });
  const insights = loadState().insights || {};
  const posting = getPosting().insights || {};
  const xOn = Array.isArray(posting.meteredAuto) && posting.meteredAuto.includes('x');
  const stores = { live: readNumbers(), mock: readNumbers({ mock: true }) };
  const mock = Object.fromEntries(Object.entries(NETWORKS).map(([p, n]) => [p, resolveMode(n.lane) === 'mock']));
  const store = (p) => stores[mock[p] ? 'mock' : 'live'];
  const zone = projectZone();
  const posts = [];
  for (const c of campaigns) for (const p of c.posts || []) {
    // An answer in somebody else's thread is no post of the project.
    if (p.radarReplyTo) continue;
    const t = Date.parse(p.postedAt || '');
    if (!Number.isFinite(t) || t > now) continue;
    for (const platform of Object.keys(NETWORKS)) {
      const key = `${c.id}/${p.id}/${platform}`;
      const entry = insights.data?.[key] || null;
      if (!entry && !POST_IDS[platform].some((k) => p.ids?.[k])) continue;
      posts.push({ project, campaign: c.id, campaignName: c.name || c.id, active: c.active !== false, id: p.id, platform, key, type: p.type || null, title: p.title || (p.caption || '').split('\n').find((l) => l.trim()) || '', t, day: dayOf(t, zone), zone, entry, kept: ownKept(store(platform).posts[key], t, postIdOf(platform, p.ids)), link: linkOf({ ...p, ...p.ids }, platform) || null });
    }
  }
  const stale = Object.fromEntries(staleLanes(insights, now).map((s) => [s.lane, s]));
  return { project, zone, now, xOn, after: posting.countAfterDays === 3 ? 3 : 7, posts, store, stale, lastFetch: insights.lastFetch || null, today: dayOf(now, zone) };
}

// ---------- one post, one number ----------
const get = { views: viewsOf, reactions: reactionsOf };
const readAt = (post, ctx) => Math.max(ctx.store(post.platform).read[post.platform] || 0, (Date.parse(post.entry?.fetchedAt || '') || 0) / 1000) * 1000;
const xOff = (post, ctx) => post.platform === 'x' && !ctx.xOn && !post.entry && !post.kept;

// The number after `days` days: { v, key } or { why, from? }.
function counted(post, metric, ctx) {
  if (!NETWORKS[post.platform][metric]) return { why: 'not_given' };
  if (xOff(post, ctx)) return { why: 'off' };
  const mark = post.kept?.[`d${ctx.after}`];
  if (mark) { const v = get[metric](mark.metrics); return v === null ? { why: 'not_given' } : { v, key: metric === 'views' ? viewKey(mark.metrics) : reactionKind(post.platform, mark.metrics) }; }
  const due = bornAt(post) + MARKS[`d${ctx.after}`] * DAY_MS;
  const unread = !((Date.parse(post.entry?.fetchedAt || '') || 0) >= due);
  if (post.entry?.gone && unread) return { why: 'gone' };
  if (!post.active && unread && !(ctx.now >= due && post.entry?.noData)) return { why: 'campaign_off' };
  // The day it counts from is over only when a reading of that day could have come.
  if (ctx.now < due || (ctx.now < due + DAY_MS && readAt(post, ctx) < due && !ctx.stale[NETWORKS[post.platform].lane])) return { why: 'young', from: dayOf(due, post.zone) };
  if (post.entry?.noData) return { why: 'no_data' };
  if (post.platform === 'x' && !ctx.xOn) return { why: 'off' };
  const since = ctx.store(post.platform).since;
  return { why: since === null || due < since * 1000 ? 'before_build' : 'not_read' };
}

// A 0 of LinkedIn, Google or Nostr from before pendpost told "no number" apart proves nothing.
const unknownZero = (post, ctx) => { const { since } = ctx.store(post.platform); return Boolean(post.entry?.metrics) && oldZero(post.platform, post.entry.metrics) && (since === null || (Date.parse(post.entry.fetchedAt || '') || 0) < since * 1000); };

// The number as last read.
function soFar(post, metric, ctx) {
  if (!NETWORKS[post.platform][metric]) return { why: 'not_given' };
  if (xOff(post, ctx)) return { why: 'off' };
  if (post.entry?.noData) return { why: 'no_data' };
  const m = post.entry?.metrics;
  if (unknownZero(post, ctx)) return { why: 'no_data' };
  if (m && Object.values(m).some((x) => typeof x === 'number')) { const v = get[metric](m); return v === null ? { why: 'not_given' } : { v }; }
  if (post.platform === 'x' && !ctx.xOn) return { why: 'off' };
  return { why: !post.entry && ctx.now - post.t < 1.5 * DAY_MS && !ctx.stale[NETWORKS[post.platform].lane] ? 'first' : 'not_read' };
}

// A network can change what it counts under "views". Only numbers of the same kind are compared: per
// network and format the kind of the newest counted post holds, the others say so.
function sameKind(posts, value) {
  const kind = new Map();
  for (const p of [...posts].sort((a, b) => b.t - a.t)) { const o = value.get(p); const k = `${p.platform}|${p.type}`; if (o?.key && !kind.has(k)) kind.set(k, o.key); }
  for (const [p, o] of value) if (o.key && kind.get(`${p.platform}|${p.type}`) !== o.key) value.set(p, { why: 'changed' });
}

// ---------- published: one network, one number ----------
function published(cur, bef, value, given) {
  const a = cur.map((p) => value.get(p)); const z = bef.map((p) => value.get(p));
  const known = (l) => l.filter((o) => o.v !== undefined).map((o) => o.v);
  const count = (l, why) => l.filter((o) => o.why === why).length;
  const now = known(a); const before = known(z);
  const from = a.filter((o) => o.why === 'young').map((o) => o.from).sort()[0];
  const out = {
    typical: now.length ? Math.round(median(now)) : null, before: before.length ? Math.round(median(before)) : null, counted: now.length, countedBefore: before.length,
    missing: Object.fromEntries(['young', 'not_read', 'no_data', 'before_build', 'changed', 'campaign_off', 'gone', 'off', 'not_given'].map((w) => [w, count(a, w)]).filter(([, n]) => n)),
    ...(from ? { from } : {}), percent: null,
  };
  const why = (l) => ['before_build', 'not_read', 'off', 'changed', 'campaign_off', 'gone', 'no_data', 'not_given'].find((w) => count(l, w));
  // Posts that would count if they had been read. When they are the larger part, the middle of the rest says nothing.
  const lost = (l) => ['before_build', 'not_read', 'changed', 'campaign_off'].reduce((n, w) => n + count(l, w), 0);
  if (lost(z)) out.unknownBefore = lost(z);
  if (!given) out.state = 'not_given';
  else if (!cur.length) out.state = 'no_post';
  else if (!now.length) out.state = from ? 'young' : why(a);
  else if (!bef.length) out.state = 'no_post_before';
  else if (!before.length) { out.state = 'before_unknown'; out.why = why(z) || 'not_read'; }
  else if (now.length < MIN || before.length < MIN) { const w = before.length < MIN && why(z); if (w && w !== 'not_given') { out.state = 'before_unknown'; out.why = w; } else out.state = 'few'; }
  else if (lost(z) > before.length) { out.state = 'before_unknown'; out.why = why(z); }
  else if (lost(a) > now.length) out.state = 'now_part';
  // One like more or less is chance, whatever the percentage.
  else if (Math.abs(out.typical - out.before) <= 1) Object.assign(out, { percent: out.before ? compare(out.typical, out.before).percent : null, state: 'same' });
  else if (!out.before) out.state = 'zero_before';
  else Object.assign(out, compare(out.typical, out.before));
  return out;
}

// ---------- came in: one network of one project ----------
// The lines of the store, each with the day it belongs to: the day of its middle, as long as it is
// short. A longer one belongs to no day, only to a period that holds all of it.
//
// A day has a value of its own only when readings cover at least half of it. After an extra reading by
// hand a few hours can stand alone: they go to the neighbour that holds the rest of that day. Today is
// never over, so it never has one.
const covered = (l, from = -Infinity, to = Infinity) => {
  let n = 0; let end = from;
  for (const x of [...l].sort((a, b) => a.from - b.from)) { const a = Math.max(x.from, end); const b = Math.min(x.to, to); if (b > a) { n += b - a; end = b; } }
  return n;
};
// The day of the very first post begins with that post: before it nothing could come in.
const firstAt = (ctx, platform) => ctx.posts.reduce((m, p) => (p.platform === platform ? Math.min(m, bornAt(p)) : m), Infinity) / 1000;
const edges = (day, ctx, first) => {
  const start = dayStart(day, ctx.zone) / 1000;
  return [Number.isFinite(first) && dayOf(first * 1000, ctx.zone) === day ? Math.max(start, first) : start, dayStart(addDays(day, 1), ctx.zone) / 1000];
};
function gainLines(ctx, platform) {
  ctx.lines ||= new Map();
  if (ctx.lines.has(platform)) return ctx.lines.get(platform);
  const lines = (ctx.store(platform).gains[platform] || []).map(([from, to, views, reactions, posts, missed]) => {
    const a = dayOf(from * 1000, ctx.zone); const b = dayOf(to * 1000 - 1, ctx.zone);
    return { from, to, views, reactions, posts, missed: missed || 0, a, b, day: to - from <= LONG ? dayOf((from + to) * 500, ctx.zone) : null };
  });
  ctx.lines.set(platform, lines);
  const first = firstAt(ctx, platform);
  const byDay = new Map(); for (const l of lines) if (l.day) byDay.set(l.day, [...(byDay.get(l.day) || []), l]);
  const near = (day) => [addDays(day, -1), day, addDays(day, 1)].flatMap((d) => byDay.get(d) || []);
  for (const day of [...byDay.keys()].sort()) {
    if (day >= ctx.today) continue;
    const own = byDay.get(day); const [s, e] = edges(day, ctx, first); const half = (e - s) / 2;
    if (covered(own, s, e) >= half || covered(own) >= 12 * 3600) continue;
    const other = near(day).filter((l) => l.day !== day && l.from < e && l.to > s).sort((x, y) => covered([y], s, e) - covered([x], s, e))[0];
    if (!other || covered(near(day), s, e) < half) continue;
    for (const l of own) l.day = other.day;
    byDay.set(other.day, [...(byDay.get(other.day) || []), ...own]); byDay.delete(day);
  }
  ctx.byDay ||= new Map(); ctx.byDay.set(platform, byDay);
  return lines;
}
const inside = (l, from, to) => (l.day ? between(l.day, from, to) : l.a >= from && l.b <= to);
// Is this day held by readings? 'own', or the day whose value holds it too, or null.
function dayState(ctx, platform, day, first) {
  if (day >= ctx.today) return null;
  gainLines(ctx, platform);
  const byDay = ctx.byDay.get(platform); const [s, e] = edges(day, ctx, first);
  const own = byDay.get(day) || [];
  if (own.length && (covered(own, s, e) >= (e - s) / 2 || covered(own) >= 12 * 3600)) return 'own';
  const held = [addDays(day, -1), day, addDays(day, 1)].flatMap((d) => byDay.get(d) || []).filter((l) => l.from < e && l.to > s);
  if (covered(held, s, e) < (e - s) / 2) return null;
  return held.filter((l) => l.day !== day).sort((a, b) => covered([b], s, e) - covered([a], s, e))[0]?.day || null;
}
const sumOf = (l, metric) => l.reduce((n, x) => (x[metric] === null ? (x.posts ? n : n ?? 0) : (n ?? 0) + x[metric]), null);
// What the lines of a period do not hold: { days, why }, or null.
//   a gain that began before or ended after it (a post that could not be read for a while)
//   posts that failed and have not been read since
//   readings in which the network did not give this number
function open(ctx, lines, mine, metric, from, to) {
  const [s, e] = [dayStart(from, ctx.zone) / 1000, dayStart(addDays(to, 1), ctx.zone) / 1000];
  const total = sumOf(mine, metric) || 0;
  const cut = lines.filter((l) => !l.day && !inside(l, from, to) && covered([l], s, e) >= 12 * 3600);
  const days = (l) => new Set(l.flatMap((x) => { const d = []; for (let i = x.a > from ? x.a : from; i <= to && i <= x.b; i = addDays(i, 1)) d.push(i); return d; })).size;
  if (cut.some((l) => l[metric] === null && l.posts) || (sumOf(cut, metric) || 0) > SMALL * total) return { days: days(cut), why: 'not_read' };
  const failed = mine.filter((l) => l.missed && lines.filter((x) => x !== l && x.from < l.to && x.to > l.to).reduce((n, x) => n + x.posts, 0) < l.missed);
  if (failed.length) return { days: days(failed), why: 'not_read', missed: true };
  const blank = mine.filter((l) => l.posts && l[metric] === null && !mine.some((x) => x[metric] !== null && x.posts && x.from < l.to && x.to > l.from));
  return blank.length ? { days: days(blank), why: 'not_given' } : null;
}
// What one post brought, line by line, each with the time it came in.
const postGains = (ctx, p) => (p.kept?.g || []).map(([at, views, reactions, since]) => {
  const l = gainLines(ctx, p.platform).filter((x) => (since ? x.from === since : true) && x.from < at && at <= x.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
  return { views, reactions, in: (from, to) => (l ? inside(l, from, to) : between(dayOf((at - 12 * 3600) * 1000, ctx.zone), from, to)) };
});

// `hours` = how long each side was covered; only used to put several projects together.
function cameIn(ctx, platform, metric, { from, to, before }) {
  if (!NETWORKS[platform][metric]) return { state: 'not_given' };
  if (!hasGains(platform)) return { state: NETWORKS[platform].last30 ? 'last_30_days' : 'not_known' };
  const lines = gainLines(ctx, platform); const posts = ctx.posts.filter((p) => p.platform === platform);
  if (platform === 'x' && !ctx.xOn && !lines.length) return { state: 'off' };
  const read = ctx.store(platform).read[platform];
  if (!lines.length) return { state: posts.every((p) => p.entry?.noData) ? 'no_data' : read && ctx.now / 1000 - read < LONG ? 'starts' : 'not_read' };
  const begin = firstAt(ctx, platform); const firstPost = dayOf(begin * 1000, ctx.zone);
  const state = (day) => dayState(ctx, platform, day, begin);
  const mine = lines.filter((l) => inside(l, from, to));
  // The last days are not over, or not read yet: they are cut off on both sides alike.
  let end = to; let cut = 0;
  while (end >= from && daysBetween(end, ctx.today) <= 1 && !state(end)) { end = addDays(end, -1); cut += 1; }
  if (end < from) return { ...(mine.length ? { now: sumOf(mine, metric) ?? 0, percent: null } : {}), state: 'not_over' };
  if (!mine.length) return { state: posts.every((p) => p.entry?.noData) ? 'no_data' : lines[0].a > to || dayOf(ctx.store(platform).since * 1000, ctx.zone) > to ? 'before_build' : 'not_read' };
  const holds = (day, l) => state(day) || l.some((x) => !x.day && x.a <= day && x.b >= day);
  const holes = (a, b, l) => { const h = []; for (let d = a > firstPost ? a : firstPost; d <= b; d = addDays(d, 1)) if (!holds(d, l)) h.push(d); return h; };
  const now = sumOf(mine, metric);
  if (now === null) return { state: 'not_given' };
  const out = { now, percent: null };
  if (mine.some((l) => l.missed)) out.missed = Math.max(...mine.map((l) => l.missed));
  const gaps = holes(from, end, mine);
  if (gaps.length) {
    let last = end; while (last >= from && !holds(last, mine)) last = addDays(last, -1);
    return { ...out, state: 'part', why: gaps.every((d) => d <= lines[0].a) ? 'before_build' : 'not_read', days: gaps.length, ...(last < end ? { until: last } : {}) };
  }
  const hole = open(ctx, lines, mine, metric, from, to);
  if (hole) return { ...out, state: 'part', ...hole };
  const bEnd = addDays(before.to, -cut);
  if (firstPost > bEnd) return { ...out, state: 'nothing_before', from: firstPost };
  const theirs = lines.filter((l) => inside(l, before.from, bEnd));
  const bGaps = holes(before.from, bEnd, theirs);
  if (bGaps.length) return { ...out, state: 'before_unknown', why: lines[0].a > before.from && bGaps[bGaps.length - 1] <= lines[0].a ? 'before_build' : 'not_read' };
  const bHole = open(ctx, lines, theirs, metric, before.from, bEnd);
  if (bHole) return { ...out, state: 'before_unknown', why: bHole.why === 'not_given' ? 'changed' : 'not_read' };
  out.before = sumOf(theirs, metric) ?? 0;
  if (firstPost > addDays(before.from, 3)) return { ...out, state: 'joined', from: firstPost };
  // A campaign that is no longer active is no longer read: its posts would look like a fall.
  const off = posts.filter((p) => !p.active).reduce((n, p) => n + postGains(ctx, p).reduce((k, g) => k + (g.in(before.from, bEnd) ? g[metric] : 0), 0), 0);
  if (off > SMALL * out.before) return { ...out, state: 'campaign_off' };
  out.hours = [covered(mine), covered(theirs)];
  return { ...out, ...compareIn(out) };
}
// Months have 28 to 31 days, and a reading by hand moves the edges by hours. So both sides are set
// beside each other per covered hour, and `perDay` says so where it makes a difference.
function compareIn({ now, before, hours: [h, b] }) {
  if (!before) return { state: now ? 'nothing_before' : 'same' };
  return { ...compare(now / h, before / b), ...(Math.abs(h / b - 1) > 0.02 ? { perDay: true } : {}) };
}

// Several projects: one number only while all of them know it, or a gap would look like a fall. A
// project in which X is off has nothing on either side, so it does not disturb.
function mergeIn(list) {
  const l = list.filter((x) => !['off', 'not_given'].includes(x.state));
  if (!l.length) return list[0];
  if (l.length === 1) return l[0];
  const known = l.filter((x) => x.now !== undefined);
  if (l.every((x) => x.state === 'not_over')) return known.length ? { now: known.reduce((n, x) => n + x.now, 0), percent: null, state: 'not_over' } : l[0];
  if (!known.length) return l[0];
  const missed = Math.max(0, ...l.map((x) => x.missed || 0));
  const out = { now: known.reduce((n, x) => n + x.now, 0), percent: null, ...(missed ? { missed } : {}) };
  const part = l.filter((x) => x.now === undefined || x.state === 'part' || x.state === 'not_over');
  if (part.length) return { ...out, state: 'part', why: part[0].why || part[0].state, days: Math.max(0, ...part.map((x) => x.days || 0)), projects: part.length };
  const unknown = l.find((x) => x.state === 'before_unknown');
  if (unknown) return { ...out, state: 'before_unknown', why: unknown.why };
  out.before = l.reduce((n, x) => n + (x.before || 0), 0);
  if (l.some((x) => x.state === 'campaign_off')) return { ...out, state: 'campaign_off' };
  // One of them began later: together that would look like growth.
  const later = l.filter((x) => x.from).map((x) => x.from).sort();
  if (later.length) return { ...out, state: out.before ? 'joined' : 'nothing_before', from: later[later.length - 1] };
  const hours = [0, 1].map((i) => Math.max(...l.map((x) => x.hours?.[i] || 0)));
  if (!out.before || !hours[0] || !hours[1]) return { ...out, state: out.now ? 'nothing_before' : 'same' };
  const rate = (i, k) => l.reduce((n, x) => n + (x.hours?.[i] ? (x[k] || 0) / x.hours[i] : 0), 0);
  return { ...out, ...compareIn({ now: rate(0, 'now') * hours[0], before: rate(1, 'before') * hours[1], hours }) };
}
const shown = ({ hours, ...o }) => o; // eslint-disable-line no-unused-vars

// The bars: one per day up to 31 days, per week up to 100, else per month.
function buckets(ctxs, platform, { from, to, before }, narrow) {
  const n = daysBetween(from, to) + 1; const step = n <= (narrow ? 12 : 31) ? 1 : n <= 100 ? 7 : 0;
  const spans = [];
  if (step) for (let i = 0; i < n; i += step) { const a = addDays(from, i); const e = addDays(a, step - 1); const b = addDays(before.from, i); const be = addDays(b, step - 1); spans.push({ from: a, to: e < to ? e : to, ...(b <= before.to ? { before: { from: b, to: be < before.to ? be : before.to } } : {}) }); }
  else for (let d = from; d <= to;) { const [, y, m] = DAY_RE.exec(d); const e = fromUtc(Date.UTC(+y, +m, 0)); spans.push({ from: d, to: e < to ? e : to }); d = addDays(e, 1); }
  const lines = ctxs.map((c) => [c, gainLines(c, platform), firstAt(c, platform)]).filter(([, , f]) => Number.isFinite(f));
  const value = (a, b) => {
    const out = { views: null, reactions: null };
    for (const [ctx, l, begin] of lines) {
      const first = dayOf(begin * 1000, ctx.zone);
      if (b < first) continue;
      const mine = l.filter((x) => inside(x, a, b));
      for (let d = a > first ? a : first; d <= b; d = addDays(d, 1)) {
        if (mine.some((x) => !x.day && x.a <= d && x.b >= d)) continue;
        const s = dayState(ctx, platform, d, begin);
        if (!s) {
          if (d >= ctx.today || (daysBetween(d, ctx.today) === 1 && !l.some((x) => x.a > d))) { if (a === d || !mine.length) return { why: 'not_over' }; continue; }
          return { why: !l.length || d < l[0].a ? 'before_build' : 'not_read' };
        }
        if (s !== 'own' && a === b) return { why: 'with', day: s };
      }
      // A post that could not be read then: its gain stands in a longer line.
      if (METRICS.some((m) => NETWORKS[platform][m] && open(ctx, l, mine, m, a, b)?.why === 'not_read')) return { why: 'missed' };
      for (const m of METRICS) { const v = sumOf(mine, m); if (v !== null) out[m] = (out[m] ?? 0) + v; }
    }
    return out;
  };
  return { step: ['month', 'day'][step] || 'week', list: spans.map((s) => ({ from: s.from, to: s.to, ...value(s.from, s.to), ...(s.before ? { before: { ...s.before, ...value(s.before.from, s.before.to) } } : {}) })) };
}

// Which posts brought it.
function broughtBy(ctxs, platform, { from, to }) {
  const list = [];
  for (const ctx of ctxs) for (const p of ctx.posts) {
    if (p.platform !== platform) continue;
    let views = 0; let reactions = 0;
    for (const g of postGains(ctx, p)) if (g.in(from, to)) { views += g.views; reactions += g.reactions; }
    if (views || reactions) list.push({ key: p.key, project: p.project.id, views, reactions });
  }
  return list;
}

// Format and hour that did best, against what is typical on each network.
function best(posts, field) {
  const top = (of) => {
    const m = new Map();
    for (const p of posts) { const k = of(p); if (p[field].times && k !== null) m.set(k, [...(m.get(k) || []), p[field].times]); }
    const [k, l] = [...m].filter(([, x]) => x.length >= MIN).map(([key, x]) => [key, x]).sort((a, b) => mid(b[1]) - mid(a[1]))[0] || [];
    return k !== undefined && mid(l) >= 1.1 ? { key: k, times: mid(l), posts: l.length } : null;
  };
  const mid = (l) => median(l.map((x) => x * 100)) / 100;
  return { format: top((p) => p.type), hour: top((p) => p.hour) };
}

// ---------- the answer ----------
const projectsFor = (all, clientId) => {
  const reg = readRegistry()?.clients || [];
  const of = (id) => ({ id, name: reg.find((c) => c.id === id)?.displayName || id });
  const own = [of(clientId || boundClientId() || activeClientId())];
  if (!all) return own;
  const ids = activeProjectIds();
  // A project that came back from a copy and was not started yet has the same posts as the one beside it.
  const twin = (id) => restoredHeld(clientRoot(id)) && ids.some((x) => x !== id && rootProject(x) === rootProject(id) && !restoredHeld(clientRoot(x)));
  return ids[0] === null ? own : ids.filter((id) => !twin(id)).map(of);
};

function wrongAsk({ period, from, to }, today) {
  if (isCalendar(period)) return periodOf(period, today) ? null : errorBody('invalid_input', `${period} has not begun yet`);
  if (period !== null && period !== 'all' && !PERIODS.includes(String(period))) return errorBody('invalid_input', `period must be one of ${PERIODS.join(', ')}, all, a month like 2026-11, a quarter like 2026-Q4, or leave it out and give from and to`);
  if (period === null && (from !== null || to !== null) && !(isDay(from) && isDay(to))) return errorBody('invalid_input', 'from and to must both be days like 2026-12-29');
  if (period === null && from !== null && from > to) return errorBody('invalid_input', 'from must not be after to');
  return null;
}
// The days somebody asked for, or what is wrong with the question. `first`: where 'all' begins.
export function askedSpan({ period = null, from = null, to = null }, today, first = today) {
  return wrongAsk({ period, from, to }, today) || (period === 'all' ? { from: first, to: today, before: null } : period ? periodOf(String(period), today) : from ? chosen(from, to, today) : periodOf('30', today));
}

// period: one of PERIODS, or from and to as YYYY-MM-DD, or 'all' (everything, no comparison).
// all: every project, else the one the call is bound to. narrow: fewer bars.
export function numbersFor({ period = null, from = null, to = null, all = false, narrow = false, project = null, now = Date.now() } = {}) {
  const wrong = wrongAsk({ period, from, to }, '9999-12-31'); // whether a month has begun is asked below, on the project's clock
  if (wrong) return wrong;
  const ctxs = []; const failed = []; const many = all && activeProjectIds()[0] !== null;
  for (const p of projectsFor(all, project)) {
    try { ctxs.push(many ? withClient(clientRoot(p.id), () => collect(p, now)) : collect(p, now)); } catch (err) { if (!all) return errorBody(err.code || 'manifest_error', err.message); failed.push(p); }
  }
  if (!ctxs.length) return errorBody('manifest_error', 'the plans of no project can be read');
  // Over several projects one age holds for all, or the middle post would mix two.
  const after = ctxs.every((c) => c.after === ctxs[0].after) ? ctxs[0].after : 7;
  for (const c of ctxs) c.after = after;
  const everything = ctxs.flatMap((c) => c.posts);
  const today = ctxs[0].today;
  const first = everything.reduce((m, p) => (p.day < m ? p.day : m), today);
  const span = askedSpan({ period, from, to }, today, first);
  if (span.code) return span;
  const none = { from: '0001-01-01', to: '0001-01-01' };
  const value = { views: new Map(), reactions: new Map() };
  const inCur = everything.filter((p) => between(p.day, span.from, span.to));
  const inBef = span.before ? everything.filter((p) => between(p.day, span.before.from, span.before.to)) : [];
  for (const c of ctxs) for (const p of c.posts) if (between(p.day, (span.before || span).from, span.to)) for (const m of METRICS) value[m].set(p, counted(p, m, c));
  // Only where two sides are compared. In the table of everything each number stands for itself.
  if (span.before) for (const m of METRICS) sameKind([...inCur, ...inBef], value[m]);
  const networks = Object.keys(NETWORKS).filter((n) => everything.some((p) => p.platform === n)).map((platform) => {
    const n = NETWORKS[platform]; const mine = ctxs.filter((c) => c.posts.some((p) => p.platform === platform));
    const c = inCur.filter((p) => p.platform === platform); const b = inBef.filter((p) => p.platform === platform);
    const stale = mine.map((x) => x.stale[n.lane] && { project: x.project.id, since: x.stale[n.lane].since, reason: x.stale[n.lane].reason }).filter(Boolean);
    const lastRead = Math.max(0, ...mine.map((x) => x.store(platform).read[platform] || 0), ...mine.flatMap((x) => x.posts.filter((p) => p.platform === platform).map((p) => (Date.parse(p.entry?.fetchedAt || '') || 0) / 1000)));
    return {
      platform, posts: c.length, postsBefore: b.length, off: platform === 'x' && mine.every((x) => !x.xOn), stale, lastRead: lastRead ? new Date(lastRead * 1000).toISOString() : null,
      ...(n.days ? { readForDays: n.days } : {}), ...(n.last30 ? { last30Days: true } : {}),
      ...Object.fromEntries(METRICS.map((m) => [m, published(c, b, value[m], n[m])])),
      cameIn: Object.fromEntries(METRICS.map((m) => [m, shown(mergeIn(mine.map((x) => cameIn(x, platform, m, { ...span, before: span.before || none }))))])),
      ...(hasGains(platform) && span.before ? { over: buckets(mine, platform, span, narrow), brought: broughtBy(mine, platform, span) } : {}),
    };
  });
  const byNet = Object.fromEntries(networks.map((n) => [n.platform, n]));
  const ctxOf = new Map(ctxs.map((c) => [c.project.id, c]));
  const row = (p) => {
    const ctx = ctxOf.get(p.project.id); const n = NETWORKS[p.platform];
    const one = (m) => {
      const o = value[m].get(p) || counted(p, m, ctx); const net = byNet[p.platform][m]; const s = soFar(p, m, ctx);
      const times = o.v !== undefined && net.counted >= MIN && net.typical ? Math.round((o.v / net.typical) * 1e4) / 1e4 : null;
      return { ...(o.v !== undefined ? { after: o.v } : { after: null, why: o.why, ...(o.from ? { from: o.from } : {}) }), times, soFar: s.v ?? null, ...(s.why ? { soFarWhy: s.why } : {}) };
    };
    return {
      key: p.key, project: p.project.id, campaign: p.campaign, campaignName: p.campaignName, id: p.id, platform: p.platform, type: p.type, title: p.title, postedAt: new Date(p.t).toISOString(), day: p.day, hour: wallClock(p.t, p.zone).hh, zone: p.zone, link: p.link,
      views: one('views'), reactions: one('reactions'), parts: partsOf(unknownZero(p, ctx) ? null : p.entry?.metrics), metrics: Object.fromEntries(Object.entries((!unknownZero(p, ctx) && p.entry?.metrics) || {}).filter(([, v]) => typeof v === 'number')), lastRead: p.entry?.fetchedAt || null,
      ...(p.entry?.gone ? { deletedThere: true } : {}), ...(p.active ? {} : { campaignOff: true }), ...(n.last30 && now - p.t > 30 * DAY_MS ? { last30Days: true } : {}),
    };
  };
  const posts = inCur.sort((a, b) => b.t - a.t).map(row);
  // Posts from before the period that brought something in it: their rows, for "Where it came from".
  const have = new Set(posts.map((p) => `${p.project}/${p.key}`));
  const wanted = new Set(networks.flatMap((n) => (n.brought || []).map((b) => `${b.project}/${b.key}`)).filter((k) => !have.has(k)));
  const older = everything.filter((p) => wanted.has(`${p.project.id}/${p.key}`)).map(row);
  return {
    ok: true, period: period || (from ? null : '30'), from: span.from, to: span.to, before: span.before, today, zone: ctxs[0].zone, afterDays: after, minimum: MIN,
    projects: ctxs.map((c) => ({ ...c.project, zone: c.zone, xOn: c.xOn, lastFetch: c.lastFetch })), failed,
    first: everything.length ? first : null, total: everything.length, keptSince: Math.min(...ctxs.map((c) => c.store('instagram').since ?? Infinity)) === Infinity ? null : new Date(Math.min(...ctxs.map((c) => c.store('instagram').since ?? Infinity)) * 1000).toISOString(),
    networks, posts, older,
    best: Object.fromEntries(METRICS.map((m) => [m, { all: best(posts, m), ...Object.fromEntries(networks.map((n) => [n.platform, best(posts.filter((p) => p.platform === n.platform), m)])) }])),
    periods: PERIODS.map((k) => ({ key: k, ...periodOf(k, today) })),
  };
}

// How one post grew: every reading that is still there, the newest last.
export function courseOf(key, { now = Date.now() } = {}) {
  const ctx = collect({ id: 'one', name: '' }, now);
  const post = ctx.posts.find((p) => p.key === key);
  if (!post) return errorBody('unknown_post', 'no numbers for this post');
  const at = new Map();
  const put = (ms, m) => { if (Number.isFinite(ms) && ms >= post.t && m) at.set(Math.floor(ms / 1000), { views: viewsOf(m), reactions: reactionsOf(m) }); };
  for (const h of post.entry?.history || []) put(Date.parse(h?.fetchedAt || ''), h?.metrics);
  if (post.kept) for (const k of Object.keys(MARKS)) if (post.kept[k]) put(post.kept[k].at * 1000, post.kept[k].metrics);
  if (post.entry && !post.entry.noData) put(Date.parse(post.entry.fetchedAt || ''), post.entry.metrics);
  return { ok: true, key, postedAt: new Date(post.t).toISOString(), course: [...at].sort((a, b) => a[0] - b[0]).map(([s, v]) => ({ at: new Date(s * 1000).toISOString(), ...v })) };
}
