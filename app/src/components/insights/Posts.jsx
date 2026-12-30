// What you published, second part: the posts, each beside what is typical on its network.
import { useState } from 'react';
import { X } from 'lucide-react';
import { fmtInt } from '../../lib/format.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { Segmented, TYPE_WORD } from './shared.js';
import { PostDetail } from './PostDetail.jsx';
import { AWAY_ROOM, Card, Fold, Head, HOVER, More, MUTED, NetIcon, OPEN_ROW, PutAway, ROW } from './parts.jsx';
import { netName } from './words.js';

export const titleOf = (p, w) => p.title || w.say('untitled', { format: TYPE_WORD(w.t, p.type) });
export function PostMeta({ p, w, project = null, short = false }) {
  const bits = [short ? w.day(p.day) : `${w.day(p.day)}, ${w.clock(p.postedAt, p.zone)}`, TYPE_WORD(w.t, p.type), project, p.deletedThere ? w.say('deletedOn', { network: netName(p.platform) }) : null];
  return <span className={MUTED}>{bits.filter(Boolean).join(' · ')}</span>;
}

export function Best({ numbers, metric, w, picked }) {
  const best = numbers.best[metric][picked || 'all'] || {};
  const say = (b, name) => `${name}: ${w.times(b.times)} (${w.count('posts', b.posts)})`;
  const l = [best.format ? say(best.format, w.many(best.format.key)) : null, best.hour ? say(best.hour, w.say('hours', { from: w.hour(best.hour.key), to: w.hour(best.hour.key + 1) })) : null].filter(Boolean);
  return <p className="min-w-0 flex-1 text-[13px] text-zinc-600 dark:text-zinc-300">{l.length ? <><b className="mr-1 text-zinc-900 dark:text-zinc-100">{w.say('best.title')}</b>{l.join(', ')}</> : <span className={MUTED}>{w.say('best.none')}</span>}</p>;
}
export const hasBest = (numbers, metric, picked) => { const b = numbers.best[metric][picked || 'all'] || {}; return Boolean(b.format || b.hour); };

function Value({ p, metric, w, typical }) {
  const o = p[metric];
  if (o.after !== null) return <><b className="text-[15px] tabular-nums">{fmtInt(o.after)}</b><span className={o.times >= 1.2 ? 'text-xs font-semibold text-emerald-700 dark:text-emerald-300' : MUTED}>{o.times === null ? w.say(typical === 0 ? 'typicalZero' : 'tooFew') : w.times(o.times)}</span></>;
  if (o.soFar !== null && o.why !== 'not_given') return <><b className="text-[15px] font-medium tabular-nums text-zinc-600 dark:text-zinc-300">{fmtInt(o.soFar)}</b><span className={MUTED}>{w.lastKnown(o, p)}</span></>;
  return <span className={MUTED}>{w.why(o.why === 'young' && o.soFarWhy ? { why: o.soFarWhy } : o, p)}</span>;
}

export function PostRow({ p, metric, w, open, onOpen, typical, clientId, onOpenPost, children }) {
  return (
    <article className={open ? OPEN_ROW : ROW}>
      <button type="button" aria-expanded={open} onClick={onOpen} className={`w-full rounded-xl px-2.5 py-2 text-start max-md:px-1.5 max-md:py-3 ${HOVER}`}>
        {children}
      </button>
      {open ? <PostDetail p={p} metric={metric} typical={typical} w={w} clientId={clientId} onOpenPost={onOpenPost} /> : null}
    </article>
  );
}
export const Title = ({ p, w, open }) => <span dir="auto" className={`block break-words text-left text-sm font-semibold ${open ? 'line-clamp-[9]' : 'line-clamp-5'}`}>{titleOf(p, w)}</span>;

export function Posts({ numbers, metric, w, on, onHide, picked, onPick, all, onOpenPost }) {
  const phone = useIsPhone();
  const [sort, setSort] = useState('best');
  const [open, setOpen] = useState(null);
  const [more, setMore] = useState(0);
  const names = Object.fromEntries(numbers.projects.map((p) => [p.id, p.name]));
  const best = on.best && hasBest(numbers, metric, picked) ? (
    <div className={`relative mb-2 flex items-start gap-2 ${onHide ? AWAY_ROOM : ''}`}><Best numbers={numbers} metric={metric} w={w} picked={picked} /><PutAway id="best" name={w.say('section.best')} onHide={onHide} w={w} /></div>
  ) : null;
  if (!on.posts) return on.best ? <Card label={w.say('section.best')} className="!py-3">{best || <Best numbers={numbers} metric={metric} w={w} picked={picked} />}</Card> : null;
  let list = numbers.posts.filter((p) => !picked || p.platform === picked);
  if (sort === 'best') list = [...list].sort((a, b) => (b[metric].times ?? -1) - (a[metric].times ?? -1));
  const limit = (phone ? 20 : 50) + more * 50;
  const typical = Object.fromEntries(numbers.networks.map((n) => [n.platform, n[metric].typical]));
  return (
    <Card label={w.say('section.posts')}>
      <Head title={w.say('posts.title')} end={<PutAway id="posts" name={w.say('section.posts')} onHide={onHide} w={w} />}>
        <span className={`${MUTED} -ml-1.5 self-center tabular-nums`}>{fmtInt(list.length)}</span>
        {picked ? <button type="button" onClick={() => onPick(null)} aria-label={w.say('allNetworks')} className={`inline-flex h-7 items-center gap-1.5 rounded-full bg-brand/10 px-2.5 text-xs font-semibold max-md:h-11 dark:bg-brand-light/10`}><NetIcon platform={picked} size={13} />{netName(picked)}<X size={13} aria-hidden="true" /></button> : null}
        <span className="ml-auto max-md:[&_button]:h-10"><Segmented label={w.say('sort')} value={sort} onChange={(k) => { setSort(k); setOpen(null); }} options={[{ key: 'best', label: w.say('sort.best') }, { key: 'new', label: w.say('sort.new') }]} /></span>
      </Head>
      {best}
      {list.slice(0, limit).map((p) => {
        const id = `${p.project}/${p.key}`; const isOpen = open === id;
        return (
          <PostRow key={id} p={p} metric={metric} w={w} open={isOpen} onOpen={() => setOpen(isOpen ? null : id)} typical={p[metric].times !== null ? typical[p.platform] : null} clientId={all ? p.project : null} onOpenPost={onOpenPost}>
            <span className="grid items-center gap-x-3 gap-y-1 max-md:grid-cols-[17px_minmax(0,1fr)_15px] md:min-h-10 md:grid-cols-[17px_minmax(0,1fr)_190px_15px]">
              <NetIcon platform={p.platform} size={17} />
              <span className="grid gap-px"><Title p={p} w={w} open={isOpen} /><PostMeta p={p} w={w} project={all ? names[p.project] : null} /></span>
              <span className="max-md:order-4 max-md:col-start-2 max-md:flex max-md:flex-wrap max-md:items-baseline max-md:gap-x-2 md:grid md:justify-items-end md:text-end"><Value p={p} metric={metric} w={w} typical={typical[p.platform]} /></span>
              <Fold open={isOpen} />
            </span>
          </PostRow>
        );
      })}
      {list.length ? null : <p className={`${MUTED} py-3`}>{w.say('posts.none')}</p>}
      <More shown={Math.min(limit, list.length)} all={list.length} onMore={() => setMore(more + 1)} w={w} />
    </Card>
  );
}
