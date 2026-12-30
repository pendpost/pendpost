// bluesky-post.mjs - what a post on Bluesky is made of, for the check before the approval and for the
// engine (scripts/bluesky-social.mjs) alike. PURE: no network, no disk.
import { effectiveLaneText } from './capabilities.mjs';
import { carouselItemKind } from './carousel.mjs';

export const BLUESKY_MAX_PICTURES = 4;
export const BLUESKY_PICTURE_BYTES = 2_000_000;
export const BLUESKY_TYPES = Object.freeze(['text', 'image', 'carousel']);

// at://did/app.bsky.feed.post/key is the address the network gives; people open the web one.
export function blueskyWebUrl(uri) {
  const m = /^at:\/\/(did:[^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(String(uri || ''));
  return m ? `https://bsky.app/profile/${m[1]}/post/${m[2]}` : null;
}

// Links in a post are plain text unless the app marks them (app.bsky.richtext.facet), counted in
// bytes of UTF-8. A closing bracket or a full stop after the address is not part of it.
export function linkFacets(text) {
  const out = [];
  for (const m of String(text).matchAll(/https?:\/\/[^\s<>"]+/g)) {
    let uri = m[0].replace(/[.,;:!?'’”»]+$/, '');
    while (/[)\]]$/.test(uri) && uri.split(uri.endsWith(')') ? '(' : '[').length < uri.split(uri.at(-1)).length) uri = uri.slice(0, -1).replace(/[.,;:!?'’”»]+$/, '');
    try { new URL(uri); } catch { continue; }
    const byteStart = Buffer.byteLength(text.slice(0, m.index));
    out.push({ index: { byteStart, byteEnd: byteStart + Buffer.byteLength(uri) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] });
  }
  return out;
}

const mark = (text, at, words, feature) => {
  const byteStart = Buffer.byteLength(text.slice(0, at));
  return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(words) }, features: [feature] };
};

// The names in a text: @somebody.bsky.social. Bluesky wants their fixed id with the mark, which
// only the network knows, so the engine asks for each.
export const mentionsIn = (text) => [...String(text).matchAll(/(?<=^|[\s([{"'«“‘])@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?![\w@-])/gi)].map((m) => ({ at: m.index, handle: m[1].toLowerCase(), words: m[0] }));

// Every mark of a post: links, names (`dids`: handle -> did) and hashtags.
export function postFacets(text, dids = {}) {
  const links = linkFacets(text);
  const names = mentionsIn(text).filter((m) => dids[m.handle]).map((m) => mark(text, m.at, m.words, { $type: 'app.bsky.richtext.facet#mention', did: dids[m.handle] }));
  const tags = [...text.matchAll(/(?<=^|[\s([{"'«“‘])#([\p{L}\p{M}\p{N}_]*[\p{L}_][\p{L}\p{M}\p{N}_-]*)/gu)].filter((m) => [...m[1]].length <= 64)
    .map((m) => mark(text, m.index, m[0], { $type: 'app.bsky.richtext.facet#tag', tag: m[1] }));
  return [...links, ...names, ...tags].sort((a, b) => a.index.byteStart - b.index.byteStart);
}

export const blueskyText = (post) => effectiveLaneText(post, 'bluesky');

// The files that go along, as { file, path } refs, and how many stay behind. Bluesky takes four
// pictures and does not mix them with videos.
export function blueskyPictures(post) {
  if (post?.type === 'image') return { pictures: [{ file: post.file ?? post.media?.file, path: post.path ?? post.media?.path }], more: 0, videos: 0 };
  if (post?.type !== 'carousel') return { pictures: [], more: 0, videos: 0 };
  const items = Array.isArray(post.mediaItems) ? post.mediaItems.filter((i) => i && (i.file || i.path)) : [];
  const pictures = items.filter((i) => carouselItemKind(i) === 'image');
  return { pictures: pictures.slice(0, BLUESKY_MAX_PICTURES), more: Math.max(0, pictures.length - BLUESKY_MAX_PICTURES), videos: items.length - pictures.length };
}

// The address that gets a card under the text: only without a picture, and not when it is taken out.
export function blueskyCardLink(post) {
  if (post?.type !== 'text' || post.bskyCard === false) return null;
  const link = String(post.link || '').trim();
  return linkFacets(blueskyText(post))[0]?.features[0].uri || (/^https?:\/\/\S+$/i.test(link) ? link : null);
}
