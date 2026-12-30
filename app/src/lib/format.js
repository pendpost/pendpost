import { AlertTriangle, BadgeCheck, Ban, CalendarClock, Check, CheckCircle, Clock, Copy, OctagonX, PauseCircle, Pencil, PlugZap, RefreshCw, Send, UserRound } from 'lucide-react';
import { getActiveLocale, makeT } from './i18n.js';
// Circular on purpose: postIssue reads format.js helpers and format.js counts postIssue, both
// only inside function bodies (never at module evaluation), which ESM resolves fine.
import { groupIssues, postIssue } from './postIssue.js';

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

// P6 (owner, 19.11.2026): dates and times follow the PROJECT's locale, not the UI language.
// A Swiss project read "Thu, 11/19/26 · 08:47 PM" because its UI language was plain English.
// Three layers, first match wins:
//   1. the Settings override (localStorage, one of DATE_FORMATS);
//   2. the active project's format: posting.locale when it names a region (de-CH), else its
//      language plus the region of the project's time zone (en + Europe/Zurich = en-CH);
//   3. the UI language (English stays en-US), until the project config has loaded.
// dayKey/localDayKey deliberately stay 'sv-SE' (stable ISO day-keys for internal logic).
const DATE_FORMAT_KEY = 'pendpost-date-format';
export const DATE_FORMATS = ['de-CH', 'en-CH', 'en-GB', 'en-US'];
let _dateFormat = 'auto';
let _projectFormat = null;
try {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(DATE_FORMAT_KEY) : null;
  if (DATE_FORMATS.includes(stored)) _dateFormat = stored;
  // The old 12h/24h preference is folded into the format choice (en-US is the 12-hour one).
  if (typeof localStorage !== 'undefined') localStorage.removeItem('pendpost-time-format');
} catch { /* localStorage unavailable (private mode) */ }

export function getDateFormat() { return _dateFormat; }
export function setDateFormat(value) {
  _dateFormat = DATE_FORMATS.includes(value) ? value : 'auto';
  try {
    if (_dateFormat === 'auto') localStorage.removeItem(DATE_FORMAT_KEY);
    else localStorage.setItem(DATE_FORMAT_KEY, _dateFormat);
  } catch { /* ignore */ }
}

// The region a project's time zone sits in, for the zones pendpost's projects use. A zone
// that is not listed gives no region, and the language alone decides.
const ZONE_REGION = {
  'Europe/Zurich': 'CH', 'Europe/Busingen': 'CH', 'Europe/Vaduz': 'LI', 'Europe/Berlin': 'DE',
  'Europe/Vienna': 'AT', 'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR',
  'Europe/Rome': 'IT', 'Europe/Madrid': 'ES', 'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE',
  'Europe/Luxembourg': 'LU', 'America/New_York': 'US', 'America/Chicago': 'US',
  'America/Denver': 'US', 'America/Los_Angeles': 'US', 'America/Phoenix': 'US',
  'America/Toronto': 'CA', 'Australia/Sydney': 'AU',
};
const supported = (tag) => {
  try { return Intl.DateTimeFormat.supportedLocalesOf([tag]).length > 0; } catch { return false; }
};

// The format locale a project implies (layer 2 above). Pure, so Settings can show it.
export function projectDateLocale(locale, timeZone) {
  const tag = typeof locale === 'string' && locale.trim() ? locale.trim() : 'en';
  if (tag.includes('-')) return supported(tag) ? tag : 'en-US';
  const region = ZONE_REGION[timeZone];
  if (region && supported(`${tag}-${region}`)) return `${tag}-${region}`;
  return tag === 'en' || !supported(tag) ? 'en-US' : tag;
}

// Called by the app shell with the active project's posting config on every render, so the
// plain formatters below read it without a hook. null before the config has loaded.
export function setProjectDateFormat(locale, timeZone) {
  _projectFormat = locale || timeZone ? projectDateLocale(locale, timeZone) : null;
}

// P4 (owner, 19.11.2026): a published post reads the time it actually WENT OUT (postedAt),
// not its slot: the German post read "05:00 PM · Published" and went out at 20:47. The overdue
// grace (posting.overdueGraceSeconds, default 90s, lib/plans.mjs) is the tolerance: a post
// that went out later than that past its slot wears a small "late" mark. App sets the grace
// from the project config, like the date format above.
let _overdueGraceMs = 90 * 1000;
export function setOverdueGraceSeconds(seconds) {
  const n = Number(seconds);
  _overdueGraceMs = Number.isFinite(n) && n >= 0 ? n * 1000 : 90 * 1000;
}

// When a published post went out: postedAt, else its slot (an older post with no stamp).
export function sentAt(post) {
  return post?.postedAt || post?.scheduledAt || null;
}

// Whole minutes a published post went out after its slot, or 0 when it was on time (within
// the grace) or either stamp is missing.
export function minutesLate(post) {
  const posted = Date.parse(post?.postedAt || '');
  const slot = Date.parse(post?.scheduledAt || '');
  if (Number.isNaN(posted) || Number.isNaN(slot)) return 0;
  const late = posted - slot;
  if (!(late > _overdueGraceMs)) return 0;
  return Math.max(1, Math.round(late / 60000));
}

// The UI language as an Intl tag: for words, not formats (relative times like "2 hours ago").
export function uiLocale() {
  const l = getActiveLocale();
  return l && l !== 'en' ? l : 'en-US';
}

export function dateLocale() {
  if (_dateFormat !== 'auto') return _dateFormat;
  return _projectFormat || uiLocale();
}

// YYYY-MM-DD of an ISO timestamp, rendered in the configured time zone.
export function dayKey(iso) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date(iso));
}

// Planner card accent style: how a card that needs action is flagged - a thin
// colored bar down the left edge ('bar', the default) or a soft tinted band behind
// the status row ('strip'). A client-side display preference (localStorage), synced
// in-module and persisted, mirroring the time-format pattern. Settled cards are
// unaffected either way - the accent only ever decorates an attention card.
const CARD_ACCENT_KEY = 'pendpost-card-accent';
let _cardAccent = 'bar';
try {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(CARD_ACCENT_KEY) : null;
  if (stored === 'bar' || stored === 'strip') _cardAccent = stored;
} catch { /* localStorage unavailable (private mode) */ }

export function getCardAccent() { return _cardAccent; }
export function setCardAccent(value) {
  _cardAccent = value === 'strip' ? 'strip' : 'bar';
  try {
    if (_cardAccent === 'bar') localStorage.removeItem(CARD_ACCENT_KEY);
    else localStorage.setItem(CARD_ACCENT_KEY, _cardAccent);
  } catch { /* ignore */ }
}

// Planner Week-view density: 'comfortable' (the default big PostCard with cover +
// caption) or 'compact' (the small chip, so a busy day stays scannable). A client-side
// display preference (localStorage), synced in-module and persisted, mirroring the
// card-accent pattern above. Only the Week view reads it; Month is always compact.
const PLANNER_DENSITY_KEY = 'pendpost-planner-density';
let _plannerDensity = 'comfortable';
try {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(PLANNER_DENSITY_KEY) : null;
  if (stored === 'comfortable' || stored === 'compact') _plannerDensity = stored;
} catch { /* localStorage unavailable (private mode) */ }

export function getPlannerDensity() { return _plannerDensity; }
export function setPlannerDensity(value) {
  _plannerDensity = value === 'compact' ? 'compact' : 'comfortable';
  try {
    if (_plannerDensity === 'comfortable') localStorage.removeItem(PLANNER_DENSITY_KEY);
    else localStorage.setItem(PLANNER_DENSITY_KEY, _plannerDensity);
  } catch { /* ignore */ }
}

// "Free slots in the week" (planner "..." menu and Settings): per viewer, off by default.
const WEEK_SLOTS_KEY = 'pendpost.weekSlots';
export function getWeekSlots() {
  try { return localStorage.getItem(WEEK_SLOTS_KEY) === '1'; } catch { return false; }
}
export function setWeekSlots(on) {
  try {
    if (on) localStorage.setItem(WEEK_SLOTS_KEY, '1');
    else localStorage.removeItem(WEEK_SLOTS_KEY);
  } catch { /* private mode - ignore */ }
}

// Planner "Needs you" tray fold (UX round 10): the owner can hide the tray, and the planner
// header then carries one needs-you icon that opens it again. Per viewer (localStorage), like
// the density above. ONE key holds both facts: '0' when the owner opened it, or the JSON list
// of cause keys that were in view when they folded it, so the header icon can tell a NEW
// cause (a dot) from one the owner already chose to put away. null = no choice yet (the
// caller picks the default: folded on a phone, open elsewhere).
const TRAY_COLLAPSED_KEY = 'pendpost-tray-collapsed';

// null (no choice yet), false (open), or the cause keys seen when it was folded.
export function getTrayCollapsed() {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_COLLAPSED_KEY) : null;
    if (stored === null || stored === undefined) return null;
    if (stored === '0') return false;
    const seen = JSON.parse(stored);
    return Array.isArray(seen) ? seen.filter((k) => typeof k === 'string') : null;
  } catch { return null; /* localStorage unavailable, or a hand-edited value */ }
}
export function setTrayCollapsed(collapsed, seenKeys = []) {
  try {
    localStorage.setItem(TRAY_COLLAPSED_KEY, collapsed ? JSON.stringify(seenKeys) : '0');
  } catch { /* ignore */ }
}

// The Needs you tray's own view (owner's pick 12.12.2026, the tray gear): where the agent's
// sentence sits on a failure line ('name' = in place of the post name, the default; 'line' = on
// a second line under the reason; 'chip' = behind a neutral "Why" chip) and whether each line
// shows the copy-prompt glyph (default shown). Per viewer (localStorage), synced in-module and
// persisted like the planner density; every reader re-renders through subscribeTrayView.
const TRAY_VIEW_KEY = 'pendpost-tray-view';
export const TRAY_PLACEMENTS = Object.freeze(['name', 'line', 'chip']);
export const TRAY_VIEW_DEFAULT = Object.freeze({ placement: 'name', glyph: true });
const trayViewListeners = new Set();
function readTrayView(raw) {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return {
      placement: TRAY_PLACEMENTS.includes(v?.placement) ? v.placement : TRAY_VIEW_DEFAULT.placement,
      glyph: typeof v?.glyph === 'boolean' ? v.glyph : TRAY_VIEW_DEFAULT.glyph,
    };
  } catch { return { ...TRAY_VIEW_DEFAULT }; }
}
let _trayView = { ...TRAY_VIEW_DEFAULT };
try {
  _trayView = readTrayView(typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_VIEW_KEY) : null);
} catch { /* localStorage unavailable (private mode) */ }
export function getTrayView() { return _trayView; }
// A partial patch; null resets to the defaults ("Back to default").
export function setTrayView(patch) {
  _trayView = patch === null ? { ...TRAY_VIEW_DEFAULT } : readTrayView(JSON.stringify({ ..._trayView, ...patch }));
  try {
    if (_trayView.placement === TRAY_VIEW_DEFAULT.placement && _trayView.glyph === TRAY_VIEW_DEFAULT.glyph) localStorage.removeItem(TRAY_VIEW_KEY);
    else localStorage.setItem(TRAY_VIEW_KEY, JSON.stringify(_trayView));
  } catch { /* ignore */ }
  trayViewListeners.forEach((fn) => fn());
}
export function subscribeTrayView(fn) {
  trayViewListeners.add(fn);
  return () => trayViewListeners.delete(fn);
}

// "Keep the plan" (the agent said wait): the owner puts ONE failure line away until its retry
// time, per viewer. { [lineKey]: { until: iso, fingerprint } }. The line comes back at `until`, or
// at once when a NEW failure (another fingerprint) arrives on it. Synced in-module like the view.
const TRAY_SNOOZE_KEY = 'pendpost-tray-snoozes';
const snoozeListeners = new Set();
let _traySnoozes = {};
try {
  const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(TRAY_SNOOZE_KEY) : null;
  const v = raw ? JSON.parse(raw) : null;
  if (v && typeof v === 'object' && !Array.isArray(v)) _traySnoozes = v;
} catch { /* localStorage unavailable, or a hand-edited value */ }
export function getTraySnoozes() { return _traySnoozes; }
function writeTraySnoozes(next) {
  _traySnoozes = next;
  try {
    if (Object.keys(next).length) localStorage.setItem(TRAY_SNOOZE_KEY, JSON.stringify(next));
    else localStorage.removeItem(TRAY_SNOOZE_KEY);
  } catch { /* ignore */ }
  snoozeListeners.forEach((fn) => fn());
}
export function snoozeTrayLine(key, { until, fingerprint = null }) {
  // Expired entries go on every write, so the store never grows past the lines in view.
  const now = Date.now();
  const kept = Object.fromEntries(Object.entries(_traySnoozes).filter(([, s]) => Date.parse(s?.until || '') > now));
  writeTraySnoozes({ ...kept, [key]: { until, fingerprint } });
}
export function unsnoozeTrayLine(key) {
  if (!(key in _traySnoozes)) return;
  const { [key]: _gone, ...rest } = _traySnoozes; // eslint-disable-line no-unused-vars
  writeTraySnoozes(rest);
}
export function subscribeTraySnoozes(fn) {
  snoozeListeners.add(fn);
  return () => snoozeListeners.delete(fn);
}

// Sidebar rail width in px: a client-side display preference (localStorage), synced
// in-module and persisted, mirroring the card-accent pattern above. The rail is a
// fixed 240px drawer below lg, so this only ever applies to the desktop rail; the
// resizer that writes it is hidden there. Bounds are static on purpose: the rail
// only exists at >= 1024px, so SIDEBAR_WIDTH_MAX can never squeeze the main column.
const SIDEBAR_WIDTH_KEY = 'pendpost-sidebar-width';
export const SIDEBAR_WIDTH_DEFAULT = 240;
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 400;

// Clamp to the valid range, rejecting anything non-numeric. A hand-edited or stale
// key falls back to the default rather than laying out the app from garbage.
export function clampSidebarWidth(value) {
  // Number(null) is 0 and Number('') is 0 - both finite, both would silently clamp to
  // the minimum instead of falling back. Only a real number or a numeric string counts.
  const numeric = typeof value === 'number'
    || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
  if (!numeric) return SIDEBAR_WIDTH_DEFAULT;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, n));
}

let _sidebarWidth = SIDEBAR_WIDTH_DEFAULT;
try {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(SIDEBAR_WIDTH_KEY) : null;
  if (stored !== null && stored !== '' && Number.isFinite(Number(stored))) _sidebarWidth = clampSidebarWidth(stored);
} catch { /* localStorage unavailable (private mode) */ }

export function getSidebarWidth() { return _sidebarWidth; }
export function setSidebarWidth(value) {
  _sidebarWidth = clampSidebarWidth(value);
  try {
    if (_sidebarWidth === SIDEBAR_WIDTH_DEFAULT) localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    else localStorage.setItem(SIDEBAR_WIDTH_KEY, String(_sidebarWidth));
  } catch { /* ignore */ }
}

// Push the current width onto documentElement as --sidebar-w, which Tailwind's
// `w-sidebar` utility reads. Kept here so the drag path can write the var straight
// from a pointermove without a React render.
export function applySidebarWidth(value) {
  const px = clampSidebarWidth(value);
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--sidebar-w', `${px}px`);
  }
  return px;
}

// The hour12 override for a resolved format locale: only en-US keeps its 12-hour clock,
// every other format is 24-hour (owner rule: German is always 24-hour).
function hour12For(loc) {
  return loc === 'en-US' ? {} : { hour12: false };
}

// The ONE post-date comparator. Four copies of
// `Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)` were inline across Planner
// and Freigaben, and adding a direction to one of them would have made a fifth.
//
// Sorts on scheduledAt, the date the cards actually SHOW, so a reader can re-derive the
// order from the screen. `dir` is 1 for oldest-first, -1 for newest-first.
//
// An undated post sorts LAST in BOTH directions: it is not "the newest", and flipping
// the direction must not float it to the top. That is why the missing check sits outside
// the direction multiplier rather than relying on a '9999' sentinel string.
export function comparePostDate(a, b, dir = 1) {
  const ta = Date.parse(a?.scheduledAt || '');
  const tb = Date.parse(b?.scheduledAt || '');
  const aMissing = Number.isNaN(ta);
  const bMissing = Number.isNaN(tb);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return dir * (ta - tb);
}

export function fmtTime(iso) {
  const loc = dateLocale();
  return new Intl.DateTimeFormat(loc, { timeZone: TZ, hour: '2-digit', minute: '2-digit', ...hour12For(loc) }).format(new Date(iso));
}

// The same moment on another place's clock ("09:00", for "09:00 in New York").
export function fmtTimeIn(iso, timeZone) {
  const loc = dateLocale();
  return new Intl.DateTimeFormat(loc, { timeZone, hour: '2-digit', minute: '2-digit', ...hour12For(loc) }).format(new Date(iso));
}

// The planner List's time column, sized to the clock fmtTime renders: a 12-hour "01:25 PM"
// needs 68px to stay on one line, a 24-hour "13:25" fits the compact 44px. `indent` is the
// column plus the row's 12px gap, so a line under the title starts on the title's edge.
export function timeColumn() {
  const loc = dateLocale();
  const twelve = new Intl.DateTimeFormat(loc, { hour: '2-digit', ...hour12For(loc) }).resolvedOptions().hour12 === true;
  // `indent` starts a List row's own second line (its status line) on the title edge: the
  // selection checkbox slot (w-4) + gap-3, then the time column + gap-3 (planner bulk, package P).
  // Below md it starts under the time instead (just past the checkbox): at 375px the title edge
  // left the reason too narrow and cut "LinkedIn is not connected" to "LinkedIn is not...".
  return twelve ? { col: 'w-[4.25rem]', indent: 'pl-7 md:pl-[6.75rem]' } : { col: 'w-11', indent: 'pl-7 md:pl-[5.25rem]' };
}

// The FULL stamp - every component (weekday + date + time) - as opposed to
// fmtStampShort (no weekday) and fmtTime (time only). "Full" names the component
// set, not the verbosity: it reads "Mi, 22.07.2026 · 09:00", not "Mittwoch, 22. Juli
// 2026 um 09:00", which was too long for the dense rows and pickers that use it.
// Composed from the two helpers below rather than a third Intl.DateTimeFormat, so
// the app can only ever have ONE date style and ONE time style.
//
// The one exception is a post ROW's meta line (Freigaben list rows, cards and group rows):
// fmtRowWhen below reads like speech ("Mo 9. Nov · 17:00", "Mon, Nov 9 · 17:00", "Heute ·
// 17:00") because a reviewer scans a column of rows for WHEN, not for a stamp. It still ends in
// fmtTime, so the time style stays one; the full stamp (fmtFull) rides the row's date tooltip.
// Pickers, the detail panel, exports and tooltips keep fmtFull / fmtStampShort.
export function fmtFull(iso) {
  return `${fmtDayShort(new Date(iso))}, ${fmtStampShort(iso)}`;
}

// Settings shows each date-format choice as it would read: the full stamp under `loc`.
export function fmtFullAs(loc, iso) {
  const saved = _dateFormat;
  _dateFormat = loc;
  try { return fmtFull(iso); } finally { _dateFormat = saved; }
}

// Relative schedule label for the triage/detail identity line ("in 2 days",
// "tomorrow", "5 minutes ago") so an operator reads urgency at a glance instead
// of parsing an absolute date. Localizes itself via Intl.RelativeTimeFormat (no
// manual strings) and pairs with fmtTime for the exact clock time. numeric:'auto'
// yields "tomorrow"/"yesterday" where the locale has a word for it.
export function fmtRelative(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (Number.isNaN(ms)) return '';
  const rtf = new Intl.RelativeTimeFormat(uiLocale(), { numeric: 'auto' });
  const abs = Math.abs(ms);
  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  if (abs < HOUR) return rtf.format(Math.round(ms / MIN), 'minute');
  if (abs < DAY) return rtf.format(Math.round(ms / HOUR), 'hour');
  return rtf.format(Math.round(ms / DAY), 'day');
}

// A platform already holds this post as scheduled and publishes it by itself. Mirrors
// nativeHandoffs in lib/writes.mjs: status 'scheduled' plus a native id.
export function isNativelyScheduled(post) {
  const ids = post?.ids || {};
  return post?.status === 'scheduled' && Boolean(
    ids.ytVideoId || ids.fbPostId || (ids.mastodonScheduledId && !ids.mastodonStatusId) || ids.wordpressPostId || ids.ghostPostId,
  );
}

