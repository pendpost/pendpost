// One import or one change of many posts in Activity: one line for all its campaigns, with the way back
// for 30 days (C-10.1, T-21). Works while the switches are off, because it is the way back.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Loader2, PencilLine, RotateCcw } from 'lucide-react';
import { short, undoImport } from '../../lib/bulkImport.js';
import { undoEdit } from '../../lib/bulkEdit.js';
import { canUndo } from '../../lib/bulkLog.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { fmtTime } from '../../lib/format.js';
import { tCount, useT } from '../../lib/i18n.js';
import { showToast } from '../AppToast.jsx';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { PROJECT_CHIP, TAP_TARGET_Y } from '../ui/recipes.js';
import { LINE_BUTTON_ROW } from '../ClashLine.jsx';
import { Mark, TEXT_LINK } from './parts.jsx';
import { backText, names, refreshPlans } from './useBulk.jsx';

// What stayed at an undo, by its id: it stands at the line until the Studio is loaded anew.
const stayed = new Map();

export function bulkTitle(e, t) {
  const own = !e.actor || e.actor === 'owner';
  if (e.action === 'text-change') return tCount(t, own ? 'bulk.l.text' : 'bulk.l.textAgent', e.posts);
  if (e.action === 'import') return e.file ? tCount(t, own ? 'bulk.l.import' : 'bulk.l.importAgent', e.posts, { file: e.file }) : tCount(t, own ? 'bulk.l.importNo' : 'bulk.l.importNoAgent', e.posts);
  return tCount(t, e.action === 'import-undo' ? 'bulk.t.undone' : 'bulk.c.back', e.posts);
}
export function bulkNote(e, t) {
  if (e.action !== 'text-change') return '';
  const c = e.change || {};
  const bare = (x) => String(x || '').replace(/^https?:\/\//, '');
  const what = c.from ? `${bare(c.from)} \u2192 ${bare(c.to) || t('bulk.l.nothing')}` : c.to ? `+ ${c.to}` : t(!e.actor || e.actor === 'owner' ? 'bulk.l.typed' : 'bulk.l.single');
  return e.cost && !e.undone ? `${what}. ${tCount(t, 'bulk.l.cost', e.cost)}` : what;
}

export default function ActivityBulk({ entry: e, drafts = null, onOpenPost }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const key = `${e.clientId || ''} ${e.bulkId}`;
  const [stay, setStay] = useState(stayed.get(key) || []);
  const Icon = e.action.startsWith('import') ? FileSpreadsheet : PencilLine;
  const undo = async () => {
    if (busy) return;
    setBusy(true);
    let later = false; // some of it can go back only after a newer change is undone
    try {
      if (e.action === 'import') {
        const r = await undoImport(e.bulkId, e.clientId);
        stayed.set(key, r.stay); setStay(r.stay);
        showToast({ kind: 'success', text: [tCount(t, 'bulk.t.undone', r.removed.length), r.stay.length ? tCount(t, 'bulk.t.stay', r.stay.length, { names: names(r.stay, t) }) : null].filter(Boolean).join('. '), duration: 12_000 });
      } else {
        const r = await undoEdit(e.bulkId, e.clientId);
        later = r.open > 0;
        stayed.set(key, r.stay); setStay(r.stay);
        showToast({ kind: 'success', text: backText(r.back, r.stay, t), duration: 12_000 });
      }
      setGone(!later);
    } catch (err) {
      if (err?.code === 'not_in_trash') setGone('late');
      showToast(err?.code === 'not_in_trash' ? { kind: 'error', text: t('bulk.t.undoGone') } : { kind: 'error', ...humanizeAction(err, t) });
    } finally {
      refreshPlans(queryClient);
      setBusy(false);
    }
  };
  const note = bulkNote(e, t);
  const undone = e.undone || gone === true;
  const waits = e.action === 'import' && drafts?.ids.has(e.bulkId);
  return (
    <div data-bulk-log={e.action} className="flex w-full flex-wrap items-start gap-x-3 gap-y-2 rounded-xl bg-white/45 px-3 py-2 ring-1 ring-zinc-900/[0.06] dark:bg-zinc-800/40 dark:ring-white/10">
      <Icon size={15} className="mt-0.5 shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
      <div className="min-w-0 flex-[1_1_12rem]">
        <p className="break-words text-xs font-bold">
          {bulkTitle(e, t)}
          {e.clientName ? <span className={`${PROJECT_CHIP} ml-1.5 max-w-[8rem] align-middle`}><ClientAvatar client={{ displayName: e.clientName, accent: e.accent, logo: null }} size={14} /><span className="truncate">{e.clientName}</span></span> : null}
        </p>
        {note ? <p className="break-words text-[11px] text-zinc-500 dark:text-zinc-400">{note}</p> : null}
        {stay.length ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span>{t(stay.length === 1 ? 'bulk.l.stay.one' : 'bulk.l.stay')}</span>
            {stay.map(({ title, ...p }) => ({ ...p, title: short(title) })).map((p) => (p.why === 'gone' ? <span key={`${p.campaign}/${p.postId}`}>{p.title}</span>
              : <button key={`${p.campaign}/${p.postId}`} type="button" onClick={() => onOpenPost?.({ campaign: p.campaign, id: p.postId, clientId: e.clientId })} className={`${TEXT_LINK} ${TAP_TARGET_Y} text-left`}>{p.title || p.postId}</button>))}
          </p>
        ) : null}
      </div>
      <span className="shrink-0 whitespace-nowrap pt-px text-[11px] text-zinc-500 dark:text-zinc-400">{fmtTime(e.ts)}{e.actor && e.actor !== 'owner' ? ` \u00b7 ${e.actor}` : ''}</span>
      {undone ? <Mark>{t('bulk.l.undone')}</Mark> : (
        <span className="flex flex-wrap gap-2 max-sm:basis-full">
          {waits ? <button type="button" onClick={drafts.onOpen} className={LINE_BUTTON_ROW}>{t('bulk.a.open')}</button> : null}
          {canUndo(e) && !gone ? <button type="button" data-undo="" disabled={busy} onClick={undo} className={LINE_BUTTON_ROW}>{busy ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : <RotateCcw size={13} aria-hidden="true" />} {t('bulk.t.undo')}</button> : null}
        </span>
      )}
    </div>
  );
}
