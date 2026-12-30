// "Posting times": one weekly timetable per network (beta "Fixed posting times", owner's pick
// 29.12.2026, docs/ux/s3-times-frame.md). Every change is stored at once, with Undo; the first change
// to a network fixes the times it shows. Planned posts never move by it: the last line counts the
// ones that stand at a time that is gone.
import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Clock, Loader2, Plus, RefreshCw, TrendingUp, TriangleAlert, X } from 'lucide-react';
import { useT, tCount } from '../lib/i18n.js';
import { fmtDayMonthName, uiLocale } from '../lib/format.js';
import { laneLabel } from '../lib/failureCopy.js';
import { WEEK, binOf, dayName, daysText, hoursAhead, zoneName } from '../lib/zone.js';
import { BETTER_INK, BETTER_LINE } from '../lib/betterTime.js';
import { dropLeft, useLeft, usePostingTimes, useTimeNetworks, useTimesEdit } from '../lib/postingTimes.js';
import { useMoves } from '../lib/useMoves.js';
import { showToast } from './AppToast.jsx';
import { LINE_BUTTON, LINE_BUTTON_ROW, LINE_INFO, LINE_ROSE } from './ClashLine.jsx';
import { PLATFORM_META } from './ui.jsx';
import { parseClock } from './ui/parseClock.js';
import { PlaceHead, PlacePopover } from './ui/PlacePopover.jsx';
import { HINT } from './ui/SettingRow.jsx';
import { CHIP, TAP_TARGET } from './ui/recipes.js';
import { FIELD_SURFACE } from './ui/tokens.js';
import { Tip } from './ui/Tooltip.jsx';
import { cn } from './ui/cn.js';

const FIVE = WEEK.slice(0, 5);
const TIME_FIELD = `h-9 w-full rounded-xl px-2.5 text-[13px] font-bold tabular-nums placeholder:font-medium placeholder:text-zinc-500 max-sm:h-11 max-sm:text-base dark:placeholder:text-zinc-400`;
const SOLID = `border-0 ${FIELD_SURFACE}`;
const DASHED = 'border border-dashed border-zinc-400 bg-white dark:border-zinc-500 dark:bg-zinc-800/60';
const GRID = 'grid grid-cols-[4.75rem_minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-1.5 sm:grid-cols-[4.5rem_15.75rem_minmax(0,1fr)_1.75rem]';
export const LINK = 'text-xs font-semibold text-brand hover:underline dark:text-brand-light';
export const WINDOW = 'w-[37.5rem]';
const hhmm = (c) => `${String(c.h).padStart(2, '0')}:${String(c.m).padStart(2, '0')}`;
const clockOf = (text) => { const c = parseClock(text); return c ? hhmm(c) : null; };
// Numbers are kept per half hour (lib/best-time.mjs timeBin).
// 1.4, in German 1,4.
export const factorText = (x) => new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(x);
const NO_COUNTS = ['billed', 'no_numbers', 'stale'];
export const BetaTitle = ({ children }) => { const t = useT(); return <>{children} <span className={`${CHIP} ml-1.5 align-[1px]`}>{t('radar.beta')}</span></>; };

// Why there is no suggestion for a network, in one line; null when there is one.
export function whyText(network, best, t) {
  if (!best?.silent) return null;
  const n = laneLabel(network);
  if (best.why === 'few') return tCount(t, 'times.why.few', best.measured, { network: n, need: best.need });
  return t(`times.why.${best.why}`, { network: n, date: best.since ? fmtDayMonthName(best.since) : '' });
}

