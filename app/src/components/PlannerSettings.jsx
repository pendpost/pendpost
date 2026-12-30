// The Planner's own settings, in the panel of its gear: how a free slot is found, when a clash is
// worth a warning, what the calendar app sees (posting.planner, one per project), then two looks that
// belong to this computer.
import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n.js';
import { getCardAccent, getWeekSlots, setCardAccent, setWeekSlots } from '../lib/format.js';
import { FIELD } from './ui/tokens.js';
import { LINE_BUTTON_ROW } from './ClashLine.jsx';
import { SelectRow, SettingRow, SwitchRow } from './ui/SettingRow.jsx';
import { SettingGroup } from './ui/SettingsPanel.jsx';
import BulkSettings from './bulk/BulkSettings.jsx';

const DEFAULTS = { firstTime: '09:00', postingTimes: 'repeated', warnClash: true, calendarDrafts: true, calendarEntry: 'short', campaignTimes: false, agentTimes: false, bestPosts: 10 };
const GROUP = { postingTimes: 'times', calendarEntry: 'entry' };

// onSave(patch, done, undo) writes posting.planner and answers whether it went through; `done` is the
// sentence for the toast, `undo` the patch that takes it back. onLook runs after a look has changed.
// `beta` = posting.beta; `bulk` = posting.bulk, written by onBulk the same way; onBeta(patch, done, undo) writes it. onTimes opens the posting times.
export default function PlannerSettings({ planner, beta = null, bulk = null, onSave, onBeta = null, onBulk = null, onTimes = null, onLook = null }) {
  const t = useT();
  const [state, setState] = useState({ ...DEFAULTS, ...planner });
  const [busy, setBusy] = useState(false);
  const [week, setWeek] = useState(getWeekSlots());
  const [accent, setAccent] = useState(getCardAccent());
  const saved = JSON.stringify({ ...DEFAULTS, ...planner });
  useEffect(() => { setState(JSON.parse(saved)); }, [saved]);
  const change = async (key, value, label, said) => {
    const prior = { ...state, firstTime: planner?.firstTime || DEFAULTS.firstTime };
    setState({ ...state, [key]: value });
    setBusy(true);
    if (!(await onSave({ [key]: value }, `${label}: ${said}`, { [key]: prior[key] }))) setState(prior);
    setBusy(false);
  };
  const toggle = (key, label, hint = null) => (
    <SwitchRow label={label} hint={hint} checked={state[key]} disabled={busy} onChange={(next) => change(key, next, label, t(next ? 'place.on' : 'place.off'))} />
  );
  const choice = (key, label, options) => {
    const say = (o) => t(`settings.planner.${GROUP[key]}.${o}`);
    return <SelectRow id={`set-planner-${key}`} label={label} value={state[key]} disabled={busy} options={options.map((o) => [o, say(o)])} onChange={(v) => change(key, v, label, say(v))} />;
  };
  const [on, setOn] = useState(beta || {});
  const betas = JSON.stringify(beta || {});
  useEffect(() => { setOn(JSON.parse(betas)); }, [betas]);
  const feature = (key, label, hint, more = () => '', under = null, said = null) => (
    <SwitchRow
      label={label}
      hint={hint}
      under={under}
      chip={t('radar.beta')}
      checked={on[key] === true}
      disabled={busy}
      onChange={async (next) => {
        setOn({ ...on, [key]: next });
        setBusy(true);
        if (!(await onBeta({ [key]: next }, said ? said(next) : `${label}: ${t(next ? 'place.on' : 'place.off')}${more(next)}`, { [key]: !next }))) setOn({ ...on, [key]: !next });
        setBusy(false);
      }}
    />
  );
  const first = t('settings.planner.firstTime');
  return (
    <>
      <SettingGroup title={t('times.title')}>
        {onBeta ? feature(
          'slots', t('times.setting'), t('times.settingHint'),
          (next) => `. ${t(next ? 'times.staysOn' : 'times.staysOff')}`,
          on.slots ? <button type="button" onClick={onTimes} className={LINE_BUTTON_ROW}>{t('times.set')}</button> : null,
        ) : null}
        {onBeta && on.slots ? toggle('campaignTimes', t('times.campaigns'), t('times.campaignsHint')) : null}
        {onBeta && on.slots ? toggle('agentTimes', t('times.agent')) : null}
        {on.slots ? null : choice('postingTimes', t('settings.planner.times'), ['repeated', 'all'])}
        {on.slots ? null : (
          <SettingRow label={first} hint={t('settings.planner.firstTimeHint')} htmlFor="set-planner-first">
            <input
              id="set-planner-first"
              type="time"
              value={state.firstTime}
              disabled={busy}
              onChange={(e) => setState({ ...state, firstTime: e.target.value })}
              onBlur={() => { if (state.firstTime && state.firstTime !== (planner?.firstTime || DEFAULTS.firstTime)) change('firstTime', state.firstTime, first, state.firstTime); }}
              className={`${FIELD} w-32 tabular-nums dark:[color-scheme:dark]`}
            />
          </SettingRow>
        )}
        {onBeta ? feature('bestTime', t('times.suggest'), t('times.suggestHint')) : null}
        {onBeta && on.bestTime ? <SelectRow short id="set-planner-best" label={t('times.need')} value={String(state.bestPosts)} disabled={busy} options={['10', '20', '30'].map((n) => [n, n])} onChange={(v) => change('bestPosts', Number(v), t('times.need'), v)} /> : null}
        {toggle('warnClash', t('settings.planner.warn'), t('settings.planner.warnHint'))}
      </SettingGroup>
      {onBeta && onBulk ? <BulkSettings on={on} bulk={bulk} busy={busy} feature={feature} onSave={onBulk} /> : null}
      <SettingGroup title={t('settings.planner.calendar')}>
        {toggle('calendarDrafts', t('settings.planner.drafts'))}
        {choice('calendarEntry', t('settings.planner.entry'), ['short', 'full'])}
      </SettingGroup>
      <SettingGroup title={t('settings.planner.look')} scope={t('settings.planner.weekHint')}>
        <SwitchRow label={t('settings.planner.week')} checked={week} onChange={(next) => { setWeekSlots(next); setWeek(next); onLook?.(); }} />
        <SelectRow
          id="set-accent"
          label={t('settings.cardAccent.label')}
          value={accent}
          options={['bar', 'strip'].map((v) => [v, t(`settings.cardAccent.${v}`)])}
          onChange={(v) => { setCardAccent(v); setAccent(getCardAccent()); onLook?.(); }}
        />
      </SettingGroup>
    </>
  );
}
