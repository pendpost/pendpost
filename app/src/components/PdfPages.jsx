// The pages of a PDF, one at a time, as LinkedIn shows them. The frame keeps the shape of the first
// page, so nothing jumps while he turns them.
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { openPdf } from '../lib/pdf.js';
import { BTN_ICON, TAP_TARGET } from './ui/recipes.js';
import { Tip } from './ui/Tooltip.jsx';

export default function PdfPages({ url, title = '', pages: known = null, children = null, className = '', small = false }) {
  const t = useT();
  const canvas = useRef(null);
  const frame = useRef(null);
  const [doc, setDoc] = useState(null);
  const [at, setAt] = useState(1);
  const [shape, setShape] = useState(null);
  const [state, setState] = useState('loading'); // loading | ok | failed
  useEffect(() => {
    let gone = false;
    let mine = null;
    setDoc(null); setAt(1); setShape(null); setState('loading');
    openPdf(url).then((d) => { if (gone) { d.close(); return; } mine = d; setDoc(d); }, () => { if (!gone) setState('failed'); });
    return () => { gone = true; mine?.close(); };
  }, [url]);
  useEffect(() => {
    if (!doc) return undefined;
    let gone = false;
    doc.draw(canvas.current, at, frame.current?.clientWidth || 320).then(() => {
      if (gone) return;
      setShape((s) => s || canvas.current.width / canvas.current.height);
      setState('ok');
    }, (err) => { if (!gone && err?.name !== 'RenderingCancelledException') setState('failed'); });
    return () => { gone = true; };
  }, [doc, at]);
  const total = doc?.pages || known || 0;
  return (
    <div className={`overflow-hidden rounded-xl bg-zinc-100 ring-1 ring-zinc-900/10 dark:bg-white/5 dark:ring-white/10 ${className}`} data-pdf-pages="">
      <div ref={frame} className="relative grid w-full place-items-center bg-white" style={{ aspectRatio: String(Math.min(2.4, Math.max(0.5, shape || 0.8))) }}>
        <canvas ref={canvas} role="img" aria-label={t('net.pdf.page', { n: at, total })} className={`max-h-full max-w-full ${state === 'ok' ? '' : 'invisible'}`} style={{ gridArea: '1 / 1' }} />
        {state === 'ok' ? null : (
          <div role="status" className="flex flex-col items-center gap-2 px-4 text-center text-xs text-zinc-600" style={{ gridArea: '1 / 1' }}>
            <FileText size={22} aria-hidden="true" />
            {t(state === 'failed' ? 'net.pdf.noPages' : 'net.pdf.loading')}
          </div>
        )}
      </div>
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-2 ${small ? 'justify-center px-1' : 'px-2.5'}`}>
        {title ? <p className="min-w-0 flex-[1_1_7rem] truncate text-xs font-bold text-zinc-800 dark:text-zinc-100">{title}</p> : null}
        {total > 1 && state !== 'failed' ? (
          <div className={`${small ? '' : 'ml-auto'} flex items-center gap-1.5`}>
            <Tip label={t('net.pdf.back')}><button type="button" aria-label={t('net.pdf.back')} disabled={at <= 1} onClick={() => setAt(at - 1)} className={`${BTN_ICON} ${TAP_TARGET}`}><ChevronLeft size={15} aria-hidden="true" /></button></Tip>
            <span className="whitespace-nowrap text-xs tabular-nums text-zinc-600 dark:text-zinc-300" aria-live="polite">{small ? <><span aria-hidden="true">{at}/{total}</span><span className="sr-only">{t('net.pdf.page', { n: at, total })}</span></> : t('net.pdf.page', { n: at, total })}</span>
            <Tip label={t('net.pdf.next')}><button type="button" aria-label={t('net.pdf.next')} disabled={at >= total} onClick={() => setAt(at + 1)} className={`${BTN_ICON} ${TAP_TARGET}`}><ChevronRight size={15} aria-hidden="true" /></button></Tip>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}
