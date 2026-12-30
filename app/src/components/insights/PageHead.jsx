// The head of the numbers page: the period, views or reactions, and at the end reading now, the table
// as a file and the settings of this page. The period and the number hold for every section.
import { useState } from 'react';
import { CalendarDays, Check, ChevronDown, Download, Loader2, RefreshCw, Settings } from 'lucide-react';
import { useSay } from '../../lib/ownerData.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { PlacePopover } from '../ui/PlacePopover.jsx';
import { HINT, SelectRow, SwitchRow } from '../ui/SettingRow.jsx';
import { SettingGroup, SettingsPanel } from '../ui/SettingsPanel.jsx';
import { FIELD } from '../ui/tokens.js';
import { EYEBROW, Segmented } from '../ui.jsx';
import { LINK } from './parts.jsx';
import { SECTIONS } from './words.js';

export const ICON = `grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-zinc-200/60 text-zinc-700 transition hover:bg-zinc-300/60 disabled:opacity-50 max-md:h-11 max-md:w-10 dark:bg-zinc-700/60 dark:text-zinc-200 dark:hover:bg-zinc-600/60`;
const ITEM = `flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-start transition hover:bg-zinc-500/10 max-md:min-h-11`;
// Still being tried out, each with its own switch per project (posting.beta).
const BETAS = ['followers', 'reports'];
export const PERIODS = ['7', '30', '90', 'this_month', 'last_month', 'this_year'];
const DAY = /^\d{4}-\d\d-\d\d$/;

// The months and quarters of the report where the box beside the paper has no room: a quarter and its
// months in one line.
function Times({ times, chosen, onPick, w }) {
  const item = `h-9 rounded-lg px-1 text-center text-[13px] transition hover:bg-zinc-500/10 max-md:h-11 aria-pressed:bg-brand/10 aria-pressed:font-bold aria-pressed:ring-[1.5px] aria-pressed:ring-inset aria-pressed:ring-brand dark:aria-pressed:bg-brand-light/10 dark:aria-pressed:ring-brand-light`;
  const one = (key, short, name, cls = '') => <button key={key} type="button" aria-label={name} aria-pressed={chosen === key} onClick={() => onPick(key)} className={`${item} ${cls}`}>{short}</button>;
  return (
    <div className="grid grid-cols-4 gap-1">
      {times.map((q, i) => (
        <div key={q.key} className="contents">
          {q.key.slice(0, 4) !== times[i - 1]?.key.slice(0, 4) ? <p className={`${EYEBROW} col-span-4 pt-1`}>{q.key.slice(0, 4)}</p> : null}
          {one(q.key, w.quarter(q.key.slice(-1), true), w.period(q.key), 'font-bold')}
          {[2, 1, 0].map((k) => { const m = q.months.find((x) => (+x.slice(5) - 1) % 3 === k); return m ? one(m, w.monthName(m, 'short').replace('.', ''), w.period(m)) : <i key={k} />; })}
        </div>
      ))}
    </div>
  );
}

