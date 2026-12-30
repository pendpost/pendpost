// reply-rules.mjs - who waits for an answer, since when, and how long an answer may be
// (docs/ux/replies-frame.md, "Proposed engine rules" 1 and 6). The menu, the list, the number at
// a post in the Planner, the digest and comment_inbox all read these, so they cannot disagree.
// Pure: no state, no clock but the one passed in.

// Needs no answer: a repost and a zap carry no question, and an X event that is only a like or a
// follow has no thread to answer in (replyToInboundEvent refuses both).
const QUIET_KINDS = new Set(['repost', 'zap']);
const QUIET_EVENTS = new Set(['reaction', 'follow']);
export function needsAnswer(item) {
  if (!item) return false;
  if (item.kind === 'event') return !QUIET_EVENTS.has(item.eventType);
  return !QUIET_KINDS.has(item.kind);
}

// The dedupe key for one comment: lane + the post it hangs off + the platform comment id.
// Stable across sweeps, so `seen` (resolved) and foundAt (first-seen) both key off it.
export function commentKey(i = {}) {
  return `${i.lane || ''}:${i.postId || ''}:${i.commentId || ''}`;
}

// Since when this person waits (ms): the time on the message, never later than the moment we first
// saw it, because the time comes from the platform and can lie. 0 when neither is known.
export function waitingSince(item) {
  const first = Date.parse((item && item.foundAt) || '') || 0;
  const said = Date.parse((item && item.ts) || '') || 0;
  if (!said) return first;
  return first ? Math.min(said, first) : said;
}

// Who has waited longest comes first. Equal times keep the order they came in.
export const byWaiting = (a, b) => waitingSince(a) - waitingSince(b);

// The one table of how long an answer may be, per lane, in the way that lane counts (the Studio's
// lib/replyText.js measures). No entry = no limit is known, so none is claimed.
//   mastodon  the server default; an instance may allow more
//   tiktok    from a published third-party table (29.12.2026), not from TikTok's own documents
//   instagram the limit of the app; Meta's API reference names none for a reply
//   x         an account with long posts may write more (accounts.x.postLimit)
export const ANSWER_LIMITS = Object.freeze({
  instagram: 2200, facebook: 8000, youtube: 10000, linkedin: 1250, reddit: 10000, mastodon: 500,
  bluesky: 300, discord: 2000, telegram: 4096, tiktok: 150, gbp: 4096, x: 280,
});
