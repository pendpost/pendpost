import { useState } from 'react';
import { CalendarClock, CircleCheck, ClockAlert, Loader2, Send, X } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fmtRowWhen } from '../lib/format.js';
import { Tip } from './ui/Tooltip.jsx';
import { TAP_TARGET } from './ui/recipes.js';
import { showToast, hideToast } from './AppToast.jsx';

// P1 (owner decision 19.11.2026): approving a post whose slot has passed asks first. The
// engine refuses such an approve with late_choice (lib/late-approval.mjs); every approve
// surface swaps its button for this small choice instead of firing: send it now, or move it
// to the campaign's next free slot. Icons only, their words on hover (and as the accessible
// name), the next slot's time in the hover word so the move is never a surprise.
//   nextSlot  ISO of the next free slot (from the refusal)
//   canMove   false when a platform already holds the post: only "approve without moving"
//   onChoose  (choice: 'now' | 'next-slot') => Promise
//   onCancel  back to the plain approve button
//   count     how many posts the choice is for (bulk), shown as a small number
const BTN = `grid h-8 w-8 shrink-0 place-items-center rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-60 ${TAP_TARGET}`;

export default function LateApproveChoice({ nextSlot = null, canMove = true, onChoose, onCancel = null, count = 0, bare = false }) {
  const t = useT();
  const [busy, setBusy] = useState(null);
  const run = async (choice) => {
    if (busy) return;
    setBusy(choice);
    try {
      await onChoose(choice);
    } finally {
      setBusy(null);
    }
  };
  const when = nextSlot ? fmtRowWhen(nextSlot) : '';
  const nowLabel = t(canMove ? 'late.choice.now' : 'late.choice.keepHeld');
  const slotLabel = when ? t('late.choice.nextSlotAt', { when }) : t('late.choice.nextSlot');
  return (
    <div role="group" aria-label={t('late.choice.label')} data-late-choice="" className={`inline-flex items-center gap-1 rounded-2xl p-1 text-amber-800 dark:text-amber-200 ${bare ? '' : 'bg-amber-500/10'}`}>
      {/* In the toast (bare) the toast's own glyph and line already say it; one glyph, not two. */}
      {bare ? null : (
        <span className="flex items-center gap-1 pl-1.5 pr-0.5 text-xs font-bold" aria-hidden="true">
          <ClockAlert size={14} />
          {count > 1 ? <span className="tabular-nums">{count}</span> : null}
        </span>
      )}
      <Tip label={nowLabel}>
        <button type="button" aria-label={nowLabel} data-late="now" disabled={Boolean(busy)} onClick={() => run('now')} className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:hover:bg-emerald-400`}>
          {busy === 'now' ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : canMove ? <Send size={15} aria-hidden="true" /> : <CircleCheck size={15} aria-hidden="true" />}
        </button>
      </Tip>
      {canMove ? (
        <Tip label={slotLabel}>
          <button type="button" aria-label={slotLabel} data-late="next-slot" disabled={Boolean(busy)} onClick={() => run('next-slot')} className={`${BTN} bg-brand text-white hover:bg-brand/90 dark:bg-brand-light dark:text-zinc-900`}>
            {busy === 'next-slot' ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : <CalendarClock size={15} aria-hidden="true" />}
          </button>
        </Tip>
      ) : null}
      {onCancel ? (
        <Tip label={t('late.choice.cancel')}>
          <button type="button" aria-label={t('late.choice.cancel')} disabled={Boolean(busy)} onClick={onCancel} className={`${BTN} text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`}>
            <X size={14} aria-hidden="true" />
          </button>
        </Tip>
      ) : null}
    </div>
  );
}

// The bulk / row-menu form: the approve already ran, the engine asked about `late` posts
// ([{ post, nextSlot, canMove }]), and their button is gone. One question in the shared toast for all
// of them; `approve(post, choice)` re-runs the surface's own approve with the answer, and
// `onDone(results)` lets the surface refresh and say what moved. Posts a platform already
// holds cannot take the next free slot, so in a mixed run they get their own question first.
export function askLateInToast({ late, approve, onDone, t }) {
  if (!late?.length) return;
  const held = late.filter((l) => l.canMove === false);
  if (held.length && held.length < late.length) {
    const rest = late.filter((l) => l.canMove !== false);
    askLateInToast({ late: held, approve, t, onDone: (r) => { onDone?.(r); askLateInToast({ late: rest, approve, onDone, t }); } });
    return;
  }
  const slots = late.map((l) => l.nextSlot).filter(Boolean).sort();
  const choose = async (choice) => {
    const results = [];
    const failed = [];
    for (const { post } of late) {
      try { results.push(await approve(post, choice)); } catch (err) { failed.push({ post, err }); } // eslint-disable-line no-await-in-loop
    }
    hideToast();
    onDone?.({ choice, results, failed, posts: late.map((l) => l.post) });
  };
  showToast({
    kind: 'ask',
    text: held.length
      ? (late.length === 1 ? t('late.ask.heldOne') : t('late.ask.heldMany', { count: late.length }))
      : (late.length === 1 ? t('late.ask.one') : t('late.ask.many', { count: late.length })),
    choice: <LateApproveChoice bare canMove={!held.length} nextSlot={slots[0] || null} count={late.length} onChoose={choose} />,
  });
}
