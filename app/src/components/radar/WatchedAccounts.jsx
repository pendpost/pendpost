// Watched accounts, in the window of the Radar gear: who is watched, a field for one more, and the
// people the owner has answered, offered with one click each and never added by themselves.
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useSignals } from '../../lib/api.js';
import { useT } from '../../lib/i18n.js';
import { WATCH_EXAMPLE, WATCH_LANES, WATCH_MAX, useWatchlist } from '../../lib/watchlist.js';
import { FIELD, FIELD_ERR, PLATFORM_META, SectionHeading } from '../ui.jsx';
import { BTN_QUIET, CHIP, TAP_TARGET } from '../ui/recipes.js';
import { HINT } from '../ui/SettingRow.jsx';
import { GROUP_CARD } from '../ui/SettingsPanel.jsx';
import { Select } from '../ui/Select.jsx';
import { SOURCE_META } from './RadarFeed.jsx';

const mark = (lane) => PLATFORM_META[lane] || SOURCE_META[lane] || {};
function Mark({ lane }) {
  const { Icon, color = '' } = mark(lane);
  return Icon ? <Icon size={13} aria-hidden="true" className={`shrink-0 ${color}`} /> : null;
}

export default function WatchedAccounts() {
  const t = useT();
  const { list, watch, unwatch } = useWatchlist();
  const { data: feed } = useSignals(true);
  const [lane, setLane] = useState('mastodon');
  const [name, setName] = useState('');
  const [why, setWhy] = useState(null);
  const network = (id) => t(`radar.source.${id}`);
  const all = WATCH_LANES.flatMap((id) => (list[id] || []).map((account) => [id, account]));
  const offers = (Array.isArray(feed?.watchlistSuggestions) ? feed.watchlistSuggestions : []).filter((o) => o?.author && WATCH_LANES.includes(o.source));
  const add = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    const no = watch(lane, name);
    setWhy(no);
    if (!no) setName('');
  };
  return (
    <section id="radar-watched" className={`space-y-3 p-4 ${GROUP_CARD}`} aria-label={t('radar.watch.title')}>
      <div>
        <SectionHeading title={t('radar.watch.title')} />
        <p className={HINT}>{t('radar.watch.hint')}</p>
      </div>
      {all.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {all.map(([id, account]) => (
            <li key={`${id} ${account}`} className={`${CHIP} max-w-full gap-1.5`}>
              <Mark lane={id} />
              <span className="sr-only">{network(id)}</span>
              <span className="truncate">{account}</span>
              <button type="button" onClick={() => unwatch(id, account)} aria-label={t('radar.watch.remove', { name: account })} className={`shrink-0 rounded ${TAP_TARGET}`}><X size={12} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      ) : null}
      <form onSubmit={add} className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label={t('radar.watch.network')} value={lane} onChange={(e) => { setLane(e.target.value); setWhy(null); }} wrapClassName="w-32 shrink-0" className={`${FIELD} w-full`}>
            {WATCH_LANES.map((id) => <option key={id} value={id}>{network(id)}</option>)}
          </Select>
          <input
            value={name}
            onChange={(e) => { setName(e.target.value); setWhy(null); }}
            placeholder={WATCH_EXAMPLE[lane]}
            aria-label={t('radar.watch.name')}
            aria-invalid={why ? 'true' : undefined}
            aria-describedby={why ? 'radar-watch-why' : undefined}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            className={`${why ? FIELD_ERR : FIELD} min-w-32 flex-1`}
          />
          <button type="submit" className={`${BTN_QUIET} ${TAP_TARGET}`}><Plus size={13} aria-hidden="true" />{t('radar.watch.add')}</button>
        </div>
        {why ? <p id="radar-watch-why" role="alert" className="text-xs font-bold text-red-600 dark:text-red-300">{t(`radar.watch.${why}`, { network: network(lane), example: WATCH_EXAMPLE[lane], max: WATCH_MAX, name: name.trim() })}</p> : null}
      </form>
      {offers.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={HINT}>{t('radar.watch.answered')}</span>
          {offers.map((o) => (
            <button key={`${o.source} ${o.author}`} type="button" onClick={() => watch(o.source, o.author)} aria-label={t('radar.watch.addOne', { name: o.author })} className={`${BTN_QUIET} max-w-full ${TAP_TARGET}`}>
              <Mark lane={o.source} />
              <span className="truncate">{o.author}</span>
              <Plus size={12} aria-hidden="true" className="shrink-0" />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
