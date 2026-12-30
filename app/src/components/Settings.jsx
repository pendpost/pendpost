// The settings of the whole app that change nothing you can look at: what pendpost may do without the
// owner, and how the app itself reads. Everything else stands on the page it changes (owner's pick
// 29.12.2026, "Where it happens"); the links at the end lead there. One line of help per setting at
// most, and every change is stored at once with one undo.
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, CalendarDays, Check, ChevronRight, HardDrive, Languages, Radar as RadarIcon, RotateCcw } from 'lucide-react';
import { useAccounts, useActiveClient, useAutonomy, useConfig, useInstallPing, usePendpostHealth, revokeAutonomy, setInstallPing, setSchedulerRunning } from '../lib/api.js';
import { useSaveSetting, useStore } from '../lib/ownerData.js';
import { useT, LOCALES } from '../lib/i18n.js';
import { DATE_FORMATS, PLATFORMS, fmtFullAs, getDateFormat, projectDateLocale, setDateFormat, visiblePlatforms } from '../lib/format.js';
import { FIELD, FIELD_ERR, PLATFORM_META } from './ui.jsx';
import { AgentPermissionCard } from './AgentPermission.jsx';
import { showToast } from './AppToast.jsx';
import { useConfirm, resetDialogSkips, dialogSkipCount } from './ui/confirm.jsx';
import { BTN_QUIET, TAP_TARGET } from './ui/recipes.js';
import { Select } from './ui/Select.jsx';
import { Switch } from './ui/Switch.jsx';
import { HINT, NOTICE, NOTICE_TONES, SelectRow, SettingRow, SwitchRow } from './ui/SettingRow.jsx';

// The operator's own zone, detected once. Backs the pinned "use this device's zone"
// option, and is the effective selection when the config has no explicit zone yet.
const DEVICE_TZ = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();
// Every IANA zone, built ONCE at module load and grouped by region for a scannable
// Select. This replaces the old free-text field: a select cannot emit a non-IANA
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

const AUTO_DEFAULT = { enabled: false, platforms: [], campaigns: [], types: [], requireLintClean: true };
const laneName = (id) => PLATFORM_META[id]?.label || id;
// posting.agent.diagnosePerDay's choices (lib/config.mjs AGENT_DIAGNOSE_PER_DAY); "0" is off.
const LOOKS = ['0', '5', '10', '20', '50'];

const GROUP = 'min-w-0 space-y-4 rounded-2xl border border-zinc-200/70 p-4 dark:border-zinc-700/60';
function GroupHead({ id, title, only = null }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <h2 id={id} className="font-display text-base font-bold">{title}</h2>
      {only ? <span className={HINT}>{only}</span> : null}
    </div>
  );
}

// Where the other settings stand: [icon, key of the name, key of the place, page, window].
const ELSEWHERE = [
  [Bell, 'messages', 'planner', 'messages'],
  [CalendarDays, 'planner', 'planner', 'planner'],
  [RadarIcon, 'radar', 'radar', 'gear'],
  [Languages, 'language', 'clients', 'posts'],
  [HardDrive, 'data', 'clients', 'backup'],
];

