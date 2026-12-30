// cloud-client.mjs - the OPTIONAL, gated client for the proprietary pendpost-cloud
// always-on runtime. Pure transport over the global fetch: it REUSES the core's own
// approval enumeration (eligibleDuePosts) and publish-job builder (buildPublishJob),
// content-addresses the plan + media files, and pushes already-approved jobs to the
// cloud so the runtime can fire the live lanes while the operator's machine is off.
//
// Open-core boundary (docs/specs/cloud-integration-contract.md): this module is
// ADDITIVE and OFF by default (cloud.enabled in cloud.json). It imports NO cloud
// code; it speaks only the documented HTTP seam. It NEVER logs the api key or a
// token, and the publish-job envelope it sends carries no secret, no caption text,
// and no media bytes (buildPublishJob guarantees that). The api key is a SECRET read
// from .env (PENDPOST_CLOUD_API_KEY), matching the core's secret trust tier in
// lib/config.mjs - never written to cloud.json, never logged, surfaced as presence +
// tail only. The cloud WORKSPACE id lives in cloud.json + the api key; it is
// deliberately kept OUT of the publish-job envelope (the envelope's identity.clientId
// is the LOCAL client id, exactly as the local scheduler stamps it). Nothing here
// runs unless the owner explicitly connects a workspace; the core schedules and
// publishes exactly as before when the flag is unset.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { activeRoot, boundRoot, withClient } from './context.mjs';
import { readEnv, writeEnvVars, removeEnvVars, globalEnvPath, envPath, logLine, describeFetchFailure } from './util.mjs';
import { loadPlanStore, findCampaign, PLATFORM_ID_FIELDS } from './plans.mjs';
import { isCarouselPost, carouselItems } from './carousel.mjs';
import { mutatePlan, resolvePlanPath } from './planWrite.mjs';
import { activeClientId, clientRoot } from './multi-client.mjs';
import { listClients } from './clients.mjs';
import { lateSendBlocked } from './late-approval.mjs';
import { eligibleDuePosts, approvalStands, lanesOwed, lanePlatforms, ENGINES, appendActivity, CLOUD_LANES, openPostKeys, cloudHasJob, metaOwesOnlyStory, awaitsAnswer, cloudWithdrawReason } from './scheduler.mjs';
import { buildPublishJob } from './publish-job.mjs';
import { RESTORED_CHECK, publishingRelatives, relativeError, yieldsTo, restoredHeld, restoredHoldError } from './restored.mjs';
import { failureRecovery, pendingLane, PUBLISH_UNCONFIRMED } from './publish-hold.mjs';
import { networkName } from './lost-answer.mjs';
import { fileSha256, loadState, saveState, isLaneBlocked, recordLaneBlock, xSubscriptionType, cloudStoriesFlag, cloudFacebookTextFlag, cloudOwnTextPlatforms } from './state.mjs';
import { stampEngager } from './engagers.mjs';
import { readCloudConfig, writeCloudConfig, cloudApiKey, getCloudStatus, getConnection, brandAlwaysOn, setBrandAlwaysOn, listBrands, clearConnection, API_KEY_ENV, cloudEnabledForClient } from './cloud-config.mjs';
import { getPosting, postingConfigError } from './config.mjs';
import { platformEnabled } from './mode.mjs';
import { staysOnThisMac } from './network-betas.mjs';
import { cloudFiresPostFor, needsCloudAnswer, OWN_TEXT_LANES, storyLanesOwed, laneCapabilities, STORY_ID_FIELDS } from './capabilities.mjs';

// Re-export the cloud.json config surface (the readers/togglers live in
// cloud-config.mjs so the scheduler can read the cloud-enabled flag without an
// import cycle); callers still import them from here.
export { getCloudStatus, setCloudEnabled, cloudApiKeyStatus } from './cloud-config.mjs';

// A cloud transport / config error carrying a stable code (and the HTTP status when
// the failure came from the cloud). The message never contains the api key or a
// token.
export class CloudError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.status = status;
  }
}

// Render a caught cloud error as a legible one-line log string. When the cloud ANSWERED with
// an HTTP status (a CloudError from cloudFetch), surface `http <status> (<code>)` - a 5xx is
// additionally marked a server-side fault - so a recurrence names its cause instead of hiding
// behind the raw body (e.g. a 500 whose body is the opaque string "internal error"). A
// status-less error (network/config) falls back to its own message, so there is never a bogus
// "http null". CloudError messages never contain the api key, so this is safe to log.
export function describeCloudError(e) {
  if (e && Number.isFinite(e.status)) {
    const fault = e.status >= 500 ? ' server-side fault' : '';
    return `http ${e.status} (${e.code || 'error'})${fault}: ${e.message}`;
  }
  return (e && e.message) || String(e);
}

// Spec 05 / Spec 18 / Spec 39 (cloud-parity honesty): whether the cloud can FIRE this
// post today. THREE post shapes are LOCAL-fired only until their cloud companion ships:
//   - CAROUSEL (spec 05): the push envelope is a content-addressed REFERENCE to the
//     plan blob; a single-media post's bytes ride the media manifest (one mediaSha256),
//     but a carousel's ordered slide bytes have NO upload seam, so the cloud never
//     receives the slides and a pushed carousel job would loop as an unresolvable no-op.
//   - NOSTR-LONGFORM (spec 18): nostr IS a CLOUD_LANES lane, but the cloud's vendored
//     nostr engine has no kind-30023 branch yet - a pushed article would warn-skip
//     forever or mis-publish its stale caption as a kind-1 note. So a long-form article
//     fires LOCALLY only until the cloud engine learns kind 30023 + the nostr-longform
//     type (see OWNER-HANDOFF); SHORT notes (type=text) and polls still cloud-fire.
//   - IG FEED IMAGE (spec 39): meta is a CLOUD_LANES lane and `imageUrl` is a plain
//     content field the cloud re-reads (no publish-job/N bump, no bytes move), but the
//     cloud's vendored meta engine has no type==='image' IMAGE-container branch yet -
//     a pushed IG image job would silently no-op loop, defect 1 with a longer feedback
//     loop. Held back until the companion ships (see OWNER-HANDOFF), then lift this.
// Additive gate - it touches neither CLOUD_LANES, the approval fences (buildPublishJob),
// nor the claim/reconcile flow (such a post is simply never pushed, so nothing comes
// back to reconcile); the local scheduler assembles + fires it exactly as today.
//
// CAROUSEL + IG FEED IMAGE companion (2026-08): the pendpost-cloud presigned-media seam
// (presignGet + N-slide staging + injection) now EXISTS. The rollout gate
// `posting.carouselViaCloud` (OFF by default) lets those two shapes cloud-fire ONLY once the
// owner has DEPLOYED that cloud companion - until then they still fire locally (unchanged), so
// landing this on develop before the cloud deploy is safe. nostr-longform stays local-only (a
// separate companion). The flag is read via an optional param so tests can pin either state.
//
// "ALSO AS STORY" (pendpost-cloud, 2026-11): an alsoStory post cloud-fires only once the
// cloud has said it publishes story targets (GET /v1/capabilities `stories: true`), which
// refreshCloudCapabilities remembers in state.json before every push. Until then, and
// whenever the cloud cannot be asked, the post stays local exactly as before.
export function cloudFiresPost(post, carouselViaCloud = getPosting().carouselViaCloud === true, cloudStories = cloudStoriesFlag(), cloudFacebookText = cloudFacebookTextFlag(), cloudOwnTexts = cloudOwnTextPlatforms()) {
  return !staysOnThisMac(post) && cloudFiresPostFor(post, carouselViaCloud, cloudStories, cloudFacebookText, cloudOwnTexts);
}

// Ask the cloud what it can fire (lib/capabilities.mjs laneCapabilities, cached 5 minutes)
// and remember the "Also as story" answer in this brand's state.json, so every sync reader
// (the push below, the scheduler, the sync status, the post DTO) agrees on it. Only a live
// answer changes the remembered value: offline, the last answer stands. Never throws.
export async function refreshCloudCapabilities({ capabilities = laneCapabilities } = {}) {
  try {
    const caps = await capabilities();
    if (!caps || caps.source !== 'cloud') return cloudStoriesFlag();
    const stories = caps.stories === true;
    const state = loadState();
    if (cloudStoriesFlag(state) !== stories) {
      state.cloudCapabilities = { ...(state.cloudCapabilities || {}), stories, at: new Date().toISOString() };
      saveState();
      logLine('info', `cloud: the cloud ${stories ? 'now publishes' : 'no longer publishes'} "Also as story" stories`);
    }
    const facebookText = caps.facebookText === true;
    if (cloudFacebookTextFlag(state) !== facebookText) {
      state.cloudCapabilities = { ...(state.cloudCapabilities || {}), facebookText, at: new Date().toISOString() };
      saveState();
      logLine('info', `cloud: the cloud ${facebookText ? 'now publishes' : 'no longer publishes'} Facebook text posts`);
    }
    const ownTexts = OWN_TEXT_LANES.filter((p) => Array.isArray(caps.ownTextPlatforms) && caps.ownTextPlatforms.includes(p));
    if (cloudOwnTextPlatforms(state).join() !== ownTexts.join()) {
      state.cloudCapabilities = { ...(state.cloudCapabilities || {}), ownTextPlatforms: ownTexts, at: new Date().toISOString() };
      saveState();
      logLine('info', `cloud: the cloud ${ownTexts.length ? `now sends the own text of ${ownTexts.join(', ')}` : 'no longer sends own texts per platform'}`);
    }
    return stories;
  } catch {
    return cloudStoriesFlag();
  }
}

const MEDIA_CONTENT_TYPES = Object.freeze({
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/x-m4v',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
});
function contentTypeFor(abs) {
  return MEDIA_CONTENT_TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream';
}

// Cloud-contact bookkeeping: cloudFetch is the single transport choke point, so it is
// the one truthful place to stamp "when did we last actually reach the cloud". The
// stamp (state.cloudContact.okAt) feeds cloudSyncStatus - a stale okAt while a brand
// is cloud-managed means the guarantee is BROKEN (red dot), which is exactly the
// silent-outage signal the Jun/Jul incident lacked. Throttled to once per window so a
// multi-call tick does not churn state.json; failures record the sanitized message
// (never the key) for the status reason. Best-effort: bookkeeping never breaks a call.
const CONTACT_STAMP_THROTTLE_MS = 60_000;
let contactOkStampedMs = 0;
let contactErrStampedMs = 0;
function stampCloudContact(ok, message = null) {
  const nowMs = Date.now();
  if (ok && nowMs - contactOkStampedMs < CONTACT_STAMP_THROTTLE_MS) return;
  if (!ok && nowMs - contactErrStampedMs < CONTACT_STAMP_THROTTLE_MS) return;
  try {
    const s = loadState();
    const prev = (s.cloudContact && typeof s.cloudContact === 'object') ? s.cloudContact : {};
    const at = new Date(nowMs).toISOString();
    s.cloudContact = ok
      ? { ...prev, okAt: at, lastError: null, errorAt: null }
      : { ...prev, lastError: String(message || 'cloud request failed').slice(0, 200), errorAt: at };
    saveState();
    if (ok) contactOkStampedMs = nowMs; else contactErrStampedMs = nowMs;
  } catch { /* contact bookkeeping is best-effort */ }
}

