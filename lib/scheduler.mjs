// scheduler.mjs - the in-process publish scheduler (Phase B).
//
// One mechanism, no job queue: a self-rescheduling setTimeout tick walks the
// active campaigns and spawns the publish ENGINES per due post with --only
// (scripts/meta-social.mjs publish-due, linkedin-social.mjs publish-due,
// yt-social.mjs schedule). This module never writes plan files itself - the
// engines own their publish-result fields and save with lock + field-merge.
//
// Persistence: state.scheduler.enabled survives restarts (bootScheduler);
// state.activity is the capped audit feed both faces read.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { REPO_ROOT, logLine } from './util.mjs';
import { activeRoot, withClient, boundRoot } from './context.mjs';
import { clientRoot, activeProjectIds, activeClientId, readRegistry } from './multi-client.mjs';
import { loadPlanStore, PLATFORM_ID_FIELDS } from './plans.mjs';
import { openForLane, settleAfterLane } from './open-lanes.mjs';
import { buildPublishJob } from './publish-job.mjs';
import { loadState, saveState, isMetaBlocked, isLaneBlocked, getLaneBlock, recordLaneBlock } from './state.mjs';
import { captionLintFindings } from './lint.mjs';
import { laneMediaReady } from './li-document.mjs';
import { staysOnThisMac } from './network-betas.mjs';
import { FACEBOOK_TYPES, storyLanesOwed, cloudSendsOwnTexts, isFacebookText } from './capabilities.mjs';
import { resolveEnginePath, platformEnabled, resolveMode, isMockPlatformId } from './mode.mjs';
import { holdStops, isUnconfirmedHold, pendingLane, recordAttempt, uploadLimitHoldExpired } from './publish-hold.mjs';
import { mutatePlan } from './planWrite.mjs';
import { getPosting, postingConfigError } from './config.mjs';
import { cloudEnabledForActive, cloudConnectedForActive } from './cloud-config.mjs';
import { relativeError, yieldsTo, restoredHeld, restoredHoldError } from './restored.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { lateSendBlocked, LATE_SEND_GRACE_MAX_MS } from './late-approval.mjs';
import { demoPublishBlocked } from './demo.mjs';
import { planYoutubeUploads, youtubeUploadTimes, youtubeUploadCap } from './youtube-pacing.mjs';

