// The drafts of the owner's agent, looked through and approved in one go, in the view of an import
// (owner's pick "In the list", 29.12.2026). These posts are in the plan already: every change is
// saved at once, and approving runs post by post through the gate of every other approval.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CircleCheck, Loader2 } from 'lucide-react';
import { approvePost, updatePost, useActivity } from '../../lib/api.js';
import { approveNoticeText, showApproveNotice } from '../../lib/approveNotice.js';
import { agentDrafts, draftDays, draftKey, fieldsOf, passed, patchOf, sameBefore } from '../../lib/bulkAgent.js';
import { fmtNumeric, lengthOn } from '../../lib/bulkImport.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { fmtInt, fmtTime, prettyCampaign, unconnectedLanes, visiblePlatforms } from '../../lib/format.js';
import { tCount, useT } from '../../lib/i18n.js';
import { isLateChoice, lateAskOf } from '../../lib/lateChoice.js';
import { isOffline } from '../../lib/ownerData.js';
import { canApproveNow } from '../../lib/postActions.js';
import { useIsPhone } from '../../lib/useIsPhone.js';
import { showToast } from '../AppToast.jsx';
import { LINE_BUTTON_ROW } from '../ClashLine.jsx';
import { askLateInToast } from '../LateApproveChoice.jsx';
import { DayHead, ImportRow, MoreRows, useLibrary, useListKeys } from './ImportView.jsx';
import PostFields from './PostFields.jsx';
import { BulkHead, Mark, OfflineLine, PANEL, PRIMARY, ProblemLine, SOFT, nameOf } from './parts.jsx';

const down = (err) => isOffline(err) || err?.code === 'timeout';

