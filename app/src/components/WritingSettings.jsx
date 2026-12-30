// The gear of the new post form: what is still being tried out in this project (lib/betas.js), and
// how the form behaves for him (lib/writingPrefs.js).
import { useState } from 'react';
import { Settings } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { WRITING_CHOICES, WRITING_DEFAULTS, setWritingPrefs, useWritingPrefs } from '../lib/writingPrefs.js';
import { NET_BETAS, useBetas } from '../lib/betas.js';
import { BTN_ICON, TAP_TARGET } from './ui/recipes.js';
import { SelectRow, SwitchRow } from './ui/SettingRow.jsx';
import { SettingGroup, SettingsPanel } from './ui/SettingsPanel.jsx';

// What happens when Instagram does not accept a person on a post (posting.igNameRefused).
function NameRefused({ betas }) {
  const t = useT();
  return <div className="mt-3"><SelectRow id="net-ig-refused" label={t('net.ig.setting')} value={betas.posting?.igNameRefused || 'hold'} disabled={Boolean(betas.busy)} options={['hold', 'drop'].map((v) => [v, t(`net.ig.setting.${v}`)])} onChange={(v) => betas.save('igNameRefused', { igNameRefused: v })} /></div>;
}

function Betas() {
  const t = useT();
  const betas = useBetas();
  return (
    <SettingGroup title={t('net.beta.project')}>
      {NET_BETAS.map((k) => (
        <SwitchRow key={k} under={k === 'instagramPeople' && betas.on(k) ? <NameRefused betas={betas} /> : null} label={t(`net.beta.${k}`)} hint={t(`net.beta.${k}.hint`)} chip={t('radar.beta')} checked={betas.on(k)} busy={betas.busy === k} disabled={!betas.ready || Boolean(betas.busy)} onChange={(v) => betas.set(k, v)} />
      ))}
      {betas.problem ? <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-200">{betas.problem}</p> : null}
    </SettingGroup>
  );
}

export default function WritingSettings({ own = true }) {
  const t = useT();
  const prefs = useWritingPrefs();
  const [open, setOpen] = useState(false);
  const keys = Object.keys(WRITING_CHOICES).filter((k) => own || !['ownStart', 'altReminder'].includes(k));
  const changed = keys.some((k) => prefs[k] !== WRITING_DEFAULTS[k]);
  return (
    <SettingsPanel
      open={open}
      onOpenChange={setOpen}
      title={t('writing.settings')}
      tip={t('writing.settings')}
      trigger={<button type="button" aria-label={t('writing.settings')} className={`${BTN_ICON} ${TAP_TARGET}`}><Settings size={15} aria-hidden="true" /></button>}
    >
      {own ? <Betas /> : null}
      <SettingGroup
        title={t('writing.group')}
        scope={t('writing.onlyYou')}
        action={changed ? <button type="button" onClick={() => setWritingPrefs(WRITING_DEFAULTS)} className={`text-xs font-bold text-brand hover:underline dark:text-brand-light ${TAP_TARGET}`}>{t('writing.reset')}</button> : null}
      >
        {keys.map((k) => (
          <SelectRow key={k} id={`writing-${k}`} label={t(`writing.${k}`)} value={String(prefs[k])} options={WRITING_CHOICES[k].map((v) => [String(v), t(`writing.${k}.${v}`)])} onChange={(to) => setWritingPrefs({ [k]: WRITING_CHOICES[k].find((v) => String(v) === to) })} />
        ))}
      </SettingGroup>
    </SettingsPanel>
  );
}
