// One table: every post of the period with every figure in view, per network. Off at first.
// Sorted and filtered in its head; a row opens to the same detail as in the list of posts.
import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, X } from 'lucide-react';
import { fmtInt } from '../../lib/format.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { PlacePopover } from '../ui/PlacePopover.jsx';
import { Select } from '../ui/Select.jsx';
import { FIELD } from '../ui/tokens.js';
import { Tip } from '../ui/Tooltip.jsx';
import { TYPE_WORD } from './shared.js';
import { PostDetail } from './PostDetail.jsx';
import { PostMeta, titleOf } from './Posts.jsx';
import { ACT, Card, Change, Fold, Head, HOVER, LINK, MUTED, Net, NetIcon, OPEN_ROW, PutAway, ROW, OWN_LINE } from './parts.jsx';
import { fmtTimes, netName } from './words.js';

const COLS = 'grid items-center gap-x-2.5 md:grid-cols-[minmax(0,1fr)_60px_92px_92px_76px_72px_72px] xl:grid-cols-[minmax(0,1fr)_74px_108px_108px_92px_92px_92px]';
const PILL = `inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold max-md:h-11`;
const gives = (n) => (n.views.state === 'not_given' ? 'reactions' : 'views');

export function OneTable({ numbers, w, on, onHide, all, onOpenPost, onXOn }) {
  const phone = useIsPhone();
  const [sort, setSort] = useState(['day', -1]);
  const [net, setNet] = useState(null);
  const [type, setType] = useState(null);
  const [filter, setFilter] = useState(false);
  const [shut, setShut] = useState(() => Object.fromEntries(numbers.networks.map((n, i) => [n.platform, i > 0])));
  const [open, setOpen] = useState(null);
  const [more, setMore] = useState({});
  if (!on.table) return null;
  const names = Object.fromEntries(numbers.projects.map((p) => [p.id, p.name]));
  const nets = numbers.networks.filter((n) => !net || n.platform === net);
  const types = [...new Set(numbers.posts.map((p) => p.type).filter(Boolean))];
  const Arrow = sort[1] > 0 ? ArrowUp : ArrowDown;
  const by = (k) => { setSort(sort[0] === k ? [k, -sort[1]] : [k, k === 'title' ? 1 : -1]); setOpen(null); };
  const head = (k, label, cls = 'text-end') => (
    <span role="columnheader" aria-sort={sort[0] === k ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none'} className={cls}>
      <button type="button" onClick={() => by(k)} className={`inline-flex min-h-7 items-center gap-0.5 whitespace-nowrap rounded text-xs font-bold text-zinc-600 hover:text-brand dark:text-zinc-300 dark:hover:text-brand-light`}>{label}{sort[0] === k ? <Arrow size={12} aria-hidden="true" /> : null}</button>
    </span>
  );
  const value = (p, n) => ({ day: Date.parse(p.postedAt), views: p.views.after, reactions: p.reactions.after, times: p[gives(n)].times, viewsNow: p.views.soFar, reactionsNow: p.reactions.soFar, title: titleOf(p, w) }[sort[0]]);
  const rowsOf = (n) => numbers.posts.filter((p) => p.platform === n.platform && (!type || p.type === type)).sort((a, b) => {
    const x = value(a, n); const y = value(b, n);
    // A number nobody knows stands last in both directions.
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (sort[0] === 'title' ? x.localeCompare(y) : x - y) * sort[1];
  });
  const filterButton = (
    <PlacePopover open={filter} onOpenChange={setFilter} title={w.say('filter')} align={phone ? 'end' : 'start'} trigger={<button type="button" className={phone ? ACT : `inline-flex min-h-7 items-center gap-0.5 rounded text-xs font-bold text-zinc-600 hover:text-brand dark:text-zinc-300`}>{w.say('filter')}<ChevronDown size={12} aria-hidden="true" /></button>}>
      <Choices label={w.say('networks.network')} list={numbers.networks.map((n) => [n.platform, <><NetIcon key="i" platform={n.platform} size={13} />{netName(n.platform)}</>])} value={net} onPick={(k) => { setNet(k); if (k) setShut({ ...shut, [k]: false }); }} />
      <Choices label={w.say('filter.format')} list={types.map((k) => [k, TYPE_WORD(w.t, k)])} value={type} onPick={(k) => { setType(k); if (k) setShut({}); }} />
      <p className={MUTED}>{w.say('filter.note')}</p>
    </PlacePopover>
  );
  const allShut = nets.every((n) => shut[n.platform]);
  const after = (m) => w.say('table.after', { metric: w.metric(m), after: w.say(`days.${w.afterDays}`) });
  return (
    <Card label={w.say('section.table')}>
      <Head title={w.say('table.title', { posts: w.count('posts', numbers.posts.length), when: w.during(numbers.from, numbers.to) })} end={<PutAway id="table" name={w.say('section.table')} onHide={onHide} w={w} />}>
        <span className={MUTED}>{w.say('beforeSpan', { span: w.span(numbers.before.from, numbers.before.to) })}</span>
        <span className={`flex flex-wrap items-center gap-2 max-md:justify-between md:ml-auto ${OWN_LINE}`}>
          {net ? <button type="button" onClick={() => setNet(null)} aria-label={w.say('allNetworks')} className={`${PILL} bg-brand/10 dark:bg-brand-light/10`}><NetIcon platform={net} size={13} />{netName(net)}<X size={13} aria-hidden="true" /></button> : null}
          {type ? <button type="button" onClick={() => setType(null)} aria-label={w.say('allFormats')} className={`${PILL} bg-brand/10 dark:bg-brand-light/10`}>{TYPE_WORD(w.t, type)}<X size={13} aria-hidden="true" /></button> : null}
          {phone ? filterButton : null}
          <button type="button" onClick={() => setShut(Object.fromEntries(numbers.networks.map((n) => [n.platform, !allShut])))} className={ACT}>{w.say(allShut ? 'table.openAll' : 'table.closeAll')}</button>
        </span>
      </Head>
      {phone ? (
        <div className="mb-2 flex items-center gap-2">
          <label htmlFor="numbers-sort" className={`${MUTED} shrink-0`}>{w.say('table.sortBy')}</label>
          <Select id="numbers-sort" value={sort[0]} onChange={(e) => { setSort([e.target.value, e.target.value === 'title' ? 1 : -1]); setOpen(null); }} className={`${FIELD} w-full`}>
            <option value="day">{w.say('table.date')}</option><option value="times">{w.say('table.times')}</option><option value="views">{after('views')}</option><option value="reactions">{after('reactions')}</option><option value="viewsNow">{w.say('table.now', { metric: w.metric('views') })}</option><option value="title">{w.say('table.post')}</option>
          </Select>
          <button type="button" aria-label={w.say('table.turn')} onClick={() => setSort([sort[0], -sort[1]])} className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-zinc-200/60 dark:bg-zinc-700/60`}><Arrow size={15} aria-hidden="true" /></button>
        </div>
      ) : null}
      <div role="table" aria-label={w.say('section.table')}>
        {phone ? null : (
          <div role="rowgroup" className="sticky top-0 z-[5] bg-white/95 px-2.5 py-1 shadow-[0_1px_0_rgba(0,0,0,0.08)] dark:bg-zinc-900/95 dark:shadow-[0_1px_0_rgba(255,255,255,0.1)]">
            <div className={`${COLS} text-[11px] font-bold text-zinc-500 dark:text-zinc-400`} aria-hidden="true"><span className="col-span-2" /><span className="col-span-2 ml-3.5 border-b border-zinc-900/10 text-center dark:border-white/10">{w.say('detail.after', { after: w.after })}</span><span /><span className="col-span-2 ml-3.5 border-b border-zinc-900/10 text-center dark:border-white/10">{w.say('table.soFar')}</span></div>
            <div role="row" className={COLS}>
              <span role="columnheader" aria-sort={sort[0] === 'title' ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none'} className="flex items-center gap-3"><button type="button" onClick={() => by('title')} className={`inline-flex min-h-7 items-center gap-0.5 rounded text-xs font-bold text-zinc-600 hover:text-brand dark:text-zinc-300`}>{w.say('table.post')}{sort[0] === 'title' ? <Arrow size={12} aria-hidden="true" /> : null}</button>{filterButton}</span>
              {head('day', w.say('table.date'), 'text-start')}{head('views', w.metric('views'))}{head('reactions', w.metric('reactions'))}{head('times', w.say('table.times'))}{head('viewsNow', w.metric('views'))}{head('reactionsNow', w.metric('reactions'))}
            </div>
          </div>
        )}
        {nets.map((n) => {
          const rows = rowsOf(n); const closed = shut[n.platform]; const limit = (phone ? 20 : 50) + (more[n.platform] || 0) * 50;
          const m = gives(n); const gaps = n.off && n[m].state === 'off' ? '' : w.missing(n[m]);
          return (
            <div key={n.platform} role="rowgroup">
              <div role="row" className={`${COLS} mt-2 rounded-xl bg-zinc-100 p-2.5 dark:bg-zinc-800 max-md:grid-cols-2 max-md:gap-y-1.5`}>
                <span role="rowheader" className="max-md:col-span-2">
                  <button type="button" aria-expanded={!closed} onClick={() => setShut({ ...shut, [n.platform]: !closed })} className={`flex min-h-10 w-full items-center gap-2.5 rounded text-start`}>
                    <Fold open={!closed} />
                    <span><Net platform={n.platform} size={17} /><span className={`${MUTED} block`}>{w.count('posts', n.posts)}, {w.say('beforeN', { n: fmtInt(n.postsBefore) })}{gaps ? <><br />{gaps}</> : null}</span></span>
                  </button>
                </span>
                {n[m].state === 'off' ? <span role="cell" className="col-span-6 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 max-md:col-span-2 max-md:justify-start"><span className={MUTED}>{onXOn?.reason || w.say('xOff')}</span>{onXOn ? <button type="button" onClick={onXOn.run} className={ACT}>{onXOn.label}</button> : null}</span> : (
                  <>
                    <span role="cell" className={`${MUTED} max-md:hidden`}>{n[m].typical !== null ? w.say('times.typical') : ''}</span>
                    {['views', 'reactions'].map((k) => <Typical key={k} o={n[k]} n={n} m={k} w={w} label={phone ? after(k) : null} />)}
                  </>
                )}
              </div>
              {closed ? null : rows.slice(0, limit).map((p) => {
                const id = `${p.project}/${p.key}`; const isOpen = open === id; const young = ['views', 'reactions'].every((k) => ['young', 'not_given'].includes(p[k].why)) && (p.views.why === 'young' || p.reactions.why === 'young');
                const flip = () => setOpen(isOpen ? null : id);
                const times = p[m].times;
                return (
                  <div key={id} className={isOpen ? OPEN_ROW : ROW}>
                    <div role="row" onClick={flip} className={`${COLS} min-h-12 cursor-pointer rounded-xl px-2.5 py-2 text-[13px] tabular-nums max-md:grid-cols-[1fr_1.25fr_.8fr] max-md:gap-x-2 max-md:gap-y-1.5 ${HOVER}`}>
                      <span role="cell" className="min-w-0 max-md:col-span-3 md:pl-6">
                        <button type="button" aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); flip(); }} className={`block w-full rounded text-start`}><span dir="auto" className={`block break-words text-left text-sm font-semibold ${isOpen ? 'line-clamp-[9]' : 'line-clamp-3'}`}>{titleOf(p, w)}</span></button>
                        {phone ? <PostMeta p={p} w={w} project={all ? names[p.project] : null} short /> : <span className={MUTED}>{[TYPE_WORD(w.t, p.type), all ? names[p.project] : null, p.deletedThere ? w.say('deleted') : null].filter(Boolean).join(' · ')}</span>}
                      </span>
                      <span role="cell" className="max-md:hidden">{w.day(p.day)}<span className={`${MUTED} block`}>{w.clock(p.postedAt, p.zone)}</span></span>
                      {young && !phone ? <span role="cell" className="text-end md:col-span-2"><Why o={p.views.why === 'young' ? p.views : p.reactions} p={p} w={w} /></span>
                        : ['views', 'reactions'].map((k) => <Num key={k} v={young ? p[k].soFar : p[k].after} o={young ? { why: p[k].soFarWhy } : p[k]} p={p} w={w} label={phone ? (young ? w.say('table.now', { metric: w.metric(k) }) : after(k)) : null} />)}
                      <span role="cell" className="text-zinc-600 dark:text-zinc-300 md:text-end">{phone ? <span className={`${MUTED} block text-[11px]`}>{times !== null ? w.say('table.times') : young ? w.say('table.countsFrom') : ''}</span> : null}{times !== null ? fmtTimes(times) : phone && young ? w.day((p.views.why === 'young' ? p.views : p.reactions).from) : ''}</span>
                      {phone ? null : ['views', 'reactions'].map((k) => <Num key={k} v={p[k].soFar} o={{ why: p[k].soFarWhy }} p={p} w={w} note={k === 'views' && p.last30Days ? w.say('table.last30') : null} />)}
                    </div>
                    {isOpen ? <PostDetail p={p} metric={m} typical={times !== null ? n[m].typical : null} w={w} clientId={all ? p.project : null} onOpenPost={onOpenPost} /> : null}
                  </div>
                );
              })}
              {!closed && rows.length > limit ? <p className="flex items-center gap-2.5 py-2 pl-9"><button type="button" onClick={() => setMore({ ...more, [n.platform]: (more[n.platform] || 0) + 1 })} className={`${LINK} text-xs max-md:min-h-11`}>{w.say('showMore', { n: fmtInt(Math.min(50, rows.length - limit)) })}</button><span className={MUTED}>{w.say('of', { n: fmtInt(limit), all: fmtInt(rows.length) })}</span></p> : null}
              {!closed && !rows.length ? <p className={`${MUTED} py-2 pl-9`}>{w.say(type ? 'table.noneFilter' : 'posts.none')}</p> : null}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Why({ o, p, w }) {
  return <Tip label={w.whyLong(o, p)}><span className={MUTED}>{w.why(o, p)}</span></Tip>;
}
function Num({ v, o, p, w, label = null, note = null }) {
  return (
    <span role="cell" className="md:text-end">
      {label ? <span className={`${MUTED} block text-[11px]`}>{label}</span> : null}
      {v !== null && v !== undefined ? fmtInt(v) : <Why o={o} p={p} w={w} />}
      {note ? <span className={`${MUTED} block`}>{note}</span> : null}
    </span>
  );
}
function Typical({ o, n, m, w, label }) {
  const text = o.state === 'not_given' ? w.say('state.not_given') : w.state(o, n, m);
  return (
    <span role="cell" className="grid grid-cols-[minmax(0,1fr)] content-start gap-px self-start md:justify-items-end md:self-center md:text-end">
      {label ? <span className={`${MUTED} text-[11px]`}>{label}</span> : null}
      {o.typical === null ? <span className={MUTED}>{text}</span> : (
        <>
          <b className="text-[15px] tabular-nums">{fmtInt(o.typical)}</b>
          <Change o={o} text={text} w={w} small />
          {o.before !== null ? <span className={`${MUTED} tabular-nums`}>{w.say('beforeN', { n: fmtInt(o.before) })}</span> : null}
        </>
      )}
    </span>
  );
}
function Choices({ label, list, value, onPick }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">{label}</p>
      <div className="flex flex-wrap gap-1.5">{list.map(([k, name]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onPick(value === k ? null : k)} className={`${PILL} ${value === k ? 'bg-brand/10 ring-[1.5px] ring-inset ring-brand dark:bg-brand-light/10 dark:ring-brand-light' : 'bg-zinc-200/60 hover:bg-zinc-300/60 dark:bg-zinc-700/60'}`}>{name}</button>)}</div>
    </div>
  );
}
