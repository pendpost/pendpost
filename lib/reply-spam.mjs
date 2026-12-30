// reply-spam.mjs - which replies are held back, and why (docs/ux/radar-frame.md, S2). Suspected
// spam and people the owner no longer wants to see never count and never send an alert, but
// nothing is deleted: every held item names its reason and can be brought back.
// The rules are few and plain on purpose. A customer taken for spam costs more than a spam line in
// the list, so a question is held back only when it asks for a wallet or stands under many posts,
// and somebody the owner answered before is never held back by a rule.
// Pure: reads what it is given, writes nothing.
import { readEngager } from './engagers.mjs';
import { byWaiting, commentKey, needsAnswer } from './reply-rules.mjs';

const HANDLE_LANES = new Set(['mastodon', 'bluesky', 'reddit']);
// Strings no lane accepts as a handle (Reddit's [deleted], Bluesky's handle.invalid, empty). Any
// other fill-in only counts as a placeholder when the reader marked it (authorPlaceholder), since
// a real account may be named "unknown" or "deleted" and must be capped like anyone.
const PLACEHOLDER_AUTHORS = new Set(['', '[deleted]', 'handle.invalid']);
// Who wrote it, in a form that stays the same from message to message. Null: nobody can say.
export function senderOf(i) {
  if (i.authorId) return `${i.lane || ''}:id:${i.authorId}`;
  if (i.authorPlaceholder === true && typeof i.authorHandle !== 'string') return null;
  const handle = typeof i.authorHandle === 'string' ? i.authorHandle
    : (HANDLE_LANES.has(i.lane) && typeof i.author === 'string' ? i.author : '');
  const h = handle.trim().toLowerCase();
  if (!PLACEHOLDER_AUTHORS.has(h)) return `${i.lane || ''}:h:${h}`;
  return null;
}

export const SPAM_WORDS = Object.freeze(['copies', 'wallet', 'offer', 'money', 'profile', 'marked']);
const COPIES_MIN = 3; // the same text under this many of our posts
const COPIES_LEN = 20; // shorter texts ("Great post!") are written by many people
const COIN = /\b(bitcoin|btc|ethereum|ether|eth|solana|xrp|usdt|dogecoin|crypto(currency|currencies)?|krypto(währung(en)?)?|altcoins?|memecoins?|forex)\b/iu;
const WALLET = /\b(connect|link|verify|validate|sync|import|unlock)\s+(your|ur|the)\s+(\w+\s+)?wallet\b|\b(seed|recovery)\s+phrase\b|\bverbinde[nt]?\b.{0,20}\bwallet\b|\bwallet\b.{0,20}\b(verbinden|verifizieren|bestätigen)\b/iu;
const OFFER = /\bair\s?drops?\b|\b(claim|collect)\s+(your|ur|the)\b.{0,30}\b(bonus|reward|tokens?|prize)\b|\breferral\b.{0,20}\bbonus\b|\bbonus\b.{0,30}\b(early|exclusive)\s+members?\b|\bearn\s+(up to\s+)?[$€£]\s?\d|\bguaranteed\s+(profits?|returns?)\b|\bgarantierte[rn]?\s+(gewinne?|rendite)\b|\bverdien(e|t|en)?\b.{0,20}\d+\s?(€|\$|euro|franken|dollar|chf)\b.{0,15}\b(pro|am|jeden)\b/iu;
const MONEY = /[$€£]\s?\d|\d\s?%/u;
const PROFILE = /\b(check|visit|see|look at|click)\s+(out\s+)?my\s+(profile|bio|page|channel)\b|\b(is|are|link)\s+(on|in)\s+my\s+(profile|bio)\b|\bfollow\s+(me\s+)?(back|for)\b|\bf4f\b|\b(auf|in)\s+meine[mr]\s+(profil|bio|kanal)\b|\b(schau|besuch)\w*\b.{0,20}\bmein(en)?\s+(profil|kanal)\b/iu;

