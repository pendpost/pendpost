// Followers over time (beta, posting.beta.followers): what stands in the row of a network, and the line
// of the network that is chosen there. The engine reads one count a day (lib/followers.mjs); a day that
// was not read stays a gap, and no line is drawn across it.
import { useState } from 'react';
import { fmtInt } from '../../lib/format.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { AXIS_TEXT, Card, Change, ChartTip, HATCH, Head, Key, MUTED, Net, NetIcon, OWN_LINE, ROW, useWidth } from './parts.jsx';
import { netName } from './words.js';

export const followersOf = (followers, platform) => followers?.networks?.find((n) => n.platform === platform) || null;
const about = (f, count, w) => (f.rounded > 1 ? w.say('fol.about', { n: fmtInt(count) }) : fmtInt(count));
// Why no count is known in this period.
export const whyNone = (f, w) => {
  if (f.why === 'before_first') return w.say('fol.since', { day: w.day(f.since) });
  return w.say(['needs_scope', 'hidden', 'not_given'].includes(f.why) ? `fol.why.${f.why}` : 'fol.why.not_read');
};
export const changeText = (f, w) => {
  if (f.state === 'one_day') return w.say('fol.oneDay');
  if (f.state === 'under_step') return w.say('fol.underStep', { n: fmtInt(f.rounded) });
  if (f.state === 'same') return w.say('fol.same');
  return w.say(f.change > 0 ? 'fol.more' : 'fol.fewer', { n: fmtInt(Math.abs(f.change)) });
};

// In the row: "4,812 followers, +58".
export function RowFollowers({ f, w }) {
  if (!f) return null;
  const text = f.count === undefined
    ? w.say('fol.none', { why: whyNone(f, w) })
    : `${w.count('fol.count', f.count).replace(fmtInt(f.count), about(f, f.count, w))}${f.change && f.state !== 'under_step' ? `, ${f.change > 0 ? '+' : '\u2212'}${fmtInt(Math.abs(f.change))}` : ''}`;
  return <span data-followers={f.platform} className={`${MUTED} font-normal tabular-nums`}>{text}</span>;
}

// Networks pendpost reads no post numbers from, but that have followers: a quiet row each.
export function OnlyFollowers({ list, w, grid }) {
  return list.map((f) => (
    <div key={f.platform} data-net={f.platform} className={`${ROW} ${grid} min-h-[48px] px-2.5 py-2 max-md:px-2`}>
      <span className="grid justify-items-start gap-px"><Net platform={f.platform} size={17} /><RowFollowers f={f} w={w} /></span>
      <span className="max-md:hidden" />
      <span className={`${MUTED} max-md:order-3 max-md:col-span-2`}>{w.say('fol.noPosts', { network: netName(f.platform) })}</span>
    </div>
  ));
}

