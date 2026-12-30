// text-change.mjs - one change of words or links, worked out for one post. Pure, no I/O, no clock.
// lib/bulk-edit.mjs decides which posts may take it and writes them (docs/ux/s3-bulk-frame.md, C).
//
//   { replace: { find, with, inside? } }   whole words, capital or small; `inside` also parts of words
//   { link: { from, to } }                 one link, recognised with and without its tracking
//   { append: text }                       the same words at the end of every text, once
import { LANE_CAPTION_OVERRIDES } from './capabilities.mjs';
import { POST_PROSE_FIELDS } from './humanize.mjs';
import { UTM_URL_FIELDS, bare, eachLink, tagUrl } from './utm.mjs';

export const FIND_MAX = 300;
export const WORDS_MAX = 3000;

// ---------- the places of a post ----------

// Every text and every link a post can hold, by a name that also stands for it in an answer:
// 'caption', 'xCaption', 'poll.options.0', 'gbp.ctaUrl', 'tgCta.buttons.1.url'.
const NESTED = [
  ['poll', 'options', '*', 'text'], ['gbp', 'eventTitle', null, 'text'], ['gbp', 'terms', null, 'text'], ['gbp', 'ctaUrl', null, 'url'], ['gbp', 'redeemUrl', null, 'url'],
  ['dcEmbed', 'title', null, 'text'], ['dcEmbed', 'description', null, 'text'], ['dcEmbed', 'url', null, 'url'],
  ['dcEvent', 'name', null, 'text'], ['dcEvent', 'location', null, 'text'], ['liDocument', 'title', null, 'text'],
  ['tgCta', 'buttons', 'label', 'text'], ['tgCta', 'buttons', 'url', 'url'],
];
export function placesOf(post) {
  const out = [];
  const add = (key, kind, value) => { if (typeof value === 'string' && value.trim()) out.push({ key, kind, value }); };
  for (const f of POST_PROSE_FIELDS) add(f, 'text', post[f]);
  for (const f of [...UTM_URL_FIELDS, 'canonicalUrl']) add(f, 'url', post[f]);
  if (Array.isArray(post.tags)) post.tags.forEach((x, i) => add(`tags.${i}`, 'text', x)); else add('tags', 'text', post.tags);
  for (const [field, name, each, kind] of NESTED) {
    const v = post[field]?.[name];
    if (!each) add(`${field}.${name}`, kind, v);
    else if (Array.isArray(v)) v.forEach((x, i) => add(`${field}.${name}.${i}${each === '*' ? '' : `.${each}`}`, kind, each === '*' ? x : x?.[each]));
  }
  return out;
}

// The top-level fields of a post with the new values in them: what an edit of this post would send.
export function fieldsWith(post, values) {
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    const [field, ...rest] = key.split('.');
    if (!rest.length) { out[field] = value; continue; }
    if (!(field in out)) out[field] = structuredClone(post[field]);
    let at = out[field];
    for (const k of rest.slice(0, -1)) at = at[k];
    at[rest.at(-1)] = value;
  }
  return out;
}

// ---------- words ----------

