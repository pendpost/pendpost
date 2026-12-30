// The small pieces the sections of the numbers page share.
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, EyeOff } from 'lucide-react';
import { fmtInt } from '../../lib/format.js';
import { PLATFORM_META } from '../ui.jsx';
import { TAP_TARGET } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { netName } from './words.js';

export const MUTED = 'text-xs text-zinc-500 dark:text-zinc-400';
export const LINK = `rounded font-semibold text-brand underline-offset-2 hover:underline dark:text-brand-light`;
export const ACT = `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-zinc-200/60 px-3 text-xs font-bold text-zinc-700 transition hover:bg-zinc-300/60 max-md:h-11 dark:bg-zinc-700/60 dark:text-zinc-200 dark:hover:bg-zinc-600/60`;
export const NOW_FILL = 'bg-brand dark:bg-brand-light';
export const BEFORE_FILL = 'bg-zinc-400 dark:bg-zinc-500';
const ROW_LINE = 'before:pointer-events-none before:absolute before:inset-x-2.5 before:top-0 before:h-px before:bg-zinc-900/5 first:before:hidden dark:before:bg-white/5';
export const ROW = `relative ${ROW_LINE}`;
export const HOVER = 'transition hover:bg-zinc-500/[0.06]';
export const OPEN_ROW = 'my-1 rounded-xl bg-zinc-100 before:hidden dark:bg-zinc-800';

export function Card({ label, className = '', children }) {
  return <section aria-label={label} className={`glass-panel group/card rounded-2xl px-5 py-4 max-md:px-3 max-md:py-3.5 ${className}`}>{children}</section>;
}

// Put a section away where it stands. It shows while the pointer or the focus is in its card, and
// always where there is no pointer to hover with, so the page itself stays as calm as it was picked.
// With a pointer it stands in the padding of the card and takes no room; on a touch screen it has one place,
// the end of the first line, and `AWAY_ROOM` keeps that free (`inline`: in the row).
export const AWAY_ROOM = '[@media(hover:none)]:pr-8';
// On the phone, what belongs to a head stands on a line of its own, over the full width of the card.
export const OWN_LINE = 'max-md:basis-full max-md:[@media(hover:none)]:-mr-8 max-md:[@media(hover:none)]:basis-[calc(100%+2rem)]';
export function PutAway({ id, name, onHide, w, inline = false, className = '' }) {
  if (!onHide) return null;
  const label = w.say('hide', { section: name });
  return (
    <span className={`shrink-0 ${inline ? '' : '[@media(hover:hover)]:absolute [@media(hover:none)]:absolute [@media(hover:none)]:right-0 [@media(hover:none)]:top-0.5 [@media(hover:hover)]:-right-[20px] [@media(hover:hover)]:top-1/2 [@media(hover:hover)]:-translate-y-1/2'} ${className}`}><Tip label={label}>
      <button type="button" aria-label={label} onClick={() => onHide(id)} className={`${TAP_TARGET} grid h-7 ${inline ? 'w-7' : 'w-7 [@media(hover:hover)]:w-[15px]'} shrink-0 place-items-center rounded-lg text-zinc-500 opacity-0 transition hover:bg-zinc-500/10 focus-visible:opacity-100 group-hover/card:opacity-100 group-focus-within/card:opacity-100 [@media(hover:none)]:opacity-100 dark:text-zinc-400`}>
        <EyeOff size={13} aria-hidden="true" />
      </button>
    </Tip></span>
  );
}

// The head of a card: its title, the way to put it away, and what belongs to it.
export function Head({ title, children, end = null }) {
  return (
    <div className={`relative mb-2 flex min-h-8 flex-wrap items-center gap-x-3.5 gap-y-1.5 ${end ? AWAY_ROOM : ''}`}>
      <h2 className="min-w-0 text-pretty text-sm font-bold max-md:tracking-tight">{title}</h2>
      {children}
      {end}
    </div>
  );
}

