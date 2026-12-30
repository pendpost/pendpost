// The words of an answer: how long it is the way its network counts, which [words] still have to be
// filled in, and how a saved text goes into the field. Pure, no React. The limits come from the
// engine (lib/reply-rules.mjs ANSWER_LIMITS, sent as `limits` with the inbox).
import { xWeightedLength } from './x-text.js';
import { mastodonLength } from './mastodon-text.js';
import { laneLabel } from './failureCopy.js';

const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
export function answerLength(platform, text) {
  const s = String(text || '');
  if (platform === 'x') return xWeightedLength(s);
  if (platform === 'mastodon') return mastodonLength(s);
  if (platform === 'bluesky' && graphemes) return [...graphemes.segment(s)].length;
  return [...s].length;
}

// { length, max, over, near }: max null = no limit is known, so none is claimed. `near` from 80 %.
export function answerRoom(platform, text, limits = {}, xMax = null) {
  const max = platform === 'x' && Number(xMax) > 0 ? Number(xMax) : Number(limits?.[platform]) || null;
  const length = answerLength(platform, text);
  return { length, max, over: max ? Math.max(0, length - max) : 0, near: Boolean(max) && length <= max && length > max * 0.8 };
}

// A word in [brackets] is a place to fill in, also over a line break and in the wide brackets of a
// Japanese or Chinese keyboard. Only Reddit reads "[our guide](https://...)" as a link.
const GAP = /\[[^\][]{1,300}\]|\uFF3B[^\uFF3B\uFF3D]{1,300}\uFF3D/g;
export const gapsIn = (text, platform = null) => {
  const s = String(text || '');
  const open = [...s.matchAll(GAP)].filter((m) => !(platform === 'reddit' && /^\(https?:\/\//i.test(s.slice(m.index + m[0].length))));
  return [...new Set(open.map((m) => m[0]))];
};

// What [name] becomes: the shown name and nothing more. One line, no brackets of its own (they
// would read as another place to fill in), 80 characters at most. null = the network hides who
// wrote, or shows only a key, so the place stays open.
// On X `author` can be a display name, so only a real handle (authorHandle) gets the @.
// Nostr names people by a key of 64 characters. That is nobody's name, so it is never shown as one.
const BARE_KEY = /^(npub1[0-9a-z]{20,}|[0-9a-f]{40,})$/i;
const HANDLES = new Set(['instagram', 'mastodon', 'bluesky', 'tiktok']);
export function nameFor({ author, authorHandle, authorPlaceholder, platform, lane } = {}) {
  const p = platform || lane;
  const handle = p === 'x' && typeof authorHandle === 'string' && authorHandle.trim();
  // eslint-disable-next-line no-control-regex -- others' names may carry control and direction marks
  const shown = String(handle || author || '').replace(/[[\]\uFF3B\uFF3D]/g, '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!shown || authorPlaceholder || BARE_KEY.test(shown)) return null;
  if (handle || HANDLES.has(p)) return `@${shown.replace(/^@/, '')}`.slice(0, 80);
  if (p === 'reddit') return `u/${shown.replace(/^\/?u\//, '')}`.slice(0, 80);
  return shown.split(' ')[0].slice(0, 80);
}

// Puts a saved text into the draft at the cursor (at = [start, end]; none = the end). A space keeps
// it apart from the words around it. `select` marks the first place to fill in, else the cursor
// stands behind the text. Nothing is sent by this.
export function insertSaved(draft, at, saved, item) {
  const d = String(draft || '');
  const start = Math.max(0, Math.min(Number.isInteger(at?.[0]) ? at[0] : d.length, d.length));
  const end = Math.max(start, Math.min(Number.isInteger(at?.[1]) ? at[1] : start, d.length));
  const name = nameFor(item);
  const words = String(saved || '').replace(/\[name\]/gi, (place) => name || place);
  const before = d.slice(0, start);
  const after = d.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  const text = before + lead + words + tail + after;
  const from = before.length + lead.length;
  const gap = gapsIn(words)[0];
  const select = gap ? [from + words.indexOf(gap), from + words.indexOf(gap) + gap.length] : [from + words.length, from + words.length];
  return { text, select };
}

// Who wrote, as shown everywhere: never "unknown".
export const whoWrote = (item, t) => (!item?.author || item.authorPlaceholder || item.author === 'unknown' || BARE_KEY.test(String(item.author).trim())
  ? t('replies.someone', { lane: laneLabel(item?.platform || item?.lane) }) : item.author);
