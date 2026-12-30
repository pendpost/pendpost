// One button for everything about campaigns: which ones the planner shows, a new one, hide, archive
// and bring back. Archiving asks only when a platform already holds a post, because that post goes
// out whatever the plan says; everything else has an Undo in its toast.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Check, ChevronDown, Eye, EyeOff, RotateCcw, TriangleAlert } from 'lucide-react';
import { setCampaignActive, setCampaignInternal } from '../lib/api.js';
import { activeCampaigns, prettyCampaign } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { humanizeAction, laneLabel } from '../lib/failureCopy.js';
import { archiveAskText, archivedText, bringBackText, laneList } from '../lib/campaignWords.js';
import { UNDO_MS } from '../lib/useMoves.js';
import { showToast } from './AppToast.jsx';
import CampaignForm from './CampaignForm.jsx';
import { LINE_AMBER, LINE_BUTTON } from './ClashLine.jsx';
import { Popover, PopoverContent, PopoverTrigger } from './ui/Popover.jsx';
import { Switch } from './ui/Switch.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { TAP_TARGET } from './ui/recipes.js';
import { FIELD_SURFACE } from './ui/tokens.js';

const ROW = `flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2.5 text-left text-sm transition hover:bg-zinc-900/5 dark:hover:bg-white/5`;
const GLYPH = `${TAP_TARGET} grid h-8 w-8 shrink-0 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-700 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-200`;
const openCount = (c) => (c.posts || []).filter((p) => p.derivedState !== 'posted' && p.status !== 'posted').length;

// "stop the video" where it is one: YouTube holds nothing else.
const stopKey = (held) => (held.length > 1 ? 'camp.archiveStopN' : held[0]?.lanes?.join() === 'youtube' ? 'camp.archiveStopVideo' : 'camp.archiveStop');

// A failed archive names what stood in the way: a platform that said no, or a video it alone holds.
function failText(err, t, held) {
  const lanes = (err?.lanes || []).map(laneLabel).join(', ');
  if (err?.error === 'only_copy_on_platform' && lanes) return { text: t('camp.onlyCopy', { lanes }), raw: err.message };
  if (err?.off?.length && err.title) return { text: t('camp.stopHalf', { title: err.title, off: err.off.map(laneLabel).join(', '), lanes: laneLabel(err.platform) }), raw: err.message };
  if (held?.length && err?.code !== 'stale_write') return { text: t('camp.stopFailed', { lanes: err?.platform ? laneLabel(err.platform) : laneList(held) }), raw: err?.message };
  return humanizeAction(err, t, { fallbackKey: 'camp.failed' });
}

