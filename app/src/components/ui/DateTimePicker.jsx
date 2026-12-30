// DateTimePicker - the one place a time is set: the month on the left, that day's posting times on
// the right (free, or which post holds them), one exact time, and the next free slot on top. ISO
// string in, ISO string out; operates in the machine's local time (= the user's machine, the plan TZ).
// Picking a day only shows that day: the time is what sets it.
//
// `slots` = { campaign, postId, platforms, clientId } asks pendpost for the free slots
// (GET /api/slots); without it the picker is the month and the exact time.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar as CalendarIcon, CalendarClock, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from './Popover.jsx';
import { Tip } from './Tooltip.jsx';
import { cn } from './cn.js';
import { fmtMonthYear, fmtRowWhen, fmtWhenIn, fmtTime, fmtDayAria, fmtDayShort, fmtDayMonthName, addDays, localDayKey } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import { useNextSlot } from '../../lib/slots.js';
import { PLATFORM_META } from '../ui.jsx';
import { parseClock } from './parseClock.js';
import { keepsOpen } from './PlacePopover.jsx';
import PostingTimes, { LINK, WINDOW } from '../PostingTimes.jsx';
import { WEEK, dayName, otherClock } from '../../lib/zone.js';
import { TAP_TARGET, BTN_ICON } from './recipes.js';
import { FIELD_SURFACE } from './tokens.js';

// Monday-led; localized through the same planner.weekday.* keys the Planner uses,
// so the date popovers and the planner header share one source (no English leak).
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function monthGrid(anchor) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridStart = addDays(first, -((first.getDay() + 6) % 7)); // Monday-led
  return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
}

