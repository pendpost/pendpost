// failureKey - which cause a failed publish has, as one stable key ('failure.expired', ...).
//
// One rule for the engine and the Studio: lib/failure-key.mjs and app/src/lib/failureKey.js are the
// same file (test/failure-key.test.mjs). The engine names the cause in a message to the owner
// (lib/messages.mjs), the Studio folds and words the same failure (failureCopy.js), so the two can
// never disagree. Pure: no imports, no words, no network.

// The HTTP status a failure message carries, or null. Platforms and our drivers phrase it
// several ways ("HTTP 403", "status: 429", "401 Unauthorized").
export function failureStatus(message) {
  const s = String(message || '');
  const m = s.match(/\bHTTP[ /]?(\d{3})\b/i)
    || s.match(/\bstatus(?:[ _]?code)?[=: ]+(\d{3})\b/i)
    || s.match(/\b(\d{3}) (?:Unauthorized|Forbidden|Not Found|Too Many Requests|Internal Server Error|Bad Request|Bad Gateway|Service Unavailable|Payment Required)\b/i);
  return m ? Number(m[1]) : null;
}

// A credential the lane never had, as opposed to one it had and lost. The engine records it
// as not_connected (scripts/bluesky-social.mjs publish-due); Bluesky replies parked before
// that split carry the old needs_scope code with the "not set" message, so both read true.
// The fix is a first connect ("Connect"), never "Reconnect" or "a permission is missing".
const NOT_SET_RE = /\b[A-Z][A-Z0-9_]+ \/ [A-Z][A-Z0-9_]+ not set\b|\bis not connected\b/;
export function isNotConnectedFailure(f) {
  if (!f) return false;
  if (f.code === 'not_connected') return true;
  return NOT_SET_RE.test(String(f.message || ''));
}

// An X media upload step the platform refused (scripts/x-social.mjs uploadStageError):
// "X media upload failed at initialize for image 2 of 4: HTTP 400 - <X's words>". The
// engine records these as media_upload_rejected; the cloud carries the same text with a
// "x: " prefix. Returns { step, kind, n, m, status } or null.
const MEDIA_UPLOAD_RE = /\bmedia upload failed at (\w+) for (image|video|GIF) (\d+) of (\d+): HTTP (\d{3})\b/i;
export function mediaUploadStage(message) {
  const m = String(message || '').match(MEDIA_UPLOAD_RE);
  if (!m) return null;
  return { step: m[1], kind: m[2].toLowerCase(), n: Number(m[3]), m: Number(m[4]), status: Number(m[5]) };
}
// The statuses that mean the platform refused the upload itself. 413 keeps its own
// "too large" sentence; 401/402/403/429/5xx keep the credential, credits, permission,
// rate-limit and outage sentences.
const MEDIA_UPLOAD_REFUSED = new Set([400, 415, 422]);
export function mediaUploadKey(stage) {
  if (stage.kind === 'video') return 'failure.mediaUploadVideo';
  return stage.m > 1 ? 'failure.mediaUpload' : 'failure.mediaUploadImage';
}

// errorCode (local engine / activity feed) -> copy key. Checked before any text pattern:
// the code is the engine's own classification and the most reliable signal.
// lib/public-media.mjs MEDIA_URL_DEAD_MARK: the tail of the sentence for a probe-confirmed dead
// public media link. Only a confirmed one carries it.
export const MEDIA_URL_DEAD_MARK = 're-mirror the render or set imageUrl';

const CODE_KEYS = {
  credits: 'failure.credits',
  // A fail-closed cloud hold past 2 h (lib/plans.mjs): no platform refused anything.
  cloud_unanswered: 'failure.cloudUnanswered',
  // An approved post that is partly out and missed its time (lib/writes.mjs holdLateApproved).
  late_held: 'failure.lateHeld',
  blocked_368: 'failure.blocked',
  api_disabled: 'failure.apiDisabled',
  needs_scope: 'failure.scope',
  li_page_role: 'failure.liPageRole',
  li_file_refused: 'failure.liFileRefused',
  ig_name_refused: 'failure.igNameRefused',
  not_configured: 'failure.notConfigured',
  media_missing: 'failure.media',
  invalid_media: 'failure.media',
  radar_target_gone: 'failure.targetGone',
  // The publishing call failed ambiguously AND the platform could not be checked
  // (scripts/meta-social.mjs, issue #7): nobody knows yet whether the post is live.
  publish_unconfirmed: 'failure.unconfirmed',
  restored_check: 'failure.restored',
  // The publish left its intent marker and waits for the Page check (contract C2).
  publish_pending_check: 'failure.pendingCheck',
  parent_missing: 'failure.targetGone',
  // The cloud's credential refusals (lastFailure.code from state.cloudFailures refusedCode):
  // the same sentence the cloud issue rows use, naming the platform.
  account_unresolved: 'connection.issue.msg.account_unresolved',
  account_mismatch: 'connection.issue.msg.account_mismatch',
};