// `bare`: the window around it has the title already.
export default function PostingTimes({ network = null, networks = [], clientId = null, bare = false }) {
  const t = useT();
  const lanes = useTimeNetworks(network ? [network, ...networks] : networks, clientId);
  const { data, isError, refetch } = usePostingTimes({ networks: lanes, clientId, enabled: lanes.length > 0 });
  const { edit, viewOf, failed, clear } = useTimesEdit({ clientId, inline: true });
  const [picked, setPicked] = useState(network);
  const [bad, setBad] = useState(null);
  const title = bare ? null : <PlaceHead title={<BetaTitle>{t('times.title')}</BetaTitle>} />;

  if (isError) {
    return (
      <>
        {title}
        <div role="alert" className={LINE_ROSE}>
          <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_11rem]">{t('place.noAnswer')}</span>
          <button type="button" onClick={() => refetch()} className={LINE_BUTTON}><RefreshCw size={13} aria-hidden="true" /> {t('place.tryAgain')}</button>
        </div>
      </>
    );
  }
  const rows = (data?.on.slots && data.networks) || [];
  const shown = lanes.filter((l) => rows.some((r) => r.network === l));
  if (!shown.length) return <>{title}{lanes.length && !data ? <Loader2 size={16} className="mx-auto my-6 text-zinc-500 motion-safe:animate-spin dark:text-zinc-400" aria-label={t('place.loading')} /> : <p className={HINT}>{t('times.noNetworks')}</p>}</>;

  const lane = shown.includes(picked) ? picked : shown[0];
  const { source, times, perWeek, guess, best } = rows.find((r) => r.network === lane);
  const name = laneLabel(lane);
  const guessed = source !== 'fixed';
  const why = whyText(lane, best, t);
  const list = Object.entries(times).sort(([a], [b]) => a.localeCompare(b));
  const seen = best && !NO_COUNTS.includes(best.why) ? best.byTime : {};
  const extra = best?.time && !Object.keys(times).some((x) => binOf(x) === binOf(best.time)) ? best : null;
  const factors = list.some(([time]) => seen[binOf(time)]?.ratio);
  const ahead = hoursAhead(data.timeZone);

  // make(times of the network now) -> { "HH:MM": { add, remove } }, or null when there is nothing to do.
  const change = (make, said) => {
    setBad(null);
    const fresh = guessed ? `${t('times.nowFixed', { network: name })} ` : '';
    return edit(() => { const days = make(viewOf(lane).times); return days && [{ network: lane, days }]; }, `${fresh}${said}`);
  };
  const add = (time, days) => {
    if (days.every((d) => times[time]?.includes(d))) { showToast({ text: t('times.there', { time }) }); return; }
    change(() => ({ [time]: { add: days } }), `${name}: ${time}, ${daysText(days, t)}`);
  };
  const again = () => edit(() => [{ network: lane, rows: null }], guess === 'project' ? t('times.guessed', { network: name }) : t('times.started', { network: name, time: data.firstTime }));

  return (
    <>
      {title}
      {ahead ? <p className={`${HINT} flex items-center gap-1.5`}><Clock size={13} className="shrink-0" aria-hidden="true" />{t('times.zone', { zone: zoneName(data.timeZone) })} {tCount(t, ahead > 0 ? 'times.ahead' : 'times.behind', Math.abs(ahead))}</p> : null}
      <div role="group" aria-label={t('times.networks')} className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-[3px] dark:bg-zinc-800">
        {shown.map((l) => {
          const Icon = PLATFORM_META[l]?.Icon;
          const { perWeek: n } = rows.find((r) => r.network === l);
          const on = l === lane;
          const says = tCount(t, 'times.tab', n, { network: laneLabel(l) });
          return (
            <button
              key={l}
              type="button"
              aria-pressed={on}
              aria-label={says}
              onClick={() => { setPicked(l); setBad(null); clear(); }}
              className={cn('flex h-8 flex-auto items-center justify-center gap-1.5 rounded-[10px] px-2 text-xs font-bold transition max-sm:h-11', on ? 'bg-white shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white')}
            >
              {Icon ? <Icon size={14} className={PLATFORM_META[l].color} aria-hidden="true" /> : null}
              <span className={cn('max-sm:hidden', shown.length > 5 && !on && 'hidden')}>{laneLabel(l)}</span>
              <span className="font-medium tabular-nums text-zinc-500 dark:text-zinc-400">{n}</span>
            </button>
          );
        })}
      </div>
      <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
        <p className={`${HINT} min-w-0 ${guessed ? 'flex-[1_1_14rem]' : 'flex-auto'}`}>
          {guessed ? t(source === 'first' ? 'times.source.first' : 'times.source.project', { time: data.firstTime }) : perWeek ? tCount(t, 'times.source.fixed', perWeek) : t('times.source.none', { network: name })}
        </p>
        {guessed ? null : <button type="button" onClick={again} className={LINK}>{guess === 'project' ? t('times.again') : t('times.startAgain', { time: data.firstTime })}</button>}
      </div>
      <div className="grid gap-1.5 max-sm:gap-2.5" data-timetable="">
        {factors
          ? <div className={`${GRID} max-sm:hidden`} aria-hidden="true"><span className="col-start-3 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">{t('times.reactions')}</span></div> : null}
        {list.map(([time, days]) => (
          <Row
            key={`${lane} ${time}`}
            time={time}
            days={days}
            dashed={guessed}
            seen={seen[binOf(time)] || null}
            top={Boolean(best?.time) && binOf(best.time) === binOf(time)}
            onBad={setBad}
            onRename={(to) => change((now) => (now[time] ? { [time]: { remove: now[time] }, [to]: { add: now[time] } } : null), t('times.renamed', { network: name, from: time, to }))}
            onDay={(day, on, at) => change((now) => {
              if (at === time) return { [time]: { [on ? 'add' : 'remove']: [day] } };
              return { [time]: { remove: now[time] || [] }, [at]: { add: WEEK.filter((d) => (d === day ? on : now[time]?.includes(d))), remove: on ? [] : [day] } };
            }, t(on ? 'times.dayAdded' : 'times.dayGone', { network: name, day: dayName(day), time: at }))}
            onDelete={() => change(() => ({ [time]: { remove: WEEK } }), t('times.gone', { network: name, time }))}
          />
        ))}
        <AddRow key={lane} example={['12:30', '17:30', '09:00', '19:00'].find((x) => !times[x]) || '14:45'} onAdd={(time) => add(time, FIVE)} onBad={setBad} />
      </div>
      {bad ? <p role="alert" className="text-xs font-semibold text-red-600 dark:text-red-300">{t('times.notATime')}</p> : null}
      {extra ? (
        <div className={BETTER_LINE}>
          <TrendingUp size={15} className={`shrink-0 ${BETTER_INK}`} aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_14rem]">{t('times.bestExtra', { time: extra.time, factor: factorText(extra.ratio), n: extra.posts })}</span>
          <button type="button" onClick={() => add(extra.time, FIVE)} className={LINE_BUTTON_ROW}>{t('times.add')}</button>
        </div>
      ) : null}
      {best ? <p className={HINT}>{factors || !why ? t('times.compared') : ''} {why}</p> : null}
      <LeftPosts project={data.project} clientId={clientId} />
      {failed ? (
        <div role="alert" className={LINE_ROSE}>
          <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_14rem]">{t('times.notSaved')}</span>
          <button type="button" onClick={failed.again} className={LINE_BUTTON_ROW}><RefreshCw size={13} aria-hidden="true" /> {t('place.tryAgain')}</button>
        </div>
      ) : null}
    </>
  );
}

