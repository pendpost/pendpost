// import-table.mjs - the rows of a table -> what each row wants to be (docs/ux/s3-bulk-frame.md, T).
//
// One fixed format: Date, Time, Network, Text, Picture, First comment, in English or German. The one
// other table that is read is posts.csv from "Your data" (lib/export.mjs). Everything else goes to the
// owner's agent. Nothing is guessed: what is not certain becomes a named fault of its row. Pure.
import crypto from 'node:crypto';
import { LANE_CAPTION_OVERRIDES } from './capabilities.mjs';

export const COLUMNS = Object.freeze({
  date: ['date', 'datum'],
  time: ['time', 'zeit', 'uhrzeit'],
  network: ['network', 'networks', 'netzwerk', 'netzwerke'],
  text: ['text'],
  picture: ['picture', 'pictures', 'bild', 'bilder'],
  firstComment: ['first comment', 'erster kommentar'],
});
export const NEEDED = Object.freeze(['date', 'network', 'text']);
export const TEMPLATE_COLUMNS = Object.freeze({
  en: ['Date', 'Time', 'Network', 'Text', 'Picture', 'First comment'],
  de: ['Datum', 'Zeit', 'Netzwerk', 'Text', 'Bild', 'Erster Kommentar'],
});
// The field that holds a network's own text, as in lib/export.mjs.
export const OWN_FIELDS = Object.freeze({ ...LANE_CAPTION_OVERRIDES, youtube: 'description' });
const EXPORT = { campaign: 'campaign', id: 'post', network: 'network', type: 'type', date: 'planned at', zone: 'time zone', status: 'status', title: 'title', text: 'text', link: 'post link', firstComment: 'first comment', altText: 'alt text', picture: 'media' };

// A name, a date or a list of networks is short. A longer cell is cut before any pattern looks at it:
// a made-up cell of 100,000 colons must not hold up the engine.
const CELL_MAX = 200;
const NETWORKS_MAX = 1000;
const norm = (h) => String(h ?? '').trim().slice(0, CELL_MAX).normalize('NFC').replace(/[\s_]+/g, ' ').replace(/[:*]+\s*$/, '').trim().toLowerCase();

// Which column is what: { format: 'template'|'export', map: { field: index }, missing, unused }.
export function readHead(cells) {
  const names = cells.map(norm);
  const isExport = ['post', 'planned at', 'network', 'text'].every((h) => names.includes(h));
  const map = {};
  for (const [field, known] of Object.entries(isExport ? EXPORT : COLUMNS)) {
    const at = names.findIndex((h) => (isExport ? h === known : known.includes(h)));
    if (at >= 0) map[field] = at;
  }
  const used = new Set(Object.values(map));
  return {
    format: isExport ? 'export' : 'template',
    map,
    missing: NEEDED.filter((f) => map[f] === undefined),
    unused: isExport ? [] : cells.map((h, i) => [String(h ?? '').trim(), i]).filter(([h, i]) => h && !used.has(i)).map(([h]) => h.slice(0, 60)),
  };
}
// How well a first line fits, to settle which separator a file uses.
export const headScore = (cells) => Object.keys(readHead(cells).map).length;

// ---------- networks ----------