// `times`: the months and quarters stand in here too. `keys`: the periods offered. `name`: what is chosen,
// where the page knows it better than the press ("Last month" is November 2026).
export function Period({ numbers, ask, onAsk, w, keys = PERIODS, times = null, chosen = null, name: called = null }) {
  const [open, setOpen] = useState(false);
  const today = numbers?.today; const from = numbers?.from || ''; const to = numbers?.to || '';
  const name = called || (ask.period ? w.period(ask.period) : w.span(ask.from, ask.to));
  // An end before the start, or a day to come, cannot be chosen: the other date moves along.
  const pick = (side, v) => {
    if (!DAY.test(v) || v < '2010-01-01' || v > today) return;
    onAsk(side === 'from' ? { from: v, to: to < v ? v : to } : { from: from > v ? v : from, to: v });
  };
  return (
    <PlacePopover
      open={open} onOpenChange={setOpen} title={w.say('period')} align="start"
      trigger={<button type="button" aria-label={`${w.say('period')}: ${name}`} className={`inline-flex h-8 min-w-0 items-center gap-2 rounded-xl bg-white px-3 text-[13px] font-semibold ring-1 ring-zinc-900/10 transition hover:bg-zinc-100 max-md:h-11 max-md:flex-1 max-md:justify-between dark:bg-zinc-800/60 dark:ring-white/10 dark:hover:bg-zinc-700/60`}><CalendarDays size={15} className="shrink-0 max-md:hidden text-zinc-500 dark:text-zinc-400" aria-hidden="true" /><span className="truncate">{name}</span><ChevronDown size={14} className="shrink-0" aria-hidden="true" /></button>}
    >
      {times ? <div className="border-b border-zinc-900/10 pb-3 dark:border-white/10"><Times times={times} chosen={chosen} onPick={(k) => { onAsk({ period: k }); setOpen(false); }} w={w} /></div> : null}
      <div>
        {keys.map((k) => {
          const p = numbers?.periods.find((x) => x.key === k); const on = ask.period === k;
          return <button key={k} type="button" aria-pressed={on} onClick={() => { onAsk({ period: k }); setOpen(false); }} className={`${ITEM} items-center`}><span className="flex-1 whitespace-nowrap font-medium">{w.say(`period.${k}`)}</span>{p ? <span className={HINT}>{w.span(p.from, p.to)}</span> : null}{on ? <Check size={15} aria-hidden="true" /> : <i className="w-[15px]" />}</button>;
        })}
      </div>
      {numbers ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 border-t border-zinc-900/10 pt-3 dark:border-white/10">
            {['from', 'to'].map((side) => <label key={side} className={EYEBROW}>{w.say(`period.${side}`)}<input type="date" min="2010-01-01" max={today} value={side === 'from' ? from : to} onChange={(e) => pick(side, e.target.value)} className={`${FIELD} mt-1 w-full !px-2 font-normal text-zinc-900 dark:text-zinc-100 dark:[color-scheme:dark]`} /></label>)}
          </div>
          <p className={HINT}>{w.say('period.compared', { span: w.span(numbers.before.from, numbers.before.to) })}</p>
        </>
      ) : null}
    </PlacePopover>
  );
}

export function Reading({ busy, lastFetch, onRead, xPosts, all, w, disabled }) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const label = w.say(busy ? 'read.busy' : 'read.now');
  const go = (scope) => { setOpen(false); onRead(scope); };
  return (
    <PlacePopover
      open={open} onOpenChange={setOpen} title={w.say('read.now')} tip={label}
      trigger={<button type="button" aria-label={label} aria-busy={busy || undefined} disabled={busy || disabled} className={ICON}>{busy ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}</button>}
    >
      {all ? <p className={HINT}>{w.say('read.oneProject')}</p> : (
        <div>
          <button type="button" onClick={() => go('free')} className={ITEM}><RefreshCw size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span><span className="block font-medium">{w.say('read.free')}</span><span className={`block ${HINT}`}>{w.say('read.freeHint')}</span></span></button>
          <button type="button" onClick={() => go('all')} className={ITEM}><RefreshCw size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span><span className="block font-medium">{w.say('read.all')}</span><span className={`block ${HINT}`}>{w.count('read.allHint', xPosts)}</span></span></button>
        </div>
      )}
      <p className={HINT}>{lastFetch ? w.say('read.last', { when: say.when(lastFetch) }) : w.say('read.never')} {w.say('read.daily')}</p>
    </PlacePopover>
  );
}

