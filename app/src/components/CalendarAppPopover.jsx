// The plan in a calendar app: an address Apple Calendar follows by itself (this Mac only), or a file
// for Google and Outlook. Anchored to the planner's "..." menu, which opens it.
import { useState } from 'react';
import { CalendarDays, Download } from 'lucide-react';
import { useConfig } from '../lib/api.js';
import { calendarFileUrl, usePlanCalendar } from '../lib/slots.js';
import { useLocale, useT } from '../lib/i18n.js';
import { showToast } from './AppToast.jsx';
import { Popover, PopoverAnchor, PopoverContent } from './ui/Popover.jsx';
import { Switch } from './ui/Switch.jsx';
import { INNER_SURFACE } from './ui/tokens.js';

const CHOICE = `flex w-full items-start gap-2.5 rounded-xl p-3 text-left transition hover:ring-brand/40 ${INNER_SURFACE}`;

function Choice({ Icon, title, hint }) {
  return (
    <>
      <Icon size={16} className="mt-0.5 shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-sm font-bold">{title}</span>
        <span className="block text-xs text-zinc-500 dark:text-zinc-400">{hint}</span>
      </span>
    </>
  );
}

export default function CalendarAppPopover({ open, onOpenChange, project, clientId, children }) {
  const t = useT();
  const lang = useLocale() === 'de-CH' ? 'de' : 'en';
  const [drafts, setDrafts] = useState(null); // null = the project's own setting
  const { data: config } = useConfig(true);
  const withDrafts = drafts ?? config?.posting?.planner?.calendarDrafts !== false;
  const { data, isError } = usePlanCalendar(withDrafts, open);
  const n = data?.posts ?? 0;
  const address = data?.address ? `${data.address}&drafts=${withDrafts ? 1 : 0}&lang=${lang}` : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      showToast({ text: t('ics.copied') });
    } catch {
      showToast({ kind: 'error', text: address });
    }
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent align="end" className="grid w-[22rem] max-w-[calc(100vw-1rem)] gap-2 p-3" aria-label={t('ics.title')}>
        <h2 className="font-display text-sm font-bold">{t('ics.title')}</h2>
        {project ? <p className="-mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{t('ics.which', { name: project })}</p> : null}
        {isError ? <p role="alert" className="text-xs font-bold text-red-600 dark:text-red-300">{t('ics.failed')}</p> : null}
        {address ? (
          <a
            href={address.replace(/^https?:/, 'webcal:')}
            onClick={() => { onOpenChange(false); showToast({ text: t('ics.opened'), action: { label: t('ics.copy'), onClick: copy }, duration: 10_000 }); }}
            className={CHOICE}
          >
            <Choice Icon={CalendarDays} title={t('ics.apple')} hint={t('ics.appleHint')} />
          </a>
        ) : data ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('ics.appleOff')}</p>
        ) : null}
        {n ? (
          <a
            href={calendarFileUrl({ drafts: withDrafts, lang, clientId })}
            download=""
            onClick={() => { onOpenChange(false); showToast({ text: t('ics.saved') }); }}
            className={CHOICE}
          >
            <Choice Icon={Download} title={t('ics.file')} hint={t(n === 1 ? 'ics.fileHint.one' : 'ics.fileHint', { n })} />
          </a>
        ) : (
          <button type="button" disabled className={`${CHOICE} disabled:opacity-60`}>
            <Choice Icon={Download} title={t('ics.file')} hint={data ? t('ics.nothing') : ''} />
          </button>
        )}
        <div className="flex min-h-10 items-center gap-2 px-1 text-xs font-medium">
          <span className="flex-1">{t('ics.drafts')}</span>
          <Switch checked={withDrafts} onChange={setDrafts} ariaLabel={t('ics.drafts')} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