const TICK_MS = 60_000;
export const ACTIVITY_CAP = 500;
// Exported so the optional cloud push (lib/cloud-client.mjs) stamps the publish-job
// envelope's engine.command / engine.timeoutMs from the SAME table the local
// dispatcher uses - the contract requires them verbatim from ENGINES, so this
// keeps the seam from forking.
export const ENGINES = {
  meta: { script: 'scripts/meta-social.mjs', command: 'publish-due', timeoutMs: 300_000 },
  linkedin: { script: 'scripts/linkedin-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  x: { script: 'scripts/x-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  youtube: { script: 'scripts/yt-social.mjs', command: 'schedule', timeoutMs: 600_000 },
  // Recovery lane: flip a private-overdue scheduled video public (no re-upload).
  // LOCAL-ONLY BY DESIGN, not a pending TODO: release hits the same CASA-gated YouTube
  // Data API as the youtube lane, which the managed cloud is gated out of (pendpost-cloud
  // enabled-platforms.ts). Owed by lanesFor, never the shared lanesOwed, so the cloud push
  // contract is untouched; a private-overdue video is recovered on the next LOCAL tick.
  // Cheap (one videos.update), so a tight timeout.
  'youtube-release': { script: 'scripts/yt-social.mjs', command: 'release', timeoutMs: 120_000 },
  // Spec 45: the Radar reply-to-external lane for YouTube. A radar reply is a due-now,
  // media-less top-level COMMENT on an EXTERNAL video (commentThreads.insert) - it cannot ride
  // the native `youtube` lane above, which fires BEFORE due to hand off a video UPLOAD. So it
  // gets its own command (publish-radar). LOCAL-ONLY like youtube-release (the cloud never
  // fires Radar replies): owed by lanesFor for a radarReplyTo youtube post at/after due, never
  // by the shared lanesOwed, so the cloud push contract is untouched. reddit/mastodon/x radar
  // replies ride their EXISTING publish lanes; only YouTube (native-scheduled) needs this.
  'youtube-reply': { script: 'scripts/yt-social.mjs', command: 'publish-radar', timeoutMs: 120_000 },
  telegram: { script: 'scripts/telegram-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  discord: { script: 'scripts/discord-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  reddit: { script: 'scripts/reddit-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  // Spec 17: bumped from 180_000 - a native video pin's register+S3-upload+poll
  // can exceed the base lane budget (mirrors the blog lanes' media-upload
  // rationale above). Additive; not a CLOUD_LANES change (pinterest stays local_only).
  pinterest: { script: 'scripts/pinterest-social.mjs', command: 'publish-due', timeoutMs: 300_000 },
  tiktok: { script: 'scripts/tiktok-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  // mastodon/wordpress/ghost schedule NATIVELY ahead of due (owner decision
  // 2026-07-05, the yt model): the platform's own scheduler fires them, so they
  // survive this machine being off without pendpost-cloud. Each engine's
  // `schedule` also covers the late-approval case (past due -> publish now).
    // E2: raised from 180s for a 4-slide album. Each slide can poll up to the 60s
  // media cap, so four of them can exceed 180s; wordpress and ghost already set the
  // 300s precedent for a lane that uploads more than one thing.
  mastodon: { script: 'scripts/mastodon-social.mjs', command: 'schedule', timeoutMs: 300_000 },
  // The blog lanes upload a featured/hero image before the post itself, so they
  // get the meta-lane media budget (300s), not the 180s text-lane budget.
  wordpress: { script: 'scripts/wordpress-social.mjs', command: 'schedule', timeoutMs: 300_000 },
  ghost: { script: 'scripts/ghost-social.mjs', command: 'schedule', timeoutMs: 300_000 },
  // Recovery lanes for the native trio, mirroring youtube-release (each is one
  // cheap read + at most one status flip, hence the tight timeouts). LOCAL-ONLY
  // like youtube-release: owed by lanesFor, never the shared lanesOwed.
  //   mastodon-resolve: the fired queue entry mints a NEW status id - record it
  //   (or cancel + republish a queue entry the instance provably never fired).
  'mastodon-resolve': { script: 'scripts/mastodon-social.mjs', command: 'resolve', timeoutMs: 120_000 },
  //   wordpress-release: wp-cron only runs on site traffic, so a low-traffic
  //   site leaves a post 'future' past its date - flip it live.
  'wordpress-release': { script: 'scripts/wordpress-social.mjs', command: 'release', timeoutMs: 120_000 },
  //   ghost-release: the site was down at the publish minute - flip it live
  //   (the newsletter attached at schedule time rides along).
  'ghost-release': { script: 'scripts/ghost-social.mjs', command: 'release', timeoutMs: 120_000 },
  nostr: { script: 'scripts/nostr-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  // Spec 33 flip: the Radar reply-to-external lane for nostr. A radar reply is a due-now
  // kind-1 with NIP-10 e/p tags answering an EXTERNAL note - it cannot ride the native
  // `nostr` lane above, which is a CLOUD lane firing OWN notes. So it gets its own command
  // (publish-radar), LOCAL-ONLY like youtube-reply (the cloud never fires Radar replies):
  // owed by lanesFor for a radarReplyTo nostr post at/after due, never by the shared
  // lanesOwed, so the cloud push contract is untouched.
  'nostr-reply': { script: 'scripts/nostr-social.mjs', command: 'publish-radar', timeoutMs: 120_000 },
  gbp: { script: 'scripts/gbp-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
  // Replies from Radar (spec 34) and, with posting.beta.blueskyPosts, posts of its own
  // (lanesOwed). LOCAL-ONLY: NOT in CLOUD_LANES, the cloud has no engine for either. reddit/mastodon reply-to-external ride their EXISTING publish lanes above.
  bluesky: { script: 'scripts/bluesky-social.mjs', command: 'publish-due', timeoutMs: 180_000 },
};

// The lanes the managed cloud fires - the documented mirror of pendpost-cloud's
// ENABLED_LANES (packages/shared/src/enabled-platforms.ts); keep the two in sync.
// Every other ENGINES lane is LOCAL-ONLY: the cloud never fires it, so a
// cloud-managed brand still runs those lanes on the normal local schedule (the
// old early-return stranded them). A lane goes in ONLY once its engine runs in
// cloud prod (cloud-first, core-second): listing it early defers posts to a
// runtime that skips them as lane_disabled, so they fire NOWHERE - exactly how
// 'bluesky' (a contract-reserved lane with no engine on either side) once
// black-holed approved bluesky posts.
// telegram/discord/nostr were added 2026-07-05 AFTER the cloud shipped their
// engines to prod (Fly v46; GET /v1/capabilities lists them under cloudLanes) and
// the vault-ingest path (below in cloud-client's PLATFORM_TOKEN_SOURCES) learned to
// seal their credentials. The native lanes (youtube/mastodon/wordpress/ghost) never
// need the cloud - the platform's own scheduler fires them (pendpost-cloud classifies
// them 'native'). pinterest/gbp/reddit/tiktok stay LOCAL-ONLY (classified local_only).
export const CLOUD_LANES = Object.freeze(['meta', 'linkedin', 'x', 'telegram', 'discord', 'nostr']);

// Cloud-managed liveness backstop: a cloud-lane post overdue past this grace that the
// cloud has provably NOT fired (reconcile ran first; the post is still unposted) is
// fired LOCALLY, so an always-on brand can never silently miss a post again (the
// Jun/Jul incident: every signal green, zero posts fired). The grace anchors on
// max(scheduledAt, first push-ack) so a freshly-connected backlog gives the cloud its
// window before local steps in. DELIBERATELY above the cloud's 15-min staleness hold
// (pendpost-cloud worker contract) and the pendpost_health 10-min overdue alert: warn
// at 10, cloud stops auto-firing at 15, local backstop fires at 20 - never overlapping.
const CLOUD_BACKSTOP_GRACE_MS = 20 * 60_000;
// A reconciled cloud failure whose message matches this is a MEDIA-FETCH fault: the
// cloud worker could not pull the render from object storage (its GET/HEAD 404s -
// pendpost-cloud storage/tigris.ts "media get failed"/"media head failed"). Re-firing
// the SAME job never self-heals it, so the local backstop below fires WITHOUT waiting
// the full grace (the object-store byte-fetch is a definitive "the cloud cannot
// deliver this"). Only the byte lanes (x/telegram/discord/nostr) pull bytes from the
// store; the URL lanes hand a public URL to the platform and fail differently, so this
// string self-scopes the bypass to lanes the LOCAL render on disk can always serve.
const MEDIA_FETCH_FAILURE = /media (?:get|head) failed/i;

// Neon-economy gate. The cloud API is Neon-backed and its compute suspends after ~5 min idle, so a
// fixed 60s poll keeps it warm 24/7 and burns the CU-hour quota. Poll ONLY when there is real cloud
// work. Pure + zero-network: `pending`/`overdue`/`failed` are cloudSyncStatus counts (an always-on
// brand); `inFlight` is the connected-but-paused brand's pushed-but-unreconciled marker. Idle ->
// false -> the three unconditional calls (health/reconcile/subscription) are skipped, so Neon
// suspends. Extends the existing self-guard-on-empty pattern (push/remediate/retrigger already
// skip the network when there is nothing to do) to the calls that fired every tick regardless.
export function hasCloudWork({ pending = 0, overdue = 0, failed = 0, inFlight = false } = {}) {
  return Boolean(inFlight) || ((Number(pending) || 0) + (Number(overdue) || 0) + (Number(failed) || 0)) > 0;
}

// The one exception to "idle makes zero cloud calls": while state.cloudContact says the
// cloud's worker is wedged (workerStale), an idle tick still sends one /v1/health ping so the
// flag can CLEAR once the worker recovers - cloudHealthPing is its only writer and otherwise
// runs only on a tick with work, so an idle brand kept the amber warning forever. Throttled
// to once per WORKER_RECHECK_INTERVAL_MS, measured from the later of the last successful
// check (workerCheckedAt) and the last attempt (lastAttemptMs, in memory, so an unreachable
// cloud that stamps nothing is not hit every tick). A healthy worker never pings while idle,
// so the Neon compute still suspends. Pure; the caller tracks lastAttemptMs per client.
export const WORKER_RECHECK_INTERVAL_MS = 5 * 60_000;
export function idleWorkerRecheckDue(state, lastAttemptMs = 0, now = Date.now()) {
  const c = state && state.cloudContact;
  if (!c || c.workerStale !== true) return false;
  const checkedMs = Date.parse(c.workerCheckedAt || '');
  const last = Math.max(Number(lastAttemptMs) || 0, Number.isFinite(checkedMs) ? checkedMs : 0);
  return now - last >= WORKER_RECHECK_INTERVAL_MS;
}
const idleWorkerPingAt = new Map(); // clientId -> ms of the last idle worker ping attempt

// The cached subscription view (state.cloudSubView: alwaysOn / syncStopped, read by the Cloud
// roll-up behind the header dot) is refreshed only on a tick with cloud work, per the gate above.
// While idle it never moved, so a spend cap the owner has since raised kept the dot amber "sync
// stopped" for as long as the queue stayed empty. Polling it would wake Neon, so instead an idle
// tick drops a view older than this bound (a local write, zero network). That is honest because
// idle means nothing is owed to the cloud: no pending push, no in-flight job, no failure, so the
// view gates nothing, and the first tick with work reads it fresh BEFORE it pushes. The bound
// outlives SYNC_WAIT_GRACE_MS (10 min), so the view a work tick just read does not blink away on
// the next idle tick. Mutates `state`; returns true when it dropped the view (caller saves).
export const SUB_VIEW_IDLE_MAX_AGE_MS = 30 * 60_000;
export function expireIdleSubView(state, now = Date.now(), maxAgeMs = SUB_VIEW_IDLE_MAX_AGE_MS) {
  if (!state || !state.cloudSubView) return false;
  const at = Date.parse(state.cloudSubView.at || '');
  if (Number.isFinite(at) && now - at <= maxAgeMs) return false;
  delete state.cloudSubView;
  return true;
}

// ---- the in-flight marker maps: what is LIVE vs what is a relic ------------------
//
// Three state maps track a pushed job across the cloud round-trip: cloudAccepted (the push
// ack), cloudFailures (a reconciled failure) and cloudRetriggered (a stale-held handoff).
// Each is keyed on the post, so a marker means something only while its post is still OPEN
// (approved + unposted). A relic - a marker for a post that has since posted, or whose
// campaign is gone - proves nothing and must not read as in-flight work: the gates below
// poll the cloud on every tick while anything looks in flight, so relics kept a DEACTIVATED
// brand talking to the cloud forever (2026-07-29: ~2,880 PUT /v1/brands a day, each a Neon
// write and a live Stripe call). Openness, not age, is the discriminator - reconcile
// rewrites a failure's `at` on every poll, so a stale entry never grows old.

// The `${campaign}:${postId}` set of posts still approved + unposted, from the SACRED shared
// eligibility walk, so this can never fork from what the push and the dispatch below see.
export function openPostKeys() {
  const keys = new Set();
  const { campaigns } = loadPlanStore();
  for (const { campaign: c, post } of eligibleDuePosts(campaigns, {})) keys.add(`${c.id}:${post.id}`);
  return keys;
}

// The `${campaign}:${postId}` set of every post that still EXISTS and is not posted,
// whatever its approval: the reap set for state.cloudEverAcked (a post the cloud may
// still fire stays covered while it is edited, unapproved or parked).
function unpostedPostKeys() {
  const keys = new Set();
  const { campaigns } = loadPlanStore();
  for (const c of campaigns || []) for (const p of c.posts || []) if (p && p.status !== 'posted') keys.add(`${c.id}:${p.id}`);
  return keys;
}

// Count the markers that are genuinely live. PURE over (state, openKeys), so the gate is
// testable without a plan or a network. A `terminal` failure (remediate gave up after
// MAX_REFIRE_ATTEMPTS) stays as the operator's record but is NOT in flight.
export function liveCloudMarkers(state, openKeys) {
  const s = state && typeof state === 'object' ? state : {};
  const open = openKeys instanceof Set ? openKeys : new Set();
  const postOf = (key) => key.split(':').slice(0, 2).join(':');
  const countLaneKeyed = (m) => (m && typeof m === 'object' ? Object.keys(m).filter((k) => open.has(postOf(k))).length : 0);
  const accepted = countLaneKeyed(s.cloudAccepted);
  const retriggered = countLaneKeyed(s.cloudRetriggered);
  const failures = (s.cloudFailures && typeof s.cloudFailures === 'object')
    ? Object.entries(s.cloudFailures).filter(([k, f]) => open.has(k) && !(f && f.terminal === true)).length
    : 0;
  return { accepted, failures, retriggered, total: accepted + failures + retriggered };
}

// Delete every relic marker. Best-effort and churn-free: state is rewritten ONLY when
// something was actually deleted, so the per-tick call costs one read. A failure for an OPEN
// post is never pruned - terminal or not, it is what the health roll-up shows the operator.
export function pruneCloudMarkers(openKeys = null) {
  try {
    // Every reap below keys on the plan store. An unreadable manifest or plan file reads as
    // "no posts", which would reap the hold evidence (cloudEverAcked, cloudClaimWait) and
    // the round-trip markers of EVERY post, and the next always-on tick would fail open on
    // a job the cloud still has. So the prune skips entirely until the store reads clean.
    const store = loadPlanStore();
    if (store.manifestError || (store.campaigns || []).some((c) => c && c.error)) {
      return { ok: true, pruned: 0, skipped: 'plan_store_unreadable' };
    }
    const open = openKeys instanceof Set ? openKeys : openPostKeys();
    const s = loadState();
    const postOf = (key) => key.split(':').slice(0, 2).join(':');
    let pruned = 0;
    // A non-open post is not necessarily one the cloud is done with: an edited post
    // (editedSinceApproval) or one sent back for review still has a job in the cloud,
    // and it becomes open again on re-approval. So before a relic marker goes, its
    // evidence moves into state.cloudEverAcked, which is reaped only for a post that is
    // posted or gone (the fail-closed claim gate, cloudHasJob, reads it).
    const unposted = unpostedPostKeys();
    // A DELETED post (its campaign is still in the store, the row is gone) may still have a
    // job in the cloud that would fire the deleted copy. Its evidence is the only record of
    // that job, so before it goes it becomes a pending withdraw (state.cloudWithdrawPending,
    // sent by lib/cloud-client.mjs withdrawCloudJobs on the next push). A POSTED post owes
    // nothing and is reaped as before.
    const campaignIds = new Set((store.campaigns || []).map((c) => c.id));
    const existing = new Set();
    for (const c of store.campaigns || []) for (const p of c.posts || []) if (p) existing.add(`${c.id}:${p.id}`);
    const keepWithdraw = (k, entry) => {
      const post = postOf(k);
      if (existing.has(post) || !campaignIds.has(post.split(':')[0])) return;
      if (!s.cloudWithdrawPending || typeof s.cloudWithdrawPending !== 'object') s.cloudWithdrawPending = {};
      if (!s.cloudWithdrawPending[k]) s.cloudWithdrawPending[k] = { jobId: (entry && entry.jobId) || null, reason: 'deleted', since: new Date().toISOString() };
    };
    for (const map of ['cloudAccepted', 'cloudRetriggered']) {
      const m = s[map];
      if (!m || typeof m !== 'object') continue;
      for (const k of Object.keys(m)) {
        if (open.has(postOf(k))) continue;
        if (unposted.has(postOf(k))) {
          if (!s.cloudEverAcked || typeof s.cloudEverAcked !== 'object') s.cloudEverAcked = {};
          if (!s.cloudEverAcked[k]) s.cloudEverAcked[k] = { jobId: (m[k] && m[k].jobId) || null, at: (m[k] && m[k].at) || new Date().toISOString() };
        } else keepWithdraw(k, m[k]);
        delete m[k]; pruned += 1;
      }
    }
    for (const map of ['cloudEverAcked', 'cloudClaimWait']) {
      const m = s[map];
      if (!m || typeof m !== 'object') continue;
      for (const k of Object.keys(m)) {
        if (unposted.has(postOf(k))) continue;
        if (map === 'cloudEverAcked') keepWithdraw(k, m[k]);
        delete m[k]; pruned += 1;
      }
    }
    if (s.cloudFailures && typeof s.cloudFailures === 'object') {
      for (const k of Object.keys(s.cloudFailures)) if (!open.has(k)) { delete s.cloudFailures[k]; pruned += 1; }
    }
    if (pruned) saveState();
    return { ok: true, pruned };
  } catch {
    return { ok: false, pruned: 0 }; // best-effort: a prune failure never blocks a tick
  }
}

// A pushed job still awaiting read-back/remediate - a LIVE (non-relic) in-flight marker.
// Feeds the always-on gate (so an acked post reconciles within a tick of the cloud firing
// it, not only once it goes overdue) and the paused-brand gate below.
function cloudInFlight() {
  try {
    return liveCloudMarkers(loadState(), openPostKeys()).total > 0;
  } catch { return true; } // fail-safe: if state or the plan is unreadable, poll
}

// The connected-but-PAUSED brand (Branch B) has no cloudSyncStatus (not always-on). Its read-back is
// the DOUBLE-POST guard: the cloud can still fire a job it holds (pushed while the brand was on) that
// the local side has NO marker for, so the read-back must run whenever the local walk might fire a
// due cloud-lane post - not only when an in-flight marker exists. Skip only when there is genuinely
// nothing the cloud could have fired that local would re-fire.
function cloudReconcileNeeded(now = Date.now()) {
  if (cloudInFlight()) return true;
  try {
    const { campaigns } = loadPlanStore();
    for (const { post } of eligibleDuePosts(campaigns, {})) {
      // lanesFor (NOT lanesOwed) is the DUE-gated walk: a post scheduled for next week
      // cannot have been fired by the cloud yet and the local walk below will not fire it
      // either, so it is not a double-post risk and must not hold the poll open. lanesOwed
      // ignores the due time, which made this leg permanently true for any approved future
      // cloud-lane post - the other half of the deactivated-brand polling storm.
      if (lanesFor(post, now).some((l) => CLOUD_LANES.includes(l))) return true;
    }
    return false;
  } catch { return true; } // fail-safe: reconcile rather than risk a double-post
}

// The publish-claim lease the backstop takes before a backstop fire ("truly
// always-on", piece 1): mirrors the cloud worker's own 15-min lease (> the 600s
// engine timeout, so the lease outlives any legitimate run; a crashed firer frees
// the post after one window). The claim is the CROSS-FIRER mutual exclusion: the
// cloud worker acquires the same (workspace, jobId) lease before every fire, so
// with both firers claiming, a double-post is structurally impossible. When the
// claim gets NO verdict (the call throws, or answers without one) the backstop
// fails OPEN only for a job the cloud never acknowledged; a job the cloud HAS is
// held until it answers (cloudHasJob below; owner decision 2026-10-13).
const CLOUD_CLAIM_LEASE_MS = 15 * 60_000;

// Why the cloud must NOT fire a job it was handed for this post + lane, or null when it may
// (incident 2026-11-06). A post the cloud already accepted keeps its cloud job, snapshot and
// approval record until the job fires; the push skips a post that stopped being publishable
// here, so without a withdraw the cloud fired the OLD copy at the OLD time. The fields are the
// ones the shared eligibility walk (eligibleDuePosts) fences on, read explicitly rather than
// via that walk, because the walk also skips a post whose render is missing locally
// (media_cleanup deletes renders the cloud already holds) and that must never withdraw.
//   - null post: deleted (its campaign still exists; the caller checks that)
//   - posted: nothing left to withdraw (the reconcile owns it)
//   - the lane's platforms were all removed from the post (an edit dropped the lane)
//   - not approved (rejected, sent back, draft), edited since approval, or not
//     fully-scheduled (unscheduled, parked, campaign deactivated)
//   - it has its own Instagram, Facebook or LinkedIn text and the cloud does not send it
//     (`ownTexts`: the platforms it named, lib/state.mjs cloudOwnTextPlatforms)
//   - a publish on this lane was never confirmed (lib/lost-answer.mjs)
//   - it is a Facebook text post and the cloud does not publish those (`facebookText`)
//   - it has a part the cloud's engines do not know yet (network-betas.mjs staysOnThisMac)
// PURE over the post view.
export const awaitsAnswer = (post, lane) => lanePlatforms(lane, post).some((p) => (post.unconfirmedOn || []).includes(p)
  || (isUnconfirmedHold(post.publishHold) && post.publishHold.lane === p));
export function cloudWithdrawReason(post, lane, { ownTexts = [], facebookText = false } = {}) {
  if (!post) return 'deleted';
  if (post.status === 'posted') return null;
  if (!lanePlatforms(lane, post).length) return 'lane_removed';
  if (post.approval !== 'approved') return 'not_approved';
  if (post.editedSinceApproval) return 'edited';
  if (post.executionMode !== 'fully-scheduled') return 'parked';
  // This computer sent it and got no answer, or the owner has to look first: it may be out.
  if (awaitsAnswer(post, lane)) return 'unconfirmed';
  // Demo content (lib/demo.mjs) never publishes in live mode: take back a job the cloud
  // already holds for it (pushed before the marker or the guard existed).
  if (demoPublishBlocked(post)) return 'demo';
  // Own text for Instagram, Facebook or LinkedIn: a cloud that does not send them holds
  // the shared text from before. This Mac publishes the post (capabilities.mjs cloudFiresPostFor).
  if (!cloudSendsOwnTexts(post, ownTexts)) return 'own_text';
  if (isFacebookText(post) && facebookText !== true) return 'facebook_text';
  if (staysOnThisMac(post)) return 'new_part';
  return null;
}

// Whether the cloud provably HAS (or had, and may still fire) this lane's job. Three
// records prove it, all keyed campaign:postId:lane:
//   - cloudAccepted: the push ack (lib/cloud-client.mjs pushApprovedJobs), written
//     only for a jobId the cloud returned in `accepted`, first-ack-wins.
//   - cloudRetriggered: a stale-held handoff (retriggerHeldJobs), written only for
//     a job the cloud itself reported back as held, so it holds that job too.
//   - cloudEverAcked: the DURABLE copy of either. cloudAccepted / cloudRetriggered are
//     wiped by a reschedule (which never tells the cloud) and pruned when the post
//     leaves the open set (an edit awaiting re-approval), yet the cloud keeps its job
//     through both. cloudEverAcked is cleared only when reconcile sees the post posted
//     or the cloud terminally refuses the job, and reaped once the post is posted or
//     deleted. A set record means "the cloud may fire this".
// PURE over the state snapshot the backstop block already read this tick.
export function cloudHasJob(state, campaign, postId, lane) {
  const key = `${campaign}:${postId}:${lane}`;
  const has = (map) => Boolean(map && typeof map === 'object' && map[key]);
  return Boolean(state) && (has(state.cloudAccepted) || has(state.cloudRetriggered) || has(state.cloudEverAcked));
}

// The fail-closed hold STREAK per lane (state.cloudClaimWait, keyed campaign:postId:lane
// -> { since }): set on the first held tick, kept while the hold lasts, ended by any
// claim verdict. It de-dupes the wait row per streak (a second outage after the cloud
// answered logs a new row) and dates the hold for the needs-you escalation
// (lib/plans.mjs). Best-effort bookkeeping: a failed write never changes the hold.
function beginClaimWaitStreak(key, nowMs = Date.now()) {
  try {
    const s = loadState();
    if (!s.cloudClaimWait || typeof s.cloudClaimWait !== 'object') s.cloudClaimWait = {};
    if (s.cloudClaimWait[key]) return false;
    s.cloudClaimWait[key] = { since: new Date(nowMs).toISOString() };
    saveState();
    return true;
  } catch { return false; }
}
function endClaimWaitStreak(key) {
  try {
    const s = loadState();
    if (!s.cloudClaimWait || !s.cloudClaimWait[key]) return;
    delete s.cloudClaimWait[key];
    saveState();
  } catch { /* best-effort */ }
}

// The activity row (and run-now marker) for a backstop lane held because the cloud
// has the job but cannot answer the publish claim. The Studio renders its own
// localized note for the action id; this English line is the raw text behind it.
const CLOUD_CLAIM_WAIT_MESSAGE = 'the cloud already has this post but cannot answer right now: pendpost waits for it to answer before doing anything, so the post never goes out twice';

let timer = null; // setInterval handle for the recurring publish tick
let kickTimer = null; // one-shot initial tick shortly after start
let busy = false; // single-flight across tick AND manual runs

// Posts currently being published - write routes/tools must 423 against this.
export const inFlight = new Set(); // `${campaign}/${postId}`

// True while a publish run holds the single-flight or any post is mid-publish. The
// one-click update (lib/self-update.mjs) waits on this before it restarts the
// server, so a restart can never cut a publish in half.
export const isPublishBusy = () => busy || inFlight.size > 0;

// Clients already logged as cloud-managed this process, so the safeguard logs the
// pause ONCE per client rather than every 60s tick.
const cloudManagedLogged = new Set();

export function isRunning() {
  return timer !== null;
}

// US-MC-10: the per-client scheduler meaningful state is the FLAG, default-ON -
// decoupled from the process-timer handle. A client is "scheduling" unless the
// operator EXPLICITLY stopped it (enabled === false); undefined/true both run.
// This is the ONE predicate reused by tick's per-client gate AND by every display
// producer (writes.pendpostHealth, clients.withHealthRollup, accounts.schedulerRunning)
// so the honored behavior and the displayed flag can never drift. Called inside a
// withClient(clientRoot(id)) scope reads THAT client's state.
export function schedulerEnabledHere(state = loadState()) {
  return state?.scheduler?.enabled !== false && !restoredHeld() && !yieldsTo().length;
}

export function appendActivity(entry) {
  const state = loadState();
  state.activity = [{ ts: new Date().toISOString(), ...entry }, ...(state.activity || [])].slice(0, ACTIVITY_CAP);
  saveState();
}

export function getActivity(limit = 100) {
  return (loadState().activity || []).slice(0, Math.min(Math.max(limit, 1), ACTIVITY_CAP));
}

// A recorded Meta-368 block pauses the Meta lane until the owner explicitly
// clears it (isMetaBlocked). 368 carries no real clear time, so we never resume
// on the guessed blockedUntil timestamp. Returns the recorded anchor for the
// skip log, or null when the lane is clear.
function metaBlockedUntil() {
  const state = loadState();
  return isMetaBlocked(state) ? (state.meta.blockedUntil || 'recorded') : null;
}

// --- Cadence safety cap (anti-burst) -------------------------------------
// Read from data/plans/meta-lane.json { cadence: { maxPer24h, minGapMinutes } }
// - the same single file the engine reads for `paused`; the engine ignores the
// cadence key. The cap DEFERS (never drops) the Meta lane: a throttled post
// stays due and publishes on a later tick.
//
// The default mirrors Instagram's own publishing rule rather than an artificial
// brake: the Content Publishing API allows 100 posts per rolling 24h and
// imposes NO minimum gap (carousels count as one; stories burst freely). So
// minGapMinutes:0 means no minute-level blocker, and maxPer24h:100 only binds
// at the real platform ceiling - past which a publish would be rejected by the
// API anyway, so a clean defer beats a flood of error rows. Tune both in
// Settings; the validator floor (maxPer24h>=1, minGapMinutes>=0) still holds.
const META_CADENCE_DEFAULT = { maxPer24h: 100, minGapMinutes: 0 };
function loadMetaCadence() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(activeRoot(), 'data', 'plans', 'meta-lane.json'), 'utf8')).cadence || {};
    return {
      maxPer24h: Number.isFinite(c.maxPer24h) ? c.maxPer24h : META_CADENCE_DEFAULT.maxPer24h,
      minGapMinutes: Number.isFinite(c.minGapMinutes) ? c.minGapMinutes : META_CADENCE_DEFAULT.minGapMinutes,
    };
  } catch {
    return { ...META_CADENCE_DEFAULT };
  }
}

// Successful Meta (IG/FB) publishes in the trailing 24h + the latest one's ts,
// derived from the persistent audit feed (survives ticks and restarts).
function metaPublishStats(state, now) {
  const windowStart = now - 24 * 3600 * 1000;
  let count = 0;
  let lastTs = 0;
  for (const e of state.activity || []) {
    if (!e.ok) continue;
    if (e.platform !== 'instagram' && e.platform !== 'facebook') continue;
    if (!/^publish/.test(e.action || '')) continue;
    const ts = Date.parse(e.ts || '');
    if (Number.isNaN(ts) || ts < windowStart) continue;
    count += 1;
    if (ts > lastTs) lastTs = ts;
  }
  return { count, lastTs };
}

// Trailing-24h Meta publishing volume vs the effective cap - for the UI to WARN
// (never block) on volume. Reuses the exact audit count the cadence cap uses, so
// the dashboard number always matches the scheduler's own accounting.
export function metaUsage(state = loadState(), now = Date.now()) {
  return { used: metaPublishStats(state, now).count, limit: loadMetaCadence().maxPer24h };
}

// What the meta lane still owes, split in two: `main` = the reel / photo itself (an
// Instagram or Facebook id is missing), `story` = an "Also as story" target (storyLanesOwed)
// on an enabled lane. lanesOwed owes the lane for either; metaOwesOnlyStory below reads the
// split. `on` and `doneManually` are lanesOwed's own platform-policy and manual-evidence
// predicates, so both callers agree on every input.
function metaOwed(post, on, doneManually) {
  const platforms = post.platforms || [];
  const ids = post.ids || {};
  const main = (on('instagram') && platforms.includes('instagram') && !ids.igMediaId && !doneManually('instagram'))
    || (on('facebook') && platforms.includes('facebook') && FACEBOOK_TYPES.includes(post.type) && !ids.fbReelId && !ids.fbPostId && !doneManually('facebook'));
  const story = storyLanesOwed(post).some((p) => on(p));
  return { main, story };
}

// The meta lane owes ONLY a story: the reel / photo already has its ids, an "Also as
// story" target is still out. That state is local work whoever fired the reel: the local
// post learns a cloud-fired reel's ids only from the job's settled result (reconcile: a done
// job that came back without the story, e.g. one acknowledged before alsoStory was switched
// on or fired by a cloud without story support, or a partial job whose story failed; never
// from a consumed claim, lib/cloud-client.mjs markPostedFromClaim), and a settled cloud job
// is never fired again. So there is no cloud story job to wait for or collide with, and the
// main ids fence the engine from publishing the reel again. The scheduler fires it on the
// normal schedule, and the cloud push and sync status leave it out.
export function metaOwesOnlyStory(post) {
  if (!post || post.publishHold) return false;
  const posting = getPosting();
  const on = (p) => platformEnabled(p, posting);
  const doneManually = (p) => !!(post.manualCompletions && post.manualCompletions[p]);
  const { main, story } = metaOwed(post, on, doneManually);
  return story && !main;
}

// Which engine lanes does this post still OWE an id for, INDEPENDENT of due time?
// The platform-targeted + not-yet-minted predicate (same id semantics as
// deriveState in plans.mjs). Exported so the always-on cloud push reuses the exact
// owed-lane logic: the cloud holds a future-due post and fires it at the due
// minute, so it must NOT due-gate the way the local scheduler does. Facebook stays
// gated by the per-client platform policy (deny-by-default): a disabled FB target
// never owes the meta lane (the engine is the safety backstop, but skipping here
// avoids a needless spawn + a stuck FB-only post).
export function lanesOwed(post) {
  const platforms = post.platforms || [];
  // Publish hold (lib/publish-hold.mjs): the engine stamped this post after
  // MAX_PUBLISH_ATTEMPTS trailing failures on a lane - TERMINAL until the operator
  // reschedules or edits (which clears it). Owing NO lanes drops the post out of the
  // fire loop entirely, the radarGone precedent below - and, because the always-on
  // cloud push reuses this exact predicate, a held post also stops being handed to
  // the cloud until the operator acts (same "must never re-fire" semantics).
  // A network that refused its own part of the post waits alone (holdStops).
  if (holdStops(post, null)) return [];
  const posting = getPosting();
  // Each lane is gated by the per-client platform policy (deny-by-default for
  // facebook, allow-by-default otherwise). A disabled platform never owes a lane,
  // so it never spawns and never pushes - the engine remains the safety backstop.
  const on = (p) => platformEnabled(p, posting);
  // Spec 34 (safety review #5): a Radar reply whose external target is gone (404) is
  // TERMINAL - it must never re-fire (no more engine spawns / API hammering). The engine
  // stamped radarReplyState='target_gone'; skip owing the reply lane so the post drops out
  // of the fire loop entirely (a NON-radar post never sets this, so it is a no-op there).
  const radarGone = post.radarReplyTo && post.radarReplyState === 'target_gone';
  // R5/G4: a lane the owner marked posted natively (writes.mjs markPosted with a
  // platform) carries manual publish evidence for THAT lane, so it stops owing -
  // exactly like a minted id, and without closing its still-open sibling lanes.
  const doneManually = (p) => !!(post.manualCompletions && post.manualCompletions[p]);
  const owed = [];
  // "Also as story": a story target still owes the meta lane after the main publish has
  // its id (a failed story is retried; the engine never republishes the reel).
  const meta = metaOwed(post, on, doneManually);
  if (meta.main || meta.story) owed.push('meta');
  if (on('linkedin') && platforms.includes('linkedin') && !post.ids.liPostId && !doneManually('linkedin')) owed.push('linkedin');
  // x (spec 45): a Radar reply-to-external rides this EXISTING publish-due lane (createTweet
  // with reply.in_reply_to_tweet_id). !radarGone so a target_gone reply (a deleted parent
  // tweet) stops owing the lane - no re-fire against a dead tweet (mirrors reddit/mastodon).
  if (on('x') && platforms.includes('x') && !post.ids.xPostId && !radarGone && !doneManually('x')) owed.push('x');
  // youtube: the native VIDEO-UPLOAD lane. A Radar reply is NOT an upload (it is a comment on
  // an external video), so a radarReplyTo youtube post never owes this lane - it is fired by the
  // LOCAL-only `youtube-reply` lane via lanesFor instead (spec 45).
  if (on('youtube') && platforms.includes('youtube') && !post.ids.ytVideoId && !post.radarReplyTo && !doneManually('youtube')) owed.push('youtube');
  if (on('telegram') && platforms.includes('telegram') && !post.ids.tgMessageId && !doneManually('telegram')) owed.push('telegram');
  if (on('discord') && platforms.includes('discord') && !post.ids.dcMessageId && !doneManually('discord')) owed.push('discord');
  if (on('reddit') && platforms.includes('reddit') && !post.ids.redditPostId && !radarGone && !doneManually('reddit')) owed.push('reddit');
  if (on('pinterest') && platforms.includes('pinterest') && !post.ids.pinId && !doneManually('pinterest')) owed.push('pinterest');
  if (on('tiktok') && platforms.includes('tiktok') && !post.ids.tiktokVideoId && !doneManually('tiktok')) owed.push('tiktok');
  // mastodon: a natively-scheduled queue entry (mastodonScheduledId) is already
  // handed off - only a post with NEITHER id still owes the lane (the fired
  // status id lands later via the local mastodon-resolve recovery lane).
  if (on('mastodon') && platforms.includes('mastodon') && !post.ids.mastodonStatusId && !post.ids.mastodonScheduledId && !radarGone && !doneManually('mastodon')) owed.push('mastodon');
  if (on('wordpress') && platforms.includes('wordpress') && !post.ids.wordpressPostId && !doneManually('wordpress')) owed.push('wordpress');
  if (on('ghost') && platforms.includes('ghost') && !post.ids.ghostPostId && !doneManually('ghost')) owed.push('ghost');
  // Spec 33 flip: a radarReplyTo nostr post NEVER owes the shared (cloud) nostr lane -
  // it is fired by the LOCAL-only `nostr-reply` lane via lanesFor instead (the youtube
  // model: the cloud never fires Radar replies).
  if (on('nostr') && platforms.includes('nostr') && !post.ids.nostrEventId && !post.radarReplyTo && !doneManually('nostr')) owed.push('nostr');
  if (on('gbp') && platforms.includes('gbp') && !post.ids.gbpPostId && !doneManually('gbp')) owed.push('gbp');
  // Spec 34: a Radar reply-to-external post (post.radarReplyTo). Keyed on blueskyPostId (the minted reply id) so a fired reply stops
  // owing the lane, exactly like every other lane's idempotency id.
  // A post of its own (beta) is owed only with an approval that was given for it.
  if (on('bluesky') && platforms.includes('bluesky') && !post.ids.blueskyPostId && !radarGone && !doneManually('bluesky')
    && (post.radarReplyTo || (post.heldBetas || []).includes('blueskyPosts'))) owed.push('bluesky');
  return post.publishHold ? owed.filter((lane) => !holdStops(post, lane)) : owed;
}

// Which lanes are due to fire NOW for the LOCAL scheduler. Layers the due-time gate
// over lanesOwed: the live lanes (meta/linkedin/x/...) fire at/after the due
// minute; the NATIVE lanes hand off to the platform's own scheduler AHEAD of the
// due time. YouTube, mastodon/wordpress/ghost fire whenever owed: ahead of due the
// engine `schedule` hands the entry off natively, past due it still ships (the
// YouTube engine clamps an overdue publishAt to ~now+2min, so an overdue approved
// upload is auto-shipped late rather than stranded - lanesOwed already drops it once
// a ytVideoId exists, so there is no double-upload). Owner decision 2026-09-19: a
// missed Short auto-ships late AND Publish Now works on it, instead of the old
// silent "stays overdue, never fires" dead end.
const NATIVE_ANYTIME_LANES = new Set(['mastodon', 'wordpress', 'ghost', 'youtube']);
// Exported for the spec-44 scheduler-routing test (radar-x-youtube-reply.test.mjs): the
// youtube-reply lane is due-gated + radar-gated here, not in the shared lanesOwed, so a unit
// test needs to see the due-time selection directly.
export function lanesFor(post, now) {
  const due = Date.parse(post.scheduledAt || '');
  if (Number.isNaN(due)) return [];
  // Transient-retry backoff (lib/publish-hold.mjs): a network / intermittent-Meta
  // failure schedules a backoff retry rather than parking the post. Don't re-fire
  // before it is due again - this paces the 60s tick so a bad spell is ridden out,
  // never hammered. (publishHold, the terminal park, is already fenced by lanesOwed.)
  if (post.publishRetry && post.publishRetry.nextAt) {
    const nextAt = Date.parse(post.publishRetry.nextAt);
    if (!Number.isNaN(nextAt) && nextAt > now) return [];
  }
  // A network that still holds another version (lib/native-held.mjs) gets nothing more from
  // here: no release of the old one, no second copy beside it.
  const stale = new Set((post.nativeOpen || []).filter((o) => o.work).map((o) => o.platform));
  const lanes = lanesOwed(post).filter((lane) => {
    // A Radar reply on a native-anytime lane (mastodon) is NOT a native hand-off: it posts
    // immediately, so it is owed only at/after due. Dispatching it early made the engine
    // skip it without a result row (its EARLY-FIRE guard), the scheduler logged no_result
    // and counted an engine_silent_skip attempt, and three ticks parked a healthy reply.
    // The engine guard stays as the second fence.
    if (NATIVE_ANYTIME_LANES.has(lane)) return !post.radarReplyTo || due <= now;
    return due <= now;
  });
  // LOCAL recovery lanes (not in the shared lanesOwed, so they never change the
  // cloud push contract). Each is owed only once its lane's platform object
  // exists, so it can never race the hand-off lane above.
  const posting = getPosting();
  const platforms = post.platforms || [];
  // youtube-reply (spec 45): a Radar reply-to-external for YouTube - a top-level COMMENT on an
  // external video (commentThreads.insert), NOT a video upload. It fires at/after due like every
  // other lane's reply (reddit/x publish-due), NOT before due like the native `youtube` upload
  // lane - so it lives here, gated on due <= now + radarReplyTo, not in the due>now youtube
  // branch above. Terminal-safe: a target_gone reply (deleted video / comments off) is never
  // re-fired. A fired reply flips status to 'posted', so eligibleDuePosts stops yielding it.
  if (due <= now
    && platformEnabled('youtube', posting)
    && platforms.includes('youtube')
    && post.radarReplyTo
    && post.radarReplyState !== 'target_gone') {
    lanes.push('youtube-reply');
  }
  // nostr-reply (spec 33 flip): a Radar reply-to-external for nostr - a kind-1 with
  // e/p tags on an EXTERNAL note, NOT an own-note publish. Nostr's general lane is
  // CLOUD-fired, so the reply lives here as a LOCAL-only lane (the youtube-reply
  // model), gated on due <= now + radarReplyTo. Terminal-safe: a target_gone reply
  // (parent unresolvable on the configured relays) is never re-fired; a fired reply
  // flips status to 'posted', so eligibleDuePosts stops yielding it.
  if (due <= now
    && platformEnabled('nostr', posting)
    && platforms.includes('nostr')
    && post.radarReplyTo
    && post.radarReplyState !== 'target_gone') {
    lanes.push('nostr-reply');
  }
  // youtube-release: a natively-scheduled video YouTube left PRIVATE past its
  // publishAt - the read-back (post.verify) says 'private-overdue'. Owed only on
  // that verify evidence, never for a video still legitimately scheduled ahead.
  if (due <= now
    && platformEnabled('youtube', posting)
    && platforms.includes('youtube')
    && post.ids?.ytVideoId
    && post.verify?.platforms?.youtube?.state === 'private-overdue') {
    lanes.push('youtube-release');
  }
  // mastodon-resolve: a fired queue entry mints a NEW status id, so past due a
  // scheduled-but-unresolved post owes the reconcile that records it (or cancels
  // + republishes a queue entry the instance never fired). The resolve is itself the
  // cheap read and terminates (posted) in one run, EXCEPT when the instance cannot be
  // read at all (a suspended account, an outage): then the read-back says 'unknown' and
  // the resolve waits for the sweep's spaced re-check (lib/verify.mjs firedCheckDue)
  // instead of asking again on every tick.
  if (due <= now
    && platformEnabled('mastodon', posting)
    && platforms.includes('mastodon')
    && post.ids?.mastodonScheduledId
    && !post.ids?.mastodonStatusId
    && post.verify?.platforms?.mastodon?.state !== 'unknown') {
    lanes.push('mastodon-resolve');
  }
  // wordpress-release / ghost-release: the platform scheduler missed its minute
  // (wp-cron starved / site down) - the read-back says so. Same evidence gate as
  // youtube-release, one status flip to recover.
  if (due <= now
    && platformEnabled('wordpress', posting)
    && platforms.includes('wordpress')
    && post.ids?.wordpressPostId
    && post.verify?.platforms?.wordpress?.state === 'future-overdue') {
    lanes.push('wordpress-release');
  }
  if (due <= now
    && platformEnabled('ghost', posting)
    && platforms.includes('ghost')
    && post.ids?.ghostPostId
    && post.verify?.platforms?.ghost?.state === 'scheduled-overdue') {
    lanes.push('ghost-release');
  }
  return stale.size ? lanes.filter((lane) => !stale.has(lane.split('-')[0])) : lanes;
}

// US-LINT-06: a lane owns one or more target platforms. brand_lint is run on the
// post's engine-effective text for each target platform BEFORE the engine is
// spawned (B4: the per-lane override when set, else the caption); an
// error-severity finding fails the publish CLOSED (the lane is skipped, no
// platform id is minted, no retry-loop), exactly like the 368 and cadence
// guards. Warnings never block. Returns the platforms a lane publishes to so the
// caption is linted against the right per-platform rules (caption caps, etc.).
const LANE_PLATFORMS = {
  meta: ['instagram', 'facebook'],
  linkedin: ['linkedin'],
  x: ['x'],
  youtube: ['youtube'],
  'youtube-release': ['youtube'],
  telegram: ['telegram'],
  discord: ['discord'],
  reddit: ['reddit'],
  pinterest: ['pinterest'],
  tiktok: ['tiktok'],
  mastodon: ['mastodon'],
  'mastodon-resolve': ['mastodon'],
  wordpress: ['wordpress'],
  'wordpress-release': ['wordpress'],
  ghost: ['ghost'],
  'ghost-release': ['ghost'],
  nostr: ['nostr'],
  'nostr-reply': ['nostr'], // spec 33 flip: the LOCAL-only Radar reply lane
  gbp: ['gbp'],
  bluesky: ['bluesky'], // posts (beta) and Radar replies (spec 34)
};
// When the owner looked at this lane's networks and said the post is not there (reschedulePost).
const checkedAt = (post, lane) => [lane, ...lanePlatforms(lane, post)].map((p) => post.publishCheckedAt?.[p]).filter(Boolean).sort().at(-1) || null;

export function lanePlatforms(lane, post) {
  const want = LANE_PLATFORMS[lane] || [];
  const targeted = post.platforms || [];
  return want.filter((p) => targeted.includes(p));
}

// Returns the first error-severity lint finding for the post's EFFECTIVE text on
// any of the lane's target platforms, or null when it is clean (errors only -
// warnings are advisory and never block). B4: the linted text is the same
// per-lane `override || caption` resolution the engine publishes
// (effectiveLaneText, e.g. xCaption on x, mastodonCaption on mastodon) - linting
// the shared caption alone let an over-cap override sail through the gate AND
// falsely blocked a compliant override behind a long shared caption. The
// platform is carried so the caller's blocked-activity entry names which
// platform's rule tripped. Issue #40: the verdict comes from captionLintFindings
// (lib/lint.mjs), the SAME helper setApproval refuses an approval on, so the two
// gates cannot disagree about a caption.
function lintBlock(lane, post) {
  const { errors } = captionLintFindings(post, lanePlatforms(lane, post));
  if (!errors.length) return null;
  const { platform, ...finding } = errors[0];
  return { platform, finding };
}

// The active client id for the publish-job envelope: derived from the bound
// client root during a per-client sweep (withClient sets it; basename(clientRoot
// (id)) === id), falling back to the registry's active client when unscoped.
function publishClientId() {
  const bound = boundRoot();
  return bound ? path.basename(bound) : activeClientId();
}

// The default (local) Dispatcher: run the engine for ONE publish-job. This is the
// single concrete dispatcher the MIT core ships. It reconstructs the exact
// execFile call the scheduler used before the publish-job seam existed - same
// script resolution, argv order, cwd, env, timeout, maxBuffer, and last-line JSON
// parse - so publish behavior is byte-identical. pendpost-cloud implements a
// second dispatcher of the same shape in its own repo (it never ships here).
function dispatchPublishJob(job, planAbs, actor, opts = {}) {
  const lane = job.lane;
  // PENDPOST_<LANE>_ENGINE overrides the shipped engine path for this lane
  // (extensibility-sdk.md #4); unset -> the shipped ENGINES[lane].script.
  const script = resolveEnginePath(lane, ENGINES[lane].script);
  const argv = [script, job.engine.command, '--plan', planAbs, '--only', job.identity.postId, '--json', '--actor', actor];
  // Fire-time thread resolution (publish-job payloadRef.xReplyTo): when the
  // caller already knows the parent's minted tweet id, pass it so the engine
  // threads correctly even against a stale plan copy. The engine still
  // self-resolves from the live plan when absent - this is belt-and-suspenders
  // locally, and the SAME seam the cloud dispatcher uses against its frozen
  // per-job snapshots (where the plan lookup can never succeed).
  if (opts.replyToTweetId) argv.push('--reply-to-id', String(opts.replyToTweetId));
  return new Promise((resolve) => {
    // process.execPath, never bare 'node': the launchd agent runs with a
    // minimal PATH that lacks Homebrew/nvm - bare 'node' dies spawn ENOENT.
    execFile(process.execPath, argv, {
      cwd: REPO_ROOT,
      // The engines self-root on PENDPOST_ROOT; point them at the ACTIVE client
      // subtree so a per-client tick publishes inside that client's data/.
      env: { ...process.env, PENDPOST_ROOT: activeRoot() },
      timeout: job.engine.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      let envelope = null;
      try {
        envelope = JSON.parse(String(stdout).trim().split('\n').pop());
      } catch { /* engine died before printing its envelope */ }
      resolve({ err, envelope, stderrTail: String(stderr).slice(-400) });
    });
  });
}

// Does the approval of this post stand right now: approved, unchanged since, signed where a client
// has to sign, no demo content? The approval half of eligibleDuePosts, by itself for a caller that
// asks somebody else to send what was handed over earlier (the cloud's retries, lib/cloud-client.mjs):
// there the files no longer matter, but a No, an edit or a missing signature must stop it.
export function approvalStands(post, { posting = getPosting(), mode = resolveMode() } = {}) {
  if (!post || post.approval !== 'approved') return false;
  if (demoPublishBlocked(post, { mode, posting })) return false;
  if (posting.review?.required === true && !/^reviewer:/.test(post.approvalBy || '')) return false;
  return !post.editedSinceApproval;
}

// The base eligibility enumeration shared by the local scheduler AND any external
// dispatcher (pendpost-cloud's pushApprovedJobs). It yields every approved,
// fully-scheduled, not-yet-posted post whose render is present - the SACRED
// approval filter (cloud-integration-contract.md section 5), living here exactly
// ONCE so no consumer can fork it. Lane selection and run-local dispatch policy are
// the caller's job (the local scheduler due-gates via lanesFor; the cloud uses
// lanesOwed and holds future posts), but the eligibility gate is shared verbatim.
// `onMediaMissing(campaign, post)` (optional) fires for a post that clears every
// OTHER gate but is skipped ONLY for missing media - the one skip in this filter
// an operator can fix (restore the file) and the one that used to be invisible
// (G6, ux-audit 2026-08-04). A callback, so the condition itself stays in exactly
// ONE place; callers that pass nothing (the cloud push, eligibleKeys) are
// byte-identical to before.
export function* eligibleDuePosts(campaigns, { campaign = null, postId = null, onMediaMissing = null } = {}) {
  // The client sign-off gate (spec 48 R10, W4): when review.required is on for this
  // client, an operator "approve" is only a "send for sign-off" - a post is publish-
  // eligible ONLY once a NAMED reviewer signs it (approvalBy = reviewer:<client>/<id>).
  // Resolved ONCE per walk (per-client config, the campaigns here are that client's),
  // and fenced INSIDE this shared chokepoint so the cloud push (pushApprovedJobs) can
  // never fork it - exactly the editedSinceApproval precedent.
  const posting = getPosting();
  const mode = resolveMode();
  for (const c of campaigns) {
    if (campaign && c.id !== campaign) continue;
    for (const post of c.posts || []) {
      if (postId && post.id !== postId) continue;
      // Demo content (lib/demo.mjs): a post marked demo (on the post, its plan or its
      // manifest entry, or the unmodified example teaser older releases shipped) never
      // fires to a real account. Fenced HERE, the one shared chokepoint, so the local
      // scheduler, Publish now and the cloud push (pushApprovedJobs) all refuse it.
      // Mock mode runs the demo loop; posting.demoLiveGuard:false is the owner opt-out.
      // Under two-step sign-off, skip an approved-but-unsigned post: only a reviewer
      // actor (reviewer:*) satisfies the gate. An operator/owner approve alone never
      // fires it - it sits "awaiting sign-off" (reviewPending, lib/plans.mjs), never overdue.
      // An approved post whose content was edited AFTER approval carries a stale
      // approval - the copy that would fire is no longer the copy the owner reviewed
      // (writes.mjs updatePost raises this). Fail closed here, the SINGLE shared
      // eligibility chokepoint, so both the local scheduler AND pushApprovedJobs
      // (which never forks this filter) refuse to fire OR push it until re-approval.
      if (!approvalStands(post, { posting, mode })) continue;
      if (post.executionMode !== 'fully-scheduled') continue;
      if (post.status === 'posted') continue;
      // Text/article posts (LinkedIn), native polls (spec 10) and Nostr NIP-23
      // long-form articles (spec 18) publish with no media; every other type needs
      // a local render present before any lane can fire. This is the SECOND,
      // literally-duplicated copy of postNeedsMedia (lib/plans.mjs) - a new
      // media-less type MUST be added to BOTH or the article is stranded "media
      // missing" forever.
      const sharedReady = post.type === 'text' || post.type === 'poll' || post.type === 'nostr-longform' || post.media.exists;
      // A PDF for LinkedIn is a file of its own: each network waits only for the file it sends.
      const owed = post.liDocument ? lanesOwed(post) : [];
      if (!(owed.length ? owed.some((lane) => laneMediaReady(post, lane, sharedReady)) : sharedReady)) {
        // Report media-missing only for a post that still OWES a lane: a post already
        // handed off everywhere (a YouTube upload with its ytVideoId) needs no render, so
        // reporting it was a false "media missing". Eligibility itself is unchanged.
        if (onMediaMissing && lanesOwed(post).length) onMediaMissing(c, post);
        continue;
      }
      yield { campaign: c, post };
    }
  }
}

// Approve before connect (owner decision 2, 2026-11-12): does this lane wait because its
// platform has no stored credential? The SAME test the Setup page uses for "not connected"
// (lib/setup.mjs hasCredential: meta reads `configured`, every other lane `authenticated`),
// so the Studio's "Approved, waits for Instagram" and the scheduler always agree. Firing such
// a lane could only fail (and park the post as a failure), so it is not dispatched; the post
// keeps its approval and goes out once the lane is connected. A lane with no account row is
// unknown and never held (no guessing). `accounts` is lib/accounts.mjs accountStatus() plus
// replyLaneAccounts() (Bluesky, which only Radar replies use).
export function laneWaitsForConnect(lane, accounts) {
  const platform = String(lane || '').split('-')[0];
  const acct = accounts && typeof accounts === 'object' ? accounts[platform] : null;
  if (!acct || typeof acct !== 'object') return false;
  return platform === 'meta' ? !acct.configured : !acct.authenticated;
}

// One log line per waiting post and lane per process: the wait is a state, not an event, so
// it is never an activity row and never repeated every 60s tick.
const waitForConnectLogged = new Set();
function noteWaitForConnect(campaignId, postId, lane) {
  const key = `${boundRoot() || ''}:${campaignId}:${postId}:${lane}`;
  if (waitForConnectLogged.has(key)) return;
  waitForConnectLogged.add(key);
  logLine('info', `scheduler: ${campaignId}/${postId} is approved and waits for ${lane} to be connected`);
}

// Failsafe (mock-id auto-clear): a stray PENDPOST_MODE=mock run against this
// workspace (before the root fence shipped, or via the explicit
// PENDPOST_MOCK_ALLOW_ROOT=1 opt-out) left FAKE platform ids on real posts. In
// live mode such an id is poison: lanesOwed treats a truthy id as publish
// evidence, so the post silently never publishes for real and the dashboard
// shows a phantom success. Detect the mock shape, clear the id(s) + the lane's
// verify read-back, park the post with a publishHold (owner decision: never
// auto-fire - the operator presses Try again), and log ONE activity row.
async function clearMockIdsIfAny(c, post, actor) {
  const hits = [];
  for (const [platform, fields] of Object.entries(PLATFORM_ID_FIELDS)) {
    for (const field of fields) {
      const v = post.ids ? post.ids[field] : post[field];
      if (isMockPlatformId(v)) hits.push({ platform, field });
    }
  }
  if (!hits.length) return false;
  const message = 'fake publish detected: a mock id was written by a test run; the id was cleared. Open the post and press Try again to publish for real.';
  const platforms = [...new Set(hits.map((h) => h.platform))];
  try {
    const planAbs = path.resolve(activeRoot(), c.path);
    await mutatePlan(planAbs, (plan) => {
      const p = (plan.posts || []).find((x) => x.id === post.id);
      if (!p) return;
      const ts = new Date().toISOString();
      for (const { field } of hits) p[field] = null;
      for (const platform of platforms) {
        if (p.verify && typeof p.verify === 'object') delete p.verify[platform];
        recordAttempt(p, { ts, platform, action: 'publish', ok: false, errorCode: 'mock_publish', errorMessage: message, lateMin: null, actor });
      }
      // A fake native handoff also advanced status to 'scheduled' - with the id
      // gone that is a poisoned state the engines' schedule verbs skip (nothing
      // is actually scheduled on the platform), so walk it back to 'planned'.
      if (p.status === 'scheduled') p.status = 'planned';
      // Park it for the operator: the SAME terminal hold shape the retry cap
      // stamps (lib/publish-hold.mjs), so derived lastFailure/held UI + the
      // reschedule/"Try again" release path work unchanged.
      p.publishHold = { at: ts, lane: platforms[0], code: 'mock_publish', message };
    });
  } catch (e) {
    logLine('warn', `scheduler: mock-id clear failed for ${c.id}/${post.id}: ${e.message}`);
    return true; // still stand down this tick - never fire on poisoned evidence
  }
  appendActivity({
    campaign: c.id, postId: post.id, platform: platforms[0], action: 'mock-id-cleared', ok: false,
    errorCode: 'mock_publish', errorMessage: message, lateMin: null, actor,
  });
  logLine('warn', `scheduler: ${c.id}/${post.id} carried mock platform id(s) (${hits.map((h) => h.field).join(', ')}) - cleared and held for the operator`);
  return true;
}

// YouTube upload pacing (lib/youtube-pacing.mjs). The youtube lane uploads a video as soon as it
// is approved (native schedule: YouTube fires the publishAt itself), so a batch approval used to
// fire every upload in one tick and run into the channel's 24h upload limit (12.12.2026: 13
// approved, YouTube refused the rest). Rank every post that still owes the upload, nearest slot
// first, across ALL of this client's campaigns (one client = one channel), and let only as many
// start as posting.youtube.dailyUploadCap leaves room for in the trailing 24h. The walk is the
// shared eligibility enumeration plus lanesOwed, the same predicates the fire loop uses.
// The late projections (a held video that would still be waiting at its slot) go to
// state.youtubePacing for pendpost_health; written only when they change, so an idle tick writes
// nothing.
function youtubePacingFor(campaigns, now) {
  const candidates = [];
  for (const { campaign: c, post } of eligibleDuePosts(campaigns, {})) {
    if (!lanesOwed(post).includes('youtube')) continue;
    const retryAt = post.publishRetry?.nextAt ? Date.parse(post.publishRetry.nextAt) : NaN;
    candidates.push({ campaign: c.id, postId: post.id, scheduledAt: post.scheduledAt, readyAt: Number.isFinite(retryAt) && retryAt > now ? retryAt : now });
  }
  const plan = planYoutubeUploads({ candidates, uploads: youtubeUploadTimes(campaigns, now), cap: youtubeUploadCap(getPosting()), now });
  const late = {};
  for (const q of plan.queue) {
    if (!q.late) continue;
    late[q.key] = { campaign: q.campaign, postId: q.postId, dueAt: q.scheduledAt, projectedAt: new Date(q.projectedAt).toISOString(), cap: plan.cap };
  }
  const state = loadState();
  if (JSON.stringify(state.youtubePacing || {}) !== JSON.stringify(late)) {
    if (Object.keys(late).length) state.youtubePacing = late;
    else delete state.youtubePacing;
    saveState();
  }
  return plan;
}

// Release the holds YouTube's daily upload limit left behind once the limit has reset
// (lib/publish-hold.mjs uploadLimitHoldExpired). The upload pacing above then spreads the
// uploads, nearest slot first. Best-effort: a failed write leaves the hold for the next tick.
async function releaseExpiredUploadLimitHolds() {
  for (const c of loadPlanStore().campaigns || []) {
    const ids = (c.posts || []).filter((p) => p.approval === 'approved' && p.status !== 'posted' && uploadLimitHoldExpired(p)).map((p) => p.id);
    if (!ids.length) continue;
    try {
      await mutatePlan(path.resolve(activeRoot(), c.path), (plan) => {
        for (const p of plan.posts || []) {
          if (!ids.includes(p.id) || !uploadLimitHoldExpired(p)) continue;
          p.publishHold = null;
          p.publishRetry = null;
          // The old refusal is answered: the post reads as waiting again, not as failed.
          p.failureResetAt = new Date().toISOString();
        }
      });
      logLine('info', `scheduler: ${c.id}: released ${ids.length} upload(s) held by YouTube's daily limit, which has reset (${ids.join(', ')})`);
    } catch (e) {
      logLine('warn', `scheduler: could not release the upload-limit holds in ${c.id}: ${e.message}`);
    }
  }
}

// Extras an engine applies AFTER the post itself is on the platform. Their failure is worth an
// Activity row, never a failed publish: a channel without YouTube's thumbnail permission used to
// read "Not published" for a video that had uploaded fine.
const EXTRA_ACTIONS = new Set(['set-thumbnail', 'set-caption', 'post-comment']);
export function laneOutcomeRows(results) {
  const core = results.filter((r) => !EXTRA_ACTIONS.has(r.action));
  return core.length ? core : results;
}

// Lanes that finish what a network already holds (or read it back). They never send anything
// the owner has not seen go to that network, so the late gate leaves them alone.
const RECOVERY_LANES = new Set(['youtube-release', 'mastodon-resolve', 'wordpress-release', 'ghost-release']);

async function runDue(actor, { campaign = null, postId = null } = {}) {
  const now = Date.now();
  // Cloud-managed contract (rewritten after the Jun/Jul silent-outage incident): the
  // cloud is the PRIMARY firer for its lanes, but local NEVER blindly abdicates.
  //   - CLOUD_LANES: skip locally only while the cloud is provably handling them; a
  //     post overdue past CLOUD_BACKSTOP_GRACE_MS that reconcile still shows unposted
  //     is fired LOCALLY (the backstop below).
  //   - Every other lane is local-only by design (the cloud is gated out of it) and
  //     runs on the normal local schedule - the old early return stranded YouTube etc.
  const cloudManaged = cloudEnabledForActive();
  let reconcile = null;
  let push = null;
  let remediate = null;
  if (cloudManaged) {
    const who = publishClientId();
    if (!cloudManagedLogged.has(who)) {
      logLine('info', `scheduler: ${who} is cloud-managed - cloud fires ${CLOUD_LANES.join('/')}; local keeps the other lanes + the overdue backstop`);
      cloudManagedLogged.add(who);
    }
    // The local tick is the durable DRIVER. Order: reconcile (read terminal results:
    // mark done->posted, collect failures) -> push (idempotently (re)send every eligible
    // approved/due job - the catch-all that closes the never-pushed gap; the cloud's
    // claim guard makes a re-push safe) -> remediate (reseal + backed-off retrigger of the
    // reconciled failures). Each step is best-effort and NEVER throws here. Reconcile MUST
    // run before the walk below so a cloud-fired post is already 'posted' and the
    // backstop stands down. A dynamic import avoids a scheduler<->cloud-client cycle.
    try {
      const cc = await import('./cloud-client.mjs');
      // Neon economy: touch the cloud ONLY when there is work. clientSyncStatus is zero-network (it
      // reads state + the plan); its pending/overdue/failed counts are the same signals the status
      // dot uses. An idle always-on brand skips the three unconditional calls below, so the Neon
      // compute suspends instead of being kept warm every 60s. A null status (unexpected for an
      // always-on brand) fails safe to polling.
      const st = cc.clientSyncStatus();
      const work = !st || hasCloudWork({ pending: st.pendingCount, overdue: st.overdueCount, failed: st.failedCount, inFlight: cloudInFlight() });
      // Active reachability + worker-liveness probe FIRST, before the work steps: it runs
      // even when push is skipped (sync stopped) so the status dot's contact stamp stays
      // honest during quiet periods and picks up a wedged cloud worker. Self-guarded.
      if (work) {
        try { await cc.cloudHealthPing(); }
        catch (e) { logLine('warn', `scheduler: cloud health ping failed for ${who}: ${cc.describeCloudError(e)}`); }
        try { reconcile = await cc.reconcileCloudResults({}); }
        catch (e) { logLine('warn', `scheduler: cloud reconcile failed for ${who}: ${cc.describeCloudError(e)}`); }
      }
      // Read the subscription once: when the cloud has STOPPED this workspace's sync (the
      // trial is exhausted or the spend cap is hit), do NOT push new jobs - the cloud would
      // refuse them anyway, and pushing only spams a refusal. Reconcile + remediate still
      // run so already-fired jobs reconcile and stuck ones can recover. A failed read leaves
      // subView null, so the push proceeds exactly as before (no new gate on a transient error).
      // Neon economy: read the subscription only when there is work (idle -> null -> push self-guards
      // to a no-op anyway, since no work means no eligible due job to push).
      const subView = work ? await cc.getSubscription().catch(() => null) : null;
      if (!work) {
        // Idle: expire a stale cached view instead of polling for a fresh one (see
        // expireIdleSubView). Zero network; the next tick with work re-reads it.
        try {
          const state = loadState();
          if (expireIdleSubView(state)) saveState();
        } catch { /* subView cache is best-effort */ }
        // The single idle exception (see idleWorkerRecheckDue): a worker flagged stale is
        // re-checked at most every 5 min so the warning clears once the cloud recovers.
        let recheckDue = false;
        try { recheckDue = idleWorkerRecheckDue(loadState(), idleWorkerPingAt.get(who)); } catch { /* best-effort */ }
        if (recheckDue) {
          idleWorkerPingAt.set(who, Date.now());
          try { await cc.cloudHealthPing(); }
          catch (e) { logLine('warn', `scheduler: idle worker re-check failed for ${who}: ${cc.describeCloudError(e)}`); }
        }
      }
      if (subView) {
        // Persist the slim view so cloudSyncStatus (the status dot) needs no network
        // call, and self-heal a cloud-side flag drift: cloud says OFF while the local
        // brand is ON -> re-assert (the mirror of the paused path's OFF re-assert).
        cc.cacheSubscriptionView(subView); // best-effort, never throws
        if (subView.alwaysOn === false) {
          logLine('warn', `scheduler: cloud reports ${who} NOT always-on while the local flag is ON - re-asserting`);
          try { await cc.syncBrandFlags({ force: true }); }
          catch (e) { logLine('warn', `scheduler: cloud on-flag re-assert failed for ${who}: ${cc.describeCloudError(e)}`); }
        }
      }
      if (subView && subView.syncStopped) {
        logLine('warn', `scheduler: cloud sync stopped for ${who} (${subView.stopReason}); skipping push`);
      } else {
        try { push = await cc.pushApprovedJobs(); }
        catch (e) { logLine('warn', `scheduler: cloud push failed for ${who}: ${cc.describeCloudError(e)}`); }
      }
      try { remediate = await cc.remediateCloudFailures((reconcile && reconcile.failed) || []); }
      catch (e) { logLine('warn', `scheduler: cloud remediate failed for ${who}: ${cc.describeCloudError(e)}`); }
      // Lift the cloud's staleness holds: the worker parks any job >15 min past due
      // (stale_held) and fires it ONLY on this explicit retrigger. retriggerHeldJobs
      // skips posts already posted locally (the double-post guard) and anchors the
      // backstop below on the handoff (state.cloudRetriggered), so the cloud gets a
      // fresh grace window and local stands down. MUST run before the walk.
      try { await cc.retriggerHeldJobs((reconcile && reconcile.held) || []); }
      catch (e) { logLine('warn', `scheduler: cloud held-retrigger failed for ${who}: ${cc.describeCloudError(e)}`); }
    } catch (e) {
      logLine('warn', `scheduler: cloud-client load failed for ${who}: ${e.message}`);
    }
  } else {
    cloudManagedLogged.delete(publishClientId());
    // Connected but this brand is NOT always-on. The cloud may still hold/fire jobs
    // pushed while the brand WAS on (a disable is best-effort and does not drain the
    // queue), so local firing alone would double-post. Fail-safe, both best-effort:
    //   (a) READ BACK the cloud's terminal results so a post the cloud already fired
    //       flips to posted HERE and the local walk below stands down;
    //   (b) RE-ASSERT this brand's OFF flag to the cloud so a once-failed pause self-heals.
    // Must run BEFORE loadPlanStore so a freshly-reconciled 'posted' post is excluded this run.
    if (cloudConnectedForActive()) {
      const who = publishClientId();
      try {
        const cc = await import('./cloud-client.mjs');
        // Drop the relic markers first, so the gate below reads genuinely in-flight work
        // rather than the residue of posts that finished weeks ago. Zero-network.
        pruneCloudMarkers();
        // Neon economy (Branch B): read back only when the cloud could have fired a DUE
        // cloud-lane post the local walk would otherwise re-fire (or a pushed job is still in
        // flight). A paused brand with nothing due for a cloud lane makes zero Neon calls.
        if (cloudReconcileNeeded(now)) {
          try { await cc.reconcileCloudResults({}); }
          catch (e) { logLine('warn', `scheduler: cloud read-back failed for ${who}: ${cc.describeCloudError(e)}`); }
        }
        // The OFF-flag re-assert is a SEPARATE concern from the double-post read-back: it heals
        // a once-failed pause, which is a rare event, not per-tick work. syncBrandFlags is
        // self-rate-limited (it skips a PUT whose value the cloud already confirmed), so this
        // costs nothing on a steady-state paused brand.
        try { await cc.syncBrandFlags(); }
        catch (e) { logLine('warn', `scheduler: cloud off-flag re-assert failed for ${who}: ${cc.describeCloudError(e)}`); }
      } catch (e) {
        logLine('warn', `scheduler: cloud-client load failed for ${who}: ${e.message}`);
      }
    }
  }
  // R6a gate refinements (ux-audit 2026-08-04 dim-1 proposals 3+5, both opt-in / default
  // OFF): run the two fail-closed sweeps BEFORE the plan store is loaded for the walk, so
  // an aged-out approval (reverted to draft) or a slipped slot (moved forward) is already
  // reflected in `campaigns` this SAME tick, never one tick late. Each self-guards to a
  // no-op when its config field is null, so an un-opted brand's tick is byte-unchanged. A
  // dynamic import avoids the scheduler<->writes static cycle. Best-effort: a failed sweep
  // never blocks the publish walk.
  try {
    const w = await import('./writes.mjs');
    await w.sweepApprovalExpiry({ actor });
    await w.sweepSlotSlip({ actor });
    const { sweepNativeHeld } = await import('./native-settle.mjs');
    await sweepNativeHeld();
  } catch (e) {
    logLine('warn', `scheduler: gate-refinement sweep failed: ${e.message}`);
  }
  await releaseExpiredUploadLimitHolds();
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) {
    appendActivity({ campaign: null, postId: null, platform: null, action: 'run', ok: false, errorCode: 'manifest_error', errorMessage: manifestError, lateMin: null, actor });
    return { ok: false, code: 'manifest_error', message: manifestError };
  }
  let metaBlocked = metaBlockedUntil();
  let metaSkipLogged = false;
  // Generic lane-block skip log (one line per lane per run, the metaSkipLogged
  // pattern) - lanes halted by recordLaneBlock (e.g. X credits depleted).
  const laneBlockSkipLogged = new Set();
  // Cadence cap state: historical (24h audit feed) + this-run counters so a
  // burst of due posts can't all fire in one sweep.
  const cadence = loadMetaCadence();
  const baseMetaStats = metaPublishStats(loadState(), now);
  let metaRunCount = 0;
  let metaRunLastTs = 0;
  let metaCadenceLogged = false;
  // Upload pacing for the youtube lane: decided once per run, before the walk, so the budget
  // goes to the nearest slots whatever order the plans list them in.
  const ytPacing = youtubePacingFor(campaigns, now);
  const ran = [];

  // G6 (ux-audit 2026-08-04): a DUE approved post skipped ONLY for missing
  // media/render used to vanish from this walk with no trace - the post then reads
  // plain red "overdue", which deriveState (lib/plans.mjs) documents as "pendpost
  // was not running", so the operator diagnoses the wrong cause. Record ONE
  // de-duplicated 'media-missing-defer' row per condition streak (the lint-blocked
  // standing-de-dupe pattern below: a still-missing render would otherwise append
  // an identical row every 60s tick, flooding the capped feed). The post stays due
  // and fires on a later tick the moment the file is back.
  const onMediaMissing = (mc, mp) => {
    const due = Date.parse(mp.scheduledAt || '');
    if (Number.isNaN(due) || due > now) return; // not due yet - no misleading pill to explain
    const errorMessage = 'media/render missing on disk - the post stays due and publishes once the file is back';
    const latestForPost = (loadState().activity || []).find((e) => e.campaign === mc.id && e.postId === mp.id);
    const sameStandingDefer = latestForPost && latestForPost.action === 'media-missing-defer' && latestForPost.errorMessage === errorMessage;
    if (sameStandingDefer) return;
    appendActivity({
      campaign: mc.id, postId: mp.id, platform: null, action: 'media-missing-defer', ok: true,
      errorCode: null, errorMessage, lateMin: null, actor,
    });
    logLine('info', `scheduler: ${mc.id}/${mp.id} is due but its media/render is missing on disk - held, stays due (media-missing-defer logged)`);
  };

  // Walk the SACRED shared eligibility enumeration ONCE: the approval filter (and
  // the executionMode/status/media guards) live in eligibleDuePosts so the cloud
  // push (pushApprovedJobs) reuses the exact same filter and can never fork it. A
  // campaign's active/inactive flag is ORGANIZATIONAL only and never gates
  // publishing - approval is the sole gate (owner policy 2026-06-19). This scheduler
  // then layers its run-local DISPATCH POLICY (Meta-368 block, cadence cap,
  // brand-lint) and the due-time lane gate on top; the cloud applies its own.
  // Resolved once for the buildPublishJob second-fence below (the eligibility walk
  // above already skips unsigned posts under review.required; this passes the same
  // flag into the envelope builder so its independent refusal fires too).
  const reviewRequired = getPosting().review?.required === true;
  // Approve before connect (owner decision 2, 2026-11-12): read once per run, lazily (only
  // when a lane is due), so an idle tick reads no account state.
  const waitForConnect = resolveMode() !== 'mock' && getPosting().waitForConnect !== false;
  let accounts = null;
  for (const { campaign: c, post } of eligibleDuePosts(campaigns, { campaign, postId, onMediaMissing })) {
    // A scoping block keeps the per-post body verbatim: collapsing the two former
    // for-loops onto the generator walk above left this body (and its braces)
    // untouched.
    {
      // Mock-id auto-clear (LIVE mode only): fake ids from a stray mock run are
      // cleared and the post parked BEFORE any lane math trusts them.
      if (resolveMode() !== 'mock' && await clearMockIdsIfAny(c, post, actor)) continue;
      let lanes = lanesFor(post, now);
      // A lane with no stored credential WAITS (laneWaitsForConnect): no spawn, so no
      // credential failure, no hold and no retry. The post goes out on the first tick after
      // the owner connects the lane. A cloud lane on a cloud-managed brand is the cloud's to
      // fire (its own block below), so it is never held here.
      if (waitForConnect && lanes.length) {
        if (!accounts) {
          try {
            const { accountStatus, replyLaneAccounts } = await import('./accounts.mjs');
            accounts = { ...accountStatus(), ...replyLaneAccounts() };
          } catch { accounts = {}; }
        }
        lanes = lanes.filter((lane) => {
          if (cloudManaged && CLOUD_LANES.includes(lane)) return true;
          if (!laneWaitsForConnect(lane, accounts)) return true;
          noteWaitForConnect(c.id, post.id, lane);
          return false;
        });
      }
      // An approved post must not go out long after its time by surprise (lib/late-approval.mjs).
      // Read here, acted on below once every other gate has had its say, so a post that still
      // waits for something is not asked about before it could go out. Naming one post
      // ("Publish now", "Try again") IS the answer. A Meta gap the owner set queues posts on
      // purpose, so there the longest grace applies.
      const lateGraceMs = cadence.minGapMinutes > 0 && lanes.includes('meta') ? LATE_SEND_GRACE_MAX_MS : null;
      // A lane the cloud still has, or may already have published: the post is not judged before
      // the cloud has answered (set by the cloud split below).
      let cloudPending = false;
      const lateMinutes = postId ? 0 : lateSendBlocked(post, getPosting(), { now, graceMs: lateGraceMs });
      // The publish claims this post's backstop fires hold (lane -> claimKey), so the
      // dispatch below can CONSUME on success / RELEASE on failure. Empty unless the
      // claim gate below granted a lease (fail-open fires carry no claim).
      const claimedBackstop = new Map();
      // The cloud denied the publish claim for this lane: it is not fired here. Published there,
      // cut off there (nobody knows, so the owner looks), or being published right now.
      const standDown = async (lane, claim, ccClaim) => {
        lanes = lanes.filter((l) => l !== lane);
        if (claim.consumed) {
          logLine('warn', `scheduler: publish claim for ${c.id}/${post.id} (${lane}) already CONSUMED by the cloud (id ${claim.externalId || 'unknown'}) - marking posted, standing down`);
          try {
            // C7: the claim names the platform that produced its id (never guess it).
            await ccClaim.markPostedFromClaim({ campaign: c.id, postId: post.id, platforms: lanePlatforms(lane, post), externalId: claim.externalId || null, platform: claim.externalPlatform || claim.platform || null });
          } catch (e) {
            logLine('warn', `scheduler: mark-posted from consumed claim failed for ${c.id}/${post.id}: ${e.message}`);
          }
        } else if (claim.interrupted === true) {
          // The cloud was cut off while it published this: nobody knows whether it is live, so
          // only the owner's look at the network sends it again.
          cloudPending = true;
          logLine('warn', `scheduler: the cloud was cut off while publishing ${c.id}/${post.id} (${lane}) - held for the owner`);
          try { await ccClaim.holdInterrupted({ campaign: c.id, postId: post.id, lane: lanePlatforms(lane, post)[0] || lane, actor }); }
          catch (e) { logLine('warn', `scheduler: hold failed for ${c.id}/${post.id}: ${e.message}`); }
        } else {
          cloudPending = true; // it is being published right now
          logLine('info', `scheduler: publish claim for ${c.id}/${post.id} (${lane}) held live by '${claim.holder || 'cloud'}' - standing down this tick`);
        }
      };
      // Always-on is off for this project, but the cloud had this job before that. One it was cut
      // off on is still open there, and firing it here blind could be the second publish. Without
      // an answer nothing changes for a project that publishes from this computer.
      if (!cloudManaged && cloudConnectedForActive()) {
        for (const lane of lanes.filter((l) => CLOUD_LANES.includes(l) && !(l === 'meta' && metaOwesOnlyStory(post)) && cloudHasJob(loadState(), c.id, post.id, l))) {
          const claimKey = `${publishClientId()}:${c.id}:${post.id}:${lane}`;
          try {
            const ccClaim = await import('./cloud-client.mjs');
            const claim = await ccClaim.publishClaim('acquire', claimKey, { leaseMs: CLOUD_CLAIM_LEASE_MS, confirmedAt: checkedAt(post, lane) });
            if (claim?.granted) claimedBackstop.set(lane, claimKey);
            else if (claim?.granted === false) await standDown(lane, claim, ccClaim);
          } catch (e) { logLine('warn', `[claim] no answer for ${c.id}/${post.id} (${lane}) with always-on off: ${e.message}`); }
        }
      }
      // Cloud-managed lane split + liveness backstop. Local-only lanes pass through on
      // the normal schedule. A CLOUD lane is the cloud's job UNTIL the post is overdue
      // past the grace (anchored on max(scheduledAt, first push-ack) so a freshly-pushed
      // backlog gives the cloud its window) - then local fires it, because reconcile ran
      // FIRST this tick and the post is provably still unposted. The dispatch below is
      // the normal walk, so every local guard (Meta-368, cadence, brand-lint, inFlight)
      // still applies to a backstop fire.
      // A post the cloud can NEVER fire (cloud-client.mjs cloudFiresPost: a Facebook photo
      // post, an Instagram carousel or feed image while carouselViaCloud is off) is never
      // pushed, so waiting the cloud's grace for it only made it 20 minutes late. Its cloud
      // lanes fire on the normal local schedule, like a local-only lane - UNLESS the cloud
      // has acknowledged the job anyway (pushed before the rules changed): then the cloud
      // may fire it, so it keeps the cloud path below (grace, claim, fail-closed hold) and
      // can never be fired twice. That holds only while the cloud's part is still owed: an
      // alsoStory post whose reel is in owes just its story, which the cloud never
      // publishes (metaOwesOnlyStory), so that lane fires locally right away.
      let cloudNeverFires = false;
      if (cloudManaged && lanes.length) {
        try {
          const ccGate = await import('./cloud-client.mjs');
          cloudNeverFires = !ccGate.cloudFiresPost(post);
        } catch { cloudNeverFires = false; } // unknown: keep the cloud path (the safe side)
      }
      if (cloudManaged && lanes.length) {
        const tickState = loadState();
        const acks = tickState.cloudAccepted || {};
        const retriggers = tickState.cloudRetriggered || {};
        // Reconciled cloud failures are keyed per-POST (campaign:postId) and carry the
        // failing lane + message; a media-fetch fault lets the backstop skip the grace.
        const failures = tickState.cloudFailures || {};
        const postFailure = failures[`${c.id}:${post.id}`];
        const mediaFaultLanes = new Set();
        const due = Date.parse(post.scheduledAt || '');
        const backstopLanes = [];
        const heldLanes = [];
        // Backstop lanes held because the cloud HAS the job but cannot answer the
        // publish claim (the fail-closed leg of the claim gate below).
        const claimWaitLanes = [];
        lanes = lanes.filter((lane) => {
          if (!CLOUD_LANES.includes(lane)) return true; // local-only: normal schedule
          // Only an "Also as story" story is left on the meta lane (the reel's ids are in,
          // e.g. from a cloud job that came back without the story). Its cloud job is
          // settled (metaOwesOnlyStory), so this is local work: no grace, no claim, no
          // fail-closed hold. The minted main ids keep the engine off the reel.
          if (lane === 'meta' && metaOwesOnlyStory(post)) return true;
          if (cloudNeverFires && !cloudHasJob(tickState, c.id, post.id, lane)) return true; // never the cloud's: normal schedule
          if (Number.isNaN(due)) return false;
          // The grace anchors on the LATEST cloud handoff: due time, first push-ack,
          // or a stale-held retrigger (retriggerHeldJobs ran just above) - each one
          // re-opens the cloud's window so exactly ONE firer acts at a time.
          const ack = acks[`${c.id}:${post.id}:${lane}`];
          const ackMs = ack ? Date.parse(ack.at || '') : NaN;
          const retr = retriggers[`${c.id}:${post.id}:${lane}`];
          const retrMs = retr ? Date.parse(retr.at || '') : NaN;
          let anchor = due;
          if (Number.isFinite(ackMs)) anchor = Math.max(anchor, ackMs);
          if (Number.isFinite(retrMs)) anchor = Math.max(anchor, retrMs);
          if (process.env.PENDPOST_DEBUG_GRACE) console.error(`[grace] ${c.id}:${post.id}:${lane} now=${now} due=${due} ackMs=${ackMs} anchor=${anchor} delta=${now-anchor} grace=${CLOUD_BACKSTOP_GRACE_MS} ackKey=${c.id}:${post.id}:${lane} ackRaw=${JSON.stringify(ack)}`);
          // A recorded media-fetch fault for THIS lane bypasses the grace: the cloud
          // provably cannot pull the render, so waiting the full window only delays a
          // publish that must happen locally anyway. Still claim-gated below, so it can
          // never overlap a cloud fire. Cleared automatically once reconcile sees the
          // post posted (cloud-client drops the cloudFailures entry).
          if (postFailure && postFailure.lane === lane && MEDIA_FETCH_FAILURE.test(String(postFailure.message || ''))) {
            mediaFaultLanes.add(lane);
            backstopLanes.push(lane);
            return true;
          }
          if (now - anchor <= CLOUD_BACKSTOP_GRACE_MS) { heldLanes.push(lane); return false; } // the cloud's window
          backstopLanes.push(lane);
          return true;
        });
        // Backstop CLAIM GATE ("truly always-on", piece 1): before a backstop fire,
        // assert the shared publish-claim lease so this fire and a cloud fire can
        // never overlap. Denied + consumed => the cloud already PUBLISHED this job
        // (the claim's externalId is the minted platform id): mark the post posted
        // via the reconcile write path and stand down. Denied + live lease => the
        // cloud worker is firing RIGHT NOW: stand down this tick (the post stays
        // due; the next tick re-checks). NO VERDICT (the claim call threw: network
        // error, HTTP error, config error; or answered without a verdict) splits on
        // whether the cloud has the job (owner decision 2026-10-13, "fail closed for
        // acked jobs"):
        //   - ACKED (cloudHasJob): HOLD. The cloud may already have published it or
        //     be about to (2026-10-12: li-art-of-happiness was cloud-published at
        //     07:01Z, the asleep Mac never reconciled it, and only the Mac's own dead
        //     network stopped 14 backstop re-fires from posting it twice). No local
        //     fire, no publish-hold strike (it is not the post's fault), one
        //     de-duped activity row; the next tick asks again and the normal path
        //     decides once the cloud answers.
        //   - NEVER ACKED: FAIL-OPEN, exactly as before: the cloud cannot be firing
        //     a job it never received, and the backstop exists for the cloud-down case.
        if (backstopLanes.length) {
          let ccClaim = null;
          try { ccClaim = await import('./cloud-client.mjs'); } catch { ccClaim = null; }
          for (const lane of [...backstopLanes]) {
            const claimKey = `${publishClientId()}:${c.id}:${post.id}:${lane}`;
            let claim = null;
            let claimError = null;
            try {
              claim = ccClaim ? await ccClaim.publishClaim('acquire', claimKey, { leaseMs: CLOUD_CLAIM_LEASE_MS, confirmedAt: checkedAt(post, lane) }) : null;
            } catch (e) {
              claim = null;
              claimError = e;
            }
            if (!claim || typeof claim.granted !== 'boolean') {
              const why = claimError ? (ccClaim ? ccClaim.describeCloudError(claimError) : claimError.message) : 'no claim verdict';
              if (!cloudHasJob(tickState, c.id, post.id, lane)) {
                logLine('warn', `[claim] cloud unreachable, backstop proceeds unclaimed: the cloud never acknowledged this job (${c.id}/${post.id} ${lane}): ${why}`);
                continue; // fail-open: no verdict, and the cloud never had the job
              }
              // Fail CLOSED: the cloud has this job and cannot answer the claim.
              backstopLanes.splice(backstopLanes.indexOf(lane), 1);
              lanes = lanes.filter((l) => l !== lane);
              claimWaitLanes.push(lane);
              logLine('warn', `[claim] cloud has ${c.id}/${post.id} (${lane}) but cannot answer the claim (${why}): holding, no local fire until it answers`);
              continue;
            }
            // The cloud ANSWERED (granted / denied / consumed): any hold streak for this
            // lane is over, so a later outage logs a fresh wait row.
            endClaimWaitStreak(`${c.id}:${post.id}:${lane}`);
            if (claim.granted) {
              claimedBackstop.set(lane, claimKey);
              continue;
            }
            // Denied: the cloud holds the claim. Stand this lane down.
            backstopLanes.splice(backstopLanes.indexOf(lane), 1);
            await standDown(lane, claim, ccClaim);
          }
        }
        cloudPending ||= claimWaitLanes.length > 0 || heldLanes.length > 0;
        for (const lane of lateMinutes ? [] : backstopLanes) {
          const viaMediaFault = mediaFaultLanes.has(lane);
          logLine('warn', viaMediaFault
            ? `scheduler: cloud reported a media-fetch failure for ${c.id}/${post.id} (${lane}) - firing locally from the local render`
            : `scheduler: cloud missed ${c.id}/${post.id} (${lane}) past the ${Math.round(CLOUD_BACKSTOP_GRACE_MS / 60000)}m grace - firing locally as backstop`);
          // Standing de-dupe: a post the backstop re-fires every tick (because
          // the fire itself keeps failing) would otherwise append this same row
          // per 60s tick and flood the capped feed.
          const latestForLane = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === lane);
          if (!(latestForLane && latestForLane.action === 'cloud-backstop')) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: lane, action: 'cloud-backstop', ok: true,
              errorCode: null,
              errorMessage: viaMediaFault
                ? 'cloud reported a media fetch failure it cannot clear - publishing locally from the local render'
                : `cloud did not fire within ${Math.round(CLOUD_BACKSTOP_GRACE_MS / 60000)}m of due - publishing locally`,
              lateMin: Number.isNaN(due) ? null : Math.max(0, Math.round((now - due) / 60000)), actor,
            });
          }
        }
        // The run-now dialogs read `ran` as the per-post truth: record lanes the
        // cloud currently owns (inside the handoff grace) so a manual "publish
        // now" can say WHY nothing fired locally instead of flashing success.
        for (const lane of heldLanes) {
          ran.push({
            campaign: c.id, postId: post.id, lane, ok: false,
            errorCode: 'cloud_held',
            errorMessage: 'the cloud owns this lane right now - the local backstop takes over if it does not deliver within 20 minutes',
          });
        }
        // The fail-closed claim hold: surface it ONCE per streak (the standing-skip
        // de-dupe: a hold that lasts the whole sleep would otherwise append a row
        // every 60s tick and flood the capped feed), plus its OWN informational
        // run-now marker (cloud_claim_wait, never cloud_held: that copy promises a
        // 20-minute local backstop, which is exactly what does not happen here) so a
        // manual "publish now" says why nothing fired. No attempt is recorded, so
        // publish-hold never counts it.
        for (const lane of claimWaitLanes) {
          ran.push({
            campaign: c.id, postId: post.id, lane, ok: false,
            errorCode: 'cloud_claim_wait',
            errorMessage: CLOUD_CLAIM_WAIT_MESSAGE,
          });
          // One row per hold STREAK: a streak starts when no state.cloudClaimWait entry
          // exists (first hold, or the first after a claim verdict ended the last one).
          // Within a streak the latest-row check still re-logs if the row was pushed
          // out of reach by another row for this lane.
          const newStreak = beginClaimWaitStreak(`${c.id}:${post.id}:${lane}`, now);
          const latestForLane = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === lane);
          const sameStandingWait = !newStreak && latestForLane && latestForLane.action === 'cloud-claim-wait';
          if (!sameStandingWait) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: lane, action: 'cloud-claim-wait', ok: true,
              errorCode: null, errorMessage: CLOUD_CLAIM_WAIT_MESSAGE,
              lateMin: Number.isNaN(due) ? null : Math.max(0, Math.round((now - due) / 60000)), actor,
            });
          }
        }
      }
      // Generic lane block (lib/state.mjs recordLaneBlock): an account-level
      // terminal refusal (X HTTP 402 credits) halted a whole lane. Mirror the
      // Meta-368 skip: drop the lane BEFORE dispatch, record NO per-post attempt
      // (the post stays due; resuming the lane lets it fire), log once per run.
      if (lanes.length) {
        const blockedNow = lanes.filter((l) => l !== 'meta' && isLaneBlocked(l));
        if (blockedNow.length) {
          for (const l of blockedNow) {
            // The run-now readers (PostDetail onPublishNow, PlannerRunNowDialog) treat
            // an EMPTY `ran` for a post as "the scheduler beat me / not due" and print
            // that. A halted lane drops here with no attempt, so without a marker the
            // manual click would read as a scheduler race - the exact lie this fixes.
            // Mirror the cloud_held informational row above: a per-run `ran` entry
            // (never appendActivity, so it cannot flood Activity) carrying the honest
            // reason. The client maps errorCode 'lane_halted' to the resume copy.
            const b = getLaneBlock(l);
            ran.push({
              campaign: c.id, postId: post.id, lane: l, ok: false,
              errorCode: 'lane_halted',
              errorMessage: `${l} lane is paused (${(b && (b.code || b.reason)) || 'lane block'}) - resume the lane to publish`,
            });
            if (laneBlockSkipLogged.has(l)) continue;
            laneBlockSkipLogged.add(l);
            logLine('info', `scheduler: ${l} lane blocked (${(b && (b.code || b.reason)) || 'lane block'}) - skipping ${l} publishes this run`);
          }
          lanes = lanes.filter((l) => !blockedNow.includes(l));
        }
      }
      if (metaBlocked && lanes.includes('meta')) {
        if (!metaSkipLogged) {
          logLine('info', `scheduler: Meta lane blocked until ${metaBlocked} - skipping Meta publishes this run`);
          metaSkipLogged = true;
        }
        lanes = lanes.filter((l) => l !== 'meta');
      }
      if (lanes.includes('meta')) {
        const effCount = baseMetaStats.count + metaRunCount;
        const effLastTs = Math.max(baseMetaStats.lastTs, metaRunLastTs);
        const capHit = effCount >= cadence.maxPer24h;
        const gapHit = effLastTs > 0 && (now - effLastTs) < cadence.minGapMinutes * 60000;
        if (capHit || gapHit) {
          if (!metaCadenceLogged) {
            // capHit is the real Instagram ceiling (100/24h by default); gapHit
            // only fires when an owner sets a manual minGapMinutes in Settings.
            const reason = capHit
              ? `Instagram 24h limit reached (${effCount}/${cadence.maxPer24h})`
              : `min gap ${cadence.minGapMinutes}m not elapsed`;
            logLine('info', `scheduler: Meta lane deferred - ${reason}; post stays due for a later tick`);
            const errorMessage = capHit
              ? `Instagram 24h limit reached (${effCount}/${cadence.maxPer24h}) - stays due`
              : `minimum gap ${cadence.minGapMinutes} min not yet elapsed - stays due`;
            // One audit entry per run so a deferred-but-due Meta post is never
            // silently suppressed (it stays due for a later tick, not dropped).
            // Defense-in-depth de-dupe: a still-deferred post would otherwise
            // append an identical row every tick (60s), flooding the feed and
            // evicting real history (ACTIVITY_CAP). Skip when the latest activity
            // entry for THIS post is already the same standing defer - log only
            // when the state changes (count ticks up, or it finally clears).
            const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id);
            const sameStandingDefer = latestForPost && latestForPost.action === 'cadence-defer' && latestForPost.errorMessage === errorMessage;
            if (!sameStandingDefer) {
              appendActivity({
                campaign: c.id, postId: post.id, platform: 'meta', action: 'cadence-defer', ok: true,
                errorCode: null, errorMessage, lateMin: null, actor,
              });
            }
            metaCadenceLogged = true;
          }
          lanes = lanes.filter((l) => l !== 'meta');
        }
      }

      // US-LINT-06 fail-closed brand-lint gate: a caption that trips any
      // severity:"error" rule for a lane's target platform MUST NOT publish.
      // Drop the lane, mint no platform id, do not retry-loop, and record one
      // clear `lint-blocked` activity entry - exactly like the other guards.
      if (lanes.length) {
        const blockedLanes = [];
        for (const lane of lanes) {
          const blocked = lintBlock(lane, post);
          if (!blocked) continue;
          blockedLanes.push(lane);
          const ruleId = blocked.finding ? blocked.finding.rule : 'brand-lint';
          const errorMessage = `brand_lint error (${ruleId}) on ${blocked.platform} caption - publish blocked, fix the caption to ship`;
          // Standing de-dupe (same rationale as cadence-defer): a lint-blocked
          // post stays due and would re-append this identical row every 60s
          // tick, flooding the capped feed. Log only when the state changes.
          const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === blocked.platform);
          const sameStandingBlock = latestForPost && latestForPost.action === 'lint-blocked' && latestForPost.errorMessage === errorMessage;
          if (!sameStandingBlock) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: blocked.platform, action: 'lint-blocked', ok: false,
              errorCode: 'invalid_input',
              errorMessage,
              lateMin: null, actor,
            });
          }
          logLine('info', `scheduler: ${c.id}/${post.id} ${lane} lane blocked by brand_lint error (${ruleId}) for ${blocked.platform} - not publishing`);
        }
        if (blockedLanes.length) lanes = lanes.filter((l) => !blockedLanes.includes(l));
      }

      // Enforced pre-flight fence: the fail-closed backstop for a post that reached the
      // scheduler with a content-integrity blocker (an A/V-desynced reel, a caption over
      // cap, a malformed poll/carousel, ...) - either approved before this shipped, or
      // force-approved. Sits AFTER the Meta-368/cadence/brand-lint drops on purpose: those
      // lanes are already out of `lanes`, so this never re-drops or double-logs one they
      // own. Drops the lane, mints no platform id, records ONE de-duped `preflight-blocked`
      // row - byte-for-byte the lint gate above. needsSetup lanes are NOT dropped here
      // (laneBlockers excludes them): connection failures stay the engine's + publishHold's
      // job. Dynamic import breaks the scheduler<->writes static cycle (cached after first).
      if (lanes.length) {
        const w = await import('./writes.mjs');
        const ctx = w.preflightContext(post);
        const blockedLanes = [];
        for (const lane of lanes) {
          let blocked = null;
          for (const platform of lanePlatforms(lane, post)) {
            const { problems, needsSetup } = w.lanePreflight(post, platform, ctx);
            if (problems.length && needsSetup !== true) { blocked = { platform, problem: problems[0] }; break; }
          }
          if (!blocked) continue;
          blockedLanes.push(lane);
          const errorMessage = `pre-flight blocked on ${blocked.platform}: ${blocked.problem} - fix and re-approve to ship`;
          // Standing de-dupe (same rationale as the lint/cadence guards): a blocked post
          // stays due and would re-append this identical row every tick - log on change only.
          const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === blocked.platform);
          const sameStandingBlock = latestForPost && latestForPost.action === 'preflight-blocked' && latestForPost.errorMessage === errorMessage;
          if (!sameStandingBlock) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: blocked.platform, action: 'preflight-blocked', ok: false,
              errorCode: 'not_ready',
              errorMessage,
              lateMin: null, actor,
            });
          }
          logLine('info', `scheduler: ${c.id}/${post.id} ${lane} lane blocked by pre-flight (${blocked.problem}) for ${blocked.platform} - not publishing`);
        }
        if (blockedLanes.length) lanes = lanes.filter((l) => !blockedLanes.includes(l));
      }

      // YouTube upload pacing: hold an upload the 24h budget has no room for this tick. The post
      // keeps its approval and stays owed; a later tick uploads it once the window frees up. An
      // explicit single-post run (Publish now) goes ahead whenever the budget has room at all.
      // One de-duped activity row per standing hold (the cadence-defer pattern), so the wait is
      // visible on the post without flooding the feed every 60s tick.
      if (lanes.includes('youtube')) {
        const pacedKey = `${c.id}/${post.id}`;
        const mayUpload = postId ? ytPacing.used < ytPacing.cap : ytPacing.allowed.has(pacedKey);
        if (!mayUpload) {
          const q = ytPacing.queue.find((x) => x.key === pacedKey);
          const at = q && Number.isFinite(q.projectedAt) ? new Date(q.projectedAt).toISOString().slice(0, 16).replace('T', ' ') : null;
          // The run-now marker (the cloud_held pattern): a click learns WHEN the video uploads.
          ran.push({
            campaign: c.id, postId: post.id, lane: 'youtube', ok: false, errorCode: 'upload_paced',
            errorMessage: `today's ${ytPacing.cap} YouTube uploads are used - this one waits for the next free place`,
            retryAt: q && Number.isFinite(q.projectedAt) ? new Date(q.projectedAt).toISOString() : null,
            cap: ytPacing.cap,
          });
          const errorMessage = `YouTube upload limit (${ytPacing.cap} per 24h): the room goes to nearer slots first - uploads${at ? ` at about ${at} UTC` : ' once the window frees up'}${q && q.late ? ', too late for its slot' : ', still before its slot'}`;
          const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === 'youtube');
          const sameStandingDefer = latestForPost && latestForPost.action === 'upload-pacing-defer' && latestForPost.errorMessage === errorMessage;
          if (!sameStandingDefer) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: 'youtube', action: 'upload-pacing-defer', ok: true,
              errorCode: null, errorMessage, lateMin: null, actor,
            });
            logLine('info', `scheduler: ${c.id}/${post.id} youtube upload held by the ${ytPacing.cap}/24h upload cap${at ? ` until about ${at} UTC` : ''}`);
          }
          lanes = lanes.filter((l) => l !== 'youtube');
        }
      }

      // The late gate. Whatever holdLateApproved answers, nothing is sent this tick: a lost race
      // or a failed write is judged again on the next one.
      if (lateMinutes) {
        const lateLanes = lanes.filter((l) => !RECOVERY_LANES.has(l));
        if (lateLanes.length) {
          const w = await import('./writes.mjs');
          const pending = lateLanes[0] === 'meta' ? lanePlatforms('meta', post).find((p) => !(PLATFORM_ID_FIELDS[p] || []).some((f) => post.ids?.[f])) : null;
          const res = cloudPending ? { ok: true } : await w.holdLateApproved({ campaign: c.id, postId: post.id, lane: pending || lanePlatforms(lateLanes[0], post)[0] || lateLanes[0], graceMs: lateGraceMs, actor });
          if (!res.ok) logLine('warn', `scheduler: ${c.id}/${post.id} is ${lateMinutes} min late and could not be put on hold (${res.message}) - not sent`);
          for (const lane of lateLanes) {
            ran.push({ campaign: c.id, postId: post.id, lane, ok: false, errorCode: 'late_choice', errorMessage: `its time passed ${lateMinutes} min ago - not sent without asking` });
          }
          lanes = lanes.filter((l) => RECOVERY_LANES.has(l));
        }
      }

      // Release any backstop claim whose lane a LOCAL dispatch gate above (the
      // Meta-368 block, the cadence cap, brand-lint) dropped AFTER the claim was
      // granted: local will not fire it this tick, so the cloud must not be left
      // waiting out a 15-minute lease for a fire that never happens. Best-effort.
      if (claimedBackstop.size) {
        for (const [lane, heldKey] of [...claimedBackstop]) {
          if (lanes.includes(lane)) continue;
          claimedBackstop.delete(lane);
          try {
            const ccRelease = await import('./cloud-client.mjs');
            await ccRelease.publishClaim('release', heldKey);
          } catch (e) {
            logLine('warn', `[claim] release failed for ${heldKey}: ${e.message}`);
          }
        }
      }

      if (!lanes.length) continue;

      const key = `${c.id}/${post.id}`;
      if (inFlight.has(key)) continue;
      inFlight.add(key);
      try {
        const planAbs = path.resolve(activeRoot(), c.path);
        const clientId = publishClientId();
        const due = Date.parse(post.scheduledAt || '');
        const lateMin = Number.isNaN(due) ? null : Math.max(0, Math.round((now - due) / 60000));
        for (const lane of lanes) {
          // Build the cloud-ready publish-job envelope, then dispatch it locally.
          // buildPublishJob is the SECOND approval fence (lib/publish-job.mjs): the
          // post is already approval-filtered above, but if the builder ever refuses
          // (unapproved or self-approved), record it and skip the lane - never
          // publish a post the gate would forbid.
          let job;
          try {
            job = buildPublishJob(post, lane, {
              clientId,
              campaign: c.id,
              planPath: c.path,
              command: ENGINES[lane].command,
              timeoutMs: ENGINES[lane].timeoutMs,
              lanePlatforms: lanePlatforms(lane, post),
              reviewRequired,
              now,
            });
          } catch (e) {
            appendActivity({
              campaign: c.id, postId: post.id, platform: lane, action: 'publish-refused', ok: false,
              errorCode: e.code || 'refused',
              errorMessage: String(e.message || e).slice(0, 300), lateMin, actor,
            });
            continue;
          }
          // Spec 51 (insertion A): signed authorization, minted AFTER the builder's
          // fences and BEFORE the engine runs. Hashes the RAW post re-read from disk
          // (the bytes the engine is about to read) and fences approvedHash ===
          // finalParamsHash. The split fence: a TRUE mismatch refuses (signs nothing,
          // fires nothing); a MISSING fingerprint, an unreadable plan or an unavailable
          // key does NOT block - the lane fires as before, just without a receipt (owner
          // decision 2026-09-09). The dynamic import mirrors the writes.mjs precedent
          // above (scheduler <-> plans/planWrite cycle safety).
          const rc = await import('./receipts.mjs');
          // Guarded against an unexpected throw out of mintAuthorizations (it is
          // documented to always resolve, never reject, but a cross-module call in
          // this loop is defended anyway, matching the idiom used for the other
          // async calls here e.g. the cloud-client and verify.mjs imports below) -
          // degrade to "fire without a receipt" rather than let it abort the tick.
          let minted;
          try {
            minted = await rc.mintAuthorizations({ campaign: c.id, post, lane, planAbs, platforms: lanePlatforms(lane, post), clientId, now });
          } catch (e) {
            logLine('warn', `[attest] mintAuthorizations threw for ${c.id}/${post.id} ${lane}: ${e.message} - firing without a receipt`);
            minted = { ok: true, statements: {} };
          }
          if (!minted.ok) { // ONLY code:'stale_content' (a true mismatch) reaches here
            const latestForLane = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === lane);
            const sameStanding = latestForLane && latestForLane.action === 'publish-refused' && latestForLane.errorCode === minted.code && latestForLane.errorMessage === minted.message;
            if (!sameStanding) appendActivity({ campaign: c.id, postId: post.id, platform: lane, action: 'publish-refused', ok: false, errorCode: minted.code, errorMessage: minted.message, lateMin, actor });
            continue;
          }
          // A degraded-but-not-tampered mint fires WITHOUT a receipt; warn (one line,
          // no feed row) only for the operator-actionable degrades. no_fingerprint (a
          // legacy post) and post_missing fire quietly.
          if (minted.unattested === 'key_unavailable' || minted.unattested === 'plan_unreadable') {
            logLine('warn', `[attest] ${c.id}/${post.id} ${lane}: ${minted.message} - firing without a receipt`);
          }
          if (Object.keys(minted.statements).length) {
            // The engine has not been spawned yet, so the plan lock is free. Merge the
            // authorization map, never clobber a sibling platform. Attestation is
            // ADDITIVE (never a publish gate): a lock timeout or disk error here must
            // not abort the whole tick for every remaining post/lane (the enclosing
            // try at :1205 has no catch, only a finally, so an unguarded throw would
            // propagate all the way out of runDue). Warn and fire the lane anyway,
            // matching the wrapped-mutatePlan idiom used above (clearMockIdsIfAny,
            // ~:692) and in recordReceipts.
            try {
              await mutatePlan(planAbs, (plan) => {
                const p = (plan.posts || []).find((x) => x.id === post.id);
                if (!p) return null;
                p.attestation = { ...(p.attestation || {}), ...minted.statements };
                return p;
              });
            } catch (e) {
              logLine('warn', `[attest] authorization write failed for ${c.id}/${post.id} ${lane}: ${e.message} - firing without a stored attestation`);
            }
          }
          // Fire-time thread resolution: when this post replies to a sibling whose
          // tweet id is already known in-memory, hand it to the engine explicitly.
          // (When the parent published earlier THIS tick the in-memory copy is
          // stale - the engine then resolves from the live plan file it re-reads.)
          const dispatchOpts = {};
          if (lane === 'x' && post.xReplyTo) {
            const parent = (c.posts || []).find((p) => p.id === post.xReplyTo);
            const parentTweetId = parent && parent.ids && parent.ids.xPostId;
            if (parentTweetId) dispatchOpts.replyToTweetId = String(parentTweetId);
          }
          // Attempts stamped at/after this instant were recorded by THIS engine run
          // (engines and the mock driver stamp ts with new Date().toISOString()).
          const fireStartMs = Date.now();
          // The status is shared by all networks of the post (lib/open-lanes.mjs).
          const several = (post.platforms || []).length > 1 && !RECOVERY_LANES.has(lane);
          let before = null;
          if (several) {
            try { before = await openForLane(planAbs, post.id); } catch (e) { logLine('warn', `scheduler: ${c.id}/${post.id} ${lane} could not be opened: ${e.message}`); }
          }
          const { err, envelope, stderrTail } = await dispatchPublishJob(job, planAbs, actor, dispatchOpts);
          const results = envelope?.results || [];
          if (several) {
            try {
              await settleAfterLane(planAbs, post.id, { before, platforms: lanePlatforms(lane, post) });
            } catch (e) { logLine('warn', `scheduler: ${c.id}/${post.id} status after ${lane} could not be set: ${e.message}`); }
          }
          const blockRows = [];
          for (const r of results) {
            // Thread wait (errorCode parent_unpublished): the reply's parent has not
            // published yet - the post STAYS DUE for a later tick (deferred, never a
            // failure). Same standing-defer dedupe as cadence-defer above, so a
            // waiting reply doesn't append an identical row every 60s tick.
            if (!r.ok && r.errorCode === 'parent_unpublished') {
              const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id);
              const sameStandingDefer = latestForPost && latestForPost.action === 'thread-defer';
              if (!sameStandingDefer) {
                appendActivity({
                  campaign: c.id, postId: post.id, platform: r.platform, action: 'thread-defer', ok: true,
                  errorCode: null,
                  errorMessage: r.errorMessage || 'waiting for the thread parent to publish - stays due',
                  lateMin, actor,
                });
              }
              continue;
            }
            // Account-level credits refusal (X HTTP 402): ONE failure arms the
            // lane-wide block so every later post on this lane is skipped (no retry
            // burn) until the operator resumes the lane. This is a STATE decision, so
            // it must run BEFORE the standing-failure feed de-dupe below - a resumed
            // lane whose credits are still out re-fails IDENTICALLY, and de-duping
            // that row must not also swallow the re-arm (or the breaker never trips
            // again and the post hammers the API every tick). recordLaneBlock is
            // itself idempotent (!isLaneBlocked), so running it early is safe.
            if (!r.ok && r.platform && r.platform !== 'meta'
              && (r.errorCode === 'credits' || /HTTP 402/.test(String(r.errorMessage || '')))
              && !isLaneBlocked(r.platform)) {
              recordLaneBlock(r.platform, { code: 'credits', reason: r.errorMessage || 'the platform API refused to publish: credits depleted' });
              logLine('warn', `scheduler: ${r.platform} lane BLOCKED after a credits refusal (${String(r.errorMessage || '').slice(0, 120)}) - halting the lane until the operator resumes it`);
            }
            // A failed PUBLISH row for this post is a candidate attempt (recorded after
            // the loop, only when the engine did not record one itself). Collected
            // BEFORE the feed de-dupe below for the same reason as the credits check:
            // the de-dupe must not swallow a state decision. Excluded: non-publish rows
            // (a failed first comment on a published post) and the yt skipRow state
            // guards (publish_hold: already held; not_approved: not a failure).
            if (!r.ok && (!r.postId || r.postId === post.id)
              && (/^publish/.test(r.action || '') || r.action === 'schedule-native')
              && r.errorCode !== 'publish_hold' && r.errorCode !== 'not_approved') {
              blockRows.push(r);
            }
            // Standing-failure de-dupe (same rationale as cadence-defer above): a
            // post stuck on a config-shaped refusal (e.g. IG image without a public
            // URL) re-fails identically every 60s tick and would flood the capped
            // activity feed, evicting real history. Append only when the failure
            // CHANGES (different code/message) or the post finally succeeds.
            if (!r.ok) {
              const latestForLane = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === r.platform);
              const sameStandingFailure = latestForLane && latestForLane.ok === false
                && latestForLane.action === r.action
                && latestForLane.errorCode === (r.errorCode || 'engine_failure')
                && latestForLane.errorMessage === (r.errorMessage || null);
              if (sameStandingFailure) continue;
            }
            appendActivity({
              campaign: c.id, postId: post.id, platform: r.platform, action: r.action,
              ok: Boolean(r.ok),
              errorCode: r.ok ? null : r.errorCode || 'engine_failure',
              errorMessage: r.ok ? null : (r.errorMessage || null),
              lateMin, actor,
            });
            // Feed the cadence cap so a same-sweep burst throttles correctly.
            if (r.ok && (r.platform === 'instagram' || r.platform === 'facebook') && /^publish/.test(r.action || '')) {
              metaRunCount += 1;
              metaRunLastTs = now;
            }
          }
          // Block rows count toward the publish-hold cap. The engines' pre-submit
          // checks (captionBlockRow, carouselBlockRow, pollBlockRow, avSyncBlockRow,
          // the media_missing / unsupported rows, the yt skipRow, a token-mint
          // needs_scope row) push an ok:false row and `continue` WITHOUT appendAttempt,
          // so the only trace was the de-duplicated feed row above and the post stayed
          // owed: the engine was re-spawned every 60s tick forever. Record the row as
          // a failed attempt here - the one seam every lane's result rows pass through,
          // like the zero-row branches below - unless the engine already recorded an
          // attempt for that platform during this run (a ts at/after fireStartMs), so
          // a real platform failure is never double-counted. Content-class codes park
          // on the first strike (publish-hold CONTENT_BLOCK_CODES); the rest ride the
          // generic 3-strike cap, except a credential failure (needs_scope and kin), which
          // parks on the first strike with recovery 'reconnect' (publish-hold
          // isCredentialFailure). Either way post.lastFailure carries the row's message.
          if (blockRows.length) {
            try {
              await mutatePlan(planAbs, (plan) => {
                const p = (plan.posts || []).find((x) => x.id === post.id);
                if (!p) return;
                const done = new Set();
                for (const r of blockRows) {
                  const platform = r.platform || lanePlatforms(lane, post)[0] || lane;
                  if (done.has(platform)) continue;
                  done.add(platform);
                  const recorded = (Array.isArray(p.attempts) ? p.attempts : [])
                    .some((a) => a && a.platform === platform && Date.parse(a.ts) >= fireStartMs);
                  if (recorded) continue;
                  // `r.error` is the P9 degrade shape some rows use instead of errorCode
                  // (nostr's not-configured row: error 'needs_scope'), so the credential
                  // class reaches publish-hold instead of a bare engine_failure.
                  recordAttempt(p, {
                    ts: new Date().toISOString(), platform, action: 'publish',
                    ok: false, errorCode: r.errorCode || r.error || 'engine_failure',
                    errorMessage: String(r.errorMessage || 'the engine refused this post without a reason').slice(0, 300),
                    lateMin, actor,
                  });
                }
              });
            } catch (e) {
              logLine('warn', `scheduler: could not record the block-row attempt for ${c.id}/${post.id} ${lane}: ${e.message}`);
            }
          }
          let silentSkip = false;
          if (!results.length && (err || envelope?.ok === false)) {
            const errorMessage = String(envelope?.error || stderrTail || err?.message || 'engine exited with no result').slice(0, 300);
            // Standing-failure de-dupe (the sameStandingSkip / sameStandingFailure pattern):
            // an engine that keeps dying the SAME way would otherwise append an identical
            // row every 60s tick and flood the capped feed. The attempt below is still
            // recorded every tick, so the publish-hold cap keeps counting.
            const latestCrash = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === lane);
            const sameStandingCrash = latestCrash && latestCrash.ok === false && latestCrash.action === 'engine-run'
              && latestCrash.errorCode === 'engine_failure' && latestCrash.errorMessage === errorMessage;
            if (!sameStandingCrash) {
              appendActivity({
                campaign: c.id, postId: post.id, platform: lane, action: 'engine-run', ok: false,
                errorCode: 'engine_failure',
                errorMessage,
                lateMin, actor,
              });
            }
            // The engine died BEFORE it could record a per-post attempt (a top-of-
            // publish-due credential throw such as reddit's "credentials missing in
            // .env", a requireEnv process.exit, a crash, a timeout) - so the engine's
            // own appendAttempt never ran and publish-hold's cap never counted it.
            // The 2026-09-23 incident: a credential-less Reddit post re-fired
            // every 60s tick for ~46h. The dispatch is --only this post, so the failure
            // is attributable to it: record it as a failed attempt here, the ONE seam
            // every lane's zero-row failure passes through, so the same 3-strike
            // hold / transient backoff applies, and a credential message ("credentials
            // missing", "<VAR> missing in .env") parks on the first strike with recovery
            // 'reconnect' (publish-hold isCredentialFailure) (needsSetup lanes are deliberately left
            // to "engine refusal + publishHold" by laneBlockers - this makes that true).
            try {
              await mutatePlan(planAbs, (plan) => {
                const p = (plan.posts || []).find((x) => x.id === post.id);
                if (!p) return;
                recordAttempt(p, {
                  ts: new Date().toISOString(), platform: lanePlatforms(lane, post)[0] || lane, action: 'publish',
                  ok: false, errorCode: 'engine_failure', errorMessage, lateMin, actor,
                });
              });
            } catch (e) {
              logLine('warn', `scheduler: could not record the engine failure attempt for ${c.id}/${post.id} ${lane}: ${e.message}`);
            }
          } else if (!results.length) {
            // Defense in depth: an ok envelope with ZERO rows for a dispatched due
            // lane means the engine skipped the post without saying why (the x-02
            // over-cap incident: an internal `continue` with no result row read as
            // success and the post stayed overdue invisibly, forever). Every engine
            // skip branch now pushes a result row (e.g. yt-social.mjs skipRow), so
            // this path should be unreachable - but if it fires, carry the engine's
            // OWN stderr tail (its `[skip]/[warn]` line names the real reason) instead
            // of the old generic guess, so the next incident is self-explaining rather
            // than needing a manual dry-run. Confirm on DISK that the post is still
            // unposted (an engine that raced a just-published state legitimately
            // returns no row), then record it.
            try {
              const diskPlan = JSON.parse(fs.readFileSync(planAbs, 'utf8'));
              const diskPost = (diskPlan.posts || []).find((p) => p.id === post.id);
              if (diskPost && diskPost.status !== 'posted') {
                silentSkip = true;
                const skipReason = stderrTail
                  ? `engine skipped this post without a result row - ${String(stderrTail).trim().slice(0, 240)}`
                  : 'engine returned no result for this due post - it was skipped without a reason; check the caption/media against the lane limits';
                const latestForLane = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id && e.platform === lane);
                const sameStandingSkip = latestForLane && latestForLane.ok === false && latestForLane.errorCode === 'no_result'
                  && latestForLane.errorMessage === skipReason;
                if (!sameStandingSkip) {
                  appendActivity({
                    campaign: c.id, postId: post.id, platform: lane, action: 'engine-run', ok: false,
                    errorCode: 'no_result',
                    errorMessage: skipReason,
                    lateMin, actor,
                  });
                }
                // Count the silent skip toward the publish-hold cap, exactly like the
                // zero-row crash branch above. The feed row is de-duplicated, but that
                // alone left the post owed: the engine was re-spawned every 60s tick
                // forever (a reddit post with no subreddit skipped with a bare [warn]
                // and `continue`). The dispatch is --only this post, so the skip is
                // attributable to it; after MAX_PUBLISH_ATTEMPTS the post parks as a
                // visible publish-failed with this reason, for the operator to fix.
                await mutatePlan(planAbs, (plan) => {
                  const p = (plan.posts || []).find((x) => x.id === post.id);
                  if (!p) return;
                  recordAttempt(p, {
                    ts: new Date().toISOString(), platform: lanePlatforms(lane, post)[0] || lane, action: 'publish',
                    ok: false, errorCode: 'engine_silent_skip', errorMessage: skipReason, lateMin, actor,
                  });
                });
              }
            } catch (e) {
              // Unreadable plan - the manifest gate reports that separately; a failed
              // attempt write only delays the cap by a tick.
              logLine('warn', `scheduler: could not record the silent-skip attempt for ${c.id}/${post.id} ${lane}: ${e.message}`);
            }
          }
          // Spec 51 (insertion B + C): one signed receipt per AUTHORIZED platform, keyed
          // by the result row's platform; a zero-row run yields a failure receipt per
          // platform with the same code the activity rows chose above (no_result on a
          // confirmed silent skip, else engine_failure). Best-effort against the plan
          // lock (the engine has exited); a write failure logs warn and never undoes the
          // publish. recordReceipts also mirrors `attest` onto the fire rows appended
          // just above (insertion C). Empty authorizations (a legacy / degraded fire) is
          // a safe no-op, so the two maps never fall out of step.
          //
          // platformId backfill: recordReceipts resolves outcome.platformId from
          // PLATFORM_ID_FIELDS against the POST, never from the result row's `r.id` -
          // the mock driver omits `id` from its result rows (it mutates the post
          // in-process and lets the plan write carry the id), while live engines echo
          // it inconsistently across lanes. Both the mock driver (handlePublish) and
          // every live engine (savePlan) persist the freshly minted id to `planAbs`
          // synchronously BEFORE printing the envelope this dispatch just parsed, so a
          // fresh disk read here sees the exact bytes either driver just wrote. Fall
          // back to the pre-fire in-memory post on a read failure - recordReceipts then
          // simply resolves a null platformId, never a crash.
          let firedPost = post;
          try {
            const firedPlan = JSON.parse(fs.readFileSync(planAbs, 'utf8'));
            const found = (firedPlan.posts || []).find((p) => p.id === post.id);
            if (found) firedPost = found;
          } catch { /* best-effort re-read; recordReceipts degrades to a null platformId */ }
          // recordReceipts already self-guards its own plan write and activity mirror
          // (both best-effort, warn-and-continue), but the call site itself is
          // guarded too for consistency with mintAuthorizations above: the publish
          // already happened by this point, so an unexpected throw here must never
          // propagate and abort the tick for the remaining posts/lanes.
          try {
            await rc.recordReceipts({
              campaign: c.id, post: firedPost, lane, planAbs, clientId,
              authorizations: minted.statements, results,
              laneFailure: results.length ? null : { errorCode: silentSkip ? 'no_result' : 'engine_failure' },
            });
          } catch (e) {
            logLine('warn', `[attest] recordReceipts threw for ${c.id}/${post.id} ${lane}: ${e.message}`);
          }
          if (envelope?.blocked368) {
            metaBlocked = metaBlockedUntil() || 'now';
            appendActivity({
              campaign: c.id, postId: post.id, platform: 'meta', action: 'circuit-breaker', ok: false,
              errorCode: 'blocked_368', errorMessage: 'Meta action blocked (368) - Meta lane paused', lateMin, actor,
            });
          }
          // `ran` is the run-now dialogs' per-post truth: a lane is ok ONLY when
          // a result row actually succeeded and none failed. An ok envelope
          // around a failing row (the IG no-public-URL case) must not read as
          // published - that was the "says published, jumps back to overdue" bug.
          const outcome = laneOutcomeRows(results);
          const anyOk = outcome.some((r) => r.ok);
          const failRow = outcome.find((r) => !r.ok);
          const ranOk = !err && envelope?.ok !== false && !silentSkip && anyOk && !failRow;
          ran.push({
            campaign: c.id, postId: post.id, lane, ok: ranOk,
            errorCode: ranOk ? null : (failRow?.errorCode || (err || envelope?.ok === false ? 'engine_failure' : 'no_result')),
            errorMessage: ranOk ? null : String(failRow?.errorMessage || envelope?.error || err?.message || 'engine returned no result for this due post').slice(0, 300),
          });
          // Radar's per-search stats (relevance plan 1d): a reply that just went out counts as
          // "replied" for the search that found its thread. Dynamic like the other radar hooks on
          // this path, and best-effort: a stats write never touches the publish outcome.
          if (ranOk && post.radarReplyTo && post.radarReplyTo.externalId) {
            try {
              const { bumpForSignal, labelSignalImplicit } = await import('./radar-tuner.mjs');
              const st = loadState();
              const rSrc = String(post.radarReplyTo.source || lane).toLowerCase();
              const rExt = String(post.radarReplyTo.externalId);
              // 'replied' named explicitly: the call used to pass no field, which bumpQueryStat
              // ignores, so a published reply never counted for its search's precision.
              const counted = bumpForSignal(st, rSrc, rExt, 'replied');
              // Radar 2.0 step 2: a reply a HUMAN approved and that just went out is an implicit
              // "more like this". A reply the auto-approve policy (policy:*) or an agent (agent:*)
              // approved is not the owner's judgement and teaches nothing.
              const approver = String(post.approvalBy || '').trim();
              const humanApproved = post.approval === 'approved' && approver && !/^(policy|agent):/i.test(approver);
              const labelled = humanApproved ? labelSignalImplicit(st, { source: rSrc, externalId: rExt }, 'more') : false;
              if (counted || labelled) saveState();
            } catch { /* stats are a bonus */ }
          }
          // Settle this lane's backstop publish claim (only when the gate granted one):
          // a successful fire CONSUMES it with the minted platform id (permanent - the
          // cloud worker then records the job done-idempotent instead of re-firing); a
          // failed fire RELEASES it so the cloud can take over immediately instead of
          // waiting out the lease. Best-effort: a claim hiccup never undoes a publish,
          // and an unreachable cloud leaves the lease to expire on its own.
          const heldClaimKey = claimedBackstop.get(lane);
          if (heldClaimKey) {
            claimedBackstop.delete(lane);
            const fired = !err && envelope?.ok !== false && results.some((r) => r.ok);
            const minted = results.find((r) => r.ok && r.id != null);
            try {
              const ccSettle = await import('./cloud-client.mjs');
              if (fired) await ccSettle.publishClaim('consume', heldClaimKey, { externalId: minted && minted.id != null ? String(minted.id) : null, externalPlatform: minted && minted.id != null ? (minted.platform || null) : null });
              // An answer was lost: the post may be out, so the cloud must not take over.
              else if (!pendingLane(firedPost)) await ccSettle.publishClaim('release', heldClaimKey);
            } catch (e) {
              logLine('warn', `[claim] ${fired ? 'consume' : 'release'} failed for ${heldClaimKey}: ${e.message}`);
            }
          }
          // A successful release flipped the already-handed-off object live. Re-read
          // it so post.verify leaves its overdue state (private-overdue /
          // future-overdue / scheduled-overdue -> verified-live), the post stops
          // being owed a release next tick, and the planner drops it from the
          // due list. verifySweep re-checks 'verify-failed' only on a bounded
          // backoff (lib/verify.mjs recheckDue), so this explicit re-verify is
          // what closes the loop immediately after a successful release. Dynamic
          // import avoids a scheduler<->verify cycle (the pattern tick() uses).
          if (['youtube-release', 'wordpress-release', 'ghost-release'].includes(lane) && !err && envelope?.ok !== false) {
            try {
              const { verifyPost } = await import('./verify.mjs');
              await verifyPost({ campaign: c.id, postId: post.id, actor });
            } catch (e) {
              logLine('warn', `scheduler: post-release verify failed for ${c.id}/${post.id}: ${e.message}`);
            }
          }
        }
      } finally {
        inFlight.delete(key);
      }
    }
  }

  const state = loadState();
  state.scheduler = { ...(state.scheduler || {}), lastRun: new Date().toISOString() };
  saveState();
  // The cloud-managed shape keeps its code + driver summaries (API/tests key on it);
  // `ran` now carries any local-only-lane or backstop fires instead of always [].
  if (cloudManaged) {
    return { ok: true, ran, code: 'cloud_managed', reconcile, push, remediate, message: `cloud fires ${CLOUD_LANES.join('/')}; local ran ${ran.length} job(s) (local-only lanes + overdue backstop)` };
  }
  return { ok: true, ran };
}