// One authenticated JSON request to the cloud api. The api key rides ONLY in the
// Authorization header - it is never placed in a url, a body, or a thrown message,
// and this module never logs, so the key cannot leak through here.
async function cloudFetch(method, urlPath, { body, baseUrl } = {}) {
  const cfg = readCloudConfig();
  const base = baseUrl || cfg.baseUrl;
  if (!base) throw new CloudError('not_configured', 'cloud baseUrl is not set - connect a workspace first');
  const key = cloudApiKey();
  if (!key) throw new CloudError('no_api_key', `${API_KEY_ENV} is not set in .env`);
  const headers = { Authorization: `Bearer ${key}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(new URL(urlPath, base), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    // Keep undici's hidden cause (ENOTFOUND / ECONNRESET / UND_ERR_*): a bare "fetch failed"
    // cannot tell a sleeping Mac with no network from a cloud outage.
    const why = describeFetchFailure(e);
    stampCloudContact(false, why);
    throw new CloudError('network_error', `cloud request failed: ${why}`);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const msg = (data && data.error) || `cloud ${method} ${urlPath} -> HTTP ${res.status}`;
    // An HTTP error still proves the cloud is REACHABLE (it answered) - stamp ok so
    // the red dot means "cannot reach / cannot fire", not "a 4xx happened once".
    stampCloudContact(true);
    throw new CloudError('http_error', msg, res.status);
  }
  stampCloudContact(true);
  return data;
}

// Content-address a file and ensure it is in cloud object storage. Returns
// { sha256, bytes } for the manifest. Skips the upload when the cloud already has
// the object (dedup via the presign head-check). Bytes go DIRECT to object storage
// via the presigned PUT url; they never transit the api.
async function ensureUploaded(abs, kind) {
  const { sha256, bytes } = fileSha256(abs);
  const contentType = kind === 'plan' ? 'application/json' : contentTypeFor(abs);
  const presign = await cloudFetch('POST', '/v1/content/presign', { body: { kind, sha256, bytes, contentType } });
  if (presign && presign.alreadyPresent) return { sha256, bytes };
  if (!presign || !presign.url) throw new CloudError('presign_failed', `cloud returned no upload url for ${kind}`);
  const putHeaders = { ...(presign.headers || {}) };
  if (!Object.keys(putHeaders).some((h) => h.toLowerCase() === 'content-type')) putHeaders['Content-Type'] = contentType;
  let res;
  try {
    res = await fetch(presign.url, { method: 'PUT', headers: putHeaders, body: fs.readFileSync(abs) });
  } catch (e) {
    throw new CloudError('upload_failed', `${kind} upload failed: ${describeFetchFailure(e)}`);
  }
  if (!res.ok) throw new CloudError('upload_failed', `${kind} upload failed: HTTP ${res.status}`);
  return { sha256, bytes };
}

// POST /v1/content/fetch { kind:'media', sha256 } -> { present, key, url?, expiresAt?, bytes? }:
// a presigned DOWNLOAD url for a blob this workspace pushed (the mirror of presign; bytes never
// transit the api). present:false = the cloud no longer holds it. A cloud without the route
// answers 404, which the caller (lib/media-cleanup.mjs heal) reads as "endpoint missing".
export async function fetchCloudMedia(sha256) {
  return cloudFetch('POST', '/v1/content/fetch', { body: { kind: 'media', sha256 } });
}

// Connect (or re-point) a cloud workspace. Verifies the base url is reachable, then
// persists { enabled:true, baseUrl, workspaceId } to cloud.json. The api key must
// already be in .env (it is never accepted or stored here).
export async function connectWorkspace({ baseUrl, workspaceId } = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    throw new CloudError('invalid_input', 'baseUrl must be an absolute http(s) URL');
  }
  // The api key travels to this host in the Authorization header: plain http only for a
  // loopback dev cloud, never across a network.
  let parsedBase;
  try { parsedBase = new URL(baseUrl); } catch { throw new CloudError('invalid_input', 'baseUrl must be an absolute http(s) URL'); }
  if (parsedBase.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(parsedBase.hostname)) {
    throw new CloudError('invalid_input', 'baseUrl must use https (plain http only for a loopback dev cloud)');
  }
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
    throw new CloudError('invalid_input', 'workspaceId is required');
  }
  if (!cloudApiKey()) throw new CloudError('no_api_key', `set ${API_KEY_ENV} in .env before connecting`);
  await cloudFetch('GET', '/v1/health', { baseUrl });
  writeCloudConfig({ enabled: true, baseUrl, workspaceId: workspaceId.trim() });
  return getCloudStatus();
}

// ---- the frictionless "enable always-on" loopback handshake ----------------
//
// One button, no key ever typed. The local app opens the cloud sign-in page; the
// human signs in once (Clerk) and the cloud redirects back to this server's loopback
// with a single-use code; the app CLAIMS the code over TLS for its workspace api key,
// writes it to .env itself, connects the workspace, and auto-lifts (seals tokens +
// pushes approved jobs). The api key transits only the claim TLS body, never a url.

// The managed-cloud origin for the handshake. Baked in, env-overridable for
// staging/dev. Distinct from cloud.json baseUrl, which is only set AFTER a connect.
const CONNECT_CLOUD_BASE = process.env.PENDPOST_CLOUD_BASE || 'https://pendpost-cloud-api.fly.dev';
const LOOPBACK_PORT = Number(process.env.PENDPOST_PORT || 8090);
const CONNECT_STATE_TTL_MS = 10 * 60 * 1000;

// Pending handshakes (CSRF state -> issuedAt), in memory on the single long-lived
// local server. `state` is the LOCAL app's CSRF token, echoed unchanged through the
// cloud /connect page and verified back here in the callback.
const pendingConnects = new Map();

// Begin a handshake: mint a CSRF state, store it, and return the cloud sign-in url
// (redirecting back to this server's loopback callback). The caller opens the browser.
export function beginEnableConnect() {
  const state = crypto.randomBytes(16).toString('hex');
  pendingConnects.set(state, Date.now());
  const redirectUri = `http://127.0.0.1:${LOOPBACK_PORT}/api/cloud/enable/callback`;
  const authUrl = `${CONNECT_CLOUD_BASE}/connect?redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
  return { authUrl, state };
}

// Verify-and-consume a pending state (single-use, TTL-bounded).
function takePendingState(state) {
  const issuedAt = pendingConnects.get(state);
  if (issuedAt == null) return false;
  pendingConnects.delete(state);
  return Date.now() - issuedAt <= CONNECT_STATE_TTL_MS;
}

// Complete the handshake from the loopback callback: verify the CSRF state, claim the
// api key over TLS, persist it (0600 .env), connect the workspace, then auto-lift
// (seal tokens + push approved jobs). The api key is never returned to the caller or
// logged (the local server renders only a "connected" page; presence + tail elsewhere).
export async function completeEnableConnect({ code, state } = {}) {
  if (!state || !takePendingState(state)) {
    throw new CloudError('invalid_input', 'unknown or expired connect state');
  }
  if (!code || typeof code !== 'string') {
    throw new CloudError('invalid_input', 'missing connect code');
  }
  let claimed;
  try {
    const res = await fetch(new URL('/v1/connect/claim', CONNECT_CLOUD_BASE), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const text = await res.text();
    claimed = text ? JSON.parse(text) : null;
    if (!res.ok || !claimed || !claimed.apiKey) {
      throw new CloudError('http_error', (claimed && claimed.error) || `connect claim failed: HTTP ${res.status}`, res.status);
    }
  } catch (e) {
    if (e instanceof CloudError) throw e;
    throw new CloudError('network_error', `connect claim failed: ${describeFetchFailure(e)}`);
  }
  const baseUrl = claimed.baseUrl || CONNECT_CLOUD_BASE;
  // Persist the key first (cloudApiKey reads .env fresh), then connect + auto-lift. The
  // key is INSTALL-GLOBAL (it authenticates the one workspace), so it goes in the
  // install-global .env - NOT the active client's subtree - so a second always-on brand
  // resolves the SAME key without a per-client copy.
  writeEnvVars({ [API_KEY_ENV]: claimed.apiKey }, globalEnvPath());
  // Strip any stray per-client key copy from a pre-centralization connect so the freshly
  // minted GLOBAL key is the ONLY one every brand can resolve (the stale-pairing fix: one
  // global key -> one real workspace, no shadow). Best-effort; never blocks the connect.
  try { consolidateCloudKey(); } catch { /* consolidation is best-effort */ }
  // CONNECT LINKS ONLY: connectWorkspace links the workspace WITHOUT enabling any brand
  // (no auto-bill). Then reconcile EVERY brand's flag to the freshly-connected workspace -
  // all OFF on a fresh connect, which also heals any stale always-on row left in the cloud
  // so billing matches local intent. Enabling a brand is a separate, explicit, billable
  // toggle. Best-effort: a flag-sync failure must not undo a successful connect.
  await connectWorkspace({ baseUrl, workspaceId: claimed.workspaceId });
  let brands = null;
  try { brands = await syncBrandFlags({ force: true }); } catch { brands = null; }
  const tokens = await handLocalTokens(boundClientId());
  let push = null;
  try {
    push = await pushApprovedJobs();
  } catch {
    push = null; // a push failure must not undo a successful connect + token seal
  }
  return { ok: true, workspaceId: claimed.workspaceId, brands, tokens, push };
}

// When each owed cloud lane was FIRST seen without a push-ack (state.cloudPendingSince,
// keyed campaign:postId:lane like cloudAccepted), so the status roll-up can tell the
// normal one-tick wait from acks that never land (push_stuck). First-seen wins: the tick
// re-pushes every 60s and must not reset the clock. A lane that is acked or no longer
// owed drops out, so the map holds only live waits. Best-effort bookkeeping: a failed
// write only delays the escalation, never the push.
function notePendingPushes(owedKeys) {
  try {
    const s = loadState();
    const acks = (s.cloudAccepted && typeof s.cloudAccepted === 'object') ? s.cloudAccepted : {};
    const prev = (s.cloudPendingSince && typeof s.cloudPendingSince === 'object') ? s.cloudPendingSince : {};
    const at = new Date().toISOString();
    const next = {};
    for (const key of owedKeys) if (!acks[key]) next[key] = prev[key] || at;
    const same = Object.keys(next).length === Object.keys(prev).length
      && Object.entries(next).every(([k, v]) => prev[k] === v);
    if (same) return;
    s.cloudPendingSince = next;
    saveState();
  } catch { /* the wait clock is best-effort */ }
}

// ---- withdraw: take back a job the cloud must no longer fire (incident 2026-11-06) ----
//
// The push hands the cloud a job once its post is approved, and the cloud keeps that snapshot
// (plan sha, time, approval record) until it fires. The push only ever sends OPEN posts, so a
// later local change that makes the post unpublishable never reached the cloud: an edit after
// approval (editedSinceApproval), a rejection, an unschedule or park, a delete. The cloud then
// fired the OLD copy at the OLD time. A withdraw (POST /v1/sync/withdraw) closes that gap.
//
// What is owed is DERIVED each push from the evidence that the cloud has the job (the same
// lane-keyed maps the backstop's cloudHasJob reads, plus state.cloudWithdrawPending) and the
// post's current fields (scheduler.cloudWithdrawReason). The owed set is persisted in
// state.cloudWithdrawPending, so a withdraw the cloud could not take (offline, or an older
// cloud without the route) is retried on the next push and never silently dropped, even after
// the prune has reaped the other evidence of a deleted post. A post that becomes publishable
// again (re-approved, rescheduled, restored) simply stops being owed: the push re-sends it and
// the cloud revives the withdrawn row with the new payload.
//
// No push storm: it rides the existing push cadence, makes no call when nothing is owed, sends
// one batched request, and an older cloud that answers 404 is asked again only hourly.
export const WITHDRAW_ROUTE_RETRY_MS = 60 * 60_000;
const WITHDRAW_EVIDENCE_MAPS = ['cloudWithdrawPending', 'cloudAccepted', 'cloudRetriggered', 'cloudEverAcked'];
const WITHDRAW_MAX_BATCH = 200;

// The jobs to withdraw for one client: [{ key, jobId, campaign, postId, lane, reason }]. PURE over
// (state, campaigns, clientId). A key whose campaign is absent or unreadable is left alone (a
// manifest hiccup must never read as "every post deleted").
export function cloudWithdrawsOwed(state, campaigns, clientId) {
  const s = state && typeof state === 'object' ? state : {};
  const byId = new Map((campaigns || []).filter((c) => c && c.id).map((c) => [c.id, c]));
  const ownTexts = cloudOwnTextPlatforms(s);
  const facebookText = cloudFacebookTextFlag(s);
  const known = new Map(); // key -> jobId (the first one any evidence map names)
  for (const name of WITHDRAW_EVIDENCE_MAPS) {
    const m = s[name];
    if (!m || typeof m !== 'object') continue;
    for (const [key, v] of Object.entries(m)) {
      if (name === 'cloudEverAcked' && v && v.done && !known.has(key)) continue; // it already fired: nothing to take back
      const jobId = v && typeof v.jobId === 'string' && v.jobId ? v.jobId : null;
      if (!known.has(key) || (!known.get(key) && jobId)) known.set(key, jobId);
    }
  }
  const owed = [];
  for (const [key, jobId] of known) {
    const [campaign, postId, lane, ...rest] = key.split(':');
    if (!campaign || !postId || !lane || rest.length || !CLOUD_LANES.includes(lane)) continue;
    const c = byId.get(campaign);
    if (!c || c.error) continue;
    const post = (c.posts || []).find((p) => p && p.id === postId) || null;
    const reason = cloudWithdrawReason(post, lane, { ownTexts, facebookText });
    if (!reason) continue;
    owed.push({ key, jobId: jobId || `${clientId}:${campaign}:${postId}:${lane}`, campaign, postId, lane, reason });
  }
  return owed;
}

// Withdraw every owed job for the bound client in one call. Never throws: a withdraw problem
// must never block the push it rides on. Returns { owed, withdrawn, skipped, error? }.
export async function withdrawCloudJobs({ campaigns, now = Date.now() } = {}) {
  const out = { owed: 0, withdrawn: [], skipped: [] };
  let s;
  try { s = loadState(); } catch (e) { return { ...out, error: e.message }; }
  const owed = cloudWithdrawsOwed(s, campaigns, boundClientId());
  out.owed = owed.length;
  // Persist the owed set (first-seen `since` survives), dropping what is no longer owed.
  const prev = (s.cloudWithdrawPending && typeof s.cloudWithdrawPending === 'object') ? s.cloudWithdrawPending : {};
  const next = {};
  const at = new Date(now).toISOString();
  for (const o of owed) next[o.key] = { ...(prev[o.key] || {}), jobId: o.jobId, reason: o.reason, since: (prev[o.key] && prev[o.key].since) || at };
  const persist = () => { try { saveState(); } catch { /* best-effort: the evidence maps still derive it */ } };
  if (JSON.stringify(prev) !== JSON.stringify(next)) {
    s.cloudWithdrawPending = next;
    if (!owed.length) delete s.cloudWithdrawPending;
    persist();
  }
  if (!owed.length) return out;
  // An older cloud without the route answered 404: ask again hourly, not every tick.
  const missingAt = Date.parse(s.cloudWithdrawRouteMissingAt || '');
  if (Number.isFinite(missingAt) && now - missingAt < WITHDRAW_ROUTE_RETRY_MS) return { ...out, error: 'route_missing' };

  const batch = owed.slice(0, WITHDRAW_MAX_BATCH);
  let res;
  try {
    res = await cloudFetch('POST', '/v1/sync/withdraw', { body: { jobIds: batch.map((o) => o.jobId) } });
  } catch (e) {
    const routeMissing = e && (e.status === 404 || e.status === 405);
    const message = routeMissing ? 'route_missing' : describeCloudError(e);
    if (routeMissing) s.cloudWithdrawRouteMissingAt = at;
    let changed = routeMissing;
    for (const o of batch) {
      if (s.cloudWithdrawPending && s.cloudWithdrawPending[o.key] && s.cloudWithdrawPending[o.key].lastError !== message) {
        s.cloudWithdrawPending[o.key].lastError = message;
        changed = true;
      }
    }
    if (changed) {
      persist();
      logLine('warn', `cloud: ${batch.length} withdraw(s) pending, retried on a later push (${message})`);
    }
    return { ...out, error: message };
  }
  const withdrawn = new Set(Array.isArray(res && res.withdrawn) ? res.withdrawn : []);
  const skippedBy = new Map((Array.isArray(res && res.skipped) ? res.skipped : []).filter((x) => x && x.jobId).map((x) => [x.jobId, x.reason]));
  // withdrawn | not_found: the cloud will not fire it. state_done: it already fired, so the
  // reconcile read-back owns the post now. Either way the round-trip is over: drop the pending
  // entry and every lane marker that says the cloud has the job. state_firing stays pending.
  const settled = [];
  for (const o of batch) {
    const reason = withdrawn.has(o.jobId) ? 'withdrawn' : skippedBy.get(o.jobId);
    if (reason === 'withdrawn') out.withdrawn.push({ campaign: o.campaign, postId: o.postId, lane: o.lane, reason: o.reason });
    else if (reason) out.skipped.push({ campaign: o.campaign, postId: o.postId, lane: o.lane, reason });
    if (reason === 'withdrawn' || reason === 'not_found' || reason === 'state_done') settled.push(o.key);
  }
  // state_done means the cloud already posted it. That stays on record (cloudEverAcked, `done`):
  // the edited post can be approved again and would otherwise go out a second time from here.
  // With the record, the backstop asks for the claim first and learns that it is consumed.
  const fired = new Set(batch.filter((o) => skippedBy.get(o.jobId) === 'state_done').map((o) => o.key));
  for (const key of settled) {
    for (const name of [...WITHDRAW_EVIDENCE_MAPS, 'cloudClaimWait', 'cloudPendingSince']) {
      if (s[name] && typeof s[name] === 'object') delete s[name][key];
    }
  }
  for (const o of batch) {
    if (!fired.has(o.key) || o.reason === 'deleted') continue;
    if (!s.cloudEverAcked || typeof s.cloudEverAcked !== 'object') s.cloudEverAcked = {};
    s.cloudEverAcked[o.key] = { jobId: o.jobId, at, done: true };
  }
  if (s.cloudWithdrawPending && !Object.keys(s.cloudWithdrawPending).length) delete s.cloudWithdrawPending;
  delete s.cloudWithdrawRouteMissingAt;
  persist();
  for (const w of out.withdrawn) {
    appendActivity({ campaign: w.campaign, postId: w.postId, platform: w.lane, action: 'cloud-withdraw', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'scheduler' });
  }
  return out;
}

// What an approval was given for, as far as a hand-over to the cloud goes: this decision, at this time.
const approvalMark = (p) => JSON.stringify([p.approvalAt || null, p.approvalBy || null, p.scheduledAt || null]);

// Enumerate the already-approved, due posts (the SHARED eligibleDuePosts filter,
// never forked), build one publish-job per owed lane (buildPublishJob is the second
// approval fence - a self-approved post is refused here too), upload the referenced
// plan + media, then POST the batch to /v1/sync/push. Returns a per-post summary.
// The cloud re-validates every envelope AND the approval proof server-side before it
// enqueues anything, so this push is one of three independent fences, never the only
// one.
export async function pushApprovedJobs() {
  const cfg = readCloudConfig();
  if (!cfg.enabled) throw new CloudError('disabled', 'cloud is not enabled (set cloud.enabled first)');
  if (!cfg.workspaceId) throw new CloudError('not_configured', 'connect a workspace first');
  if (restoredHeld()) throw new CloudError('restored_hold', restoredHoldError().message);
  const first = yieldsTo();
  if (first.length) throw new CloudError('needs_confirm', relativeError(first).message);
  // The config hold (owner decision 2026-10-14, mirrors lib/scheduler.mjs runDueExclusive):
  // never build a publish job (it carries review.required as the sign-off fence) from guessed
  // settings. Nothing is pushed; the next tick retries.
  const cfgErr = postingConfigError();
  if (cfgErr) throw new CloudError('config_unreadable', `publishing held: ${cfgErr}`);
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) throw new CloudError('manifest_error', manifestError);
  // Ask what the cloud publishes ("Also as story", Facebook text posts, own texts per platform)
  // before taking anything back or choosing what to push: both read the remembered answer. Only
  // while an open post depends on it: an idle push makes no cloud call at all (the Neon
  // economy, test/cloud-recheck.test.mjs).
  if (campaigns.some((c) => (c.posts || []).some(needsCloudAnswer))) await refreshCloudCapabilities();
  // Take back any job the cloud holds for a post that stopped being publishable here (edited,
  // unapproved, parked, deleted) BEFORE pushing, so the cloud never fires a stale copy. No-op
  // (no call) when nothing is owed; never throws.
  const withdraw = await withdrawCloudJobs({ campaigns });
  const withWithdraw = (r) => (withdraw.owed ? { ...r, withdraw } : r);
  const now = Date.now();
  // Bound-aware (mirrors scheduler.publishClientId): when pushApprovedJobs runs inside
  // a withClient() binding (the per-client toggle below), stamp THAT client's id, not
  // the registry-active one. Unbound, it is the registry-active client, exactly as before.
  const clientId = boundClientId();
  // Resolved ONCE per push, inside this brand's binding, and stamped onto every
  // envelope below.
  const expectedAccounts = expectedAccountsFor();

  const jobs = [];
  const proofs = [];
  const planByPath = new Map(); // relative planPath -> { path, sha256, bytes }
  // relative planPath -> the plan's `folder` (the anchor for { file } slide refs), read once.
  const planFolders = new Map();
  const planFolderOf = (planRel) => {
    if (!planFolders.has(planRel)) {
      let folder = '';
      try {
        const abs = path.isAbsolute(planRel) ? planRel : path.resolve(activeRoot(), planRel);
        folder = String(JSON.parse(fs.readFileSync(abs, 'utf8')).folder || '');
      } catch { folder = ''; }
      planFolders.set(planRel, folder);
    }
    return planFolders.get(planRel);
  };
  const mediaByPath = new Map(); // mediaPath -> { mediaPath, sha256, bytes }
  const seen = new Map(); // post -> what this push was built from (approvalMark)
  const pushed = [];
  const skipped = [];
  const owedKeys = []; // every owed cloud lane this push considered, sent or skipped

  for (const { campaign: c, post } of eligibleDuePosts(campaigns, {})) {
    // Spec 05: a carousel is LOCAL-fired only (its slide bytes have no cloud upload
    // seam yet - cloudFiresPost), so never enqueue it as a cloud no-op the worker can't
    // resolve. The local scheduler assembles + fires it exactly as today.
    if (!cloudFiresPost(post)) continue;
    // CLOUD_LANES only (same scope as the overdue backstop below): every other lane
    // is LOCAL-ONLY - the local scheduler fires it on schedule regardless of cloud
    // state, so pushing it would double-post the moment the cloud enables the lane.
    // A post owing no cloud lane skips entirely: no job, no proof, no plan/media upload.
    // A meta lane that owes only an "Also as story" story is local work (its cloud job is
    // already settled: the reel's ids came back through reconcile), never a new push.
    const lanes = lanesOwed(post).filter((l) => CLOUD_LANES.includes(l) && !(l === 'meta' && metaOwesOnlyStory(post)) && !awaitsAnswer(post, l));
    if (!lanes.length) continue;
    // An approved post long past its slot is never handed over: the cloud would send it the
    // moment it gets the job. The scheduler's walk asks about it on the same tick.
    if (lateSendBlocked(post, getPosting(), { now })) { skipped.push({ campaign: c.id, postId: post.id, reason: 'late_choice' }); continue; }
    for (const lane of lanes) owedKeys.push(`${c.id}:${post.id}:${lane}`);

    // Build the lane envelopes FIRST (the second approval fence) so a post that
    // builds nothing never triggers an upload.
    // Pre-flight verdict per lane: a content-blocked lane throws not_ready in
    // buildPublishJob below and is SKIPPED (never pushed) - the local push is the
    // fence that keeps a blocked job off the cloud entirely. The verdict is also
    // stamped into the envelope for the cloud's ingest-time refusal (defense in
    // depth). Dynamic import breaks the writes<->cloud-client static cycle.
    const w = await import('./writes.mjs');
    const preflightCtx = w.preflightContext(post);
    const laneVerdict = (lane) => {
      const blockers = [];
      for (const platform of lanePlatforms(lane, post)) {
        const { problems, needsSetup } = w.lanePreflight(post, platform, preflightCtx);
        if (problems.length && needsSetup !== true) blockers.push({ platform, problems });
      }
      return { ok: blockers.length === 0, blockers };
    };
    const postJobs = [];
    for (const lane of lanes) {
      try {
        postJobs.push(buildPublishJob(post, lane, {
          clientId,
          campaign: c.id,
          planPath: c.path,
          command: ENGINES[lane] ? ENGINES[lane].command : null,
          timeoutMs: ENGINES[lane] ? ENGINES[lane].timeoutMs : null,
          lanePlatforms: lanePlatforms(lane, post),
          preflight: laneVerdict(lane),
          // The accounts THIS brand's .env names, so the cloud worker can refuse a
          // credential that resolves somewhere else. Read here, inside the brand's
          // binding, from the same map that decides what gets vaulted, so the two can
          // never disagree. Only the CLOUD push carries this: the local dispatcher
          // reads its credentials from the very .env this is read from, so comparing
          // there would be a value against itself.
          expectedAccounts,
          // Issue #7: the brand's publishing policy for this lane's platforms (the cloud
          // fires a Facebook half only when this says facebook:true).
          platformsEnabled: Object.fromEntries(lanePlatforms(lane, post).map((p) => [p, platformEnabled(p, getPosting())])),
          // The brand's X subscription tier as its last health probe saw it (the cloud
          // has no state.health of its own): the cloud engine derives the post limit from
          // it, 280 or 25,000, exactly as the local publisher does. X lane only.
          xSubscriptionType: lane === 'x' ? xSubscriptionType() : null,
          // A LinkedIn member post (liAuthor:'member') publishes as the person this brand's
          // own auth captured; the cloud has no .env of its own to read it from.
          liPersonUrn: lane === 'linkedin' && post.liAuthor === 'member' ? readEnv('LINKEDIN_PERSON_URN') : null,
          now,
        }));
      } catch (e) {
        skipped.push({ campaign: c.id, postId: post.id, lane, reason: e.code || 'refused' });
      }
    }
    if (!postJobs.length) continue;

    // Content-address + upload the plan (caption-bearing) and media the built jobs
    // reference. A failed upload skips the whole post rather than push a job whose
    // content the runtime cannot resolve.
    try {
      const planRel = c.path;
      if (!planByPath.has(planRel)) {
        const planAbs = path.isAbsolute(planRel) ? planRel : path.resolve(activeRoot(), planRel);
        const { sha256, bytes } = await ensureUploaded(planAbs, 'plan');
        planByPath.set(planRel, { path: planRel, sha256, bytes });
      }
      const mediaPath = post.media && post.media.exists ? post.media.path : null;
      if (mediaPath && !mediaByPath.has(mediaPath)) {
        const mediaAbs = path.isAbsolute(mediaPath) ? mediaPath : path.resolve(activeRoot(), mediaPath);
        const { sha256, bytes } = await ensureUploaded(mediaAbs, 'media');
        mediaByPath.set(mediaPath, { mediaPath, sha256, bytes });
      }
      // A CAROUSEL has no single post.media - upload EVERY slide's bytes, keyed by the same
      // RELATIVE plan path the envelope's mediaItems carry and the cloud resolves against
      // (sync.ts mediaByPath.get(path)). carouselItems is the ONE ordered source shared with
      // buildPublishJob, so the manifest keys and the envelope's slide paths can never disagree.
      for (const it of carouselItems(post)) {
        const rel = it.path || it.file;
        if (!rel || mediaByPath.has(rel)) continue;
        // Resolve the bytes exactly like lib/plans.mjs resolveMediaPath: a `path` anchors at
        // the brand root, a bare `file` at the plan's `folder` (a hand-written plan names its
        // slides that way; reading it from the brand root failed the upload, issue #7). The
        // manifest key stays the plan ref the cloud resolves (`rel`).
        let slideAbs;
        if (it.path) slideAbs = path.isAbsolute(it.path) ? it.path : path.resolve(activeRoot(), it.path);
        else {
          const joined = path.join(planFolderOf(c.path), it.file);
          slideAbs = path.isAbsolute(joined) ? joined : path.resolve(activeRoot(), joined);
        }
        const { sha256, bytes } = await ensureUploaded(slideAbs, 'media');
        mediaByPath.set(rel, { mediaPath: rel, sha256, bytes });
      }
    } catch (e) {
      skipped.push({ campaign: c.id, postId: post.id, reason: e.message });
      continue;
    }

    seen.set(`${c.id}:${post.id}`, approvalMark(post));
    for (const job of postJobs) {
      jobs.push(job);
      pushed.push({ campaign: c.id, postId: post.id, lane: job.lane });
    }
    // One proof per post (the cloud indexes proofs by postId).
    proofs.push({
      postId: post.id,
      approvedBy: post.approvalBy || null,
      createdBy: post.createdBy || null,
      approvedAt: post.approvalAt || null,
    });
  }

  // The uploads above can take minutes, and the cloud sends a due job the moment it has it. So the
  // plan is read again directly before the hand-over: a post that got a No, an edit, a new time or a
  // new approval meanwhile stays here, and the next tick decides on what stands then.
  if (jobs.length) {
    const find = campaignIndex();
    const same = (campaign, postId) => {
      try {
        const p = (find(campaign)?.posts || []).find((x) => x.id === postId);
        return approvalStands(p) && approvalMark(p) === seen.get(`${campaign}:${postId}`);
      } catch { return false; }
    };
    const keep = pushed.map((x) => same(x.campaign, x.postId));
    pushed.forEach((x, i) => { if (!keep[i]) skipped.push({ ...x, reason: 'changed_meanwhile' }); });
    // jobs and pushed grow side by side; the proofs go by post
    jobs.splice(0, jobs.length, ...jobs.filter((_, i) => keep[i]));
    pushed.splice(0, pushed.length, ...pushed.filter((_, i) => keep[i]));
    const left = new Set(jobs.map((j) => j.identity.postId));
    proofs.splice(0, proofs.length, ...proofs.filter((p) => left.has(p.postId)));
  }

  // Stamped BEFORE the POST so a job that is skipped (never sent) or whose send throws
  // still starts its wait clock; the status roll-up escalates it (push_stuck).
  notePendingPushes(owedKeys);
  if (!jobs.length) return withWithdraw({ ok: true, pushed, skipped, accepted: [], refused: [] });

  const result = await cloudFetch('POST', '/v1/sync/push', {
    body: {
      jobs,
      proofs,
      mediaManifest: [...mediaByPath.values()],
      planManifest: [...planByPath.values()],
    },
  });
  const accepted = (result && result.accepted) || [];
  // Persist the ACK per job (state.cloudAccepted, keyed campaign:postId:lane like
  // cloudFailures) so "this job reached the cloud" survives the tick. FIRST-ack-wins:
  // the tick re-pushes idempotently every 60s, so overwriting would reset the clock -
  // the scheduler's backstop grace anchors on when the cloud FIRST had the job. An ack
  // proves acceptance only, NEVER that the job will fire (the workspace-collision
  // incident acked every push and fired nothing) - the overdue leg stays the enforcer.
  if (accepted.length) {
    try {
      const acceptedIds = new Set(accepted.map((a) => a && a.jobId).filter(Boolean));
      const s = loadState();
      if (!s.cloudAccepted || typeof s.cloudAccepted !== 'object') s.cloudAccepted = {};
      if (!s.cloudEverAcked || typeof s.cloudEverAcked !== 'object') s.cloudEverAcked = {};
      const at = new Date().toISOString();
      let changed = false;
      for (const job of jobs) {
        if (!acceptedIds.has(job.jobId)) continue;
        const key = `${job.identity.campaign}:${job.identity.postId}:${job.lane}`;
        // The durable "the cloud has (had) this job" evidence the backstop's fail-closed
        // claim gate reads (lib/scheduler.mjs cloudHasJob). Unlike cloudAccepted it
        // survives a reschedule and a prune: only reconcile clears it (see below).
        if (!s.cloudEverAcked[key] || s.cloudEverAcked[key].done) { s.cloudEverAcked[key] = { jobId: job.jobId, at }; changed = true; }
        if (s.cloudAccepted[key]) continue; // first-ack-wins
        s.cloudAccepted[key] = { jobId: job.jobId, at };
        changed = true;
      }
      if (changed) saveState();
    } catch { /* ack bookkeeping is best-effort; the push result is unchanged */ }
  }
  return withWithdraw({
    ok: true,
    pushed,
    skipped,
    accepted,
    refused: (result && result.refused) || [],
  });
}

// ---- per-client always-on (the install-global account's brands) ------------
//
// The connection is install-global (ONE workspace); each local client is a BRAND
// inside it with its own always-on flag. Toggling a brand sets the LOCAL flag (the
// scheduler's per-client safeguard reads it) AND tells the cloud so the worker fires
// (or stops firing) that brand; turning a brand ON also seals THAT brand's tokens
// into the vault and pushes its approved jobs so the cloud can actually fire them.
// The job push is best-effort (the operator can re-push), but the SEAL is fail-closed:
// a brand the cloud cannot resolve credentials for holds jobs it can never fire, the
// lanes refuse at fire time, and the local 20-minute overdue backstop lands the post
// late with no explanation - so a failed seal aborts the toggle instead.

// Before a project's posts go to the cloud: not one that waits for its start, and not beside another
// project with the same posts.
export function assertMayPublish(clientId) {
  if (restoredHeld(clientRoot(clientId))) throw new CloudError('restored_hold', restoredHoldError().message);
  const others = publishingRelatives(clientId);
  if (others.length) throw new CloudError('needs_confirm', relativeError(others).message);
}

export async function setClientAlwaysOn(clientId, on) {
  if (typeof clientId !== 'string' || !clientId) throw new CloudError('invalid_input', 'clientId is required');
  const want = Boolean(on);
  if (want) assertMayPublish(clientId);
  const connected = getConnection().connected;
  // A connected workspace needs the api key for the toggle to actually reach the cloud.
  // Check it BEFORE writing the local flag: a keyless toggle must fail cleanly instead of
  // recording a local always-on the cloud never heard about (the keyless half-state
  // cloudEnabledForActive() now also guards against). cloudFetch below would throw the same
  // no_api_key, but only AFTER setBrandAlwaysOn had already mutated the local flag - leaving
  // local + cloud out of sync. Done here (not by reordering setBrandAlwaysOn after the PUT)
  // so turning a brand ON still stops local firing BEFORE the cloud PUT starts the cloud
  // worker - reordering would open a window where both fire the same post (a double-post).
  if (connected && !cloudApiKey()) {
    throw new CloudError('no_api_key', `set ${API_KEY_ENV} in .env before toggling always-on`);
  }
  // AUTO-SEAL ON TURN-ON: seal THIS brand's tokens into the vault BEFORE anything else.
  // The vault is per-brand (migration 0035), and until 2026-08 sealing happened only at
  // connect (for the bound brand) or via the manual all-brands re-sync - so toggling a
  // SECOND brand always-on pushed jobs the cloud could never fire: its lanes refused at
  // fire time and the 20-minute overdue backstop landed the posts late, unexplained.
  // Ordered before the local flag AND the brand PUT, and fail-closed (mirroring the
  // keyless guard above and the archive flow's cloud-off abort): a failed seal must not
  // arm the cloud worker or record a local always-on the cloud cannot honor. Sealing
  // itself never starts firing (only the brand PUT does), so there is no double-post
  // window in doing it first. A brand with nothing to seal is fine - only an attempted
  // seal that FAILED (transport/ingest, not env shape) aborts. Turning OFF never seals.
  let tokens = null;
  if (connected && want) {
    tokens = await handLocalTokens(clientId);
    const failed = tokens.skipped.filter((s) => s.reason !== 'no_token_in_env' && s.reason !== 'no_account_id_in_env');
    if (failed.length) {
      const lanes = failed.map((s) => s.platform).join(', ');
      throw new CloudError('seal_failed', `could not seal this brand's tokens for: ${lanes} - the brand stays off; check the cloud connection and try again, or run a re-sync`);
    }
  }
  setBrandAlwaysOn(clientId, want);
  let push = null;
  if (connected) {
    // The api key scopes this to the workspace; the path names the local brand.
    await cloudFetch('PUT', `/v1/brands/${encodeURIComponent(clientId)}`, { body: { always_on: want } });
    // The cloud confirmed this exact flag, so the tick's re-assert has nothing to heal
    // until the interval lapses (see syncBrandFlags). Without this stamp the very next
    // tick would re-PUT the flag the owner just set.
    stampBrandFlagSync(clientId, want);
    if (want) {
      try {
        push = await withClient(clientRoot(clientId), () => pushApprovedJobs());
      } catch {
        push = null; // a push failure must not undo the toggle
      }
    }
  }
  return { ok: true, clientId, alwaysOn: want, tokens, push };
}

