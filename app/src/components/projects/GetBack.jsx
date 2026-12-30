// "Get data back": which copy, then which project. It comes back as a project of its own beside the
// old one (lib/backup.mjs restoreProject): nothing is overwritten and nothing goes out.
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2, RotateCcw, TriangleAlert } from 'lucide-react';
import { tCount, useT } from '../../lib/i18n.js';
import { listCopies, restoreProject, useSay, useStore } from '../../lib/ownerData.js';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { Button } from '../ui/Button.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { MENU_ITEM, MENU_ITEM_TONES, TAP_TARGET } from '../ui/recipes.js';
import { PlacePopover } from '../ui/PlacePopover.jsx';
import BackupFolder, { baseName, folderReason } from './BackupFolder.jsx';

// `folder`: where the copies are, when the backup is on and its folder is there; null asks for it.
export default function GetBack({ folder = null, onBack }) {
  const t = useT();
  const say = useSay();
  const store = useStore();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(null); // { folder, copies }
  const [copy, setCopy] = useState(null);
  const [state, setState] = useState(null); // null | 'loading' | 'bringing' | 'failed'
  const [again, setAgain] = useState(false); // another folder than the one of the backup

  const look = async (where) => {
    setState('loading');
    try {
      const res = await listCopies(where);
      setList(res);
      setState(null);
      return null;
    } catch (err) {
      const reason = folderReason(err);
      setState(reason ? null : 'failed');
      if (reason) setAgain(true);
      return reason;
    }
  };
  useEffect(() => {
    if (!open) return;
    setList(null); setCopy(null); setState(null); setAgain(false);
    if (folder) look(folder);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const bring = async (project) => {
    setState('bringing');
    const ok = await store(() => restoreProject({ folder: list.folder, copy: copy.name, project: project.id }), {
      done: (res) => t('backup.back.done', { project: res.displayName }),
      after: (res) => { for (const key of ['clients', 'clients-overview', 'backup', 'plans']) queryClient.invalidateQueries({ queryKey: [key] }); onBack?.(res.id); },
    });
    setState(null);
    if (ok) setOpen(false);
  };

  const title = copy ? t('backup.back.which') : list ? t('backup.back.copy') : t('backup.back.where');
  return (
    <PlacePopover open={open} onOpenChange={setOpen} title={title} align="start" trigger={<Button size="sm" className={TAP_TARGET}><RotateCcw size={14} aria-hidden="true" />{t('backup.back')}</Button>}>
      {state === 'loading' || state === 'bringing' ? (
        <p role="status" className={`flex items-center gap-2 ${HINT}`}><Loader2 size={14} aria-hidden="true" className="motion-safe:animate-spin" />{t(state === 'loading' ? 'backup.back.looking' : 'backup.back.bringing')}</p>
      ) : state === 'failed' ? (
        <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}><TriangleAlert size={14} aria-hidden="true" /><span className="min-w-0 flex-1">{t('place.noAnswer')}</span><Button size="sm" className={TAP_TARGET} onClick={() => look(folder)}>{t('place.tryAgain')}</Button></div>
      ) : copy ? (
        <>
          <button type="button" onClick={() => setCopy(null)} className={`inline-flex w-fit items-center gap-1 rounded text-xs font-bold text-brand dark:text-brand-light ${TAP_TARGET}`}><ArrowLeft size={13} aria-hidden="true" />{say.when(copy.at)}</button>
          <ul className="space-y-0.5">
            {copy.projects.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => bring(p)} className={`${MENU_ITEM} ${MENU_ITEM_TONES.default} w-full`}>
                  <ClientAvatar client={{ displayName: p.name, accent: null, logo: null }} size={22} />
                  <span className="min-w-0 flex-1 truncate text-left">{p.name}</span>
                  <span className="shrink-0 text-xs font-normal text-zinc-500 dark:text-zinc-400">{tCount(t, 'projects.posts', p.posts)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className={HINT}>{t('backup.back.hint')}</p>
        </>
      ) : list ? (
        <>
          {list.copies.length ? (
            <ul className="max-h-64 space-y-0.5 overflow-y-auto scrollbar-soft">
              {list.copies.map((c) => (
                <li key={c.name}>
                  <button type="button" onClick={() => setCopy(c)} className={`${MENU_ITEM} ${MENU_ITEM_TONES.default} w-full`}>
                    <span className="min-w-0 flex-1 truncate text-left first-letter:uppercase">{say.when(c.at)}</span>
                    <span className="shrink-0 text-xs font-normal text-zinc-500 dark:text-zinc-400">{tCount(t, 'backup.projects', c.projects.length)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm">{t('backup.back.none', { folder: baseName(list.folder) })}</p>}
          <button type="button" onClick={() => { setList(null); setAgain(true); }} className={`w-fit rounded text-xs font-bold text-brand dark:text-brand-light ${TAP_TARGET}`}>{t('backup.folder.another')}</button>
        </>
      ) : (!folder || again) ? <BackupFolder onPick={look} /> : null}
    </PlacePopover>
  );
}