// The config hold, logged once per client per change (the tick runs every minute: a held client
// must not write the same warning 60 times an hour) and once more when it clears.
const configHoldLogged = new Map(); // clientId -> the reason last logged
function configHoldFor(who) {
  const err = postingConfigError();
  const prev = configHoldLogged.get(who) || null;
  if (err && err !== prev) logLine('warn', `scheduler: publishing HELD for ${who} - ${err}`);
  if (!err && prev) logLine('info', `scheduler: ${who} config.json reads again - publishing resumes`);
  if (err) configHoldLogged.set(who, err); else configHoldLogged.delete(who);
  return err;
}

// The only entry point for publish runs - single-flight across the tick and
// manual "check now" / publish_due_run triggers.
export async function runDueExclusive(actor, filter = {}) {
  // dev:live READ/COMPOSE-ONLY (lib/dev-mode.mjs): this is the ONE path posts fire through -
  // the 24h tick, the dashboard "Check now" button, and the MCP due-runner all call it. Refuse
  // in the dev instance so it can never publish; the live launchd daemon stays the sole firer.
  if (isDevReadonly()) return { ok: false, code: 'dev_readonly', message: 'publishing is disabled in read-only dev (dev:live) - the live daemon publishes' };
  // THE config hold (owner decision 2026-10-14): never fire on guessed settings. A config.json
  // that exists but cannot be read or parsed would otherwise serve defaults, review.required
  // (the client sign-off fence) first. Refuse this run; the next tick retries.
  const cfgErr = configHoldFor(publishClientId());
  if (cfgErr) return { ok: false, code: 'config_unreadable', message: `publishing held for ${publishClientId()}: ${cfgErr} - nothing fires until it reads again` };
  if (restoredHeld()) return { ok: false, ...restoredHoldError() };
  // Also by hand: a stopped project sends nothing while the one that came back from its copy publishes.
  const first = yieldsTo();
  if (first.length) return { ok: false, ...relativeError(first) };
  if (busy) return { ok: false, code: 'in_flight', message: 'a publish run is already in progress', retryAfter: 60 };
  busy = true;
  try {
    return await runDue(actor, filter);
  } finally {
    busy = false;
  }
}