export function TableFile({ numbers, onSave, w, disabled }) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const label = w.say('file.title');
  const go = (what) => { setOpen(false); onSave(what); };
  const n = numbers?.posts.length || 0; const total = numbers?.total || 0;
  const item = (what, name, hint) => <button type="button" onClick={() => go(what)} className={ITEM}><Download size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><span><span className="block font-medium">{name}</span><span className={`block ${HINT}`}>{hint}</span></span></button>;
  return (
    <PlacePopover
      open={open} onOpenChange={setOpen} title={label} tip={label}
      trigger={<button type="button" aria-label={label} disabled={disabled} className={phone ? ICON : `inline-flex h-8 items-center gap-1.5 rounded-xl bg-zinc-200/60 px-3 text-xs font-bold text-zinc-700 transition hover:bg-zinc-300/60 disabled:opacity-50 dark:bg-zinc-700/60 dark:text-zinc-200 dark:hover:bg-zinc-600/60`}><Download size={phone ? 15 : 14} aria-hidden="true" />{phone ? null : w.say('file.button')}</button>}
    >
      {numbers ? (
        <div>
          {n ? item('period', w.say('file.period'), `${w.span(numbers.from, numbers.to)}, ${w.count('posts', n)}`) : <p className={HINT}>{w.say(total ? 'file.nonePeriod' : 'file.none')}</p>}
          {total ? item('all', w.say('file.all'), w.say('file.since', { day: w.day(numbers.first), posts: w.count('posts', total) })) : null}
        </div>
      ) : null}
      {total ? <p className={HINT}>{w.say('file.note')}</p> : null}
    </PlacePopover>
  );
}

// `project` = the settings of the project in view, null over all projects.
export function Gear({ view, onView, onReset, project, w, disabled }) {
  const [open, setOpen] = useState(false);
  const label = w.say('gear');
  const changed = SECTIONS.some((k) => view.sections[k] !== view.defaults.sections[k]);
  return (
    <SettingsPanel
      open={open} onOpenChange={setOpen} title={label} scope={w.say('gear.forYou')} tip={label}
      trigger={<button type="button" aria-label={label} disabled={disabled} className={ICON}><Settings size={15} aria-hidden="true" /></button>}
    >
      <SettingGroup title={w.say('gear.sections')} action={changed ? <button type="button" onClick={onReset} className={`${LINK} text-xs max-md:min-h-11`}>{w.say('gear.reset')}</button> : null}>
        {SECTIONS.map((k) => <SwitchRow key={k} label={w.say(`section.${k}`)} checked={view.sections[k]} onChange={(on) => onView({ sections: { [k]: on } })} />)}
      </SettingGroup>
      <SettingGroup title={w.say('gear.start')}>
        <SelectRow label={w.say('gear.period')} value={view.period} options={PERIODS.map((k) => [k, w.say(`period.${k}`)])} onChange={(period) => onView({ period })} />
        <SelectRow label={w.say('gear.first')} value={view.first} options={['views', 'reactions'].map((k) => [k, w.metric(k)])} onChange={(first) => onView({ first })} />
      </SettingGroup>
      <SettingGroup title={w.say('gear.reading')} scope={project ? (project.name ? w.t('place.onlyProject', { project: project.name }) : null) : w.say('gear.oneProject')}>
        {project ? <SwitchRow label={w.say('gear.x')} hint={w.say(project.xLive || project.xOn ? 'gear.xHint' : 'gear.xConnect')} checked={project.xOn} onChange={project.onX} disabled={!project.xLive && !project.xOn} /> : null}
        {project ? <SelectRow label={w.say('gear.after')} value={String(project.after)} options={['3', '7'].map((k) => [k, w.say(`after.${k}`)])} onChange={project.onAfter} /> : null}
        {project ? BETAS.map((k) => <SwitchRow key={k} label={w.say(`beta.${k}`)} hint={w.say(`beta.${k}Hint`)} chip={w.t('radar.beta')} checked={project.beta[k] === true} onChange={(on) => project.onBeta(k, on)} disabled={!project.ready} />) : null}
      </SettingGroup>
    </SettingsPanel>
  );
}

export function Metric({ value, onChange, w }) {
  // On a phone as high as the period beside it.
  return <span className="max-md:[&_button]:h-10"><Segmented label={w.say('metric')} value={value} onChange={onChange} options={['views', 'reactions'].map((k) => ({ key: k, label: w.metric(k) }))} /></span>;
}
