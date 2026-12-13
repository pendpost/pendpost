// retryPost - the ONE "Try again" a failure line or banner runs outside the post detail footer
// (the Needs you tray, the post detail's wait banner). It is the engine's documented retry verb:
// a reschedule to the post's OWN unchanged slot (lib/writes.mjs reschedulePost) clears the
// publish hold and the ride-out schedule. When the slot is already past, the post is fired at
// once through the per-post publish-due run, like the banner's Try again; a slot still ahead is
// left to the scheduler (a native lane hands off ahead of its slot on the next tick).
// `confirm` is the ui/confirm.jsx hook: a native-object mutation asks once (needs_confirm).
import { reschedulePost, runPublishDue } from './api.js';

export async function retryPost(post, { confirm, t, now = Date.now() } = {}) {
  const scope = post?.clientId ? [post.clientId] : [];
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
  if (Number.isFinite(due) && due <= now) {
    await runPublishDue({ campaign: post.campaign, postId: post.id, ...(post.clientId ? { clientId: post.clientId } : {}) });
    return { fired: true };
  }
  return { fired: false };
}
