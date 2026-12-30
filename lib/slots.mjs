// The times of a project: which are posting times, which are free, and which two posts share.
//
// One book answers all of it, for the Studio, the late question and agents alike, so none of them
// can name a different "next free slot" (docs/ux/calendar-frame.md, engine rules 1 to 8):
//   - taken = any post of the project, in any campaign, that can still go out at that minute on a
//     network this post uses too. A paused or rejected post holds nothing. A post a platform
//     already holds does, also when its campaign is archived, because it still goes out there.
//   - a posting time = a time of day at least two posts of the campaign used. While none reached
//     two, every time counts. posting.planner.postingTimes 'all' counts every time from the start.
//   - a campaign without posts takes the times of the project's other campaigns, a project without
//     posts starts tomorrow at posting.planner.firstTime.
//   - campaigns that span at least a week of days keep to the weekdays they use.
// A clash warns and never blocks.
// With `fixed` (the beta "Fixed posting times", docs/ux/s3-times-frame.md) the times stand per network
// and weekday: his own where he set them, else the same guess, read from that network's posts alone.
// Without it every answer is exactly what it was.
//
// Pure: no I/O, no config reads. Times go in and out as ISO strings. lib/slot-store.mjs feeds it.
import { timeBin } from './best-time.mjs';

export const SLOT_MIN_LEAD_MS = 15 * 60_000; // time to undo a move, and a tick for the scheduler
export const SLOT_HORIZON_DAYS = 60;
export const FIRST_TIME_DEFAULT = '09:00';
export const POSTING_TIMES_VALUES = Object.freeze(['repeated', 'all']);
export const TIME_OF_DAY_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;
// The days of a stored posting time, in the order of wallClock().wd.
export const DAYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);
const FULL_AFTER_DAYS = 7; // so far away that it is worth saying that all before it is taken
export const minuteOfDay = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const clockOf = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

// ---------- wall-clock helpers (no dependency; Intl only) ----------

const zones = new Map();
export function validZone(timeZone) {
  if (!zones.has(timeZone)) {
    let zone = 'UTC';
    try { new Intl.DateTimeFormat('en-US', { timeZone }).format(0); zone = timeZone; } catch { /* unknown zone -> UTC */ }
    zones.set(timeZone, zone);
  }
  return zones.get(timeZone);
}

const fmtCache = new Map();
function partsFormatter(timeZone) {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
    });
    fmtCache.set(timeZone, f);
  }
  return f;
}

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// The wall clock of an instant in a zone: { y, m, d, hh, mm, wd }.
export function wallClock(ms, timeZone = 'UTC') {
  const out = {};
  for (const p of partsFormatter(validZone(timeZone)).formatToParts(new Date(ms))) {
    if (p.type === 'year') out.y = Number(p.value);
    else if (p.type === 'month') out.m = Number(p.value);
    else if (p.type === 'day') out.d = Number(p.value);
    else if (p.type === 'hour') out.hh = Number(p.value);
    else if (p.type === 'minute') out.mm = Number(p.value);
    else if (p.type === 'weekday') out.wd = WEEKDAY[p.value];
  }
  return out;
}

// The instant a wall-clock time names in a zone. A time that does not exist (the spring
// DST gap) resolves to the instant just after the gap; an ambiguous one (autumn) to the
// first occurrence. The offsets a day before and a day after are the only two that can apply.
export function zonedInstant({ y, m, d, hh, mm }, timeZone = 'UTC') {
  const zone = validZone(timeZone);
  const asUtc = Date.UTC(y, m - 1, d, hh, mm);
  const wallAsUtc = (ms) => { const w = wallClock(ms, zone); return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm); };
  const both = [asUtc - DAY_MS, asUtc + DAY_MS].map((ms) => asUtc - (wallAsUtc(ms) - ms));
  const real = both.filter((ms) => wallAsUtc(ms) === asUtc);
  return real.length ? Math.min(...real) : Math.max(...both);
}

// ---------- what a post holds ----------

