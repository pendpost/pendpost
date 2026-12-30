#!/usr/bin/env node
/**
 * x-social.mjs - direct X (Twitter) publishing, no third-party service.
 *
 * Fourth sibling of scripts/meta-social.mjs (Facebook + Instagram),
 * scripts/linkedin-social.mjs (LinkedIn company page) and scripts/yt-social.mjs
 * (YouTube): same zero-dep, plan-driven, publish-straight-from-the-local-render
 * pattern, with X's own auth + posting model.
 *
 * X has NO scheduling API (POST /2/tweets publishes immediately), exactly like
 * Instagram and LinkedIn - so entries are published at their due time by re-running
 * `publish-due` (driven by the scheduler tick / a one-time scheduled task).
 *
 * AUTH - two paths, auto-detected (X_ACCESS_TOKEN_SECRET is the discriminator):
 *
 *   OAuth 1.0a User Context (RECOMMENDED, zero browser): active whenever
 *   X_ACCESS_TOKEN_SECRET is set. Set X_API_KEY + X_API_SECRET (consumer key/secret)
 *   and a portal-generated X_ACCESS_TOKEN + X_ACCESS_TOKEN_SECRET (X dev portal ->
 *   your app -> Keys and tokens -> Access Token and Secret). No redirect, no consent
 *   screen - which sidesteps the ERR_TOO_MANY_REDIRECTS some apps hit on X's OAuth-2
 *   authorize endpoint. Every request is signed HMAC-SHA1 (see lib/x-oauth1.mjs),
 *   media uploads included (the v2 media endpoints accept OAuth 1.0a user context).
 *
 *   OAuth 2.0 with PKCE (fallback / for apps whose consent flow works): the access
 *   token is SHORT-LIVED (2h) and the refresh token ROTATES on every use, so
 *   `ensureFreshToken` refreshes before each run and persists BOTH the new access
 *   token AND the new refresh token atomically - dropping the rotated refresh token
 *   would brick the next run. Media uploads via the same v2 chunked media upload.
 *
 * ALL media uploads straight from the local render folder (post.path / plan.folder +
 * post.file), byte-for-byte in HD, via X's chunked media upload (initialize /
 * append / finalize / status). No hosting layer, no Cloudinary.
 *
 * Tweet text comes from post.xCaption (capped at the account's post limit: 280, or 25,000 with long posts) and falls back to post.caption
 * when xCaption is unset - the additive per-platform override pattern LinkedIn uses
 * for liDescription. A video post is type 'video' (xCaption + the render); a text-only
 * tweet is type 'text' (xCaption / caption, no media).
 *
 * Source of truth: a post-plan.json (see data/plans/<campaign>/post-plan.json).
 *
 * Commands:
 *   auth         [--client-id X --client-secret Y] [--port 8087]   one-time OAuth-2-PKCE ceremony (localhost redirect)
 *   refresh                                                        force a token refresh (verifies the rotating-refresh chain)
 *   validate     --plan <post-plan.json> [--only <postId>]         side-effect-free: confirm auth + preview the tweet text, never posts
 *   publish-due  --plan <post-plan.json> [--only <postId>] [--dry-run]   publish any due X entry
 *   status       --plan <post-plan.json>                           list X plan entries + live tweet state
 *   verify       --plan <post-plan.json> [--only <postId>]         read-only liveness (verify_post / verifySweep)
 *   insights     --plan <post-plan.json> [--only <postId>]         read-only public_metrics
 *   probe                                                          read-only health probe (GET /2/users/me) for the health bar
 *   delete       --id <tweetId>                                    delete a tweet (cleanup)
 *
 * Credentials live in the gitignored .env (same convention as the siblings).
 *   OAuth 2.0 PKCE: X_CLIENT_ID, X_CLIENT_SECRET, X_ACCESS_TOKEN, X_REFRESH_TOKEN,
 *                   X_TOKEN_EXPIRES_AT (epoch ms), X_REDIRECT_URI (default
 *                   http://localhost:8087/callback).
 *   OAuth 1.0a:     X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET.
 *   X_HANDLE (the @handle, for permalinks/public URL) is an optional env override.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveMode, isMockableCommand } from '../lib/mode.mjs';
import { enforceCeremonyClient } from '../lib/cli-client.mjs';
import { handOffAfterCeremony } from '../lib/cli-cloud-handoff.mjs';
import { resolveCredential } from '../lib/cli-prompt.mjs';
import { holdStops, recordAttempt } from '../lib/publish-hold.mjs';
import { sendBlind } from '../lib/lost-answer.mjs';
import { measurableInsightsPosts } from '../lib/insights-window.mjs';
import { runMockCommand } from '../lib/drivers/mock-driver.mjs';
import { isPollPost, pollOptions, pollDurationMinutes, pollBlocker, pollBlockRow, POLL_LANE_LIMITS } from '../lib/poll.mjs';
import { isCarouselPost, carouselItems, carouselBlocker, carouselBlockRow } from '../lib/carousel.mjs';
import { avSyncBlocker, avSyncBlockRow } from '../lib/assets.mjs';
import { oauth1Header } from '../lib/x-oauth1.mjs';
import { xWeightedLength, xPostLimit } from '../lib/x-text.mjs';
import { loadState, xSubscriptionType } from '../lib/state.mjs';
import { envPath, describeFetchFailure, isFetchFailure } from '../lib/util.mjs';
import { effectiveLaneText } from '../lib/capabilities.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The .env lives in the ACTIVE client subtree, resolved by the shared envPath()
// (lib/util.mjs -> activeRoot()): when the app spawns us it sets PENDPOST_ROOT to
// that client root; a bare CLI run resolves the active client from data/clients.json.
// Either way we read/write the SAME file the app reads - no orphan repo-root .env.
const ENV_PATH = envPath();

const API = 'https://api.twitter.com/2';
// v1.1 account endpoints for profile editing (same OAuth 1.0a context as posting;
// no v2 equivalent exists). update_profile takes signed query params;
// update_profile_image/_banner take a multipart binary (field excluded from the signature).
const ACCOUNT_V11 = 'https://api.twitter.com/1.1/account';
const AUTH_URL = 'https://twitter.com/i/oauth2/authorize';
const TOKEN_URL = 'https://api.twitter.com/2/oauth2/token';
// media.write is required for the v2 chunked media upload used by video posts.
// dm.read/like.read/follows.read/dm.write widen the token for the inbound-reply
// round-trip (spec 23): dm.write sends the operator's DM answer to a message event,
// and the read scopes let the cloud webhook receiver see the events being answered.
const SCOPES = 'tweet.read tweet.write users.read media.write offline.access dm.read like.read follows.read dm.write';
const DEFAULT_PORT = 8087;
const DEFAULT_REDIRECT = 'http://localhost:8087/callback';
// The SAME counter as the readiness validator (lib/x-text.mjs): URLs count 23,
// emoji and CJK count 2, so a tweet approved as fitting is never refused here.
// The limit is per account: 25,000 when the last health probe saw a subscription with
// long posts (state.health.x.subscriptionType, the same cache the preflight reads),
// else 280. No extra API call here: if the cache is stale and X refuses the post, that
// refusal lands as a structured ok:false row like any other publish error.
function tweetLimit() {
  try { return xPostLimit(xSubscriptionType(loadState())); } catch { return xPostLimit(null); }
}
const LIMIT_WHY = (limit) => (limit > 280 ? `X caps this account's posts at ${limit}` : `X caps posts at ${limit} without a subscription that includes long posts`);
// Refresh when the access token expires within this window (it lasts ~2h).
const REFRESH_BUFFER_MS = 10 * 60 * 1000;
// Per-part chunk for the chunked media upload (X caps a part at 5 MB).
const CHUNK_BYTES = 4 * 1024 * 1024;

// redirect uri is a constant overridable by env (mirrors yt-social hardcoding its redirect).
const redirectUri = () => readEnv('X_REDIRECT_URI') || DEFAULT_REDIRECT;

// ---------- env helpers (same shape as the sibling engines) ----------

function readEnvRaw() {
  return fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
}

function readEnv(name) {
  const m = readEnvRaw().match(new RegExp(`^${name}=(.+)$`, 'm'));
  return m ? m[1].trim() : null;
}

function writeEnv(vars) {
  let raw = readEnvRaw();
  for (const [k, v] of Object.entries(vars)) {
    if (v == null) continue;
    // function replacer: token values may contain '$' which is special in a string replacement.
    if (new RegExp(`^${k}=`, 'm').test(raw)) {
      raw = raw.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${v}`);
    } else {
      raw += `${raw.endsWith('\n') || raw === '' ? '' : '\n'}${k}=${v}\n`;
    }
  }
  // Atomic + 0600: a crash mid-write must never truncate the secret-bearing .env.
  const tmp = `${ENV_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, ENV_PATH);
}

function requireEnv(name) {
  const v = readEnv(name);
  if (!v) {
    console.error(`[err] ${name} missing in .env - run 'node scripts/x-social.mjs auth' first.`);
    process.exit(1);
  }
  return v;
}

function tokenTail(t) {
  return t ? `...${t.slice(-6)} (length ${t.length})` : '(none)';
}

// X is a confidential client (it has a client secret), so token-endpoint calls
// authenticate with HTTP Basic client_id:client_secret.
function basicAuthHeader() {
  const id = requireEnv('X_CLIENT_ID');
  const secret = requireEnv('X_CLIENT_SECRET');
  return `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
}

// ---------- OAuth 1.0a (HMAC-SHA1) user-context signing ----------
//
// The RECOMMENDED zero-browser auth path: a portal-generated API key/secret +
// Access Token/Secret needs NO browser redirect, and POST /2/tweets + the v1.1
// chunked media upload both accept OAuth 1.0a User Context. Active whenever
// X_ACCESS_TOKEN_SECRET is set (the discriminator OAuth-2 never has). The signing
// math lives in lib/x-oauth1.mjs (verified offline against X's documented example
// in test/x-oauth1-signing.test.mjs).

const OAUTH1_TOKEN = '__oauth1__';

function oauth1Creds() {
  const consumerKey = readEnv('X_API_KEY');
  const consumerSecret = readEnv('X_API_SECRET');
  const token = readEnv('X_ACCESS_TOKEN');
  const tokenSecret = readEnv('X_ACCESS_TOKEN_SECRET');
  if (consumerKey && consumerSecret && token && tokenSecret) return { consumerKey, consumerSecret, token, tokenSecret };
  return null;
}

// ---------- oauth 2.0 + PKCE / token freshness ----------

async function tokenExchange(params, { auth } = {}) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(auth ? { Authorization: auth } : {}),
    },
    body: new URLSearchParams(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    throw new Error(`OAuth ${params.grant_type}: HTTP ${res.status} ${data.error || ''} - ${data.error_description || JSON.stringify(data)}`);
  }
  return data;
}

// X ROTATES the refresh token on every refresh, so we ALWAYS persist the new one
// when present - losing it bricks the next run.
function persistTokens(data) {
  const vars = {
    X_ACCESS_TOKEN: data.access_token,
    X_TOKEN_EXPIRES_AT: String(Date.now() + (Number(data.expires_in) || 0) * 1000),
  };
  if (data.refresh_token) vars.X_REFRESH_TOKEN = data.refresh_token;
  writeEnv(vars);
  return vars;
}

// Returns a valid access token, refreshing (and persisting the rotated refresh
// token) if the current one expires within REFRESH_BUFFER_MS. Throws (never
// process.exit) so main().catch can emit the --json failure envelope and the
// probe path can catch.
async function ensureFreshToken({ force = false } = {}) {
  // OAuth 1.0a mode: portal tokens are long-lived (no expiry/refresh). Return a
  // sentinel so callers stay uniform; api()/mediaCall sign with oauth1Creds().
  if (oauth1Creds()) return OAUTH1_TOKEN;
  const token = readEnv('X_ACCESS_TOKEN');
  const expiresAt = Number(readEnv('X_TOKEN_EXPIRES_AT') || 0);
  if (!token && !readEnv('X_REFRESH_TOKEN')) {
    throw new Error("No X_ACCESS_TOKEN/X_REFRESH_TOKEN - run 'node scripts/x-social.mjs auth' first.");
  }
  if (token && !force && expiresAt - Date.now() > REFRESH_BUFFER_MS) return token;

  const refreshToken = readEnv('X_REFRESH_TOKEN');
  if (!refreshToken) {
    if (token && !force && expiresAt > Date.now()) return token;
    throw new Error("X access token expired and no refresh token is stored - re-run 'node scripts/x-social.mjs auth'.");
  }

  console.log('[info] Refreshing X access token...');
  let data;
  try {
    data = await tokenExchange(
      { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: requireEnv('X_CLIENT_ID') },
      { auth: basicAuthHeader() },
    );
  } catch (err) {
    // Offline (DarkWake, no network) is not an expired refresh token: say we could not reach
    // X, with the cause, so neither the insights sweep nor the publish hold reads it as a
    // sign-in problem.
    if (isFetchFailure(err)) throw new Error(`X could not reach X to renew access: ${describeFetchFailure(err)}`);
    throw new Error(`X token refresh failed (${err.message}). The refresh token likely expired or was rotated out - re-run 'node scripts/x-social.mjs auth'.`);
  }
  const vars = persistTokens(data);
  console.log(`[ok] Token refreshed ${tokenTail(data.access_token)}, expires ${new Date(Number(vars.X_TOKEN_EXPIRES_AT)).toLocaleString('en-US')}.`);
  return data.access_token;
}

// ---------- v2 REST helper (JSON) ----------

async function api(method, pathname, { query, body, token } = {}) {
  // pathname is a v2-relative path (e.g. /tweets) OR an absolute https URL (the
  // v1.1 account/* profile endpoints, which have no v2 equivalent).
  const url = new URL(/^https?:\/\//.test(pathname) ? pathname : `${API}${pathname}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const o1 = oauth1Creds();
  // OAuth 1.0a signs query params (JSON body is not signed); OAuth 2.0 sends Bearer.
  const headers = {
    Authorization: o1 ? oauth1Header(method, `${url.origin}${url.pathname}`, query || {}, o1) : `Bearer ${token}`,
  };
  let payload;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const detail = data.detail || data.title || (data.errors && data.errors[0]?.message) || text || '';
    // Attach the HTTP status + v1.1 error code so callers (e.g. the profile
    // access-tier probe) can distinguish tier/permission (403 + 453/87/220) from
    // auth (401 + 32/89) without re-parsing the message string.
    const err = new Error(`X ${method} ${pathname}: HTTP ${res.status} - ${detail}`);
    err.status = res.status;
    err.xCode = (data.errors && data.errors[0]?.code) ?? null;
    throw err;
  }
  return data;
}

// ---------- chunked media upload (straight from local disk, HD byte-for-byte) ----------
//
// X's current upload protocol (docs.x.com/x-api/media/quickstart/media-upload-chunked):
//   POST /2/media/upload/initialize      JSON { media_type, total_bytes, media_category }
//   POST /2/media/upload/{id}/append     multipart { segment_index, media } per chunk
//   POST /2/media/upload/{id}/finalize   no body
//   GET  /2/media/upload?command=STATUS&media_id={id}   while processing_info is pending
// The old command-style protocol (command=INIT|APPEND|FINALIZE posted to
// /2/media/upload) is retired: X answers it with "HTTP 400 - One or more parameters
// to your request was invalid." (seen 19.11.2026; last successful media post was
// 23.08.2026). The v1.1 upload.twitter.com endpoint is retired too, so BOTH auth
// modes use the v2 endpoints: OAuth 2.0 sends the Bearer token (scope media.write),
// OAuth 1.0a signs the request (X's OpenAPI lists the UserToken scheme on every media
// endpoint). A JSON or multipart body never enters the OAuth 1.0a signature; the
// status GET's query params do.

const MEDIA_API = 'https://api.x.com/2/media';

// Test seam: the status poll waits check_after_secs between polls; tests shrink it.
let pollWaitMs = (secs) => Math.max(1, secs) * 1000;
export function setPollWaitForTests(fn) { pollWaitMs = fn; }

function mediaCategoryFor(localPath) {
  if (/\.webm$/i.test(localPath)) return { category: 'tweet_video', mime: 'video/webm', kind: 'video' };
  if (/\.(mp4|mov|m4v)$/i.test(localPath)) return { category: 'tweet_video', mime: /\.mov$/i.test(localPath) ? 'video/quicktime' : 'video/mp4', kind: 'video' };
  if (/\.gif$/i.test(localPath)) return { category: 'tweet_gif', mime: 'image/gif', kind: 'GIF' };
  if (/\.png$/i.test(localPath)) return { category: 'tweet_image', mime: 'image/png', kind: 'image' };
  if (/\.webp$/i.test(localPath)) return { category: 'tweet_image', mime: 'image/webp', kind: 'image' };
  return { category: 'tweet_image', mime: 'image/jpeg', kind: 'image' };
}

function readMediaId(data) {
  return data?.data?.id || data?.media_id_string || data?.id || null;
}

// The detail X sends with a refusal: v2 problem JSON (detail/title/errors[]) or text.
function xErrorDetail(data, text) {
  return data?.detail || data?.title || (data?.errors && (data.errors[0]?.message || data.errors[0]?.detail)) || text || '';
}

// One media API call. `json` sends a JSON body, `form` a multipart body, neither sends
// none. Throws an Error carrying .status and .detail (X's own words) on a non-2xx.
async function mediaCall(method, url, { query = null, json, form, token } = {}) {
  const u = new URL(url);
  if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v));
  const o1 = oauth1Creds();
  const headers = { Authorization: o1 ? oauth1Header(method, `${u.origin}${u.pathname}`, query || {}, o1) : `Bearer ${token}` };
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form !== undefined) body = form;
  const res = await fetch(u, { method, headers, body });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const detail = String(xErrorDetail(data, text)).slice(0, 500);
    const err = new Error(`HTTP ${res.status} - ${detail}`);
    err.status = res.status;
    err.detail = detail;
    throw err;
  }
  return data;
}

// The statuses where X refused the media itself (or our request for it), as opposed to
// the credential (401/403), the plan's credits (402), a rate limit (429) or an outage
// (5xx): those keep their own codes and wording downstream.
const UPLOAD_REFUSAL_STATUS = new Set([400, 413, 415, 422]);

// Wrap a failed upload step so the attempt says WHICH upload broke and at which step,
// e.g. "X media upload failed at initialize for image 2 of 4: HTTP 400 - One or more
// parameters to your request was invalid." The HTTP status stays in the message (the
// scheduler's transient / credential / credits checks read it) and on err.status.
function uploadStageError(err, step, label) {
  const what = `${label.kind} ${label.index} of ${label.total}`;
  const inner = err?.status ? err.message : String(err?.message || err);
  const wrapped = new Error(`X media upload failed at ${step} for ${what}: ${inner}`);
  wrapped.status = err?.status ?? null;
  wrapped.detail = err?.detail ?? null;
  wrapped.mediaUpload = { step, kind: label.kind, index: label.index, total: label.total };
  wrapped.cause = err;
  return wrapped;
}

// ---------- alt-text (spec 21) ----------
//
// Sets the accessibility/SEO alt-text on an already-finalized media object via
// POST /2/media/metadata { id, metadata: { alt_text: { text } } } (both auth modes;
// the v1.1 media/metadata/create.json endpoint is retired). Fail-soft by design: the
// caller never lets a metadata failure block the tweet itself.
async function setMediaAltText(mediaId, altText, token) {
  const truncated = String(altText).slice(0, 1000);
  try {
    await mediaCall('POST', `${MEDIA_API}/metadata`, { json: { id: String(mediaId), metadata: { alt_text: { text: truncated } } }, token });
  } catch (err) {
    throw new Error(`X media metadata: ${err.message}`);
  }
}

// Upload one local file and return its media id. `label` names it in an error
// ({ kind, index, total }, e.g. image 2 of 4); it defaults to the file's own kind, 1 of 1.
async function uploadMedia(localPath, token, altText = null, postId = null, label = null) {
  const buf = fs.readFileSync(localPath);
  const totalBytes = buf.length;
  const { category, mime, kind } = mediaCategoryFor(localPath);
  const tag = { kind, index: 1, total: 1, ...(label || {}) };
  console.log(`[info]   media initialize (${category}, ${(totalBytes / 1e6).toFixed(1)} MB)...`);

  let step = 'initialize';
  let mediaId = null;
  try {
    const init = await mediaCall('POST', `${MEDIA_API}/upload/initialize`, {
      json: { media_type: mime, total_bytes: totalBytes, media_category: category },
      token,
    });
    mediaId = readMediaId(init);
    if (!mediaId) throw new Error(`initialize returned no media id: ${JSON.stringify(init).slice(0, 200)}`);

    // APPEND (chunked, multipart: raw bytes in `media`, 0-based segment_index)
    step = 'append';
    const parts = Math.ceil(totalBytes / CHUNK_BYTES) || 1;
    for (let i = 0; i < parts; i++) {
      const slice = buf.subarray(i * CHUNK_BYTES, Math.min((i + 1) * CHUNK_BYTES, totalBytes));
      const form = new FormData();
      form.append('segment_index', String(i));
      form.append('media', new Blob([slice], { type: mime }), path.basename(localPath));
      await mediaCall('POST', `${MEDIA_API}/upload/${encodeURIComponent(mediaId)}/append`, { form, token });
      console.log(`[info]   part ${i + 1}/${parts} uploaded (${(slice.length / 1e6).toFixed(1)} MB).`);
    }

    step = 'finalize';
    const fin = await mediaCall('POST', `${MEDIA_API}/upload/${encodeURIComponent(mediaId)}/finalize`, { token });
    const proc = fin?.data?.processing_info || fin?.processing_info;
    if (proc && proc.state && proc.state !== 'succeeded') {
      step = 'processing';
      await pollMediaStatus(mediaId, token, proc.check_after_secs || 5);
    }
  } catch (err) {
    throw uploadStageError(err, step, tag);
  }
  console.log(`[ok]   media ready (${mediaId}).`);
  // Spec 21: alt-text is additive + fail-soft - a metadata failure never blocks
  // the tweet itself (the tweet still posts with no alt-text; the operator sees
  // a structured set-alt result row instead of a silent gap).
  if (altText) {
    try {
      await setMediaAltText(mediaId, altText, token);
      console.log('[ok]   alt-text set on media.');
    } catch (err) {
      console.error(`[warn] alt-text failed for media ${mediaId} - ${err.message}`);
      RUN.results.push({ postId, platform: 'x', action: 'set-alt', ok: false, errorMessage: String(err.message).slice(0, 300) });
    }
  }
  return mediaId;
}

async function pollMediaStatus(mediaId, token, firstWaitSecs, timeoutMs = 5 * 60 * 1000) {
  const start = Date.now();
  let wait = firstWaitSecs;
  for (;;) {
    await new Promise((r) => setTimeout(r, pollWaitMs(wait)));
    const data = await mediaCall('GET', `${MEDIA_API}/upload`, { query: { command: 'STATUS', media_id: String(mediaId) }, token });
    const proc = data?.data?.processing_info || data?.processing_info || {};
    // X: "A result without processing_info is ready to use."
    if (!proc.state || proc.state === 'succeeded') return;
    if (proc.state === 'failed') {
      const err = new Error(`HTTP 400 - media processing failed: ${proc.error?.message || 'unknown'}`);
      err.status = 400;
      err.detail = proc.error?.message || 'media processing failed';
      throw err;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`media ${mediaId} not ready after ${timeoutMs / 1000}s (state: ${proc.state || '?'}).`);
    wait = proc.check_after_secs || 5;
  }
}

// ---------- tweet creation ----------

async function createTweet(text, mediaId, token, replyToTweetId = null, replySettings = null, poll = null, mediaIds = null) {
  const body = { text };
  // Spec 05: a carousel tweet carries up to 4 media_ids (mediaIds) - the multi-media
  // path; a single video/image tweet carries the one mediaId. Mutually exclusive.
  if (Array.isArray(mediaIds) && mediaIds.length) body.media = { media_ids: mediaIds.map(String) };
  else if (mediaId) body.media = { media_ids: [String(mediaId)] };
  // Spec 10: a native poll (poll.options 2..4, poll.duration_minutes 5..10080). A
  // poll tweet carries no media (the two are mutually exclusive on X).
  if (poll) body.poll = { options: poll.options, duration_minutes: poll.durationMinutes };
  if (replyToTweetId) body.reply = { in_reply_to_tweet_id: String(replyToTweetId) };
  // Spec 25: who may reply (an interaction/comment control) - X has NO paid-
  // partnership/branded-content create param (not API-exposed, UI-only); unset
  // keeps X's own default (everyone), byte-identical to today.
  if (replySettings) body.reply_settings = replySettings;
  const data = await api('POST', '/tweets', { body, token });
  const id = data?.data?.id;
  if (!id) throw new Error(`create tweet returned no id: ${JSON.stringify(data).slice(0, 200)}`);
  return id;
}

// ---------- plan helpers (same shape as the sibling engines) ----------

function loadPlan(planPath) {
  const abs = path.resolve(planPath);
  return { abs, plan: JSON.parse(fs.readFileSync(abs, 'utf8')) };
}

// Engine-owned fields; everything else (caption, xCaption, schedule, approval,
// cover) belongs to the owner/pendpost and must survive concurrent edits.
const ENGINE_OWNED_FIELDS = ['fbPostId', 'fbReelId', 'igMediaId', 'liPostId', 'ytVideoId', 'xPostId', 'status', 'postedAt', 'attempts', 'publishHold', 'publishRetry', 'radarReplyState', 'radarFollowup'];

// mkdir lockfile next to the plan: retry 5x200ms, steal when stale (>15 min).
async function withPlanLock(abs, fn) {
  const lockDir = `${abs}.lock.d`;
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let ageMs = 0;
      try { ageMs = Date.now() - fs.statSync(lockDir).mtimeMs; } catch { continue; }
      if (ageMs > 15 * 60 * 1000) {
        try { fs.rmdirSync(lockDir); } catch { /* racing steal */ }
        continue;
      }
      if (i >= 5) throw new Error(`plan lock busy: ${lockDir}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(lockDir); } catch { /* already released */ }
  }
}

// Atomic field-merge save: under the lock, re-read the CURRENT file and copy
// only engine-owned fields of the touched posts onto it - a concurrent pendpost
// caption/cover edit is never lost. tmp+rename = no partial writes.
async function savePlan(abs, plan, touchedIds = null) {
  await withPlanLock(abs, () => {
    let out = plan;
    if (Array.isArray(touchedIds)) {
      try {
        const disk = JSON.parse(fs.readFileSync(abs, 'utf8'));
        for (const id of touchedIds) {
          const mem = (plan.posts || []).find((p) => p.id === id);
          const target = (disk.posts || []).find((p) => p.id === id);
          if (!mem || !target) continue;
          for (const f of ENGINE_OWNED_FIELDS) {
            if (mem[f] !== undefined) target[f] = mem[f];
          }
        }
        out = disk;
      } catch { /* unreadable disk copy - fall back to the in-memory plan */ }
    }
    const tmp = `${abs}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
    fs.renameSync(tmp, abs);
  });
}