// The copy key for a failure, or null when nothing specific is known about it.
export function failureKey({ message, code, haltCode } = {}) {
  const s = String(message || '');
  // X's February 2026 reply restriction: a deterministic 403 below Enterprise tier. Named
  // on its own because the generic 403 sentence ("permission, often the account tier")
  // would still leave the owner guessing, and a retry can never succeed. Checked BEFORE
  // the code: the engine records this 403 as needs_scope, whose "reconnect fixes it"
  // sentence would send the owner to a reconnect that changes nothing.
  if (/only reply to or quote posts where you are mentioned|reply to this conversation is not allowed/i.test(s)) return 'failure.xReply';
  // The platform switched the ACCOUNT off (mastodon.social, 28.12.2026): neither a missing
  // permission nor an old login, so it outranks the code and the plain 403 (the engine twin is
  // lib/publish-hold.mjs ACCOUNT_DISABLED).
  if (/login is currently disabled|account (?:is |has been )?(?:currently )?suspended/i.test(s)) return 'failure.accountDisabled';
  // A lane that was never connected (not_connected, or a Bluesky reply parked under the old
  // needs_scope code with its "not set" message): "not connected", never "a permission is
  // missing, reconnecting fixes it" (there was nothing to reconnect). postIssue reads the
  // same predicate, so the sentence and its Connect button always agree.
  if (isNotConnectedFailure({ code, message: s })) return 'issue.notConnected';
  // The public image link the network should fetch is dead (lib/public-media.mjs, 404 or a web
  // page): the network refused nothing, and the 404 in the message is the link's, not its own.
  if (s.includes(MEDIA_URL_DEAD_MARK)) return 'failure.mediaUrlDead';
  // X refused a media UPLOAD, not the post: say which file, never "rejected the post as
  // invalid" (19.11.2026, d00-x-en: a retired upload protocol read as a broken post).
  const upload = mediaUploadStage(s);
  if (upload && MEDIA_UPLOAD_REFUSED.has(upload.status)) return mediaUploadKey(upload);
  if (code && CODE_KEYS[code]) return CODE_KEYS[code];
  if (haltCode && CODE_KEYS[haltCode]) return CODE_KEYS[haltCode];
  if (!s) return null;
  // A credential the lane never had (requireEnv "<VAR> missing in .env", reddit's
  // "credentials missing"): the engine records these as a bare engine_failure. The lane
  // probes say the same thing as "not configured (REDDIT_CLIENT_ID / ... missing)".
  if (/\bcredentials missing\b|\b[A-Z][A-Z0-9_]+ missing in \.env\b|^not configured\b/i.test(s)) return 'failure.notConfigured';
  // A stored key the lane cannot parse (nostr-social.mjs parsePrivateKey / bech32Decode): the
  // owner's key is wrong, so only replacing it helps. Named before the status checks, since
  // the generic sentences ("the platform refused") would blame the platform for a local key.
  if (/\bNOSTR_PRIVATE_KEY (?:must be|decodes to|is out of)\b|\bbech32: /i.test(s)) return 'failure.keyInvalid';
  // The Nostr probe's "no relay reachable (0/N)": no relay answered at all (down, or a stale
  // list). Not a credential refusal and not a single network hiccup: new relays fix it.
  if (/\bno relay reachable\b/i.test(s)) return 'failure.relaysDown';
  // Instagram rupload's "HTTP 400 ProcessingFailedError": Meta labels it retriable:false, but
  // it is a ~35s in-request processing timeout on valid reels, so the same bytes can publish
  // on a later try (see lib/publish-hold.mjs isTransientFailure). Named before the plain 400, whose "rejected as
  // invalid" sentence would send the owner to fix a post that is fine.
  if (/ProcessingFailedError/i.test(s)) return 'failure.processing';
  // YouTube's per-channel daily upload limit (uploadLimitExceeded): a wait, not a verdict on
  // the post. The engine rides it out a day at a time (lib/publish-hold.mjs
  // isUploadLimitFailure, same pattern). Named before the plain 400, whose "rejected as
  // invalid" sentence would send the owner to fix a video that is fine.
  if (/exceeded the number of videos they may upload|uploadLimitExceeded/i.test(s)) return 'failure.uploadLimit';
  const status = failureStatus(s);
  if (status === 401 || /unauthori[sz]ed|invalid[_ ](?:oauth[_ ])?(?:access[_ ])?token|error validating access token|oauthexception\W{0,3}\(?#?190\b|\(#190\)|token (?:has )?expired|expired token|invalid_grant|session has expired|token.{0,20}revoked|token refresh failed|refresh token (?:is )?(?:likely )?expired/i.test(s)) return 'failure.expired';
  if (status === 402 || /credits? (?:depleted|exhausted)/i.test(s)) return 'failure.credits';
  if (/\bapi_disabled\b|accessNotConfigured|SERVICE_DISABLED/i.test(s)) return 'failure.apiDisabled';
  if (status === 403) return 'failure.forbidden';
  if (status === 404 || /\b(?:chat|channel|page|user|resource) not found\b/i.test(s)) return 'failure.notFound';
  if (status === 413 || /too large|file size/i.test(s)) return 'failure.tooLarge';
  if (status === 429 || /rate.?limit|too many requests/i.test(s)) return 'failure.rateLimit';
  if ((status && status >= 500) || /internal (?:server )?error|service unavailable|bad gateway/i.test(s)) return 'failure.server';
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network error|timed out/i.test(s)) return 'failure.network';
  if (status === 400 || status === 422) return 'failure.rejected';
  return null;
}
