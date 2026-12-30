// Bring what a network holds in line with what the owner decided (the rule: lib/native-held.mjs).
//
// Runs right after a decision or an edit (lib/writes.mjs), and again on every scheduler tick for
// whatever is still open, so an unreachable network or a crash only delays it. Every step is safe
// to repeat: the network is asked first what it has, the plan forgets an object only once it is
// gone, and an object that already went out is recorded as published and never sent again.
//
// A post is taken off with the cancel that unschedule and delete use (cancelNative), then the
// normal run hands the approved version over anew. A YouTube video is not deleted: losing it costs
// an upload, and its local file may be gone. It loses its publish time (it stays private) and gets
// its new text and its time back in place. Only another video, or a setting YouTube
// cannot take back, needs a new upload.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boundClientId, boundRoot, activeRoot } from './context.mjs';
import { getPosting } from './config.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { lateSendBlocked } from './late-approval.mjs';
import { platformEnabled, resolveEnginePath } from './mode.mjs';
import { activeClientId, readRegistry } from './multi-client.mjs';
import { mutatePlan } from './planWrite.mjs';
import { PLATFORM_ID_FIELDS, loadManifest, loadPlanStore, postNeedsMedia, resolveMediaPath } from './plans.mjs';
import { restoredHeld, yieldsTo } from './restored.mjs';
import { PUBLISH_UNCONFIRMED } from './publish-hold.mjs';
import { appendActivity, inFlight, schedulerEnabledHere } from './scheduler.mjs';
import { nativeHolds } from './slots.mjs';
import { execVerify } from './verify.mjs';
import { lookAtLost, lookFirst, lostHolds, strayHolds } from './lost-held.mjs';
import { isHeldField, forgetNativeHeld, heldRecord, nativeWork, noteNativeHeld, snapshot } from './native-held.mjs';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NAMES = { youtube: 'YouTube', facebook: 'Facebook', mastodon: 'Mastodon', wordpress: 'WordPress', ghost: 'Ghost' };
const TIMEOUT_MS = 120_000;

// When a network that did not answer is asked again: growing, but every minute around the slot,
// where it counts. Long after the slot only the fact is still missing, once a day.
export const SETTLE_BACKOFF_MS = Object.freeze([1, 2, 5, 15, 30, 60].map((m) => m * MIN));
export function settleRetryAt(post, tries, now = Date.now()) {
  const until = Date.parse(post.scheduledAt || '') - now;
  if (Math.abs(until) < 15 * MIN) return now + MIN;
  if (until < -DAY) return now + DAY;
  const wait = SETTLE_BACKOFF_MS[Math.min(tries, SETTLE_BACKOFF_MS.length) - 1];
  // Never sleep past the last quarter of an hour before the slot.
  return now + (until > 0 ? Math.min(wait, Math.max(MIN, until - 15 * MIN)) : wait);
}

const idle = () => isDevReadonly() || restoredHeld() || yieldsTo().length > 0;
const rowOf = (envelope, action) => (envelope?.results || []).find((r) => r.action === action) || null;
const problemOf = ({ err, envelope, stderrTail }, row) => String(row?.errorMessage || row?.error || envelope?.error || stderrTail || err?.message || 'no answer').trim().slice(0, 300);

// What the plan says about a post once its networks changed.
function settleStatus(p) {
  if (nativeHolds(p).length) return;
  const out = (p.platforms || []).every((l) => p.manualCompletions?.[l] || (PLATFORM_ID_FIELDS[l] || []).some((f) => p[f]));
  p.status = out && p.platforms?.length ? 'posted' : 'planned';
  if (p.status === 'posted' && !p.postedAt) p.postedAt = new Date().toISOString();
}

function dropReadBack(p, lane) {
  if (!p.verify?.platforms?.[lane]) return;
  delete p.verify.platforms[lane];
  if (!Object.keys(p.verify.platforms).length) delete p.verify;
}

// One settle of one post. Every step re-reads the plan and writes under the lock, and only while
// the post still points at the same object.
class Settle {
  constructor({ campaign, postId, absPlan, actor }) { Object.assign(this, { campaign, postId, absPlan, actor }); }

