import { useState, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw, AlertCircle, Clock, History, Bot,
  MessageSquareReply, Plus, Loader2, 
  Zap, Eraser, Power,
} from 'lucide-react';
import { useSay } from '../../lib/ownerData.js';
import { openCampaigns, fmtRelative, fmtTime, effectiveRadarSourcesClient, isStaleRadarSourceRow, redditWarmth, signalIsKarma, signalIsPostIdea, signalIsMention, replyLaneState } from '../../lib/format.js';
import { useConfig, useSignals, useAccounts, useEngage, saveConfig, radarTriage, radarTriageBulk, radarRestore, radarTune, radarQueueReply, radarAgentScan, radarAgentStop, radarGeoReset, approvePost, usePendpostHealth, radarFollowupCheck, errAlert } from '../../lib/api.js';
import { INNER_SURFACE, EYEBROW, FilterChip } from '../ui.jsx';
import { BTN_PRIMARY, BTN_QUIET, TAP_TARGET } from '../ui/recipes.js';
import { useConfirm } from '../ui/confirm.jsx';
import { Tip } from '../ui/Tooltip.jsx';
import { useT, tCount } from '../../lib/i18n.js';
import { SignalRow, QueryQualityList, JobRow, SOURCE_META, JOB_OWNED_LANE_REASONS } from './RadarFeed.jsx';
import { GeoStrip, WarmthGauge } from './RadarGeo.jsx';
import { RowMenu } from '../ui/RowMenu.jsx';
import { WATCH_LANES, isAccountName, useWatchlist, watchedOn } from '../../lib/watchlist.js';
import NeedsYou from './NeedsYou.jsx';
import RespondForMe from './RespondForMe.jsx';
import { ConnectModal } from '../ConnectPanel.jsx';
import InfoTip from '../ui/InfoTip.jsx';
import { showToast } from '../AppToast.jsx';
import useRecheck from '../../lib/useRecheck.js';
import { GROUP_CARD } from '../ui/SettingsPanel.jsx';
import { Fold, LaneGlyph } from './ReplyParts.jsx';

// What Radar's two pages do not show (docs/ux/radar-frame.md, "Two tidy pages"). In the gear: the
// search and its last run, the networks it could not reach, "Respond for me", how good each search
// is, the Reddit standing and the AI answers. With `cardKey`: everything that is known about and can
// be done with one find, on the card it always had. Dismissing and watching are durable server
// writes (radar_triage), so a dismissed find never comes back with the next search.
// Which degraded sources have an in-Studio Setup lane to reconnect (needs_scope recovery).
// Instagram authorizes under the `meta` card; hackernews/bluesky/web have no connect path, so a "reconnect" link would dead-end.
const RADAR_SETUP_LANE = { reddit: 'reddit', mastodon: 'mastodon', x: 'x', youtube: 'youtube', nostr: 'nostr', linkedin: 'linkedin', instagram: 'meta' };
const SETUP_LANE_FOR_SOURCE = (id) => RADAR_SETUP_LANE[id] || null;
// H1 (lane honesty, 2026-09-04): the run-outcome reasons an AGENT-ONLY lane row (capabilities
// search:false - x/youtube/linkedin/instagram/quora/nostr/web) carries. lib/writes.mjs stamps the
// job's own reason onto every lane it did not finish, so five lanes of one timed-out job used to
// render as five identical lines. Rows in this class collapse into ONE line per reason.
// J1: the same list is what lets the newest job row OWN its failed run (RadarFeed.jsx exports
// it, so the row and the card can never disagree on which reasons are a run outcome).
const AGENT_LANE_REASONS = JOB_OWNED_LANE_REASONS;
// The connect class: a setup gap, not a run failure - keeps the Setup deep-link as its control.
const CONNECT_ERRORS = ['not_connected', 'needs_scope'];
// H3: bluesky has no Setup card (RADAR_SETUP_LANE above, deliberately); its not_connected line
// connects in a window on this page (ConnectModal), the same one the Settings ledger row opens.
// The lanes an armed radar reply may post to WITHOUT a human read - a mirror of the
// server allow-list (lib/config.mjs RADAR_AUTO_REPLY_LANES), which the validator clamps
// autoApprove.radarReplies.lanes to. Kept client-side like REPLY_LANE_ORDER / ENGAGE_LANES
// (the app never imports repo-root lib/). It is narrower than "reply-capable":
// youtube/nostr can draft replies but never auto-post, so they stay out of the auto-reply
// control and live in the ledger detail instead.
const RADAR_AUTO_REPLY_LANES = ['reddit', 'mastodon', 'bluesky', 'x'];
// Copy-only lanes worth NAMING in the auto-reply strip when connected, so a connected
// account that can only draft (never auto-reply) says so instead of looking eligible.
// The in-line control on a notice line (Connect / Reconnect / rescan): the ONE inline action
// primitive the job row's retry uses too (J4 - same accent token in both themes, 44px tap
// area), disabled while a job runs so a second spend is never one click away.
// Judge round 2 (measured, not estimated): the notice stacks several action lines, and the
// padding trick's 44px box spilled into the NEIGHBOURING line - the upper line's rescan was
// answered at its own centre by the lower line's copy button. So here each line reserves its
// own 44px (NOTICE_LINE min-h-11), the hit box is TAP_TARGET's centred ::after, and the link
// keeps no horizontal padding trick, so the InfoTip "?" beside it keeps its full 44px too.
const NOTICE_LINK = `inline-flex items-center gap-1 rounded-lg font-bold text-brand underline-offset-2 hover:underline disabled:opacity-50 disabled:no-underline dark:text-brand-light ${TAP_TARGET}`;
// One neutral text stop for every notice line (D1, phase 3): a lane the next scan retries on its
// own (engine_failure, rate_limited, an agent-lane run reason) needs nothing from the owner, so
// it never reads in the rose "act now" stop. The only warm signal left is the amber glyph on a
// lane the owner must fix (connect class). Colour is never the sole signal - the copy names the state.
const NOTICE_LINE = 'flex min-h-11 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400';
const NOTICE_GLYPH_QUIET = 'text-zinc-500 dark:text-zinc-400';

