// "Where should the copies go?": the places this computer offers, or any folder by its full path.
// The same window asks "Where is the copy?" when the owner wants data back and no backup is on.
// `onPick(path)` resolves to null when it worked, else to the reason, said right here.
import { useState } from 'react';
import { Check, Cloud, Folder, HardDrive, TriangleAlert } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { useBackupFolders } from '../../lib/ownerData.js';
import { FIELD, FIELD_ERR } from '../ui.jsx';
import { Button } from '../ui/Button.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { MENU_ITEM, MENU_ITEM_TONES, TAP_TARGET } from '../ui/recipes.js';

const ICONS = { disk: HardDrive, cloud: Cloud, computer: Folder };
const REASONS = ['folder_own', 'folder_missing', 'folder_relative', 'folder_denied', 'folder_full'];
// A refusal of the folder, as the end of a locale key (backup.wrong.*); null for anything else.
export const folderReason = (err) => (REASONS.includes(err?.error) ? err.error.slice('folder_'.length) : null);
export const baseName = (folder) => String(folder || '').split(/[\\/]/).filter(Boolean).pop() || '';

export default function BackupFolder({ current = null, onPick }) {
  const t = useT();
  const { data } = useBackupFolders();
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(null);
  const [busy, setBusy] = useState(false);
  const pick = async (folder) => {
    setBusy(true);
    setWrong(null);
    setWrong(await onPick(folder));
    setBusy(false);
  };
  const folders = data?.folders || [];
  return (
    <>
      {folders.length ? (
        <ul className="space-y-0.5">
          {folders.map((f) => {
            const Icon = ICONS[f.kind] || Folder;
            return (
              <li key={f.path}>
                <button type="button" disabled={busy} title={f.path} onClick={() => pick(f.path)} className={`${MENU_ITEM} ${MENU_ITEM_TONES.default} w-full disabled:opacity-60`}>
                  <Icon size={16} aria-hidden="true" className="shrink-0" />
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block truncate">{f.name}</span>
                    <span className="block text-xs font-normal text-zinc-500 dark:text-zinc-400">{t(`backup.kind.${f.kind}`)}</span>
                  </span>
                  {current === f.path ? <><Check size={15} aria-hidden="true" className="shrink-0" /><span className="sr-only">{t('backup.folder.now')}</span></> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) pick(typed.trim()); }}>
        <label htmlFor="backup-folder" className={HINT}>{t('backup.folder.other')}</label>
        <div className="flex items-center gap-2">
          <input id="backup-folder" value={typed} onChange={(e) => { setTyped(e.target.value); setWrong(null); }} placeholder={t('backup.folder.example')} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={wrong ? 'true' : undefined} className={`${wrong ? FIELD_ERR : FIELD} min-w-0 flex-1`} />
          <Button type="submit" size="sm" disabled={busy} className={TAP_TARGET}>{t('backup.folder.use')}</Button>
        </div>
      </form>
      {wrong ? <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error} flex-nowrap`}><TriangleAlert size={14} aria-hidden="true" className="shrink-0" /><span className="min-w-0">{t(`backup.wrong.${wrong}`)}</span></div> : null}
    </>
  );
}
