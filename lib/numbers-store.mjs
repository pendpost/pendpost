// numbers-store.mjs - what the daily reading leaves behind for good (docs/ux/numbers-frame.md,
// engine rules 1 and 5): each post's numbers at day 3 and day 7, and what came in per network
// between two readings.
//
// state.insights keeps the last 30 CHANGES of a post, so both are gone after a while and a day
// that nobody wrote down cannot be filled in later. Hence a file of its own, numbers.json beside
// state.json. An older pendpost does not know it, so it neither trips over it nor throws it away.
//
//   { v: 1, since: s, live: SECTION, mock: SECTION }   since = the first reading that was kept;
//                  mock mode never touches the real numbers
//   SECTION.posts  { "<campaign>/<post>/<platform>": { p, d3, d7, at, last, g } }
//      p     when the post went out (s); n = its id at the network. Another time AND another id under the
//            same key is another post; a time that was corrected later is not
//      d3/d7 { at, metrics }  the first good reading of that day; h: 1 = taken from the history
//      last  the highest value seen per counted key, `at` when it was read (s)
//      g     [[at, views, reactions, from?], ...] what a reading brought, only where it brought something;
//            from = since when, where that is not the network's reading before (a post that failed);
//            older than 100 days one line per month
//   SECTION.read   { platform: s }  the last reading that covered the whole network
//   SECTION.gains  { platform: [[from, to, views, reactions, posts, missed?], ...] }  times in s;
//                  views or reactions null = not given; missed = posts that failed in this reading
//
// A gain says from when to when, never "on Monday": which day it belongs to, and that a gain over
// a gap belongs to no day, is the reader's decision (lib/numbers.mjs), so nothing here is a guess.
// The last readings stand in the same file as the gains, so one atomic write holds both and a crash
// can neither lose a gain nor count it twice.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import { logLine } from './util.mjs';

const VERSION = 1;
const HOUR = 3600;
const DAY = 24 * HOUR;
// A reading comes every 24 hours and a minute or two, so a window of exactly one day could be missed.
const MARK_GRACE = HOUR;
export const MARKS = { d3: 3, d7: 7 };
// Refreshing by hand every few minutes must not add a line each time.
const MERGE_UP_TO = 6 * HOUR;
// A post read for the first time: up to this age its whole count is what came in since it went out.
const FIRST_READING_UP_TO = 36 * HOUR;
// state.insights keeps this many changes per post (HISTORY_CAP in lib/insights.mjs).
const HISTORY_CAP = 30;

// One view number per network, the first that is there: they are different names for the same thing.
const VIEW_KEYS = ['views', 'impressions', 'post_media_view', 'blue_reels_play_count', 'plays', 'IMPRESSION', 'opened'];
// What people did with a post, without clicks.
const REACTION_KEYS = ['likes', 'comments', 'shares', 'saved', 'reactions', 'zaps', 'favourites', 'reblogs', 'replies', 'score', 'num_comments', 'bookmarks', 'SAVE', 'post_reactions_by_type_total'];
// Google and Pinterest give the sum of the last 30 days, Nostr the count of the servers that
// happened to answer. The difference of two such numbers is not what came in.
const NO_GAIN = new Set(['gbp', 'pinterest', 'nostr']);
export const hasGains = (platform) => !NO_GAIN.has(platform);
// Until 29.12.2026 these stored 0 for "the network has no number", so an old 0 proves nothing.
const OLD_ZERO = new Set(['linkedin', 'gbp', 'nostr']);
export const oldZero = (platform, m) => OLD_ZERO.has(platform) && !Object.values(m || {}).some((x) => num(x) && x !== 0);
// What lib/plans.mjs calls the proof that the post is at the network.
export const POST_IDS = {
  instagram: ['igMediaId'], facebook: ['fbPostId', 'fbReelId'], linkedin: ['liPostId'], youtube: ['ytVideoId'], x: ['xPostId'], reddit: ['redditPostId'],
  mastodon: ['mastodonStatusId'], nostr: ['nostrEventId'], pinterest: ['pinId'], gbp: ['gbpPostId'], ghost: ['ghostPostId'],
};
export const postIdOf = (platform, ids) => { const k = (POST_IDS[platform] || []).find((x) => ids?.[x]); return k ? String(ids[k]).slice(0, 200) : null; };

