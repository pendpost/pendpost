// Backup of all projects (lib/backup.mjs): one copy a day into a folder the owner chooses, and the
// way back. Below the projects, because it counts for all of them.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, HardDrive, TriangleAlert } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { runBackup, saveBackup, useBackup, useBackupFolders, useSay, useStore } from '../../lib/ownerData.js';
import { FIELD, INNER_SURFACE, Skeleton } from '../ui.jsx';
import { Button } from '../ui/Button.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { PlacePopover } from '../ui/PlacePopover.jsx';
import { Select } from '../ui/Select.jsx';
import { TAP_TARGET } from '../ui/recipes.js';
import BackupFolder, { baseName, folderReason } from './BackupFolder.jsx';
import { ProgressBar } from './DownloadProject.jsx';
import GetBack from './GetBack.jsx';

// The folder pendpost makes inside the chosen one (STORE in lib/backup.mjs).
const STORE = 'pendpost-backup';

export default function BackupCard({ focus = false, onBack }) {
  const t = useT();
  const say = useSay();
  const store = useStore();
  const queryClient = useQueryClient();
  const box = useRef(null);
  const { data, isError, refetch } = useBackup();
  const { data: places } = useBackupFolders(Boolean(data?.on));
  const [window_, setWindow] = useState(null); // which folder window is open: 'folder' | 'other'
  const [trying, setTrying] = useState(false);
  useEffect(() => { if (focus && data) box.current?.scrollIntoView?.({ block: 'start' }); }, [focus, Boolean(data)]); // eslint-disable-line react-hooks/exhaustive-deps

  const after = () => { for (const key of ['backup', 'messages']) queryClient.invalidateQueries({ queryKey: [key] }); };
  const change = (set, opts) => store(() => saveBackup(set), { after, ...opts });
  const copyNow = async () => {
    setTrying(true);
    await store(() => runBackup(), { done: t('backup.made'), after, refused: (err) => { after(); return err?.code === 'engine_failure'; } });
    setTrying(false);
  };
  const choose = async (folder) => {
    let reason = null;
    const ok = await change({ folder }, { done: t('backup.started', { folder: baseName(folder) }), refused: (err) => { reason = folderReason(err); return Boolean(reason); } });
    if (ok) setWindow(null);
    return reason;
  };
  // The name of the place: what this computer calls it, else the folder's own name.
  const placeName = (folder) => places?.folders?.find((f) => f.path === folder)?.name || baseName(folder);
  const folderWindow = (which, trigger) => (
    <PlacePopover open={window_ === which} onOpenChange={(on) => setWindow(on ? which : null)} title={t('backup.folder.title')} align="start" trigger={trigger}>
      <BackupFolder current={data?.folder} onPick={choose} />
    </PlacePopover>
  );

  const { on, folder, keep, last, problem, nextAt, running, sameDisk } = data || {};
  const back = <GetBack folder={on && !problem ? folder : null} onBack={onBack} />;
  const name = placeName(folder);
  return (
    <section ref={box} id="backup" aria-label={t('backup.title')} className={`space-y-3 rounded-2xl p-4 ${INNER_SURFACE}`}>
      <h3 className="text-sm font-bold">{t('backup.title')}</h3>
      {isError && !data ? (
        <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}><TriangleAlert size={14} aria-hidden="true" /><span className="min-w-0 flex-1">{t('place.noAnswer')}</span><Button size="sm" className={TAP_TARGET} onClick={() => refetch()}>{t('place.tryAgain')}</Button></div>
      ) : !data ? <Skeleton className="h-16 w-full" /> : !on ? (
        <div className="max-w-xl space-y-2.5">
          <p className="text-sm">{t(last ? 'backup.off' : 'backup.never')}</p>
          <div className="flex flex-wrap gap-2">
            {folderWindow('folder', <Button size="sm" variant="primary" className={TAP_TARGET}><HardDrive size={14} aria-hidden="true" />{t('backup.choose')}</Button>)}
            {back}
          </div>
          <p className={HINT}>{t('backup.hint')}</p>
        </div>
      ) : (
        <div className="max-w-xl space-y-3">
          {problem && !running ? (
            <div role="alert" className={`${NOTICE} ${NOTICE_TONES.warn}`}>
              <TriangleAlert size={14} aria-hidden="true" />
              <span className="min-w-0 flex-1 basis-48">
                {t(`backup.problem.${problem.code}`, { folder: name, since: say.day(problem.since) })}{' '}
                {last ? t('backup.lastGood', { day: say.day(last.at) }) : t('backup.noneYet')}
              </span>
              <Button size="sm" className={TAP_TARGET} disabled={trying} onClick={copyNow}>{t('place.tryAgain')}</Button>
              {folderWindow('other', <Button size="sm" className={TAP_TARGET}>{t('backup.folder.another')}</Button>)}
            </div>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="space-y-1.5">
              <span id="backup-folder-label" className="block text-xs font-bold text-zinc-600 dark:text-zinc-400">{t('backup.folder')}</span>
              {folderWindow('folder', (
                <button type="button" title={folder} aria-label={`${t('backup.folder')}: ${name}`} className={`${FIELD} flex w-full items-center gap-2 text-left`}>
                  <HardDrive size={15} aria-hidden="true" className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{[name, STORE].join(' / ')}</span>
                  <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="backup-keep" className="block text-xs font-bold text-zinc-600 dark:text-zinc-400">{t('backup.keep')}</label>
              <Select id="backup-keep" value={String(keep)} onChange={(e) => change({ keep: Number(e.target.value) }, { done: t('backup.keep.done', { n: e.target.value }), undo: () => saveBackup({ keep }) })} className={`${FIELD} w-full`}>
                {[3, 7, 30].map((n) => <option key={n} value={String(n)}>{t('backup.keep.last', { n })}</option>)}
              </Select>
            </div>
          </div>
          {sameDisk ? <div className={`${NOTICE} ${NOTICE_TONES.warn} flex-nowrap`}><TriangleAlert size={14} aria-hidden="true" className="shrink-0" /><span className="min-w-0">{t('backup.sameDisk')}</span></div> : null}
          {running ? (
            <div className="space-y-1.5" role="status">
              <ProgressBar label={t('backup.running')} done={running.doneBytes} total={running.totalBytes} />
              <p className={HINT}>{t('backup.running.hint')}</p>
            </div>
          ) : !problem && last ? (
            <p className="flex items-start gap-1.5 text-xs text-zinc-600 dark:text-zinc-400"><Check size={13} aria-hidden="true" className="mt-0.5 shrink-0" />{t('backup.last', { when: say.when(last.at), size: say.size(last.bytes), next: say.when(nextAt) })}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {problem ? null : <Button size="sm" className={TAP_TARGET} disabled={trying || Boolean(running)} onClick={copyNow}>{t('backup.now')}</Button>}
            {back}
            <Button size="sm" className={TAP_TARGET} onClick={() => change({ on: false }, { done: t('backup.offDone'), undo: () => saveBackup({ on: true }) })}>{t('backup.switchOff')}</Button>
          </div>
        </div>
      )}
    </section>
  );
}