function appendAttempt(post, entry) {
  // Shared recorder (lib/publish-hold.mjs): trims the attempts tail and maintains
  // the publishHold failure cap - the local mirror of the cloud re-fire cap.
  recordAttempt(post, entry);
}

// Machine-readable run envelope for --json mode (consumed by the scheduler).
const RUN = { results: [] };
let JSON_MODE = false;
let ACTOR = 'cli';

function resolveMediaPath(plan, post) {
  // Relative paths anchor at the workspace root (PENDPOST_ROOT), NOT process.cwd():
  // the lib spawns engines with cwd=repo root + PENDPOST_ROOT=activeRoot(), so a
  // multi-client tenant's data/media/<f> must resolve under its own subtree.
  const root = process.env.PENDPOST_ROOT ? path.resolve(process.env.PENDPOST_ROOT) : path.resolve(__dirname, '..');
  if (post.path) {
    const abs = path.isAbsolute(post.path) ? post.path : path.resolve(root, post.path);
    if (fs.existsSync(abs)) return abs;
  }
  if (post.file) {
    const rel = path.join(plan.folder || '', post.file);
    const abs = path.isAbsolute(rel) ? rel : path.resolve(root, rel);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

const isX = (post) => (post.platforms || []).includes('x');
const isTextPost = (post) => post.type === 'text';
// Tweet text: the per-platform xCaption override (capped at the account's post limit) falls back to the
// shared caption - same additive pattern LinkedIn uses for liDescription.
const tweetText = (post) => effectiveLaneText(post, 'x');

// ---------- commands ----------

async function cmdAuth(args) {
  console.log(`[info] Connecting X - credentials will be written to ${ENV_PATH}`);
  const clientId = await resolveCredential({ value: args['client-id'] || readEnv('X_CLIENT_ID'), hint: 'Paste your X OAuth 2.0 Client ID (X developer app > Keys and tokens): ' });
  const clientSecret = await resolveCredential({ value: args['client-secret'] || readEnv('X_CLIENT_SECRET'), secret: true, hint: 'Paste your X OAuth 2.0 Client secret (hidden; Keys and tokens): ' });
  if (!clientId || !clientSecret) {
    console.error('[err] Need --client-id and --client-secret (X developer app -> Keys and tokens -> OAuth 2.0 Client ID and Secret) on first run, or set X_CLIENT_ID / X_CLIENT_SECRET in .env. (Tip: OAuth 1.0a needs no browser - set X_API_KEY/X_API_SECRET/X_ACCESS_TOKEN/X_ACCESS_TOKEN_SECRET in .env instead and skip this ceremony.)');
    process.exit(2);
  }
  writeEnv({ X_CLIENT_ID: clientId, X_CLIENT_SECRET: clientSecret });

  const port = Number(args.port || DEFAULT_PORT);
  const redirect = `http://localhost:${port}/callback`;
  const state = crypto.randomUUID();
  // PKCE: a high-entropy verifier and its S256 challenge.
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const authUrl = `${AUTH_URL}?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  }).toString()}`;

  console.log(`\n[action] Confirm ${redirect} is a Callback URI in the X app (User authentication settings, OAuth 2.0, Web App / Confidential client), then approve the consent screen.`);
  console.log('[action] Opening the consent screen. If it does not open, paste this URL into your browser:\n');
  console.log(`  ${authUrl}\n`);

  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') { res.writeHead(404); res.end('not found'); return; }
      const error = u.searchParams.get('error');
      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<h2>Authorization denied: ${error}</h2><p>${u.searchParams.get('error_description') || ''}</p>`);
        server.close();
        reject(new Error(`Authorization denied: ${error} - ${u.searchParams.get('error_description') || ''}`));
        return;
      }
      const code = u.searchParams.get('code');
      if (!code) { res.writeHead(400); res.end('missing code'); return; }
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400); res.end('state mismatch');
        server.close();
        reject(new Error('OAuth state mismatch - possible CSRF; aborted.'));
        return;
      }
      try {
        const data = await tokenExchange(
          { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: codeVerifier, client_id: clientId },
          { auth: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` },
        );
        const vars = persistTokens(data);
        // Resolve + store the authed @handle (for permalinks/public URL). Best-effort.
        try {
          const me = await api('GET', '/users/me', { token: data.access_token });
          if (me?.data?.username) writeEnv({ X_HANDLE: me.data.username });
        } catch { /* non-fatal: permalinks fall back to the handle-less i/web form */ }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h2>pendpost: X connected.</h2><p>You can close this tab and return to the terminal.</p>');
        const exp = new Date(Number(vars.X_TOKEN_EXPIRES_AT)).toLocaleString('en-US');
        console.log(`\n[ok] Access token stored ${tokenTail(data.access_token)}, expires ${exp}.`);
        console.log(`[ok] Refresh token ${data.refresh_token ? 'stored - rotating-refresh enabled (offline.access granted).' : 'NOT issued - offline.access scope is missing; add it and re-auth.'}`);
        console.log(`[ok] Scopes granted: ${data.scope || SCOPES}`);
        server.close();
        resolve();
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html' });
        res.end(`<h2>Token exchange failed</h2><pre>${err.message}</pre>`);
        server.close();
        reject(err);
      }
    });
    server.on('error', reject);
    server.listen(port, () => {
      execFile('open', [authUrl], () => {}); // best-effort browser open on macOS (no shell -> no injection)
      console.log(`[info] Waiting for the X consent redirect on ${redirect} ...`);
    });
  });
  console.log('[done] auth complete.');
}

