// failurePrompt - what the post detail does with a publish failure the engine gave no recovery
// for, and the prompt the owner copies for their coding agent.
//
// Pure (no React, no t). Two jobs:
//   1. failureClass: which ONE next action a failure gets. lib/publish-hold.mjs failureRecovery
//      already names the action for the failures it can classify (reconnect / manual / edit,
//      read by lib/postIssue.js and the IssueCard). Everything else used to fall through to a
//      footer "Try again" whatever the cause, so an X 400 that refuses the same request every
//      time offered only the retry that cannot work. Here the rest is sorted by what a retry
//      can actually do:
//        'retrying'  pendpost is still retrying on its own (nothing to do yet);
//        'retry'     a retry can plausibly land it (a network or platform hiccup, Instagram's
//                    processing timeout, an unconfirmed publish that Try again checks first, a
//                    dead media link that a re-mirror fixes): Try again is the action;
//        'content'   the validator (platform_validate) lists an edit-fixable problem on the
//                    post, or the platform named the media or the size: edit (or the agent);
//        'reconnect' the platform refused the credential (401, an expired token);
//        'setup'     the lane's own setup is incomplete (an API turned off, a missing key);
//        'stopped'   a cloud re-fire cap is spent with no local hold: post it by hand;
//        'unknown'   the platform's answer does not say what to change (a bare 400, a 403):
//                    the action is to hand the case to the owner's coding agent.
//   2. agentPrompt: the ready-to-paste brief for that agent. The engine's raw words, the
//      attempts and the validator findings, never a credential: redactSecrets scrubs every
//      string that goes in.
import { failureKey } from './failureCopy.js';

// The failure keys (lib/failureCopy.js failureKey) that mean "the platform or the network
// stumbled": the same request can land on a later try. Mirrors lib/publish-hold.mjs
// isTransientFailure, plus the unconfirmed publish (Try again checks the Page before it posts).
const RETRY_KEYS = new Set([
  'failure.network', 'failure.server', 'failure.rateLimit', 'failure.processing',
  'failure.pendingCheck', 'failure.unconfirmed', 'failure.cloudUnanswered',
  // YouTube's daily upload limit resets on its own: a retry after the reset lands it.
  'failure.uploadLimit',
]);
// The platform named the post's own media or size: an edit is the fix.
const CONTENT_KEYS = new Set(['failure.media', 'failure.tooLarge']);
const RECONNECT_KEYS = new Set(['failure.expired', 'failure.scope']);
const SETUP_KEYS = new Set(['failure.apiDisabled', 'failure.notConfigured', 'failure.keyInvalid', 'failure.relaysDown', 'issue.notConnected']);
// lib/public-media.mjs MEDIA_URL_DEAD_MARK: a probe-confirmed dead public media link. The
// re-mirror fixes it and the held post's Try again is then the right verb (publish-hold.mjs).
const MEDIA_URL_DEAD_MARK = 're-mirror the render or set imageUrl';

// The sentences that only restate the status ("rejected the post as invalid" for any 400):
// they guess a cause the platform never named, so the banner shows the raw words instead. A
// specific sentence (failureCopy's own, e.g. the X session's media_upload_rejected "refused the
// upload of image 1 of 2") is kept, and the raw words wait behind Details.
const GENERIC_KEYS = new Set(['failure.rejected', 'failure.forbidden', 'failure.notFound', 'failure.generic']);
export function genericFailure(failure) {
  if (!failure) return false;
  const key = failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode });
  return !key || GENERIC_KEYS.has(key);
}

// Can a retry plausibly land this failure? (The footer offers "Try again" only then.)
export function retryPlausible(failure) {
  if (!failure) return false;
  if (String(failure.message || '').includes(MEDIA_URL_DEAD_MARK)) return true;
  return RETRY_KEYS.has(failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode }));
}

// The validator's problems as flat findings, the failing lane first. `validate` is the
// platform_validate payload ({ ok, platforms: { <lane>: { problems[], problemCodes[] } } }).
export function validatorFindings(validate, lane = null) {
  const lanes = Object.entries(validate?.platforms || {});
  if (lane) lanes.sort(([a], [b]) => (a === lane ? -1 : b === lane ? 1 : 0));
  const out = [];
  for (const [platform, v] of lanes) {
    const problems = Array.isArray(v?.problems) ? v.problems : [];
    problems.forEach((text, i) => {
      const pc = v.problemCodes?.[i] || null;
      out.push({ platform, text: String(text), code: pc?.code || null, fix: pc?.fix || null });
    });
  }
  return out;
}

