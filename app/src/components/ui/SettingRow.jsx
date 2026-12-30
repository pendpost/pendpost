// One setting on the page it belongs to: its name with one line of help on the left, the control on
// the right. A field that needs room (`stack`) stands under its name.
import { useId } from 'react';
import { FIELD } from './tokens.js';
import { Select } from './Select.jsx';
import { Switch } from './Switch.jsx';
import { CHIP } from './recipes.js';

export const HINT = 'text-xs text-zinc-500 dark:text-zinc-400';

export function SettingRow({ label, hint = null, htmlFor = null, chip = null, stack = false, under = null, children }) {
  const Name = htmlFor ? 'label' : 'p';
  return (
    <div className="space-y-2">
      <div className={stack ? 'space-y-1.5' : 'flex items-start justify-between gap-x-4'}>
        <div className="min-w-0 flex-1">
          <Name {...(htmlFor ? { htmlFor } : {})} className="block text-sm font-medium">{label}{chip ? <span className={`${CHIP} ml-1.5 align-[1px]`}>{chip}</span> : null}</Name>
          {hint ? <p className={`${HINT} text-pretty`}>{hint}</p> : null}
        </div>
        <div className={stack ? '' : 'flex min-h-6 shrink-0 items-center'}>{children}</div>
      </div>
      {under}
    </div>
  );
}

export function SwitchRow({ label, hint, chip = null, under = null, checked, onChange, disabled = false, busy = false }) {
  return (
    <SettingRow label={label} hint={hint} chip={chip} under={under}>
      <Switch checked={checked} onChange={onChange} disabled={disabled} busy={busy} ariaLabel={label} />
    </SettingRow>
  );
}

// options: [[value, label], ...]. Name and field share the row from sm up and stack on a phone. `short`:
// the choices are a few characters, so the field is small and shares the row there too. A place with more
// room (SettingsPanel) sets its own columns in --setting-cols.
export function SelectRow({ label, hint = null, value, options, onChange, disabled = false, id = null, short = false }) {
  const own = useId();
  const field = id || own;
  return (
    <div className={`grid items-center gap-x-4 gap-y-1.5 ${short ? 'grid-cols-[minmax(0,1fr)_5.5rem]' : 'grid-cols-[minmax(0,1fr)] sm:grid-cols-[var(--setting-cols,minmax(0,0.65fr)_minmax(0,1.35fr))]'}`}>
      <div className="min-w-0">
        <label htmlFor={field} className="block text-sm font-medium">{label}</label>
        {hint ? <p className={`${HINT} text-pretty`}>{hint}</p> : null}
      </div>
      <Select id={field} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={`${FIELD} w-full`}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </div>
  );
}

// The two shapes a line inside a card or window takes when something is wrong or worth knowing.
export const NOTICE = 'flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-xl px-3 py-2 text-xs';
export const NOTICE_TONES = {
  warn: 'bg-amber-500/10 text-amber-800 dark:text-amber-200',
  error: 'bg-red-500/10 text-red-700 dark:text-red-300',
};