export function useCampaignActions({ filter, onFilter }) {
  const t = useT();
  const queryClient = useQueryClient();
  const refresh = () => Promise.all(['plans', 'slots', 'calendar'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  const guard = async (work, held = null) => {
    try { return await work(); } catch (err) { showToast({ kind: 'error', ...failText(err, t, held) }); return null; } finally { refresh(); }
  };
  const bringBack = (c) => guard(async () => {
    const r = await setCampaignActive(c.id, true);
    showToast({ text: bringBackText(r, prettyCampaign(c.id), t), action: { label: t('cal.undo'), onClick: () => { archive(c); } }, duration: UNDO_MS });
    return r;
  });
  const archive = (c, { held = null, ...opts } = {}) => guard(async () => {
    const r = await setCampaignActive(c.id, false, opts);
    if (filter === c.id) onFilter('active');
    showToast({ text: archivedText(r, prettyCampaign(c.id), t), action: { label: t('cal.undo'), onClick: () => { bringBack(c); } }, duration: UNDO_MS });
    return r;
  }, held);
  const check = (c) => guard(() => setCampaignActive(c.id, false, { check: true }));
  const hide = (c, internal) => guard(async () => {
    await setCampaignInternal(c.id, internal);
    if (internal && filter === c.id) onFilter('active');
    showToast({ text: t(internal ? 'camp.toast.hidden' : 'camp.toast.visible', { name: prettyCampaign(c.id) }), action: { label: t('cal.undo'), onClick: () => { hide(c, !internal); } }, duration: UNDO_MS });
    return true;
  });
  return { bringBack, archive, check, hide };
}

// `manage` is off in the "All projects" view: a campaign belongs to one project, so there it only
// filters.
export default function CampaignMenu({ campaigns, filter, onFilter, showInternal, onShowInternal, manage = true, open, onOpenChange }) {
  const t = useT();
  const [asking, setAsking] = useState(null); // { id, pausing, stillScheduled }
  const [folded, setFolded] = useState(true);
  const [busy, setBusy] = useState(null);
  const { bringBack, archive, check, hide } = useCampaignActions({ filter, onFilter });
  const shown = activeCampaigns(campaigns).filter((c) => showInternal || !c.internal);
  const archived = campaigns.filter((c) => c.active === false);
  const hasInternal = campaigns.some((c) => c.internal);
  const label = filter === 'active' ? t('camp.active') : filter === 'all' ? t('camp.all') : prettyCampaign(filter);
  const short = filter === 'active' ? t('camp.activeShort') : filter === 'all' ? t('camp.allShort') : label;
  const close = () => onOpenChange(false);
  const pick = (id) => { onFilter(id); close(); };
  const work = async (id, fn) => { setBusy(id); try { return await fn(); } finally { setBusy(null); } };

  const askArchive = (c) => work(c.id, async () => {
    const r = await check(c);
    if (!r) return;
    if (r.stillScheduled.length) { setAsking({ id: c.id, ...r }); return; }
    if (await archive(c)) close();
  });
  const doArchive = (c, stopScheduled) => work(c.id, async () => {
    if (await archive(c, stopScheduled ? { stopScheduled: true, held: asking.stillScheduled } : {})) { setAsking(null); close(); }
  });

  return (
    <Popover open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) { setAsking(null); setFolded(true); } }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('camp.button', { name: label })}
          className={`${TAP_TARGET} flex h-8 max-w-[14rem] items-center gap-1.5 rounded-xl px-2.5 text-xs font-bold max-sm:max-w-[7.5rem] max-sm:gap-1 max-sm:px-2 ${FIELD_SURFACE}`}
        >
          <span className="min-w-0 truncate"><span className="sm:hidden">{short}</span><span className="max-sm:hidden">{label}</span></span>
          <ChevronDown size={14} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={t('camp.title')}
        className="grid max-h-[var(--radix-popover-content-available-height)] w-[22rem] grid-cols-[minmax(0,1fr)] max-w-[calc(100vw-1rem)] gap-1 overflow-y-auto p-2"
      >
        {manage ? <div className="p-1"><CampaignForm onDone={pick} useLabel={t('camp.show')} /></div> : null}
        <div role="radiogroup" aria-label={t('camp.title')} className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          {[['active', t('camp.active')], ['all', t('camp.all')]].map(([key, text]) => (
            <button key={key} type="button" role="radio" aria-checked={filter === key} onClick={() => pick(key)} className={ROW}>
              <Check size={15} className={`shrink-0 text-brand dark:text-brand-light ${filter === key ? '' : 'invisible'}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate font-medium">{text}</span>
            </button>
          ))}
          {shown.length ? <div role="separator" className="mx-2 my-1 h-px bg-zinc-900/10 dark:bg-white/10" /> : null}
          {shown.map((c) => {
            const name = prettyCampaign(c.id);
            const n = openCount(c);
            return (
              <div key={`${c.clientId || ''}/${c.id}`} className="grid grid-cols-[minmax(0,1fr)] gap-1">
                <div className="flex items-center gap-1">
                  <button type="button" role="radio" aria-checked={filter === c.id} onClick={() => pick(c.id)} className={`${ROW} flex-1`}>
                    <Check size={15} className={`shrink-0 text-brand dark:text-brand-light ${filter === c.id ? '' : 'invisible'}`} aria-hidden="true" />
                    <span className={`min-w-0 flex-1 line-clamp-2 py-1 font-medium leading-snug ${c.internal ? 'italic text-zinc-500 dark:text-zinc-400' : ''}`}>{name}</span>
                    <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400" aria-label={t(n === 1 ? 'camp.planned.one' : 'camp.planned', { n })}>{n}</span>
                  </button>
                  {manage ? (
                    <>
                      <Tip label={t(c.internal ? 'camp.unhide' : 'camp.hide')}>
                        <button type="button" disabled={busy === c.id} aria-label={`${t(c.internal ? 'camp.unhide' : 'camp.hide')}: ${name}`} onClick={() => work(c.id, () => hide(c, !c.internal))} className={GLYPH}>
                          {c.internal ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                        </button>
                      </Tip>
                      <Tip label={t('camp.archive')}>
                        <button type="button" disabled={busy === c.id} aria-label={`${t('camp.archive')}: ${name}`} onClick={() => askArchive(c)} className={GLYPH}>
                          <Archive size={15} aria-hidden="true" />
                        </button>
                      </Tip>
                    </>
                  ) : null}
                </div>
                {asking?.id === c.id ? (
                  <div role="alert" className={`${LINE_AMBER} mb-1`} data-archive-ask="">
                    <span className="flex basis-full items-center gap-2"><TriangleAlert size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0">{archiveAskText(asking, t)}</span></span>
                    <button type="button" disabled={busy === c.id} onClick={() => doArchive(c, false)} className={LINE_BUTTON}>{t('camp.archiveAnyway')}</button>
                    <button type="button" disabled={busy === c.id} onClick={() => doArchive(c, true)} className={LINE_BUTTON}>{t(stopKey(asking.stillScheduled))}</button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {hasInternal ? (
          <div className="flex min-h-11 items-center gap-2 px-2.5 text-xs font-medium">
            <span className="flex-1">{t('camp.showInternal')}</span>
            <Switch checked={showInternal} onChange={onShowInternal} ariaLabel={t('camp.showInternal')} />
          </div>
        ) : null}
        {manage && archived.length ? (
          <div className="grid gap-0.5">
            <button type="button" aria-expanded={!folded} onClick={() => setFolded((v) => !v)} className={`${ROW} text-xs font-medium`}>
              <Archive size={14} className="shrink-0" aria-hidden="true" />
              <span className="flex-1">{t('camp.archiveFolded', { n: archived.length })}</span>
              <ChevronDown size={14} className={`shrink-0 transition ${folded ? '' : 'rotate-180'}`} aria-hidden="true" />
            </button>
            {folded ? null : archived.map((c) => (
              <div key={c.id} className="flex min-h-11 items-center gap-2 pl-8 pr-1 text-sm">
                <span className="min-w-0 flex-1 truncate text-zinc-600 dark:text-zinc-300">{prettyCampaign(c.id)}</span>
                <button type="button" disabled={busy === c.id} aria-label={`${t('camp.bringBack')}: ${prettyCampaign(c.id)}`} onClick={() => work(c.id, () => bringBack(c))} className={LINE_BUTTON}>
                  <RotateCcw size={13} aria-hidden="true" /> {t('camp.bringBack')}
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
