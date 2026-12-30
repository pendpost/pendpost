// What "Respond for me" may do in this project: the networks it answers on, when a reply is drafted at
// all, and how many a scan writes. It stands in the window of the Radar gear. Off, dry run and live
// are chosen on the Radar page itself.
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { HelpCircle, AlertCircle } from 'lucide-react';
import { useConfig, useAccounts, useEngage, useActiveClient, saveConfig, fetchConfig, engageProbe, errAlert } from '../../lib/api.js';
import { useT } from '../../lib/i18n.js';
import { replyLaneState } from '../../lib/format.js';
import { FIELD, FIELD_ERR } from '../ui.jsx';
import { BTN_QUIET, TAP_TARGET } from '../ui/recipes.js';
import LaneReadinessLine from './LaneReadinessLine.jsx';
import { QUEUED_LANES } from './RespondForMe.jsx';
import { ToggleRow, Switch } from '../ui/Switch.jsx';
import { Select } from '../ui/Select.jsx';
import { Tip } from '../ui/Tooltip.jsx';
import InfoTip from '../ui/InfoTip.jsx';

// The radar-reply trust scope (owner Q2: moved from posting.radar.autoReply into
// posting.autoApprove.radarReplies).
const RADAR_REPLIES_DEFAULT = { enabled: false, lanes: [], requireLintClean: true };
// Spec 50: "Respond for me". The owner's INTENT lives in config (posting.radar.engage);
// what is actually true right now comes from GET /api/engage. Two objects on purpose, so
// no control ever has an undefined middle: the switch shows intent, the state line reality.
const ENGAGE_DEFAULT = { mode: 'off', paused: false, lanes: {} };
// Every Radar source engage can act on (spec 50 §7.2, ENGAGE_CAPABILITIES). The runtime read
// is authoritative when it answers; this constant keeps the list honest before it does (and
// while the engine route is not reachable), so the owner never sees an empty platform list.
const ENGAGE_LANES = ['reddit', 'mastodon', 'bluesky', 'hackernews', 'x', 'youtube', 'nostr', 'linkedin', 'instagram', 'quora'];
// A small label + house-tooltip pair (keyboard/SR reachable), matching Settings' fields.
function TipLabel({ label, tip }) {
  const t = useT();
  return (
    <span className="flex items-center gap-1.5 text-sm font-medium">
      {label}
      <Tip label={tip}>
        <button type="button" aria-label={t('settings.fieldHelp', { field: label })} className={`rounded text-zinc-500 transition hover:text-zinc-600 dark:text-zinc-400 dark:hover:text-zinc-300 ${TAP_TARGET}`}>
          <HelpCircle size={12} aria-hidden="true" />
        </button>
      </Tip>
    </span>
  );
}

// S2 PLATFORM ROW (spec 50 §4). One platform: the switch carries the owner's INTENT, the
// state line under the name carries what is actually happening plus the ONE control that
// fixes it. Never two controls, never a dimmed switch standing in for a state: the switch is
// disabled exactly while the platform cannot act (checking / not logged in / no credential /
// account unconfirmed / wrong account) and stays live and truthful in Ready and Cooling down
// (a cool-down is temporary; the owner's intent for after it is still theirs to set).
// The state line sits on its own line under the name so the ~30% longer German strings fit.
// A platform the owner can switch: its readiness (the ONE judge, lib/format.js replyLaneState)
// is Ready or Cooling down. The same word the state line under it shows.
const laneActionable = (runtime) => ['ready', 'cooling_down'].includes(replyLaneState(runtime));
// r5: the platform list is ONE list sorted by that same word (usable first, then what the owner
// can fix, then the unknowns), each row saying its own word. The old "Not available (n)" fold
// held rows that were only "Not checked yet", so its title disagreed with its rows.
const LANE_STATE_ORDER = ['ready', 'cooling_down', 'no_credential', 'not_logged_in', 'wrong_account', 'confirm_handle', 'not_checked', 'checking'];
const laneRank = (runtime) => {
  const i = LANE_STATE_ORDER.indexOf(replyLaneState(runtime));
  return i === -1 ? LANE_STATE_ORDER.length : i;
};