// The ONE action class for a failure the engine gave no recovery (see the file header). A
// failure WITH a recovery, or a halted lane, is the IssueCard's (lib/postIssue.js).
export function failureClass(failure, { validate = null, held = false } = {}) {
  if (!failure) return null;
  if (!failure.terminal && !held) return 'retrying';
  const key = failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode });
  if (RECONNECT_KEYS.has(key)) return 'reconnect';
  if (SETUP_KEYS.has(key)) return 'setup';
  if (validatorFindings(validate).some((f) => f.fix === 'edit')) return 'content';
  if (CONTENT_KEYS.has(key)) return 'content';
  if (retryPlausible(failure)) return held ? 'retry' : 'stopped';
  // Spent cloud re-fire cap, no local hold: pendpost will not try again from anywhere, so the
  // way out it already offers is posting it by hand.
  if (!held) return 'stopped';
  return 'unknown';
}

// The failed attempts behind a failure, newest first: { at, lane, ok, error }. The lane's own
// rows when the failure names one. `limit` keeps the prompt and the list readable.
export function failureAttempts(post, lane = null, limit = 10) {
  const rows = Array.isArray(post?.attempts) ? post.attempts : [];
  return rows
    .filter((a) => a && (!lane || !a.platform || a.platform === lane))
    .slice(-limit)
    .reverse()
    .map((a) => ({
      at: a.ts || null,
      lane: a.platform || null,
      action: a.action || null,
      ok: a.ok === true,
      error: a.ok === true ? null : [a.errorCode != null ? String(a.errorCode) : null, a.errorMessage || null].filter(Boolean).join(': ') || null,
    }));
}

// How many attempts failed on the lane, over the whole (capped) attempts tail, not only the
// rows failureAttempts shows.
export function failedAttemptCount(post, lane = null) {
  const rows = Array.isArray(post?.attempts) ? post.attempts : [];
  return rows.filter((a) => a && a.ok === false && (!lane || !a.platform || a.platform === lane)).length;
}

// The newest attempt on the lane when the post has been tried more than once, or null:
// { at, n, same }. `n` is the attempt's number on the lane (the tail is capped at 100 rows),
// `same` whether it failed with exactly the error the attempt before it had.
export function latestRetry(post, lane = null) {
  const rows = (Array.isArray(post?.attempts) ? post.attempts : []).filter((a) => a && (!lane || !a.platform || a.platform === lane));
  if (rows.length < 2) return null;
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  if (last.ok !== false) return null;
  const err = (a) => `${a.errorCode ?? ''} ${a.errorMessage ?? ''}`.trim();
  return { at: last.ts || null, n: rows.length, same: prev.ok === false && err(prev) === err(last) };
}