// Reconcile every locally-known brand's always-on FLAG to the cloud so the workspace's
// billing + worker fence match local intent. The flag inverse of pushAlwaysOnBrands
// (which pushes JOBS): iterate the SAME listBrands() set and PUT each brand's CURRENT
// flag - true AND false. Sending false too heals drift: setClientAlwaysOn does not catch
// its own PUT, so a once-failed pause could otherwise leave a paused brand still billing.
// Runs UNBOUND, so it uses the active client's api key = the one install-global workspace;
// a never-toggled client has no listBrands() entry, so no junk cloud row is created.
// Best-effort PER brand: a transport failure is recorded in `skipped`, never throws, never
// blocks the others (the local flag is already the source of truth).
// How long a CONFIRMED flag is trusted before it is re-asserted. The tick calls this every
// minute, but a flag the cloud has already acknowledged cannot drift on its own - only a
// failed PUT can, and that failure is visible immediately (the record is written on success
// only). Re-asserting per tick cost ~2,880 PUTs a day per install, each one a cloud write,
// an audit row and a live Stripe subscriptions.list; six hours keeps the self-heal while
// making the steady state free. Explicit ceremonies (connect, re-sync, a drift the
// subscription view proves) pass force:true and never wait.
const FLAG_SYNC_MIN_INTERVAL_MS = 6 * 3600_000;

// Record a PUT the cloud accepted, so the next tick can skip an unchanged re-assert.
// Best-effort: a state write failure only costs one redundant PUT.
function stampBrandFlagSync(clientId, alwaysOn, at = new Date().toISOString()) {
  try {
    const s = loadState();
    if (!s.cloudFlagSync || typeof s.cloudFlagSync !== 'object') s.cloudFlagSync = {};
    s.cloudFlagSync[clientId] = { alwaysOn: Boolean(alwaysOn), at };
    saveState();
  } catch { /* the stamp is an optimization, never a correctness gate */ }
}

// Record a PUT that did NOT land: failedSince = the first failure since the last confirmed
// PUT (a later failure keeps it; stampBrandFlagSync's whole-record write clears it). The
// status roll-up reads it to tell a flag drift that is healing from one that is not
// (flag_divergence yellow -> amber). The record's alwaysOn/at stay, so brandFlagFresh is
// unchanged. Best-effort, like the success stamp.
function noteBrandFlagFailure(clientId, at = new Date().toISOString()) {
  try {
    const s = loadState();
    if (!s.cloudFlagSync || typeof s.cloudFlagSync !== 'object') s.cloudFlagSync = {};
    const rec = (s.cloudFlagSync[clientId] && typeof s.cloudFlagSync[clientId] === 'object') ? s.cloudFlagSync[clientId] : {};
    if (rec.failedSince) return;
    s.cloudFlagSync[clientId] = { ...rec, failedSince: at };
    saveState();
  } catch { /* the failure stamp only feeds the status colour */ }
}

// Whether the cloud already confirmed this exact flag recently enough to skip the PUT.
function brandFlagFresh(clientId, want, now = Date.now()) {
  try {
    const rec = (loadState().cloudFlagSync || {})[clientId];
    if (!rec || Boolean(rec.alwaysOn) !== Boolean(want)) return false;
    const at = Date.parse(rec.at || '');
    return Number.isFinite(at) && (now - at) < FLAG_SYNC_MIN_INTERVAL_MS;
  } catch { return false; }
}

export async function syncBrandFlags({ force = false, now = Date.now() } = {}) {
  if (!getConnection().connected) return { ok: true, synced: [], skipped: [], unchanged: [] };
  const synced = [];
  const skipped = [];
  const unchanged = [];
  for (const { clientId, alwaysOn } of listBrands()) {
    const want = Boolean(alwaysOn);
    if (!force && brandFlagFresh(clientId, want, now)) { unchanged.push({ clientId, alwaysOn: want }); continue; }
    try {
      await cloudFetch('PUT', `/v1/brands/${encodeURIComponent(clientId)}`, { body: { always_on: want } });
      stampBrandFlagSync(clientId, want);
      synced.push({ clientId, alwaysOn: want });
    } catch (e) {
      noteBrandFlagFailure(clientId);
      skipped.push({ clientId, reason: (e && e.code) || 'sync_failed' });
    }
  }
  return { ok: true, synced, skipped, unchanged };
}

// The "cloud clients" view: every local client with its per-brand always-on, plus the
// install-global connection summary. (postsUsed is layered in by the subscription
// surface; this returns always-on + identity only.)
export function cloudClients() {
  const { clients, activeClientId: active } = listClients();
  return {
    ok: true,
    connection: getConnection(),
    clients: clients.map((c) => ({
      clientId: c.id,
      name: c.displayName || c.id,
      active: c.id === active,
      alwaysOn: brandAlwaysOn(c.id),
    })),
  };
}

// ---- subscription + checkout (the metered-by-posts surface) ----------------

// GET /v1/subscription -> the client-readable view { alwaysOn, status, allowance,
// postsUsed, postsIncluded, billingMode, currentPeriodEnd, action, checkoutEligible }.
// Read-only; the api key scopes it to the workspace. No secrets, no Stripe ids.
export async function getSubscription() {
  return cloudFetch('GET', '/v1/subscription');
}

// Heal a half-written connection: the api key is present (so the workspace still
// authenticates) but cloud.json lost its workspaceId, which makes every connected-check
// read false and silently demotes the install to local firing. The subscription view
// echoes the workspaceId the key resolves to, so one authenticated read re-links the
// install WITHOUT the full connect handshake (which would mint a NEW key and reset every
// brand flag OFF). Brand always-on flags are untouched. No-ops when already connected
// or keyless. Callers: daemon startup (best-effort) + the Cloud page's reconnect action.
export async function healConnection() {
  const conn = getConnection();
  if (conn.workspaceId) return { healed: false, reason: 'already_connected' };
  if (!cloudApiKey()) return { healed: false, reason: 'no_api_key' };
  const baseUrl = conn.baseUrl || CONNECT_CLOUD_BASE;
  const view = await cloudFetch('GET', '/v1/subscription', { baseUrl });
  const workspaceId = view && typeof view.workspaceId === 'string' ? view.workspaceId.trim() : '';
  if (!workspaceId) return { healed: false, reason: 'cloud_did_not_echo_workspace' };
  await connectWorkspace({ baseUrl, workspaceId });
  return { healed: true, workspaceId };
}

// POST /v1/billing/checkout { plan, interval } -> a Stripe Checkout url to subscribe to a
// tier (4242 in test). `plan` is the tier (starter|studio|agency) and `interval` is the
// billing cadence (month|year); they ride in the body next to the success/cancel urls that
// return the operator to the local dashboard. The api key scopes it to the workspace; the
// caller (the operator-only route) opens the browser with the url.
export async function startCheckout({ plan, interval } = {}) {
  const port = Number(process.env.PENDPOST_PORT || 8090);
  const back = `http://127.0.0.1:${port}/?cloud=checkout`;
  return cloudFetch('POST', '/v1/billing/checkout', { body: { plan, interval, successUrl: back, cancelUrl: back } });
}

// POST /v1/billing/spend-cap { cents } -> { spendCapCents }. Set (or clear, with null) the
// customer's overage spend cap in cents. The cap governs overage only; once the running
// overage reaches it, extra posts pause until it is raised or the period resets. The api
// key scopes it to the workspace; read-only inputs, no secrets.
export async function setSpendCap(cents) {
  return cloudFetch('POST', '/v1/billing/spend-cap', { body: { cents } });
}

// POST /v1/claim/redeem { code } -> { plan, interval, status, alreadyRedeemed }. Attaches a
// subscription bought on pendpost.com (a Stripe Payment Link) to this workspace, using the
// claim code the website showed after checkout. The api key scopes it to the workspace; the
// cloud refuses a code used elsewhere, a second paid plan, and a test/live mismatch.
export async function redeemClaim(code) {
  return cloudFetch('POST', '/v1/claim/redeem', { body: { code: String(code || '').trim() } });
}

// POST /v1/billing/portal -> a Stripe billing-portal url (manage plan, payment method,
// invoices, cancel). The returnUrl brings the operator back to the local dashboard; the
// api key scopes it to the workspace; the caller (operator-only route) opens the browser.
export async function startBillingPortal() {
  const port = Number(process.env.PENDPOST_PORT || 8090);
  const back = `http://127.0.0.1:${port}/?cloud=portal`;
  return cloudFetch('POST', '/v1/billing/portal', { body: { returnUrl: back } });
}

// The brand whose data this call is acting on: the withClient() binding when there is
// one (the per-brand loops), else the registry-active client. Mirrors
// scheduler.publishClientId. Extracted because THREE call sites had the same
// expression inline and the reseal needed a fourth: a reseal that guesses the wrong
// brand is the 25.07.2026 incident, so it gets one definition.
function boundClientId() {
  return boundRoot() ? path.basename(boundRoot()) : activeClientId();
}

// Hand one platform token to the workspace's encrypted cloud vault over TLS. The
// token is sent in the request body and is NEVER logged here; the cloud seals it and
// returns presence only.
// LinkedIn ONLY additionally carries its refresh token (+ expiry + the public OAuth client
// id) so the cloud engine can renew the lane itself. Every PUT replaces the whole vault
// row, so a reseal that omits them removes them from the cloud. Any other lane drops these
// fields here, by construction: X refresh tokens rotate single-use, and a cloud refresh
// would burn the copy the local engine still holds.
const REFRESH_SEALED_PLATFORMS = new Set(['linkedin']);

export async function handToken({ clientId, platform, platformAccountId, token, expiresAt = null, refreshToken = '', refreshExpiresAt = null, oauthClientId = '' } = {}) {
  // The BRAND is required: the vault is workspace-scoped, so a credential sealed
  // without one lands in a row no brand can resolve, and before migration 0035 it
  // silently stole the lane from whichever brand sealed earlier.
  if (typeof clientId !== 'string' || !clientId) throw new CloudError('invalid_input', 'clientId is required');
  if (typeof platform !== 'string' || !platform) throw new CloudError('invalid_input', 'platform is required');
  if (typeof platformAccountId !== 'string' || !platformAccountId) throw new CloudError('invalid_input', 'platformAccountId is required');
  if (typeof token !== 'string' || !token) throw new CloudError('invalid_input', 'token is required');
  const body = { clientId, platformAccountId, token, expiresAt };
  if (REFRESH_SEALED_PLATFORMS.has(platform) && typeof refreshToken === 'string' && refreshToken) {
    body.refreshToken = refreshToken;
    body.refreshExpiresAt = refreshExpiresAt || null;
    if (typeof oauthClientId === 'string' && oauthClientId) body.oauthClientId = oauthClientId;
  }
  return cloudFetch('PUT', `/v1/vault/${encodeURIComponent(platform)}`, { body });
}

// Pull the self-host eject bundle (plan files + a per-platform re-auth checklist).
// Tokens are NEVER exported in plaintext; the operator re-mints each platform
// locally after ejecting.
export async function ejectBundle() {
  const cfg = readCloudConfig();
  if (!cfg.workspaceId) throw new CloudError('not_configured', 'connect a workspace first');
  return cloudFetch('GET', `/v1/eject/${encodeURIComponent(cfg.workspaceId)}`);
}

// Disconnect from the cloud and return to self-host - the real "Zurück zum Self-Host".
// It fetches the eject bundle FIRST (it needs the api key + workspaceId for the re-auth
// checklist), THEN clears the local connection (cloud.json) and removes the api key from
// .env, so the dashboard returns to the disconnected view and the local scheduler resumes
// firing every lane. The bundle's reauthChecklist tells the operator which platforms to
// re-mint locally; tokens are NEVER exported. A bundle-fetch failure (e.g. the workspace is
// already gone) must NOT block the local disconnect - clearing local state is the operator's
// escape hatch, so it proceeds without a bundle.
export async function disconnectWorkspace() {
  let bundle = null;
  try {
    bundle = await ejectBundle();
  } catch {
    bundle = null;
  }
  clearConnection();
  // Drop the install-global key, AND sweep the active client's .env in case a legacy
  // per-client copy lingers from a pre-centralization connect (un-migrated installs
  // share one .env, so the second call is a no-op there).
  removeEnvVars([API_KEY_ENV], globalEnvPath());
  removeEnvVars([API_KEY_ENV]);
  return { ok: true, ...(bundle || {}) };
}

// Lightweight LOCAL sign-out: clear the cloud connection (cloud.json) and remove the
// install-global api key from .env - the same local-state reset disconnectWorkspace does,
// but WITHOUT the heavy eject ceremony (no eject-bundle fetch, no per-platform re-auth
// checklist). It is the reversible "switch account / sign out" counterpart to the
// destructive Eject: it leaves the operator's PLATFORM auth (the .env platform tokens)
// untouched, so signing back in (the loopback handshake) restores everything. The cloud
// workspace itself is NOT torn down - the operator can reconnect, or eject for real later.
// Sweeps both the global .env and the active client's .env so a legacy per-client key
// copy cannot keep a stale workspace resolvable after sign-out (the stale-pairing fix:
// after this, NO key lingers anywhere, so a reconnect resolves a single fresh key).
export async function signOutWorkspace() {
  clearConnection();
  removeEnvVars([API_KEY_ENV], globalEnvPath());
  removeEnvVars([API_KEY_ENV]);
  return { ok: true };
}

// Consolidate to ONE install-global cloud api key: if a legacy per-client .env still
// carries a PENDPOST_CLOUD_API_KEY (from a pre-centralization connect), promote it to the
// install-global .env and strip the per-client copy, so EVERY brand resolves the SAME key
// = the SAME workspace. Idempotent: a no-op once the key already lives only in the global
// .env (the common case). The key VALUE is read only to move it; it is never returned or
// logged (presence + tail only). Returns whether a consolidation happened.
export function consolidateCloudKey() {
  const globalEnv = globalEnvPath();
  const perClient = readEnv(API_KEY_ENV); // resolves the ACTIVE client's .env (then global)
  const globalKey = readEnv(API_KEY_ENV, globalEnv);
  // If the active-client read finds a key but the GLOBAL .env does not have it, a stray
  // per-client copy exists - promote it global and drop the local copy.
  if (perClient && !globalKey) {
    writeEnvVars({ [API_KEY_ENV]: perClient }, globalEnv);
    removeEnvVars([API_KEY_ENV]); // strip the per-client copy now that it is global
    return { ok: true, consolidated: true };
  }
  // If BOTH exist, the global one is authoritative (cloudApiKey reads it first); strip the
  // stray per-client copy so it can never shadow a future rotation.
  if (globalKey && perClient && perClient !== globalKey) {
    removeEnvVars([API_KEY_ENV]);
    return { ok: true, consolidated: true };
  }
  return { ok: true, consolidated: false };
}

