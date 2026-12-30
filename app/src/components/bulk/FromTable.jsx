// "From a table" in the menu beside "New post": what a row must hold, the template, and the file. A
// table that fits opens in the Planner's list; one that does not is not read at all. The window says
// what is missing and hands the owner a text for the agent, who can read any table.
import { useRef, useState } from 'react';
import { ClipboardCopy, Download, FileSpreadsheet, Loader2, X } from 'lucide-react';
import { getActiveLocale, tCount, useT } from '../../lib/i18n.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { isOffline } from '../../lib/ownerData.js';
import { openCampaigns, prettyCampaign } from '../../lib/format.js';
import { TABLE_ACCEPT, TABLE_MAX_BYTES, checkImport, newSession, readFile, templateUrl } from '../../lib/bulkImport.js';
import { showToast } from '../AppToast.jsx';
import { LINE_BUTTON_ROW } from '../ClashLine.jsx';
import { PopoverClose } from '../ui/Popover.jsx';
import { BTN_ICON, CHIP, TAP_TARGET } from '../ui/recipes.js';
import { ProblemLine, TEXT_LINK } from './parts.jsx';

const KNOWN = ['columns', 'numbers', 'old_excel', 'empty', 'too_many_rows', 'too_large', 'unreadable'];

export default function FromTable({ campaigns, campaign = null, clientId, project, onOpen }) {
  const t = useT();
  const input = useRef(null);
  const turn = useRef(0);
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  const [bad, setBad] = useState(null); // { file, reason, ...params }
  const open = openCampaigns(campaigns);
  const target = open.find((c) => c.id === campaign)?.id || open[0]?.id || null;

  const take = async (file) => {
    if (!file) return;
    const mine = (turn.current += 1);
    if (file.size > TABLE_MAX_BYTES) { setBad({ file: file.name, reason: 'too_large' }); return; }
    setBad(null);
    setReading(true);
    try {
      const data = await readFile(file);
      const asked = { name: file.name, data, campaign: target, clientId, order: null, networks: {}, fixes: {}, skip: [] };
      const answer = await checkImport(asked);
      if (turn.current === mine) onOpen(newSession({ ...asked, answer }));
    } catch (err) {
      if (turn.current !== mine) return;
      const reason = KNOWN.includes(err?.data?.reason) ? err.data.reason : 'other';
      const message = err?.code === 'disabled' ? t('bulk.off') : isOffline(err) ? t('app.error.serverUnreachable') : humanizeAction(err, t).text;
      setBad({ ...err?.data, message, file: file.name, reason });
    } finally { if (turn.current === mine) setReading(false); }
  };
  const missing = (bad?.missing || []).map((c) => t('bulk.quote', { name: t(`bulk.col.${c}`) }));
  const why = !bad ? null
    : bad.reason === 'columns' ? tCount(t, 'bulk.bad.columns', missing.length, { file: bad.file, columns: missing.join(', ') })
      : t(`bulk.bad.${bad.reason}`, { file: bad.file, rows: bad.rows, max: bad.max, message: bad.message });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t('bulk.prompt.text', { project: project || '', campaign: target ? prettyCampaign(target) : '' }));
      showToast({ text: t('bulk.prompt.copied') });
    } catch { showToast({ kind: 'error', text: t('bulk.prompt.failed') }); }
  };
  return (
    <div className="grid gap-3 p-1.5 text-sm">
      <div className="flex min-h-7 items-center gap-2">
        <h2 className="text-sm font-bold">{t('bulk.table')}</h2>
        <span className={CHIP}>{t('radar.beta')}</span>
        <span className="flex-1" />
        <PopoverClose asChild><button type="button" aria-label={t('app.action.close')} className={`${BTN_ICON} ${TAP_TARGET}`}><X size={14} aria-hidden="true" /></button></PopoverClose>
      </div>
      {why ? (
        <div role="alert">
          <ProblemLine tone="error" text={why}>
            {bad.reason === 'columns' ? <button type="button" onClick={copy} className={LINE_BUTTON_ROW}><ClipboardCopy size={13} aria-hidden="true" /> {t('bulk.prompt')}</button> : null}
          </ProblemLine>
        </div>
      ) : null}
      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
        {t('bulk.needs')}{' '}
        <a href={templateUrl(getActiveLocale())} download className={`${TEXT_LINK} ${TAP_TARGET} inline-flex items-center gap-1 whitespace-nowrap`}><Download size={12} aria-hidden="true" />{t('bulk.template')}</a>
      </p>
      {target ? (
        <button
          type="button"
          data-table-drop=""
          disabled={reading}
          aria-busy={reading || undefined}
          onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (!reading) take(e.dataTransfer.files?.[0]); }}
          className={`grid min-h-28 w-full place-content-center justify-items-center gap-1.5 rounded-xl border border-dashed px-4 py-5 text-center transition ${over ? 'border-brand bg-brand/10 dark:border-brand-light dark:bg-brand-light/10' : 'border-zinc-900/20 hover:bg-zinc-200/50 dark:border-white/20 dark:hover:bg-zinc-700/40'}`}
        >
          {reading ? <Loader2 size={20} className="text-zinc-500 motion-safe:animate-spin" aria-hidden="true" /> : <FileSpreadsheet size={20} className="text-zinc-500 dark:text-zinc-400" aria-hidden="true" />}
          <span className="font-bold">{t(reading ? 'bulk.reading' : 'bulk.choose')}</span>
          {reading ? null : <span className="text-xs text-zinc-500 dark:text-zinc-400">{t('bulk.drop')}<span className="max-md:hidden"> {t('bulk.dropHere')}</span></span>}
        </button>
      ) : <ProblemLine text={t('bulk.bad.campaign')} />}
      <input ref={input} type="file" accept={TABLE_ACCEPT} className="hidden" aria-label={t('bulk.choose')} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; take(f); }} />
    </div>
  );
}