async function cmdRefresh() {
  // OAuth 1.0a tokens are long-lived portal credentials - nothing to refresh.
  if (oauth1Creds()) {
    console.log('[info] OAuth 1.0a mode (X_ACCESS_TOKEN_SECRET set) - tokens are long-lived portal credentials; no refresh needed.');
    return;
  }
  const token = await ensureFreshToken({ force: true });
  console.log(`[ok] Access token ${tokenTail(token)}, expires ${new Date(Number(readEnv('X_TOKEN_EXPIRES_AT'))).toLocaleString('en-US')}.`);
}

async function cmdValidate(args) {
  const { plan } = loadPlan(args.plan);
  const token = await ensureFreshToken();
  console.log('================ VALIDATION ONLY - NOTHING WILL BE PUBLISHED ================');
  try {
    const me = await api('GET', '/users/me', { token });
    console.log(`[ok] Token valid - authenticated as @${me?.data?.username || '?'}.`);
  } catch (err) {
    console.log(`[warn] /users/me check failed (${err.message}). Continuing to caption preview.`);
  }
  const targets = (plan.posts || []).filter((p) => isX(p) && (!args.only || p.id === args.only));
  if (!targets.length) { console.log('[warn] No X entries match.'); return; }
  for (const post of targets) {
    console.log(`\n----- ${post.id} -----`);
    const text = tweetText(post);
    const len = xWeightedLength(text);
    const TWEET_LIMIT = tweetLimit();
    const overLimit = len > TWEET_LIMIT;
    console.log(`[preview] type:    ${post.type}`);
    console.log(`[preview] text (${len}/${TWEET_LIMIT}${overLimit ? ' - OVER LIMIT' : ''}):`);
    console.log(text);
    if (!isTextPost(post)) {
      const mediaPath = resolveMediaPath(plan, post);
      if (!mediaPath) console.log(`[warn] media not found (${post.path || post.file}) - a video tweet needs a local render.`);
      else console.log(`[preview] media:   ${path.basename(mediaPath)} (${(fs.statSync(mediaPath).size / 1e6).toFixed(1)} MB)`);
    }
    if (overLimit) console.log(`[warn] ${post.id}: text is ${len} chars - X caps at ${TWEET_LIMIT}. Set a shorter xCaption.`);
  }
  console.log('\n================ VALIDATION COMPLETE - review the text, then approve publishing. ================');
}