// The platform objects that publish on their own at the post's time, whatever the plan says.
// lib/writes.mjs nativeHandoffs adds the script that cancels each.
export function nativeHolds(post) {
  if (post?.status !== 'scheduled') return [];
  const out = [];
  // post.nativeHeld (lib/native-held.mjs): an object that already went out waits for nothing, and
  // a parked YouTube video has no publish time, so it is there but goes nowhere on its own.
  const add = (lane, field) => {
    if (!post[field]) return;
    const rec = post.nativeHeld?.[lane];
    const state = rec && rec.id === String(post[field]) ? rec.state : null;
    if (state !== 'published') out.push({ lane, id: post[field], field, ...(state === 'parked' ? { parked: true } : {}) });
  };
  add('youtube', 'ytVideoId');
  add('facebook', 'fbPostId');
  // Mastodon's queue entry dies at fire time (the live status gets a NEW id), so only the
  // scheduled id is an object that still waits.
  if (!post.mastodonStatusId) add('mastodon', 'mastodonScheduledId');
  add('wordpress', 'wordpressPostId');
  add('ghost', 'ghostPostId');
  return out;
}

// The networks this post can still go out on at its time. Empty = its time is free for others.
export function openLanes(post) {
  if (!post || post.radarReplyTo || post.status === 'posted') return [];
  if (!Number.isFinite(Date.parse(post.scheduledAt || ''))) return [];
  const running = (!post.executionMode || post.executionMode === 'fully-scheduled') && post.approval !== 'rejected';
  if (running) return Array.isArray(post.platforms) ? post.platforms : [];
  return nativeHolds(post).filter((h) => !h.parked).map((h) => h.lane);
}

export const slotKey = (campaign, postId) => `${campaign}/${postId}`;
const minuteOf = (ms) => Math.floor(ms / 60_000);

// The first words a person would call the post by.
export function postLabel(post) {
  const text = String(post?.title || post?.caption || post?.xCaption || post?.body || '').trim().split('\n')[0].trim();
  if (!text) return post?.id || '';
  const chars = [...text];
  return chars.length > 80 ? `${chars.slice(0, 79).join('').trimEnd()}…` : text;
}

// "Keep both": one key per pair and minute, so a new time asks again.
export function keptKey(a, b, ms) {
  return `${[a, b].sort().join('|')}@${minuteOf(ms)}`;
}

// ---------- the book ----------