const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function DateTimePicker({ value, onChange, placeholder, renderTrigger, triggerClassName, disablePast = false, slots = null, footer = null, zone = null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // "Change my posting times" takes the place of the picker (beta "Fixed posting times").
  const [times, setTimes] = useState(false);
  const date = value ? new Date(value) : null;
  const valid = Boolean(date && !Number.isNaN(date.getTime()));
  const there = valid ? otherClock(date.toISOString(), zone, t) : null;
  const Panel = slots ? SlotPanel : TimePanel;
  // On a phone the picker needs most of the screen: the field goes up first, so it opens below it, whole.
  const field = useRef(null);
  const makeRoom = () => {
    const el = field.current;
    if (el && window.innerWidth < 640 && window.innerHeight - el.getBoundingClientRect().bottom < 460) el.scrollIntoView?.({ block: 'start' });
  };
  return (
    <>
    <Popover open={open} onOpenChange={(on) => { if (on) makeRoom(); setOpen(on); setTimes(false); }}>
      <PopoverTrigger asChild ref={field} style={{ scrollMarginTop: 72 }}>
        {renderTrigger ? (
          renderTrigger({ valid })
        ) : (
          <button
            type="button"
            // `triggerClassName` lets a caller align the trigger with its sibling
            // form fields (e.g. the Composer's FIELD_CLS select surface); the
            // translucent default stays for every existing call site.
            className={cn(
              `flex w-full items-center gap-2 text-sm`,
              triggerClassName || 'rounded-xl border-0 bg-white/60 px-3 py-2 ring-1 ring-zinc-900/5 transition hover:bg-white/80 dark:bg-zinc-800/40 dark:ring-white/10 dark:hover:bg-zinc-800/60',
              !valid && 'text-zinc-500 dark:text-zinc-400',
            )}
          >
            <CalendarIcon size={15} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">{valid ? fmtRowWhen(date.toISOString(), { near: true }) : (placeholder ?? t('ui.datePicker.placeholder'))}</span>
            <ChevronDown size={14} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={`grid max-h-[var(--radix-popover-content-available-height)] gap-2 overflow-y-auto ${times ? `grid-cols-1 !gap-3 p-3.5 text-sm ${WINDOW}` : `p-3 ${slots ? 'w-[33rem]' : 'w-[29rem]'}`} max-w-[calc(100vw-1rem)]`}
        // The picker opens on what it is for: the next free slot (or the chosen day), never the
        // text field, which would raise the keyboard on a phone.
        data-time-popover=""
        onInteractOutside={times ? keepsOpen : undefined}
      >
        {times ? <PostingTimes networks={slots.platforms || []} network={slots.platforms?.[0] || null} clientId={slots.clientId || null} /> : <Panel
          date={valid ? date : null}
          disablePast={disablePast}
          slots={slots}
          footer={footer}
          onTimes={() => setTimes(true)}
          onSet={(iso, meta) => { setOpen(false); onChange(iso, meta); }}
        />}
      </PopoverContent>
    </Popover>
    {there ? <p className="text-xs text-zinc-500 dark:text-zinc-400" data-other-clock="">{there}</p> : null}
    </>
  );
}

// The same panel with the free slots around the shown day. Three days are asked for, because the
// project's clock and this screen's may put a slot on different sides of midnight.
function SlotPanel({ slots, onTimes, ...rest }) {
  const [day, setDay] = useState(null);
  const base = day || (rest.date ? new Date(rest.date) : new Date());
  const { data } = useNextSlot({ ...slots, date: localDayKey(addDays(base, -1)), days: 3 });
  // Kept over a change of day, so the button on top does not blink away while the next day loads.
  const [last, setLast] = useState(null);
  useEffect(() => { if (data) setLast(data); }, [data]);
  const known = data || last;
  // `networks` in the answer: the fixed times are on.
  const fixed = Boolean(known?.networks);
  const zone = fixed || known?.suggestion ? known.timeZone : null;
  return <TimePanel {...rest} platforms={slots.platforms} next={known?.at || null} times={known?.slots || []} onDay={setDay} zone={zone} none={fixed && Boolean(data)} onTimes={fixed ? onTimes : null} />;
}

function TimePanel({ date, disablePast, footer, onSet, platforms = null, next = null, times = [], onDay = null, zone = null, none = false, onTimes = null }) {
  const t = useT();
  const [picked, setPicked] = useState(null);
  const start = date || (next ? new Date(next) : addDays(new Date(), 1));
  const day = picked || start;
  const dayKey = localDayKey(day);
  const [anchor, setAnchor] = useState(() => new Date(start.getFullYear(), start.getMonth(), 1));
  const [typed, setTyped] = useState(null);
  const [wrong, setWrong] = useState(false);
  const cells = useMemo(() => monthGrid(anchor), [anchor]);
  const month = anchor.getMonth();
  const todayKey = localDayKey(new Date());
  // Without a time yet the panel follows the offer once it is known.
  useEffect(() => {
    if (date || picked || !next) return;
    const d = new Date(next);
    setAnchor(new Date(d.getFullYear(), d.getMonth(), 1));
    onDay?.(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);

  const pickDay = (d) => { setPicked(d); setWrong(false); onDay?.(d); };
  const exact = typed ?? (date ? clock(date) : next ? clock(new Date(next)) : '09:00');
  const setExact = (e) => {
    e.preventDefault();
    e.stopPropagation(); // the form around the picker must not save
    const time = parseClock(exact);
    if (!time) { setWrong('format'); return; }
    const at = new Date(day);
    at.setHours(time.h, time.m, 0, 0);
    if (disablePast && at.getTime() <= Date.now()) { setWrong('past'); return; }
    onSet(at.toISOString());
  };
  // What the typed time is on the project's clock.
  const asTyped = zone && typed !== null ? parseClock(typed) : null; // the rows say it for the others
  const thereExact = asTyped ? otherClock(new Date(new Date(day).setHours(asTyped.h, asTyped.m, 0, 0)).toISOString(), zone, t) : null;
  const rows = times.filter((s) => localDayKey(new Date(s.at)) === dayKey);
  const isValue = (iso) => Boolean(date) && Math.floor(date.getTime() / 60_000) === Math.floor(Date.parse(iso) / 60_000);

  return (
    <>
      {next && !isValue(next) ? (
        <button
          type="button"
          onClick={() => onSet(next, { next: true })}
          className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-brand px-3 py-1.5 text-xs font-bold text-white transition hover:brightness-95 dark:bg-brand-light dark:text-zinc-900`}
        >
          <CalendarClock size={14} aria-hidden="true" /> {t('cal.nextAt', { at: fmtWhenIn(next) })}
        </button>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
        <div className="mx-auto">
          <div className="mb-1 flex items-center justify-between">
            <button type="button" aria-label={t('ui.datePicker.prevMonth')} onClick={() => setAnchor((a) => new Date(a.getFullYear(), a.getMonth() - 1, 1))} className={`${TAP_TARGET} rounded-lg p-1.5 transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60`}>
              <ChevronLeft size={15} aria-hidden="true" />
            </button>
            <span className="font-display text-sm font-bold">{fmtMonthYear(anchor)}</span>
            <button type="button" aria-label={t('ui.datePicker.nextMonth')} onClick={() => setAnchor((a) => new Date(a.getFullYear(), a.getMonth() + 1, 1))} className={`${TAP_TARGET} rounded-lg p-1.5 transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60`}>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {WEEKDAYS.map((d) => (
              <div key={d} className="grid h-7 w-8 place-items-center text-[10px] font-bold text-zinc-500 dark:text-zinc-400 max-sm:w-10">{t(`planner.weekday.${d}`)}</div>
            ))}
            {cells.map((cell, i) => {
              const key = localDayKey(cell);
              const inMonth = cell.getMonth() === month;
              const isToday = key === todayKey;
              const isSel = key === dayKey;
              // Opt-in (reschedule pickers): a past day cannot be a valid schedule.
              const isPast = disablePast && key < todayKey;
              // On a phone a week that is over only pushes the days he can pick out of sight.
              const overWeek = disablePast && localDayKey(cells[i - (i % 7) + 6]) < todayKey;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={isPast}
                  aria-label={fmtDayAria(cell)}
                  aria-pressed={isSel}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => pickDay(cell)}
                  className={cn(
                    `grid h-8 w-8 place-items-center rounded-lg text-xs tabular-nums transition max-sm:h-10 max-sm:w-10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`,
                    overWeek && 'max-sm:hidden',
                    isSel
                      ? 'bg-brand font-bold text-white dark:bg-brand-light dark:text-zinc-900'
                      : isToday
                        ? 'font-bold text-brand ring-1 ring-brand/40 dark:text-brand-light'
                        : inMonth
                          ? 'hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60'
                          : 'text-zinc-500 hover:bg-zinc-200/40 dark:text-zinc-400 dark:hover:bg-zinc-800/40',
                  )}
                >
                  {cell.getDate()}
                </button>
              );
            })}
          </div>
        </div>
        {/* On a phone the times come first: the calendar alone fills what is left above the field. */}
        <div className="flex min-w-0 flex-col gap-1 max-sm:order-first">
          <p className="mb-0.5 mt-1.5 text-[11px] font-bold tracking-tight text-zinc-500 dark:text-zinc-400">{`${fmtDayShort(day)} ${fmtDayMonthName(day)}`}</p>
          {rows.length ? (
            <ul className="-mx-1 max-h-60 space-y-1 overflow-y-auto px-1 py-0.5" data-day-times="">
              {rows.map((s) => <TimeRow key={s.at} slot={s} current={isValue(s.at)} platforms={platforms} there={otherClock(s.at, zone, t)} onSet={onSet} />)}
            </ul>
          ) : none && dayKey >= todayKey ? <p className="py-1 text-xs text-zinc-500 dark:text-zinc-400" data-no-time="">{dayKey === todayKey ? t('times.noneToday') : t('times.noneOn', { day: dayName(WEEK[(day.getDay() + 6) % 7]) })}</p> : null}
          <form onSubmit={setExact} className="mt-1 flex flex-wrap items-center gap-2 text-xs font-medium">
            <label htmlFor="pp-exact-time" className="flex-1 whitespace-nowrap">{t('cal.exact')}</label>
            <span className="flex items-center gap-1.5">
              <input
                id="pp-exact-time"
                value={exact}
                onChange={(e) => { setTyped(e.target.value); setWrong(false); }}
                onFocus={(e) => e.target.select()}
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                aria-invalid={Boolean(wrong)}
                aria-describedby={wrong ? 'pp-exact-wrong' : undefined}
                className={`h-9 w-[4.75rem] rounded-xl border-0 px-3 text-sm tabular-nums ${FIELD_SURFACE}`}
              />
              <Tip label={t('cal.exactSet')}>
                <button type="submit" aria-label={t('cal.exactSet')} className={`${BTN_ICON} ${TAP_TARGET} h-9 w-9`}>
                  <Check size={15} aria-hidden="true" />
                </button>
              </Tip>
            </span>
            {thereExact ? <span className="basis-full text-[11px] font-normal text-zinc-500 dark:text-zinc-400">{thereExact}</span> : null}
            {wrong ? <span id="pp-exact-wrong" role="alert" className="basis-full text-[11px] font-bold text-red-600 dark:text-red-300">{t(wrong === 'past' ? 'cal.past' : 'cal.format')}</span> : null}
          </form>
          {footer}
        </div>
      </div>
      {onTimes ? <button type="button" onClick={onTimes} className={`${LINK} min-h-6 justify-self-start`}>{t('times.change')}</button> : null}
    </>
  );
}

function TimeRow({ slot, current, platforms, there, onSet }) {
  const t = useT();
  const time = fmtTime(slot.at);
  const { taken } = slot;
  const lane = taken ? (taken.platforms || []).find((p) => !platforms || platforms.includes(p)) || taken.platforms?.[0] : null;
  const Icon = lane ? PLATFORM_META[lane]?.Icon : null;
  const name = taken ? t('cal.taken', { time, title: taken.title }) : t('cal.freeAria', { time });
  return (
    <li>
      <Tip label={taken ? name : undefined}>
        <button
          type="button"
          onClick={() => onSet(slot.at)}
          aria-label={name}
          aria-pressed={current}
          data-taken={taken ? '' : undefined}
          className={cn(
            `flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 text-left text-xs transition max-sm:min-h-11`,
            taken
              ? 'bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-200'
              : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700',
            current && 'ring-2 ring-inset ring-brand dark:ring-brand-light',
          )}
        >
          <b className={`tabular-nums ${taken ? '' : 'text-zinc-900 dark:text-zinc-50'}`}>{time}</b>
          <span className="min-w-0 flex-1 truncate">{taken ? taken.title : there || t('cal.free')}</span>
          {Icon ? <Icon size={13} className="shrink-0" aria-hidden="true" /> : null}
        </button>
      </Tip>
    </li>
  );
}