async function cmdPublishDue(args) {
  const { abs, plan } = loadPlan(args.plan);
  const token = await ensureFreshToken();
  const now = Date.now();
  let published = 0;
  const TWEET_LIMIT = tweetLimit();

  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (!isX(post)) continue;
    if (post.executionMode !== 'fully-scheduled') continue;
    if (post.status !== 'planned') continue;
    if (post.xPostId) continue; // out already; the post is still open for another network
    // Publish hold (lib/publish-hold.mjs): the failure cap is spent - never re-fire on
    // its own. Backstop for direct CLI runs; the scheduler's lanesOwed already drops a
    // held post from the fire loop. Reschedule or edit clears the hold.
    if (holdStops(post, 'x')) {
      console.log(`[skip] ${post.id}: publish hold after repeated failures (${post.publishHold.code ?? post.publishHold.message ?? 'unknown'}) - reschedule or edit the post to retry.`);
      continue;
    }
    // Fail-closed approval (SS-01): missing field = draft = never publish.
    if ((post.approval || 'draft') !== 'approved') {
      console.log(`[skip] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish.`);
      continue;
    }
    const dueMs = Date.parse(post.scheduledAt);
    if (Number.isNaN(dueMs) || dueMs > now) continue;

    // Spec 45: a Radar reply-to-external post REPLIES to the signal's tweet id instead of
    // creating a NEW tweet. It reached here only after a DISTINCT human approved it (the
    // approval gate above + no-self-approval; X is absent from RADAR_AUTO_REPLY_LANES, so it
    // is NEVER auto-posted - a public reply to a stranger is always human-gated). Fail-closed:
    // a gone/404 tweet => radar_target_gone (TERMINAL - lanesOwed stops owing the lane, so no
    // re-fire against a dead tweet), 401/403 => needs_scope, anything else => engine_failure.
    // Mirrors scripts/reddit-social.mjs cmdPublishDue's radar branch EXACTLY.
    if (post.radarReplyTo) {
      const rr = post.radarReplyTo;
      // WRONG-TARGET guard: fire ONLY when the reply's source is this lane. A source<->platform
      // mismatch is rejected at create (validateFieldValues); this is the fire-time backstop.
      if (rr.source !== 'x') { RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: `radarReplyTo.source '${rr.source}' does not match the x lane` }); continue; }
      const body = tweetText(post);
      if (!body) { RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: 'radar reply needs a caption' }); continue; }
      const bodyLen = xWeightedLength(body);
      if (bodyLen > TWEET_LIMIT) { RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: `radar reply is ${bodyLen} chars as X counts them (> ${TWEET_LIMIT})` }); continue; }
      if (args['dry-run']) { console.log(`[dry] ${post.id}: would reply to tweet ${rr.externalId} (${body.length} chars).`); continue; }
      try {
        // createTweet sets body.reply = { in_reply_to_tweet_id } from its 4th arg - the signal's
        // externalId IS the parent tweet id. No media, no reply_settings on a radar reply.
        const tweetId = await sendBlind({ abs, post, lane: 'x', idField: 'xPostId', call: () => createTweet(body, null, token, String(rr.externalId)) });
        post.xPostId = tweetId;
        post.status = 'posted';
        post.postedAt = new Date(now).toISOString();
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'x', action: 'publish', ok: true, errorCode: null, errorMessage: null, lateMin: 0, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: true, id: tweetId, radarReply: rr.externalId });
        console.log(`[ok] ${post.id}: replied on X to ${rr.externalId} (${tweetId}).`);
        published += 1;
      } catch (err) {
        const status = err && err.status;
        const gone = status === 404; // a deleted/unavailable parent tweet - TERMINAL, never re-fired
        const code = gone ? 'radar_target_gone' : ((status === 401 || status === 403) ? 'needs_scope' : err.publishCode || 'engine_failure');
        if (gone) post.radarReplyState = 'target_gone';
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'x', action: 'publish', ok: false, errorCode: code, errorMessage: String(err.message || err).slice(0, 300), lateMin: 0, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: code, errorMessage: String(err.message || err).slice(0, 300) });
      }
      continue;
    }

    const text = tweetText(post);
    // A skip without a RUN.results row is invisible to the scheduler (an ok
    // envelope with zero rows reads as success), so both refusals are structured.
    if (!text) {
      console.log(`[warn] ${post.id}: due but no tweet text (xCaption/caption) - skipping.`);
      RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: 'no tweet text (set xCaption or caption)' });
      continue;
    }
    const textLen = xWeightedLength(text);
    if (textLen > TWEET_LIMIT) {
      console.log(`[warn] ${post.id}: text is ${textLen} chars as X counts them (> ${TWEET_LIMIT}) - set a shorter xCaption; skipping.`);
      RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'invalid_input', errorMessage: `tweet is ${textLen} chars as X counts them (URLs 23, emoji 2) - ${LIMIT_WHY(TWEET_LIMIT)}. Shorten the caption or split it into a thread.` });
      continue;
    }

    const lateMin = Math.round((now - dueMs) / 60000);
    if (lateMin > 15) console.log(`[warn] ${post.id}: publishing ${lateMin} min late (catch-up).`);

    const textPost = isTextPost(post);
    // Spec 10: a native poll tweet (poll.options 2..4, duration 5..10080 min). No media.
    const pollPost = isPollPost(post);
    if (pollPost) {
      const blocker = pollBlocker(post, text, POLL_LANE_LIMITS.x);
      if (blocker) {
        console.log(`[warn] ${post.id}: ${blocker} - skipping.`);
        RUN.results.push(pollBlockRow(post, 'x', blocker));
        continue;
      }
    }
    // Spec 05: a native carousel tweet - 2..4 media (images XOR video, X's mix rule). No
    // single mediaPath; each slide uploads via the same chunked flow. Fail-closed BEFORE
    // any upload (count/cap/mix + slides-on-disk) so no half-posted media set is created.
    const carouselPost = isCarouselPost(post);
    let carouselPaths = [];
    if (carouselPost) {
      carouselPaths = carouselItems(post).map((it) => resolveMediaPath(plan, { file: it.file, path: it.path }));
      const blocker = carouselBlocker(post, 'x', carouselPaths.map((p) => ({ exists: Boolean(p) })));
      if (blocker) {
        console.log(`[warn] ${post.id}: ${blocker} - skipping.`);
        RUN.results.push(carouselBlockRow(post, 'x', blocker));
        continue;
      }
    }
    let mediaPath = null;
    if (!textPost && !pollPost && !carouselPost) {
      mediaPath = resolveMediaPath(plan, post);
      if (!mediaPath) { console.log(`[warn] ${post.id}: due but local media not found (${post.path || post.file}) - skipping.`); continue; }
      // Fresh-bytes A/V-sync backstop: probe the actual video bytes about to upload (not
      // the manifest's stale author-time avSyncOk) - a measured desync is a malformed mux
      // the platform rejects. Self-gates on image tweets (a jpg never probes).
      const avBlock = await avSyncBlocker(mediaPath);
      if (avBlock) {
        console.log(`[warn] ${post.id}: ${avBlock} - skipping.`);
        RUN.results.push(avSyncBlockRow(post, 'x', avBlock));
        continue;
      }
    }

    // Reply-chain (xReplyTo): this post replies to a sibling post in the SAME
    // plan. Resolution order:
    //   1. --reply-to-id <tweetId> (with --only): the DISPATCHER's fire-time
    //      resolution of the parent tweet id. A per-post dispatcher may run this
    //      engine against a plan SNAPSHOT frozen at enqueue time - the parent
    //      publishes later, so the snapshot's parent.xPostId is forever null
    //      (the 2026-07-08 launch-thread incident, five replies failed). The
    //      dispatcher knows the freshly-minted parent id (the cloud from the
    //      parent job's result; the local scheduler from the live plan), so an
    //      explicit override beats the plan lookup.
    //   2. The plan lookup: in a whole-plan walk the parent publishes first
    //      (plan order), so its fresh in-memory xPostId is visible in-loop.
    // Fail-closed EITHER WAY, but never silently: an unresolvable parent emits a
    // structured result (errorCode below) so no consumer ever sees an empty
    // envelope and has to guess (the old silent `continue` read as "engine
    // reported no successful publish").
    //   - parent_unpublished: parent exists, not yet posted -> DEFERRABLE, the
    //     dispatcher should retry after the parent lands (never terminal).
    //   - parent_missing: xReplyTo names no post in this plan -> a config error,
    //     terminal until the plan is fixed.
    let replyToTweetId = null;
    if (post.xReplyTo) {
      const override = args.only && args['reply-to-id'] ? String(args['reply-to-id']).trim() : null;
      if (override && /^\d{5,25}$/.test(override)) {
        replyToTweetId = override;
      } else {
        const parent = (plan.posts || []).find((p) => p.id === post.xReplyTo);
        if (!parent) {
          console.log(`[warn] ${post.id}: xReplyTo "${post.xReplyTo}" not found in this plan - skipping.`);
          RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'parent_missing', errorMessage: `xReplyTo "${post.xReplyTo}" names no post in this plan` });
          continue;
        }
        if (!parent.xPostId) {
          console.log(`[skip] ${post.id}: waiting for parent "${post.xReplyTo}" to publish before threading.`);
          RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: 'parent_unpublished', errorMessage: `waiting for parent "${post.xReplyTo}" to publish before threading`, deferred: true });
          continue;
        }
        replyToTweetId = String(parent.xPostId);
      }
    }

    if (args['dry-run']) {
      if (pollPost) console.log(`[dry] ${post.id}: would create a poll tweet (${pollOptions(post).length} options, ${pollDurationMinutes(post)} min).`);
      else if (carouselPost) console.log(`[dry] ${post.id}: would upload ${carouselPaths.length} slides + create a carousel tweet.`);
      else console.log(textPost
        ? `[dry] ${post.id}: would create a text tweet (${text.length} chars).`
        : `[dry] ${post.id}: would upload ${path.basename(mediaPath)} + create a video tweet.`);
      continue;
    }

    console.log(`[info] ${post.id}: publishing ${pollPost ? 'poll tweet' : (carouselPost ? 'carousel tweet' : (textPost ? 'text tweet' : 'video tweet'))} to X...`);
    try {
      const mediaId = (textPost || pollPost || carouselPost) ? null : await uploadMedia(mediaPath, token, post.altText, post.id);
      // Spec 05: upload each carousel slide via the same chunked flow, collecting up to
      // 4 media_ids IN ORDER. A slide upload failure throws -> the catch below pushes a
      // structured ok:false row and NO tweet is created (fail-closed, no half-post).
      const mediaIds = carouselPost ? [] : null;
      if (carouselPost) {
        // Spec 05 review (#9): apply post.altText to each slide for symmetry with the
        // LinkedIn multiImage lane (which sets altText on every image URN) - one shared
        // alt string across the album (X has no per-slide alt authoring surface).
        for (let i = 0; i < carouselPaths.length; i++) {
          const kind = mediaCategoryFor(carouselPaths[i]).kind;
          mediaIds.push(await uploadMedia(carouselPaths[i], token, post.altText, post.id, { kind, index: i + 1, total: carouselPaths.length }));
        }
      }
      // Defense-in-depth: 'everyone' is X's implicit default, NOT a create value
      // (POST /2/tweets 400s on it) - drop it (and any empty/absent value) so the
      // param is simply omitted. A validated field is already one of the four
      // create values; this just neutralizes any pre-spec-25-fix stored 'everyone'.
      const replySettings = post.xReplySettings && post.xReplySettings !== 'everyone' ? post.xReplySettings : null;
      const poll = pollPost ? { options: pollOptions(post), durationMinutes: pollDurationMinutes(post) } : null;
      const tweetId = await sendBlind({ abs, post, lane: 'x', idField: 'xPostId', call: () => createTweet(text, mediaId, token, replyToTweetId, replySettings, poll, mediaIds) });

      post.xPostId = tweetId;
      post.status = 'posted';
      post.postedAt = new Date(now).toISOString();
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'x', action: 'publish', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: true, id: tweetId });
      console.log(`[ok] ${post.id}: published on X (${tweetId}).`);
      published += 1;
    } catch (err) {
      // HTTP 402 = the X API plan's paid credits are depleted - an ACCOUNT-level
      // refusal, not a per-post fault. The distinct 'credits' code lets the
      // scheduler arm a lane-wide block (lib/state.mjs recordLaneBlock) so ONE
      // failure halts the lane instead of burning a retry per post.
      // An upload step X refused (400/413/415/422, or processing failed) records
      // media_upload_rejected, and the message names the step and the file ("at
      // initialize for image 2 of 4"), so the Studio can say the UPLOAD failed instead of
      // "rejected the post as invalid". Credential, rate-limit and outage statuses keep
      // engine_failure: their message-based handling downstream is unchanged.
      const code = err.status === 402 || /HTTP 402/.test(String(err.message || '')) ? 'credits'
        : (err.mediaUpload && UPLOAD_REFUSAL_STATUS.has(err.status)) ? 'media_upload_rejected'
        : err.publishCode || 'engine_failure';
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'x', action: 'publish', ok: false, errorCode: code, errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'x', action: 'publish', ok: false, errorCode: code, errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${post.id}: X publish failed - ${err.message}`);
      continue;
    }
  }
  console.log(`[done] publish-due complete - ${published} tweet(s) published.`);
}

const permalinkFor = (post) => {
  if (!post.xPostId) return null;
  const handle = readEnv('X_HANDLE');
  return handle ? `https://x.com/${handle}/status/${post.xPostId}` : `https://x.com/i/web/status/${post.xPostId}`;
};

