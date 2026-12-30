// What only LinkedIn gets, on its own page of the post form (the owner's pick of 29.12.2026,
// docs/ux/s3-networks-frame.md): the picture of all, or a PDF in its place, with its name there.
import { useEffect, useState } from 'react';
import { Check, FileText, Image as ImageIcon, Info, TriangleAlert, Upload, X } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fmtBytes } from '../lib/format.js';
import { useAssetUpload } from '../lib/useAssetUpload.js';
import { FIELD, EYEBROW } from './ui.jsx';
import { CHIP, BTN_ICON } from './ui/recipes.js';
import { Popover, PopoverTrigger, PopoverContent } from './ui/Popover.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { LINE_BUTTON, LINE_ROSE } from './ClashLine.jsx';
import PdfPages from './PdfPages.jsx';

const NAME_MAX = 400;
export const BetaChip = () => { const t = useT(); return <span className={CHIP}>{t('radar.beta')}</span>; };
export const isPdfAsset = (a) => a?.probe?.kind === 'pdf' || /\.pdf$/i.test(a?.file || '');
const niceName = (file) => { const s = file.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : file; };
// What the form holds of a PDF; the server reads the rest from the file itself.
export const pdfForForm = (a) => ({ path: `data/media/${a.file}`, title: niceName(a.file), pages: a.probe?.pages || null, bytes: a.bytes ?? null, sha256: a.probe?.sha256 || null, url: a.url || null });
export const pdfSize = (doc, t) => [doc.pages ? t(doc.pages === 1 ? 'net.pdf.onePage' : 'net.pdf.pages', { n: doc.pages }) : null, doc.bytes ? (doc.bytes < 95_000 ? `${Math.max(1, Math.round(doc.bytes / 1000))} KB` : fmtBytes(doc.bytes)) : null].filter(Boolean).join(', ');

