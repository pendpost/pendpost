// What the three views for many posts share (posts from a table, an agent's drafts, one change in
// many posts): the head that stays on top, a small picture, the pills, the lines, and a text field
// that keeps what is being typed while the engine looks at it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Globe, Image as ImageIcon, ImageOff, RefreshCw, TriangleAlert } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { useStuck } from '../../lib/useStuck.js';
import { CoverThumb, PLATFORM_META } from '../ui.jsx';
import { LINE_AMBER, LINE_BUTTON_ROW, LINE_ROSE } from '../ClashLine.jsx';
import { CHIP, TAP_TARGET_Y } from '../ui/recipes.js';
import { DISABLED_PRIMARY, FIELD_MULTILINE } from '../ui/tokens.js';

export const PRIMARY = `${TAP_TARGET_Y} inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-brand px-3.5 text-[13px] max-md:px-2.5 font-bold text-white transition hover:brightness-95 dark:bg-brand-light dark:text-zinc-900 ${DISABLED_PRIMARY}`;
export const SOFT = `${TAP_TARGET_Y} inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-zinc-500/10 px-3.5 text-[13px] max-md:px-3 font-bold transition hover:bg-zinc-500/20 disabled:opacity-50`;
export const LINE_PRIMARY = `${TAP_TARGET_Y} inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-brand px-3 text-xs font-bold text-white transition hover:brightness-95 dark:bg-brand-light dark:text-zinc-900 max-sm:h-11 max-sm:flex-auto ${DISABLED_PRIMARY}`;
export const TEXT_LINK = 'text-xs font-bold text-brand underline-offset-2 hover:underline focus-visible:underline dark:text-brand-light';
export const PANEL = 'glass-panel rounded-2xl';
export const LABEL = 'text-[11px] font-bold tracking-tight text-zinc-600 dark:text-zinc-400';
export const MARK = 'inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] font-bold leading-tight text-zinc-600 ring-1 ring-zinc-500/20 dark:text-zinc-300';

