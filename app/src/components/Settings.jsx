import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw, HelpCircle, RotateCcw, Check } from 'lucide-react';
import { useConfig, saveConfig, useInstallPing, setInstallPing, useAccounts } from '../lib/api.js';
import { useT, LOCALES } from '../lib/i18n.js';
import { getDateFormat, setDateFormat, DATE_FORMATS, projectDateLocale, fmtFullAs, getCardAccent, setCardAccent, visiblePlatforms, PLATFORMS } from '../lib/format.js';
import { FIELD, FIELD_ERR, SectionHeading, PLATFORM_META } from './ui.jsx';
import { resetDialogSkips, dialogSkipCount } from './ui/confirm.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { Select } from './ui/Select.jsx';
import RadarSearches, { RadarGeo, RadarBrand } from './RadarSearches.jsx';
import AutonomyLedger from './AutonomyLedger.jsx';
import { Switch } from './ui/Switch.jsx';
import InfoTip from './ui/InfoTip.jsx';
import { humanizeAction } from '../lib/failureCopy.js';

// A failed save's alert, the Setup anatomy: the plain sentence ({ text, raw }) is the alert and
// the server's raw line rides the house "?" beside it, never inline and never inside the alert.
// `box` is the surface's own frame (the page banner or a bare field line).
function ActionError({ error, box = '', className = 'text-[11px] font-bold text-red-600 dark:text-red-300' }) {
  if (!error) return null;
  return (
    <div className={`flex items-start gap-1 ${box}`}>
      <p role="alert" className={className}>{error.text}</p>
      <InfoTip label={error.raw && error.raw !== error.text ? error.raw : null} />
    </div>
  );
}
// A config write the server refused: the page banner's sentence is the house save failure.
const saveAlert = (err, t) => humanizeAction(err, t, { fallbackKey: 'setup.writeError' });
// A field's own validation line ("defaultTimezone must be ..."): the field's plain sentence,
// the server's English rule behind the "?".
const fieldAlert = (err, t, key) => ({ text: t(key), raw: err.message.trim() });

// The operator's own zone, detected once. Backs the pinned "use this device's zone"
// option, and is the effective selection when the config has no explicit zone yet.
const DEVICE_TZ = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();
// Every IANA zone, built ONCE at module load and grouped by region for a scannable
// <select>. This replaces the old free-text field: a select cannot emit a non-IANA
// value, so a typo can no longer be saved (the inline validation below is now a net,
// not the first line of defence). A short segment label reads under its region optgroup
// (e.g. "Zurich" under Europe); bare ids (UTC) fall into an "Other" group.
const TZ_GROUPS = (() => {
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
  if (!zones.length) zones = [...new Set([DEVICE_TZ, 'UTC'])]; // engine without supportedValuesOf
  const byRegion = new Map();
  for (const z of zones) {
    const region = z.includes('/') ? z.split('/')[0] : 'Other';
    if (!byRegion.has(region)) byRegion.set(region, []);
    byRegion.get(region).push(z);
  }
  return [...byRegion.entries()].sort((a, b) => a[0].localeCompare(b[0]));
})();
const tzOptionLabel = (z) => (z.includes('/') ? z.split('/').slice(1).join(' / ').replace(/_/g, ' ') : z);

// A label with a beside-it help tooltip (keyboard/SR reachable; the control keeps its
// own accessible name via htmlFor). Every preference carries one so each setting is
// self-explanatory.
function LabelWithTip({ htmlFor, label, tip }) {
  const t = useT();
  return (
    <div className="flex items-center gap-1.5">
      <label htmlFor={htmlFor} className="text-[11px] text-zinc-500 dark:text-zinc-400">{label}</label>
      <Tip label={tip}>
        <button type="button" aria-label={t('settings.fieldHelp', { field: label })} className="rounded text-zinc-500 transition hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-400 dark:hover:text-zinc-300">
          <HelpCircle size={12} aria-hidden="true" />
        </button>
      </Tip>
    </div>
  );
}


