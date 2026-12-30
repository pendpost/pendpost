// What came in: what all posts of a network brought during the period, old ones too. Off at first.
// Three sections that belong together: a tile per network, the chosen network over time, and the
// posts it came from. The network is chosen in the tiles; without them the first of the others offers it.
import { useMemo, useState } from 'react';
import { ChartColumn, Table2 } from 'lucide-react';
import { fmtInt } from '../../lib/format.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { ACT, AXIS_TEXT, BEFORE_FILL, Card, Change, ChartTip, Fold, HATCH, Head, Key, LINK, More, MUTED, Net, NetIcon, NOW_FILL, OWN_LINE, Bar, PutAway, ticks, useWidth } from './parts.jsx';
import { PostMeta, PostRow, Title } from './Posts.jsx';
import { netName } from './words.js';

const canSay = (n, m) => n.cameIn[m].now !== undefined;

function Tile({ n, metric, w, picked, onPick, onXOn }) {
  const o = n.cameIn[metric]; const network = netName(n.platform);
  const box = 'grid min-h-[124px] content-start justify-items-start gap-0.5 rounded-xl px-3.5 py-3 text-start'; const calm = 'bg-zinc-100 dark:bg-zinc-800';
  if (o.now === undefined) return (
    <div className={`${box} ${calm}`}>
      <Net platform={n.platform} />
      <span className={`${MUTED} mt-1`}>{o.state === 'off' ? onXOn?.reason || w.say('xOff') : o.state === 'not_given' ? w.say(`gives.${metric}`, { network }) : w.say(`tile.${o.state}`, { network })}</span>
      {o.state === 'off' && onXOn ? <button type="button" onClick={onXOn.run} className={`${LINK} text-xs`}>{onXOn.label}</button> : null}
    </div>
  );
  const notes = [o.before !== undefined ? w.say('beforeN', { n: fmtInt(o.before) }) : null, n.readForDays ? w.say('tile.first14') : null, o.missed && !(o.state === 'part' && o.why === 'not_read') ? w.say('came.missed') : null].filter(Boolean);
  const inside = (
    <>
      <Net platform={n.platform} />
      <strong className="mt-1 text-[22px] font-bold leading-tight tracking-tight tabular-nums">{fmtInt(o.now)}</strong>
      <Change o={o} text={w.cameState(o)} w={w} />
      {notes.length ? <span className={MUTED}>{notes.join(', ')}</span> : null}
    </>
  );
  // A tile chooses the network of the two sections below. Without them there is nothing to choose.
  if (!onPick) return <div className={`${box} ${calm}`}>{inside}</div>;
  return (
    <button type="button" aria-pressed={picked} onClick={() => onPick(n.platform)} className={`${box} transition ${picked ? 'bg-brand/10 ring-[1.5px] ring-inset ring-brand dark:bg-brand-light/10 dark:ring-brand-light' : `${calm} hover:ring-1 hover:ring-inset hover:ring-zinc-400 dark:hover:ring-zinc-500`}`}>{inside}</button>
  );
}

function NetPick({ list, value, onPick, w }) {
  if (list.length < 2) return null;
  return (
    <span role="group" aria-label={w.say('networks.network')} className="flex flex-wrap gap-1.5">
      {list.map((n) => <button key={n.platform} type="button" aria-pressed={value === n.platform} aria-label={netName(n.platform)} onClick={() => onPick(n.platform)} className={`grid h-8 w-8 place-items-center rounded-xl transition max-md:h-11 max-md:w-11 ${value === n.platform ? 'bg-brand/10 ring-[1.5px] ring-inset ring-brand dark:bg-brand-light/10 dark:ring-brand-light' : 'hover:bg-zinc-500/10'}`}><NetIcon platform={n.platform} /></button>)}
    </span>
  );
}

