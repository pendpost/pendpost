// The settings of one page (the bell, the Planner's gear, Radar's gear): a wide panel at the right
// edge, over the page it changes. The page stays bright, so a changed setting shows at once. Short
// questions about one button stay in the small PlacePopover.
//
// Words have three sizes here and no more: the title, a name (bold for a group, medium for a setting)
// and one line of help. Every control stands at the right edge.
import { cloneElement, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, X } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { SectionHeading, useSlideOver } from '../ui.jsx';
import { HINT } from './SettingRow.jsx';
import { TAP_TARGET } from './recipes.js';
import { Tip } from './Tooltip.jsx';
import { cn } from './cn.js';

// One group of settings is one card, on this panel as on the Settings page.
export const GROUP_CARD = 'min-w-0 rounded-2xl bg-white ring-1 ring-zinc-900/5 dark:bg-zinc-900 dark:ring-white/10';
const ICON_BUTTON = `${TAP_TARGET} grid h-8 w-8 shrink-0 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`;
// A press on these belongs to the panel: a toast's Undo, a dialog, a list one of its fields opened.
const PART_OF_IT = '[data-app-toast], [role="dialog"], [data-radix-popper-content-wrapper]';

// `children` are the rows, with a hairline between them. `scope` says for whom the group counts when
// that differs from the panel; `action` is one button beside the name.
export function SettingGroup({ title, scope = null, action = null, children }) {
  return (
    <section aria-label={title} className={cn(GROUP_CARD, 'px-4 pb-1 pt-3.5')}>
      <SectionHeading title={title} action={action} />
      {scope ? <p className={HINT}>{scope}</p> : null}
      <div className="mt-1 divide-y divide-zinc-900/5 [&>*]:py-3 dark:divide-white/10">{children}</div>
    </section>
  );
}

function Panel({ title, scope, onBack, onClose, triggerRef, children }) {
  const t = useT();
  const { ref, tabIndex } = useSlideOver(onClose);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onDown = (e) => {
      const panel = ref.current;
      if (!panel || panel.contains(e.target) || triggerRef.current?.contains(e.target) || e.target.closest?.(PART_OF_IT)) return;
      // A list or window open inside the panel takes this press; the next one closes the panel.
      if (panel.querySelector('[aria-expanded="true"][data-state="open"]')) return;
      close.current();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [ref, triggerRef]);
  return createPortal(
    <div
      ref={ref}
      tabIndex={tabIndex}
      role="dialog"
      aria-label={title}
      data-settings-panel=""
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col bg-zinc-50 text-sm shadow-2xl ring-1 ring-zinc-900/10 outline-none animate-slide-in motion-reduce:animate-none sm:w-[38rem] sm:max-w-[calc(100vw-2rem)] sm:rounded-l-2xl dark:bg-zinc-950 dark:ring-white/10"
    >
      <div className="flex shrink-0 items-center gap-2 px-5 pb-3 pt-4">
        {onBack ? <button type="button" onClick={onBack} aria-label={t('place.back')} className={`-ml-2 ${ICON_BUTTON}`}><ArrowLeft size={18} aria-hidden="true" /></button> : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold">{title}</h2>
          {scope ? <p className={HINT}>{scope}</p> : null}
        </div>
        <button type="button" onClick={onClose} aria-label={t('app.action.close')} className={`-mr-1.5 ${ICON_BUTTON}`}><X size={18} aria-hidden="true" /></button>
      </div>
      {/* While a toast shows, the last row can be scrolled clear of it. */}
      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3 overflow-y-auto overscroll-contain px-5 pb-[calc(1.25rem+var(--pp-toast-h,0px))] pt-0.5 scrollbar-soft [--setting-cols:minmax(0,1fr)_17rem]">
        {children}
      </div>
    </div>,
    document.body,
  );
}

// `trigger` is the icon button; `tip` its word on hover. `onBack` shows an arrow beside the title.
export function SettingsPanel({ open, onOpenChange, title, scope = null, tip = null, trigger, onBack = null, children }) {
  const triggerRef = useRef(null);
  const button = cloneElement(trigger, { ref: triggerRef, onClick: () => onOpenChange(!open), 'aria-haspopup': 'dialog', 'aria-expanded': open });
  return (
    <>
      {tip ? <Tip label={tip}>{button}</Tip> : button}
      {open ? <Panel title={title} scope={scope} onBack={onBack} onClose={() => onOpenChange(false)} triggerRef={triggerRef}>{children}</Panel> : null}
    </>
  );
}