// One time of the week. A field that loses its focus to a click waits for the click: moving the row
// first would put another button under the pointer.
function Row({ time, days, dashed, seen, top, onBad, onRename, onDay, onDelete }) {
  const t = useT();
  const [draft, setDraft] = useState(null);
  const pending = useRef(null);
  const typed = draft === null ? time : clockOf(draft);
  useEffect(() => () => clearTimeout(pending.current), []);
  const store = () => {
    if (draft === null) return;
    if (!typed) { onBad(time); return; }
    setDraft(null);
    onBad(null);
    if (typed !== time) onRename(typed);
  };
  const leave = () => {
    if (!pointer.down) { store(); return; }
    pointer.after(() => { pending.current = setTimeout(store, 0); });
  };
  // A click in this row settles the open field with it.
  const settle = (fn) => () => { clearTimeout(pending.current); pointer.after(null); setDraft(null); onBad(null); fn(typed || time); };
  const evidence = seen ? tCount(t, 'times.posts', seen.posts) : '';
  return (
    <div className={`${GRID} max-sm:border-b max-sm:border-zinc-900/5 max-sm:pb-2.5 dark:max-sm:border-white/10`}>
      <input
        value={draft ?? time}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={leave}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); store(); } }}
        aria-label={t('times.time', { time })}
        aria-invalid={draft !== null && !typed}
        inputMode="numeric"
        autoComplete="off"
        maxLength={8}
        className={`${TIME_FIELD} ${dashed ? DASHED : SOLID}`}
      />
      <span className="grid grid-cols-7 gap-1 max-sm:col-span-full max-sm:row-start-2">
        {WEEK.map((day) => {
          const on = days.includes(day);
          return (
            <button
              key={day}
              type="button"
              aria-pressed={on}
              aria-label={`${dayName(day)} ${time}`}
              onClick={settle((at) => onDay(day, !on, at))}
              className={cn(
                'h-8 rounded-[9px] text-[11px] font-bold transition max-sm:h-11',
                !on ? 'text-zinc-500 ring-1 ring-inset ring-zinc-900/10 hover:ring-zinc-500 dark:text-zinc-400 dark:ring-white/10 dark:hover:ring-zinc-400'
                  : dashed ? 'bg-brand/10 text-brand border border-dashed border-brand dark:border-brand-light dark:bg-brand-light/10 dark:text-brand-light'
                    : 'bg-brand text-white dark:bg-brand-light dark:text-zinc-900',
              )}
            >
              {t(`planner.weekday.${day}`)}
            </button>
          );
        })}
      </span>
      <span className={cn('flex min-w-0 items-center gap-1 whitespace-nowrap text-xs tabular-nums max-sm:col-start-2 max-sm:row-start-1', top ? BETTER_INK : 'text-zinc-500 dark:text-zinc-400')}>
        {seen?.ratio ? (
          <Tip label={t('times.evidence', { factor: factorText(seen.ratio), n: seen.posts })}>
            <span className="flex items-center gap-1">{top ? <TrendingUp size={13} aria-hidden="true" /> : null}<b className={top ? '' : 'text-zinc-700 dark:text-zinc-200'}>{factorText(seen.ratio)}×</b> {evidence}</span>
          </Tip>
        ) : evidence}
      </span>
      <Tip label={t('times.take', { time })}>
        <button type="button" aria-label={t('times.take', { time })} onClick={settle(onDelete)} className={`${TAP_TARGET} grid h-7 w-7 place-items-center rounded-lg text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 max-sm:col-start-3 max-sm:row-start-1 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`}>
          <X size={14} aria-hidden="true" />
        </button>
      </Tip>
    </div>
  );
}