// The active clients to sweep this tick. Each runs scoped inside its own
// withClient(clientRoot(id)) so it uses its OWN .env, meta-lane.json, breaker
// state and manifest. When no registry exists (un-migrated single workspace),
// null = sweep the legacy active root once, identical to the pre-multi-client
// behavior.
const activeClientIds = activeProjectIds;

// US-MC-10: does ANY active client still want scheduling (enabled !== false)? The
// single global timer is managed to be up iff this is true, so the pure per-client
// display predicate (schedulerEnabledHere) always agrees with real behavior: a
// client shows "on" exactly when the shared tick will actually run its sweep. Each
// client is read in its OWN scope (null = the legacy single-workspace active root).
function anyClientEnabled() {
  for (const id of activeClientIds()) {
    const enabled = id === null ? schedulerEnabledHere() : withClient(clientRoot(id), () => schedulerEnabledHere());
    if (enabled) return true;
  }
  return false;
}

// Exported so the US-MC-10 per-client-gate test can drive the REAL tick path (the
// gate lives in the per-client run closure below, not in runDueExclusive). Named
// so the source-guard test still sees setInterval(tick, TICK_MS).
export async function tick() {
  // ONE digest notification for every client per day (lib/notify.mjs flushDigestBatch):
  // each client's daily sweep queues its line here, the batch pops once after the loop,
  // even when a later client's sweep threw.
  const digestBatch = [];
  try {
    // Full permission whose time is over ends before anything of this minute goes out.
    try { await (await import('./agent-permission-api.mjs')).settlePermissions(); } catch (err) { logLine('warn', `agent permission: ${err.message}`); }
    const { dailyInsightsSweep } = await import('./insights.mjs');
    const { dailyRadarScan, dailyAgentScan, dailyRadarTune, reconcileAuthorReplies } = await import('./radar-sweep.mjs');
    const { repairStaleRadarJobs } = await import('./writes.mjs');
    const { dailyTokenRefresh } = await import('./writes.mjs');
    const { trashPurgeSweep } = await import('./writes.mjs');
    const { commentSweep } = await import('./comment-watch.mjs');
    const { verifySweep } = await import('./verify.mjs');
    // Spec 50 P2. Dynamic like every other sweep on this tick: lib/engage.mjs imports
    // lib/writes.mjs, which imports THIS module, so a static import would be a cycle.
    const { engageTick } = await import('./engage.mjs');
    for (const id of activeClientIds()) {
      // null = legacy single-workspace fallback: run unscoped (activeRoot()
      // already resolves the right root). Otherwise scope to the client subtree.
      const run = async () => {
        // US-MC-10: HONOR the per-client flag. A client the operator explicitly
        // stopped (enabled === false) is skipped byte-quiet - no publish, and none
        // of the daily insights/radar/agent/reconcile/verify sweeps run for it -
        // exactly the old global "stopped = nothing runs", now applied per client.
        // Default-ON (undefined/true) still runs. This is the load-bearing fix: the
        // flag was displayed per client but the tick never checked it, so a stopped
        // client kept auto-publishing.
        if (!schedulerEnabledHere()) {
          // A stopped project sends nothing, and neither may a network that still holds a post
          // the owner said no to. A no-op without such a post.
          const { sweepNativeHeld } = await import('./native-settle.mjs');
          await sweepNativeHeld();
          return;
        }
        await runDueExclusive('scheduler');
        // P10 (owner decision 19.11.2026): pre-flight before each slot. For posts due within
        // posting.preflightLeadMinutes (default 120), check the token (read-only probe), the
        // media against the platform's limits and platform-validate, and file what fails as a
        // "Needs you" row before the slot. Throttled to every 10 minutes per client; never posts.
        try { await (await import('./preflight.mjs')).preflightSweep(); } catch (err) { logLine('warn', `preflight sweep failed: ${err.message}`); }
        // Phase E: at most one metrics sweep per 24h per client, piggybacked
        // here. Dynamic import avoids a static module cycle.
        await dailyInsightsSweep({ digestBatch });
        // Followers over time (posting.beta.followers): one count a day, never a risk to the rest of the tick.
        try { await (await import('./followers.mjs')).dailyFollowers(); } catch (err) { logLine('warn', `followers could not be read: ${err.message}`); }
        // Re-auth never surprises: once a day, a LinkedIn/X token that can renew itself and
        // expires within 14 days is refreshed here (and re-sealed into the cloud vault for an
        // always-on client), long before the cloud's 7-day warning could fire.
        await dailyTokenRefresh();
        // Post trash (planner bulk 2026-11-01): drop deleted posts older than 30 days. Throttled
        // to once an hour per client inside trashPurgeSweep, and cheap when it runs (one manifest
        // read and one existence check per campaign, never a plan-store walk), so the per-minute
        // tick stays light. restorePost refuses an expired entry on its own, so a skipped or
        // late purge never makes an old post restorable.
        await trashPurgeSweep();
        // Media (docs/specs/media-cleanup.md): every 10 minutes, put back a local file an upcoming
        // post still needs from the cloud (by its sha256), or record why it cannot; then, once a day
        // and only when posting.mediaCleanup.enabled is on, delete videos every post is done with.
        // Both are fail-soft and cheap when there is nothing to do (file stats, no plan-store walk).
        const media = await import('./media-cleanup.mjs');
        await media.mediaHealSweep();
        await media.mediaCleanupSweep();
        // S1.6 (audit 2026-08-31): heal any orphaned running Radar job row on the tick,
        // not only on the next panel read - after a daemon restart mid-scan the panel
        // used to spin until someone happened to call listRadar. Cheap (cached state
        // read, saves only on an actual repair) and fail-soft by the helper's contract.
        repairStaleRadarJobs();
        // Spec 35: the Radar (beta) daily scan rides THIS SAME tick - no new cron.
        // A no-op when Radar is off / the global dailyEnabled switch is off (fail-closed), so
        // an off project's tick is byte-unchanged. Runs inside the per-client scope above.
        await dailyRadarScan();
        // Spec 41 S7: the daily AGENT research job. Default OFF, owner-only and budgeted - it
        // is the only sweep on this tick that spends the operator's own subscription while
        // nobody is watching, so it stays fail-closed on all four of its gates.
        await dailyAgentScan();
        // Relevance plan 1e: the query tuner, once a day AFTER both scans, and only when a
        // search's learning calls for it (no spawn otherwise). Fail-closed on the same gates.
        await dailyRadarTune();
        // Spec 44: the author-reply reconcile rides the SAME tick (no new cron). For each
        // posted radar reply not yet terminal, a READ-only check of whether the thread's
        // author replied back. A no-op when Radar is off / nothing is outstanding.
        await reconcileAuthorReplies();
        // Spec 50 §7.5: the auto-engage pacer rides THIS SAME tick (no new cron), after the
        // Radar hooks above so a scan's fresh decisions are already on disk when it plans.
        // engageTick() is a no-op the moment posting.radar.engage.mode is 'off' - the same
        // fail-closed posture every sweep here keeps, so a client that never turned "Respond
        // for me" on has a byte-unchanged tick. It paces, executes the due API rows inline
        // and parks browser rows on "Waiting for Chrome" (P4 spawns the child).
        await engageTick();
        // Spec 50 §7.7 / §8 L4: right after the pacer, one pass that turns EXECUTOR outcomes
        // into "Needs you" rows - a row that ran out of rungs becomes a hand-off ask, a lane
        // the last check found logged out or on the wrong account gets its one standing ask,
        // and a lane that came back usable closes its own. Idempotent by construction and a
        // no-op while the mode is off, so it inherits the same fail-closed tick posture.
        (await import('./engage-asks.mjs')).askSweep();
        // Spec 50 §7.7 rows 9 + 9e: and immediately after, the URGENT half - one Telegram
        // message and one macOS notification per urgent open ask and per fresh lane cool-down,
        // exactly once each across restarts (the keyed ledger in state.engage.pushes). Runs
        // after askSweep so an ask filed by THIS tick is pushed by THIS tick rather than
        // waiting a minute. Same fail-closed no-op while the mode is off.
        await (await import('./engage-asks.mjs')).pushSweep();
        // Own-post comment monitor: watch this client's recently-published posts for new
        // comments to reply to (the mirror image of reconcileAuthorReplies above). Its own
        // interval cadence clock. A no-op (byte-unchanged tick) when commentWatch is OFF /
        // nothing recently published - fail-closed, same posture as every sweep above.
        await commentSweep();
        // Read-back: confirm fired-assumed posts of this client (verified-live /
        // verify-failed) and re-check verify-failed ones on the bounded backoff
        // (lib/verify.mjs recheckDue). Same dynamic-import-in-tick pattern as insights.
        await verifySweep({ max: 25 });
        // Studio fix flow (2026-11-01, q3 b): the agent fixes CONTENT issues on its own, behind
        // posting.radar.agent.autoFix (owner-only, default OFF - an off client's tick is
        // byte-unchanged). At most one fix job per client, never twice for the same content
        // hash, never for a missing connection. The job runs DETACHED: this tick never waits on
        // a child. Dynamic import like every sweep here (lib/agent-fix.mjs imports writes.mjs).
        await (await import('./agent-fix.mjs')).autoFixSweep();
        // The agent's first look at each NEW publish failure (owner decision 12.12.2026,
        // lib/agent-diagnose.mjs), behind posting.agent.autoDiagnose (default ON, owner-only).
        // Shares the client's agent slot with the fix job, 5-minute throttle, daily cap, and a
        // no-op without a connected agent (checked before any plan walk). Detached like the fix.
        await (await import('./agent-diagnose.mjs')).autoDiagnoseSweep();
      };
      if (id === null) await run();
      else await withClient(clientRoot(id), run);
    }
    await sweepArchivedHeld();
  } catch (err) {
    logLine('err', `scheduler tick failed: ${err.message}`);
  }
  if (digestBatch.length) {
    try { (await import('./notify.mjs')).flushDigestBatch(digestBatch); } catch (err) { logLine('warn', `digest notification failed: ${err.message}`); }
  }
}

