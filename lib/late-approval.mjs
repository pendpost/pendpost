// Approving a late post (owner decision 19.11.2026, P1).
//
// On 19.11.2026 a LinkedIn post was approved 3 h 47 min after its slot, and the scheduler
// sent it 44 s later without a word. Approving a post whose slot has passed is now a
// decision with three answers, set per project in posting.lateApproval:
//   - 'ask' (the default): the approve is refused with code late_choice until the caller
//     says which one it wants. The Studio turns the refusal into a small inline choice;
//     an agent relays it to the owner and calls approve_post again with `late`.
//   - 'now': approve and keep the past slot, so the scheduler sends it on its next tick.
//   - 'next-slot': approve and move the post to the next free slot (lib/slots.mjs).
// An explicit `late` on the call always wins over the setting. Exception: a post a platform
// already holds as natively scheduled never moves here (setApproval): the refusal then offers
// only 'now', with nextSlot null, whatever the setting or the caller.
//
// Pure: no I/O, no config reads. lib/writes.mjs setApproval is the one caller.

export const LATE_APPROVAL_VALUES = Object.freeze(['ask', 'now', 'next-slot']);
export const LATE_CHOICES = Object.freeze(['now', 'next-slot']);
export const LATE_APPROVAL_DEFAULT = 'ask';

// A slot that passed less than a minute ago is not "late": the scheduler ticks every 60 s,
// so an approve right at the slot lands on time anyway and should never ask.
export const LATE_TOLERANCE_MS = 60_000;

// The posts whose slot is part of the question. A Radar reply keeps its own contract
// (lib/writes.mjs setApproval moves a late reply to 5 minutes after the approval), a
// parked post has no due clock, and a posted post is done.
export function lateMinutes(post, now = Date.now()) {
  if (!post || post.radarReplyTo) return 0;
  if (post.status === 'posted') return 0;
  if (post.executionMode && post.executionMode !== 'fully-scheduled') return 0;
  const due = Date.parse(post.scheduledAt || '');
  if (!Number.isFinite(due)) return 0;
  const late = now - due;
  return late > LATE_TOLERANCE_MS ? Math.round(late / 60_000) : 0;
}

export function isLateApproval(post, now = Date.now()) {
  return lateMinutes(post, now) > 0;
}

// Which answer applies. `explicit` is the call's own `late` ('now' | 'next-slot' | null),
// `setting` is posting.lateApproval, `interactive` is false for a caller that cannot answer
// a question (the auto-approve policy, a client signing through the review link): those
// never get the refusal, and 'ask' resolves to 'next-slot' for them, so nothing they
// approve can go out late without a person choosing it. Returns 'now' | 'next-slot' | 'ask'.
export function resolveLateChoice({ explicit = null, setting = LATE_APPROVAL_DEFAULT, interactive = true } = {}) {
  if (LATE_CHOICES.includes(explicit)) return explicit;
  const s = LATE_APPROVAL_VALUES.includes(setting) ? setting : LATE_APPROVAL_DEFAULT;
  if (s === 'ask' && !interactive) return 'next-slot';
  return s;
}

// ---------- an approved post that would go out late ----------
//
// The question above guards the APPROVE. This half guards the SEND: a post approved in good
// time that could not go out (no login, a credential hold, the machine off, the cloud down)
// must not fire on the first tick that can, days or weeks later. The scheduler asks
// lateSendMinutes just before it would dispatch, and past the grace it follows the same
// posting.lateApproval setting (lib/writes.mjs holdLateApproved).

// The grace is not a setting of its own. It is the longer of the two the owner already has,
// overdueGraceSeconds (how long past the slot still reads as on time) and slotSlipMinutes (how
// far a slot may give), and never below LATE_SEND_GRACE_MIN_MS: the cloud parks a
// job it missed after 15 minutes, the local backstop waits another 20 after the handoff, and
// one engine run may take 10, so anything shorter would ask about posts that are on their way. Never above LATE_SEND_GRACE_MAX_MS, the same 3 hours
// the engine rides out a platform's bad spell (lib/publish-hold.mjs).
export const LATE_SEND_GRACE_MIN_MS = 45 * 60_000;
export const LATE_SEND_GRACE_MAX_MS = 3 * 60 * 60_000;

export function lateSendGraceMs({ overdueGraceSeconds = null, slotSlipMinutes = null } = {}) {
  const wanted = Math.max((Number(overdueGraceSeconds) || 0) * 1000, (Number(slotSlipMinutes) || 0) * 60_000);
  return Math.min(LATE_SEND_GRACE_MAX_MS, Math.max(LATE_SEND_GRACE_MIN_MS, wanted));
}

// "Send it now" answered by a person (approve with late "now", Try again) stays valid this long:
// pendpost itself may hold the post meanwhile (the YouTube upload cap, an X credits halt), and
// asking again would throw the answer away. Not for ever: days later it is a new question.
export const LATE_ANSWER_MS = 24 * 60 * 60_000;
// The last retry of a bad spell: it starts within the shortest grace after the slot, rides for
// 3 hours, and its final step waits up to 30 minutes (lib/publish-hold.mjs).
const LATE_RETRY_MAX_MS = LATE_SEND_GRACE_MAX_MS + LATE_SEND_GRACE_MIN_MS + 30 * 60_000;
// A stamp a little ahead of `now` was written while this run was under way, or by a clock that
// is slightly off. It is the newest decision there is.
const STAMP_SKEW_MS = 5 * 60_000;

// How many minutes late this approved post would go out if it were sent now, 0 while it is
// inside the grace. The clock runs from the last moment somebody decided the time: the slot,
// an approval given after it, a reschedule onto an old slot ("Try again", slotConfirmedAt), or
// the next step of a retry. The retry is measured against that decision, never against its own
// firstAt: publishRetry is one slot per post, so two failing lanes keep restarting it. A retry
// nobody was awake for does not count, nor does the 24-hour YouTube upload-limit wait (kind).
export function lateSendMinutes(post, { now = Date.now(), graceMs = LATE_SEND_GRACE_MIN_MS } = {}) {
  const due = Date.parse(post?.scheduledAt || '');
  if (!Number.isFinite(due) || due > now) return 0;
  let from = due;
  const take = (iso) => {
    const t = Date.parse(iso || '');
    if (Number.isFinite(t) && t <= now + STAMP_SKEW_MS) from = Math.max(from, t);
  };
  take(post.approvalAt);
  take(post.slotConfirmedAt);
  if (Date.parse(post.lateAcceptedAt || '') > now - LATE_ANSWER_MS) return 0;
  const retry = post.publishRetry;
  if (retry && !retry.kind && Date.parse(retry.nextAt || '') - from <= LATE_RETRY_MAX_MS) take(retry.nextAt);
  return now - from > graceMs ? Math.round((now - due) / 60_000) : 0;
}

// The same question with the project's settings applied: 0 also when the owner chose 'now'.
// Every path that can send an old post reads this one function (the scheduler's dispatch, the
// cloud push, the stale-held handoff and the cloud retry), so none of them can disagree.
export function lateSendBlocked(post, posting = {}, { now = Date.now(), graceMs = null } = {}) {
  if (resolveLateChoice({ setting: posting.lateApproval }) === 'now') return 0;
  return lateSendMinutes(post, { now, graceMs: graceMs ?? lateSendGraceMs(posting) });
}
