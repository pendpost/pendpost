// One reply that is held back: who, what, why, and the way back.
import { useT, tCount } from '../../lib/i18n.js';
import { whoWrote } from '../../lib/replyText.js';
import { LaneGlyph, LINE_BUTTON, ProjectChip, QUIET } from './ReplyParts.jsx';

const WHY = ['wallet', 'offer', 'money', 'profile', 'copies', 'marked'];
export const spamReason = (item, t) => {
  const why = WHY.includes(item.held?.why) ? item.held.why : 'marked';
  return why === 'copies' ? tCount(t, 'radar.one.spam.why.copies', item.held.n || 3) : t(`radar.one.spam.why.${why}`);
};

export function SpamRow({ item, onHam }) {
  const t = useT();
  return (
    <div data-spam={item.commentId} className="flex min-w-0 items-start gap-2.5 rounded-lg px-2 py-2 text-[13px]">
      <span className="mt-0.5"><LaneGlyph lane={item.platform || item.lane} /></span>
      <div className="min-w-0 flex-1 space-y-1">
        <b className="block truncate" dir="auto">{whoWrote(item, t)}</b>
        <p dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{item.text}</p>
        <p className={QUIET}>{spamReason(item, t)}</p>
        <span className="flex"><ProjectChip item={item} /></span>
      </div>
      <button type="button" onClick={onHam} className={`${LINE_BUTTON} shrink-0`}>{t('radar.one.spam.not')}</button>
    </div>
  );
}
