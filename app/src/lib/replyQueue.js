// Radar "Replies to you", one after the other (docs/ux/replies-frame.md): the queue of people who
// wait, built from GET /api/comments/inbox. Who waits and since when is the engine's word
// (needsAnswer, waitingSince); this only lays the list out. Pure, no React.
import { itemKind } from './replies.js';

const QUIET = new Set(['repost', 'zap']);
export const waits = (item) => (typeof item?.needsAnswer === 'boolean' ? item.needsAnswer : !QUIET.has(itemKind(item)));
export const sinceOf = (item) => Date.parse(item?.waitingSince || item?.ts || item?.foundAt || '') || 0;
export const keyOf = (item) => item.key || `${item.lane || ''}:${item.postId || ''}:${item.commentId}`;
// One message, everywhere: the list, the post's own panel, the draft and what waits for its Undo.
export const idOf = (item, project) => `${item.clientId || project || ''}|${item.postId || ''}|${item.commentId}`;
export const postIdOf = (item, project) => (item.postId ? `${item.clientId || project || ''}|${item.campaign}:${item.postId}` : null);

const inPost = (g, c) => ({ ...c, campaign: c.campaign ?? g.campaign, postId: c.postId ?? g.postId, platform: c.platform || g.platform, ...(g.clientId ? { clientId: g.clientId, clientName: g.clientName, accent: g.accent } : {}), post: { campaign: g.campaign, postId: g.postId, caption: g.caption || '', postedAt: g.postedAt || null, permalink: g.permalink || null, platform: g.platform } });
export function inboxItems(data) {
  const posts = Array.isArray(data?.posts) ? data.posts : [];
  const elsewhere = Array.isArray(data?.elsewhere) ? data.elsewhere : [];
  return [...posts.filter(Boolean).flatMap((g) => (g.comments || []).filter(Boolean).map((c) => inPost(g, c))), ...elsewhere.filter(Boolean)];
}

// { waiting, quiet }: who waits (oldest first, or newest first) and what needs no answer. `hidden`
// holds what was just decided and may still be undone.
export function replyQueue(data, { order = 'old', hidden = new Set(), project = null } = {}) {
  const all = inboxItems(data).filter((i) => !hidden.has(idOf(i, project)));
  const rank = new Map((data?.order || []).map((k, n) => [k, n]));
  const tie = (a, b) => (rank.get(keyOf(a)) ?? 0) - (rank.get(keyOf(b)) ?? 0);
  const waiting = all.filter(waits).sort((a, b) => sinceOf(a) - sinceOf(b) || tie(a, b));
  return { waiting: order === 'new' ? waiting.reverse() : waiting, quiet: all.filter((i) => !waits(i)).sort((a, b) => sinceOf(b) - sinceOf(a)) };
}

// At most `cap` of one post, the rest behind { more, post, n }, so that nobody else drops out of
// sight. The one on show is always in the list.
export function capPerPost(list, { cap = 3, more = {}, current = null, project = null } = {}) {
  const total = new Map();
  for (const i of list) { const p = postIdOf(i, project); if (p) total.set(p, (total.get(p) || 0) + 1); }
  const room = (p) => cap + (more[p] || 0);
  const seen = new Map();
  const shown = new Map();
  const out = [];
  for (const i of list) {
    const p = postIdOf(i, project);
    if (!p) { out.push({ item: i }); continue; }
    const n = (seen.get(p) || 0) + 1;
    seen.set(p, n);
    if (n <= room(p) || idOf(i, project) === current) { out.push({ item: i }); shown.set(p, (shown.get(p) || 0) + 1); }
    if (n === Math.min(room(p), total.get(p)) && total.get(p) > room(p)) out.push({ more: p, post: i.post, at: out.length });
  }
  return out.map((r) => (r.more ? { ...r, n: total.get(r.more) - shown.get(r.more) } : r)).filter((r) => !r.more || r.n > 0);
}

// How many wait at each post, for the numbers in the Planner. Reviews, mentions and answers to
// Radar belong to no post, so these can add up to less than the number in the menu.
export function waitingByPost(data, { hidden = new Set(), project = null } = {}) {
  const out = new Map();
  if (!data || data.enabled === false) return out;
  for (const i of replyQueue(data, { hidden, project }).waiting) {
    const p = postIdOf(i, project);
    if (p) out.set(p, (out.get(p) || 0) + 1);
  }
  return out;
}

// The talk a reply belongs to, as far as it is known without asking the network again: up from
// parent to parent through the list and what was answered in the last 14 days, our answers marked.
export function threadOf(item, data) {
  if (!item?.parentId) return [];
  const settled = (data?.settled || []).filter((s) => s.item);
  const same = (o) => String(o.postId || '') === String(item.postId || '') && o.lane === item.lane && (o.clientId || null) === (item.clientId || null);
  const known = new Map();
  for (const i of inboxItems(data)) if (same(i)) known.set(String(i.commentId), { item: i });
  for (const s of settled) if (same({ ...s.item, clientId: s.item.clientId || s.clientId })) known.set(String(s.item.commentId), { item: s.item, answer: s.answer, at: endedAt(s) });
  const out = [];
  const been = new Set([String(item.commentId)]);
  let next = String(item.parentId);
  let first = true;
  while (next && known.has(next) && !been.has(next)) {
    been.add(next);
    const { item: i, answer, at } = known.get(next);
    if (answer) out.unshift({ own: true, text: answer, ts: at });
    out.unshift({ author: i.author, authorPlaceholder: i.authorPlaceholder, platform: i.platform || i.lane, text: i.text, ts: i.ts });
    next = i.parentId ? String(i.parentId) : null;
    first = false;
  }
  const p = item.parent;
  if (first && p && (p.author || p.text)) out.unshift({ author: p.author, own: p.own === true, platform: item.platform || item.lane, text: p.text, ts: p.ts || null });
  return out;
}

// When it was answered: an answer written on the platform has its own time, `at` is when a check saw it.
export const endedAt = (s) => s.answerAt || s.at;
// What was answered or done, newest first, and how many of it he answered today.
export const settledOf = (data, { hidden = new Set(), project = null } = {}) => (data?.settled || []).filter((s) => s?.item && !hidden.has(`back:${idOf(s.item, project)}`)).sort((a, b) => Date.parse(endedAt(b)) - Date.parse(endedAt(a)));
export const ANSWERED = new Set(['replied', 'queued', 'answered-on-platform']);
