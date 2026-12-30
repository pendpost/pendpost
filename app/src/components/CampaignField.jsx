// The composer's campaign: the open campaigns, and a new one by its name without leaving the post.
import { forwardRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { prettyCampaign } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import CampaignForm from './CampaignForm.jsx';
import { Popover, PopoverContent, PopoverTrigger } from './ui/Popover.jsx';


const CampaignField = forwardRef(function CampaignField({ id, value, onChange, campaigns, disabled = false, className = '' }, ref) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pick = (next) => { onChange(next); setOpen(false); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button ref={ref} id={id} type="button" disabled={disabled} data-value={value || ''} className={`flex min-w-0 items-center gap-2 text-left disabled:opacity-60 ${className} ${value ? '' : 'text-zinc-500 dark:text-zinc-400'}`}>
          <span className="min-w-0 flex-1 truncate">{value ? prettyCampaign(value) : t('camp.choose')}</span>
          <ChevronDown size={14} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t('composer.field.campaign')} className="grid max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-1rem)] gap-1 overflow-y-auto p-2">
        {campaigns.length ? (
          <div role="radiogroup" aria-label={t('composer.field.campaign')} className="grid max-h-64 gap-0.5 overflow-y-auto">
            {campaigns.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={c.id === value} onClick={() => pick(c.id)} className={`flex min-h-11 items-center gap-2 rounded-xl px-2.5 text-left text-sm transition hover:bg-zinc-900/5 dark:hover:bg-white/5`}>
                <Check size={15} className={`shrink-0 text-brand dark:text-brand-light ${c.id === value ? '' : 'invisible'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium">{prettyCampaign(c.id)}</span>
              </button>
            ))}
          </div>
        ) : null}
        {campaigns.length ? <div role="separator" className="mx-2 my-0.5 h-px bg-zinc-900/10 dark:bg-white/10" /> : null}
        <div className="p-1"><CampaignForm onDone={pick} useLabel={t('camp.use')} /></div>
      </PopoverContent>
    </Popover>
  );
});

export default CampaignField;
