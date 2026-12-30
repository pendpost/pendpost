// How many people wait for an answer, everywhere outside Radar: the number at Radar in the menu, on
// the phone's menu button and at the post in the Planner (docs/ux/replies-frame.md, "both"). All of
// them come from the two lists Radar shows, so they cannot disagree. Nobody waits, or checking is
// off: no number, never a zero.
import { createContext, useContext, useMemo } from 'react';
import { MessageSquare } from 'lucide-react';
import { useActiveClient, useCommentInbox, useConfig, useEngageAsks, useSignals } from '../../lib/api.js';
import { fmtInt } from '../../lib/format.js';
import { useT, tCount } from '../../lib/i18n.js';
import { useHiddenIds } from '../../lib/pendingActs.js';
import { askRows, asksOn, findRows, replyKeys } from '../../lib/radarList.js';
import { idOf, inboxItems, replyQueue, settledOf, waitingByPost } from '../../lib/replyQueue.js';
import { TAP_TARGET } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';

const NONE = { total: 0, byPost: new Map(), known: false };
const Numbers = createContext({ ...NONE, open: null, project: null });

export function useReplyCounts(allClients, allInbox) {
  const { activeClientId } = useActiveClient();
  const { data: own } = useCommentInbox(!allClients);
  const hidden = useHiddenIds();
  const data = allClients ? allInbox : own;
  const project = allClients ? null : activeClientId || null;
  return useMemo(() => {
    if (!data) return { ...NONE, project };
    if (data.enabled === false) return { ...NONE, known: true, project };
    return { total: replyQueue(data, { hidden, project }).waiting.length, byPost: waitingByPost(data, { hidden, project }), known: true, project };
  }, [data, hidden, project]);
}

// Everybody Radar's two pages show as waiting: the replies, who asks today, and what the agent wants
// checked. `total` counts them all, the numbers at the posts stay the replies alone.
export function useRadarCounts(allClients, allInbox, allSignals) {
  const replies = useReplyCounts(allClients, allInbox);
  const { data: config } = useConfig(true);
  const { data: own } = useCommentInbox(!allClients);
  const radar = config?.posting?.radar;
  const on = radar?.enabled === true && !allClients;
  const { data: feed } = useSignals(on);
  const { data: asks } = useEngageAsks(on && asksOn(radar));
  const hidden = useHiddenIds();
  const inbox = allClients ? allInbox : own;
  const { project } = replies;
  const more = useMemo(() => {
    const signals = allClients ? allSignals : on ? feed?.items : null;
    const talks = inbox && inbox.enabled !== false ? [...inboxItems(inbox), ...settledOf(inbox, { project }).map((s) => s.item)] : [];
    const { checks } = askRows(on ? asks?.asks : []);
    const asked = new Set(checks.map((c) => c.ask.signalKey).filter(Boolean));
    const finds = findRows(signals || [], { radar: radar || {}, inbox: allClients ? {} : feed?.inbox, replies: replyKeys(talks) });
    return [...checks, ...[...finds.back, ...finds.today].filter((i) => !asked.has(i.commentId))].filter((i) => !hidden.has(idOf(i, project))).length;
  }, [allClients, allSignals, on, feed, asks, radar, inbox, hidden, project]);
  return useMemo(() => ({ ...replies, total: replies.total + more }), [replies, more]);
}

export function ReplyNumbers({ counts, onOpen, children }) {
  const value = useMemo(() => ({ ...counts, open: onOpen }), [counts, onOpen]);
  return <Numbers.Provider value={value}>{children}</Numbers.Provider>;
}
export const useReplyNumbers = () => useContext(Numbers);

// Amber is the Studio's colour for "waits for you"; a pale one for the light theme, a dark one at night.
export const COUNT = 'inline-flex min-w-5 items-center justify-center gap-1 rounded-full bg-amber-200 px-1.5 text-[11px] font-bold leading-5 tabular-nums text-amber-950 dark:bg-amber-400 dark:text-zinc-950';

const keyFor = (post, project) => `${post.clientId || project || ''}|${post.campaign}:${post.id}`;

// The same number inside a control that opens the post's comments anyway.
export function PostWaiting({ post }) {
  const t = useT();
  const { byPost, project } = useReplyNumbers();
  const n = byPost.get(keyFor(post, project));
  return n ? <span data-post-waiting={n} className={COUNT}><span aria-hidden="true">{fmtInt(n)}</span><span className="sr-only">{tCount(t, 'replies.waitHere', n)}</span></span> : null;
}

// The number at one post. A click opens that post's message that has waited longest, in Radar.
export function PostReplies({ post, small = false, className = '' }) {
  const t = useT();
  const { byPost, open, project } = useReplyNumbers();
  const key = keyFor(post, project);
  const n = byPost.get(key);
  if (!n || !open) return null;
  const label = tCount(t, 'replies.waitHere', n);
  return (
    <span className={`shrink-0 ${className}`}>
      <Tip label={label}>
        <button type="button" data-post-replies={n} aria-label={label} onClick={(e) => { e.stopPropagation(); open(key); }} className={`${COUNT} ${TAP_TARGET} transition hover:brightness-95`}>
          {small ? null : <MessageSquare size={11} aria-hidden="true" />}{fmtInt(n)}
        </button>
      </Tip>
    </span>
  );
}