// The process-timer mechanics, split from the per-client flag (US-MC-10). ONE
// global 60s tick sweeps every active client and honors each one's flag - we never
// create N timers (multi-client.md:205,252). ensureTimer is idempotent (the
// timer !== null guard) so it never double-fires; stopTimer tears both handles down.
function ensureTimer() {
  if (heldTimer !== null) { clearInterval(heldTimer); heldTimer = null; }
  if (timer !== null) return;
  // A plain setInterval - the same recurring-job primitive used everywhere else
  // in this codebase (lib/health.mjs, lib/notify.mjs, server.mjs) - fires the
  // tick independently of the previous one. A slow, throwing or crashed tick can
  // never break the chain the way the old self-rescheduling setTimeout could, so
  // the scheduler cannot silently die. Overlap is harmless: runDueExclusive
  // single-flights the publish path (busy), so no post is ever published twice.
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  // Run a first sweep shortly after start instead of waiting a whole interval
  // (a post approved moments ago should not sit for 60s).
  kickTimer = setTimeout(tick, 2000);
  kickTimer.unref?.();
}

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
    if (kickTimer !== null) { clearTimeout(kickTimer); kickTimer = null; }
  }
}

// With publishing stopped in every project there is no tick, but a network that still holds a post
// the owner said no to publishes it all the same. This takes it back, and nothing else: it sends
// nothing (lib/native-settle.mjs maySend) and is quiet without such a post.
let heldTimer = null;
function ensureHeldTimer() {
  if (heldTimer !== null || timer !== null) return;
  heldTimer = setInterval(() => { sweepHeldEverywhere().catch((err) => logLine('warn', `held-post sweep failed: ${err.message}`)); }, TICK_MS);
  heldTimer.unref?.();
}
export async function sweepHeldEverywhere() {
  const { sweepNativeHeld } = await import('./native-settle.mjs');
  for (const id of activeClientIds()) {
    if (id === null) await sweepNativeHeld();
    else await withClient(clientRoot(id), () => sweepNativeHeld());
  }
  await sweepArchivedHeld();
}
// An archived project gets no tick either. Every ten minutes is enough to load its plans.
let archivedSweptAt = 0;
async function sweepArchivedHeld(now = Date.now()) {
  if (now - archivedSweptAt < 10 * 60_000) return;
  archivedSweptAt = now;
  const { sweepNativeHeld } = await import('./native-settle.mjs');
  for (const c of readRegistry()?.clients || []) {
    if (c?.status === 'archived' && typeof c.id === 'string') await withClient(clientRoot(c.id), () => sweepNativeHeld());
  }
}

