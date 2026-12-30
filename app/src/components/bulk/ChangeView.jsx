// One change of words or links in the selected posts, in the Planner's own list (owner's pick "In the
// list", 29.12.2026, docs/ux/s3-bulk-options.html): every place before and after, what it costs in
// approvals before the button, and what stays as it is. Nothing is written before the button.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, ChevronRight, CircleCheck, Loader2, TriangleAlert } from 'lucide-react';
import { fmtInt, fmtTime, prettyCampaign } from '../../lib/format.js';
import { tCount, useT } from '../../lib/i18n.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { isOffline, useSay } from '../../lib/ownerData.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { days, fmtNumeric, short } from '../../lib/bulkImport.js';
import { around, canChange, changeEdit, changeWhat, checkEdit, diff, editOf, editRows, editSums, linkOk, linksOf, noHttp, placeText, placeToMend, settledEdit, takeEdit, whyText, writeEdit } from '../../lib/bulkEdit.js';
import { showToast } from '../AppToast.jsx';
import { SelectBox } from '../BulkBar.jsx';
import { LINE_AMBER, LINE_BUTTON_ROW, LINE_INFO } from '../ClashLine.jsx';
import { CoverThumb, PlatformIcons, PostStatusPill, Segmented } from '../ui.jsx';
import { SELECTED_TINT, TAP_TARGET } from '../ui/recipes.js';
import { Select } from '../ui/Select.jsx';
import { FIELD } from '../ui/tokens.js';
import { BulkHead, DraftText, LABEL, Linked, OfflineLine, PANEL, PRIMARY, ProblemLine, SOFT, TEXT_LINK, nameOf } from './parts.jsx';
import { DayHead, MoreRows } from './ImportView.jsx';

const down = (err) => isOffline(err) || err?.code === 'timeout';

function Field({ label, htmlFor, children }) {
  return <div className="grid min-w-0 content-start gap-1"><label htmlFor={htmlFor} className={LABEL}>{label}</label>{children}</div>;
}
const INPUT = `${FIELD.replace('h-11', 'h-10')} w-full max-md:text-base`;

// A line break in front of new words is a break, not a new word.
const breaks = (parts) => parts.flatMap(([k, v]) => { const lead = k === '+' ? /^\s*\n\s*/.exec(v)?.[0] : null; return lead ? [['=', '\n'], ['+', v.slice(lead.length)]].filter(([, x]) => x) : [[k, v]]; });
function Diff({ before, after, change = null }) {
  const parts = useMemo(() => breaks(around(diff(before, after, change))), [before, after, change]);
  return (
    <span className="whitespace-pre-line break-words">
      {parts.map(([k, v], i) => (k === '=' ? <Linked key={i} text={v} />
        : k === '-' ? <del key={i} className="break-words rounded bg-rose-500/10 px-0.5 text-rose-700 dark:text-rose-300">{v}</del>
          : <ins key={i} className="mx-px break-words rounded bg-emerald-500/15 px-0.5 font-semibold text-emerald-800 no-underline dark:text-emerald-300">{v}</ins>))}
    </span>
  );
}

function PostLine({ id, checked = null, onCheck, checkLabel, disabled = false, dim = false, at, day = false, post, networks, campaign, side = null, children, below = null }) {
  return (
    <li id={id} data-change-row="" className="scroll-mt-[calc(var(--bulk-head,4rem)+1rem)]">
      <div className={`flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl px-2 py-2 ${checked ? SELECTED_TINT : ''}`}>
        <span className={`flex h-6 w-4 shrink-0 items-center ${disabled ? 'pointer-events-none opacity-40' : ''}`}>{checked === null ? null : <SelectBox checked={checked} onPick={() => (disabled ? null : onCheck())} label={checkLabel} />}</span>
        <div className={`flex min-w-0 flex-[1_1_12rem] items-start gap-3 ${dim ? 'text-zinc-600 dark:text-zinc-400 [&_img]:opacity-60' : ''}`}>
          <span className="w-11 shrink-0 whitespace-nowrap py-0.5 text-center font-display text-sm font-bold tabular-nums">{at ? fmtTime(at) : '--:--'}</span>
          {post?.media?.url || post?.media?.cover || post?.image?.url || post?.media?.items?.length ? <CoverThumb media={post.media} image={post.image} className="block h-[50px] w-10 shrink-0 rounded-[7px]" /> : null}
          <div className="min-w-0 flex-1 text-[13px] leading-normal">
            <div className="flex min-h-5 items-start gap-x-1.5 text-xs leading-5 text-zinc-600 dark:text-zinc-400">
              {networks?.length ? <span className="flex h-5 items-center"><PlatformIcons platforms={networks} /></span> : null}
              <span className="min-w-0 flex-1 break-words tabular-nums">{day && at ? fmtNumeric(at) : prettyCampaign(campaign)}</span>
            </div>
            {children}
            {side ? <div className="mt-1.5 flex md:hidden">{side}</div> : null}
          </div>
        </div>
        {side ? <div className="flex max-md:hidden">{side}</div> : null}
        {below ? <div className="grid basis-full gap-2 md:pl-7">{below}</div> : null}
      </div>
    </li>
  );
}

