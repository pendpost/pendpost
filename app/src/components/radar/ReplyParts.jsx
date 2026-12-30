// The parts of a message that waits for an answer, shared by the queue in Radar and the comments of
// a post: who wrote what kind of message, the text, the talk before it, what can be done with it, and
// the lines for what was answered or done. The text of others is shown as text, never as markup.
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, ExternalLink, Eye, EyeOff, Heart, Radar as RadarIcon, RotateCcw, Star, Trash2, Ban, Bot, Clock, CircleDot, CircleSlash, Globe, MessageCircleQuestion, Rss, UserX, X } from 'lucide-react';
import { laneLabel } from '../../lib/failureCopy.js';
import { fmtInt, fmtWhenIn, isAbsoluteHttpUrl } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import { canReact, itemKind } from '../../lib/replies.js';
import { ANSWERED, endedAt } from '../../lib/replyQueue.js';
import { whoWrote } from '../../lib/replyText.js';
import { LINE_BUTTON as LINE_BUTTON_SMALL } from '../ClashLine.jsx';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { PLATFORM_META } from '../ui.jsx';
import { BTN_ICON, BTN_PRIMARY, PROJECT_CHIP, TAP_TARGET, TAP_TARGET_Y } from '../ui/recipes.js';
import { RowMenu } from '../ui/RowMenu.jsx';
import { Tip } from '../ui/Tooltip.jsx';

// On a phone every control here is 44 px to look at, not only to hit.
export const LINE_BUTTON = `${LINE_BUTTON_SMALL} max-sm:h-11`;
export const ICON_BUTTON = `${BTN_ICON} ${TAP_TARGET} max-sm:h-11 max-sm:w-11`;
export const MAIN_BUTTON = `${BTN_PRIMARY} ${TAP_TARGET} max-sm:h-11 max-sm:px-4`;
export const QUIET = 'text-xs text-zinc-600 dark:text-zinc-400';
export const LINK = `${TAP_TARGET_Y} rounded font-semibold underline decoration-zinc-400/60 underline-offset-[3px] transition hover:text-brand dark:hover:text-brand-light`;
export const TEXT_LINK = `${TAP_TARGET_Y} inline-flex items-center gap-1 rounded text-xs font-semibold text-brand hover:underline dark:text-brand-light`;

// Places Radar finds people on that are no network of pendpost's own, so they have no brand mark here.
const FOUND_ON = { web: { Icon: Globe, color: 'text-sky-600', label: 'Web' }, quora: { Icon: MessageCircleQuestion, color: 'text-rose-600', label: 'Quora' }, feed: { Icon: Rss, color: 'text-orange-600', label: 'Feed' }, github: { Icon: CircleDot, color: 'text-zinc-700 dark:text-zinc-200', label: 'GitHub' } };
export function LaneGlyph({ lane, size = 15, className = '' }) {
  const meta = PLATFORM_META[lane] || FOUND_ON[lane];
  if (!meta?.Icon) return null;
  return <meta.Icon size={size} className={`shrink-0 ${meta.color || ''} ${className}`} aria-label={meta.label} role="img" />;
}

const EVENT_WORD = { mention: 'mention', comment: 'reply', reaction: 'like', follow: 'follow', reply: 'reply', dm: 'dm', message: 'dm' };
function kindWord(item, t) {
  const kind = itemKind(item);
  if (kind === 'event') return t(`replies.did.event.${EVENT_WORD[item.eventType] || 'other'}`);
  if (kind === 'zap' && item.amountVerified === true && Number.isFinite(Number(item.amountSats))) return t('replies.did.zapOf', { n: fmtInt(Number(item.amountSats)) });
  if (kind === 'zap') return `${t('replies.did.zap')} (${t('replies.zap.unverified')})`;
  return t(`replies.did.${kind}`);
}

export function Stars({ n }) {
  const t = useT();
  return (
    <span role="img" aria-label={t('replies.stars', { n })} className="inline-flex gap-px">
      {[1, 2, 3, 4, 5].map((k) => <Star key={k} size={13} aria-hidden="true" className={k <= n ? 'fill-amber-700 text-amber-700 dark:fill-amber-400 dark:text-amber-400' : 'text-zinc-500 dark:text-zinc-400'} />)}
    </span>
  );
}