export default function RadarMachine({ active = true, campaigns: allCampaigns = [], allClients = false, allSignals = null, onNavigate, onPlace, onNewPost, onOpenPost, cardKey = null }) {
  // A reply becomes a new post, and an archived campaign takes none.
  const campaigns = useMemo(() => openCampaigns(allCampaigns), [allCampaigns]);
  const t = useT();
  const { when } = useSay(fmtTime);
  const queryClient = useQueryClient();
  const { data: config } = useConfig(true);
  const radar = config?.posting?.radar || { enabled: false, competitorsDefault: [], queries: [] };
  const enabled = radar.enabled === true;
  const hasQueries = Array.isArray(radar.queries) && radar.queries.length > 0;
  const [scanning, setScanning] = useState(false);
  const { data: feed } = useSignals(active && enabled, scanning);
  const { data: accounts } = useAccounts();
  const watchlist = useWatchlist(!allClients);
  // Spec 50: "Respond for me". The mode is the owner's INTENT (config); this read carries what
  // is happening right now - the pause flag the header glyph mirrors and how many actions are
  // waiting on Chrome. Absent (route not reachable) simply means neither surface renders.
  const { data: engageRuntime } = useEngage(active && enabled && !allClients);
  const engageMode = config?.posting?.radar?.engage?.mode || 'off';
  const engageArmed = engageMode === 'dry_run' || engageMode === 'live';
  const waitingForChrome = Number(engageRuntime?.waitingForChrome) || 0;
  const confirm = useConfirm();
  const engageLanes = engageRuntime?.lanes || {};
  // Owner complaint (the four-switch deadlock): one click must arm auto-reply for the
  // CONNECTED reply channels, name the rest, and never sit disabled waiting on a probe nobody
  // runs. "Connected" is the ONE readiness judge (lib/format.js replyLaneState, the call the
  // Radar settings make) saying Ready: an engage probe that said ready, or a credential the
  // Setup liveness probe proved (the engine's `credential: 'live'`), NOT the runtime `usable`
  // the old strip gated on (a connected-but-unprobed lane is never `usable` until a probe runs,
  // and nothing auto-probes, so gating on it was the deadlock). Turn-on itself kicks the probe.
  const laneRuntime = (lane) => engageLanes[lane] || {};
  // The reply-capable auto-reply lanes (reddit/mastodon/bluesky, plus x under Enterprise), each
  // rendered with its own live state + one recovering action. Capability truth from the feed:
  // reply===true means it can actually auto-reply here.
  const autoReplyRows = RADAR_AUTO_REPLY_LANES
    .filter((lane) => feed?.capabilities?.[lane]?.reply === true)
    .map((lane) => ({ lane, connected: replyLaneState(laneRuntime(lane)) === 'ready' }));
  // What one click arms: the reply-capable auto-reply lanes that are connected right now.
  const armReplyLanes = autoReplyRows.filter((r) => r.connected).map((r) => r.lane);
  // With no network that can answer, "Respond for me" has nothing to do: the page then leads with the
  // feed, and the "..." menu carries the way to connect one. Never in the all-projects overview.
  const showRespond = !allClients && enabled && (engageArmed || armReplyLanes.length > 0);
  // S5: the scan control must never claim it will use an agent until the probe says live.
  const { data: health } = usePendpostHealth();
  // Spec 41: whether the SCAN control renders no longer depends on credentialed sources at
  // all - the agent researches with its own web tools, so the only question is whether the
  // operator's agent is proven live.
  const agentLive = health?.setup?.agent?.validation?.state === 'live';
  // A comparison page publishes on the operator's OWN site, so drafting one needs both an agent to
  // write it and a long-form lane to file it against. Without a blog the row names that instead of
  // offering a button that could only fail (spec 43 covers making these connectable).
  const canDraftPages = agentLive && ['wordpress', 'ghost'].some((p) => accounts?.[p]?.authenticated);
  const jobs = feed?.jobs || [];
  // A tune run (relevance plan 1e) is not a scan: it finds no signals and reports in the By-search
  // view, so the scan row never shows it. It still holds the one-job lock while it runs.
  const job = jobs.find((j) => j.scope !== 'tune') || null;
  // The suggested-searches loop reads from the newest DISCOVERY scan, not jobs[0]: a geo recheck
  // or a draft-one run lands as jobs[0] and used to shadow the scan's own suggestions (they carry
  // none), leaving the operator with no next move. Discovery scans are scope:'feed' (writes.mjs
  // newJob); geo/draft-one/followup are the side scopes that must never own this, so the newest
  // job that is NOT one of those three is the scan whose suggestions we surface.
  const scanJob = jobs.find((j) => j.scope !== 'geo' && j.scope !== 'draft-one' && j.scope !== 'followup' && j.scope !== 'tune') || null;
  const jobRunning = job?.state === 'running' || jobs.some((j) => j.scope === 'tune' && j.state === 'running');
  // Karma builder: the account's Reddit warmth (cached, from pendpost_health setup). The gauge
  // renders only once warmth is measured; connecting Reddit is the Auto-Antwort lane list's job, not a
  // second nudge here.
  const warmth = redditWarmth(health?.setup);

  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState(null);
  // The AI-answers card's own "Check now": its refusal is said ON the card (the page banner sits
  // far above it), held for the minimum busy time, and a repeated identical refusal is dated.
  const geoCheck = useRecheck();
  const [geoError, setGeoError] = useState(null);

  useEffect(() => { try { localStorage.setItem('pendpost.radar.lastSeen', new Date().toISOString()); } catch { /* storage unavailable - the chip just stays off */ } }, []);

  // Persist the WHOLE radar subtree (read-modify-write, echoing config rev) so a
  // partial write never clobbers a sibling field. saveConfig is the existing config_set.
  const persistRadar = async (nextRadar) => {
    if (!config) return;
    setError(null);
    try {
      await saveConfig(config.rev, { posting: { radar: nextRadar } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
    } catch (err) {
      setError(errAlert(err, t, 'radar.error.save'));
    }
  };

  const onEnable = () => persistRadar({ ...radar, enabled: true });
  const onToggleEnabled = () => persistRadar({ ...radar, enabled: !enabled });

  // Spec 41: Scan now spawns the OPERATOR'S OWN agent, which researches and calls radar_ingest
  // itself. There is no fallback to the keyword engine: a scan that cannot use an agent does
  // not run (S5). The await here can last minutes, so it is NOT what drives the UI - the job
  // row renders from the server's own jobs[], which keeps polling even if this tab reloads.
  // `opts` rides straight into radarAgentScan: {} for the primary, { sources } for a per-lane
  // retry (H1/C9). The primary keeps its bare onScan so an onClick never leaks the event in.
  const runScan = async (opts = {}) => {
    setScanning(true);
    setError(null);
    try {
      await radarAgentScan(opts);
    } catch (err) {
      // Stage 1: the POST now returns as soon as the running job row is saved, and the job row
      // (polled by useSignals) is the source of truth for how the scan goes. Any failure HERE is a
      // failure to START - route it through errAlert so the server's code lands as its own honest
      // line ('in_flight' while a scan visibly runs, 'disabled' when the daily budget is spent,
      // 'not_configured' with no agent connected) instead of a false "scan failed" next to a
      // running job. errAlert also keeps browser network noise ("Load failed") off the surface;
      // the generic scan-failed string stays the final fallback.
      setError(errAlert(err, t, 'radar.error.scan'));
    } finally {
      setScanning(false);
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    }
  };

  const onScan = () => runScan();
  // H1/C9: rescan ONLY the named lanes (b9e8c22 scopes the agent child to them) - the feed
  // notice's "rescan only these sources" and the job row's retry after a timeout both use it.
  const [connectLane, setConnectLane] = useState(null); // a lane that connects in a window here
  const onScanSources = (ids) => runScan(Array.isArray(ids) && ids.length ? { sources: ids } : {});
  const scanBusy = scanning || jobRunning || !hasQueries;

  // The per-card KI-Sichtbarkeit recheck (owner: "scan does it + per-card recheck"). Same spawn
  // path as onScan, scope:'geo' - a cheap check of just the saved buying questions, without a full
  // signal scan. Reuses `scanning` so the shared one-job-per-client guard and the live job row both
  // apply exactly as they do for a normal scan.
  const onGeoRecheck = async () => {
    setScanning(true);
    setGeoError(null);
    const out = await geoCheck.run(async () => {
      try {
        await radarAgentScan({ scope: 'geo' });
        return null;
      } catch (err) {
        // Same as onScan: the geo recheck also returns on row-save now, so the start-refusal
        // code (in_flight / disabled / not_configured) is humanized by errAlert and never
        // collapses into a false "scan failed" - the job row carries the real outcome.
        return errAlert(err, t, 'radar.error.scan');
      }
    });
    setScanning(false);
    queryClient.invalidateQueries({ queryKey: ['radar'] });
    setGeoError(out);
  };
  const geoErrorShown = geoError ? { ...geoError, text: [geoError.text, geoCheck.again].filter(Boolean).join(' ') } : null;

  // WS2: turn a suggested search from a low/zero-yield run into a saved query, reusing the SAME
  // saveConfig query-write the settings editor uses (RadarSearches.jsx). Recognition over recall -
  // the operator adds the search the agent proposed in one click, instead of retyping it.
  const onAddSuggested = async (s) => {
    if (!s || !s.label || !config) return;
    const existing = Array.isArray(radar.queries) ? radar.queries : [];
    const base = String(s.label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'suche';
    const taken = new Set(existing.map((q) => q.id));
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    const query = { id, label: s.label, enabled: true, keywords: Array.isArray(s.keywords) ? s.keywords : [] };
    await persistRadar({ ...radar, queries: [...existing, query] });
  };
  // The agent's refined-search suggestions from the last run, minus any already saved (adding one
  // makes it a query, so it naturally drops from the list - which doubles as the "added" state).
  const existingQueryLabels = new Set((radar.queries || []).map((q) => String(q.label || '').toLowerCase()));
  const suggestions = (Array.isArray(scanJob?.suggestions) ? scanJob.suggestions : [])
    .filter((s) => s && s.label && !existingQueryLabels.has(String(s.label).toLowerCase()));
  // A scan that accepted almost nothing but carried refinements is a THIN scan, not an empty feed:
  // its suggestions must surface even when the feed still shows older signals (before, the chips
  // rendered only in the fully-empty branch, so a thin scan over a non-empty feed was a dead end).
  const scanWasThin = Boolean(scanJob && scanJob.state === 'done' && (scanJob.accepted || 0) < 3);
  // One chip list, reused by the empty state AND the thin-scan row so a suggested search reads the
  // same everywhere (never "active" - adding one saves it as a query and it drops from the list).
  const suggestItems = suggestions.map((s) => {
    const chip = <FilterChip active={false} onClick={() => onAddSuggested(s)} icon={Plus} label={s.label} />;
    return <li key={s.label}>{s.reason ? <Tip label={s.reason}>{chip}</Tip> : chip}</li>;
  });

  // Spec 44: check now whether the authors we replied to have replied back. READ-only - it
  // re-reads our posted replies' threads and stamps an "Author replied" badge on a hit. The
  // 24h sweep does this on its own; this is the on-demand affordance (third-face parity).
  // The result is SAID out loud (owner round 3, point 4): the common outcome is "nothing
  // new", and with no feedback that was indistinguishable from a dead button.
  const onCheckReplies = async () => {
    setChecking(true);
    setError(null);
    setCheckNote(null);
    try {
      const res = await radarFollowupCheck();
      setCheckNote(res?.replied > 0
        ? t('radar.followup.result.replied', { replied: res.replied })
        : t('radar.followup.result.none'));
    } catch (err) {
      setError(errAlert(err, t, 'radar.error.scan'));
    } finally {
      setChecking(false);
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    }
  };

  // S7.3 (radar-reliability 2026-08-31): reset the GEO state - footprint log + derived
  // comparison backlog + dismissed ledger - for THIS client. The recovery for a polluted
  // tenant (rows seeded under another brand), which no config edit can clear because it is
  // state, not config. The entry rides the title row's overflow and asks first (the shared
  // confirm dialog, like the bulk clear), since it drops history no edit brings back. Success
  // speaks through the existing quiet receipt line (checkNote), failure through the existing
  // error surface.
  const onGeoReset = async () => {
    const ok = await confirm({
      title: t('radar.geo.reset.confirm'),
      confirmLabel: t('radar.geo.reset.yes'),
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setCheckNote(null);
    try {
      const res = await radarGeoReset();
      const n = (res?.cleared?.footprint || 0) + (res?.cleared?.comparisonBacklog || 0) + (res?.cleared?.dismissedBacklog || 0);
      setCheckNote(t('radar.geo.reset.done', { n }));
    } catch (err) {
      setError(errAlert(err, t, 'radar.error.save'));
    } finally {
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    }
  };

  const onStop = async () => {
    // Acknowledge immediately: this is the way OUT of something that is spending money, so it
    // must not itself make the operator wait for a round-trip to feel heard.
    setStopping(true);
    try { await radarAgentStop(); } catch { /* the job row carries the outcome either way */ }
    finally { queryClient.invalidateQueries({ queryKey: ['radar'] }); }
  };

  // Dismiss/watch are DURABLE server writes (review #3): radar_triage persists to
  // state.radar, and invalidating ['radar'] refetches the feed - so a dismissed signal
  // stays gone across reload/client-switch (US6) and a watched one stays pinned (US7).
  const triage = async (signal, action, feedback) => {
    setError(null);
    try {
      // signal.clientId is set only in the all-projects overview (App stamps it on
      // each merged signal); it routes the write to that project. Invalidating
      // ['radar'] prefix-matches ['radar', clientId] too, so the merged feed refreshes.
      // `feedback` ('less' | 'more') steers the next agent scan (state.radar.feedback).
      if (feedback) await radarTriage(signal.source, signal.externalId, action, signal.clientId, feedback);
      else await radarTriage(signal.source, signal.externalId, action, signal.clientId);
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    } catch (err) {
      setError(errAlert(err, t, 'radar.error.save'));
    }
  };
  // Undo a dismiss (single or bulk). `dismiss` REMOVES the signal object from the feed, so
  // clearing the seen ledger alone cannot bring it back - we re-insert the exact objects the
  // row held. clientId scopes a foreign-project signal's undo in the all-projects overview.
  const restore = async (list, clientId) => {
    const items = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!items.length) return;
    setError(null);
    try {
      await radarRestore(items, clientId);
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    } catch (err) {
      setError(errAlert(err, t, 'radar.error.save'));
    }
  };
  // "Erledigt" is now ONE tap with no confirm guard (owner ask): the row leaves immediately and
  // a transient toast carries Undo back for a moment (canon forgiveness without a modal). The
  // toast reuses AppToast's action affordance - the same pattern Pause/Resume rides.
  const onDismiss = (signal) => {
    triage(signal, 'dismiss');
    showToast({ text: t('radar.done.toast'), action: { label: t('radar.done.undo'), onClick: () => restore(signal, signal.clientId) } });
  };
  const onWatch = (signal) => triage(signal, signal.watched === true ? 'clear' : 'watch');
  // Steering. "Nicht relevant" (the row's glyph) is Erledigt's one-tap + Undo, plus the signal
  // becomes a not-relevant example for its search and counts toward muting its author (Undo takes
  // both back). "Mehr davon" (overflow) keeps the row and only records the example; a toast confirms it.
  const onLess = (signal) => {
    triage(signal, null, 'less');
    showToast({ text: t('radar.feedback.less.toast'), action: { label: t('radar.done.undo'), onClick: () => restore(signal, signal.clientId) } });
  };
  const onMore = (signal) => {
    triage(signal, null, 'more');
    showToast({ text: t('radar.feedback.more.toast') });
  };
  // Delete a junk-producing search straight from a signal's query chip: the SAME whole-array
  // saveConfig write the Settings editor uses (RadarSearches removeQuery), behind one confirm,
  // then its signals still in the feed leave with it (the existing bulk dismiss; watched rows
  // are pinned on purpose and stay). The feed's Undo toast is not offered: the search is gone.
  const onDeleteQuery = async (id) => {
    const q = (Array.isArray(radar.queries) ? radar.queries : []).find((x) => x && x.id === id);
    if (!q || !config) return;
    const own = (feed?.items || []).filter((s) => s.matchedQuery === id && s.watched !== true);
    const ok = await confirm({
      title: t('radar.query.remove.confirm.title'),
      body: t('radar.query.removeFromFeed.confirm.body', { label: q.label || q.id, n: own.length }),
      confirmLabel: t('radar.query.remove.confirm.confirm'),
      danger: true,
    });
    if (!ok) return;
    await persistRadar({ ...radar, queries: (radar.queries || []).filter((x) => x.id !== id) });
    if (own.length) {
      try {
        await radarTriageBulk(own.map((s) => ({ source: s.source, externalId: s.externalId })), 'dismiss');
      } catch (err) {
        setError(errAlert(err, t, 'radar.bulk.error'));
      }
    }
    queryClient.invalidateQueries({ queryKey: ['radar'] });
  };
  // Bulk "dismiss all shown" (owner ask: "delete all the radar signals currently displayed so I
  // don't have 300+ to work through"). It clears exactly the currently displayed set (the active
  // status + dimension filters), EXCLUDING watched signals - those are pinned on purpose. Unlike
  // one-tap done, a 200-row clear is not one-step re-creatable, so it keeps a single count-named
  // confirm (canon forgiveness), then the same Undo toast restores every dismissed row.
  const [clearingShown, setClearingShown] = useState(false);
  const onClearShown = async (shownSignals) => {
    const clearable = shownSignals.filter((s) => s.watched !== true);
    if (!clearable.length) return;
    const watchedShown = shownSignals.length - clearable.length;
    const ok = await confirm({
      title: tCount(t, 'radar.bulk.confirm.title', clearable.length),
      body: watchedShown ? tCount(t, 'radar.bulk.confirm.bodyWatched', clearable.length, { w: watchedShown }) : t('radar.bulk.confirm.body', { n: clearable.length }),
      confirmLabel: t('radar.bulk.confirm.yes'),
      cancelLabel: t('radar.bulk.confirm.cancel'),
      danger: true,
    });
    if (!ok) return;
    setClearingShown(true);
    setError(null);
    try {
      await radarTriageBulk(clearable.map((s) => ({ source: s.source, externalId: s.externalId })), 'dismiss');
      queryClient.invalidateQueries({ queryKey: ['radar'] });
      showToast({ text: t('radar.bulk.toast', { n: clearable.length }), action: { label: t('radar.done.undo'), onClick: () => restore(clearable) } });
    } catch (err) {
      setError(errAlert(err, t, 'radar.bulk.error'));
    } finally { setClearingShown(false); }
  };

  // Spec 34: queue an approval-gated reply to a signal's external thread. It creates the reply-post
  // and does NOT post; the planner carries it from there.
  //
  // It RETURNS the approval it landed on, and the row must render THAT rather than assume. Since
  // spec 40 §6.7 an owner who enabled auto-reply for this lane gets `approved` back from this very
  // call, and the row used to hard-code an amber "waiting for you" pill over it - a UI telling the
  // operator a human would read something that was already cleared to post on the next tick. The
  // one surface whose whole job is honesty about autonomy cannot be the one that guesses.
  const onQueueReply = async (signal, { campaign, text, parentExternalId }) => {
    const res = await radarQueueReply({ campaign, signalUrl: signal.url, source: signal.source, externalId: signal.externalId, parentExternalId, text, clientId: signal.clientId });
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    queryClient.invalidateQueries({ queryKey: ['radar'] });
    return res && res.approval === 'approved' ? 'approved' : 'pending';
  };

  // Approve a queued Radar draft straight from the card - the SAME distinct-human approval the
  // Freigaben page runs (approvePost), so the loop closes where the operator is reading it rather
  // than in a separate queue. The feed refetch flips signal.draft.approval to 'approved'.
  // A card action (the row's Approve & post button): its refusal belongs AT the card, in the
  // row's own replyError slot, never the page banner - so this deliberately does NOT catch. The
  // caller (SignalRow.approveDraft) already wraps the call and renders the humanized message.
  const onApproveDraft = async (draft, signal) => {
    // The queued reply-post lives in the signal's project; in the all-projects
    // overview signal.clientId routes the approval there (approvePost's 4th arg).
    await approvePost(draft.campaign, draft.postId, undefined, signal?.clientId);
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    queryClient.invalidateQueries({ queryKey: ['radar'] });
  };

  // The auto-post badge's tap: draft THIS signal now, held PENDING for review (the server
  // arms the fence with holdApproval, so the auto-reply policy stands down for exactly this
  // draft). The running row lands in jobs[] and the 3s poll carries the card's busy state;
  // the finished draft arrives as signal.draft on the next feed read.
  const runningDraftOne = jobs.find((j) => j.state === 'running' && j.scope === 'draft-one') || null;
  // A card action (the willAutoPost badge / the failed-draft retry link): its refusal belongs AT
  // the card, not the page banner (issue 7 step 4) - so this deliberately does NOT catch. The
  // caller (SignalRow.runDraftNow) wraps the call and renders the humanized message via errAlert.
  const onDraftNow = async (signal) => {
    await radarAgentScan({ scope: 'draft-one', target: { source: signal.source, externalId: signal.externalId }, clientId: signal.clientId });
    queryClient.invalidateQueries({ queryKey: ['radar'] });
  };

  // All-projects overview: the merged, project-stamped feed from App replaces the
  // single active client's items. Everything downstream (stats, filters, grouping,
  // the SignalRow badge) derives from `signals`, so the whole pipeline is reused
  // unchanged; only the per-client control strips (scan/jobs/GEO) are hidden below.
  const signals = allClients && Array.isArray(allSignals) ? allSignals : (feed?.items || []); // dismissed signals are dropped server-side
  // Spec 44: the "check replies" affordance only appears once there is a posted answer whose
  // thread could have a reply - no posted answers, no button (never a dead control). A
  // copy-posted marker counts too: the 24h sweep and the on-demand check both read those
  // markers back, so hiding the control on a copy-only workspace would hide a real ability.
  const hasPostedReplies = signals.some((s) => s.replied || s.authorReplied || s.copyPosted);
  // S1 glyph state 3 ("checked, no reply yet"): the newest follow-up check stamp across the
  // feed, joined server-side as replied.lastCheckedTs / copyPosted.lastCheckedTs off the
  // engine-owned radarFollowup. 0 = never checked (the idle tooltip stays); a stamp flips
  // the tooltip to "Zuletzt geprüft {time}" so a forced check has a visible outcome even
  // when it found nothing. State 4 (author replied) is the feed badge's job.
  const lastFollowupCheck = signals.reduce((acc, s) => Math.max(
    acc,
    Date.parse(s.replied?.lastCheckedTs || '') || 0,
    Date.parse(s.copyPosted?.lastCheckedTs || '') || 0,
  ), 0);
  // S5: a compact stats summary derived from the feed - zero new collection. Now the counts are
  // FILTERS (a filter bar above the list), not a dead header line. Actionable = worth a move now
  // (reply / comparison-page); watched = pinned. Null when off/empty so nothing renders.
  // "Answered" = threads pendpost's loop has already spoken into: a posted reply, the author
  // answering back, or a copy draft written for hand-posting.
  // queryLabel: the saved-search's human label for a matchedQuery id (the raw id never reaches
  // the screen - humanize machine labels). One helper, reused by the options, the strip + the row.
  const queryLabelOf = (id) => (radar.queries || []).find((q) => q && q.id === id)?.label || id;
  // "By search" groups: one bucket per saved search (plus a "no search" bucket for agent-ingested
  // signals carrying no matchedQuery), most-signals-first so the noisiest query leads. Grouped
  // over the whole LIVE feed, not the filtered view - the point is each query's real volume.
  // Each group also carries its search's precision counters and the tuner's lines (relevance plan
  // 1d/1e); a saved search with a tuner line but no signal in the feed right now still gets its row,
  // so a proposal is never unreachable.
  const tuneProposals = feed?.tune?.proposals || [];
  const tuneLog = (feed?.tune?.log || []).filter((e) => e && e.auto === true);
  const byQueryGroups = (() => {
    const map = new Map();
    const groupOf = (id) => {
      let g = map.get(id);
      if (!g) {
        g = { id, label: id === '__none__' ? t('radar.byQuery.none') : queryLabelOf(id), tunable: id !== '__none__', signals: [], stats: feed?.queryStats?.[id] || null, proposals: [], tuned: [] };
        map.set(id, g);
      }
      return g;
    };
    for (const s of signals) groupOf(s.matchedQuery || '__none__').signals.push(s);
    const saved = new Set((radar.queries || []).map((q) => q && q.id));
    for (const p of tuneProposals) if (saved.has(p.queryId)) groupOf(p.queryId).proposals.push(p);
    // The newest three auto-applied changes per search: enough to undo a surprise, never a log.
    for (const e of [...tuneLog].reverse()) {
      if (!saved.has(e.queryId)) continue;
      const g = groupOf(e.queryId);
      if (g.tuned.length < 3) g.tuned.push(e);
    }
    return [...map.values()].sort((a, b) => b.signals.length - a.signals.length);
  })();
  const onTuneAction = async (action, id) => {
    await radarTune(action, action === 'undo' ? { logId: id } : { proposalId: id });
    queryClient.invalidateQueries({ queryKey: ['radar'] });
    // An applied or undone change rewrote the saved searches.
    queryClient.invalidateQueries({ queryKey: ['config'] });
  };
  // The networks this project's scans cover (WP6): the EFFECTIVE set - Setup-card flags +
  // auto-ready connected lanes - mirroring the server derivation, so the header can never
  // promise a scan the brief does not make.
  const scanGlyphs = effectiveRadarSourcesClient(radar, feed?.capabilities, accounts, feed?.sources, config?.posting?.skippedPlatforms);
  // Per-source scan degrades (rate_limited / needs_scope / engine_failure): the source
  // glyphs only convey CONNECT status, so a scan that a source refused is otherwise invisible.
  // Surface it as one quiet notice above the feed - what failed, why (plain reason), and the
  // one move that recovers (reconnect for needs_scope; the others are transient / server-side).
  // Non-fatal by construction: the other sources' signals still render (P9), so this never
  // blocks the feed. Per-client (feed.sources is the active client's), hidden in the overview.
  // H2 (lane honesty, 2026-09-04): only lanes in the EFFECTIVE scan set (scanGlyphs above -
  // the same derivation the header and RadarSearches use) can degrade here. A standing row for
  // a lane the operator flagged scan:false, or never connected, is a lane no scan was ever
  // asked to reach; reporting it on the feed made the panel say "Reddit: not connected" over
  // a scan set that never included Reddit.
  const searched = scanGlyphs.filter((id) => feed?.sources?.[id]?.ok === true && !Number.isNaN(Date.parse(feed.sources[id].at)));
  const degradedSources = (!allClients && feed?.sources && typeof feed.sources === 'object')
    ? Object.entries(feed.sources)
        .filter(([id, v]) => v && v.ok === false && SOURCE_META[id] && scanGlyphs.includes(id))
        // `detail` carries the engine's raw underlying error text (D1) - it survives as the
        // tooltip on the notice, never bare on the row. `partial` marks a lane that half
        // delivered (D6/D8): items landed AND a degrade was recorded, so the notice must not
        // read as a total outage.
        .map(([id, v]) => ({
          id,
          error: v.error || 'engine_failure',
          scope: v.scope || null,
          detail: typeof v.detail === 'string' && v.detail ? v.detail : null,
          partial: v.partial === true,
          // Radar 2.0 step 3: a lane that is limited by design (Reddit without an app: degraded) or
          // paused on purpose (X at its monthly read cap) says so, not "unreachable".
          degraded: v.degraded === true,
          // H6: WHEN the row was earned (R5 stamps `at` on every write) and whether it is too
          // old to act on - 48h, the client mirror of the server rule. A stale row reads muted
          // ("last tried 3 days ago"), never as a live failure.
          at: typeof v.at === 'string' && !Number.isNaN(Date.parse(v.at)) ? v.at : null,
          stale: isStaleRadarSourceRow(v),
        }))
    : [];
  // H1: split the degrade rows by lane class. Agent-only lanes (capabilities search:false) that
  // carry a run-outcome reason collapse into ONE line per reason ("Agent research on X, YouTube:
  // time limit reached"); every other row keeps its own line. `sourceName` is the localized
  // platform label the notice lines already used.
  const sourceName = (id) => t(`radar.source.${id}`);
  const isAgentLaneRow = (d) => feed?.capabilities?.[d.id]?.search === false && AGENT_LANE_REASONS.includes(d.error);
  // H6: a stale group and a fresh group never share a line (one reads muted, one halted); the
  // stale line names the newest attempt among its lanes.
  const agentLaneGroups = Object.values(degradedSources.filter(isAgentLaneRow).reduce((acc, d) => {
    const key = `${d.error}|${d.stale ? 'stale' : 'fresh'}`;
    if (!acc[key]) acc[key] = { key, error: d.error, stale: d.stale, ids: [], at: null };
    acc[key].ids.push(d.id);
    if (d.at && (!acc[key].at || d.at > acc[key].at)) acc[key].at = d.at;
    return acc;
  }, {}));
  const laneRows = degradedSources.filter((d) => !isAgentLaneRow(d));
  // J1 (fresh-eyes 2026-09-04): ONE failed run was narrated twice - the red job row ("It ran too
  // long", "Scan again") AND a grey card line ("Agent research on X, YouTube: time limit
  // reached", "Rescan only these sources"), two differently worded retries for one event. The
  // newest job row OWNS its failed run: a group whose reason is that job's own reason, and whose
  // rows were stamped by that job (or carry no stamp - writes.mjs stamps them as the job ends),
  // leaves the card and rides the row's reason line + its one lane-scoped retry (C9 narrowing,
  // now for every owned reason: a lane that delivered never spends twice). A group from an
  // OLDER run (stamped before this job started - H6 stale) or with a different reason stays on
  // the card, which keeps the invariant: the outcome is narrated exactly once, with exactly one
  // retry naming its lanes, whichever surface owns it.
  const jobOwnsLanes = !!job && (job.state === 'failed' || job.partial === true) && JOB_OWNED_LANE_REASONS.includes(job.reason);
  const ownedByJob = (g) => jobOwnsLanes && g.error === job.reason
    && (!g.at || !job.startedAt || Number.isNaN(Date.parse(job.startedAt)) || Date.parse(g.at) >= Date.parse(job.startedAt));
  const jobLaneIds = agentLaneGroups.filter(ownedByJob).flatMap((g) => g.ids);
  const cardAgentLaneGroups = agentLaneGroups.filter((g) => !ownedByJob(g));
  // Judge round 2 (data honesty): the card's "Unreachable in the last scan" heading is a claim
  // about a scan, so it shows only when a scan actually tried a lane and failed - a fresh run
  // failure (stale rows say "last tried ..." themselves). A never-connected lane is a setup gap,
  // not a failure: its own line already says "Not connected", and before any scan ran the
  // heading would contradict the empty state below it.
  const failedInLastScan = cardAgentLaneGroups.some((g) => !g.stale)
    || laneRows.some((d) => !d.stale && d.error !== 'not_connected');
  const onRetryJob = () => (jobLaneIds.length ? onScanSources(jobLaneIds) : onScan());
  // Final judge: the heading is a claim about lanes a scan tried. When it shows, a never-connected
  // lane (a setup gap, not a failure) moves out from under it.
  const gapLaneRows = failedInLastScan ? laneRows.filter((d) => d.error === 'not_connected') : [];
  const headedLaneRows = failedInLastScan ? laneRows.filter((d) => d.error !== 'not_connected') : laneRows;
  // One notice line per lane row; the rows a scan tried sit in the headed card, the
  // never-connected setup gaps in a card of their own (outside the heading's claim).
  const renderLaneRow = ({ id, error, detail, partial, stale, at, degraded }) => {
    const paused = error === 'paused';
    const connectClass = CONNECT_ERRORS.includes(error) || degraded === true;
    return (
      <p key={id} className={NOTICE_LINE}>
        {stale
          ? <History size={12} className={NOTICE_GLYPH_QUIET} aria-hidden="true" />
          : <AlertCircle size={12} className={connectClass ? 'text-amber-700 dark:text-amber-500' : NOTICE_GLYPH_QUIET} aria-hidden="true" />}
        {/* L4: a source that NEVER had credentials is not "expired" - not_connected
            says so plainly and the same Setup deep-link reads "Connect", while
            needs_scope keeps its expired/reconnect copy. D1: when the engine kept the
            underlying error text it rides as the tooltip (the raw words survive
            without widening the row); D6: a half-delivered lane says "Partial:" so a
            recorded degrade next to real items reads as such. */}
          <Tip label={detail}>
            <span className={detail ? 'cursor-help' : undefined}>
              {partial ? `${t('radar.source.partial')} ` : ''}
              {stale && at
                ? t('radar.source.stale', { platform: sourceName(id), time: fmtRelative(at) })
                : error === 'not_connected'
                  ? t('radar.source.notConnected', { platform: sourceName(id) })
                  : paused
                    ? t('radar.source.paused', { platform: sourceName(id) })
                    : degraded
                      ? t('radar.source.degraded.limited', { platform: sourceName(id) })
                      : t(`radar.source.degraded.${error === 'needs_scope' || error === 'rate_limited' ? error : 'engine_failure'}`, { platform: sourceName(id) })}</span>
          </Tip>
        {paused ? null : connectClass && (id === 'bluesky' || SETUP_LANE_FOR_SOURCE(id)) ? (
          // Bluesky has no Setup card: its two values are asked for in a window right here.
          <button type="button" onClick={() => (id === 'bluesky' ? setConnectLane(id) : onNavigate?.('setup', SETUP_LANE_FOR_SOURCE(id)))} className={NOTICE_LINK}>
            {t(error === 'not_connected' || degraded ? 'radar.source.notConnected.connect' : 'radar.source.degraded.reconnect')}
          </button>
        ) : (
          // No Setup lane to send the operator to (or a run failure): the one move
          // left is another pass over exactly this lane.
          <button type="button" onClick={() => onScanSources([id])} disabled={scanBusy} className={NOTICE_LINK}>
            {t('radar.source.retry')}
          </button>
        )}
      </p>
    );
  };
  // One row renderer, reused by the primary list and the collapsed older group.
  // The title row's scan tools show for one project, on Discovered, with the beta on.
  const scanTools = !allClients && enabled;
  // Radar's own overflow entries, folded into the app's "..." menu (R1). The kill switch sits at
  // feature altitude here, not as a loud link beside the primary Scan. The GEO reset shows only
  // when there IS GEO state to drop (footprint log or comparison backlog), never an entry that
  // resets nothing. The auto-reply entry shows only while no reply channel exists: the
  // Auto-Antwort card then has nothing to turn on, so this leads to where lanes get connected.
  const hasGeoState = Boolean(feed?.geo?.footprint?.length || feed?.geo?.comparisonBacklog?.length);
  const pageMenuItems = scanTools ? [
    hasGeoState && { key: 'geo-reset', label: t('radar.geo.reset'), Icon: Eraser, run: onGeoReset },
    !showRespond && { key: 'auto-reply', label: t('radar.engage.auto.setup'), Icon: Zap, run: () => onPlace?.('engage') },
    { key: 'radar-off', label: t('radar.disable'), Icon: Power, run: onToggleEnabled },
  ].filter(Boolean) : [];
  // "Watch" beside the author: one project at a time, on the networks a watched account can be kept for.
  const watchProps = (s) => {
    if (allClients || !WATCH_LANES.includes(s.source) || !isAccountName(s.source, s.author)) return {};
    const on = watchedOn(watchlist.list, s.source, s.author);
    return { accountWatched: on, onWatchAccount: () => (on ? watchlist.unwatch(s.source, s.author) : watchlist.watch(s.source, s.author)) };
  };
  const renderRow = (s) => {
    // Karma builder: a warm-up-query signal is a karma item; if it points at a subreddit
    // (not a thread) it is a POST IDEA the operator submits by hand, so it has no reply path.
    const isKarma = signalIsKarma(s, radar);
    const isPostIdea = isKarma && signalIsPostIdea(s);
    const isMention = signalIsMention(s, radar);
    const signalKey = `${s.source} ${s.externalId}`;
    // Issue 7 step 3: the card's own outcome for a draft-one attempt that already settled and
    // failed, with no draft to show for it - derived locally from the feed's own jobs[] (already
    // ordered newest-first, so .find naturally picks the newest matching job).
    const draftFailed = !s.draft && jobs.some((j) => j.scope === 'draft-one' && j.target === signalKey && j.state === 'failed');
    // `grouped` = this row is the LEAD of a duplicate-group; the group wrapper owns the card
    // chrome (border + padding) so the "Also on" strip lands INSIDE the same boundary, and the
    // lead renders bare to avoid a card-in-a-card.
    return (
      <SignalRow key={signalKey} signal={s} accounts={accounts} watched={s.watched === true} replyIncapable={feed?.capabilities?.[s.source]?.reply !== true || isPostIdea} copyCapable={feed?.capabilities?.[s.source]?.copyDraft === true} isKarma={isKarma} isPostIdea={isPostIdea} isMention={isMention} campaigns={campaigns} radarReplies={config?.posting?.autoApprove?.radarReplies} draftMinScore={Number.isFinite(radar.drafting?.minScore) ? radar.drafting.minScore : 30} queryLabel={(id) => (radar.queries || []).find((q) => q && q.id === id)?.label || id} queryOf={allClients ? null : (id) => (radar.queries || []).find((q) => q && q.id === id) || null} onDeleteQuery={allClients ? null : onDeleteQuery} onQueueReply={onQueueReply} onApproveDraft={onApproveDraft} onDismiss={onDismiss} onLess={onLess} onMore={onMore} onWatch={onWatch} {...watchProps(s)} onNavigate={onNavigate} onNewPost={onNewPost} onOpenPost={onOpenPost} onDraftNow={onDraftNow} draftingNow={runningDraftOne?.target === signalKey} draftFailed={draftFailed} agentBusy={jobRunning} agentReady={agentLive} t={t} />
    );
  };

  // The pieces, each named once: this page shows them, and `part` hands the machine's side (searching,
  // networks, "Respond for me", what a login needs) to Radar's gear.
  // Connected: look at exactly this network again, so the notice goes away by itself.
  const connectWindow = connectLane ? <ConnectModal lane={connectLane} onClose={() => setConnectLane(null)} onConnected={() => { setConnectLane(null); onScanSources([connectLane]); }} /> : null;
  const statusLine = !allClients && enabled ? (() => {
        const ns = feed?.nextScan;
        const armedTimes = ns
          ? [ns.agent, ns.keyword]
              .filter((x) => x?.armed && x.at)
              .map((x) => Date.parse(x.at))
              .filter((n) => !Number.isNaN(n))
          : [];
        const nextAt = armedTimes.length ? new Date(Math.min(...armedTimes)) : null;
        // Budget honesty (A12/F2): when the agent's paid budget is spent, the next-scan
        // fragment SAYS so instead of a bare clock - but only when the claimed time IS the
        // agent's clock (a keyword scan owes no budget). The scan is never hidden: the
        // stated time falls in the new budget window, so the claim stays true.
        const budgetSpent = Boolean(
          ns?.agent?.armed
          && Number.isFinite(ns.agent.budget) && Number.isFinite(ns.agent.spent)
          && ns.agent.spent >= ns.agent.budget,
        );
        const nextIsAgent = Boolean(nextAt && ns?.agent?.at && Date.parse(ns.agent.at) === nextAt.getTime());
        // L7 (UI half): the run the budget just counted may still be RUNNING - saying
        // "Budget aufgebraucht" beside its own live job row reads as a contradiction (the
        // JobRow already communicates the run), so while a job runs the fragment stays the
        // plain clock. When the spent phrase does show, it is the one quiet link to the
        // budget setting - the single move that changes the number, no new UI surface.
        const showBudget = Boolean(budgetSpent && nextIsAgent && nextAt && !jobRunning);
        const fragments = [
          feed?.lastScan ? t('radar.lastResult', { time: fmtRelative(feed.lastScan) }) : null,
          Number.isFinite(feed?.lastProduced?.drafted) ? t('radar.lastResult.drafted', { n: feed.lastProduced.drafted }) : null,
          nextAt && !showBudget ? t('radar.nextScan', { time: fmtTime(nextAt.toISOString()) }) : null,
        ].filter(Boolean);
        return (fragments.length || showBudget) ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {fragments.join(' · ')}
            {showBudget ? (
              <>
                {fragments.length ? ' · ' : ''}
                <button type="button" onClick={() => onPlace?.('gear')} className={`font-bold text-brand hover:underline dark:text-brand-light ${TAP_TARGET}`}>
                  {t('radar.nextScan.budgetSpent', { time: fmtTime(nextAt.toISOString()) })}
                </button>
              </>
            ) : null}
          </p>
        ) : null;
      })() : null;
  const gauge = enabled && warmth ? (
        <WarmthGauge warmth={warmth} t={t} />
      ) : null;
  const said = <>
{error ? (
        <div className="flex items-center gap-2 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 ring-1 ring-red-500/20 dark:text-red-300">
          <AlertCircle size={15} aria-hidden="true" />
          <p role="alert">{error.text}</p>
          <InfoTip label={error.raw} />
        </div>
      ) : null}
      {checkNote ? (
        // The check-replies receipt: quiet text, not a toast - it answers "did the click do
        // anything", and a status role so a screen reader hears it too.
        <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
          <MessageSquareReply size={13} aria-hidden="true" />
          {checkNote}
        </p>
      ) : null}
  </>;
  // From "1 finding reported" to that person: the gear closes and Discovered shows them.
  const onFind = (keys) => { const key = keys.find((k) => signals.some((s) => `${s.source} ${s.externalId}` === k)); return key ? () => onPlace?.(`find:${key}`) : null; };
  const jobRow = !allClients ? (
            <JobRow job={job} queries={radar.queries || []} onStop={onStop} stopping={stopping} t={t} onNavigate={onNavigate} onFind={onFind} onRetry={onRetryJob} retryBusy={scanBusy} laneNames={jobLaneIds.map(sourceName)} />
          ) : null;
  const notices = <>
{!allClients && feed?.judgeHealth === 'not_configured' ? <p role="status" className={NOTICE_LINE}><AlertCircle size={12} className={NOTICE_GLYPH_QUIET} aria-hidden="true" /><span>{t('radar.judge.notConfigured')}</span></p> : null}
          {/* r5 (final2 judge): the never-connected lanes get their OWN card. A hairline inside
              the headed card still read as "unreachable in the last scan" to the eye. */}
          {cardAgentLaneGroups.length || laneRows.length ? (
            <div role="status" className="space-y-2">
              {cardAgentLaneGroups.length || headedLaneRows.length ? (
              <div className={`space-y-1 rounded-xl px-4 py-2.5 ${INNER_SURFACE}`}>
                {failedInLastScan ? <span className={`block ${EYEBROW}`}>{t('radar.source.card.title')}</span> : null}
                {cardAgentLaneGroups.map(({ key, error, ids, stale, at }) => (
                  <p key={`agent-${key}`} className={NOTICE_LINE}>
                    {/* H6: a stale group is old news - the History glyph + "last tried" say so; a
                        row with no usable stamp keeps its reason copy. D1: a fresh group is neutral
                        too, because the next scan retries it without the owner. */}
                    {stale
                      ? <History size={12} className={NOTICE_GLYPH_QUIET} aria-hidden="true" />
                      : <AlertCircle size={12} className={NOTICE_GLYPH_QUIET} aria-hidden="true" />}
                    <span>
                      {stale && at
                        ? t('radar.source.agentLane.stale', { platforms: ids.map(sourceName).join(', '), time: fmtRelative(at) })
                        : t('radar.source.agentLane', { platforms: ids.map(sourceName).join(', '), reason: t(`radar.source.agentLane.reason.${error}`) })}
                    </span>
                    <button type="button" onClick={() => onScanSources(ids)} disabled={scanBusy} className={NOTICE_LINK}>
                      {t('radar.source.agentLane.retry')}
                    </button>
                  </p>
                ))}
                {headedLaneRows.map(renderLaneRow)}
              </div>
              ) : null}
              {gapLaneRows.length ? (
                <div className={`space-y-1 rounded-xl px-4 py-2.5 ${INNER_SURFACE}`}>
                  {gapLaneRows.map(renderLaneRow)}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Continuous improvement: a thin scan (accepted < 3) that still carried refinements
              surfaces them right here, above a populated feed - the empty state already shows them,
              so this closes the gap where a thin scan over older signals had no next move. */}
          {scanWasThin && suggestItems.length ? (
            <div className={`space-y-1.5 rounded-xl p-3 ${INNER_SURFACE}`}>
              <p className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">{t('radar.empty.suggest.title')}</p>
              <ul className="flex flex-wrap gap-1.5">{suggestItems}</ul>
            </div>
          ) : null}
  </>;
  const geoStrip = <GeoStrip geo={feed?.geo} t={t} canDraftPages={canDraftPages} onNavigate={onNavigate} onGeoRecheck={onGeoRecheck} geoBusy={scanning || jobRunning} geoError={geoErrorShown} agentLive={agentLive} />;
  const scanButton = <>
            {agentLive ? (
              <Tip label={hasQueries ? t('radar.scan.tip') : t('radar.scanNeedsQuery')}>
                <button type="button" onClick={onScan} disabled={scanning || jobRunning || !hasQueries} className={`${BTN_PRIMARY} ${TAP_TARGET}`}>
                  <RefreshCw size={14} className={scanning || jobRunning ? 'animate-spin' : ''} aria-hidden="true" />
                  {scanning || jobRunning ? t('radar.scanning') : t('radar.scanNow')}
                </button>
              </Tip>
            ) : (
              <button type="button" onClick={() => onNavigate?.('setup', 'agent')} className={`${BTN_PRIMARY} ${TAP_TARGET}`}>
                <Bot size={14} aria-hidden="true" />
                {t('radar.scan.connectFirst')}
              </button>
            )}
  </>;
  const checkFollowups = hasPostedReplies ? (
              <Tip label={lastFollowupCheck
                ? t('radar.followup.lastChecked', { time: fmtRelative(new Date(lastFollowupCheck).toISOString()) })
                : t('radar.followup.check.tip')}
              >
                <button type="button" onClick={onCheckReplies} disabled={checking} aria-label={t('radar.followup.check')} className={`inline-flex items-center justify-center rounded-xl p-1.5 text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 disabled:opacity-50 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-white/5 ${TAP_TARGET}`}>
                  {checking
                    ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    : <MessageSquareReply size={14} aria-hidden="true" />}
                </button>
              </Tip>
            ) : null;
  const quality = <QueryQualityList groups={byQueryGroups} onTune={(id) => onPlace?.(id ? `radar:${id}` : 'gear')} onDismissAll={onClearShown} onTuneAction={onTuneAction} clearing={clearingShown} t={t} />;
  if (cardKey) return <ol data-radar-card="">{signals.filter((s) => `${s.source} ${s.externalId}` === cardKey).map((s) => renderRow(s))}</ol>;
  if (allClients) return null;
  const more = pageMenuItems.filter((i) => i.key !== 'auto-reply');
  return (
    <section className={`space-y-3 p-4 ${GROUP_CARD}`} aria-label={t('radar.one.machine')}>
      {connectWindow}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-bold">{t('radar.one.machine')}</h3>
        {enabled ? <>{checkFollowups}{scanButton}{more.length ? <RowMenu items={more} label={t('radar.more')} stopPropagation={false} /> : null}</> : <button type="button" onClick={onEnable} className={BTN_QUIET}>{t('radar.disabled.enable')}</button>}
      </div>
      {said}
      {enabled ? (
        <>
          {statusLine}
          {jobRow}
          {notices}
          {searched.length ? (
            <ul aria-label={t('radar.two.networks')} className="grid text-[13px]">
              {searched.map((id) => <li key={id} className="flex min-h-8 min-w-0 items-center gap-2.5"><LaneGlyph lane={id} /><span className="min-w-0 flex-1 truncate">{sourceName(id)}</span><span className="shrink-0 text-xs tabular-nums text-zinc-600 dark:text-zinc-400">{t('radar.two.searched', { at: when(feed.sources[id].at) })}</span></li>)}
            </ul>
          ) : null}
          {showRespond ? <RespondForMe posting={config?.posting} runtime={engageRuntime} ready={armReplyLanes} onError={setError} /> : null}
          {/* Answers that go out through the owner's Chrome wait for it: one line, never one per answer. */}
          {waitingForChrome > 0 ? <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400"><Clock size={12} aria-hidden="true" />{t('radar.feed.waitingChrome', { n: waitingForChrome })}</p> : null}
          <NeedsYou enabled={engageArmed} machineOnly t={t} />
          {byQueryGroups.length ? <Fold words={t('radar.one.quality')}>{quality}</Fold> : null}
          {gauge}
          {feed?.geo ? geoStrip : null}
        </>
      ) : null}
    </section>
  );
}
