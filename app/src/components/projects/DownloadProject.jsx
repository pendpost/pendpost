// Download one project as a file (lib/export.mjs): the posts and the history as tables, the pictures
// and videos when wanted. One file at a time for the whole installation; it goes on while the owner
// works, and publishing goes on too.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download, FolderOpen, TriangleAlert } from 'lucide-react';
import { tCount, useT } from '../../lib/i18n.js';
import { cancelExport, revealExport, startExport, useExportInfo, useExportJob, useSay, useStore } from '../../lib/ownerData.js';
import { Segmented } from '../ui.jsx';
import { Button } from '../ui/Button.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { TAP_TARGET } from '../ui/recipes.js';

export function ProgressBar({ label, done, total }) {
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-zinc-300/70 dark:bg-zinc-700">
      <div className="h-full rounded-full bg-brand transition-[width] motion-reduce:transition-none dark:bg-brand-light" style={{ width: `${percent}%` }} />
    </div>
  );
}

const fileName = (file) => String(file || '').split(/[\\/]/).pop();

export default function DownloadProject({ project }) {
  const t = useT();
  const say = useSay();
  const store = useStore();
  const queryClient = useQueryClient();
  const [media, setMedia] = useState(true);
  const { data: info } = useExportInfo(project.id);
  const { data: status } = useExportJob();
  const job = status?.job || null;
  const own = job?.project === project.id ? job : null;
  const after = (res) => { if (res?.job !== undefined) queryClient.setQueryData(['export'], res); queryClient.invalidateQueries({ queryKey: ['export'], exact: true }); };
  const start = (withMedia) => store(() => startExport(project.id, withMedia), { after });
  const dismiss = () => store(() => cancelExport(), { after });
  const name = project.displayName;

  if (own?.state === 'running') {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <b className="min-w-0 truncate text-sm">{t('projects.download.packing', { project: name })}</b>
          <Button size="sm" className={TAP_TARGET} onClick={dismiss}>{t('clientForm.cancel')}</Button>
        </div>
        <ProgressBar label={t('projects.download.packing', { project: name })} done={own.doneBytes} total={own.totalBytes} />
        <p className={HINT}>{t('projects.download.progress', { done: say.size(own.doneBytes), total: say.size(own.totalBytes) })}</p>
      </div>
    );
  }
  if (own?.state === 'done') {
    return (
      <div className="space-y-2.5">
        <div className="flex items-start gap-2.5">
          <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-zinc-600 dark:text-zinc-400" />
          <div className="min-w-0 space-y-1" role="status">
            <b className="block break-all text-sm">{fileName(own.file)}</b>
            <p className={HINT}>{own.media ? t('projects.download.done.media', { posts: tCount(t, 'projects.posts', own.posts), files: tCount(t, 'projects.files', own.files) }) : t('projects.download.done', { posts: tCount(t, 'projects.posts', own.posts) })}</p>
            {own.missing ? <p className={HINT}>{tCount(t, 'projects.download.missing', own.missing)}</p> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={TAP_TARGET} onClick={() => store(() => revealExport())}><FolderOpen size={14} aria-hidden="true" />{t('projects.download.show')}</Button>
          <Button size="sm" className={TAP_TARGET} onClick={dismiss}>{t('app.action.close')}</Button>
        </div>
      </div>
    );
  }
  const size = info ? say.size(info.textBytes + (media ? info.mediaBytes : 0)) : null;
  const other = job?.state === 'running';
  return (
    <div className="space-y-2">
      {own?.state === 'failed' ? (
        <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1">{t(`projects.download.failed.${own.code === 'full' || own.code === 'denied' ? own.code : 'other'}`, { size: say.size(own.needBytes || 0) })}</span>
          {own.code === 'full' && own.media ? <Button size="sm" className={TAP_TARGET} onClick={() => { setMedia(false); start(false); }}>{t('projects.download.noMedia')}</Button> : <Button size="sm" className={TAP_TARGET} onClick={() => start(own.media)}>{t('place.tryAgain')}</Button>}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label={t('projects.download.what')} value={media ? 'media' : 'texts'} onChange={(v) => setMedia(v === 'media')} options={[{ key: 'media', label: t('projects.download.media') }, { key: 'texts', label: t('projects.download.texts') }]} />
        <Button size="sm" className={TAP_TARGET} disabled={other} onClick={() => start(media)}><Download size={14} aria-hidden="true" />{t('projects.download.run')}{size ? ` (${size})` : ''}</Button>
      </div>
      <p className={HINT}>
        {other ? t('projects.download.other') : t('projects.download.hint')}
        {!other && info?.historyFull ? ` ${t('projects.download.history', { n: info.history })}` : ''}
      </p>
    </div>
  );
}