// The PDFs of the library and the way to add one.
export function PdfPicker({ assets, value, onPick, onRefused, children }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [waiting, setWaiting] = useState(null); // just uploaded, not in the list yet
  const upload = useAssetUpload({ onUploaded: (name) => setWaiting(name) });
  const list = assets.filter(isPdfAsset);
  const take = (a) => {
    setOpen(false);
    if (a.probe?.error) onRefused(t(`net.pdf.refused.${a.probe.error}`, { file: a.file })); else onPick(pdfForForm(a));
  };
  const fresh = waiting ? list.find((a) => a.file === waiting) : null;
  useEffect(() => {
    if (!fresh) return;
    setWaiting(null);
    take(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <input ref={upload.inputRef} type="file" accept="application/pdf,.pdf" aria-label={t('net.pdf.upload')} className="hidden" onChange={(e) => { upload.handleFiles(e.target.files); e.target.value = ''; }} />
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-[min(22rem,calc(100vw-1.5rem))] space-y-1.5 p-2" aria-label={t('net.pdf.choose')}>
        <button type="button" onClick={upload.openPicker} className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-300 px-3 text-xs font-bold text-zinc-600 transition hover:border-brand hover:text-brand dark:border-zinc-600 dark:text-zinc-300 dark:hover:border-brand-light dark:hover:text-brand-light">
          <Upload size={14} aria-hidden="true" /> {t('net.pdf.upload')}
        </button>
        {upload.uploads.map((u) => (
          <p key={u.name} role={u.state === 'error' ? 'alert' : 'status'} className={`flex items-start gap-2 px-1.5 py-1 text-xs ${u.state === 'error' ? 'text-rose-700 dark:text-rose-200' : 'text-zinc-600 dark:text-zinc-300'}`}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{u.state === 'error' ? u.error : `${u.name}: ${t(u.state === 'done' ? 'assets.upload.statusDone' : 'assets.upload.statusUploading')}`}</span>
            {u.state === 'error' ? <button type="button" onClick={() => upload.dismissUpload(u.name)} aria-label={t('assets.upload.dismissAria', { name: u.name })} className={BTN_ICON}><X size={12} aria-hidden="true" /></button> : null}
          </p>
        ))}
        <ul className="max-h-64 overflow-y-auto">
          {list.map((a) => (
            <li key={a.file}>
              <button type="button" onClick={() => take(a)} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-200/60 dark:hover:bg-zinc-800">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-zinc-200/70 text-zinc-600 dark:bg-zinc-700/60 dark:text-zinc-300"><FileText size={16} aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-bold">{a.file}</span>
                  <span className="block text-[11px] text-zinc-600 dark:text-zinc-400">{pdfSize({ pages: a.probe?.pages, bytes: a.bytes }, t)}</span>
                </span>
                {value === `data/media/${a.file}` ? <Check size={15} aria-hidden="true" /> : null}
              </button>
            </li>
          ))}
        </ul>
        {list.length || upload.uploads.length ? null : <p className="px-1.5 py-1 text-xs text-zinc-600 dark:text-zinc-400">{t('net.pdf.none')}</p>}
      </PopoverContent>
    </Popover>
  );
}

// doc: the PDF or null. on: is the beta on. hasFile: do all platforms have a picture or video.
export default function LinkedInFile({ doc, onDoc, on, hasFile, assets, onPictureForAll, wide, nameRef }) {
  const t = useT();
  const [refused, setRefused] = useState(null);
  if (!on && !doc) return null;
  const pick = (d) => { setRefused(null); onDoc(d); };
  const picker = (button) => <PdfPicker assets={assets} value={doc?.path} onPick={pick} onRefused={(text) => setRefused(text)}>{button}</PdfPicker>;
  const quiet = (label, Icon) => <button type="button" className={LINE_BUTTON}>{Icon ? <Icon size={14} aria-hidden="true" /> : null} {label}</button>;
  const seg = (active) => `inline-flex h-8 items-center rounded-lg px-3 text-xs font-bold transition ${active ? 'bg-white text-zinc-900 ring-1 ring-zinc-900/10 dark:bg-zinc-700 dark:text-white dark:ring-white/10' : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-800'}`;
  const file = doc ? doc.path.split('/').pop() : null;
  return (
    <div className="space-y-3" data-linkedin-file="">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="inline-flex items-center gap-1.5 text-sm font-bold">{t('net.li.title')} <BetaChip /></p>
        {!on ? null : !hasFile && !doc ? (
          <div className="flex flex-wrap gap-2">
            {refused ? null : picker(quiet(t('net.pdf.choose'), FileText))}
            <button type="button" onClick={onPictureForAll} className={LINE_BUTTON}><ImageIcon size={14} aria-hidden="true" /> {t('net.li.pictureForAll')}</button>
          </div>
        ) : (
          <div role="group" aria-label={t('net.li.which')} className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800/60">
            <button type="button" aria-pressed={!doc} onClick={() => { setRefused(null); if (doc) onDoc(null); }} className={seg(!doc)}>{t('net.li.same')}</button>
            {picker(<button type="button" aria-pressed={Boolean(doc)} className={seg(Boolean(doc))}>{t('net.li.pdf')}</button>)}
          </div>
        )}
      </div>
      {refused ? (
        <div className={`${LINE_ROSE} relative !pr-10`} role="alert">
          <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_12rem]">{refused}</span>
          {picker(quiet(t('net.pdf.another')))}
          <Tip label={t('net.close')}><button type="button" aria-label={t('net.close')} onClick={() => setRefused(null)} className={`${BTN_ICON} !absolute right-1 top-1`}><X size={14} aria-hidden="true" /></button></Tip>
        </div>
      ) : null}
      {doc ? (
        <>
          <div className={wide || !doc.url ? '' : 'grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3'}>
            {wide || !doc.url ? null : <PdfPages url={doc.url} pages={doc.pages} small />}
            <div className="min-w-0 space-y-2.5">
              <div className="space-y-1.5">
                <label className={EYEBROW} htmlFor="composer-pdf-name">{t('net.pdf.name')}</label>
                <input id="composer-pdf-name" ref={nameRef} value={doc.title} maxLength={NAME_MAX} aria-invalid={doc.title.trim() ? undefined : true} aria-describedby={doc.title.trim() ? undefined : 'composer-pdf-name-missing'} onChange={(e) => onDoc({ ...doc, title: e.target.value }, { quiet: true })} className={`${FIELD} h-10 w-full`} />
                {doc.title.trim() ? null : <p id="composer-pdf-name-missing" className="text-xs font-semibold text-rose-700 dark:text-rose-200">{t('net.pdf.needsName')}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-[1_1_9rem] text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{[file, pdfSize(doc, t)].filter(Boolean).join(', ')}</p>
                {on ? picker(quiet(t('net.pdf.other'))) : null}
                <button type="button" onClick={() => onDoc(null)} className={LINE_BUTTON}>{t('net.pdf.remove')}</button>
              </div>
            </div>
          </div>
          {doc.gone ? <p className="text-xs font-semibold text-rose-700 dark:text-rose-200">{t('blockers.validate.liDocMissing', { file })}</p> : null}
          {doc.pages === 1 ? <p className="flex items-start gap-1.5 text-xs text-zinc-600 dark:text-zinc-400"><Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" /> {t('net.pdf.single')}</p> : null}
        </>
      ) : null}
    </div>
  );
}
