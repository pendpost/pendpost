import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, ClockAlert, Loader2, X } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { TAP_TARGET } from './ui/recipes.js';
import InfoTip from './ui/InfoTip.jsx';

// The one generic transient notice for actions whose surface is already gone
// when the outcome arrives - born for the optimistic one-motion delete
// (PostDetail closes instantly, the server answer lands afterwards). Reuses
// UpdateToast/HumanizerReceipt's bottom-right glass pattern; those two stay
// separate on purpose (one is a stateful updater with its own poll + buttons,
// the other rides Composer save state), so absorbing them would grow this
// component instead of shrinking the app.
//
// Module-level emitter, not context: the caller (a dialog mid-close) must be
// able to fire a toast that outlives its own unmount, with no provider
// plumbing through every surface. showToast is a no-op until <AppToast /> is
// mounted (App shell) - callers never need to care.
// `duration` (ms) overrides how long a quiet toast stays: the planner's bulk delete keeps its
// Undo up for 10 s (planner bulk, package P).
// `action` ({ label, onClick }) is the ONE undo-shaped affordance a transient notice may
// carry - the resumable Pause (spec 50 row 12) needs its Resume where the pause happened,
// not only back in the ledger. Optional, so every existing caller stays a plain notice.
//
// `text` is a plain string, or the { text, raw } shape humanizeAction (lib/failureCopy.js)
// returns; `raw` may also ride as a top-level field (a spread humanizeAction result). The
// sentence is what the live region announces. The raw server/engine line, when present,
// is the shared InfoTip "?" rendered OUTSIDE the role=alert/status region, so its sr-only
// description is never read out as part of the alert. A toast carrying a raw line does
// not leave on its own: it stays until closed, so the "?" stays reachable.
//
// `choice` (a React node) is the one question a notice may carry: P1's late-approve choice for
// a bulk or row-menu approve, whose button is gone by the time the engine asks. kind 'ask'
// gives it the calendar glyph. A toast with a choice stays until it is answered or closed;
// hideToast() lets the choice close it once answered.
//
// `more` (same shape as action) is a second way out beside the Undo: a move that lands on another
// post's minute offers "Next free slot" and "Undo".
//
// `keep`: this notice holds the only Undo of something that has not happened yet (hide, delete a
// comment). The next notice joins it instead of taking its place, until its own time is up.
let emit = null;
let count = 0;
export function showToast({ kind = 'success', text, raw = null, action = null, more = null, duration = null, choice = null, keep = false }) {
  const shaped = text && typeof text === 'object' && 'text' in text;
  const sentence = shaped ? text.text : text;
  const detail = (shaped ? text.raw : raw) || null;
  if (emit) emit({ kind, text: sentence, raw: detail, action, more, duration, choice, keep, key: (count += 1) });
}
export function hideToast() {
  if (emit) emit(null);
}

export default function AppToast() {
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    // One notice at a time, plus those that keep an Undo. null (hideToast) closes only the former.
    const take = (next) => setToasts((now) => [...now.filter((x) => x.keep), ...(next ? [next] : [])]);
    emit = take;
    return () => { if (emit === take) emit = null; };
  }, []);
  // While a toast shows, its height rides --pp-toast-h on <html>, so a list can keep its last
  // row's ⋯ clear of it (planner bulk round 2).
  const boxRef = useRef(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!toasts.length || !boxRef.current) { root.style.removeProperty('--pp-toast-h'); return undefined; }
    root.style.setProperty('--pp-toast-h', `${boxRef.current.offsetHeight + 24}px`);
    return () => root.style.removeProperty('--pp-toast-h');
  }, [toasts]);
  if (!toasts.length) return null;
  return (
    <div ref={boxRef} className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-sm flex-col items-end gap-2">
      {toasts.map((toast) => <Notice key={toast.key} toast={toast} onClose={() => setToasts((now) => now.filter((x) => x !== toast))} />)}
    </div>
  );
}

function Notice({ toast, onClose }) {
  const t = useT();
  // Quiet means it leaves on its own: success after a glance, an error after a
  // reading pause. A toast carrying a raw line (the "?") stays until closed. A 'progress' notice is the
  // exception - an in-flight action (a YouTube upload can run many seconds) keeps
  // its notice until the OUTCOME toast replaces it, so the click never reads as
  // dead air. It carries a spinner and never auto-dismisses.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (toast.kind === 'progress' || toast.raw || toast.choice) return undefined;
    const id = setTimeout(() => close.current(), toast.duration || (toast.kind === 'error' ? 8000 : 4000));
    return () => clearTimeout(id);
  }, [toast]);
  const isError = toast.kind === 'error';
  const isProgress = toast.kind === 'progress';
  return (
    <div data-app-toast="" className="glass-panel pointer-events-auto flex max-w-full items-center gap-2.5 rounded-2xl px-3.5 py-2.5 shadow-lg">
      <div
        role={isError ? 'alert' : 'status'}
        aria-live={isError ? 'assertive' : 'polite'}
        className={`flex min-w-0 flex-1 items-center gap-2.5 ${toast.more && toast.action ? 'max-sm:flex-wrap' : ''}`}
      >
        {isProgress
          ? <Loader2 size={15} className="shrink-0 animate-spin text-brand motion-reduce:animate-none dark:text-brand-light" aria-hidden="true" />
          : toast.kind === 'ask'
            ? <ClockAlert size={15} className="shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          : isError
            ? <AlertTriangle size={15} className="shrink-0 text-red-600 dark:text-red-300" aria-hidden="true" />
            : <CheckCircle2 size={15} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />}
        <span className={`min-w-0 flex-1 text-xs font-bold ${toast.more && toast.action ? 'max-sm:basis-[calc(100%-2.5rem)]' : ''}`}>{toast.text}</span>
        {toast.choice ? <span className="shrink-0">{toast.choice}</span> : null}
        {[toast.more, toast.action].filter(Boolean).map((way) => (
          <button
            key={way.label}
            type="button"
            onClick={() => { onClose(); way.onClick(); }}
            // The toast stays compact; TAP_TARGET gives the Undo its 44px hit area invisibly.
            className={`shrink-0 rounded-lg px-1.5 py-0.5 text-xs font-bold text-brand underline-offset-2 transition hover:underline dark:text-brand-light ${TAP_TARGET}`}
          >
            {way.label}
          </button>
        ))}
      </div>
      {/* Outside the live region on purpose. px-2 keeps the "?"'s 44px box (16px past each
          side of the glyph) clear of the action before it and the close button's box after it. */}
      {toast.raw ? (
        <span className="shrink-0 px-2">
          <InfoTip label={toast.raw} />
        </span>
      ) : null}
      <button
        type="button"
        onClick={onClose}
        aria-label={t('app.action.close')}
        className={`shrink-0 rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-200 ${TAP_TARGET}`}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
