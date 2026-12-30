// A small pendpost for the reply tests: it answers the real calls of lib/api.js, so a test sees
// what the Studio sends and what it shows afterwards. The rule for who waits is the engine's
// (lib/reply-rules.mjs), as in the product. Synthetic data only.
import { ANSWER_LIMITS, needsAnswer, waitingSince } from '../../../lib/reply-rules.mjs';

const json = (status, body) => ({ ok: status < 400, status, json: async () => body, clone() { return this; }, text: async () => JSON.stringify(body) });
const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
let n = 0;
// A comment on one of our posts, `min` minutes old.
export const comment = (author, text, min, over = {}) => {
  const id = over.commentId || `c${(n += 1)}`;
  const base = { lane: 'facebook', platform: 'facebook', campaign: 'winter', postId: 'p1', kind: 'comment', commentId: id, author, text, ts: at(min), permalink: `https://example.test/${id}`, ...over };
  return { ...base, key: `${base.lane}:${base.postId || ''}:${base.commentId}` };
};
export const elsewhere = (kind, author, text, min, over = {}) => comment(author, text, min, { kind, campaign: null, postId: null, ...over });

export const ACTIONS = { facebook: { moderate: ['hide', 'unhide', 'delete'], react: [] }, instagram: { moderate: ['hide', 'unhide', 'delete'], react: [] }, mastodon: { moderate: [], react: ['favourite', 'boost'] } };

