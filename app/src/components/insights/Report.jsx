// The report for a client, on the paper itself (docs/ux/s3-reports-frame.md, beta). The pages are the
// engine's own page (lib/report-page.mjs) in a frame, the same one the PDF is made from: leaving a part
// out and writing his words happen there, everything around it is only for the owner.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, CalendarDays, ChevronRight, Download, Image, Loader2, Plus, RefreshCw, Settings, TriangleAlert } from 'lucide-react';
import { reportPageUrl, useActiveClient, useNumbers, useReport } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { useLocale } from '../../lib/i18n.js';
import { makeReport, revealReport, stopReport, useSaveSetting, useSay, useStore, writeSetting } from '../../lib/ownerData.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { showToast } from '../AppToast.jsx';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { EYEBROW, Skeleton } from '../ui.jsx';
import { Button } from '../ui/Button.jsx';
import { NOTICE, SelectRow } from '../ui/SettingRow.jsx';
import { SettingGroup, SettingsPanel } from '../ui/SettingsPanel.jsx';
import { CHIP } from '../ui/recipes.js';
import { Stopped, stopped } from './Notes.jsx';
import { ICON, Period } from './PageHead.jsx';
import { ACT, Card, LINK, MUTED } from './parts.jsx';
import { addDays, useWords } from './words.js';
import { dropUnsent, keepUnsent, unsentWords } from '../../lib/unsentWords.js';

// The sheet is 794 wide, the box 212 with 16 beside it. Less room: the months stand in the period field.
const BESIDE = 794 + 212 + 16;
const KEYS = ['30', '90', 'this_year'];
const CHOICES = { language: ['app', 'en', 'de'], best: [3, 5, 10], colour: ['client', 'black'], logo: ['every', 'first'] };
const isDark = () => document.documentElement.classList.contains('dark');

function useWidth() {
  const ref = useRef(null); const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const measure = () => setWidth(el.clientWidth); measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const o = new ResizeObserver(measure); o.observe(el); return () => o.disconnect();
  }, []);
  return [ref, width];
}
function useDark() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => { const o = new MutationObserver(() => setDark(isDark())); o.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] }); return () => o.disconnect(); }, []);
  return dark;
}

// The pages. A new state is drawn behind the old one and takes its place when it is finished, so the
// paper never blinks and the page does not jump.
let frameNo = 0;
function Paper({ query, of, onLeave, onWords, w }) {
  const src = JSON.stringify(query); const now = useRef(of); now.current = of;
  const [frames, setFrames] = useState([]); const [late, setLate] = useState(false); const [again, setAgain] = useState(0);
  const nodes = useRef(new Map()); const shows = useRef(new Map()); const act = useRef(null); act.current = { onLeave, onWords };
  useEffect(() => {
    frameNo += 1; const id = `r${frameNo}`; setLate(false);
    setFrames((l) => [...l.filter((f) => f.ready).slice(-1), { id, url: reportPageUrl({ ...JSON.parse(src), id }), height: 0, ready: false }]); shows.current.set(id, now.current);
    const t = setTimeout(() => setLate(id), 25_000); return () => clearTimeout(t);
  }, [src, again]);
  useEffect(() => {
    const hear = (e) => {
      const m = e.data; if (!m?.pendpostReport || nodes.current.get(m.pendpostReport)?.contentWindow !== e.source) return;
      const id = m.pendpostReport;
      if (m.kind === 'size') setFrames((l) => l.map((f) => (f.id === id ? { ...f, height: m.height } : f)));
      else if (m.kind === 'ready') setFrames((l) => { const at = l.findIndex((f) => f.id === id); return at < 0 ? l : l.slice(at).map((f) => (f.id === id ? { ...f, ready: true } : f)); });
      else if (m.kind === 'leave') act.current.onLeave(m.part);
      else if (m.kind === 'words') act.current.onWords(String(m.text), shows.current.get(id)); // the month on that sheet, also while the next one is drawn
    };
    window.addEventListener('message', hear); return () => window.removeEventListener('message', hear);
  }, []);
  // `old`: another month is being drawn, so this sheet is not the chosen one any more.
  const shown = frames.filter((f) => f.ready).at(-1); const old = shown && shows.current.get(shown.id)?.key !== of.key; const waiting = frames.at(-1) && !frames.at(-1).ready;
  if (late && waiting && late === frames.at(-1).id) return <p className={`${NOTICE} bg-amber-500/10 text-[13px] text-amber-800 dark:text-amber-200`}><TriangleAlert size={14} aria-hidden="true" /><span className="flex-1">{w.t('report.error.paper')}</span><button type="button" onClick={() => setAgain((n) => n + 1)} className={ACT}>{w.t('place.tryAgain')}</button></p>;
  return (
    <div className="relative -mx-3 max-md:mx-0" aria-busy={waiting || undefined}>
      {shown ? null : <Skeleton className="mx-3 h-[70vh]" />}
      {frames.map((f) => (
        <iframe
          key={f.id} ref={(el) => { if (el) nodes.current.set(f.id, el); else nodes.current.delete(f.id); }} src={f.url} title={w.t('report.paper')} sandbox="allow-scripts allow-same-origin"
          aria-hidden={f === shown ? undefined : true} tabIndex={f === shown ? undefined : -1} scrolling="no"
          className={`block w-full border-0 transition-opacity ${f === shown ? (old ? 'pointer-events-none opacity-30' : '') : 'pointer-events-none invisible absolute inset-x-0 top-0'}`} style={{ height: f.height || 600, colorScheme: 'light' }}
        />
      ))}
    </div>
  );
}

