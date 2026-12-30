// lost-held.mjs - a network that publishes on its own (YouTube, Mastodon, WordPress, Ghost) may
// hold a post whose answer was lost (lib/lost-answer.mjs). pendpost has no id for it, so a No, a
// new time or a delete would not reach it. This asks the network first and never sends:
//   found   the plan gets the id, and lib/native-settle.mjs or the caller's cancel does the rest
//   none    the mark goes
//   wait    the network did not say; asked again later
//   unsure  nobody can say: the owner is asked, like after any unconfirmed publish
// The usual next try looks by itself (sendOnce). This is for a post that gets no such try, or
// changed since: declined, edited, moved to another time, taken off the network.
import { networkName, unconfirmedSentence } from './lost-answer.mjs';
import { mutatePlan } from './planWrite.mjs';
import { PUBLISH_UNCONFIRMED, isUnconfirmedHold, openMarks } from './publish-hold.mjs';
import { RESTORED_CHECK } from './restored.mjs';

const FIELDS = { youtube: 'ytVideoId', mastodon: 'mastodonScheduledId', wordpress: 'wordpressPostId', ghost: 'ghostPostId' };
const TIMEOUT_MS = 120_000;
const SILENT_MS = 10 * 60_000;

// Hand-overs nobody confirmed. Empty once the post is out.
export const lostHolds = (post) => (post?.status === 'posted' ? [] : openMarks(post).filter((m) => FIELDS[m.lane] === m.field));
const asked = (post, lane) => isUnconfirmedHold(post.publishHold) && (post.publishHold.lane === lane || post.publishHold.code === RESTORED_CHECK);

// The ones the usual next try would not settle in time, and the owner was not asked about yet.
export const strayHolds = (post) => lostHolds(post).filter((m) => !asked(post, m.lane) && !(
  post.approval === 'approved' && post.editedSinceApproval !== true
  && (post.platforms || []).includes(m.lane) && (post.executionMode || 'fully-scheduled') === 'fully-scheduled'
  && (m.hash || null) === (post.approvedContentHash || null) && Date.parse(m.slot || '') === Date.parse(post.scheduledAt || '')));

// The read model's row for each (nativeOpen in lib/native-held.mjs).
export const strayRows = (post) => strayHolds(post).map((m) => ({
  platform: m.lane, id: null, work: 'look', state: 'held', error: m.error?.code || null, message: m.error?.message || null, nextAt: m.nextAt || null,
}));

// Ask about these marks. One row each: { lane, state, message }.
export async function lookAtLost({ absPlan, postId, marks, actor, retryAt = null }) {
  const { execScript, nativeScript } = await import('./writes.mjs');
  const rows = [];
  for (const { lane, field } of marks) {
    const { err, envelope, stderrTail } = await execScript(nativeScript(lane), ['look', '--plan', absPlan, '--only', postId, '--json', '--actor', actor], TIMEOUT_MS);
    const row = (envelope?.results || []).find((r) => r.action === 'look');
    const state = row?.ok ? row.state : 'wait';
    const why = String(row?.why || row?.errorMessage || envelope?.error || stderrTail || err?.message || 'no answer').trim().slice(0, 200);
    if (state === 'wait' || state === 'unsure') {
      await mutatePlan(absPlan, (plan) => {
        const p = (plan.posts || []).find((x) => x.id === postId);
        const mark = p?.publishSent?.[field];
        if (!mark) return null;
        if (state === 'unsure') {
          if (!isUnconfirmedHold(p.publishHold)) p.publishHold = { at: new Date().toISOString(), lane, code: PUBLISH_UNCONFIRMED, message: unconfirmedSentence(lane) };
          return p;
        }
        mark.tries = (mark.tries || 0) + 1;
        mark.error = { code: 'no_answer', message: why, since: mark.error?.since || new Date().toISOString() };
        if (retryAt) mark.nextAt = new Date(retryAt(p, mark.tries)).toISOString();
        return p;
      });
    }
    rows.push({ lane, state, message: state === 'unsure' ? unconfirmedSentence(lane)
      : state === 'wait' ? `${networkName(lane)} did not say whether it has this post (${why}). pendpost keeps asking.` : null });
  }
  return rows;
}

// Before the owner moves, parks or deletes a post: look first. Null = go on (read the post again,
// it may have an id now), otherwise the sentence to answer with. Asked once: when the owner does
// the same again after "look there", it goes through.
export async function lookFirst({ absPlan, post, actor, unsureIsFine = false }) {
  const marks = lostHolds(post);
  if (!marks.length) return null;
  const rows = await lookAtLost({ absPlan, postId: post.id, marks, actor });
  // A network that stays silent (the site is gone, the login is dead) must not keep the post forever.
  const silent = (r) => Date.now() - Date.parse(marks.find((m) => m.lane === r.lane).error?.since || '') > SILENT_MS;
  const open = rows.filter((r) => ((r.state === 'wait' && !silent(r)) || (r.state === 'unsure' && !unsureIsFine)) && !asked(post, r.lane));
  if (!open.length) return null;
  return open.map((r) => (r.state === 'wait'
    ? `${networkName(r.lane)} did not say whether it has this post. Nothing was changed, try again in a moment. If it still does not answer in 10 minutes, this goes through without it, and only a look there tells whether the post goes out.`
    : `${networkName(r.lane)} did not confirm whether this post went out, so it may be live there. Nothing was changed: look there first, then do this again.`)).join(' ');
}
