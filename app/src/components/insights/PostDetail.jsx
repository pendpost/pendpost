// What a post row opens to, below itself: how it grew, all its numbers, the way to the post.
import { useState } from 'react';
import { ExternalLink, FileText } from 'lucide-react';
import { useCourse } from '../../lib/api.js';
import { dateLocale, fmtInt } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import { EYEBROW, Skeleton } from '../ui.jsx';
import { makeMetricLabel } from './metricLabel.js';
import { ACT, AXIS_TEXT, ChartTip, MUTED, ticks, useWidth } from './parts.jsx';
import { netName } from './words.js';

const DAY = 864e5;
const RATES = new Set(['engagement', 'upvote_ratio']);
// Said already as views, or as a part of the reactions.
const SAID = new Set(['views', 'plays', 'impressions', 'post_media_view', 'blue_reels_play_count', 'total_video_views', 'IMPRESSION', 'impression', 'likes', 'favourites', 'reactions', 'post_reactions_by_type_total', 'score', 'comments', 'replies', 'num_comments', 'shares', 'reblogs', 'saved', 'SAVE', 'save', 'bookmarks', 'clicks', 'post_clicks', 'ctaClicks', 'OUTBOUND_CLICK', 'outboundClicks']);

function Course({ p, metric, w, clientId }) {
  const { data, isError, isLoading } = useCourse(p.key, clientId);
  const [box, width] = useWidth(430);
  const [tip, setTip] = useState(null);
  const points = (data?.course || []).filter((c) => typeof c[metric] === 'number').map((c) => ({ ...c, v: c[metric], a: (Date.parse(c.at) - Date.parse(p.postedAt)) / DAY }));
  const own = p[metric];
  let body;
  if (isLoading) body = <Skeleton className="h-[132px] w-full" />;
  else if (isError) body = <p className={MUTED}>{w.say('course.failed')}</p>;
  else if (!points.length) body = <p className={MUTED}>{w.whyLong({ why: own.soFarWhy || 'not_read' }, p)}</p>;
  else {
    const W = Math.min(width, 430); const H = 132; const L = 44; const B = 22; const T = 10;
    const end = Math.max(points[points.length - 1].a, 0.01); const K = w.afterDays;
    const line = [{ a: 0, v: 0, at: p.postedAt }, ...points];
    const steps = ticks(Math.max(1, ...line.map((q) => q.v))); const top = steps[steps.length - 1];
    const x = (a) => L + ((W - L - 12) * a) / end; const y = (v) => T + (H - B - T) * (1 - v / top);
    const when = (q) => w.dayOfTime(q.at, p.zone);
    body = (
      <>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={w.say('course.label', { n: fmtInt(points[points.length - 1].v), metric: w.metricIn(metric) })} className="block overflow-visible">
          {steps.map((v) => <g key={v}><line x1={L} x2={W - 8} y1={y(v)} y2={y(v)} className="stroke-zinc-900/10 dark:stroke-white/10" /><text x={L - 7} y={y(v) + 4} textAnchor="end" className={AXIS_TEXT}>{fmtInt(v)}</text></g>)}
          {end > K ? <line x1={x(K)} x2={x(K)} y1={T} y2={H - B} className="stroke-zinc-400 dark:stroke-zinc-500" /> : null}
          <path d={`M${line.map((q) => `${x(q.a).toFixed(1)} ${y(q.v).toFixed(1)}`).join('L')}`} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-brand dark:stroke-brand-light" />
          {own.after !== null && end >= K ? <circle cx={x(K)} cy={y(Math.min(own.after, top))} r="4.5" strokeWidth="2" className="fill-brand stroke-zinc-100 dark:fill-brand-light dark:stroke-zinc-800" /> : null}
          <text x={L} y={H - 5} className={AXIS_TEXT}>{when(line[0])}</text>
          {end > K * 1.6 && x(K) - L > 70 ? <text x={x(K)} y={H - 5} textAnchor="middle" className={AXIS_TEXT}>{w.say(`days.${K}`)}</text> : null}
          <text x={W - 8} y={H - 5} textAnchor="end" className={AXIS_TEXT}>{when(line[line.length - 1])}</text>
          {points.map((q, i) => {
            const a = i ? (x(points[i - 1].a) + x(q.a)) / 2 : L; const b = i < points.length - 1 ? (x(q.a) + x(points[i + 1].a)) / 2 : W;
            return <rect key={q.at} x={a} y="0" width={Math.max(1, b - a)} height={H - B} fill="transparent" onPointerEnter={() => setTip({ x: x(q.a), y: y(q.v), text: `${when(q)}: ${fmtInt(q.v)}` })} />;
          })}
        </svg>
        <ChartTip tip={tip} width={W} />
      </>
    );
  }
  return (
    <div className="w-full min-w-0 max-w-[430px]">
      <p className={`${EYEBROW} mb-1`}>{w.say(['gbp', 'pinterest'].includes(p.platform) ? 'course.last30' : 'course.title', { metric: w.metric(metric) })}</p>
      <div ref={box} className="relative" onPointerLeave={() => setTip(null)}>{body}</div>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-3 py-[3px] text-[13px]">
      <span className="text-zinc-600 dark:text-zinc-300">{label}</span>
      {typeof value === 'number' ? <b className="font-semibold tabular-nums">{fmtInt(value)}</b> : <span className={`${MUTED} text-end`}>{value}</span>}
    </div>
  );
}