// Every quarter since the first post with its months, newest first, one press each.
function TimeBox({ report, onPick, w }) {
  const item = 'flex min-h-8 w-full items-center gap-2 rounded-xl px-2.5 py-1 text-start text-[13px] transition hover:bg-zinc-500/10 aria-pressed:bg-brand/10 aria-pressed:ring-[1.5px] aria-pressed:ring-inset aria-pressed:ring-brand dark:aria-pressed:bg-brand-light/10 dark:aria-pressed:ring-brand-light';
  const now = report.today.slice(0, 7); const first = report.periods[0]?.key;
  const one = (key, name, runs, cls) => <button key={key} type="button" aria-pressed={report.key === key} onClick={() => onPick(key)} className={`${item} ${cls}`}><span className="flex-1">{name}</span>{runs ? <span className={MUTED}>{w.t('report.untilToday')}</span> : null}</button>;
  return (
    <nav aria-label={w.t('report.times')} className="glass-panel sticky top-0 max-h-[calc(100vh-2rem)] overflow-y-auto overscroll-contain rounded-2xl px-2.5 py-3 scrollbar-soft">
      {report.periods.map((q, i) => (
        <div key={q.key} className={i ? 'mt-1.5' : ''}>
          {q.key.slice(0, 4) !== report.periods[i - 1]?.key.slice(0, 4) ? <p className={`${EYEBROW} px-2.5 pb-1 pt-1`}>{q.key.slice(0, 4)}</p> : null}
          {one(q.key, w.quarter(q.key.slice(-1)), q.key === first, 'font-bold')}
          {q.months.map((m) => one(m, w.monthName(m), m === now, 'pl-[1.375rem] font-medium'))}
        </div>
      ))}
    </nav>
  );
}

// What only the owner reads, above the paper.
function OwnerLines({ report, w, onNavigate, onPick, onShow }) {
  const say = useSay(); const { t } = w;
  const quiet = stopped({ networks: report.stopped.map((s) => ({ platform: s.platform, stale: [{ since: s.since, reason: s.reason }] })) }, null);
  const line = (Icon, text, button, run) => <div className={`${NOTICE} bg-zinc-500/10 text-[13px]`}><Icon size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1 basis-52">{text}</span>{run ? <button type="button" onClick={run} className={`${ACT} !bg-white ring-1 ring-zinc-900/10 hover:!bg-zinc-100 dark:!bg-zinc-800 dark:ring-white/10 dark:hover:!bg-zinc-700`}>{button}</button> : null}</div>;
  const kind = (k) => (k.includes('Q') ? 'quarter' : 'month'); const short = (k) => (k.includes('Q') ? w.quarter(k.slice(-1)) : w.monthName(k));
  const next = report.next && report.periods.some((q) => q.key === report.next || q.months.includes(report.next)) ? report.next : null;
  const who = (by) => { const n = String(by).replace(/^agent[:-]?/i, '') || 'Agent'; return n[0].toUpperCase() + n.slice(1); };
  const lines = [
    quiet.length ? <Stopped key="stopped" list={quiet} projects={[]} w={w} onNavigate={onNavigate} /> : null,
    report.running ? <div key="run">{line(CalendarDays, report.name ? t(`report.running.${kind(report.name)}`, { name: short(report.name) }) : t('report.running.year'), next ? t(`report.take.${kind(next)}`, { name: short(next) }) : null, next ? () => onPick(next) : null)}</div> : null,
    report.project.logo ? null : <div key="logo">{line(Image, t('report.noLogo', { name: report.project.name }), t('report.addLogo'), onNavigate ? () => onNavigate('clients') : null)}</div>,
    report.made ? <div key="made">{line(Bot, t('report.made', { who: who(report.made.by), when: say.when(report.made.at) }), t('report.made.show'), onShow)}</div> : null,
  ].filter(Boolean);
  return lines.length ? <div className="space-y-2">{lines}</div> : null;
}

