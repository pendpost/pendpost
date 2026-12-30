import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, Plus, Trash2, ChevronUp, ChevronDown, CornerUpLeft, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useAssets, useActiveClient, createPost } from '../lib/api.js';
import KeptLines from './KeptLines.jsx';
import { useKeptText } from '../lib/useKeptText.js';
import { useT } from '../lib/i18n.js';
import { openCampaigns, fmtFull } from '../lib/format.js';
import { INNER_SURFACE, EYEBROW, PLATFORM_META, DISABLED_PRIMARY, FIELD, FIELD_MULTILINE } from './ui.jsx';
import { showToast } from './AppToast.jsx';
import { CharCounter, useLint, LintPanel, VideoPicker } from './Composer.jsx';
import ClientBand from './ClientBand.jsx';
import CampaignField from './CampaignField.jsx';
import { SlotField, SlotLines, savedToast, useSlotSchedule } from './SlotSchedule.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { useConfirm } from './ui/confirm.jsx';
import InfoTip from './ui/InfoTip.jsx';
import { humanizeAction } from '../lib/failureCopy.js';

// X's default post limit; the account's own (accounts.x.postLimit) comes in as a prop.
const X_LIMIT = 280;
const X_ONLY = ['x'];
const DEFAULT_GAP_MIN = 2; // "2 scheduler ticks of headroom" so the fail-closed reply chain can thread.

let keySeq = 0;
const newTweet = (text = '') => ({ key: `tw-${(keySeq += 1)}`, text, mediaPath: '', gapMin: DEFAULT_GAP_MIN });

// Allocate deterministic, collision-free ids for a whole thread: a `txt<N>` base
// (matching suggestPostId's text prefix) plus `-2`, `-3`, ... for the replies,
// chosen so that EVERY id in the thread is free within the campaign. Computed once
// per save run and reused on retry, so a partial failure never double-creates.
export function allocateThreadIds(campaignPosts, count) {
  const used = new Set((campaignPosts || []).map((p) => p.id));
  for (let n = 1; n < 100000; n += 1) {
    const base = `txt${n}`;
    const ids = Array.from({ length: count }, (_, i) => (i === 0 ? base : `${base}-${i + 1}`));
    if (ids.every((id) => !used.has(id))) return ids;
  }
  // Unreachable in practice; keep it total.
  const base = `txt${used.size + 1}`;
  return Array.from({ length: count }, (_, i) => (i === 0 ? base : `${base}-${i + 1}`));
}

// Absolute publish time per tweet: the opener at openerAt, each reply cumulatively
// offset by its (>=1 min) gap. Monotonic by construction, so a reply can never be
// scheduled before its parent (the engine is fail-closed on the parent's xPostId).
export function tweetTimes(openerAt, tweets) {
  if (!openerAt) return tweets.map(() => null);
  const base = new Date(openerAt).getTime();
  if (Number.isNaN(base)) return tweets.map(() => null);
  let acc = 0;
  return tweets.map((tw, i) => {
    if (i > 0) acc += Math.max(1, Math.round(Number(tw.gapMin) || 0));
    return new Date(base + acc * 60000).toISOString();
  });
}

