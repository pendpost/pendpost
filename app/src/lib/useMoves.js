// Moving a post, one way everywhere: write the time (asking first when a platform already holds the
// post), say where it went, offer Undo for 10 seconds, and name a post it now collides with.
import { unconfirmedBody } from './confirmBody.js';
import { useQueryClient } from '@tanstack/react-query';
import { reschedulePost } from './api.js';
import { getMoveTargets, getNextSlot, keepBoth } from './slots.js';
import { useConfirm } from '../components/ui/confirm.jsx';
import { showToast } from '../components/AppToast.jsx';
import { useT } from './i18n.js';
import { fmtWhenIn } from './format.js';
import { humanizeAction } from './failureCopy.js';
import { clashSummary, clashesFor } from './clash.js';

export const UNDO_MS = 10_000;

// Undo never puts a post back on a time that is over: an approved one would go out at once.
export const canUndoTo = (post, iso) => Boolean(iso) && (Date.parse(iso) > Date.now() || post.approval !== 'approved');

export function useMoves() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const t = useT();

  const refresh = () => {
    for (const key of ['plans', 'slots', 'calendar']) queryClient.invalidateQueries({ queryKey: [key] });
  };

  // One time change. null = the owner said no to touching what a platform already holds.
  const writeTime = async (post, iso) => {
    const write = (sure) => (post.clientId ? reschedulePost(post.campaign, post.id, iso, sure, post.clientId) : sure ? reschedulePost(post.campaign, post.id, iso, true) : reschedulePost(post.campaign, post.id, iso));
    try {
      return await write(false);
    } catch (err) {
      if (err?.code !== 'needs_confirm') throw err;
      const ok = await confirm({
        title: t('postDetail.confirm.title'),
        // The Studio's own sentence: the server's needs_confirm line is English engine text.
        body: t(unconfirmedBody(err)),
        confirmLabel: t('postDetail.confirm.continue'),
        danger: true,
      });
      return ok ? write(true) : null;
    }
  };

  const failed = (err) => {
    const { text, raw } = humanizeAction(err, t, { fallbackKey: 'reschedule.failed.body' });
    showToast({ kind: 'error', text, raw });
  };

  // moves: [{ post, from }]
  const undo = async (moves) => {
    try {
      for (const { post, from } of moves) {
        if (!(await writeTime(post, from))) return; // eslint-disable-line no-await-in-loop
      }
      showToast({ text: moves.length === 1 ? t('cal.back', { at: fmtWhenIn(moves[0].from) }) : t('listBulk.label.movedBack') });
    } catch (err) {
      failed(err);
    } finally {
      refresh();
    }
  };

  const undoAction = (moves) => (moves.length && moves.every((m) => canUndoTo(m.post, m.from))
    ? { label: t('cal.undo'), onClick: () => { undo(moves); } }
    : null);

  // The toast after one move. A collision outranks the plain "moved": it offers the way out too.
  const sayMoved = (post, iso, result) => {
    const from = post.scheduledAt;
    const action = undoAction([{ post, from }]);
    const clash = clashSummary(clashesFor(result, post.id), post, t);
    showToast(clash
      ? { kind: 'ask', text: clash, action, more: { label: t('cal.next'), onClick: () => { moveNext({ ...post, scheduledAt: iso }, { forward: true, from }); } }, duration: UNDO_MS }
      : { text: t('cal.moved', { at: fmtWhenIn(iso) }), action, duration: UNDO_MS });
  };

  // To the next free slot; all parts of an X thread go together. `forward` looks after the post's
  // own time (the way out of a collision). `from`: this post was just moved, Undo goes back to there.
  async function moveNext(post, { forward = false, from = null } = {}) {
    try {
      const { moves } = await getMoveTargets({ posts: [{ campaign: post.campaign, postId: post.id }], mode: 'next', forward, clientId: post.clientId });
      if (!moves?.length) { showToast({ kind: 'error', text: t('cal.noSlot') }); return; }
      const done = [];
      for (const m of moves) {
        const part = { id: m.postId, campaign: m.campaign, clientId: post.clientId, approval: post.approval };
        if (!(await writeTime(part, m.scheduledAt))) break; // eslint-disable-line no-await-in-loop
        done.push({ post: part, from: (part.id === post.id && from) || m.from });
      }
      if (!done.length) return;
      showToast({ text: t(done.length > 1 ? 'cal.movedThread' : 'cal.moved', { at: fmtWhenIn(moves[0].scheduledAt) }), action: undoAction(done), duration: UNDO_MS });
    } catch (err) {
      failed(err);
    } finally {
      refresh();
    }
  }

  // Several posts to their next free slots, with one toast and one Undo. Resolves to how many moved.
  async function moveMany(posts) {
    const done = [];
    const met = [];
    let last = null;
    try {
      const { moves } = await getMoveTargets({ posts: posts.map((p) => ({ campaign: p.campaign, postId: p.id })), mode: 'next', clientId: posts[0].clientId });
      for (const m of moves) {
        const known = posts.find((p) => p.campaign === m.campaign && p.id === m.postId);
        const part = known || { id: m.postId, campaign: m.campaign, clientId: posts[0].clientId, approval: 'approved' };
        const result = await writeTime(part, m.scheduledAt); // eslint-disable-line no-await-in-loop
        if (!result) continue;
        done.push({ post: part, from: m.from });
        if (clashesFor(result, part.id).length) met.push({ ...part, scheduledAt: m.scheduledAt });
        if (!last || m.scheduledAt > last) last = m.scheduledAt;
      }
      // Somebody took a slot in the meantime: on to the next free one. Asked again first, since the
      // other post may have been one of these and is gone by now.
      for (const post of met) {
        const { clash, at } = await getNextSlot({ campaign: post.campaign, postId: post.id, after: post.scheduledAt, clientId: post.clientId }); // eslint-disable-line no-await-in-loop
        if (!clash?.length || !at || !(await writeTime(post, at))) continue; // eslint-disable-line no-await-in-loop
        if (at > last) last = at;
      }
      if (!done.length && !moves.length) showToast({ kind: 'error', text: t('cal.noSlot') });
    } catch (err) {
      failed(err);
      if (!done.length) return 0;
    } finally {
      refresh();
    }
    if (done.length) showToast({ text: done.length === 1 ? t('cal.moved', { at: fmtWhenIn(last) }) : t('cal.movedMany', { n: done.length, at: fmtWhenIn(last) }), action: undoAction(done), duration: UNDO_MS });
    return done.length;
  }

  // To a time he took from a suggestion.
  async function moveTo(post, iso) {
    try {
      const result = await writeTime(post, iso);
      if (result) sayMoved(post, iso, result);
    } catch (err) {
      failed(err);
    } finally {
      refresh();
    }
  }

  // "Keep both": quiet until one of these posts moves.
  const keep = async (post, clashes) => {
    try {
      for (const c of clashes) await keepBoth(post, { campaign: c.campaign, postId: c.postId }); // eslint-disable-line no-await-in-loop
      showToast({ text: t(clashes.length > 1 ? 'cal.keptAll' : 'cal.kept') });
    } catch (err) {
      failed(err);
    } finally {
      refresh();
    }
  };

  return { writeTime, sayMoved, moveNext, moveMany, moveTo, keep, undo, undoAction, refresh };
}
