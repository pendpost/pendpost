// link-card.mjs - title, text and picture of a web page, for the card under a link on Bluesky.
// Bluesky does not look at the page itself, the app that posts has to bring them. The address is the
// owner's, the page is from outside: no private address at any hop, a size cap, a time cap, nothing
// in the page is run, and its words are plain text (guards of lib/radar-feed.mjs).
import { fetchFeed } from './radar-feed.mjs';
import { fetchPicture } from './web-picture.mjs';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', eacute: 'é', egrave: 'è', agrave: 'à', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', szlig: 'ss' };
const char = (n) => { try { return n > 31 ? String.fromCodePoint(n) : ' '; } catch { return ''; } };
const words = (s, max) => {
  const plain = String(s || '').replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,8}));/gi, (all, d, x, name) => (d ? char(Number(d)) : x ? char(parseInt(x, 16)) : NAMED[name] ?? all)).replace(/\s+/g, ' ').trim();
  const chars = [...plain];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : plain;
};

// The tag that begins here, up to the > that is not inside quotes.
function tagFrom(s, from) {
  let quote = null;
  const end = Math.min(s.length, from + 6000);
  for (let i = from; i < end; i += 1) {
    if (quote) { if (s[i] === quote) quote = null; } else if (s[i] === '"' || s[i] === "'") quote = s[i];
    else if (s[i] === '>') return s.slice(from, i);
  }
  return '';
}

// Every step here reads the page once: its author must not be able to keep pendpost busy.
function titleOf(head) {
  const at = head.search(/<title\b/i);
  const from = at < 0 ? -1 : head.indexOf('>', at) + 1;
  return from > 0 ? head.slice(from, from + 2000).split('<')[0] : '';
}

// { title, description, image } out of the head of a page. Only the first of each counts.
export function cardOf(html, base) {
  const head = String(html || '').slice(0, 400_000);
  const meta = {};
  for (const { index } of [...head.matchAll(/<meta\b/gi)].slice(0, 300)) {
    const tag = tagFrom(head, index);
    const at = Object.fromEntries([...tag.matchAll(/(?<![a-z:-])([a-z:-]{1,60})\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));
    const key = String(at.property || at.name || '').toLowerCase();
    if (key && at.content && !(key in meta)) meta[key] = at.content;
  }
  const title = words(meta['og:title'] || meta['twitter:title'] || titleOf(head), 300);
  let image = null;
  try { image = new URL(words(meta['og:image:secure_url'] || meta['og:image'] || meta['twitter:image'], 4000), base).toString(); } catch { /* none */ }
  return { title, description: words(meta['og:description'] || meta['twitter:description'] || meta.description, 300), image: /^https:/.test(image || '') && image !== base ? image : null };
}

export const cardHost = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Never fails: a page that does not answer still has an address, and its name is the title then.
export async function readLinkCard(url, { seam = {}, timeoutMs = 10_000 } = {}) {
  const bare = { url, host: cardHost(url), title: cardHost(url), description: '', image: null, read: false };
  const page = await fetchFeed(url, { ...seam, timeoutMs, maxBytes: 5 * 1024 * 1024, userAgent: 'pendpost (+https://pendpost.com)' });
  if (!page.ok || page.body.includes('\ufffd')) return bare;
  const card = cardOf(page.body, page.finalUrl);
  return { ...bare, title: card.title || bare.title, description: card.description, image: card.image, read: Boolean(card.title) };
}

export const readCardPicture = (image, { seam = {} } = {}) => fetchPicture(image, { ...seam, timeoutMs: 10_000 });
