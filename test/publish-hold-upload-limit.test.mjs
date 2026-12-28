#!/usr/bin/env node
// test/publish-hold-upload-limit.test.mjs - YouTube's upload limit is a wait, not a dead post.
//
// 2026-12-12: a YouTube post uploading natively ahead of its slot was refused three times in
// two minutes with "The user has exceeded the number of videos they may upload."
// (uploadLimitExceeded, YouTube's per-channel rolling 24 h upload limit). The generic 3-strike
// cap held it, so nothing would ever retry it although the limit resets on its own. Now:
//   (a) isUploadLimitFailure recognises the refusal (message or reason);
//   (b) recordAttempt rides it out: publishRetry with nextAt = now + 24 h, no hold, and
//       holds only once it has been refused for 3 days (first refusal + 72 h);
//   (c) an upload-limit row never counts as a strike for the generic cap;
//   (d) the scheduler (lanesFor) does not re-fire before nextAt and does once it passed;
//   (e) failureRecovery stays null (a later retry lands it, no operator verb needed).
//
// Zero-dep node:assert. Fresh temp PENDPOST_ROOT set BEFORE importing lib.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-upload-limit-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));

const {
  recordAttempt, uploadLimitHoldExpired, isUploadLimitFailure, isTransientFailure, isTerminalRefusal, failureRecovery,
  UPLOAD_LIMIT_RETRY_MS, UPLOAD_LIMIT_WINDOW_MS, MAX_PUBLISH_ATTEMPTS,
} = await import('../lib/publish-hold.mjs');
const { lanesFor } = await import('../lib/scheduler.mjs');

const H = 3_600_000;
const MSG = 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload.","errors":[{"message":"The user has exceeded the number of videos they may upload.","domain":"youtube.video","reason":"uploadLimitExceeded"}]}}';
const T0 = Date.parse('2026-12-12T05:25:00Z');
const ytFail = (ms, message = MSG) => ({ ts: new Date(ms).toISOString(), platform: 'youtube', action: 'schedule-native', ok: false, errorCode: 'engine_failure', errorMessage: message.slice(0, 300) });