// campaigns: [{ id, active, internal, timezone, posts }] with RAW plan posts.
export function slotBook(campaigns = [], { now = Date.now(), projectZone = 'UTC', firstTime = FIRST_TIME_DEFAULT, postingTimes = 'repeated', fixed = null } = {}) {
  const byCampaign = new Map(campaigns.map((c) => [c.id, c]));
  const minutes = new Map(); // minute -> Map(key -> entry)
  const entries = new Map(); // key -> entry
  const roots = new Map(); // key -> root key of its X thread

  const postsOf = (c) => (Array.isArray(c?.posts) ? c.posts.filter((p) => p && typeof p === 'object') : []);
  for (const c of campaigns) {
    const byId = new Map(postsOf(c).map((p) => [p.id, p]));
    for (const p of byId.values()) {
      let root = p;
      const seen = new Set([p.id]);
      while (root.xReplyTo && byId.has(root.xReplyTo) && !seen.has(root.xReplyTo)) {
        root = byId.get(root.xReplyTo);
        seen.add(root.id);
      }
      // A ring of replies has no first part: the smallest id stands for all of them.
      const first = root.xReplyTo && seen.has(root.xReplyTo) ? [...seen].sort()[0] : root.id;
      roots.set(slotKey(c.id, p.id), slotKey(c.id, first));
    }
  }

  const remove = (key) => {
    const e = entries.get(key);
    if (!e) return;
    entries.delete(key);
    const at = minutes.get(minuteOf(e.ms));
    at?.delete(key);
    if (at && !at.size) minutes.delete(minuteOf(e.ms));
  };
  // Put a post (or a time somebody is about to write) into the book at `ms`.
  const put = ({ campaign, postId, lanes, ms, label = '', approval = 'draft' }) => {
    const key = slotKey(campaign, postId);
    remove(key);
    if (!lanes?.length || !Number.isFinite(ms)) return;
    const e = { key, campaign, postId, lanes, ms, label, approval, thread: roots.get(key) || key };
    entries.set(key, e);
    if (!minutes.has(minuteOf(ms))) minutes.set(minuteOf(ms), new Map());
    minutes.get(minuteOf(ms)).set(key, e);
  };
  for (const c of campaigns) {
    for (const p of postsOf(c)) {
      put({ campaign: c.id, postId: p.id, lanes: openLanes(p), ms: Date.parse(p.scheduledAt || ''), label: postLabel(p), approval: p.approval || 'draft' });
    }
  }

  // The zone a campaign's times are read in: its own when it set one other than the
  // createCampaign default, else the project's clock.
  const zoneOf = (campaignId) => {
    const own = byCampaign.get(campaignId)?.timezone;
    return validZone(typeof own === 'string' && own && own !== 'UTC' ? own : projectZone);
  };

  const countTimes = (list, zone, lane = null, use = () => true) => {
    const counts = new Map();
    const days = new Set();
    const weekdays = new Set();
    const daysOf = new Map(); // minute -> the weekdays it was used on
    for (const c of list) {
      for (const p of postsOf(c)) {
        const ms = Date.parse(p.scheduledAt || '');
        if (p.radarReplyTo || !Number.isFinite(ms) || (lane && !p.platforms?.includes(lane)) || !use(p)) continue;
        const w = wallClock(ms, zone);
        // The parts of a thread go out together: one use of the time, not one per part.
        if (roots.get(slotKey(c.id, p.id)) === slotKey(c.id, p.id)) counts.set(w.hh * 60 + w.mm, (counts.get(w.hh * 60 + w.mm) || 0) + 1);
        days.add(`${w.y}-${w.m}-${w.d}`);
        weekdays.add(w.wd);
        const m = w.hh * 60 + w.mm;
        daysOf.set(m, (daysOf.get(m) || new Set()).add(w.wd));
      }
    }
    const every = [...counts.keys()].sort((a, b) => a - b);
    const repeated = every.filter((m) => counts.get(m) > 1);
    return { every, repeated, days, weekdays, daysOf };
  };
  const readTimes = (list, zone, lane) => {
    const { every, repeated, days, weekdays, daysOf } = countTimes(list, zone, lane);
    return {
      times: postingTimes !== 'all' && repeated.length ? repeated : every,
      weekdays: days.size >= 7 && weekdays.size < 7 ? weekdays : null,
      daysOf: days.size >= 7 ? daysOf : null, // a week of posts says on which days each time is used
    };
  };
  const firstMinute = minuteOfDay(TIME_OF_DAY_RE.test(firstTime) ? firstTime : FIRST_TIME_DEFAULT);
  const counting = () => campaigns.filter((c) => c.active !== false && c.internal !== true);
  const timesMemo = new Map();
  // The posting times: { times (minutes of the day), weekdays (Set or null), source }.
  const timesOf = (campaignId = null) => {
    if (!timesMemo.has(campaignId)) {
      const zone = zoneOf(campaignId);
      const own = byCampaign.has(campaignId) ? readTimes([byCampaign.get(campaignId)], zone) : { times: [] };
      let out = own.times.length ? { ...own, source: 'campaign' } : null;
      if (!out) {
        const project = readTimes(counting(), zone);
        if (project.times.length) out = { ...project, source: 'project' };
      }
      if (!out) {
        out = { times: [firstMinute], weekdays: null, source: 'first' };
      }
      timesMemo.set(campaignId, out);
    }
    return timesMemo.get(campaignId);
  };

  // ---------- times per network (only with `fixed`) ----------

  const laneMemo = new Map();
  // The times of one network: { rows: Map(minute -> Set of weekdays), source }. source 'fixed' = his
  // own; an empty map = he took the last one away, so this network has no slot at all.
  const laneTimes = (campaignId, lane) => {
    const memo = JSON.stringify([byCampaign.has(campaignId) ? campaignId : null, lane]);
    if (!laneMemo.has(memo)) {
      const zone = zoneOf(campaignId);
      const own = byCampaign.has(campaignId) && lane ? [byCampaign.get(campaignId)] : null;
      const set = lane && Object.hasOwn(fixed.times || {}, lane) ? fixed.times[lane] : null;
      const rowsOf = ({ times, daysOf }) => new Map(times.map((m) => [m, daysOf?.get(m) || new Set(DAYS.keys())]));
      // A campaign keeps other times only where it really has some: one that two of its posts went out
      // at. Planned ones do not count, or a time he takes away would come back through them.
      const keeps = set && fixed.campaignTimes === true && own && countTimes(own, zone, lane, (p) => p.status === 'posted').repeated.some((m) => !Object.hasOwn(set, clockOf(m)));
      let out = null;
      if (set && !keeps) {
        const rows = Object.entries(set).map(([time, days]) => [minuteOfDay(time), new Set(days.map((d) => DAYS.indexOf(d)))]);
        out = { rows: new Map(rows.sort((a, b) => a[0] - b[0])), source: 'fixed' };
      }
      for (const [list, source] of [[own, 'campaign'], [lane && counting(), 'project']]) {
        if (out || !list) continue;
        const guess = readTimes(list, zone, lane);
        if (guess.times.length) out = { rows: rowsOf(guess), source };
      }
      laneMemo.set(memo, out || { rows: rowsOf({ times: [firstMinute] }), source: 'first' });
    }
    return laneMemo.get(memo);
  };
  // The networks of the project: the ones with posts and the ones with fixed times.
  const lanesInUse = () => [...new Set([...Object.keys(fixed.times || {}), ...counting().flatMap((c) => postsOf(c).filter((p) => !p.radarReplyTo).flatMap((p) => p.platforms || []))])];
  // What a post on these networks can take: only the times all of them have, if there is one in the
  // week, else the times of any. A network without posts yet starts at the first time; that is no
  // choice of his, so it does not count beside a network that has times.
  const offerMemo = new Map();
  const offerOf = (campaign, platforms) => {
    const memo = JSON.stringify([campaign, platforms]);
    if (!offerMemo.has(memo)) {
      const lanes = platforms.length ? [...new Set(platforms)] : lanesInUse();
      const all = (lanes.length ? lanes : [null]).map((lane) => ({ lane, ...laneTimes(campaign, lane) }));
      const some = all.filter((l) => l.rows.size);
      const real = some.filter((l) => l.source !== 'first');
      const use = real.length ? real : some;
      const any = platforms.length ? some.filter((l) => !use.includes(l)).map((l) => l.lane) : []; // fine with every time
      const at = (wd) => {
        const by = new Map();
        for (const l of use) for (const [minute, days] of l.rows) if (days.has(wd)) by.set(minute, [...(by.get(minute) || []), l]);
        return [...by].sort((a, b) => a[0] - b[0]);
      };
      const week = DAYS.map((_, wd) => at(wd));
      const shared = platforms.length > 0 && some.length === all.length && week.some((day) => day.some(([, ls]) => ls.length === use.length));
      offerMemo.set(memo, {
        first: use.length > 0 && !real.length,
        empty: !week.some((day) => day.length),
        any,
        week: week.map((day) => day.filter(([, ls]) => !shared || ls.length === use.length)),
        source: ['fixed', 'campaign', 'project'].find((x) => use.some((l) => l.source === x)) || (use.length ? 'first' : 'fixed'),
      });
    }
    return offerMemo.get(memo);
  };
  // The networks of `ls` that can use this instant. A post stands on all its networks at once, so one
  // taken network takes the time from all of them; without a post each network counts for itself.
  const freeOn = (ls, platforms, at, exclude) => {
    const names = ls.map((l) => l.lane).filter(Boolean);
    if (platforms.length || !names.length) return holders(platforms, at, exclude).length ? null : names;
    const free = names.filter((lane) => !holders([lane], at, exclude).length);
    return free.length ? free : null;
  };
  const sourceIn = (ls) => ['fixed', 'campaign', 'project'].find((x) => ls.some((l) => l.source === x)) || 'first';

  // Every post at that minute that shares a network. No platforms = any post at all.
  const holders = (platforms, ms, exclude = new Set()) => [...(minutes.get(minuteOf(ms))?.values() || [])]
    .filter((e) => !exclude.has(e.key) && (!platforms?.length || e.lanes.some((l) => platforms.includes(l))));

  const instant = (date, minute, zone) => zonedInstant({ ...date, hh: Math.floor(minute / 60), mm: minute % 60 }, zone);
  const dateAt = (base, day) => {
    const date = new Date(base + day * DAY_MS);
    return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), wd: date.getUTCDay() };
  };

  // The next free slot: { at, source } or null when `horizonDays` are full. `after` (ms) asks for a
  // slot strictly later than that, the way out of a clash is forwards.
  const next = ({ campaign = null, platforms = [], exclude = new Set(), after = null, horizonDays = SLOT_HORIZON_DAYS } = {}) => {
    const zone = zoneOf(campaign);
    if (fixed) return nextFixed({ campaign, platforms, exclude, after, horizonDays, zone });
    const { times, weekdays, source } = timesOf(campaign);
    const from = Math.max(now, Number.isFinite(after) ? after : now);
    const start = wallClock(from, zone);
    const base = Date.UTC(start.y, start.m - 1, start.d);
    for (let day = 0; day <= horizonDays; day += 1) {
      const date = dateAt(base, day);
      if (weekdays && !weekdays.has(date.wd)) continue;
      for (const minute of times) {
        const at = instant(date, minute, zone);
        if (at < now + SLOT_MIN_LEAD_MS || (Number.isFinite(after) && at <= after)) continue;
        // A project without any post starts tomorrow, not in twenty minutes.
        if (source === 'first' && !Number.isFinite(after)) {
          const w = wallClock(now, zone);
          if (date.y === w.y && date.m === w.m && date.d === w.d) continue;
        }
        if (holders(platforms, at, exclude).length) continue;
        return { at: new Date(at).toISOString(), source };
      }
    }
    return null;
  };

  // The same with times per network: { at, source, networks, full? }. networks = whose time it is,
  // full = every time of the days before is taken.
  const nextFixed = ({ campaign, platforms, exclude, after, horizonDays, zone }) => {
    const offer = offerOf(campaign, platforms);
    const ahead = Number.isFinite(after);
    const start = wallClock(Math.max(now, ahead ? after : now), zone);
    const base = Date.UTC(start.y, start.m - 1, start.d);
    let skipped = false;
    for (let day = 0; day <= horizonDays && !offer.empty; day += 1) {
      const date = dateAt(base, day);
      if (day === 0 && offer.first && !ahead) continue;
      for (const [minute, ls] of offer.week[date.wd]) {
        const at = instant(date, minute, zone);
        if (at < now + SLOT_MIN_LEAD_MS || (ahead && at <= after)) continue;
        const networks = freeOn(ls, platforms, at, exclude);
        if (!networks) { skipped = true; continue; }
        return { at: new Date(at).toISOString(), source: sourceIn(ls.filter((l) => !l.lane || networks.includes(l.lane))), networks: [...networks, ...offer.any], ...(skipped && !ahead && at > now + FULL_AFTER_DAYS * DAY_MS ? { full: true } : {}) };
      }
    }
    return null;
  };

  // The next time this wall-clock minute is free on all these networks, within `days` days, or null.
  // Where a network of `keep` has a time of its own in the same half hour, that one is meant, on its
  // weekdays: 17:34 is never offered beside his 17:30.
  const nextAt = ({ minute, campaign = null, platforms, keep = [], exclude = new Set(), days = 14 }) => {
    const zone = zoneOf(campaign);
    const start = wallClock(now, zone);
    const own = fixed ? keep.map((lane) => laneTimes(campaign, lane)).filter((l) => l.source !== 'first').flatMap((l) => [...l.rows]).filter(([m]) => timeBin(m) === timeBin(minute)).sort((a, b) => a[0] - b[0]) : [];
    for (let day = 0; day <= days; day += 1) {
      const date = dateAt(Date.UTC(start.y, start.m - 1, start.d), day);
      for (const m of own.length ? own.filter(([, on]) => on.has(date.wd)).map(([x]) => x) : [minute]) {
        const at = instant(date, m, zone);
        if (at >= now + SLOT_MIN_LEAD_MS && at <= now + days * DAY_MS && !holders(platforms, at, exclude).length) return new Date(at).toISOString();
      }
    }
    return null;
  };

  // The posting times of `days` days from `date` ({ y, m, d } in the campaign's zone) that are
  // still ahead: [{ at, day, taken }]. taken = the first post that holds it, or null. `strict`
  // leaves out the days the campaign never uses and the times too close to reach, for a week view.
  const slotsOf = ({ date, days = 1, campaign = null, platforms = [], exclude = new Set(), strict = false }) => {
    const zone = zoneOf(campaign);
    const base = Date.UTC(date.y, date.m - 1, date.d);
    const out = [];
    if (fixed) {
      const { week } = offerOf(campaign, platforms);
      for (let i = 0; i < days; i += 1) {
        const d = dateAt(base, i);
        for (const [minute, ls] of week[d.wd]) {
          const at = instant(d, minute, zone);
          if (at < now + (strict ? SLOT_MIN_LEAD_MS : 60_000)) continue;
          const networks = freeOn(ls, platforms, at, exclude);
          const e = networks ? null : holders(platforms.length ? platforms : ls.map((l) => l.lane).filter(Boolean), at, exclude)[0];
          out.push({
            at: new Date(at).toISOString(),
            networks: networks || ls.map((l) => l.lane).filter(Boolean),
            taken: e ? { campaign: e.campaign, postId: e.postId, title: e.label, platforms: platforms.length ? e.lanes.filter((l) => platforms.includes(l)) : e.lanes } : null,
          });
        }
      }
      return out;
    }
    const { times, weekdays } = timesOf(campaign);
    for (let i = 0; i < days; i += 1) {
      const d = dateAt(base, i);
      if (strict && weekdays && !weekdays.has(d.wd)) continue;
      for (const minute of times) {
        const at = instant(d, minute, zone);
        if (at < now + (strict ? SLOT_MIN_LEAD_MS : 60_000)) continue;
        const e = holders(platforms, at, exclude)[0];
        out.push({
          at: new Date(at).toISOString(),
          taken: e ? { campaign: e.campaign, postId: e.postId, title: e.label, platforms: platforms.length ? e.lanes.filter((l) => platforms.includes(l)) : e.lanes } : null,
        });
      }
    }
    return out;
  };

  // All parts of the thread a post belongs to (itself included), as keys.
  const threadOf = (key) => {
    const root = roots.get(key);
    if (!root) return [key];
    const parts = [];
    for (const [k, r] of roots) if (r === root) parts.push(k);
    return parts;
  };

  // The posts that share a network and a minute with this one. Parts of one thread do not clash,
  // nor does a pair the owner kept, nor a time that is over.
  const clashesOf = (key, kept = {}) => {
    const e = entries.get(key);
    if (!e || e.ms < now) return [];
    return holders(e.lanes, e.ms, new Set([key]))
      .filter((o) => o.thread !== e.thread && !kept[keptKey(key, o.key, e.ms)])
      .map((o) => ({ campaign: o.campaign, postId: o.postId, title: o.label, approval: o.approval, platforms: o.lanes.filter((l) => e.lanes.includes(l)) }));
  };
  // Only the posts that clash: Map(key -> clashes).
  const allClashes = (kept = {}) => {
    const out = new Map();
    for (const at of minutes.values()) {
      if (at.size < 2) continue;
      for (const key of at.keys()) {
        const list = clashesOf(key, kept);
        if (list.length) out.set(key, list);
      }
    }
    return out;
  };

  // His fixed times leave these networks without any slot at all.
  const noTimes = (campaign, platforms) => Boolean(fixed) && offerOf(campaign, platforms).empty;
  return { next, nextAt, noTimes, slotsOf, laneTimes, offerOf, holders, put, remove, timesOf, zoneOf, threadOf, clashesOf, allClashes, entry: (key) => entries.get(key) || null };
}

