// What Bluesky makes of a text: how long it is there and which link gets the card. Twin of
// lib/caption.mjs blueskyLength and lib/bluesky-post.mjs (the app cannot load the engine's files);
// __tests__/bluesky-text.test.js compares them.
import { effectiveLaneText } from './format.js';

export const BLUESKY_MAX = 300;
export const BLUESKY_MAX_PICTURES = 4;

const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export const blueskyLength = (text) => {
  const s = String(text ?? '').trim();
  return graphemes ? [...graphemes.segment(s)].length : [...s].length;
};

export function firstLink(text) {
  for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s<>"]+/g)) {
    let uri = m[0].replace(/[.,;:!?'’”»]+$/, '');
    while (/[)\]]$/.test(uri) && uri.split(uri.endsWith(')') ? '(' : '[').length < uri.split(uri.at(-1)).length) uri = uri.slice(0, -1).replace(/[.,;:!?'’”»]+$/, '');
    try { new URL(uri); } catch { continue; }
    return uri;
  }
  return null;
}

// The link of a text, or the post's own link field. The card itself comes only without a picture.
export function blueskyLink(post) {
  const link = String(post?.link || '').trim();
  return firstLink(effectiveLaneText(post, 'bluesky')) || (/^https?:\/\/\S+$/i.test(link) ? link : null);
}
export const blueskyCardLink = (post) => (post?.type === 'text' && post.bskyCard !== false ? blueskyLink(post) : null);