try {
  // ===== (a) the predicate =====
  ok(UPLOAD_LIMIT_RETRY_MS === 24 * H, 'the ride-out retries every 24 h');
  ok(UPLOAD_LIMIT_WINDOW_MS === 72 * H, 'the ride-out window is 3 days');
  ok(isUploadLimitFailure(ytFail(T0)) === true, 'the recorded attempt row (300-char cut) is an upload-limit failure');
  ok(isUploadLimitFailure({ ok: false, errorCode: 'engine_failure', errorMessage: 'HTTP 400 ... "reason":"uploadLimitExceeded"' }) === true, 'the uploadLimitExceeded reason alone matches');
  ok(isUploadLimitFailure({ code: 'engine_failure', message: MSG }) === true, 'the failure shape { code, message } matches too');
  ok(isUploadLimitFailure({ ok: false, errorCode: 'engine_failure', errorMessage: 'videos.insert: HTTP 400 {"error":{"message":"Bad request"}}' }) === false, 'a plain 400 is not an upload-limit failure');
  ok(isUploadLimitFailure({ ok: true, errorMessage: MSG }) === false, 'a success is never a failure');
  ok(isUploadLimitFailure(null) === false, 'null is not a failure');
  ok(isTransientFailure(ytFail(T0)) === false && isTerminalRefusal(ytFail(T0)) === false, 'it is neither the short transient class nor a first-strike park');
  ok(failureRecovery({ code: 'engine_failure', message: MSG }) === null, 'no operator recovery: a later retry lands it');

  // ===== (b) recordAttempt rides it out =====
  const post = { attempts: [] };
  recordAttempt(post, ytFail(T0));
  ok(!post.publishHold, 'first refusal: no hold');
  ok(post.publishRetry && post.publishRetry.lane === 'youtube' && post.publishRetry.action === 'schedule-native', `first refusal: publishRetry per lane+action (${JSON.stringify(post.publishRetry)})`);
  ok(Date.parse(post.publishRetry.nextAt) === T0 + 24 * H, 'first refusal: retry in 24 h');
  ok(post.publishRetry.firstAt === new Date(T0).toISOString(), 'firstAt marks the first refusal');

  // The engine retries within the same tick burst (the live incident: 3 tries in 2 minutes).
  recordAttempt(post, ytFail(T0 + 60_000));
  recordAttempt(post, ytFail(T0 + 120_000));
  ok(!post.publishHold, `${MAX_PUBLISH_ATTEMPTS} refusals in minutes do NOT hold (the generic cap would have)`);
  ok(Date.parse(post.publishRetry.nextAt) === T0 + 120_000 + 24 * H, 'each refusal pushes the retry 24 h out from that refusal');
  ok(post.publishRetry.firstAt === new Date(T0).toISOString(), 'firstAt is kept across refusals');

  recordAttempt(post, ytFail(T0 + 24 * H));
  recordAttempt(post, ytFail(T0 + 48 * H));
  ok(!post.publishHold, 'refused again after 24 h and 48 h: still riding it out');
  recordAttempt(post, ytFail(T0 + 72 * H - 1));
  ok(!post.publishHold, 'one ms short of 72 h: still riding it out');
  recordAttempt(post, ytFail(T0 + 72 * H));
  ok(post.publishHold && post.publishHold.lane === 'youtube' && post.publishHold.code === 'engine_failure', 'refused for 3 days (first refusal + 72 h): held');
  ok(!post.publishRetry, 'the hold clears the retry schedule');
  ok(/exceeded the number of videos/.test(post.publishHold.message), 'the hold keeps the platform message');

  // A success resets the ride-out.
  const ok2 = { attempts: [] };
  recordAttempt(ok2, ytFail(T0));
  recordAttempt(ok2, { ts: new Date(T0 + 24 * H).toISOString(), platform: 'youtube', action: 'schedule-native', ok: true });
  ok(!ok2.publishRetry && !ok2.publishHold, 'a success clears the upload-limit retry');

  // ===== (c) an upload-limit row is not a strike for the generic cap =====
  const mix = { attempts: [] };
  recordAttempt(mix, ytFail(T0));
  recordAttempt(mix, ytFail(T0 + 60_000));
  const plain = (ms) => ({ ts: new Date(ms).toISOString(), platform: 'youtube', action: 'schedule-native', ok: false, errorCode: 'engine_failure', errorMessage: 'videos.insert: HTTP 400 {"error":{"message":"Bad request"}}' });
  recordAttempt(mix, plain(T0 + 24 * H));
  ok(!mix.publishHold, 'two upload-limit rows + one plain refusal: one strike, no hold');
  ok(!mix.publishRetry, 'a plain refusal ends the ride-out (the transient precedent)');

  // A transient failure after an upload-limit ride-out starts its own window (no stale firstAt).
  const tr = { attempts: [] };
  recordAttempt(tr, ytFail(T0));
  recordAttempt(tr, { ts: new Date(T0 + 48 * H).toISOString(), platform: 'youtube', action: 'schedule-native', ok: false, errorCode: 'engine_failure', errorMessage: 'getaddrinfo ENOTFOUND youtube.googleapis.com' });
  ok(!tr.publishHold && tr.publishRetry && !tr.publishRetry.kind && tr.publishRetry.firstAt === new Date(T0 + 48 * H).toISOString(), 'a transient failure after the ride-out starts a fresh transient window');

  // ===== (d) the scheduler honours nextAt =====
  const r = { attempts: [] };
  recordAttempt(r, ytFail(T0));
  const norm = { platforms: ['youtube'], scheduledAt: '2027-01-20T09:00:00Z', approval: 'approved', ids: {}, publishRetry: r.publishRetry };
  ok(lanesFor(norm, T0 + 60_000).length === 0, 'lanesFor does not re-fire 1 minute later');
  ok(lanesFor(norm, T0 + 23 * H).length === 0, 'lanesFor does not re-fire 23 h later');
  ok(lanesFor(norm, T0 + 24 * H + 60_000).includes('youtube'), 'lanesFor fires the native youtube lane once nextAt passed (still ahead of the slot)');

  // ===== (f) a hold the limit left behind expires with the limit (2026-12-28: 13 videos held 16 days) =====
  const heldPost = { scheduledAt: new Date(T0 + 30 * 24 * H).toISOString(), publishHold: { at: new Date(T0).toISOString(), lane: 'youtube', code: 'engine_failure', message: MSG } };
  ok(uploadLimitHoldExpired(heldPost, T0 + 23 * H) === false, 'a hold younger than one reset stays');
  ok(uploadLimitHoldExpired(heldPost, T0 + 24 * H) === true, 'a day later the hold is stale');
  ok(uploadLimitHoldExpired(heldPost, T0 + 31 * 24 * H) === false, 'past the slot it stays: publishing late is the owner\'s call');
  ok(uploadLimitHoldExpired({ ...heldPost, publishHold: { ...heldPost.publishHold, message: 'HTTP 400 Bad request' } }, T0 + 48 * H) === false, 'any other hold is never released');
  ok(uploadLimitHoldExpired({ scheduledAt: heldPost.scheduledAt }, T0 + 48 * H) === false, 'no hold, nothing to release');

  console.log(`[publish-hold-upload-limit] OK (${pass} assertions).`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
