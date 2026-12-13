#!/usr/bin/env node
// test/agent-diagnose.test.mjs - the agent's FIRST LOOK at every publish failure (owner decision
// 12.12.2026, lib/agent-diagnose.mjs).
//
// What is on trial is everything that keeps the look safe and useful, none of which may rest on the
// child behaving:
//   1. the trigger + fingerprint: a failure that waits on the owner gets ONE look; the same failure
//      never twice, a new failure again;
//   2. the switch (posting.agent.autoDiagnose, default ON, owner-only) and the daily cap
//      (posting.agent.diagnosePerDay, 5 / 10 / 20 / 50, default 20, owner-only);
//   3. the shared per-client agent slot: never a diagnosis and a fix at once for one client;
//   4. the fence: a report naming another post, and any write under the diagnose actor, are refused
//      server-side and fail the job; outside a job the report tool is inert;
//   5. the allowlist + downgrade: an impossible action is replaced by the deterministic recovery;
//   6. unavailable when no agent is connected (nothing spawned);
//   7. the agent's text is sanitized (dashes, markup, length, secrets);
//   8. plan_get exposes agentDiagnosis without moving the approval content hash;
//   9. the Needs-you blockers in pendpost_health carry the diagnosis;
//  10. the route contract (GET list, POST manual run, 409 while busy, 404 unknown post).
//
// No child is ever spawned: the stub runner plays the child by calling the REAL MCP dispatch
// (handleRpc), so the fence under test is the production one.
//
// Zero-dep node:assert. Fresh temp PENDPOST_ROOT set BEFORE importing lib.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

let pass = 0;
let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-agent-diagnose-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
process.env.PENDPOST_KEEP_AWAKE_BIN = '';
const fakeBin = path.join(WS, 'fake-claude');
fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
fs.chmodSync(fakeBin, 0o755);
process.env.PENDPOST_AGENT_BIN_CLAUDE_CODE = fakeBin;

function mockReq(body, method = 'POST') {
  const req = Readable.from(method === 'GET' ? [] : [Buffer.from(JSON.stringify(body || {}))]);
  req.method = method;
  req.headers = { 'content-type': 'application/json', host: '127.0.0.1' };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}
