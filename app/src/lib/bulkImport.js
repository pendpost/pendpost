// Posts from a table (docs/ux/s3-bulk-frame.md): what the open import holds, and what its rows say.
// The engine reads and judges the table (POST /api/import); here are only the calls, the inputs the
// owner has made so far and the words for its answer. A session outlives its screen: App keeps it, so
// going to another page and back, or an engine that does not answer, loses nothing.
import { postJson } from './api.js';
import { tCount } from './i18n.js';
import { forgetIds, onceId } from './onceId.js';
import { dateLocale, fmtInt, fmtTime, dayKey } from './format.js';
import { xWeightedLength } from './x-text.js';
import { mastodonStatusLength } from './mastodon-text.js';
import { BLUESKY_MAX, blueskyLength } from './bluesky-text.js';

export const TABLE_ACCEPT = '.csv,.tsv,.txt,.xlsx,.xls,.numbers';
export const TABLE_MAX_BYTES = 3_000_000;
export const templateUrl = (lang) => `/api/import/template?lang=${lang === 'de-CH' ? 'de' : 'en'}`;

const bodyOf = (s) => ({
  campaign: s.campaign, name: s.name, data: s.data, ...(s.order ? { order: s.order } : {}),
  networks: s.networks, fixes: s.fixes, skip: s.skip, actor: 'owner', clientId: s.clientId,
});
export const checkImport = (s) => postJson('/api/import', { ...bodyOf(s), check: true });
export function addImport(s) {
  const { data, ...asked } = bodyOf(s);
  return postJson('/api/import', { ...asked, data, mark: s.answer?.mark, importId: onceId(`${s.id} ${JSON.stringify(asked)}`) }, { timeoutMs: 180_000 }); // pictures from the web are fetched now
}
export async function undoImport(importId, clientId) {
  const done = await postJson('/api/import/undo', { importId, actor: 'owner', clientId });
  forgetIds();
  return done;
}

// The file as the engine takes it. A large file in one go would overflow the call stack.
export async function readFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

// ---------- the session ----------

let made = 0;
export function newSession({ name, data, campaign, clientId, answer }) {
  const s = { kind: 'import', id: `s${made += 1}`, name, data, campaign, clientId, order: null, networks: {}, fixes: {}, skip: [], touched: [], rev: 0, answered: 0, answer, open: null, cap: 60 };
  return { ...s, ...show(s, answer.counts.faults ? 'fault' : 'all') };
}
const change = (s, patch) => ({ ...s, ...patch, rev: s.rev + 1 });
const touch = (s, ns) => [...new Set([...s.touched, ...ns])];
export function fixRow(s, n, patch) {
  const was = s.fixes[n] || {};
  const own = patch.own ? { ...was.own, ...patch.own } : was.own;
  return change(s, { fixes: { ...s.fixes, [n]: { ...was, ...patch, ...(own ? { own } : {}) } }, touched: touch(s, [n]) });
}
// One word of the table for a network, answered once for every row that has it.
export function nameNetwork(s, word, network) {
  const rows = s.answer.rows.filter((r) => r.faults.some((f) => f.code === 'network' && f.params.value === word)).map((r) => r.n);
  return change(s, { networks: { ...s.networks, [word]: network }, touched: touch(s, rows) });
}
export const toggleRow = (s, n) => change(s, { skip: s.skip.includes(n) ? s.skip.filter((x) => x !== n) : [...s.skip, n] });
export const setOrder = (s, order) => change(s, { order });
export const setCampaign = (s, campaign) => change(s, { campaign });
export const settled = (s) => s.rev === s.answered;
// An answer to older inputs than the ones on the screen says nothing about them.
export const takeAnswer = (s, answer, rev) => (rev === s.rev && rev >= s.answered ? { ...s, answer, answered: rev, offline: false } : s);

// ---------- which rows stand on the screen ----------