// #43: when an approved post's approval ages out (posting.approvalExpiryHours, config
// and MCP only). Mirrors the skips in lib/writes.mjs sweepApprovalExpiry so the line
// never promises an expiry the sweep would not carry out: off unless the hours are a
// positive integer, only an approved and not-yet-posted post with a parseable
// approvalAt, and never a post natively handed off to the platform's own scheduler
// (nativeHandoffs: status 'scheduled' plus a native id). Past expiries return null
// (the next sweep returns the post to review). Returns an ISO timestamp or null.
export function approvalExpiresAt(post, hours, now = Date.now()) {
  if (!Number.isInteger(hours) || hours < 1) return null;
  if (!post || post.approval !== 'approved' || post.status === 'posted' || post.derivedState === 'posted') return null;
  const at = Date.parse(post.approvalAt || '');
  if (Number.isNaN(at)) return null;
  if (isNativelyScheduled(post)) return null;
  const expires = at + hours * 3600 * 1000;
  return expires > now ? new Date(expires).toISOString() : null;
}

// Dense stamp for compact rows: DD.MM.YYYY (locale-ordered, so de-CH reads 29.06.2026,
// the Swiss way, P6) joined to the time. KISS - no weekday, no "scheduled for" prefix.
export function fmtStampShort(iso) {
  const loc = dateLocale();
  const date = new Intl.DateTimeFormat(loc, { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
  return `${date} · ${fmtTime(iso)}`;
}

// A post row's "when" (see the note above fmtFull): Today / Tomorrow / Yesterday by name,
// otherwise weekday + day + short month, the year only outside the current calendar year, then
// the time. Built from Intl parts in dateLocale(): the abbreviation dots go ("Mo." -> "Mo",
// "Nov." -> "Nov") and German drops the comma after the weekday, so de-CH reads "Mo 9. Nov"
// and en-US keeps its "Mon, Nov 9". Day words are locale keys: Intl's numeric:'auto' words come
// out lower case ("heute", "today"), wrong at the head of a line. Days compare in TZ.
const DAY_WORDS = { '-1': 'format.day.yesterday', 0: 'format.day.today', 1: 'format.day.tomorrow' };
const dayIndex = (key) => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
// `near`: no year within half a year either way, for a narrow field ("Mi 13. Jan · 09:00" in December).
export function fmtRowWhen(iso, { near = false } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const key = dayKey(date);
  const todayKey = dayKey(new Date());
  const word = DAY_WORDS[dayIndex(key) - dayIndex(todayKey)];
  if (word) return `${makeT(getActiveLocale())(word)} · ${fmtTime(iso)}`;
  const loc = dateLocale();
  const withYear = key.slice(0, 4) !== todayKey.slice(0, 4) && !(near && Math.abs(dayIndex(key) - dayIndex(todayKey)) < 180);
  const parts = new Intl.DateTimeFormat(loc, { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) }).formatToParts(date);
  const german = loc.split('-')[0] === 'de';
  const day = parts.map((p, i) => {
    if (p.type === 'weekday' || p.type === 'month') return p.value.replace(/\.$/, '');
    if (german && p.type === 'literal' && parts[i - 1]?.type === 'weekday') return ' ';
    return p.value;
  }).join('').trim();
  return `${day} · ${fmtTime(iso)}`;
}

// The same inside a sentence, where the day word is lower case ("Moved to today · 12:30").
export function fmtWhenIn(iso) {
  return fmtRowWhen(iso).replace(/^\p{Lu}\p{Ll}+(?= ·)/u, (w) => w.toLocaleLowerCase(uiLocale()));
}

// Day + short month in the display locale, the abbreviation dot dropped like fmtRowWhen:
// de-CH "18. Dez", en-US "Dec 18". For a date that needs no time or year (the media row's
// "Deletes 18 Dec"). Returns '' for an unparseable value.
export function fmtDayMonthName(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: 'numeric', month: 'short' }).formatToParts(date);
  return parts.map((p) => (p.type === 'month' ? p.value.replace(/\.$/, '') : p.value)).join('').trim();
}

// A tight "28.11 23:29" (de-CH) / "11/28 11:29 PM" (en-US) for a line that names a moment and
// has no room for the year or the weekday (the Needs you tray's offline window).
// Day and month only ("09.12" in a Swiss project): "the sign-in expired 09.12".
export function fmtDayMonth(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(date).replace(/\.$/, '');
}
export function fmtDayMonthTime(iso) {
  const dm = fmtDayMonth(iso);
  return dm ? `${dm} ${fmtTime(iso)}` : '';
}

// A window between two moments, the second end without its date when both fall on the same
// day or within 24 hours ("28.11 23:29 to 02:54"). Composed around the range word: no dash.
export function fmtWindow(fromIso, toIso) {
  const from = Date.parse(fromIso || '');
  const to = Date.parse(toIso || '');
  if (!Number.isFinite(from)) return '';
  if (!Number.isFinite(to) || to <= from) return fmtDayMonthTime(fromIso);
  const end = to - from < 86_400_000 ? fmtTime(toIso) : fmtDayMonthTime(toIso);
  return `${fmtDayMonthTime(fromIso)} ${rangeWord()} ${end}`;
}

// When something happens next, spoken short: the time alone today, "tomorrow 05:30", otherwise
// "20.01 05:30". The tray's "tries again ..." and "retries ..." read it.
export function fmtSoon(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = dayIndex(dayKey(date)) - dayIndex(dayKey(new Date()));
  if (diff === 0) return fmtTime(iso);
  if (diff === 1) return makeT(getActiveLocale())('tray.when.tomorrow', { time: fmtTime(iso) });
  return fmtDayMonthTime(iso);
}

export function fmtDayShort(date) {
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, weekday: 'short' }).format(date);
}

export function fmtDayNum(date) {
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: 'numeric' }).format(date);
}

export function fmtMonthYear(date) {
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, month: 'long', year: 'numeric' }).format(date);
}

// Short all-numeric date in the active display locale (en-US 6/12/2026, de-CH
// 12.6.2026). The day-form campaign label routes through this so it follows
// dateLocale() like every other on-screen date instead of a hard-coded template.
export function fmtDateShort(date) {
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric' }).format(date);
}

// The word between the two ends of a date range ("bis" / "to"). Owner copy rule: no
// spaced hyphen and no dash character, and Intl's own range formatter emits a dash, so
// every range is composed by hand around this word.
function rangeWord() {
  return makeT(getActiveLocale())('format.rangeTo');
}

// "21. bis 27. Sept." / "Sep 21 to 27" in one month, "29. Sept. bis 5. Okt." /
// "Sep 29 to Oct 5" across months. The month is written once when both ends share it,
// on the side the locale itself puts it (after the day in de-CH, before it in en-US).
export function fmtRange(start, end) {
  const d = new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: 'numeric', month: 'short' });
  const word = rangeWord();
  const a = d.formatToParts(start);
  const b = d.formatToParts(end);
  const monthOf = (parts) => parts.find((p) => p.type === 'month')?.value;
  if (monthOf(a) !== monthOf(b)) return `${d.format(start)} ${word} ${d.format(end)}`;
  const join = (parts) => parts.map((p) => p.value).join('').trim();
  const mA = a.findIndex((p) => p.type === 'month');
  if (a.findIndex((p) => p.type === 'day') < mA) return `${join(a.slice(0, mA))} ${word} ${d.format(end)}`;
  const mB = b.findIndex((p) => p.type === 'month');
  return `${d.format(start)} ${word} ${join(b.slice(mB + 1))}`;
}

// All-numeric range for narrow header widths, where the month-name form would force the
// toolbar onto a second line: "21.09. bis 27.09." / "09/21 to 09/27". Same word as fmtRange.
export function fmtRangeShort(start, end) {
  const d = new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, day: '2-digit', month: '2-digit' });
  return `${d.format(start)} ${rangeWord()} ${d.format(end)}`;
}

// Monday 00:00 (local) of the week containing `date`.
export function startOfWeek(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const day = (d.getDay() + 6) % 7; // Mon=0 ... Sun=6
  d.setDate(d.getDate() - day);
  return d;
}

export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

export function localDayKey(date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(date);
}

// Drag-drop reschedule decision for the Week board (App#moveToDay). Builds the
// target Date from the drop column's day + the post's preserved wall-clock time,
// then returns it ONLY when the move should reschedule. Returns null to skip:
//  - unchanged-time no-op (next === original wall-clock on the same day), or
//  - a past-day drop, refused to match the List DateTimePicker's disablePast
//    rule (DateTimePicker.jsx isPast = key < todayKey). The comparison is on the
//    local day-key (Intl sv-SE, plan TZ), NOT next.getTime() < now, so a
//    same-day earlier-clock drop stays ALLOWED (today is never "past").
export function moveToDayTarget(scheduledAt, day, now = new Date()) {
  const orig = new Date(scheduledAt);
  const next = new Date(day);
  next.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
  if (next.getTime() === orig.getTime()) return null; // unchanged-time no-op
  if (localDayKey(next) < localDayKey(now)) return null; // past day: refuse
  return next;
}

