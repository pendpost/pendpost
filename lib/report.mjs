// report.mjs - what a client gets to read about a period (docs/ux/s3-reports-frame.md). The parts as
// data: page, PDF and agent take them from here, and here they come from the numbers page's own
// functions (numbersFor, followersFor). There is no second calculation, only a choice of what to show.
//
// Behind posting.beta.reports. Off: nothing is read or written, an agent hears `disabled`.
import { activeRoot, boundClientId } from './context.mjs';
import { betaOn, getPosting } from './config.mjs';
import { activeClientId, readRegistry } from './multi-client.mjs';
import { followersFor } from './followers.mjs';
import { logoFile } from './client-logo.mjs';
import { addDays, calendarOf, dayOf, isDay, isMeasured, mainMetric, numbersFor, periodOf } from './numbers.mjs';
import { loadPlanStore, PLATFORM_ID_FIELDS } from './plans.mjs';
import { REPORT_PARTS } from './report-settings.mjs';
import { projectZone } from './slot-store.mjs';
import { errorBody } from './util.mjs';

export const REPORTS_OFF = () => errorBody('disabled', 'reports are switched off for this project (Insights, settings of the page). Nothing was read or written.');

const whoIs = () => {
  const id = boundClientId() || activeClientId() || 'default';
  const e = (readRegistry()?.clients || []).find((c) => c.id === id) || {};
  return { id, name: e.displayName || id, accent: /^#[0-9a-f]{6}$/i.test(e.accent || '') ? e.accent : null, logo: logoFile(activeRoot(), e.logo) ? e.logo.path : null };
};

// One network in one line: the typical post, in the one number the network is told by.
const line = (n) => { const metric = mainMetric(n.platform); return { platform: n.platform, metric, posts: n.posts, postsBefore: n.postsBefore, ...n[metric] }; };
// X that nobody reads. A number of X that was read by hand counts like any other.
const unread = (n) => n.off && n.typical === null && n.before === null;

// What the last page has to say: how it was counted, and everything that is missing.
function notesOf(numbers, chosen, nets, followers, other) {
  const day = (iso) => dayOf(Date.parse(iso), numbers.zone);
  const out = []; const say = (what, more = {}) => out.push({ what, ...more });
  const measured = numbers.posts.length > 0 && ['sum', 'networks', 'best', 'worked', 'posts'].some((k) => chosen[k]);
  const sum = (why) => nets.reduce((k, n) => k + (n.missing?.[why] || 0), 0);
  if (measured) {
    say('after', { days: numbers.afterDays }); say('typical', { posts: numbers.minimum });
    if (sum('young')) say('young', { posts: sum('young'), days: numbers.afterDays });
    const only = nets.filter((n) => n.metric === 'reactions' && n.posts).map((n) => n.platform); if (only.length) say('reactions', { networks: only });
    for (const n of nets) if (n.missing?.no_data) say('noData', { network: n.platform, posts: n.missing.no_data });
    if (sum('before_build') || nets.some((n) => n.why === 'before_build')) say('beforeBuild', { day: numbers.keptSince ? day(numbers.keptSince) : null });
    if (chosen.posts && numbers.posts.some((p) => ['views', 'reactions'].some((m) => p[m].why === 'not_given'))) say('notGiven');
    if (sum('changed') || nets.some((n) => n.why === 'changed')) say('changed');
  }
  if (numbers.posts.length) for (const n of numbers.networks) for (const s of n.stale) if (s.since && day(s.since) <= numbers.to) say('stopped', { network: n.platform, day: day(s.since) });
  if (chosen.followers && followers) {
    if (followers.since && followers.since > numbers.from) say('followersSince', { day: followers.since });
    if (followers.networks.some((n) => n.missing)) say('followersGap');
    for (const n of followers.networks) { if (n.otherAccountUntil) say('otherAccount', { network: n.platform, day: n.otherAccountUntil }); if (n.rounded) say('rounded', { network: n.platform, step: n.rounded }); }
    if (numbers.networks.some((n) => n.platform === 'gbp')) say('noFollowers', { network: 'gbp' });
  }
  if (nets.some(unread)) say('xOff');
  if (other.length && (numbers.posts.length || !chosen.sum)) say('other', { networks: other.map((o) => o.platform), posts: other.reduce((k, o) => k + o.posts, 0) });
  if (chosen.came) { say('came'); const l = numbers.networks.filter((n) => ['last_30_days', 'not_known'].includes(n.cameIn[mainMetric(n.platform)].state)).map((n) => n.platform); if (l.length) say('cameNot', { networks: l }); }
  return out;
}

// Posts that went out on networks whose numbers nobody gives us. They are named, or a client who saw
// them would read that nothing was published.
function unmeasured({ from, to, zone }, now) {
  const by = new Map();
  for (const c of loadPlanStore().campaigns) for (const p of c.posts || []) {
    const t = Date.parse(p.postedAt || ''); if (p.radarReplyTo || !Number.isFinite(t) || t > now) continue;
    const d = dayOf(t, zone); if (d < from || d > to) continue;
    for (const platform of p.platforms || []) if (!isMeasured(platform) && (p.manualCompletions?.[platform] || (PLATFORM_ID_FIELDS[platform] || []).some((k) => p.ids?.[k]))) by.set(platform, (by.get(platform) || 0) + 1);
  }
  return [...by].map(([platform, posts]) => ({ platform, posts }));
}

// period: as on the numbers page, also a month ("2026-11") or a quarter ("2026-Q4"). Without one: last month.
// Must run inside withClient. `now` is injected by tests.
export function reportFor({ period = null, from = null, to = null, now = Date.now() } = {}) {
  if (!betaOn('reports')) return REPORTS_OFF();
  if (period === 'all') return errorBody('invalid_input', 'a report needs a period, for example 2026-11 or 2026-Q4');
  // Days that have not come yet are not in a report: it ends today and says that it still runs.
  const clock = dayOf(now, projectZone()); const cut = !period && isDay(to) && to > clock;
  if (cut && isDay(from) && from > clock) return errorBody('invalid_input', 'this period has not begun yet');
  const n = numbersFor({ period: period || (from || to ? null : 'last_month'), from, to: cut ? clock : to, now });
  if (!n.ok) return n;
  const posting = getPosting(); const settings = posting.report;
  // A name stands for one comparison. "This year" in January holds the same days as the month, but is
  // compared with a year ago, so it is not called January.
  const cal = calendarOf(n.from, n.to, n.today); const alike = cal && periodOf(cal, n.today).before; const name = alike && alike.from === n.before.from && alike.to === n.before.to ? cal : null;
  const followersOn = betaOn('followers');
  const chosen = { ...settings.parts, followers: settings.parts.followers && followersOn };
  const followers = chosen.followers ? followersFor({ from: n.from, to: n.to, now }) : null;
  const nets = n.networks.filter((x) => x.posts || x.postsBefore).map((x) => ({ ...line(x), off: x.off }));
  // A period that moves with the day keeps one key, or his words would be gone tomorrow.
  const key = name || (period === 'this_year' ? n.from.slice(0, 4) : /^\d+$/.test(period || '') ? `last-${period}` : `${n.from}_${n.to}`); const words = (settings.words[key] || '').trim();
  // The best are never below what is typical, however few there are.
  const ranked = n.posts.filter((p) => p[mainMetric(p.platform)].times >= 1).sort((a, b) => b[mainMetric(b.platform)].times - a[mainMetric(a.platform)].times);
  // The metric the numbers page opens with; a project without any views is told by its reactions.
  const metric = nets.some((x) => x.metric === 'views' && x.posts) ? 'views' : 'reactions';
  const other = unmeasured(n, now);
  const parts = {
    words: words || null,
    sum: { posts: n.posts.length, networks: nets.filter((x) => x.posts).map((x) => x.platform), ...Object.fromEntries(['up', 'down', 'same'].map((s) => [s, nets.filter((x) => x.state === s).map((x) => ({ platform: x.platform, metric: x.metric }))])), before: nets.some((x) => x.postsBefore), earlier: n.first < n.before.from, zero: nets.some((x) => x.state === 'zero_before') },
    networks: n.posts.length ? nets : [],
    followers: followers?.ok ? followers.networks : null,
    best: ranked.slice(0, settings.best).map((p) => ({ ...p, main: mainMetric(p.platform) })),
    worked: n.best[metric].all,
    came: n.networks.map((x) => ({ platform: x.platform, metric: mainMetric(x.platform), ...x.cameIn[mainMetric(x.platform)] })).filter((x) => !['last_30_days', 'not_known', 'not_given'].includes(x.state)),
    posts: [...n.posts].reverse(),
  };
  return {
    ok: true, project: whoIs(), key, name, period, from: n.from, to: n.to, before: n.before, today: n.today, zone: n.zone, afterDays: n.afterDays,
    // A period that holds today is not over, also on its last day.
    running: cut || (n.to === n.today && (name !== null || period === 'this_year')), next: name && n.to === n.today ? before(name, n.today) : null,
    // Posts of the period, and how many of them have their number.
    count: n.posts.length, counted: n.posts.filter((p) => p[mainMetric(p.platform)].after !== null).length, first: n.first, total: n.total, followersOn, other, noTypical: nets.some((x) => x.typical === 0), settings: { ...settings, words: undefined }, locale: posting.locale, chosen,
    parts: Object.fromEntries(Object.keys(REPORT_PARTS).filter((k) => chosen[k]).map((k) => [k, parts[k]])),
    notes: notesOf(n, chosen, nets.map((x) => ({ ...x })), followers?.ok ? followers : null, other),
    // Only for the owner, never on the paper. A network that stopped after the last number of this period
    // was due has no part in it.
    stopped: n.networks.filter((x) => x.stale.length && !x.off && dayOf(Date.parse(x.stale[0].since), n.zone) <= addDays(n.to, n.afterDays)).map((x) => ({ platform: x.platform, since: x.stale[0].since, reason: x.stale[0].reason })),
    empty: !Object.entries(chosen).some(([k, on]) => on && (k !== 'words' || words)),
    periods: spans(n.first, n.today),
  };
}

// The month or quarter before the one that still runs.
const before = (name, today) => { const { from } = periodOf(name, today).before; return name.includes('Q') ? quarterOf(from) : from.slice(0, 7); };
const quarterOf = (day) => `${day.slice(0, 4)}-Q${Math.ceil(+day.slice(5, 7) / 3)}`;
// What can be chosen with one press: every quarter since the first post, newest first, with its months.
function spans(first, today) {
  const out = []; const stop = (first || today).slice(0, 7); let [y, m] = today.split('-').map(Number);
  while (`${y}-${String(m).padStart(2, '0')}` >= stop && out.length < 40) {
    const q = quarterOf(`${y}-${String(m).padStart(2, '0')}-01`); let row = out.at(-1);
    if (row?.key !== q) { row = { key: q, months: [] }; out.push(row); }
    row.months.push(`${y}-${String(m).padStart(2, '0')}`); m -= 1; if (!m) { m = 12; y -= 1; }
  }
  return out;
}
