// What you published, first part: the answer in one sentence, then each network with its typical post
// beside the one before. A click on a network filters the list of posts below.
import { fmtInt } from '../../lib/format.js';
import { ACT, AWAY_ROOM, BEFORE_FILL, Bar, Card, Change, Head, HOVER, Key, LINK, MUTED, Net, NOW_FILL, OWN_LINE, PutAway, ROW } from './parts.jsx';
import { followersOf, OnlyFollowers, RowFollowers } from './Followers.jsx';
import { answerOf, netName } from './words.js';

const GRID = 'grid w-full items-center gap-x-4 gap-y-1 text-start max-md:grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[130px_120px_minmax(0,1fr)_150px] xl:grid-cols-[170px_130px_minmax(0,1fr)_170px]';

export function Answer({ numbers, metric, w, onPeriod, end = null }) {
  const a = answerOf(numbers, metric, w);
  return (
    <div className={`relative flex items-start gap-2 ${end ? AWAY_ROOM : ''}`}>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="max-w-[64ch] text-pretty text-lg font-semibold leading-snug max-md:text-base">{a.text}</p>
        {a.more ? <p className={MUTED}>{a.more}</p> : null}
        {a.show30 ? <button type="button" onClick={() => onPeriod({ period: '30' })} className={`${LINK} text-xs`}>{w.say('show30')}</button> : null}
      </div>
      {end}
    </div>
  );
}

function Row({ n, metric, w, picked, onPick, onXOn, f = null }) {
  const o = n[metric];
  const other = n[metric === 'views' ? 'reactions' : 'views'];
  const top = Math.max(o.typical || 0, o.before || 0, 1);
  const gaps = o.state === 'off' ? '' : w.missing(o.state === 'not_given' ? other : o);
  const cells = (
    <>
      {f ? <span className="grid min-w-0 justify-items-start gap-px"><Net platform={n.platform} size={17} /><RowFollowers f={f} w={w} /></span> : <Net platform={n.platform} size={17} />}
      <span className="text-sm max-md:order-3 max-md:col-span-2">
        <b className="tabular-nums">{fmtInt(n.posts)}</b><span className={MUTED}>, {w.say('beforeN', { n: fmtInt(n.postsBefore) })}</span>
        {gaps ? <span className={`${MUTED} md:block`}><span className="md:hidden"> · </span>{gaps}</span> : null}
      </span>
      <span className="grid gap-[3px] max-md:order-4 max-md:col-span-2">
        {o.state === 'off' ? <span className={MUTED}>{onXOn?.reason || w.say('xOff')}</span>
          : o.state === 'not_given' ? <span className={MUTED}>{w.say(`gives.${metric}`, { network: netName(n.platform) })}</span>
            : <>{o.typical !== null ? <Bar value={o.typical} of={top} /> : null}{o.before !== null ? <Bar value={o.before} of={top} before muted /> : null}</>}
      </span>
      <span className="flex max-md:order-2">
        {o.state === 'off' ? (onXOn ? <button type="button" onClick={onXOn.run} className={ACT}>{onXOn.label}</button> : null)
          : o.state === 'not_given' ? null : <Change o={o} text={w.state(o, n, metric)} w={w} />}
      </span>
    </>
  );
  const look = `${GRID} min-h-[58px] rounded-xl px-2.5 py-2.5 max-md:px-2`;
  if (!onPick || o.state === 'off') return <div data-net={n.platform} className={`${ROW} ${look}`}>{cells}</div>;
  return (
    <button type="button" data-net={n.platform} aria-pressed={picked} onClick={() => onPick(picked ? null : n.platform)} className={`${ROW} ${look} ${HOVER} ${picked ? 'bg-brand/10 ring-[1.5px] ring-inset ring-brand before:hidden dark:bg-brand-light/10 dark:ring-brand-light' : ''}`}>{cells}</button>
  );
}

export function Overview({ numbers, metric, w, on, onHide, picked, onPick, onPeriod, onXOn, followers = null }) {
  if (!on.answer && !on.networks) return null;
  return (
    <Card label={w.say(on.networks ? 'section.networks' : 'section.answer')}>
      {on.answer ? <Answer numbers={numbers} metric={metric} w={w} onPeriod={onPeriod} end={<PutAway id="answer" name={w.say('section.answer')} onHide={onHide} w={w} />} /> : null}
      {on.networks ? (
        <div className={on.answer ? 'mt-5' : ''}>
          <Head title={w.say('networks.title', { after: w.after, metric: w.say(`metricDative.${metric}`) })} end={<PutAway id="networks" name={w.say('section.networks')} onHide={onHide} w={w} />}>
            <span className={`flex flex-wrap gap-x-3.5 gap-y-1 md:ml-auto ${OWN_LINE}`}>
              <Key fill={NOW_FILL}>{w.span(numbers.from, numbers.to)}</Key>
              <Key fill={BEFORE_FILL}>{w.say('beforeSpan', { span: w.span(numbers.before.from, numbers.before.to) })}</Key>
            </span>
          </Head>
          <div className={`${GRID} px-2.5 py-1 max-md:hidden ${MUTED}`} aria-hidden="true"><span>{w.say('networks.network')}</span><span>{w.say('networks.posts')}</span><span /><span>{w.say('networks.change')}</span></div>
          {numbers.networks.map((n) => <Row key={n.platform} n={n} metric={metric} w={w} picked={picked === n.platform} onPick={onPick} onXOn={onXOn} f={followersOf(followers, n.platform)} />)}
          {followers ? <OnlyFollowers list={followers.networks.filter((f) => !numbers.networks.some((n) => n.platform === f.platform))} w={w} grid={GRID} /> : null}
        </div>
      ) : null}
    </Card>
  );
}