// One editable tweet card. Owns its own live brand-lint (one useLint per row, since
// hooks cannot run in a loop in the parent) and reports the error severity up so the
// parent can warn before a linted tweet stalls the whole chain at publish.
function TweetRow({
  index, tweet, isOpener, time, assets, assetsDir, disabled, xMax = X_LIMIT,
  canMoveUp, canMoveDown, onText, onMedia, onGap, onMoveUp, onMoveDown, onRemove, onLint,
}) {
  const t = useT();
  const lint = useLint(tweet.text, 'x');
  const hasError = Boolean(lint?.findings?.some((f) => f.severity === 'error'));
  // Report the row's error state up whenever the lint result settles, so the parent
  // can warn before a linted tweet stalls the whole chain at publish.
  useEffect(() => { onLint(tweet.key, hasError); }, [onLint, tweet.key, hasError]);
  const len = tweet.text.length;
  const over = len > xMax;
  return (
    <div className={`space-y-2 rounded-2xl p-3 ${INNER_SURFACE}`}>
      <div className="flex items-center justify-between gap-2">
        <p className={`flex items-center gap-1.5 ${EYEBROW}`}>
          {isOpener ? null : <CornerUpLeft size={12} aria-hidden="true" />}
          {isOpener ? t('threadComposer.opener', { n: index + 1 }) : t('threadComposer.reply', { n: index + 1 })}
        </p>
        <div className="flex items-center gap-1">
          <Tip label={t('threadComposer.moveUp')}>
            <button type="button" onClick={onMoveUp} disabled={disabled || !canMoveUp} aria-label={t('threadComposer.moveUp')} className="rounded-lg p-1.5 text-zinc-600 transition hover:bg-zinc-200/60 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
              <ChevronUp size={15} aria-hidden="true" />
            </button>
          </Tip>
          <Tip label={t('threadComposer.moveDown')}>
            <button type="button" onClick={onMoveDown} disabled={disabled || !canMoveDown} aria-label={t('threadComposer.moveDown')} className="rounded-lg p-1.5 text-zinc-600 transition hover:bg-zinc-200/60 disabled:opacity-30 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
              <ChevronDown size={15} aria-hidden="true" />
            </button>
          </Tip>
          <Tip label={t('threadComposer.removeTweet')}>
            <button type="button" onClick={onRemove} disabled={disabled || isOpener} aria-label={t('threadComposer.removeTweet')} className="rounded-lg p-1.5 text-zinc-600 transition hover:bg-red-500/10 hover:text-red-600 disabled:opacity-30 dark:text-zinc-400">
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </Tip>
        </div>
      </div>

      <textarea
        value={tweet.text}
        onChange={(e) => onText(e.target.value)}
        disabled={disabled}
        rows={isOpener ? 4 : 3}
        placeholder={t('threadComposer.tweetPlaceholder')}
        className={`${FIELD_MULTILINE} w-full resize-y leading-relaxed`}
        aria-label={isOpener ? t('threadComposer.opener', { n: index + 1 }) : t('threadComposer.reply', { n: index + 1 })}
      />
      <div className="flex items-center justify-between gap-3">
        <VideoPicker assets={assets} assetsDir={assetsDir} value={tweet.mediaPath} onChange={onMedia} />
        <CharCounter id={`thread-count-${tweet.key}`} len={len} max={xMax} over={over} />
      </div>
      <div aria-live="polite"><LintPanel lint={lint} /></div>

      {!isOpener ? (
        <div className="flex items-center gap-2">
          <label className={EYEBROW} htmlFor={`thread-gap-${tweet.key}`}>{t('threadComposer.gapLabel')}</label>
          <input
            id={`thread-gap-${tweet.key}`}
            type="number"
            min={1}
            value={tweet.gapMin}
            onChange={(e) => onGap(e.target.value)}
            disabled={disabled}
            className={`${FIELD} w-24 tabular-nums`}
          />
          {time ? <span className="text-[11px] text-zinc-600 dark:text-zinc-400">{fmtFull(time)}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

// Compose a whole X thread (opener + ordered replies) as one artifact, then save it
// as N draft posts chained by xReplyTo. Single-column, X-only; a thread is NOT a new
// entity - just existing posts linked by the existing xReplyTo field.
export default function ThreadComposer({ campaigns = [], seed, onClose, onSaved, onDirtyChange, accounts = null, resume }) {
  const t = useT();
  // The account's X post limit (25,000 with long posts, else 280); loading or never probed = 280.
  const xMax = accounts?.x?.postLimit ?? X_LIMIT;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { activeClient } = useActiveClient();
  const { data: assetsData } = useAssets(true);
  const assets = useMemo(() => assetsData?.assets || [], [assetsData]);
  const assetsDir = assetsData?.dir || '';

  const offered = openCampaigns(campaigns);
  const [campaign, setCampaign] = useState(offered[0]?.id || '');
  // The opener's time: the next free slot until he picks one. The replies follow it by their gaps.
  const slot = useSlotSchedule({ campaign, platforms: X_ONLY });
  const [tweets, setTweets] = useState(() => [newTweet(seed?.text || '')]);
  const [error, setError] = useState(null);
  const [lintErrors, setLintErrors] = useState({});
  // A frozen save run so a partial failure retries the SAME ids/text and never
  // double-creates: { ids, items:[{id, payload}], saved:Set }.
  const runRef = useRef(null);
  const [runState, setRunState] = useState(null); // { total, saved:[ids], failed:{id,text,raw}|null }
  const [busy, setBusy] = useState(false);

  const campaignPosts = useMemo(() => campaigns.find((c) => c.id === campaign)?.posts || [], [campaigns, campaign]);
  const times = useMemo(() => tweetTimes(slot.shown, tweets), [slot.shown, tweets]);
  const anyLintError = Object.values(lintErrors).some(Boolean);
  const xMeta = PLATFORM_META.x;

  const reportLint = useCallback((key, hasError) => {
    setLintErrors((prev) => (prev[key] === hasError ? prev : { ...prev, [key]: hasError }));
  }, []);

  const patchTweet = (i, patch) => setTweets((prev) => prev.map((tw, idx) => (idx === i ? { ...tw, ...patch } : tw)));
  const move = (i, dir) => setTweets((prev) => {
    const j = i + dir;
    if (j < 0 || j >= prev.length) return prev;
    const next = prev.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const removeAt = (i) => setTweets((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== i)));
  const addTweet = () => setTweets((prev) => [...prev, newTweet('')]);

  const isDirty = tweets.length > 1 || tweets.some((tw) => tw.text.trim() || tw.mediaPath) || Boolean(slot.picked);

  // Keep the thread while it is unsaved, the way the post form does (lib/useKeptText.js).
  const start = () => { setTweets([newTweet('')]); slot.set(null); };
  const kept = useKeptText({
    kind: 'thread',
    client: activeClient?.id,
    form: { campaign, scheduledIso: slot.picked, tweets: tweets.map(({ text, mediaPath, gapMin }) => ({ text, mediaPath, gapMin })) },
    typed: tweets.length > 1 || tweets.some((tw) => tw.text.trim() || tw.mediaPath),
    fresh: Boolean(seed?.text),
    resume,
    apply: ({ values: v }) => {
      if (offered.some((c) => c.id === v.campaign)) setCampaign(v.campaign);
      setTweets(v.tweets.map((tw) => ({ ...newTweet(''), ...tw })));
      slot.set(v.scheduledIso && Date.parse(v.scheduledIso) > Date.now() ? v.scheduledIso : null);
    },
    clear: start,
  });

  // Report to App's project-switch guard (lib/clientSwitchGuard.js): 'kept' = no question, true =
  // this browser does not keep texts. A frozen run (runState) is already saved.
  const dirtyState = isDirty && !runState ? (kept.failed ? true : 'kept') : false;
  useEffect(() => {
    if (!onDirtyChange) return undefined;
    onDirtyChange(dirtyState);
    return () => onDirtyChange(false);
  }, [dirtyState, onDirtyChange]);

  const requestClose = async () => {
    if (busy) return;
    if (dirtyState === true) {
      const ok = await confirm({
        title: t('threadComposer.leaveTitle'),
        body: t('threadComposer.leaveConfirm'),
        confirmLabel: t('threadComposer.leaveDiscard'),
        danger: true,
      });
      if (!ok) return;
    }
    onClose();
  };

  // Validate the LIVE tweets before freezing a run. Returns an error string or null.
  const validate = () => {
    if (!campaign) return t('threadComposer.errorNoCampaign');
    if (!tweets.length) return t('threadComposer.emptyError');
    for (let i = 0; i < tweets.length; i += 1) {
      const tw = tweets[i];
      if (!tw.text.trim() && !tw.mediaPath) return t('threadComposer.errorEmptyTweet', { n: i + 1 });
      if (tw.text.length > xMax) return t('threadComposer.over280Error', { n: i + 1, max: xMax });
      if (i > 0) {
        const gap = Math.round(Number(tw.gapMin));
        if (!Number.isFinite(gap) || gap < 1) return t('threadComposer.gapWarning', { n: i + 1 });
      }
    }
    return null;
  };

  const save = async () => {
    setError(null);
    // Build (freeze) the run once; retries reuse it and skip already-saved ids.
    if (!runRef.current) {
      const invalid = validate();
      if (invalid) { setError(invalid); return; }
      const ids = allocateThreadIds(campaignPosts, tweets.length);
      if (!slot.toSend) { setError(t('composer.error.noSchedule')); return; }
      const items = tweets.map((tw, i) => {
        const hasMedia = Boolean(tw.mediaPath);
        return {
          id: ids[i],
          post: {
            id: ids[i],
            type: hasMedia ? 'video' : 'text',
            platforms: ['x'],
            scheduledAt: slot.toSend,
            caption: tw.text,
            path: hasMedia ? tw.mediaPath : undefined,
            xReplyTo: i > 0 ? ids[i - 1] : undefined,
          },
        };
      });
      runRef.current = { items, tweets, openerAt: slot.picked, saved: new Set() };
    }

    const run = runRef.current;
    setBusy(true);
    setRunState({ total: run.items.length, saved: [...run.saved], failed: null });
    try {
      for (const item of run.items) {
        if (run.saved.has(item.id)) continue;
        try {
          const i = run.items.indexOf(item);
          // The opener's slot is known once it is saved; each reply stands its gap after that.
          const post = i === 0 ? item.post : { ...item.post, scheduledAt: tweetTimes(run.openerAt, run.tweets)[i] };
          // eslint-disable-next-line no-await-in-loop
          const res = await createPost(campaign, post);
          if (i === 0) run.openerAt = res?.post?.scheduledAt || run.openerAt;
          run.saved.add(item.id);
          setRunState({ total: run.items.length, saved: [...run.saved], failed: null });
        } catch (err) {
          // Stop on first failure: never create a child of a failed parent (an
          // orphan reply that would wait for a tweet that does not exist).
          setRunState({ total: run.items.length, saved: [...run.saved], failed: { id: item.id, ...humanizeAction(err, t, { fallbackKey: 'error.action' }) } });
          setError(t('threadComposer.partialSaved', { saved: run.saved.size, total: run.items.length }));
          return;
        }
      }
      // Full success.
      const openerId = run.items[0].id;
      await slot.saveKept(run.openerAt, { campaign, id: openerId });
      const toast = savedToast(slot, run.openerAt, t);
      if (toast) showToast(toast);
      runRef.current = null;
      kept.saved();
      onSaved?.(campaign, openerId);
      onClose();
    } finally {
      // One invalidate covers every exit (full success or partial): any drafts that
      // WERE created must show up in the planner immediately.
      queryClient.invalidateQueries({ queryKey: ['plans'] });
      setBusy(false);
    }
  };

  const abandonRun = () => { runRef.current = null; setRunState(null); setError(null); };

  const failed = runState?.failed;

  return (
    <div className="mx-auto w-full max-w-3xl">
      <header className="mb-4 flex items-center gap-3">
        <Tip label={t('threadComposer.back')}>
          <button type="button" onClick={requestClose} aria-label={t('threadComposer.back')} className="rounded-xl bg-zinc-200/60 p-2 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:hover:bg-zinc-700/60">
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        </Tip>
        <div>
          <p className={EYEBROW}>{t('threadComposer.eyebrow')}</p>
          <h2 className="font-display text-lg font-bold">{t('threadComposer.title')}</h2>
        </div>
        <div className="ml-auto"><ClientBand client={activeClient} /></div>
      </header>

      <div className="space-y-4">
        <KeptLines kept={kept} textOf={(row) => row.values.tweets[0]?.text} />
        {/* Thread-level controls: campaign, opener schedule, and the locked X lane. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label className={EYEBROW} htmlFor="thread-campaign">{t('composer.field.campaign')}</label>
            <CampaignField id="thread-campaign" value={campaign} onChange={setCampaign} campaigns={offered} disabled={Boolean(runState)} className={`${FIELD} w-full`} />
          </div>
          <div className="space-y-1.5">
            <SlotField slot={slot} campaign={campaign} platforms={X_ONLY} label={t('threadComposer.openerSchedule')} triggerClassName={`${FIELD} w-full`} />
          </div>
          <div className="space-y-1.5">
            <span className={EYEBROW}>{t('threadComposer.lane')}</span>
            <div className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-bold ${INNER_SURFACE}`}>
              {xMeta ? <xMeta.Icon size={14} className={xMeta.color} aria-hidden="true" /> : null}
              {xMeta?.label || 'X'}
            </div>
          </div>
        </div>

        <SlotLines slot={slot} campaign={campaign} />

        {/* The thread: stacked tweet cards with X-style connectors. */}
        <div className="space-y-0">
          {tweets.map((tw, i) => (
            <div key={tw.key}>
              {i > 0 ? <div className="mx-auto h-4 w-px bg-zinc-300 dark:bg-zinc-600" aria-hidden="true" /> : null}
              <TweetRow
                xMax={xMax}
                index={i}
                tweet={tw}
                isOpener={i === 0}
                time={times[i]}
                assets={assets}
                assetsDir={assetsDir}
                disabled={Boolean(runState)}
                canMoveUp={i > 0}
                canMoveDown={i < tweets.length - 1}
                onText={(v) => patchTweet(i, { text: v })}
                onMedia={(v) => patchTweet(i, { mediaPath: v })}
                onGap={(v) => patchTweet(i, { gapMin: v })}
                onMoveUp={() => move(i, -1)}
                onMoveDown={() => move(i, 1)}
                onRemove={() => removeAt(i)}
                onLint={reportLint}
              />
            </div>
          ))}
        </div>

        {!runState ? (
          <button type="button" onClick={addTweet} className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-zinc-300 py-2.5 text-sm font-bold text-zinc-500 transition hover:border-brand hover:text-brand dark:border-zinc-700 dark:text-zinc-400">
            <Plus size={16} aria-hidden="true" /> {t('threadComposer.addTweet')}
          </button>
        ) : null}

        {/* A brand-lint error would block that lane at publish and stall the whole
            fail-closed chain - warn (non-blocking, matching the composer's advisory lint). */}
        {anyLintError && !runState ? (
          <p className="flex items-start gap-1.5 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" /> {t('threadComposer.lintErrorWarning')}
          </p>
        ) : null}

        {/* Save-run status: per-tweet saved/failed after a partial failure. */}
        {runState ? (
          <ul className="space-y-1 rounded-xl bg-zinc-500/5 p-3 text-xs">
            {runState.saved.map((id) => (
              <li key={id} className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-300">
                <CheckCircle2 size={13} aria-hidden="true" /> {t('threadComposer.tweetSaved', { id })}
              </li>
            ))}
            {failed ? (
              <li className="flex items-start gap-1.5 text-red-600 dark:text-red-300">
                {/* One plain sentence; the server's own line rides the "?" beside it. */}
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <InfoTip label={failed.raw}>{t('threadComposer.tweetFailed', { id: failed.id, msg: failed.text })}</InfoTip>
              </li>
            ) : null}
          </ul>
        ) : null}

        {error ? <p role="alert" className="rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300">{error}</p> : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          {runState && failed ? (
            <button type="button" onClick={abandonRun} className="rounded-xl px-3.5 py-2 text-sm font-bold text-zinc-500 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
              {t('threadComposer.editAgain')}
            </button>
          ) : (
            <button type="button" onClick={requestClose} className="rounded-xl px-3.5 py-2 text-sm font-bold text-zinc-500 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
              {t('composer.cancel')}
            </button>
          )}
          <button type="button" onClick={save} disabled={busy} className={`flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-sm font-bold text-white shadow-lg shadow-brand/20 transition hover:bg-brand/90 dark:bg-brand-light dark:text-zinc-900 ${DISABLED_PRIMARY}`}>
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
            {busy && runState
              ? t('threadComposer.creatingProgress', { done: runState.saved.length, total: runState.total })
              : failed
                ? t('threadComposer.retry')
                : t('threadComposer.save', { count: tweets.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
