// Radar's settings, opened from its own gear: how replies are looked for, the searches with their daily run, the brand, the
// questions for AI answers, the watched accounts, and the networks "Respond for me" may use.
// `place` says where to land: 'gear' (the top), 'brand' (what the project offers), 'engage' (the networks), 'radar:<search id>' (that
// search, open for editing); null means closed.
import { ChevronDown, ChevronRight, Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useActiveClient } from '../../lib/api.js';
import { useT } from '../../lib/i18n.js';
import RadarSearches, { RadarBrand, RadarGeo } from '../RadarSearches.jsx';
import { SectionHeading } from '../ui.jsx';
import { GROUP_CARD, SettingsPanel } from '../ui/SettingsPanel.jsx';
import { TAP_TARGET } from '../ui/recipes.js';
import ReplySettings from './ReplySettings.jsx';
import RespondSettings from './RespondSettings.jsx';
import WatchedAccounts from './WatchedAccounts.jsx';

function Respond({ focus, onNavigate }) {
  const t = useT();
  const box = useRef(null);
  useEffect(() => { if (focus) box.current?.scrollIntoView?.({ block: 'start' }); }, [focus]);
  return (
    <section ref={box} className={`space-y-3 p-4 ${GROUP_CARD}`} aria-label={t('autonomy.engage.title')}>
      <SectionHeading title={t('autonomy.engage.title')} />
      <RespondSettings onNavigate={onNavigate} />
    </section>
  );
}

// What is set once stands behind one row, so that the panel opens on what is looked at often.
function Rare({ startOpen, children }) {
  const t = useT();
  const [open, setOpen] = useState(startOpen);
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`flex min-h-11 w-full items-center gap-2 px-4 text-left text-sm font-semibold transition hover:bg-zinc-50 dark:hover:bg-zinc-800 ${GROUP_CARD}`}>
        <Arrow size={14} className="shrink-0" aria-hidden="true" />{t('radar.gear.more')}
      </button>
      {open ? children : null}
    </>
  );
}

export default function RadarGear({ place = null, onPlace, onNavigate, children = null }) {
  const t = useT();
  const { activeClient } = useActiveClient();
  const label = t('radar.settingsLink');
  const search = String(place || '').startsWith('radar:') ? String(place).slice(6) : null;
  return (
    <SettingsPanel
      open={Boolean(place)}
      onOpenChange={(on) => onPlace?.(on ? 'gear' : null)}
      title={label}
      tip={label}
      scope={activeClient?.displayName ? t('place.onlyProject', { project: activeClient.displayName }) : null}
      trigger={(
        <button type="button" aria-label={label} className={`inline-flex items-center justify-center rounded-xl p-1.5 text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-white/5 ${TAP_TARGET}`}>
          <SettingsIcon size={15} aria-hidden="true" />
        </button>
      )}
    >
      {children}
      <ReplySettings />
      <RadarSearches focus={Boolean(search)} focusQueryId={search} onNavigate={onNavigate} />
      <Rare key={place} startOpen={place === 'engage' || place === 'brand'}>
        <WatchedAccounts />
        <RadarBrand focus={place === 'brand'} />
        <RadarGeo />
        <Respond focus={place === 'engage'} onNavigate={onNavigate} />
      </Rare>
    </SettingsPanel>
  );
}