export function ProjectChip({ item }) {
  if (!item.clientName) return null;
  return (
    <span className={`${PROJECT_CHIP} max-w-[9rem]`}>
      <ClientAvatar client={{ displayName: item.clientName, accent: item.accent, logo: null }} size={14} />
      <span className="truncate">{item.clientName}</span>
    </span>
  );
}

// Who, what and when. `post`: what the message is on, a link into the post.
export function Head({ item, post = null }) {
  const t = useT();
  return (
    <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5 [container-type:inline-size]">
      <span className="flex min-w-0 max-w-full items-center gap-2"><LaneGlyph lane={item.platform || item.lane} /><b className="min-w-0 break-words text-sm" dir="auto">{whoWrote(item, t)}</b></span>
      <span className={`min-w-0 max-w-full ${QUIET}`}>{kindWord(item, t)}{post ? <> {t('replies.on')} {post}</> : null}</span>
      {itemKind(item) === 'review' && Number(item.rating) > 0 ? <Stars n={Number(item.rating)} /> : null}
      <ProjectChip item={item} />
      {item.ts ? <time dateTime={item.ts} className={`${QUIET} tabular-nums`}>{fmtWhenIn(item.ts)}</time> : null}
    </div>
  );
}

// Four lines, then "Show all". Measured, so a short text never offers it.
export function Body({ text, large = false }) {
  const t = useT();
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return undefined;
    const look = () => setLong(el.scrollHeight > el.clientHeight + 2);
    look();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  if (!text) return null;
  return (
    <div>
      <p ref={ref} dir="auto" className={`max-w-[78ch] whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere] ${large ? 'text-base' : 'text-sm'} ${open ? '' : 'line-clamp-4'}`}>{text}</p>
      {long || open ? <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`${TEXT_LINK} mt-1`}>{t(open ? 'replies.showLess' : 'replies.showAll')}</button> : null}
    </div>
  );
}

export function Talk({ rows, me }) {
  const t = useT();
  if (!rows.length) return null;
  return (
    <ul className="grid max-w-2xl gap-2 rounded-xl bg-zinc-100/80 px-3 py-2 text-[13px] dark:bg-zinc-800/60" aria-label={t('replies.before')}>
      {rows.map((r, n) => (
        <li key={r.commentId || n} data-own={r.own || undefined} className={r.own ? 'min-w-0 rounded-lg bg-brand/10 px-2 py-1' : 'min-w-0'}>
          <span className={QUIET}><b className="text-zinc-900 dark:text-zinc-100" dir="auto">{r.own ? me : whoWrote(r, t)}</b>{r.own ? ` (${t('postDetail.comments.you')})` : ''}{r.ts ? ` ${fmtWhenIn(r.ts)}` : ''}</span>
          <p dir="auto" className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{r.text}</p>
        </li>
      ))}
    </ul>
  );
}

const MOD_ICON = { hide: EyeOff, unhide: Eye, delete: Trash2, approve: Check, hold: Clock, spam: Ban, remove: CircleSlash };
// Offered in the list: what takes a message away. Bringing back lives on the network.
const TAKES_AWAY = ['hide', 'spam', 'remove', 'delete'];
const LIKES = ['like', 'favourite', 'emoji'];
export const urlOf = (item) => [item.permalink, item.post?.permalink, item.ref?.url].find(isAbsoluteHttpUrl) || null;