function PlatformRow({ lane, label, intent, runtime, clientName, onToggle, onNavigate, onRefresh }) {
  const handle = intent.handle || runtime.handle || '';
  // The state line + its one recovering action is the shared LaneReadinessLine (same mapping the
  // Radar auto-reply strip renders). The row keeps only the per-lane intent Switch, disabled
  // exactly while the platform cannot act (and live in Cooling down, whose intent is still the
  // owner's to set for after it clears).
  return (
    <div className="flex items-start gap-4 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-sm font-medium">{label}</span>
          {handle ? <span className="text-xs text-zinc-500 dark:text-zinc-400">@{handle}</span> : null}
        </span>
        <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
          <LaneReadinessLine lane={lane} label={label} runtime={runtime} clientName={clientName} onNavigate={onNavigate} onRefresh={onRefresh} />
        </span>
      </span>
      <span className="pt-0.5">
        <Switch
          checked={intent.enabled === true}
          disabled={!laneActionable(runtime)}
          onChange={(next) => onToggle(lane, next)}
          ariaLabel={label}
        />
      </span>
    </div>
  );
}

export default function RespondSettings({ onNavigate }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: config } = useConfig(true);
  const { data: accounts } = useAccounts();
  const { data: engageRuntime } = useEngage(Boolean(config));
  const { activeClient } = useActiveClient();

  const [radarReplies, setRadarReplies] = useState(RADAR_REPLIES_DEFAULT);
  const [engage, setEngage] = useState(ENGAGE_DEFAULT);
  // The value a failed save attempted: the control KEEPS it (the owner's choice is not
  // silently reverted under them) and Retry sends exactly that value again.
  const [engagePending, setEngagePending] = useState(null);
  const [engageError, setEngageError] = useState(null);
  const [draftMax, setDraftMax] = useState('20');
  const [draftMaxError, setDraftMaxError] = useState(null);
  const [error, setError] = useState(null);

  const radar = config?.posting?.radar || {};
  // S7 drafting policy (radar engagement engine): the DRAFT threshold + per-scan cap,
  // shipped defaults mirrored from the engine (lib/radar drafting {minScore:30, maxPerRun:20}).
  const drafting = radar.drafting || {};
  const draftMinScore = Number.isFinite(drafting.minScore) ? drafting.minScore : 30;
  const draftMaxPerRun = Number.isInteger(drafting.maxPerRun) ? drafting.maxPerRun : 20;
  // #42: drafting.enabled defaults ON (engine RADAR_DEFAULTS); only an explicit false is off.
  const draftingEnabled = drafting.enabled !== false;

  useEffect(() => {
    if (!config) return;
    setRadarReplies({ ...RADAR_REPLIES_DEFAULT, ...(config.posting.autoApprove?.radarReplies || {}) });
    setEngage({ ...ENGAGE_DEFAULT, ...(config.posting.radar?.engage || {}), lanes: { ...(config.posting.radar?.engage?.lanes || {}) } });
    setEngagePending(null);
    setEngageError(null);
    const mpr = config.posting.radar?.drafting?.maxPerRun;
    setDraftMax(String(Number.isInteger(mpr) ? mpr : 20));
    setDraftMaxError(null);
  }, [config?.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['config'] });
    queryClient.invalidateQueries({ queryKey: ['autonomy'] });
  };
  // What a PLATFORM VERB (Check again, Yes/No, Resume now) has to do after the engine has
  // answered: pull both reads the row is drawn from. `engage` is the state line and the switch;
  // `config` is where the rev lives, and a rev left stale here is what refused the owner's next
  // save with "config changed since you read it". Awaited, so the row's busy flag outlives the
  // refetch and the line the owner is looking at is never the pre-verb one.
  const refreshEngage = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['engage'] }),
    queryClient.invalidateQueries({ queryKey: ['config'] }),
    queryClient.invalidateQueries({ queryKey: ['autonomy'] }),
  ]);
  // ONE config write for this whole card, with the stale-rev retry those same verbs make
  // necessary: they move the config under the cached rev, so a refusal for that reason is an
  // artefact of our own reads and never the owner's problem. Re-read the rev, send exactly the
  // same value once more, and only speak up if the second attempt fails too.
  const writeConfig = (set) => saveConfig(config.rev, set).catch((err) => {
    if (err?.code !== 'stale_write') throw err;
    return fetchConfig().then((fresh) => saveConfig(fresh.rev, set));
  });
  // Spec 50 S1: read-modify-write the WHOLE engage object (the autoReply pattern), so a
  // mode change never clobbers the platform list and vice versa. On a refusal the control
  // KEEPS the attempted value and the row shows one line with Retry, which re-sends exactly
  // that value - the owner never has to remember what they picked.
  const saveEngage = (next, trust = null) => {
    if (!config) return;
    setEngage(next);
    setEngageError(null);
    writeConfig({ posting: { radar: { engage: next }, ...(trust ? { autoApprove: { radarReplies: trust } } : {}) } })
      .then(() => { setEngagePending(null); invalidate(); })
      .catch((err) => { setEngagePending({ next, trust }); setEngageError(errAlert(err, t, 'autonomy.engage.error.save')); });
  };
  const toggleEngageLane = (lane, next) => {
    // While live, a network of the post queue also needs the owner's word that its replies go out
    // unread; without it the switch would say "on" and every reply would wait for a click.
    const others = (radarReplies.lanes || []).filter((l) => l !== lane);
    const lanes = next === true ? [...others, lane] : others;
    saveEngage({
      ...engage,
      lanes: { ...engage.lanes, [lane]: { ...(engage.lanes?.[lane] || {}), enabled: next === true } },
    }, engage.mode === 'live' && QUEUED_LANES.includes(lane) ? { ...radarReplies, enabled: lanes.length > 0, lanes } : null);
    // A Ready lane the engine has not probed itself (its credential proven by the Setup probe)
    // gets that probe on turn-on, exactly as Radar's one-click arm does: the pacer holds every
    // row until the lane is usable, and nothing else probes it.
    if (next === true && runtimeLanes[lane]?.usable !== true) engageProbe(lane).then(refreshEngage).catch(() => {});
  };

  const saveRadar = (partial) => {
    if (!config) return;
    setError(null);
    writeConfig({ posting: { radar: partial } }).then(invalidate).catch((err) => setError(errAlert(err, t, 'radar.error.save')));
  };
  // Read-modify-write the WHOLE drafting object (the autoReply pattern) so a partial
  // save never clobbers a sibling field. `enabled` always rides along: the server
  // re-defaults a missing key, so a knob change once silently turned drafting back on
  // (#42). The dashboard writes as the owner, so the owner-only drafting gate accepts it.
  const saveDrafting = (partial) => saveRadar({ drafting: { enabled: draftingEnabled, minScore: draftMinScore, maxPerRun: draftMaxPerRun, ...partial } });
  // "Entwürfe pro Scan": constrained number input (native min/max), validated on blur
  // as the backstop (A4) - out of range keeps the typed value + an inline error.
  const saveDraftMax = () => {
    const next = Number(draftMax.trim());
    if (next === draftMaxPerRun) { setDraftMax(String(draftMaxPerRun)); setDraftMaxError(null); return; }
    if (!Number.isInteger(next) || next < 1 || next > 50) { setDraftMaxError(t('settings.drafting.maxPerRun.invalid')); return; }
    setDraftMaxError(null);
    saveDrafting({ maxPerRun: next });
  };

  // Spec 50 §7.1: the auto-reply SELECT is gone (the engage row replaces it) but the stored
  // subtree stays valid for one release and the engine migrates it, so the xEnterprise
  // toggle below still keeps its lane list in step when the owner flips it.
  const xEnterprise = radar.xEnterprise === true;
  const xConnected = Boolean(accounts?.x?.authenticated);

  const radarOn = radar.enabled === true;
  // --- S1 "Respond for me": intent from config, reality from GET /api/engage ---
  const clientName = activeClient?.displayName || activeClient?.id || t('clientSwitcher.noClient');
  const runtimeLanes = engageRuntime?.lanes || {};
  // The runtime read is authoritative about WHICH platforms exist; before it answers (or if
  // the engine route is not reachable) the shipped list stands in and every row reads
  // "Checking…" - an honest unknown, never a claimed "Ready".
  const laneIds = [...ENGAGE_LANES, ...Object.keys(runtimeLanes).filter((l) => !ENGAGE_LANES.includes(l))];
  const laneRows = laneIds.map((lane) => {
    const runtime = runtimeLanes[lane] || {};
    const intent = engage.lanes?.[lane] || {};
    return { lane, label: t(`radar.source.${lane}`), intent, runtime };
  }).sort((a, b) => laneRank(a.runtime) - laneRank(b.runtime));

  return (
    <div className="space-y-3">
      {/* One plain sentence; the server's raw line rides the shared "?" only, never inline. */}
      {error ? (
        <div className="flex items-center gap-2 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-700 ring-1 ring-red-500/20 dark:text-red-300">
          <AlertCircle size={14} aria-hidden="true" />
          <p role="alert">{error.text}</p>
          <InfoTip label={error.raw} />
        </div>
      ) : null}
      {/* Radar off: nothing here can act. The switch stands at the top of the same window. */}
      {!radarOn ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {t('autonomy.engage.explain.radarOff')}
        </p>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('autonomy.engage.manageHint')}</p>
      )}
      {engageError ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-red-600 dark:text-red-300">
          <p role="alert">{engageError.text}</p>
          <InfoTip label={engageError.raw} />
          <button type="button" onClick={() => saveEngage(engagePending?.next || engage, engagePending?.trust || null)} className={`${BTN_QUIET} ${TAP_TARGET}`}>
            {t('autonomy.engage.error.retry')}
          </button>
        </div>
      ) : null}
      {radarOn ? (
        <div className="space-y-1">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('autonomy.engage.platforms.label')}</p>
          {/* ONE column, sorted by state (r5): every platform shows at once with its own word
              and its one action, so the Radar deep link lands on what it can act on. Shown
              whenever Radar is on (not only when armed), so this is a real "manage lanes"
              surface the Radar control can deep-link to before auto-reply is even on. */}
          {laneRows.map((r) => (
            <PlatformRow key={r.lane} lane={r.lane} label={r.label} intent={r.intent} runtime={r.runtime} clientName={clientName} onToggle={toggleEngageLane} onNavigate={onNavigate} onRefresh={refreshEngage} />
          ))}
        </div>
      ) : null}
      {/* S7 drafting rows: the DRAFT threshold + per-scan cap, decoupled from the mode
          above (that one decides whether anything is POSTED for you; these decide what
          gets PREPARED as a draft at all). Owner-only server-side; the dashboard always
          writes as the owner. #42: an on/off switch leads; off = scans still research
          and score but write no reply drafts, so the knobs only render while it is on. */}
      <ToggleRow label={t('settings.drafting.enabled.label')} checked={draftingEnabled} onChange={() => saveDrafting({ enabled: !draftingEnabled })} />
      {draftingEnabled ? (
        <>
          <label className="flex items-center justify-between gap-3">
            <TipLabel label={t('settings.drafting.minScore.label')} tip={t('settings.drafting.minScore.tip')} />
            <Select aria-label={t('settings.drafting.minScore.label')} value={String(draftMinScore)} onChange={(e) => saveDrafting({ minScore: Number(e.target.value) })} wrapClassName="w-auto" className={`${FIELD} w-auto tabular-nums`}>
              {[...new Set([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, draftMinScore])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={String(n)}>{t('settings.drafting.minScore.option', { n })}</option>
              ))}
            </Select>
          </label>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-3">
              <TipLabel label={t('settings.drafting.maxPerRun.label')} tip={t('settings.drafting.maxPerRun.tip')} />
              <input type="number" min="1" max="50" inputMode="numeric" value={draftMax} onChange={(e) => setDraftMax(e.target.value)} onBlur={saveDraftMax} className={`${draftMaxError ? FIELD_ERR : FIELD} w-24 tabular-nums`} aria-label={t('settings.drafting.maxPerRun.label')} aria-invalid={draftMaxError ? 'true' : undefined} />
            </div>
            {draftMaxError ? <p role="alert" className="text-[11px] font-bold text-red-600 dark:text-red-300">{draftMaxError}</p> : null}
          </div>
        </>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('settings.drafting.off')}</p>
      )}
      {xConnected ? (
        <ToggleRow
          label={t('settings.xEnterprise.label')}
          tip={t('settings.xEnterprise.tip')}
          checked={xEnterprise}
          onChange={() => {
            if (!config) return;
            setError(null);
            const next = !xEnterprise;
            // Declaring x Enterprise also adds/removes 'x' from the armed radar-reply lanes (now
            // in autoApprove.radarReplies), so a stored lanes:['x'] can never fire into a 403 and
            // enabling the tier surfaces x as an auto-reply lane.
            writeConfig({ posting: { radar: { xEnterprise: next }, ...(radarReplies.enabled ? { autoApprove: { radarReplies: { ...radarReplies, lanes: next ? [...new Set([...radarReplies.lanes, 'x'])] : radarReplies.lanes.filter((l) => l !== 'x') } } } : {}) } }).then(invalidate).catch((err) => setError(errAlert(err, t, 'radar.error.save')));
          }}
        />
      ) : null}
    </div>
  );
}
