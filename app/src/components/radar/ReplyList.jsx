// The list of people who replied, and what stands around one reply: the post it is on, the talk before
// it, the way to the network when pendpost cannot answer there, and the networks that cannot be read.
import { useState } from 'react';
import { Check, ChevronDown, Copy, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import { useComments } from '../../lib/api.js';
import { laneLabel } from '../../lib/failureCopy.js';
import { fmtInt, fmtRowWhen } from '../../lib/format.js';
import { itemKind, threadOneLevel } from '../../lib/replies.js';
import { useDraft } from '../../lib/replyDrafts.js';
import { capPerPost, idOf } from '../../lib/replyQueue.js';
import { whoWrote } from '../../lib/replyText.js';
import { showToast } from '../AppToast.jsx';
import { LINE_AMBER, LINE_ROSE } from '../ClashLine.jsx';
import InfoTip from '../ui/InfoTip.jsx';
import { TAP_TARGET, TAP_TARGET_Y } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { LaneGlyph, LINE_BUTTON, LINK, MAIN_BUTTON, ProjectChip, QUIET, Talk, TEXT_LINK, urlOf } from './ReplyParts.jsx';

export const PANEL = 'glass-panel rounded-2xl';
const captionOf = (item, t) => String(item.post?.caption || item.caption || '').split('\n')[0].trim() || t('comments.inbox.untitledPost');

// One line of the post's text: it only says which post, a click shows all of it.
export function PostLink({ item, project, onOpenPost, t, className = 'max-w-[min(100cqw,20rem)]' }) {
  const text = <span className="block truncate">{captionOf(item, t)}</span>;
  if (!onOpenPost || !item.postId) return <span className={`inline-block align-bottom ${className}`}>{text}</span>;
  return <button type="button" onClick={() => onOpenPost({ campaign: item.campaign, id: item.postId, clientId: item.clientId || project })} className={`${LINK} inline-block text-left align-bottom ${className}`}>{text}</button>;
}

// One honest line per network that cannot be read, with its one fix. LinkedIn is a quiet line at the
// end of the list: there is nothing he can do about it.
const OWNER_REASON = { tiktok: 'replies.lane.owner.tiktok', x: 'replies.lane.owner.x', discord: 'replies.lane.owner.discord', meta: 'replies.lane.owner.meta' };
export function LaneLine({ line, onNavigate, onRefresh, busy, t }) {
  const { lane, fix, reason, why } = line;
  const known = `comments.inbox.blocked.${reason}`;
  const text = fix === 'owner'
    ? (OWNER_REASON[lane] ? t(OWNER_REASON[lane]) : reason && t(known) !== known ? t(known) : `${t('replies.lane.owner', { lane: laneLabel(lane) })} ${t('replies.lane.owner.why')}`)
    : t(`replies.lane.${fix}`, { lane: laneLabel(lane) });
  return (
    <div data-lane-line={lane} className={LINE_AMBER}>
      <LaneGlyph lane={lane === 'meta' ? 'instagram' : lane} size={14} />
      <span className="min-w-0 flex-[1_1_11rem]">{text}</span>{why ? <InfoTip label={why} /> : null}
      {fix === 'retry'
        ? <button type="button" onClick={onRefresh} disabled={busy} className={LINE_BUTTON}><RefreshCw size={13} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />{t('approvals.blocker.retry')}</button>
        : <button type="button" onClick={() => onNavigate?.('setup', lane)} className={LINE_BUTTON}>{t(fix === 'connect' ? 'replies.lane.connect.action' : fix === 'reconnect' ? 'comments.inbox.reconnect' : 'replies.lane.owner.action')}</button>}
    </div>
  );
}

export function Row({ item, current, onPick, onIgnore, t }) {
  const kind = itemKind(item);
  return (
    <div className={`flex min-w-0 items-center gap-1 rounded-xl pr-1.5 transition ${current ? 'bg-brand/10 dark:bg-brand-light/10' : 'hover:bg-zinc-200/60 dark:hover:bg-zinc-800/60'}`}>
    <button type="button" data-reply={item.commentId} onClick={onPick} aria-current={current || undefined} className="flex min-w-0 flex-1 items-start gap-2.5 rounded-xl py-2 pl-2.5 text-left">
      <span className="mt-0.5"><LaneGlyph lane={item.platform || item.lane} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <b className="min-w-0 flex-1 truncate text-[13px]" dir="auto">{whoWrote(item, t)}</b>
          {item.ts ? <time dateTime={item.ts} className="shrink-0 text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">{fmtRowWhen(item.ts)}</time> : null}
        </span>
        <span className={`block truncate ${QUIET}`} dir="auto">{item.held?.by === 'spam' ? <b className="font-semibold">{t('radar.one.spam.tag')} </b> : null}{item.text || t(item.group === 'check' ? 'radar.one.gone.short' : `replies.did.${kind}`)}</span>
        {item.clientName ? <span className="mt-1 flex"><ProjectChip item={item} /></span> : null}
      </span>
    </button>
      <Tip label={t('replies.ignore')}><button type="button" aria-label={t('replies.ignoreWho', { author: whoWrote(item, t) })} onClick={onIgnore} className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-600 transition hover:bg-zinc-900/10 dark:text-zinc-300 dark:hover:bg-white/10 ${TAP_TARGET} max-sm:h-11 max-sm:w-11`}><X size={16} aria-hidden="true" /></button></Tip>
    </div>
  );
}

export function Rows({ list, project, current, more, onMore, onPick, onIgnore, t }) {
  return capPerPost(list, { more, current, project }).map((r) => (r.more ? (
    <button key={`more-${r.more}`} type="button" onClick={() => onMore(r.more)} className={`${TAP_TARGET_Y} my-0.5 flex min-h-9 w-full items-center gap-2 rounded-xl bg-brand/10 px-2.5 text-left text-xs font-semibold text-brand transition hover:bg-brand/15 max-sm:min-h-11 dark:text-brand-light`}>
      <ChevronDown size={14} className="shrink-0" aria-hidden="true" /><span className="truncate">{t('replies.moreOnPost', { n: fmtInt(r.n), post: captionOf({ post: r.post }, t) })}</span>
    </button>
  ) : <Row key={idOf(r.item, project)} item={r.item} current={idOf(r.item, project) === current} onPick={() => onPick(r.item)} onIgnore={() => onIgnore(r.item)} t={t} />));
}

// Everything said in this thread, read from the network when asked for.
export function WholeTalk({ item, project, me, before, t }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError, refetch } = useComments(item.campaign, item.postId, open, item.clientId || project || undefined);
  const all = Array.isArray(data?.items) ? data.items : [];
  const root = open ? threadOneLevel(all).find((r) => String(r.commentId) === String(item.commentId) || r.replies.some((x) => String(x.commentId) === String(item.commentId))) : null;
  const rows = root ? [root, ...root.replies].filter((x) => String(x.commentId) !== String(item.commentId)).map((x) => ({ ...x, platform: item.platform || item.lane })) : null;
  return (
    <>
      <Talk rows={rows || before} me={me} />
      {open && isError ? <div role="alert" className={LINE_ROSE}><span className="min-w-0 flex-1">{t('replies.talk.failed')}</span><button type="button" onClick={() => refetch()} className={LINE_BUTTON}>{t('approvals.blocker.retry')}</button></div> : null}
      {!open || isLoading ? <button type="button" onClick={() => setOpen(true)} disabled={isLoading} className={TEXT_LINK}>{isLoading ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}{t('replies.talk.all')}</button> : null}
    </>
  );
}

// What stands where the field would be, when the network takes no answer from here.
export function OpenThere({ item, onThere, t }) {
  const url = urlOf(item);
  const radar = itemKind(item) === 'radar-reply';
  const name = laneLabel(item.platform || item.lane);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className={`min-w-0 flex-[1_1_16rem] ${QUIET}`}>{radar ? t('replies.radarThere') : t('replies.onlyThere', { lane: name })}</p>
      {url ? <a href={url} target="_blank" rel="noopener noreferrer" className={MAIN_BUTTON}><ExternalLink size={14} aria-hidden="true" />{t('replies.open', { lane: name })}</a> : null}
      <button type="button" onClick={onThere} className={LINE_BUTTON}><Check size={13} aria-hidden="true" />{t('replies.elsewhere')}</button>
    </div>
  );
}

// What was being written to somebody who no longer waits is still kept, and can be taken along.
export function CopyDraft({ id, t }) {
  const text = useDraft(id);
  if (!text.trim()) return null;
  return <button type="button" onClick={() => Promise.resolve(navigator.clipboard?.writeText(text)).then(() => showToast({ text: t('replies.err.copied') }), () => {})} className={LINE_BUTTON}><Copy size={13} aria-hidden="true" />{t('replies.err.copy')}</button>;
}

export function Big({ Icon, title, children, action = null, spin = false }) {
  return (
    <div className="grid justify-items-center gap-1.5 px-4 pb-10 pt-14 text-center">
      <Icon size={26} className={`text-brand dark:text-brand-light ${spin ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
      <p className="text-sm font-bold">{title}</p>
      <div className={`max-w-[56ch] leading-relaxed ${QUIET}`}>{children}</div>
      {action}
    </div>
  );
}
