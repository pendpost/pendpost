// open-lanes.mjs - one post, several networks, one engine each. An engine knows only its own
// network: it publishes a post with status "planned" and writes "posted" (or "scheduled", when the
// network holds the post until its time) as soon as ITS part is done. For a post with more networks
// that closed the post for all the others, and they skipped it without a word. So the scheduler puts
// the shared status right around each engine run; the ids say which network is done.
import { openPlatforms } from './plans.mjs';
import { mutatePlan } from './planWrite.mjs';
import { platformEnabled } from './mode.mjs';
import { getPosting } from './config.mjs';
import { nativeHolds } from './slots.mjs';

const find = (plan, postId) => (plan.posts || []).find((p) => p.id === postId);

// Before an engine runs for a network that still owes the post. Returns the status it found.
// "scheduled" is another network holding the post, so this one may go. "posted" is never opened here:
// settleAfterLane opened it already if that was right, so by now somebody closed it on purpose (the
// cloud's answer came in, or a network took the post and gave no id).
export async function openForLane(planAbs, postId) {
  let before = null;
  await mutatePlan(planAbs, (plan) => {
    const p = find(plan, postId);
    if (!p) return null;
    before = p.status;
    if (before === 'scheduled') p.status = 'planned';
    return p;
  });
  return before;
}

// After it ran: "posted" stands only when no enabled network is left. It is taken back only when THIS
// run closed the post and left an id for its own network. Without an id the post stays closed for
// all, or the same network could get it twice.
export async function settleAfterLane(planAbs, postId, { before, platforms, now = Date.now() }) {
  await mutatePlan(planAbs, (plan) => {
    const p = find(plan, postId);
    if (!p) return null;
    const left = openPlatforms(p);
    const open = left.filter((x) => platformEnabled(x, getPosting()));
    const done = platforms.some((x) => !left.includes(x));
    if (p.status === 'posted' && before !== 'posted' && open.length && done) {
      p.status = 'planned';
      delete p.postedAt;
    }
    // Before its time a network that holds the post reads "scheduled": a No finds it only then
    // (lib/native-held.mjs). Asked of the ids, so a crash between open and settle heals here too.
    if (p.status === 'planned' && Date.parse(p.scheduledAt || '') > now && (before === 'scheduled' || nativeHolds({ ...p, status: 'scheduled' }).length)) p.status = 'scheduled';
    return p;
  });
}
