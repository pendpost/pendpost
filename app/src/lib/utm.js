// utm.js - puts the project's link tracking (posting.utm, e.g. "utm_source=pendpost&utm_medium=social")
// on the links of a post WHILE it is written. The tracked link is part of the text from then on:
// it shows in the preview, counts as characters, and is what the owner approves. Nothing adds or
// changes it later. Pure, no imports. lib/utm.mjs is the same file for the engine and
// test/utm.test.mjs keeps the two identical.

// Networks whose pages the owner's web analytics never see, so a tag there only makes the
// link longer. Subdomains count (m.youtube.com, old.reddit.com).
const NETWORK_HOSTS = [
  'x.com', 'twitter.com', 'instagram.com', 'facebook.com', 'fb.com', 'fb.watch', 'linkedin.com', 'lnkd.in',
  'youtube.com', 'youtu.be', 'tiktok.com', 'reddit.com', 'redd.it', 'pinterest.com', 'pin.it', 't.me',
  'telegram.me', 'discord.com', 'discord.gg', 'bsky.app', 'threads.net', 'threads.com', 'njump.me', 'g.page',
];
const MEDIA_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg|mp4|mov|webm|mp3|m4a|wav)$/i;
const LINK_RE = /https?:\/\/[^\s<>"`\\]+/gi;

// The setting as a query string: only utm_ parameters with a value. '' = tracking is off.
export function utmQuery(setting) {
  const out = [];
  for (const part of String(setting || '').trim().replace(/^[?&]+/, '').split('&')) {
    const m = /^\s*(utm_[a-z0-9_]+)=(.+?)\s*$/i.exec(part);
    if (!m) continue;
    let value = m[2];
    try { value = decodeURIComponent(value.replace(/\+/g, ' ')); } catch { /* keep it as typed */ }
    // Marks a text could read as the end of the link are encoded too.
    try { out.push(`${m[1].toLowerCase()}=${encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/_$/, '%5F')}`); } catch { /* half a character: not a value */ }
  }
  return out.join('&');
}

// One link with the tracking on it. The link itself is never rewritten, only added to, and a
// link that already carries a utm parameter stays exactly as it is.
export function tagUrl(url, setting) {
  const query = utmQuery(setting);
  const raw = String(url || '');
  if (!query || !/^https?:\/\//i.test(raw)) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch { return raw; }
  if (!parsed.hostname.includes('.') || MEDIA_FILE.test(parsed.pathname)) return raw;
  if (/[?&#](?:amp;)?utm_[a-z0-9_]+=/i.test(raw)) return raw;
  // A signed link stops working when its query changes.
  if (/[?&](?:x-amz-signature|x-goog-signature|signature|sig|hmac|token)=/i.test(raw)) return raw;
  const host = parsed.hostname.toLowerCase();
  if (NETWORK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return raw;
  const hash = raw.indexOf('#');
  const head = hash < 0 ? raw : raw.slice(0, hash);
  const tail = hash < 0 ? '' : raw.slice(hash);
  const join = !head.includes('?') ? '?' : /[?&]$/.test(head) ? '' : '&';
  return `${head}${join}${query}${tail}`;
}

// Other scripts write right up to a link without a space, so a letter of theirs may or may not
// belong to it.
const JOINED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const WORD = /[\p{L}\p{N}]/u;
const ENTITY = /^&(?:gt|lt|quot|apos|nbsp|#\d+|#x[\da-f]+);/i;
const END_MARKS = '.,;:!?*_~|}\'';

// Where a link inside a text ends, and whether that is certain. A closing bracket belongs to it
// only when it was opened in it, quotes and sentence or markdown marks at the end never do. When
// the text goes on in a way that could still be the link, it is not certain, and the link is left
// alone: a missing tag costs nothing, a tag in the middle breaks the link.
function linkEnd(url, before) {
  let depth = 0;
  let end = url.length;
  let certain = true;
  for (let i = 0; i < url.length; i += 1) {
    const c = String.fromCodePoint(url.codePointAt(i));
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth < 0) { end = i; certain = !WORD.test(url[i + 1] || ''); break; }
    } else if (c === '[' || c === ']') { end = i; certain = c === ']'; break; }
    else if (c === "'") {
      if (WORD.test(url[i + 1] || '')) { end = i; certain = false; break; }
    } else if (c === '&') {
      if (ENTITY.test(url.slice(i, i + 12))) { end = i; break; }
    } else if (c > '\u007f') {
      if (JOINED_SCRIPT.test(c)) { end = i; certain = false; break; }
      if (!/[\p{L}\p{N}\p{M}]/u.test(c)) { end = i; break; }
    }
  }
  const cut = end;
  while (end > 0 && END_MARKS.includes(url[end - 1])) end -= 1;
  // "_" can end a link, or close emphasis that opened right before it.
  if (certain && url.slice(end, cut).includes('_') && before !== '_') certain = false;
  return { end, certain };
}

// Is the link at `at` loaded or named rather than clicked? A markdown picture ![...](link), an
// HTML src, an XML namespace, a JSON-LD context. Only a bounded piece before the link is read.
function isLoaded(s, at) {
  const near = s.slice(Math.max(0, at - 300), at);
  if (/(?:\bsrc|\bxmlns(?::\w+)?|"@context")\s{0,3}[=:]\s{0,3}["']?$/i.test(near)) return true;
  let i = near.endsWith('](<') ? near.length - 3 : near.endsWith('](') ? near.length - 2 : -1;
  if (i < 0) return false;
  for (let depth = 0; i >= 0; i -= 1) {
    if (near[i] === ']') depth += 1;
    else if (near[i] === '[') { depth -= 1; if (depth === 0) return near[i - 1] === '!'; }
  }
  return false;
}

// A code sample is shown, not clicked.
function codeRanges(s) {
  const out = [];
  if (s.includes('`')) for (const m of s.matchAll(/```[^]*?(?:```|$)|`[^`\n]*`/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

// Every link of a text goes through `change`, the text around it stays. A link whose end is not
// certain is left alone.
export function eachLink(text, change) {
  const s = String(text || '');
  const code = codeRanges(s);
  let out = '';
  let last = 0;
  let c = 0;
  for (const m of s.matchAll(LINK_RE)) {
    while (c < code.length && code[c][1] <= m.index) c += 1;
    if (c < code.length && code[c][0] <= m.index) continue;
    const { end, certain } = linkEnd(m[0], s[m.index - 1]);
    // A backslash goes on with the link in markdown (a\_b).
    if (!certain || s[m.index + m[0].length] === '\\' || isLoaded(s, m.index)) continue;
    const url = m[0].slice(0, end);
    out += s.slice(last, m.index) + change(url);
    last = m.index + end;
  }
  return out + s.slice(last);
}

// The link without its tracking, to recognise it again after the setting changed.
export function bare(url) {
  const hash = url.indexOf('#');
  const head = hash < 0 ? url : url.slice(0, hash);
  const q = head.indexOf('?');
  if (q < 0) return url;
  const rest = head.slice(q + 1).split('&').filter((p) => !/^(?:amp;)?utm_[a-z0-9_]+=/i.test(p)).join('&');
  return `${head.slice(0, q)}${rest ? `?${rest}` : ''}${hash < 0 ? '' : url.slice(hash)}`;
}

const tagKnown = (known, setting, keepRemoved) => (u) => (known.has(u) || (keepRemoved && known.has(`bare ${bare(u)}`)) ? u : tagUrl(u, setting));
const remember = (known, u) => { known.add(u); known.add(`bare ${bare(u)}`); return u; };

// Every link of a text. `before` is the same field as it was saved: a link that stood there
// without tracking stays without it, and so does one the owner took the tracking off
// (keepRemoved; an agent that retypes the bare link did not decide that).
export function tagLinks(text, setting, { before = '', keepRemoved = false } = {}) {
  if (typeof text !== 'string' || !utmQuery(setting)) return text;
  const known = new Set();
  eachLink(before, (u) => remember(known, u));
  return eachLink(text, tagKnown(known, setting, keepRemoved));
}

// A field that holds one link and nothing else: the whole value is the link.
function tagField(value, setting, { before = [], keepRemoved = false } = {}) {
  const known = new Set();
  for (const u of before) if (typeof u === 'string' && u) remember(known, u.trim());
  const url = value.trim();
  return /\s/.test(url) ? value : tagKnown(known, setting, keepRemoved)(url);
}

export const UTM_TEXT_FIELDS = [
  'caption', 'firstComment', 'description', 'liDescription', 'body', 'excerpt', 'xCaption', 'mastodonCaption',
  'nostrCaption', 'tgCaption', 'dcCaption', 'ttCaption', 'igCaption', 'fbCaption', 'liCaption', 'bskyCaption', 'redditText', 'pinDescription',
];
export const UTM_URL_FIELDS = ['link', 'redditUrl'];

// The fields being written, with tracking on their links. Only fields that are present are
// looked at, so an edit of the time touches no link. Never the canonical URL (it names the
// original page) and never a Radar reply (an answer in somebody else's thread).
export function tagPostLinks(fields, setting, { before = {}, keepRemoved = false } = {}) {
  if (!utmQuery(setting) || fields.radarReplyTo || (before.radarReplyTo && fields.radarReplyTo === undefined)) return fields;
  const out = { ...fields };
  const one = (now, was) => (typeof now === 'string' ? tagLinks(now, setting, { before: was || '', keepRemoved }) : now);
  const link = (now, ...was) => (typeof now === 'string' ? tagField(now, setting, { before: was, keepRemoved }) : now);
  for (const k of UTM_TEXT_FIELDS) if (typeof out[k] === 'string') out[k] = one(out[k], before[k]);
  for (const k of UTM_URL_FIELDS) if (typeof out[k] === 'string') out[k] = link(out[k], before[k]);
  if (out.gbp && typeof out.gbp === 'object') {
    out.gbp = { ...out.gbp };
    for (const k of ['ctaUrl', 'redeemUrl']) if (typeof out.gbp[k] === 'string') out.gbp[k] = link(out.gbp[k], before.gbp?.[k]);
  }
  if (Array.isArray(out.tgCta?.buttons)) {
    const was = (before.tgCta?.buttons || []).map((b) => b?.url);
    out.tgCta = { ...out.tgCta, buttons: out.tgCta.buttons.map((b) => (typeof b?.url === 'string' ? { ...b, url: link(b.url, ...was) } : b)) };
  }
  if (out.dcEmbed && typeof out.dcEmbed === 'object') {
    out.dcEmbed = { ...out.dcEmbed };
    if (typeof out.dcEmbed.url === 'string') out.dcEmbed.url = link(out.dcEmbed.url, before.dcEmbed?.url);
    if (typeof out.dcEmbed.description === 'string') out.dcEmbed.description = one(out.dcEmbed.description, before.dcEmbed?.description);
  }
  return out;
}
