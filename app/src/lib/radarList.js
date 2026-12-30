// Who stands on Radar's two pages (docs/ux/radar-frame.md, "Two tidy pages"): who is asking today, what the agent wants
// checked, and what was decided. Replies come from lib/replyQueue.js; this lays out the rest in the
// same shape, so that a row and a conversation can show all of it. Pure, no React.
import { signalIsKarma, signalIsMention, signalIsPostIdea } from './format.js';
import { radarSignalKeyOf } from './replies.js';

export const signalKeyOf = (s) => `${s.source} ${s.externalId}`;
const OVER = ['failed', 'cancelled', 'undone'];
// "Answer for me" has it in hand: it is queued, went out, or was left out for a reason.
export const agentHas = (s) => Boolean(s.engage) && !OVER.includes(s.engage.status);
const goesOut = (s) => s.draft?.mode !== 'copy' && s.draft?.approval === 'approved';
export const isAnswered = (s) => Boolean(s.replied || s.copyPosted) || goesOut(s) || agentHas(s);
const WEAK = 40;
const OLD_MS = 90 * 24 * 3600e3;

const row = (s, group, x = {}) => ({
  group, find: s, kind: group, commentId: signalKeyOf(s), lane: s.source, platform: s.source, author: s.author, text: s.text, ts: s.ts || null, foundAt: s.foundAt || null,
  permalink: s.url || null, ...(s.clientId ? { clientId: s.clientId, clientName: s.clientName, accent: s.accent } : {}), ...x,
});

// The same question by the same author, found on several networks.
const sameWords = (s) => {
  const author = String(s.author || '').trim().toLowerCase();
  const text = String(s.title || s.text || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);
  return author && text.length >= 20 ? `${s.clientId || ''}|${author}|${text}` : null;
};

// { back, today, more, done }: who answered one of our Radar answers, who asks today (the engine's
// pick, posting.radar.dailyTarget), who else was found, and what is answered or on its way.
// `replies`: the keys of answers that stand in the replies already, so nobody is listed twice.
export function findRows(signals, { radar = {}, inbox = null, replies = new Set(), now = Date.now() } = {}) {
  const out = { back: [], today: [], more: [], done: [] };
  const lead = new Map(); // one row per person and words, however many networks they stand on
  const answered = new Set((signals || []).filter((s) => s?.source && isAnswered(s)).map(sameWords).filter(Boolean));
  for (const s of signals || []) {
    if (!s || !s.source) continue;
    if (s.authorReplied && !s.authorReplied.answered) {
      if (!replies.has(signalKeyOf(s))) out.back.push(row(s, 'back', { author: s.authorReplied.author || s.author, text: s.authorReplied.text, ts: s.authorReplied.ts || s.ts, permalink: s.authorReplied.permalink || s.url, parentId: s.authorReplied.commentId || null }));
      continue;
    }
    if (isAnswered(s)) { out.done.push(row(s, 'find')); continue; }
    const same = sameWords(s);
    if (same && answered.has(same)) { out.more.push(row(s, 'find')); continue; }
    // Never pushed down: an account he watches, somebody who names the brand, a warm-up item.
    const kept = s.watched === true || signalIsMention(s, radar) || signalIsKarma(s, radar);
    const ranked = inbox ? Boolean(s.inboxRank) : Number(s.intentScore) >= WEAK && !(s.ts && now - Date.parse(s.ts) > OLD_MS);
    // He ignored the agent's question about this person: that answers the find too.
    const passed = s.decision?.kind === 'skip' && s.decision?.reason === 'owner';
    const to = !passed && (kept || ranked) ? 'today' : 'more';
    const first = same && lead.get(same);
    if (first && (first.to === 'today' || to === 'more')) { first.item.twins = [...(first.item.twins || []), s]; continue; }
    const item = row(s, 'find', { postIdea: signalIsKarma(s, radar) && signalIsPostIdea(s), mention: signalIsMention(s, radar) });
    if (same && !first) lead.set(same, { item, to });
    out[to].push(item);
  }
  out.today.sort((a, b) => (a.find.inboxRank || Infinity) - (b.find.inboxRank || Infinity));
  return out;
}

// What the agent asks. A question about a login is about the machine and belongs into the settings.
export const ABOUT_PEOPLE = ['question', 'confirm', 'handoff'];
export function askRows(asks, signals = []) {
  const open = (asks || []).filter((a) => a && a.status === 'open');
  const people = open.filter((a) => ABOUT_PEOPLE.includes(a.kind));
  return {
    checks: people.map((ask) => {
      const find = (signals || []).find((s) => s && signalKeyOf(s) === ask.signalKey) || null;
      const about = ask.signal || ask.about || find || {};
      return { group: 'check', kind: 'check', ask, commentId: `ask ${ask.id}`, lane: ask.lane, platform: ask.lane, author: about.author || '', text: about.text || '', ts: about.ts || find?.ts || null, about: find, foundAt: ask.createdAt, permalink: about.url || null };
    }),
    machine: open.filter((a) => !people.includes(a)),
  };
}

// Its questions can only be answered while "Answer for me" is on, at least as a trial.
export const asksOn = (radar) => ['dry_run', 'live'].includes(radar?.engage?.mode);
export const replyKeys = (items) => new Set((items || []).map((i) => radarSignalKeyOf(i)).filter(Boolean));
export const NATIVE = (capabilities, s) => capabilities?.[s.source]?.reply === true;
// The thread behind a question of the agent has left Radar, so nothing can be sent there any more.
export const postIsGone = (ask) => ask?.gone === true || ask?.gone?.is === true;
// What was taken off the feed in the last days (the engine keeps it for 14), to be brought back.
export const ignoredRows = (list) => (list || []).filter((e) => e?.signal?.source).map((e) => ({ ...row(e.signal, 'find'), by: e.by, at: e.at }));