// ENABLE the active client (US-MC-10). The per-client flag is the meaningful state;
// the global timer is managed to be up iff ANY active client is enabled. Idempotent:
// the scheduler-start Activity row is appended ONLY on a real off->on transition, so
// re-calling (e.g. while the timer is already up for another client) adds no duplicate.
export function startScheduler() {
  if (restoredHeld()) return restoredHoldError();
  const state = loadState();
  const was = state.scheduler?.enabled;
  // A project and the one that came back from its copy have the same posts: one of them publishes.
  const others = yieldsTo();
  if (others.length) return relativeError(others);
  state.scheduler = { ...(state.scheduler || {}), enabled: true };
  saveState();
  ensureTimer();
  if (was === false) {
    logLine('ok', 'scheduler started (60s interval)');
    appendActivity({ campaign: null, postId: null, platform: null, action: 'scheduler-start', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'pendpost' });
  }
  return { running: true };
}

// DISABLE the active client (US-MC-10). The global timer halts ONLY when NO active
// client still wants scheduling - stopping one client while a sibling stays enabled
// leaves the shared tick alive (it just skips the stopped client's sweep). The
// scheduler-stop Activity row is appended only on a real on->off transition.
export function stopScheduler() {
  const state = loadState();
  const was = state.scheduler?.enabled;
  state.scheduler = { ...(state.scheduler || {}), enabled: false };
  saveState();
  if (was !== false) {
    logLine('ok', 'scheduler stopped');
    appendActivity({ campaign: null, postId: null, platform: null, action: 'scheduler-stop', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'pendpost' });
  }
  if (!anyClientEnabled()) { stopTimer(); ensureHeldTimer(); }
  return { running: false };
}