async function cmdStatus(args) {
  const { plan } = loadPlan(args.plan);
  const token = await ensureFreshToken();
  console.log('[info] X plan entries (live state fetched when xPostId is present):');
  for (const post of (plan.posts || []).filter(isX)) {
    let live = '';
    if (post.xPostId) {
      try {
        await api('GET', `/tweets/${encodeURIComponent(post.xPostId)}`, { token });
        live = ' live=yes';
      } catch (err) {
        live = ` live=NOT FOUND (${err.message.slice(0, 40)})`;
      }
    }
    console.log(`  ${post.id.padEnd(18)} ${String(post.status).padEnd(10)} ${post.scheduledAt}  mode=${post.executionMode}${post.xPostId ? ` x=${post.xPostId}` : ''}${live}`);
  }
}

// Read-only publish VERIFICATION (verify_post / verifySweep). Confirms the tweet
// is live. Emits the normalized { live, state, permalink } row lib/verify.mjs
// parses. Writes NOTHING.
async function cmdVerify(args) {
  const { plan } = loadPlan(args.plan);
  const token = await ensureFreshToken();
  for (const post of (plan.posts || []).filter(isX)) {
    if (args.only && post.id !== args.only) continue;
    if (!post.xPostId) continue;
    try {
      const data = await api('GET', `/tweets/${encodeURIComponent(post.xPostId)}`, { token });
      const live = Boolean(data?.data?.id);
      RUN.results.push({ postId: post.id, platform: 'x', action: 'verify', ok: true, live, state: live ? 'published' : 'unknown', permalink: live ? permalinkFor(post) : null, id: post.xPostId });
    } catch (err) {
      const missing = /404|not found|no .*found/i.test(err.message || '');
      RUN.results.push({ postId: post.id, platform: 'x', action: 'verify', ok: true, live: false, state: missing ? 'missing' : 'unknown', permalink: null, id: post.xPostId, errorMessage: String(err.message).slice(0, 200) });
    }
  }
}

// Read-only metrics fetch: public_metrics per published tweet. Writes NOTHING.
// Each GET here is a METERED X read (pay-per-call): the unbounded daily sweep used
// to re-read every tweet ever posted, draining credits until a scheduled POST /tweets
// hit a genuine HTTP 402. So the bulk sweep (no --only) is bounded to a recency window
// + hard cap (lib/insights-window.mjs); an explicit single-post request (--only) is
// always honored in full.
async function cmdInsights(args) {
  const { plan } = loadPlan(args.plan);
  const token = await ensureFreshToken();
  const xPosts = (plan.posts || []).filter((p) => isX(p) && p.xPostId);
  const targets = args.only
    ? xPosts.filter((p) => p.id === args.only)
    : measurableInsightsPosts(xPosts);
  for (const post of targets) {
    try {
      const data = await api('GET', `/tweets/${encodeURIComponent(post.xPostId)}`, { token, query: { 'tweet.fields': 'public_metrics' } });
      const m = data?.data?.public_metrics;
      if (!m) throw new Error('no public_metrics in response');
      const metrics = {
        impressions: m.impression_count ?? null,
        likes: m.like_count ?? null,
        comments: m.reply_count ?? null,
        shares: (m.retweet_count ?? 0) + (m.quote_count ?? 0),
        bookmarks: m.bookmark_count ?? null,
      };
      RUN.results.push({ postId: post.id, platform: 'x', action: 'insights', ok: true, id: post.xPostId, metrics });
      console.log(`[ok] ${post.id}: X ${JSON.stringify(metrics)}`);
    } catch (err) {
      RUN.results.push({ postId: post.id, platform: 'x', action: 'insights', ok: false, errorCode: 'engine_failure', errorMessage: describeFetchFailure(err).slice(0, 300) });
      console.log(`[warn] ${post.id}: X insights failed - ${err.message}`);
    }
  }
  console.log(`[done] insights complete - ${RUN.results.filter((r) => r.ok).length} fetched.`);
}

async function cmdDelete(args) {
  if (!args.id) { console.error('[err] delete requires --id <tweetId>'); process.exit(2); }
  const token = await ensureFreshToken();
  await api('DELETE', `/tweets/${encodeURIComponent(args.id)}`, { token });
  RUN.results.push({ platform: 'x', action: 'delete', ok: true, id: args.id });
  console.log(`[ok] deleted tweet ${args.id}.`);
}

