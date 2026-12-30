// "Same minute on Instagram as ...": the one line a clash gets, on the list row, in the post window
// and under the time field, with both ways out: the next free slot after it, or keep both.
import { CalendarClock, Copy } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fmtWhenIn } from '../lib/format.js';
import { clashSummary } from '../lib/clash.js';
import { useNextSlot } from '../lib/slots.js';
import { useMoves } from '../lib/useMoves.js';
import { TAP_TARGET_Y } from './ui/recipes.js';

export const LINE_AMBER = 'flex flex-wrap items-center gap-2 rounded-xl bg-amber-100 px-2.5 py-2 text-xs font-medium text-amber-800 dark:bg-amber-400/15 dark:text-amber-200';
export const LINE_ROSE = 'flex flex-wrap items-center gap-2 rounded-xl bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-200';
export const LINE_INFO = 'flex flex-wrap items-center gap-2 rounded-xl bg-zinc-100 px-2.5 py-2 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300';
export const LINE_BUTTON = `${TAP_TARGET_Y} inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-3 text-xs font-bold text-zinc-800 ring-1 ring-zinc-900/10 transition hover:bg-zinc-100 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/10 dark:hover:bg-zinc-700`;

// The same where a finger needs it: on a phone full height, and the buttons share the row.
export const LINE_BUTTON_ROW = `${LINE_BUTTON} max-sm:h-11 max-sm:flex-auto max-sm:justify-center`;

// The line itself: the composer has no post yet and brings its own two actions.
export function ClashNotice({ text, slot, slotLabel, onSlot, onKeep, className = '' }) {
  const t = useT();
  return (
    <div data-clash="" className={`${LINE_AMBER} ${className}`}>
      <span className="flex min-w-0 flex-[1_1_20rem] items-center gap-2">
        <Copy size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{text}</span>
      </span>
      {slot ? (
        <button type="button" onClick={onSlot} className={LINE_BUTTON}>
          <CalendarClock size={13} aria-hidden="true" /> {slotLabel || fmtWhenIn(slot)}
        </button>
      ) : null}
      <button type="button" onClick={onKeep} className={LINE_BUTTON}>{t('cal.keep')}</button>
    </div>
  );
}

// The one-press move of a post without a clash, beside its time in the post window.
export function NextSlotButton({ post, platforms, onSlot = null }) {
  const t = useT();
  const { moveNext } = useMoves();
  const { data } = useNextSlot({ campaign: post.campaign, postId: post.id, platforms, clientId: post.clientId });
  if (!data?.at || data.at === post.scheduledAt) return null;
  return (
    <button type="button" onClick={() => (onSlot ? onSlot(data.at) : moveNext(post))} className={LINE_BUTTON}>
      <CalendarClock size={13} aria-hidden="true" /> {t('cal.nextAt', { at: fmtWhenIn(data.at) })}
    </button>
  );
}

// `onSlot` takes the time instead of moving the post at once: the post window uses it while other
// edits are open, because a move would reload the post and drop them.
export default function ClashLine({ post, className = '', onSlot = null }) {
  const t = useT();
  const { moveNext, keep } = useMoves();
  const list = post.clash || [];
  const { data } = useNextSlot({ campaign: post.campaign, postId: post.id, after: post.scheduledAt, clientId: post.clientId }, { enabled: list.length > 0 });
  if (!list.length) return null;
  return (
    <ClashNotice
      className={className}
      text={clashSummary(list, post, t)}
      slot={data?.at}
      slotLabel={data?.at ? t('cal.moveTo', { at: fmtWhenIn(data.at) }) : null}
      onSlot={() => (onSlot ? onSlot(data.at) : moveNext(post, { forward: true }))}
      onKeep={() => keep(post, list)}
    />
  );
}