const NETWORKS = {
  instagram: ['instagram', 'ig', 'insta'], facebook: ['facebook', 'fb'], linkedin: ['linkedin', 'linked in', 'li'], x: ['x', 'twitter', 'x (twitter)', 'x/twitter'],
  youtube: ['youtube', 'yt', 'you tube'], telegram: ['telegram'], discord: ['discord'], reddit: ['reddit'], pinterest: ['pinterest'], tiktok: ['tiktok', 'tik tok'],
  mastodon: ['mastodon'], wordpress: ['wordpress', 'wp'], ghost: ['ghost'], nostr: ['nostr'], gbp: ['gbp', 'google', 'google business', 'google business profile'], bluesky: ['bluesky', 'bsky'],
};
const ALIAS = new Map(Object.entries(NETWORKS).flatMap(([id, names]) => names.map((n) => [n, id])));
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// "Instagramm" -> instagram. Only a near miss of a longer name is a suggestion.
export function suggestNetwork(raw, known) {
  const s = norm(raw).slice(0, 40);
  if (s.length < 4) return null;
  const best = [...ALIAS].filter(([n, id]) => n.length >= 5 && known.includes(id)).map(([n, id]) => [distance(s, n), id]).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= Math.min(3, Math.floor(s.length / 3)) ? best[1] : null;
}
function readNetworks(cell, known, choices) {
  const ids = []; const bad = [];
  const one = (raw) => {
    const id = ALIAS.get(norm(raw)) || choices[raw.trim()] || choices[norm(raw)];
    if (!id || !known.includes(id)) return false;
    if (!ids.includes(id)) ids.push(id);
    return true;
  };
  const whole = String(cell).trim();
  if (whole.length > NETWORKS_MAX) return { ids, bad: [{ value: whole.slice(0, 60), suggestion: null }] };
  if (whole && ALIAS.has(norm(whole)) && one(whole)) return { ids, bad };
  for (const raw of whole.split(/[,;/+&|\n]/).map((x) => x.trim()).filter(Boolean)) if (!one(raw)) bad.push({ value: raw.slice(0, 60), suggestion: suggestNetwork(raw, known) });
  return { ids, bad };
}

// ---------- dates ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_DE = { mär: 2, maer: 2, mai: 4, okt: 9, dez: 11 };
const monthOf = (w) => { const s = w.toLowerCase(); for (const [k, v] of Object.entries(MONTH_DE)) if (s.startsWith(k)) return v + 1; const i = MONTHS.indexOf(s.slice(0, 3)); return i < 0 ? null : i + 1; };
const WEEKDAY = /^(?:mo|di|mi|do|fr|sa|so|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\.?,?\s+/i;
const real = (y, m, d) => { const x = new Date(Date.UTC(y, m - 1, d)); return y >= 1970 && y <= 9999 && x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d; };
const year = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));

function readTime(raw) {
  const s = String(raw).trim().replace(/\s*(?:uhr|h)$/i, '');
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?(?:[:.](\d{2})(?:[.,]\d+)?)?\s*([ap])?\.?(?:m\.?)?$/i.exec(s);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (m[4]) { if (hh < 1 || hh > 12) return null; hh = (hh % 12) + (/p/i.test(m[4]) ? 12 : 0); }
  return hh <= 23 && mm <= 59 ? { hh, mm } : null;
}

// One date cell and one time cell as people write them.
//   { kind: 'none' }                         nothing there
//   { kind: 'at', ms }                       an instant with its own offset
//   { kind: 'day', y, m, d }                 a day without a time
//   { kind: 'clock', y, m, d, hh, mm }       a wall-clock time, to be read in the campaign's zone
//   { kind: 'order', day: {...}, month: {...} }  readable two ways: day first, and month first
//   { kind: 'bad', raw }                     not a date, or one that does not exist
// `order` ('day' | 'month') answers the two-way question.
export function readWhen(dateCell, timeCell, order = null) {
  let s = String(dateCell ?? '').normalize('NFC').trim();
  let t = String(timeCell ?? '').trim();
  const raw = [s, t].filter(Boolean).join(' ').slice(0, 80);
  if (!s && !t) return { kind: 'none' };
  const bad = { kind: 'bad', raw };
  if (s.length > CELL_MAX || t.length > CELL_MAX) return bad;
  const iso = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (iso) {
    if (iso[3] && !t) {
      const [y, m, d] = iso[1].split('-').map(Number);
      const ms = Date.parse(s);
      return real(y, m, d) && Number.isFinite(ms) ? { kind: 'at', ms } : bad;
    }
    [s, t] = [iso[1], t || iso[2]];
  }
  s = s.replace(WEEKDAY, '');
  const tail = /^(.*\d.*?)(?:\s*,\s*|\s+(?:um\s+|at\s+)?)(\d{1,2}(?:[:.]\d{2}){1,2}(?:\s*[ap]\.?m\.?)?|\d{1,2}\s*(?:[ap]\.?m\.?|uhr))(?:\s*uhr)?$/i.exec(s);
  if (tail && !/^\d{1,2}[.]\d{1,2}[.]?$/.test(tail[1])) { s = tail[1].trim(); t = t || tail[2]; }
  let ways;
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) ways = [[Number(m[1]), Number(m[2]), Number(m[3])]];
  else if ((m = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4}|\d{2})$/.exec(s))) ways = [[year(m[3]), Number(m[2]), Number(m[1])]];
  else if ((m = /^(\d{1,2})([-/])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s))) {
    const [a, b, y] = [Number(m[1]), Number(m[3]), year(m[4])];
    const byDay = real(y, b, a) ? [y, b, a] : null;
    const byMonth = real(y, a, b) ? [y, a, b] : null;
    // A named order holds only where it gives a real date; 25/04 reads one way whatever was said.
    ways = a === b ? [byDay] : byDay && byMonth ? (order === 'day' ? [byDay] : order === 'month' ? [byMonth] : [byDay, byMonth]) : [byDay || byMonth];
  } else if ((m = /^(\d{1,2})\.?\s*([a-zäöü]{3,10})\.?,?\s*(\d{4}|\d{2})$/i.exec(s))) ways = [[year(m[3]), monthOf(m[2]), Number(m[1])]];
  else if ((m = /^([a-z]{3,10})\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(s))) ways = [[Number(m[3]), monthOf(m[1]), Number(m[2])]];
  else return bad;
  if (ways.some((w) => !w || !w[1] || !real(...w))) return bad;
  const time = t ? readTime(t) : null;
  if (t && !time) return bad;
  const as = ([y, mo, d]) => ({ y, m: mo, d, ...(time || {}) });
  if (ways.length === 2) return { kind: 'order', raw, day: as(ways[0]), month: as(ways[1]) };
  return { kind: time ? 'clock' : 'day', ...as(ways[0]) };
}

