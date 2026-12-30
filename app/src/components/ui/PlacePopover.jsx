// A setting changed where it belongs: a small window that opens under its button (a folder,
// a list; the bell and the gears open the wide SettingsPanel), with a title, a way out, and its own scrolling when the screen is short. It stays open
// while a toast is answered or one of its own fields opens a list.
import { X } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from './Popover.jsx';
import { TAP_TARGET } from './recipes.js';
import { Tip } from './Tooltip.jsx';
import { cn } from './cn.js';

const ICON_BUTTON = `${TAP_TARGET} grid h-7 w-7 shrink-0 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`;
// Answering a toast or a dialog is part of what goes on in the window, not a click beside it.
export const keepsOpen = (e) => { if (e.target?.closest?.('[data-app-toast], [role="dialog"], [data-radix-popper-content-wrapper]')) e.preventDefault(); };

export function PlaceHead({ title, lead = null }) {
  const t = useT();
  return (
    <div className="flex min-h-7 items-center gap-2">
      {lead}
      <h2 className="min-w-0 flex-1 text-sm font-bold">{title}</h2>
      <PopoverClose asChild>
        <button type="button" aria-label={t('app.action.close')} className={ICON_BUTTON}><X size={14} aria-hidden="true" /></button>
      </PopoverClose>
    </div>
  );
}

// `tip` wraps the trigger in the Studio's tooltip (an icon button says its word on hover).
export function PlacePopover({ open, onOpenChange, title, trigger, tip = null, wide = false, width = null, align = 'end', head = null, children, ...props }) {
  const button = <PopoverTrigger asChild>{trigger}</PopoverTrigger>;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {tip ? <Tip label={tip}>{button}</Tip> : button}
      <PopoverContent
        align={align}
        aria-label={title}
        onInteractOutside={keepsOpen}
        className={cn('grid max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1rem)] grid-cols-1 gap-3 overflow-y-auto overscroll-contain p-3.5 text-sm scrollbar-soft', width || (wide ? 'w-[28.75rem]' : 'w-80'))}
        {...props}
      >
        {head || <PlaceHead title={title} />}
        {children}
      </PopoverContent>
    </Popover>
  );
}
