// What archiving and bringing back did, in one line each (lib/writes.mjs setCampaignActive).
import { fmtWhenIn } from './format.js';
import { laneLabel } from './failureCopy.js';

const some = (base, n, t, vars = {}) => t(`${base}.${n === 1 ? '1' : 'n'}`, { n, ...vars });
export const laneList = (posts) => [...new Set((posts || []).flatMap((p) => p.lanes || []))].map(laneLabel).join(', ');

// "3 posts will pause. "Teaser" is already on YouTube and still goes out Thu 5 Mar, 09:00."
export function archiveAskText({ pausing, stillScheduled }, t) {
  const [first, ...rest] = stillScheduled;
  return [
    pausing ? some('camp.pause', pausing, t) : t('camp.pause.0'),
    first ? t('camp.held', { title: first.title, lanes: laneList([first]), at: fmtWhenIn(first.scheduledAt) }) : null,
    rest.length ? t('camp.heldMore', { n: rest.length }) : null,
  ].filter(Boolean).join(' ');
}

export function archivedText(r, name, t) {
  const paused = r.autoParked || 0;
  const parts = [paused ? some('camp.toast.paused', paused, t) : t('camp.toast.paused.0')];
  if (r.stopped?.length) parts.push(t('camp.toast.stopped', { title: r.stopped.map((p) => p.title).join(', '), lanes: laneList(r.stopped) }));
  return `${t('camp.toast.archived', { name })} ${parts.join(', ')}`;
}

export function bringBackText(r, name, t) {
  const moved = r.moved || [];
  const last = moved.reduce((a, m) => (m.scheduledAt > a ? m.scheduledAt : a), '');
  return [
    t('camp.toast.active', { name }),
    moved.length ? some('camp.toast.late', moved.length, t, { title: moved[0].title, at: fmtWhenIn(last) }) : null,
    r.review?.length ? some('camp.toast.review', r.review.length, t) : null,
    r.held?.length ? some('camp.toast.held', r.held.length, t) : null,
  ].filter(Boolean).join('. ');
}
