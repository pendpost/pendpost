// All saved texts, opened from the answer field: the same list the writing form uses (blocks). Put
// one in, search from seven on, save the answer just written, change one in place, delete with Undo.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { deleteSavedText, saveSavedText, useSavedTexts } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { useT } from '../../lib/i18n.js';
import { UNDO_MS } from '../../lib/pendingActs.js';
import { showToast } from '../AppToast.jsx';
import { LINE_ROSE } from '../ClashLine.jsx';
import { EditOne, suggestName } from '../SavedTexts.jsx';
import { FIELD } from '../ui.jsx';
import { PlaceHead, PlacePopover } from '../ui/PlacePopover.jsx';
import { BTN_PRIMARY } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { ICON_BUTTON, LINE_BUTTON } from './ReplyParts.jsx';

const SEARCH_FROM = 7;
const ROW = 'flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-200/60 dark:hover:bg-zinc-800';
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function List({ client, draft, onUse, onEdit }) {
  const t = useT();
  const qc = useQueryClient();
  const { data, isError, refetch } = useSavedTexts(true, client);
  const scope = client ? { clientId: client } : {};
  const [q, setQ] = useState('');
  const [making, setMaking] = useState(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['saved-texts'] });
  const list = data?.blocks || [];
  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((x) => `${x.name} ${x.text}`.toLowerCase().includes(needle)) : list;
  const make = async (replace = false) => {
    const name = making.name.trim();
    if (busy || !name) return;
    setBusy(true);
    try {
      const made = await saveSavedText({ ...scope, kind: 'block', name, text: draft.trim(), ...(replace ? { replace: true } : {}) });
      setMaking(null);
      refresh();
      const id = !replace && (made?.id || made?.item?.id);
      showToast({ text: t('saved.done', { name }), ...(id ? { duration: UNDO_MS, action: { label: t('kept.undo'), onClick: () => deleteSavedText(id, client).then(refresh, () => {}) } } : {}) });
    } catch (err) {
      setMaking((m) => ({ ...m, taken: err?.code === 'name_taken', problem: err?.code === 'name_taken' ? t('saved.nameTaken') : humanizeAction(err, t, { fallbackKey: 'saved.failed' }).text }));
    } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {list.length >= SEARCH_FROM ? (
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('saved.search')} aria-label={t('saved.searchLabel')} className={`${FIELD} w-full pl-8`} />
        </div>
      ) : null}
      {isError ? <div role="alert" className={LINE_ROSE}><span className="min-w-0 flex-1">{t('saved.unread')}</span><button type="button" onClick={() => refetch()} className={LINE_BUTTON}>{t('approvals.blocker.retry')}</button></div> : null}
      {shown.length ? (
        <ul className="-mx-1 max-h-80 min-h-0 overflow-y-auto px-1 scrollbar-soft">
          {shown.map((x) => (
            <li key={x.id} className="flex items-center gap-1">
              <button type="button" onClick={() => onUse(x)} className={ROW}>
                <span className="block w-full truncate text-sm font-semibold">{x.name}{x.project ? <span className="ml-1.5 font-normal text-zinc-600 dark:text-zinc-400">{x.project.name}</span> : null}</span>
                <span className="block w-full truncate text-xs text-zinc-600 dark:text-zinc-400">{x.by && x.by !== 'owner' ? `${t('saved.by', { name: x.by })} ` : ''}{flat(x.text)}</span>
              </button>
              {x.project ? null : <Tip label={t('saved.change', { name: x.name })}><button type="button" aria-label={t('saved.change', { name: x.name })} onClick={() => onEdit(x)} className={ICON_BUTTON}><Pencil size={13} aria-hidden="true" /></button></Tip>}
            </li>
          ))}
        </ul>
      ) : data ? <p className="py-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">{list.length ? t('saved.noHit') : t('replies.texts.none')}</p> : null}
      {making ? (
        <form className="space-y-2 border-t border-zinc-900/10 pt-2 dark:border-white/10" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); make(); }}>
          <div className="flex gap-2">
            <input autoFocus maxLength={80} value={making.name} aria-label={t('saved.nameBlock')} onChange={(e) => setMaking({ name: e.target.value })} className={`${FIELD} min-w-0 flex-1`} />
            <button type="submit" disabled={busy || !making.name.trim()} className={BTN_PRIMARY}>{t('saved.save')}</button>
          </div>
          {making.problem ? <div role="alert" className={LINE_ROSE}><span className="min-w-0 flex-1">{making.problem}</span>{making.taken ? <button type="button" onClick={() => make(true)} className={LINE_BUTTON}>{t('saved.replace')}</button> : null}</div> : null}
        </form>
      ) : draft.trim() ? (
        <button type="button" onClick={() => setMaking({ name: suggestName(draft) })} className="flex min-h-11 w-full items-center gap-2 rounded-lg border-t border-zinc-900/10 px-2.5 text-left text-sm transition hover:bg-zinc-200/60 dark:border-white/10 dark:hover:bg-zinc-800">
          <Plus size={14} aria-hidden="true" />{t('replies.texts.saveMine')}
        </button>
      ) : null}
    </div>
  );
}

export default function ReplyTexts({ open, onOpenChange, client, draft, onUse, children }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const used = useRef(false);
  useEffect(() => { if (!open) setEditing(null); }, [open]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['saved-texts'] });
  const failed = (err) => showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'saved.failed' }) });
  const remove = async (x) => {
    setEditing(null);
    try {
      await deleteSavedText(x.id, client);
      refresh();
      showToast({ text: t('saved.deleted', { name: x.name }), duration: UNDO_MS, action: { label: t('kept.undo'), onClick: () => saveSavedText({ ...(client ? { clientId: client } : {}), id: x.id, restore: true }).then(refresh, failed) } });
    } catch (err) { failed(err); }
  };
  return (
    <PlacePopover
      open={open}
      onOpenChange={onOpenChange}
      title={t('saved.title')}
      align="start"
      wide
      trigger={children}
      head={editing ? <span hidden /> : <PlaceHead title={t('saved.title')} />}
      // After a pick the cursor stays in the field, where the text went.
      onCloseAutoFocus={(e) => { if (used.current) e.preventDefault(); used.current = false; }}
    >
      {editing ? (
        <div className="space-y-2">
          <EditOne item={editing} clientId={client} onBack={() => setEditing(null)} onSaved={refresh} />
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('replies.texts.places')}</p>
            <button type="button" onClick={() => remove(editing)} className={LINE_BUTTON}><Trash2 size={13} aria-hidden="true" />{t('replies.texts.delete')}</button>
          </div>
        </div>
      ) : <List client={client} draft={draft} onEdit={setEditing} onUse={(x) => { used.current = true; onUse(x); onOpenChange(false); }} />}
    </PlacePopover>
  );
}
