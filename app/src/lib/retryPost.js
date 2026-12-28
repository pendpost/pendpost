// retryPost - the ONE "Try again" a failure line or banner runs outside the post detail footer
// (the Needs you tray, the post detail's wait banner). It is the engine's documented retry verb:
// a reschedule to the post's OWN unchanged slot (lib/writes.mjs reschedulePost) clears the
// publish hold and the ride-out schedule, then the per-post publish-due run tries it right away.
// A post whose lane only fires at its slot is simply back on plan: the run leaves it alone.
// The answer is what HAPPENED, never "pendpost tries again on its own" (owner, 28.12.2026):
//   { kind: 'published' | 'uploaded' | 'paced' | 'planned' | 'queued' | 'waiting' | 'failed', ... }
// `confirm` is the ui/confirm.jsx hook: a native-object mutation asks once (needs_confirm).
import { reschedulePost, runPublishDue } from './api.js';
import { publishRunOutcome, fmtSoon } from './format.js';
import { humanizeFailure, laneLabel } from './failureCopy.js';

const scopeOf = (post) => (post?.clientId ? [post.clientId] : []);

export async function retryPost(post, { confirm, t, now = Date.now() } = {}) {
  const scope = scopeOf(post);
  try {
    await reschedulePost(post.campaign, post.id, post.scheduledAt, false, ...scope);
  } catch (err) {
    if (err?.code !== 'needs_confirm' || typeof confirm !== 'function') throw err;
    const bodyKey = err?.error === 'publish_unconfirmed' ? 'reschedule.confirm.unconfirmedBody' : 'reschedule.confirm.body';
    const ok = await confirm({ title: t('postDetail.confirm.title'), body: t(bodyKey), confirmLabel: t('postDetail.confirm.continue'), danger: true });
    if (!ok) throw { canceled: true };
    await reschedulePost(post.campaign, post.id, post.scheduledAt, true, ...scope);
  }
  const due = Date.parse(post.scheduledAt || '');
  const ahead = Number.isFinite(due) && due > now;
  const base = { slot: post.scheduledAt, lane: post.platforms?.[0] || null };
  let res;
  try {
    res = await runPublishDue({ campaign: post.campaign, postId: post.id, ...(post.clientId ? { clientId: post.clientId } : {}) });
  } catch (err) {
    // The scheduler is mid-run: the hold is cleared, so its next pass (every minute) takes it.
    if (err?.code === 'in_flight') return { kind: 'queued', ...base };
    throw err;
  }
  const out = publishRunOutcome(res, post.id);
  if (out.failure) return { kind: 'failed', ...base, failure: out.failure };
  if (out.fired) return { kind: ahead ? 'uploaded' : 'published', ...base, lane: out.rows.find((r) => r.ok)?.lane || base.lane };
  if (out.paced) return { kind: 'paced', ...base, retryAt: out.paced.retryAt, cap: out.paced.cap };
  if (out.cloudWait) return { kind: 'waiting', ...base, textKey: 'postDetail.publishNow.cloudClaimWait' };
  if (out.held) return { kind: 'waiting', ...base, textKey: 'postDetail.publishNow.cloudHeld' };
  if (out.halted) return { kind: 'waiting', ...base, textKey: 'postDetail.publishNow.laneHalted' };
  return { kind: ahead ? 'planned' : 'queued', ...base };
}

// Several posts parked on the SAME cause before their slots (the tray's one line for them): each
// hold is cleared, and the scheduler's next pass uploads them, nearest slot first. One post that
// cannot be released never stops the others.
export async function releasePosts(posts) {
  let released = 0;
  let error = null;
  for (const post of posts) {
    try {
      await reschedulePost(post.campaign, post.id, post.scheduledAt, false, ...scopeOf(post)); // eslint-disable-line no-await-in-loop
      released += 1;
    } catch (err) {
      error = error || err;
    }
  }
  if (!released && error) throw error;
  return { released, left: posts.length - released, error };
}

// The toast of a retry outcome: the result and, when it is not out yet, the time it will be.
export function retryToast(res, t) {
  const lane = laneLabel(res.lane) || t('failure.platform');
  const slot = fmtSoon(res.slot);
  switch (res.kind) {
    case 'published': return { kind: 'success', text: t('tray.retry.published', { lane }) };
    case 'uploaded': return { kind: 'success', text: t('tray.retry.uploaded', { lane, slot }) };
    case 'planned': return { kind: 'success', text: t('tray.retry.planned', { slot }) };
    case 'paced': return { text: Date.parse(res.retryAt || '') < Date.parse(res.slot || '') ? t('tray.retry.paced', { lane, when: fmtSoon(res.retryAt), slot }) : t('tray.retry.pacedSoon', { lane, slot }) };
    case 'queued': return { text: t('tray.retry.queued') };
    case 'waiting': return { kind: 'error', text: t(res.textKey) };
    default: {
      const plain = humanizeFailure(res.failure, t);
      return { kind: 'error', text: { text: t('postDetail.publishNow.failedReason', { reason: plain.text }), raw: plain.raw } };
    }
  }
}