const L = 56; const R = 8; const T = 12; const B = 24;
export function Line({ f, w, width: W, height: H, setTip }) {
  const known = f.days.filter((d) => d.count !== null); const counts = known.map((d) => d.count);
  const lo = Math.min(...counts); const hi = Math.max(...counts); const pad = Math.max((hi - lo) * 0.15, (f.rounded || 1) * 1.2, 3);
  const n = f.days.length; const step = (W - L - R) / Math.max(1, n - 1);
  const x = (i) => (n === 1 ? L + (W - L - R) / 2 : L + step * i); const y = (v) => T + (H - B - T) * (1 - (v - lo + pad) / (hi - lo + 2 * pad));
  const lines = []; const holes = []; let line = []; let hole = null;
  f.days.forEach((d, i) => {
    // Another account is another line: nothing joins the two.
    if (line.length && (d.count === null || line.at(-1).account !== d.account)) { lines.push(line); line = []; }
    if (d.count === null) { hole ||= { a: i }; hole.b = i; } else { line.push({ ...d, i }); if (hole) { holes.push(hole); hole = null; } }
  });
  if (line.length) lines.push(line);
  if (hole) holes.push(hole);
  const end = lines.at(-1).at(-1);
  const edge = (i) => Math.min(W - R, Math.max(L, x(i)));
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={w.say('fol.line', { network: netName(f.platform), from: fmtInt(f.first.count), to: fmtInt(f.count), span: w.span(f.first.day, f.last.day) })} className="block">
      <defs><pattern id={`pp-fol-${f.platform}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" x2="0" y1="0" y2="6" strokeWidth="1.5" className="stroke-zinc-400 dark:stroke-zinc-500" /></pattern></defs>
      {(hi === lo ? [lo] : [lo, hi]).map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-zinc-900/10 dark:stroke-white/10" /><text x={L - 8} y={y(v) + 4} textAnchor="end" className={AXIS_TEXT}>{fmtInt(v)}</text></g>)}
      {holes.map(({ a, b }) => <rect key={a} data-gap="" x={edge(a - 0.5)} y={T} width={Math.max(2, edge(b + 0.5) - edge(a - 0.5))} height={H - B - T} fill={`url(#pp-fol-${f.platform})`} />)}
      {lines.map((l) => (l.length > 1 ? <path key={l[0].day} data-line="" d={`M${l.map((d) => `${x(d.i).toFixed(1)} ${y(d.count).toFixed(1)}`).join('L')}`} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-brand dark:stroke-brand-light" /> : <circle key={l[0].day} cx={x(l[0].i)} cy={y(l[0].count)} r="3" className="fill-brand dark:fill-brand-light" />))}
      <circle cx={x(end.i)} cy={y(end.count)} r="4" strokeWidth="2" className="fill-brand stroke-white dark:fill-brand-light dark:stroke-zinc-900" />
      <text x={L} y={H - 6} className={AXIS_TEXT}>{w.day(f.days[0].day)}</text>
      {n > 1 ? <text x={W - R} y={H - 6} textAnchor="end" className={AXIS_TEXT}>{w.day(f.days[n - 1].day)}</text> : null}
      {f.days.map((d, i) => <rect key={d.day} x={x(i) - step / 2} y="0" width={n === 1 ? W - L : step} height={H - B} fill="transparent" className="hover:fill-zinc-500/10" onPointerEnter={() => setTip({ x: x(i), y: d.count === null ? 34 : Math.max(34, y(d.count)), text: `${w.day(d.day)}: ${d.count !== null ? about(f, d.count, w) : w.say(d.why === 'before_first' ? 'fol.beforeFirst' : 'over.not_read')}` })} />)}
    </svg>
  );
}

// The chosen network: its count, the change, the line, and what is missing in it.
export function FollowersOf({ f, w, onConnect = null }) {
  const phone = useIsPhone();
  const [tip, setTip] = useState(null);
  const [box, width] = useWidth(800);
  if (!f) return null;
  const known = f.count !== undefined;
  const notes = [
    f.since && known && f.first.day === f.since && f.days[0].day < f.since ? w.say('fol.sinceLong', { day: w.day(f.since) }) : null,
    f.missing ? w.count('fol.missing', f.missing) : null,
    f.otherAccountUntil ? w.say('fol.otherAccount', { day: w.day(f.otherAccountUntil) }) : null,
    f.rounded > 1 ? w.say('fol.rounded', { network: netName(f.platform), n: fmtInt(f.rounded) }) : null,
  ].filter(Boolean);
  return (
    <Card label={w.say('fol.title', { network: netName(f.platform) })}>
      <Head title={<span className="inline-flex items-center gap-2"><NetIcon platform={f.platform} />{w.say('fol.title', { network: netName(f.platform) })}</span>}>
        {known ? <span className={`flex flex-wrap items-center gap-x-3.5 gap-y-1 md:ml-auto ${OWN_LINE}`}>{f.days.some((d) => d.count === null && d.why === 'not_read') ? <Key fill={HATCH}>{w.say('over.not_read')}</Key> : null}<b className="text-sm tabular-nums">{about(f, f.count, w)}</b><Change o={{ state: ['up', 'down'].includes(f.state) ? f.state : 'none', percent: 0 }} w={w} text={changeText(f, w)} label={changeText(f, w)} /></span> : null}
      </Head>
      {known ? <div ref={box} className="relative" onPointerLeave={() => setTip(null)}><Line f={f} w={w} width={width} height={phone ? 160 : 190} setTip={setTip} /><ChartTip tip={tip} width={width} /></div> : <p className={MUTED}>{w.say('fol.none', { why: whyNone(f, w) })}</p>}
      {notes.length ? <p className={`${MUTED} mt-1`}>{notes.join(' ')}</p> : null}
      {f.problem?.why === 'needs_scope' && onConnect ? <button type="button" onClick={() => onConnect(f.platform)} className="mt-1 text-xs font-semibold text-brand underline-offset-2 hover:underline dark:text-brand-light">{w.say('stopped.connect')}</button> : null}
    </Card>
  );
}