const WORD = /[\p{L}\p{N}_]/u;
const HOSTS = /(?:[a-z0-9][a-z0-9-]{0,62}\.){1,8}[a-z][a-z0-9]{1,14}(?::\d+)?(?:\/[^\s<>"']*)?/giu;
// Links, mail addresses, domains and file names, names behind an @, tags and link targets: a change
// of words never reaches in there.
const LOCKED = [/https?:\/\/[^\s<>"`\\]+/gi, /[^\s@<>()]{1,64}@[^\s@<>()]{1,250}\.[a-z]{2,}/gi, HOSTS, /@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu, /<\/?[a-z][^<>]{0,2000}>/gi, /\]\([^()\n]{0,2000}\)/g];

// "today.Winter" is a full stop without a space behind it, no address.
const newSentence = (host) => !host.includes('/') && /\.\p{Lu}\p{Ll}[^.]*$/u.test(host);

function lockedRanges(s) {
  const all = LOCKED.flatMap((re) => [...s.matchAll(re)].filter((m) => re !== HOSTS || !newSentence(m[0])).map((m) => [m.index, m.index + m[0].length])).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of all) { const last = out.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r); }
  return out;
}

const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const findRe = (find) => new RegExp(find.split(/\s+/).map((w) => escape(w).replace(/['’]/g, "['’]")).join('\\s+'), 'giu');
const capital = (c) => c !== undefined && c !== c.toLowerCase() && c === c.toUpperCase();
// "sale" in the middle becomes what he typed, "Sale" at the start keeps its capital, "SALE" stays loud.
function inCaseOf(found, find, to) {
  const [a, b] = [[...found], [...find]];
  if (!capital(a[0]) || capital(b[0]) || !to) return to;
  const letters = a.filter((c) => /\p{L}/u.test(c));
  if (letters.length > 1 && letters.every(capital)) return to.toUpperCase();
  const [first, ...rest] = [...to];
  return first.toUpperCase() + rest.join('');
}

// { text, hits, inside, locked }: `inside` counts the parts of longer words that were left alone,
// `locked` the places inside links, names and files.
export function replaceWords(text, { find, with: to, inside = false }) {
  const s = text.normalize('NFC');
  const want = find.trim().normalize('NFC');
  const put = to.normalize('NFC');
  const locks = lockedRanges(s);
  const [headWord, tailWord] = [WORD.test([...want][0]), WORD.test([...want].at(-1))];
  let hits = 0; let within = 0; let locked = 0; let out = ''; let last = 0; let l = 0;
  for (const m of s.matchAll(findRe(want))) {
    let [from, end] = [m.index, m.index + m[0].length];
    while (l < locks.length && locks[l][1] <= from) l += 1;
    if (l < locks.length && locks[l][0] < end) { locked += 1; continue; }
    const before = [...s.slice(Math.max(0, from - 2), from)].at(-1) || '';
    const after = [...s.slice(end, end + 2)][0] || '';
    if (((headWord && WORD.test(before)) || (tailWord && WORD.test(after))) && !inside) { within += 1; continue; }
    // A hashtag is one word: two words would tear it.
    if (before === '#' && /\s/.test(put)) { locked += 1; continue; }
    const word = inCaseOf(m[0], want, put);
    if (!word) { if (before === ' ') from -= 1; else if (after === ' ') end += 1; }
    out += s.slice(last, Math.max(last, from)) + word;
    last = end;
    hits += 1;
  }
  return { text: hits ? out + s.slice(last) : text, hits, inside: within, locked };
}

// ---------- links ----------

// The same link, written a little differently: tracking, capitals in the host, a slash at the end.
export function linkKey(url) {
  const raw = bare(String(url).trim());
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}${u.hash}`;
  } catch { return raw; }
}
const trackingOf = (url) => (url.split('#')[0].split('?')[1] || '').split('&').map((p) => p.replace(/^amp;/i, '')).filter((p) => /^utm_[a-z0-9_]+=/i.test(p)).join('&');

export function newLinkProblem(to) {
  let u;
  try { u = new URL(to); } catch { return true; }
  return !/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || /[\s<>"`\\]/.test(to) || Boolean(u.username || u.password) || to.length > 2000;
}

// The same address without https in front, as people write it in a text: it changes too and stays bare.
// Not in a mail address, not behind another sign of an address, and not in a link.
function replaceBare(text, key, to) {
  const want = noScheme(key);
  if (!want.includes('.') || !text.toLowerCase().includes(want.split('/')[0].toLowerCase())) return { text, hits: 0 };
  const links = [...text.matchAll(/https?:\/\/[^\s<>"`\\]+/gi)].map((m) => [m.index, m.index + m[0].length]);
  let hits = 0;
  const out = text.replace(HOSTS, (m, at) => {
    if (/[\p{L}\p{N}_@./:#-]/u.test(text[at - 1] || '') || links.some(([a, b]) => at >= a && at < b)) return m;
    const end = /[.,;:!?)\]'"*_]*$/.exec(m)[0];
    const host = m.slice(0, m.length - end.length);
    if (text[at + m.length] === '@' || noScheme(linkKey(`https://${host}`)) !== want) return m;
    hits += 1;
    return noScheme(to) + end;
  });
  return { text: hits ? out : text, hits };
}
const noScheme = (u) => u.replace(/^https?:\/\//i, '');
// How often the link stands in a text at all, also where it is left alone (a code sample).
function countLink(text, key) {
  const want = noScheme(key);
  const re = new RegExp(`${want.split('/').length > 1 ? '' : '(?<![\\w@.-])'}${escape(want)}(?![\\w#-]|/[\\w]|\\.[\\w]|\\?(?!utm_))`, 'gi');
  return (text.match(re) || []).length;
}

function replaceLink(place, key, to, tracking) {
  let hits = 0;
  const one = (u) => {
    if (linkKey(u) !== key) return u;
    hits += 1;
    return tracking === 'keep' && trackingOf(u) ? tagUrl(to, trackingOf(u)) : to;
  };
  if (place.kind === 'url') { const text = one(place.value.trim()); return { text: hits ? text : place.value, hits }; }
  const text = eachLink(place.value, one);
  // Bare ones are looked for in the old text, so that the new link is never read as one of them.
  const naked = replaceBare(place.value, key, to);
  if (naked.hits) { hits = 0; const both = eachLink(naked.text, one); return { text: both, hits: hits + naked.hits, locked: Math.max(0, countLink(place.value, key) - hits - naked.hits) }; }
  return { text: hits ? text : place.value, hits, locked: Math.max(0, countLink(place.value, key) - hits) };
}

// The links of a post, for the choice "which link": [{ key, url }], each once.
export function linksOf(post) {
  const got = new Map();
  const see = (u) => { const key = linkKey(u); if (/^https?:/i.test(key) && !got.has(key)) got.set(key, bare(u)); return u; };
  for (const p of placesOf(post)) if (p.kind === 'url') see(p.value.trim()); else eachLink(p.value, see);
  return [...got].map(([key, url]) => ({ key, url }));
}

// ---------- the same words at the end ----------

const flat = (t) => t.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
// The texts people read as the post: the shared one, the own ones of its networks, and the long ones.
function endPlaces(post) {
  const lanes = post.platforms || [];
  const own = lanes.map((l) => LANE_CAPTION_OVERRIDES[l]).filter(Boolean);
  const names = new Set(['caption', ...own, ...(lanes.includes('youtube') ? ['description'] : []), ...(lanes.some((l) => ['wordpress', 'ghost'].includes(l)) ? ['body'] : [])]);
  return placesOf(post).filter((p) => names.has(p.key));
}
function appendWords(text, words) {
  if (flat(text).includes(flat(words))) return { text, hits: 0, has: true };
  return { text: `${text.trimEnd()}\n\n${words.trim()}`, hits: 1, has: false };
}

// ---------- one change ----------

// The change as asked, or a sentence that says what is wrong with it.
export function readChange(edit) {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return { problem: 'edit must be an object' };
  const kinds = ['replace', 'link', 'append'].filter((k) => edit[k] !== undefined && edit[k] !== null);
  if (kinds.length !== 1) return { problem: 'edit needs exactly one of replace { find, with }, link { from, to } or append' };
  const kind = kinds[0];
  const v = edit[kind];
  if (kind === 'append') {
    if (typeof v !== 'string' || !v.trim() || v.length > WORDS_MAX) return { problem: `append must be a text of 1 to ${WORDS_MAX} characters` };
    return { kind, words: v };
  }
  if (typeof v !== 'object' || Array.isArray(v)) return { problem: `${kind} must be an object` };
  if (kind === 'replace') {
    if (typeof v.find !== 'string' || !v.find.trim() || v.find.length > FIND_MAX) return { problem: `replace.find must be a text of 1 to ${FIND_MAX} characters` };
    if (typeof v.with !== 'string' || v.with.length > WORDS_MAX) return { problem: `replace.with must be a text of at most ${WORDS_MAX} characters` };
    if (/https?:\/\//i.test(v.find)) return { problem: 'replace.find holds a link: use link { from, to }, words never reach into links' };
    if (v.inside !== undefined && typeof v.inside !== 'boolean') return { problem: 'replace.inside must be true or false' };
    return { kind, find: v.find, with: v.with, inside: v.inside === true };
  }
  if (typeof v.from !== 'string' || !/^https?:\/\//i.test(v.from.trim())) return { problem: 'link.from must be the link that is in the posts now' };
  if (typeof v.to !== 'string' || newLinkProblem(v.to.trim())) return { problem: 'link.to must be a full link that starts with https:// or http://', field: 'to' };
  return { kind, key: linkKey(v.from), to: v.to.trim() };
}

// { values: { place: new text }, hits, inside, locked, has }. `tracking` is 'keep' or 'drop'.
export function changePost(post, change, { tracking = 'keep' } = {}) {
  const out = { values: {}, hits: 0, inside: 0, locked: 0, has: false };
  const places = change.kind === 'append' ? endPlaces(post) : placesOf(post);
  for (const p of places) {
    if (change.kind === 'replace' && p.kind === 'url') continue;
    const r = change.kind === 'replace' ? replaceWords(p.value, change)
      : change.kind === 'link' ? replaceLink(p, change.key, change.to, tracking) : appendWords(p.value, change.words);
    out.hits += r.hits;
    out.inside += r.inside || 0;
    out.locked += r.locked || 0;
    out.has = out.has || r.has === true;
    if (r.hits && r.text !== p.value) out.values[p.key] = r.text;
  }
  return out;
}