export default function AgentDrafts({ session: s, update, posts, live, accounts, posting, setupFor, onClose, onApproved, onShow, drawer = null }) {
  const t = useT();
  const phone = useIsPhone();
  const queryClient = useQueryClient();
  const { assets, dir, library } = useLibrary();
  const { data: log } = useActivity(true);
  const [busy, setBusy] = useState(null); // { done, all } while approving
  const [saving, setSaving] = useState({});
  const [offline, setOffline] = useState(false);
  const list = agentDrafts(posts);
  const left = useRef(s.skip);
  left.current = s.skip;
  const queue = useRef(Promise.resolve());
  const unsaved = useRef([]);
  // While approving: what stood on the screen. Only that, and what he typed on top of it, is approved.
  const shown = useRef(new Map());

  const files = [...new Set(list.map((p) => (log?.activity || []).find((e) => e.action === 'import' && e.bulkId === p.importId)?.file).filter(Boolean))];
  const offlineOf = (p) => unconnectedLanes(p, setupFor?.(p));
  const can = (p) => canApproveNow(p, { offlineLanes: offlineOf(p) });
  const out = (p) => s.skip.includes(draftKey(p));
  const go = list.filter((p) => can(p) && !out(p));

  // The next call has the state of the plan after the one before, so no change overwrites another.
  const fresh = async () => { await queryClient.invalidateQueries({ queryKey: ['plans'] }); await new Promise((r) => { setTimeout(r, 0); }); };
  const find = (key) => live.current.find((p) => draftKey(p) === key);
  const save = (key, patch) => {
    const seen = find(key);
    setSaving((x) => ({ ...x, [key]: (x[key] || 0) + 1 }));
    const run = async () => {
      let kept = false;
      try {
        for (let round = 0; ; round += 1) {
          const now = find(key);
          if (!now) return true;
          try {
            const saved = await updatePost(now.campaign, now.id, now.rev, patchOf(now, patch), now.clientId || s.clientId); // eslint-disable-line no-await-in-loop
            if (saved?.rev && shown.current.get(key) === now.rev) shown.current.set(key, saved.rev);
            update((x) => (x.touched.includes(key) ? x : { ...x, touched: [...x.touched, key] }));
            setOffline(false);
            return true;
          } catch (err) {
            if (down(err)) { unsaved.current.push([key, patch]); kept = true; setOffline(true); return false; }
            if (err.code !== 'stale_write' || round > 1) { showToast({ kind: 'error', ...humanizeAction(err, t) }); return false; }
            await fresh(); // eslint-disable-line no-await-in-loop
            const then = find(key);
            if (then && !sameBefore(seen, then, patch)) { showToast({ kind: 'error', text: t('bulk.a.stale') }); return false; }
          }
        }
      } finally {
        if (!kept) await fresh().catch(() => {});
        if (!kept) setSaving((x) => ({ ...x, [key]: Math.max(0, (x[key] || 0) - 1) }));
      }
    };
    queue.current = queue.current.then(run, run);
    return queue.current;
  };
  const retry = () => {
    const again = unsaved.current.splice(0);
    setOffline(false);
    setSaving({});
    for (const [key, patch] of again) save(key, patch);
  };
  useEffect(() => () => { unsaved.current = []; }, []);

  const openPost = list.find((p) => draftKey(p) === s.open) || (phone ? null : list[0]) || null;
  const at = openPost ? list.indexOf(openPost) : -1;
  const goTo = (p) => {
    const key = draftKey(p);
    update((x) => ({ ...x, open: key, cap: Math.max(x.cap, list.indexOf(p) + 1) }));
    requestAnimationFrame(() => document.getElementById(`row-${key}`)?.scrollIntoView?.({ block: 'nearest' }));
  };
  const step = (d) => (list[at + d] ? () => goTo(list[at + d]) : null);
  useListKeys((key) => {
    const move = key === 'j' ? step(1) : key === 'k' ? step(-1) : null;
    if (move) move();
    return Boolean(move);
  });
  const skip = (p) => update((x) => { const k = draftKey(p); return { ...x, skip: x.skip.includes(k) ? x.skip.filter((y) => y !== k) : [...x.skip, k] }; });

  const approve = async () => {
    if (busy) return;
    const chosen = go.map(draftKey);
    shown.current = new Map(go.map((p) => [draftKey(p), p.rev]));
    setBusy({ done: 0, all: chosen.length });
    const results = []; const late = []; const failed = []; const moved = [];
    let away = false;
    const into = new Set();
    try {
      // The field that was just left has handed its text over by now, and it is saved first.
      await new Promise((r) => { setTimeout(r, 0); });
      const saved = await queue.current;
      queue.current = Promise.resolve();
      if (saved === false || unsaved.current.length) return;
      for (const key of chosen) {
        const p = find(key);
        if (!p || left.current.includes(key)) continue; // eslint-disable-line no-continue
        try { results.push(await approvePost(p.campaign, p.id, undefined, p.clientId || s.clientId, undefined, shown.current.get(key))); into.add(p.campaign); } catch (err) { // eslint-disable-line no-await-in-loop
          if (isLateChoice(err)) late.push({ post: { ...p, rev: shown.current.get(key) }, ...lateAskOf(err) });
          else if (err?.code === 'stale_write') moved.push(p);
          else if (down(err)) { away = true; break; } else failed.push({ post: p, err });
        }
        setBusy((x) => ({ ...x, done: x.done + 1 }));
      }
      await fresh().catch(() => {});
    } finally { setBusy(null); }
    if (away) setOffline(true);
    // Why a post was not taken stands at the post, until it is changed or approved again.
    update((x) => ({ ...x, moved: moved.map(draftKey), why: Object.fromEntries(failed.map((f) => [draftKey(f.post), [f.post.rev, humanizeAction(f.err, t).text]])) }));
    const n = results.length;
    const text = [
      n ? tCount(t, 'bulk.a.approved', n) : null,
      failed.length ? tCount(t, 'bulk.a.failed', failed.length) : null,
      moved.length ? tCount(t, 'bulk.a.moved', moved.length) : null,
    ].filter(Boolean).join('. ');
    const note = n ? approveNoticeText(results, t) : null;
    if (text) showToast({ kind: failed.length || moved.length ? 'error' : 'success', text: note ? `${text}. ${note}` : text, duration: 12_000, action: n && n === list.length ? { label: t('bulk.c.show'), onClick: () => onShow([...into]) } : null });
    if (moved[0]) goTo(find(draftKey(moved[0])) || moved[0]);
    if (late.length) {
      askLateInToast({
        late, t,
        approve: (p, choice) => approvePost(p.campaign, p.id, undefined, p.clientId || s.clientId, choice, p.rev),
        onDone: ({ results: more, posts: asked }) => { showApproveNotice(more, t, { posts: asked }); fresh(); },
      });
    }
    if (n && !late.length && !failed.length && !away && !moved.length && n === list.length) onApproved();
  };

  const known = visiblePlatforms(accounts, posting);
  const offered = known.length ? known : ['instagram', 'facebook', 'linkedin', 'x'];
  const xLimit = accounts?.x?.postLimit;
  const several = new Set(list.map((p) => p.campaign)).size > 1;
  const title = (p) => t('bulk.d.of', { n: list.indexOf(p) + 1, all: list.length });
  const markOf = (p) => (out(p) ? <Mark>{t('bulk.left')}</Mark> : s.touched.includes(draftKey(p)) ? <Mark>{t('bulk.changed')}</Mark> : null);
  const lines = (p) => {
    const f = fieldsOf(p);
    const w = s.moved?.includes(draftKey(p)) ? [t('bulk.c.fresh')] : [];
    const [rev, why] = s.why?.[draftKey(p)] || [];
    if (why && rev === p.rev) w.push(why.replace(/\.$/, ''));
    if (passed(p)) w.push(t('bulk.w.past', { value: `${fmtNumeric(p.scheduledAt)} ${fmtTime(p.scheduledAt)}` }));
    for (const n of p.platforms) { const c = lengthOn(n, f.own[n] || p.caption, xLimit); if (c?.over) w.push(tCount(t, 'bulk.w.too_long', c.len - c.max, { over: fmtInt(c.len - c.max), network: nameOf(n) })); }
    for (const x of f.pictures) if (x.missing) w.push(t('bulk.w.picture_missing', { name: x.name }));
    return w;
  };
  const problemOf = (p, fixes) => {
    const w = out(p) ? [] : lines(p);
    if (!w.length) return null;
    return (
      <ProblemLine text={w.join('. ')}>
        {fixes && passed(p) ? <button type="button" onClick={() => save(draftKey(p), { at: 'next' })} className={LINE_BUTTON_ROW}>{t('bulk.fix.slot')}</button> : null}
      </ProblemLine>
    );
  };
  const fields = (p) => {
    const key = draftKey(p);
    const f = fieldsOf(p);
    return (
      <PostFields
        key={key}
        phone={phone}
        item={{ ...f, key, at: p.scheduledAt, atText: p.scheduledAt ? `${fmtNumeric(p.scheduledAt)} ${fmtTime(p.scheduledAt)}` : '', zone: p.timezone || posting?.defaultTimezone || null, text: p.caption || '', firstComment: p.firstComment || '' }}
        title={title(p)}
        mark={markOf(p)}
        action={<button type="button" onClick={() => skip(p)} className={`${SOFT} !h-8 !px-3 !text-xs`}>{t(out(p) ? 'bulk.fix.in' : 'bulk.fix.out')}</button>}
        problem={phone ? null : problemOf(p, true)}
        networks={offered}
        assets={assets}
        dir={dir}
        library={library}
        xLimit={xLimit}
        slots={{ campaign: p.campaign, platforms: p.platforms, clientId: s.clientId, postId: p.id }}
        onSlot={passed(p) ? null : () => save(key, { at: 'next' })}
        settled={!saving[key]}
        dim={out(p)}
        prev={step(-1)}
        next={step(1)}
        onFix={(patch) => { if (!patch.networks || patch.networks.length) save(key, patch); else showToast({ kind: 'error', text: t('bulk.a.oneNetwork') }); }}
      />
    );
  };
  const row = (p) => {
    const key = draftKey(p);
    const open = openPost === p;
    const pic = fieldsOf(p).pictures[0] || null;
    const lanes = offlineOf(p);
    return (
      <ImportRow
        key={key}
        id={`row-${key}`}
        checked={can(p) && !out(p)}
        disabled={!can(p)}
        checkLabel={t('bulk.a.take', { n: list.indexOf(p) + 1 })}
        onCheck={() => skip(p)}
        open={open}
        onOpen={() => update((x) => ({ ...x, open: phone && open ? null : key }))}
        phone={phone}
        time={p.scheduledAt ? fmtTime(p.scheduledAt) : null}
        picture={pic}
        asset={pic?.file ? library.get(pic.file) : null}
        networks={p.platforms}
        meta={[p.scheduledAt ? fmtNumeric(p.scheduledAt) : null, several ? prettyCampaign(p.campaign) : null, lanes.length ? t('bulk.unconnected', { networks: lanes.map(nameOf).join(', ') }) : null].filter(Boolean).join(' · ')}
        text={p.caption}
        mark={markOf(p)}
        dim={out(p)}
        problem={problemOf(p, phone || !open)}
      >
        {open && phone ? fields(p) : null}
      </ImportRow>
    );
  };
  const n = go.length;
  return (
    <>
      <BulkHead title={t('bulk.agent')} file={files.length === 1 ? t('bulk.a.from', { file: files[0] }) : null}>
        <span className="flex-1 max-md:hidden" />
        {drawer}
        <span className="flex gap-2 max-md:basis-full">
          <button type="button" onClick={() => onClose(list.length)} className={SOFT}>{t('bulk.a.later')}</button>
          <button type="button" data-approve="" onClick={approve} disabled={!n || Boolean(busy)} aria-busy={Boolean(busy) || undefined} className={`${PRIMARY} max-md:flex-1`}>
            {busy ? <Loader2 size={15} className="motion-safe:animate-spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            {busy ? t('bulk.a.busy', { n: busy.done, all: busy.all }) : n ? tCount(t, 'bulk.a.approve', n) : t('bulk.a.none')}
          </button>
        </span>
      </BulkHead>
      {offline ? <OfflineLine onRetry={retry} /> : null}
      <div className="grid shrink-0 grow content-start items-start gap-3 md:grid-cols-[minmax(0,1fr)_24.5rem] xl:grid-cols-[minmax(0,1fr)_31.875rem]">
        <div className={`${PANEL} min-w-0 p-2 md:p-3 ${openPost && !phone ? '' : 'col-span-full'}`}>
          {list.length ? draftDays(list.slice(0, s.cap)).map((d) => <section key={d.key || 'none'}><DayHead at={d.at} t={t} /><ul className="space-y-0.5">{d.rows.map(row)}</ul></section>)
            : <div className="grid justify-items-center gap-2 px-4 py-14 text-center text-sm font-bold"><CircleCheck size={24} className="text-zinc-500" aria-hidden="true" />{t('bulk.a.empty')}</div>}
          <MoreRows shown={s.cap} all={list.length} onMore={() => update((x) => ({ ...x, cap: x.cap + 100 }))} />
        </div>
        {openPost && !phone ? fields(openPost) : null}
      </div>
    </>
  );
}