export function fakeReplies({ items = [], settled = [], enabled = true, sources = {}, texts = [], posting = {}, lastSweep = at(30), clients = [{ id: 'alp', displayName: 'Alpenrad' }], captions = {}, plans = {}, inboxes = {}, gets = {} } = {}) {
  const s = { items: [...items], settled: [...settled], texts: [...texts], cw: { enabled, intervalHours: 4, windowDays: 14, likeAnswers: false }, rev: 1, calls: [], fail: {}, sources, lastSweep };
  const inbox = () => {
    const ruled = (i) => ({ ...i, needsAnswer: i.held ? false : needsAnswer(i), waitingSince: waitingSince(i) ? new Date(waitingSince(i)).toISOString() : null });
    const groups = new Map();
    for (const i of s.items.filter((x) => x.postId)) {
      const k = `${i.campaign}:${i.postId}`;
      if (!groups.has(k)) groups.set(k, { campaign: i.campaign, postId: i.postId, platform: i.platform, caption: captions[i.postId] ?? 'New Year opening hours', postedAt: at(3000), comments: [] });
      groups.get(k).comments.push(ruled(i));
    }
    const waiting = s.cw.enabled ? s.items.filter(needsAnswer).sort((a, b) => waitingSince(a) - waitingSince(b)) : [];
    return { ok: true, enabled: s.cw.enabled, lastSweep: s.lastSweep, nextSweep: at(-210), intervalHours: 4, windowDays: 14, unanswered: s.items.length, waiting: waiting.length, order: waiting.map((i) => i.key), posts: [...groups.values()], elsewhere: s.items.filter((x) => !x.postId).map(ruled), settled: s.settled, limits: ANSWER_LIMITS, likeAnswers: s.cw.likeAnswers, actions: ACTIONS, sources: s.sources, capabilities: {} };
  };
  const take = (key, reason, answer) => {
    const item = s.items.find((i) => i.key === key);
    if (!item) return;
    s.items = s.items.filter((i) => i !== item);
    s.settled = [{ key, at: new Date().toISOString(), reason, actor: 'owner', ...(answer ? { answer } : {}), item }, ...s.settled];
  };
  const POST = {
    '/api/config': (b) => { if (s.fail.config) return s.fail.config; Object.assign(s.cw, b.set?.posting?.commentWatch); s.rev += 1; return { ok: true }; },
    '/api/comments/inbox/refresh': () => { s.lastSweep = at(0); s.onCheck?.(); return { ok: true }; },
    '/api/comments/inbox/resolve': (b) => { for (const k of b.keys || [b.key]) take(k, b.reason); return { ok: true }; },
    '/api/comments/inbox/reopen': (b) => { for (const k of b.keys || [b.key]) { const e = s.settled.find((x) => x.key === k); if (e) { s.settled = s.settled.filter((x) => x !== e); s.items.push(e.item); } } return { ok: true }; },
    '/api/comments/reply': (b) => { take(s.items.find((i) => i.commentId === b.commentId)?.key, 'replied', b.text); return { ok: true, id: 'r1' }; },
    '/api/reviews/reply': (b) => { take(s.items.find((i) => (i.reviewId || i.commentId) === b.reviewId)?.key, 'replied', b.text); return { ok: true }; },
    '/api/inbound/reply': (b) => { take(s.items.find((i) => (i.eventId || i.commentId) === b.eventId)?.key, 'replied', b.text); return { ok: true }; },
    '/api/radar/reply': (b) => { take(s.items.find((i) => i.commentId === b.parentExternalId)?.key, 'queued', b.text); return { ok: true }; },
    '/api/comments/moderate': (b) => { s.items = s.items.filter((i) => i.commentId !== b.commentId); return { ok: true }; },
    '/api/comments/react': (b) => { if (s.cw.likeAnswers && !b.remove) take(s.items.find((i) => i.commentId === b.commentId)?.key, 'liked'); return { ok: true }; },
    '/api/saved-texts': (b) => {
      if (b.used) return { ok: true };
      if (b.restore) { s.texts.push(s.gone); return { ok: true, item: s.gone }; }
      const taken = s.texts.find((x) => x.name === b.name && x.id !== b.id);
      if (taken && !b.replace) return [409, { code: 'name_taken', message: 'taken' }];
      const old = s.texts.find((x) => x.id === b.id);
      if (old) { Object.assign(old, { name: b.name ?? old.name, text: b.text ?? old.text }); return { ok: true, item: old }; }
      s.texts = s.texts.filter((x) => x !== taken);
      const item = { id: `t${s.texts.length + 10}`, kind: 'block', by: 'owner', name: b.name, text: b.text };
      s.texts.unshift(item);
      return { ok: true, item };
    },
    '/api/saved-texts/delete': (b) => { s.gone = s.texts.find((x) => x.id === b.id); s.texts = s.texts.filter((x) => x.id !== b.id); return { ok: true }; },
  };
  const clientOf = (url) => new URL(String(url), 'http://x').searchParams.get('clientId') || clients[0].id;
  s.fetch = async (url, init = {}) => {
    const path = String(url).split('?')[0];
    const method = init.method || 'GET';
    if (method === 'GET') {
      if (gets[path]) return json(200, typeof gets[path] === 'function' ? gets[path](s) : gets[path]);
      if (path === '/api/config') return json(200, { ok: true, rev: `r${s.rev}`, posting: { ...posting, commentWatch: { ...s.cw } } });
      if (path === '/api/clients') return json(200, { ok: true, activeClientId: clients[0].id, clients });
      if (path === '/api/clients/overview') return json(200, { activeClientId: clients[0].id, clients: clients.map((c) => ({ ...c, repliesWaiting: c.repliesWaiting || 0 })) });
      if (path === '/api/comments/inbox' && inboxes[clientOf(url)]) return json(200, inboxes[clientOf(url)]);
      if (path === '/api/comments/inbox') return s.fail.inbox ? json(500, {}) : json(200, inbox());
      if (path === '/api/plans') { const c = clientOf(url); return json(200, { ok: true, campaigns: plans[c] || [] }); }
      if (path === '/api/comments') return json(200, s.thread || { ok: true, items: [] });
      if (path === '/api/saved-texts') return json(200, { ok: true, blocks: s.texts, templates: [] });
      return json(200, { ok: true, token: 'test' });
    }
    const body = init.body ? JSON.parse(init.body) : {};
    s.calls.push({ path, body, keepalive: init.keepalive === true });
    if (s.wait?.[path]) await s.wait[path];
    const f = s.fail[path];
    if (f) { if (f instanceof Error) throw f; return json(...f); }
    const r = POST[path] ? POST[path](body) : { ok: true };
    return Array.isArray(r) ? json(...r) : json(200, r);
  };
  s.sent = (path) => s.calls.filter((c) => c.path === path);
  return s;
}