// A top-level Settings group header ("Preferences", "Radar"), one notch above SectionHeading, so
// the page reads as two clearly separated areas rather than one long undifferentiated list.
function GroupHeading({ id, title, tip }) {
  const t = useT();
  return (
    // A full-width bottom rule, so the group boundary spans BOTH columns of the grid below it - a
    // left-aligned label alone left the right column's Preferences/Radar break invisible.
    <div className="flex items-center gap-2 border-b border-zinc-200/70 pb-2 dark:border-zinc-700/60">
      <h2 id={id} className="font-display text-base font-bold">{title}</h2>
      {tip ? (
        <Tip label={tip}>
          <button type="button" aria-label={t('settings.fieldHelp', { field: title })} className="rounded text-zinc-500 transition hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-400 dark:hover:text-zinc-300">
            <HelpCircle size={13} aria-hidden="true" />
          </button>
        </Tip>
      ) : null}
    </div>
  );
}

// Settings hosts ONLY operator preferences - how the app displays times and planner
// cards, and the time zone used for scheduling. Everything connection-related (platform
// identifiers, public profile handles, credentials, the Meta lane) lives in Setup.
// posting.agent.diagnosePerDay's choices (lib/config.mjs AGENT_DIAGNOSE_PER_DAY).
const DIAGNOSE_PER_DAY = [5, 10, 20, 50];

