// What the time field says about its slot while "Fixed posting times" or "Suggest a time" is on:
// whose time it is when networks share none, that the times are full, that there is none, and the
// time that did better so far. Offered, never set.
import { CalendarClock, TrendingUp } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { addDays, fmtDayMonthName, fmtWhenIn, uiLocale } from '../lib/format.js';
import { laneLabel } from '../lib/failureCopy.js';
import { useNextSlot } from '../lib/slots.js';
import { useMoves } from '../lib/useMoves.js';
import { useTimesEdit } from '../lib/postingTimes.js';
import { binOf, dayName, slotOf } from '../lib/zone.js';
import { BETTER_INK, BETTER_LINE } from '../lib/betterTime.js';
import { LINE_BUTTON_ROW, LINE_INFO } from './ClashLine.jsx';
import { TimesButton, factorText } from './PostingTimes.jsx';

const and = (lanes) => new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(lanes.map(laneLabel));
const TEXT = 'min-w-0 flex-[1_1_12rem] text-pretty';

export function SlotNote({ offered, platforms }) {
  const t = useT();
  const { edit } = useTimesEdit();
  const Line = ({ children, action }) => (
    <div className={LINE_INFO} data-slot-note="">
      <CalendarClock size={15} className="shrink-0" aria-hidden="true" />
      <span className={TEXT}>{children}</span>
      {action}
    </div>
  );
  const addTime = <TimesButton label={t('times.addTime')} networks={platforms} network={platforms[0]} />;
  if (!offered.at) return <Line action={addTime}>{t('times.noFree', { networks: and(platforms) })}</Line>;
  const miss = platforms.filter((p) => !offered.networks.includes(p));
  if (miss.length && offered.networks.length) {
    const { time, day } = slotOf(offered.at, offered.timeZone);
    const names = and(miss);
    const share = () => edit(() => miss.map((network) => ({ network, days: { [time]: { add: [day] } } })), t('times.dayAdded', { network: names, day: dayName(day), time }));
    return (
      <Line action={offered.source === 'campaign' ? addTime : <button type="button" onClick={share} className={LINE_BUTTON_ROW}>{t('times.alsoUse', { day: t(`planner.weekday.${day}`), time, networks: names })}</button>}>
        {t('times.noShared', { networks: and(platforms), from: and(offered.networks) })}
      </Line>
    );
  }
  if (offered.full) return <Line action={addTime}>{t('times.fullUntil', { networks: and(platforms), date: fmtDayMonthName(addDays(new Date(offered.at), -1)) })}</Line>;
  return null;
}

const minute = (iso) => Math.floor(Date.parse(iso) / 60_000);
// `at`: the time the post stands on now. Where it already is the suggested one, only the reason shows.
export function SuggestLine({ suggestion, at = null, onTake }) {
  const t = useT();
  if (!suggestion?.at) return null;
  const here = Boolean(at) && minute(at) === minute(suggestion.at);
  return (
    <div className={BETTER_LINE} data-suggestion="">
      <TrendingUp size={15} className={`shrink-0 ${BETTER_INK}`} aria-hidden="true" />
      <span className={TEXT}>
        <b className="font-bold">{fmtWhenIn(suggestion.at).replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase(uiLocale()))}</b> {t('times.better', { networks: and(suggestion.networks), factor: factorText(suggestion.ratio), n: suggestion.posts })}
      </span>
      {here ? null : <button type="button" onClick={() => onTake(suggestion.at)} className={LINE_BUTTON_ROW}>{t('times.takeIt')}</button>}
    </div>
  );
}

// The same under the time of a planned post. Silent when the post stands at that time of day already.
export function PostSuggestion({ post, platforms, onSlot = null }) {
  const { moveTo } = useMoves();
  const { data } = useNextSlot({ campaign: post.campaign, postId: post.id, platforms, clientId: post.clientId });
  const s = data?.suggestion;
  if (!s?.at || (post.scheduledAt && binOf(slotOf(post.scheduledAt, data.timeZone).time) === binOf(s.time))) return null;
  return <SuggestLine suggestion={s} onTake={(iso) => (onSlot ? onSlot(iso) : moveTo(post, iso))} />;
}