const flat = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const postOf = (i) => (i.postId ? `${i.campaign || ''}:${i.postId}` : null);

// The rule that speaks against one text, or null. caption: the post it stands under; somebody who
// writes about Bitcoin gets replies about Bitcoin.
export function suspectText(text, { caption = '' } = {}) {
  const said = String(text || '');
  if (WALLET.test(said)) return 'wallet';
  if (/[?？]/u.test(said.replace(/https?:\/\/\S+/g, ''))) return null;
  if (OFFER.test(said) && !OFFER.test(caption)) return 'offer';
  if (COIN.test(said) && MONEY.test(said) && !COIN.test(caption)) return 'money';
  if (PROFILE.test(said)) return 'profile';
  return null;
}

// Runs in the check, over the whole list: each item carries `spam` ({ why, n? }) or nothing.
export function markSuspects(items, { settled = [], captionOf = () => '' } = {}) {
  const posts = new Map();
  for (const i of [...items, ...settled.map((s) => s.item).filter(Boolean)]) {
    const words = flat(i.text); const post = postOf(i);
    if (words.length < COPIES_LEN || !post) continue;
    posts.set(words, (posts.get(words) || new Set()).add(post));
  }
  return items.map(({ spam: _was, ...i }) => {
    // A review is held back by nobody but its platform, and a repost or a like says nothing.
    if (i.kind === 'review' || !needsAnswer(i)) return i;
    const n = posts.get(flat(i.text))?.size || 0;
    const why = n >= COPIES_MIN ? 'copies' : suspectText(i.text, { caption: captionOf(i) });
    return why ? { ...i, spam: { why, ...(why === 'copies' ? { n } : {}) } } : i;
  });
}

const rowsOf = (list) => (Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : []);
const ANSWERED = new Set(['replied', 'queued', 'answered-on-platform']);

// Everybody the owner answered: in the last 14 days by the list itself, earlier by the memory of people.
function answeredBefore(state) {
  const known = new Set(rowsOf(state?.comments?.settled).filter((s) => s.item && ANSWERED.has(s.reason)).map((s) => senderOf(s.item)).filter(Boolean));
  return (item) => {
    const who = senderOf(item);
    if (!who) return false;
    if (known.has(who)) return true;
    const rec = readEngager(state, item.lane, item.authorHandle || item.author);
    return Array.isArray(rec?.exchanges) && rec.exchanges.some((e) => e?.direction === 'me');
  };
}
export const isKnown = (state, item) => answeredBefore(state)(item);

// holdOf(state)(item, key) says why an item is held back, or null when it is not:
//   { by: 'person' }              the owner does not want to see this person
//   { by: 'spam', why, n?, actor? } a rule, or a mark by the owner or an agent (why 'marked')
// The owner's word comes first, then somebody answered before, then the rule.
export function holdOf(state) {
  const c = state?.comments || {};
  const muted = new Set(rowsOf(c.muted).map((m) => m.who));
  const marks = new Map(rowsOf(c.marks).map((m) => [m.key, m]));
  const fine = new Set(rowsOf(c.marks).filter((m) => m.spam === false && m.who).map((m) => m.who));
  const known = answeredBefore(state);
  return (item, key) => {
    const who = senderOf(item);
    if (who && muted.has(who)) return { by: 'person' };
    const mark = marks.get(key);
    if (mark) return mark.spam ? { by: 'spam', why: 'marked', actor: mark.actor } : null;
    if (!item.spam || (who && fine.has(who)) || known(item)) return null;
    return { by: 'spam', ...item.spam };
  };
}

// The items that wait for an answer, longest first, without what is held back.
export const waitingItems = (items, holds = () => null) => (Array.isArray(items) ? items : []).filter((i) => needsAnswer(i) && !holds(i, commentKey(i))).sort(byWaiting);
export const waitingHere = (state) => waitingItems(state?.comments?.items, holdOf(state));
