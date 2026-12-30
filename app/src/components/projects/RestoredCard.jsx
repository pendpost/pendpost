// A project that came back from a copy and was not started yet (lib/restored.mjs). It publishes
// nothing until the owner says so; when the project it was copied from still publishes, that one has
// to stop first, or the same posts would go out twice.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2, TriangleAlert } from 'lucide-react';
import { useSetActiveClient } from '../../lib/api.js';
import { blockedLanes } from '../../lib/format.js';
import { tCount, useLocale, useT } from '../../lib/i18n.js';
import { deleteRestored, startRestored, useSay, useStore } from '../../lib/ownerData.js';
import { showToast } from '../AppToast.jsx';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { INNER_SURFACE, PLATFORM_META } from '../ui.jsx';
import { Button } from '../ui/Button.jsx';
import { useConfirm } from '../ui/confirm.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { CHIP, TAP_TARGET } from '../ui/recipes.js';

export default function RestoredCard({ project, restored, setup = null, onNavigate }) {
  const t = useT();
  const say = useSay();
  const locale = useLocale();
  const store = useStore();
  const confirm = useConfirm();
  const setActive = useSetActiveClient();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const name = project.displayName;
  // Logins are never in a copy. Without a single one nothing could go out, so starting waits for it.
  const all = restored.lanes || [];
  const missing = setup ? blockedLanes({ platforms: all }, setup) : all;
  const ready = !all.length || missing.length < all.length;
  const after = () => { for (const key of ['clients', 'clients-overview', 'backup', 'plans', 'accounts', 'config']) queryClient.invalidateQueries({ queryKey: [key] }); };

  const start = async () => {
    setBusy(true);
    let original = null;
    let stopping = '';
    const send = (stop) => store(() => startRestored(project.id, stop), { done: t('restored.started', { project: name }), after, refused: (err) => { if (err?.error === 'cloud_unreachable') { showToast({ kind: 'error', text: t('restored.cloud', { project: stopping }) }); return true; } original = err?.error === 'original_running' ? err.original : null; return Boolean(original); } });
    const ok = await send(false);
    if (!ok && original) {
      const yes = await confirm({ title: t('restored.stop.title', { project: original }), body: t('restored.stop.body', { project: original }), confirmLabel: t('restored.stop.go'), cancelLabel: t('clientForm.cancel') });
      stopping = original;
      if (yes) await send(true);
    }
    setBusy(false);
  };
  const remove = async () => {
    const yes = await confirm({ title: t('restored.delete.title', { project: name }), body: t('restored.delete.body'), confirmLabel: t('restored.delete'), danger: true });
    if (!yes) return;
    setBusy(true);
    await store(() => deleteRestored(project.id), { done: t('restored.deleted', { project: name }), after });
    setBusy(false);
  };
  const connect = async () => { await setActive(project.id); onNavigate?.('setup', missing[0]); };

  return (
    <article aria-label={name} className={`space-y-3 rounded-2xl p-4 ${INNER_SURFACE}`}>
      <div className="flex items-center gap-2.5">
        <ClientAvatar client={project} size={28} />
        <h3 className="min-w-0 flex-1 truncate text-sm font-bold" title={project.id}>{name}</h3>
        <span className={CHIP}>{t('restored.stopped')}</span>
      </div>
      <p className="text-sm">{t('restored.from', { day: restored.copyAt ? say.day(restored.copyAt) : '?' })}</p>
      {restored.check ? <p className={HINT}>{tCount(t, 'restored.check', restored.check)}</p> : null}
      {restored.missing ? <p className={HINT}>{tCount(t, 'restored.missing', restored.missing)}</p> : null}
      {missing.length ? (
        <div className={`${NOTICE} ${NOTICE_TONES.warn}`}>
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-40">{t('restored.logins', { networks: new Intl.ListFormat(locale, { type: 'conjunction' }).format(missing.map((lane) => PLATFORM_META[lane]?.label || lane)) })}</span>
          <Button size="sm" className={TAP_TARGET} onClick={connect}>{t('restored.connect')}</Button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={ready ? 'primary' : 'subtle'} className={TAP_TARGET} disabled={busy || !ready} onClick={start}>{t('restored.start')}</Button>
        <Button size="sm" className={TAP_TARGET} disabled={busy} onClick={remove}><Trash2 size={14} aria-hidden="true" />{t('restored.delete')}</Button>
      </div>
    </article>
  );
}