function ReportGear({ report, onSet, onDefault, w }) {
  const [open, setOpen] = useState(false); const { t } = w; const label = t('report.set');
  const name = (k, v) => (k === 'best' ? String(v) : t(`report.set.${k}.${v}`));
  return (
    <SettingsPanel open={open} onOpenChange={setOpen} title={label} scope={report ? t('report.set.scope', { name: report.project.name }) : null} tip={label} trigger={<button type="button" aria-label={label} disabled={!report} className={ICON}><Settings size={15} aria-hidden="true" /></button>}>
      {report ? (
        <SettingGroup title={t('report.set.how')} action={onDefault ? <button type="button" onClick={onDefault} className={`${LINK} text-xs max-md:min-h-11`}>{t('report.default')}</button> : null}>
          {Object.entries(CHOICES).map(([k, l]) => <SelectRow key={k} label={t(`report.set.${k}`)} value={String(report.settings[k])} options={l.map((v) => [String(v), name(k, v)])} onChange={(v) => onSet(k, k === 'best' ? Number(v) : v)} />)}
        </SettingGroup>
      ) : null}
    </SettingsPanel>
  );
}

// A report belongs to one client: over all projects he says whose.
export function WhoseReport({ clients, onPick, w }) {
  const { data } = useNumbers({ period: 'last_month' }, { all: true });
  const count = (id) => (data?.posts || []).filter((p) => p.project === id).length;
  const month = data?.from ? w.period(data.from.slice(0, 7)) : null;
  return (
    <Card label={w.t('report.whose')}>
      <h2 className="flex items-center gap-2 text-sm font-bold">{w.t('report.whose')}<span className={CHIP}>{w.t('radar.beta')}</span></h2>
      <ul className="mt-2">
        {clients.map((c) => <li key={c.id}><button type="button" onClick={() => onPick(c.id)} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2.5 py-2 text-start transition hover:bg-zinc-500/10"><span className="flex w-14 shrink-0"><ClientAvatar client={c} size={28} /></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{c.displayName}</span>{month ? <span className={`block ${MUTED}`}>{w.t('report.whose.in', { posts: w.count('posts', count(c.id)), period: month })}</span> : null}</span><ChevronRight size={15} aria-hidden="true" /></button></li>)}
      </ul>
    </Card>
  );
}

// `head(controls)` draws the first row of the page, shared with the numbers.
export function Report({ ask: chosen, onAsk, head, onNavigate }) {
  const ask = chosen || { period: 'last_month' };
  const { activeClientId } = useActiveClient(); const { data, error, isError, refetch, isFetching, isPlaceholderData } = useReport(ask);
  const report = data?.ok ? data : null;
  const w = useWords({ afterDays: report?.afterDays, today: report?.today }); const { t } = w;
  const locale = useLocale(); const dark = useDark(); const phone = useIsPhone(); const [ref, width] = useWidth(); const box = width >= BESIDE;
  const saveSetting = useSaveSetting(); const store = useStore(); const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  // His words go out while he writes and the paper is not drawn again for them: `typed` remembers what came
  // from here, so only words from elsewhere (another window, an agent) bring a new page.
  const [typed, setTyped] = useState({}); const pending = useRef(null); const timer = useRef(0);
  const sendWords = useCallback((now) => store(async () => { const r = await writeSetting({ report: { words: { [now.key]: now.text } } }, now.client); dropUnsent(now); return r; }, { after: () => Promise.all(['config', 'insights'].map((k) => queryClient.invalidateQueries({ queryKey: [k] }))) }), [store, queryClient]);
  const send = useRef(sendWords); send.current = sendWords;
  const flush = useCallback(async () => { clearTimeout(timer.current); const now = pending.current; pending.current = null; if (!now || await send.current(now)) return true; pending.current ||= now; return false; }, []);
  useEffect(() => () => { flush(); }, [flush, activeClientId, report?.key]);
  // Closed or put away: what is typed goes out at once, and what could not goes out now.
  useEffect(() => {
    for (const w0 of unsentWords()) send.current(w0);
    const away = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', away); return () => document.removeEventListener('visibilitychange', away);
  }, [flush]);
  const onWords = (text, { key, client, words }) => {
    if (pending.current && (pending.current.key !== key || pending.current.client !== client)) flush();
    pending.current = { key, text, client }; keepUnsent(pending.current);
    setTyped((o) => { const id = `${client}|${key}`; const was = o[id]; return { ...o, [id]: { from: was ? was.from : words, seen: [...(was?.seen || []), text.trim()].slice(-400), last: text } }; });
    clearTimeout(timer.current); timer.current = setTimeout(flush, 700);
  };
  const mine = report ? typed[`${report.project.id}|${report.key}`] : null;
  const stored = report?.parts.words || '';
  const drawnWords = mine && (stored === mine.from || mine.seen.includes(stored)) ? mine.from : stored;
  const state = useMemo(() => { if (!report) return ''; const text = JSON.stringify({ ...report, made: null, empty: null, parts: { ...report.parts, words: 'words' in report.parts ? drawnWords : null } }); let h = 0; for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0; return String(h >>> 0); }, [report, drawnWords]);
  const query = report ? { clientId: report.project.id, ...(report.name || report.period ? { period: report.name || report.period } : { from: report.from, to: report.to }), language: locale === 'de-CH' ? 'de' : 'en', dark: dark ? '1' : '0', v: state } : null;

  // A change of the report. Words still on their way go first, or the new page would show the old ones.
  const save = async (patch, options) => { const clientId = report.project.id; await flush(); return saveSetting({ report: patch }, { ...options, clientId }); };
  const part = (k) => t(`report.part.${k}`);
  const leave = (k) => save({ parts: { [k]: false } }, { done: t('report.left', { part: part(k) }), undo: { report: { parts: { [k]: true } } } });
  const bring = (k) => save({ parts: { [k]: true } }, { done: t('report.back', { part: part(k) }), undo: { report: { parts: { [k]: false } } } });
  const followers = () => saveSetting({ beta: { followers: true }, report: { parts: { followers: true } } }, { done: w.say('beta.followers.on'), undo: { beta: { followers: false }, report: { parts: { followers: report.settings.parts.followers } } }, clientId: report.project.id });
  const own = report ? { ...Object.fromEntries(Object.keys(CHOICES).map((k) => [k, report.settings[k]])), parts: report.settings.parts } : null;
  const changed = own && (Object.keys(CHOICES).some((k) => own[k] !== report.defaults[k]) || Object.keys(own.parts).some((k) => own.parts[k] !== report.defaults.parts[k]));
  const toDefault = changed ? () => save(report.defaults, { done: t('report.default.done'), undo: { report: own } }) : null;
  const set = (k, v) => save({ [k]: v }, {});
  const pick = (k) => onAsk({ period: k });

  const fail = (code, run, action = null) => { const text = ['full', 'denied', 'failed', 'busy', 'empty', 'gone'].includes(code) ? t(`report.${code}`) : null; if (!text) return false; showToast({ kind: 'error', text, action: action || (run ? { label: t('place.tryAgain'), onClick: run } : null), duration: 30_000 }); return true; };
  const show = (made) => store(() => revealReport(report.project.id, made), { refused: (e) => fail(e?.error) });
  const print = () => window.open(reportPageUrl({ ...query, v: String(Date.now()) }), '_blank', 'noopener');
  const pdf = async () => {
    if (busy || !await flush()) return;
    setBusy(true);
    const { clientId, period, from, to } = query;
    await store(() => makeReport({ clientId, ...(period ? { period } : { from, to }), actor: 'owner' }), {
      done: (res) => t('report.saved', { name: res.name }), action: { label: t('report.show'), onClick: () => show() },
      refused: (e) => {
        if (e?.error === 'stopped') { showToast({ text: t('report.stopped') }); return true; }
        if (e?.error === 'no_browser') { showToast({ kind: 'error', text: t('report.noChrome'), action: { label: t('report.print'), onClick: print }, duration: 60_000 }); return true; }
        return fail(e?.error, pdf);
      },
    });
    setBusy(false);
  };
  const nothing = Boolean(report?.empty) && !(mine && report.settings.parts.words && mine.last.trim());
  const button = busy
    ? <Button size="sm" className="h-8 max-md:h-11 max-md:w-full" onClick={() => stopReport(report?.project.id).catch(() => {})}><Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />{t('report.saving')}</Button>
    : <Button variant="primary" size="sm" className="h-8 max-md:h-11 max-md:w-full" disabled={!report || nothing || isPlaceholderData} title={nothing ? t('report.empty') : undefined} onClick={pdf}><Download size={14} aria-hidden="true" />{t('report.save')}</Button>;
  const span = (k) => (k === 'this_year' ? { from: `${report.today.slice(0, 4)}-01-01`, to: report.today } : { from: addDays(report.today, 1 - Number(k)), to: report.today });
  const info = report ? { today: report.today, from: report.from, to: report.to, before: report.before, periods: KEYS.map((k) => ({ key: k, ...span(k) })) } : null;
  const called = report?.name && !isPlaceholderData ? w.period(report.name, phone) : null;
  const top = head({
    period: <Period numbers={info} ask={ask} onAsk={onAsk} w={w} keys={KEYS} times={report && !box ? report.periods : null} chosen={report?.key} name={called} />,
    gear: <ReportGear report={report} onSet={set} onDefault={toDefault} w={w} />, save: button,
  });
  const out = report ? Object.keys(report.settings.parts).filter((k) => !report.settings.parts[k] || (k === 'followers' && !report.followersOn)) : [];
  const chip = 'inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-zinc-200/60 px-3 text-[13px] font-semibold transition hover:bg-zinc-300/60 max-md:min-h-11 dark:bg-zinc-700/60 dark:hover:bg-zinc-600/60';
  const wrong = isError && !report ? humanizeAction(error, t, { fallbackKey: 'numbers.error.text' }) : null;

  return (
    <div ref={ref} className="flex flex-col gap-4 max-md:gap-3">
      {top}
      {wrong ? <Card label={t('report.error.title')}><div className="grid justify-items-center gap-1.5 px-4 py-20 text-center"><TriangleAlert size={26} className="text-brand dark:text-brand-light" aria-hidden="true" /><p className="text-sm font-bold">{t('report.error.title')}</p><p className={`${MUTED} max-w-[52ch] text-[13px]`}>{wrong.text}</p><Button variant="primary" size="sm" className="mt-2" disabled={isFetching} onClick={() => refetch()}><RefreshCw size={13} aria-hidden="true" />{t('place.tryAgain')}</Button></div></Card> : null}
      {!report ? (wrong ? null : <Skeleton className="mx-auto h-[70vh] w-full max-w-[794px]" />) : (
        <div className={box ? 'grid grid-cols-[212px_minmax(0,1fr)] items-start gap-4' : ''}>
          {box ? <TimeBox report={report} onPick={pick} w={w} /> : null}
          <div className="mx-auto flex w-full max-w-[794px] flex-col gap-3">
            <div className="flex min-h-5 items-center gap-2"><b className="min-w-0 truncate text-sm">{report.project.name}</b><span className={CHIP}>{t('radar.beta')}</span>{toDefault ? <button type="button" onClick={toDefault} className={`${LINK} ml-auto text-xs max-md:min-h-11`}>{t('report.default')}</button> : null}</div>
            <OwnerLines report={report} w={w} onNavigate={onNavigate} onPick={pick} onShow={() => show(report.key)} />
            <Paper key={report.project.id} query={query} of={{ key: report.key, client: report.project.id, words: stored }} onLeave={leave} onWords={onWords} w={w} />
            <Card label={t('report.out')}>
              <h2 className="text-sm font-bold">{t('report.out')}</h2>
              {out.length ? <div className="mt-2 flex flex-wrap gap-2">{out.map((k) => { const off = k === 'followers' && !report.followersOn; return <button key={k} type="button" onClick={() => (off ? followers() : bring(k))} className={chip}><Plus size={13} aria-hidden="true" />{part(k)}{off ? <span className={MUTED}>{t('report.out.off')}</span> : null}</button>; })}</div> : <p className={`mt-1 ${MUTED}`}>{t('report.out.none')}</p>}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