// Is a finger or button down, and what waits for it to come up.
const pointer = { down: false, wait: null, after: (fn) => { pointer.wait = fn; } };
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => { pointer.down = true; }, true);
  for (const end of ['pointerup', 'pointercancel']) window.addEventListener(end, () => { pointer.down = false; const fn = pointer.wait; pointer.wait = null; fn?.(); }, true);
}

function AddRow({ example, onAdd, onBad }) {
  const t = useT();
  const [text, setText] = useState('');
  const submit = (e) => {
    e.preventDefault();
    e.stopPropagation(); // the form around the window must not save
    const time = clockOf(text);
    onBad(time ? null : 'new');
    if (time) { setText(''); onAdd(time); }
  };
  return (
    <form onSubmit={submit} className={`${GRID} mt-1`}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={example} aria-label={t('times.new')} inputMode="numeric" autoComplete="off" maxLength={8} className={`${TIME_FIELD} ${SOLID}`} />
      <button type="submit" className={`${LINE_BUTTON} col-span-2 justify-self-start max-sm:h-11`}><Plus size={14} aria-hidden="true" /> {t('times.addWeek')}</button>
    </form>
  );
}

// "3 planned posts stay at 09:00, a time you took away": nothing moves unasked, and approved posts
// only when he includes them.
export function LeftPosts({ project, clientId = null, className = '' }) {
  const t = useT();
  const { moveMany } = useMoves();
  const [busy, setBusy] = useState(false);
  const list = useLeft(project, clientId);
  if (!list.length) return null;
  const approved = list.filter((p) => p.approved).length;
  const open = list.length - approved;
  const all = [...new Set(list.map((p) => p.time))].sort();
  const and = (words) => new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(words);
  const times = and(all);
  const networks = and([...new Set(list.flatMap((p) => p.networks))].map(laneLabel));
  const move = async (posts) => {
    setBusy(true);
    const rest = list.filter((p) => !posts.includes(p));
    if (await moveMany(posts.map((p) => ({ campaign: p.campaign, id: p.postId, clientId: clientId || undefined, approval: p.approved ? 'approved' : 'draft' }))) && rest.length) dropLeft(project, rest);
    setBusy(false);
  };
  const leave = () => {
    const back = dropLeft(project, list);
    showToast({ text: t('times.left.stay'), action: { label: t('cal.undo'), onClick: back }, duration: 10_000 });
  };
  return (
    <div role="status" className={`${LINE_INFO} ${className}`} data-left-posts="">
      <CalendarClock size={15} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_14rem]">
        {tCount(t, all.length > 1 ? 'times.left.many' : 'times.left', list.length, { times, networks })}
        {approved ? ` ${list.length === 1 ? t('times.left.itIs') : tCount(t, 'times.left.approved', approved)}` : ''}
      </span>
      <span className="flex flex-wrap gap-2 max-sm:w-full">
        {open && approved ? <button type="button" disabled={busy} onClick={() => move(list.filter((p) => !p.approved))} className={LINE_BUTTON_ROW}>{tCount(t, 'times.left.moveOpen', open)}</button> : null}
        <button type="button" disabled={busy} onClick={() => move(list)} className={LINE_BUTTON_ROW}>{list.length === 1 ? t('times.left.moveIt') : list.length === 2 ? t('times.left.moveBoth') : t('times.left.moveAll', { n: list.length })}</button>
        <button type="button" disabled={busy} onClick={leave} className={LINE_BUTTON_ROW}>{t('times.left.leave')}</button>
      </span>
    </div>
  );
}

// A button that opens the window where it stands ("Add a time" under the time field).
export function TimesButton({ label, network = null, networks = [], clientId = null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <PlacePopover open={open} onOpenChange={setOpen} title={t('times.title')} width={WINDOW} align="start" head={<PostingTimes network={network} networks={networks} clientId={clientId} />} trigger={<button type="button" className={LINE_BUTTON_ROW}>{label}</button>} />
  );
}
