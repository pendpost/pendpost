// What a network holds, against what the owner decided.
//
// YouTube, Mastodon, WordPress and Ghost (and an older Facebook post) get an approved post ahead
// of its time and publish it on their own, whatever the plan says later. So a decline, an edit or
// a new approval has to reach them too. This file is the rule, with no I/O: which version a
// network holds, and what is owed there. lib/native-settle.mjs does the work.
//
// post.nativeHeld[lane] = one record per network object, valid only while `id` is still the
// object the post points at:
//   id        the platform object
//   hash      the approved version it carries (postContentHash), null when nobody knows
//   content   that version's fields, kept while it differs from the plan
//   dirty     its cover was changed, which no content hash shows
//   state     'parked'    a YouTube video that lost its publish time: private, goes nowhere
//             'sending'   YouTube is being given the time: it may have it, whatever the answer was
//             'published' it went out before it could be taken back
//             'current'   updated in place, carries `hash`
//   cancelAt  a cancel was sent, its answer is not recorded yet
//   error, tries, nextAt   the network did not answer or refused; it is asked again at nextAt
import { POST_CONTENT_FIELDS, postContentHash } from './plans.mjs';
import { nativeHolds } from './slots.mjs';
import { strayRows } from './lost-held.mjs';

// The fields a held version is made of, for a swap back (lib/native-settle.mjs).
export const isHeldField = (f) => POST_CONTENT_FIELDS.includes(f) || f === 'madeForKids' || f === 'language';
export const snapshot = (post) => structuredClone(Object.fromEntries(Object.keys(post).filter(isHeldField)
  .filter((f) => post[f] !== undefined).map((f) => [f, post[f]])));

export function heldRecord(post, hold) {
  const rec = post?.nativeHeld?.[hold.lane];
  return rec && rec.id === String(hold.id) ? rec : null;
}

// The approved version this object was made from: the record, else the signed authorization the
// scheduler wrote just before the hand-over (lib/receipts.mjs).
function heldHash(post, hold) {
  const rec = heldRecord(post, hold);
  if (rec) return rec.hash;
  return post?.attestation?.[hold.lane]?.payload?.approvedHash || null;
}

// Remember what each network holds, in the same plan write that changes the post. `before` is the
// post as it was. The first record of an object wins: later edits are further from what it holds.
export function noteNativeHeld(post, before = post, { dirty = false } = {}) {
  for (const hold of nativeHolds(before)) {
    let rec = heldRecord(post, hold);
    if (!rec) {
      const now = postContentHash(before);
      const approved = before.approval === 'approved' && before.editedSinceApproval !== true;
      const hash = heldHash(before, hold) || before.approvedContentHash || before.legacyBaselineHash || (approved ? now : null);
      const content = hash === now ? snapshot(before) : null;
      rec = { id: String(hold.id), hash, content };
      post.nativeHeld = { ...(post.nativeHeld || {}), [hold.lane]: rec };
    } else if (rec.state === 'current') {
      // Updated in place earlier, so it holds the version that is about to change.
      rec.content = snapshot(before);
      delete rec.state;
    }
    if (dirty) rec.dirty = true;
  }
}

export function forgetNativeHeld(post, lane) {
  if (!post.nativeHeld) return;
  delete post.nativeHeld[lane];
  if (!Object.keys(post.nativeHeld).length) delete post.nativeHeld;
}

// Drop the records that say nothing any more: the approved version is what the network holds.
export function tidyNativeHeld(post) {
  const holds = nativeHolds(post);
  for (const [lane, rec] of Object.entries(post.nativeHeld || {})) {
    if (rec.state === 'published' || rec.state === 'current') continue;
    const hold = holds.find((h) => h.lane === lane);
    if (!hold || heldRecord(post, hold) !== rec || (!rec.state && nativeWork(post, hold) === null)) forgetNativeHeld(post, lane);
  }
}

// What is owed on a network for this object:
//   'withdraw'  it holds something that is not approved
//   'replace'   the post is approved, but in another version than the one it holds
//   'send'      the approved version has to go back on the schedule (a parked YouTube video)
//   null        nothing
export function nativeWork(post, hold) {
  if (post.status === 'posted') return null;
  const rec = heldRecord(post, hold);
  const parked = rec?.state === 'parked';
  // Taken off the post: a parked video is let go too, so the other networks can go on.
  if (!(post.platforms || []).includes(hold.lane)) return 'withdraw';
  if (post.approval !== 'approved' || post.editedSinceApproval === true) return parked ? null : 'withdraw';
  if (parked || rec?.state === 'sending') return 'send';
  if (rec?.dirty) return 'replace';
  const hash = heldHash(post, hold);
  return hash && post.approvedContentHash && hash !== post.approvedContentHash ? 'replace' : null;
}

// The read model's view (lib/plans.mjs): what is still open on a network, and what went out there
// before it could be stopped. null when there is nothing to say.
export function nativeOpen(post) {
  const rows = nativeHolds(post).flatMap((hold) => {
    const work = nativeWork(post, hold);
    const rec = heldRecord(post, hold);
    if (!work && rec?.state !== 'parked') return [];
    return [{ platform: hold.lane, id: String(hold.id), work, state: rec?.state === 'parked' ? 'parked' : 'held', error: rec?.error?.code || null, message: rec?.error?.message || null, nextAt: rec?.nextAt || null }];
  });
  for (const [platform, rec] of Object.entries(post.nativeHeld || {})) {
    if (rec?.state === 'published') rows.push({ platform, id: rec.id, work: null, state: 'published', error: null, message: null, permalink: rec.permalink || null });
  }
  // Sent there, never confirmed, and changed since.
  rows.push(...strayRows(post));
  return rows.length ? rows : null;
}