export function NetIcon({ platform, size = 16 }) {
  const Icon = PLATFORM_META[platform]?.Icon;
  return Icon ? <Icon size={size} className={`shrink-0 ${PLATFORM_META[platform].color}`} aria-hidden="true" /> : null;
}
export function Net({ platform, size = 16 }) {
  return <span className="inline-flex min-w-0 items-center gap-2 text-sm font-bold"><NetIcon platform={platform} size={size} />{netName(platform)}</span>;
}

export function Bar({ value, of, before = false, muted = false }) {
  return (
    <span className="flex h-[18px] items-center gap-2 text-[13px]">
      <i className={`block h-3 rounded-r ${before ? BEFORE_FILL : NOW_FILL}`} style={{ width: `calc((100% - 64px) * ${Math.max(0.01, of > 0 ? value / of : 0).toFixed(4)})` }} />
      <b className={`shrink-0 tabular-nums ${muted ? 'font-medium text-zinc-500 dark:text-zinc-400' : 'font-semibold'}`}>{fmtInt(value)}</b>
    </span>
  );
}

// Up is green, down is amber: a weaker period is worth a look, it is no failure, so never red.
// `label`: the words of a change that is no percentage.
export function Change({ o, text, w, small = false, label = null }) {
  const size = small ? 'text-xs' : 'text-[13px]';
  if (o.state !== 'up' && o.state !== 'down') return <span className={`${size} text-zinc-500 dark:text-zinc-400 ${small ? 'font-medium' : 'font-semibold'}`}>{text}</span>;
  const up = o.state === 'up'; const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap font-semibold ${size} ${up ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
      <Icon size={13} aria-hidden="true" />{label || w.say(`${up ? 'more' : 'less'}${o.perDay ? 'PerDay' : ''}`, { n: fmtInt(Math.abs(o.percent)) })}
    </span>
  );
}

export function Key({ fill, children }) {
  return <span className={`inline-flex items-center gap-1.5 tabular-nums ${MUTED}`}><i className={`h-2.5 w-2.5 shrink-0 rounded-[3px] ${fill}`} />{children}</span>;
}
export const HATCH = 'bg-[repeating-linear-gradient(135deg,#a1a1aa_0_1.5px,transparent_1.5px_4px)] dark:bg-[repeating-linear-gradient(135deg,#71717a_0_1.5px,transparent_1.5px_4px)]';

export function Fold({ open, size = 15 }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return <Icon size={size} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />;
}

export function More({ shown, all, onMore, w }) {
  if (shown >= all) return null;
  return (
    <button type="button" onClick={onMore} className={`mt-2.5 flex min-h-10 w-full items-center justify-between gap-2 rounded-xl bg-brand/10 px-3.5 text-[13px] font-semibold text-brand transition hover:bg-brand/15 max-md:min-h-11 dark:bg-brand-light/10 dark:text-brand-light`}>
      {w.say('showMore', { n: fmtInt(Math.min(50, all - shown)) })}
      <span className={`${MUTED} font-normal`}>{w.say('of', { n: fmtInt(shown), all: fmtInt(all) })}</span>
    </button>
  );
}

// ---------- charts ----------
export const AXIS_TEXT = 'fill-zinc-500 text-[11px] tabular-nums dark:fill-zinc-400';
export function useWidth(fallback) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}
// Round steps for an axis from 0, at most four lines.
export function ticks(max) {
  const e = 10 ** Math.floor(Math.log10(max / 2 || 1));
  const step = Math.max(1, Math.ceil([1, 2, 2.5, 5, 10].map((x) => x * e).find((x) => max / x <= 3.001) || 10 * e));
  const out = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(v);
  return out;
}
// The value under the pointer. `x` is the middle of the mark, in the picture's own pixels.
export function ChartTip({ tip, width }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x, 70), width - 70);
  return <span role="presentation" className="pointer-events-none absolute z-10 w-max max-w-[15rem] -translate-x-1/2 -translate-y-full rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium leading-snug text-zinc-50 shadow-xl dark:bg-zinc-100 dark:text-zinc-900" style={{ left, top: tip.y - 6 }}>{tip.text}</span>;
}
