// Approving a late post (owner decision 19.11.2026, P1).
//
// On 19.11.2026 a LinkedIn post was approved 3 h 47 min after its slot, and the scheduler
// sent it 44 s later without a word. Approving a post whose slot has passed is now a
// decision with three answers, set per project in posting.lateApproval:
//   - 'ask' (the default): the approve is refused with code late_choice until the caller
//     says which one it wants. The Studio turns the refusal into a small inline choice;
//     an agent relays it to the owner and calls approve_post again with `late`.
//   - 'now': approve and keep the past slot, so the scheduler sends it on its next tick.
//   - 'next-slot': approve and move the post to the campaign's next free slot.
// An explicit `late` on the call always wins over the setting. Exception: a post a platform
// already holds as natively scheduled never moves here (setApproval): the refusal then offers
// only 'now', with nextSlot null, whatever the setting or the caller.
//
// Pure: no I/O, no config reads. lib/writes.mjs setApproval is the one caller.

export const LATE_APPROVAL_VALUES = Object.freeze(['ask', 'now', 'next-slot']);
export const LATE_CHOICES = Object.freeze(['now', 'next-slot']);
export const LATE_APPROVAL_DEFAULT = 'ask';

// A slot that passed less than a minute ago is not "late": the scheduler ticks every 60 s,
// so an approve right at the slot lands on time anyway and should never ask.
export const LATE_TOLERANCE_MS = 60_000;

// A next slot must leave the owner a moment to undo the move, and the scheduler a tick.
export const NEXT_SLOT_MIN_LEAD_MS = 15 * 60_000;

// How far ahead the next free slot is searched. A campaign with no free cadence slot in
// this window falls back to the post's own time of day on the first day after now.
export const NEXT_SLOT_HORIZON_DAYS = 60;

// The posts whose slot is part of the question. A Radar reply keeps its own contract
// (lib/writes.mjs setApproval moves a late reply to 5 minutes after the approval), a
// parked post has no due clock, and a posted post is done.
export function lateMinutes(post, now = Date.now()) {
  if (!post || post.radarReplyTo) return 0;
  if (post.status === 'posted') return 0;
  if (post.executionMode && post.executionMode !== 'fully-scheduled') return 0;
  const due = Date.parse(post.scheduledAt || '');
  if (!Number.isFinite(due)) return 0;
  const late = now - due;
  return late > LATE_TOLERANCE_MS ? Math.round(late / 60_000) : 0;
}

export function isLateApproval(post, now = Date.now()) {
  return lateMinutes(post, now) > 0;
}

// Which answer applies. `explicit` is the call's own `late` ('now' | 'next-slot' | null),
// `setting` is posting.lateApproval, `interactive` is false for a caller that cannot answer
// a question (the auto-approve policy, a client signing through the review link): those
// never get the refusal, and 'ask' resolves to 'next-slot' for them, so nothing they
// approve can go out late without a person choosing it. Returns 'now' | 'next-slot' | 'ask'.
export function resolveLateChoice({ explicit = null, setting = LATE_APPROVAL_DEFAULT, interactive = true } = {}) {
  if (LATE_CHOICES.includes(explicit)) return explicit;
  const s = LATE_APPROVAL_VALUES.includes(setting) ? setting : LATE_APPROVAL_DEFAULT;
  if (s === 'ask' && !interactive) return 'next-slot';
  return s;
}

// ---------- wall-clock helpers (no dependency; Intl only) ----------

function validZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    return 'UTC';
  }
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
// first occurrence.
export function zonedInstant({ y, m, d, hh, mm }, timeZone = 'UTC') {
  const zone = validZone(timeZone);
  const asUtc = Date.UTC(y, m - 1, d, hh, mm);
  const offsetAt = (ms) => {
    const w = wallClock(ms, zone);
    return Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm) - Math.floor(ms / 60_000) * 60_000;
  };
  let guess = asUtc - offsetAt(asUtc);
  const second = asUtc - offsetAt(guess);
  if (second !== guess) guess = Math.min(guess, second);
  return guess;
}

// ---------- next free slot ----------

// The campaign's cadence is the set of wall-clock times its posts are scheduled at (in the
// campaign's zone). There is no slot grid in a plan (scheduledAt is free-form), so the times
// the campaign already uses ARE its grid: the next free slot is the earliest of those times,
// on any coming day, that is at least NEXT_SLOT_MIN_LEAD_MS away and not already taken by
// another live post of the campaign on a platform this post shares. When the campaign spans
// at least a week of days, its weekdays count too (a Mon-Fri launch never moves a post onto
// a Saturday). A campaign of one post has its own time as its cadence: same time, next day.
//
// `posts` are the campaign's raw plan posts (this post included or not; it is skipped).
// Returns an ISO string.
export function nextFreeSlot({ post, posts = [], now = Date.now(), timeZone = 'UTC' } = {}) {
  const zone = validZone(timeZone);
  const mine = new Set(Array.isArray(post?.platforms) ? post.platforms : []);
  const live = (p) => p && p.id !== post?.id && !p.radarReplyTo && p.approval !== 'rejected'
    && p.status !== 'posted' && Number.isFinite(Date.parse(p.scheduledAt || ''));
  const cadencePosts = posts.filter((p) => p && !p.radarReplyTo && Number.isFinite(Date.parse(p.scheduledAt || '')));
  const times = new Set();
  const days = new Set();
  const weekdays = new Set();
  for (const p of [...cadencePosts, post].filter(Boolean)) {
    const ms = Date.parse(p.scheduledAt || '');
    if (!Number.isFinite(ms)) continue;
    const w = wallClock(ms, zone);
    times.add(w.hh * 60 + w.mm);
    days.add(`${w.y}-${w.m}-${w.d}`);
    weekdays.add(w.wd);
  }
  const ownMs = Date.parse(post?.scheduledAt || '');
  if (!times.size) {
    const fallback = now + NEXT_SLOT_MIN_LEAD_MS;
    return new Date(Math.ceil(fallback / 60_000) * 60_000).toISOString();
  }
  const useWeekdays = days.size >= 7 && weekdays.size < 7;
  // Taken = another live post of this campaign on a shared platform at that exact minute.
  const taken = new Set(posts.filter(live)
    .filter((p) => !mine.size || (p.platforms || []).some((x) => mine.has(x)))
    .map((p) => Math.floor(Date.parse(p.scheduledAt) / 60_000)));
  const sorted = [...times].sort((a, b) => a - b);
  const earliest = now + NEXT_SLOT_MIN_LEAD_MS;
  const today = wallClock(now, zone);
  const base = Date.UTC(today.y, today.m - 1, today.d);
  for (let day = 0; day <= NEXT_SLOT_HORIZON_DAYS; day += 1) {
    const date = new Date(base + day * 86_400_000);
    const ymd = { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
    if (useWeekdays && !weekdays.has(date.getUTCDay())) continue;
    for (const minutes of sorted) {
      const at = zonedInstant({ ...ymd, hh: Math.floor(minutes / 60), mm: minutes % 60 }, zone);
      if (at < earliest) continue;
      if (taken.has(Math.floor(at / 60_000))) continue;
      return new Date(at).toISOString();
    }
  }
  // Every cadence slot in the horizon is taken: keep the post's own time of day, first day
  // after now that clears the lead.
  let next = Number.isFinite(ownMs) ? ownMs : earliest;
  while (next < earliest) next += 86_400_000;
  return new Date(next).toISOString();
}