  read() {
    const plan = JSON.parse(fs.readFileSync(this.absPlan, 'utf8'));
    return { plan, post: (plan.posts || []).find((p) => p.id === this.postId) || null };
  }

  write(hold, fn) {
    return mutatePlan(this.absPlan, (plan) => {
      const p = (plan.posts || []).find((x) => x.id === this.postId);
      if (!p || String(p[hold.field] || '') !== String(hold.id)) return null;
      noteNativeHeld(p);
      fn(p, heldRecord(p, hold) || {});
      return p;
    });
  }

  log(lane, action, message = null, code = null) {
    appendActivity({ campaign: this.campaign, postId: this.postId, platform: lane, action, ok: !code, errorCode: code, errorMessage: message, lateMin: null, actor: this.actor });
  }

  // Ask the network about its own object, through a one-post plan: the real one may no longer
  // name the lane, and an engine that writes must not write there.
  async ask(hold, post, command, extra = []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-held-'));
    try {
      const file = path.join(dir, 'post-plan.json');
      const content = heldRecord(post, hold)?.content;
      // Exactly the held version: a field the edit added is not part of it.
      const row = content ? { ...Object.fromEntries(Object.entries(post).filter(([k]) => !isHeldField(k))), ...content } : post;
      fs.writeFileSync(file, JSON.stringify({ campaign: this.campaign, posts: [{ ...row, platforms: [hold.lane], status: 'scheduled' }] }));
      if (command === 'verify') return await execVerify(hold.lane === 'facebook' ? 'meta' : hold.lane, file, this.postId);
      const w = await import('./writes.mjs');
      return await w.execScript(w.nativeScript(hold.lane), [command, '--plan', file, '--only', this.postId, ...extra, '--json', '--actor', this.actor], TIMEOUT_MS);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  async gone(hold, note = null) {
    await this.write(hold, (p) => {
      delete p[hold.field];
      forgetNativeHeld(p, hold.lane);
      dropReadBack(p, hold.lane);
      settleStatus(p);
    });
    this.log(hold.lane, 'unschedule', note);
    return { platform: hold.lane, outcome: 'withdrawn' };
  }

  // Nobody can say whether it went out: a cancel was tried, its slot has passed, and the timeline
  // does not show it. Only the owner's look sends it again (lib/publish-hold.mjs).
  async unclear(hold) {
    const message = `${NAMES[hold.lane]} did not confirm whether this post was taken back in time, so it may be live. Look there: if the post is there, mark it posted; if not, use Try again.`;
    await this.write(hold, (p) => {
      delete p[hold.field];
      forgetNativeHeld(p, hold.lane);
      dropReadBack(p, hold.lane);
      settleStatus(p);
      p.publishHold = { at: new Date().toISOString(), lane: hold.lane, code: PUBLISH_UNCONFIRMED, message };
    });
    this.log(hold.lane, 'unschedule', message, PUBLISH_UNCONFIRMED);
    return { platform: hold.lane, outcome: 'unconfirmed', code: PUBLISH_UNCONFIRMED, message };
  }

  async published(hold, { state = 'published', permalink = null, statusId = null } = {}) {
    await this.write(hold, (p, rec) => {
      p.verify = { at: new Date().toISOString(), platforms: { ...(p.verify?.platforms || {}), [hold.lane]: { live: true, state, permalink } } };
      if (statusId) p.mastodonStatusId = statusId;
      const { id, hash = null } = rec;
      p.nativeHeld[hold.lane] = { id, hash, state: 'published', permalink };
      settleStatus(p);
    });
    const message = `${NAMES[hold.lane]} had already published this post before it could be taken back. It is live there and pendpost will not send it again.`;
    this.log(hold.lane, 'unschedule', message, 'already_published');
    return { platform: hold.lane, outcome: 'published', permalink, message };
  }

  async open(hold, code, detail) {
    let first = true;
    await this.write(hold, (p, rec) => {
      first = rec.error?.code !== code;
      rec.tries = (rec.tries || 0) + 1;
      rec.error = { code, message: detail, at: new Date().toISOString() };
      rec.nextAt = new Date(settleRetryAt(p, rec.tries)).toISOString();
    });
    if (first) this.log(hold.lane, 'unschedule', detail, code);
    const { post } = this.read();
    const state = post && heldRecord(post, hold)?.state;
    if (state === 'sending' && nativeWork(post, hold) === 'send') {
      return { platform: hold.lane, outcome: 'open', code, message: `YouTube did not confirm the time of the approved version yet: ${detail}. pendpost keeps trying.` };
    }
    const parked = state === 'parked';
    return {
      platform: hold.lane, outcome: 'open', code,
      message: parked
        ? `The video is private on YouTube and will not go out until this is done: ${detail}`
        : `${NAMES[hold.lane]} still holds this post and can publish it at its time: ${detail}. pendpost keeps trying to take it back.`,
    };
  }

  async one(hold, post, work) {
    // Handed over by another account than the one connected now: this one cannot see or stop it.
    const by = post.attestation?.[hold.lane]?.payload?.account;
    const now = await connectedAccount(hold.lane);
    if (by && now && by !== now) return this.open(hold, 'other_account', `it was scheduled by another ${NAMES[hold.lane]} account (${by}) than the one connected now`);
    const back = await this.ask(hold, post, 'verify');
    const row = rowOf(back.envelope, 'verify');
    if (!row || row.ok !== true || !row.state || row.state === 'unknown') return this.open(hold, 'no_answer', problemOf(back, row));
    if (row.live) return this.published(hold, { state: row.state, permalink: row.permalink || null });
    if (row.state === 'missing') {
      const message = `${NAMES[hold.lane]} does not show this post (${hold.id}) to the connected account. If the account was changed since, look in the old one.`;
      return { ...await this.gone(hold, message), message };
    }
    if (row.state === 'pending-resolve') return this.mastodonFired(hold, post);
    if (hold.lane === 'youtube') return this.youtube(hold, post, work);
    // Somebody took it back by hand there: a draft or a post in the bin publishes nothing.
    if (!/^(?:scheduled|future)(?:-overdue)?$/.test(row.state)) return this.gone(hold, `it is no longer scheduled there (${row.state})`);
    return this.cancel(hold);
  }

  async cancel(hold) {
    const w = await import('./writes.mjs');
    const triedBefore = Boolean(heldRecord(this.read().post || {}, hold)?.cancelAt);
    await this.write(hold, (p, rec) => { rec.cancelAt = new Date().toISOString(); });
    const handoff = w.nativeHandoff(hold);
    const failed = await w.cancelNative(handoff, this.actor);
    // cancelAt stays: a lost answer may hide a cancel that worked.
    if (failed) return this.open(hold, 'cancel_failed', failed.message);
    // Mastodon forgets a queue entry the moment it posts it, so "already gone" is no answer yet.
    if (handoff.alreadyGone && hold.lane === 'mastodon') return this.mastodonFired(hold, this.read().post, { cancelled: triedBefore });
    return this.gone(hold);
  }

  // The queue entry is gone: posted by the instance, or taken away. Before the slot it cannot
  // have been posted. After it the account's timeline knows.
  async mastodonFired(hold, post, { cancelled = Boolean(heldRecord(post, hold)?.cancelAt) } = {}) {
    if (Date.parse(post.scheduledAt || '') - Date.now() > 2 * MIN) return this.gone(hold);
    const back = await this.ask(hold, post, 'resolve');
    const row = rowOf(back.envelope, 'resolve');
    if (!row?.ok) return this.open(hold, 'no_answer', problemOf(back, row));
    if (row.id) return this.published(hold, { permalink: row.permalink || null, statusId: String(row.id) });
    return cancelled ? this.unclear(hold) : this.published(hold);
  }

  async park(hold) {
    // Through a plan of its own: the post may not name YouTube any more.
    const back = await this.ask(hold, this.read().post, 'reschedule', ['--publish-at', 'none']);
    const res = verdict(back, 'reschedule');
    if (res.problem) return /is already \w+ on YouTube/.test(res.problem) ? this.published(hold, { state: 'public', permalink: `https://youtu.be/${hold.id}` }) : this.open(hold, 'cancel_failed', res.problem);
    await this.write(hold, (p, rec) => {
      rec.state = 'parked';
      for (const k of ['error', 'tries', 'nextAt', 'cancelAt']) delete rec[k];
      dropReadBack(p, 'youtube');
    });
    this.log('youtube', 'unschedule');
    return null;
  }

  async yt(args, action) {
    const { execScript } = await import('./writes.mjs');
    const [command, ...rest] = args;
    const res = await execScript(resolveEnginePath('youtube', 'scripts/yt-social.mjs'), [command, '--plan', this.absPlan, '--only', this.postId, ...rest, '--json', '--actor', this.actor], TIMEOUT_MS);
    return verdict(res, action);
  }

  async youtube(hold, post, work) {
    if (heldRecord(post, hold)?.state !== 'parked') {
      const failed = await this.park(hold);
      if (failed) return failed;
    }
    if (!(this.read().post?.platforms || []).includes('youtube')) return this.gone(hold, `YouTube was taken off this post: the video stays there, private, without a publish time (https://youtu.be/${hold.id})`);
    const parked = { platform: 'youtube', outcome: 'parked' };
    if (work === 'withdraw') return parked;
    const now = this.read();
    if (!now.post || nativeWork(now.post, hold) !== 'send' || !maySend(now.post)) return parked;
    if (lateSendBlocked(now.post, getPosting())) {
      const { holdLateApproved } = await import('./writes.mjs');
      await holdLateApproved({ campaign: this.campaign, postId: this.postId, lane: 'youtube' });
      return parked;
    }
    const rec = heldRecord(now.post, hold);
    const media = postNeedsMedia(now.post) ? resolveMediaPath(now.plan, now.post) : null;
    if (needsUpload(now.post, rec, media)) {
      // The only copy may be the one on YouTube (lib/media-cleanup.mjs): never delete that.
      if (postNeedsMedia(now.post) && !media) return this.open(hold, 'media_missing', `the changed video is not on this computer (${now.post.path || now.post.file || 'no file set'})`);
      return this.cancel(hold);
    }
    return this.sendInPlace(hold, now.post, rec);
  }

  // Same video: new text, new thumbnail, then its time. In this order, so nothing old goes out.
  async sendInPlace(hold, post, rec) {
    const rc = await import('./receipts.mjs');
    const clientId = boundRoot() ? path.basename(activeRoot()) : activeClientId();
    const minted = await rc.mintAuthorizations({ campaign: this.campaign, post, lane: 'youtube', planAbs: this.absPlan, platforms: ['youtube'], clientId, now: Date.now() });
    if (!minted.ok) return this.open(hold, minted.code, minted.message);
    for (const [command, action] of [['edit', 'edit'], ...(rec.dirty ? [['set-thumbnail', 'set-thumbnail']] : [])]) {
      const { problem } = await this.yt([command], action);
      if (problem) return this.open(hold, 'update_failed', problem);
    }
    // A decision made while the text was on its way counts: it stays parked.
    const fresh = this.read().post;
    if (!fresh || nativeWork(fresh, hold) !== 'send' || !maySend(fresh) || fresh.approvedContentHash !== post.approvedContentHash) return { platform: 'youtube', outcome: 'parked' };
    // Written before the call: when its answer is lost, YouTube may have the time already, and a No
    // has to take it off again.
    await this.write(hold, (p) => { p.nativeHeld.youtube = { id: String(hold.id), hash: post.approvedContentHash || null, content: snapshot(post), state: 'sending' }; });
    const moved = await this.yt(['reschedule', '--publish-at', new Date(fresh.scheduledAt).toISOString()], 'reschedule');
    if (moved.problem) return this.open(hold, 'update_failed', moved.problem);
    await this.write(hold, (p) => {
      p.nativeHeld.youtube = { id: String(hold.id), hash: post.approvedContentHash || null, state: 'current' };
      p.attestation = { ...(p.attestation || {}), ...minted.statements };
      p.status = 'scheduled';
      dropReadBack(p, 'youtube');
    });
    await rc.recordReceipts({ campaign: this.campaign, post: fresh, lane: 'youtube', planAbs: this.absPlan, clientId, authorizations: minted.statements, results: [{ ...moved.row, action: 'schedule-native' }], laneFailure: null }).catch(() => {});
    this.log('youtube', 'reschedule');
    return { platform: 'youtube', outcome: 'updated' };
  }
}

function verdict(res, action) {
  const row = rowOf(res.envelope, action);
  return { row, envelope: res.envelope, problem: res.envelope?.ok === true && row?.ok === true && !row.skipped ? null : problemOf(res, row) };
}

async function connectedAccount(lane) {
  try { return (await import('./cloud-client.mjs')).expectedAccountsFor()[lane] || null; } catch { return null; }
}

const archivedHere = () => Boolean(boundRoot()) && (readRegistry()?.clients || []).some((c) => c?.id === boundClientId() && c.status === 'archived');

// The same gates a hand-over passes in the scheduler (eligibleDuePosts, lanesOwed).
function maySend(post) {
  const posting = getPosting();
  return post.approval === 'approved' && post.editedSinceApproval !== true
    && (post.executionMode || 'fully-scheduled') === 'fully-scheduled' && !post.publishHold
    && !(posting.review?.required === true && !/^reviewer:/.test(post.approvalBy || ''))
    && schedulerEnabledHere() && !archivedHere() && platformEnabled('youtube', posting);
}

// Can YouTube take this change on the video it has? Not another file, and not a setting that its
// update call only ever adds (scripts/yt-social.mjs cmdEdit).
function needsUpload(post, rec, media) {
  const was = rec?.content;
  if (!was) return true;
  const differs = (k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(post[k] ?? null);
  if (['type', 'file', 'path', 'captionPath', 'captionLang'].some(differs)) return true;
  if (['youtubeCategoryId', 'language', 'containsSyntheticMedia', 'madeForKids'].some((k) => was[k] != null && differs(k) && !post[k] && post[k] !== false)) return true;
  if (was.containsSyntheticMedia === true && post.containsSyntheticMedia !== true) return true;
  // No cover any more, or one YouTube does not take (a link): the video gets its own picture again.
  if (rec.dirty && (!post.cover || post.cover.source === 'url')) return true;
  // Another render under the same name.
  const sent = (post.attempts || []).filter((a) => a?.ok && a.platform === 'youtube' && a.action === 'schedule-native').at(-1);
  if (media && sent) { try { return fs.statSync(media).mtimeMs > Date.parse(sent.ts); } catch { return true; } }
  return false;
}

// Settle one post now. Returns one row per network it touched: { platform, outcome, message }.
// `due` true skips what was asked a moment ago (the sweep); a decision asks right away.
export async function settleNative({ campaign, postId, actor = 'pendpost', due = false } = {}) {
  if (idle()) return [];
  const entry = loadManifest().plans.find((p) => p.id === campaign);
  if (!entry) return [];
  const key = `${campaign}/${postId}`;
  if (inFlight.has(key)) return []; // a publish or another settle is on it, the next tick looks again
  const job = new Settle({ campaign, postId, absPlan: path.resolve(activeRoot(), entry.path), actor });
  inFlight.add(key);
  const rows = new Map();
  try {
    // First what may be there without an id: the loop below only knows objects.
    const stray = strayHolds(job.read().post).filter((m) => !(due && Date.parse(m.nextAt || '') > Date.now()));
    for (const { lane, state, message } of await lookAtLost({ absPlan: job.absPlan, postId, marks: stray, actor, retryAt: settleRetryAt })) {
      if (state === 'wait') rows.set(lane, { platform: lane, outcome: 'open', code: 'no_answer', message });
      if (state === 'unsure') {
        job.log(lane, 'unschedule', message, PUBLISH_UNCONFIRMED);
        rows.set(lane, { platform: lane, outcome: 'unconfirmed', code: PUBLISH_UNCONFIRMED, message });
      }
    }
    // A second look, because a decision can arrive while the first one talks to the network.
    for (let round = 0; round < 3; round += 1) {
      const { post } = job.read();
      if (!post) break;
      const open = nativeHolds(post).filter((hold) => nativeWork(post, hold)
        && !(nativeWork(post, hold) === 'send' && !maySend(post))
        && !(due && Date.parse(heldRecord(post, hold)?.nextAt || '') > Date.now())
        && rows.get(hold.lane)?.outcome !== 'open');
      if (!open.length) break;
      for (const hold of open) {
        const fresh = job.read().post;
        const work = fresh && nativeHolds(fresh).some((h) => h.lane === hold.lane && h.id === hold.id) ? nativeWork(fresh, hold) : null;
        if (work) rows.set(hold.lane, await job.one(hold, fresh, work));
      }
    }
  } catch (err) {
    // A busy plan lock or a full disk: the decision stands, the next tick goes on.
    if (!rows.size) rows.set('', { platform: null, outcome: 'open', code: 'engine_failure', message: String(err.message || err) });
  } finally { inFlight.delete(key); }
  return [...rows.values()];
}

// Before a post is moved, parked, deleted or marked posted: does a network have it whose answer was
// lost (lib/lost-held.mjs)? Null = go on, with the post read again; otherwise what to tell the owner.
export async function lookForLost({ campaign, postId, actor = 'pendpost', unsureIsFine = false }) {
  const entry = loadManifest().plans.find((p) => p.id === campaign);
  const key = `${campaign}/${postId}`;
  if (!entry || isDevReadonly() || inFlight.has(key)) return null;
  const job = new Settle({ campaign, postId, absPlan: path.resolve(activeRoot(), entry.path), actor });
  const { post } = job.read();
  if (!lostHolds(post).length) return null;
  inFlight.add(key);
  try { return await lookFirst({ absPlan: job.absPlan, post, actor, unsureIsFine }); } finally { inFlight.delete(key); }
}

// Before a post whose time has passed is moved, parked or deleted: did it go out? Deleting it now
// would take a live post down, and "not in the queue any more" would send it a second time.
// Returns the networks where it is live (recorded as published), or an error when one did not say.
export async function lookAfterSlot({ campaign, postId, actor = 'pendpost', force = false }) {
  const entry = loadManifest().plans.find((p) => p.id === campaign);
  const key = `${campaign}/${postId}`;
  if (!entry || isDevReadonly() || inFlight.has(key)) return { live: [] };
  const job = new Settle({ campaign, postId, absPlan: path.resolve(activeRoot(), entry.path), actor });
  inFlight.add(key);
  try {
    const { post } = job.read();
    if (!post || (!force && !(Date.parse(post.scheduledAt || '') <= Date.now()))) return { live: [] };
    const live = [];
    for (const hold of nativeHolds(post).filter((h) => !h.parked)) {
      const back = await job.ask(hold, post, 'verify');
      const row = rowOf(back.envelope, 'verify');
      if (!row || row.ok !== true || !row.state || row.state === 'unknown') return { live, error: `${NAMES[hold.lane]} did not say whether this post is out already (${problemOf(back, row)}). Nothing was changed, try again in a moment.` };
      let done = null;
      if (row.live) done = await job.published(hold, { state: row.state, permalink: row.permalink || null });
      else if (row.state === 'pending-resolve') done = await job.mastodonFired(hold, post);
      if (done?.outcome === 'open' || done?.outcome === 'unconfirmed') return { live, error: done.message };
      if (done?.outcome === 'published') live.push(NAMES[hold.lane]);
    }
    return { live };
  } finally { inFlight.delete(key); }
}

// Every tick: whatever a network still holds against the plan.
export async function sweepNativeHeld({ actor = 'pendpost' } = {}) {
  if (idle()) return { ok: true, settled: 0 };
  let settled = 0;
  for (const c of loadPlanStore().campaigns || []) {
    for (const post of c.posts || []) {
      const now = Date.now();
      if (!(post.nativeOpen || []).some((o) => o.work && !(Date.parse(o.nextAt || '') > now))) continue;
      if ((await settleNative({ campaign: c.id, postId: post.id, actor, due: true })).length) settled += 1;
    }
  }
  return { ok: true, settled };
}