export default function Settings({ focus = null, onNavigate }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data, isLoading } = useConfig(true);
  // Dashboard + digest language (server config). A select saves on change, so the UI
  // re-localizes immediately - no Save round-trip needed.
  const [language, setLanguage] = useState('en');
  const [timezone, setTimezone] = useState('');
  // Client-side display preferences (localStorage, not server config) - they apply
  // immediately, so they need no save round-trip.
  const [dateFmt, setDateFmt] = useState(getDateFormat());
  const [cardAccent, setCardAccentState] = useState(getCardAccent());
  // The moment the date-format samples show (fixed per mount, so the options never tick).
  const [sampleIso] = useState(() => new Date().toISOString());
  const [error, setError] = useState(null); // generic banner (non-field errors)
  const [tzError, setTzError] = useState(null); // inline error under the time-zone field
  // Spec 39 §4.0: the public media mirror base (posting.publicMediaBaseUrl). Free
  // text (a URL cannot be a constrained select), saved on blur with the same
  // optimistic + revert-on-reject + inline-validation shape as the time zone.
  const [mediaBase, setMediaBase] = useState('');
  const [mediaBaseError, setMediaBaseError] = useState(null);
  const [staleWrite, setStaleWrite] = useState(false);
  // How many dialogs the owner has silenced via "don't show again". Re-read on mount so
  // the reset control's count is live; reset clears them so every dialog asks again.
  const [dialogSkips, setDialogSkips] = useState(() => dialogSkipCount());
  // Publishing auto-approve, the R6a gate knobs, and Radar auto-reply all moved into the
  // AutonomyLedger card (ux-audit R7): one surface for "what may pendpost do without me".
  // Studio fix flow (2026-11-01, q3 b): may the agent fix CONTENT issues on its own?
  // posting.radar.agent.autoFix, owner-only on the server, default off. Optimistic like the
  // language select; `autoFixBusy` holds the switch while the write is in flight.
  const [autoFix, setAutoFix] = useState(false);
  const [autoFixBusy, setAutoFixBusy] = useState(false);
  // Delete local media once posted (posting.mediaCleanup.enabled, default off). Same optimistic
  // flip + revert as autoFix; the grace stays a config value (agent or config.json), not a field.
  // The agent's first look at every new publish failure (owner's pick 12.12.2026,
  // lib/agent-diagnose.mjs): posting.agent.autoDiagnose (default on) and the daily cap
  // posting.agent.diagnosePerDay (5 / 10 / 20 / 50, default 20). Both owner-only on the server;
  // saved on change as a partial write (the agent subtree shallow-merges), reverted on a refusal.
  const [autoDiagnose, setAutoDiagnose] = useState(true);
  const [diagnosePerDay, setDiagnosePerDay] = useState(20);
  const [diagnoseBusy, setDiagnoseBusy] = useState(false);
  const [mediaCleanup, setMediaCleanup] = useState(false);
  const [mediaCleanupBusy, setMediaCleanupBusy] = useState(false);
  // While it is on: which channels the rule covers (posting.mediaCleanup.platforms, [] = every
  // channel) and whether a deleted video's cover goes too (posting.mediaCleanup.covers). Owner
  // pick 12.12.2026, option A: the card shows both while the switch is on.
  const [cleanupPlatforms, setCleanupPlatforms] = useState([]);
  const [cleanupCovers, setCleanupCovers] = useState(false);
  const [cleanupSubBusy, setCleanupSubBusy] = useState(false);
  const { data: accounts } = useAccounts();
  // Approving a late post (posting.lateApproval, P1): ask (default) | now | next-slot. Owner-only
  // on the server; the Studio writes as the owner. Saves on change like the language select.
  const [lateApproval, setLateApproval] = useState('ask');
  // Pre-flight before each slot (posting.preflightLeadMinutes, P10): minutes ahead, 0 = off.
  const [preflightLead, setPreflightLead] = useState(120);
  // The opt-in anonymous weekly install ping (lib/install-ping.mjs). Install-global, off by
  // default, its own route (not config.json, which is per project). Same optimistic flip +
  // revert as the switches above.
  const installPingQuery = useInstallPing(true);
  const [installPing, setInstallPingState] = useState(false);
  const [installPingBusy, setInstallPingBusy] = useState(false);
  useEffect(() => {
    if (installPingQuery.data) setInstallPingState(installPingQuery.data.enabled === true);
  }, [installPingQuery.data?.enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!data) return;
    setLanguage(data.posting.locale || 'en');
    setTimezone(data.posting.defaultTimezone || '');
    setMediaBase(data.posting.publicMediaBaseUrl || '');
    setAutoFix(data.posting.radar?.agent?.autoFix === true);
    setAutoDiagnose(data.posting.agent?.autoDiagnose !== false);
    setDiagnosePerDay(DIAGNOSE_PER_DAY.includes(data.posting.agent?.diagnosePerDay) ? data.posting.agent.diagnosePerDay : 20);
    setMediaCleanup(data.posting.mediaCleanup?.enabled === true);
    setCleanupPlatforms(Array.isArray(data.posting.mediaCleanup?.platforms) ? data.posting.mediaCleanup.platforms : []);
    setCleanupCovers(data.posting.mediaCleanup?.covers === true);
    setLateApproval(data.posting.lateApproval || 'ask');
    setPreflightLead(Number.isInteger(data.posting.preflightLeadMinutes) ? data.posting.preflightLeadMinutes : 120);
  }, [data?.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saved on flip (a nested partial write: the server merges it into the agent subtree, so the
  // provider and the other agent keys stay as they are). Revert on a refusal.
  const onAutoFix = async (next) => {
    if (!data || autoFixBusy) return;
    const prior = autoFix;
    setAutoFix(next);
    setAutoFixBusy(true);
    setError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { radar: { agent: { autoFix: next } } } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
      queryClient.invalidateQueries({ queryKey: ['agentFix'] });
    } catch (err) {
      setAutoFix(prior);
      if (err.code === 'stale_write') {
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
      } else setError(saveAlert(err, t));
    } finally {
      setAutoFixBusy(false);
    }
  };

  // One partial write of posting.agent; the switch and the select share it, and both revert on a
  // refusal.
  const onDiagnose = async (patch) => {
    if (!data || diagnoseBusy) return;
    const prior = { autoDiagnose, diagnosePerDay };
    if ('autoDiagnose' in patch) setAutoDiagnose(patch.autoDiagnose);
    if ('diagnosePerDay' in patch) setDiagnosePerDay(patch.diagnosePerDay);
    setDiagnoseBusy(true);
    setError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { agent: patch } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
      queryClient.invalidateQueries({ queryKey: ['agentDiagnose'] });
    } catch (err) {
      setAutoDiagnose(prior.autoDiagnose);
      setDiagnosePerDay(prior.diagnosePerDay);
      if (err.code === 'stale_write') {
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
      } else setError(saveAlert(err, t));
    } finally {
      setDiagnoseBusy(false);
    }
  };
  // The tray gear's "All settings" lands here (focus 'agent').
  useEffect(() => {
    if (focus !== 'agent' || !data) return;
    const el = typeof document !== 'undefined' ? document.getElementById('settings-agent-diagnose') : null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
  }, [focus, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saved on flip as a partial write: the server shallow-merges it, so graceDays stays as set.
  const onMediaCleanup = async (next) => {
    if (!data || mediaCleanupBusy) return;
    const prior = mediaCleanup;
    setMediaCleanup(next);
    setMediaCleanupBusy(true);
    setError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { mediaCleanup: { enabled: next } } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
    } catch (err) {
      setMediaCleanup(prior);
      if (err.code === 'stale_write') {
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
      } else setError(saveAlert(err, t));
    } finally {
      setMediaCleanupBusy(false);
    }
  };

  // The project's channels for the chips: the lanes it uses (connected, enabled, not skipped),
  // plus any channel the rule already names, in the app's platform order.
  const cleanupChannels = data
    ? PLATFORMS.filter((p) => visiblePlatforms(accounts, data.posting).includes(p) || cleanupPlatforms.includes(p))
    : [];
  // [] means every channel, so it shows every chip on.
  const cleanupSelected = cleanupPlatforms.length ? cleanupPlatforms : cleanupChannels;

  // One partial write into the mediaCleanup subtree (the server shallow-merges it), with the
  // same optimistic flip + revert as the switch above.
  const saveCleanupSub = async (patch, apply, revert) => {
    if (!data || cleanupSubBusy) return;
    apply();
    setCleanupSubBusy(true);
    setError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { mediaCleanup: patch } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
      queryClient.invalidateQueries({ queryKey: ['mediaAfterPost'] });
    } catch (err) {
      revert();
      if (err.code === 'stale_write') {
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
      } else setError(saveAlert(err, t));
    } finally {
      setCleanupSubBusy(false);
    }
  };

  // Toggle one channel chip. The last selected chip cannot be turned off (an empty rule would
  // read as "every channel"); all chips on is stored as [].
  const onCleanupChannel = (platform) => {
    const on = cleanupSelected.includes(platform);
    const nextSel = on ? cleanupSelected.filter((p) => p !== platform) : [...cleanupSelected, platform];
    if (!nextSel.length) return;
    const ordered = PLATFORMS.filter((p) => nextSel.includes(p));
    const stored = cleanupChannels.every((p) => ordered.includes(p)) ? [] : ordered;
    const prior = cleanupPlatforms;
    saveCleanupSub({ platforms: stored }, () => setCleanupPlatforms(stored), () => setCleanupPlatforms(prior));
  };

  const onCleanupCovers = (next) => {
    const prior = cleanupCovers;
    saveCleanupSub({ covers: next }, () => setCleanupCovers(next), () => setCleanupCovers(prior));
  };

  const onInstallPing = async (next) => {
    if (installPingBusy) return;
    const prior = installPing;
    setInstallPingState(next);
    setInstallPingBusy(true);
    setError(null);
    try {
      await setInstallPing(next);
      queryClient.invalidateQueries({ queryKey: ['install-ping'] });
    } catch (err) {
      setInstallPingState(prior);
      setError(saveAlert(err, t));
    } finally {
      setInstallPingBusy(false);
    }
  };

  const onLateApproval = (next) => {
    if (!data) return;
    const prior = lateApproval;
    setLateApproval(next);
    setError(null);
    setStaleWrite(false);
    saveConfig(data.rev, { posting: { lateApproval: next } })
      .then(() => queryClient.invalidateQueries({ queryKey: ['config'] }))
      .catch((err) => {
        setLateApproval(prior);
        if (err.code === 'stale_write') { setStaleWrite(true); queryClient.invalidateQueries({ queryKey: ['config'] }); } else setError(saveAlert(err, t));
      });
  };

  const onPreflightLead = (next) => {
    if (!data) return;
    const prior = preflightLead;
    setPreflightLead(next);
    setError(null);
    setStaleWrite(false);
    saveConfig(data.rev, { posting: { preflightLeadMinutes: next } })
      .then(() => queryClient.invalidateQueries({ queryKey: ['config'] }))
      .catch((err) => {
        setPreflightLead(prior);
        if (err.code === 'stale_write') { setStaleWrite(true); queryClient.invalidateQueries({ queryKey: ['config'] }); } else setError(saveAlert(err, t));
      });
  };

  // Optimistic language switch: flip the select immediately, then persist. On a write
  // rejection revert it so the select never shows a value the server refused.
  const onLanguage = (tag) => {
    if (!data) return;
    const prior = language;
    setLanguage(tag);
    setError(null);
    saveConfig(data.rev, { posting: { locale: tag } })
      .then(() => queryClient.invalidateQueries({ queryKey: ['config'] }))
      .catch((err) => { setLanguage(prior); setError(saveAlert(err, t)); });
  };

  // The time zone saves on change, like the language + time-format selects (no manual
  // Save round-trip). Optimistic + revert-on-reject mirrors onLanguage; a no-op change
  // is skipped; validation lands inline (now near-unreachable from a constrained select).
  const saveTimezone = async (nextTz) => {
    if (!data) return;
    const next = nextTz ?? '';
    const prior = timezone;
    if (next === (data.posting.defaultTimezone ?? '')) { setTimezone(next); return; }
    setTimezone(next);
    setError(null);
    setTzError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { defaultTimezone: next } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    } catch (err) {
      setTimezone(prior); // never leave the select showing a value the server refused
      if (err.code === 'stale_write') {
        // 409: the config changed under us (e.g. a CLI write). Pull the fresh rev so a
        // retry can succeed, and show a reload affordance.
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
        return;
      }
      // A "defaultTimezone ..." validation message lands inline under the field;
      // anything else goes to the banner.
      if ((err.message || '').startsWith('defaultTimezone ')) setTzError(fieldAlert(err, t, 'clientForm.error.timezoneInvalid'));
      else setError(saveAlert(err, t));
    }
  };

  // Saves on blur (free text; per-keystroke writes would spam the config rev).
  const saveMediaBase = async () => {
    if (!data) return;
    const next = mediaBase.trim();
    const prior = data.posting.publicMediaBaseUrl || '';
    if (next === prior) { setMediaBase(next); return; }
    setError(null);
    setMediaBaseError(null);
    setStaleWrite(false);
    try {
      await saveConfig(data.rev, { posting: { publicMediaBaseUrl: next } });
      queryClient.invalidateQueries({ queryKey: ['config'] });
    } catch (err) {
      setMediaBase(prior); // never leave the field showing a value the server refused
      if (err.code === 'stale_write') {
        setStaleWrite(true);
        queryClient.invalidateQueries({ queryKey: ['config'] });
        return;
      }
      if ((err.message || '').startsWith('publicMediaBaseUrl ')) setMediaBaseError(fieldAlert(err, t, 'postDetail.addExternalUrl.invalid'));
      else setError(saveAlert(err, t));
    }
  };

  return (
    // The page title ("Einstellungen") is the app chrome's own <h1> (App.jsx pageTitle); the page
    // does not repeat it. Three clearly separated groups lead instead: AUTONOMY (what pendpost may
    // do without you, per lane - the differentiator, made visible), PREFERENCES (how the app
    // behaves for you + where it may publish) and RADAR (what Radar watches). Each group packs into
    // its own balanced grid on wide screens, so none ends in a lonely empty track.
    // `w-full` is load-bearing, not decoration: the page sits in a COLUMN flex container
    // (App.jsx's glass panel), where a stretch item's width is the flex line's cross size - the
    // widest thing on the page. Without a definite width, one card whose content refused to
    // shrink made EVERY card that wide, so at 375px the autonomy ledger was a 510px box in a
    // 375px viewport for a reason that lived three cards below it. w-full pins the page to the
    // panel, and overflow stays where it belongs: inside the card that has it.
    <div className="mx-auto w-full max-w-6xl space-y-8">
      {isLoading || !data ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('settings.loading')}</p>
      ) : (
        <>
          {/* ── GROUP: Autonomy (the ledger - what pendpost may do without you, ux-audit R7) ── */}
          <section className="space-y-4" aria-labelledby="settings-grp-autonomy">
            <GroupHeading id="settings-grp-autonomy" title={t('settings.group.autonomy.title')} tip={t('settings.group.autonomy.tip')} />
            <AutonomyLedger focus={focus === 'engage' ? 'engage' : null} onNavigate={onNavigate} />
            {/* The agent fixes content issues on its own (q3 b): one switch, one line. Every fix
                still comes back to the owner for approval, which is why it sits with autonomy. */}
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60">
              <div className="min-w-0">
                <p id="set-agent-autofix" className="text-sm font-bold">{t('agentFix.setting.label')}</p>
                <p id="set-agent-autofix-hint" className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('agentFix.setting.hint')}</p>
              </div>
              <Switch checked={autoFix} onChange={onAutoFix} busy={autoFixBusy} disabled={autoFixBusy} ariaLabel={t('agentFix.setting.label')} />
            </div>
            {/* The agent's first look at every new failure (owner's pick 12.12.2026): the switch
                and how many looks a day it may spend. Read-only for the post, so it sits with the
                fix switch above. */}
            <div id="settings-agent-diagnose" data-settings-agent-diagnose="" className="space-y-3 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold">{t('agentDiagnose.setting.label')}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('agentDiagnose.setting.hint')}</p>
                </div>
                <Switch checked={autoDiagnose} onChange={(next) => onDiagnose({ autoDiagnose: next })} busy={diagnoseBusy} disabled={diagnoseBusy} ariaLabel={t('agentDiagnose.setting.label')} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="set-agent-per-day" className="text-sm">{t('agentDiagnose.perDay.label')}</label>
                <Select
                  id="set-agent-per-day"
                  value={String(diagnosePerDay)}
                  onChange={(e) => onDiagnose({ diagnosePerDay: Number(e.target.value) })}
                  disabled={diagnoseBusy || !autoDiagnose}
                  wrapClassName="w-24"
                  className={`${FIELD} w-full`}
                >
                  {DIAGNOSE_PER_DAY.map((n) => <option key={n} value={String(n)}>{n}</option>)}
                </Select>
              </div>
            </div>
          </section>

          {/* ── GROUP: Preferences (the regular, non-Radar settings) ── */}
          <section className="space-y-4" aria-labelledby="settings-grp-preferences">
            <GroupHeading id="settings-grp-preferences" title={t('settings.group.preferences.title')} tip={t('settings.group.preferences.tip')} />
            <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
              {/* Display preferences: each select keeps its column width so long option labels
                  (time zone, "Automatic (follow language)") never truncate. */}
              <section className="space-y-4">
                <div className="space-y-1">
                  <LabelWithTip htmlFor="set-language" label={t('settings.language.label')} tip={t('settings.language.tip')} />
                  <Select
                    id="set-language"
                    value={language}
                    onChange={(e) => onLanguage(e.target.value)}
                    className={`${FIELD} w-full`}
                  >
                    {LOCALES.map((l) => (
                      <option key={l.tag} value={l.tag}>{l.label}</option>
                    ))}
                  </Select>
                </div>

                <div className="space-y-1">
                  <LabelWithTip htmlFor="set-tz" label={t('settings.tz.label')} tip={t('settings.tz.tip')} />
                  {/* A constrained region-grouped picker, not free text: the device's own
                      zone is pinned on top, and every other value is a real IANA id, so an
                      invalid zone can no longer be typed and saved. */}
                  <Select
                    id="set-tz"
                    value={timezone || DEVICE_TZ}
                    onChange={(e) => saveTimezone(e.target.value)}
                    className={`${tzError ? FIELD_ERR : FIELD} w-full`}
                    aria-invalid={tzError ? 'true' : undefined}
                  >
                    <option value={DEVICE_TZ}>{t('settings.tz.device', { zone: DEVICE_TZ })}</option>
                    {TZ_GROUPS.map(([region, zones]) => (
                      <optgroup key={region} label={region}>
                        {zones.map((z) => (
                          <option key={z} value={z}>{tzOptionLabel(z)}</option>
                        ))}
                      </optgroup>
                    ))}
                  </Select>
                  <ActionError error={tzError} />
                </div>

                {/* Spec 39 §4.0: the public media mirror. One row: the base URL of the
                    operator's own static mirror of data/media; the URL-only lanes
                    (Instagram feed image, Pinterest pins) derive base + render path
                    when a post carries no manual Image URL (manual always wins). */}
                <div className="space-y-1">
                  <LabelWithTip htmlFor="set-media-base" label={t('settings.mediaBase.label')} tip={t('settings.mediaBase.tip')} />
                  <input
                    id="set-media-base"
                    value={mediaBase}
                    onChange={(e) => setMediaBase(e.target.value)}
                    onBlur={saveMediaBase}
                    placeholder="https://media.example.com"
                    className={`${mediaBaseError ? FIELD_ERR : FIELD} w-full`}
                    aria-invalid={mediaBaseError ? 'true' : undefined}
                  />
                  <ActionError error={mediaBaseError} />
                </div>

                {/* The opt-in anonymous install ping: one switch, one line saying exactly what goes
                    out. Off by default; off again deletes the random id (lib/install-ping.mjs). It sits in
                    this column so the two Preferences columns end level. */}
                <div className="!mt-6 flex items-center justify-between gap-3 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60">
                  <div className="min-w-0">
                    <p id="set-install-ping" className="text-sm font-bold">{t('settings.installPing.label')}</p>
                    <p id="set-install-ping-hint" className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('settings.installPing.hint')}</p>
                  </div>
                  <Switch checked={installPing} onChange={onInstallPing} busy={installPingBusy} disabled={installPingBusy || !installPingQuery.data} ariaLabel={t('settings.installPing.label')} />
                </div>
              </section>

              {/* The right column: the other two display prefs + the dialog-warnings reset. The
                  publishing auto-approve policy moved into the Autonomy ledger group above (R7),
                  so this column now carries the two remaining selects and the reset row. */}
              <div className="space-y-6">
                <section className="space-y-4">
                  <div className="space-y-1">
                    {/* P6: date and time follow the project (its language plus its time zone's
                        region), with a per-device override. Each option reads as its own sample. */}
                    <LabelWithTip htmlFor="set-datefmt" label={t('settings.dateFormat.label')} tip={t('settings.dateFormat.tip')} />
                    <Select
                      id="set-datefmt"
                      value={dateFmt}
                      onChange={(e) => { setDateFormat(e.target.value); setDateFmt(getDateFormat()); }}
                      className={`${FIELD} w-full`}
                    >
                      <option value="auto">{t('settings.dateFormat.auto', { example: fmtFullAs(projectDateLocale(language, timezone), sampleIso) })}</option>
                      {DATE_FORMATS.map((loc) => <option key={loc} value={loc}>{fmtFullAs(loc, sampleIso)}</option>)}
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <LabelWithTip htmlFor="set-late-approval" label={t('settings.lateApproval.label')} tip={t('settings.lateApproval.tip')} />
                    <Select
                      id="set-late-approval"
                      value={lateApproval}
                      onChange={(e) => onLateApproval(e.target.value)}
                      className={`${FIELD} w-full`}
                    >
                      <option value="ask">{t('settings.lateApproval.ask')}</option>
                      <option value="now">{t('settings.lateApproval.now')}</option>
                      <option value="next-slot">{t('settings.lateApproval.nextSlot')}</option>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <LabelWithTip htmlFor="set-preflight" label={t('settings.preflight.label')} tip={t('settings.preflight.tip')} />
                    <Select
                      id="set-preflight"
                      value={String(preflightLead)}
                      onChange={(e) => onPreflightLead(Number(e.target.value))}
                      className={`${FIELD} w-full`}
                    >
                      {[...new Set([0, 30, 60, 120, 360, preflightLead])].sort((a, b) => a - b).map((m) => (
                        <option key={m} value={String(m)}>{m === 0 ? t('settings.preflight.off') : m % 60 === 0 ? t('settings.preflight.hours', { n: m / 60 }) : t('settings.preflight.minutes', { n: m })}</option>
                      ))}
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <LabelWithTip htmlFor="set-accent" label={t('settings.cardAccent.label')} tip={t('settings.cardAccent.tip')} />
                    <Select
                      id="set-accent"
                      value={cardAccent}
                      onChange={(e) => { setCardAccent(e.target.value); setCardAccentState(getCardAccent()); }}
                      className={`${FIELD} w-full`}
                    >
                      <option value="bar">{t('settings.cardAccent.bar')}</option>
                      <option value="strip">{t('settings.cardAccent.strip')}</option>
                    </Select>
                  </div>
                </section>

                {/* Free disk space after posting: one switch, one line (docs/specs/media-cleanup.md).
                    The daily run deletes only videos every post is done with, after the grace. */}
                <div className="space-y-3 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p id="set-media-cleanup" className="text-sm font-bold">{t('settings.mediaCleanup.label')}</p>
                      <p id="set-media-cleanup-hint" className="text-[11px] text-zinc-500 dark:text-zinc-400">{data.posting.mediaCleanup?.graceMinutes != null ? t('settings.mediaCleanup.hintMinutes', { minutes: data.posting.mediaCleanup.graceMinutes }) : t('settings.mediaCleanup.hint', { days: data.posting.mediaCleanup?.graceDays ?? 7 })}</p>
                    </div>
                    <Switch checked={mediaCleanup} onChange={onMediaCleanup} busy={mediaCleanupBusy} disabled={mediaCleanupBusy} ariaLabel={t('settings.mediaCleanup.label')} />
                  </div>
                  {/* While on: the channels the rule covers, and the covers line (option A). */}
                  {mediaCleanup ? (
                    <>
                      {cleanupChannels.length ? (
                        <div role="group" aria-label={t('settings.mediaCleanup.channels')} className="flex flex-wrap gap-1.5">
                          {cleanupChannels.map((p) => {
                            const meta = PLATFORM_META[p];
                            const Icon = meta?.Icon;
                            const on = cleanupSelected.includes(p);
                            return (
                              <button
                                key={p}
                                type="button"
                                aria-pressed={on}
                                disabled={cleanupSubBusy}
                                onClick={() => onCleanupChannel(p)}
                                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold ring-1 ring-inset transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-wait ${
                                  on
                                    ? 'bg-brand/10 text-zinc-900 ring-brand dark:bg-brand-light/15 dark:text-zinc-50 dark:ring-brand-light'
                                    : 'bg-zinc-100 text-zinc-600 ring-zinc-300 hover:bg-zinc-200/70 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-600 dark:hover:bg-zinc-700/70'
                                }`}
                              >
                                {on ? <Check size={12} aria-hidden="true" className="text-brand dark:text-brand-light" /> : null}
                                {Icon ? <Icon size={13} aria-hidden="true" className={meta.color} /> : null}
                                {meta?.label || p}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs text-zinc-600 dark:text-zinc-300">{t('settings.mediaCleanup.covers')}</p>
                        <Switch checked={cleanupCovers} onChange={onCleanupCovers} disabled={cleanupSubBusy} ariaLabel={t('settings.mediaCleanup.covers')} />
                      </div>
                    </>
                  ) : null}
                </div>

                {/* Dialog warnings: the owner can tick "don't show this message again" on
                    any confirm/prompt to stop it re-asking. This is the one place to bring
                    them all back, so a silenced destructive confirm is never a dead end. */}
                <section className="space-y-3 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60">
                  <SectionHeading title={t('settings.dialogs.title')} tip={t('settings.dialogs.tip')} />
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {dialogSkips
                        ? t('settings.dialogs.count', { n: dialogSkips })
                        : t('settings.dialogs.none')}
                    </p>
                    <button
                      type="button"
                      disabled={!dialogSkips}
                      onClick={() => { resetDialogSkips(); setDialogSkips(0); }}
                      className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-brand transition hover:bg-brand/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:text-zinc-400 disabled:hover:bg-transparent dark:text-brand-light dark:disabled:text-zinc-600"
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      {t('settings.dialogs.reset')}
                    </button>
                  </div>
                </section>
              </div>
            </div>
          </section>

          {/* ── GROUP: Radar (searches, GEO questions, and the autonomy you authorize for Radar) ── */}
          <section className="space-y-4" aria-labelledby="settings-grp-radar">
            <GroupHeading id="settings-grp-radar" title={t('settings.group.radar.title')} tip={t('settings.group.radar.tip')} />
            <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
              {/* Radar searches: the per-project "what Radar looks for" editor, moved off the Radar
                  page (feed-first redesign) to live next to the Radar autonomy policy. */}
              <div className="space-y-6">
                {/* 'radar' scrolls here; 'radar:<queryId>' (a signal's query chip, the By-search
                    Tune link) also opens that search's editor. */}
                <RadarSearches focus={focus === 'radar' || String(focus || '').startsWith('radar:')} focusQueryId={String(focus || '').startsWith('radar:') ? String(focus).slice(6) : null} onNavigate={onNavigate} />
                {/* Brand fact sheet: the product identity the Radar agent judges every thread
                    against (scan + draft). Sits with the searches - both answer "who are we and
                    what are we looking for". Empty => the agent falls back to pendpost's default. */}
                <RadarBrand />
              </div>

              <div className="space-y-6">
                {/* GEO: the buying-questions Radar runs against AI answers to check whether the models
                    name you. The Radar page shows only the footprint RESULT; the questions live here. */}
                <RadarGeo />

              </div>
            </div>
          </section>

          {staleWrite ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
              <span className="flex-1">{t('settings.staleWrite.message')}</span>
              <button
                type="button"
                onClick={() => { queryClient.invalidateQueries({ queryKey: ['config'] }); setStaleWrite(false); }}
                className="flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-3 py-1.5 font-bold transition hover:bg-amber-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <RefreshCw size={13} aria-hidden="true" />
                {t('settings.staleWrite.reload')}
              </button>
            </div>
          ) : null}

          <ActionError error={error} box="rounded-xl bg-red-500/10 p-3" className="text-xs text-red-600 dark:text-red-300" />
        </>
      )}
    </div>
  );
}