function mockRes() {
  return { statusCode: 0, body: null, headers: {}, setHeader() {}, writeHead(s) { this.statusCode = s; }, end(b) { this.body = b; } };
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

const ENV_WITH_AGENT = 'X_CLIENT_ID=id\nX_CLIENT_SECRET=secret\nX_REFRESH_TOKEN=tok\nX_HANDLE=pendpost\nCLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-fake-test-token\n';
const LONG = 'Scheduling across five networks used to take our team a whole afternoon every week, so we wrote down what actually helped. '
  + 'Batch the drafts on Monday, let one person approve them on Tuesday, and stop rewriting the same caption for every network by hand. '
  + 'The approval step is the part people skip, and it is the part that saves the most rework later on.';

try {
  const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
  const { withClient } = await import('../lib/context.mjs');
  const { getConfig, setConfig } = await import('../lib/config.mjs');
  const w = await import('../lib/writes.mjs');
  const { loadManifest, postContentHash, POST_CONTENT_FIELDS } = await import('../lib/plans.mjs');
  const { mutatePlan } = await import('../lib/planWrite.mjs');
  const { loadState, saveState } = await import('../lib/state.mjs');
  const { handleRpc } = await import('../lib/mcp.mjs');
  const { handleApi } = await import('../lib/api.mjs');
  const runner = await import('../lib/agent-runner.mjs');
  const fix = await import('../lib/agent-fix.mjs');
  const dx = await import('../lib/agent-diagnose.mjs');

  initMultiClient();
  const root = clientRoot('default');
  const asClient = (fn) => withClient(root, fn);
  const mcp = async (name, args) => {
    const out = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const r = out && out.result;
    return { isError: Boolean(r && r.isError), payload: r && r.content && r.content[0] ? JSON.parse(r.content[0].text) : null };
  };
  const planAbs = () => asClient(() => path.resolve(root, loadManifest().plans.find((p) => p.id === 'c1').path));
  const raw = (id) => JSON.parse(fs.readFileSync(planAbs(), 'utf8')).posts.find((p) => p.id === id);
  const api = async (method, url, body) => {
    const res = mockRes();
    await handleApi(mockReq(body, method), res, new URL(`http://127.0.0.1${url}`));
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  const writeCfg = (set, actor = 'owner') => asClient(() => setConfig({ ifRev: getConfig().rev, actor, set }));
  const record = (id) => asClient(() => (loadState().agentDiagnose || {})[`c1/${id}`] || null);

  // ---- fixture ---------------------------------------------------------------
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), 'X_CLIENT_ID=id\nX_CLIENT_SECRET=secret\nX_REFRESH_TOKEN=tok\nX_HANDLE=pendpost\n', { mode: 0o600 });
  const future = new Date(Date.now() + 2 * 86_400_000).toISOString();
  await asClient(async () => {
    const c = await w.createCampaign({ id: 'c1', note: 'c1', timezone: 'UTC', actor: 'owner' });
    assert.ok(c.ok, `createCampaign: ${JSON.stringify(c)}`);
    const mk = async (id, extra) => {
      const r = await w.createPost({ campaign: 'c1', post: { id, type: 'text', scheduledAt: future, ...extra }, actor: 'agent:claude' });
      assert.ok(r.ok, `createPost ${id}: ${JSON.stringify(r)}`);
    };
    await mk('px', { platforms: ['x'], caption: 'Held after the Mac was offline.' });   // the ENOTFOUND case
    await mk('pc', { platforms: ['x'], caption: 'Refused by the engine.' });             // a content block
    await mk('pk', { platforms: ['x'], caption: 'A clean post.' });                      // nothing failed
    await mk('pf', { platforms: ['x'], caption: 'Too long for X after approval.' });    // the agent-fix slot test
    await mk('pu', { platforms: ['x'], caption: 'Upcoming on X, at risk.' });            // lane at risk
    for (const id of ['px', 'pc', 'pk', 'pf', 'pu']) {
      const a = await w.approvePost({ late: 'now', campaign: 'c1', postId: id, actor: 'owner', force: true });
      assert.ok(a.ok, `approve ${id}: ${JSON.stringify(a)}`);
    }
  });
  // px: nine ENOTFOUND failures from 23:29 to 02:54, parked by the transient window.
  const day = new Date(Date.now() - 86_400_000);
  const at = (h, m) => { const d = new Date(day); d.setUTCHours(h, m, 0, 0); if (h < 12) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString(); };
  const offline = [[23, 29], [23, 30], [23, 32], [23, 37], [23, 47], [0, 7], [0, 37], [1, 7], [2, 54]];
  const enotfound = 'getaddrinfo ENOTFOUND api.twitter.com';
  await asClient(() => mutatePlan(planAbs(), (plan) => {
    const px = plan.posts.find((x) => x.id === 'px');
    px.scheduledAt = at(23, 29);
    px.attempts = offline.map(([h, m]) => ({ ts: at(h, m), platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: enotfound }));
    px.publishHold = { at: at(2, 54), lane: 'x', code: 'engine_failure', message: enotfound };
    const pc = plan.posts.find((x) => x.id === 'pc');
    pc.scheduledAt = new Date(Date.now() - 3_600_000).toISOString();
    pc.attempts = [{ ts: new Date(Date.now() - 3_000_000).toISOString(), platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: 'the engine refused the text' }];
    pc.publishHold = { at: pc.attempts[0].ts, lane: 'x', code: 'invalid_input', message: 'the engine refused the text' };
    // pf: approved, then made too long on disk (an agent-fix 'edit' issue, no failure).
    plan.posts.find((x) => x.id === 'pf').caption = LONG;
    return px;
  }));

  // ---- 1. pure: fingerprint, classes, allowlist, downgrade ---------------------
  const xFail = { lane: 'x', code: 'engine_failure', message: enotfound, at: at(2, 54), terminal: true };
  const ytFail = { lane: 'youtube', code: 'engine_failure', message: 'YouTube POST /upload/youtube/v3/videos: HTTP 400 - The user has exceeded the number of videos they may upload.', at: '2026-12-11T10:00:00Z', terminal: true };
  ok(dx.failureFingerprint(xFail) === `x|engine_failure|${at(2, 54)}`, 'the fingerprint is lane + code + failure time');
  ok(dx.failureFingerprint({ ...xFail, at: 'later' }) !== dx.failureFingerprint(xFail), 'a newer failure has a new fingerprint');
  ok(dx.failureClassOf(xFail, { held: true }) === 'retry', 'X ENOTFOUND, held: class retry');
  ok(dx.failureClassOf(ytFail, { held: true }) === 'quota', `YouTube upload limit: class quota (got ${dx.failureClassOf(ytFail, { held: true })})`);
  const ytAllowed = dx.allowedActions('quota', { lane: 'youtube', hasConnection: true, retryable: true });
  ok(ytAllowed.has('wait') && !ytAllowed.has('edit') && !ytAllowed.has('fix_with_agent') && !ytAllowed.has('reconnect'), 'a quota allows wait, never edit, fix or reconnect');
  ok(dx.deterministicAction('quota', ytAllowed) === 'wait', 'the quota recovery is wait');
  ok(dx.failureClassOf({ lane: 'x', code: 'invalid_input', message: 'too long', terminal: true }, { held: true }) === 'content', 'a content block code: class content');
  const contentAllowed = dx.allowedActions('content', { lane: 'x', hasConnection: true, editFixable: true });
  ok(!contentAllowed.has('try_again') && contentAllowed.has('fix_with_agent') && contentAllowed.has('edit'), 'content: no try_again, but edit and fix_with_agent');
  const down = dx.validateReport({ verdict: 'Try it again.', action: 'try_again' }, { allowed: contentAllowed, fallback: dx.deterministicAction('content', contentAllowed) });
  ok(down.action.type === 'fix_with_agent' && down.action.downgradedFrom === 'try_again', `an impossible try_again on a content block becomes fix_with_agent (got ${JSON.stringify(down.action)})`);
  const noAgentFix = dx.allowedActions('content', { lane: 'x', hasConnection: true, editFixable: false });
  ok(dx.validateReport({ verdict: 'v', action: 'try_again' }, { allowed: noAgentFix, fallback: dx.deterministicAction('content', noAgentFix) }).action.type === 'edit', '... or edit when no agent fix may act');
  const noConn = dx.allowedActions('reconnect', { lane: 'x', hasConnection: false });
  ok(!noConn.has('reconnect') && dx.validateReport({ verdict: 'v', action: 'reconnect' }, { allowed: noConn, fallback: dx.deterministicAction('reconnect', noConn) }).action.type === 'open_setup',
    'reconnect on a lane with no connection becomes open_setup');
  ok(dx.validateReport({ verdict: 'v', action: 'publish_now' }, { allowed: ytAllowed, fallback: 'wait' }).action.type === 'wait', 'an action outside the allowlist becomes the deterministic recovery');
  ok(dx.validateReport({ verdict: '   ', action: 'wait' }, { allowed: ytAllowed, fallback: 'wait' }) === null, 'an empty verdict is no report');
  ok(dx.validateReport({ verdict: 'v', action: 'wait', actionLabel: 'Wait until tomorrow' }, { allowed: ytAllowed, fallback: 'wait' }).action.label === 'Wait until tomorrow', 'an allowed action keeps its label');
  // A HELD post (publishHold): nothing retries it, so "wait" would strand it. Try again takes its place.
  const heldWait = dx.validateReport({ verdict: 'The daily limit; it resets around 05:30.', action: 'wait' }, { post: { publishHold: { lane: 'youtube', code: 'engine_failure' } }, allowed: ytAllowed, fallback: 'wait' });
  ok(heldWait.action.type === 'try_again' && heldWait.action.downgradedFrom === 'wait', `a held post's wait becomes try_again (got ${JSON.stringify(heldWait.action)})`);
  ok(dx.validateReport({ verdict: 'v', action: 'wait' }, { post: { publishRetry: { kind: 'uploadLimit' } }, allowed: ytAllowed, fallback: 'wait' }).action.type === 'wait', 'a riding-out post keeps wait');

  // ---- 2. text sanitizing ----------------------------------------------------
  const dirty = '**The Mac** was offline \u2014 from 23:29 \u2013 02:54.\n\n- it is `online` now; see [the log](http://x.test/log) Bearer abcdefghijklmnop1234';
  const clean = dx.sanitizeAgentText(dirty, 200);
  ok(!/[\u2014\u2013]/.test(clean) && / - from 23:29 - 02:54/.test(clean), `em and en dashes become " - " (got ${JSON.stringify(clean)})`);
  ok(!/[*`\n]|\]\(/.test(clean) && /see the log/.test(clean), 'markdown, code ticks, links and newlines are stripped');
  ok(/Bearer \[redacted\]/.test(clean) && !/abcdefghijklmnop1234/.test(clean), 'a credential-shaped string is redacted');
  ok(dx.sanitizeAgentText('word '.repeat(100), 200).length <= 200, 'the verdict is clipped to 200 characters');

  // ---- 3. unavailable when no agent is connected -------------------------------
  let calls = 0;
  const countingRunner = async () => { calls += 1; return { ok: true, detail: 'x' }; };
  const un = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: countingRunner, wait: true }));
  ok(un.ok === true && un.state === 'unavailable' && calls === 0, `no provider -> state unavailable, nothing spawned (got ${JSON.stringify(un)})`);
  ok(un.diagnosis && un.diagnosis.action && un.diagnosis.action.type === 'try_again' && un.diagnosis.verdict === null, 'the unavailable record carries the deterministic action and no verdict');
  ok(writeCfg({ posting: { radar: { agent: { provider: 'claude-code' } } } }).ok === true, 'the owner connects the agent provider');
  const noCred = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: countingRunner, wait: true }));
  ok(noCred.state === 'unavailable' && calls === 0, 'a provider without a credential is unavailable too, nothing spawned');
  fs.writeFileSync(path.join(root, '.env'), ENV_WITH_AGENT, { mode: 0o600 });

  // ---- 4. not diagnosable ----------------------------------------------------
  const nd = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'pk', runner: countingRunner, wait: true }));
  ok(nd.code === 'not_diagnosable' && calls === 0, `a post with no failure is refused (got ${JSON.stringify(nd)})`);
  const mcpNd = await mcp('agent_diagnose_post', { campaign: 'c1', postId: 'pk', clientId: 'default' });
  ok(mcpNd.isError && mcpNd.payload.code === 'not_diagnosable', 'the MCP twin refuses the same way');

  // ---- 5. the X offline case, end to end -----------------------------------------
  const hashBefore = postContentHash(raw('px'));
  const rawBefore = JSON.stringify(raw('px'));
  let seen = null; let midGet = null; let report = null;
  const xChild = async (args) => {
    seen = args;
    midGet = await mcp('plan_get', { campaign: 'c1', postId: 'px', clientId: 'default' });
    await mcp('activity_log', { clientId: 'default' });
    report = await mcp('agent_diagnose_report', {
      campaign: 'c1', postId: 'px', clientId: 'default', actor: 'agent:diagnose',
      verdict: 'The Mac was offline from 23:29 to 02:54 \u2014 it is online now and the X account is fine.',
      cause: 'Nine publish attempts failed with **ENOTFOUND api.twitter.com**: no network.',
      action: 'try_again', actionLabel: 'Try again',
    });
    return { ok: true, detail: 'Reported.' };
  };
  const done = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: xChild, wait: true }));
  ok(done.ok === true && done.state === 'done', `the look settles done (got ${JSON.stringify(done)})`);
  ok(report && !report.isError, `the child's report is accepted (got ${JSON.stringify(report)})`);
  ok(JSON.stringify(seen.allowedTools) === JSON.stringify(runner.AGENT_DIAGNOSE_TOOLS), 'the spawn got exactly the diagnose tool list');
  ok(!seen.allowedTools.some((t) => /approve|publish_due|reschedule|plan_update|plan_create|plan_delete|config_set|connect|token_refresh|unschedule|mark_posted|Web|Bash/.test(t)),
    'no approve, publish, reschedule, edit, connect, config or web tool in the spawned list');
  ok(seen.timeoutMs === 180_000, `killed at 3 minutes (got ${seen.timeoutMs})`);
  ok(/postId: "px"/.test(seen.prompt) && /ENOTFOUND/.test(seen.prompt) && /failed attempts on this lane: 9/.test(seen.prompt), 'the brief carries the post, the raw message and the attempt count');
  ok(!/[\u2014\u2013]/.test(seen.prompt), 'the brief carries no em or en dash');
  ok(midGet.payload.agentDiagnosis && midGet.payload.agentDiagnosis.state === 'running', 'plan_get shows the diagnosis running mid-job');
  const d = done.diagnosis;
  ok(d.verdict === 'The Mac was offline from 23:29 to 02:54 - it is online now and the X account is fine.', `the verdict is stored sanitized (got ${JSON.stringify(d.verdict)})`);
  ok(d.cause === 'Nine publish attempts failed with ENOTFOUND api.twitter.com: no network.', `the cause is stored without markup (got ${JSON.stringify(d.cause)})`);
  ok(d.action.type === 'try_again' && d.action.label === 'Try again' && !d.action.downgradedFrom, 'try_again is allowed for a network hold and kept');
  ok(d.fingerprint === `x|engine_failure|${at(2, 54)}` && d.lane === 'x', 'the record carries the lane and the failure fingerprint');
  ok(JSON.stringify(raw('px')) === rawBefore, 'the post on disk is untouched by a diagnosis');
  ok(runner.diagnoseFenceArmed() === false, 'the fence is disarmed after the job');

  // ---- 6. plan_get exposes agentDiagnosis without moving the content hash -------
  const got = await mcp('plan_get', { campaign: 'c1', postId: 'px', clientId: 'default' });
  ok(got.payload.agentDiagnosis && got.payload.agentDiagnosis.state === 'done' && got.payload.agentDiagnosis.action.type === 'try_again', 'plan_get carries agentDiagnosis');
  const all = await mcp('plan_get', { campaign: 'c1', clientId: 'default' });
  ok(all.payload.posts.find((p) => p.id === 'px').agentDiagnosis.state === 'done' && all.payload.posts.find((p) => p.id === 'pk').agentDiagnosis === null, 'the campaign read carries it per post (null without one)');
  ok(postContentHash(raw('px')) === hashBefore && !('agentDiagnosis' in raw('px')), 'the content hash is unchanged and nothing is stored on the post');
  ok(!POST_CONTENT_FIELDS.includes('agentDiagnosis'), 'agentDiagnosis is not a content field');
  ok(postContentHash({ ...raw('px'), agentDiagnosis: got.payload.agentDiagnosis }) === hashBefore, 'even echoed back onto a post object it does not move the hash');

  // ---- 7. the fence ----------------------------------------------------------
  const inert = await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'px', clientId: 'default', verdict: 'x', action: 'none' });
  ok(inert.isError && inert.payload.code === 'target_fenced', 'outside a job the report tool is inert');
  let otherPost = null; let writeTry = null; let otherClient = null;
  const pkBefore = JSON.stringify(raw('pk'));
  const rogue = async () => {
    otherPost = await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'pk', clientId: 'default', verdict: 'Hijack.', action: 'try_again' });
    writeTry = await mcp('plan_update_post', { campaign: 'c1', postId: 'pc', ifRev: 'x', fields: { caption: 'hijacked' }, actor: 'agent:diagnose', clientId: 'default' });
    otherClient = await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'pc', clientId: 'other', verdict: 'x', action: 'none' });
    await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'pc', clientId: 'default', verdict: 'Looks fine.', action: 'edit' });
    return { ok: true, detail: 'Done.' };
  };
  const fenced = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'pc', runner: rogue, wait: true }));
  ok(otherPost.isError && otherPost.payload.code === 'target_fenced', `a report naming another post is refused (got ${JSON.stringify(otherPost)})`);
  ok(writeTry.isError && writeTry.payload.code === 'target_fenced', `a write tool under the diagnose actor is refused (got ${JSON.stringify(writeTry)})`);
  ok(otherClient.isError && ['target_fenced', 'invalid_input'].includes(otherClient.payload.code), 'a report naming another project is refused');
  ok(JSON.stringify(raw('pk')) === pkBefore && raw('pc').caption === 'Refused by the engine.', 'no post changed');
  ok(fenced.state === 'failed' && fenced.diagnosis.reason === 'fenced' && fenced.diagnosis.verdict === null, `the job fails for it, its verdict dropped (got ${JSON.stringify(fenced.diagnosis)})`);
  ok(runner.diagnoseFenceArmed() === false, 'the fence is disarmed after a failed job too');

  // ---- 8. downgrade end to end: try_again on a content block ---------------------
  const contentChild = async () => {
    await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'pc', clientId: 'default', actor: 'agent:diagnose', verdict: 'Probably a hiccup, try again.', action: 'try_again' });
    return { ok: true };
  };
  const dc = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'pc', runner: contentChild, wait: true }));
  ok(dc.state === 'done' && dc.diagnosis.action.type === 'fix_with_agent' && dc.diagnosis.action.downgradedFrom === 'try_again',
    `an impossible try_again on a content block is downgraded to fix_with_agent (got ${JSON.stringify(dc.diagnosis.action)})`);
  const silent = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'pc', runner: async () => ({ ok: true, detail: 'I looked.' }), wait: true }));
  ok(silent.state === 'failed' && silent.diagnosis.reason === 'no_report' && silent.diagnosis.action.type === 'fix_with_agent', 'a child that never reports fails with no_report and the deterministic action');

  // ---- 9. the health blockers carry the diagnosis ---------------------------------
  // px's verdict was replaced above? No: pc's runs only touched pc. Re-assert px is still done.
  ok(record('px').state === 'done', 'px keeps its verdict (records are per post)');
  const health = await asClient(() => w.pendpostHealth({ includeSetup: false }));
  const overdue = health.blockerCodes.filter((b) => b.code === 'blocker.overdueUnpublished');
  const ox = overdue.find((b) => b.params.postId === 'px');
  ok(ox && ox.params.diagnosis && ox.params.diagnosis.state === 'done' && ox.params.diagnosis.action.type === 'try_again' && /offline/.test(ox.params.diagnosis.verdict),
    `blocker.overdueUnpublished carries { state, verdict, action } (got ${JSON.stringify(overdue)})`);
  const risk = health.blockerCodes.find((b) => b.code === 'blocker.laneAtRisk' && b.params.platform === 'x');
  ok(risk && risk.params.diagnosis && risk.params.diagnosis.state, `blocker.laneAtRisk carries the diagnosis of the failure behind it (got ${JSON.stringify(risk)})`);
  ok(health.blockerCodes.filter((b) => b.code === 'blocker.overdueUnpublished').every((b) => b.params.postId === 'px' || b.params.postId === 'pc'), 'only failed posts are overdue blockers');

  // ---- 10. config: posting.agent.autoDiagnose ------------------------------------
  ok((await asClient(() => getConfig())).posting.agent.autoDiagnose === true, 'posting.agent.autoDiagnose defaults to ON');
  ok(writeCfg({ posting: { agent: { autoDiagnose: false } } }, 'agent:claude').ok !== true, 'an agent cannot change it (owner-only)');
  ok(writeCfg({ posting: { agent: { autoDiagnose: 'no' } } }).ok !== true, 'it must be a boolean');
  ok(writeCfg({ posting: { agent: { bogus: true } } }).ok !== true, 'unknown keys are refused');

  // ---- 11. the auto sweep: switch, fingerprint, daily cap ---------------------------
  // Start from a clean ledger so px and pc are both undiagnosed.
  await asClient(() => { const s = loadState(); delete s.agentDiagnose; delete s.agentDiagnoseDaily; saveState(); });
  ok(writeCfg({ posting: { agent: { autoDiagnose: false } } }).ok === true, 'the owner turns auto diagnosis off');
  calls = 0;
  const reporter = (verdict, action) => async (args) => {
    calls += 1;
    const id = /postId: "([a-z0-9]+)"/.exec(args.prompt)[1];
    await mcp('agent_diagnose_report', { campaign: 'c1', postId: id, clientId: 'default', actor: 'agent:diagnose', verdict, action });
    return { ok: true };
  };
  const off = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('v', 'none'), wait: true, force: true }));
  ok(off.ran === false && off.skipped === 'off' && calls === 0, `switch off: nothing runs (got ${JSON.stringify(off)})`);
  ok(writeCfg({ posting: { agent: { autoDiagnose: true } } }).ok === true, 'the owner turns it back on');
  ok((await asClient(() => getConfig())).posting.radar.agent.provider === 'claude-code', 'the posting.agent write left posting.radar untouched');
  const s1 = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('First look.', 'none'), wait: true, force: true }));
  ok(s1.ran === true && s1.diagnosis.trigger === 'auto' && calls === 1, `the sweep looks at the first failure (got ${JSON.stringify(s1)})`);
  const first = s1.diagnosis.postId;
  const s2 = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('Second look.', 'none'), wait: true, force: true }));
  ok(s2.ran === true && s2.diagnosis.postId !== first && calls === 2, 'then the other failed post');
  const s3 = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('Third look.', 'none'), wait: true, force: true }));
  ok(s3.ran === false && s3.skipped === 'nothing_to_diagnose' && calls === 2, `the same failure is never looked at twice (got ${JSON.stringify(s3)})`);
  const rl = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('x', 'none'), wait: true }));
  ok(rl.ran === false && rl.skipped === 'rate_limited', 'the sweep is throttled to every 5 minutes');
  // A NEW failure on px (a later attempt) gets a new look.
  await asClient(() => mutatePlan(planAbs(), (plan) => {
    const px = plan.posts.find((x) => x.id === 'px');
    const ts = new Date(Date.now() - 60_000).toISOString();
    px.attempts.push({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: 'X POST /2/tweets: HTTP 503' });
    px.publishHold = { at: ts, lane: 'x', code: 'engine_failure', message: 'X POST /2/tweets: HTTP 503' };
    return px;
  }));
  const s4 = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('A new failure.', 'try_again'), wait: true, force: true }));
  ok(s4.ran === true && s4.diagnosis.postId === 'px' && calls === 3, `a new failure (new fingerprint) gets a new look (got ${JSON.stringify(s4)})`);
  ok(dx.dailyCount() === 3 || (await asClient(() => dx.dailyCount())) === 3, 'every auto run counts toward the daily cap');
  // The cap: 20 auto runs today and the sweep stops, even for a new failure.
  await asClient(() => { const s = loadState(); s.agentDiagnoseDaily = { day: new Date().toISOString().slice(0, 10), count: dx.DIAGNOSE_DAILY_CAP }; delete s.agentDiagnose; saveState(); });
  const capped = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('x', 'none'), wait: true, force: true }));
  ok(capped.ran === false && capped.skipped === 'daily_cap' && calls === 3, `the daily cap stops auto runs (got ${JSON.stringify(capped)})`);
  // The owner's cap (posting.agent.diagnosePerDay, 5 / 10 / 20 / 50, default 20, owner-only).
  ok((await asClient(() => getConfig())).posting.agent.diagnosePerDay === 20 && (await asClient(() => dx.diagnoseDailyCap())) === 20, 'posting.agent.diagnosePerDay defaults to 20');
  ok(writeCfg({ posting: { agent: { diagnosePerDay: 7 } } }).ok !== true, 'diagnosePerDay only takes 5, 10, 20 or 50');
  ok(writeCfg({ posting: { agent: { diagnosePerDay: '20' } } }).ok !== true, 'diagnosePerDay must be a number');
  ok(writeCfg({ posting: { agent: { diagnosePerDay: 50 } } }, 'agent:claude').ok !== true, 'an agent cannot raise the cap (owner-only)');
  ok(writeCfg({ posting: { agent: { diagnosePerDay: 50 } } }).ok === true, 'the owner raises the cap to 50');
  ok((await asClient(() => getConfig())).posting.agent.autoDiagnose === true, 'the partial write kept autoDiagnose (shallow merge)');
  await asClient(() => { const s = loadState(); s.agentDiagnoseDaily = { day: new Date().toISOString().slice(0, 10), count: 20 }; saveState(); });
  const raised = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('Past twenty.', 'none'), wait: true, force: true }));
  ok(raised.ran === true && calls === 4, `with the cap at 50, run 21 still starts (got ${JSON.stringify(raised)})`);
  ok(writeCfg({ posting: { agent: { diagnosePerDay: 5 } } }).ok === true, 'the owner lowers the cap to 5');
  await asClient(() => { const s = loadState(); s.agentDiagnoseDaily = { day: new Date().toISOString().slice(0, 10), count: 5 }; delete s.agentDiagnose; saveState(); });
  const low = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('x', 'none'), wait: true, force: true }));
  ok(low.ran === false && low.skipped === 'daily_cap' && calls === 4, `with the cap at 5, the sixth auto run is refused (got ${JSON.stringify(low)})`);
  ok(writeCfg({ posting: { agent: { diagnosePerDay: 20 } } }).ok === true, 'back to the default');
  calls = 3; // the per-day block above added one run; the asserts below count from before it
  const manualPastCap = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: reporter('Manual.', 'none'), wait: true }));
  ok(manualPastCap.state === 'done' && calls === 4, 'a manual "Ask agent again" still runs past the cap (the owner asked)');
  await asClient(() => { const s = loadState(); s.agentDiagnoseDaily = { day: '2000-01-01', count: 99 }; saveState(); });
  ok((await asClient(() => dx.dailyCount())) === 0, 'the cap resets on a new UTC day');
  // No agent: the sweep writes nothing at all (an idle tick stays byte-unchanged).
  fs.writeFileSync(path.join(root, '.env'), 'X_CLIENT_ID=id\nX_CLIENT_SECRET=secret\nX_REFRESH_TOKEN=tok\nX_HANDLE=pendpost\n', { mode: 0o600 });
  await asClient(() => { const s = loadState(); delete s.agentDiagnose; saveState(); });
  const noAgent = await asClient(() => dx.autoDiagnoseSweep({ runner: reporter('x', 'none'), wait: true, force: true }));
  ok(noAgent.ran === false && noAgent.skipped === 'agent_unavailable' && record('px') === null && calls === 4, 'no agent: the sweep skips and writes no record');
  fs.writeFileSync(path.join(root, '.env'), ENV_WITH_AGENT, { mode: 0o600 });

  // ---- 12. the agent slot is shared with agent-fix -----------------------------------
  const fixGate = deferred();
  const fixChild = async () => { await fixGate.promise; return { ok: true, detail: 'Nothing changed.' }; };
  const fixStarted = await asClient(() => fix.startAgentFix({ campaign: 'c1', postId: 'pf', runner: fixChild }));
  ok(fixStarted.ok === true && fixStarted.state === 'running', `a fix job runs (got ${JSON.stringify(fixStarted)})`);
  const busyDx = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: countingRunner, wait: true }));
  ok(busyDx.code === 'agent_busy', `a diagnosis is refused while a fix runs for the client (got ${JSON.stringify(busyDx)})`);
  const busySweep = await asClient(() => dx.autoDiagnoseSweep({ runner: countingRunner, wait: true, force: true }));
  ok(busySweep.ran === false && busySweep.skipped === 'in_flight', 'the auto sweep skips while a fix runs');
  fixGate.resolve();
  await asClient(() => fix.waitForAgentFix());
  const dxGate = deferred();
  const slowDx = async () => { await dxGate.promise; await mcp('agent_diagnose_report', { campaign: 'c1', postId: 'px', clientId: 'default', actor: 'agent:diagnose', verdict: 'Done.', action: 'none' }); return { ok: true }; };
  const dxStarted = await asClient(() => dx.startAgentDiagnose({ campaign: 'c1', postId: 'px', runner: slowDx }));
  ok(dxStarted.ok === true && dxStarted.state === 'running', 'a diagnosis runs');
  await asClient(() => mutatePlan(planAbs(), (plan) => { const p = plan.posts.find((x) => x.id === 'pf'); p.caption = `${LONG} Again.`; delete p.editedSinceApproval; delete p.stickyEditReason; return p; }));
  const busyFix = await asClient(() => fix.startAgentFix({ campaign: 'c1', postId: 'pf', runner: countingRunner, wait: true }));
  ok(busyFix.code === 'agent_busy', `a fix is refused while a diagnosis runs for the client (got ${JSON.stringify(busyFix)})`);
  ok(writeCfg({ posting: { radar: { agent: { autoFix: true } } } }).ok === true, 'auto fix on, for the sweep check');
  const busyFixSweep = await asClient(() => fix.autoFixSweep({ runner: countingRunner, wait: true, force: true }));
  ok(busyFixSweep.ran === false && busyFixSweep.skipped === 'in_flight', 'the auto fix sweep skips while a diagnosis runs');
  ok(writeCfg({ posting: { radar: { agent: { autoFix: false } } } }).ok === true, 'auto fix back off');

  // ---- 13. the route contract ----------------------------------------------------
  const busyRoute = await api('POST', '/api/plans/c1/posts/px/agent-diagnose', { clientId: 'default' });
  ok(busyRoute.status === 409 && busyRoute.body.code === 'agent_busy', `the route answers 409 while a job runs (got ${busyRoute.status} ${JSON.stringify(busyRoute.body)})`);
  const mid = await api('GET', '/api/agent-diagnose?clientId=default');
  ok(mid.status === 200 && mid.body.running === true && mid.body.autoDiagnose === true && mid.body.diagnoses[0].postId === 'px' && mid.body.diagnoses[0].state === 'running',
    `GET shows the running look first (got ${JSON.stringify(mid.body).slice(0, 300)})`);
  dxGate.resolve();
  await asClient(() => dx.waitForAgentDiagnose());
  const after = await api('GET', '/api/agent-diagnose?clientId=default');
  ok(after.body.running === false && after.body.diagnoses.find((x) => x.postId === 'px').state === 'done', 'GET shows it settled');
  ok(after.body.diagnoses.every((x) => x.campaign === 'c1' && 'verdict' in x && 'action' in x && typeof x.at === 'string'), 'every entry carries { campaign, postId, state, verdict, action, at }');
  const allClients = await api('GET', '/api/agent-diagnose?all=1');
  ok(allClients.status === 200 && Array.isArray(allClients.body.clients) && allClients.body.clients.some((c) => c.clientId === 'default'), 'GET ?all=1 groups per client');
  const unknown = await api('POST', '/api/plans/c1/posts/nope/agent-diagnose', { clientId: 'default' });
  ok(unknown.status === 404, `an unknown post is a 404 (got ${unknown.status})`);
  // The manual route without an agent credential: answered at once, nothing spawned (the route
  // takes no injected runner, so this is the one manual-route path a test may drive).
  fs.writeFileSync(path.join(root, '.env'), 'X_CLIENT_ID=id\nX_CLIENT_SECRET=secret\nX_REFRESH_TOKEN=tok\nX_HANDLE=pendpost\n', { mode: 0o600 });
  const manualRoute = await api('POST', '/api/plans/c1/posts/pc/agent-diagnose', { clientId: 'default' });
  ok(manualRoute.status === 200 && manualRoute.body.ok === true && manualRoute.body.state === 'unavailable' && manualRoute.body.diagnosis.postId === 'pc',
    `the manual route answers state unavailable without an agent (got ${manualRoute.status} ${JSON.stringify(manualRoute.body).slice(0, 200)})`);
} catch (err) {
  failures += 1;
  console.error(err);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${failures} failed`);
if (failures) process.exit(1);