// Convert a stored epoch (seconds OR milliseconds) to ISO, or null. The core stores
// some expiries as epoch strings (LINKEDIN_TOKEN_EXPIRES_AT, X_TOKEN_EXPIRES_AT).
function isoFromEpoch(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n; // tolerate seconds or milliseconds
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Lift the webhook ID (the numeric snowflake right after /webhooks/) out of a Discord
// incoming-webhook URL - the account key the cloud vault stores Discord under. Returns
// '' for a malformed/absent URL, so the entry is skipped like any other missing account.
function discordWebhookId(url) {
  try {
    const parts = new URL(String(url)).pathname.split('/').filter(Boolean); // [...,'webhooks','<id>','<token>']
    const i = parts.indexOf('webhooks');
    return i >= 0 && parts[i + 1] ? parts[i + 1] : '';
  } catch { return ''; }
}

// A host the cloud (Fly) can actually reach: reject loopback / private-range IPs /
// link-local / .internal / .flycast / .local, which the cloud vault-ingest treats as
// SSRF targets and rejects (400). Mirrors that server-side filter so a dev's private
// relay never poisons the whole PUT.
function isPublicHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return false;
  if (h.endsWith('.internal') || h.endsWith('.flycast') || h.endsWith('.local')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) { // IPv4 literal
    const [a, b] = h.split('.').map(Number);
    if (a === 0 || a === 127 || a === 10) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false; // link-local
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT (RFC 6598)
    return true;
  }
  if (h.includes(':')) { // IPv6 literal
    if (h === '::1' || h === '::') return false;
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return false; // ULA / link-local
    return true;
  }
  return true; // a public DNS name
}