// Scrub anything credential-shaped from a string before it reaches the clipboard. The engines
// already keep tokens out of their messages; this is the second fence, for a platform that
// echoes a request back. Over-redacting a harmless value is fine, leaking a token is not.
const SECRET_PATTERNS = [
  [/\b(Bearer|Basic|OAuth)\s+[A-Za-z0-9._~+/=%-]{8,}/gi, '$1 [redacted]'],
  [/\b((?:access|refresh|id|bearer|auth|oauth|app|api|client|session|page|user)[_-]?(?:token|secret|key|password)|token|secret|password|passwd|apikey|api_key|signature|sig|code_verifier|client_secret)(["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, '$1$2[redacted]'],
  [/\bnsec1[02-9ac-hj-np-z]{20,}/gi, '[redacted]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\b(?:xox[abposr]|ghp|gho|ghs|ghu|github_pat|glpat)[-_][A-Za-z0-9_-]{10,}/g, '[redacted]'],
  [/\bEAA[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[redacted]'],
  [/([?&](?:access_token|token|key|sig|signature|oauth_signature|client_secret)=)[^&\s]+/gi, '$1[redacted]'],
];
export function redactSecrets(value) {
  let s = String(value ?? '');
  for (const [re, to] of SECRET_PATTERNS) s = s.replace(re, to);
  return s;
}

// What to look into first, per class. One sentence, for the agent.
const INVESTIGATE = {
  retrying: 'pendpost is still retrying this on its own; check whether the cause is temporary (network, platform outage, rate limit) or will repeat.',
  wait: 'The platform refused this for a limit that resets on its own (for example YouTube\'s daily upload limit) and pendpost tries again later; confirm that is the cause and whether waiting is enough.',
  retry: 'This looks temporary (network, platform outage, rate limit or a processing timeout); confirm the cause is gone, then tell me whether "Try again" in the pendpost Studio is safe.',
  content: 'The validator lists what the platform refuses; tell me which fields of the post to change and to what, without changing anything yourself.',
  reconnect: 'The platform refused the credential; check whether the lane\'s token expired, was revoked or lacks a permission, and tell me what to reconnect under Setup.',
  setup: 'The lane\'s setup looks incomplete (a missing key, a disabled API, unreachable relays); find the missing piece and tell me where to set it.',
  stopped: 'pendpost stopped retrying; find out whether the post can still publish through pendpost or whether I should post it by hand.',
  unknown: 'The platform\'s message does not say what to change; compare the request pendpost\'s engine for this lane sends (scripts/ in the pendpost repo) with the platform\'s current API docs and find the parameter it rejects.',
  reconnectRecovery: 'pendpost classified this as a credential problem; confirm what is wrong with the lane\'s connection and tell me what to reconnect.',
  manualRecovery: 'The platform refuses this through its API for this account; confirm that and tell me whether posting by hand is the only way.',
  editRecovery: 'pendpost classified this as a content problem; tell me what in the post the platform refuses and how to change it.',
  cloudRecovery: 'The managed cloud has not answered the publish claim; check the cloud connection and whether the post went out.',
  resumeRecovery: 'The lane is halted (for example X credits used up); confirm the cause and what has to happen before resuming the lane.',
  discardRecovery: 'The thread this reply answers is gone; confirm that, so I can discard the draft.',
};

// The ready-to-paste brief for the owner's coding agent. English, like every agent brief in
// this tree; house dash only (" - "), never an em or en dash.
// `cls` is failureClass's answer, or `<recovery>Recovery` for an IssueCard failure. `findings`
// null = the validator was not run (the Needs you tray copies the prompt without it).
export function agentPrompt({ post, failure, cls = 'unknown', findings = [], attempts = [], failedCount = null, clientName = null, laneName = null }) {
  const f = failure || {};
  const clientId = post?.clientId || null;
  const client = clientName && clientId ? `${clientName} (${clientId})` : clientName || clientId || 'the active project';
  const platforms = (post?.platforms || []).map(String);
  const lane = f.lane || platforms[0] || 'unknown';
  const state = f.halted ? `the whole ${lane} lane is halted${f.haltCode ? ` (${f.haltCode})` : ''}`
    : post?.publishHold ? 'pendpost stopped retrying (publish hold)'
      : f.terminal === false ? 'pendpost is still retrying on its own'
        : f.recovery ? `waiting on the owner (recovery: ${f.recovery})`
          : 'pendpost stopped retrying';
  const failed = failedCount ?? attempts.filter((a) => !a.ok).length;
  const lines = [
    'A social post in pendpost did not publish. Find out why and tell me what to change.',
    'Do not publish, retry, approve or edit the post yourself; I decide that after reading your answer.',
    '',
    'POST',
    `- Client: ${redactSecrets(client)}`,
    `- Campaign: ${post?.campaign || 'unknown'}`,
    `- Post id: ${post?.id || 'unknown'}`,
    `- Lane: ${lane}${laneName && laneName !== lane ? ` (${laneName})` : ''}`,
    `- Platforms: ${platforms.join(', ') || 'none'}`,
    post?.type ? `- Format: ${post.type}` : null,
    post?.scheduledAt ? `- Scheduled for: ${post.scheduledAt}` : null,
    '',
    'FAILURE',
    `- pendpost code: ${f.code != null && f.code !== '' ? redactSecrets(f.code) : 'none'}`,
    `- Engine message: ${f.message ? redactSecrets(f.message) : 'none recorded'}`,
    `- When: ${f.at || 'unknown'}`,
    `- Failed attempts: ${failed}`,
    `- State: ${state}`,
  ];
  if (attempts.length) {
    lines.push('', 'ATTEMPTS (newest first)');
    for (const a of attempts) {
      lines.push(`- ${a.at || 'untimed'} ${a.lane || lane}${a.action ? ` ${a.action}` : ''}: ${a.ok ? 'ok' : `failed${a.error ? ` - ${redactSecrets(a.error)}` : ''}`}`);
    }
  }
  lines.push('', 'VALIDATOR FINDINGS (platform_validate)');
  if (findings === null) {
    // The tray copies the prompt without running the validator: say so, never "nothing wrong".
    lines.push('- not checked yet: run platform_validate for this post');
  } else if (findings.length) {
    for (const v of findings) lines.push(`- [${v.platform}] ${redactSecrets(v.text)}${v.code ? ` (${v.code})` : ''}`);
  } else {
    lines.push('- none: the validator finds nothing wrong with the post as authored');
  }
  const scope = clientId ? `, clientId "${clientId}"` : '';
  lines.push(
    '',
    'WHAT TO INVESTIGATE',
    INVESTIGATE[cls] || INVESTIGATE.unknown,
    '',
    `Useful pendpost MCP tools (read-only): plan_get, platform_validate and activity_log with campaign "${post?.campaign || ''}", postId "${post?.id || ''}"${scope}.`,
  );
  return lines.filter((l) => l !== null).join('\n');
}