export default function Settings({ focus = null, onNavigate }) {
  const t = useT();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const save = useSaveSetting();
  const store = useStore();
  const { data } = useConfig(true);
  const { data: accounts } = useAccounts();
  const { data: health } = usePendpostHealth(true);
  const { data: autonomy } = useAutonomy(data?.rev, Boolean(data));
  const { data: ping } = useInstallPing(true);
  const { activeClient } = useActiveClient();
  // What was just changed and is on its way: the control shows it at once and goes back when it could
  // not be stored. A newer revision of the settings is the truth again.
  const [sent, setSent] = useState({});
  useEffect(() => { setSent({}); }, [data?.rev, ping?.enabled]);
  const [dateFmt, setDateFmt] = useState(getDateFormat());
  // The moment the date samples show (fixed per mount, so the options never tick).
  const [sampleIso] = useState(() => new Date().toISOString());
  const [mediaBase, setMediaBase] = useState(null); // the typed text while it differs from the stored one
  const [mediaBaseError, setMediaBaseError] = useState(null);
  const [silenced, setSilenced] = useState(() => dialogSkipCount());

  // The tray gear's "All settings" lands on the agent's looks (focus 'agent').
  const ready = Boolean(data);
  useEffect(() => {
    if (!['agent', 'agents'].includes(focus) || !ready) return;
    document.getElementById(focus === 'agents' ? 'settings-agents' : 'settings-agent-diagnose')?.scrollIntoView?.({ block: focus === 'agents' ? 'start' : 'center' });
  }, [focus, ready]);

  if (!data) return <p className={HINT}>{t('settings.loading')}</p>;

  const posting = data.posting;
  const now = (key, stored) => (key in sent ? sent[key] : stored);
  const forget = (key) => setSent((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== key)));
  // One change: `patch(value)` is the write into posting, `was` the value an undo goes back to.
  const change = async (key, value, was, patch, done, undoable = true) => {
    setSent((s) => ({ ...s, [key]: value }));
    const ok = await save(patch(value), { done, undo: undoable ? patch(was) : null });
    if (!ok) forget(key);
    return ok;
  };
  const onOff = (label, on) => `${label}: ${t(on ? 'place.on' : 'place.off')}`;

  // ---------- what pendpost may do without you ----------
  const running = now('running', Boolean(accounts?.scheduler?.running));
  const toggleRunning = async (next) => {
    setSent((s) => ({ ...s, running: next }));
    const ok = await store(() => setSchedulerRunning(next), { done: onOff(t('settings.scheduler.label'), next), after: () => queryClient.invalidateQueries({ queryKey: ['accounts'] }) });
    if (!ok) forget('running');
  };

  const auto = now('auto', { ...AUTO_DEFAULT, ...(posting.autoApprove || {}) });
  const saveAuto = (next, done = null) => change('auto', next, auto, (v) => ({ autoApprove: v }), done, Boolean(done));
  const waiting = autonomy?.revocable || 0;
  // Posts that the rule has approved and that are not out yet can go back to the owner.
  const takeBack = async () => {
    if (!waiting) return;
    const ok = await confirm({
      title: t('autonomy.revoke.confirm.title'),
      body: t('autonomy.revoke.confirm.body', { n: waiting }),
      confirmLabel: t('autonomy.revoke.confirm.confirm', { n: waiting }),
    });
    if (ok) store(() => revokeAutonomy(), { after: () => ['config', 'autonomy', 'plans'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] })) });
  };

  const fix = now('fix', posting.radar?.agent?.autoFix === true);
  const agent = posting.agent || {};
  const looks = now('looks', agent.autoDiagnose === false ? '0' : String(agent.diagnosePerDay || 20));
  const lookWord = (v) => (v === '0' ? t('place.off') : t('agentDiagnose.atMost', { n: v }));
  const late = now('late', posting.lateApproval || 'ask');
  const lateWord = (v) => t(`settings.lateApproval.${v === 'next-slot' ? 'nextSlot' : v}`);
  const lead = now('lead', String(Number.isInteger(posting.preflightLeadMinutes) ? posting.preflightLeadMinutes : 120));
  const leadWord = (v) => { const m = Number(v); return m === 0 ? t('settings.preflight.off') : m % 60 === 0 ? t('settings.preflight.hours', { n: m / 60 }) : t('settings.preflight.minutes', { n: m }); };

  const cleanup = posting.mediaCleanup || {};
  const cleans = now('cleans', cleanup.enabled === true);
  const covers = now('covers', cleanup.covers === true);
  const rule = now('rule', Array.isArray(cleanup.platforms) ? cleanup.platforms : []);
  // The networks for the chips: those the project uses, plus any the rule already names. An empty rule
  // means every network, so it shows every chip on.
  const cleanupChannels = PLATFORMS.filter((p) => visiblePlatforms(accounts, posting).includes(p) || rule.includes(p));
  const cleanupSelected = rule.length ? rule : cleanupChannels;
  const clean = (key, value, was, field, label, word) => change(key, value, was, (v) => ({ mediaCleanup: { [field]: v } }), `${label}: ${word}`);
  // The last chip that is on cannot be switched off: an empty rule would mean every network.
  const onCleanupChannel = (platform) => {
    const next = cleanupSelected.includes(platform) ? cleanupSelected.filter((p) => p !== platform) : [...cleanupSelected, platform];
    if (!next.length) return;
    const ordered = PLATFORMS.filter((p) => next.includes(p));
    clean('rule', cleanupChannels.every((p) => ordered.includes(p)) ? [] : ordered, rule, 'platforms', t('settings.mediaCleanup.channels'), ordered.map(laneName).join(', '));
  };

  const storedBase = posting.publicMediaBaseUrl || '';
  const saveMediaBase = async () => {
    const next = (mediaBase ?? storedBase).trim();
    if (next === storedBase) { setMediaBase(null); setMediaBaseError(null); return; }
    setMediaBaseError(null);
    await save({ publicMediaBaseUrl: next }, {
      done: `${t('settings.mediaBase.label')}: ${next || t('settings.mediaBase.none')}`,
      undo: { publicMediaBaseUrl: storedBase },
      // What cannot be an address is said at the field and stays there to be corrected.
      refused: (err) => { if (!/^publicMediaBaseUrl /.test(err?.message || '')) return false; setMediaBaseError(t('postDetail.addExternalUrl.invalid')); return true; },
    }) && setMediaBase(null);
  };

  // ---------- this app ----------
  const language = now('language', posting.locale || 'en');
  const timezone = now('timezone', posting.defaultTimezone || DEVICE_TZ);
  const pingOn = now('ping', ping?.enabled === true);
  const togglePing = async (next) => {
    setSent((s) => ({ ...s, ping: next }));
    const ok = await store(() => setInstallPing(next), { done: onOff(t('settings.installPing.label'), next), after: () => queryClient.invalidateQueries({ queryKey: ['install-ping'] }) });
    if (!ok) forget('ping');
  };
  const dateWord = (v) => (v === 'auto' ? t('settings.dateFormat.auto', { example: fmtFullAs(projectDateLocale(language, timezone), sampleIso) }) : fmtFullAs(v, sampleIso));

  return (
    // w-full: the page sits in a column flex container, where one wide child would widen all of them.
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
        <AgentPermissionCard className={GROUP} onNavigate={onNavigate} before={takeBack} />
        <section className={GROUP} aria-labelledby="settings-grp-autonomy">
          <GroupHead id="settings-grp-autonomy" title={t('autonomy.ledger.title')} only={activeClient?.displayName ? t('place.onlyProject', { project: activeClient.displayName }) : null} />

          <SwitchRow label={t('settings.scheduler.label')} checked={running} disabled={!running && health?.ready === false} onChange={toggleRunning} />

          {/* The rule that approves drafts is the switch "Approve posts" of the card above. */}
          {auto.enabled ? <SwitchRow label={t('settings.automation.lintClean.label')} checked={auto.requireLintClean} onChange={(next) => saveAuto({ ...auto, requireLintClean: next })} /> : null}
          {waiting > 0 ? (
            <div className={`${NOTICE} ${NOTICE_TONES.warn}`}>
              <span className="min-w-0 flex-1">{t('autonomy.revoke.backlog', { n: waiting })}</span>
              <button type="button" onClick={takeBack} className={`${BTN_QUIET} ${TAP_TARGET}`}><RotateCcw size={12} aria-hidden="true" />{t('autonomy.revoke.action')}</button>
            </div>
          ) : null}

          <SwitchRow label={t('agentFix.setting.label')} hint={t('agentFix.setting.hint')} checked={fix} onChange={(next) => change('fix', next, fix, (v) => ({ radar: { agent: { autoFix: v } } }), onOff(t('agentFix.setting.label'), next))} />

          <div id="settings-agent-diagnose">
            <SelectRow
              label={t('agentDiagnose.setting.label')}
              value={looks}
              options={LOOKS.map((v) => [v, lookWord(v)])}
              onChange={(v) => change('looks', v, looks, (x) => ({ agent: x === '0' ? { autoDiagnose: false } : { autoDiagnose: true, diagnosePerDay: Number(x) } }), `${t('agentDiagnose.setting.label')}: ${lookWord(v)}`)}
            />
          </div>

          <SelectRow label={t('settings.lateApproval.label')} value={late} options={['ask', 'now', 'next-slot'].map((v) => [v, lateWord(v)])} onChange={(v) => change('late', v, late, (x) => ({ lateApproval: x }), `${t('settings.lateApproval.label')}: ${lateWord(v)}`)} />

          <SelectRow
            label={t('settings.preflight.label')}
            value={lead}
            options={[...new Set([0, 30, 60, 120, 360, Number(lead)])].sort((a, b) => a - b).map((m) => [String(m), leadWord(m)])}
            onChange={(v) => change('lead', v, lead, (x) => ({ preflightLeadMinutes: Number(x) }), `${t('settings.preflight.label')}: ${leadWord(v)}`)}
          />

          <SettingRow
            label={t('settings.mediaCleanup.label')}
            hint={cleanup.graceMinutes != null ? t('settings.mediaCleanup.hintMinutes', { minutes: cleanup.graceMinutes }) : t('settings.mediaCleanup.hint', { days: cleanup.graceDays ?? 7 })}
            under={cleans ? (
              <div className="space-y-2.5">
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
                                                  onClick={() => onCleanupChannel(p)}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold ring-1 ring-inset transition disabled:cursor-wait ${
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
                <SwitchRow label={t('settings.mediaCleanup.covers')} checked={covers} onChange={(next) => clean('covers', next, covers, 'covers', t('settings.mediaCleanup.covers'), t(next ? 'place.on' : 'place.off'))} />
              </div>
            ) : null}
          >
            <Switch checked={cleans} onChange={(next) => clean('cleans', next, cleans, 'enabled', t('settings.mediaCleanup.label'), t(next ? 'place.on' : 'place.off'))} ariaLabel={t('settings.mediaCleanup.label')} />
          </SettingRow>

          <SettingRow label={t('settings.mediaBase.label')} hint={t('settings.mediaBase.tip')} htmlFor="set-media-base" stack>
            <input
              id="set-media-base"
              value={mediaBase ?? storedBase}
              onChange={(e) => setMediaBase(e.target.value)}
              onBlur={saveMediaBase}
              placeholder="https://media.example.com"
              className={`${mediaBaseError ? FIELD_ERR : FIELD} w-full`}
              aria-invalid={mediaBaseError ? 'true' : undefined}
              aria-describedby={mediaBaseError ? 'set-media-base-error' : undefined}
            />
            {mediaBaseError ? <p id="set-media-base-error" role="alert" className="text-xs font-bold text-red-600 dark:text-red-300">{mediaBaseError}</p> : null}
          </SettingRow>
        </section>
        </div>

        <section className={GROUP} aria-labelledby="settings-grp-app">
          <GroupHead id="settings-grp-app" title={t('settings.app.title')} />

          <SelectRow label={t('settings.language.label')} value={language} options={LOCALES.map((l) => [l.tag, l.label])} onChange={(v) => change('language', v, language, (x) => ({ locale: x }), null, false)} />

          {/* A list of real zones, this device's own on top, so a zone cannot be mistyped. */}
          <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <label htmlFor="set-tz" className="block text-sm font-medium">{t('settings.tz.label')}</label>
            <Select id="set-tz" value={timezone} onChange={(e) => change('timezone', e.target.value, timezone, (x) => ({ defaultTimezone: x }), `${t('settings.tz.label')}: ${tzOptionLabel(e.target.value)}`)} className={`${FIELD} w-full`}>
              <option value={DEVICE_TZ}>{t('settings.tz.device', { zone: DEVICE_TZ })}</option>
              {TZ_GROUPS.map(([region, zones]) => (
                <optgroup key={region} label={region}>
                  {zones.map((z) => <option key={z} value={z}>{tzOptionLabel(z)}</option>)}
                </optgroup>
              ))}
            </Select>
          </div>

          <SelectRow label={t('settings.dateFormat.label')} value={dateFmt} options={['auto', ...DATE_FORMATS].map((v) => [v, dateWord(v)])} onChange={(v) => { setDateFormat(v); setDateFmt(v); }} />

          <SwitchRow label={t('settings.installPing.label')} hint={t('settings.installPing.hint')} checked={pingOn} disabled={!ping} onChange={togglePing} />

          <SettingRow label={t('settings.dialogs.title')} hint={silenced ? t('settings.dialogs.count', { n: silenced }) : t('settings.dialogs.none')}>
            {silenced ? <button type="button" onClick={() => { resetDialogSkips(); setSilenced(0); showToast({ text: t('settings.dialogs.done') }); }} className={`${BTN_QUIET} ${TAP_TARGET}`}><RotateCcw size={13} aria-hidden="true" />{t('settings.dialogs.reset')}</button> : null}
          </SettingRow>
        </section>
      </div>

      <section className={GROUP} aria-labelledby="settings-grp-elsewhere">
        <GroupHead id="settings-grp-elsewhere" title={t('settings.elsewhere.title')} />
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {ELSEWHERE.map(([Icon, key, page, place]) => (
            <button key={key} type="button" onClick={() => onNavigate?.(page, place)} className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-zinc-200/50 dark:hover:bg-zinc-700/40">
              <Icon size={18} aria-hidden="true" className="shrink-0 text-zinc-500 dark:text-zinc-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{t(`settings.elsewhere.${key}`)}</span>
                <span className={`block ${HINT}`}>{t(`settings.elsewhere.${key}.where`)}</span>
              </span>
              <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-zinc-500 dark:text-zinc-400" />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
