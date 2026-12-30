// "Replies to you" in Radar's one gear: look or not, how often, how far back, and whether a like
// counts as an answer. Stored as it is switched; what cannot be stored goes back and says so.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshCommentInbox, saveConfig, useConfig } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { useT, tCount } from '../../lib/i18n.js';
import { showToast } from '../AppToast.jsx';
import { SelectRow, SwitchRow } from '../ui/SettingRow.jsx';
import { SettingGroup } from '../ui/SettingsPanel.jsx';

const HOURS = [1, 4, 12, 24];
const DAYS = [7, 14, 30];
// A value stored by an agent or an older version stays choosable.
const withStored = (list, v) => (list.includes(v) ? list : [...list, v].sort((a, b) => a - b));

export default function ReplySettings() {
  const t = useT();
  const qc = useQueryClient();
  const { data: config } = useConfig(true);
  const cw = config?.posting?.commentWatch || {};
  const [draft, setDraft] = useState({}); // what was just switched, until the server has it
  const now = { enabled: cw.enabled === true, intervalHours: cw.intervalHours || 4, windowDays: cw.windowDays || 14, likeAnswers: cw.likeAnswers === true, ...draft };
  const busy = Object.keys(draft).length > 0;
  const save = async (patch) => {
    if (!config?.rev || busy) return;
    setDraft(patch);
    try {
      await saveConfig(config.rev, { posting: { commentWatch: patch } });
      if (patch.enabled) refreshCommentInbox().then(() => qc.invalidateQueries({ queryKey: ['commentInbox'] })).catch(() => {});
    } catch (err) {
      showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'replies.set.failed' }) });
    }
    await Promise.all(['config', 'commentInbox', 'clients-overview'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    setDraft({});
  };
  return (
    <SettingGroup title={t('replies.segment')}>
      <SwitchRow label={t('replies.set.on')} hint={now.enabled ? null : t('replies.set.onHint')} checked={now.enabled} onChange={(v) => save({ enabled: v })} disabled={!config?.rev} busy={'enabled' in draft} />
      {now.enabled ? (
        <>
          <SelectRow label={t('replies.set.hours')} value={String(now.intervalHours)} onChange={(v) => save({ intervalHours: Number(v) })} disabled={busy} options={withStored(HOURS, now.intervalHours).map((h) => [String(h), h === 24 ? t('replies.set.daily') : tCount(t, 'replies.set.every', h)])} />
          <SelectRow label={t('replies.set.days')} value={String(now.windowDays)} onChange={(v) => save({ windowDays: Number(v) })} disabled={busy} options={withStored(DAYS, now.windowDays).map((d) => [String(d), tCount(t, 'replies.set.nDays', d)])} />
          <SwitchRow label={t('replies.set.like')} hint={t('replies.set.likeHint')} checked={now.likeAnswers} onChange={(v) => save({ likeAnswers: v })} busy={'likeAnswers' in draft} />
        </>
      ) : null}
    </SettingGroup>
  );
}
