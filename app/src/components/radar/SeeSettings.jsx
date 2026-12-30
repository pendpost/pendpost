// "What you see" in Radar's gear: how many finds a day, what happens to suspected spam, when
// "Ignore" hides the person, and the people who are hidden, each with a way back.
import { useQueryClient } from '@tanstack/react-query';
import { showInboxPerson, showRadarPerson, useActiveClient, useCommentInbox, useConfig, useSignals } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { useT, tCount } from '../../lib/i18n.js';
import { inboxItems } from '../../lib/replyQueue.js';
import { whoWrote } from '../../lib/replyText.js';
import { useSaveSetting } from '../../lib/ownerData.js';
import { showToast } from '../AppToast.jsx';
import { SelectRow } from '../ui/SettingRow.jsx';
import { SettingGroup } from '../ui/SettingsPanel.jsx';
import { Fold, LaneGlyph, LINE_BUTTON } from './ReplyParts.jsx';
import { SpamRow } from './SpamRow.jsx';
import { useReplyActs } from './useReplyActs.js';

const DAILY = [3, 5, 10];

export default function SeeSettings() {
  const t = useT();
  const qc = useQueryClient();
  const save = useSaveSetting();
  const { activeClientId } = useActiveClient();
  const project = activeClientId || null;
  const { data: config } = useConfig(true);
  const radarOn = config?.posting?.radar?.enabled === true;
  const { data: inbox } = useCommentInbox(true);
  const { data: feed } = useSignals(radarOn);
  const acts = useReplyActs(project);
  const cw = config?.posting?.commentWatch || {};
  const daily = Number(config?.posting?.radar?.dailyTarget) || 5;
  const people = [
    ...(inbox?.people || []).map((p) => ({ key: `r ${p.who}`, item: { author: p.author, platform: p.platform || p.lane }, show: () => showInboxPerson(p.who, project || undefined) })),
    ...(feed?.people || []).map((p) => ({ key: `f ${p.source} ${p.value}`, item: { author: p.value, platform: p.source }, show: () => showRadarPerson(p.value, p.source || undefined, project || undefined) })),
  ];
  const spam = cw.spam === 'hide' ? inboxItems(inbox).filter((i) => i.held?.by === 'spam') : [];
  const again = async (p) => {
    try { await p.show(); showToast({ text: t('radar.one.people.shown', { author: whoWrote(p.item, t) }) }); } catch (err) { showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'replies.set.failed' }) }); }
    await Promise.all(['commentInbox', 'radar'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  };
  return (
    <SettingGroup title={t('radar.one.see')}>
      {radarOn ? <SelectRow label={t('radar.one.see.daily')} value={String(daily)} onChange={(v) => save({ radar: { dailyTarget: Number(v) } })} disabled={!config?.rev} options={[...new Set([...DAILY, daily])].sort((a, b) => a - b).map((n) => [String(n), t('radar.one.see.dailyN', { n })])} /> : null}
      <SelectRow label={t('radar.one.spam')} value={cw.spam || 'fold'} onChange={(v) => save({ commentWatch: { spam: v } })} disabled={!config?.rev} options={['fold', 'hide', 'mark'].map((v) => [v, t(`radar.one.see.spam.${v}`)])} />
      <SelectRow label={t('radar.one.see.ignore')} value={cw.ignoreHides || 'two'} onChange={(v) => save({ commentWatch: { ignoreHides: v } })} disabled={!config?.rev} options={['once', 'two', 'all'].map((v) => [v, t(`radar.one.see.ignore.${v}`)])} />
      {spam.length ? <Fold words={tCount(t, 'radar.one.spam.kept', spam.length)}>{spam.map((i) => <SpamRow key={i.key || i.commentId} item={i} onHam={() => acts.back(i)} />)}</Fold> : null}
      {people.length ? (
        <Fold words={tCount(t, 'radar.one.people', people.length)}>
          {people.map((p) => (
            <div key={p.key} className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px]">
              <LaneGlyph lane={p.item.platform} />
              <span className="min-w-0 flex-1 truncate" dir="auto">{whoWrote(p.item, t)}</span>
              <button type="button" onClick={() => again(p)} className={LINE_BUTTON}>{t('radar.one.people.show')}</button>
            </div>
          ))}
        </Fold>
      ) : null}
    </SettingGroup>
  );
}
