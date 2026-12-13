#!/usr/bin/env node
// test/overdue-grace.test.mjs - the overdue-display grace (posting.overdueGraceSeconds).
//
// A post at/just-past its slot must NOT flash the red "overdue" alarm during the normal
// publish+confirm window - it stays the calm "waiting-due" until now > slot + grace. A REAL
// recorded failure is still honest immediately (no grace). Grace 0 = the pre-grace behavior
// (overdue the instant a slot passes). deriveState is exercised through the exported
// normalizePost, threading an explicit now + overdueGraceMs so the assertions are deterministic.
//
// Zero-dep node:assert. Fresh temp PENDPOST_ROOT set BEFORE importing lib.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-overdue-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';

fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));

const { normalizePost } = await import('../lib/plans.mjs');

const planEntry = { id: 'camp' };
const plan = { timezone: 'UTC' };
const DUE = Date.parse('2020-01-01T00:00:00Z');
const GRACE_MS = 90_000;

// An approved, past-due text post on X with no publish id -> X is pending, so deriveState
// reaches the overdue branch (not the natively-scheduled / all-lanes-fired branch).
const post = (extra = {}) => ({
  id: 'p1', type: 'text', platforms: ['x'], approval: 'approved',
  scheduledAt: '2020-01-01T00:00:00Z', caption: 'a short honest note', ...extra,
});
// reviewRequired=false, overdueGraceMs=GRACE_MS threaded explicitly.
const stateAt = (nowMs, extra = {}, graceMs = GRACE_MS) =>
  normalizePost(planEntry, plan, post(extra), nowMs, false, graceMs).derivedState;

try {
  // ===== within the grace window: NOT overdue ==============================
  ok(stateAt(DUE + 30_000) === 'waiting-due', 'due+30s with 90s grace -> waiting-due (no overdue flash)');
  ok(stateAt(DUE + GRACE_MS - 1) === 'waiting-due', 'one ms before grace elapses -> still waiting-due');

  // ===== past slot + grace: overdue =======================================
  ok(stateAt(DUE + 120_000) === 'overdue', 'due+120s past a 90s grace -> overdue');

  // ===== a real failure is honest immediately, no grace ====================
  const failed = { attempts: [{ ok: false, platform: 'x', errorCode: 9004, errorMessage: 'refused', ts: '2020-01-01T00:00:20Z' }] };
  ok(stateAt(DUE + 30_000, failed) === 'publish-failed', 'a recorded failure inside the grace window -> publish-failed (no grace)');

  // ===== grace 0 = pre-grace behavior (overdue the instant the slot passes) =
  ok(stateAt(DUE + 1_000, {}, 0) === 'overdue', 'grace 0 -> overdue one second past the slot (byte-identical old behavior)');

  // ===== not yet due stays waiting-due regardless =========================
  ok(stateAt(DUE - 10_000) === 'waiting-due', 'before the slot -> waiting-due');

  // ===== a HELD failure before the slot is a failure (2026-12-12 YouTube upload limit) ====
  // A native lane (YouTube videos.insert with publishAt) uploads AHEAD of its slot. Three
  // refusals stamp publishHold, nothing retries it, so it must read 'publish-failed' even
  // though the slot is still weeks away - not the calm 'waiting-due' it showed before.
  const ytFail = (ts) => ({ ok: false, platform: 'youtube', action: 'schedule-native', errorCode: 'engine_failure', errorMessage: 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload."', ts });
  const ytPost = (extra = {}) => ({
    id: 'yt1', type: 'reel', platforms: ['youtube'], approval: 'approved', executionMode: 'fully-scheduled',
    scheduledAt: '2020-01-20T09:00:00Z', caption: 'a long video', ...extra,
  });
  const ytState = (nowMs, extra) => normalizePost(planEntry, plan, ytPost(extra), nowMs, false, GRACE_MS);
  const PRE_SLOT = Date.parse('2020-01-12T05:30:00Z');
  const held = ytState(PRE_SLOT, {
    attempts: [ytFail('2020-01-12T05:25:00Z'), ytFail('2020-01-12T05:26:00Z'), ytFail('2020-01-12T05:27:00Z')],
    publishHold: { at: '2020-01-12T05:27:00Z', lane: 'youtube', code: 'engine_failure', message: 'videos.insert (start session): HTTP 400 ...' },
  });
  ok(held.derivedState === 'publish-failed', `held failure before the slot -> publish-failed (got '${held.derivedState}')`);
  ok(held.lastFailure && held.lastFailure.terminal === true, 'the held pre-slot failure is terminal');

  // A transient ride-out before the slot (publishRetry, no hold) will retry on its own: it
  // keeps the calm 'waiting-due'.
  const retrying = ytState(PRE_SLOT, {
    attempts: [ytFail('2020-01-12T05:25:00Z')],
    publishRetry: { lane: 'youtube', action: 'schedule-native', firstAt: '2020-01-12T05:25:00Z', attempts: 1, nextAt: '2020-01-13T05:25:00Z' },
  });
  ok(retrying.derivedState === 'waiting-due', `transient pre-slot failure (publishRetry, no hold) -> waiting-due (got '${retrying.derivedState}')`);

  // A hold with no live failure behind it (nothing recorded) does not invent one.
  const bareHold = ytState(PRE_SLOT, { publishHold: { at: '2020-01-12T05:27:00Z', lane: 'youtube', code: null, message: null } });
  ok(bareHold.derivedState === 'waiting-due', `a hold with no recorded failure does not invent one (got '${bareHold.derivedState}')`);

  // A natively-scheduled post (every lane carries its id) stays 'scheduled-native' first.
  const native = ytState(PRE_SLOT, { ytVideoId: 'abc', publishHold: { at: '2020-01-12T05:27:00Z', lane: 'youtube', code: 'x', message: 'x' }, attempts: [ytFail('2020-01-12T05:27:00Z')] });
  ok(native.derivedState === 'scheduled-native', `the scheduled-native branch stays first (got '${native.derivedState}')`);

  // isLatePost: late = the slot passed. A held pre-slot failure is a failure, never late.
  const { isLatePost } = await import('../lib/plans.mjs');
  ok(isLatePost(held, PRE_SLOT) === false, 'held pre-slot publish-failed is NOT late');
  const pastFailed = normalizePost(planEntry, plan, post(failed), DUE + 30_000, false, GRACE_MS);
  ok(isLatePost(pastFailed, DUE + 30_000) === true, 'past-due publish-failed IS late');
  ok(isLatePost(normalizePost(planEntry, plan, post(), DUE + 120_000, false, GRACE_MS), DUE + 120_000) === true, 'overdue IS late');
  ok(isLatePost(retrying, PRE_SLOT) === false, 'waiting-due is not late');

  console.log(`\n${pass} assertions passed`);
} catch (e) {
  console.error('FAIL:', e && e.stack || e);
  process.exit(1);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