// Filter a comma-separated NOSTR_RELAYS list down to the PUBLIC wss:// relays the cloud
// can dial. The cloud rejects (400) ws:// and private/SSRF hosts, so sending them would
// fail the entire vault PUT; we seal only the reachable subset (original spelling kept).
function publicWssRelays(raw) {
  const out = [];
  for (const s of String(raw || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    let u;
    try { u = new URL(s); } catch { continue; }
    if (u.protocol !== 'wss:') continue;
    if (!isPublicHost(u.hostname)) continue;
    out.push(s);
  }
  return out;
}

// Per-platform: which local .env values make up the token + the account id the cloud
// vault is keyed on. The operator-side inverse of the cloud worker's tokenEnvFor
// mapping: it reads from the SAME .env the local engines read. The token VALUE is
// read here ONLY to seal it into the vault over TLS - never logged, never returned.
// Most lanes are a single token; a few carry a compound shape the cloud worker unpacks:
//   - x        : OAuth1's four keys, bundled as JSON under one vault entry.
//   - discord  : the token IS the full webhook URL (the worker POSTs to it directly and
//                REJECTS any token that isn't an /api/webhooks/ URL); the account id is
//                the webhook id lifted out of that URL.
//   - nostr    : a JSON bundle { privateKey, relays } - the nsec/hex signing key plus the
//                public wss:// relays the cloud will fan out to; the account id is the npub.
// WHICH .env value is a platform's ACCOUNT. Split out of PLATFORM_TOKEN_SOURCES so the
// account a post is EXPECTED to land on (expectedAccountsFor, sealed into the publish-job
// envelope) and the account the credential is VAULTED under are the same expression, by
// construction. Two separate definitions could drift, and a drift between "where the owner
// approved this to go" and "where the credential points" is exactly the 25.07.2026 incident.
// Reads only non-secret identifiers; the token values live in PLATFORM_TOKEN_SOURCES below.
const PLATFORM_ACCOUNT_IDS = Object.freeze({
  facebook: (e) => e('META_PAGE_ID'),
  instagram: (e) => e('META_IG_USER_ID'),
  linkedin: (e) => e('LINKEDIN_ORG_URN'),
  youtube: (e) => e('YT_CHANNEL_ID'),
  x: (e) => e('X_HANDLE'),
  telegram: (e) => e('TELEGRAM_CHANNEL_ID'),
  discord: (e) => discordWebhookId(e('DISCORD_WEBHOOK_URL')),
  nostr: (e) => e('NOSTR_NPUB'),
  bluesky: (e) => e('BLUESKY_HANDLE') || e('BSKY_HANDLE'),
});

const PLATFORM_TOKEN_SOURCES = Object.freeze({
  facebook: (e) => ({ token: e('META_PAGE_TOKEN'), accountId: PLATFORM_ACCOUNT_IDS.facebook(e) }),
  instagram: (e) => ({ token: e('META_PAGE_TOKEN'), accountId: PLATFORM_ACCOUNT_IDS.instagram(e) }),
  linkedin: (e) => ({
    token: e('LINKEDIN_ACCESS_TOKEN'),
    accountId: PLATFORM_ACCOUNT_IDS.linkedin(e),
    expiresAt: isoFromEpoch(e('LINKEDIN_TOKEN_EXPIRES_AT')),
    // The refresh contract (LinkedIn only - see REFRESH_SEALED_PLATFORMS).
    refreshToken: e('LINKEDIN_REFRESH_TOKEN'),
    refreshExpiresAt: isoFromEpoch(e('LINKEDIN_REFRESH_TOKEN_EXPIRES_AT')),
    oauthClientId: e('LINKEDIN_CLIENT_ID'),
  }),
  youtube: (e) => ({ token: e('YT_REFRESH_TOKEN'), accountId: PLATFORM_ACCOUNT_IDS.youtube(e) }),
  x: (e) => {
    const oauth1 = e('X_API_KEY') && e('X_API_SECRET') && e('X_ACCESS_TOKEN') && e('X_ACCESS_TOKEN_SECRET');
    if (oauth1) {
      return {
        token: JSON.stringify({ apiKey: e('X_API_KEY'), apiSecret: e('X_API_SECRET'), accessToken: e('X_ACCESS_TOKEN'), accessTokenSecret: e('X_ACCESS_TOKEN_SECRET') }),
        accountId: PLATFORM_ACCOUNT_IDS.x(e),
      };
    }
    return { token: e('X_ACCESS_TOKEN'), accountId: PLATFORM_ACCOUNT_IDS.x(e), expiresAt: isoFromEpoch(e('X_TOKEN_EXPIRES_AT')) };
  },
  telegram: (e) => ({ token: e('TELEGRAM_BOT_TOKEN'), accountId: PLATFORM_ACCOUNT_IDS.telegram(e) }),
  discord: (e) => {
    const url = e('DISCORD_WEBHOOK_URL');
    return { token: url, accountId: PLATFORM_ACCOUNT_IDS.discord(e) };
  },
  nostr: (e) => {
    const relays = publicWssRelays(e('NOSTR_RELAYS'));
    const privateKey = e('NOSTR_PRIVATE_KEY');
    // No reachable relay -> no useful bundle: leave token '' so it is skipped (the cloud
    // could not fire a relay-less account anyway), never a 400-guaranteed PUT.
    return {
      token: (privateKey && relays.length) ? JSON.stringify({ privateKey, relays }) : '',
      accountId: PLATFORM_ACCOUNT_IDS.nostr(e),
    };
  },
  bluesky: (e) => ({ token: e('BLUESKY_APP_PASSWORD') || e('BSKY_APP_PASSWORD'), accountId: PLATFORM_ACCOUNT_IDS.bluesky(e) }),
});

// The account each platform is EXPECTED to publish to for the CURRENTLY BOUND client,
// read from that client's own .env. Sealed into the publish-job envelope
// (payloadRef.expectedAccounts) so the executor can refuse when the credential it
// resolved names a different account. Non-secret identifiers only - safe to persist in
// an envelope and to log. A platform with no identifier set yields null, which the
// executor treats as "no expectation" rather than "expect nothing".
export function expectedAccountsFor() {
  const e = (name) => readEnv(name) || '';
  const out = {};
  for (const [platform, accountIdOf] of Object.entries(PLATFORM_ACCOUNT_IDS)) {
    out[platform] = accountIdOf(e) || null;
  }
  return Object.freeze(out);
}

// Read the platform tokens already in the local .env and seal each into the cloud
// vault (PUT /v1/vault/:platform). The frictionless migration path for an existing
// self-host operator: no manual re-entry. Returns a per-platform summary recording
// WHETHER a token was handed over, NEVER the value (the value travels only in the
// request body over TLS; it is never logged or returned). A platform with no token
// or no account id in .env is skipped, not an error.
// Takes the BRAND whose .env is being sealed, explicitly, and binds to that brand's
// root itself rather than inheriting whatever happened to be bound. That ambient read
// is the local half of the 25.07.2026 incident: the vault was workspace-keyed and this
// function had no brand at all, so every reseal overwrote the lane for all brands and
// the most recent writer won. The clientId now travels with the credential, so two
// brands' Instagram rows coexist and each resolves only its own.
export async function handLocalTokens(clientId) {
  if (!clientId || typeof clientId !== 'string') {
    throw new CloudError('invalid_input', 'handLocalTokens(clientId) requires the brand whose .env is being sealed');
  }
  // Same active-vs-bound conditional as pushAlwaysOnBrands: the ACTIVE client must run
  // UNBOUND so it respects activeRoot()'s no-registry fallback, because a lone default
  // client's .env lives at the workspace root, NOT data/clients/default. Binding it
  // unconditionally would read an empty .env, seal nothing, and (with the cloud now
  // failing closed) leave every lane refusing.
  const seal = () => sealBoundEnvTokens(clientId);
  return clientId === activeClientId() ? seal() : withClient(clientRoot(clientId), seal);
}

// Re-seal every brand the workspace knows about, each from its OWN .env, folding the
// per-brand results into one summary. This is what a re-sync and the operator's
// "hand tokens" action mean now that the vault is per-brand: sealing one brand says
// nothing about the others, and an unsealed brand's lanes refuse. Best-effort per
// brand so one broken .env cannot block the rest.
export async function sealAllBrands() {
  const handed = [];
  const skipped = [];
  const brands = [];
  for (const { clientId } of listBrands()) {
    try {
      const r = await handLocalTokens(clientId);
      handed.push(...r.handed);
      skipped.push(...r.skipped.map((s) => ({ ...s, clientId })));
      brands.push({ clientId, ok: true });
    } catch (err) {
      brands.push({ clientId, ok: false, reason: (err && err.code) || 'seal_failed' });
    }
  }
  return { ok: true, brands, handed, skipped };
}

// The seal itself, always executed inside the owning brand's binding by handLocalTokens.
async function sealBoundEnvTokens(clientId) {
  const startedAt = Date.now();
  const e = (name) => readEnv(name) || '';
  const handed = [];
  const skipped = [];
  for (const [platform, source] of Object.entries(PLATFORM_TOKEN_SOURCES)) {
    const { token, accountId, expiresAt = null, refreshToken = '', refreshExpiresAt = null, oauthClientId = '' } = source(e);
    if (!token) { skipped.push({ platform, reason: 'no_token_in_env' }); continue; }
    if (!accountId) { skipped.push({ platform, reason: 'no_account_id_in_env' }); continue; }
    try {
      await handToken({ clientId, platform, platformAccountId: accountId, token, expiresAt, refreshToken, refreshExpiresAt, oauthClientId });
      handed.push({ platform, platformAccountId: accountId, clientId });
    } catch (err) {
      skipped.push({ platform, reason: (err && err.code) || 'ingest_failed' });
    }
  }
  // Stamp the seal for resealChangedBrands (the boot catch-up): the .env as of startedAt is
  // in the vault. Only when every CLOUD lane with a token reached the cloud: a cloud lane the
  // vault refused leaves the brand unstamped, so the next boot tries it again. A refusal on a
  // lane the cloud never fires (youtube is local-only) must not block it, or that brand is
  // resealed at every boot.
  const cloudLaneOf = (platform) => (platform === 'facebook' || platform === 'instagram' ? 'meta' : platform);
  if (!skipped.some((s) => s.reason !== 'no_token_in_env' && s.reason !== 'no_account_id_in_env' && CLOUD_LANES.includes(cloudLaneOf(s.platform)))) {
    try {
      const state = loadState();
      state.cloudSeal = { at: new Date(startedAt).toISOString() };
      saveState();
    } catch { /* best effort: an unstamped brand is only resealed once more at the next boot */ }
  }
  return { ok: true, clientId, handed, skipped };
}

// The boot catch-up for credentials written while pendpost was not running (a hand-run
// `node scripts/<lane>-social.mjs auth`, a hand-edited .env): every cloud-managed brand whose
// .env changed after its last seal (state.cloudSeal.at, stamped above) is resealed once. A
// brand never stamped (sealed before the stamp existed) counts as changed, so the first boot
// after an upgrade reseals each cloud-managed brand once. One stat per brand otherwise.
// Never throws; returns one { clientId, ok } per brand it resealed.
export async function resealChangedBrands({ seal = handLocalTokens } = {}) {
  const out = [];
  let brands = [];
  try { brands = listBrands(); } catch { return out; }
  for (const { clientId } of brands) {
    try {
      if (!cloudEnabledForClient(clientId)) continue;
      const changed = () => {
        let mtime;
        try { mtime = fs.statSync(envPath()).mtimeMs; } catch { return false; }
        // Whole milliseconds on both sides: the stamp is ms (ISO), mtimeMs carries a fraction,
        // so an .env written in the same ms the seal started would read as newer than it.
        return Math.floor(mtime) > (Date.parse(loadState().cloudSeal?.at || '') || 0);
      };
      // The ACTIVE client reads UNBOUND, like handLocalTokens (a lone default client's .env
      // lives at the workspace root).
      const due = clientId === activeClientId() ? changed() : withClient(clientRoot(clientId), changed);
      if (!due) continue;
      await seal(clientId);
      out.push({ clientId, ok: true });
    } catch (err) {
      out.push({ clientId, ok: false, reason: (err && err.code) || String((err && err.message) || err).slice(0, 120) });
    }
  }
  return out;
}

// One-command migration: connect the workspace (when baseUrl + workspaceId are
// given), seal the local .env tokens into the vault, then push the approved jobs.
// The frictionless "move my connections to the cloud" flow. Each sub-step is kept
// separate in the result so a partial failure is legible.
export async function migrateToCloud({ baseUrl, workspaceId } = {}) {
  const connected = (baseUrl && workspaceId)
    ? await connectWorkspace({ baseUrl, workspaceId })
    : getCloudStatus();
  // Gate on the CONNECTION, not the active client's always-on. Re-sync is a workspace-global
  // maintenance action (re-seal tokens + re-push) and must work regardless of which brand is
  // paused - the old `!connected.enabled` gate greyed it out purely because the viewed client
  // was paused, which is why the buttons looked dead.
  if (!connected.workspaceId) {
    throw new CloudError('not_configured', 'connect a workspace first (pass baseUrl + workspaceId, or connect)');
  }
  // Re-seal EVERY brand's .env, not just the active one. The vault is per-brand since
  // migration 0035, so a re-sync that sealed only the active client would leave every
  // other brand's lanes unresolvable - and with the cloud now failing closed, silently
  // refusing rather than silently publishing to the wrong account.
  const tokens = await sealAllBrands();
  // Reconcile every brand's always-on FLAG to the workspace first (the billing + worker-fence
  // inverse of the job push below), so a re-sync also heals brand-flag drift, not just jobs.
  const brands = await syncBrandFlags({ force: true });
  // Push only for the ALWAYS-ON brands (the cloud fires only those). Each push runs inside that
  // brand's binding, so pushApprovedJobs' anti-double-fire gate (cfg.enabled) passes exactly as
  // it does for the per-client toggle - no safeguard is relaxed.
  const push = await pushAlwaysOnBrands();
  return { ok: true, connected, tokens, brands, push };
}

// Push the approved, due jobs for every always-on brand, each in its own client binding (the
// same pattern setClientAlwaysOn uses), folding the per-brand results into ONE
// { pushed, skipped, accepted, refused } summary so the UI's PushSummary renders the whole
// re-sync in one place. A workspace with no always-on brand returns empty arrays (nothing to
// push) while the token re-seal still happened.
async function pushAlwaysOnBrands() {
  const active = activeClientId();
  const merged = { pushed: [], skipped: [], accepted: [], refused: [], held: [] };
  for (const { clientId } of listBrands().filter((b) => b.alwaysOn)) {
    // The ACTIVE client pushes UNBOUND so it respects activeRoot()'s no-registry fallback - a
    // lone default client's plans live at the workspace root, NOT data/clients/default, so a
    // withClient(clientRoot('default')) binding would find nothing. Other brands push inside
    // their own binding, exactly like setClientAlwaysOn does.
    let r;
    try {
      r = clientId === active
        ? await pushApprovedJobs()
        : await withClient(clientRoot(clientId), () => pushApprovedJobs());
    } catch (err) {
      // The config hold is PER BRAND: one brand whose config.json will not read must not stop
      // every other always-on brand's push. Anything else still propagates as before.
      if (err && err.code === 'config_unreadable') { merged.held.push({ clientId, reason: err.message }); continue; }
      throw err;
    }
    for (const k of ['pushed', 'skipped', 'accepted', 'refused']) {
      if (r && Array.isArray(r[k])) merged[k].push(...r[k]);
    }
  }
  return merged;
}

// ---- cloud→local result sync-back (the PULL inverse of pushApprovedJobs) ----
//
// The cloud fires the always-on lanes but cannot reach the local loopback, so the
// local engine POLLS the workspace's terminal job outcomes and reconciles its plan: a
// `done` job's MINTED platform id is written back to the matching plan post, flipping
// it to posted and clearing the planner's "overdue". This mirrors the local engine's
// OWN publish write (set the id + status:'posted' + postedAt) - NOT the owner-manual
// markPosted, so it sets no publishedVia and no externalUrl. It is idempotent (an
// already-posted post is skipped without even rewriting the plan) and a refusal NEVER
// touches the plan (the post legitimately stays due). No secret, no caption, no media.

// The refusal codes that mean "the cloud could not prove where this post would land"
// (apps/runtime/src/engines/spawn.ts CredentialRefusalError). Unlike a paused workspace
// or a brand toggled off, these are misconfigurations only the operator can clear, and
// the post stays unpublished until they do, so they are surfaced as failures.
const CREDENTIAL_REFUSALS = new Set(['account_unresolved', 'account_mismatch']);

// What happened, why, and the one action that recovers.
const CREDENTIAL_REFUSAL_MESSAGE = Object.freeze({
  account_unresolved: 'Nothing was published: this project has no connected account for that platform in the cloud. Reconnect the lane for this project under Einrichtung.',
  account_mismatch: 'Nothing was published: the connected cloud account is not the one this post was approved for. Reconnect the lane for this project under Einrichtung.',
});

// GET /v1/sync/results -> { results: [...] }. Read-only; the api key scopes it to the
// workspace. `since` (ISO) is an optional incremental cursor: the cloud filters it on
// the row's outcome time (failed_at for a failure, unpinned_since for done/refused/
// stuck, else created_at; pendpost-cloud f64a38f), so a job that resolves after the
// cursor is still returned. The engine sends no since today: every caller re-reads the
// full history and relies on the idempotent patch.
export async function getCloudResults({ since = null } = {}) {
  const q = since ? `?since=${encodeURIComponent(since)}` : '';
  return cloudFetch('GET', `/v1/sync/results${q}`);
}

// Map a platform + the local post type to the plan's engine-owned id field - the SAME
// mapping the publish engines and platformPending use (instagram->igMediaId; a facebook
// reel->fbReelId, else fbPostId; etc.). bluesky has no local id surface, so it returns
// null and that entry is skipped (a bluesky-only post cannot be reconciled - see the
// cloud-integration plan's Risks).
// The plan field a cloud result row's id belongs in. An "Also as story" row (action
// 'publish-story') carries the SAME platform as the reel or photo it follows, so it maps to
// the story id field (STORY_ID_FIELDS: igStoryId / fbStoryId), never the main one: read by
// platform alone, a story id would overwrite the reel's igMediaId. On a type:'story' post
// the 'publish-story' row IS the main publish, so it keeps igMediaId.
// A step after the publish (first comment, cover, captions) reports its own id under the same
// platform: a comment's id belongs in the comment field, and nothing else of a step is the post's id.
const COMMENT_ID_FIELDS = { linkedin: 'liCommentId', youtube: 'ytCommentId' };
function rowIdField(row, postType) {
  if (row && row.action === 'post-comment') return COMMENT_ID_FIELDS[row.platform] || null;
  if (row && /^set-/.test(row.action || '')) return null;
  if (row && row.action === 'publish-story' && postType !== 'story') return STORY_ID_FIELDS[row.platform] || null;
  return idFieldFor(row && row.platform, postType);
}

function idFieldFor(platform, postType) {
  switch (platform) {
    case 'instagram': return 'igMediaId';
    case 'facebook': return postType === 'reel' ? 'fbReelId' : 'fbPostId';
    case 'linkedin': return 'liPostId';
    case 'youtube': return 'ytVideoId';
    case 'x': return 'xPostId';
    // Cloud lanes (CLOUD_LANES): the cloud fires these, so reconcile MUST map their
    // done-result id back to the plan or the post never flips to posted and the local
    // backstop double-fires it.
    case 'telegram': return 'tgMessageId';
    case 'discord': return 'dcMessageId';
    case 'nostr': return 'nostrEventId';
    // The remaining wave-2 lanes are LOCAL-ONLY (not in CLOUD_LANES) - the cloud never
    // fires them, so these arms are defensive parity with platformPending only.
    case 'mastodon': return 'mastodonStatusId';
    case 'wordpress': return 'wordpressPostId';
    case 'ghost': return 'ghostPostId';
    case 'gbp': return 'gbpPostId';
    default: return null;
  }
}

// The `${campaign}:${postId}` set of OPEN (approved + unposted) posts whose scheduledAt is
// still in the future, from the same shared eligibility walk openPostKeys uses. Such a post
// is not due, so no cloud result can mean it failed to publish on time (see reconcile +
// cloudSyncStatus). Best-effort: an unreadable plan yields an empty set (no filtering).
function futurePostKeys(now = Date.now()) {
  const keys = new Set();
  try {
    const { campaigns } = loadPlanStore();
    for (const { campaign: c, post } of eligibleDuePosts(campaigns, {})) {
      const due = Date.parse(post.scheduledAt || '');
      if (Number.isFinite(due) && due > now) keys.add(`${c.id}:${post.id}`);
    }
  } catch { /* fail open: no filtering beats a thrown reconcile */ }
  return keys;
}

// Reconcile the BOUND/active client's plan from the cloud's terminal results. Runs
// inside a withClient() binding (the scheduler tick) or unbound (the active client);
// either way it patches ONLY this client's posts (a defense-in-depth filter on the
// result's clientId, since one workspace can host several brands). Gates on the
// CONNECTION (workspaceId), not the viewed brand's always-on - mirrors migrateToCloud,
// so a re-sync-style read works regardless of which brand is paused.
// One whole-store walk per pass, not one per item: findCampaign walks EVERY plan file and
// post, so a loop that called it per cloud result redid the whole store for each one
// (incident 2026-10-24: 112 replayed results kept the daemon's event loop busy for 25+
// minutes, and no request, /api/health included, was answered). Each loop builds its own
// index, so it still sees what the loops before it wrote; every write re-checks its post
// under the plan lock.
function campaignIndex() {
  let byId = null;
  return (id) => {
    if (!byId) byId = new Map(loadPlanStore().campaigns.map((c) => [c.id, c]));
    return byId.get(id) || null;
  };
}

export async function reconcileCloudResults({ since = null } = {}) {
  const cfg = readCloudConfig();
  if (!cfg.workspaceId) throw new CloudError('not_configured', 'connect a workspace first');
  const clientId = boundClientId();

  const data = await getCloudResults({ since });
  const results = (data && data.results) || [];

  // Group THIS client's `done` results by (campaign, postId) and merge every minted id
  // across lanes, so a multi-lane post flips to posted ONCE carrying all its ids (never
  // a partial-id posted state). Refused/failed are collected for the summary only.
  const groups = new Map(); // `${campaign}\x00${postId}` -> { campaign, postId, firedAt, entries }
  const refused = [];
  const failed = [];
  const held = [];
  const radarGone = [];
  const failedWritebacks = []; // C5: partial-success ids + intent markers from failed jobs
  for (const r of results) {
    if (r.clientId !== clientId) continue;
    if (r.state === 'failed') {
      // Spec 45 cloud parity: a Radar reply to a GONE tweet (errorCode radar_target_gone) is
      // TERMINAL, not a recoverable failure. Route it to the terminal-stamp pass below instead
      // of the self-healer, so the lane STOPS being owed rather than looping the local backstop
      // against a since-deleted tweet (a 404 posts nothing, so it never double-posts - it loops).
      if (r.errorCode === 'radar_target_gone') { radarGone.push({ campaign: r.campaign, postId: r.postId, lane: r.lane }); continue; }
      // A failed fire is the self-healer's input: keep the jobId (to retrigger), the
      // firedAt (the backoff anchor), and the sanitized failureMessage (for health).
      // Contract C4/C5 (issue #7): a failed meta job reports per-platform rows. Their ok
      // ids (a partial success) and an engine intent marker (fbPublishPending, from an
      // unconfirmed Facebook publish) are written back below, and such a job is never
      // retriggered (see remediateCloudFailures): the next fire, local or cloud, must see
      // them, and a cloud retrigger re-fires the last PUSHED plan, which has neither.
      // The cloud row (pendpost-cloud claude/fb-photo-port): partial, errorCode, and
      // results[] entries { platform, id, action, ok, permalink, errorCode, adopted,
      // fbPublishPending, fbReelPending } (both markers share the { at, kind, caption,
      // photoCount | videoId } shape; a reel's may ride either name). The row itself also
      // carries the JOB-LEVEL fbPublishPending / fbReelPending read from the cloud post state,
      // present even when results[] is empty (an engine killed after the marker, critic
      // round 2 #1); markerOf(r) reads it first.
      const rows = Array.isArray(r.results) ? r.results.filter((e) => e && typeof e === 'object') : [];
      const okRows = rows.filter((e) => e.ok && e.id).map((e) => ({ ...e, platform: e.platform || r.externalPlatform || null }));
      const markerOf = (e) => (e && e.fbPublishPending && typeof e.fbPublishPending === 'object' ? e.fbPublishPending
        : (e && e.fbReelPending && typeof e.fbReelPending === 'object' ? e.fbReelPending : null));
      const marker = markerOf(r) || rows.map(markerOf).find(Boolean) || null;
      const errorCode = r.errorCode || (rows.find((e) => e.ok === false && e.errorCode) || {}).errorCode || null;
      failed.push({ jobId: r.jobId, campaign: r.campaign, postId: r.postId, lane: r.lane, firedAt: r.firedAt || null, failureMessage: r.failureMessage || null, errorCode, partial: r.partial === true || okRows.length > 0, pendingMarker: Boolean(marker) });
      // Critic round 2 #1: an unconfirmed Facebook publish the cloud reports WITHOUT a marker
      // (an engine killed before it returned rows, on a cloud that does not send the job-level
      // marker, or a marker that could not be recovered). The Page check has nothing to check
      // against, so the post is parked publish_unconfirmed for the owner: the local backstop
      // must never fire the Facebook half blind.
      const park = !marker && NO_RETRIGGER_CODES.has(errorCode);
      if (okRows.length || marker || park) failedWritebacks.push({ campaign: r.campaign, postId: r.postId, entries: okRows, marker, park, lane: r.lane, unsure: rows.find((e) => e.ok === false && NO_RETRIGGER_CODES.has(e.errorCode))?.platform || null, firedAt: r.firedAt || null });
      continue;
    }
    if (r.state === 'stale_held') {
      // The cloud's staleness park (>15 min past due, never fired): NOT a failure - the
      // job simply awaits OUR explicit retrigger (retriggerHeldJobs), because the cloud
      // cannot know whether the local backstop already published while it was down.
      held.push({ jobId: r.jobId, campaign: r.campaign, postId: r.postId, lane: r.lane });
      continue;
    }
    if (r.state !== 'done') {
      // jobId rides along so a credential refusal can be retriggered once the operator
      // reconnects the lane (see CREDENTIAL_REFUSALS below).
      // message = our human reason for the operator-actionable credential refusals (the app
      // maps the other, expected codes to its own copy), so no surface has to print a raw code.
      refused.push({ jobId: r.jobId, campaign: r.campaign, postId: r.postId, lane: r.lane, state: r.state, refusedCode: r.refusedCode || null, message: CREDENTIAL_REFUSAL_MESSAGE[r.refusedCode] || null });
      continue;
    }
    const key = `${r.campaign}\x00${r.postId}`;
    let g = groups.get(key);
    if (!g) { g = { campaign: r.campaign, postId: r.postId, firedAt: r.firedAt || null, entries: [] }; groups.set(key, g); }
    if (!g.firedAt && r.firedAt) g.firedAt = r.firedAt;
    // A done row made from a consumed claim names the id's platform at the row level
    // (externalPlatform); an entry without its own platform takes that one (C7).
    for (const e of r.results || []) if (e && e.ok && e.id) g.entries.push({ ...e, platform: e.platform || r.externalPlatform || null });
  }

  const patched = [];
  const skipped = [];
  const radarTerminal = [];
  // A post the operator moved into the FUTURE cannot have failed to publish on time: it is
  // not due. /v1/sync/results replays history, so a stale job the cloud fired for the OLD
  // time can report `failed` (or a credential refusal) AFTER the reschedule, and recording
  // it painted the header dot red for a post that was fine. Such a result is dropped here:
  // never cached, and never handed to remediate (retriggering the stale job could publish
  // the post EARLY). Once the post comes due again, the replayed failure is judged afresh.
  const future = futurePostKeys();
  for (let i = failed.length - 1; i >= 0; i -= 1) {
    const f = failed[i];
    if (future.has(`${f.campaign}:${f.postId}`)) {
      skipped.push({ postId: f.postId, outcome: 'scheduled_in_future' });
      failed.splice(i, 1);
    }
  }
  // Posts that are now LIVE but were NOT patched this poll: already posted by a prior action
  // - most importantly the LOCAL backstop's own publish, which never flows through `patched`.
  // They must still clear any stale cloudFailures entry, else a post the cloud once failed and
  // the backstop then published keeps looking failed in the pendpost_health roll-up forever.
  const alreadyLive = [];
  const groupCampaign = campaignIndex();
  for (const g of groups.values()) {
    const c = groupCampaign(g.campaign);
    if (!c) { skipped.push({ postId: g.postId, outcome: 'unknown_campaign' }); continue; }
    const existing = (c.posts || []).find((p) => p.id === g.postId);
    if (!existing) { skipped.push({ postId: g.postId, outcome: 'unknown_post' }); continue; }
    // Idempotency fast-path: an already-posted post (cloud OR owner-manual) is left
    // exactly as-is - never re-patched, and mutatePlan (which always rewrites) is not
    // called, so the plan file does not churn on every poll.
    if (existing.status === 'posted') { skipped.push({ postId: g.postId, outcome: 'already_posted' }); alreadyLive.push({ campaign: g.campaign, postId: g.postId }); continue; }

    const planAbs = resolvePlanPath(c.path);
    let outcome;
    try {
      outcome = await mutatePlan(planAbs, (plan) => {
        const p = (plan.posts || []).find((x) => x.id === g.postId);
        if (!p) return 'unknown_post';
        if (p.status === 'posted') return 'already_posted'; // re-check under the lock
        let set = false;
        for (const e of g.entries) {
          const field = rowIdField(e, p.type);
          if (!field) continue; // e.g. bluesky: no local id field
          p[field] = e.id;
          set = true;
        }
        if (!set) return 'no_id';
        // Contract C5: never posted unless EVERY targeted platform has its id. A job that
        // carried only part of the post's platforms patches what it has; the rest is still
        // owed and fires on its own lane (or the local backstop).
        if (!everyPlatformHasId(p)) return 'patched_partial';
        // The engine's own write set (mirrors scripts/*-social.mjs): the minted id +
        // status:'posted' + postedAt (the cloud's authoritative fire time). NO
        // publishedVia (engine never sets it) and NO externalUrl (owner-manual-only).
        p.status = 'posted';
        p.postedAt = g.firedAt || new Date().toISOString();
        return 'patched';
      });
    } catch (e) {
      skipped.push({ postId: g.postId, outcome: e.code || 'write_failed' });
      continue;
    }
    if (outcome === 'patched') {
      patched.push({ campaign: g.campaign, postId: g.postId, outcome });
      // Best-effort audit row (mirrors verifyPost); a failure here never fails the patch.
      try {
        appendActivity({ campaign: g.campaign, postId: g.postId, platform: null, action: 'cloud-reconcile', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'cloud' });
      } catch { /* activity is best-effort */ }
    } else {
      skipped.push({ postId: g.postId, outcome });
      // Posted under the lock (another actor between the fast-path and here) is also now
      // live - clear its stale failure below.
      if (outcome === 'already_posted') alreadyLive.push({ campaign: g.campaign, postId: g.postId });
    }
  }
  // C5: a failed job's partial-success ids and its intent marker go into the local post, so
  // the next fire skips the half that is live and checks the Page before re-publishing.
  const partial = [];
  const writebackCampaign = campaignIndex();
  for (const w of failedWritebacks) {
    const c = writebackCampaign(w.campaign);
    if (!c) continue;
    const existing = (c.posts || []).find((p) => p.id === w.postId);
    if (!existing || existing.status === 'posted') continue;
    try {
      const outcome = await mutatePlan(resolvePlanPath(c.path), (plan) => {
        const p = (plan.posts || []).find((x) => x.id === w.postId);
        if (!p || p.status === 'posted') return 'unchanged';
        let changed = false;
        for (const e of w.entries) {
          const field = rowIdField(e, p.type);
          if (!field || p[field]) continue;
          p[field] = e.id;
          changed = true;
        }
        // The marker belongs to the Facebook publish it names: only while that has no id,
        // and a LATER local marker (a newer attempt) is never overwritten by an older cloud
        // one. An "Also as story" marker (kind 'story') belongs to the Page story, which only
        // runs after the reel or photo has its id: fbStoryId alone settles it.
        const fbMainDone = p.fbPostId || p.fbReelId;
        const fbDone = w.marker && w.marker.kind === 'story' ? p.fbStoryId : fbMainDone;
        // The owner released an unconfirmed publish (lib/writes.mjs reschedulePost) at
        // fbPendingClearedAt: a cloud report of an attempt from before that is history, so it
        // neither restores the marker nor parks the post again.
        const clearedAt = Date.parse(p.fbPendingClearedAt || '');
        const beforeClear = (t) => Number.isFinite(clearedAt) && (!Number.isFinite(t) || t <= clearedAt);
        if (w.marker && !fbDone && !beforeClear(Date.parse(w.marker.at || ''))) {
          const local = p.fbPublishPending && Date.parse(p.fbPublishPending.at || '');
          const cloudAt = Date.parse(w.marker.at || '');
          if (!local || !Number.isFinite(local) || (Number.isFinite(cloudAt) && cloudAt > local)) {
            p.fbPublishPending = w.marker;
            changed = true;
          }
        }
        // No marker to check against (see `park` above): hold the post for the owner, unless
        // that network already has an id, Facebook carries its own marker (its next run checks
        // the Page), or it is already held.
        const on = lanePlatforms(w.lane, p);
        const unsure = w.unsure || (on.includes('facebook') ? 'facebook' : on.find((pl) => !(PLATFORM_ID_FIELDS[pl] || []).some((f) => p[f])));
        const settled = !unsure || !(p.platforms || []).includes(unsure) || (unsure === 'facebook' ? fbMainDone || p.fbPublishPending : (PLATFORM_ID_FIELDS[unsure] || []).some((f) => p[f]));
        const cleared = Math.max(...[p.fbPendingClearedAt, p.publishCheckedAt?.[unsure]].map((t) => Date.parse(t || '') || 0));
        const firedAt = Date.parse(w.firedAt || '');
        if (w.park && !settled && !p.publishHold && !(cleared && !(firedAt > cleared))) {
          p.publishHold = { at: new Date().toISOString(), lane: unsure, code: 'publish_unconfirmed', message: unsure === 'facebook' ? CLOUD_UNCONFIRMED_SENTENCE : cloudUnconfirmed(unsure) };
          changed = true;
        }
        if (!changed) return 'unchanged';
        if (everyPlatformHasId(p)) {
          p.status = 'posted';
          p.postedAt = new Date().toISOString();
          return 'patched';
        }
        return 'patched_partial';
      });
      if (outcome === 'patched') patched.push({ campaign: w.campaign, postId: w.postId, outcome });
      else if (outcome === 'patched_partial') partial.push({ campaign: w.campaign, postId: w.postId });
    } catch (e) {
      skipped.push({ postId: w.postId, outcome: e.code || 'write_failed' });
    }
  }
  // Spec 45 cloud parity: stamp radarReplyState='target_gone' for a cloud-fired reply whose
  // target tweet is gone (404). Mirrors the local engine's own terminal write (scripts/
  // x-social.mjs), so the scheduler's lanesOwed stops owing the lane. Without it a cloud-fired
  // dead-tweet reply would be re-owed every tick (it never double-posts - a 404 posts nothing -
  // but it loops). Idempotent: an already-stamped post is skipped without touching the plan file.
  const radarCampaign = campaignIndex();
  for (const rg of radarGone) {
    const c = radarCampaign(rg.campaign);
    if (!c) { skipped.push({ postId: rg.postId, outcome: 'unknown_campaign' }); continue; }
    const existing = (c.posts || []).find((p) => p.id === rg.postId);
    if (!existing) { skipped.push({ postId: rg.postId, outcome: 'unknown_post' }); continue; }
    if (existing.radarReplyState === 'target_gone') { skipped.push({ postId: rg.postId, outcome: 'already_target_gone' }); continue; }
    const planAbs = resolvePlanPath(c.path);
    let outcome;
    try {
      outcome = await mutatePlan(planAbs, (plan) => {
        const p = (plan.posts || []).find((x) => x.id === rg.postId);
        if (!p) return 'unknown_post';
        if (p.radarReplyState === 'target_gone') return 'already_target_gone'; // re-check under the lock
        p.radarReplyState = 'target_gone';
        return 'stamped';
      });
    } catch (e) {
      skipped.push({ postId: rg.postId, outcome: e.code || 'write_failed' });
      continue;
    }
    if (outcome === 'stamped') {
      radarTerminal.push({ campaign: rg.campaign, postId: rg.postId });
      try {
        appendActivity({ campaign: rg.campaign, postId: rg.postId, platform: null, action: 'cloud-reconcile', ok: false, errorCode: 'radar_target_gone', errorMessage: 'the reply target is gone (terminal)', lateMin: null, actor: 'cloud' });
      } catch { /* activity is best-effort */ }
    } else {
      skipped.push({ postId: rg.postId, outcome });
    }
  }
  // Cache per-post cloud failure messages for pendpost_health (set on failed; cleared
  // when the post is now posted), so the operator sees WHY a post is stuck without a
  // live cloud call. Best-effort and only when something changed (no per-tick churn).
  // `nowLive` = every post posted as a result of this reconcile (patched) OR already posted by
  // a prior action (alreadyLive, incl. the local backstop). Each must clear a stale failure.
  const nowLive = patched.concat(alreadyLive);
  // A CREDENTIAL refusal is a real, operator-actionable stuck post and must be as loud
  // as a failure. Before this it was invisible: reconcile put every non-done/failed/held
  // state into a summary-only `refused` array, and cloudFailures was written ONLY from
  // `failed` - so a refused job never reached the health roll-up, never set
  // connection.sync.broken, and was never retriggered. Making the cloud fail closed
  // without this would have swapped a silent WRONG publish for a silent NO publish.
  //
  // Deliberately only the credential codes. The other refusals (workspace paused, brand
  // off, entitlement) are expected, reversible states already shown in the cloud and
  // billing UI; routing those here would fill the failure surface with normal operation.
  const credentialRefusals = refused.filter((r) => CREDENTIAL_REFUSALS.has(r.refusedCode));
  if (failed.length || refused.length || nowLive.length) {
    try {
      const s = loadState();
      if (!s.cloudFailures || typeof s.cloudFailures !== 'object') s.cloudFailures = {};
      const at = new Date().toISOString();
      // Track whether anything actually changed. alreadyLive recurs in the cloud results every
      // poll (a done post stays done), so gating saveState on a real mutation is what keeps this
      // from churning state to disk on every tick once the stale entry is already gone.
      let mutated = false;
      // /v1/sync/results is a HISTORY, not a delta: it replays every terminal result the
      // workspace ever recorded, including failures whose post the local backstop published
      // weeks ago. Writing those back would re-create the very relics pruneCloudMarkers just
      // deleted, on every single poll - a state write per tick, and an in-flight gate that
      // can never close. A failure is only meaningful while its post is still OPEN (approved
      // and unposted), which is exactly the condition cloudSyncStatus already reads it under.
      const open = openPostKeys();
      // MERGE, never replace: `retries` and `terminal` are owned by remediateCloudFailures
      // and must survive this poll's rewrite, or the attempt cap resets every 60s and the
      // re-fire loop becomes unbounded again. Everything else is the cloud's latest word.
      for (const f of failed) {
        const k = `${f.campaign}:${f.postId}`;
        if (!open.has(k)) continue;
        const prev = (s.cloudFailures[k] && typeof s.cloudFailures[k] === 'object') ? s.cloudFailures[k] : {};
        s.cloudFailures[k] = { ...prev, lane: f.lane, jobId: f.jobId, message: f.failureMessage, ...(f.errorCode ? { errorCode: f.errorCode } : {}), at };
        mutated = true;
        // X HTTP 402 (API credits depleted) seen from a CLOUD fire: arm the SAME
        // lane-wide block the local publish path arms (lib/scheduler.mjs), so one
        // failure halts the lane on both firers until the operator resumes it.
        if (f.lane === 'x' && /HTTP 402/.test(String(f.failureMessage || '')) && !isLaneBlocked('x')) {
          try { recordLaneBlock('x', { code: 'credits', reason: String(f.failureMessage || '').slice(0, 300) }); } catch { /* best-effort */ }
        }
      }
      for (const r of credentialRefusals) {
        const k = `${r.campaign}:${r.postId}`;
        if (!open.has(k) || future.has(k)) continue;
        const prev = (s.cloudFailures[k] && typeof s.cloudFailures[k] === 'object') ? s.cloudFailures[k] : {};
        s.cloudFailures[k] = { ...prev, lane: r.lane, jobId: r.jobId, message: CREDENTIAL_REFUSAL_MESSAGE[r.refusedCode], refusedCode: r.refusedCode, at };
        mutated = true;
      }
      for (const p of nowLive) {
        const k = `${p.campaign}:${p.postId}`;
        if (s.cloudFailures[k]) { delete s.cloudFailures[k]; mutated = true; }
      }
      // The matching push-ack records are now redundant (the post is posted, so the
      // eligibility walk excludes it anyway); drop every lane's key so cloudAccepted
      // never grows past the live backlog. Keyed campaign:postId:lane - prefix-match.
      // Keyed off nowLive, NOT `patched`: a post the LOCAL backstop published reconciles
      // as already_posted and never appears in `patched`, so clearing on patched alone
      // left its ack behind forever - 17 of this install's 24 acks were exactly that, and
      // each one held the in-flight gate (and the cloud polling) open.
      const clearLaneKeys = (map, campaign, postId) => {
        if (!map || typeof map !== 'object') return;
        const prefix = `${campaign}:${postId}:`;
        for (const k of Object.keys(map)) if (k.startsWith(prefix)) { delete map[k]; mutated = true; }
      };
      for (const p of nowLive) {
        clearLaneKeys(s.cloudAccepted, p.campaign, p.postId);
        // Same for the stale-held handoff anchors: a now-posted post's cloudRetriggered
        // entries have done their job (the backstop stood down).
        clearLaneKeys(s.cloudRetriggered, p.campaign, p.postId);
        // And the durable ever-acked evidence: the post is live, nothing is owed.
        clearLaneKeys(s.cloudEverAcked, p.campaign, p.postId);
        // Any fail-closed hold streak for it is over too.
        clearLaneKeys(s.cloudClaimWait, p.campaign, p.postId);
      }
      // A TERMINAL refusal ends the round-trip just as a fire does: the cloud will never
      // publish this job (the brand is off, the workspace is paused, the entitlement is
      // gone), so its ack is not in-flight work either. The credential refusals are
      // deliberately excluded - those stay in flight, because reconnecting the lane and
      // retriggering is exactly the recovery path, and cloudFailures already tracks them.
      for (const r of refused) {
        if (CREDENTIAL_REFUSALS.has(r.refusedCode)) continue;
        clearLaneKeys(s.cloudAccepted, r.campaign, r.postId);
        clearLaneKeys(s.cloudRetriggered, r.campaign, r.postId);
        // The cloud explicitly said it will never fire this job: the fail-closed hold
        // has nothing left to wait for.
        clearLaneKeys(s.cloudEverAcked, r.campaign, r.postId);
      }
      if (mutated) saveState();
    } catch { /* cache is best-effort */ }
  }
  return { ok: true, patched, skipped, refused, failed, held, radarTerminal, partial };
}

// Contract C5: a post is posted only when every platform it targets has its minted id (or
// the owner recorded that platform as posted by hand). Platforms with no local id field
// (none of the publish lanes today) do not hold it back.
// "Also as story": every story target counts too (storyLanesOwed). A cloud job that came
// back with the reel's id only (a job pushed before alsoStory was switched on, a cloud
// without story support, or a failed story after a published reel) leaves the post open,
// and the local scheduler publishes just the story (lib/scheduler.mjs metaOwesOnlyStory).
function everyPlatformHasId(p) {
  if (storyLanesOwed(p).length) return false;
  const manual = (p && p.manualCompletions) || {};
  return (p.platforms || []).every((pl) => {
    const fields = PLATFORM_ID_FIELDS[pl];
    if (!fields) return true;
    return fields.some((f) => p[f]) || Boolean(manual[pl]);
  });
}

// Active reachability probe: one cheap GET /v1/health per tick. cloudFetch already
// stamps cloudContact (okAt on reach, errorAt on network failure), so this keeps okAt
// honest during QUIET periods too - not just as a side-effect of push/reconcile - which
// is the difference between "unreachable" meaning genuinely down vs merely idle. It also
// captures the one liveness signal nothing else here sees: the cloud's OWN publisher
// worker. /v1/health returns { worker: { ok, processes: [{ beatAt, stale }] } }; a reachable
// cloud whose worker is wedged accepts jobs and fires nothing (the silent-drop class from
// the Jul incident), so we record workerStale for the status roll-up, plus workerBeatAt
// (the newest stale beat) so the row can say when the worker was last heard from.
// Every successful read also stamps workerCheckedAt: the roll-up trusts workerStale only
// while that check is fresh (computeClientSync), because okAt alone is refreshed by ANY
// cloud read (a subscription read, say) and would otherwise keep a long-dead flag alive.
// Best-effort; the write is guarded so a steady state does not churn state.json every
// minute (a stale beat does not move, and workerCheckedAt moves at most once a minute).
// Skips when not cloud-configured.
const WORKER_CHECK_STAMP_MS = 60_000;
export async function cloudHealthPing() {
  const cfg = readCloudConfig();
  if (!cfg.workspaceId || !cloudApiKey()) return null;
  let data;
  try {
    data = await cloudFetch('GET', '/v1/health');
  } catch { return null; } // contact already stamped errorAt; nothing else to record
  const health = parseWorkerHealth(data);
  recordWorkerHealth(health);
  return { ok: true, workerStale: health.workerStale };
}

// /v1/health -> { workerStale, workerBeatAt } (workerBeatAt = the newest stale beat).
function parseWorkerHealth(data) {
  const workerStale = Boolean(data && data.worker && (data.worker.stale === true || data.worker.ok === false));
  const beats = workerStale && Array.isArray(data.worker.processes)
    ? data.worker.processes.filter((p) => p && p.stale && typeof p.beatAt === 'string').map((p) => p.beatAt).sort()
    : [];
  return { workerStale, workerBeatAt: beats.length ? beats[beats.length - 1] : null };
}

// Write one worker-health reading into the ACTIVE scope's state.cloudContact. Guarded:
// it writes only when the reading changed or the workerCheckedAt stamp is a minute old.
function recordWorkerHealth({ workerStale, workerBeatAt }, nowMs = Date.now()) {
  try {
    const s = loadState();
    const prev = (s.cloudContact && typeof s.cloudContact === 'object') ? s.cloudContact : {};
    const checkedMs = Date.parse(prev.workerCheckedAt || '');
    const stampDue = !Number.isFinite(checkedMs) || (nowMs - checkedMs) >= WORKER_CHECK_STAMP_MS;
    if (prev.workerStale !== workerStale || (prev.workerBeatAt || null) !== workerBeatAt || stampDue) {
      s.cloudContact = { ...prev, workerStale, workerBeatAt, workerCheckedAt: new Date(nowMs).toISOString() };
      saveState();
    }
  } catch { /* workerStale bookkeeping is best-effort */ }
}

// The cached subscription view (state.cloudSubView) the roll-up reads for sync_stopped and
// the on-flag drift, in the active scope. Shared by the scheduler tick and recheckCloud so
// both persist the exact same slim shape.
export function cacheSubscriptionView(view) {
  if (!view || typeof view !== 'object') return;
  try {
    const s = loadState();
    s.cloudSubView = { alwaysOn: view.alwaysOn !== false, syncStopped: Boolean(view.syncStopped), stopReason: view.stopReason || null, at: new Date().toISOString() };
    saveState();
  } catch { /* subView cache is best-effort */ }
}

// The "Erneut prüfen" action (POST /api/cloud/recheck, MCP cloud_recheck): ACTIVELY
// re-probe the cloud now instead of re-reading state.json. One /v1/health read (reach +
// worker liveness) and one subscription read (sync stopped / on-flag), each best-effort,
// then the same zero-network roll-up GET /api/cloud returns. The health reading is
// install-global (one workspace, one worker), so it is recorded into every always-on
// project's contact bookkeeping, not only the bound one: otherwise a sibling project
// would keep showing a worker warning the cloud just disproved. Never throws; writes
// nothing but local contact bookkeeping and the cached subscription view.
export async function recheckCloud() {
  const checkedAt = new Date().toISOString();
  let reached = false;
  const cfg = readCloudConfig();
  if (cfg.workspaceId && cloudApiKey()) {
    try {
      const data = await cloudFetch('GET', '/v1/health');
      reached = true;
      const health = parseWorkerHealth(data);
      recordWorkerHealth(health);
      const bound = boundClientId();
      for (const id of alwaysOnClientIds()) {
        if (id === bound) continue;
        try { withClient(clientRoot(id), () => recordWorkerHealth(health)); } catch { /* best-effort per project */ }
      }
    } catch { /* unreachable: cloudFetch stamped errorAt; reached stays false */ }
    try { cacheSubscriptionView(await getSubscription()); } catch { /* best-effort */ }
  }
  let sync = null;
  try { sync = cloudSyncStatus(); } catch { /* the roll-up degrades to null, never an error */ }
  return { checkedAt, reached, sync };
}

// ---- the cloud guarantee roll-up (the header dot) ---------------------------------
//
// PURE READ, zero network: computed from state.json (the tick's bookkeeping) + the
// plan store, so /api/cloud stays fast and truthful even while the cloud is down.
// The contract the owner sees on the header cloud icon - FOUR severities (the state
// field is 'green' | 'yellow' | 'amber' | 'red'). The GUI paints yellow NEUTRAL (a grey
// dot, CloudIssues healthDot: waiting is not a warning) and amber warm, and each carries
// its own copy:
//   green  - every approved, fully-scheduled post owing a CLOUD lane is ack'd by the
//            cloud, contact is fresh, nothing failed: "everything on the cloud WILL post"
//   yellow - a self-resolving wait inside SYNC_WAIT_GRACE_MS: >=1 owed cloud-lane job has
//            no push-ack yet (normal for <=1 tick after approving), or the on-flag drifted
//            and pendpost is re-asserting it. reasons: push_pending / flag_divergence
//   amber  - delivery is DEGRADED but the local backstop covers it while the Mac is
//            awake, so it is attention, not failure: cloud unreachable past grace, its
//            worker wedged, sync stopped (quota), or a wait that outlived its grace (acks
//            not landing, a flag re-assert that keeps failing). reasons: cloud_unreachable
//            / worker_stale / sync_stopped / push_stuck / flag_divergence
//   red    - the guarantee is BROKEN, a post is at risk RIGHT NOW: an approved post
//            overdue-unpublished, a failed cloud fire, or a plan that cannot be read to
//            fire at all. reasons: overdue_unpublished / cloud_failures / manifest_error.
//            The scheduler's backstop still fires locally, but red demands attention.
// An ack proves ACCEPTANCE only, never that the job will fire (the workspace-collision
// incident acked everything and fired nothing) - which is why overdue-unpublished is a
// red condition of its own, independent of acks. Scope: CLOUD_LANES only; local-only
// lanes surface through pendpost_health exactly as before. Returns null when the
// active brand is not cloud-managed (the dot then falls back to the local states).
const SYNC_STALE_GRACE_MS = 10 * 60_000; // aligns with pendpost_health's OVERDUE_GRACE_MS
// How long a self-resolving wait may read as the neutral yellow before it is attention
// (amber). A healthy push is acked on the same 60s tick that sends it, so ten ticks without
// an ack is not a slow cloud but acks that are not landing (a refused push, a job skipped
// before send). Ten minutes also sits well inside the scheduler's 20 min local backstop
// grace (CLOUD_BACKSTOP_GRACE_MS), so the owner hears about it before the backstop fires,
// and matches SYNC_STALE_GRACE_MS, the contact-staleness grace beside it.
const SYNC_WAIT_GRACE_MS = 10 * 60_000;
// The reason -> severity vocabulary, single-sourced. The MCP cloud_status outputSchema
// enum imports these, and a drift test asserts every reason has a locale key, so a new
// reason cannot be added here and silently missed by the agent face or the popover copy.
export const SYNC_STATES = ['green', 'yellow', 'amber', 'red'];
export const SYNC_RED_REASONS = ['overdue_unpublished', 'cloud_failures', 'manifest_error'];
const SYNC_AMBER_REASONS = ['cloud_unreachable', 'worker_stale', 'sync_stopped', 'flag_divergence', 'push_stuck'];
// Every reason cloudSyncStatus can emit. all_confirmed=green; push_pending=yellow;
// flag_divergence=yellow while the re-assert is inside SYNC_WAIT_GRACE_MS, amber after;
// the other amber reasons (incl. push_stuck) are amber and SYNC_RED_REASONS above are red.
export const SYNC_REASONS = ['all_confirmed', 'push_pending', ...SYNC_AMBER_REASONS, ...SYNC_RED_REASONS];
function computeClientSync(clientId, clientName) {
  const s = loadState();
  const now = Date.now();

  const okAtIso = s.cloudContact && s.cloudContact.okAt ? s.cloudContact.okAt : null;
  const okAt = okAtIso ? Date.parse(okAtIso) : NaN;
  const contactStale = !Number.isFinite(okAt) || (now - okAt) > SYNC_STALE_GRACE_MS;
  // Only trust the worker-stale flag while contact is FRESH - if we cannot reach the
  // cloud, its last-known worker state is stale information, and "unreachable" already
  // covers it (checked first below). AND only while the worker itself was checked
  // recently (workerCheckedAt, stamped by cloudHealthPing): okAt is refreshed by ANY cloud
  // read, so without this a flag set hours ago stayed trusted after the worker recovered.
  // A flag with no workerCheckedAt predates the stamp and is treated as stale too.
  const workerCheckedMs = Date.parse((s.cloudContact && s.cloudContact.workerCheckedAt) || '');
  const workerCheckFresh = Number.isFinite(workerCheckedMs) && (now - workerCheckedMs) <= SYNC_STALE_GRACE_MS;
  const workerStale = !contactStale && workerCheckFresh && Boolean(s.cloudContact && s.cloudContact.workerStale);
  const sub = s.cloudSubView && typeof s.cloudSubView === 'object' ? s.cloudSubView : null;
  // On-flag drift (the cloud reports the brand paused while it is ON here) heals itself: the
  // scheduler tick that reads the drift re-asserts the flag with force:true
  // (lib/scheduler.mjs, the cloudSubView block), and the cloud's PUT /v1/brands writes the
  // brand row the subscription view counts. So it is a wait, not a warning:
  //   - healed: a confirmed ON PUT (cloudFlagSync) at/after the OFF read. The cached view is
  //     only re-read on a tick with work, so without this it could say "paused" long after
  //     the re-assert landed.
  //   - stuck: the re-assert has been failing (failedSince) for longer than the wait grace.
  const flagRec = (s.cloudFlagSync && typeof s.cloudFlagSync === 'object' && s.cloudFlagSync[clientId]) || null;
  const subAt = Date.parse((sub && sub.at) || '');
  const flagHealed = Boolean(flagRec && flagRec.alwaysOn === true && Number.isFinite(subAt)
    && Date.parse(flagRec.at || '') >= subAt);
  const flagDrift = Boolean(sub && sub.alwaysOn === false && !flagHealed);
  const flagFailedAt = Date.parse((flagRec && flagRec.failedSince) || '');
  const flagStuck = flagDrift && Number.isFinite(flagFailedAt) && (now - flagFailedAt) > SYNC_WAIT_GRACE_MS;

  let pendingCount = 0;
  let stuckCount = 0; // pending lanes whose first unacked push is older than SYNC_WAIT_GRACE_MS
  let overdueCount = 0;
  let manifestBroken = false;
  const openKeys = new Set(); // `${campaign}:${postId}` still approved + unposted
  const futureKeys = new Set(); // the open posts whose scheduledAt is still ahead
  const postInfo = new Map(); // `${campaign}:${postId}` -> { title } for issue rows
  const overduePosts = []; // { key, campaign, postId, lanes, scheduledAt } - one row per post
  try {
    const { campaigns, manifestError } = loadPlanStore();
    if (manifestError) manifestBroken = true;
    const acks = s.cloudAccepted || {};
    const pendingSince = (s.cloudPendingSince && typeof s.cloudPendingSince === 'object') ? s.cloudPendingSince : {};
    for (const { campaign: c, post } of eligibleDuePosts(campaigns, {})) {
      openKeys.add(`${c.id}:${post.id}`);
      postInfo.set(`${c.id}:${post.id}`, { title: postTitle(post) });
      const dueAt = Date.parse(post.scheduledAt || '');
      if (Number.isFinite(dueAt) && dueAt > now) futureKeys.add(`${c.id}:${post.id}`);
      // Spec 05: a carousel is LOCAL-fired only (cloudFiresPost) - it is never pushed, so it
      // must never count toward cloud pending/overdue (the local scheduler covers it, like a
      // local-only lane). Keeps the health dot honest instead of red-flagging the cloud for a
      // post the cloud was never given.
      // The exception is a job the cloud acknowledged anyway (pushed before the rules
      // changed, e.g. before alsoStory was switched on, cloudHasJob): the scheduler keeps it
      // on the cloud path, so an overdue one counts here, which also gives the tick its
      // reason to reconcile the cloud's result. It is never re-pushed, so never "pending".
      // A meta lane that owes only an "Also as story" story is local work (the cloud never
      // publishes stories, metaOwesOnlyStory) and is never the cloud's overdue or pending.
      const neverPushed = !cloudFiresPost(post);
      const lanes = lanesOwed(post).filter((l) => CLOUD_LANES.includes(l)
        && !(l === 'meta' && metaOwesOnlyStory(post))
        && (!neverPushed || cloudHasJob(s, c.id, post.id, l)));
      if (!lanes.length) continue;
      const due = Date.parse(post.scheduledAt || '');
      const overdue = Number.isFinite(due) && (now - due) > SYNC_STALE_GRACE_MS;
      if (overdue) overduePosts.push({ key: `${c.id}:${post.id}`, campaign: c.id, postId: post.id, lanes, scheduledAt: post.scheduledAt || null });
      for (const lane of lanes) {
        if (overdue) { overdueCount += 1; continue; }
        if (neverPushed) continue;
        const key = `${c.id}:${post.id}:${lane}`;
        if (acks[key]) continue;
        pendingCount += 1;
        const since = Date.parse(pendingSince[key] || '');
        if (Number.isFinite(since) && (now - since) > SYNC_WAIT_GRACE_MS) stuckCount += 1;
      }
    }
  } catch { manifestBroken = true; }
  // A failure only breaks the guarantee while its post is still OPEN (approved +
  // unposted). A relic entry for a post that has since posted (e.g. fired locally, or
  // reconciled in an earlier era) must not hold the dot red forever - reconcile only
  // clears entries when IT patches the post, so stale keys can linger in state.json.
  // A post scheduled in the FUTURE is not due, so it cannot have failed to publish on time:
  // an entry for it is a stale job's echo (typically written before a reschedule, or by a
  // pre-fix reconcile) and must not hold the dot red.
  const failedCount = Object.entries(s.cloudFailures || {})
    .filter(([key, f]) => f && CLOUD_LANES.includes(f.lane) && openKeys.has(key) && !futureKeys.has(key)).length;

  // Reasons in severity order - the FIRST match is the headline the popover shows.
  // Post-SAFETY reasons (a post is actually overdue/failed, or a plan can't be read to
  // fire at all) come FIRST so a genuine miss is never masked by a mere connectivity
  // blip. Then CONNECTIVITY/quota reasons (cloud can't be reached / its worker is wedged
  // / sync is stopped / the on-flag drifted) - the local backstop covers these while the
  // Mac is awake, so they are attention (amber), not failure. Then the transient
  // syncing state (yellow), then all-clear (green).
  const reason = overdueCount > 0 ? 'overdue_unpublished'
    : failedCount > 0 ? 'cloud_failures'
      : manifestBroken ? 'manifest_error'
        // Neon economy: a stale contact is surfaced ONLY when a push is pending it endangers. Idle
        // polling was removed (an idle daemon makes zero Neon calls so the compute can suspend), so a
        // stale okAt with nothing pending means "not polled, nothing to sync" - not "unreachable".
        : (contactStale && pendingCount > 0) ? 'cloud_unreachable'
          : workerStale ? 'worker_stale'
            : (sub && sub.syncStopped) ? 'sync_stopped'
              // The two waits past their grace are attention (amber) and outrank the waits
              // still inside it (yellow): a stuck flag, then acks that have not landed.
              : flagStuck ? 'flag_divergence'
                : stuckCount > 0 ? 'push_stuck'
                  : flagDrift ? 'flag_divergence'
                    : pendingCount > 0 ? 'push_pending'
                      : 'all_confirmed';
  // Visible severities: red = a post is at risk RIGHT NOW; amber = delivery is degraded but
  // the local backstop covers it; yellow = a self-resolving wait inside its grace (a push
  // awaiting its ack, an on-flag drift being re-asserted); green.
  const waiting = reason === 'push_pending' || (reason === 'flag_divergence' && !flagStuck);
  const state = reason === 'all_confirmed' ? 'green'
    : waiting ? 'yellow'
      : SYNC_RED_REASONS.includes(reason) ? 'red'
        : 'amber';
  const lastError = (s.cloudContact && s.cloudContact.lastError) || null;
  const errorAt = (s.cloudContact && s.cloudContact.errorAt) || null;

  // The DETAIL behind the counts: one row per thing the owner can act on, so the popover
  // can say which post, which lane and what happened instead of "n undelivered". Only the
  // already-scrubbed strings the engine stores (the cloud's sanitized failureMessage, our
  // own credential copy, the contact error cloudFetch builds without the key).
  const issues = [];
  const base = { clientId, clientName };
  const failedKeys = new Set();
  for (const [key, f] of Object.entries(s.cloudFailures || {})) {
    if (!f || !CLOUD_LANES.includes(f.lane) || !openKeys.has(key) || futureKeys.has(key)) continue;
    failedKeys.add(key);
    const [campaign, ...rest] = key.split(':');
    const info = postInfo.get(key) || {};
    issues.push({
      ...base, campaign, postId: rest.join(':'), title: info.title || null, lane: f.lane,
      message: typeof f.message === 'string' ? f.message : null,
      code: f.refusedCode || null, at: f.at || null, terminal: f.terminal === true,
      // The two inputs the post's own banner reads besides `terminal` (lib/plans.mjs
      // lastFailureFor), from the same helpers: the operator action no retry can replace,
      // and a circuit-broken lane. The Studio judges this row and that banner with one
      // failedDisplayKey, so a row never says "retrying" where the banner says "needs you".
      recovery: failureRecovery({ code: f.refusedCode || f.errorCode || null, message: f.message, refusedCode: f.refusedCode || null }),
      halted: isLaneBlocked(f.lane, s),
      kind: f.refusedCode ? 'credential' : 'post',
    });
  }
  for (const o of overduePosts) {
    if (failedKeys.has(o.key)) continue; // the failure row already names this post, with a reason
    const info = postInfo.get(o.key) || {};
    issues.push({
      ...base, campaign: o.campaign, postId: o.postId, title: info.title || null, lane: o.lanes[0] || null,
      message: 'Approved and past due, but not published yet.', code: 'overdue_unpublished',
      at: o.scheduledAt, terminal: false, kind: 'overdue',
    });
  }
  if (contactStale && pendingCount > 0) {
    issues.push({
      ...base, campaign: null, postId: null, title: null, lane: null,
      message: lastError || 'The cloud could not be reached.', code: 'cloud_unreachable',
      // lastOkAt = the last good contact, so the row can say "last reached 11:21" instead of
      // a relative error time that read as a contradiction next to "unreachable".
      at: errorAt || okAtIso, lastOkAt: okAtIso, terminal: false, kind: 'unreachable',
    });
  } else if (workerStale) {
    issues.push({
      ...base, campaign: null, postId: null, title: null, lane: null,
      message: 'The cloud is reachable but its delivery service is not responding.', code: 'worker_stale',
      // lastOkAt = the worker's last heartbeat (null when the cloud did not report one), the
      // same "last reached HH:MM" line the unreachable row carries.
      at: okAtIso, lastOkAt: (s.cloudContact && s.cloudContact.workerBeatAt) || null, terminal: false, kind: 'worker_stale',
    });
  }
  return { state, reason, pendingCount, failedCount, overdueCount, workerStale, lastContactAt: okAtIso, lastError, errorAt, issues };
}

// A post's one-line human label for an issue row: its own title, else the first line of
// its caption, else its id. Caption text is the owner's own content (never a secret).
function postTitle(post) {
  const raw = (typeof post.title === 'string' && post.title.trim())
    || (typeof post.caption === 'string' && post.caption.trim().split('\n')[0])
    || '';
  const one = raw.replace(/\s+/g, ' ').trim();
  if (!one) return post.id || null;
  return one.length > 80 ? `${one.slice(0, 79)}…` : one;
}

function clientNameOf(clientId) {
  try {
    const c = listClients().clients.find((x) => x.id === clientId);
    return (c && (c.displayName || c.id)) || clientId;
  } catch { return clientId; }
}

// The guarantee roll-up for the BOUND/active client only - the scheduler tick's per-brand
// Neon-economy gate (it decides whether THIS brand talks to the cloud this tick, so it must
// never see another brand's backlog). Null when this brand is not cloud-managed.
export function clientSyncStatus() {
  const cfg = readCloudConfig();
  const clientId = boundClientId();
  if (!cfg.workspaceId || !brandAlwaysOn(clientId) || !cloudApiKey()) return null;
  return computeClientSync(clientId, clientNameOf(clientId));
}

const STATE_RANK = { green: 0, yellow: 1, amber: 2, red: 3 };
// The reason ladder in severity order (first = most severe), to pick the headline.
const REASON_ORDER = ['overdue_unpublished', 'cloud_failures', 'manifest_error', 'cloud_unreachable', 'worker_stale', 'sync_stopped', 'flag_divergence', 'push_stuck', 'push_pending', 'all_confirmed'];
// Issue rows in action order: a lane to reconnect, a post that failed, a post that is late,
// then the connectivity rows (which the local backstop covers while this machine is awake).
export const SYNC_ISSUE_KINDS = ['credential', 'post', 'overdue', 'unreachable', 'worker_stale'];

// The header-dot roll-up ACROSS every always-on project: the cloud is one workspace, so a
// failed post in a project the owner is not currently viewing is still the cloud failing
// them. Each project is computed under its OWN client binding (the clientsOverview pattern:
// synchronous withClient scopes, so AsyncLocalStorage bindings never overlap); the bound
// project runs in the current context so the legacy single-workspace fallback root still
// resolves. state/reason = the worst project (red > amber > yellow > green), counts are
// summed, issues are concatenated (connectivity rows deduped - it is one cloud), and
// `clients` carries each project's own state for the Cloud page rows. Every pre-existing
// field keeps its meaning. Null when no project is cloud-managed.
// The always-on project ids the roll-up spans (the same filter cloudSyncStatus applies):
// an always-on brand that is the bound project or a known, active client.
function alwaysOnClientIds() {
  const bound = boundClientId();
  let known;
  try {
    known = new Set(listClients().clients.filter((c) => (c.status || 'active') === 'active').map((c) => c.id));
  } catch { known = new Set(); }
  return listBrands().filter((b) => b.alwaysOn).map((b) => b.clientId).filter((id) => id === bound || known.has(id));
}
export function cloudSyncStatus() {
  const cfg = readCloudConfig();
  if (!cfg.workspaceId || !cloudApiKey()) return null;
  const bound = boundClientId();
  let known;
  try {
    known = new Map(listClients().clients
      .filter((c) => (c.status || 'active') === 'active')
      .map((c) => [c.id, c.displayName || c.id]));
  } catch { known = new Map(); }
  const ids = listBrands().filter((b) => b.alwaysOn).map((b) => b.clientId)
    .filter((id) => id === bound || known.has(id));
  if (!ids.length) return null;
  // The bound project first, so its headline wins a severity tie (the view the owner is on).
  ids.sort((a, b) => (a === bound ? -1 : b === bound ? 1 : 0));

  const per = [];
  for (const id of ids) {
    const name = known.get(id) || id;
    try {
      const r = id === bound ? computeClientSync(id, name) : withClient(clientRoot(id), () => computeClientSync(id, name));
      per.push({ clientId: id, clientName: name, ...r });
    } catch { /* an unreadable project is skipped, never allowed to blank the whole dot */ }
  }
  if (!per.length) return null;

  let worst = per[0];
  for (const p of per) {
    const byState = STATE_RANK[p.state] - STATE_RANK[worst.state];
    if (byState > 0 || (byState === 0 && REASON_ORDER.indexOf(p.reason) < REASON_ORDER.indexOf(worst.reason))) worst = p;
  }
  const lastContactAt = per.map((p) => p.lastContactAt).filter(Boolean).sort().pop() || null;
  const withError = per.filter((p) => p.lastError && p.errorAt)
    .sort((a, b) => String(a.errorAt).localeCompare(String(b.errorAt))).pop() || null;
  const issues = [];
  let connectivitySeen = false;
  for (const p of per) {
    for (const i of p.issues) {
      if (i.kind === 'unreachable' || i.kind === 'worker_stale') {
        if (connectivitySeen) continue;
        connectivitySeen = true;
      }
      issues.push(i);
    }
  }
  issues.sort((a, b) => (SYNC_ISSUE_KINDS.indexOf(a.kind) - SYNC_ISSUE_KINDS.indexOf(b.kind))
    || String(b.at || '').localeCompare(String(a.at || '')));
  return {
    state: worst.state,
    reason: worst.reason,
    pendingCount: per.reduce((n, p) => n + p.pendingCount, 0),
    failedCount: per.reduce((n, p) => n + p.failedCount, 0),
    overdueCount: per.reduce((n, p) => n + p.overdueCount, 0),
    workerStale: per.some((p) => p.workerStale),
    lastContactAt,
    lastError: withError ? withError.lastError : null,
    errorAt: withError ? withError.errorAt : null,
    issues,
    clients: per.map((p) => ({ clientId: p.clientId, clientName: p.clientName, state: p.state, reason: p.reason })),
  };
}

// Reconcile EVERY always-on brand (the manual "Sync now" + the /api/cloud/reconcile
// route), each inside its own client binding (the same pattern pushAlwaysOnBrands
// uses), folding the per-brand summaries into one. A workspace with no always-on brand
// reconciles nothing. The ACTIVE client reconciles UNBOUND so it respects activeRoot()'s
// no-registry fallback (a lone default client's plans live at the workspace root).
// Don't re-fire a job whose last attempt (firedAt) is newer than this, so a doomed
// job is retried at most once per window (no platform 401-hammering) and a transient
// one recovers within a bounded window. The pendpost_health overdue blocker surfaces a
// stuck post sooner (smaller grace), so a human sees a real key issue before the re-fire.
const RETRY_BACKOFF_MS = 15 * 60_000;
// How many times a failed job is handed back to the cloud before it is declared terminal.
// Backoff bounds the rate; this bounds the total. Three is enough for a transient platform
// hiccup or a token that a reseal fixes, and short enough that a permanent refusal reaches
// the operator within the hour instead of looping unseen for weeks.
const MAX_REFIRE_ATTEMPTS = 3;

// ---- the shared atomic publish-claim (a LEASE - "truly always-on", piece 1) --------
//
// The cloud worker and this engine's BACKSTOP are two independent firers of the same
// publish-job. Before a backstop fire the scheduler asserts the shared claim (the cloud
// worker takes the same lease directly in its own store before every fire), so exactly
// one of the two can ever publish a given job:
//   acquire -> { granted, consumed, externalId, holder }. Denied+consumed = the cloud
//              already PUBLISHED it (externalId is the minted platform id): mark the
//              post posted and stand down. Denied+live-lease = the cloud is firing
//              right now: stand down this tick (the post stays due). With interrupted:true
//              the cloud was cut off while it published: holdInterrupted below. confirmedAt is
//              the owner's later word that the post is not on the network.
//   consume -> after a successful backstop fire, with the minted id (permanent).
//   release -> after a failed backstop fire, so the cloud can take over immediately.
// The holder is forced to 'local' server-side (the api key IS this engine's identity);
// no holder ever rides in the body. A claim row carries no secret: the claimKey is the
// deterministic jobId and externalId is a public platform post id.
export async function publishClaim(action, claimKey, { leaseMs = null, externalId = null, externalPlatform = null, confirmedAt = null } = {}) {
  if (typeof claimKey !== 'string' || !claimKey) throw new CloudError('invalid_input', 'claimKey is required');
  const body = { action, claimKey };
  if (leaseMs != null) body.leaseMs = leaseMs;
  if (confirmedAt != null) body.confirmedAt = confirmedAt;
  if (externalId != null) body.externalId = externalId;
  // C7: the platform that produced externalId (pendpost-cloud reads externalPlatform, alias
  // platform), so a later consumed-claim answer maps the id to the right field.
  if (externalPlatform != null) { body.externalPlatform = externalPlatform; body.platform = externalPlatform; }
  return cloudFetch('POST', '/v1/publish-claim', { body });
}

// The cloud was cut off while it published this post (a deploy, a crash) and recorded nothing. It
// may be live, so it waits for the owner like any other unconfirmed publish (lib/publish-hold.mjs).
const interruptedSentence = (lane) => `The cloud was interrupted while it was publishing this post on ${lane === 'x' ? 'X' : lane === 'linkedin' ? 'LinkedIn' : lane[0].toUpperCase() + lane.slice(1)}, so it may be live there. Look there: if the post is there, mark it posted; if not, use Try again.`;
export async function holdInterrupted({ campaign, postId, lane, actor = 'scheduler' }) {
  const { campaign: c } = findCampaign(campaign);
  if (!c) return false;
  const held = await mutatePlan(resolvePlanPath(c.path), (plan) => {
    const p = (plan.posts || []).find((x) => x.id === postId);
    if (!p || p.status === 'posted' || p.publishHold) return null;
    p.publishHold = { at: new Date().toISOString(), lane, code: PUBLISH_UNCONFIRMED, message: interruptedSentence(lane) };
    return p;
  });
  if (held) appendActivity({ campaign, postId, platform: lane, action: 'cloud-reconcile', ok: false, errorCode: PUBLISH_UNCONFIRMED, errorMessage: interruptedSentence(lane), lateMin: null, actor });
  return Boolean(held);
}

// Mark a post posted from a CONSUMED publish claim: the cloud already published it (the
// claim's externalId is the minted platform id), so the local plan records it and the
// backstop stands down - the same write set reconcileCloudResults applies for a done job.
// `platforms` is the lane's platform list (lanePlatforms(lane, post)); `platform` is the
// platform the cloud says produced externalId (contract C7, issue #7). The id lands ONLY on
// that platform's field; without it, only a single-platform lane is unambiguous, and a
// multi-platform lane writes no id at all (a Facebook id once landed in igMediaId). The
// post flips to posted only when every targeted platform has its id (contract C5); the
// rest arrives through reconcile. Idempotent: an already-posted post is left untouched.
export async function markPostedFromClaim({ campaign, postId, platforms = [], externalId = null, platform = null } = {}) {
  const { campaign: c } = findCampaign(campaign);
  if (!c) return { ok: false, outcome: 'unknown_campaign' };
  const planAbs = resolvePlanPath(c.path);
  const outcome = await mutatePlan(planAbs, (plan) => {
    const p = (plan.posts || []).find((x) => x.id === postId);
    if (!p) return 'unknown_post';
    if (p.status === 'posted') return 'already_posted';
    // "Also as story": a consumed claim names only the reel or photo, never whether the
    // cloud's run published the story too. Recording the main id from it would leave the
    // post owing only its story, which the next tick fires locally (scheduler
    // metaOwesOnlyStory), so a story the cloud did publish would go out twice. The job's
    // own result (reconcileCloudResults, which runs first each tick) carries both ids, so
    // for such a post the claim only stands this lane down.
    if (storyLanesOwed(p).length) return 'awaiting_cloud_result';
    const target = platform && platforms.includes(platform) ? platform : (platforms.length === 1 ? platforms[0] : null);
    if (externalId && target) {
      const field = idFieldFor(target, p.type);
      if (field && !p[field]) p[field] = externalId;
    }
    if (!everyPlatformHasId(p)) return 'recorded_partial';
    p.status = 'posted';
    p.postedAt = new Date().toISOString();
    return 'patched';
  });
  if (outcome === 'patched') {
    try {
      appendActivity({ campaign, postId, platform: null, action: 'cloud-reconcile', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'cloud' });
    } catch { /* activity is best-effort */ }
  }
  return { ok: outcome === 'patched' || outcome === 'already_posted' || outcome === 'recorded_partial' || outcome === 'awaiting_cloud_result', outcome };
}

// POST /v1/sync/retrigger -> re-queue + re-publish the named failed|refused cloud jobs
// (workspace-scoped). The ONLY re-fire path: the cloud worker's claim guard makes a plain
// re-push a no-op, so a stalled job advances only when we explicitly retrigger it.
export async function retriggerJobs(jobIds = []) {
  const ids = (Array.isArray(jobIds) ? jobIds : []).filter((x) => typeof x === 'string' && x);
  if (!ids.length) return { ok: true, requeued: [], skipped: [] };
  const cfg = readCloudConfig();
  if (!cfg.workspaceId) throw new CloudError('not_configured', 'connect a workspace first');
  const r = await cloudFetch('POST', '/v1/sync/retrigger', { body: { jobIds: ids } });
  return { ok: true, requeued: (r && r.requeued) || [], skipped: (r && r.skipped) || [] };
}

// Self-heal cloud fire failures (reactive; called from the tick after reconcile). When a
// failure is past the backoff: reseal the local tokens ONCE (a stale cloud token - e.g. a
// local re-auth not yet forwarded - self-heals before the re-fire), then retrigger the due
// failures. A genuinely-dead key keeps failing and is surfaced as a pendpost_health blocker
// (the one place a human is alerted); everything else converges on its own. Best-effort:
// a transport hiccup never throws into the tick. Scoped to the bound client by the caller.
const NO_RETRIGGER_CODES = new Set(['publish_pending_check', 'publish_unconfirmed', RESTORED_CHECK]);
const CLOUD_UNCONFIRMED_SENTENCE = 'The cloud could not confirm whether this Facebook post went live, and it left nothing pendpost can check the Page against. Look at the Page: if the post is there, mark it posted; if not, use Try again.';

const cloudUnconfirmed = (lane) => `The cloud could not confirm whether this post went out on ${networkName(lane)}, so it may be live. Look there: if the post is there, mark it posted; if not, use Try again.`;

// Engine-owned pending state on the LOCAL post (read from the plan file, not the read model):
// a Facebook or LinkedIn intent marker, or a publish_unconfirmed park. Such a post is never handed back
// to the cloud by a retrigger, whatever the cloud's errorCode: the cloud re-fires its last
// PUSHED plan and could publish without the Page check (critic round 2 #2). Unreadable counts
// as pending: late is better than duplicate.
function localPublishPending(c, postId) {
  try {
    const plan = JSON.parse(fs.readFileSync(resolvePlanPath(c.path), 'utf8'));
    const raw = (plan.posts || []).find((x) => x.id === postId);
    if (!raw) return false;
    return Boolean(pendingLane(raw) || (raw.publishHold && NO_RETRIGGER_CODES.has(raw.publishHold.code)));
  } catch {
    return true;
  }
}

// The last look before the cloud is asked to send a job again. The lists of held and failed jobs are
// read BEFORE the push takes jobs back, and the cloud fires its own pushed copy with the approval of
// that day: it cannot know of a No, an edit, a move or a delete since. So the plan is read again here,
// after every other wait and directly before the request, and only a post whose approval stands and
// whose time has come is named.
function stillApproved(jobs, now = Date.now()) {
  if (!jobs.length) return [];
  try {
    const find = campaignIndex();
    return jobs.filter((j) => {
      const c = find(j.campaign);
      const p = c && (c.posts || []).find((x) => x.id === j.postId);
      return approvalStands(p) && !(Date.parse(p.scheduledAt || '') > now);
    });
  } catch {
    return []; // unreadable: late is better than against the owner's word
  }
}

export async function remediateCloudFailures(failed = [], { now = Date.now() } = {}) {
  const list = Array.isArray(failed) ? failed : [];
  // THE DOUBLE-POST GUARD, first: never re-fire a job whose LOCAL post is already posted or
  // parked. retriggerHeldJobs has always had this check; remediate never did, and the live
  // install showed exactly what that costs - eight of nine looping jobs were for posts that
  // were already published (the local backstop got there first) or that the owner had
  // deliberately parked. The cloud keeps reporting those jobs `failed` forever, so reconcile
  // rewrites the cache entry every poll and it is never cleared by the nowLive path, which
  // only fires when the CLOUD reports the job done. So the loop ran on posts that were live.
  // The claim lease makes an actual double-post unlikely, not impossible - and re-firing a
  // published post is wrong whether or not it lands.
  //
  // A settled post also has nothing left to remediate, so its cached failure is dropped here:
  // that clears the stale reason out of the planner AND resets the attempt counter for free.
  const keyOf = (f) => `${f.campaign}:${f.postId}`;
  const settled = [];
  const failureCampaign = campaignIndex();
  const live = list.filter((f) => {
    if (!f || !f.campaign || !f.postId) return false;
    // Contract C5 (issue #7): NEVER retrigger a job whose Facebook publish is unconfirmed
    // (publish_pending_check / publish_unconfirmed) or that partly succeeded. A retrigger
    // re-fires the last PUSHED plan, which carries neither the intent marker nor the ids
    // reconcile just wrote locally, so it could publish the same post twice. The next fire
    // (the local backstop, with the live plan) checks first and re-fires only what is owed.
    if (NO_RETRIGGER_CODES.has(f.errorCode) || f.partial === true || f.pendingMarker === true) return false;
    const c = failureCampaign(f.campaign);
    const p = c && (c.posts || []).find((x) => x.id === f.postId);
    // An unknown post cannot be judged - leave it to the backoff/cap path rather than
    // silently dropping a job whose plan we simply could not read.
    if (!p) return true;
    const done = p.status === 'posted' || (p.executionMode && p.executionMode !== 'fully-scheduled');
    if (done) settled.push(f);
    if (!done && localPublishPending(c, f.postId)) return false;
    if (!done && lateSendBlocked(p, getPosting(), { now })) return false; // the owner is asked first
    return !done;
  });
  if (settled.length) {
    try {
      const s = loadState();
      if (s.cloudFailures && typeof s.cloudFailures === 'object') {
        let mutated = false;
        for (const f of settled) {
          if (s.cloudFailures[keyOf(f)]) { delete s.cloudFailures[keyOf(f)]; mutated = true; }
        }
        if (mutated) saveState();
      }
    } catch { /* best-effort; the guard above already stopped the re-fire this tick */ }
  }

  const backoffDue = live.filter((f) => {
    const t = f && f.firedAt ? Date.parse(f.firedAt) : 0;
    return !Number.isFinite(t) || t <= 0 || (now - t) > RETRY_BACKOFF_MS;
  });
  // Not approved any more: neither sent again nor counted as a try. The push takes the job back.
  const wanted = stillApproved(backoffDue, now);
  if (!wanted.length) return { ok: true, resealed: false, retriggered: [], terminal: [], settled: settled.map(keyOf) };

  // The ATTEMPT CAP. Backoff alone bounds the RATE, never the TOTAL: before this, a job the
  // platform will never accept was re-fired every 15 minutes for as long as it sat in the
  // plan. Nine such jobs were looping on the live install (an X reply X's own API forbids,
  // plus eight media 404s from campaigns weeks old) - roughly 36 doomed calls an hour against
  // a pay-per-use API, and none of it visible to the operator.
  //
  // Deliberately GENERIC, not a per-platform error taxonomy: pendpost cannot know every
  // refusal every platform will ever invent, and a permanent one is indistinguishable from a
  // transient one until retries stop helping. After MAX_REFIRE_ATTEMPTS windows the entry is
  // stamped terminal:true, the re-fire stops, and lib/plans.mjs turns it into a visible
  // publish-failed post the operator can act on. The counter lives in state.cloudFailures and
  // is cleared with the entry the moment the post goes live, so a real recovery resets it.
  let counts = {};
  try {
    const s = loadState();
    counts = (s.cloudFailures && typeof s.cloudFailures === 'object') ? s.cloudFailures : {};
  } catch { counts = {}; }

  const due = [];
  const terminal = [];
  for (const f of wanted) {
    const prev = counts[keyOf(f)];
    const tries = (prev && Number.isFinite(prev.retries)) ? prev.retries : 0;
    if (tries >= MAX_REFIRE_ATTEMPTS) terminal.push(f);
    else due.push(f);
  }

  // Stamp the newly-exhausted entries terminal (idempotent: an already-terminal entry is
  // skipped, so a settled failure never churns state to disk on the next tick).
  if (terminal.length) {
    try {
      const s = loadState();
      if (s.cloudFailures && typeof s.cloudFailures === 'object') {
        let mutated = false;
        for (const f of terminal) {
          const e = s.cloudFailures[keyOf(f)];
          if (e && typeof e === 'object' && e.terminal !== true) { e.terminal = true; mutated = true; }
        }
        if (mutated) saveState();
      }
    } catch { /* the cap still holds this tick; the stamp retries next tick */ }
  }

  if (!due.length) return { ok: true, resealed: false, retriggered: [], terminal: terminal.map(keyOf), settled: settled.map(keyOf) };
  // Reseal only when there IS a due re-fire (never per-tick while a job sits in backoff).
  let resealed = false;
  // Reseal ONLY the brand this remediation is bound to. Unscoped, this ran under
  // whichever brand the tick happened to be walking and overwrote the workspace-global
  // Meta vault row every time, which is what kept handing a second client's Instagram lane to
  // pendpost. With the vault brand-keyed a reseal now only ever touches its own rows.
  try { await handLocalTokens(boundClientId()); resealed = true; } catch { /* reseal is best-effort; never blocks the retrigger */ }
  const ids = stillApproved(due, now).map((f) => f.jobId).filter(Boolean);
  let retriggered = [];
  if (ids.length) {
    try { retriggered = (await retriggerJobs(ids)).requeued; } catch { /* best-effort */ }
  }
  // Count the attempt only for a job we actually handed back to the cloud - a retrigger that
  // never left (transport down) must not burn a life.
  if (retriggered.length) {
    try {
      const s = loadState();
      if (!s.cloudFailures || typeof s.cloudFailures !== 'object') s.cloudFailures = {};
      const sent = new Set(retriggered);
      let mutated = false;
      for (const f of due) {
        if (!f.jobId || !sent.has(f.jobId)) continue;
        const e = s.cloudFailures[keyOf(f)];
        if (!e || typeof e !== 'object') continue;
        e.retries = (Number.isFinite(e.retries) ? e.retries : 0) + 1;
        mutated = true;
      }
      if (mutated) saveState();
    } catch { /* the count is best-effort; a missed increment costs one extra attempt */ }
  }
  return { ok: true, resealed, retriggered, terminal: terminal.map(keyOf), settled: settled.map(keyOf) };
}

// Lift the cloud's staleness holds (reactive; called from the tick after remediate).
// The worker parks any job more than 15 min past due as 'stale_held' and fires it ONLY
// on an explicit retrigger - it cannot know whether our backstop already published
// while it was down. Retriggering is therefore the LOCAL PLAN's assertion: for each
// held job whose post is still UNPOSTED here, re-trigger it and record the handoff in
// state.cloudRetriggered - the scheduler's backstop anchors on that timestamp, so the
// cloud gets a full fresh grace window after every handoff and the two firers can
// never overlap. A held job whose post IS posted (backstop or owner-manual) is left
// parked: it can never auto-fire, so it is simply inert. So is a held job whose post
// was rescheduled into the future (not due; see below). Best-effort: a transport
// hiccup never throws into the tick; the hold persists, so the next tick retries.
// Has the raw post (the engines' own fields, read from the plan file) gained an intent
// marker or an id for one of this lane's platforms? Unreadable counts as moved on: fail
// toward the local backstop, never toward a stale cloud fire.
function movedOnSincePush(c, postId, lane) {
  try {
    const plan = JSON.parse(fs.readFileSync(resolvePlanPath(c.path), 'utf8'));
    const raw = (plan.posts || []).find((x) => x.id === postId);
    if (!raw) return true;
    if (pendingLane(raw)) return true;
    return lanePlatforms(lane, raw).some((pl) => (PLATFORM_ID_FIELDS[pl] || []).some((f) => raw[f]));
  } catch {
    return true;
  }
}

export async function retriggerHeldJobs(held = []) {
  const list = Array.isArray(held) ? held : [];
  const unposted = [];
  // A held job carries the delivery for the time the cloud parked it at. If the operator
  // has since moved the post into the FUTURE, retriggering it would fire the OLD delivery
  // early (incident 2026-09-24). Same future test reconcile applies to failures; the
  // re-push at the new time is what schedules the post again.
  const future = list.length ? futurePostKeys() : new Set();
  const heldCampaign = campaignIndex();
  for (const h of list) {
    if (!h || !h.jobId) continue;
    const c = heldCampaign(h.campaign);
    const p = c && (c.posts || []).find((x) => x.id === h.postId);
    if (!p || p.status === 'posted') continue; // the double-post guard
    if (future.has(`${h.campaign}:${h.postId}`)) continue; // not due: never fire early
    // Contract C6 (issue #7): a retrigger re-fires the job's LAST PUSHED plan. If the post
    // has since gained an intent marker or a platform id of this lane (a local attempt, a
    // reconciled partial success), that copy is stale and could publish the same thing
    // twice. Leave it to the local backstop, which fires from the live plan and checks first.
    if (movedOnSincePush(c, h.postId, h.lane)) continue;
    if (lateSendBlocked(p, getPosting())) continue; // long past its slot: the owner is asked, the cloud keeps it parked
    unposted.push(h);
  }
  const wanted = new Set(stillApproved(unposted)); // a No, an edit or a delete since the push
  unposted.splice(0, unposted.length, ...unposted.filter((h) => wanted.has(h)));
  if (!unposted.length) return { ok: true, retriggered: [] };
  const keyOf = (h) => `${h.campaign}:${h.postId}:${h.lane}`;
  // Anchor FIRST, durably, BEFORE the cloud can act on the handoff: were the retrigger
  // to land without the anchor, this tick's walk could backstop-fire the same post the
  // cloud is now firing. If the anchor cannot be written, skip the retrigger entirely
  // this tick (the hold persists; the next tick retries) - fail toward once-late,
  // never toward double.
  const prev = {};
  try {
    const s = loadState();
    if (!s.cloudRetriggered || typeof s.cloudRetriggered !== 'object') s.cloudRetriggered = {};
    const at = new Date().toISOString();
    for (const h of unposted) {
      prev[keyOf(h)] = s.cloudRetriggered[keyOf(h)];
      s.cloudRetriggered[keyOf(h)] = { jobId: h.jobId, at };
    }
    saveState();
  } catch {
    return { ok: false, retriggered: [] };
  }
  let requeued = [];
  try { requeued = (await retriggerJobs(unposted.map((h) => h.jobId))).requeued; } catch { /* hold persists; next tick retries */ }
  // Roll back the anchor for any job that was NOT actually handed off, so a failed
  // retrigger never suppresses the local backstop (which would strand the post with
  // NEITHER firer). A crash between write and rollback costs one grace window, no more.
  // A job the cloud requeued is one it provably has and will fire: record it as durable
  // ever-acked evidence for the fail-closed claim gate (lib/scheduler.mjs cloudHasJob).
  const handed = unposted.filter((h) => requeued.includes(h.jobId));
  if (handed.length) {
    try {
      const s = loadState();
      if (!s.cloudEverAcked || typeof s.cloudEverAcked !== 'object') s.cloudEverAcked = {};
      const at = new Date().toISOString();
      for (const h of handed) if (!s.cloudEverAcked[keyOf(h)] || s.cloudEverAcked[keyOf(h)].done) s.cloudEverAcked[keyOf(h)] = { jobId: h.jobId, at };
      saveState();
    } catch { /* best-effort: cloudRetriggered still carries the evidence this tick */ }
  }
  const missed = unposted.filter((h) => !requeued.includes(h.jobId));
  if (missed.length) {
    try {
      const s = loadState();
      if (s.cloudRetriggered && typeof s.cloudRetriggered === 'object') {
        for (const h of missed) {
          if (prev[keyOf(h)]) s.cloudRetriggered[keyOf(h)] = prev[keyOf(h)];
          else delete s.cloudRetriggered[keyOf(h)];
        }
        saveState();
      }
    } catch { /* rollback is best-effort; worst case is one grace window of delay */ }
  }
  return { ok: true, retriggered: requeued };
}

export async function reconcileAlwaysOnBrands() {
  const active = activeClientId();
  // failed rides the merge too: dropping it made the "Sync now" summary read as a clean
  // success while a post had just failed to publish.
  const merged = { ok: true, patched: [], skipped: [], refused: [], failed: [] };
  for (const { clientId } of listBrands().filter((b) => b.alwaysOn)) {
    const r = clientId === active
      ? await reconcileCloudResults()
      : await withClient(clientRoot(clientId), () => reconcileCloudResults());
    for (const k of ['patched', 'skipped', 'refused', 'failed']) {
      if (r && Array.isArray(r[k])) merged[k].push(...r[k]);
    }
  }
  return merged;
}

// ---- inbound events (webhook / realtime ingestion seam, spec 23) -----------
//
// There is no inbound webhook seam in this MIT core by design (contract §1): a local
// process cannot receive a 24/7 public callback. So this is a PULL, the exact inverse
// mirror of the cloud->local result sync-back above: a pendpost-cloud webhook receiver
// (a REQUIRED companion change in the separate, private cloud repo - see
// docs/specs/cloud-integration-contract.md §10, NOT built here) verifies + normalizes
// every platform's comment/mention/message/reaction into ONE `inbound-event` shape and
// stores it; this engine pulls the stored feed on demand (the read tool / GET route) or
// best-effort alongside the tick. It is a READ ONLY seam: unlike reconcileCloudResults,
// it never patches a plan post (an inbound event is display/attribution data, not a
// publish result) and it carries no token/secret/media bytes.

// The frozen `type` enum (spec 23 §4a). An unknown type is DROPPED at the pull boundary
// (forward-compat, like an unknown publish-job version - contract §9).
// `follow` was added for the X Activity API (post/mention/reply/like/repost ride the
// existing comment/mention/reaction types; a like or repost carries `reaction`, but a
// FOLLOW has no post and no reaction - only an author - so it needs its own member).
// This enum is mirrored in pendpost-cloud's normalizer and MUST change in lockstep
// (contract §9 forward-compat: an unknown type is dropped, so the producer emitting
// `follow` before this consumer knew it would have silently dropped every follow).
const INBOUND_EVENT_TYPES = new Set(['comment', 'mention', 'message', 'reaction', 'follow']);

// Normalize + validate one raw cloud row to the local inbound-event shape (spec 23 §4a):
// { eventId, type, platform, clientId, postId, externalPostId, author, text, reaction,
//   parentId, permalink, ts }. Returns null for a malformed row, an unrecognized `type`,
// or an unparseable `ts` (used for display ordering + the store cap below - NOT the
// incremental-cursor axis; the cursor is the cloud's own opaque `cursor`, see
// reconcileInboundEvents) - dropped, never thrown. Strips any field outside the frozen
// schema, so a cloud row carrying more than this shape (it must never carry a
// token/secret/media bytes) never leaks an extra field through.
function normalizeInboundEvent(r) {
  if (!r || typeof r !== 'object') return null;
  if (typeof r.eventId !== 'string' || !r.eventId) return null;
  if (!INBOUND_EVENT_TYPES.has(r.type)) return null;
  if (typeof r.platform !== 'string' || !r.platform) return null;
  if (typeof r.clientId !== 'string' || !r.clientId) return null;
  if (typeof r.ts !== 'string' || !r.ts || !Number.isFinite(Date.parse(r.ts))) return null;
  const rawAuthor = (r.author && typeof r.author === 'object') ? r.author : {};
  const author = { id: typeof rawAuthor.id === 'string' ? rawAuthor.id : null };
  if (typeof rawAuthor.handle === 'string') author.handle = rawAuthor.handle;
  if (typeof rawAuthor.displayName === 'string') author.displayName = rawAuthor.displayName;
  return {
    eventId: r.eventId,
    type: r.type,
    platform: r.platform,
    clientId: r.clientId,
    postId: typeof r.postId === 'string' ? r.postId : null,
    externalPostId: typeof r.externalPostId === 'string' ? r.externalPostId : null,
    author,
    text: typeof r.text === 'string' ? r.text : null,
    reaction: typeof r.reaction === 'string' ? r.reaction : null,
    parentId: typeof r.parentId === 'string' ? r.parentId : null,
    permalink: typeof r.permalink === 'string' ? r.permalink : null,
    ts: r.ts,
  };
}

// GET /v1/sync/events -> { events: [...], cursor }. Read-only; the api key scopes it to
// the workspace. `since` is an OPAQUE, server-issued cursor (not necessarily a
// timestamp) - byte-identical in spirit to getCloudResults (:805-808), the exact
// inverse endpoint, except the cursor here rides in the response too (`cursor`) so the
// caller persists exactly what the cloud handed back, never a value it derived itself.
export async function getInboundEvents({ since = null } = {}) {
  const q = since ? `?since=${encodeURIComponent(since)}` : '';
  return cloudFetch('GET', `/v1/sync/events${q}`);
}

// A capped per-client STORE of normalized events (state.inboundEvents), keyed by
// eventId - the durable inbox itself, not just the last-pulled delta. (spec 23 review
// MAJOR-1: a consume-once cursor+delta design self-erases the inbox the moment a poll
// returns nothing, and races a second consumer - Studio's 60s poll, the MCP tool, the
// GET twin, or a second tab - each of which would otherwise steal the delta from the
// others. §4a says eventId "drives idempotent inbox merge", so every pull MERGES its
// delta into this store instead: dedupe by eventId (the newer copy wins), then keep the
// INBOUND_EVENTS_CAP most-recent by `ts`. Mirrors ACTIVITY_CAP's cap-then-persist shape
// (scheduler.mjs:26), sized generously for a display feed, not an audit log.
const INBOUND_EVENTS_CAP = 200;

// Reconcile the BOUND/active client's inbound-event feed: pull GET /v1/sync/events,
// normalize + validate every row (an unrecognized type is dropped), keep ONLY this
// client's events (the SAME r.clientId !== clientId defense-in-depth filter
// reconcileCloudResults uses, :860 - one workspace can host several brands), MERGE them
// into the durable per-client store above, and return the ACCUMULATED store (optionally
// narrowed by `type`/`postId`) rather than the bare delta - so the inbox is stable
// across polls and every consumer sees the same feed regardless of poll timing.
//
// The cursor persisted in state.inboundEventsCursor is the cloud's OWN opaque `cursor`
// from the response, stored VERBATIM - never derived from an event's `ts`. A delayed
// webhook delivery (Meta retries for minutes to hours) can carry a `ts` far in the
// past; deriving the cursor from `ts` would filter such a delivery out server-side
// forever once the local cursor had already advanced past it. The cloud's store cursor
// only moves forward in STORE order, so a late arrival still lands under a later
// cursor and is never lost (mirrors getCloudResults cursoring on the cloud's store
// time, not event time).
//
// MINOR-4: a local-only install (cloud never connected) is the DEFAULT, expected
// steady state - the fetch is skipped ENTIRELY in that case (no request, no warn),
// rather than warn-logging 'not_configured' on every 60s poll forever. The warn log is
// reserved for an UNEXPECTED failure (network/http) once the cloud IS configured.
//
// FAILS OPEN: unlike reconcileCloudResults, this NEVER throws - an unconfigured cloud,
// a transport error, or a malformed response all resolve to { ok:true, events } (the
// still-populated store on a hiccup, [] before anything has ever been pulled), so the
// read tool and its GET twin can always answer honestly without a new failure surface
// (mirrors the scheduler's best-effort reconcile pattern, scheduler.mjs:455-456, but
// internalized here since this seam must never propagate a thrown error to its callers).
export async function reconcileInboundEvents({ since = null, type = null, postId = null } = {}) {
  const clientId = boundClientId();
  let cursor = since;
  if (cursor == null) {
    try {
      const s = loadState();
      cursor = (s.inboundEventsCursor && typeof s.inboundEventsCursor === 'string') ? s.inboundEventsCursor : null;
    } catch { cursor = null; }
  }
  const cfg = readCloudConfig();
  if (cfg.workspaceId && cloudApiKey()) {
    try {
      const data = await getInboundEvents({ since: cursor });
      const rows = (data && Array.isArray(data.events)) ? data.events : [];
      const fresh = [];
      for (const r of rows) {
        const ev = normalizeInboundEvent(r);
        if (!ev) continue;
        if (ev.clientId !== clientId) continue; // defense-in-depth, mirrors :860
        fresh.push(ev);
      }
      if (fresh.length) {
        const s = loadState();
        const store = Array.isArray(s.inboundEvents) ? s.inboundEvents : [];
        const byId = new Map(store.map((e) => [e.eventId, e]));
        for (const ev of fresh) byId.set(ev.eventId, ev); // dedupe by eventId, newest pull wins
        s.inboundEvents = [...byId.values()]
          .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)) // newest ts first
          .slice(0, INBOUND_EVENTS_CAP);
        // Relationship-memory accretion (spec 49 R12): stamp the SENDER of each freshly-merged
        // inbound event as a 'they'-direction 'inbound' exchange. De-dupe rides the existing
        // eventId de-dupe: ref=eventId, so a re-merged event is the same exchange (idempotent).
        // Wrapped + non-throwing: this seam FAILS OPEN (below) and must never gain a throw here.
        try {
          for (const ev of fresh) {
            const a = ev.author || {};
            stampEngager(s, {
              lane: ev.platform, handle: a.handle || a.displayName || a.id,
              kind: 'inbound', ts: ev.ts, ref: ev.eventId, permalink: ev.permalink,
              direction: 'they', excerpt: ev.text,
            });
          }
        } catch { /* accretion never breaks the inbound merge */ }
        saveState();
      }
      const nextCursor = (data && typeof data.cursor === 'string' && data.cursor) ? data.cursor : null;
      if (nextCursor && nextCursor !== cursor) {
        try {
          const s2 = loadState();
          s2.inboundEventsCursor = nextCursor;
          saveState();
        } catch { /* cursor bookkeeping is best-effort */ }
      }
    } catch (e) {
      // Reached only for an UNEXPECTED failure (network_error/http_error): the
      // not_configured/no_api_key codes cloudFetch would otherwise throw are already
      // ruled out by the cfg check above, so anything here is worth a warn.
      logLine('warn', `cloud-client: inbound-events pull failed for ${clientId}: ${e.message}`);
    }
  }
  const store = Array.isArray(loadState().inboundEvents) ? loadState().inboundEvents : [];
  // state.json is already per-client (activeRoot()), so only this client's events are
  // ever merged in above - but re-assert the clientId defense filter on read too (belt
  // and suspenders, same discipline as the approval fences), plus the request's
  // optional type/postId narrowing.
  const events = store.filter((e) => e.clientId === clientId && (!type || e.type === type) && (!postId || e.postId === postId));
  return { ok: true, events };
}
