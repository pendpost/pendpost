// The time of a post that is being written: the next free slot stands in the field from the start,
// a time he picks replaces it, and one line under the row says what is worth knowing about it.
import { useEffect, useRef, useState } from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useNextSlot, keepBoth } from '../lib/slots.js';
import { useT } from '../lib/i18n.js';
import { fmtWhenIn, fmtTime, fmtDayAria, addDays } from '../lib/format.js';
import { clashSummary } from '../lib/clash.js';
import { ClashNotice, LINE_BUTTON, LINE_ROSE } from './ClashLine.jsx';
import { SlotNote, SuggestLine } from './TimeHints.jsx';
import { DateTimePicker } from './ui/DateTimePicker.jsx';
import { EYEBROW } from './ui/tokens.js';

const same = (a, b) => Boolean(a && b) && Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);
const pairOf = (iso, c) => `${iso}|${c.campaign}/${c.postId}`;

// post: the saved post in edit mode (its own time and its own clashes), else null.
// Returns what the field shows (`shown`), what a save sends (`toSend`: "next" for an untouched
// offer, so pendpost picks the slot that is free at that moment) and the state for the lines.
export function useSlotSchedule({ post = null, initial = null, campaign, platforms, ready = true }) {
  const [picked, setPicked] = useState(post ? post.scheduledAt || null : initial);
  const [kept, setKept] = useState([]);
  const isNew = !post;
  const offer = useNextSlot({ campaign: campaign || null, platforms }, { enabled: isNew && ready && platforms.length > 0, refetchInterval: 60_000 });
  // The picked time: who shares its minute, and the next free slot after it.
  const own = Boolean(post) && same(picked, post.scheduledAt);
  const check = useNextSlot({ campaign: campaign || null, postId: post?.id, platforms, after: picked }, { enabled: Boolean(picked) && platforms.length > 0 });
  // Networks or campaign changed: the old offer stays on screen until the new one is here.
  const last = useRef(null);
  useEffect(() => { if (offer.data) last.current = offer.data; }, [offer.data]);
  const offered = offer.data || (offer.isError ? null : last.current);
  // What is said about an offer holds for the networks it was made for, never for the ones before.
  const fresh = platforms.length > 0 && offer.data ? offered : null;
  const zoned = [offered, check.data].find((x) => x?.networks || x?.suggestion);
  const clashes = !picked ? [] : own ? post.clash || [] : check.data?.clash || [];
  return {
    picked,
    // The picker's "next free slot" hands the choice back to the offer.
    set: (iso, meta) => setPicked(isNew && meta?.next ? null : iso),
    shown: picked || offered?.at || null,
    toSend: picked || (isNew && !(offered && !offered.at) ? 'next' : null),
    offered: isNew && !picked ? offered : null,
    platforms,
    // What the server says about the offer (betas "Fixed posting times" and "Suggest a time").
    hint: fresh,
    zone: zoned?.timeZone || null,
    take: setPicked,
    offline: isNew && !picked && offer.isError,
    retry: offer.refetch,
    clashes: clashes.filter((c) => !kept.includes(pairOf(picked, c))),
    after: check.data?.at || null,
    toSlot: () => setPicked(check.data.at),
    keep: () => setKept((k) => [...k, ...clashes.map((c) => pairOf(picked, c))]),
    // "Keep both" was said before the post existed, so it is told to pendpost after the save.
    saveKept: async (at, saved) => {
      for (const c of clashes) {
        if (kept.includes(pairOf(picked, c)) && same(at, picked)) await keepBoth(saved, { campaign: c.campaign, postId: c.postId }).catch(() => {}); // eslint-disable-line no-await-in-loop
      }
    },
  };
}

export function SlotField({ slot, campaign, platforms, post = null, label, triggerClassName, disablePast = true, placeholder }) {
  const t = useT();
  return (
    <>
      <label className={EYEBROW}>{slot.offered?.at ? t('cal.nextInField') : label}</label>
      <DateTimePicker
        value={slot.shown}
        onChange={slot.set}
        disablePast={disablePast}
        placeholder={placeholder || t('cal.pickTime')}
        slots={{ campaign: campaign || null, postId: post?.id, platforms }}
        triggerClassName={triggerClassName}
        zone={slot.zone}
      />
    </>
  );
}

// The time field of a planned post: the same picker, with the project's clock where it differs.
export function PlannedTime({ slots, ...rest }) {
  const { data } = useNextSlot(slots, { enabled: slots.platforms.length > 0 });
  return <DateTimePicker {...rest} slots={slots} zone={data?.networks || data?.suggestion ? data.timeZone : null} />;
}

export function SlotLines({ slot, campaign }) {
  const suggest = <SuggestLine suggestion={slot.hint?.suggestion} at={slot.shown} onTake={slot.take} />;
  return <><SlotLine slot={slot} campaign={campaign} />{suggest}</>;
}

function SlotLine({ slot, campaign }) {
  const t = useT();
  if (slot.clashes.length) {
    return <ClashNotice text={clashSummary(slot.clashes, { campaign }, t)} slot={slot.after} onSlot={slot.toSlot} onKeep={slot.keep} />;
  }
  if (slot.offline) {
    return (
      <div role="status" className={LINE_ROSE}>
        <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-[1_1_11rem]">{t('cal.offline')}</span>
        <button type="button" onClick={() => slot.retry()} className={LINE_BUTTON}><RefreshCw size={13} aria-hidden="true" /> {t('cal.retry')}</button>
      </div>
    );
  }
  if (!slot.offered) return null;
  if (slot.offered.networks) return slot.hint ? <SlotNote offered={slot.hint} platforms={slot.platforms} /> : null;
  const note = !slot.offered.at
    ? t('cal.full', { date: fmtDayAria(addDays(new Date(), 60)) })
    : slot.offered.source === 'project' ? t('cal.fromProject')
      : slot.offered.source === 'first' ? t('cal.fromFirst', { time: fmtTime(slot.offered.at) }) : null;
  return note ? <p className="text-xs text-zinc-500 dark:text-zinc-400" data-slot-source="">{note}</p> : null;
}

// After the save: where it stands. A slot somebody took in the meantime is named, never silent.
export function savedToast(slot, savedAt, t) {
  if (!savedAt) return null;
  const before = slot.offered?.at;
  return before && !same(before, savedAt)
    ? { text: t('cal.savedOther', { old: fmtWhenIn(before), at: fmtWhenIn(savedAt) }), duration: 10_000 }
    : { text: t('cal.saved', { at: fmtWhenIn(savedAt) }) };
}