export function setScheduler(running) {
  return running ? startScheduler() : stopScheduler();
}

// The scheduler runs by DEFAULT so an approved, due post always publishes on
// time without anyone "starting" anything. It only stays off when the owner has
// EXPLICITLY stopped it (enabled === false), and that choice persists across
// restarts. The single global interval sweeps every active client, so it starts
// regardless of which client is active at boot. (Earlier builds shipped
// disabled/opt-in; the owner standardised on always-on.)
export function bootScheduler() {
  // dev:live READ/COMPOSE-ONLY (lib/dev-mode.mjs): the dev instance never starts the 24h tick,
  // so it never fires publish-due, never runs the daily Radar scan, and never reconciles with
  // cloud. Only the live launchd daemon ticks. (runDueExclusive is also guarded, so even a
  // manual "Check now" is refused.)
  if (isDevReadonly()) { logLine('warn', 'dev:live read-only: scheduler tick NOT started (the live daemon is the only writer of publish state)'); return; }
  // US-MC-10: bring the single global timer up when ANY active client is enabled
  // (default-ON). Boot never flips a flag - a default-on client stays undefined, an
  // explicitly-stopped client stays off; ensureTimer just starts the shared tick,
  // which then honors each client's flag per-sweep.
  if (anyClientEnabled()) ensureTimer();
  else ensureHeldTimer();
}