// Read-only liveness probe for the health bar (GET /2/users/me). Refreshes the
// token (and persists the rotated refresh token) like the publish path; throws
// are caught here so it never process.exits. Takes no --plan.
async function cmdProbe() {
  const o1 = oauth1Creds();
  if (!o1 && (!readEnv('X_CLIENT_ID') || !readEnv('X_CLIENT_SECRET'))) {
    RUN.results.push({ platform: 'x', action: 'probe', ok: false, detail: 'not configured (client credentials missing)' });
    return;
  }
  if (!o1 && !readEnv('X_REFRESH_TOKEN') && !readEnv('X_ACCESS_TOKEN')) {
    RUN.results.push({ platform: 'x', action: 'probe', ok: false, detail: 'not connected (no token)' });
    return;
  }
  try {
    const token = await ensureFreshToken();
    // subscription_type (None/Basic/Premium/PremiumPlus) sets the account's post limit;
    // lib/health.mjs caches it in state.health.x for the gates (lib/x-text.mjs xPostLimit).
    const me = await api('GET', '/users/me', { token, query: { 'user.fields': 'subscription_type' } });
    const expiresAt = Number(readEnv('X_TOKEN_EXPIRES_AT') || 0) || null;
    const subscriptionType = typeof me?.data?.subscription_type === 'string' ? me.data.subscription_type : null;
    RUN.results.push({ platform: 'x', action: 'probe', ok: true, detail: `connected as @${me?.data?.username || '?'}`, tokenExpiresAt: expiresAt, subscriptionType });
  } catch (err) {
    RUN.results.push({ platform: 'x', action: 'probe', ok: false, detail: String(err.message || err).slice(0, 200) });
  }
}

// ---------- profile editing (v1.1 account/*, OAuth 1.0a only) ----------
//
// The same OAuth 1.0a User Context that posts can also EDIT the connected profile
// via X's legacy v1.1 account endpoints (there is no v2 equivalent). update_profile
// takes signed query params; update_profile_image/_banner take a multipart binary
// (the image/banner field is NOT signed, exactly like the chunked media upload).
// These endpoints are access-tier gated on some apps (Elevated/paid) - `profile
// --probe` reports that WITHOUT mutating anything (a no-op update_profile call).

const PROFILE_MAX = { name: 50, description: 160, location: 30 };

// Read-only identity check: who does this credential actually authenticate as?
// Returns the live screen_name (handle, no @). v1.1 returns the user object directly.
async function verifyCredentials() {
  const data = await api('GET', `${ACCOUNT_V11}/verify_credentials.json`, { query: { skip_status: 'true', include_entities: 'false' } });
  return { screenName: data?.screen_name || null, raw: data };
}

// The wrong-account guard: refuse to mutate unless the LIVE account matches the
// X_HANDLE this client's .env expects. The active client can flip (desktop app) and
// creds are PENDPOST_ROOT-scoped, so this proves we are editing the intended account
// and never a sibling client's (e.g. acme). Throws on mismatch / unset handle.
async function assertSelf() {
  const expected = (readEnv('X_HANDLE') || '').replace(/^@/, '').trim().toLowerCase();
  if (!expected) throw new Error('X_HANDLE is not set in .env - refusing to edit a profile I cannot identify (set X_HANDLE to the expected @handle).');
  const { screenName } = await verifyCredentials();
  const actual = (screenName || '').replace(/^@/, '').trim().toLowerCase();
  if (!actual) throw new Error('could not read the authenticated screen_name from verify_credentials - aborting before any profile edit.');
  if (actual !== expected) throw new Error(`refusing to edit profile: authenticated as @${actual} but .env expects @${expected} (X_HANDLE) - wrong account, aborted.`);
  return screenName;
}

async function updateProfileFields({ name, bio, url, location }) {
  const query = { skip_status: 'true', include_entities: 'false' };
  if (name != null) query.name = name;
  if (bio != null) query.description = bio;
  if (url != null) query.url = url;
  if (location != null) query.location = location;
  return api('POST', `${ACCOUNT_V11}/update_profile.json`, { query });
}

async function updateProfileImage(localPath) {
  const form = new FormData();
  form.append('image', new Blob([fs.readFileSync(localPath)]));
  return accountMultipart(`${ACCOUNT_V11}/update_profile_image.json`, form);
}

async function updateProfileBanner(localPath) {
  const form = new FormData();
  form.append('banner', new Blob([fs.readFileSync(localPath)]));
  // Banner returns an empty 200/201 body on success - accountMultipart's parse tolerates that.
  return accountMultipart(`${ACCOUNT_V11}/update_profile_banner.json`, form);
}

// Multipart POST to a v1.1 account endpoint (profile image / banner). These have no v2
// equivalent and stay on api.twitter.com/1.1/account; the binary field is not signed.
async function accountMultipart(endpoint, form) {
  const o1 = oauth1Creds();
  if (!o1) throw new Error('X profile image/banner needs OAuth 1.0a credentials.');
  const res = await fetch(endpoint, { method: 'POST', headers: { Authorization: oauth1Header('POST', endpoint, {}, o1) }, body: form });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`X POST ${endpoint.replace(/^https:\/\/[^/]+/, '')}: HTTP ${res.status} - ${xErrorDetail(data, text)}`);
    err.status = res.status;
    err.xCode = (data.errors && data.errors[0]?.code) ?? null;
    throw err;
  }
  return data;
}

function tierFor(status) {
  return status === 403 ? 'blocked' : status === 401 ? 'auth_error' : status === 429 ? 'rate_limited' : 'error';
}