export function fmtBytes(bytes) {
  if (bytes == null) return '';
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

// Locale-grouped integer (en-US 1,234 / de-CH 1'234) for Insights metrics, so
// counts group their thousands the same way every other number follows the
// active display locale. A non-numeric input falls back to 0.
export function fmtInt(n) {
  return new Intl.NumberFormat(dateLocale()).format(Number(n) || 0);
}

// ── The status STAIRCASE: four fixed stops, red -> grey -> green ────────────────────
// The owner wants status colour to read as a single lifecycle progression, not a
// bag of hues: a post travels light-red (halted/failed) -> grey (not yet in motion,
// or set aside: parked and rejected) -> light-green (in motion, human-cleared) -> deep-green
// (published). Defined ONCE here and spread into every status map below (STATE_META,
// APPROVAL_META, STATUS_PILL_META, ROW_STATUS_META) so a bucket can never drift a
// half-shade between the pill and the accent bar.
//
// `cls` = pill tint (`bg-<c>/<a> text-<c>-<n> dark:text-<c>-<n> ring-<c>/<a>`), `bar`/
// `strip` = the two Planner attention-accent styles. There is no per-status dot colour: the
// month view shows the pill's own glyph (r5-b1), since a dot was status by colour alone.
// Every text pairing clears WCAG
// 2.2 AA (>= 4.5:1) on BOTH app body backgrounds (light #f8fafc / dark #09090b);
// measured ratios (light / dark): lightRed
// rose-700 6.01 / rose-300 10.52 (rose-600 is 4.49 and fails light, hence rose-700);
// grey zinc-600 7.39 / zinc-300 13.46; lightGreen emerald-700 5.24 / emerald-400
// 10.35; deepGreen emerald-800 7.34 / emerald-300 13.05. Colour is never the sole
// signal - every pill still leads with its own lucide icon + carries a text label
// (WCAG 1.4.1); the stops are told apart by icon + label, not hue alone.
export const STAIR = {
  halted: { cls: 'bg-rose-400/15 text-rose-700 dark:text-rose-300 ring-rose-400/30', bar: 'bg-rose-400', strip: 'bg-rose-400/10', ink: 'text-rose-700 dark:text-rose-300' },
  pending: { cls: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-300 ring-zinc-500/25', bar: 'bg-zinc-400', strip: 'bg-zinc-500/10', ink: 'text-zinc-600 dark:text-zinc-300' },
  inMotion: { cls: 'bg-emerald-400/15 text-emerald-700 dark:text-emerald-400 ring-emerald-400/30', bar: 'bg-emerald-400', strip: 'bg-emerald-400/10' },
  published: { cls: 'bg-emerald-600/18 text-emerald-800 dark:text-emerald-300 ring-emerald-600/45', bar: 'bg-emerald-600', strip: 'bg-emerald-600/10', solid: 'bg-emerald-600 text-white ring-emerald-600 dark:bg-emerald-500 dark:text-zinc-950 dark:ring-emerald-500' },
};
// `solid` (published only): the FILLED disk the dense planner chip wears once a post is out.
// Hollow ring = approved and waiting, filled disk = done, so the two read apart by SHAPE at
// 10px, not by a half-shade of green. Glyph contrast (WCAG 1.4.11, >= 3:1): white on
// emerald-600 3.77, zinc-950 on emerald-500 7.9.

// The ONE "needs you" mark (studio fix flow polish, 2026-11-01): the header badge and the
// planner tray's count wear the same halted (rose) stop and the same TriangleAlert glyph, in
// light and dark alike, so the two read as one signal. `ink` above is the bare-text form of a
// stop (an icon + reason line with no pill around it, e.g. the List row's status line).
export const NEEDS_YOU_MARK = `inline-flex shrink-0 items-center gap-1 ring-1 ${STAIR.halted.cls}`;

// Structural only: `cls` = pill tint,
// `Icon` = a decorative (aria-hidden) lucide glyph the pills lead with, matching the
// TimeChip's icon+tone treatment (DESIGN.md section 3). The pills still carry their
// text label, so the icon is coherence, never the sole signal (WCAG 1.4.1).
// The user-facing labels moved to the locale pack - StatusPill resolves them via
// t('state.<key>') (long) / t('state.short.<key>') (the single-word week-card form,
// UX-02). The map key IS the i18n key suffix, so this map stays the single source of
// which states exist while carrying no prose. Every entry draws its tone from the
// shared STAIR (above), so the lifecycle progression is one palette, not per-map hues.
export const STATE_META = {
  posted: { cls: STAIR.published.cls, Icon: CheckCircle },
  'scheduled-native': { cls: STAIR.inMotion.cls, Icon: CalendarClock },
  'fired-assumed': { cls: STAIR.published.cls, Icon: Send },
  // Verify read-back outcomes (lib/verify.mjs): confirmed live on every targeted
  // platform, or read back not-live/missing. They refine 'fired-assumed'.
  'verified-live': { cls: STAIR.published.cls, Icon: BadgeCheck },
  'verify-failed': { cls: STAIR.halted.cls, Icon: AlertTriangle },
  'waiting-due': { cls: STAIR.inMotion.cls, Icon: Clock },
  overdue: { cls: STAIR.halted.cls, Icon: OctagonX },
  // The platform refused it (lib/plans.mjs lastFailureFor). Same light-red HALTED stop
  // as overdue - both are stalled failures - but its own icon and label, because
  // "overdue" reads as "pendpost was not running" and that is a lie here.
  'publish-failed': { cls: STAIR.halted.cls, Icon: AlertTriangle },
  // A publish that HICCUPED but is NOT terminal (lastFailure.terminal === false): the
  // platform stumbled (e.g. Instagram's intermittent rupload ProcessingFailedError) and
  // pendpost is auto-retrying it. Not the red HALTED stop - the system is handling it, so
  // it reads as the calm GREY "working" stop with a retry glyph, never the alarm red the
  // old code showed for a post it was already recovering. Reserves red for terminal:true.
  'publish-retrying': { cls: STAIR.pending.cls, Icon: RefreshCw },
  // A failure no retry can fix (lastFailure.recovery: reconnect / manual / edit, engine-
  // classified in lib/publish-hold.mjs failureRecovery). Same light-red HALTED stop as
  // publish-failed, but it names who acts next: the operator, never "retrying".
  'publish-needs-you': { cls: STAIR.halted.cls, Icon: UserRound },
  parked: { cls: STAIR.pending.cls, Icon: PauseCircle },
};

// Structural only; labels resolve via t('approval.<key>'). `Icon`
// is decorative (aria-hidden), mirroring the TimeChip tones (approved=CheckCircle,
// pending=Clock, rejected=Ban) for cross-surface coherence. Draft + pending sit
// on the GREY stop (not yet in motion); approved steps to light-green (human-cleared);
// rejected is settled (the owner decided), so it sits on the grey stop too: red is kept for
// a post that failed. Ten rejected drafts on one day once read as ten failures (28.12.2026).
export const APPROVAL_META = {
  draft: { cls: STAIR.pending.cls, Icon: Pencil },
  pending: { cls: STAIR.pending.cls, Icon: Clock },
  approved: { cls: STAIR.inMotion.cls, Icon: CheckCircle },
  rejected: { cls: STAIR.pending.cls, Icon: Ban },
};

// FR1: the Planner scheduled-time chip carries approval/breaker meaning at a
// glance, in exactly three semantic tones. The chip overlays a cover image, so
// the tones use a near-solid background (not the translucent /15 of the pills on
// flat surfaces) to hold >= 4.5:1 contrast over arbitrary cover art. Yellow uses
// dark text; green and red use white text. Each tone carries its own lucide icon
// + accessible name so meaning never rests on color alone (WCAG 1.4.1). The
// accessible name moved to the locale pack: TimeChip resolves t('timeChip.<tone>').
// Triage-first: color is spent ONLY on attention. An approved/clear post no longer
// paints the chip green (green-on-everything made green the background and dulled the
// genuinely urgent red/amber) - it reads as a NEUTRAL dark-glass chip, just the time.
// needs-approval (amber) and halted (red) keep their tones so the chip reinforces the
// status pill exactly where action is required. Each tone still pairs its color with
// an icon + accessible name (WCAG 1.4.1); tone keys are unchanged.
export const TIME_CHIP_META = {
  approved: { tone: 'approved', cls: 'bg-zinc-900/60 text-white ring-white/20', Icon: CheckCircle },
  'needs-approval': { tone: 'needs-approval', cls: 'bg-amber-500/90 text-zinc-950 ring-amber-300/40', Icon: Clock },
  halted: { tone: 'halted', cls: 'bg-red-600/90 text-white ring-red-300/40', Icon: OctagonX },
  // Settled, not an alarm: the same neutral glass as approved, with its own name and glyph.
  // `legend: false` keeps the legend to the three tones that need decoding.
  rejected: { tone: 'rejected', cls: 'bg-zinc-900/60 text-white ring-white/20', Icon: Ban, legend: false },
};

// A post is subject to the Meta breaker/lane only when it targets a Meta surface
// (Facebook or Instagram); a LinkedIn-only or YouTube-only post is never halted
// by a Meta 368 block or a paused Meta lane.
export function postTouchesMeta(post) {
  return (post?.platforms || []).some((p) => p === 'facebook' || p === 'instagram');
}

// FR1: map a post (+ the active client's Meta lane signals) to one of the time-chip
// tones. Evaluated top to bottom, first match wins; a rejected post is settled (it never
// publishes, so no lane can halt it), then halted overrides the rest. `lane` is { metaBlockedUntil, metaPaused } - both Meta-lane-only
// and client-scoped. A missing approval is treated as draft (fail-closed: the
// human approval gate must never read as clear-to-publish by omission).
export function timeChipTone(post, lane = {}) {
  // 0. REJECTED (neutral) - the owner decided, nothing is wrong.
  if (post.approval === 'rejected') return 'rejected';
  // 1. HALTED (red) - overrides the rest.
  if (lane.metaBlockedUntil && postTouchesMeta(post)) return 'halted'; // Meta 368 block
  if (lane.metaPaused && postTouchesMeta(post)) return 'halted'; // lane pause / META_PUBLISHING_PAUSED
  // 2. NEEDS APPROVAL (yellow).
  if (post.approval === 'draft' || post.approval === 'pending') return 'needs-approval';
  // 3. APPROVED / CLEAR (green).
  if (post.approval === 'approved') return 'approved';
  return 'needs-approval'; // fail-safe: a missing approval is treated as draft.
}

// Triage-first: the ONE thing a manager scans for is "does this need me?". A post
// needs attention when its collapsed status (postStatusKey) is draft / pending /
// overdue - i.e. it is not yet settled (scheduled / posted / parked / rejected).
// This is the single predicate the Planner card (accent + saturated pill) and the
// month chip share, so the two surfaces can never disagree on what is "urgent".
const ATTENTION_STATUS = new Set(['draft', 'pending', 'overdue']);
export function needsAttention(post) {
  return ATTENTION_STATUS.has(postStatusKey(post));
}

// Structural only (like STATE_META): the ONE unified status the Planner surfaces
// render, keyed by postStatusKey's collapsed bucket - the SINGLE SOURCE OF TRUTH for
// the card pill, its accent, AND the month chip glyph, so they can never drift (e.g. a
// draft-that-is-also-past-due reads as "draft" everywhere). `cls` = pill tint (attention buckets saturated; settled buckets
// quiet/ghost so a done card recedes in the week grid). `bar`/`strip` = the two
// attention-accent styles (left bar vs. tinted band); settled buckets carry neither.
// `Icon` is a decorative
// lead glyph (the pill keeps its text label, so color is never the sole signal, WCAG
// 1.4.1). Labels resolve from the pack under the status.<bucket> keys (already present
// for the Status filter), so this map carries no prose.
export const STATUS_PILL_META = {
  draft: { cls: STAIR.pending.cls, bar: STAIR.pending.bar, strip: STAIR.pending.strip, Icon: Pencil },
  pending: { cls: STAIR.pending.cls, bar: STAIR.pending.bar, strip: STAIR.pending.strip, Icon: Clock },
  rejected: { cls: STAIR.pending.cls, bar: '', strip: '', Icon: Ban },
  overdue: { cls: STAIR.halted.cls, bar: STAIR.halted.bar, strip: STAIR.halted.strip, Icon: OctagonX },
  // verify-failed filters under the 'overdue' "needs attention" bucket (postStatusKey)
  // but keeps its OWN visible treatment (postDisplayStatusKey): a post that fired and
  // read back not-live is not "pendpost wasn't running", so the planner card must not
  // mislabel it the red "Overdue". Shares the light-red HALTED stop with overdue so the
  // calendar pill/accent/glyph match the StatusPill on the detail + run-now surfaces; its
  // own icon + label ("Ungeprüft") is what tells it apart, not a separate hue.
  'verify-failed': { cls: STAIR.halted.cls, bar: STAIR.halted.bar, strip: STAIR.halted.strip, Icon: AlertTriangle },
  // Same light-red HALTED stop as overdue (a refusal IS a stalled failure), different
  // icon + label: "Overdue" tells the owner pendpost was not running, the wrong fix.
  'publish-failed': { cls: STAIR.halted.cls, bar: STAIR.halted.bar, strip: STAIR.halted.strip, Icon: AlertTriangle },
  // Non-terminal hiccup, pendpost is auto-retrying (see STATE_META['publish-retrying']):
  // GREY "working" stop, and NO attention accent (bar/strip empty, like scheduled) - the
  // system is recovering it, so the card must not wear the red left-edge alarm.
  'publish-retrying': { cls: STAIR.pending.cls, bar: '', strip: '', Icon: RefreshCw },
  // No retry can land it; the operator acts next (see STATE_META['publish-needs-you']).
  // The light-red HALTED stop WITH the attention accent: this card genuinely needs you.
  'publish-needs-you': { cls: STAIR.halted.cls, bar: STAIR.halted.bar, strip: STAIR.halted.strip, Icon: UserRound },
  // Settled, in-motion: light-green. No attention accent (bar/strip empty) - the card
  // is on track, so it carries the staircase tone without the left-edge alarm.
  scheduled: { cls: STAIR.inMotion.cls, bar: '', strip: '', Icon: CalendarClock },
  posted: { cls: STAIR.published.cls, bar: '', strip: '', Icon: CheckCircle },
  parked: { cls: STAIR.pending.cls, bar: '', strip: '', Icon: PauseCircle },
};

// Which cards visually recede (dimmed): only the "set aside" buckets - parked
// (manually unscheduled) and rejected (won't publish as-is). Every other card -
// scheduled, posted, draft, pending, overdue - renders at full, regular strength.
export function postIsDimmed(post) {
  const k = postStatusKey(post);
  return k === 'parked' || k === 'rejected';
}

// The VISIBLE status bucket for the planner surfaces (card pill, accent, month chip glyph).
// Identical to postStatusKey EXCEPT verify-failed is NOT folded into 'overdue': it
// still FILTERS as overdue ("needs attention"), but a fired-then-read-back-not-live
// post (e.g. a YouTube video left private past its publishAt) is not the same as
// "past due, pendpost wasn't running". Showing the red "Overdue" pill + tip there is
// actively wrong; this keeps the calendar in step with the StatusPill (which already
// renders verify-failed directly) on the detail + run-now surfaces. Filtering stays
// on postStatusKey, so the Status filter is unchanged.
export function postDisplayStatusKey(post) {
  if (post.derivedState === 'verify-failed') return 'verify-failed';
  // Same reasoning for a REFUSED post: it filters as overdue, but showing the owner
  // "past due, pendpost wasn't running" when a platform actually rejected the post sends
  // them to start a scheduler that is already running. The reason rides on post.lastFailure.
  if (post.derivedState === 'publish-failed') return failedDisplayKey(post.lastFailure);
  return postStatusKey(post);
}

// The visible key for a publish-failed post, shared by the card bucket and the StatusPill
// so the two surfaces can never disagree. Filtering is unchanged (postStatusKey still
// folds every one of these into 'overdue'). Precedence, first match wins:
//   - HALTED (the lane is circuit-broken, e.g. X 402 credits depleted): not auto-retrying,
//     and its recovery is the banner's resume, so it keeps the honest red pill.
//   - a `recovery` (lib/publish-hold.mjs failureRecovery: reconnect / manual / edit): no
//     retry can land it, so it names who acts next - the operator - never "Retrying".
//   - NON-terminal: pendpost is auto-retrying a transient hiccup, so "Retrying".
//   - anything else (parked after the retry window, a hard refusal): red "Failed".
export function failedDisplayKey(f) {
  if (!f || f.halted) return 'publish-failed';
  // Nobody knows whether it went out: only his look settles it, and "Failed" would be a guess.
  if (f.recovery || f.code === 'publish_unconfirmed') return 'publish-needs-you';
  return f.terminal === false ? 'publish-retrying' : 'publish-failed';
}

// The failure a surface may SHOW for this post, or null. post.lastFailure alone is not
// enough: the engine derives it from the attempts tail (lib/plans.mjs lastFailureFor), and a
// reschedule or re-approve leaves that tail alone, so a post moved to a new slot arrives
// waiting-due / scheduled WITH its old failure. Only a post whose derived state is
// publish-failed (the pill then reads one of the failedDisplayKey words) is failing now,
// so the card reason and the detail banner follow the state, never the field.
export function liveFailure(post) {
  return post?.derivedState === 'publish-failed' && post.lastFailure ? post.lastFailure : null;
}

// The VISIBLE derivedState for the two-axis StatusPill (detail / run-now dialog), which
// keys STATE_META by the raw derivedState. Mirrors postDisplayStatusKey's one refinement
// for a publish-failed post (failedDisplayKey). Everything else is unchanged.
export function postDisplayState(post) {
  if (post?.derivedState === 'publish-failed') return failedDisplayKey(post.lastFailure);
  return post?.derivedState;
}

// The ONE status word a post carries: the Week card, the List row AND the post detail
// header all render this key (PostStatusPill), so one post can never read "Freigegeben"
// on its card, "Geplant" in its detail and "Blockiert" on its delivery row. It starts from
// the visible bucket (postDisplayStatusKey, so every failure / overdue / posted / parked /
// rejected word is unchanged and keeps precedence) and refines only the calm buckets:
//   - a target lane that is meant to publish but is not connected (blockedLanes, the SAME
//     predicate the detail's delivery row uses) reads 'blocked', the delivery row's own
//     word, whatever the approval: approving it publishes nothing until it is connected;
//   - a post whose only unconnected lane is a genuinely manual paste lane (MANUAL_LANES,
//     today reddit) reads 'postYourself' ("Du postest selbst"): posting it by hand IS the
//     path, so "Blockiert" would send the owner to the wrong fix;
//   - a handed-off post reads 'fired-assumed' ("Wahrscheinlich"), not a green "approved";
//   - an approved post edited since approval reads 'edited' ("Neu freigeben"): the gate
//     refuses it until re-approval, so the green would be a false all-clear;
//   - an approved, on-track post reads the calm GREEN 'approved' (brand/DESIGN.md section
//     3: approved = emerald CheckCircle), the quiet baseline that never competes with an
//     attention tone on the same row.
// `setup` is the pendpost-health setup payload; without it no lane reads blocked.
export function postStatusWord(post, setup = null) {
  const key = postDisplayStatusKey(post);
  if (key !== 'scheduled' && key !== 'draft' && key !== 'pending') return key;
  if (post?.derivedState === 'fired-assumed') return 'fired-assumed';
  const offline = unconnectedLanes(post, setup);
  if (offline.some((p) => !MANUAL_LANES.has(p))) return 'blocked';
  if (offline.length) return 'postYourself';
  if (key === 'scheduled' && post?.approval === 'approved') return post.editedSinceApproval ? 'edited' : 'approved';
  return key;
}

// Where a post stands on the approval axis alone, without the lane check: the pill a List row
// keeps BESIDE its red reason line (planner judge round 2, item 3). The red line already says
// why the post needs the owner (a lane not connected, a refusal), so the pill answers the other
// question: is it approved? A blocked post read "Blockiert" twice before, and its approval
// nowhere. The tabs stay exclusive (statusBucket still files it under "Braucht dich").
export function approvalWord(post) {
  const key = postStatusKey(post);
  if (key === 'posted' || key === 'rejected' || key === 'parked' || key === 'draft' || key === 'pending') return key;
  if (post?.approval === 'approved') return post.editedSinceApproval ? 'edited' : 'approved';
  return 'scheduled';
}

// The unconnected lanes that are meant to publish: unconnectedLanes minus the genuinely
// manual paste lanes (MANUAL_LANES), whose hand-off is the path, not a fault. These are
// the lanes "Blockiert" names and whose Setup card the connect route opens.
export function blockedLanes(post, setup) {
  return unconnectedLanes(post, setup).filter((p) => !MANUAL_LANES.has(p));
}

// The words that ask the owner for something (the needsAttention buckets, as words, plus
// the refinements the owner must act on). Settled words (approved, scheduled,
// fired-assumed, posted, parked, rejected) ask nothing (a phone List row shows every word since round 3).
// publish-retrying is deliberately NOT here: pendpost retries on its own, so the owner has
// nothing to do yet (it turns into publish-failed / publish-needs-you when that changes).
export const ATTENTION_WORDS = new Set(['draft', 'pending', 'overdue', 'verify-failed', 'publish-failed', 'publish-needs-you', 'blocked', 'postYourself', 'edited']);

// STATUS_PILL_META plus the words only postStatusWord introduces. The labels all resolve
// from status.<key>; each new one is the word the detail surfaces already spoke
// (approval.approved, approval.editedSinceApproval, approval.postYourself,
// state.short.fired-assumed, and the delivery row's "Blockiert: ..."), guarded equal in
// the tests. Amber for blocked and edited matches the delivery row and the old re-approve
// pill: the owner acts next. postYourself keeps the sky AND the Copy glyph of the hand-off
// button it pairs with, so it never shares blocked's PlugZap shape (the Month chip shows the
// glyph without the word, so two words must differ in shape, not only in hue).
const AMBER_PILL = 'bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-amber-500/30';
const SKY_PILL = 'bg-sky-500/15 text-sky-700 dark:text-sky-300 ring-sky-500/30';
//
// `solid` (posted, fired-assumed): the filled glyph only the dense Week/Month chip
// (CompactPostCard) wears, so a published post reads "done" at a glance. PostStatusPill reads
// `cls`/`Icon` and keeps its word, so the pill is unchanged.
export const ROW_STATUS_META = {
  ...STATUS_PILL_META,
  posted: { ...STATUS_PILL_META.posted, solid: { cls: STAIR.published.solid, Icon: Check } },
  approved: { cls: STAIR.inMotion.cls, bar: '', strip: '', Icon: CheckCircle },
  'fired-assumed': { cls: STAIR.published.cls, bar: '', strip: '', Icon: Send, solid: { cls: STAIR.published.solid, Icon: Send } },
  edited: { cls: AMBER_PILL, bar: '', strip: '', Icon: AlertTriangle },
  blocked: { cls: AMBER_PILL, bar: '', strip: '', Icon: PlugZap },
  postYourself: { cls: SKY_PILL, bar: '', strip: '', Icon: Copy },
  // A post riding out YouTube's daily upload limit (publishRetry): approved, but not uploaded
  // yet. The post detail says so instead of a green "Approved" (owner's pick, 12.12.2026).
  waitingUpload: { cls: STAIR.halted.cls, bar: '', strip: '', Icon: Clock },
};

// Title-case a campaign id's base segment: "meta-rollout" -> "Meta Rollout". A version number
// slugged into the id keeps its dots: "release-2-10-0" -> "Release 2.10.0", not "Release 2 10 0".
function titleizeBase(base) {
  return base.replace(/(\d)-(?=\d)/g, '$1.').replace(/-/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

// "full-rollout-2026-06-12" -> "Full Rollout · 6/12/2026" (en-US) / "... ·
// 12.06.2026" (de-CH); the platform-prefixed month form "meta-rollout-2026-06"
// -> "Meta Rollout · June 2026" (UX-11: raw slugs read like infrastructure in an
// owner-facing select, and the YYYY-MM form would otherwise render the
// meaningless "Meta Rollout 2026 06"). Both date forms route through dateLocale()
// so the label matches every other on-screen date instead of a fixed dd.mm.yyyy.
// A campaign made in the Studio has a name of its own (App hands them over with the plans); an
// older one is known by its id, and its name is read from there.
let _campaignNames = new Map();
export function setCampaignNames(campaigns) {
  _campaignNames = new Map((campaigns || []).filter((c) => c?.name).map((c) => [c.id, c.name]));
}

export function prettyCampaign(id) {
  if (_campaignNames.has(id)) return _campaignNames.get(id);
  const ymd = String(id).match(/^(.*?)-(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) return `${titleizeBase(ymd[1])} · ${fmtDateShort(new Date(Number(ymd[2]), Number(ymd[3]) - 1, Number(ymd[4])))}`;
  const ym = String(id).match(/^(.*?)-(\d{4})-(\d{2})$/);
  if (ym) return `${titleizeBase(ym[1])} · ${fmtMonthYear(new Date(Number(ym[2]), Number(ym[3]) - 1, 1))}`;
  return titleizeBase(String(id));
}

// The campaign's base name with any trailing -YYYY-MM(-DD) date stripped, for
// surfaces that ALREADY show a post's own date and must not render a second,
// ambiguous campaign date next to it (PostDetail / Freigaben card / Planner row).
export function campaignBaseLabel(id) {
  if (_campaignNames.has(id)) return _campaignNames.get(id);
  return titleizeBase(String(id).replace(/-\d{4}-\d{2}(-\d{2})?$/, ''));
}

export function fmtDayAria(date) {
  return new Intl.DateTimeFormat(dateLocale(), { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(date);
}

// A safe display title for a post: never surface a machine timestamp as a title.
// If post.title looks like an ISO timestamp (…T12:01:55.124Z), skip it; fall back
// to the first caption line (also timestamp-guarded), else the given fallback (or
// the post id). One source of truth so Published/Planner never render raw ISO
// noise - and it future-proofs against a noisy caption whose first line is a date.
const ISO_TITLE_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export function postDisplayTitle(post, fallback) {
  const title = post?.title?.trim();
  if (title && !ISO_TITLE_RE.test(title)) return title;
  const firstLine = post?.caption?.split('\n')[0]?.trim();
  if (firstLine && !ISO_TITLE_RE.test(firstLine)) return firstLine;
  return fallback || post?.id || '';
}

// The type word on a post ROW's meta line, where the platform glyph already names the lane:
// "Short", not "YouTube Short" (the glyph says YouTube). A type with a row-only short label
// (typeShort.* in the locale packs: the YouTube and Nostr types, whose labels carry the
// platform's name) uses it; every other type keeps its type.* label. Filters, aria-labels,
// the detail panel and Insights keep type.* in full.
export function rowTypeLabel(t, type) {
  const key = `typeShort.${type}`;
  const short = t(key);
  return short === key ? t(`type.${type}`) : short;
}

// The lanes that publish post.title as a real, visible title: the YouTube video title, the
// Reddit post title, the Pinterest pin title and the WordPress / Ghost article title. Every
// other lane (Instagram, Facebook, TikTok, X, Mastodon, ...) publishes one continuous caption,
// so turning its first sentence into a bold "title" splits one text into two voices. The
// LinkedIn link-card title is the card's own and stays inside the LinkedIn card.
export const TITLED_LANES = new Set(['youtube', 'reddit', 'pinterest', 'wordpress', 'ghost']);

// The VISIBLE title of a post row: post.title, only when it is set (and not a machine
// timestamp, the same guard as postDisplayTitle) AND at least one of the post's lanes
// publishes it. '' otherwise: the row then shows no title line, only the caption. Places that
// need a NAME for a post (aria-labels, tooltips, confirm dialogs) keep postDisplayTitle.
export function postPublishedTitle(post) {
  const title = post?.title?.trim();
  if (!title || ISO_TITLE_RE.test(title)) return '';
  return (post?.platforms || []).some((p) => TITLED_LANES.has(p)) ? title : '';
}

// Markdown as plain text for a row (the WordPress / Ghost body is markdown): a cheap regex pass
// that drops code fences, images and horizontal rules, keeps link and code text, and strips
// heading, quote, list and emphasis marks. Rows clamp to two or three lines, so this only has to
// read cleanly, not render.
export function markdownToText(md) {
  return String(md || '')
    .replace(/^[ \t]*(`{3,}|~{3,}).*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^[ \t]{0,3}([-*_])([ \t]*\1){2,}[ \t]*$/gm, '')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])([*_])(?=\S)(.+?)(?<=\S)\2(?![\w*])/gm, '$1$3')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The text one lane would publish, as a row shows it: the lane's effective text (the same engine
// precedence the hand-off uses, effectiveLaneText below), with the WordPress / Ghost hand-written
// excerpt first (it is the article's summary) and their markdown body read as plain text.
function laneRowText(post, platform) {
  if (platform === 'wordpress' || platform === 'ghost') {
    const excerpt = String(post?.excerpt || '').trim();
    return excerpt || markdownToText(effectiveLaneText(post, platform));
  }
  return effectiveLaneText(post, platform);
}

// The text a post row shows: the text that will actually publish. The shared caption wins
// whenever one of the post's lanes publishes it (a cross-post's caption is the post). Otherwise
// the first lane with text of its own: the YouTube description, the Reddit text, the Pinterest
// pin description, the WordPress / Ghost excerpt or body. A titled lane keeps its body in its
// own field, so a row that read post.caption alone showed a YouTube title with nothing under it.
// A post none of whose lanes publishes anything still shows its caption, as before.
export function postBodyText(post) {
  const cap = String(post?.caption || '').trim();
  const lanes = post?.platforms || [];
  if (cap && (!lanes.length || lanes.some((p) => laneRowText(post, p) === cap))) return cap;
  for (const p of lanes) {
    const text = laneRowText(post, p);
    if (text) return text;
  }
  return cap;
}

// The body a row shows (postBodyText), line breaks kept. Under a published title whose words the
// body repeats as its first line, that line is dropped (it would say the same words twice).
// Without a published title nothing is ever stripped: the body is the whole text.
export function postCaptionBody(post) {
  const cap = postBodyText(post);
  if (!cap) return '';
  const title = postPublishedTitle(post);
  if (!title) return cap;
  const lines = cap.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (first === -1 || lines[first].trim() !== title) return cap;
  return lines.slice(first + 1).join('\n').trim();
}

// The same body as ONE run (line breaks joined with spaces), for rows that clamp it to a few
// lines: the body is one paragraph in one weight, never a title plus a grey remainder.
export function postCaptionRun(post) {
  return postCaptionBody(post).split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
}

// Mandate F: the shared "what belongs in the Active campaigns picker" rule. An
// archived campaign (active !== true) must never appear in the top picker - it
// stays reachable only through the "All campaigns" filter mode. One source of
// truth so the picker and the campaign management table agree.
export function activeCampaigns(campaigns) {
  return (campaigns || []).filter((c) => c.active === true);
}

// The campaigns a NEW post may go into. The server refuses an archived one (campaign_archived).
export const openCampaigns = (campaigns) => (campaigns || []).filter((c) => c.active !== false);

// ── The ONE readiness judge for a "Respond for me" reply lane ──────────────────────────
// Every surface that names a reply lane's state (the Radar Auto-Antwort lane list, the Settings
// "Für mich antworten" ledger) calls this, so one lane never reads two ways. It folds the two
// engine facts GET /api/engage carries per lane:
//   credential  the stored-credential fact: 'none' | 'stored' | 'live' for an API lane, null for
//               a browser lane (its credential is the owner's Chrome login)
//   reason      the engage probe's verdict ('checking' = nothing has probed it yet)
// Returns one of: 'no_credential' | 'not_checked' | 'checking' | 'ready' | 'not_logged_in' |
// 'wrong_account' | 'confirm_handle' | 'cooling_down'.
//   - a probe verdict keeps its own word (a failed API probe already reads no_credential). It
//     is also what the engine acts on (`usable` follows it), so the word never outruns it.
//   - 'checking' only while a probe is genuinely in flight (`probing`), never a resting state.
//   - never probed, nothing stored: "Nicht verbunden", with the connect route.
//   - never probed, a credential the Setup liveness probe proved: ready (the same probe engage
//     runs for an API lane).
//   - anything else (stored, or a browser lane nobody probed) is "Noch nicht geprüft".
export function replyLaneState(runtime, { probing = false } = {}) {
  const rt = runtime || {};
  if (rt.reason && rt.reason !== 'checking') return rt.reason;
  if (probing) return 'checking';
  if (rt.credential === 'none') return 'no_credential';
  if (rt.credential === 'live') return 'ready';
  return 'not_checked';
}

// ── Spec 37: the account-warmth publish ADVISORY judge (app-side MIRROR twin) ──────────
// A mirror of lib/lane-readiness.mjs#laneReadiness. The browser bundle cannot import lib/
// (server boundary - the same reason postNeedsMedia above is duplicated), so this is a
// hand-kept twin. ONE shared fixture (lib/lane-readiness.mjs READINESS_CASES) guards that
// this twin and the engine judge never drift (app twin test + node test both iterate it).
// After the 2026-07-13 reversal the judge no longer routes: it returns { advisories }
// (display-only warnings that accumulate); every approved reddit post auto-publishes. Keep
// the RULES and the advisory { code, params } shapes byte-identical to the engine.
export const MANUAL_LANES = new Set(['reddit']); // mirror of lib/lane-readiness.mjs (the fence)
export const WARMTH_MIN_AGE_DAYS = 30;
export const WARMTH_MIN_KARMA = 100;
export function laneReadiness(lane, inputs = {}) {
  if (!MANUAL_LANES.has(lane)) return { advisories: [] };
  const { accountAgeDays, linkKarma, commentKarma, subRequirementsMet, isPromo } = inputs || {};
  const advisories = [];
  if (isPromo !== false) advisories.push({ code: 'promo', params: {} });
  const age = Number(accountAgeDays);
  const lk = Number(linkKarma);
  const ck = Number(commentKarma);
  const karmaKnown = Number.isFinite(lk) && Number.isFinite(ck);
  const karma = karmaKnown ? lk + ck : null;
  if (!Number.isFinite(age) || !karmaKnown || age < WARMTH_MIN_AGE_DAYS || karma < WARMTH_MIN_KARMA) {
    advisories.push({ code: 'cold', params: { ageDays: Number.isFinite(age) ? age : null, karma } });
  }
  if (subRequirementsMet !== true) advisories.push({ code: 'subRequirements', params: {} });
  return { advisories };
}

// Extract the reddit warmth (state.reddit.warmth, surfaced on the setup reddit entry)
// into laneReadiness's warmth inputs. A missing warmth passes undefined age/karma so the
// judge fail-closes to 'cold'. `setup` is the useSetup() payload ({ platforms:[...] }).
export function redditWarmthInputs(setup) {
  const w = (setup?.platforms || []).find((p) => p.platform === 'reddit')?.warmth || null;
  return {
    accountAgeDays: w ? w.ageDays : undefined,
    linkKarma: w ? w.linkKarma : undefined,
    commentKarma: w ? w.commentKarma : undefined,
  };
}
export function redditWarmth(setup) {
  return (setup?.platforms || []).find((p) => p.platform === 'reddit')?.warmth || null;
}

// The Reddit karma builder (warm-up mode). A cold account's posts get filtered, so the loop is:
// comment genuinely to earn standing, watch the numbers climb, and only post once warm. These
// helpers are pure and display-only; the warm threshold is the SAME WARMTH_MIN_* the judge uses,
// so the gauge and the `cold` advisory can never disagree.

// The account's standing derived from the cached warmth ({ ageDays, linkKarma, commentKarma,
// karma }). Returns null when warmth was never probed (the gauge then shows a connect/measure
// prompt, never a fabricated 0 - data honesty). `warm` is true ONLY when BOTH gates are known
// and met, matching laneReadiness's `cold` predicate exactly.
export function warmthStanding(warmth) {
  if (!warmth || typeof warmth !== 'object') return null;
  const age = Number(warmth.ageDays);
  const lk = Number(warmth.linkKarma);
  const ck = Number(warmth.commentKarma);
  const ageKnown = Number.isFinite(age);
  const karmaKnown = Number.isFinite(lk) && Number.isFinite(ck);
  const karma = karmaKnown ? lk + ck : (Number.isFinite(Number(warmth.karma)) ? Number(warmth.karma) : null);
  const warm = ageKnown && karma != null && age >= WARMTH_MIN_AGE_DAYS && karma >= WARMTH_MIN_KARMA;
  return {
    ageDays: ageKnown ? age : null,
    linkKarma: Number.isFinite(lk) ? lk : null,
    commentKarma: Number.isFinite(ck) ? ck : null,
    karma,
    warm,
    // How far to warm, per gate; 0 once met, null when the input was never measured.
    toKarma: karma == null ? null : Math.max(0, WARMTH_MIN_KARMA - karma),
    toDays: ageKnown ? Math.max(0, WARMTH_MIN_AGE_DAYS - age) : null,
  };
}

// A warm-up (karma) query: the one flag that turns an ordinary Radar query into a karma builder.
export function isWarmupQuery(q) { return Boolean(q && q.warmup === true); }

// A brand-mention (reputation) query: the R9 flag that turns an ordinary Radar query into a watch
// for people talking ABOUT the brand, not buying intent.
export function isMentionQuery(q) { return Boolean(q && q.mention === true); }

// CLIENT MIRROR of lib/radar-prompt.mjs `brandBlock`: the exact "THE BRAND / THE PRODUCT" block the
// Radar agent will see, so the Setup card can show a faithful live preview. The server function is
// the source of truth; this mirrors it (the same pattern as signalIsMention/signalIsKarma mirroring
// server logic) because a Node lib cannot be imported into the browser bundle. Keep the two in step:
// if brandBlock changes, change this too. Returns '' when facts is empty (the pendpost-default case).
export function radarBrandPreview(brand) {
  const facts = brand && typeof brand.facts === 'string' ? brand.facts.trim() : '';
  if (!facts) return '';
  const audience = brand && typeof brand.audience === 'string' ? brand.audience.trim() : '';
  const notFor = brand && typeof brand.notForClaims === 'string' ? brand.notForClaims.trim() : '';
  const lines = [
    'THE BRAND / THE PRODUCT (the only facts you may state about it - nothing beyond this, and never',
    'invent a limitation either; if you do not know whether it does something, leave it out):',
    facts,
  ];
  if (audience) lines.push(`Who it serves: ${audience}`);
  if (brand.isSupplyOnly === true) {
    const who = audience ? ` (its audience is ${audience})` : '';
    lines.push(`A genuine signal is someone who could BECOME part of, or SUPPLY to, this product${who}. Someone merely LOOKING FOR what that audience offers is the wrong side of the market: treat it as out of scope - watch or ignore it, never draft a reply to it.`);
  }
  if (notFor) lines.push(`Never claim: ${notFor}`);
  return lines.join('\n');
}

// Is this signal a brand-mention item? True iff the saved search it matched is a mention query.
// Signals carry only the query ID (matchedQuery), so the query list is the source of truth -
// mirrors signalIsKarma exactly.
export function signalIsMention(signal, radar) {
  const qid = signal && signal.matchedQuery;
  if (!qid) return false;
  const qs = Array.isArray(radar?.queries) ? radar.queries : [];
  return qs.some((q) => isMentionQuery(q) && q.id === qid);
}

// Is this signal a karma-building item? True iff the saved search it matched is a warm-up query.
// Signals carry only the query ID (matchedQuery), so the query list is the source of truth.
export function signalIsKarma(signal, radar) {
  const qid = signal && signal.matchedQuery;
  if (!qid) return false;
  const qs = Array.isArray(radar?.queries) ? radar.queries : [];
  return qs.some((q) => isWarmupQuery(q) && q.id === qid);
}

// A karma item is a POST IDEA (a non-promo post to submit) rather than a comment target when it
// points at the subreddit itself instead of a thread: a real Reddit thread permalink carries
// `/comments/`, a subreddit link does not. The warm-up scan brief writes post ideas exactly that
// way (subreddit url, drafted post in the text), so the shape is the marker - no extra field to
// store. Caller gates this behind signalIsKarma so an ordinary reddit thread never qualifies.
export function signalIsPostIdea(signal) {
  if (!signal || signal.source !== 'reddit') return false;
  const url = String(signal.url || '');
  return /^https?:\/\//.test(url) && !/\/comments\//.test(url);
}

// The post's lanes that pendpost CANNOT publish to, because they are not connected - read
// from pendpost_health's setup (lib/setup.mjs), the same shape redditWarmth reads.
//
// Why this exists: approving is a no-op on an unconnected lane. setApproval checks the actor
// and self-approval and never connectivity, and the button was never disabled, so the one
// place an operator decides whether a post goes out was the one place that could not tell
// them it would not. The post then sat in the queue failing at publish time, forever.
//
// A 'skipped' lane is deliberately NOT unconnected: the operator said they are not using it,
// so the post is theirs to place and there is nothing to fix. Only an incomplete lane - one
// that is meant to work and does not - earns the hand-off. Unknown platform ids are ignored
// rather than guessed at: absence of evidence is not evidence of disconnection, and a false
// "you must post this yourself" on a working lane is the worse error.
export function unconnectedLanes(post, setup) {
  const rows = setup?.platforms;
  if (!Array.isArray(rows) || !rows.length) return [];
  // Reply-only lanes (Bluesky) have no Setup card and come beside the platforms (lib/setup.mjs).
  const replyRows = Array.isArray(setup.replyLanes) ? setup.replyLanes : [];
  return (post?.platforms || []).filter((p) => {
    const row = [...rows, ...replyRows].find((r) => r.platform === p || r.platform === setupIdOf(p));
    return row ? row.status === 'incomplete' : false;
  });
}

// Where the operator is supposed to put a post pendpost cannot publish for them.
//
// Why this exists: the hand-off copied the caption and then opened `radarReplyTo.url ||
// externalUrl`, which a normal planned post carries neither of. So the button handed back a
// clipboard and no destination, and nothing on screen said where the text was meant to go.
// That is the dead end the hand-off was built to remove, one step further along.
//
// ONE rule for the table, so this never becomes a pile of per-platform guesses: every entry
// is the platform's OWN documented share/submit intent, built only from values we already
// hold. A lane we cannot resolve honestly returns { platform, url: null } - the destination
// NAME is still true and the UI says it plainly, but no URL is ever invented (the
// derivePermalinks discipline, lib/plans.mjs). Reddit-without-a-subreddit additionally
// carries reason: 'noSubreddit' so the UI can offer the fix instead of silence.
//
// Note which lanes can resolve at all while DISCONNECTED, because that is the whole case
// here: reddit works because the subreddit is a PLAN field (per-post, spec 36) with a config
// default behind it, and mastodon works because MASTODON_INSTANCE_URL is readable while the
// token is missing. Everything else has nothing to build from until it is connected.
export const HANDOFF_URL_BUDGET = 2000;

function withinBudget(url) {
  return url.length <= HANDOFF_URL_BUDGET;
}

// The client-side twin of the engine's link-capture gate (externalUrl/postedUrl "must be
// an absolute http(s) URL"): validating BEFORE the send lets the capture rows refuse a
// bad paste with a localized message instead of surfacing the raw English engine string.
export function isAbsoluteHttpUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// The text a lane would ACTUALLY publish - the same override precedence the engines
// resolve at publish time. The hand-off used to copy post.caption alone, but reddit
// publishes (redditText || caption), X publishes (xCaption || caption), and so on -
// so the clipboard could differ from what the approval gate approved, leaking the
// "post exactly this" promise (ux-audit dim-1, gap G5).
//
// ONE table, and every row is COPIED from the engine's own resolver line, never
// invented here: x-social.mjs tweetText, telegram-social.mjs / discord-social.mjs
// messageText, tiktok-social.mjs captionText, mastodon-social.mjs statusText,
// nostr-social.mjs noteText, reddit-social.mjs bodyText, pinterest-social.mjs
// pinDescription, wordpress-social.mjs bodyMarkdown, ghost-social.mjs postHtml
// (markdown source, pre-render). youtube is the one lane with NO caption fallback
// (yt-social.mjs buildMeta: snippet.description = post.description || '') - handing
// over the caption there would hand over text the engine never publishes. Every
// other lane (gbp, and any future id) publishes the shared
// caption, which the default row expresses.
const LANE_TEXT_PRECEDENCE = {
  x: ['xCaption', 'caption'],
  telegram: ['tgCaption', 'caption'],
  discord: ['dcCaption', 'caption'],
  tiktok: ['ttCaption', 'caption'],
  mastodon: ['mastodonCaption', 'caption'],
  nostr: ['nostrCaption', 'caption'],
  reddit: ['redditText', 'caption'],
  pinterest: ['pinDescription', 'caption'],
  wordpress: ['body', 'caption'],
  ghost: ['body', 'caption'],
  youtube: ['description'],
  instagram: ['igCaption', 'caption'],
  facebook: ['fbCaption', 'caption'],
  linkedin: ['liCaption', 'caption'],
  bluesky: ['bskyCaption', 'caption'],
};

export function effectiveLaneText(post, platform) {
  const fields = LANE_TEXT_PRECEDENCE[platform] || ['caption'];
  for (const field of fields) {
    const value = String(post?.[field] || '').trim();
    if (value) return value;
  }
  return '';
}

// What posting by hand puts on the clipboard: the text of these platforms, or, where their texts
// differ, every text under the names of the platforms it is for.
export function handOffText(post, lanes, nameOf = (p) => p) {
  const groups = new Map();
  for (const p of lanes) {
    const text = effectiveLaneText(post, p);
    if (text) groups.set(text, [...(groups.get(text) || []), nameOf(p)]);
  }
  if (!groups.size) return String(post?.caption || '').trim();
  if (groups.size === 1) return [...groups.keys()][0];
  return [...groups].map(([text, names]) => `${names.join(', ')}:\n${text}`).join('\n\n');
}

export function handOffTarget(post, platform, accounts) {
  // Prefill with the lane's EFFECTIVE text, so the submit page shows the same text
  // the engine would have published (and the same text the hand-off clipboard holds).
  const caption = effectiveLaneText(post, platform);
  if (platform === 'reddit') {
    const sub = String(post?.redditSubreddit || accounts?.reddit?.subreddit || '')
      .replace(/^\/?r\//, '')
      .trim();
    if (!sub) return { platform, url: null, reason: 'noSubreddit' };
    const base = `https://www.reddit.com/r/${sub}/submit`;
    const label = `r/${sub}`;
    const q = new URLSearchParams();
    const title = String(post?.title || '').trim();
    if (title) q.set('title', title);
    // A link post prefills the URL field; a self post prefills the body. Never both:
    // reddit's submit page is one or the other, and sending both picks for the operator.
    const link = String(post?.redditUrl || '').trim();
    if (link) q.set('url', link);
    else if (caption) q.set('text', caption);
    const full = `${base}?${q}`;
    if (withinBudget(full)) return { platform, url: full, label, truncated: false };
    // Over budget: drop the body, keep the title. The caption is on the clipboard either
    // way, so the operator loses a paste, not the text - and the hint says so.
    q.delete('text');
    const short = q.size ? `${base}?${q}` : base;
    return { platform, url: short, label, truncated: true };
  }
  if (platform === 'x') {
    const url = caption ? `https://x.com/intent/post?text=${encodeURIComponent(caption)}` : 'https://x.com/intent/post';
    return withinBudget(url)
      ? { platform, url, label: 'X', truncated: false }
      : { platform, url: 'https://x.com/intent/post', label: 'X', truncated: true };
  }
  if (platform === 'mastodon') {
    const instance = String(accounts?.mastodon?.instanceUrl || '').replace(/\/+$/, '').trim();
    if (!instance) return { platform, url: null };
    const label = instance.replace(/^https?:\/\//, '');
    const url = caption ? `${instance}/share?text=${encodeURIComponent(caption)}` : `${instance}/share`;
    return withinBudget(url)
      ? { platform, url, label, truncated: false }
      : { platform, url: `${instance}/share`, label, truncated: true };
  }
  return { platform, url: null };
}

// A radar Mastodon signal's `url` is the post's canonical URL on the AUTHOR's instance.
// Opening it lands the operator anonymously on a remote instance, so we route to the HOME
// instance where they are signed in. `externalId` is a home-instance id ONLY for signals from
// the engine's own home-instance search (it differs from the id in the remote url). Agent-found
// signals carry the author-instance id (== the url's trailing id) or a sha256 fallback: pairing
// that with the home host 404s (2026-09-30). For those, the home instance resolves the canonical
// url itself via authorize_interaction. Non-Mastodon sources and the disconnected case pass the
// URL through unchanged, mirroring handOffTarget.
export function mastodonThreadUrl({ source, url, author, externalId } = {}, accounts) {
  if (source !== 'mastodon') return url || null;
  const instance = String(accounts?.mastodon?.instanceUrl || '').replace(/\/+$/, '').trim();
  if (!instance) return url || null;
  const acct = String(author || '').replace(/^@/, '').trim();
  const id = String(externalId || '').trim();
  const home = hostOf(instance);
  if (url && home && hostOf(url) === home) return url;                // already on the home instance
  const urlId = (String(url || '').match(/\/(\d+)\/?$/) || [])[1] || '';
  if (acct && /^\d+$/.test(id) && id !== urlId) return `${instance}/@${acct}/${id}`; // home-search id
  if (url) return `${instance}/authorize_interaction?uri=${encodeURIComponent(url)}`; // resolver
  return null;
}

function hostOf(u) {
  try { return new URL(u).host.toLowerCase(); } catch { return ''; }
}

// The publish advisories for ONE reddit post, as displayed in the app (the Freigaben warmth
// warning). Fed by the post's isPromo + the cached warmth + subRequirementsMet. These are
// display-only: every approved reddit post auto-publishes regardless (owner: warn-and-allow).
// `subRequirementsMet` defaults true (optimistic) because the app does not run a live per-card
// presubmit - a genuinely sub-unmet post's subreddit problems surface via the PlatformBlockers panel.
export function redditPostReadiness(post, setup, subRequirementsMet = true) {
  if (!(post?.platforms || []).includes('reddit')) return { advisories: [] };
  // A Radar reply-to-external (spec 34) is human-gated and handled entirely by the radar path -
  // it is NOT a warmth-screened submission, so it carries no advisories here.
  if (post?.radarReplyTo) return { advisories: [] };
  return laneReadiness('reddit', { ...redditWarmthInputs(setup), isPromo: post?.isPromo, subRequirementsMet });
}

// DISPLAY ONLY (deliberately not in the judge, and not in the shared READINESS_CASES fixture):
// `cold` and `promo` together is not two pieces of news, it is one. A new account posting a
// promotional link is precisely the pattern Reddit's sitewide spam filter exists to catch, and
// showing the two as separate "heads-up" clauses is what let a launch post go out and get
// filtered. Collapsed, the operator gets one sentence that says what to DO instead. The engine
// judge (lib/lane-readiness.mjs) still emits both codes unchanged, so nothing downstream of it
// moves - this is a rendering merge, and the twin tests passing untouched is the proof.
function collapseColdPromo(list) {
  const cold = list.find((a) => a.code === 'cold');
  if (!cold || !list.some((a) => a.code === 'promo')) return list;
  // Keep the cold advisory's params (the age/karma numbers the sentence quotes) and drop the
  // promo row; any other advisory (subRequirements) keeps its own place after it.
  return [{ code: 'coldPromo', params: cold.params }, ...list.filter((a) => a.code !== 'cold' && a.code !== 'promo')];
}

// Localize the accumulated advisories ({ code, params }[]) into one warning string - used by
// the Freigaben warmth warning. `t` is injected (this stays a pure helper). A null age/karma
// (warmth never probed) renders as "?" so the sentence never says "null". The locale strings
// use {n} (days) / {k} (karma), matching Setup's setup.reddit.warmth.cold.
export function readinessAdvisoryText(t, advisories) {
  const list = collapseColdPromo(Array.isArray(advisories) ? advisories.filter((a) => a && a.code) : []);
  if (!list.length) return '';
  return list
    .map((a) => {
      const p = a.params || {};
      return t(`readiness.reason.${a.code}`, {
        n: p.ageDays == null ? '?' : p.ageDays,
        k: p.karma == null ? '?' : p.karma,
      });
    })
    .join(' · ');
}

export const TYPE_LABEL = {
  reel: 'Reel', story: 'Story', video: 'Video', text: 'Text', poll: 'Poll', carousel: 'Carousel',
  'youtube-short': 'YouTube Short', 'youtube-longform': 'YouTube Video', image: 'Image',
  'nostr-longform': 'Nostr article',
};

// C+D: the single source of truth for a post's media-container aspect, keyed by
// type. The calendar Week card and PostPreview both resolve their box height from
// this so a landscape YouTube longform reads SHORT (16:9) and a portrait reel reads
// TALL (9:16) instead of every type being force-cropped into one 9:16 frame; width
// stays uniform because the grid column owns it. Unknown/missing types fall back to
// the tall 9:16 box (the create-mode story/reel default).
const TYPE_ASPECT = {
  'youtube-longform': 'aspect-video', // 16:9 short
  video: 'aspect-[4/5]', // feed video
  image: 'aspect-square',
  text: 'aspect-[1.91/1]', // matches the LinkedIn card preview ratio
  'nostr-longform': 'aspect-[1.91/1]', // spec 18: a NIP-23 article card (reuses text's ratio)
  poll: 'aspect-[1.91/1]', // spec 10: a media-less text-card ratio (no media box)
  // Spec 05: the FALLBACK box for an album whose slides are not probed yet. The real
  // shape comes from carouselFrame(media.items) via mediaAspect below - square is only
  // the honest "unknown" default (IG's own default album frame), never a claim.
  carousel: 'aspect-square',
  reel: 'aspect-[9/16]', story: 'aspect-[9/16]', 'youtube-short': 'aspect-[9/16]',
};
export function coverAspect(type) {
  return TYPE_ASPECT[type] || 'aspect-[9/16]';
}

// The single source of truth for a probed render's box aspect, keyed by the
// backend's resolution label (lib/assets.mjs specChecks). Shared by the Assets
// grid AND mediaAspect below so the two can never drift. 'other'/unknown is absent
// on purpose - the caller falls back to the type-based aspect.
export const RES_ASPECT = {
  'story-9x16': 'aspect-[9/16]',
  'feed-4x5': 'aspect-[4/5]',
  'square-1x1': 'aspect-square',
};

// The same probed labels as a HUMAN-READABLE ratio, for the one place a carousel
// can honestly state its shape: the album itself. Deliberately a twin of RES_ASPECT
// rather than a merge - one is a Tailwind box class, the other is copy - and 'other'
// is absent from both on purpose (an off-spec file has no ratio to claim).
export const RES_RATIO = {
  'story-9x16': '9:16',
  'feed-4x5': '4:5',
  'square-1x1': '1:1',
};

// Spec 05: a carousel has no single media file, so its frame and its ratio have to
// come from the resolved SLIDES (post.media.items[], lib/plans.mjs resolveMediaItems)
// rather than from the type. Returns:
//   aspect - the box to draw. The FIRST probed slide wins, because that is the shape
//            the lane crops the album to; with object-contain an odd slide then
//            letterboxes visibly instead of being silently cropped.
//   ratio  - claimed ONLY when every probed slide agrees. Same honesty rule as
//            typeRatio below: silence beats a ratio that is wrong for some slide.
//   mixed  - true when the probed slides disagree, so the UI can say so. Not a
//            blocker: a mixed album publishes, it just crops on IG.
// 'other' and an unprobed null are "unknown", NOT a third shape - an unscanned slide
// must never make a uniform album read as mixed.
export function carouselFrame(items) {
  const labels = (Array.isArray(items) ? items : [])
    .map((it) => it?.resolution)
    .filter((r) => r && r !== 'other');
  const shapes = [...new Set(labels)];
  return {
    aspect: RES_ASPECT[labels[0]] || coverAspect('carousel'),
    ratio: shapes.length === 1 ? RES_RATIO[shapes[0]] : null,
    mixed: shapes.length > 1,
  };
}

// The cover box aspect for a PLANNER post: drive it off the media file's real
// measured shape when the asset scan has probed it (post.media.resolution), so a
// LinkedIn 4:5 video reads 4:5 and a 9:16 one reads 9:16 - instead of forcing every
// `video` type into one 4:5 box. Falls back to the type-keyed coverAspect when the
// probe is unknown ('other', not yet scanned, or a media-less text post).
export function mediaAspect(post) {
  // Spec 05: a carousel's shape lives on its slides, never on the (always null)
  // single media.resolution. Handled HERE rather than at each call site so the
  // Planner card, the preview and every future consumer are fixed at once.
  if (post?.type === 'carousel') return carouselFrame(post?.media?.items).aspect;
  return RES_ASPECT[post?.media?.resolution] || coverAspect(post?.type);
}

// --- Grid-crop preview (how a tall cover looks on a platform's profile grid) ---
//
// The reel PLAYER (feed + Reels tab) shows the full 9:16 - nothing is cut. But the
// profile GRID and Explore tiles center-crop that 9:16 cover to the grid tile ratio,
// silently trimming the top and bottom. Operators put title text there, so the grid
// often chops the very thing the cover was made to say. These helpers model that crop
// so the preview and the Planner can show the cover AS THE GRID WILL CROP IT.

// The numeric source aspect (width/height) of a post's cover, for crop math. The probe
// wins (same precedence as mediaAspect); type is the fallback when the file is not yet
// scanned or is off-spec ('other'). approximate=true whenever the number came from the
// type, so the UI can say so instead of implying a pixel-exact crop.
const RES_RATIO_NUM = { 'story-9x16': 9 / 16, 'feed-4x5': 4 / 5, 'square-1x1': 1 };
const TYPE_RATIO_NUM = {
  reel: 9 / 16, story: 9 / 16, 'youtube-short': 9 / 16,
  video: 4 / 5, image: 1, carousel: 1, 'youtube-longform': 16 / 9,
};
function sourceRatioNum(post) {
  if (post?.type === 'carousel') {
    const label = (Array.isArray(post?.media?.items) ? post.media.items : [])
      .map((it) => it?.resolution).find((r) => r && r !== 'other');
    if (label && RES_RATIO_NUM[label] != null) return { num: RES_RATIO_NUM[label], approximate: false };
    return { num: TYPE_RATIO_NUM.carousel, approximate: true };
  }
  const r = post?.media?.resolution;
  if (r && RES_RATIO_NUM[r] != null) return { num: RES_RATIO_NUM[r], approximate: false };
  const byType = TYPE_RATIO_NUM[post?.type];
  return byType != null ? { num: byType, approximate: true } : null;
}

// The single source of truth for a platform's profile-grid tile shape for VERTICAL
// covers. Only platforms whose grid tile is less-tall than a 9:16 cover appear here;
// a platform absent from the map imposes no grid crop (YouTube Shorts plays full
// 9:16; LinkedIn/X play native with no grid tile). Modeled and honestly approximate -
// platforms change these, so this is the ONE place to update. Ratios are width/height.
export const GRID_CROP = {
  instagram: { ratio: 4 / 5, aspect: 'aspect-[4/5]' }, // portrait grid tile (since 2025)
  facebook: { ratio: 4 / 5, aspect: 'aspect-[4/5]' }, // reels grid, portrait
  tiktok: { ratio: 3 / 4, aspect: 'aspect-[3/4]' },
  pinterest: { ratio: 2 / 3, aspect: 'aspect-[2/3]' },
};

// Given a post, which of its target platforms crop the cover on their grid, and by
// how much. `cropped` is true only when the source cover is TALLER (smaller w/h) than
// a target grid ratio. `tightest` is the worst-case crop (largest grid ratio = most
// trimmed); `keptFraction` = source/grid = the share of height that survives, centered.
// Stories are excluded on purpose: an IG/FB story is ephemeral and never hits the grid.
export function gridCropInfo(post) {
  const empty = { cropped: false, platforms: [], tightest: null, keptFraction: 1, approximate: false, aspect: null };
  if (post?.type === 'story') return empty;
  const src = sourceRatioNum(post);
  if (!src || src.num == null) return empty;
  const targets = (post?.platforms || [])
    .map((p) => {
      const g = GRID_CROP[p];
      return g && g.ratio > src.num + 1e-6 ? { platform: p, ratio: g.ratio, aspect: g.aspect } : null;
    })
    .filter(Boolean);
  if (!targets.length) return { ...empty, approximate: src.approximate };
  const tightest = targets.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  return {
    cropped: true,
    platforms: targets,
    tightest,
    keptFraction: src.num / tightest.ratio,
    approximate: src.approximate,
    aspect: tightest.aspect,
  };
}

// The aspect a PLANNER card should draw so it mirrors the profile grid: the tightest
// cropping target's tile when the cover is cropped, else today's native mediaAspect.
// Reuses mediaAspect for the no-crop fallback so the two can never drift.
export function gridDisplayAspect(post) {
  const info = gridCropInfo(post);
  return info.cropped ? info.aspect : mediaAspect(post);
}

// Is this post's media a still image? The server's probe is authoritative
// (lib/assets.mjs IMAGE_CODECS -> media.kind), and the extension test only covers
// the window before a new file is scanned. Deliberately keyed on the MEDIA, not on
// post.type: a mistyped post (type=video carrying a JPEG) still renders honestly,
// and every consumer asks the question the same way. Drives the preview's img-vs-
// video branch, the file-row icon, and the cover editor's gate - which is why it
// lives here instead of being re-derived at each call site.
// The served url is /media?p=<path>&clientId=<id> (lib/plans.mjs mediaUrl stamps the owning
// client), so the extension ends the PATH, not the url: it may be followed by a query part.
// Missing that read every unprobed still as a video, which errored into a document tile.
export function isImageMedia(media) {
  return media?.kind === 'image' || /\.(jpe?g|png|webp|gif)(?=$|[?&#])/i.test(media?.url || '');
}
// A post with something to look at: a render, a cover, an album slide or a hero image. A text
// post has none, so a media-first row (Planner List, Freigaben, Published) shows a quiet lane
// tile in its media column instead of a thumbnail.
export function hasVisual(post) {
  const m = post?.media;
  return Boolean(post?.image || m?.cover || m?.url || m?.path || m?.exists || (Array.isArray(m?.items) && m.items.some((it) => it?.url)));
}
// CI-2 / mirrors lib/plans.mjs#postNeedsMedia (server, kept as a small local copy
// so the browser bundle never imports the server-only lib module - same pattern as
// PostDetail's COMMENT_CAPABLE_PLATFORMS/EDIT_LANE_ID). Text/article posts
// (LinkedIn), native polls (spec 10) and Nostr NIP-23 long-form articles (spec 18)
// carry no media by design; every other type does. Gates the validate-media probe
// (useValidateMedia) so a media-less post never fires GET .../validate-media - the
// server 404s (media_missing) on a post with no file/path, which is expected there
// but is just console noise on a type that was never going to have media.
export function postNeedsMedia(post) {
  return !['text', 'poll', 'nostr-longform'].includes(post?.type);
}

export const PLATFORMS = ['facebook', 'instagram', 'linkedin', 'youtube', 'x', 'telegram', 'discord', 'reddit', 'pinterest', 'tiktok', 'mastodon', 'bluesky', 'wordpress', 'ghost', 'nostr', 'gbp'];

// Posts on Bluesky are still being tried out: offered only where the owner switched them on
// (posting.beta.blueskyPosts). An answer from Radar is not such a post and has no place in the form.
export const blueskyOn = (posting) => posting?.beta?.blueskyPosts === true;
export const isRadarReply = (post) => Boolean(post?.radarReplyTo);

// The X developer portal where the operator tops up API credits (the account-level
// fix for an HTTP 402 credits-depleted lane halt). Single-sourced in the setup
// payload (lib/playbooks.mjs -> setup.platforms[].playbook.portalUrl); this constant
// is the fallback for surfaces that do not carry the health payload (e.g. Activity),
// and mirrors that value. Keep the two in step if X ever moves the portal.
export const X_PORTAL_URL = 'https://developer.x.com/en/portal/dashboard';

// The Google Cloud "APIs & Services" library, where the owner ENABLES a disabled
// API (the YouTube Data / Analytics API being off in the GCP project - the fix for
// an `api_disabled` degrade, which a reconnect never resolves). Used only as the
// fallback for a surface whose row carries no exact activation URL (the engine
// attaches the precise `helpUrl` - errors[0].extendedHelp - whenever Google supplies
// one; e.g. the daily insights-fetch summary row has only the class string).
export const GCP_APIS_CONSOLE_URL = 'https://console.cloud.google.com/apis/library';

// The authorable post formats, in menu order. Shared by the Composer's format
// select and the PostDetail quick-edit select so the two lists can never drift.
// 'poll' (spec 10) is a media-less native poll offered only on the seven poll lanes.
// 'carousel' (spec 05) is a media-backed native album offered only on the carousel lanes.
// 'image' (spec 16) is a media-BACKED single-image TYPE offered ONLY on reddit (a Reddit
// image submission); it is an OPT_IN format (below) so it never leaks to another lane.
export const TYPES = ['reel', 'story', 'video', 'text', 'youtube-short', 'youtube-longform', 'poll', 'carousel', 'image', 'nostr-longform'];

// A12: the formats a given lane can actually publish, so a text-only lane
// (x/mastodon/nostr/…) is never offered "Reel"/"Story" and a feed lane is never
// offered a YouTube format. The visual feeds (instagram/tiktok) take reel/story/
// video; youtube takes its two native formats + plain video; every text/chat/blog
// lane publishes text or a plain video. EVERY real lane has an explicit entry below;
// an empty/unknown id falls back to BASE_FALLBACK_FORMATS (never the full TYPES), which
// deliberately EXCLUDES the opt-in TYPEs (poll/carousel) so a newly added TYPE can never
// auto-leak to an unlisted lane - the pinterest-offered-Poll regression this fixes (a
// lane opts IN to poll/carousel by unioning it into its own array, never via the fallback).
// For a MULTI-platform post the caller unions each lane's set (in TYPES order).
const VISUAL_LANE_FORMATS = ['reel', 'story', 'video'];
const TEXT_LANE_FORMATS = ['text', 'video'];
// Spec 10: the seven poll-capable lanes ADD 'poll' to their format list via their OWN
// array (`[...TEXT_LANE_FORMATS, 'poll']`) - never by mutating the shared
// TEXT_LANE_FORMATS const, which would leak the poll format to fb/wordpress/ghost/gbp
// (they also use it but publish no native poll).
const POLL_LANE_FORMATS = [...TEXT_LANE_FORMATS, 'poll'];
// Spec 05: the carousel-capable lanes ADD 'carousel' to their format list via their OWN
// array - never by mutating a shared const, which would leak the native-album format to
// tiktok/nostr/... (they assemble no carousel: tiktok photo-mode + nostr have no engine
// branch). facebook has its own explicit entry below (issue #7). instagram rides the visual set;
// x/linkedin/telegram/discord/reddit ride the poll set; pinterest has its OWN explicit
// entry (below) so it offers carousel WITHOUT the poll leak the old full-TYPES fallback
// caused (spec 05 review #7 - pinterest has no poll engine).
const VISUAL_CAROUSEL_FORMATS = [...VISUAL_LANE_FORMATS, 'carousel'];
const POLL_CAROUSEL_FORMATS = [...POLL_LANE_FORMATS, 'carousel'];
// The opt-in TYPEs kept OUT of the fallback so no future TYPE auto-leaks to an unlisted
// lane; a lane offers one only by unioning it into its own array above. Spec 16 adds
// 'image' here so the Reddit-only image TYPE can never leak to another lane's format
// select; spec 18 adds 'nostr-longform' so the Nostr-only NIP-23 article TYPE stays
// nostr-exclusive (only nostr unions it in below).
const OPT_IN_FORMATS = ['poll', 'carousel', 'image', 'nostr-longform'];
const BASE_FALLBACK_FORMATS = TYPES.filter((t) => !OPT_IN_FORMATS.includes(t));
// Spec 16: reddit ADDS 'image' to its own array (never via the fallback) - so ONLY reddit
// offers the image submission TYPE, alongside the poll + carousel it already gained.
const REDDIT_FORMATS = [...POLL_CAROUSEL_FORMATS, 'image'];
// Spec 17: pinterest's PLATFORM_FORMATS is now an EXPLICIT, HONEST list of what the
// pin engine actually publishes - a native video pin (type=video, spec 17), a native
// carousel pin (type=carousel, spec 05) and a plain image pin (type=image, the
// same public-imageUrl path reddit's type=image also opts into). It no longer
// borrows reel/story/text/youtube-short/youtube-longform from the base fallback -
// the pin engine never assembled those as anything but an untyped image pin, so
// offering them was a leftover from the pre-spec-05 full-TYPES fallback (tidy fold-
// in flagged by spec 17). Existing posts of a since-dropped type keep publishing
// (cmdPublishDue still branches on post.type, not on this offered set) - this only
// changes what the Composer/PostDetail format selects OFFER going forward.
const PLATFORM_FORMATS = {
  // Spec 39: instagram ADDS 'image' to its own array (never via the shared consts -
  // the OPT_IN anti-leak rule): the feed IMAGE container publishes from the public
  // imageUrl, the same transport pinterest's image pin uses.
  instagram: [...VISUAL_CAROUSEL_FORMATS, 'image'],
  tiktok: VISUAL_LANE_FORMATS,
  youtube: ['youtube-short', 'youtube-longform', 'video'],
  // Issue #7: facebook's explicit, honest list - exactly what the meta engine's FB half
  // publishes (lib/capabilities.mjs FACEBOOK_TYPES, twin-guarded by
  // __tests__/format-facebook-photo.test.js): the full-bleed reel, a multi-photo Page post
  // and a single-photo Page post, plus a text post with or without a link. No plain video:
  // the FB lane refuses it, so offering it only stranded a post.
  facebook: ['text', 'reel', 'carousel', 'image'],
  linkedin: POLL_CAROUSEL_FORMATS,
  // Byte lanes: media-kind-driven engines that upload a still image directly, so each ADDS
  // 'image' via its OWN array (the OPT_IN anti-leak rule), twin-guarded against IMAGE_LANES in
  // capabilities.mjs. linkedin stays image-free above: a single picture there is still being tried
  // out, so the post form adds it where the owner switched it on (lib/betas.js).
  x: [...POLL_CAROUSEL_FORMATS, 'image'],
  telegram: [...POLL_CAROUSEL_FORMATS, 'image'],
  discord: [...POLL_CAROUSEL_FORMATS, 'image'],
  reddit: REDDIT_FORMATS,
  pinterest: ['video', 'carousel', 'image'],
  // E2: mastodon assembles a native album of up to 4 attachments, so it gets its OWN
  // array with 'carousel' rather than mutating the shared POLL_LANE_FORMATS const, which
  // would leak the format to fb/tiktok/nostr, none of which assemble one. It also uploads a
  // single still image by kind, so it ADDS 'image' the same way (twin-guarded by IMAGE_LANES).
  mastodon: [...POLL_LANE_FORMATS, 'carousel', 'image'],
  bluesky: ['text', 'image', 'carousel'],
  wordpress: TEXT_LANE_FORMATS,
  ghost: TEXT_LANE_FORMATS,
  // Spec 18: nostr ADDS the NIP-23 long-form article to its own array (never via the
  // fallback) - so ONLY nostr offers 'nostr-longform', alongside the poll it already had.
  nostr: [...POLL_LANE_FORMATS, 'nostr-longform'],
  gbp: TEXT_LANE_FORMATS,
};
export function formatsForPlatform(platformId) {
  return PLATFORM_FORMATS[platformId] || BASE_FALLBACK_FORMATS;
}

// "Also as story" (post.alsoStory): the same photo or video also goes out as a story
// on every story lane the post targets. Only Instagram and Facebook publish stories,
// and only a single-media post (a reel, a video, an image) can be re-used as one; a
// carousel, a text post or a story itself cannot. The engine records igStoryId /
// fbStoryId once each story is live, and a failed try as a 'publish-story' attempt.
export const STORY_LANES = ['instagram', 'facebook'];
const STORY_ELIGIBLE_TYPES = new Set(['reel', 'video', 'image']);
const STORY_ID_FIELD = { instagram: 'igStoryId', facebook: 'fbStoryId' };

export function storyEligible(post) {
  return STORY_ELIGIBLE_TYPES.has(post?.type);
}

// The post's lanes that would carry the story, in STORY_LANES order (empty when the
// format cannot be a story).
export function storyLanes(post) {
  if (!storyEligible(post)) return [];
  const targeted = new Set(post?.platforms || []);
  return STORY_LANES.filter((p) => targeted.has(p));
}

// The story id the engine minted for a lane. Read from post.ids (the DTO home of every
// minted id) with the top-level field as a fallback, so either shape reads the same.
function storyIdFor(post, platform) {
  const key = STORY_ID_FIELD[platform];
  if (!key) return null;
  return post?.ids?.[key] || post?.[key] || null;
}

// One lane's story state for an alsoStory post: { state: 'posted', id } once the id is
// there, { state: 'failed', message } when the newest story attempt for the lane failed,
// else { state: 'pending' }. null when this lane carries no story (switch off, wrong
// format, not a story lane), so callers render nothing.
export function storyState(post, platform) {
  if (post?.alsoStory !== true || !storyLanes(post).includes(platform)) return null;
  const id = storyIdFor(post, platform);
  if (id) return { state: 'posted', id };
  const attempts = Array.isArray(post?.attempts) ? post.attempts : [];
  for (let i = attempts.length - 1; i >= 0; i -= 1) {
    const a = attempts[i];
    if (a?.action !== 'publish-story' || a.platform !== platform) continue;
    if (a.ok === false) return { state: 'failed', message: a.errorMessage || null };
    break;
  }
  return { state: 'pending' };
}

// True once every story lane of the post has its story live: the switch then has
// nothing left to change, so the composer shows it disabled.
export function storyPosted(post) {
  const lanes = storyLanes(post);
  return lanes.length > 0 && lanes.every((p) => Boolean(storyIdFor(post, p)));
}

// The aspect ratio each lane RECOMMENDS for a format, shown in brackets next to the
// format name so an operator renders the right shape before attaching media.
//
// Sparse ON PURPOSE. A lane with no canonical ratio (telegram/discord/reddit/
// mastodon/nostr/wordpress/ghost/gbp accept whatever you send) has no entry, and its
// formats render label-only rather than inventing a spec that does not exist. That is
// also why this is NOT a type-keyed default with per-lane overrides: a default would
// have to print "Video (16:9)" on Telegram, which has no such rule.
//
// Distinct from TYPE_ASPECT above, which is a LAYOUT box (how tall to draw the
// preview, and overridden by the real probed resolution). The two legitimately
// disagree - X video is 16:9 here, 4:5 there - so they must not be merged.
//
// instagram.image shipped with spec 39 (the feed IMAGE container; 4:5 is IG's
// recommended portrait feed ratio).
//
// NO `carousel` entry for instagram/x/linkedin, on purpose. Those lanes accept more
// than one album shape (IG publishes 1:1 AND 4:5 children; X and LinkedIn pin no
// ratio at all), so the old `carousel: '1:1'` was an invented spec - it printed
// "Karussell (1:1)" over a real 1080x1350 album. A carousel's actual constraint is
// "every slide the same shape", which no single ratio can express, so the album
// REPORTS its measured shape via carouselFrame instead of the label CLAIMING one.
// pinterest keeps its entry: 2:3 is the same recommendation it makes for every pin
// format, so it is a real rule rather than a guess.
const PLATFORM_TYPE_RATIO = {
  instagram: { reel: '9:16', story: '9:16', video: '4:5', image: '4:5' },
  tiktok: { reel: '9:16', story: '9:16', video: '9:16' },
  youtube: { 'youtube-short': '9:16', 'youtube-longform': '16:9', video: '16:9' },
  x: { video: '16:9' },
  linkedin: { video: '16:9' },
  facebook: { video: '16:9' },
  pinterest: { video: '2:3', image: '2:3', carousel: '2:3' },
};

// The ratio to show for a format on THIS post's target lanes. A post can target
// several lanes at once and one file cannot be two shapes, so this reports a ratio
// only when every targeted lane that HAS a rule agrees. An x+mastodon video reads
// 16:9 (mastodon has no rule, so it does not object); an instagram+x video reports
// nothing, because 4:5 and 16:9 are both wrong for the other lane and silence is
// honest where no single answer is right.
export function typeRatio(platforms, type) {
  const ratios = new Set((platforms || []).map((p) => PLATFORM_TYPE_RATIO[p]?.[type]).filter(Boolean));
  return ratios.size === 1 ? [...ratios][0] : null;
}

// The ONE format-option label, so the Composer's select and the PostDetail select
// (twins that must never drift) read identically: "Reel (9:16)", or a bare "Reel"
// when no targeted lane pins a ratio.
export function typeOptionLabel(t, platforms, type) {
  const ratio = typeRatio(platforms, type);
  return ratio ? `${t(`type.${type}`)} (${ratio})` : t(`type.${type}`);
}

// ── Per-platform field relevance ──────────────────────────────────────────────
// The SINGLE source of truth for "which content fields does this post actually
// use", so the Composer (authoring) and the PostDetail dialog (review) render the
// SAME field set and can never drift. Derived by reading each engine lane in
// scripts/<lane>-social.mjs to see what it consumes:
//   - `caption` is the shared base body text. Every chat/feed lane reads it
//     (fb, ig, linkedin, telegram, discord, reddit, pinterest, tiktok, gbp), and
//     x/mastodon/nostr read it as the FALLBACK behind their own note override.
//     youtube + the blog lanes (wordpress/ghost) ignore it entirely — a YouTube
//     video posts title+description, an article posts title+body — so a "caption"
//     field there is pure noise (the "Kein Bildtext" bug this model fixes).
//   - the per-platform note overrides REPLACE the caption for their one lane:
//     xCaption (x), mastodonCaption (mastodon), nostrCaption (nostr).
//   - youtube: title + description + tags + blogSlug (+ firstComment).
//   - wordpress/ghost: title + body + excerpt + tags + image (ghost adds
//     canonicalUrl + the newsletter opt-in ghostEmail, refined by newsletter/
//     emailSegment/emailOnly, spec 01) + metaTitle/metaDescription/
//     featureImageAlt (spec 13; wpCategories is WordPress-only).
//   - linkedin text/article: title + liDescription + link + image.
//   - instagram: firstComment (feed) OR interactiveStory + hashtags (story).
//   - gbp: the local-post intent object.
const CAPTION_PLATFORMS = ['facebook', 'instagram', 'linkedin', 'x', 'telegram', 'discord', 'reddit', 'pinterest', 'tiktok', 'mastodon', 'nostr', 'gbp', 'bluesky'];

// Which targeted platforms consume `field`, in PLATFORMS order (for the label
// icons that show an operator exactly which networks a field feeds).
const FIELD_PLATFORMS = {
  caption: CAPTION_PLATFORMS,
  xCaption: ['x'],
  xReplyTo: ['x'],
  mastodonCaption: ['mastodon'],
  nostrCaption: ['nostr'],
  // B1 (ux-audit dim-6 P1): the remaining per-lane prose overrides the engines
  // publish (LANE_TEXT_PRECEDENCE above mirrors the engine resolvers). They were
  // MCP-writable but invisible in the app - an agent could ship text the
  // approver never saw. Each is lane-exclusive, like xCaption.
  tgCaption: ['telegram'],
  dcCaption: ['discord'],
  ttCaption: ['tiktok'],
  igCaption: ['instagram'],
  fbCaption: ['facebook'],
  liCaption: ['linkedin'],
  bskyCaption: ['bluesky'],
  redditText: ['reddit'],
  // Pinterest carries TWO overrides: pinDescription shadows the caption (the
  // engine's pinDescription || caption), pinTitle shadows post.title (which has
  // no pinterest surface of its own in this map).
  pinTitle: ['pinterest'],
  pinDescription: ['pinterest'],
  // The pinned first comment: Instagram posts it under a feed post, YouTube pins
  // it on the video (scripts/yt-social.mjs postComment); LinkedIn posts it as a
  // comment on the org's own share right after publish (spec 11, scripts/
  // linkedin-social.mjs postComment). Stories have no comment.
  firstComment: ['instagram', 'youtube', 'linkedin'],
  interactiveStory: ['instagram'],
  // Spec 18: a Nostr NIP-23 article's hashtags map to `t` topic tags.
  hashtags: ['instagram', 'nostr'],
  // Spec 18: a Nostr long-form article also reads title/body/excerpt/image (the
  // shared blog long-form fields), so those badge the nostr lane too.
  title: ['youtube', 'linkedin', 'wordpress', 'ghost', 'nostr'],
  description: ['youtube'],
  tags: ['youtube', 'wordpress', 'ghost'],
  blogSlug: ['youtube'],
  body: ['wordpress', 'ghost', 'nostr'],
  excerpt: ['wordpress', 'ghost', 'nostr'],
  canonicalUrl: ['ghost'],
  ghostEmail: ['ghost'],
  // Spec 01: Ghost newsletter refinements riding the ghostEmail opt-in - which
  // newsletter, which audience segment, and email-only (no web version).
  newsletter: ['ghost'],
  emailSegment: ['ghost'],
  emailOnly: ['ghost'],
  link: ['linkedin', 'facebook'],
  image: ['linkedin', 'wordpress', 'ghost', 'nostr'],
  // Specs 17+39: the PUBLIC media URL for the URL-only lanes - the pinterest pin
  // image / video-pin cover, and the instagram feed IMAGE container. Distinct from
  // `image` above (the LinkedIn/blog article decoration on a TEXT post).
  imageUrl: ['pinterest', 'instagram'],
  liDescription: ['linkedin'],
  gbp: ['gbp'],
  // Specs 21+39: cross-lane image alt-text (X media metadata, WordPress attachment
  // alt_text/caption, Pinterest pin alt_text, Instagram feed-IMAGE container
  // alt_text - spec 39 closed the IG coverage gate).
  // LinkedIn, Facebook, Mastodon, Discord and Nostr send it on each picture too.
  altText: ['x', 'wordpress', 'pinterest', 'instagram', 'facebook', 'linkedin', 'mastodon', 'discord', 'nostr', 'bluesky'],
  // Spec 13: rich long-form metadata - SEO meta title/description (Yoast/
  // RankMath on WordPress, native on Ghost) and the feature-image alt text (both
  // blog lanes). wpCategories is WordPress-only taxonomy, distinct from tags -
  // Ghost has no categories concept (tags + native meta cover it).
  metaTitle: ['wordpress', 'ghost'],
  metaDescription: ['wordpress', 'ghost'],
  featureImageAlt: ['wordpress', 'ghost'],
  wpCategories: ['wordpress'],
  // Spec 27: draft/pending-review publish status - hand off to a native
  // WordPress draft or the TikTok inbox for a human to finish + publish.
  publishAsDraft: ['wordpress', 'ghost', 'tiktok'],
  // Issue #39: YouTube's per-post category and the altered/synthetic-content
  // disclosure. Set through MCP/API only; PostDetail shows them read-only when set.
  youtubeCategoryId: ['youtube'],
  containsSyntheticMedia: ['youtube'],
  madeForKids: ['youtube'],
  // The post's own language (a BCP-47 tag): YouTube declares the upload in it in place
  // of the brand's content language. Set through MCP/API; PostDetail shows it read-only.
  language: ['youtube'],
  // LinkedIn per-post author target (Company Page vs the member's personal
  // profile). LinkedIn-exclusive - the engine reads liAuthor only on that lane.
  liAuthor: ['linkedin'],
  // Spec 14: rich link/CTA - Telegram inline buttons + link-preview/format
  // control, and a Discord rich embed card. Each is lane-exclusive (one
  // structured object per lane, never shared).
  tgCta: ['telegram'],
  dcEmbed: ['discord'],
  // Spec 26: Discord forum/thread targeting - a webhook posts into a specific
  // forum/media-channel thread (new via dcThreadName, or an existing one via
  // dcThreadId). Discord-only, mutually exclusive (platformValidate warns).
  dcThreadName: ['discord'],
  dcThreadId: ['discord'],
  // Spec 25: disclosure & interaction settings - TikTok interaction/disclosure
  // post_info flags (duet/stitch/comment, AI-label, branded-content, cover
  // frame), a Mastodon content-warning (spoiler_text + sensitive), and an X
  // reply-audience enum (reply_settings). Each is lane-exclusive.
  ttInteraction: ['tiktok'],
  spoilerText: ['mastodon'],
  xReplySettings: ['x'],
  // Spec 10: the native-poll object feeds the seven poll-capable lanes (the label
  // icons show which of the post's targets carry the poll).
  poll: ['x', 'linkedin', 'telegram', 'discord', 'mastodon', 'reddit', 'nostr'],
  // Spec 05: the native-carousel slide set feeds the seven carousel-capable lanes.
  mediaItems: ['instagram', 'x', 'linkedin', 'telegram', 'discord', 'reddit', 'pinterest', 'mastodon'],
  // Spec 16: the Reddit link submission URL + the picked link-flair template - all
  // reddit-exclusive (the engine reads them only on the reddit lane).
  redditUrl: ['reddit'],
  redditFlairId: ['reddit'],
  redditFlairText: ['reddit'],
  // Spec 36: the per-post destination subreddit (falls back to the connection
  // default REDDIT_SUBREDDIT). Reddit-exclusive - the engine reads it only there.
  redditSubreddit: ['reddit'],
  // Spec 37: organic-vs-promotional flag. Reddit-exclusive - it decides the reddit
  // publish tier (a promo post always degrades to manual). ABSENCE = promo.
  isPromo: ['reddit'],
  // Spec 17: the Pinterest board-section target - rides POST /v5/pins on either
  // the image or the native-video pin path. Pinterest-exclusive.
  pinBoardSection: ['pinterest'],
};

// Spec 10: the offered poll durations, in menu order. `minutes` is what persists on
// post.poll.durationMinutes; `key` selects the i18n label (composer.poll.duration.<key>).
// Shared by the Composer's duration <select> AND the PostDetail read-only recap so the
// two never label the same duration differently.
export const POLL_DURATIONS = [
  { minutes: 5, key: '5min' },
  { minutes: 60, key: '1h' },
  { minutes: 1440, key: '1d' },
  { minutes: 4320, key: '3d' },
  { minutes: 10080, key: '7d' },
];
export const POLL_DEFAULT_DURATION = 1440;
// The i18n label key for a stored duration, or null for a non-preset value (the
// caller falls back to "<n> min").
export function pollDurationKey(minutes) {
  return POLL_DURATIONS.find((d) => d.minutes === minutes)?.key || null;
}

// The pure relevance map for a post's (platforms, type): true iff at least one
// targeted platform consumes the field. Mirrors the Composer's conditional-field
// gates EXACTLY (verified line-by-line against Composer.jsx), so both surfaces
// share one rule. Type-gated fields (firstComment/interactiveStory/hashtags/
// link/liDescription) fold the type in.
export function fieldRelevance(platforms = [], type = 'reel') {
  const has = (p) => platforms.includes(p);
  const anyBlog = has('wordpress') || has('ghost');
  const liArticle = has('linkedin') && type === 'text'; // ui.jsx isLinkedinArticle
  // Spec 18: a Nostr NIP-23 long-form article reuses the blog long-form authoring UI
  // (title/body/excerpt/image/hashtags). Its content is the Markdown body, so the
  // short-note caption + nostrCaption are meaningless for it - suppressed below to keep
  // the article authoring surface clean (net-simplify).
  const nostrLong = has('nostr') && type === 'nostr-longform';
  return {
    // No platform picked yet (none connected, or the accounts read failed): the caption is the
    // one field every post has, so it shows and leads (owner decision 9, Nov 2026).
    caption: (!platforms.length || CAPTION_PLATFORMS.some(has)) && !nostrLong,
    xCaption: has('x'),
    xReplyTo: has('x'),
    mastodonCaption: has('mastodon'),
    nostrCaption: has('nostr') && !nostrLong,
    // B1: the chat/feed-lane prose overrides, each gated on its own lane only
    // (not type-gated - every post type on that lane publishes the text).
    tgCaption: has('telegram'),
    dcCaption: has('discord'),
    ttCaption: has('tiktok'),
    igCaption: has('instagram'),
    fbCaption: has('facebook'),
    liCaption: has('linkedin'),
    bskyCaption: has('bluesky'),
    redditText: has('reddit'),
    pinTitle: has('pinterest'),
    pinDescription: has('pinterest'),
    // Instagram: feed only (a story has no comment). YouTube: any video (pinned
    // first comment). LinkedIn: any share type (spec 11 - unlike an IG story, a
    // LinkedIn share always has a comment surface). scripts/yt-social.mjs +
    // meta-social.mjs + linkedin-social.mjs all consume it.
    firstComment: (has('instagram') && type !== 'story') || has('youtube') || has('linkedin'),
    interactiveStory: has('instagram') && type === 'story',
    // Spec 18: a Nostr article's hashtags map to NIP-23 `t` topic tags.
    hashtags: (has('instagram') && type === 'story') || nostrLong,
    title: has('youtube') || has('linkedin') || anyBlog || nostrLong,
    description: has('youtube'),
    tags: has('youtube') || anyBlog,
    blogSlug: has('youtube'),
    body: anyBlog || nostrLong,
    excerpt: anyBlog || nostrLong,
    canonicalUrl: has('ghost'),
    ghostEmail: has('ghost'),
    newsletter: has('ghost'),
    emailSegment: has('ghost'),
    emailOnly: has('ghost'),
    link: liArticle || (has('facebook') && type === 'text'),
    image: liArticle || anyBlog || nostrLong,
    // Specs 17+39: the public media URL. The asymmetry is DELIBERATE and must not
    // be tidied into symmetry: pinterest is NOT type-gated because a pinterest
    // VIDEO pin also requires imageUrl as its cover_image_url; instagram needs it
    // only for the feed IMAGE type.
    imageUrl: has('pinterest') || (has('instagram') && type === 'image'),
    liDescription: liArticle,
    gbp: has('gbp'),
    // Meaningful only alongside an uploadable image; each engine no-ops when the
    // post carries none (honest, avoids type-coupling in this relevance map).
    // Issue #7: a Facebook photo post carries it on every photo (alt_text_custom).
    // Instagram and Facebook take it on pictures, not on reels, and so does LinkedIn; Mastodon and Discord on any upload.
    altText: has('x') || has('wordpress') || has('pinterest')
      || ((has('instagram') || has('facebook')) && (type === 'image' || type === 'carousel'))
      || (has('linkedin') && (type === 'carousel' || type === 'image'))
      || (has('bluesky') && (type === 'image' || type === 'carousel'))
      || ((has('mastodon') || has('discord')) && !['text', 'poll', 'story'].includes(type)),
    // Spec 13: rich long-form metadata - SEO meta + feature-image alt apply to
    // either blog lane; wpCategories is WordPress-only (Ghost has no categories).
    metaTitle: anyBlog,
    metaDescription: anyBlog,
    featureImageAlt: anyBlog,
    wpCategories: has('wordpress'),
    // Spec 27: draft/pending-review publish status - WordPress `status=draft`
    // or the TikTok inbox upload. Approval (§H.2) is untouched; this only
    // changes the destination status once the engine is already allowed to act.
    publishAsDraft: has('wordpress') || has('ghost') || has('tiktok'),
    // Issue #39: YouTube category + synthetic-content disclosure (read-only review rows).
    youtubeCategoryId: has('youtube'),
    containsSyntheticMedia: has('youtube'),
    madeForKids: has('youtube'),
    // The post's own language (read-only review row, YouTube is the lane that sends it).
    language: has('youtube'),
    // LinkedIn per-post author target - shown only when LinkedIn is a target lane.
    liAuthor: has('linkedin'),
    // Spec 14: rich link/CTA - Telegram inline CTA buttons + link-preview/
    // format control; Discord rich embed card. Not type-gated (both lanes'
    // sendMessage/webhook accept them regardless of type).
    tgCta: has('telegram'),
    dcEmbed: has('discord'),
    // Spec 26: Discord forum/thread targeting fields - not type-gated (the
    // webhook accepts them regardless of post type).
    dcThreadName: has('discord'),
    dcThreadId: has('discord'),
    // Spec 25: disclosure & interaction settings. Not type-gated (each engine's
    // publish path accepts the field regardless of post type).
    ttInteraction: has('tiktok'),
    spoilerText: has('mastodon'),
    xReplySettings: has('x'),
    // Spec 10: the poll options/duration block is type-gated (like interactiveStory).
    // The format select only offers 'poll' on the seven poll lanes, so a poll-typed
    // post already targets a poll-capable lane.
    poll: type === 'poll',
    // Spec 05: the carousel slide picker is type-gated. The format select only offers
    // 'carousel' on the seven carousel lanes, so a carousel-typed post already targets
    // a carousel-capable lane.
    mediaItems: type === 'carousel',
    // Spec 16: the Reddit link URL + flair picker apply whenever reddit is targeted
    // (not type-gated - a link post is type=text+redditUrl, and any reddit post can
    // carry a flair). The engine ignores them on every other lane.
    redditUrl: has('reddit'),
    redditFlairId: has('reddit'),
    redditFlairText: has('reddit'),
    // Spec 36: the per-post subreddit target applies whenever reddit is targeted.
    redditSubreddit: has('reddit'),
    // Spec 37: the organic/promotional toggle applies whenever reddit is targeted
    // (not type-gated - any reddit post carries the flag; the engine ignores it elsewhere).
    isPromo: has('reddit'),
    // Spec 17: the board-section picker applies whenever pinterest is targeted
    // (not type-gated - both the image and native-video pin path accept it).
    pinBoardSection: has('pinterest'),
  };
}

// The editable text fields for the detail dialog, in render order (primary text
// leads: the platform's own body text first, then its supporting fields). `kind`
// picks the control (textarea vs single-line input); `mono` flags the markdown
// body. PostDetail resolves the i18n label + renders each; Composer reuses the
// relevance map above for its own gating.
const EDITABLE_FIELDS = [
  { key: 'caption', kind: 'textarea' },
  { key: 'igCaption', kind: 'textarea' },
  { key: 'fbCaption', kind: 'textarea' },
  { key: 'liCaption', kind: 'textarea' },
  { key: 'xCaption', kind: 'textarea' },
  { key: 'xReplyTo', kind: 'input' },
  // B1: the Telegram/Discord message overrides sit with their lane's other
  // fields (dcCaption directly above the Discord thread-targeting pair).
  { key: 'tgCaption', kind: 'textarea' },
  { key: 'dcCaption', kind: 'textarea' },
  // Spec 26: Discord forum/thread targeting - the thread to post into (a NEW
  // forum thread by name, or an EXISTING thread by id; mutually exclusive).
  { key: 'dcThreadName', kind: 'input' },
  { key: 'dcThreadId', kind: 'input' },
  { key: 'ttCaption', kind: 'textarea' },
  { key: 'mastodonCaption', kind: 'textarea' },
  { key: 'nostrCaption', kind: 'textarea' },
  { key: 'bskyCaption', kind: 'textarea' },
  // Spec 25: Mastodon content-warning text - the sibling short-note override
  // fields carry it, so it sits with them here.
  { key: 'spoilerText', kind: 'input' },
  // B1: the Reddit self-post body override + the two Pinterest pin overrides
  // (pinTitle shadows post.title, pinDescription shadows the caption).
  { key: 'redditText', kind: 'textarea' },
  { key: 'pinTitle', kind: 'input' },
  { key: 'pinDescription', kind: 'textarea' },
  { key: 'title', kind: 'input' },
  { key: 'description', kind: 'textarea' },
  { key: 'body', kind: 'textarea', mono: true },
  { key: 'excerpt', kind: 'textarea' },
  { key: 'liDescription', kind: 'textarea' },
  { key: 'tags', kind: 'input' },
  { key: 'firstComment', kind: 'textarea' },
  { key: 'altText', kind: 'textarea' },
  // Spec 13: rich long-form metadata (WordPress/Ghost).
  { key: 'metaTitle', kind: 'input' },
  { key: 'metaDescription', kind: 'textarea' },
  { key: 'wpCategories', kind: 'input' },
  { key: 'featureImageAlt', kind: 'input' },
];

// The relevant-but-read-only extras (authored in the Composer, shown here for
// review completeness): supporting URLs/flags + the structured intent objects.
// Spec 16: redditUrl (the link submission target) + redditFlairId (rendered as a flair
// chip - PostExtras shows redditFlairText || redditFlairId) ride here as read-only review
// rows. redditFlairText is intentionally NOT listed (it rides the redditFlairId chip).
// Spec 36: redditSubreddit (the per-post target) rides here as a read-only review row
// shown only when set - mirroring its spec-16 siblings redditUrl/redditFlairId, so a
// no-subreddit post's Details block stays byte-identical to today.
// Spec 37: isPromo rides here as a read-only review row (shown only when a post is
// explicitly ORGANIC, isPromo === false - the informative case; a promo/unset post shows
// no row, byte-identical to before). Editing happens in the Composer, matching the
// established boolean pattern (publishAsDraft/emailOnly are authored in the Composer and
// reviewed read-only here - ContentField only renders text controls). Net-simplify: no
// second edit surface for the same flag.
// Issue #39: youtubeCategoryId + containsSyntheticMedia are set through MCP/API only (no
// Composer control, owner decision 2026-10-28) and ride here as read-only rows, shown
// only when set, so the reviewer sees them before approving. language (the post's own
// language, sent to YouTube in place of the brand language) rides the same way.
const EXTRA_FIELDS = ['link', 'image', 'imageUrl', 'redditUrl', 'redditFlairId', 'redditSubreddit', 'isPromo', 'pinBoardSection', 'canonicalUrl', 'blogSlug', 'ghostEmail', 'newsletter', 'emailSegment', 'emailOnly', 'hashtags', 'gbp', 'interactiveStory', 'publishAsDraft', 'youtubeCategoryId', 'containsSyntheticMedia', 'madeForKids', 'language', 'liAuthor', 'tgCta', 'dcEmbed', 'ttInteraction', 'xReplySettings', 'poll'];

// The platforms (in PLATFORMS order) that `field` feeds on THIS post — its
// declared platform set intersected with the post's targets. Exported as the ONE rule a
// field label uses to name its platforms: only the ones the post targets, never a hidden one.
// The alt text depends on the format too (Instagram takes it on a picture, not on a reel), so
// with a type only the platforms that really send it are named.
export function platformsForField(field, targeted, type = null) {
  const set = (FIELD_PLATFORMS[field] || []).filter((p) => targeted.includes(p));
  if (field !== 'altText' || !type) return set;
  return set.filter((p) => (p === 'nostr' ? type === 'text' : fieldRelevance([p], type).altText));
}

// Override collapse: which ONE caption field to HIDE so a post never shows two
// fields for one message. Two mirror-image cases:
//   - Single override lane: the base caption IS the post, so hide the still-empty
//     per-platform override. It stays visible once it carries its own content
//     (legacy posts keep both fields with the override hint).
//   - Several targets, ALL override lanes each carrying its OWN non-empty text:
//     the base caption is unpublishable (every lane overrides it), so hide it.
//     Conservative — any target without an override, or an empty one, keeps the
//     base caption visible (a later platform with no override still falls back to
//     it, so the field is kept in the data model, just not rendered here).
// `values` holds the current field values (a post object, or the Composer's live
// draft merged with the saved post).
//
// The platform -> override-field map is DERIVED from LANE_TEXT_PRECEDENCE (B1:
// one source of precedence knowledge, never a second hand-written copy): a lane
// qualifies when its precedence is [override, caption] AND the override field is
// exclusive to that lane (FIELD_PLATFORMS). The exclusivity check is what keeps
// wordpress/ghost out - their [body, caption] head is the SHARED blog body, a
// primary field that must never be collapse-hidden. Exported for PostDetail's
// override-hint rendering (same set, same source).
export const OVERRIDE_FIELD = Object.fromEntries(
  Object.entries(LANE_TEXT_PRECEDENCE)
    .filter(([, fields]) => fields.length === 2 && fields[1] === 'caption' && (FIELD_PLATFORMS[fields[0]] || []).length === 1)
    .map(([platform, fields]) => [platform, fields[0]]),
);
export function collapsedOverrideKey(platforms, values = {}) {
  const list = platforms || [];
  if (list.length === 1) {
    const key = OVERRIDE_FIELD[list[0]];
    return key && !String(values[key] || '').trim() ? key : null;
  }
  if (list.length > 1 && list.every((p) => OVERRIDE_FIELD[p] && String(values[OVERRIDE_FIELD[p]] || '').trim())) {
    return 'caption';
  }
  return null;
}

// The full render model for the PostDetail dialog: the relevance map (also used
// by tests + Composer), the ordered EDITABLE fields (each with the targeted
// platforms that consume it), and the ordered read-only EXTRAS. Never lists a
// field no targeted platform uses.
export function fieldsForPost(post) {
  const platforms = post?.platforms || [];
  const type = post?.type || 'reel';
  const rel = fieldRelevance(platforms, type);
  const collapsed = collapsedOverrideKey(platforms, post || {});
  const fields = EDITABLE_FIELDS
    .filter((f) => rel[f.key] && f.key !== collapsed)
    .map((f) => ({ ...f, platforms: platformsForField(f.key, platforms, type) }));
  const extras = EXTRA_FIELDS
    .filter((k) => rel[k])
    .map((k) => ({ key: k, platforms: platformsForField(k, platforms, type) }));
  return { rel, fields, extras };
}

// The SETUP id a DISPLAY platform keys off for connection + skip. Facebook and
// Instagram are two display entities behind ONE Meta connector, so both resolve to
// 'meta'; every other display platform maps to itself. Single source of truth so
// visiblePlatforms and platformEnabled agree on which account/skip slot to read.
const SETUP_ID = { facebook: 'meta', instagram: 'meta' };
export function setupIdOf(platform) {
  return SETUP_ID[platform] || platform;
}

// A display platform is CONNECTED when its accountStatus slot authenticates. Meta
// (facebook/instagram) reports `configured` (a Page token + id); reddit accepts
// either authenticated OR configured (script-app creds == both); every other lane
// reports `authenticated` (the wave-2 static lanes mastodon/wordpress/ghost/nostr
// and OAuth gbp all set it). Mirrors lib/setup.mjs hasCredential / accountStatus.
function platformConnected(platform, accounts) {
  const slot = accounts?.[setupIdOf(platform)];
  if (!slot) return false;
  if (platform === 'facebook' || platform === 'instagram') return Boolean(slot.configured);
  if (platform === 'reddit') return Boolean(slot.authenticated || slot.configured);
  return Boolean(slot.authenticated);
}

// The POLICY half of "show this logo": is the platform turned ON in posting policy?
// Deny-by-default for Facebook (the one Meta lane that ships off - only Instagram
// shows by default), default-ON for everything else (hidden only by an explicit
// posting.platforms[p] === false). Mirrors lib/mode.mjs / lib/writes.mjs.
export function platformEnabled(platform, posting) {
  const policy = posting?.platforms || {};
  if (platform === 'facebook') return policy.facebook === true;
  if (platform === 'bluesky' && !blueskyOn(posting)) return false;
  return policy[platform] !== false;
}

// The SINGLE source of truth for "show only the relevant platform logos": a display
// platform appears ONLY where it is connected AND enabled AND not skipped. Returns
// the matching display ids in PLATFORMS order (facebook conditionally present).
// "Not skipped" reads posting.skippedPlatforms (SETUP ids), so a skipped Meta hides
// both facebook AND instagram. The skip is checked BEFORE connection so the rule
// reads literally, but it can only ever bite an UNCONNECTED lane: exactly mirroring
// lib/setup.mjs (isSkipped = !connected && skipped.includes(p)), a skip on a live
// lane is stale and never hides it. Pure - undefined accounts/posting yields [].
export function visiblePlatforms(accounts, posting) {
  if (!accounts) return [];
  const skipped = Array.isArray(posting?.skippedPlatforms) ? posting.skippedPlatforms : [];
  return PLATFORMS.filter((platform) => {
    const connected = platformConnected(platform, accounts);
    // A stale skip only counts while the lane is NOT connected (lib/setup.mjs); a
    // connected lane is simply connected, never hidden by a leftover skip flag.
    if (!connected && skipped.includes(setupIdOf(platform))) return false;
    if (!connected) return false;
    if (!platformEnabled(platform, posting)) return false;
    return true;
  });
}

// The client mirror of lib/radar.mjs effectiveRadarSources (WP6): which sources this
// project's scans cover, for the glyph strips. Same rules - explicit flag wins, searchable
// lanes default ON, agent-found reply lanes default ON when connected (accounts evidence, or
// a persisted ok scan for .env-only bluesky). Driven by the SERVER's capability table
// (feed.capabilities) so the client never hardcodes one. `web` is never a scan target.
// A lane in posting.skippedPlatforms ("I do not use this platform") is OFF by default, exactly
// as on the server (lib/radar.mjs radarSourceSkipped): skippedPlatforms speaks SETUP ids, so
// instagram follows the `meta` card. An explicit scan flag still wins either way.
export function effectiveRadarSourcesClient(radar, capabilities, accounts, sourceStatus, skippedPlatforms = []) {
  const flags = radar && radar.sources && typeof radar.sources === 'object' ? radar.sources : {};
  const skipped = Array.isArray(skippedPlatforms) ? skippedPlatforms.map((p) => String(p || '').toLowerCase()) : [];
  return Object.keys(capabilities || {}).filter((id) => {
    if (id === 'web') return false;
    const f = flags[id];
    const flag = f && typeof f === 'object' ? f.scan : undefined;
    if (flag === false) return false;
    if (flag === true) return true;
    // Radar 2.0 step 3: an opt-in source (feed/github) is on only by its explicit switch.
    if (capabilities[id]?.optIn === true) return false;
    if (skipped.includes(id === 'instagram' ? 'meta' : id)) return false;
    if (capabilities[id]?.search === true) return true;
    return platformConnected(id, accounts) || sourceStatus?.[id]?.ok === true;
  });
}

// H6 (lane honesty, 2026-09-04): is this degrade row too old to act on? A client mirror of
// lib/radar.mjs isStaleSourceRow (never imported - server code stays server-side): true for an
// ok:false row whose `at` is missing (a pre-stamp row, age unknowable, so stale rather than
// fresh) or older than maxAgeMs (48h: two daily slots have had the chance to refresh it). An
// ok row is never stale. Pure; `now` accepts a Date, ms number or ISO string.
export const RADAR_SOURCE_ROW_MAX_AGE_MS = 48 * 3600 * 1000;
export function isStaleRadarSourceRow(row, now = Date.now(), maxAgeMs = RADAR_SOURCE_ROW_MAX_AGE_MS) {
  if (!row || typeof row !== 'object' || row.ok !== false) return false;
  const t = Date.parse(row.at);
  if (Number.isNaN(t)) return true;
  const n = now instanceof Date ? now.getTime() : (typeof now === 'number' ? now : Date.parse(now));
  return n - t > maxAgeMs;
}

// K5 (fresh-eyes round 2, 2026-09-04): the wall-clock cap one agent research job may run
// before pendpost stops it, in MINUTES - the figure the job row's reason line quotes ("Stopped
// at the 15-minute limit on X, YouTube ..."), so "time limit" always says WHOSE limit. Derived
// from lib/agent-runner.mjs AGENT_TIMEOUT_MS (900_000 ms = 15 min); the server constant is the
// source of truth, this mirror exists so the copy changes in exactly one place on the client.
export const AGENT_JOB_CAP_MINUTES = 15;

// H4 (lane honesty, 2026-09-04): the agent's closing words are the CLI's own voice - on a
// German surface they are usually English. A cheap, honest tell for the byline: on a de-*
// locale, a note with no umlaut and none of the commonest German function words is not German.
// Anything else (an en locale, an umlaut, an "und") reads as the surface's own language.
// Pure; never a translation, only a label.
const GERMAN_FUNCTION_WORDS = /\b(und|oder|der|die|das|nicht|ist|sind|ein|eine|mit|ich|wir|auch|noch|sich|wurde|wurden)\b/i;
export function agentNoteIsForeign(text, locale) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (!String(locale || '').toLowerCase().startsWith('de')) return false;
  if (/[äöüÄÖÜ]/.test(text)) return false;
  return !GERMAN_FUNCTION_WORDS.test(text);
}

// H4: the first ~max characters of a note, cut at a word, for a disclosure summary. Returns
// { excerpt, truncated }; a note that fits is returned whole (no ellipsis, no disclosure).
export function agentNoteExcerpt(text, max = 120) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return { excerpt: s, truncated: false };
  const cut = s.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  const head = (at > max * 0.6 ? cut.slice(0, at) : s.slice(0, max)).replace(/[\s,;:.-]+$/, '');
  return { excerpt: `${head}…`, truncated: true };
}

// The platform chips the filter bar offers. visiblePlatforms answers "which lanes
// may I post to" (connected + enabled), which is the WRONG question for a filter:
// a lane can hold real posts without being connected or even being in PLATFORMS.
// Radar's bluesky replies are exactly that - no accounts entry, absent from
// PLATFORMS - so they sat in the queue with no chip that could ever select them.
//
// So union what is connected with what is actually ON the loaded posts, mirroring
// the presentTypes idiom (App.jsx): a lane holding posts is filterable, today's
// bluesky and any future lane alike. `selected` keeps an ACTIVE pick visible even
// after its last post leaves the scope, so the chip filtering the view can always be
// clicked off. Known lanes keep PLATFORMS order; off-list lanes follow, sorted for
// a stable bar. The caller still drops any id with no PLATFORM_META (no icon/label).
export function presentPlatforms(accounts, posting, posts = [], selected = []) {
  const connected = visiblePlatforms(accounts, posting);
  const pool = new Set(connected);
  for (const post of posts || []) for (const p of post.platforms || []) pool.add(p);
  for (const p of selected || []) pool.add(p);
  const known = PLATFORMS.filter((p) => pool.has(p));
  const extra = [...pool].filter((p) => !PLATFORMS.includes(p)).sort();
  return [...known, ...extra];
}

// The platforms whose OWN scheduler fires a future post (YouTube publishAt, Mastodon
// scheduled_at, WordPress status 'future', Ghost scheduled + published_at), so it
// publishes on time even when the user's machine is off. Facebook is not one (issue
// #7): pendpost fires it at its time, from the cloud or from this computer. Mirrors lib/plans.mjs NATIVE_SCHEDULING_PLATFORMS
// (the app bundle cannot import the core, so the set is restated here next to the
// existing PLATFORMS list). Every other lane needs pendpost running at the due time.
export const NATIVE_SCHEDULING_PLATFORMS = new Set(['youtube', 'mastodon', 'wordpress', 'ghost']);

// Presentational only: 'native' = the platform publishes it even with the computer
// off; 'local' = pendpost must be running. Used for the per-platform delivery hint
// on a post's platforms, which the post-level schedule badge cannot show on a MIXED
// post (FB-native + IG-local) because deriveState collapses to one post-level state.
export function deliveryMode(platform) {
  return NATIVE_SCHEDULING_PLATFORMS.has(platform) ? 'native' : 'local';
}

// The TRUE delivery mechanism once the cloud is accounted for: 'cloud' when the
// always-on runtime publishes this lane (the platform's setup id is in the cloud's
// covered set AND the cloud is on for this brand), else the base deliveryMode
// ('native' self-schedules, 'local' needs pendpost running). Reuses setupIdOf so
// facebook/instagram resolve to the 'meta' cloud lane - no second platform->lane map.
// 'cloud' and 'native' both mean "fires without the user"; only 'local' needs action.
export function effectiveDelivery(platform, { cloudOn = false, cloudLanes = [], type = null, localOnlyTypes = [], cloudFires = undefined } = {}) {
  // H6: some post FORMATS the cloud cannot fire at all (a carousel, a nostr longform),
  // whatever the lane's capability says. The capability endpoint is lane-shaped and
  // structurally cannot answer a per-type question, so the list arrives as an option
  // (lib/capabilities.mjs LOCAL_ONLY_TYPES, carried on the capabilities shape).
  //
  // Checked BEFORE the cloud lane check, because the format outranks the lane: an album
  // on LinkedIn with the cloud on still needs this machine awake. NOT before the native
  // check below, though - a self-scheduling platform holds the post itself, so the Mac
  // being asleep is irrelevant there and claiming otherwise would be a false alarm.
  //
  // Both new options default to inert, so every existing call site is byte-identical.
  const base = deliveryMode(platform);
  // Issue #7: the post's own verdict (post.cloudFires, from the server's cloudFiresPost
  // rule) outranks the static type list when the caller has it: an Instagram album with
  // carouselViaCloud on IS cloud-fired, an Instagram feed image with it off is NOT.
  const formatLocal = cloudFires === false || (cloudFires === undefined && Boolean(type) && localOnlyTypes.includes(type));
  if (base !== 'native' && formatLocal) return 'local';
  if (cloudOn && cloudLanes.includes(setupIdOf(platform))) return 'cloud';
  return base;
}

// One filterable status per post. Approval states (draft/pending/rejected) take
// precedence over the schedule derivedState - "needs work" is what the owner
// filters on first. The scheduled-native / waiting-due / fired-assumed schedule
// states all collapse to one "scheduled" bucket for filtering.
export function postStatusKey(post) {
  // Publish evidence beats the approval axis (planner bulk round 2): a post that is out reads
  // "Veröffentlicht" even when it was marked posted by hand without an approval, so its pill
  // and the toast that called it published can never disagree.
  if (post.status === 'posted' || post.derivedState === 'posted' || post.derivedState === 'verified-live') return 'posted';
  if (post.approval === 'rejected') return 'rejected';
  // A parked post (taken off the schedule) reads "Parkiert" whatever its approval, so a parked
  // draft carries the marker too. deriveState also parks a rejected post; that one stays
  // "Abgelehnt" above.
  if (post.derivedState === 'parked') return 'parked';
  if (post.approval === 'draft') return 'draft';
  if (post.approval === 'pending') return 'pending';
  if (post.derivedState === 'overdue') return 'overdue';
  if (post.derivedState === 'verify-failed') return 'overdue'; // read back not-live: needs attention
  if (post.derivedState === 'publish-failed') return 'overdue'; // the platform refused it: needs attention
  if (post.derivedState === 'posted' || post.derivedState === 'verified-live') return 'posted';
  if (post.derivedState === 'parked') return 'parked';
  return 'scheduled';
}

// LATE = the due time passed and the post still has not published. For a post on a
// CLOUD or NATIVE lane this holds whatever its approval state - a post awaiting a
// decision past its slot HAS missed it, and that is the at-risk fact worth alarming on.
// Two kinds are exempt while unapproved, upstream in deriveState (their due clock starts
// at approval): a radar reply, and a self-post / local-only post (reddit/tiktok/
// pinterest/gbp) that nothing but the owner can fire - see lib/plans.mjs awaitingApproval.
//
// ONE predicate, used by BOTH the alarm count (App.jsx overdueCount -> the red
// "Nicht veroeffentlicht" banner + the Ueberfaellig chip) AND the 'overdue' status
// filter (matchesFilters). That is the point: the banner and the list it sends you to
// are now the same set BY CONSTRUCTION, so the count can never sit above an empty list.
// Distinct from postStatusKey's 'overdue' BUCKET, which is the card's collapsed label
// and correctly yields to the approval axis - a late draft still reads "Entwurf" on its
// card, but it is still late, still counted, and now still reachable.
export function isLate(post) {
  if (!post) return false;
  if (post.derivedState === 'overdue') return true;
  // A HELD failure before its slot (a native lane hands off early, e.g. YouTube publishAt)
  // derives 'publish-failed' (lib/plans.mjs isLatePost): it is failed, not late. It still
  // reaches the owner as a failure (postIssue / the needs-you set), never as overdue.
  if (post.derivedState === 'publish-failed' && slotAhead(post)) return false;
  return postStatusKey(post) === 'overdue';
}

// The post's slot is still ahead of now. Unknown or unparseable slots read false, so a
// post without a slot keeps its old treatment.
function slotAhead(post) {
  const due = Date.parse(post?.scheduledAt || '');
  return Number.isFinite(due) && due > Date.now();
}

// What the ONE attention slot of a project says (the Projects table). ONE count everywhere: while
// anything needs the owner it is the number of lines the planner's "Needs you" tray draws for that
// project (lib/needsYou.js needsYouCount): one per root cause, however many posts wait on it, plus
// `system`, the tray's other lines (system rows, agent fixes to approve).
// Only when nothing needs the owner does it fall back to the late posts ("Überfällig: n",
// the 'overdue' filter): a post pendpost will still catch up, never one it is retrying on
// its own (publish-retrying, its next actor is pendpost).
// `setup`: the pendpost-health setup, or a function post -> setup so each project's posts are
// judged against their own project's setup (all-projects counting). Without it no lane reads
// Blocked.
// Returns { kind: 'needs-you' | 'overdue', count } or null when nothing needs attention.
export function attentionSummary(posts, { setup = null, system = 0 } = {}) {
  const list = posts || [];
  const count = groupIssues(list, setup).length + (Number(system) || 0);
  if (count) return { kind: 'needs-you', count };
  const late = list.filter((p) => isLate(p) && postDisplayState(p) !== 'publish-retrying');
  return late.length ? { kind: 'overdue', count: late.length } : null;
}

// A setup value or a per-post setup function (see attentionSummary).
function setupFor(setup, post) {
  return typeof setup === 'function' ? setup(post) : setup;
}

// A post the scheduler would act on RIGHT NOW, mirroring runDue's gate
// (lib/scheduler.mjs lanesFor). Two cases, both requiring approval:
//   1. PUBLISH: derivedState 'overdue' (past due, a pending lane still owed -
//      already implies not posted/parked/future/native) with - for any non-text
//      type - a local render present.
//   2. RELEASE: a natively-scheduled YouTube video YouTube left PRIVATE past its
//      publishAt (read-back state 'private-overdue', surfaced as derivedState
//      'verify-failed'). Run-now flips it public (no re-upload); the video is
//      already on YouTube, so no local render is required.
// State is time-derived upstream (deriveState), so no `now` arg is needed. Single
// source of truth for both the planner's due count and the run-now dialog's list.
export function isDueNow(post) {
  if (!post) return false;
  if (post.approval !== 'approved') return false;
  // Stale approval: edited after it was blessed, so eligibleDuePosts refuses it
  // (lib/scheduler.mjs) until re-approval. Without this the run-now surface would
  // promise a fire the engine silently declines.
  if (post.editedSinceApproval) return false;
  // A refused post is still due - retrying by hand is the whole recovery, so run-now must
  // keep offering it rather than hiding the one control that resolves the state.
  // A HELD failure before its slot is not due yet (isLate): its retry is the held
  // "Try again" on the post, not a run-now.
  if (post.derivedState === 'publish-failed' && slotAhead(post)) return false;
  if (post.derivedState === 'overdue' || post.derivedState === 'publish-failed') return post.type === 'text' || Boolean(post.media?.exists);
  if (isYouTubeReleaseDue(post)) return true;
  return false;
}

// The RELEASE subcase of isDueNow: a natively-scheduled YouTube video YouTube left
// private past its publishAt. Run-now flips it public rather than publishing. The
// dialog uses it to label the row "make public" instead of a generic publish.
export function isYouTubeReleaseDue(post) {
  return post?.derivedState === 'verify-failed'
    && post?.verify?.platforms?.youtube?.state === 'private-overdue';
}

// Status-filter chips, in owner-priority order, each with an IconBadge tone. The
// chip label is resolved by the consumer via t('status.<key>').
// 'needs-you' leads: every post the header badge counts (blocked + waiting on you).
export const STATUS_FILTERS = [
  { key: 'needs-you', tone: 'err' },
  { key: 'draft', tone: 'neutral' },
  { key: 'pending', tone: 'warn' },
  { key: 'rejected', tone: 'neutral' },
  { key: 'scheduled', tone: 'info' },
  { key: 'posted', tone: 'ok' },
  { key: 'overdue', tone: 'err' },
  { key: 'parked', tone: 'neutral' },
];

// Shared multi-select filter predicate (3g). Empty array = no constraint (all).
// platformFilter matches if the post targets ANY selected platform; typeFilter
// matches the post's single type; statusFilter matches its collapsed status key.
// 'needs-you' matches every post postIssue says needs the owner; it needs the `setup` (or a
// per-post setup function) to see Blocked posts, like attentionSummary.
export function matchesFilters(post, platformFilter = [], typeFilter = [], statusFilter = [], setup = null) {
  const pOk = !platformFilter.length || (post.platforms || []).some((p) => platformFilter.includes(p));
  const tOk = !typeFilter.length || typeFilter.includes(post.type);
  // 'overdue' is the AT-RISK view, not just a pill bucket: it must CONTAIN every post
  // the alarm counts (isLate) - including one that is late while still awaiting a
  // decision, whose collapsed bucket is 'draft'/'pending'. Matching on the bucket alone
  // would structurally hide exactly the posts the banner is shouting about, which is how
  // "Nicht veroeffentlicht: 1" could sit above an empty list.
  // One bucket per post (statusBucket): 'overdue' still CONTAINS every late post the alarm
  // counts and 'needs-you' every post the badge counts, but a post is never under two tabs.
  const sOk = !statusFilter.length || statusFilter.includes(statusBucket(post, setup));
  return pOk && tOk && sOk;
}

// The ONE status tab a post belongs to (planner bulk round 2): the tabs are mutually exclusive,
// so their counts add up to "Alle" and a post never shows under two of them. First match wins:
//   posted / rejected / parked  - settled, whatever else is true;
//   needs-you                   - lib/postIssue.js says the owner must act (Blocked or Waiting
//                                 on you): the header badge's set, so its jump lands on it;
//   overdue                     - late (isLate, the alarm's predicate), so the overdue jump
//                                 still contains every late post the alarm counts;
//   draft / pending / scheduled - the approval axis.
// `setup` as in matchesFilters (Blocked needs it).
export function statusBucket(post, setup = null) {
  const key = postStatusKey(post);
  if (key === 'posted' || key === 'rejected' || key === 'parked') return key;
  if (postIssue(post, setupFor(setup, post))) return 'needs-you';
  if (isLate(post)) return 'overdue';
  if (key === 'draft' || key === 'pending') return key;
  return 'scheduled';
}

// The filter bar's status tabs (planner bulk 2026-11-01, package P): the four the owner reaches
// for first, then the rarer ones behind "More". 'needs-you' moved behind "More" in the Nov 2026
// header diet (owner decision 8): the planner's "Needs you" tray already lists exactly those
// posts, so a tab beside it said the same thing twice. Every key is a STATUS_FILTERS key, so a
// tab and the predicate it filters by can never drift.
export const STATUS_TABS = ['draft', 'pending', 'scheduled', 'posted'];
export const STATUS_MORE = ['needs-you', 'rejected', 'overdue', 'parked'];

// The live count on each status tab: what that tab WOULD show under the current platform + type
// filters (never the status filter itself, or every other tab would read 0). `all` is the count
// with no status. One bucket per post (statusBucket, the list's own predicate), so the tab counts
// add up to `all` and a tab's number and the list it opens are one set by construction.
export function statusCounts(posts, platformFilter = [], typeFilter = [], setup = null) {
  const pool = (posts || []).filter((p) => matchesFilters(p, platformFilter, typeFilter, [], setup));
  const counts = { all: pool.length };
  for (const { key } of STATUS_FILTERS) counts[key] = 0;
  for (const p of pool) counts[statusBucket(p, setup)] += 1;
  return counts;
}

// Actionable = still needs an approval decision, so it belongs in the "To review" queue
// and the sidebar pending badge. A decision settles a post either way: approved and
// rejected both leave the queue (the owner has decided). Two carve-outs keep it honest:
// an edited-since-approval post is approval:'approved' but its content diverged from what
// was blessed, so it needs a FRESH decision; a rejected post whose content is reworked is
// reverted to 'draft' by the engine (updatePost) and re-enters on its own. A posted post
// is never actionable. SINGLE SOURCE OF TRUTH - Freigaben (the queue + tab count) and App
// (the sidebar badge) both import this, so the badge and the list can never disagree.
export function isActionable(post) {
  return post.derivedState !== 'posted'
    && post.approval !== 'rejected'
    && (post.approval !== 'approved' || post.editedSinceApproval);
}

// ONE truthful next-actor state per card. The approval card used to stack three
// independent badges ("Geplant" + "Du postest selbst" + "Automatisch freigegeben")
// that could contradict each other on one post. This is a strict first-match
// PROJECTION over the existing inputs (derivedState, unconnectedLanes,
// isActionable's carve-outs) - no state machinery is re-derived - answering the
// single question the reviewer has: who acts next, and what is that act.
//
// Returns { key, actor, at? }:
//   done            system - posted/verified-live, nothing left to do.
//   publish-failed  you    - the platform refused it (renders as today's red pill).
//   overdue         you    - past due with pendpost still owing a lane (red pill).
//   blocked         you    - a lane meant to publish is not connected: approval
//                            publishes nothing until you connect it (postStatusWord).
//   handOff         you    - the only unconnected lane is a manual paste lane
//                            (MANUAL_LANES): YOU post it (beats every schedule claim).
//   reApprove       you    - approved but edited since: needs a fresh decision
//                            (beats the auto-approved provenance).
//   clientSignoff   client - awaiting the client's sign-off (the ReviewStatusChip
//                            already names who and how long; render nothing extra).
//   approve         you    - pending/draft: the queue's default state.
//   rejected        you    - decided against; rework re-enters as draft.
//   scheduled       system - approved with a slot: goes out at `at`.
//   awaitingSlot    system - approved, no slot yet.
export function nextActorOf(post, setup) {
  if (post.derivedState === 'posted' || post.derivedState === 'verified-live') {
    return { key: 'done', actor: 'system' };
  }
  // V6 clamp, folded into the derivation: a post awaiting client sign-off never
  // reads overdue-red (the engine keeps reviewPending out of 'overdue'; this
  // guards the GUI the same way the old pillState clamp did).
  // Approved before connecting (owner decision 2, 2026-11-12): an approved post on a lane
  // that is not connected waits for the connection (the scheduler holds it, lib/scheduler.mjs
  // laneWaitsForConnect), so it reads "Approved, waits for Instagram", never the red overdue
  // alarm its slot would otherwise raise. A real failure still leads (checked first).
  if (post.approval === 'approved' && !post.editedSinceApproval && !post.reviewPending && post.derivedState !== 'publish-failed') {
    const waiting = blockedLanes(post, setup);
    if (waiting.length) return { key: 'waitsForConnect', actor: 'you', lanes: waiting };
  }
  if (!post.reviewPending && (post.derivedState === 'publish-failed' || post.derivedState === 'overdue')) {
    return { key: post.derivedState, actor: 'you' };
  }
  // The lane block comes from the SAME status word the planner card, List row and detail
  // header wear (postStatusWord), so the queue can never say something they do not: a lane
  // meant to publish reads 'blocked' (connect it), a manual paste lane alone 'handOff'.
  const word = postStatusWord(post, setup);
  if (word === 'blocked') return { key: 'blocked', actor: 'you' };
  if (word === 'postYourself') return { key: 'handOff', actor: 'you' };
  if (post.approval === 'approved' && post.editedSinceApproval) return { key: 'reApprove', actor: 'you' };
  if (post.reviewPending) return { key: 'clientSignoff', actor: 'client' };
  if (post.approval === 'rejected') return { key: 'rejected', actor: 'you' };
  if (post.approval === 'approved') {
    return post.scheduledAt
      ? { key: 'scheduled', actor: 'system', at: post.scheduledAt }
      : { key: 'awaitingSlot', actor: 'system' };
  }
  // pending / draft / absent: the decision is the next act.
  return { key: 'approve', actor: 'you' };
}

// The best PUBLIC link for one lane of a post - the "posted = linked" contract
// (owner decision 3), client-side only: every input already rides the plans DTO.
// Precedence, most authoritative first:
//   1. verify read-back permalink (the platform said so),
//   2. the id-derived post.permalinks[lane] (the engine minted the id),
//   3. a manual mark's captured URL (manualCompletions[lane].externalUrl -
//      the link-capture flows write exactly this),
//   4. post.externalUrl for Instagram (no derivable public slug) and for any
//      radar reply (whole-post manual marks store the live reply URL there).
// null when nothing is provable - callers render NOTHING then, never a dead
// control and never a fabricated link (the derivePermalinks discipline).
export function resolveLivePermalink(post, platform) {
  const v = post.verify?.platforms?.[platform];
  if (v?.permalink) return v.permalink;
  if (post.permalinks?.[platform]) return post.permalinks[platform];
  const manual = post.manualCompletions?.[platform]?.externalUrl;
  if (manual) return manual;
  if ((platform === 'instagram' || post.radarReplyTo) && post.externalUrl) return post.externalUrl;
  return null;
}

// Suggest the next free post id for a type: a short type prefix + the lowest
// unused integer (r1, st1, v1, yts1, ...). Editable in the composer.
const TYPE_PREFIX = { reel: 'r', story: 'st', video: 'v', text: 'txt', poll: 'pl', carousel: 'car', 'youtube-short': 'yts', 'youtube-longform': 'ytv', image: 'img', 'nostr-longform': 'na' };
export function suggestPostId(type, posts = []) {
  const prefix = TYPE_PREFIX[type] || 'p';
  const used = new Set((posts || []).map((p) => p.id));
  for (let n = 1; n < 1000; n += 1) {
    if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
  }
  return `${prefix}${used.size + 1}`;
}

// X reply-chain (xReplyTo) context for a post, resolved WITHIN its own campaign:
// the sibling post it threads under (parent) and the posts that thread under it
// (replies). Same-campaign only - the engine resolves the reference within one
// plan and fail-closes when the parent is gone (scripts/x-social.mjs), so a
// dangling reference means "held forever". One rule, reused by PostDetail, the
// planner list and the approvals queue so the three never drift.
export function deriveThread(post, posts = []) {
  const parent = post.xReplyTo
    ? (posts || []).find((p) => p.campaign === post.campaign && p.id === post.xReplyTo) || null
    : null;
  const replies = (posts || []).filter((p) => p.campaign === post.campaign && p.xReplyTo === post.id);
  return { parent, replies };
}

// The WHOLE thread `post` belongs to, root-first: walk xReplyTo up to the opener,
// then collect every transitive reply beneath it. Handles the linked-list chaining
// the thread composer produces (each reply threads under the previous tweet) as
// well as a star. Same-campaign only; cycle-safe. Returns [post] when standalone.
export function collectThread(post, posts = []) {
  const inCampaign = (posts || []).filter((p) => p.campaign === post.campaign);
  const byId = (id) => inCampaign.find((p) => p.id === id) || null;
  // Walk up to the root opener.
  let root = post;
  const climbed = new Set([root.id]);
  while (root.xReplyTo) {
    const parent = byId(root.xReplyTo);
    if (!parent || climbed.has(parent.id)) break;
    climbed.add(parent.id);
    root = parent;
  }
  // Collect the root + every transitive descendant (breadth-first, cycle-safe).
  const out = [];
  const seen = new Set();
  const queue = [root];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur.id)) continue;
    seen.add(cur.id);
    out.push(cur);
    for (const p of inCampaign) {
      if (p.xReplyTo === cur.id && !seen.has(p.id)) queue.push(p);
    }
  }
  return out;
}

// Outcome of a publish_due_run for ONE post, from the server's `ran` rows (the
// per-lane truth: ok only when a result row actually succeeded). Callers
// localize: `held` = the cloud owns the lane inside its handoff grace, `failure`
// = the first real failing row in the post.lastFailure shape ({ lane, message, code }),
// which callers hand straight to humanizeFailure (the raw engine text is never a
// ready-made sentence). rows.length === 0 means nothing was dispatched at all
// (not due / not approved / already posted).
export function publishRunOutcome(res, postId) {
  const rows = (res?.ran || []).filter((r) => r.postId === postId);
  const fired = rows.some((r) => r.ok);
  const held = !fired && rows.some((r) => r.errorCode === 'cloud_held');
  // `halted` = the lane is paused by an account-level circuit breaker (X 402 credits,
  // lib/scheduler.mjs) and was dropped before dispatch. Mirrors `held`: the click did
  // not fail, it just cannot fire until the operator resumes the lane. Both marker codes
  // are excluded from `failure` so a genuine per-lane failure still surfaces.
  const halted = !fired && rows.some((r) => r.errorCode === 'lane_halted');
  // `cloudWait` = the fail-closed backstop hold (lib/scheduler.mjs claim gate): the cloud
  // already has this post and cannot answer the publish claim, so nothing goes out
  // locally until it answers. Its own flag, not `held`: the held copy promises a local
  // backstop within 20 minutes, which is exactly what does not happen here.
  const cloudWait = !fired && rows.some((r) => r.errorCode === 'cloud_claim_wait');
  // `paced` = YouTube's uploads for today are used (lib/youtube-pacing.mjs): the video keeps its
  // slot and uploads at `retryAt`. A wait with a time, never a failure.
  const pacedRow = fired ? null : rows.find((r) => r.errorCode === 'upload_paced');
  const paced = pacedRow ? { lane: pacedRow.lane, retryAt: pacedRow.retryAt || null, cap: pacedRow.cap || null } : null;
  const fail = rows.find((r) => !r.ok && !RUN_MARKER_CODES.has(r.errorCode));
  // A failing row that carries neither a message nor a code has nothing to say: callers
  // then fall back to their own "{lane} did not go out" line (rows.length).
  const failure = fail && (fail.errorMessage || fail.errorCode)
    ? { lane: fail.lane, message: fail.errorMessage || null, code: fail.errorCode || null }
    : null;
  return { rows, fired, held, halted, cloudWait, paced, failure };
}

// The informational per-run markers the scheduler writes into `ran` for a lane it
// deliberately did not dispatch. None of them is a failure.
const RUN_MARKER_CODES = new Set(['cloud_held', 'lane_halted', 'cloud_claim_wait', 'upload_paced', 'late_choice']);

// P8 (owner, 19.11.2026): a full UTM link filled three lines of the post text. The editor shows
// each link as a compact chip (domain and path) until the owner clicks in; the stored text, and
// so what is published, never changes. splitLinks cuts a text into text and link runs; the
// trailing sentence punctuation after a link stays text ("see https://x.ch/a." keeps its dot).
const LINK_RE = /https?:\/\/[^\s<>"'`]+/g;
export function splitLinks(text) {
  const s = String(text || '');
  const parts = [];
  let last = 0;
  for (const m of s.matchAll(LINK_RE)) {
    let url = m[0];
    const trail = url.match(/[.,;:!?)\]}]+$/);
    if (trail) url = url.slice(0, -trail[0].length);
    if (m.index > last) parts.push({ type: 'text', value: s.slice(last, m.index) });
    parts.push({ type: 'link', url, label: linkChipLabel(url) });
    last = m.index + url.length;
  }
  if (last < s.length) parts.push({ type: 'text', value: s.slice(last) });
  return parts;
}

// "till.ch/launch" for https://www.till.ch/launch/?utm_source=x: the host without www, the
// path without its trailing slash, no query and no fragment, at most 32 characters.
export function linkChipLabel(url) {
  let label;
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    label = `${u.hostname.replace(/^www\./, '')}${path}`;
  } catch {
    label = String(url).replace(/^https?:\/\//, '');
  }
  return label.length > 32 ? `${label.slice(0, 31)}…` : label;
}