const num = (v) => typeof v === 'number' && Number.isFinite(v);
export const viewKey = (m) => VIEW_KEYS.find((k) => num(m?.[k])) || null;
// Instagram's total IS its likes, comments, shares and saves: it stands alone.
export const reactionKeys = (m) => (num(m?.total_interactions) ? ['total_interactions'] : REACTION_KEYS.filter((k) => num(m?.[k])));
// Instagram's reactions with or without shares and saves are two different things.
export const reactionKind = (platform, m) => (platform !== 'instagram' ? null : ['total_interactions', 'shares', 'saved'].some((k) => num(m?.[k])) ? 'all' : 'likes_comments');
export const viewsOf = (m) => { const k = viewKey(m); return k ? m[k] : null; };
export const reactionsOf = (m) => { const l = reactionKeys(m); return l.length ? l.reduce((n, k) => n + m[k], 0) : null; };

const sec = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
const numbersOnly = (m) => Object.fromEntries(Object.entries(m || {}).filter(([, v]) => num(v)));
const counted = (m) => { const v = viewKey(m); return Object.fromEntries([...(v ? [v] : []), ...reactionKeys(m)].map((k) => [k, m[k]])); };
const file = () => path.join(activeRoot(), 'numbers.json');
const section = () => ({ posts: {}, read: {}, gains: {} });
const isObj = (o) => Boolean(o) && typeof o === 'object' && !Array.isArray(o);
// Valid JSON can still be damaged. What does not have its form is left out, so one bad line can
// neither stop the page nor the keeping.
function sound(s) {
  const out = section(); const rows = (l, min) => (Array.isArray(l) ? l.filter((x) => Array.isArray(x) && x.length >= min && num(x[0]) && x.every((v) => v === null || num(v))) : []);
  for (const [k, e] of Object.entries(isObj(s?.posts) ? s.posts : {})) {
    if (!isObj(e)) continue;
    const o = out.posts[k] = { ...e, p: num(e.p) ? e.p : null };
    for (const d of Object.keys(MARKS)) if (d in o && !(num(o[d]?.at) && isObj(o[d].metrics))) delete o[d];
    if (!num(o.at) || !isObj(o.last)) { delete o.at; delete o.last; }
    if ('g' in o) { o.g = rows(o.g, 3); if (!o.g.length) delete o.g; }
  }
  for (const [n, at] of Object.entries(isObj(s?.read) ? s.read : {})) if (num(at)) out.read[n] = at;
  for (const [n, l] of Object.entries(isObj(s?.gains) ? s.gains : {})) out.gains[n] = rows(l, 5).filter((x) => num(x[1]) && num(x[4]));
  return out;
}