// One date above 12 in a column written with slashes settles the whole column, if no other one says
// the opposite. Otherwise nobody knows, and the row asks.
export function settledOrder(cells) {
  let day = false; let month = false;
  for (const c of cells) {
    const m = /^(\d{1,2})[-/](\d{1,2})[-/]\d{2,4}\b/.exec(String(c ?? '').trim().slice(0, CELL_MAX).replace(WEEKDAY, ''));
    if (!m) continue;
    if (Number(m[1]) > 12) day = true;
    if (Number(m[2]) > 12) month = true;
  }
  return day === month ? null : day ? 'day' : 'month';
}

// ---------- rows ----------

// The mark in front of a cell that a spreadsheet would run (lib/export.mjs csvCell) goes again.
const GUARD = /^'(?=[\s\u0000-\u001f\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20|]|[\t\r\n])/;
const EXCEL_ERROR = /^#(?:NAME|VALUE|REF|DIV\/0|NUM|NULL|N\/A|NV|WERT|BEZUG|ZAHL|SPILL|CALC|FIELD|GETTING_DATA|ÜBERLAUF|FELD|KALK)[?!]?$/i;
export const isExcelError = (s) => EXCEL_ERROR.test(String(s ?? '').trim());
// "?" or "??" standing alone in a file that could not hold an emoji.
const LOST = /(?:^|\s)\?{1,2}(?=\s|$)/;
const fingerprint = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
// Signs nobody can see or type (NUL and its like) fall away.
const clean = (s) => String(s ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(GUARD, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

// Fixes the owner made on a row, by row number: { date, time, networks, text, own, picture, firstComment }.
// What a fix holds replaces the cell, also when it is empty.
export function readRows({ rows, head, encoding = null, order = null, networks = {}, fixes = {}, known }) {
  const { map, format } = head;
  const cell = (r, f) => (map[f] === undefined ? '' : r.cells[map[f]] ?? '');
  const settled = settledOrder(rows.map((r) => cell(r, 'date')));
  const way = order === 'day' || order === 'month' ? order : settled;
  const choices = Object.fromEntries(Object.entries(networks || {}).flatMap(([k, v]) => [[k.trim(), v], [norm(k), v]]));
  const byPost = new Map();
  const out = [];
  let twoWays = false;
  for (const r of rows) {
    const fix = Object.hasOwn(fixes, r.n) && fixes[r.n] && typeof fixes[r.n] === 'object' ? fixes[r.n] : {};
    const has = (k) => fix[k] !== undefined && fix[k] !== null;
    const text = clean(cell(r, 'text'));
    const net = readNetworks(cell(r, 'network'), known, choices);
    const id = format === 'export' ? clean(cell(r, 'id')) : '';
    const campaign = format === 'export' ? clean(cell(r, 'campaign')) : '';
    const group = id ? `${campaign}\u0000${id}` : '';
    if (group && byPost.has(group)) {
      // One line per network: they become one post again.
      const post = byPost.get(group);
      post.lines.push(r.n);
      if (!post.fixed.networks) { for (const lane of net.ids) if (!post.networks.includes(lane)) post.networks.push(lane); post.badNetworks.push(...net.bad); }
      for (const lane of net.ids) post.byLane[lane] = text;
      if (cell(r, 'status') === 'posted') post.published = true;
      continue;
    }
    const date = has('date') ? fix.date : cell(r, 'date');
    const time = has('time') ? fix.time : has('date') ? '' : cell(r, 'time');
    // "next" is the asked-for next free slot: a row without a time, whatever the setting says of those.
    const asked = has('date') && fix.date === 'next';
    const when = asked ? { kind: 'none', asked } : readWhen(date, time, has('date') ? null : way);
    if (when.kind === 'order') twoWays = true;
    const row = {
      n: r.n,
      lines: [r.n],
      id: id || null,
      campaign: campaign || null,
      key: fingerprint(norm(cell(r, 'date')), norm(cell(r, 'time')), format === 'export' ? [campaign, id] : norm(cell(r, 'network')), text),
      networks: has('networks') ? [...new Set(fix.networks.filter((x) => known.includes(x)))] : net.ids,
      badNetworks: has('networks') ? [] : net.bad,
      text: has('text') ? clean(fix.text) : text,
      byLane: Object.fromEntries(net.ids.map((lane) => [lane, text])),
      own: {},
      ownFix: has('own') ? fix.own : null,
      firstComment: has('firstComment') ? clean(fix.firstComment) : clean(cell(r, 'firstComment')),
      pictures: String(has('picture') ? fix.picture : cell(r, 'picture')).split(/[;\n]/).map((x) => clean(x)).filter(Boolean),
      when,
      whenRaw: asked ? '' : when.raw || [String(date ?? '').trim(), String(time ?? '').trim()].filter(Boolean).join(' ').slice(0, 80),
      zone: format === 'export' ? clean(cell(r, 'zone')) || null : null,
      title: clean(cell(r, 'title')),
      link: clean(cell(r, 'link')),
      altText: clean(cell(r, 'altText')),
      type: clean(cell(r, 'type')) || null,
      published: format === 'export' && cell(r, 'status') === 'posted',
      lostEmoji: (encoding === 'windows-1252' || encoding === 'macintosh') && !has('text') && LOST.test(text),
      fixed: { networks: has('networks'), text: has('text'), when: has('date') || has('time') },
    };
    if (group) byPost.set(group, row);
    out.push(row);
  }
  for (const row of byPost.values()) splitTexts(row);
  for (const row of out) for (const [lane, text] of Object.entries(row.ownFix || {})) {
    if (!known.includes(lane) || !Object.hasOwn(OWN_FIELDS, lane)) continue;
    if (text === null || !clean(text) || clean(text) === row.text) delete row.own[lane]; else row.own[lane] = clean(text);
  }
  return { rows: out, order: way, asks: twoWays, settledBy: !order && settled ? settled : null };
}

// A post from "Your data" has one text per network. The one most of them share is the post's text,
// the others are texts of their own. A network that cannot have its own text decides.
function splitTexts(row) {
  if (row.fixed.text) return;
  const lanes = Object.entries(row.byLane);
  const without = lanes.find(([lane]) => !OWN_FIELDS[lane]);
  const count = (t) => lanes.filter(([, x]) => x === t).length;
  row.text = without ? without[1] : [...lanes].sort((a, b) => count(b[1]) - count(a[1]))[0]?.[1] ?? row.text;
  for (const [lane, text] of lanes) if (text && text !== row.text && OWN_FIELDS[lane]) row.own[lane] = text;
}