const OUT = ['here', 'published', 'twice'];
export const isOut = (r) => OUT.includes(r.state);
const FILTERS = { fault: (r) => r.state === 'fault' && !r.skipped, look: (r) => r.state === 'add' && !r.skipped && r.looks.length > 0, here: isOut, all: () => true };
export function counts(answer) {
  const c = answer.counts;
  return { fault: c.faults, look: c.looks, here: c.here + c.published + c.twice, all: c.rows };
}
// A filter holds the rows it found when it was pressed: a mended row stays in sight until the next one.
export function show(s, filter) {
  return { filter, hold: filter === 'all' ? null : s.answer?.rows.filter(FILTERS[filter]).map((r) => r.n) || [], cap: 60, open: null };
}
export function rowsOf(s) {
  if (s.hold) { const held = new Set(s.hold); return s.answer.rows.filter((r) => held.has(r.n)); }
  return [...s.answer.rows].sort((a, b) => (a.scheduledAt ? Date.parse(a.scheduledAt) : 0) - (b.scheduledAt ? Date.parse(b.scheduledAt) : 0) || a.n - b.n);
}
export const allClean = (s) => { const c = counts(s.answer); return !c.fault && !c.look && !c.here && s.answer.counts.add === c.all && s.filter === 'all'; };
// The row to open after a mend: the next one down that still needs somebody, else the first.
export function nextFault(s, from) {
  const rows = rowsOf(s);
  const at = rows.findIndex((r) => r.n === from);
  return (rows.slice(at + 1).find(FILTERS.fault) || rows.find(FILTERS.fault))?.n ?? null;
}
export function days(rows) {
  const out = [];
  for (const r of rows) {
    const key = r.scheduledAt ? dayKey(r.scheduledAt) : '';
    if (!out.length || out.at(-1).key !== key) out.push({ key, at: r.scheduledAt, rows: [] });
    out.at(-1).rows.push(r);
  }
  return out;
}

// ---------- words ----------

const shown = (v) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > 60 ? `${s.slice(0, 59)}\u2026` : s; };
const numeric = (iso) => new Date(iso).toLocaleDateString(dateLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtNumeric = numeric;
// A post's name in a sentence.
export const short = (v, max = 44) => { const s = String(v || '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1).trimEnd()}\u2026` : s; };

export function faultText(row, t, label) {
  const f = row.faults[0];
  if (!f) return null;
  const p = f.params || {};
  if (f.code === 'past') return t('bulk.w.past', { value: p.at ? `${numeric(p.at)} ${fmtTime(p.at)}` : p.value });
  if (f.code === 'no_free_time') return p.value ? t('bulk.w.no_free_time', { value: shown(p.value) }) : t('bulk.w.no_free_slot');
  return t(`bulk.w.${f.code}`, { ...p, value: shown(p.value), message: shown(p.message), network: p.network ? label(p.network) : '' });
}
export function lookTexts(row, t, label) {
  return [...new Set(row.looks.map(({ code, params: p = {} }) => {
    if (code === 'too_long') return tCount(t, 'bulk.w.too_long', p.over, { over: fmtInt(p.over), network: label(p.network) });
    if (code === 'picture_missing') return t(p.reason ? 'bulk.w.picture_web' : 'bulk.w.picture_missing', { name: shown(p.name.split('/').pop() || p.name) });
    return t(`bulk.w.${code}`, { ...p, network: p.network ? label(p.network) : '' });
  }))];
}
export function noteTexts(row, t, label) {
  return row.notes.map(({ code, params: p = {} }) => {
    if (code === 'slot') return t('bulk.slot');
    if (code === 'clock') return t('bulk.clock', { time: fmtTime(p.at) });
    if (code === 'web_picture') return t('bulk.web');
    if (code === 'not_connected') return t('bulk.unconnected', { networks: p.networks.map(label).join(', ') });
    return code === 'campaign' ? t('bulk.otherCampaign', { name: p.name }) : null;
  }).filter((x, i, l) => x && l.indexOf(x) === i);
}
export function outText(row, t) {
  if (row.state === 'published') return t('bulk.is.published');
  if (row.state === 'twice') return t('bulk.is.twice', { n: row.where?.row });
  return t(row.differs ? 'bulk.is.differs' : 'bulk.is.here');
}
export const canSlot = (row) => row.networks.length > 0 && (row.faults[0] ? ['past', 'date', 'date_order', 'no_time', 'no_free_time'].includes(row.faults[0].code) : row.looks.some((l) => l.code === 'same_minute' || l.code === 'day_full'));

// ---------- how long a text is ----------

const MAX = { instagram: 2200, facebook: 63206, linkedin: 3000, youtube: 5000, x: 280, mastodon: 500, gbp: 1500, telegram: 1024, tiktok: 2200, bluesky: BLUESKY_MAX };
// { len, max, over } on a network, counted the way it counts; null where it has no limit to show.
export function lengthOn(network, text, xLimit = MAX.x) {
  const max = network === 'x' ? xLimit : MAX[network];
  if (!max) return null;
  const len = network === 'x' ? xWeightedLength(text) : network === 'mastodon' ? mastodonStatusLength(text) : network === 'bluesky' ? blueskyLength(text) : String(text || '').length;
  return { len, max, over: len > max };
}

// The sentence after adding: what went in and what did not.
export function addedText(result, t) {
  const c = result.counts;
  const out = c.here + c.published + c.twice;
  return [
    tCount(t, 'bulk.t.added', result.added.length),
    c.faults ? tCount(t, 'bulk.t.need', c.faults) : null,
    c.skipped ? t('bulk.t.left', { n: c.skipped }) : null,
    out ? tCount(t, 'bulk.t.here', out) : null,
  ].filter(Boolean).join(', ');
}
