// The one answer field (docs/ux/replies-frame.md A and S), the same in Radar and at a post: the last
// three saved texts and all of them, whom the answer goes to and where it is public, the text (kept
// per message in this browser), what went wrong, and Send. Send waits while a [word] is open or the
// text is longer than the network takes.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, ExternalLink, Loader2, Plus, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { saveSavedText, useSavedTexts } from '../../lib/api.js';
import { laneLabel } from '../../lib/failureCopy.js';
import { fmtInt, isAbsoluteHttpUrl } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import { itemKind } from '../../lib/replies.js';
import { idOf } from '../../lib/replyQueue.js';
import { answerRoom, gapsIn, insertSaved, whoWrote } from '../../lib/replyText.js';
import { setDraft, setSendState, useDraft, useSendState } from '../../lib/replyDrafts.js';
import { showToast } from '../AppToast.jsx';
import { LINE_AMBER, LINE_ROSE } from '../ClashLine.jsx';
import { FIELD_MULTILINE } from '../ui.jsx';
import InfoTip from '../ui/InfoTip.jsx';
import { TAP_TARGET_Y } from '../ui/recipes.js';
import { Tip } from '../ui/Tooltip.jsx';
import { LINE_BUTTON, MAIN_BUTTON, TEXT_LINK } from './ReplyParts.jsx';
import ReplyTexts from './ReplyTexts.jsx';

export const CHIP_BUTTON = `${TAP_TARGET_Y} inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-xl bg-zinc-200/60 px-3 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:text-zinc-200 dark:hover:bg-zinc-700/60 max-sm:h-11 max-lg:[@media(pointer:coarse)]:h-11`;
const SMALL = 'text-xs text-zinc-600 dark:text-zinc-400';

function Problem({ item, problem, busy, onAgain, onRetry, onThere, onDrop, onCopy, onNavigate, t }) {
  const lane = item.platform || item.lane;
  const name = laneLabel(lane);
  const url = [item.permalink, item.post?.permalink, item.ref?.url].find(isAbsoluteHttpUrl) || null;
  if (problem.kind === 'half') {
    return (
      <div role="alert" data-problem="half" className={LINE_AMBER}>
        <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-[1_1_11rem]">{t('replies.err.half', { lane: name })}</span>
        <span className="flex flex-wrap gap-1.5">
          {url ? <a href={url} target="_blank" rel="noopener noreferrer" className={LINE_BUTTON}><ExternalLink size={13} aria-hidden="true" />{t('replies.err.look', { lane: name })}</a> : null}
          <button type="button" onClick={onThere} disabled={busy} className={LINE_BUTTON}><Check size={13} aria-hidden="true" />{t('replies.err.there')}</button>
          <button type="button" onClick={onAgain} disabled={busy} className={LINE_BUTTON}>{t('replies.err.again')}</button>
        </span>
      </div>
    );
  }
  if (problem.kind === 'gone') {
    return (
      <div role="alert" data-problem="gone" className={LINE_ROSE}>
        <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-[1_1_11rem]">{t(['comment', 'reply'].includes(itemKind(item)) ? 'replies.err.goneComment' : 'replies.err.gone', { author: whoWrote(item, t) })}</span>
        <span className="flex flex-wrap gap-1.5">
          {onCopy ? <button type="button" onClick={onCopy} className={LINE_BUTTON}><Copy size={13} aria-hidden="true" />{t('replies.err.copy')}</button> : null}
          <button type="button" onClick={onDrop} disabled={busy} className={LINE_BUTTON}>{t('replies.err.drop')}</button>
        </span>
      </div>
    );
  }
  return (
    <div data-problem={problem.kind} className={LINE_ROSE}>
      <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
      <span role="alert" className="min-w-0 flex-[1_1_11rem]">{problem.text}</span>{problem.raw ? <InfoTip label={problem.raw} /> : null}
      {problem.reconnect
        ? <button type="button" onClick={() => onNavigate?.('setup', lane)} className={LINE_BUTTON}>{t('comments.inbox.reconnect')}</button>
        : <button type="button" onClick={onRetry} disabled={busy} className={LINE_BUTTON}><RefreshCw size={13} aria-hidden="true" />{t('approvals.blocker.retry')}</button>}
    </div>
  );
}