export const nameOf = (p) => PLATFORM_META[p]?.label || p;
export const linkRe = /(https?:\/\/[^\s<>"]+)/g;
// A link may break anywhere and steps back, the words around it carry the row.
export const Linked = ({ text }) => String(text || '').split(linkRe).map((x, i) => (i % 2 ? <span key={i} className="text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{x}</span> : x));

export function Mark({ children }) { return <span className={MARK}>{children}</span>; }

export function ProblemLine({ tone = 'warn', text, children, className = '' }) {
  return (
    <div data-problem={tone} className={`${tone === 'error' ? LINE_ROSE : LINE_AMBER} ${className}`}>
      <span className="flex min-w-0 flex-[1_1_12rem] items-start gap-2">
        <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{text}</span>
      </span>
      {children}
    </div>
  );
}

// The engine did not answer: nothing is lost, one press asks again.
export function OfflineLine({ text = null, busy = false, onRetry }) {
  const t = useT();
  return (
    <div role="alert">
      <ProblemLine tone="error" text={text || t('bulk.offline')}>
        <button type="button" onClick={onRetry} disabled={busy} className={LINE_BUTTON_ROW}><RefreshCw size={13} aria-hidden="true" /> {t('bulk.retry')}</button>
      </ProblemLine>
    </div>
  );
}

// The head of a view: sticky on top of <main>, opaque only while rows run under it. Its height is
// what the post beside the list keeps clear of (--bulk-head).
export function BulkHead({ title, file = null, children, below = null, sticky = true }) {
  const t = useT();
  const ref = useRef(null);
  const stuck = useStuck(ref, { enabled: sticky });
  useLayoutEffect(() => {
    const el = ref.current;
    const root = el?.parentElement;
    if (!root) return undefined;
    const set = () => root.style.setProperty('--bulk-head', `${el.offsetHeight}px`);
    set();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  return (
    <header ref={ref} data-bulk-head="" data-stuck={stuck ? '' : undefined} className={`${PANEL} z-30 grid shrink-0 gap-2.5 px-4 py-3 md:sticky md:top-0 data-[stuck]:bg-[#fdfefe] dark:data-[stuck]:bg-[#121215]`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h1 className="font-display text-base font-bold">{title}</h1>
        <span className={CHIP}>{t('radar.beta')}</span>
        {file ? <span className="min-w-0 max-w-56 truncate text-[13px] text-zinc-500 dark:text-zinc-400">{file}</span> : null}
        {children}
      </div>
      {below}
    </header>
  );
}

export function Pills({ label, options, value, onPick }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap gap-1">
      {options.map(([key, text, n]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          data-pill={key}
          onClick={() => onPick(key)}
          className={`${TAP_TARGET_Y} inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-bold transition ${value === key ? 'bg-brand text-white dark:bg-brand-light dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60'}`}
        >
          {text}{n == null ? null : <span className={`tabular-nums ${value === key ? '' : 'text-zinc-500 dark:text-zinc-400'}`}>{n}</span>}
        </button>
      ))}
    </div>
  );
}

// The picture of a row: from the library, still on the web (never loaded before it is taken over),
// or missing. `asset` is the library's own entry.
export function RowPicture({ picture, asset = null, big = false }) {
  const t = useT();
  const box = big ? 'aspect-[4/5] w-full rounded-xl' : 'h-[50px] w-10 shrink-0 rounded-[7px]';
  if (asset) return <CoverThumb media={asset} className={`block ${box}`} />;
  if (!picture && !big) return null;
  const Icon = !picture ? ImageIcon : picture.url && !picture.missing ? Globe : ImageOff;
  return (
    <span data-no-picture="" className={`grid place-content-center place-items-center gap-1.5 bg-zinc-100 text-center text-zinc-600 ring-1 ring-inset ring-zinc-900/10 dark:bg-zinc-800 dark:text-zinc-400 dark:ring-white/10 ${box}`}>
      <Icon size={big ? 22 : 15} aria-hidden="true" />
      {big ? <span className="line-clamp-3 break-all px-2 text-xs">{picture ? String(picture.name).split('/').pop() : t('bulk.d.noPicture')}</span> : null}
    </span>
  );
}

// A text the owner types and the engine reads: it goes out after a pause and when the field is left,
// and the field shows what was typed until the answer to it is there. Then it shows the stored words.
export function DraftText({ value, onCommit, settled = true, delay = 600, single = false, className = '', ...props }) {
  const [draft, setDraft] = useState(null);
  const [inside, setInside] = useState(false);
  const box = useRef({ timer: 0, sent: null, draft: null });
  const latest = useRef({ value, onCommit });
  latest.current = { value, onCommit };
  const commit = () => {
    clearTimeout(box.current.timer);
    const text = box.current.draft;
    if (text === null || text === (box.current.sent ?? latest.current.value ?? '')) return;
    box.current.sent = text;
    latest.current.onCommit(text);
  };
  const flush = useRef(commit);
  flush.current = commit;
  useEffect(() => () => flush.current(), []);
  useEffect(() => {
    if (inside || !settled) return;
    box.current.draft = null;
    box.current.sent = null;
    setDraft(null);
  }, [inside, settled, value]);
  const Field = single ? 'input' : 'textarea';
  return (
    <Field
      {...props}
      {...(single ? { type: 'text' } : { rows: 2 })}
      value={draft ?? value ?? ''}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        box.current.draft = text;
        clearTimeout(box.current.timer);
        box.current.timer = setTimeout(() => flush.current(), delay);
      }}
      onFocus={() => setInside(true)}
      onBlur={() => { commit(); setInside(false); }}
      className={`${FIELD_MULTILINE} w-full leading-relaxed max-md:text-base ${single ? 'h-10' : 'min-h-11 max-h-72 resize-none [field-sizing:content]'} ${className}`}
    />
  );
}