// ---------- moving many ----------

// Where each of these posts goes, in the order they stand today. Nothing is written.
//   mode 'next'  : each to the next free slot (after its own time with `forward`, the way out of a clash)
//   mode 'days'  : the same time of day, `days` later
//   mode 'date'  : the same time of day, on `date` (YYYY-MM-DD)
// For days and date a taken minute sends the post to the next free slot after it (`spread`).
// The parts of a thread move together, also the ones that were not picked.
// Returns { moves: [{ campaign, postId, scheduledAt, spread }], skipped: [{ campaign, postId, reason }] },
// reason: unknown | posted | radar | past | full.
export function planMoves(campaigns, posts, { mode = 'next', days = 0, date = null, forward = false, horizonDays = SLOT_HORIZON_DAYS, stays = () => false, now = Date.now(), ...settings } = {}) {
  const book = slotBook(campaigns, { now, ...settings });
  const raw = new Map();
  for (const c of campaigns) for (const p of c.posts || []) if (p && typeof p === 'object') raw.set(slotKey(c.id, p.id), { campaign: c.id, post: p });
  const moves = [];
  const skipped = [];
  const skip = (campaign, postId, reason) => skipped.push({ campaign, postId, reason });
  const groups = [];
  const seen = new Set();
  // The same time of day on another date, in the campaign's zone.
  const targetOf = (campaign, ms) => {
    const zone = book.zoneOf(campaign);
    const from = wallClock(ms, zone);
    let ymd;
    if (mode === 'date') {
      const [y, m, d] = String(date).split('-').map(Number);
      ymd = { y, m, d };
    } else {
      const day = new Date(Date.UTC(from.y, from.m - 1, from.d) + days * DAY_MS);
      ymd = { y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate() };
    }
    return zonedInstant({ ...ymd, hh: from.hh, mm: from.mm }, zone);
  };
  for (const { campaign, postId } of posts) {
    const key = slotKey(campaign, postId);
    if (seen.has(key)) continue;
    seen.add(key);
    const hit = raw.get(key);
    const ms = Date.parse(hit?.post.scheduledAt || '');
    if (!hit) { skip(campaign, postId, 'unknown'); continue; }
    if (hit.post.status === 'posted') { skip(campaign, postId, 'posted'); continue; }
    if (hit.post.radarReplyTo) { skip(campaign, postId, 'radar'); continue; }
    const parts = book.threadOf(key).filter((k) => raw.get(k).post.status !== 'posted' && !stays(raw.get(k).post));
    parts.forEach((k) => seen.add(k));
    let target = null;
    if (mode !== 'next') {
      target = Number.isFinite(ms) ? targetOf(campaign, ms) : NaN;
      if (!(target > now)) {
        parts.forEach((k) => skip(campaign, raw.get(k).post.id, 'past'));
        continue;
      }
    }
    groups.push({ campaign, parts, ms, target });
  }
  groups.sort((x, y) => (Number.isFinite(x.ms) ? x.ms : Infinity) - (Number.isFinite(y.ms) ? y.ms : Infinity));
  const own = new Map(groups.flatMap((g) => g.parts.map((k) => [k, book.entry(k)])));
  const full = new Set();
  let placed;
  // Posts that are about to leave hold nothing, until they stand at their new time. One that finds
  // no slot does not leave after all: it takes its place back, and the others are placed again.
  for (let again = true; again;) {
    again = false;
    placed = new Map();
    for (const k of own.keys()) book.remove(k);
    for (const g of full) for (const k of g.parts) if (own.get(k)) book.put(own.get(k));
    for (const g of groups) {
      if (full.has(g)) continue;
      const platforms = [...new Set(g.parts.flatMap((k) => raw.get(k).post.platforms || []))];
      let at = g.target;
      if (at === null || book.holders(platforms, at).length) {
        const after = at ?? (forward && Number.isFinite(g.ms) ? g.ms : null);
        const slot = book.next({ campaign: g.campaign, platforms, after, horizonDays });
        if (!slot) { full.add(g); again = true; break; }
        at = Date.parse(slot.at);
      }
      placed.set(g, at);
      // A paused post keeps its place in the order too, so two of them never land on one minute.
      for (const k of g.parts) {
        const { campaign, post } = raw.get(k);
        book.put({ campaign, postId: post.id, lanes: post.platforms || [], ms: at, label: postLabel(post), approval: post.approval });
      }
    }
  }
  for (const g of groups) {
    for (const k of g.parts) {
      const { campaign, post } = raw.get(k);
      if (full.has(g)) skip(campaign, post.id, 'full');
      else moves.push({ campaign, postId: post.id, scheduledAt: new Date(placed.get(g)).toISOString(), ...(g.target !== null && placed.get(g) !== g.target ? { spread: true } : {}) });
    }
  }
  return { moves, skipped };
}
