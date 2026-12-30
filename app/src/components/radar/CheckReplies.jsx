// "Check now" in Radar's title row: when it was last checked and when it is next stands in its tip.
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { refreshCommentInbox, useCommentInbox } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { fmtWhenIn } from '../../lib/format.js';
import { useT, tCount } from '../../lib/i18n.js';
import { showToast } from '../AppToast.jsx';
import { TAP_TARGET } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';

export default function CheckReplies() {
  const t = useT();
  const { data, refetch } = useCommentInbox(true);
  const [busy, setBusy] = useState(false);
  if (data?.enabled !== true) return null;
  const run = async () => {
    setBusy(true);
    const before = new Set(data.order || []);
    try {
      await refreshCommentInbox();
      const n = ((await refetch()).data?.order || []).filter((k) => !before.has(k)).length;
      showToast({ text: n ? tCount(t, 'replies.checked', n) : t('replies.checked.none') });
    } catch (err) {
      showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'comments.inbox.error' }) });
    } finally { setBusy(false); }
  };
  const tip = [t('comments.inbox.checkNow'), data.lastSweep ? t('replies.check.last', { at: fmtWhenIn(data.lastSweep) }) : null, data.nextSweep ? t('replies.check.next', { at: fmtWhenIn(data.nextSweep) }) : null].filter(Boolean).join('. ');
  return (
    <Tip label={tip}>
      <button type="button" onClick={run} disabled={busy} aria-label={tip} className={`inline-flex items-center justify-center rounded-xl p-1.5 text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 disabled:opacity-50 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-white/5 ${TAP_TARGET}`}>
        <RefreshCw size={15} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
      </button>
    </Tip>
  );
}
