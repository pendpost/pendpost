// The post's text: one box, and above it a row that says whose text stands in it (owner's pick of
// 29.12.2026, docs/ux/writing-frame.md O). "All" is the shared text. A platform shows the same text
// until somebody types there; from then on it has its own.
import { useEffect, useRef, useState } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { useWritingPrefs } from '../lib/writingPrefs.js';
import { PLATFORM_META, EYEBROW } from './ui.jsx';
import { LINE_ROSE, LINE_BUTTON } from './ClashLine.jsx';

const label = (p) => PLATFORM_META[p]?.label || p;
// One card: the row, the text, what stands under it (owner's pick of 29.12.2026, s3-networks-frame.md).
const CARD = 'overflow-hidden rounded-2xl bg-white ring-1 ring-zinc-900/10 dark:bg-white/5 dark:ring-white/10';
const CHIP = 'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold transition';

// platforms: the ticked ones that send this text, in picker order. own: { platform: own text } for
// those that can have one. count(p): { len, max } of what goes out there now, or null (no limit).
// tab / onTab: 'all' or a platform. growRows sizes the box. saved({ picked, whole, put, mark,
// focus }): the saved texts, at the cursor. children: the check below the text. page(tab): what is
// only for that platform ('all': for every one), under its text; with one platform both stand there.
// badge(p): a short sign on its button, such as "PDF".
export default function PostText({ platforms, own, shared, onShared, onOwn, onReset, count, tab: wanted, onTab, growRows, counter: Counter, saved, children, page = null, badge = null }) {
  const t = useT();
  const can = platforms.filter((p) => p in own);
  const has = (p) => Boolean(String(own[p] || '').trim());
  const one = platforms.length === 1 ? platforms[0] : null;
  // One platform: one text, no word about own texts. It edits the text that goes out there.
  const tab = one ? (has(one) ? one : 'all') : can.includes(wanted) ? wanted : 'all';
  const startEmpty = useWritingPrefs().ownStart === 'empty';
  // An own text he just emptied stays empty on screen until he looks elsewhere.
  const [emptied, setEmptied] = useState(null);
  useEffect(() => { setEmptied(null); }, [tab]);
  const value = tab === 'all' ? shared : has(tab) || emptied === tab ? own[tab] || '' : startEmpty ? '' : shared;
  const box = useRef(null);
  const [cursor, setCursor] = useState(null); // { tab, s, e }: where he was last in the box
  const pending = useRef(null);
  const latest = useRef({});
  latest.current = { shared, own };
  const write = (v) => {
    if (tab === 'all') { onShared(v); return; }
    setEmptied(v.trim() ? null : tab);
    onOwn(tab, v);
  };
  const at = cursor?.tab === tab ? { s: Math.min(cursor.s, value.length), e: Math.min(cursor.e, value.length) } : { s: value.length, e: value.length };
  const keepCursor = (e) => setCursor({ tab, s: e.target.selectionStart, e: e.target.selectionEnd });
  // Puts a text in at the cursor, over what is marked; returns the way back.
  const put = (text) => {
    const was = value;
    const had = tab === 'all' || has(tab);
    const before = value.slice(0, at.s);
    const gap = before && !/\s$/.test(before) ? (text.startsWith('#') ? '\n\n' : ' ') : '';
    const end = (before + gap + text).length;
    pending.current = { s: end, e: end };
    write(before + gap + text + value.slice(at.e));
    // Takes out what came in and leaves what he typed after it. False when it no longer stands there.
    return () => {
      const now = tab === 'all' ? latest.current.shared : latest.current.own[tab] || '';
      if (!now.startsWith(before + gap + text)) return false;
      const back = before + was.slice(at.s, at.e) + now.slice(end);
      if (tab === 'all') onShared(back); else onOwn(tab, !had && back === was ? '' : back);
      return true;
    };
  };
  const focus = () => {
    const el = box.current;
    if (!el) return;
    el.focus();
    const p = pending.current;
    pending.current = null;
    if (p) { el.setSelectionRange(p.s, p.e); setCursor({ tab, ...p }); }
  };
  const over = (p) => { const c = count(p); return c ? Math.max(0, c.len - c.max) : 0; };
  const following = platforms.filter((p) => !has(p));
  const names = (l) => l.map(label).join(', ');
  const owners = can.filter(has);
  // The limit shown for "All" is the strictest one of the platforms that send it.
  const strictest = following.map((p) => ({ p, c: count(p) })).filter((x) => x.c).sort((a, b) => (a.c.max - a.c.len) - (b.c.max - b.c.len))[0]?.p;
  const counted = tab === 'all' ? strictest : tab;
  const size = counted ? count(counted) : null;
  const tooLong = tab === 'all' ? following.filter(over).sort((a, b) => over(b) - over(a)) : [];
  const note = one ? null
    : tab !== 'all' ? t(has(tab) ? 'composer.text.onlyFor' : 'composer.text.sameAsAll', { platform: label(tab) })
      : !following.length && owners.length ? t('composer.text.allOwn')
        : owners.length ? t(owners.length > 1 ? 'composer.text.keepMany' : 'composer.text.keepOne', { platforms: names(owners) }) : null;
  const chip = (key, text, spoken, extra) => (
    <button
      key={key}
      type="button"
      aria-pressed={tab === key}
      aria-label={spoken}
      onClick={() => onTab(key)}
      className={`${CHIP} ${tab === key ? 'bg-brand/10 text-brand dark:bg-brand/25 dark:text-brand-light' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}
    >
      {text}{extra}
    </button>
  );
  const sections = page ? (one ? [...page('all'), ...page(one)] : page(tab)).filter(Boolean) : [];
  return (
    <div className="space-y-1.5" data-post-text="">
      <label className={EYEBROW} htmlFor="composer-caption">{t('composer.field.caption')}{tab === 'all' ? '' : ` (${label(tab)})`}</label>
      <div className={CARD}>
        {!one && can.length ? (
          <div role="group" aria-label={t('composer.text.row')} className="flex flex-wrap gap-1 border-b border-zinc-900/10 p-1.5 dark:border-white/10">
            {chip('all', t('composer.text.all'), t('composer.text.forAll'))}
            {can.map((p) => {
              const { Icon } = PLATFORM_META[p] || {};
              const o = over(p);
              const sign = [has(p) ? t('composer.text.own') : null, badge?.(p)].filter(Boolean).join(', ');
              return chip(p, <>{Icon ? <Icon size={14} aria-hidden="true" /> : null}<span className={tab === p ? '' : 'max-sm:sr-only'}>{label(p)}</span></>,
                `${t('composer.text.for', { platform: label(p) })}${has(p) ? `, ${t('composer.text.ownLong')}` : ''}${badge?.(p) ? `, ${badge(p)}` : ''}${o ? `, ${t('composer.text.tooLong')}` : ''}`,
                o ? <span className="rounded bg-rose-500/15 px-1 tabular-nums text-rose-700 dark:text-rose-200">-{o}</span>
                  : sign ? <span className="rounded bg-zinc-900/10 px-1 dark:bg-white/15">{sign}</span> : null);
            })}
          </div>
        ) : null}
        <textarea
          id="composer-caption"
          value={value}
          ref={box}
          onChange={(e) => { write(e.target.value); keepCursor(e); }}
          onSelect={keepCursor}
          onBlur={keepCursor}
          rows={growRows(value, 4, 14)}
          placeholder={tab === 'all' ? undefined : t('composer.text.emptyOwn')}
          aria-describedby={size ? 'composer-text-counter' : undefined}
          className="block w-full resize-y bg-transparent px-3.5 py-3 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-500 dark:text-zinc-100 dark:placeholder:text-zinc-400"
        />
        {saved || size || note || (tab !== 'all' && has(tab)) ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 pb-3 pt-1.5">
            {saved ? saved({ picked: value.slice(at.s, at.e).trim(), whole: value, put, mark: (s, e) => { pending.current = { s, e }; }, focus }) : null}
            {note ? <p className="min-w-0 text-xs text-zinc-600 dark:text-zinc-400" data-text-note="">{note}</p> : null}
            {tab !== 'all' && has(tab) && !one ? (
              <button type="button" onClick={() => onReset(tab)} className={LINE_BUTTON}><RotateCcw size={13} aria-hidden="true" /> {t('composer.text.back')}</button>
            ) : null}
            {size && (value || size.len > size.max) ? (
              <span className="ml-auto inline-flex items-center gap-1.5">
                {one ? null : <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{label(counted)}</span>}
                <Counter id="composer-text-counter" len={size.len} max={size.max} over={size.len > size.max} />
              </span>
            ) : null}
          </div>
        ) : null}
        {tooLong.length && !one ? (
          <div className={`${LINE_ROSE} mx-3.5 mb-3`} data-too-long="">
            <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-[1_1_11rem]">{t('composer.text.over', { list: tooLong.map((p) => t('composer.text.overOne', { platform: label(p), count: over(p) })).join(', ') })}</span>
            {tooLong.filter((p) => can.includes(p)).map((p) => (
              <button key={p} type="button" onClick={() => { onOwn(p, shared); onTab(p); }} className={LINE_BUTTON}>{t('composer.text.shortenOnly', { platform: label(p) })}</button>
            ))}
          </div>
        ) : null}
        {sections.length ? (
          <div className="divide-y divide-zinc-900/10 border-t border-zinc-900/10 px-3.5 dark:divide-white/10 dark:border-white/10" data-post-page={one ? 'all' : tab}>
            {sections.map((x) => <div key={x.key} className="space-y-3 py-3.5">{x}</div>)}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
