// The whole post beside its row, open for typing at once (docs/ux/s3-bulk-frame.md, "The post beside
// the list"): everything a post from a table or from an agent can hold, on one panel.
import { useState } from 'react';
import { CalendarClock, ChevronDown, ChevronUp } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import { OVERRIDE_FIELD, fmtInt, platformsForField } from '../../lib/format.js';
import { lengthOn } from '../../lib/bulkImport.js';
import { VideoPicker } from '../Composer.jsx';
import { PLATFORM_META } from '../ui.jsx';
import { DateTimePicker } from '../ui/DateTimePicker.jsx';
import { BTN_ICON, TAP_TARGET, TAP_TARGET_Y } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { FIELD } from '../ui/tokens.js';
import { DraftText, LABEL, Linked, PANEL, RowPicture, SOFT, TEXT_LINK, nameOf } from './parts.jsx';

export const canOwn = (network) => Boolean(OVERRIDE_FIELD[network]) || network === 'youtube';
const COMMENT = (networks, type) => platformsForField('firstComment', networks, type).length > 0;

function Glyph({ network, size = 13 }) {
  const meta = PLATFORM_META[network];
  return meta ? <meta.Icon size={size} className={`shrink-0 ${meta.color}`} aria-hidden="true" /> : null;
}

// How long the text is where that matters: over the limit, or on a network with a short one.
function Count({ network, text, xLimit }) {
  const t = useT();
  const c = lengthOn(network, text, xLimit);
  if (!c || (!c.over && c.max > 500)) return null;
  return (
    <span data-count={network} className={`inline-flex items-center gap-1 text-xs tabular-nums ${c.over ? 'font-bold text-rose-700 dark:text-rose-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
      <Glyph network={network} size={12} />
      <span aria-hidden="true">{fmtInt(c.len)} / {fmtInt(c.max)}</span>
      <span className="sr-only">{t('bulk.d.count', { network: nameOf(network), len: fmtInt(c.len), max: fmtInt(c.max) })}</span>
    </span>
  );
}

function Head({ label, children = null, htmlFor = null }) {
  const Name = htmlFor ? 'label' : 'span';
  return (
    <div className="flex min-h-5 flex-wrap items-center gap-x-2.5 gap-y-1">
      <Name className={LABEL} {...(htmlFor ? { htmlFor } : {})}>{label}</Name>
      {children}
    </div>
  );
}

// item: { key, networks, type, at, atText, zone, text, own, firstComment, pictures }.
// onFix(patch) with { networks | at | text | own | picture | firstComment }.
export default function PostFields({ item, title, mark = null, action = null, problem = null, networks, assets, dir, library, slots, xLimit, settled = true, readOnly = false, dim = false, onSlot = null, prev = null, next = null, onFix, phone = false }) {
  const t = useT();
  const [opened, setOpened] = useState([]);
  const own = Object.keys(item.own);
  const showOwn = [...new Set([...own, ...(readOnly ? [] : opened.filter((n) => item.networks.includes(n)))])];
  const shared = item.networks.filter((n) => !showOwn.includes(n));
  const chips = readOnly ? item.networks : [...new Set([...networks, ...item.networks])];
  const pic = item.pictures[0] || null;
  const asset = pic?.file ? library.get(pic.file) : null;
  const id = (k) => `post-${item.key}-${k}`;
  const text = (key, label, value, onCommit) => (readOnly
    ? <p className="whitespace-pre-line break-words rounded-xl bg-zinc-100 px-3 py-2.5 text-sm leading-relaxed dark:bg-zinc-800"><Linked text={value} /></p>
    : <DraftText key={key} id={id(key)} aria-label={label} value={value} settled={settled} onCommit={onCommit} />);
  const toggle = (n) => onFix({ networks: item.networks.includes(n) ? item.networks.filter((x) => x !== n) : chips.filter((x) => x === n || item.networks.includes(x)) });
  const when = (
    <>
      <Head label={t('bulk.d.when')} />
      <div className="flex items-center gap-2">
        {readOnly ? <span className="text-sm tabular-nums">{item.atText}</span> : (
          <div className="min-w-0 flex-1">
            <DateTimePicker value={item.at || undefined} placeholder={item.atText || t('bulk.d.choose')} disablePast zone={item.zone} slots={slots} onChange={(at) => onFix({ at })} triggerClassName={`${FIELD.replace('h-11', 'h-10')} max-xl:px-2.5 max-xl:[&>svg:first-child]:hidden`} />
          </div>
        )}
        {readOnly || !onSlot ? null : <Tip label={t('bulk.fix.slot')}><button type="button" aria-label={t('bulk.fix.slot')} onClick={onSlot} className={`${SOFT} h-10 w-10 !px-0`}><CalendarClock size={16} aria-hidden="true" /></button></Tip>}
      </div>
    </>
  );
  return (
    <section
      aria-label={t('bulk.d.label')}
      data-post-fields={item.key}
      className={phone
        ? 'mb-3 mt-1 grid gap-2.5 rounded-2xl bg-zinc-100/80 p-3 dark:bg-zinc-800/50'
        : `${PANEL} grid max-h-[calc(100dvh-var(--bulk-head,4rem)-3rem)] gap-2.5 overflow-y-auto p-4 scrollbar-soft md:sticky md:top-[calc(var(--bulk-head,4rem)+0.75rem)]`}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold">{title}</h2>
        {mark}
        <span className="flex-1" />
        {action}
        {phone ? null : [[prev, 'bulk.d.prev', ChevronUp], [next, 'bulk.d.next', ChevronDown]].map(([go, key, Icon]) => (
          <Tip key={key} label={t(key)}>
            <button type="button" aria-label={t(key)} disabled={!go} onClick={go || undefined} className={`${BTN_ICON} ${TAP_TARGET}`}><Icon size={16} aria-hidden="true" /></button>
          </Tip>
        ))}
      </div>
      {problem}
      <div className={`grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 md:grid-cols-[7.5rem_minmax(0,1fr)] xl:grid-cols-[10.75rem_minmax(0,1fr)] xl:gap-4 ${dim ? '[&_img]:opacity-60' : ''}`}>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
          <RowPicture big picture={pic} asset={asset} />
          {item.pictures.length > 1 ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('bulk.d.pictures', { n: item.pictures.length })}</p> : null}
          {readOnly ? null : <div className="min-w-0"><VideoPicker nameless assets={assets} assetsDir={dir} value={pic?.file ? `${dir}/${pic.file}` : ''} onChange={(v) => onFix({ picture: v ? v.split('/').pop() : '' })} placeholderKey={pic ? 'bulk.d.change' : 'bulk.d.choose'} /></div>}
        </div>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
          <Head label={t('bulk.d.networks')} />
          <div role="group" aria-label={t('bulk.d.networks')} className="flex flex-wrap gap-1.5">
            {chips.map((n) => {
              const on = item.networks.includes(n);
              return (
                <button
                  key={n}
                  type="button"
                  aria-pressed={on}
                  aria-label={nameOf(n)}
                  disabled={readOnly}
                  onClick={() => toggle(n)}
                  className={`${TAP_TARGET_Y} inline-flex h-8 min-w-9 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-bold ring-1 ring-inset transition xl:px-2.5 ${on ? 'bg-brand/10 text-brand ring-brand/40 dark:bg-brand-light/10 dark:text-brand-light dark:ring-brand-light/40' : 'text-zinc-600 ring-zinc-900/10 hover:bg-zinc-200/50 dark:text-zinc-400 dark:ring-white/10 dark:hover:bg-zinc-700/50'}`}
                >
                  <Glyph network={n} /> <span className="max-md:hidden">{nameOf(n)}</span>
                </button>
              );
            })}
          </div>
          {phone ? null : when}
        </div>
      </div>
      {phone ? <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">{when}</div> : null}
      <div className={`grid gap-1.5 ${dim ? '[&_img]:opacity-60' : ''}`}>
        <Head label={t(showOwn.length ? 'bulk.d.shared' : 'bulk.d.text')} htmlFor={readOnly ? null : id('text')}>
          {shared.map((n) => <Count key={n} network={n} text={item.text} xLimit={xLimit} />)}
        </Head>
        {text('text', t(showOwn.length ? 'bulk.d.shared' : 'bulk.d.text'), item.text, (v) => onFix({ text: v }))}
        {showOwn.map((n) => (
          <div key={n} className="grid gap-1.5">
            <Head label={t('bulk.d.own', { network: nameOf(n) })} htmlFor={readOnly ? null : id(n)}>
              <Count network={n} text={item.own[n] ?? item.text} xLimit={xLimit} />
              {readOnly ? null : <button type="button" onClick={() => { setOpened(opened.filter((x) => x !== n)); if (n in item.own) onFix({ own: { [n]: null } }); }} className={`ml-auto ${TEXT_LINK} ${TAP_TARGET}`}>{t('bulk.d.ownOff')}</button>}
            </Head>
            {text(n, t('bulk.d.own', { network: nameOf(n) }), item.own[n] ?? item.text, (v) => onFix({ own: { [n]: v } }))}
          </div>
        ))}
        {!readOnly && item.networks.length > 1 && shared.some(canOwn) ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-600 dark:text-zinc-400">{t('bulk.d.ownFor')}</span>
            {shared.filter(canOwn).map((n) => <button key={n} type="button" onClick={() => setOpened([...opened, n])} aria-label={t('bulk.d.own', { network: nameOf(n) })} className={`${SOFT} !h-8 !px-3 !text-xs`}><Glyph network={n} size={12} /> {nameOf(n)}</button>)}
          </div>
        ) : null}
        {(readOnly ? item.firstComment : item.firstComment || COMMENT(item.networks, item.type)) ? (
          <>
            <Head label={t('bulk.d.comment')} htmlFor={readOnly ? null : id('comment')} />
            {readOnly ? text('comment', '', item.firstComment) : <DraftText id={id('comment')} aria-label={t('bulk.d.comment')} value={item.firstComment || ''} placeholder={t('bulk.d.none')} settled={settled} onCommit={(v) => onFix({ firstComment: v })} />}
          </>
        ) : null}
      </div>
    </section>
  );
}