export function Tools({ item, actions, acts, liked, onLiked, onThere = null, onGone, samePost = [], onAllDone, onOpenRadar = null, onSpam = null, onNever = null, onWatch = null, onDraft = null }) {
  const t = useT();
  const lane = item.platform || item.lane;
  const name = laneLabel(lane);
  const url = urlOf(item);
  const can = (item.postId && actions?.[item.lane]) || { react: [], moderate: [] };
  const verb = canReact(item) ? LIKES.find((v) => can.react.includes(v)) : null;
  const menu = [
    url && { key: 'open', label: t('replies.open', { lane: name }), Icon: ExternalLink, run: () => window.open(url, '_blank', 'noopener,noreferrer') },
    onThere && { key: 'elsewhere', label: t('replies.elsewhere'), Icon: Check, run: onThere },
    onSpam && { key: 'suspect', label: t('radar.one.spam.mark'), Icon: Ban, run: onSpam },
    onNever && { key: 'never', label: t('radar.one.never'), Icon: UserX, run: onNever },
    onWatch && { key: 'watch', label: t('radar.one.watch'), Icon: Eye, run: onWatch },
    onDraft && { key: 'draft', label: t('radar.one.draft'), Icon: Bot, run: onDraft },
    onOpenRadar && { key: 'radar', label: t('radar.one.card'), Icon: RadarIcon, run: onOpenRadar },
    verb && { key: 'like', label: t(liked ? 'replies.unlike' : 'replies.like'), Icon: Heart, run: async () => { if (await acts.like(item, verb, !liked)) onLiked(!liked); } },
    ...TAKES_AWAY.filter((a) => can.moderate.includes(a)).map((a) => ({ key: a, danger: a !== 'hide', label: t(`replies.do.${a}`, { lane: name }), Icon: MOD_ICON[a], run: () => { acts.moderate(item, a); onGone?.(); } })),
    samePost.length > 1 && { key: 'all', divider: true, label: t('replies.allOnPost', { n: fmtInt(samePost.length) }), Icon: X, run: onAllDone },
  ];
  return (
    <span className="flex shrink-0 items-center gap-2">
      <RowMenu items={menu} label={t('replies.more')} triggerClassName={`${BTN_ICON} max-sm:h-11 max-sm:w-11`} />
    </span>
  );
}

export function Fold({ words, n = 0, children, startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] font-semibold text-zinc-600 transition hover:bg-zinc-200/60 max-sm:min-h-11 dark:text-zinc-300 dark:hover:bg-zinc-800">
        {open ? <ChevronDown size={14} aria-hidden="true" className="shrink-0" /> : <ChevronRight size={14} aria-hidden="true" className="shrink-0" />}<span className="min-w-0 flex-1 truncate">{words}</span>{' '}{n ? <span className="shrink-0 tabular-nums text-zinc-500 dark:text-zinc-400">{fmtInt(n)}</span> : null}
      </button>
      {open ? <div className="grid grid-cols-[minmax(0,1fr)] gap-1 py-1">{children}</div> : null}
    </div>
  );
}

export function QuietRow({ item, post = null }) {
  return <div className="rounded-lg px-2 py-1.5"><Head item={item} post={post} /></div>;
}

export function endedBy(s, t) {
  if (s.reason === 'queued') return t('replies.ended.queued');
  if (s.reason === 'answered-on-platform') return t('replies.ended.there', { lane: laneLabel(s.item.platform || s.item.lane) });
  if (s.reason === 'liked') return t('replies.ended.liked');
  if (s.reason === 'hidden') return t('replies.ended.hidden');
  if (ANSWERED.has(s.reason)) return s.actor && s.actor !== 'owner' ? t('replies.ended.agent', { name: String(s.actor).replace(/^agent:/, '') }) : t('replies.ended.you');
  return s.actor && s.actor !== 'owner' ? t('replies.ended.doneAgent', { name: String(s.actor).replace(/^agent:/, '') }) : t('replies.ignored');
}
export function SettledRow({ entry, post = null, onBack }) {
  const t = useT();
  const { item } = entry;
  const url = urlOf(item);
  const back = ['dismissed', 'liked'].includes(entry.reason);
  return (
    <div data-settled={entry.reason} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-lg px-2 py-2 hover:bg-zinc-200/40 dark:hover:bg-white/[0.04]">
      <div className="min-w-0 flex-[1_1_12rem] space-y-1">
        <Head item={item} post={post} />
        {item.text ? <p dir="auto" className="line-clamp-2 text-[13px] [overflow-wrap:anywhere]">{item.text}</p> : null}
        <p className={`${QUIET} [overflow-wrap:anywhere]`}>{endedBy(entry, t)}, {fmtWhenIn(endedAt(entry))}</p>
        {entry.answer ? <p dir="auto" className="border-l-2 border-brand/40 pl-2 text-[13px] [overflow-wrap:anywhere]">{entry.answer}</p> : null}
      </div>
      {back ? <button type="button" onClick={onBack} className={LINE_BUTTON}><RotateCcw size={13} aria-hidden="true" />{t('replies.bringBack')}</button>
        : url ? <Tip label={t('replies.open', { lane: laneLabel(item.platform || item.lane) })}><a href={url} target="_blank" rel="noopener noreferrer" aria-label={t('replies.open', { lane: laneLabel(item.platform || item.lane) })} className={ICON_BUTTON}><ExternalLink size={14} aria-hidden="true" /></a></Tip> : null}
    </div>
  );
}