// `acts` = useReplyActs, `focus` = a number that changes when the cursor should go into the field.
// `onSent` runs when the message has left the ones that wait (sent, "It is there", removed).
export default function ReplyField({ item, project = null, acts, limits = {}, xMax = null, focus = 0, onSent, onNavigate, words = {}, foot = null, SendIcon = Send }) {
  const t = useT();
  const id = idOf(item, project);
  const client = item.clientId || project || null;
  const lane = item.platform || item.lane;
  const kind = itemKind(item);
  const text = useDraft(id);
  const { busy = false, problem: failed = null } = useSendState(id);
  // The engine remembers an answer without a confirmation, and a message that is gone.
  const problem = failed || (item.gone ? { kind: 'gone' } : item.unconfirmed ? { kind: 'half' } : null);
  const field = useRef(null);
  // What went wrong just now has to be seen, also when the keyboard or the page's edge covers it.
  const trouble = useRef(null);
  useEffect(() => { if (failed) trouble.current?.scrollIntoView?.({ block: 'nearest' }); }, [failed]);
  const at = useRef(null);
  const select = useRef(null);
  const fieldId = useId();
  const { data: saved } = useSavedTexts(true, client);
  const blocks = saved?.blocks;
  const hasTexts = Boolean(blocks?.length);
  // The three last used, in an order that stands still while this message is answered.
  const order = useRef(null);
  if (!order.current && blocks) order.current = blocks.slice(0, 3).map((b) => b.id);
  const last3 = useMemo(() => (order.current || []).map((k) => (blocks || []).find((b) => b.id === k)).filter(Boolean), [blocks]);
  const [asking, setAsking] = useState(false);

  // An unconfirmed answer whose text this browser does not hold comes back into the field.
  const lost = problem?.kind === 'half' && !text ? item.unconfirmed?.text : null;
  useEffect(() => { if (lost) setDraft(id, lost); }, [lost, id]);
  useEffect(() => { if (focus) { const el = field.current; el?.focus({ preventScroll: true }); el?.scrollIntoView?.({ block: 'nearest' }); if (el && at.current == null) el.setSelectionRange(el.value.length, el.value.length); } }, [focus]);
  useLayoutEffect(() => {
    if (!select.current || !field.current) return;
    field.current.focus({ preventScroll: true });
    field.current.setSelectionRange(...select.current);
    at.current = select.current;
    select.current = null;
  }, [text]);

  const room = answerRoom(lane, text, limits, xMax);
  const gaps = gapsIn(text, lane);
  const ready = Boolean(text.trim()) && !gaps.length && !room.over && !busy;
  const blocked = Boolean(problem) && problem.kind !== 'fail' && problem.kind !== 'off';
  const send = async (opts) => {
    if (!ready || (blocked && !opts?.again)) return;
    setAsking(false);
    if (await acts.send(item, text.trim(), opts)) onSent?.();
  };
  const put = (b) => {
    const r = insertSaved(text, at.current, b.text, item);
    select.current = r.select;
    setDraft(id, r.text);
    if (r.text === text) { field.current?.focus(); select.current = null; }
    if (!b.project) Promise.resolve(saveSavedText({ ...(client ? { clientId: client } : {}), id: b.id, used: true })).catch(() => {});
  };
  const toGap = () => { const g = gaps[0]; const from = text.indexOf(g); field.current?.focus(); field.current?.setSelectionRange(from, from + g.length); };
  const keep = (e) => { at.current = [e.target.selectionStart, e.target.selectionEnd]; };
  // `words` replaces what the field says when it is not an answer to a comment (a find, a question).
  const where = 'where' in words ? words.where : kind === 'radar-reply' ? t('replies.where.approvals') : kind === 'review' ? t('replies.where.review') : kind === 'event' ? t('replies.where.event') : t('replies.where.comment');
  const n = (x) => fmtInt(x);

  return (
    <div className="grid max-w-3xl gap-2" data-reply-field={item.commentId}>
      {/* Nothing saved yet: no button that opens an empty list. The first one is saved below. */}
      {hasTexts ? <div className="flex flex-wrap gap-1.5">
        {last3.map((b) => (
          <Tip key={b.id} label={String(b.text || '').slice(0, 160)}>
            <button type="button" onClick={() => put(b)} disabled={busy} className={CHIP_BUTTON}><span className="truncate">{b.name}</span></button>
          </Tip>
        ))}
        <ReplyTexts open={asking} onOpenChange={setAsking} client={client} draft={text} onUse={put}>
          <button type="button" className={CHIP_BUTTON}><ChevronDown size={13} aria-hidden="true" /><span className="sm:hidden">{t('replies.texts.short')}</span><span className="hidden sm:inline">{t('replies.texts.all')}</span></button>
        </ReplyTexts>
      </div> : null}
      <label htmlFor={fieldId} className="flex flex-wrap items-baseline gap-x-2 text-xs font-semibold">
        <span className={`min-w-0 break-words ${words.label ? 'font-medium text-zinc-600 dark:text-zinc-400' : ''}`}>{words.label || t('replies.answerTo', { author: whoWrote(item, t) })}</span>
        <span className="font-normal text-zinc-600 dark:text-zinc-400">{where}</span>
      </label>
      <textarea
        id={fieldId}
        ref={field}
        value={text}
        dir="auto"
        rows={3}
        readOnly={busy}
        placeholder={words.placeholder || t('replies.write')}
        onChange={(e) => { keep(e); setDraft(id, e.target.value); if (failed && (failed.kind === 'fail' || failed.kind === 'off')) setSendState(id, null); }}
        onSelect={keep}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) send(); } }}
        className={`${FIELD_MULTILINE} max-h-60 min-h-20 w-full resize-none leading-relaxed placeholder:text-zinc-600 dark:placeholder:text-zinc-400 [field-sizing:content] max-sm:text-base`}
      />
      {problem ? (
        <div ref={trouble}><Problem
          item={item}
          problem={problem}
          busy={busy}
          t={t}
          onNavigate={onNavigate}
          onRetry={() => send()}
          onAgain={() => send({ again: true })}
          onThere={async () => { if (await acts.there(item)) onSent?.(); }}
          onDrop={async () => { if (await acts.drop(item)) onSent?.(); }}
          onCopy={text ? () => Promise.resolve(navigator.clipboard?.writeText(text)).then(() => showToast({ text: t('replies.err.copied') }), () => { field.current?.focus(); field.current?.select(); }) : null}
        /></div>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {foot ? <span className="mr-auto max-sm:mr-0 max-sm:grid max-sm:flex-1">{foot}</span> : null}
        {blocks && !hasTexts && text.trim() && text !== words.suggested ? (
          <span className={foot ? 'max-sm:order-first max-sm:flex max-sm:basis-full max-sm:justify-end' : 'mr-auto'}><ReplyTexts open={asking} onOpenChange={setAsking} client={client} draft={text} onUse={put}>
            <button type="button" className={`${TEXT_LINK} max-sm:min-h-11`}><Plus size={13} aria-hidden="true" />{t('replies.texts.saveMine')}</button>
          </ReplyTexts></span>
        ) : null}
        {gaps.length ? (
          <button type="button" onClick={toGap} className={`${TAP_TARGET_Y} text-xs font-semibold text-amber-700 underline underline-offset-2 dark:text-amber-300`}>{t('replies.fillIn', { word: gaps[0] })}</button>
        ) : room.over ? (
          <span role="status" className="text-xs font-semibold text-rose-700 dark:text-rose-300">{t('replies.tooLong', { n: n(room.over), lane: laneLabel(lane) })}</span>
        ) : room.near ? (
          <span className={`${SMALL} tabular-nums`}>{t('replies.left', { n: n(room.max - room.length) })}</span>
        ) : null}
        <button type="button" onClick={() => send()} disabled={!ready || (Boolean(problem) && !problem.reconnect)} aria-busy={busy || undefined} className={`${MAIN_BUTTON} ${foot ? 'h-9 max-sm:flex-1 max-sm:justify-center' : 'h-8'}`}>
          {busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <SendIcon size={14} aria-hidden="true" />}
          {words.send || (kind === 'radar-reply' ? t('replies.toApprovals') : t('replies.send'))}
        </button>
      </div>
    </div>
  );
}