async function cmdProfile(args) {
  if (!oauth1Creds()) {
    throw new Error('X profile editing needs OAuth 1.0a (set X_API_KEY/X_API_SECRET/X_ACCESS_TOKEN/X_ACCESS_TOKEN_SECRET in .env). The v1.1 account endpoints have no OAuth 2.0 path.');
  }

  // --probe: the STEP 0 access-tier gate. Non-mutating: verify_credentials (read) +
  // a no-op update_profile (no fields = no change) that proves the WRITE tier.
  if (args.probe) {
    const expected = (readEnv('X_HANDLE') || '').replace(/^@/, '') || null;
    let screenName = null;
    try {
      screenName = (await verifyCredentials()).screenName;
    } catch (err) {
      const tier = tierFor(err.status);
      RUN.results.push({ platform: 'x', action: 'profile-probe', ok: false, tier, code: err.xCode ?? null, detail: err.message.slice(0, 300) });
      console.error(`[probe] verify_credentials failed (${tier}, code ${err.xCode ?? '?'}): ${err.message}`);
      return;
    }
    try {
      await updateProfileFields({}); // no fields -> no-op; proves the account-write tier
      const handleMatches = expected ? expected.toLowerCase() === String(screenName).toLowerCase() : null;
      RUN.results.push({ platform: 'x', action: 'profile-probe', ok: true, tier: 'permitted', screenName, expectedHandle: expected, handleMatches, detail: `v1.1 account write tier permitted; authenticated as @${screenName}` });
      console.error(`[probe] OK - v1.1 account write tier permitted; authenticated as @${screenName}${expected ? ` (expected @${expected}${handleMatches ? '' : ' - MISMATCH'})` : ''}.`);
    } catch (err) {
      const tier = tierFor(err.status);
      RUN.results.push({ platform: 'x', action: 'profile-probe', ok: false, tier, code: err.xCode ?? null, screenName, detail: err.message.slice(0, 300) });
      console.error(`[probe] account write ${tier} (code ${err.xCode ?? '?'}): ${err.message}`);
    }
    return;
  }

  const name = typeof args.name === 'string' ? args.name : null;
  const bio = typeof args.bio === 'string' ? args.bio : null;
  const url = typeof args.url === 'string' ? args.url : null;
  const location = typeof args.location === 'string' ? args.location : null;
  const image = typeof args.image === 'string' ? args.image : null;
  const banner = typeof args.banner === 'string' ? args.banner : null;
  if (name == null && bio == null && url == null && location == null && !image && !banner) {
    throw new Error('nothing to update - pass at least one of --name --bio --url --location --image --banner (or --probe).');
  }
  if (name != null && (!name.trim() || name.length > PROFILE_MAX.name)) throw new Error(`--name must be 1..${PROFILE_MAX.name} chars (got ${name.length}).`);
  if (bio != null && bio.length > PROFILE_MAX.description) throw new Error(`--bio is ${bio.length} chars - X caps the bio at ${PROFILE_MAX.description}.`);
  if (location != null && location.length > PROFILE_MAX.location) throw new Error(`--location is ${location.length} chars - X caps at ${PROFILE_MAX.location}.`);
  for (const [flag, p] of [['--image', image], ['--banner', banner]]) {
    if (!p) continue;
    if (!fs.existsSync(p)) throw new Error(`${flag} file not found: ${p}`);
    if (mediaCategoryFor(p).category === 'tweet_video') throw new Error(`${flag} must be an image (png/jpg/gif), not a video: ${p}`);
  }

  // Wrong-account guard (shared verify_credentials): never edit a sibling client's account.
  const screenName = await assertSelf();

  if (args['dry-run']) {
    const changes = [];
    if (name != null) changes.push(`name="${name}"`);
    if (bio != null) changes.push(`bio(${bio.length})`);
    if (url != null) changes.push(`url="${url}"`);
    if (location != null) changes.push(`location="${location}"`);
    if (image) changes.push(`image=${path.basename(image)}`);
    if (banner) changes.push(`banner=${path.basename(banner)}`);
    console.error(`[dry] @${screenName}: would update ${changes.join(', ')}.`);
    RUN.results.push({ platform: 'x', action: 'profile-dry-run', ok: true, screenName, changes });
    return;
  }

  // Apply in order: fields -> image -> banner. Independent, non-atomic calls; record
  // each and continue on a sub-failure so partial success is reported honestly.
  const run = async (action, fn, okMsg) => {
    try {
      await fn();
      RUN.results.push({ platform: 'x', action, ok: true, screenName });
      console.error(`[ok] @${screenName}: ${okMsg}.`);
    } catch (err) {
      RUN.results.push({ platform: 'x', action, ok: false, errorCode: 'engine_failure', errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${action} failed - ${err.message}`);
    }
  };
  if (name != null || bio != null || url != null || location != null) {
    await run('profile-update', () => updateProfileFields({ name, bio, url, location }), 'profile fields updated');
  }
  if (image) await run('profile-image', () => updateProfileImage(image), 'profile image updated');
  if (banner) await run('profile-banner', () => updateProfileBanner(banner), 'profile banner updated');
  const rows = RUN.results.filter((r) => typeof r.action === 'string' && r.action.startsWith('profile-'));
  console.error(`[done] profile update - ${rows.filter((r) => r.ok).length} ok, ${rows.filter((r) => r.ok === false).length} failed.`);
}

// Connected-account discovery (spec 22, Pattern P3): who does this token
// authenticate as? X has no multi-page concept, so it is a single identity + a
// single "page" asset (the account). Reads creds via readEnv (NOT requireEnv) so a
// missing token degrades to an ok:false row, never process.exit past the envelope
// (models cmdProbe). Reuses the same /users/me identity read. Takes no --plan.
async function cmdDiscover() {
  const { discoverOk, discoverNeedsScope, discoverAuthError } = await import('../lib/discovery.mjs');
  const o1 = oauth1Creds();
  if (!o1 && !readEnv('X_REFRESH_TOKEN') && !readEnv('X_ACCESS_TOKEN')) {
    RUN.results.push(discoverNeedsScope('x'));
    return;
  }
  try {
    const token = await ensureFreshToken();
    const me = await api('GET', '/users/me', { token, query: { 'user.fields': 'profile_image_url,name,username,subscription_type' } });
    const u = me?.data || {};
    const handle = u.username || (readEnv('X_HANDLE') || '').replace(/^@/, '') || null;
    RUN.results.push(discoverOk('x', {
      identity: { id: u.id || '', handle, name: u.name || handle || 'X account', avatarUrl: u.profile_image_url },
      assets: [{ kind: 'page', id: u.id || handle || 'x', name: handle ? `@${handle}` : (u.name || 'X account'), current: true }],
      selected: {},
    }));
  } catch (err) {
    RUN.results.push(discoverAuthError('x', err.message || err));
  }
}

// ---------- inbound reply round-trip (spec 23) ----------
//
// The operator answers ONE inbound X Activity event from the Studio inbox. Routed by
// the event's type in lib/writes.mjs#replyToInboundEvent (mention/comment -> `reply`,
// message -> `dm`); this engine half just performs the write and maps the HTTP
// status to a stable code the shared error envelope carries:
//   403 -> needs_scope  (the token lacks tweet.write / dm.write)
//   402 -> credits      (the X API plan's paid credits are depleted - surfaces the
//                        top-up path, mirroring cmdPublishDue's 402 branch)
//   404 -> target_gone  (the tweet/conversation is deleted or unavailable - terminal)
//   else -> engine_failure
// A mock run (PENDPOST_MODE=mock) short-circuits to a synthetic id with NO network,
// so the routing loop + its tests run credential-free (main() excludes these verbs
// from the generic mock-driver intercept, which owns the comment `reply` verb name).

// Read the DM recipient / reply target off argv, falling back to a stdin JSON object
// { replyTo, text } / { recipient, text } for a hand-run. stdin is read ONLY when the
// primary flag is absent (writes.mjs always passes the flag), so an execFile spawn
// with an empty stdin never blocks.
function inboundArgs(args, primaryKey) {
  let primary = args[primaryKey] ?? args[primaryKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
  let text = typeof args.text === 'string' ? args.text : undefined;
  if (primary === undefined || primary === true || text === undefined) {
    try {
      if (!process.stdin.isTTY) {
        const raw = fs.readFileSync(0, 'utf8').trim();
        if (raw) {
          const j = JSON.parse(raw);
          const key = primaryKey === 'reply-to' ? 'replyTo' : primaryKey;
          if (primary === undefined || primary === true) primary = j[key];
          if (text === undefined) text = j.text;
        }
      }
    } catch { /* no stdin / not JSON - fall through to the validation below */ }
  }
  return { primary: typeof primary === 'string' ? primary : (primary != null ? String(primary) : ''), text: typeof text === 'string' ? text : '' };
}

// Map a thrown api()/createTweet error to the inbound envelope code.
function inboundErrorCode(err) {
  const status = err && err.status;
  if (status === 403) return 'needs_scope';
  if (status === 402 || /HTTP 402/.test(String(err && err.message || ''))) return 'credits';
  if (status === 404) return 'target_gone';
  return 'engine_failure';
}

// `reply` verb: post a tweet reply to the inbound event's tweet (X's mention-exemption
// lets a reply reach the mentioner). Returns { ok:true, id } or a mapped error envelope.
export async function xReply(args = {}) {
  const { primary: replyTo, text } = inboundArgs(args, 'reply-to');
  if (!replyTo) return { ok: false, error: 'reply requires --reply-to <tweetId>', code: 'invalid_input', platform: 'x', results: [] };
  if (!text.trim()) return { ok: false, error: 'reply requires --text <str>', code: 'invalid_input', platform: 'x', results: [] };
  if (resolveMode('x') === 'mock') {
    const id = `mock-x-reply-${replyTo}`;
    return { ok: true, id, platform: 'x', results: [{ platform: 'x', action: 'reply', ok: true, id }] };
  }
  const token = await ensureFreshToken();
  try {
    const id = await createTweet(text, null, token, String(replyTo));
    return { ok: true, id, platform: 'x', results: [{ platform: 'x', action: 'reply', ok: true, id }] };
  } catch (err) {
    const code = inboundErrorCode(err);
    return { ok: false, error: describeFetchFailure(err).slice(0, 300), code, platform: 'x', results: [] };
  }
}

// `dm` verb: send a direct message to the inbound message event's sender (the sender's
// X user id is the recipient). POSTs the v2 DM endpoint. Returns { ok:true, id } or a
// mapped error envelope. Greenfield (needs dm.write); kept defensive + testable.
export async function xDm(args = {}) {
  const { primary: recipient, text } = inboundArgs(args, 'recipient');
  if (!recipient) return { ok: false, error: 'dm requires --recipient <userId>', code: 'invalid_input', platform: 'x', results: [] };
  if (!text.trim()) return { ok: false, error: 'dm requires --text <str>', code: 'invalid_input', platform: 'x', results: [] };
  if (resolveMode('x') === 'mock') {
    const id = `mock-x-dm-${recipient}`;
    return { ok: true, id, platform: 'x', results: [{ platform: 'x', action: 'dm', ok: true, id }] };
  }
  const token = await ensureFreshToken();
  try {
    // POST /2/dm_conversations/with/{participant_id}/messages { text } -> creates (or
    // reuses) the 1:1 conversation and posts the message. The response carries
    // { data: { dm_conversation_id, dm_event_id } }; dm_event_id identifies the message.
    const data = await api('POST', `/dm_conversations/with/${encodeURIComponent(recipient)}/messages`, { body: { text }, token });
    const id = data?.data?.dm_event_id || data?.data?.dm_conversation_id || null;
    return { ok: true, id, platform: 'x', results: [{ platform: 'x', action: 'dm', ok: true, id }] };
  } catch (err) {
    const code = inboundErrorCode(err);
    return { ok: false, error: describeFetchFailure(err).slice(0, 300), code, platform: 'x', results: [] };
  }
}

async function cmdReply(args) { Object.assign(RUN, await xReply(args)); }
async function cmdDm(args) { Object.assign(RUN, await xDm(args)); }

// ---------- radar: X API v2 recent search + list reads (Radar 2.0 step 3, spec 54) ----------
//
// The OPTIONAL X engine search: fresh posts through the official API instead of web-search
// leftovers. Read-only, never posts. The seam (lib/writes.mjs runRadarScan) runs it only while the
// owner turned posting.radar.x.search on and the credentials exist, and passes the month's
// remaining read budget as `readBudget`: X bills per post read (about $0.005), so this verb never
// asks for more posts than the budget allows and stops with `capReached` when it cannot start a
// page. The seam keeps the month counter from the `reads` this verb reports.
//
//   search   GET /2/tweets/search/recent  query = (kw1 OR "kw two") -is:retweet [lang:xx]
//   watch    GET /2/tweets/search/recent  query = (from:a OR from:b) -is:retweet   (the watchlist)
//   lists    GET /2/lists/:id/tweets                                                 (posting.radar.x.lists)
//
// Every request asks for the author expansion (username, name, description, public_metrics) so the
// judge sees the author's bio and the inbox knows the reply count. Auth: X_BEARER_TOKEN (app-only)
// when set, else the posting credentials (OAuth 1.0a user context or the OAuth 2.0 user token).
export const X_QUERY_MAX = 512;
export const X_PAGE_MIN = 10;
export const X_PAGE_MAX = 100;
const X_RADAR_TIMEOUT_MS = 15_000;
const X_TWEET_FIELDS = 'created_at,public_metrics,conversation_id,lang,author_id';
const X_USER_FIELDS = 'username,name,description,public_metrics';

const xTerm = (t) => {
  const s = String(t || '').replace(/["()]/g, ' ').replace(/\s+/g, ' ').trim();
  return /\s/.test(s) ? `"${s}"` : s;
};

/** The recent-search query for a RadarQuery's keywords (else its label), within X's 512 chars. */
export function xRadarSearchQuery(query = {}) {
  const kws = Array.isArray(query.keywords) ? query.keywords.filter((k) => typeof k === 'string' && k.trim()) : [];
  const label = typeof query.label === 'string' ? query.label.trim() : '';
  const terms = (kws.length ? kws : [label]).map(xTerm).filter(Boolean);
  if (!terms.length) return null;
  const lang = typeof query.lang === 'string' && query.lang.trim() ? query.lang.trim().toLowerCase().split(/[-_]/)[0] : '';
  const tail = ` -is:retweet${/^[a-z]{2}$/.test(lang) ? ` lang:${lang}` : ''}`;
  let picked = terms.slice(0, 25);
  const build = (ts) => `${ts.length > 1 ? `(${ts.join(' OR ')})` : ts[0]}${tail}`;
  while (picked.length > 1 && build(picked).length > X_QUERY_MAX) picked = picked.slice(0, -1);
  const q = build(picked);
  return q.length <= X_QUERY_MAX ? q : null;
}

/** The `from:` queries for the watched handles, as few as fit in 512 chars each (at most 3). */
export function xRadarFromQueries(handles = []) {
  const clean = [...new Set((Array.isArray(handles) ? handles : []).map((h) => String(h || '').trim().replace(/^@/, '')).filter((h) => /^[A-Za-z0-9_]{1,15}$/.test(h)))];
  const out = [];
  let cur = [];
  const build = (hs) => `${hs.length > 1 ? `(${hs.map((h) => `from:${h}`).join(' OR ')})` : `from:${hs[0]}`} -is:retweet`;
  for (const h of clean) {
    if (cur.length && build([...cur, h]).length > X_QUERY_MAX) { out.push(build(cur)); cur = []; }
    cur.push(h);
  }
  if (cur.length) out.push(build(cur));
  return out.slice(0, 3);
}

// Recent search reaches back 7 days at most; X refuses a start_time older than that.
export function xStartTime(lookbackDays, now = Date.now()) {
  const n = Number(lookbackDays);
  const days = Number.isFinite(n) && n > 0 ? Math.min(n, 7) : 7;
  const floor = now - 7 * 86_400_000 + 60_000;
  return new Date(Math.max(now - days * 86_400_000, floor)).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** One v2 tweet (+ the includes.users map) -> an unscored Signal. */
export function xTweetToSignal(tweet, usersById = new Map(), { community = 'x.com' } = {}) {
  const t = tweet && typeof tweet === 'object' ? tweet : {};
  const u = usersById.get(t.author_id) || {};
  const handle = u.username || null;
  const pm = t.public_metrics || {};
  return {
    source: 'x',
    externalId: String(t.id || ''),
    url: handle && t.id ? `https://x.com/${handle}/status/${t.id}` : (t.id ? `https://x.com/i/web/status/${t.id}` : null),
    author: handle,
    ...(u.name ? { authorName: u.name } : {}),
    ...(u.description ? { authorBio: u.description } : {}),
    community,
    text: String(t.text || ''),
    ...(Number.isFinite(pm.reply_count) ? { replyCount: pm.reply_count } : {}),
    ts: t.created_at || null,
  };
}

// The Authorization header for a GET (app-only bearer, else the posting credentials).
async function xReadAuth(method, url, query) {
  const bearer = readEnv('X_BEARER_TOKEN');
  if (bearer) return `Bearer ${bearer}`;
  const o1 = oauth1Creds();
  if (o1) return oauth1Header(method, `${url.origin}${url.pathname}`, query, o1);
  return `Bearer ${await ensureFreshToken()}`;
}

async function xRadarGet(pathname, query, { fetch: fetchImpl = globalThis.fetch, auth = xReadAuth } = {}) {
  const url = new URL(`${API}${pathname}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  let authorization;
  try { authorization = await auth('GET', url, query); } catch (err) { return { ok: false, status: 401, error: String((err && err.message) || err).slice(0, 200) }; }
  try {
    const res = await fetchImpl(url.toString(), { headers: { Authorization: authorization }, signal: AbortSignal.timeout(X_RADAR_TIMEOUT_MS) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
    const h = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
    return { ok: res.ok, status: res.status, json, reset: h('x-rate-limit-reset') };
  } catch (err) {
    return { ok: false, status: 0, json: null, error: String((err && err.message) || err).slice(0, 200) };
  }
}

/**
 * The radar verb's body, importable for tests. `query` carries the RadarQuery plus what the seam
 * adds: readBudget (posts left this month), watchHandles (the watchlist's X handles, first query of
 * a scan only), xLists (list ids, first query only), lookbackDays. Returns the RUN row; its `reads`
 * is { posts, requests, capReached }.
 */
export async function xRadar(query = {}, { fetch: fetchImpl = globalThis.fetch, auth = xReadAuth, now = Date.now() } = {}) {
  const { radarOkRow, radarRateLimitedRow, radarErrorRow, radarNeedsScopeRow } = await import('../lib/radar.mjs');
  let budget = Number.isFinite(Number(query.readBudget)) ? Math.max(0, Math.floor(Number(query.readBudget))) : X_PAGE_MAX;
  const reads = { posts: 0, requests: 0, capReached: false };
  const startTime = xStartTime(query.lookbackDays, now);
  const searches = [];
  const main = xRadarSearchQuery(query);
  if (main) searches.push({ kind: 'search', q: main, community: 'x.com' });
  for (const q of xRadarFromQueries(query.watchHandles)) searches.push({ kind: 'search', q, community: 'x.com' });
  for (const id of (Array.isArray(query.xLists) ? query.xLists : []).map((l) => String(l || '').trim()).filter((l) => /^\d{1,30}$/.test(l)).slice(0, 5)) {
    searches.push({ kind: 'list', id, community: `x-list:${id}` });
  }
  const items = [];
  const seen = new Set();
  let degrade = null;
  for (const s of searches) {
    if (budget < X_PAGE_MIN) { reads.capReached = true; break; }
    const page = Math.min(X_PAGE_MAX, budget);
    const common = { max_results: page, 'tweet.fields': X_TWEET_FIELDS, expansions: 'author_id', 'user.fields': X_USER_FIELDS };
    const r = s.kind === 'list'
      ? await xRadarGet(`/lists/${s.id}/tweets`, common, { fetch: fetchImpl, auth })
      : await xRadarGet('/tweets/search/recent', { ...common, query: s.q, start_time: startTime }, { fetch: fetchImpl, auth });
    reads.requests += 1;
    if (!r.ok) {
      const reset = Number(r.reset);
      const retryAfter = Number.isFinite(reset) ? Math.max(1, Math.round(reset - now / 1000)) : null;
      const detail = (r.json && (r.json.detail || r.json.title)) || r.error || `HTTP ${r.status}`;
      const err = r.status === 429 ? { error: 'rate_limited', retryAfter }
        : (r.status === 401 || r.status === 403) ? { error: 'needs_scope', detail: `X search refused (HTTP ${r.status}): ${String(detail).slice(0, 150)}` }
          : { error: 'engine_failure', detail: `X search: ${String(detail).slice(0, 150)}` };
      if (!items.length && s === searches[0]) {
        if (err.error === 'rate_limited') return { ...radarRateLimitedRow('x', err.retryAfter), reads };
        if (err.error === 'needs_scope') return { ...radarNeedsScopeRow('x', 'tweet.read', err.detail), reads };
        return { ...radarErrorRow('x', err.detail), detail: err.detail, reads };
      }
      degrade = degrade || err;
      if (err.error === 'rate_limited') break;
      continue;
    }
    const data = r.json && Array.isArray(r.json.data) ? r.json.data : [];
    const users = new Map(((r.json && r.json.includes && r.json.includes.users) || []).map((u) => [u.id, u]));
    reads.posts += data.length;
    budget -= data.length;
    for (const t of data) {
      if (!t || !t.id || seen.has(String(t.id))) continue;
      seen.add(String(t.id));
      items.push(xTweetToSignal(t, users, { community: s.community }));
    }
  }
  console.error(`[radar] x read ${reads.posts} post(s) in ${reads.requests} request(s)${reads.capReached ? ', monthly read cap reached' : ''}`);
  const row = { ...radarOkRow('x', items), reads };
  if (degrade) row.degrade = degrade;
  return row;
}

async function cmdRadar(args) {
  let query = {};
  try { query = args.query ? JSON.parse(String(args.query)) : {}; } catch { query = {}; }
  RUN.results.push(await xRadar(query));
}

// ---------- main ----------

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else args[key] = argv[++i];
    } else {
      args._.push(a);
    }
  }
  return args;
}

const COMMANDS = {
  auth: cmdAuth,
  refresh: cmdRefresh,
  validate: cmdValidate,
  'publish-due': cmdPublishDue,
  status: cmdStatus,
  verify: cmdVerify,
  insights: cmdInsights,
  delete: cmdDelete,
  probe: cmdProbe,
  profile: cmdProfile,
  discover: cmdDiscover,
  reply: cmdReply,
  dm: cmdDm,
  radar: cmdRadar,
};

async function main() {
  const args = parseArgs(process.argv);
  await enforceCeremonyClient({ argv: args, command: args._[0], lane: 'x', scriptUrl: import.meta.url });
  // --json: human logs move to stderr; stdout carries exactly one JSON line
  // (the run envelope) for the scheduler. --actor tags attempts[].
  JSON_MODE = Boolean(args.json);
  ACTOR = typeof args.actor === 'string' ? args.actor : 'cli';
  if (JSON_MODE) console.log = (...a) => console.error(...a);
  const commandName = args._[0];
  // Mock mode: publish/read commands never touch X - delegate to the shared mock
  // driver. Credential commands (auth/refresh) still run for real.
  // The inbound-reply verbs (spec 23) own their OWN mock short-circuit inside
  // xReply/xDm (a synthetic id, no network), so they must NOT be handed to the
  // shared mock driver - which owns the COMMENT `reply` verb name for the comment
  // lanes and knows nothing of a tweet-reply/DM. Excluding them keeps cmdReply/cmdDm
  // the single mock+live path for this lane.
  if (resolveMode('x') === 'mock' && isMockableCommand(commandName) && commandName !== 'reply' && commandName !== 'dm') {
    const envelope = await runMockCommand({
      platform: 'x', command: commandName,
      planPath: typeof args.plan === 'string' ? path.resolve(String(args.plan)) : null,
      only: typeof args.only === 'string' ? args.only : null,
      // Radar 2.0 step 3: the radar verb's RadarQuery, so the mock echoes the query like every lane.
      query: typeof args.query === 'string' ? args.query : null,
    });
    if (JSON_MODE) process.stdout.write(`${JSON.stringify(envelope)}\n`);
    else console.error(`[mock] x ${commandName}: ${envelope.results.length} result(s)`);
    return;
  }
  const cmd = COMMANDS[commandName];
  if (!cmd) {
    console.error(`Usage: node scripts/x-social.mjs <${Object.keys(COMMANDS).join('|')}> [options]`);
    process.exit(2);
  }
  if (['validate', 'publish-due', 'status', 'verify', 'insights'].includes(args._[0]) && !args.plan) {
    console.error(`[err] ${args._[0]} requires --plan <post-plan.json>`);
    process.exit(2);
  }
  await cmd(args);
  // A hand-run ceremony hands the new sign-in to the running pendpost (recheck + cloud reseal).
  await handOffAfterCeremony({ command: args._[0], lane: 'x', results: RUN.results });
  if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: true, ...RUN })}\n`);
}

// CLI entry - only when executed directly, never when imported (unit tests reach
// createTweet this way). Mirrors scripts/tiktok-social.mjs's identical guard.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (err) => {
    console.error('[err]', err.message || err);
    if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: false, error: describeFetchFailure(err).slice(0, 300), ...RUN })}\n`);
    process.exit(1);
  });
}

// Test-only export (spec 25): createTweet is pure over its (text, mediaId, token,
// replyToTweetId, replySettings) inputs + globalThis.fetch (via api()), so a
// stubbed-fetch test can prove reply_settings lands in the real POST /tweets body
// without spawning the CLI or the real API - X's API host is a hardcoded literal
// (not env-overridable), so a live-local-server proof (like the Mastodon lane) is
// not feasible here.
export { createTweet, uploadMedia, setMediaAltText, mediaCategoryFor, MEDIA_API };
