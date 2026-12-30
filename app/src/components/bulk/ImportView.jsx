// Posts from a table, in the Planner's own list (owner's pick "In the list", 29.12.2026,
// docs/ux/s3-bulk-options.html): the rows as posts, what needs the owner first, the whole post
// beside them open for typing. Nothing is in the plan before "Add". Every change goes to the engine,
// which judges the whole table again; the session lives in App, so leaving the page loses nothing.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, CircleCheck, CircleHelp, Loader2, Plus } from 'lucide-react';
import { useAssets } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { dayKey, fmtDayAria, fmtDayMonthName, fmtInt, fmtTime, openCampaigns, prettyCampaign, visiblePlatforms } from '../../lib/format.js';
import { tCount, useT } from '../../lib/i18n.js';
import { isOffline } from '../../lib/ownerData.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { addImport, allClean, canSlot, checkImport, counts, days, faultText, fixRow, fmtNumeric, isOut, lookTexts, nameNetwork, nextFault, noteTexts, outText, rowsOf, setCampaign, setOrder, settled, show, takeAnswer, toggleRow } from '../../lib/bulkImport.js';
import { showToast } from '../AppToast.jsx';
import { SelectBox } from '../BulkBar.jsx';
import { LINE_BUTTON_ROW } from '../ClashLine.jsx';
import { SELECTED_TINT } from '../ui/recipes.js';
import { Select } from '../ui/Select.jsx';
import { FIELD } from '../ui/tokens.js';
import PostFields from './PostFields.jsx';
import { BulkHead, LINE_PRIMARY, Linked, Mark, OfflineLine, PANEL, PRIMARY, Pills, ProblemLine, RowPicture, SOFT, nameOf } from './parts.jsx';
import { PlatformIcons } from '../ui.jsx';

const down = (err) => isOffline(err) || err?.code === 'timeout';
const listed = (row, t) => t(row.lines.length > 1 ? 'bulk.rows' : 'bulk.row', { n: row.lines.length > 1 ? row.lines.join(', ') : row.n }).replace(/ /g, '\u00a0');

// A short part of the small line stays in one piece.
const whole = (x) => (x.length > 26 ? x : x.replace(/ /g, '\u00a0'));