export function PostDetail({ p, metric, typical, w, clientId = null, onOpenPost = null }) {
  const t = useT();
  const label = makeMetricLabel(t);
  const shown = p[metric].why === 'not_given' && p[metric].soFar === null ? (metric === 'views' ? 'reactions' : 'views') : metric;
  const network = netName(p.platform);
  const after = (m) => (p[m].after !== null ? p[m].after : w.why(p[m], p));
  const now = (m) => (p[m].soFar !== null ? p[m].soFar : w.why({ why: p[m].soFarWhy }, p));
  const parts = Object.entries(p.parts).filter(([, v]) => v !== null);
  const reactions = parts.some(([k]) => k !== 'clicks');
  const rest = Object.entries(p.metrics).filter(([k]) => !SAID.has(k) && !(k === 'total_interactions' && reactions));
  const stamp = p.lastRead ? { date: w.dayOfTime(p.lastRead, p.zone), time: w.clock(p.lastRead, p.zone) } : null;
  const last30 = ['gbp', 'pinterest'].includes(p.platform);
  return (
    <div className="grid gap-x-8 gap-y-4 px-3.5 pb-3.5 pt-1.5 md:grid-cols-[minmax(0,430px)_minmax(0,1fr)] md:pl-10">
      <Course p={p} metric={shown} w={w} clientId={clientId} />
      <div className="grid content-start gap-x-8 gap-y-3 xl:grid-cols-2">
        <div>
          <p className={EYEBROW}>{w.say('detail.after', { after: w.after })}</p>
          <Row label={w.metric('views')} value={after('views')} />
          <Row label={w.metric('reactions')} value={after('reactions')} />
          {typical !== null && p[metric].times !== null ? <p className={`${MUTED} mt-1`}>{w.say('detail.typical', { network, n: fmtInt(typical), metric: w.metricIn(metric) })}</p> : null}
        </div>
        <div>
          <p className={EYEBROW}>{!stamp ? w.say('detail.notRead') : w.say(last30 ? 'detail.last30' : 'detail.total', stamp)}</p>
          <Row label={w.metric('views')} value={now('views')} />
          {reactions ? null : <Row label={w.metric('reactions')} value={now('reactions')} />}
          {parts.map(([k, v]) => <Row key={k} label={w.say(`part.${k}`)} value={v} />)}
          {rest.map(([k, v]) => <Row key={k} label={label(k)} value={RATES.has(k) || !Number.isInteger(v) ? new Intl.NumberFormat(dateLocale(), { maximumFractionDigits: 2 }).format(v) : v} />)}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:col-span-2">
        {p.link && !p.deletedThere ? <a href={p.link} target="_blank" rel="noopener noreferrer" className={`${ACT} ${ON_OPEN}`}><ExternalLink size={13} aria-hidden="true" />{w.say('detail.openThere', { network })}</a> : null}
        {onOpenPost ? <button type="button" onClick={() => onOpenPost({ campaign: p.campaign, id: p.id, clientId: clientId || undefined })} className={`${ACT} ${ON_OPEN}`}><FileText size={13} aria-hidden="true" />{w.say('detail.openPost')}</button> : null}
        {p.deletedThere ? <span className={MUTED}>{w.say('detail.deleted', { network })}</span> : null}
        {p.campaignOff ? <span className={MUTED}>{w.say('detail.campaignOff')}</span> : null}
        {['x', 'reddit', 'mastodon'].includes(p.platform) && Date.now() - Date.parse(p.postedAt) > 14 * DAY ? <span className={MUTED}>{w.say('detail.first14', { network })}</span> : null}
      </div>
    </div>
  );
}
const ON_OPEN = `bg-white ring-1 ring-zinc-900/10 hover:bg-zinc-200/60 dark:bg-zinc-900/60 dark:ring-white/10`;
