// "Respond for me" on the Radar page: off, dry run or live, one line that says what the choice does,
// and what a dry run would have sent today. Live asks once, because from then on it posts for real.
// The networks and limits stand in the window of the gear.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Pause, Play } from 'lucide-react';
import { engagePause, engageProbe, errReason } from '../../lib/api.js';
import { replyLaneState } from '../../lib/format.js';
import { tCount, useLocale, useT } from '../../lib/i18n.js';
import { useSaveSetting, useSay } from '../../lib/ownerData.js';
import { showToast } from '../AppToast.jsx';
import { INNER_SURFACE, Segmented } from '../ui.jsx';
import { useConfirm } from '../ui/confirm.jsx';
import { BTN_QUIET, TAP_TARGET } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { SOURCE_META } from './RadarFeed.jsx';

const MODES = ['off', 'dry_run', 'live'];
// Replies on these networks go through the queue of posts, where a second switch of the owner's
// (posting.autoApprove.radarReplies) decides whether one goes out unread. The mirror of
// RADAR_AUTO_REPLY_LANES in lib/config.mjs.
export const QUEUED_LANES = ['reddit', 'mastodon', 'bluesky', 'x'];

// posting: the project's settings. runtime: GET /api/engage. lanes: the networks that may answer here.
// ready: those of them that can answer right now.
export default function RespondForMe({ posting, runtime = null, ready = [], onError }) {
  const t = useT();
  const locale = useLocale();
  const say = useSay();
  const confirm = useConfirm();
  const save = useSaveSetting();
  const queryClient = useQueryClient();
  const [sent, setSent] = useState(null); // the choice that is on its way
  const [pausing, setPausing] = useState(false);
  const [open, setOpen] = useState(false);

  const engage = posting?.radar?.engage || {};
  const mode = sent || (MODES.includes(engage.mode) ? engage.mode : 'off');
  const paused = mode !== 'off' && (runtime?.paused ?? engage.paused) === true;
  const own = engage.lanes || {};
  // Where answers go: the networks the owner has switched on in the gear. When none is on yet, all
  // that can answer. A network the owner has switched off stays off.
  const chosen = ready.filter((lane) => own[lane]?.enabled === true);
  const lanes = chosen.length ? chosen : ready;
  const trust = posting?.autoApprove?.radarReplies;
  const trusted = trust?.enabled === true ? trust.lanes || [] : [];
  const going = Object.keys(own).filter((lane) => own[lane]?.enabled === true && replyLaneState(runtime?.lanes?.[lane] || {}) === 'ready' && (!QUEUED_LANES.includes(lane) || trusted.includes(lane)));
  const names = (ids) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(ids.map((id) => t(`radar.source.${id}`)));
  const cap = Number.isFinite(engage.caps?.reply) ? engage.caps.reply : 10;
  const word = (m) => t(`autonomy.engage.mode.${m}`);

  const disarm = { autoApprove: { radarReplies: { ...trust, enabled: false } } };

  const choose = async (next) => {
    if (next === mode) return;
    if (next === 'live') {
      const ok = await confirm({
        title: t('radar.respond.live.title'),
        body: t('radar.respond.live.body', { networks: names(lanes), n: cap }),
        confirmLabel: t('radar.respond.live.go'),
        cancelLabel: t('radar.respond.live.notNow'),
      });
      if (!ok) return;
    }
    // A written network replaces the stored one, so each keeps what it had (its confirmed account).
    const on = Object.fromEntries(lanes.map((lane) => [lane, { ...(own[lane] || {}), enabled: true }]));
    setSent(next);
    const ok = await save({
      radar: { engage: next === 'off' ? { mode: 'off' } : { mode: next, paused: false, lanes: { ...own, ...on } } },
      // Off and dry run promise that nothing goes out, so the switch that sends drafts unread goes too.
      ...(next === 'live' ? { autoApprove: { radarReplies: { ...trust, enabled: true, lanes } } } : trusted.length ? disarm : {}),
    }, {
      done: `${t('autonomy.engage.title')}: ${word(next)}`,
      // Back to live is a step that posts for real, so it asks again instead of standing in a toast.
      undo: mode === 'live' || (next !== 'live' && trusted.length) ? null : {
        radar: { engage: { mode, lanes: { ...own, ...Object.fromEntries(lanes.map((lane) => [lane, own[lane] || { enabled: false }])) } } },
        ...(next === 'live' ? { autoApprove: { radarReplies: { ...trust, enabled: trust?.enabled === true, lanes: trust?.lanes || [] } } } : {}),
      },
    });
    setSent(null);
    // Nothing else checks a network that was just switched on, and none is used before its check.
    if (ok && next !== 'off') Promise.allSettled(lanes.map((lane) => engageProbe(lane))).then(() => queryClient.invalidateQueries({ queryKey: ['engage'] }));
  };

  const pause = async (next) => {
    setPausing(true);
    try {
      await engagePause(next);
      for (const key of ['engage', 'config']) queryClient.invalidateQueries({ queryKey: [key] });
      if (next) showToast({ text: t('radar.pause.toast'), action: { label: t('radar.resume'), onClick: () => pause(false) } });
    } catch (err) { onError?.(errReason(err, t, 'radar.pause.error')); } finally { setPausing(false); }
  };

  // Left over from earlier: the choice says that nothing goes out, but the owner once let drafts on
  // these networks go out unread, and that still stands. Said here, with the way to stop it.
  const stray = mode !== 'live' && !sent && trusted.length > 0;
  const line = stray ? t('radar.respond.stray', { networks: names(trusted) }) : paused ? t('radar.respond.paused')
    : mode === 'off' ? t('radar.respond.off')
      : mode === 'dry_run' ? t('radar.respond.dry')
        : going.length ? t('radar.respond.live', { networks: names(going), n: cap }) : t('radar.respond.live.none');
  const dry = Array.isArray(runtime?.dry) ? runtime.dry : [];
  const pauseWord = t(paused ? 'radar.resume' : 'radar.pause');
  return (
    <section data-respond-for-me="" aria-label={t('autonomy.engage.title')} className={`space-y-2 rounded-xl px-3 py-2.5 ${INNER_SURFACE}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
        <h3 className="text-sm font-bold">{t('autonomy.engage.title')}</h3>
        <Segmented label={t('autonomy.engage.title')} value={mode} onChange={choose} disabled={Boolean(sent)} options={MODES.map((m) => ({ key: m, label: word(m) }))} />
        <p className="min-w-48 flex-1 text-xs text-zinc-600 dark:text-zinc-400">{line}</p>
        {stray ? <button type="button" onClick={() => save(disarm, { done: t('radar.respond.stray.done') })} className={`${BTN_QUIET} ${TAP_TARGET}`}>{t('radar.respond.stray.stop')}</button> : null}
        {mode !== 'off' ? (
          <Tip label={pauseWord}>
            <button type="button" onClick={() => pause(!paused)} disabled={pausing} aria-label={pauseWord} className={`inline-flex shrink-0 items-center justify-center rounded-xl p-1.5 text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 disabled:opacity-50 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-white/5 ${TAP_TARGET}`}>
              {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            </button>
          </Tip>
        ) : null}
      </div>
      {mode === 'dry_run' && dry.length ? (
        <div className="space-y-2">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`inline-flex items-center gap-1 rounded text-xs font-bold text-brand dark:text-brand-light ${TAP_TARGET}`}>
            <ChevronDown size={14} aria-hidden="true" className={`transition motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
            {tCount(t, 'radar.respond.dry.count', dry.length)}
          </button>
          {open ? (
            <ul className="space-y-2">
              {dry.map((a) => {
                const { Icon, color = '' } = SOURCE_META[a.lane] || {};
                return (
                  <li key={a.id} className="rounded-xl bg-white px-3 py-2 dark:bg-zinc-900/60">
                    <p className={`flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400`}>
                      {Icon ? <Icon size={12} aria-hidden="true" className={color} /> : null}
                      <span className="sr-only">{t(`radar.source.${a.lane}`)}</span>
                      {[a.to, a.at ? say.clock(a.at) : null].filter(Boolean).join(', ')}
                    </p>
                    <p className="whitespace-pre-line break-words text-sm">{a.text}</p>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : mode === 'dry_run' && runtime ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('radar.respond.dry.none')}</p> : null}
    </section>
  );
}
