// The accounts Radar watches (posting.radar.watchlist, lib/radar-watchlist.mjs): their posts stand
// higher in the list. Per project, up to 100 on each of four networks, changed by the owner only.
import { useConfig } from './api.js';
import { useT } from './i18n.js';
import { useSaveSetting } from './ownerData.js';

export const WATCH_LANES = ['mastodon', 'bluesky', 'x', 'github'];
export const WATCH_MAX = 100;
// What an account looks like there, for the empty field and for the sentence when a name cannot exist.
export const WATCH_EXAMPLE = { mastodon: 'name@server.example', bluesky: 'name.example', x: 'name', github: 'name' };
// The engine's own rules (HANDLE_RE there), checked here so the field can answer at once.
const FORM = {
  x: /^[A-Za-z0-9_]{1,15}$/,
  github: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/,
  bluesky: /^[A-Za-z0-9.-]{1,253}$/,
  mastodon: /^[^\s@]{1,100}(@[A-Za-z0-9.-]{1,253})?$/,
};
const bare = (name) => String(name || '').trim().replace(/^@/, '');
// Two spellings of one account, compared as the engine does (identity there): without the @, in lower
// case, and without a server, because Radar does not always see it. A Bluesky name is a domain, so it
// counts whole.
const same = (lane, name) => (lane === 'bluesky' ? bare(name).toLowerCase() : bare(name).toLowerCase().replace(/^u\//, '').split('@')[0].split('.')[0]);

export const isAccountName = (lane, name) => Boolean(FORM[lane]?.test(bare(name)));
export const watchedOn = (list, lane, name) => (list?.[lane] || []).some((w) => same(lane, w) === same(lane, name));

// { list, watch(lane, name) → 'form' | 'already' | 'full' | null, unwatch(lane, name) }: a word says why
// a name was not added; null means it is on its way.
export function useWatchlist(enabled = true) {
  const t = useT();
  const { data: config } = useConfig(enabled);
  const save = useSaveSetting();
  const list = config?.posting?.radar?.watchlist || {};
  const write = (lane, next, done) => save({ radar: { watchlist: { [lane]: next } } }, { done, undo: { radar: { watchlist: { [lane]: list[lane] || [] } } } });
  const watch = (lane, name) => {
    const account = bare(name);
    if (!isAccountName(lane, account)) return 'form';
    if (watchedOn(list, lane, account)) return 'already';
    if ((list[lane] || []).length >= WATCH_MAX) return 'full';
    write(lane, [...(list[lane] || []), account], t('radar.watch.added', { name: account }));
    return null;
  };
  const unwatch = (lane, name) => write(lane, (list[lane] || []).filter((w) => same(lane, w) !== same(lane, name)), t('radar.watch.removed', { name: bare(name) }));
  return { list, watch, unwatch };
}