const GAPS = new Set(['not_read', 'with', 'before_build', 'missed']);
function Over({ n, metric, w, end, pick }) {
  const phone = useIsPhone();
  const [asTable, setAsTable] = useState(false);
  const [tip, setTip] = useState(null);
  const [box, width] = useWidth(800);
  const { step, list } = n.over;
  const hasB = n.cameIn[metric].before !== undefined && list.some((o) => typeof o.before?.[metric] === 'number');
  const label = (o) => (step === 'day' ? w.day(o.from) : step === 'week' ? w.span(o.from, o.to) : w.month(o.from));
  const gap = (o) => w.say(`over.${o.why || 'not_known'}`, { day: o.day ? w.day(o.day) : '' });
  const val = (o) => (typeof o[metric] === 'number' ? o[metric] : null);
  const before = (o) => (hasB && typeof o.before?.[metric] === 'number' ? o.before[metric] : null);
  const last = list[list.length - 1];
  const holes = list.filter((o) => GAPS.has(o.why));
  const name = `${netName(n.platform)} ${w.say(`over.per.${step}`)}`;
  return (
    <Card label={w.say('section.chart')}>
      <Head title={<span className="inline-flex items-center gap-2"><NetIcon platform={n.platform} />{w.say('over.title', { metric: w.metric(metric), name })}</span>} end={end}>
        {pick}
        <span className={`flex flex-wrap items-center gap-x-3.5 gap-y-1.5 md:ml-auto ${OWN_LINE}`}>
          {hasB ? <><Key fill={NOW_FILL}>{w.say('thisPeriod')}</Key><Key fill={BEFORE_FILL}>{w.say('before')}</Key></> : null}
          {holes.length ? <Key fill={HATCH}>{w.say(holes.some((o) => o.why === 'before_build') ? 'over.not_known' : holes.some((o) => o.why === 'missed') ? 'over.notAll' : 'over.not_read')}</Key> : null}
          <button type="button" aria-pressed={asTable} onClick={() => setAsTable(!asTable)} className={`${ACT} max-md:ml-auto`}>{asTable ? <ChartColumn size={14} aria-hidden="true" /> : <Table2 size={14} aria-hidden="true" />}{w.say(asTable ? 'over.asChart' : 'over.asNumbers')}</button>
        </span>
      </Head>
      {asTable ? (
        <div className="overflow-x-auto">
          <table className="w-full max-w-[620px] text-[13px] tabular-nums">
            <thead><tr className={MUTED}><th scope="col" className="py-1.5 text-start font-bold">{w.say('over.time')}</th><th scope="col" className="py-1.5 text-end font-bold">{w.metric(metric)}</th>{hasB ? <th scope="col" className="py-1.5 text-end font-bold">{w.say('over.before')}</th> : null}</tr></thead>
            <tbody>{list.map((o) => <tr key={o.from} className="border-t border-zinc-900/5 dark:border-white/5"><td className="py-1.5">{label(o)}</td><td className="py-1.5 text-end">{val(o) !== null ? fmtInt(val(o)) : <span className={MUTED}>{gap(o)}</span>}</td>{hasB ? <td className="py-1.5 text-end">{before(o) !== null ? fmtInt(before(o)) : o.before ? <span className={MUTED}>{gap(o.before)}</span> : ''}</td> : null}</tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div ref={box} className="relative" onPointerLeave={() => setTip(null)}><Bars {...{ list, step, width, phone, hasB, label, gap, val, before, w, setTip }} title={`${w.metric(metric)}, ${name}`} /><ChartTip tip={tip} width={width} /></div>
      )}
      {!asTable && last?.why === 'not_over' ? <p className={`${MUTED} mt-1`}>{w.say('over.today', { day: w.day(last.to) })}</p> : null}
    </Card>
  );
}

function Bars({ list, step, width: W, phone, hasB, label, gap, val, before, w, setTip, title }) {
  const H = phone ? 190 : 230; const L = 54; const B = 26; const T = 10;
  const steps = ticks(Math.max(1, ...list.flatMap((o) => [val(o) || 0, before(o) || 0]))); const top = steps[steps.length - 1];
  const y = (v) => T + (H - B - T) * (1 - Math.max(0, v) / top);
  const sw = (W - L) / list.length; const bw = Math.max(1, Math.min(24, hasB ? (sw - 6) / 2 : sw - 4));
  const room = step === 'day' ? 52 : step === 'week' ? (phone ? 44 : 104) : 78;
  const every = Math.ceil(room / sw) || 1;
  const bar = (x, v, cls) => {
    const h = H - B - y(v);
    if (h < 0.5) return <rect x={x} y={H - B - 1} width={bw} height="1" className={cls} />;
    const r = Math.min(4, h, bw / 2);
    return <path d={`M${x} ${H - B}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} className={cls} />;
  };
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} className="block">
      <defs><pattern id="pp-gap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" x2="0" y1="0" y2="6" strokeWidth="1.5" className="stroke-zinc-400 dark:stroke-zinc-500" /></pattern></defs>
      {steps.map((v) => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} className="stroke-zinc-900/10 dark:stroke-white/10" /><text x={L - 8} y={y(v) + 4} textAnchor="end" className={AXIS_TEXT}>{fmtInt(v)}</text></g>)}
      {list.map((o, i) => {
        const x = L + i * sw; const x0 = x + (sw - (hasB ? bw * 2 + 2 : bw)) / 2; const v = val(o); const b = before(o);
        const text = `${label(o)}: ${v !== null ? fmtInt(v) : gap(o)}${b !== null ? `, ${w.say('over.beforeAt', { span: w.span(o.before.from, o.before.to), n: fmtInt(b) })}` : ''}`;
        return (
          <g key={o.from}>
            {GAPS.has(o.why) ? <rect data-gap="" x={x + 1} y={T} width={Math.max(1, sw - 2)} height={H - B - T} fill="url(#pp-gap)" /> : null}
            {b !== null ? bar(x0, b, 'fill-zinc-400 dark:fill-zinc-500') : null}
            {v !== null ? bar(x0 + (hasB ? bw + 2 : 0), v, 'fill-brand dark:fill-brand-light') : null}
            {i % every === 0 && x + sw / 2 + room / 2 <= W + 8 ? <text x={x + sw / 2} y={H - 7} textAnchor="middle" className={AXIS_TEXT}>{phone && step === 'week' ? w.day(o.from) : label(o)}</text> : null}
            <rect x={x} y="0" width={sw} height={H - B} fill="transparent" className="hover:fill-zinc-500/10" onPointerEnter={() => setTip({ x: x + sw / 2, y: Math.max(30, y(Math.max(v || 0, b || 0))), text })} />
          </g>
        );
      })}
    </svg>
  );
}

function Brought({ n, numbers, metric, w, end, pick, partly, all, onOpenPost }) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(null);
  const [more, setMore] = useState(0);
  const names = Object.fromEntries(numbers.projects.map((p) => [p.id, p.name]));
  const rows = useMemo(() => new Map([...numbers.posts, ...numbers.older].map((p) => [`${p.project}/${p.key}`, p])), [numbers]);
  const list = (n.brought || []).map((b) => ({ id: `${b.project}/${b.key}`, p: rows.get(`${b.project}/${b.key}`), v: b[metric] })).filter((b) => b.p && b.v > 0).sort((a, b) => b.v - a.v);
  const sum = list.reduce((s, b) => s + b.v, 0);
  const old = list.filter((b) => b.p.day < numbers.from);
  const rest = (n.cameIn[metric].now || 0) - sum;
  const limit = (phone ? 10 : 15) + more * 50;
  const network = netName(n.platform);
  return (
    <Card label={w.say('section.brought')}>
      <Head title={w.say('brought.title', { network })} end={end}>{partly ? <span className={MUTED}>{partly}</span> : null}<span className="ml-auto">{pick}</span></Head>
      {list.length ? <p className="mb-2 text-[13px] text-zinc-600 dark:text-zinc-300">{old.length ? w.t(old.length === 1 ? 'numbers.brought.old.one' : 'numbers.brought.old', { percent: fmtInt(Math.round((old.reduce((s, b) => s + b.v, 0) / sum) * 100)), n: fmtInt(old.length) }) : w.say('brought.new')}{rest > 0 ? ` ${w.say('brought.rest', { n: fmtInt(rest), metric: w.metricIn(metric) })}` : ''}</p> : <p className={`${MUTED} py-3`}>{rest > 0 ? w.say('brought.rest', { n: fmtInt(rest), metric: w.metricIn(metric) }) : w.say('brought.none', { network })}</p>}
      {list.slice(0, limit).map(({ id, p, v }) => (
        <PostRow key={id} p={p} metric={metric} w={w} open={open === id} onOpen={() => setOpen(open === id ? null : id)} typical={null} clientId={all ? p.project : null} onOpenPost={onOpenPost}>
          <span className="grid items-center gap-x-3 gap-y-1 max-md:grid-cols-[minmax(0,1fr)_15px] md:min-h-10 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_15px]">
            <span className="grid gap-px"><Title p={p} w={w} open={open === id} /><PostMeta p={p} w={w} project={all ? names[p.project] : null} /></span>
            <span className="max-md:order-4 max-md:col-span-2"><Bar value={v} of={list[0].v} /></span>
            <Fold open={open === id} />
          </span>
        </PostRow>
      ))}
      <More shown={Math.min(limit, list.length)} all={list.length} onMore={() => setMore(more + 1)} w={w} />
    </Card>
  );
}

export function CameIn({ numbers, metric, w, on, onHide, all, onOpenPost, onXOn }) {
  const [chosen, setChosen] = useState(null);
  if (!on.tiles && !on.chart && !on.brought) return null;
  const can = numbers.networks.filter((n) => canSay(n, metric) && n.over);
  const n = can.find((x) => x.platform === chosen) || can[0] || null;
  const pick = on.tiles || !n ? null : <NetPick list={can} value={n.platform} onPick={setChosen} w={w} />;
  const away = (id) => <PutAway id={id} name={w.say(`section.${id}`)} onHide={onHide} w={w} />;
  const compared = numbers.networks.some((x) => x.cameIn[metric].before !== undefined);
  return (
    <>
      {on.tiles ? (
        <Card label={w.say('section.tiles')}>
          <Head title={w.say('tiles.title', { metric: w.metric(metric) })} end={away('tiles')}>
            <span className={`${MUTED} md:-ml-1.5`}>{w.say('tiles.counts')}</span>
            {compared ? <span className={`${MUTED} md:ml-auto`}>{w.say('beforeSpan', { span: w.span(numbers.before.from, numbers.before.to) })}</span> : <span className="ml-auto" />}
          </Head>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 md:gap-2.5 lg:grid-cols-4">{numbers.networks.map((x) => <Tile key={x.platform} n={x} metric={metric} w={w} picked={n?.platform === x.platform} onPick={on.chart || on.brought ? setChosen : null} onXOn={onXOn} />)}</div>
        </Card>
      ) : null}
      {!n && (on.chart || on.brought) && !on.tiles ? <Card label={w.say('section.chart')}><Head title={w.say('tiles.title', { metric: w.metric(metric) })} end={away(on.chart ? 'chart' : 'brought')} /><p className={MUTED}>{w.say('came.none')}</p></Card> : null}
      {n && on.chart ? <Over key={n.platform} n={n} metric={metric} w={w} end={away('chart')} pick={pick} /> : null}
      {n && on.brought ? <Brought key={`b-${n.platform}`} n={n} numbers={numbers} metric={metric} w={w} end={away('brought')} pick={on.chart ? null : pick} partly={!on.tiles && n.cameIn[metric].state === 'part' ? w.cameState(n.cameIn[metric]) : null} all={all} onOpenPost={onOpenPost} /> : null}
    </>
  );
}