// Keys for the list, never while somebody types or a menu, picker or dialog has them.
export function useListKeys(onKey) {
  const latest = useRef(onKey);
  latest.current = onKey;
  useEffect(() => {
    const listen = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement;
      if ((el?.tagName === 'INPUT' && el.type !== 'checkbox') || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return;
      if (document.querySelector('[aria-modal="true"], [data-state="open"]')) return;
      if (latest.current(e.key)) e.preventDefault();
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
}

// The library by file name, for the pictures of the rows and the picker in the post.
export function useLibrary() {
  const { data } = useAssets(true);
  return useMemo(() => ({ assets: data?.assets || [], dir: data?.dir || '', library: new Map((data?.assets || []).map((a) => [a.file, a])) }), [data]);
}

function Fixes({ row, session, onFix, onNetwork, onSkip, t }) {
  const f = row.faults[0];
  const suggestion = f?.code === 'network' ? f.params.suggestion : null;
  const same = suggestion ? session.answer.rows.filter((r) => !r.skipped && r.faults.some((x) => x.code === 'network' && x.params.value === f.params.value)).length : 0;
  return (
    <span className="flex flex-wrap items-center gap-2 max-sm:w-full">
      {suggestion ? <button type="button" onClick={() => onNetwork(f.params.value, suggestion)} className={LINE_PRIMARY}>{same > 1 ? t('bulk.fix.network', { network: nameOf(suggestion), n: same }) : nameOf(suggestion)}</button> : null}
      {canSlot(row) && !session.answer.asksOrder ? <button type="button" onClick={() => onFix({ at: 'next' }, true)} className={LINE_BUTTON_ROW}>{t('bulk.fix.slot')}</button> : null}
      {f && !(session.answer.asksOrder && f.code === 'date_order') ? <button type="button" onClick={onSkip} className={LINE_BUTTON_ROW}>{t('bulk.fix.out')}</button> : null}
    </span>
  );
}

export function ImportRow({ id, checked = null, onCheck, checkLabel, disabled = false, open, onOpen, time, picture, asset, networks, meta, text, mark, dim, problem = null, phone, children }) {
  return (
    <li id={id} data-import-row="" data-open={open ? '' : undefined} className="scroll-mt-[calc(var(--bulk-head,4rem)+1rem)]">
      <div className={`flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl px-2 py-2 transition ${open ? SELECTED_TINT : 'hover:bg-zinc-500/[0.08] dark:hover:bg-white/[0.06]'}`}>
        <span className={`flex h-6 w-4 shrink-0 items-center ${disabled ? 'pointer-events-none opacity-40' : ''}`}>
          {checked === null ? null : <SelectBox checked={checked} onPick={() => (disabled ? null : onCheck())} label={checkLabel} />}
        </span>
        <button type="button" onClick={onOpen} aria-expanded={open} className={`flex min-w-0 flex-[1_1_12rem] items-start gap-3 rounded-lg text-left ${dim ? 'text-zinc-600 dark:text-zinc-400 [&_img]:opacity-60' : ''}`}>
          <span className="w-11 shrink-0 whitespace-nowrap py-0.5 text-center font-display text-sm font-bold tabular-nums">{time || '--:--'}</span>
          <RowPicture picture={picture} asset={asset} />
          <span className="min-w-0 flex-1">
            <span className="flex min-h-5 items-start gap-x-1.5 text-xs leading-5 text-zinc-600 dark:text-zinc-400">
              {networks.length ? <span className="flex h-5 items-center"><PlatformIcons platforms={networks} /></span> : null}
              <span className="min-w-0 flex-1 break-words tabular-nums">{meta}</span>
            </span>
            <span className="line-clamp-3 break-words text-[13px] leading-normal"><Linked text={String(text || '').replace(/\s*\n+\s*/g, ' ') || '-'} /></span>
            {mark ? <span className="mt-1.5 block xl:hidden">{mark}</span> : null}
          </span>
        </button>
        {mark ? <span className="max-xl:hidden">{mark}</span> : null}
        {phone ? <span className="shrink-0 pt-0.5 text-zinc-500 dark:text-zinc-400" aria-hidden="true">{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span> : null}
        {problem ? <div className="basis-full md:pl-7">{problem}</div> : null}
      </div>
      {children}
    </li>
  );
}

export function DayHead({ at, t }) {
  const today = dayKey(new Date().toISOString());
  const year = at && dayKey(at).slice(0, 4) !== today.slice(0, 4) ? ` ${dayKey(at).slice(0, 4)}` : '';
  return <h2 className="px-2 pb-1 pt-3 text-xs font-bold text-zinc-500 first:pt-1 dark:text-zinc-400">{at ? (dayKey(at) === today ? t('format.day.today') : `${fmtDayAria(new Date(at))}${year}`) : t('bulk.noDate')}</h2>;
}

export function MoreRows({ shown, all, onMore }) {
  const t = useT();
  if (all <= shown) return null;
  return <button type="button" onClick={onMore} className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-[13px] font-bold text-brand transition hover:bg-zinc-200/60 dark:text-brand-light dark:hover:bg-zinc-700/60"><ChevronDown size={15} aria-hidden="true" /> {t('bulk.more', { n: fmtInt(Math.min(100, all - shown)), rest: fmtInt(all - shown) })}</button>;
}

export default function ImportView({ session: s, update, campaigns, accounts, posting, onClose, onAdded, drawer = null }) {
  const t = useT();
  const phone = useIsPhone();
  const { assets, dir, library } = useLibrary();
  const [adding, setAdding] = useState(false);
  const latest = useRef(s);
  latest.current = s;
  const ready = settled(s);

  // Whatever the owner changed goes to the engine; an answer to older inputs is dropped (takeAnswer).
  useEffect(() => {
    if (ready) return undefined;
    const { rev } = s;
    const timer = setTimeout(() => {
      checkImport(latest.current).then(
        (answer) => update((x) => takeAnswer(x, answer, rev)),
        (err) => update((x) => (x.rev !== rev ? x : { ...x, offline: down(err), refused: down(err) ? null : err.code === 'disabled' ? t('bulk.off') : humanizeAction(err, t).text })),
      );
    }, 80);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.rev, s.again, s.id]);

  const rows = rowsOf(s);
  const c = counts(s.answer);
  const out = (r) => s.skip.includes(r.n);
  // On a wide screen one post always stands open beside the list.
  const openRow = rows.find((r) => r.n === s.open) || (phone ? null : rows[0]) || null;
  const at = openRow ? rows.indexOf(openRow) : -1;
  const goTo = (n) => {
    update((x) => ({ ...x, open: n, cap: Math.max(x.cap, rowsOf(x).findIndex((r) => r.n === n) + 1) }));
    requestAnimationFrame(() => document.getElementById(`row-${n}`)?.scrollIntoView?.({ block: 'nearest' }));
  };
  const step = (d) => (rows[at + d] ? () => goTo(rows[at + d].n) : null);
  useListKeys((key) => {
    const go = key === 'j' ? step(1) : key === 'k' ? step(-1) : null;
    if (go) go();
    return Boolean(go);
  });
  // A press on a way out mends the row and opens the next one that needs somebody; typing never moves on.
  const mend = useRef(null);
  useEffect(() => {
    if (!ready || mend.current === null) return;
    const from = mend.current;
    mend.current = null;
    if (s.filter !== 'fault') return;
    const row = s.answer.rows.find((r) => r.n === from);
    if (row && row.state === 'fault' && !row.skipped) return;
    const next = nextFault(s, from);
    if (next !== null) goTo(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, s.answer]);
  const press = (n, fn) => { mend.current = n; update(fn); };
  const fix = (n) => (patch, pressed = false) => {
    const { at: when, ...rest } = patch;
    const next = when ? { ...rest, date: when, time: null } : rest;
    if (pressed) press(n, (x) => fixRow(x, n, next)); else update((x) => fixRow(x, n, next));
  };
  const skip = (n) => { if (s.skip.includes(n)) update((x) => toggleRow(x, n)); else press(n, (x) => toggleRow(x, n)); };
  const network = (n) => (word, to) => press(n, (x) => nameNetwork(x, word, to));

  // An answer to "Add" that got lost: the same import is sent again, nothing comes twice.
  const retry = () => (s.offline === 'add' ? add() : update((x) => ({ ...x, offline: false, refused: null, rev: x.rev + 1 })));
  const add = async () => {
    if (adding) return;
    setAdding(true);
    try {
      // The field that was just left has handed its text over by now.
      await new Promise((r) => { setTimeout(r, 0); });
      const seen = latest.current.answer.counts;
      let now = latest.current;
      if (!settled(now)) {
        const answer = await checkImport(now);
        now = { ...now, answer };
        update((x) => takeAnswer(x, answer, now.rev));
        const a = answer.counts;
        if (a.faults > seen.faults || a.looks > seen.looks || a.add < seen.add) return;
      }
      onAdded(await addImport(now), now);
    } catch (err) {
      const fresh = err?.data?.rows ? err.data : null;
      if (fresh) update((x) => ({ ...x, answer: fresh, answered: x.rev, offline: false }));
      if (down(err)) update((x) => ({ ...x, offline: 'add' }));
      else if (err.code === 'stale_write' && fresh) showToast({ kind: 'error', text: t('bulk.t.moved') });
      else if (err.code === 'disabled') showToast({ kind: 'error', text: t('bulk.off') });
      else if (!fresh) showToast({ kind: 'error', ...humanizeAction(err, t) });
    } finally { setAdding(false); }
  };

  const label = nameOf;
  const n = s.answer.counts.add;
  const pills = !allClean(s);
  const campaign = (
    <Select aria-label={t('bulk.campaign')} value={s.campaign} onChange={(e) => update((x) => setCampaign(x, e.target.value))} wrapClassName="min-w-0 max-md:w-full md:max-w-64" className={`${FIELD.replace('h-11', 'h-9')} w-full text-xs font-bold`}>
      {openCampaigns(campaigns).map((x) => <option key={x.id} value={x.id}>{prettyCampaign(x.id)}</option>)}
    </Select>
  );
  const known = visiblePlatforms(accounts, posting);
  const offered = known.length ? known : ['instagram', 'facebook', 'linkedin', 'x'];
  const ask = s.answer.asksOrder ? s.answer.rows.flatMap((r) => r.faults).find((f) => f.code === 'date_order')?.params : null;
  const shown = rows.slice(0, s.cap);

  const markOf = (r) => (isOut(r) ? <Mark>{outText(r, t)}</Mark> : out(r) ? <Mark>{t('bulk.left')}</Mark> : s.touched.includes(r.n) && r.state === 'add' ? <Mark>{t('bulk.changed')}</Mark> : null);
  const problemOf = (r, fixes) => {
    if (out(r) || isOut(r)) return null;
    const fault = faultText(r, t, label);
    const looks = fault ? [] : lookTexts(r, t, label);
    if (!fault && !looks.length) return null;
    return <ProblemLine tone={fault ? 'error' : 'warn'} text={fault || looks.join('. ')}>{fixes ? <Fixes row={r} session={s} t={t} onFix={fix(r.n)} onNetwork={network(r.n)} onSkip={() => skip(r.n)} /> : null}</ProblemLine>;
  };
  const nets = (r) => s.fixes[r.n]?.networks || r.networks;
  const fields = (r) => (
    <PostFields
      key={r.n}
      phone={phone}
      item={{ key: r.n, networks: nets(r), type: r.type, at: r.scheduledAt, atText: r.scheduledAt ? `${fmtNumeric(r.scheduledAt)} ${fmtTime(r.scheduledAt)}` : r.whenText, zone: posting?.defaultTimezone || null, text: r.text, own: r.own, firstComment: r.firstComment, pictures: r.pictures }}
      title={listed(r, t)}
      mark={markOf(r)}
      action={isOut(r) || (phone && r.state === 'fault' && !out(r)) ? null : <button type="button" onClick={() => skip(r.n)} className={`${SOFT} !h-8 !px-3 !text-xs`}>{t(out(r) ? 'bulk.fix.in' : 'bulk.fix.out')}</button>}
      problem={phone ? null : problemOf(r, true)}
      networks={offered}
      assets={assets}
      dir={dir}
      library={library}
      xLimit={accounts?.x?.postLimit}
      slots={{ campaign: r.campaign, platforms: nets(r), clientId: s.clientId }}
      onSlot={r.networks.length && !r.slot && !canSlot(r) ? () => fix(r.n)({ at: 'next' }) : null}
      settled={ready}
      readOnly={isOut(r)}
      dim={out(r)}
      prev={step(-1)}
      next={step(1)}
      onFix={fix(r.n)}
    />
  );
  const row = (r) => {
    const open = openRow?.n === r.n;
    const pic = r.pictures[0] || null;
    return (
      <ImportRow
        key={r.n}
        id={`row-${r.n}`}
        checked={isOut(r) ? null : r.state === 'add' && !out(r)}
        disabled={r.state === 'fault' && !out(r)}
        checkLabel={t('bulk.take', { n: r.n })}
        onCheck={() => skip(r.n)}
        open={open}
        onOpen={() => (phone && open ? update((x) => ({ ...x, open: null })) : update((x) => ({ ...x, open: r.n })))}
        phone={phone}
        time={r.scheduledAt ? fmtTime(r.scheduledAt) : null}
        picture={pic}
        asset={pic?.file ? library.get(pic.file) : null}
        networks={nets(r)}
        meta={[r.scheduledAt && (s.hold || !phone) ? fmtNumeric(r.scheduledAt) : null, listed(r, t), ...noteTexts(r, t, label)].filter(Boolean).map(whole).join(' · ')}
        text={r.text}
        mark={markOf(r)}
        dim={isOut(r) || out(r)}
        problem={problemOf(r, phone || !open)}
      >
        {open && phone ? fields(r) : null}
      </ImportRow>
    );
  };

  return (
    <>
      <BulkHead
        title={t('bulk.table')}
        file={s.name}
        below={pills || phone ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {pills ? <Pills label={t('bulk.filter')} value={s.filter} onPick={(f) => update((x) => ({ ...x, ...show(x, f) }))} options={['fault', 'look', 'here', 'all'].filter((k) => c[k] || k === s.filter).map((k) => [k, t(`bulk.f.${k}`), fmtInt(c[k])])} /> : null}
            <span className="flex-1 max-md:hidden" />
            {campaign}
          </div>
        ) : null}
      >
        <span className="flex-1 max-md:hidden" />
        {drawer}
        {pills || phone ? null : <span className="flex max-xl:order-last max-xl:basis-full max-xl:justify-end">{campaign}</span>}
        <span className="flex gap-2 max-md:basis-full">
        <button type="button" onClick={onClose} className={SOFT}>{t('bulk.cancel')}</button>
        <button type="button" data-add="" onClick={add} disabled={!n || adding || Boolean(s.answer.asksOrder)} aria-busy={adding || undefined} className={`${PRIMARY} max-md:flex-1`}>
          {adding ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
          {adding ? t('bulk.adding') : n ? tCount(t, 'bulk.add', n) : t('bulk.addNone')}
        </button>
        </span>
      </BulkHead>
      {s.offline ? <OfflineLine text={s.offline === 'add' ? t('bulk.offlineAdd') : null} busy={adding} onRetry={retry} /> : null}
      {s.refused ? <ProblemLine tone="error" text={t('bulk.refused', { message: s.refused })}><button type="button" onClick={retry} className={LINE_BUTTON_ROW}>{t('bulk.retry')}</button></ProblemLine> : null}
      {ask ? (
        <div className={`${PANEL} flex shrink-0 flex-wrap items-center gap-2 px-4 py-3 text-[13px] font-medium`}>
          <CircleHelp size={15} className="shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_12rem]">{t('bulk.order', { date: String(ask.value).split(' ')[0] })}</span>
          <span className="flex gap-2 max-sm:w-full">
          <button type="button" onClick={() => update((x) => setOrder(x, 'day'))} className={LINE_BUTTON_ROW}>{fmtDayMonthName(ask.dayAt || new Date(ask.day.y, ask.day.m - 1, ask.day.d).toISOString())}</button>
          <button type="button" onClick={() => update((x) => setOrder(x, 'month'))} className={LINE_BUTTON_ROW}>{fmtDayMonthName(ask.monthAt || new Date(ask.month.y, ask.month.m - 1, ask.month.d).toISOString())}</button>
          </span>
        </div>
      ) : null}
      <div className="grid shrink-0 grow content-start items-start gap-3 md:grid-cols-[minmax(0,1fr)_24.5rem] xl:grid-cols-[minmax(0,1fr)_31.875rem]">
        <div className={`${PANEL} min-w-0 p-2 md:p-3 ${openRow && !phone ? '' : 'col-span-full'}`}>
          {!rows.length ? (
            <div className="grid justify-items-center gap-2 px-4 py-14 text-center text-sm font-bold"><CircleCheck size={24} className="text-zinc-500" aria-hidden="true" />{t(s.filter === 'fault' ? 'bulk.none.fault' : 'bulk.none')}</div>
          ) : s.hold ? <ul className="space-y-0.5">{shown.map(row)}</ul> : days(shown).map((d) => <section key={d.key || 'none'}><DayHead at={d.at} t={t} /><ul className="space-y-0.5">{d.rows.map(row)}</ul></section>)}
          <MoreRows shown={s.cap} all={rows.length} onMore={() => update((x) => ({ ...x, cap: x.cap + 100 }))} />
        </div>
        {openRow && !phone ? fields(openRow) : null}
      </div>
    </>
  );
}