// `posts`: every post the Studio knows, for picture and status. `clients`: the projects' names.
export default function ChangeView({ session: s, update, posts, clients, setupFor = null, tracking = 'keep', onClose, onChanged, drawer = null }) {
  const t = useT();
  const say = useSay();
  const phone = useIsPhone();
  const [writing, setWriting] = useState(false);
  const latest = useRef(s);
  latest.current = s;
  const ready = settledEdit(s);

  useEffect(() => {
    if (ready) return undefined;
    const { rev } = s;
    const timer = setTimeout(() => {
      checkEdit(latest.current).then(
        (answers) => update((x) => takeEdit(x, answers, rev)),
        (err) => update((x) => (x.rev !== rev ? x : { ...x, offline: down(err), problem: down(err) ? null : humanizeAction(err, t).text })),
      );
    }, s.answers ? 250 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.rev, s.id]);

  const known = useMemo(() => new Map(posts.map((p) => [`${p.clientId || s.clientId}/${p.campaign}/${p.id}`, p])), [posts, s.clientId]);
  const what = Boolean(editOf(s));
  // While the engine looks at the next letter, the last answer stays, but only for the same kind of change.
  const judged = what && s.answers && (ready || s.shown === s.mode);
  const rows = useMemo(() => editRows(s), [s.answers]); // eslint-disable-line react-hooks/exhaustive-deps
  const sums = editSums(s);
  const hit = judged ? rows.filter((r) => canChange(r) && r.places.length) : [];
  const stay = judged ? rows.filter((r) => !(canChange(r) && r.places.length)) : [];
  const left = (r) => s.skip.includes(r.key) || (!s.takeApproved && r.approval === 'approved');
  useEffect(() => { if (ready && what && s.shown !== s.mode) update((x) => ({ ...x, shown: x.mode })); }, [ready, what, s.mode, s.shown, update]);

  // Words are shown as he typed them, whole, not only the letters that differ.
  const words = useMemo(() => (s.mode === 'replace' ? { find: s.find.trim(), to: s.to.trim(), inside: s.inside } : null), [s.mode, s.find, s.to, s.inside]);
  const n = judged ? sums.change : 0;
  const links = linksOf(s);
  // An answer to the change that got lost: the same change is sent again, the engine does it once.
  const retry = () => (s.offline === 'write' ? write() : update((x) => ({ ...changeEdit(x, {}), offline: false, problem: null })));
  const toggle = (r) => update((x) => changeEdit(x, { skip: x.skip.includes(r.key) ? x.skip.filter((k) => k !== r.key) : [...x.skip, r.key] }));
  const type = (r, place) => (text) => update((x) => changeEdit(x, { texts: { ...x.texts, [r.key]: { ...x.texts[r.key], [place]: text } } }));

  const write = async () => {
    if (writing) return;
    setWriting(true);
    const before = editSums(latest.current);
    const done = [];
    let now = latest.current;
    try {
      await new Promise((r) => { setTimeout(r, 0); });
      now = latest.current;
      if (!settledEdit(now)) {
        // Something was typed just before the press: look first, and write only what stood on the screen.
        const { rev } = now;
        now = takeEdit(now, await checkEdit(now), rev);
        update((x) => takeEdit(x, now.answers, rev));
        const after = editSums(now);
        if (after.change !== before.change || after.cost !== before.cost) return;
      }
      for (const [clientId, a] of Object.entries(now.answers)) {
        if (a.change) done.push({ clientId, ...await writeEdit(now, clientId) }); // eslint-disable-line no-await-in-loop
      }
      onChanged(done, now);
    } catch (err) {
      const fresh = err?.data?.posts ? err.data : null;
      const project = Object.keys(now.answers).find((id) => now.answers[id].change && !done.some((d) => d.clientId === id));
      if (done.length) {
        // One project is through, the next is not: what is done is said with its undo, the rest stays open.
        const through = new Set(done.map((d) => d.clientId));
        onChanged(done, now, { ...changeEdit(now, {}), posts: now.posts.filter((p) => !through.has(p.clientId)), answers: Object.fromEntries(Object.entries(now.answers).filter(([id]) => !through.has(id))) });
        return;
      }
      if (down(err)) { update((x) => ({ ...x, offline: 'write' })); return; }
      if (fresh && ['stale_write', 'needs_confirm'].includes(err.code)) {
        const old = new Map((now.answers[project].posts || []).map((r) => [`${r.campaign}/${r.postId}`, r.rev]));
        const moved = fresh.posts.filter((r) => old.get(`${r.campaign}/${r.postId}`) !== r.rev);
        update((x) => ({ ...x, answers: { ...x.answers, [project]: fresh }, answered: x.rev, seen: moved.map((r) => `${project}/${r.campaign}/${r.postId}`), ...(moved.some((r) => !canChange(r)) ? { staysOpen: true } : {}) }));
        showToast({ kind: 'error', duration: 12_000, text: moved.length ? tCount(t, 'bulk.c.stale', moved.length, { n: moved.length, title: short(moved[0].title) }) : t('bulk.c.moved'), action: phone && fresh.change ? { label: t('bulk.c.goAgain'), onClick: () => again.current() } : null });
        if (moved[0]) requestAnimationFrame(() => document.getElementById(`c-${project}/${moved[0].campaign}/${moved[0].postId}`)?.scrollIntoView?.({ block: phone ? 'start' : 'center' }));
        return;
      }
      showToast({ kind: 'error', ...(err?.code === 'disabled' ? { text: t('bulk.c.off') } : humanizeAction(err, t)) });
    } finally { setWriting(false); }
  };

  // On a phone the button has scrolled away by the time he looks at the post.
  const again = useRef(write);
  again.current = write;

  const title = tCount(t, 'bulk.c.title', s.posts.length);
  const inner = judged && s.mode === 'replace' ? sums.inside : 0;
  const tracked = judged && s.mode === 'link' && hit.some((r) => r.places.some((p) => (p.before.match(/https?:\/\/[^\s<>"]+/g) || []).some((u) => u.startsWith(s.from) && u.includes('?'))));
  const hints = [
    s.mode === 'link' && s.link.trim() && !linkOk(s.link) ? <span key="l" role="alert" className="text-rose-700 dark:text-rose-300">{t('bulk.c.noLink')}</span> : null,
    judged && ready && !hit.length ? <span key="n">{t(s.mode === 'append' && rows.some((r) => r.why?.code === 'has') ? 'bulk.c.has' : 'bulk.c.none')}</span> : null,
    inner ? (
      <span key="i" className="inline-flex flex-wrap items-center gap-x-2">
        {tCount(t, s.inside ? 'bulk.c.insideOn' : 'bulk.c.inside', inner)}
        <button type="button" className={`${TEXT_LINK} ${TAP_TARGET}`} onClick={() => update((x) => changeEdit(x, { inside: !x.inside }))}>{t(s.inside ? 'bulk.c.insideOff' : 'bulk.c.insideTake')}</button>
      </span>
    ) : null,
    judged && sums.locked && s.mode !== 'append' ? <span key="k">{tCount(t, 'bulk.c.locked', sums.locked)}</span> : null,
    judged && sums.again ? <span key="g">{tCount(t, 'bulk.c.regain', sums.again)}</span> : null,
    tracked ? <span key="t">{t(tracking === 'drop' ? 'bulk.c.trackDrop' : 'bulk.c.trackKeep')}</span> : null,
    s.cut ? <span key="c">{t('bulk.c.cut', { n: fmtInt(s.cut) })}</span> : null,
    sums.off.length ? <span key="o">{t('bulk.c.offIn', { names: sums.off.map((id) => clients.find((c) => c.id === id)?.displayName || id).join(', ') })}</span> : null,
  ].filter(Boolean);

  const cost = !judged || !sums.approved ? null : !s.takeApproved ? (
    <div className={LINE_INFO} data-cost="kept">
      <CircleCheck size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_12rem]">{tCount(t, 'bulk.c.kept', sums.approved)}</span>
      <button type="button" className={LINE_BUTTON_ROW} onClick={() => update((x) => changeEdit(x, { takeApproved: true }))}>{t('bulk.c.takeThem')}</button>
    </div>
  ) : sums.cost ? (
    <div className={`${LINE_AMBER} !text-[13px]`} data-cost={sums.cost}>
      <TriangleAlert size={15} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_14rem]"><b>{tCount(t, 'bulk.c.cost', sums.cost)}</b> {sums.firstAt ? tCount(t, 'bulk.c.due', sums.cost, { when: say.when(sums.firstAt) }) : t('bulk.c.wait')}</span>
      <button type="button" className={LINE_BUTTON_ROW} onClick={() => update((x) => changeEdit(x, { takeApproved: false }))}>{tCount(t, 'bulk.c.leave', sums.cost)}</button>
    </div>
  ) : null;

  const pill = (post) => (post ? <span className="shrink-0"><PostStatusPill post={post} setup={setupFor?.(post)} /></span> : null);
  const row = (r) => {
    const post = known.get(r.key);
    const typed = s.texts[r.key];
    const mend = r.why ? placeToMend(r) : typed ? Object.keys(typed)[0] : null;
    const place = mend && r.places.find((p) => p.place === mend);
    const long = r.why?.code === 'long' ? r.why.params : null;
    return (
      <PostLine
        key={r.key}
        id={`c-${r.key}`}
        checked={!r.why && !left(r)}
        disabled={Boolean(r.why) || (!s.takeApproved && r.approval === 'approved')}
        checkLabel={t('bulk.c.take', { title: r.title || r.postId })}
        onCheck={() => toggle(r)}
        dim={left(r)}
        at={r.scheduledAt}
        post={post}
        networks={r.networks}
        campaign={r.campaign}
        side={pill(post)}
        below={place || s.seen?.includes(r.key) ? (
          <>
            {s.seen?.includes(r.key) ? <div className={LINE_INFO}><Bot size={14} className="shrink-0" aria-hidden="true" /> {t('bulk.c.fresh')}</div> : null}
            {r.why ? <ProblemLine text={long ? tCount(t, 'bulk.c.long', long.over, { over: fmtInt(long.over), network: nameOf(long.network) }) : t(r.why.code === 'empty' ? 'bulk.c.empty' : 'bulk.c.invalid')} /> : null}
            {place ? <DraftText key={place.place} aria-label={t('bulk.c.newText')} value={typed?.[place.place] ?? place.after} settled={ready} onCommit={type(r, place.place)} /> : null}
          </>
        ) : null}
      >
        {r.places.map((p) => {
          const name = placeText(r, p.place, t, nameOf);
          return <div key={p.place} className="mt-0.5">{name ? <span className={`${LABEL} block`}>{name}</span> : null}<Diff before={p.before} after={p.after} change={words} /></div>;
        })}
      </PostLine>
    );
  };
  const plain = (p) => {
    const post = known.get(`${p.clientId}/${p.campaign}/${p.postId}`);
    return { n: `${p.clientId}/${p.campaign}/${p.postId}`, scheduledAt: post?.scheduledAt || null, post, campaign: p.campaign };
  };
  const all = judged ? hit : s.posts.map(plain).filter((p) => p.post).sort((a, b) => (Date.parse(a.scheduledAt || '') || 0) - (Date.parse(b.scheduledAt || '') || 0));
  const shown = all.slice(0, s.cap);
  const set = (key) => (e) => { const v = e.target.value; update((x) => changeWhat(x, { [key]: v })); };

  return (
    <>
      <BulkHead
        title={title}
        sticky={!phone}
        below={(
          <>
            {s.mode === 'replace' ? (
              <div className="grid gap-2.5 md:grid-cols-2">
                <Field label={t('bulk.c.find')} htmlFor="bulk-find"><input id="bulk-find" type="text" autoComplete="off" value={s.find} maxLength={300} placeholder={t('bulk.c.findPh')} onChange={set('find')} className={INPUT} /></Field>
                <Field label={t('bulk.c.with')} htmlFor="bulk-with"><input id="bulk-with" type="text" autoComplete="off" value={s.to} maxLength={3000} placeholder={t('bulk.c.withPh')} onChange={set('to')} className={INPUT} /></Field>
              </div>
            ) : s.mode === 'link' ? links.length ? (
              <div className="grid gap-2.5 md:grid-cols-2">
                <Field label={t('bulk.c.from')} htmlFor="bulk-from">
                  <Select id="bulk-from" value={s.from} onChange={set('from')} className={INPUT}>{links.map((l) => <option key={l.url} value={l.url}>{`${noHttp(l.url)} (${fmtInt(l.posts)})`}</option>)}</Select>
                </Field>
                <Field label={t('bulk.c.link')} htmlFor="bulk-link"><input id="bulk-link" type="url" inputMode="url" autoComplete="off" value={s.link} placeholder="https://" onChange={set('link')} className={INPUT} /></Field>
              </div>
            ) : s.answers ? <p className="text-[13px] text-zinc-500 dark:text-zinc-400">{t('bulk.c.noLinks')}</p> : null : (
              <Field label={t('bulk.c.append')} htmlFor="bulk-append"><input id="bulk-append" type="text" autoComplete="off" value={s.append} maxLength={3000} placeholder={t('bulk.c.appendPh')} onChange={set('append')} className={INPUT} /></Field>
            )}
            {hints.length ? <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">{hints}</div> : null}
            {cost}
          </>
        )}
      >
        <span className="max-md:order-last max-md:w-full max-md:[&>div]:w-full max-md:[&_button]:flex-1 max-md:[&_button]:justify-center max-md:[&_button]:whitespace-nowrap max-md:[&_button]:px-1.5"><Segmented label={t('bulk.c.kind')} value={s.mode} onChange={(mode) => update((x) => changeWhat(x, { mode }))} options={[{ key: 'replace', label: t('bulk.c.words') }, { key: 'link', label: t('bulk.p.link') }, { key: 'append', label: t('bulk.c.end') }]} /></span>
        <span className="flex-1 max-md:hidden" />
        {drawer}
        <span className="flex gap-2 max-md:basis-full">
          <button type="button" onClick={onClose} className={SOFT}>{t('bulk.cancel')}</button>
          <button type="button" data-change="" onClick={write} disabled={!n || writing} aria-busy={writing || undefined} className={`${PRIMARY} max-md:flex-1`}>
            {writing ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            {n ? tCount(t, 'bulk.c.go', n) : t('bulk.c.goNone')}
          </button>
        </span>
      </BulkHead>
      {s.offline ? <OfflineLine text={s.offline === 'write' ? t('bulk.c.offline') : null} busy={writing} onRetry={retry} /> : null}
      {s.problem ? <ProblemLine tone="error" text={t('bulk.c.problem', { message: s.problem })}><button type="button" onClick={retry} className={LINE_BUTTON_ROW}>{t('bulk.retry')}</button></ProblemLine> : null}
      <div className={`${PANEL} shrink-0 grow p-2 md:p-3`}>
        {days(shown).map((d) => (
          <section key={d.key || 'none'}>
            <DayHead at={d.at} t={t} />
            <ul className="space-y-0.5">{d.rows.map((r) => (judged ? row(r) : (
              <PostLine key={r.n} at={r.scheduledAt} post={r.post} networks={r.post.platforms} campaign={r.campaign} side={pill(r.post)}><p className="line-clamp-3 break-words"><Linked text={String(r.post.caption || r.post.title || '').replace(/\s*\n+\s*/g, ' ')} /></p></PostLine>
            )))}</ul>
          </section>
        ))}
        <MoreRows shown={s.cap} all={all.length} onMore={() => update((x) => ({ ...x, cap: x.cap + 100 }))} />
        {stay.length ? (
          <section className="mt-2 border-t border-zinc-900/5 pt-2 dark:border-white/10">
            <button type="button" aria-expanded={s.staysOpen} onClick={() => update((x) => ({ ...x, staysOpen: !x.staysOpen }))} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] font-bold text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white">
              {s.staysOpen ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />} {tCount(t, 'bulk.c.stay', stay.length)}
            </button>
            {s.staysOpen ? (
              <ul className="space-y-0.5">{stay.slice(0, 200).map((r) => {
                const post = known.get(r.key);
                return <PostLine key={r.key} id={`c-${r.key}`} dim day at={r.scheduledAt} post={post} networks={r.networks} campaign={r.campaign} side={<span className="max-w-44 shrink-0 md:text-right text-xs font-medium text-zinc-600 dark:text-zinc-300">{whyText(r, s.mode, t, nameOf)}</span>}><p className="line-clamp-2 break-words"><Linked text={String(post?.caption || r.title || '').replace(/\s*\n+\s*/g, ' ')} /></p></PostLine>;
              })}</ul>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
