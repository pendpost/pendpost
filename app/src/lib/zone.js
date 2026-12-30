// A project posts by its own clock, which may not be this computer's (rule 8 of
// docs/ux/s3-times-frame.md): both times show wherever they differ, and nothing where they do not.
import { fmtTimeIn, uiLocale } from './format.js';

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const parts = (ms, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
const wall = (ms, zone) => { const p = parts(ms, zone); return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute); };

// "America/New_York" -> "New York".
export const zoneName = (zone) => String(zone || '').split('/').pop().replace(/_/g, ' ');
// How many hours this computer is ahead of the zone at that moment (behind: below 0).
export const hoursAhead = (zone, ms = Date.now()) => (wall(ms, HERE) - wall(ms, zone)) / 3600e3;
// "09:00 in New York", or null where both clocks say the same.
export function otherClock(iso, zone, t) {
  if (!iso || !zone || !Number.isFinite(Date.parse(iso)) || !hoursAhead(zone, Date.parse(iso))) return null;
  return t('times.inZone', { time: fmtTimeIn(iso, zone), zone: zoneName(zone) });
}
// 17:28 and 17:34 are one time: the half hour a time belongs to, as lib/best-time.mjs counts them.
export const binOf = (time) => { const [h, m] = time.split(':').map(Number); const b = (Math.round((h * 60 + m) / 30) * 30) % 1440; return `${String(Math.floor(b / 60)).padStart(2, '0')}:${String(b % 60).padStart(2, '0')}`; };
// { time: "17:30", day: "thu" } of a moment, on the zone's clock: how posting times are stored.
export function slotOf(iso, zone) {
  const d = new Date(wall(Date.parse(iso), zone || HERE));
  return { time: d.toISOString().slice(11, 16), day: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][d.getUTCDay()] };
}

export const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// "Saturday"
export const dayName = (day) => new Intl.DateTimeFormat(uiLocale(), { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 5 + WEEK.indexOf(day))));
// "Mon to Fri", "Mon, Wed", "every day"
export function daysText(days, t) {
  const on = WEEK.filter((d) => days.includes(d));
  const word = (d) => t(`planner.weekday.${d}`);
  if (on.length === 7) return t('times.everyDay');
  if (on.length > 2 && WEEK.indexOf(on.at(-1)) - WEEK.indexOf(on[0]) === on.length - 1) return t('times.dayRange', { from: word(on[0]), to: word(on.at(-1)) });
  return on.map(word).join(', ');
}