// null = there is a file that must not be touched: it cannot be opened, or a newer pendpost wrote it.
function readFile() {
  let raw;
  try { raw = fs.readFileSync(file(), 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return {};
    logLine('err', `numbers.json cannot be read (${err.message}), left as it is`);
    return null;
  }
  try {
    const doc = JSON.parse(raw);
    if (isObj(doc) && num(doc.v)) {
      if (doc.v > VERSION) return null;
      for (const s of ['live', 'mock']) doc[s] = sound(doc[s]);
      return doc;
    }
  } catch { /* put aside below */ }
  const aside = `${file()}.corrupt-${Date.now()}`;
  try { fs.renameSync(file(), aside); } catch { return null; }
  logLine('err', `numbers.json was broken and has been put aside as ${path.basename(aside)}`);
  return {};
}

// Compact, unlike util's atomicWriteJson: indented, every gain would take seven lines.
function writeFile(doc) {
  const tmp = `${file()}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(doc)}\n`);
    fs.renameSync(tmp, file());
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// What is kept, for the reader. Never throws, never writes.
export function readNumbers({ mock = false } = {}) {
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { /* nothing kept yet */ }
  const kept = isObj(doc) && doc.v === VERSION ? doc : {};
  return { since: num(kept.since) ? kept.since : null, ...sound(kept[mock ? 'mock' : 'live']) };
}

// What a copy of the project takes along, and what comes back from one: the kept numbers of the real
// networks, checked field by field, because a copy is a file anybody could have changed.
const KEY_RE = /^[\w.-]{1,200}\/[\w.-]{1,200}\/[a-z]{1,20}$/;
const pickMetrics = (m) => Object.fromEntries(Object.entries(isObj(m) ? m : {}).filter(([k, v]) => /^\w{1,60}$/.test(k) && k !== '__proto__' && num(v)));
const pickRows = (l, min) => (Array.isArray(l) ? l : []).filter((x) => Array.isArray(x) && x.length >= min && num(x[0]) && x.every((v) => v === null || num(v))).map((x) => x.slice(0, 6));
export function pickNumbers(doc) {
  if (!isObj(doc) || doc.v !== VERSION || !num(doc.since) || !isObj(doc.live)) return null;
  const { posts, read, gains } = { ...section(), ...doc.live }; const live = section();
  for (const [k, e] of Object.entries(isObj(posts) ? posts : {})) {
    if (!KEY_RE.test(k) || !isObj(e)) continue;
    const o = { p: num(e.p) ? e.p : null, ...(typeof e.n === 'string' && /^[^\s<>]{1,200}$/.test(e.n) ? { n: e.n } : {}) };
    for (const d of Object.keys(MARKS)) if (num(e[d]?.at)) o[d] = { at: e[d].at, metrics: pickMetrics(e[d].metrics), ...(e[d].h ? { h: 1 } : {}) };
    if (num(e.at) && isObj(e.last)) { o.at = e.at; o.last = pickMetrics(e.last); }
    const g = pickRows(e.g, 3).filter((x) => x.every(num));
    if (g.length) o.g = g;
    live.posts[k] = o;
  }
  for (const [n, at] of Object.entries(isObj(read) ? read : {})) if (/^[a-z]{1,20}$/.test(n) && num(at)) live.read[n] = at;
  for (const [n, l] of Object.entries(isObj(gains) ? gains : {})) if (/^[a-z]{1,20}$/.test(n)) live.gains[n] = pickRows(l, 5).filter((x) => num(x[1]) && num(x[4]));
  return Object.keys(live.posts).length || Object.keys(live.read).length ? { v: VERSION, since: doc.since, live } : null;
}
export function numbersToCopy() { try { return pickNumbers(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { return null; } }

// What came in between `last` (the highest seen so far) and this reading, over the keys both have.
// A key that is new says nothing about when it came in, and a number that fell brings nothing: the
// network took something back, and what comes after counts from the old height on.
function gainOf(last, metrics) {
  const now = counted(metrics); const v = viewKey(now);
  const up = (k) => (num(last[k]) ? Math.max(0, now[k] - last[k]) : null);
  const add = (keys) => keys.map(up).filter((x) => x !== null).reduce((n, x) => (n ?? 0) + x, null);
  return { v: v ? up(v) : null, r: add(reactionKeys(now)) };
}
const higher = (last, metrics) => {
  const out = { ...last };
  for (const [k, x] of Object.entries(counted(metrics))) out[k] = num(out[k]) ? Math.max(out[k], x) : x;
  return out;
};

// The same gain on the post itself: which posts a month's gain came from. After 100 days the readings
// of one month become one line, so an old post costs twelve lines a year at most.
const DAILY_FOR = 100 * DAY;
const month = (s) => new Date(s * 1000).toISOString().slice(0, 7);
function keepGain(entry, at, g, from = null) {
  if (!g.v && !g.r) return;
  const list = entry.g || (entry.g = []);
  list.push([at, g.v || 0, g.r || 0, ...(from === null ? [] : [from])]);
  const old = at - DAILY_FOR;
  if (!(list[1]?.[0] < old)) return;
  const out = [];
  for (const x of list) {
    const last = out[out.length - 1];
    if (last && x[0] < old && month(last[0]) === month(x[0])) out[out.length - 1] = [x[0], last[1] + x[1], last[2] + x[2]];
    else out.push(x);
  }
  entry.g = out;
}

// Sums the gains of one or more readings, one line per (from, to).
function tally() {
  const lines = new Map();
  return {
    line(from, to) { const k = `${from}-${to}`; if (!lines.has(k)) lines.set(k, [from, to, null, null, 0]); return lines.get(k); },
    add(from, to, g) {
      const l = this.line(from, to);
      if (g.v !== null) l[2] = (l[2] ?? 0) + g.v;
      if (g.r !== null) l[3] = (l[3] ?? 0) + g.r;
      if (g.v !== null || g.r !== null) l[4] += 1;
    },
    list: () => [...lines.values()],
  };
}

function keepMark(entry, at, metrics, extra) {
  if (entry.p === null) return;
  for (const [k, d] of Object.entries(MARKS)) {
    const from = entry.p + d * DAY;
    if (!entry[k] && at >= from && at < from + DAY + MARK_GRACE) entry[k] = { at, metrics: numbersOnly(metrics), ...extra };
  }
}

// The first time: take over what the history still knows, about a month. `data` is
// state.insights.data as it was BEFORE this reading.
function seed(doc, data, postedAt, isMock) {
  const groups = new Map(); // platform -> campaign -> posts
  for (const [key, d] of Object.entries(data || {})) {
    if (!d || !d.platform || !Array.isArray(d.history)) continue;
    const zeroUnknown = (m) => oldZero(d.platform, m);
    const hist = d.history.map((h) => ({ at: sec(h?.fetchedAt), m: h?.metrics })).filter((h) => h.at !== null).sort((a, b) => a.at - b.at);
    if (!hist.length) continue;
    const byCampaign = groups.get(d.platform) || groups.set(d.platform, new Map()).get(d.platform);
    const list = byCampaign.get(d.campaign) || byCampaign.set(d.campaign, []).get(d.campaign);
    list.push({
      key, p: sec(postedAt(d.campaign, d.postId)), seen: hist.map((h) => h.at), latest: d.gone ? null : sec(d.fetchedAt),
      hist: hist.filter((h) => Object.keys(counted(h.m)).length && !zeroUnknown(h.m)), capped: d.history.length >= HISTORY_CAP,
    });
  }
  for (const [platform, byCampaign] of groups) {
    const sec_ = doc[isMock(platform) ? 'mock' : 'live'];
    const all = [...byCampaign.values()].flat();
    // Before the oldest change that is still there, a sum over the network would miss this post.
    const start = Math.max(0, ...all.filter((x) => x.capped).map((x) => x.seen[0]));
    const t = tally();
    for (const list of byCampaign.values()) {
      // One reading gives all its posts the same time, so these are the readings of this campaign.
      // A post without a change in one of them had the same numbers: that is when nothing is noted.
      const runs = [...new Set(list.flatMap((x) => [...x.seen, x.latest]).filter((x) => x !== null))].sort((a, b) => a - b);
      const before = (at) => runs.filter((x) => x < at).pop() ?? null;
      for (let i = 1; i < runs.length; i += 1) if (runs[i - 1] >= start) t.line(runs[i - 1], runs[i]);
      for (const x of list) {
        const entry = { p: x.p };
        let last = null;
        for (const h of x.hist) {
          let from = before(h.at); let g = null;
          if (last) g = gainOf(last, h.m);
          else if (from !== null && x.p !== null && !x.capped && (x.p > from || h.at - x.p <= FIRST_READING_UP_TO)) {
            from = Math.min(from, x.p);
            g = { v: viewsOf(h.m), r: reactionsOf(h.m) };
          }
          if (g && from < h.at) { if (from >= start) t.add(from, h.at, g); if (hasGains(platform)) keepGain(entry, h.at, g); }
          last = higher(last || {}, h.m);
        }
        for (const at of runs) {
          const h = x.hist.filter((y) => y.at <= at).pop();
          // No change noted can also mean "not read". The number is taken only where that makes no difference.
          const next = x.hist.find((y) => y.at > at); const near = !next || h?.at === at || Math.abs((viewsOf(next.m) ?? reactionsOf(next.m) ?? 0) - (viewsOf(h?.m) ?? reactionsOf(h?.m) ?? 0)) <= Math.max(1, 0.05 * (viewsOf(next.m) ?? reactionsOf(next.m) ?? 0));
          if (h && near && (x.latest === null || at <= x.latest)) keepMark(entry, at, h.m, { h: 1 });
        }
        if (last) { entry.at = x.latest ?? x.hist[x.hist.length - 1].at; entry.last = last; sec_.posts[x.key] = entry; }
      }
    }
    const read = all.map((x) => x.latest).filter((x) => x !== null);
    if (read.length) sec_.read[platform] = Math.max(...read);
    if (hasGains(platform) && t.list().length) sec_.gains[platform] = t.list().sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  }
}

// The clock stood in the future for a while. What was noted then would block every reading until that day.
function takeBackFuture(s, platform, at) {
  const late = (x) => x > at + DAY;
  s.gains[platform] = (s.gains[platform] || []).filter((g) => !late(g[1]));
  for (const [k, e] of Object.entries(s.posts)) {
    if (!k.endsWith(`/${platform}`)) continue;
    for (const d of Object.keys(MARKS)) if (late(e[d]?.at)) delete e[d];
    if (e.g) { e.g = e.g.filter((g) => !late(g[0])); if (!e.g.length) delete e.g; }
    if (late(e.at)) { delete e.at; delete e.last; }
  }
  const last = Math.max(0, ...s.gains[platform].map((g) => g[1]));
  if (last) s.read[platform] = last; else delete s.read[platform];
}

// Write down one reading.
//   rows     [{ campaign, postId, platform, metrics }]  only posts for which numbers came back
//   whole    false = one campaign only: the marks count, the gains wait for the next full reading,
//            because half a network must not look like a day on which little came in
//   quiet    platforms that were asked without a failure and had no post to read (X and the others
//            that stop after 14 days): nothing came in that could be counted, which is not a gap
//   missed   { platform: posts that could not be read this time }
//   before   state.insights.data before this reading; used once, when there is no file yet
//   postedAt (campaign, postId) => ISO time
//   idOf     (campaign, postId, platform) => the post's id at the network, or null
//   isMock   (platform) => boolean
export function recordReading({ rows, now, whole = true, quiet = [], missed = {}, before = {}, postedAt, idOf = () => null, isMock = () => false }) {
  let doc = readFile();
  if (!doc) return false;
  const at = sec(now);
  if (!doc.v) {
    doc = { v: VERSION, live: section(), mock: section() };
    seed(doc, before, postedAt, isMock);
  }
  doc.since ??= at;
  const byPlatform = new Map(quiet.map((p) => [p, []]));
  for (const r of rows) (byPlatform.get(r.platform) || byPlatform.set(r.platform, []).get(r.platform)).push(r);
  for (const [platform, list] of byPlatform) {
    const s = doc[isMock(platform) ? 'mock' : 'live'];
    if (s.read[platform] > at + DAY) takeBackFuture(s, platform, at);
    let read = s.read[platform] ?? null;
    if (!list.length && read === null) continue;
    if (read !== null && at <= read) continue; // the clock went back
    // The first reading of a network whose posts are all newer than this file: nothing came in before
    // the first of them, so that is where its counting starts.
    if (whole && read === null && doc.since < at) {
      const out = list.map((r) => sec(postedAt(r.campaign, r.postId)));
      if (out.every((p) => p !== null && p >= doc.since && p < at)) read = Math.min(...out);
    }
    const t = tally();
    if (read !== null) { const l = t.line(read, at); if (missed[platform]) l[5] = missed[platform]; }
    for (const r of list) {
      if (!Object.keys(counted(r.metrics)).length) continue;
      const key = `${r.campaign}/${r.postId}/${platform}`;
      const p = sec(postedAt(r.campaign, r.postId));
      const known = s.posts[key];
      const n = idOf(r.campaign, r.postId, platform);
      const e = known && (known.p === p || p === null || (n && known.n === n)) ? known : (s.posts[key] = { p });
      if (n) e.n = n;
      keepMark(e, at, r.metrics);
      if (!whole) continue;
      let g = null; let from = e.at;
      if (e.last) g = gainOf(e.last, r.metrics);
      // A post that went out while pendpost was already keeping, and could not be read at first: all it has came in since.
      else if (read !== null && p !== null && p < at && (p >= read || (!known && p >= doc.since) || at - p <= FIRST_READING_UP_TO)) { from = at - p > FIRST_READING_UP_TO ? p : Math.min(read, p); g = { v: viewsOf(r.metrics), r: reactionsOf(r.metrics) }; }
      if (g) { t.add(from, at, g); if (hasGains(platform)) keepGain(e, at, g, from === read ? null : from); }
      e.last = higher(e.last || {}, r.metrics);
      e.at = at;
    }
    if (!whole) continue;
    s.read[platform] = at;
    if (!hasGains(platform)) continue;
    const gains = s.gains[platform] || (s.gains[platform] = []);
    for (const l of t.list()) {
      const prev = gains.slice(-20).find((g) => g[1] === l[0] && l[1] - g[0] <= MERGE_UP_TO);
      if (!prev) { gains.push(l); continue; }
      prev[1] = l[1];
      for (const i of [2, 3]) if (l[i] !== null) prev[i] = (prev[i] ?? 0) + l[i];
      prev[4] = Math.max(prev[4], l[4]);
      // What failed a moment ago and was read now is no longer missing.
      if (l[5]) prev[5] = l[5]; else prev.length = 5;
    }
  }
  writeFile(doc);
  return true;
}
