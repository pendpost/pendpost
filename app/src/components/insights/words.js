// The words and dates of the numbers page. The engine says a state and a reason (lib/numbers.mjs);
// here each becomes a sentence, once, so a tile, a row and a hover never say it differently.
import { useMemo } from 'react';
import { tCount, useLocale, useT } from '../../lib/i18n.js';
import { dateLocale, fmtInt, uiLocale } from '../../lib/format.js';
import { PLATFORM_META } from '../ui.jsx';

export const SECTIONS = ['answer', 'networks', 'best', 'posts', 'tiles', 'chart', 'brought', 'table', 'audience', 'digest'];
export const netName = (platform) => (platform === 'gbp' ? 'Google' : PLATFORM_META[platform]?.label || platform);
const noon = (day) => new Date(`${day}T12:00:00Z`);
const daysApart = (a, b) => Math.abs(noon(a) - noon(b)) / 864e5;
export const addDays = (day, n) => new Date(noon(day).getTime() + n * 864e5).toISOString().slice(0, 10);
export const daysIn = ({ from, to }) => daysApart(from, to) + 1;

export function makeWords(t, locale, { afterDays = 7, today = null } = {}) {
  const de = locale === 'de-CH';
  // A German date ends with a full stop, so a sentence that ends with one needs no second.
  const tidy = (s) => s.replace(/(\d\.\d{1,2}\.)\./g, '$1');
  const say = (key, vars) => tidy(t(`numbers.${key}`, vars));
  const count = (key, n) => tidy(tCount(t, `numbers.${key}`, n, { n: fmtInt(n) }));
  const day = (d) => {
    const year = today && d.slice(0, 4) !== today.slice(0, 4) && daysApart(d, today) > 60 ? { year: 'numeric' } : {};
    return new Intl.DateTimeFormat(dateLocale(), { day: 'numeric', month: /^de/.test(dateLocale()) ? 'numeric' : 'short', timeZone: 'UTC', ...year }).format(noon(d));
  };
  const span = (a, b) => (a === b ? day(a) : say('span', { from: day(a), to: day(b) }));
  const during = (a, b) => (a === b ? say('onDay', { day: day(a) }) : say('fromTo', { from: day(a), to: day(b) }));
  const inZone = (iso, zone, form) => new Intl.DateTimeFormat(dateLocale(), { ...form, timeZone: zone || undefined }).format(new Date(iso));
  const clock = (iso, zone) => inZone(iso, zone, { hour: '2-digit', minute: '2-digit' });
  const dayOfTime = (iso, zone) => day(new Intl.DateTimeFormat('sv-SE', { timeZone: zone || undefined }).format(new Date(iso)));
  const list = (l) => new Intl.ListFormat(de ? uiLocale() : 'en-GB', { type: 'conjunction' }).format(l);
  const month = (d) => new Intl.DateTimeFormat(uiLocale(), { month: /^de/.test(uiLocale()) ? 'long' : 'short', timeZone: 'UTC' }).format(noon(d));
  // In German an hour is its number, the sentence adds "Uhr".
  const hour = (h) => de ? String(h % 24) : new Intl.DateTimeFormat(dateLocale(), { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 1, h % 24)));

  // A period by its name: "Last month", "November 2026", "4th quarter 2026"; `short` for a narrow field.
  const quarter = (q, short = false) => (short ? `Q${q}` : t(`report.quarter.${q}`));
  const monthName = (key, form = 'long', year = false) => new Intl.DateTimeFormat(uiLocale(), { month: form, ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(noon(`${key}-01`));
  const period = (key, short = false) => {
    if (/^\d{4}-\d\d$/.test(key)) return monthName(key, short ? 'short' : 'long', true);
    if (/^\d{4}-Q\d$/.test(key)) return `${quarter(key.slice(-1), short)} ${key.slice(0, 4)}`;
    return say(`period.${key}`);
  };

  const after = say(`after.${afterDays}`); // "7 days", in German with its case ending: "7 Tagen"
  const metric = (m) => say(`metric.${m}`); // Views
  const metricIn = (m) => say(`metricIn.${m}`); // views
  // A format in the plural, as the subject of "Carousels: 1.4 times typical".
  const many = (type) => { const k = `numbers.many.${type}`; const v = t(k); return v === k ? type : v; };
  const times = (r) => {
    if (r >= 0.95 && r < 1.05) return say('times.typical');
    return say('times.n', { n: fmtTimes(r) });
  };

  // One missing number of one post: short for the row, as a sentence for the hover and the detail.
  const why = (o, p) => {
    const w = o.why;
    if (w === 'young') return say('why.young', { day: day(o.from) });
    if (w === 'not_given' && p.platform === 'facebook' && p.type === 'reel') return say('why.not_given_reel');
    return say(`why.${w}`);
  };
  const whyLong = (o, p) => say(`whyLong.${o.why}`, { network: netName(p.platform), after });

  // A number that does not count, because the one that would is missing.
  const lastKnown = (o, p) => (o.why === 'young' ? say('soFar', { why: why(o, p) }) : say(`last.${o.why}`, { days: afterDays }));

  // What can be said about a network beside its numbers, when it is no percentage.
  const state = (o, n, m) => {
    if (o.state === 'young') return say('state.young', { day: day(o.from) });
    if (o.state === 'not_given') return say(`state.not_given.${m}`);
    if (o.state === 'before_unknown') {
      if (o.countedBefore) return say('state.before_part', { n: fmtInt(o.countedBefore), all: fmtInt(n.postsBefore) });
      return say(o.why === 'not_read' ? 'state.before_not_read' : 'state.before_not_known');
    }
    if (o.state === 'now_part') return say('state.now_part', { n: fmtInt(o.counted), all: fmtInt(o.counted + LOST.reduce((s, k) => s + (o.missing?.[k] || 0), 0)) });
    return say(`state.${o.state}`);
  };
  // How many of the posts do not count yet or at all.
  const missing = (o) => {
    const l = ['young', 'not_read', 'no_data', 'before_build', 'changed', 'campaign_off', 'gone'].filter((k) => o.missing?.[k]).map((k) => say(`missing.${k}`, { n: fmtInt(o.missing[k]) }));
    if (o.missing?.young && o.counted) l.unshift(count('counted', o.counted));
    // A percentage stands although some of the posts before are not known: say how many are.
    if (o.percent !== null && o.unknownBefore) l.push(say('state.before_part', { n: fmtInt(o.countedBefore), all: fmtInt(o.countedBefore + o.unknownBefore) }));
    return l.join(', ');
  };
  // The same for what came in.
  const cameState = (o) => {
    if (o.state === 'part') {
      if (o.projects) return count('came.projects', o.projects);
      if (o.until) return say('came.until', { day: day(o.until) });
      if (o.why === 'not_read' && o.missed) return say('came.missed');
      return count({ before_build: 'came.unknownDays', not_given: 'came.notGiven' }[o.why] || 'came.missingDays', o.days || 1);
    }
    if (o.state === 'campaign_off') return say('came.campaignOff');
    if (o.state === 'joined') return say('came.joined', { day: day(o.from) });
    if (o.state === 'before_unknown') return say(o.why === 'changed' ? 'came.changed' : o.why === 'not_read' ? 'state.before_not_read' : 'state.before_not_known');
    if (o.state === 'nothing_before') return say('came.nothingBefore');
    if (o.state === 'same' && o.perDay) return say('samePerDay');
    return say(`state.${o.state}`);
  };
  return { t, say, count, period, quarter, monthName, day, span, during, clock, dayOfTime, list, month, hour, after, afterDays, metric, metricIn, times, many, why, whyLong, lastKnown, state, missing, cameState, n: fmtInt };
}
// Posts that would count if they had been read.
const LOST = ['before_build', 'not_read', 'changed', 'campaign_off'];
export const fmtTimes = (r) => new Intl.NumberFormat(dateLocale(), { maximumFractionDigits: r >= 9.5 ? 0 : 1 }).format(r);

export function useWords({ afterDays, today } = {}) {
  const t = useT();
  const locale = useLocale();
  return useMemo(() => makeWords(t, locale, { afterDays, today }), [t, locale, afterDays, today]);
}

// The answer in words: { text, more?, show30? }.
export function answerOf(numbers, m, w) {
  const l = numbers.networks.map((n) => ({ ...n[m], platform: n.platform, postsBefore: n.postsBefore }));
  const named = (s) => w.list(l.filter((o) => o.state === s).map((o) => netName(o.platform)));
  const parts = ['up', 'down', 'same'].filter((s) => l.some((o) => o.state === s)).map((s) => w.say(`answer.${s}`, { networks: named(s) }));
  if (parts.length) return { text: w.say('answer.compared', { parts: parts.join(', ') }) };
  const has = (s) => l.some((o) => o.state === s);
  const quiet = ['young', 'not_given', 'off', 'no_post'];
  if (has('young') && l.every((o) => quiet.includes(o.state))) {
    if (daysApart(numbers.first, numbers.today) < numbers.afterDays) {
      const from = l.map((o) => o.from).filter(Boolean).sort()[0];
      return { text: w.say('answer.first', { first: w.day(numbers.first), after: w.after, from: w.day(from) }), more: w.say('answer.firstCompare', { day: w.day(addDays(numbers.first, daysIn(numbers))) }) };
    }
    return { text: w.say('answer.young', { after: w.after }), show30: numbers.period !== '30' };
  }
  if (l.every((o) => quiet.includes(o.state))) return { text: w.say(`answer.none.${m}`) };
  const unknown = (reason) => l.some((o) => o.state === reason || (o.state === 'before_unknown' && o.why === reason));
  const partly = l.filter((o) => o.state === 'now_part');
  if (unknown('before_build') || partly.some((o) => o.missing.before_build > (o.missing.not_read || 0))) return { text: w.say('answer.beforeBuild', { after: w.after }) };
  if (numbers.before && l.every((o) => o.postsBefore === 0)) return { text: w.say('answer.nothingBefore', { when: w.during(numbers.before.from, numbers.before.to) }) };
  if (partly.length || ['not_read', 'campaign_off', 'changed'].some(unknown)) return { text: w.say('answer.notRead') };
  return { text: w.say('answer.few') };
}
