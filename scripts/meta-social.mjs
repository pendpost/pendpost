#!/usr/bin/env node
/**
 * meta-social.mjs - direct Meta (Facebook + Instagram) scheduling, no third-party service.
 *
 * Facebook: native scheduled posts via Graph API (published=false + scheduled_publish_time),
 *           which appear in the Meta Business Suite Planner for review. Since issue #7 the
 *           FB half publishes three post types: a full-bleed reel (type=reel, video_reels),
 *           a single-photo Page post (type=image) and a multi-photo Page post
 *           (type=carousel, image slides only) - see publishFacebookPhotos.
 * Instagram: Meta exposes NO scheduling API, so IG entries are published at their due time
 *            by re-running `publish-due` (driven by a one-time Claude scheduled task).
 *
 * ALL media uploads straight from the local render folder (post.path / plan.folder + post.file):
 * FB videos as multipart to graph-video.facebook.com, IG Reels via Meta's resumable upload
 * protocol (rupload.facebook.com). No hosting layer, no Cloudinary. The one exception the
 * platform forces (spec 39): IG feed IMAGES have no upload API at all - the IMAGE container
 * fetches a PUBLIC image_url, so the operator supplies it (post.imageUrl / per-slide
 * mediaItems[].url, resolved via lib/public-media.mjs); the local render stays required.
 *
 * Source of truth: a post-plan.json (see data/plans/<campaign>/post-plan.json).
 *
 * Safety: every WRITE command is gated by a checked-in pause flag
 * (data/plans/meta-lane.json { paused } or env META_PUBLISHING_PAUSED). While
 * paused, writes are clean no-ops (envelope ok:true, paused:true); reads still
 * run. See docs/plans/platform/META-SUSPENSION-RECOVERY.md.
 *
 * Commands:
 *   setup        --token <short-lived-user-token> [--app-id X --app-secret Y] [--page-id P]   (LEGACY personal-token path)
 *   setup-system-user --system-user-token <T> [--page-id P] [--app-id X --app-secret Y]        (DURABLE Business System User identity)
 *   schedule       --plan <post-plan.json> [--only <postId>] [--dry-run]
 *   publish-due    --plan <post-plan.json> [--only <postId>] [--dry-run]
 *   set-thumbnail  --plan <post-plan.json> [--only <postId>] [--dry-run]   (post-hoc FB reel covers; IG is container-creation-only)
 *   insights       --plan <post-plan.json> [--only <postId>] [--skip-gone <postId/platform,...>] --json   (read-only IG/FB metrics, defensive metric fallback)
 *   demographics   --plan <post-plan.json> --json          (account-scoped IG follower age/gender/geo breakdown; needs instagram_business_manage_insights)
 *   status         --plan <post-plan.json>
 *   delete         --id <fbPostId>
 *
 * Credentials live in gitignored .env (same convention as
 * upload-blog-hero.mjs): META_APP_ID, META_APP_SECRET, META_PAGE_ID, META_PAGE_TOKEN,
 * META_IG_USER_ID.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveMode, isMockableCommand, platformEnabled } from '../lib/mode.mjs';
import { enforceCeremonyClient } from '../lib/cli-client.mjs';
import { readCounts } from '../lib/follower-count.mjs';
import { handOffAfterCeremony } from '../lib/cli-cloud-handoff.mjs';
import { runMockCommand } from '../lib/drivers/mock-driver.mjs';
import { isCarouselPost, carouselItems, carouselItemKind, carouselBlocker, carouselBlockRow, carouselUnsupported } from '../lib/carousel.mjs';
import { captionBlocker, captionBlockRow } from '../lib/caption.mjs';
import { avSyncBlocker, avSyncBlockRow, probeMedia, findCoverSibling, cutVideo } from '../lib/assets.mjs';
import { effectivePublicUrl, effectiveSlideUrl, classifyMediaProbe, probeMediaUrl, deadMediaUrlDiagnosis } from '../lib/public-media.mjs';
import { holdStops, recordAttempt } from '../lib/publish-hold.mjs';
import { publishContainer } from '../lib/ig-publish.mjs';
import { IG_NAME_REFUSED, hasIgPeople, namedContainer, readCoauthors, withIgPeople } from '../lib/ig-people.mjs';
import { heldBetas } from '../lib/plans.mjs';
import { betaOffMessage } from '../lib/network-betas.mjs';
import { laneCaption, FACEBOOK_PHOTO_TYPES, fbPhotoFileProblem, storyLanesFor, STORY_MAX_SECONDS } from '../lib/capabilities.mjs';
import { envPath, describeFetchFailure } from '../lib/util.mjs';
import { resolveCredential } from '../lib/cli-prompt.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The .env lives in the ACTIVE client subtree, resolved by the shared envPath()
// (lib/util.mjs -> activeRoot()): when the app spawns us it sets PENDPOST_ROOT to
// that client root; a bare CLI run resolves the active client from data/clients.json.
// Either way we read/write the SAME file the app reads - no orphan repo-root .env.
const ENV_PATH = envPath();
const DATA_ROOT = process.env.PENDPOST_ROOT ? path.join(process.env.PENDPOST_ROOT, 'data') : path.resolve(__dirname, '../data');
// The active client's posting config (config.json lives at the client root, the
// same PENDPOST_ROOT the engine is spawned under). Read directly here - the
// engine stays lean and self-rooting, exactly like META_LANE_FILE below.
const CONFIG_PATH = process.env.PENDPOST_ROOT ? path.join(process.env.PENDPOST_ROOT, 'config.json') : path.resolve(__dirname, '../config.json');
function loadClientConfig() {
  try { const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}
// Facebook is DENY-BY-DEFAULT (the 2026-06 Meta-suspension lesson: FB was the
// correlated trigger across three account suspensions). It publishes ONLY when
// the active client explicitly opts in (config.platforms.facebook === true) and
// is not force-disabled by the PENDPOST_DISABLED_PLATFORMS ops hard-lock. This is
// the single gate the three live FB write sites consult; Instagram is unaffected.
function facebookPublishingEnabled() {
  return platformEnabled('facebook', loadClientConfig());
}
const GRAPH = 'https://graph.facebook.com/v24.0';
const GRAPH_VIDEO = 'https://graph-video.facebook.com/v24.0';
const RUPLOAD = 'https://rupload.facebook.com/ig-api-upload/v24.0';
const RUPLOAD_VIDEO = 'https://rupload.facebook.com/video-upload/v24.0';

// ---------- env helpers ----------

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
    // function replacer, NOT a string replacement: a token value containing
    // '$NN' is special in String#replace and would be silently mangled.
    if (new RegExp(`^${k}=`, 'm').test(raw)) {
      raw = raw.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${v}`);
    } else {
      raw += `${raw.endsWith('\n') || raw === '' ? '' : '\n'}${k}=${v}\n`;
    }
  }
  // Atomic + 0600: a crash mid-write must never truncate the whole .env, which
  // holds every platform secret.
  const tmp = `${ENV_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, ENV_PATH);
}

function requireEnv(name) {
  const v = readEnv(name);
  if (!v) {
    console.error(`[err] ${name} missing in .env - run the setup command first.`);
    process.exit(1);
  }
  return v;
}

// ---------- graph helpers ----------

// Meta's retriability hint: rupload / graph errors carry debug_info.retriable=false on a
// PERMANENT rejection (a malformed reel/media - ProcessingFailedError). Returns a boolean
// only when Meta actually said so, else undefined (absent => treat as retriable). Threaded
// onto the thrown error so the failed result row can surface it and the cloud watchdog can
// park a doomed post instead of re-firing it.
function metaRetriable(payload) {
  const di = payload?.debug_info ?? payload?.error?.debug_info;
  return typeof di?.retriable === 'boolean' ? di.retriable : undefined;
}

// A bare network throw says only "fetch failed" and keeps the reason (no name lookup, connection
// reset) on its cause. Write the reason into the message, the way the other engines do, so a
// post that failed because this computer was offline says so. The error stays the same object:
// callers read its cause, and "fetch failed" still leads the message (isTransientFailure).
async function namedFetch(url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e instanceof Error && e.message === 'fetch failed') e.message = describeFetchFailure(e);
    throw e;
  }
}

async function graph(method, pathname, params = {}, { base = GRAPH, form = null } = {}) {
  const url = new URL(`${base}${pathname}`);
  let body;
  if (form) {
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    body = form;
  } else if (method === 'GET') {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  } else {
    body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  }
  const res = await namedFetch(url, { method, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const e = data.error || {};
    const err = new Error(`Graph ${method} ${pathname}: HTTP ${res.status} ${e.type || ''} ${e.code || ''} - ${e.message || JSON.stringify(data)}`);
    // Structured code so callers can branch (368 = action block -> circuit breaker).
    err.fbCode = typeof e.code === 'number' ? e.code : Number(e.code) || null;
    // Capture the named 368 fields the block recorder persists. error_user_msg is
    // the only human-readable lift hint Meta ever returns; error_data /
    // sentry_block_data is deliberately NOT captured (opaque + possibly sensitive).
    err.fbSubcode = e.error_subcode ?? null;
    err.fbUserTitle = e.error_user_title || null;
    err.fbUserMsg = e.error_user_msg || null;
    err.fbTraceId = e.fbtrace_id || null;
    err.httpStatus = res.status;
    err.retriable = metaRetriable(data);
    throw err;
  }
  return data;
}

// ---------- IG resumable upload (binary straight from local disk) ----------

async function igResumableUpload(containerId, filePath, token) {
  const buf = fs.readFileSync(filePath);
  let res;
  try {
    res = await fetch(`${RUPLOAD}/${containerId}`, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${token}`,
        offset: '0',
        file_size: String(buf.length),
      },
      body: buf,
    });
  } catch (cause) {
    // A bare network throw reads "fetch failed", the same as a media_publish one. Name the
    // upload step + container so the failure row says WHICH step dropped. The message keeps
    // "fetch failed", so lib/publish-hold.mjs isTransientFailure still retries it.
    const why = cause?.cause?.code || cause?.cause?.message || cause?.message || String(cause);
    const err = new Error(`rupload ${containerId}: fetch failed (${why})`, { cause });
    err.retriable = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.success === false) {
    const err = new Error(`rupload ${containerId}: HTTP ${res.status} ${JSON.stringify(data)}`);
    err.retriable = metaRetriable(data);
    throw err;
  }
  return data;
}

// ---------- FB Reels publish (full-bleed 9:16, 3-phase resumable, straight from local disk) ----------
//
// Unlike POST /{page-id}/videos (which posts a REGULAR video and pillarboxes a 9:16 clip
// into a landscape player), POST /{page-id}/video_reels posts a real full-bleed Reel.
// video_state accepts DRAFT (private, reviewable), PUBLISHED (now), or SCHEDULED
// (+ scheduled_publish_time -> appears in the Planner, Meta-fired).

// Contract C3 (revised after critic round 1): what happened to a reel whose finish call
// ended without a verdict? The reel is keyed by OUR video id (minted by our own start
// call), so it needs no caption match; its own status decides. Meta's Reels Publishing
// guide gives status.video_status (ready / processing / error / expired / upload_failed /
// ...) and three phases, each with a status (not_started / in_progress / complete(d) /
// error); publishing_phase also carries publish_status (draft / published / scheduled /
// error). The guide does not say how a finished-but-processing reel reads, so the rule
// only ADOPTS on positive evidence that the publish took:
//   - 'adopt'    published === true, or publish_status published/scheduled, or the
//                publishing phase in_progress or complete(d);
//   - 'refinish' the video exists, is the Page's own, is in no error state, its upload is
//                complete, but nothing shows the publish took (a draft): finish the SAME
//                video id again. A finish on our own video cannot create a second reel,
//                whereas adopting a draft would lose the post;
//   - 'fresh'    the video is gone, failed (error / expired / upload_failed or a phase
//                error) or never finished uploading: publish afresh;
//   - throws     the video cannot be read, or is not the Page's own (publish_unconfirmed).
const FAILED_VIDEO_STATUS = new Set(['error', 'expired', 'upload_failed']);
const PHASE_DONE = new Set(['complete', 'completed']);
async function fbReelState(videoId, pageToken, pageId = readEnv('META_PAGE_ID')) {
  if (!videoId) throw ambiguousCheck('the pending reel has no video id');
  let v;
  try {
    v = await graph('GET', `/${videoId}`, { fields: 'id,status,published,permalink_url,from{id}', access_token: pageToken });
  } catch (err) {
    if (metaPostGone(err)) return { state: 'fresh' };
    throw err;
  }
  if (!v.from || String(v.from.id) !== String(pageId)) throw ambiguousCheck('the video is not the Page\'s own');
  const st = v.status || {};
  const failed = FAILED_VIDEO_STATUS.has(st.video_status)
    || ['uploading_phase', 'processing_phase', 'publishing_phase'].some((k) => st[k] && st[k].status === 'error');
  if (failed) return { state: 'fresh' };
  const pub = st.publishing_phase || {};
  if (v.published === true || ['published', 'scheduled'].includes(pub.publish_status)
    || pub.status === 'in_progress' || PHASE_DONE.has(pub.status)) {
    return { state: 'adopt', id: String(videoId), permalink: v.permalink_url || null };
  }
  const up = st.uploading_phase || {};
  if (up.status && !PHASE_DONE.has(up.status)) return { state: 'fresh' };
  return { state: 'refinish', videoId: String(videoId) };
}

// The binary half of Meta's 3-phase Page video upload (reels via /video_reels, stories
// via /video_stories): POST the local bytes to the upload_url the start phase returned,
// with the Page token, offset 0 and the file size. Shared so the reel and the story
// paths cannot drift. `label` names the step in the error ("FB reel rupload <id>").
async function fbRuploadVideo(uploadUrl, pageToken, mediaPath, label) {
  const buf = fs.readFileSync(mediaPath);
  const upRes = await namedFetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${pageToken}`,
      offset: '0',
      file_size: String(buf.length),
    },
    body: buf,
  });
  const upData = await upRes.json().catch(() => ({}));
  if (!upRes.ok || upData.error || upData.success === false) {
    const err = new Error(`${label}: HTTP ${upRes.status} ${JSON.stringify(upData)}`);
    err.retriable = metaRetriable(upData);
    throw err;
  }
  return upData;
}

async function publishFacebookReel(pageId, pageToken, mediaPath, { caption, videoState, scheduledAt, markIntent = async () => {} }) {
  // Phase 1: start - obtain a video_id + upload_url
  const start = await graph('POST', `/${pageId}/video_reels`, {
    upload_phase: 'start',
    access_token: pageToken,
  });
  const videoId = start.video_id;
  const uploadUrl = start.upload_url || `${RUPLOAD_VIDEO}/${videoId}`;

  // Phase 2: upload the binary straight from local disk
  await fbRuploadVideo(uploadUrl, pageToken, mediaPath, `FB reel rupload ${videoId}`);

  // Phase 3: finish - set the publish state
  await finishFacebookReel(pageId, pageToken, videoId, { caption, videoState, scheduledAt, markIntent });
  return { videoId };
}

// The finish step on its own, so a draft reel left by an unconfirmed attempt can be
// finished again on the SAME video id (C3 revised). The finish call is the one that
// publishes (contract C1/C2): for a live publish the intent marker goes to the plan FIRST,
// and an outcome that is not a definitive refusal is publish_pending_check, never
// re-finished in this run.
async function finishFacebookReel(pageId, pageToken, videoId, { caption, videoState = 'PUBLISHED', scheduledAt = null, markIntent = async () => {} } = {}) {
  const finishParams = {
    upload_phase: 'finish',
    video_id: videoId,
    video_state: videoState,
    access_token: pageToken,
  };
  if (caption) finishParams.description = caption;
  if (videoState === 'SCHEDULED' && scheduledAt) {
    finishParams.scheduled_publish_time = unixSeconds(scheduledAt);
  }
  if (videoState !== 'PUBLISHED') {
    await graph('POST', `/${pageId}/video_reels`, finishParams);
    return;
  }
  await markIntent({ at: new Date().toISOString(), kind: 'reel', caption: String(caption || ''), videoId: String(videoId) });
  await runPublishingCall(`FB reel finish (${videoId})`, () => graph('POST', `/${pageId}/video_reels`, finishParams));
}

// Custom reel cover via the classic Video Thumbnails edge - the mechanism the
// Reels Publishing doc itself links for "Add a custom cover photo for your
// reel": POST /{video-id}/thumbnails, multipart `source` file + is_preferred,
// page token. Max 10 MB, same aspect as the video. Works post-publish, so it
// also powers the post-hoc `set-thumbnail` command.
async function setFbReelThumbnail(videoId, jpgPath, pageToken) {
  const form = new FormData();
  form.append('source', new Blob([fs.readFileSync(jpgPath)], { type: 'image/jpeg' }), path.basename(jpgPath));
  form.append('is_preferred', 'true');
  await graph('POST', `/${videoId}/thumbnails`, { access_token: pageToken }, { form });
}

// ---------- FB Page photo posts (issue #7: type=image single photo, type=carousel multi-photo) ----------
//
// Meta's Page Photos reference (developers.facebook.com/docs/graph-api/reference/page/photos):
//  - a photo goes to POST /{page-id}/photos as a file attachment (multipart `source`) or a
//    public `url`. pendpost sends the LOCAL render bytes, so no public media host is needed
//    (Instagram's IMAGE container is the one Meta surface with no upload; FB has one).
//  - a single photo published now: one /photos call with caption + published=true; the
//    response carries { id (photo), post_id (the Page post) }.
//  - a multi-photo post: each photo uploaded with published=false, then ONE
//    POST /{page-id}/feed with attached_media[n]={"media_fbid":"<photo id>"}.
//  - a scheduled post: the photos MUST be temporary=true (with published=false, and a
//    temporary photo may NOT carry scheduled_publish_time); the /feed call carries
//    published=false + scheduled_publish_time + unpublished_content_type=SCHEDULED. A
//    temporary photo Meta does not see published within ~24h is deleted, so a run that
//    dies between the uploads and the feed post leaves nothing behind. A scheduled single
//    photo rides the same feed path (one attached photo), because only /feed is documented
//    to return the scheduled post's id.
//  - alt text: alt_text_custom on each photo (post.altText on every slide, the X/LinkedIn
//    per-slide precedent).
//  - limits: JPEG/BMP/PNG/GIF/TIFF up to 4 MB (refused locally in fbPhotoPreflight).

const FB_PHOTO_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff' };

function isFbPhotoPost(post) {
  return FACEBOOK_PHOTO_TYPES.includes(post?.type);
}

// A text post: POST /{page-id}/feed with message and, when the post has one, link. Facebook
// builds the link card itself. Same markers, checks and fence (fbPostId) as a photo post.
const isFbTextPost = (post) => post?.type === 'text';

// Run one Graph step and name it on failure, so a failed row says WHICH step dropped
// ("FB photo upload 2/3 (b.jpg): ..."). A Graph rejection keeps every structured field
// (fbCode for the 368 breaker, retriable, httpStatus) and its "HTTP <status>" text, so
// lib/publish-hold.mjs still classifies a 5xx/429 transient and a 4xx refusal permanent. A
// bare network throw becomes "<step>: fetch failed (<cause>)" - the igResumableUpload
// precedent, still matched by isTransientFailure.
async function fbStep(step, fn) {
  try {
    return await fn();
  } catch (cause) {
    if (cause && cause.httpStatus === undefined && /fetch failed/i.test(String(cause.message || ''))) {
      const why = cause?.cause?.code || cause?.cause?.message || cause?.message || String(cause);
      const err = new Error(`${step}: fetch failed (${why})`, { cause });
      err.retriable = true;
      throw err;
    }
    if (cause instanceof Error) {
      cause.message = `${step}: ${cause.message}`;
      throw cause;
    }
    throw new Error(`${step}: ${String(cause)}`);
  }
}

async function uploadFbPhoto(pageId, pageToken, photoPath, params) {
  const form = new FormData();
  const mime = FB_PHOTO_MIME[path.extname(photoPath).toLowerCase()] || 'application/octet-stream';
  form.append('source', new Blob([fs.readFileSync(photoPath)], { type: mime }), path.basename(photoPath));
  const clean = Object.fromEntries(Object.entries({ ...params, access_token: pageToken }).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return graph('POST', `/${pageId}/photos`, clean, { form });
}

// ---------- the unconfirmed-publish contract (owner decision 2026-10-14, critic contract C1-C3) ----------
//
// The call that actually PUBLISHES on Facebook (a single photo's published=true /photos, an
// album's final /feed, a reel's finish) can end without a verdict: Meta answers 5xx, the
// connection drops, the run is killed or the Mac sleeps. Re-publishing blind is how a Page
// gets the same post twice. So, shared with the pendpost-cloud port:
//   C1 right before a publishing call the engine writes the intent marker
//      fbPublishPending = { at, kind: 'photo'|'album'|'reel', caption, photoCount | videoId }
//      to the plan, and clears it only on a confirmed outcome (a success, an adoption, or a
//      definitive 4xx refusal). Whatever happens between the call and the next plan write,
//      the marker is there.
//   C2 an unconfirmed outcome is publish_pending_check (transient) and nothing more is
//      published this run. A later run that finds a marker waits until PUBLISH_SETTLE_MS
//      after `at`, then checks the Page against the MARKER (its caption, kind and photo count,
//      not the post's current fields), paging the Page's own posts back to `at`: exactly one
//      strict own match is adopted; no match publishes (with a fresh marker); a check that
//      fails or cannot single out one post is publish_unconfirmed (parked, the owner decides:
//      mark_posted, or the owner's confirmed Try again, which clears the marker and publishes
//      without another check, lib/writes.mjs reschedulePost; no agent can release it).
//   C3 a reel: its own video status decides (fbReelState): adopt a reel that is published or
//      publishing, re-finish the SAME video while it is still a draft, publish afresh when it
//      is gone or failed.
//   C3s an "Also as story" Facebook Page story (kind 'story', photoId | videoId): the call
//      that publishes is photo_stories or the video_stories finish. The check reads the
//      Page's own stories (GET /{page-id}/stories) and adopts the one story whose media_id
//      is the uploaded photo or video; a video story that is not listed yet falls back to
//      its video's own status, exactly as a reel (C3). Same settle time and park as C2.
const PAGE_CHECK_SKEW_MS = 2 * 60 * 1000; // clock skew between this machine and Meta
export const PUBLISH_SETTLE_MS = 3 * 60 * 1000; // let Meta settle before reading the Page
const PAGE_CHECK_MAX_PAGES = 40; // a Page this busy since the attempt is ambiguous, not a guess

// A definitive refusal: Meta answered 4xx, so the call published nothing. Every other end
// of a publishing call (5xx, a dropped or hung connection, a crash) leaves the outcome open.
export function isDefinitiveRefusal(err) {
  return typeof err?.httpStatus === 'number' && err.httpStatus >= 400 && err.httpStatus < 500;
}

export const PENDING_CHECK_SENTENCE = 'Facebook has not confirmed this publish yet. pendpost checks the Page before it tries again, so it never posts twice.';
const UNCONFIRMED_SENTENCE = 'Facebook did not confirm whether the post went live, and pendpost could not confirm it on the Page. Look at the Page: if the post is there, mark it posted; if not, confirm Try again to publish it again.';

function pendingCheckError(cause, detail = '') {
  const why = String((cause && cause.message) || detail || '').replace(/\s+/g, ' ').slice(0, 140);
  const err = new Error(`${PENDING_CHECK_SENTENCE}${why ? ` (${why})` : ''}`, cause ? { cause } : undefined);
  err.fbCode = 'publish_pending_check';
  err.retriable = true;
  return err;
}

function unconfirmedError(publishErr, checkErr) {
  const why = String((checkErr && checkErr.message) || checkErr || 'check failed').replace(/\s+/g, ' ').slice(0, 60);
  const err = new Error(`${UNCONFIRMED_SENTENCE} (check: ${why})`, publishErr ? { cause: publishErr } : undefined);
  err.fbCode = 'publish_unconfirmed';
  err.retriable = false;
  return err;
}

// Run ONE publishing call. A definitive refusal rethrows (marked so the caller clears the
// marker); any other failure becomes publish_pending_check. Never retried here.
async function runPublishingCall(step, call) {
  try {
    return await fbStep(step, call);
  } catch (err) {
    if (isDefinitiveRefusal(err)) { err.clearMarker = true; throw err; }
    throw pendingCheckError(err);
  }
}

// Adoption is deliberately strict (security review of 0dfe9e5f): a post is adopted ONLY
// when it is provably ours and provably the one the attempt made. Anything that looks like
// it but cannot be singled out is AMBIGUOUS and never adopts (the caller parks it).
//   - author: the Page's own posts only (GET /{page-id}/posts, plus from.id === page id);
//   - caption: an empty caption can identify nothing, so it never adopts;
//   - shape: a text post has no photo, album or video; a single photo is a `photo` attachment, an album an `album` with exactly the
//     photo count attached; a candidate whose shape cannot be read is ambiguous;
//   - time: created at/after the attempt (minus clock skew);
//   - count: exactly one candidate, never two.
function ambiguousCheck(why) {
  const e = new Error(`the Page check could not single out this post (${why})`);
  e.ambiguousMatch = true;
  return e;
}

function requireCaption(caption) {
  const want = String(caption || '').trim();
  if (!want) throw ambiguousCheck('the post has no caption to recognise it by');
  return want;
}

// 'match' | 'mismatch' | 'unknown' for a candidate's attachment shape.
function photoShapeOf(post, photoCount) {
  if (!Number.isInteger(photoCount) || photoCount < 0) return 'match';
  const att = post && post.attachments && Array.isArray(post.attachments.data) ? post.attachments.data[0] : null;
  // A text post carries nothing or its link card, never an uploaded photo or video.
  if (photoCount === 0) return att && /^(photo|album|video_inline|video_autoplay|cover_photo|profile_media)$/.test(att.type) ? 'mismatch' : 'match';
  if (!att || !att.type) return 'unknown';
  if (photoCount === 1) return att.type === 'photo' ? 'match' : 'mismatch';
  if (att.type !== 'album') return 'mismatch';
  const subs = att.subattachments && Array.isArray(att.subattachments.data) ? att.subattachments.data : null;
  if (!subs) return 'unknown';
  return subs.length === photoCount ? 'match' : 'mismatch';
}

// Pick the one adoptable candidate, or null for none; throws on ambiguity.
function singleOwnMatch(candidates, pageId, want, extraOk = () => 'match') {
  const own = candidates.filter((post) => post && post.from && String(post.from.id) === String(pageId)
    && String(post.message || '').trim() === want);
  const verdicts = own.map((post) => ({ post, shape: extraOk(post) })).filter((v) => v.shape !== 'mismatch');
  if (verdicts.some((v) => v.shape === 'unknown')) throw ambiguousCheck('a matching post whose attachments could not be read');
  if (verdicts.length > 1) throw ambiguousCheck(`${verdicts.length} of the Page's own posts match`);
  return verdicts.length === 1 ? verdicts[0].post : null;
}

// A published post of the Page that is this attempt's. Pages /posts (newest first) back to
// the attempt time, never a fixed window. Throws when the Page cannot be read or the answer
// is ambiguous.
async function findPublishedPagePost(pageId, pageToken, { caption, sinceMs, photoCount = null }) {
  const want = requireCaption(caption);
  const floor = sinceMs - PAGE_CHECK_SKEW_MS;
  const recent = [];
  let after = null;
  for (let page = 0; ; page += 1) {
    if (page >= PAGE_CHECK_MAX_PAGES) throw ambiguousCheck('too many posts since the attempt to check them all');
    const params = {
      fields: 'id,message,created_time,permalink_url,from{id},attachments{type,subattachments.limit(25){type}}',
      since: Math.floor(floor / 1000), limit: 100, access_token: pageToken,
    };
    if (after) params.after = after;
    const res = await graph('GET', `/${pageId}/posts`, params);
    const data = Array.isArray(res.data) ? res.data : [];
    let reachedFloor = false;
    for (const post of data) {
      const created = Date.parse(String(post.created_time || '').replace(/\+0000$/, 'Z'));
      if (!Number.isFinite(created) || created < floor) { reachedFloor = true; continue; }
      recent.push(post);
    }
    after = res.paging && res.paging.cursors ? res.paging.cursors.after : null;
    if (reachedFloor || !data.length || !(res.paging && res.paging.next) || !after) break;
  }
  const hit = singleOwnMatch(recent, pageId, want, (post) => photoShapeOf(post, photoCount));
  return hit ? { id: String(hit.id), permalink: hit.permalink_url || null } : null;
}

// The scheduled twin: the Page's own scheduled feed post with the same caption and slot.
async function findScheduledPagePost(pageId, pageToken, { caption, scheduledAt }) {
  const want = requireCaption(caption);
  const res = await graph('GET', `/${pageId}/scheduled_posts`, { fields: 'id,message,scheduled_publish_time,from{id}', limit: 100, access_token: pageToken });
  const slot = unixSeconds(scheduledAt);
  const inSlot = (res.data || []).filter((post) => Number(post.scheduled_publish_time) === slot);
  const hit = singleOwnMatch(inSlot, pageId, want);
  return hit ? { id: String(hit.id), permalink: null } : null;
}

// C3s: the Page's own story made from this upload (media_id === the photo or video id we
// uploaded), paging /stories (newest first) back to the attempt time. The media id is ours
// alone, so it is the match; time only bounds the paging. Two stories on one media id is
// ambiguous, never a guess.
function storyCreatedMs(v) {
  const s = String(v ?? '');
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  return Date.parse(s.replace(/\+0000$/, 'Z'));
}

async function findPageStory(pageId, pageToken, { mediaId, sinceMs }) {
  if (!mediaId) throw ambiguousCheck('the pending story has no media id');
  const floor = sinceMs - PAGE_CHECK_SKEW_MS;
  const hits = [];
  let after = null;
  for (let page = 0; ; page += 1) {
    if (page >= PAGE_CHECK_MAX_PAGES) throw ambiguousCheck('too many stories since the attempt to check them all');
    const params = { fields: 'post_id,status,creation_time,media_id,media_type,url', limit: 100, access_token: pageToken };
    if (after) params.after = after;
    const res = await graph('GET', `/${pageId}/stories`, params);
    const data = Array.isArray(res.data) ? res.data : [];
    let reachedFloor = false;
    for (const story of data) {
      if (story && String(story.media_id) === String(mediaId)) hits.push(story);
      const created = storyCreatedMs(story && story.creation_time);
      if (Number.isFinite(created) && created < floor) reachedFloor = true;
    }
    after = res.paging && res.paging.cursors ? res.paging.cursors.after : null;
    if (reachedFloor || !data.length || !(res.paging && res.paging.next) || !after) break;
  }
  if (hits.length > 1) throw ambiguousCheck(`${hits.length} of the Page's stories carry this upload`);
  return hits.length ? { id: String(hits[0].post_id || mediaId), permalink: hits[0].url || null } : null;
}

// Resolve a marker an earlier run left (C2/C3). Returns { wait: true } inside the settle
// time, { adopt: { id, permalink } } for the one strict match, { refinish: { videoId } } for
// a reel still sitting as a draft, or { publish: true } when the attempt provably did not
// land. Throws publish_unconfirmed when the check fails or is
// ambiguous.
async function resolvePendingFb(pageId, pageToken, pending, now = Date.now()) {
  const at = Date.parse(pending && pending.at);
  if (!Number.isFinite(at)) throw unconfirmedError(null, 'the pending marker has no valid time');
  if (now < at + PUBLISH_SETTLE_MS) return { wait: true, at };
  let found;
  try {
    if (pending.kind === 'story') {
      found = await findPageStory(pageId, pageToken, { mediaId: pending.videoId || pending.photoId, sinceMs: at });
      if (!found && pending.videoId) {
        const r = await fbReelState(pending.videoId, pageToken, pageId);
        if (r.state === 'refinish') return { refinish: { videoId: r.videoId } };
        found = r.state === 'adopt' ? { id: r.id, permalink: r.permalink } : null;
      }
    } else if (pending.kind === 'reel') {
      const r = await fbReelState(pending.videoId, pageToken, pageId);
      if (r.state === 'refinish') return { refinish: { videoId: r.videoId } };
      found = r.state === 'adopt' ? { id: r.id, permalink: r.permalink } : null;
    } else if (pending.scheduledAt) {
      // A native schedule attempt: the post sits in /scheduled_posts until its slot, then Meta
      // publishes it and it leaves that list. Check both, or a run after the slot finds
      // nothing and publishes the post a second time (critic round 2 #4).
      found = await findScheduledPagePost(pageId, pageToken, { caption: pending.caption, scheduledAt: pending.scheduledAt })
        || await findPublishedPagePost(pageId, pageToken, { caption: pending.caption, sinceMs: at, photoCount: pending.kind === 'photo' ? 1 : pending.photoCount });
    } else found = await findPublishedPagePost(pageId, pageToken, { caption: pending.caption, sinceMs: at, photoCount: pending.kind === 'photo' ? 1 : pending.photoCount });
  } catch (checkErr) {
    throw unconfirmedError(null, checkErr);
  }
  return found ? { adopt: found } : { publish: true };
}

// Publish (or natively schedule, with scheduledAt) a Page photo post from local files.
// Returns { postId, photoIds }. markIntent(marker) is awaited right before the publishing
// call (C1). Throws a step-named error; a definitive refusal carries clearMarker.
export async function publishFacebookPhotos(pageId, pageToken, photoPaths, { caption = '', altText = '', scheduledAt = null, markIntent = async () => {} } = {}) {
  const n = photoPaths.length;
  const alt = String(altText || '').trim();
  const text = String(caption || '');
  const scheduled = Boolean(scheduledAt);
  const intent = (kind) => ({ at: new Date().toISOString(), kind, caption: text, photoCount: n, ...(scheduled ? { scheduledAt } : {}) });
  if (n === 1 && !scheduled) {
    await markIntent(intent('photo'));
    const res = await runPublishingCall(`FB photo upload 1/1 (${path.basename(photoPaths[0])})`, () => uploadFbPhoto(pageId, pageToken, photoPaths[0], {
      caption: text, published: 'true', alt_text_custom: alt,
    }));
    // post_id is the Page post (what verify/insights/comments read). Meta documents it on
    // this response; should it ever be absent, the photo id still fences the lane so a
    // re-run can never double-post.
    return { postId: String(res.post_id || res.id), photoIds: [String(res.id)] };
  }
  const photoIds = [];
  for (let i = 0; i < n; i += 1) {
    const res = await fbStep(`FB photo upload ${i + 1}/${n} (${path.basename(photoPaths[i])})`, () => uploadFbPhoto(pageId, pageToken, photoPaths[i], {
      published: 'false', temporary: scheduled ? 'true' : undefined, alt_text_custom: alt,
    }));
    photoIds.push(String(res.id));
  }
  const feedParams = { access_token: pageToken };
  if (text) feedParams.message = text;
  photoIds.forEach((id, i) => { feedParams[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
  if (scheduled) {
    feedParams.published = 'false';
    feedParams.scheduled_publish_time = unixSeconds(scheduledAt);
    feedParams.unpublished_content_type = 'SCHEDULED';
  }
  // The unpublished photos are uploads, not posts: only this /feed call publishes.
  await markIntent(intent(n === 1 ? 'photo' : 'album'));
  const res = await runPublishingCall(`FB feed post (${n} photo${n === 1 ? '' : 's'})`, () => graph('POST', `/${pageId}/feed`, feedParams));
  return { postId: String(res.id), photoIds };
}

// The text twin of publishFacebookPhotos. Returns { postId }.
export async function publishFacebookText(pageId, pageToken, { caption = '', link = '', scheduledAt = null, markIntent = async () => {} } = {}) {
  const text = String(caption || '');
  const url = String(link || '').trim();
  const params = { access_token: pageToken };
  if (text) params.message = text;
  if (url) params.link = url;
  if (scheduledAt) {
    params.published = 'false';
    params.scheduled_publish_time = unixSeconds(scheduledAt);
    params.unpublished_content_type = 'SCHEDULED';
  }
  await markIntent({ at: new Date().toISOString(), kind: 'text', caption: text, photoCount: 0, ...(scheduledAt ? { scheduledAt } : {}) });
  const res = await runPublishingCall('FB text post', () => graph('POST', `/${pageId}/feed`, params));
  return { postId: String(res.id) };
}

// The live permalink of a Page post, read back right after publishing so the result row
// carries it (verify re-reads it later as the authoritative record). Best-effort: null on
// any error, the publish stands either way.
async function fbPermalink(postId, pageToken) {
  try {
    const v = await graph('GET', `/${postId}`, { fields: 'permalink_url', access_token: pageToken });
    return v.permalink_url || null;
  } catch {
    return null;
  }
}

// Local, side-effect-free gate for a FB photo post: resolves the photo files and refuses
// every shape Meta would reject BEFORE any Graph call. Returns { photos: [absPath...] } or
// { block: { errorCode, errorMessage } }. The codes follow lib/publish-hold.mjs: a content
// refusal (invalid_carousel / unsupported / invalid_media) parks on the first strike since
// only an edit fixes it; media_missing rides the normal cap (a render may still be syncing).
function fbPhotoPreflight(plan, post) {
  if (isFbTextPost(post)) {
    const link = String(post.link || '').trim();
    if (!link && !String(laneCaption(post, 'facebook')).trim()) return { block: { errorCode: 'invalid_input', errorMessage: 'Facebook needs text or a link' } };
    if (link && !/^https?:\/\/\S+$/i.test(link)) return { block: { errorCode: 'invalid_input', errorMessage: 'the link must be a full web address (https://...)' } };
    return { photos: [] };
  }
  let photos;
  if (post.type === 'carousel') {
    const items = carouselItems(post);
    photos = items.map((it) => resolveMediaPath(plan, { file: it.file, path: it.path }));
    const blocker = carouselBlocker(post, 'facebook', photos.map((p) => ({ exists: Boolean(p) })));
    if (blocker) return { block: { errorCode: 'invalid_carousel', errorMessage: blocker } };
    const unsupported = carouselUnsupported(post, 'facebook');
    if (unsupported) return { block: { errorCode: 'unsupported', errorMessage: unsupported } };
  } else {
    const p = resolveMediaPath(plan, post);
    if (!p) return { block: { errorCode: 'media_missing', errorMessage: `facebook photo not found on disk (${post.path || post.file || 'no file set'})` } };
    photos = [p];
  }
  for (const p of photos) {
    const problem = fbPhotoFileProblem(p, fs.statSync(p).size);
    if (problem) return { block: { errorCode: 'invalid_media', errorMessage: problem.reason } };
  }
  return { photos };
}

// Cover for a post, in display-parity precedence (exported for the engine tests):
//  1. The explicit post.cover override materialized by pendpost (lib/covers.mjs) -
//     its path is CLIENT-ROOT-relative (covers.mjs writes it relative to
//     activeRoot()), so it anchors at PENDPOST_ROOT exactly like resolveMediaPath.
//  2. Else the render-sibling <base>.jpg next to the media - the SAME JPEG the app
//     shows as the post's cover (plans.mjs findCover), so what pendpost displays is
//     what publishes. A stale override pointer falls through to the sibling,
//     mirroring the read model's overrideExists precedence.
export function resolveCoverPath(post, mediaPath = null) {
  if (post.cover?.path) {
    const root = process.env.PENDPOST_ROOT ? path.resolve(process.env.PENDPOST_ROOT) : path.resolve(__dirname, '..');
    const abs = path.resolve(root, post.cover.path);
    if (fs.existsSync(abs)) return abs;
  }
  return findCoverSibling(mediaPath);
}

async function pollVideoReady(videoId, pageToken, timeoutMs = 5 * 60 * 1000) {
  const start = Date.now();
  for (;;) {
    const res = await graph('GET', `/${videoId}`, { fields: 'status', access_token: pageToken });
    const vs = res.status?.video_status;
    if (vs === 'ready') return res.status;
    if (vs === 'error') throw new Error(`FB reel ${videoId} processing error: ${JSON.stringify(res.status)}`);
    if (Date.now() - start > timeoutMs) return res.status || { video_status: 'timeout' };
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---------- plan helpers ----------
// (lock + field-merge save duplicated verbatim across the three engine
// siblings - self-contained per the sibling pattern, no shared lib)

function loadPlan(planPath) {
  const abs = path.resolve(planPath);
  return { abs, plan: JSON.parse(fs.readFileSync(abs, 'utf8')) };
}

// Engine-owned fields; everything else (caption, schedule, approval, cover)
// belongs to the owner/pendpost and must survive concurrent edits.
const ENGINE_OWNED_FIELDS = ['fbPostId', 'fbReelId', 'igMediaId', 'igStoryId', 'fbStoryId', 'liPostId', 'ytVideoId', 'status', 'postedAt', 'attempts', 'publishHold', 'publishRetry', 'fbPublishPending', 'igPeopleResult', 'igCoauthors'];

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

// Per-attempt audit trail on the post itself (engine-owned field). Delegates to the
// shared recorder, which also trims the tail and maintains the publishHold failure
// cap (lib/publish-hold.mjs - the local mirror of the cloud re-fire cap).
function appendAttempt(post, entry) {
  recordAttempt(post, entry);
}

// After a Meta 9004 ("Only photo or video can be accepted as media type") the real
// cause is almost always that the PUBLIC image_url did not serve an image (a stale
// mirror answering with its HTML 404 page). One HEAD probe turns the next mirror
// drift into a one-line fix instead of an investigation. Shares the ONE probe shape
// with the pre-fire fail-safe (lib/public-media.mjs probeMediaUrl). A thrown/absent
// probe returns null - Graph's own message stands as the only evidence.
async function mediaFetchDiagnosis(url) {
  const probe = await probeMediaUrl(url);
  return probe ? classifyMediaProbe(probe, url) : null;
}
// deadMediaUrlDiagnosis (the PRE-FIRE fail-safe) is the shared lib/public-media.mjs
// helper: probe, and return the diagnosis only when the URL is deterministically
// dead so the caller skips the doomed Graph POST. Fail-open on a transient probe.

// Machine-readable run envelope for --json mode (consumed by the pendpost scheduler).
const RUN = { results: [], blocked368: false };
let JSON_MODE = false;
let ACTOR = 'cli';

// ---------- Meta lane kill switch (suspension safety) ----------
//
// A checked-in pause flag so no Meta WRITE (schedule / publish / draft upload /
// cover) fires while the account is suspended or being recovered. It travels
// with git, so pulling on the Mac applies it, and it is the ONE place that
// gates every write entry point (the pendpost scheduler still spawns the engine;
// the engine refuses cleanly with envelope { ok:true, paused:true } so the
// scheduler treats it as a no-op, NOT an engine_failure). READS (status /
// insights / probe) are never paused - a read is not an abusive action and the
// owner still needs visibility during recovery.
//
// Precedence: env META_PUBLISHING_PAUSED ("true"/"false") overrides the file;
// otherwise data/plans/meta-lane.json { paused } wins; default = active.
// See docs/plans/platform/META-SUSPENSION-RECOVERY.md.
const META_LANE_FILE = path.join(DATA_ROOT, 'plans', 'meta-lane.json');

// Multi-gate re-enable hardening (a prior post-suspension lesson): when the
// operator has declared a recovery gate set in meta-lane.json `reenableGates`, a
// bare paused:false CANNOT re-open the lane on its own - it resumes only when
// paused===false AND every declared canonical gate is true, forcing a conscious
// confirmation (account reinstated, business verified, migrated to a System User)
// before any Meta write resumes. Gates absent -> the legacy paused-boolean
// behavior, so a fresh checkout / un-recovered tenant is unaffected.
const META_REENABLE_GATES = ['accountReinstated', 'businessVerificationComplete', 'systemUserMigrated'];

function metaLaneState() {
  const envv = readEnv('META_PUBLISHING_PAUSED');
  if (envv != null) {
    const v = String(envv).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(v)) return { paused: true, source: 'env', reason: `META_PUBLISHING_PAUSED=${envv}` };
    if (['false', '0', 'no', 'off'].includes(v)) return { paused: false, source: 'env', reason: null };
  }
  try {
    const f = JSON.parse(fs.readFileSync(META_LANE_FILE, 'utf8'));
    if (f && typeof f === 'object') {
      if (f.reenableGates && typeof f.reenableGates === 'object') {
        if (f.paused !== false) return { paused: true, source: 'file', reason: f.reason || 'Meta lane paused - set paused:false AND every reenableGate true to resume' };
        const unmet = META_REENABLE_GATES.filter((g) => g in f.reenableGates && f.reenableGates[g] !== true);
        if (unmet.length) return { paused: true, source: 'file', reason: `Meta re-enable blocked - unconfirmed: ${unmet.join(', ')} (set true in meta-lane.json reenableGates to resume)` };
        return { paused: false, source: 'file', reason: f.reason || null };
      }
      if (typeof f.paused === 'boolean') return { paused: f.paused, source: 'file', reason: f.reason || null };
    }
  } catch { /* no readable flag file -> lane active */ }
  return { paused: false, source: 'default', reason: null };
}

// Returns true (and records a clean no-op) when the lane is paused; callers MUST
// `return` immediately so no Graph write is attempted.
function metaLanePaused(commandName) {
  const s = metaLaneState();
  if (!s.paused) return false;
  RUN.paused = true;
  RUN.results.push({ platform: 'meta', action: commandName, ok: true, skipped: 'lane_paused', reason: s.reason || null });
  console.log(`[paused] Meta lane is PAUSED (${s.source}) - skipping "${commandName}". ${s.reason || ''}`);
  console.log('[paused] Re-enable in data/plans/meta-lane.json (paused:false) or unset META_PUBLISHING_PAUSED, AFTER the account is reinstated + the System User migration is done. See docs/plans/platform/META-SUSPENSION-RECOVERY.md.');
  return true;
}

// 368 circuit breaker: record the action block in pendpost; if pendpost
// is down, leave an atomic sentinel it absorbs on next boot. Never retry-loop.
async function reportMetaBlock(err) {
  // 368 carries NO machine-readable clear time, so blockedUntil is only a
  // "recorded at +24h" display anchor; pendpost keeps the block active until
  // the owner explicitly clears it (it never auto-expires on this timestamp).
  const blockedUntil = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const reason = typeof err === 'string' ? err : (err?.message || 'Meta error 368');
  const payload = {
    blockedUntil,
    reason: String(reason).slice(0, 300),
    userMsg: err?.fbUserMsg ? String(err.fbUserMsg).slice(0, 300) : null,
    subcode: err?.fbSubcode ?? null,
    fbTraceId: err?.fbTraceId || null,
    source: 'meta-social.mjs',
  };
  try {
    const res = await fetch('http://127.0.0.1:8090/api/state/meta-block', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    console.log(`[block] Meta action block (368) recorded in pendpost until ${blockedUntil}.`);
  } catch {
    const sentinel = path.join(DATA_ROOT, 'plans', '.meta-block.json');
    const tmp = `${sentinel}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`);
    fs.renameSync(tmp, sentinel);
    console.log(`[block] pendpost unreachable - 368 sentinel written to ${sentinel}.`);
  }
}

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

function unixSeconds(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Unparseable scheduledAt: ${iso}`);
  return Math.floor(ms / 1000);
}

function fmtLocal(iso, tz) {
  return new Date(iso).toLocaleString('en-US', { timeZone: tz || 'UTC' });
}

// ---------- commands ----------

async function cmdSetup(args) {
  console.log(`[info] Connecting Meta (Facebook + Instagram) - credentials will be written to ${ENV_PATH}`);
  if (!args.token) {
    console.error('Usage: node scripts/meta-social.mjs setup --token <short-lived-user-token> [--app-id X --app-secret Y] [--page-id P]');
    process.exit(2);
  }
  const appId = args['app-id'] || readEnv('META_APP_ID');
  const appSecret = args['app-secret'] || readEnv('META_APP_SECRET');
  if (!appId || !appSecret) {
    console.error('[err] Need --app-id and --app-secret (from the Meta app dashboard, Settings > Basic) on first run.');
    process.exit(2);
  }

  console.log('[info] Exchanging for a long-lived user token...');
  const exchanged = await graph('GET', '/oauth/access_token', {
    grant_type: 'fb_exchange_token',
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: args.token,
  });
  const userToken = exchanged.access_token;
  console.log(`[ok] Long-lived user token acquired (expires_in: ${exchanged.expires_in || 'n/a'}s).`);

  console.log('[info] Fetching pages...');
  const accounts = await graph('GET', '/me/accounts', { access_token: userToken, fields: 'id,name,access_token' });
  const pages = accounts.data || [];
  if (!pages.length) {
    console.error('[err] No pages on this account. Is the user an admin of your Facebook Page, and did the token include pages_show_list?');
    process.exit(1);
  }
  let page = pages[0];
  if (args['page-id']) page = pages.find((p) => p.id === args['page-id']);
  if (pages.length > 1 && !args['page-id']) {
    console.log('[warn] Multiple pages found - using the first. Re-run with --page-id to pick another:');
    pages.forEach((p) => console.log(`       ${p.id}  ${p.name}`));
  }
  if (!page) {
    console.error(`[err] Page ${args['page-id']} not found among: ${pages.map((p) => `${p.id} (${p.name})`).join(', ')}`);
    process.exit(1);
  }
  console.log(`[ok] Page: ${page.name} (${page.id}). Page token acquired (long-lived, non-expiring).`);

  let igUserId = null;
  try {
    const igRes = await graph('GET', `/${page.id}`, { access_token: page.access_token, fields: 'instagram_business_account' });
    igUserId = igRes.instagram_business_account?.id || null;
  } catch (err) {
    console.log(`[warn] Could not query instagram_business_account: ${err.message}`);
  }
  if (igUserId) {
    console.log(`[ok] Linked Instagram professional account: ${igUserId}`);
  } else {
    console.log('[warn] No Instagram professional account linked to this page. IG publishing will not work until your Instagram account is professional + linked to the page (IG app: Settings > Business tools > Connect a Facebook Page).');
  }

  writeEnv({
    META_APP_ID: appId,
    META_APP_SECRET: appSecret,
    META_PAGE_ID: page.id,
    META_PAGE_TOKEN: page.access_token,
    META_IG_USER_ID: igUserId,
  });
  console.log(`[ok] Credentials written to ${path.relative(process.cwd(), ENV_PATH)}.`);
  console.log('[next] Flip the Meta app to LIVE mode (App dashboard toggle) - development-mode posts are invisible to the public.');
  console.log('[note] This personal-token exchange is the legacy path. The durable identity is a Business System User: assign the Page + IG to a System User, then mint a non-expiring page token from its token into META_PAGE_TOKEN (keep the System User token as META_SYSTEM_USER_TOKEN for re-minting). No App Review needed - owned-asset publishing already works.');
}

// Durable identity for automated publishing (the path the legacy cmdSetup note
// points at). A Business System User OWNS the publishing - it does NOT ride a
// human's personal account, which is exactly what Meta expects for API posting
// and the single biggest lever against the suspension/368 pattern. The System
// User token is minted in Business Settings (never-expiring), your Page
// + IG are assigned to it, and the page token derived from it is non-expiring
// while that assignment stands.
async function cmdSetupSystemUser(args) {
  console.log(`[info] Connecting Meta (Facebook + Instagram) - credentials will be written to ${ENV_PATH}`);
  // Flag wins; otherwise, on an interactive terminal, prompt the operator to paste the
  // System User token (hidden, never echoed, never in shell history). A non-interactive
  // run (daemon/CI/mock) skips the prompt and falls through to the Usage error below.
  const token = await resolveCredential({
    value: args['system-user-token'] || args.token,
    secret: true,
    hint: 'Paste your Meta System User token (Business Settings > Users > System users > Generate new token): ',
  });
  if (!token) {
    console.error('Usage: node scripts/meta-social.mjs setup-system-user --system-user-token <SYSTEM_USER_TOKEN> [--page-id P] [--app-id X --app-secret Y]');
    console.error('  Mint it in Business Settings > Users > System users > (an ADMIN system user) > Generate new token,');
    console.error('  with your Meta app selected, "Token never expires" ON, and scopes: pages_show_list,');
    console.error('  pages_manage_posts, pages_read_engagement, business_management, instagram_basic, instagram_content_publish,');
    console.error('  instagram_manage_comments.');
    console.error('  The Page + linked IG professional account must be ASSIGNED to that System User (Assign assets).');
    process.exit(2);
  }
  // Optional debug_token check: confirm it really never expires (defensive, non-fatal).
  const appId = args['app-id'] || readEnv('META_APP_ID');
  const appSecret = args['app-secret'] || readEnv('META_APP_SECRET');
  if (appId && appSecret) {
    try {
      const info = await graph('GET', '/debug_token', { input_token: token, access_token: `${appId}|${appSecret}` });
      const d = info.data || {};
      const exp = d.expires_at === 0 ? 'never' : (d.expires_at ? new Date(d.expires_at * 1000).toISOString() : 'unknown');
      console.log(`[info] Token type=${d.type || '?'} app=${d.app_id || '?'} valid=${d.is_valid} expires=${exp}`);
      if (d.expires_at && d.expires_at !== 0) {
        console.log('[warn] This token EXPIRES. Regenerate the System User token with "Token never expires" ON for a durable identity.');
      }
      // Issue #44: without this scope Meta hides who wrote each Instagram comment and refuses replies.
      if (Array.isArray(d.scopes) && !d.scopes.includes('instagram_manage_comments')) {
        console.log('[warn] The token lacks instagram_manage_comments: Instagram comment authors stay hidden and Instagram replies fail. Add it to the System User token to read and answer comments.');
      }
    } catch (err) {
      console.log(`[warn] debug_token check skipped: ${err.message}`);
    }
  }

  console.log('[info] Fetching pages assigned to this System User...');
  const accounts = await graph('GET', '/me/accounts', { access_token: token, fields: 'id,name,access_token' });
  const pages = accounts.data || [];
  if (!pages.length) {
    console.error('[err] No pages visible to this System User. Assign your Facebook Page to it in Business Settings > Users > System users > Assign assets (with full content/Manage Page tasks).');
    process.exit(1);
  }
  let page = pages[0];
  if (args['page-id']) page = pages.find((p) => p.id === args['page-id']);
  if (pages.length > 1 && !args['page-id']) {
    console.log('[warn] Multiple pages assigned - using the first. Re-run with --page-id to pick another:');
    pages.forEach((p) => console.log(`       ${p.id}  ${p.name}`));
  }
  if (!page) {
    console.error(`[err] Page ${args['page-id']} not found among: ${pages.map((p) => `${p.id} (${p.name})`).join(', ')}`);
    process.exit(1);
  }
  console.log(`[ok] Page: ${page.name} (${page.id}). Page token derived from the System User (non-expiring while the assignment stands).`);

  let igUserId = null;
  try {
    const igRes = await graph('GET', `/${page.id}`, { access_token: page.access_token, fields: 'instagram_business_account' });
    igUserId = igRes.instagram_business_account?.id || null;
  } catch (err) {
    console.log(`[warn] Could not query instagram_business_account: ${err.message}`);
  }
  if (igUserId) console.log(`[ok] Linked Instagram professional account: ${igUserId}`);
  else console.log('[warn] No IG professional account linked + assigned - IG publishing stays off until it is.');

  writeEnv({
    ...(appId ? { META_APP_ID: appId } : {}),
    ...(appSecret ? { META_APP_SECRET: appSecret } : {}),
    META_PAGE_ID: page.id,
    META_PAGE_TOKEN: page.access_token,
    META_IG_USER_ID: igUserId,
    META_SYSTEM_USER_TOKEN: token,
  });
  console.log(`[ok] Credentials written to ${path.relative(process.cwd(), ENV_PATH)} - META_PAGE_TOKEN now derives from the System User; META_SYSTEM_USER_TOKEN stored for re-minting.`);
  console.log('[note] Keep the Meta lane PAUSED (data/plans/meta-lane.json) until Business Verification is complete AND Meta has reinstated the account. The System User identity is necessary but not sufficient on its own - the account must be healthy first.');
}

async function scheduleFacebookPost(post, pageId, pageToken, mediaPath, dryRun, plan = null, markIntent = async () => {}) {
  const publishAt = unixSeconds(post.scheduledAt);
  const nowSec = Math.floor(Date.now() / 1000);
  if (publishAt < nowSec + 10 * 60) {
    console.log(`[warn] ${post.id}: scheduledAt is less than 10 min out (FB minimum) - skipping FB half. Reschedule or post manually.`);
    return null;
  }
  if (publishAt > nowSec + 30 * 24 * 3600) {
    console.log(`[warn] ${post.id}: scheduledAt is more than 30 days out (FB maximum) - skipping FB half.`);
    return null;
  }
  const caption = laneCaption(post, 'facebook') || post.title || '';
  // Issue #7: a photo post (type=image / type=carousel) schedules natively as a feed post
  // with temporary photos attached (publishFacebookPhotos). Before this branch the old
  // path uploaded EVERY local file to /videos, so a jpg would have gone up as a video.
  if (isFbPhotoPost(post) || isFbTextPost(post)) {
    const pre = fbPhotoPreflight(plan || { folder: '' }, post);
    if (pre.block) {
      console.log(`[warn] ${post.id}: ${pre.block.errorMessage} - skipping FB half.`);
      RUN.results.push({ postId: post.id, platform: 'facebook', action: 'schedule-native', ok: false, ...pre.block });
      return null;
    }
    if (dryRun) {
      console.log(`[dry] ${post.id}: would schedule a FB ${post.type === 'carousel' ? `multi-photo post of ${pre.photos.length}` : isFbTextPost(post) ? 'text post' : 'photo post'} for ${post.scheduledAt}`);
      return null;
    }
    // C2: an earlier attempt left a marker: settle, then look for the scheduled post first.
    if (post.fbPublishPending) {
      const r = await resolvePendingFb(pageId, pageToken, post.fbPublishPending);
      if (r.wait) throw pendingCheckError(null, `checking the Page after ${new Date(r.at + PUBLISH_SETTLE_MS).toISOString()}`);
      if (r.adopt) return r.adopt.id;
    }
    const { postId } = isFbTextPost(post)
      ? await publishFacebookText(pageId, pageToken, { caption: laneCaption(post, 'facebook'), link: post.link, scheduledAt: post.scheduledAt, markIntent })
      : await publishFacebookPhotos(pageId, pageToken, pre.photos, { caption, altText: post.altText || '', scheduledAt: post.scheduledAt, markIntent });
    return postId;
  }
  if (dryRun) {
    console.log(`[dry] ${post.id}: would schedule FB ${mediaPath ? 'video' : 'text'} post for ${post.scheduledAt}`);
    return null;
  }
  if (mediaPath) {
    const buf = fs.readFileSync(mediaPath);
    const form = new FormData();
    form.append('source', new Blob([buf], { type: 'video/mp4' }), path.basename(mediaPath));
    const res = await graph('POST', `/${pageId}/videos`, {
      description: caption,
      published: 'false',
      scheduled_publish_time: publishAt,
      access_token: pageToken,
    }, { base: GRAPH_VIDEO, form });
    return res.id;
  }
  const res = await graph('POST', `/${pageId}/feed`, {
    message: caption,
    ...(post.link ? { link: post.link } : {}),
    published: 'false',
    scheduled_publish_time: publishAt,
    access_token: pageToken,
  });
  return res.id;
}

async function cmdSchedule(args) {
  if (metaLanePaused('schedule')) return;
  const { abs, plan } = loadPlan(args.plan);
  const pageId = requireEnv('META_PAGE_ID');
  const pageToken = requireEnv('META_PAGE_TOKEN');
  const fbEnabled = facebookPublishingEnabled();
  const igTasks = [];
  const touched = new Set();
  let dirty = false;

  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (post.executionMode !== 'fully-scheduled') continue;
    if (post.status !== 'planned') continue;
    // Fail-closed approval (SS-01): missing field = draft = never publish.
    if ((post.approval || 'draft') !== 'approved') {
      console.log(`[skip] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish.`);
      continue;
    }
    const platforms = post.platforms || [];
    const mediaPath = resolveMediaPath(plan, post);
    if (post.file && !mediaPath) {
      console.log(`[warn] ${post.id}: media file not found (${post.path || post.file}) - skipping.`);
      continue;
    }
    if (platforms.includes('facebook') && !post.fbPostId && !fbEnabled) {
      console.log(`[skip] ${post.id}: facebook publishing is disabled by platform policy (instagram unaffected). Enable via config.platforms.facebook=true on a healthy Page.`);
    } else if (platforms.includes('facebook') && !post.fbPostId) {
      console.log(`[info] ${post.id}: scheduling FB post for ${fmtLocal(post.scheduledAt, plan.timezone)}...`);
      try {
        const markIntent = async (marker) => { post.fbPublishPending = marker; await savePlan(abs, plan, [post.id]); };
        const fbPostId = await scheduleFacebookPost(post, pageId, pageToken, mediaPath, args['dry-run'], plan, markIntent);
        if (fbPostId) {
          post.fbPostId = fbPostId;
          post.fbPublishPending = null;
          appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'schedule-native', ok: true, errorCode: null, errorMessage: null, lateMin: 0, actor: ACTOR });
          dirty = true;
          touched.add(post.id);
          RUN.results.push({ postId: post.id, platform: 'facebook', action: 'schedule-native', ok: true, id: fbPostId });
          console.log(`[ok] ${post.id}: FB scheduled (post id ${fbPostId}) - review it in the Meta Business Suite Planner.`);
        }
      } catch (err) {
        if (err.clearMarker) post.fbPublishPending = null;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'schedule-native', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin: 0, actor: ACTOR });
        dirty = true;
        touched.add(post.id);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'schedule-native', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable });
        console.error(`[err] ${post.id}: FB scheduling failed - ${err.message}`);
        if (err.fbCode === 368) {
          RUN.blocked368 = true;
          await savePlan(abs, plan, [...touched]);
          await reportMetaBlock(err);
          break;
        }
      }
    }

    if (platforms.includes('instagram')) {
      igTasks.push(post);
    }

    if (platforms.includes('facebook') && !platforms.includes('instagram') && post.fbPostId) {
      post.status = 'scheduled';
      dirty = true;
      touched.add(post.id);
    }
  }

  if (dirty) await savePlan(abs, plan, [...touched]);

  if (igTasks.length) {
    console.log('\n[next] Instagram has no scheduling API - create ONE-TIME Claude scheduled tasks at these times:');
    for (const post of igTasks) {
      console.log(`  - ${post.scheduledAt}  (${post.id}): node scripts/meta-social.mjs publish-due --plan ${path.relative(process.cwd(), abs)}`);
    }
  }
  console.log('[done] schedule complete.');
}

async function pollContainer(containerId, igToken, timeoutMs = 5 * 60 * 1000) {
  const start = Date.now();
  for (;;) {
    const res = await graph('GET', `/${containerId}`, { fields: 'status_code', access_token: igToken });
    if (res.status_code === 'FINISHED') return;
    if (res.status_code === 'ERROR' || res.status_code === 'EXPIRED') {
      throw new Error(`IG container ${containerId} status: ${res.status_code}`);
    }
    if (Date.now() - start > timeoutMs) throw new Error(`IG container ${containerId} not ready after ${timeoutMs / 1000}s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---------- "Also as story" (alsoStory:true): the story targets of a post ----------
//
// A post with alsoStory publishes its single photo or video AGAIN as a story on every
// story-capable lane in its platforms (lib/capabilities.mjs storyLanesFor: Instagram and
// the Facebook Page). The story is an extra target of the same post, not a second post:
// it runs after the lane's main publish has its id (igMediaId / fbReelId / fbPostId), it
// carries no caption, and it records its own id (igStoryId / fbStoryId) so a failed story
// is retried on the next run without republishing the reel. The post turns posted only
// once the main targets AND the story targets are done.
//
// Stories run 3-60s on both lanes, so a longer video is cut to its first
// STORY_MAX_SECONDS into a temp file (removed again in every case) and that cut is
// uploaded, never the full file or the cloud's post.videoUrl of it.
//
// Injectable seams for the in-process tests (probe = ffprobe, cut = ffmpeg).
export const STORY_DEPS = { probe: probeMedia, cut: cutVideo };

// Resolve the bytes a video story uploads: the render itself when it is short enough (or
// its length is unknown, then Meta has the final word), else a cut to STORY_MAX_SECONDS in
// os.tmpdir(). Returns { path, cut, tmp } where tmp is the file the caller must delete.
async function storyVideoSource(mediaPath, postId) {
  let duration = null;
  try {
    const probe = await STORY_DEPS.probe(mediaPath);
    duration = Number.isFinite(probe?.durationSec) ? probe.durationSec : null;
  } catch { /* unknown length: upload as is */ }
  if (duration === null || duration <= STORY_MAX_SECONDS) return { path: mediaPath, cut: false, tmp: null };
  const ext = path.extname(mediaPath) || '.mp4';
  const tmp = path.join(os.tmpdir(), `pendpost-story-${String(postId).replace(/[^a-zA-Z0-9_-]/g, '_')}-${process.pid}-${Date.now()}${ext}`);
  console.log(`[info] ${postId}: the video runs ${duration}s; the story uses its first ${STORY_MAX_SECONDS}s.`);
  await STORY_DEPS.cut(mediaPath, tmp, STORY_MAX_SECONDS);
  return { path: tmp, cut: true, tmp };
}

// Instagram story: the reel/feed container flow with media_type=STORIES. A photo story
// fetches the same public image_url the feed IMAGE container uses (Graph has no local
// image upload). A video story fetches a public url when there is one for the bytes it
// publishes: post.videoUrl when nothing was cut, post.storyVideoUrl (a public copy of the
// 59s cut, which the pendpost cloud uploads and injects) when it was. Otherwise it goes up
// by the resumable rupload, which processes the video inside the request and can time out
// on a long one (~35s). Returns the media id.
const publicHttpsUrl = (v) => (typeof v === 'string' && /^https:\/\/\S+$/i.test(v.trim()) ? v.trim() : null);

async function publishIgStory(abs, post, { igUserId, pageToken, video }) {
  const params = { media_type: 'STORIES', access_token: pageToken };
  let uploadPath = null;
  if (post.type === 'image') {
    const publicUrl = effectivePublicUrl(post, loadClientConfig());
    if (!publicUrl) {
      throw Object.assign(new Error('an Instagram photo story needs a public image URL (set imageUrl, or set a public media host in Settings)'), { fbCode: 'unsupported' });
    }
    params.image_url = publicUrl;
  } else {
    const videoUrl = video.cut ? publicHttpsUrl(post.storyVideoUrl) : publicHttpsUrl(post.videoUrl);
    if (videoUrl) params.video_url = videoUrl;
    else { params.upload_type = 'resumable'; uploadPath = video.path; }
  }
  const make = async () => {
  console.log(`[info] ${post.id}: creating IG STORIES container${params.image_url ? ' from the public image URL' : params.video_url ? ' (video_url)' : ' (resumable)'}...`);
  const container = await graph('POST', `/${igUserId}/media`, params);
  if (uploadPath) await igResumableUpload(container.id, uploadPath, pageToken);
  await pollContainer(container.id, pageToken, params.video_url ? 10 * 60 * 1000 : undefined);
  return container.id;
  };
  return (await publishContainer({ abs, post, idField: 'igStoryId', graph, igUserId, token: pageToken, story: true, make })).id;
}

// Facebook Page story. Video: POST /{page-id}/video_stories upload_phase=start -> video_id
// + upload_url, the bytes to the upload_url (the shared rupload helper the reel uses), then
// upload_phase=finish -> { success, post_id }. Photo: the local bytes as an UNPUBLISHED
// /{page-id}/photos upload -> photo id, then POST /{page-id}/photo_stories photo_id ->
// { success, post_id }. Returns the story's post id (the upload id when Meta sends none).
// Only photo_stories and the finish publish (C1/C3s): markIntent writes the story marker
// right before them, and they run through runPublishingCall, so an answer without a verdict
// is publish_pending_check and the next run checks the Page's stories first.
async function publishFbStory(post, { pageId, pageToken, mediaPath, video, markIntent = async () => {} }) {
  if (post.type === 'image') {
    const problem = fbPhotoFileProblem(mediaPath, fs.statSync(mediaPath).size);
    if (problem) throw Object.assign(new Error(problem.reason), { fbCode: 'unsupported' });
    const photo = await fbStep('FB story photo upload', () => uploadFbPhoto(pageId, pageToken, mediaPath, { published: 'false' }));
    await markIntent({ at: new Date().toISOString(), kind: 'story', photoId: String(photo.id) });
    const res = await runPublishingCall('FB photo story', () => graph('POST', `/${pageId}/photo_stories`, { photo_id: photo.id, access_token: pageToken }));
    if (res && res.success === false) throw storyRefused(`FB photo story: Meta answered success:false ${JSON.stringify(res)}`);
    return String(res.post_id || photo.id);
  }
  const start = await fbStep('FB video story start', () => graph('POST', `/${pageId}/video_stories`, { upload_phase: 'start', access_token: pageToken }));
  const videoId = start.video_id;
  const uploadUrl = start.upload_url || `${RUPLOAD_VIDEO}/${videoId}`;
  await fbRuploadVideo(uploadUrl, pageToken, video.path, `FB story rupload ${videoId}`);
  return finishFbVideoStory(pageId, pageToken, videoId, { markIntent });
}

// The video_stories finish: the call that publishes a video story. Also the C3s re-finish
// of the SAME video when an earlier finish left it a draft.
async function finishFbVideoStory(pageId, pageToken, videoId, { markIntent = async () => {} } = {}) {
  await markIntent({ at: new Date().toISOString(), kind: 'story', videoId: String(videoId) });
  const res = await runPublishingCall(`FB video story finish (${videoId})`, () => graph('POST', `/${pageId}/video_stories`, { upload_phase: 'finish', video_id: videoId, access_token: pageToken }));
  if (res && res.success === false) throw storyRefused(`FB video story finish: Meta answered success:false ${JSON.stringify(res)}`);
  return String(res.post_id || videoId);
}

// Meta answered the publishing call with success:false: a verdict (nothing went live), so
// the marker goes like on a definitive 4xx and the next run publishes normally.
function storyRefused(message) {
  const err = new Error(message);
  err.clearMarker = true;
  return err;
}

async function cmdPublishDue(args) {
  if (metaLanePaused('publish-due')) return;
  const { abs, plan } = loadPlan(args.plan);
  const pageId = requireEnv('META_PAGE_ID');
  const pageToken = requireEnv('META_PAGE_TOKEN');
  const igUserId = requireEnv('META_IG_USER_ID');
  let containers = 0;
  const igMedia = (p) => { containers += 1; return graph('POST', `/${igUserId}/media`, p); };
  // People on Instagram (lib/ig-people.mjs, beta). What Instagram said about them goes on the post
  // with the next savePlan, like the media id.
  const sendWithPeople = async (post, run) => {
    if (hasIgPeople(post) && !heldBetas(post).includes('instagramPeople')) throw Object.assign(new Error(betaOffMessage('instagramPeople')), { fbCode: 'unsupported' });
    const before = containers;
    // Who is left out is in the plan before the post is public: the answer can get lost.
    const onDrop = async (names) => { post.igPeopleResult = { at: new Date().toISOString(), without: [...names] }; await savePlan(abs, plan, [post.id]); };
    try {
      const { media, without } = await withIgPeople({ post, drop: loadClientConfig().igNameRefused === 'drop', run, onDrop });
      // No new container: an earlier one went out, with the people it was made for.
      if (without.length || (post.igPeopleResult && containers > before)) post.igPeopleResult = without.length ? { at: new Date().toISOString(), without } : null;
      if (without.length) console.log(`[warn] ${post.id}: Instagram did not accept ${without.map((n) => `@${n}`).join(', ')}; the post went out without (posting.igNameRefused is "drop").`);
      return media;
    } catch (err) {
      if (err.fbCode === IG_NAME_REFUSED) post.igPeopleResult = { at: new Date().toISOString(), refused: err.names };
      throw err;
    }
  };
  const fbEnabled = facebookPublishingEnabled();
  const now = Date.now();
  let published = 0;

  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (post.executionMode !== 'fully-scheduled') continue;
    if (post.status !== 'planned') continue;
    // Fail-closed approval (SS-01): missing field = draft = never publish.
    if ((post.approval || 'draft') !== 'approved') {
      console.log(`[skip] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish.`);
      continue;
    }
    // Publish hold (lib/publish-hold.mjs): the failure cap is spent - never re-fire on
    // its own. Backstop for direct CLI/cloud-dispatched runs; the scheduler's lanesOwed
    // already drops a held post from the fire loop. Reschedule or edit clears the hold.
    if (holdStops(post, 'meta')) {
      console.log(`[skip] ${post.id}: publish hold after repeated failures (${post.publishHold.code ?? post.publishHold.message ?? 'unknown'}) - reschedule or edit the post to retry.`);
      continue;
    }
    const platforms = post.platforms || [];
    // FB publishes full-bleed reels (video_reels) and, since issue #7, single- and
    // multi-photo Page posts (type=image / type=carousel, publishFacebookPhotos); IG
    // publishes reels + stories + feed images + carousels. FB is gated by the per-client
    // platform policy (deny-by-default); a disabled FB target is skipped while IG still
    // publishes.
    // "Also as story": the story targets of this post (instagram/facebook in platforms,
    // alsoStory:true, eligible type). A Facebook story counts as Facebook-targeted even
    // when the main type would not publish on Facebook (a type=video post), but only
    // with facebook in platforms and the platform policy allowing it.
    const storyLanes = storyLanesFor(post);
    const fbMainTargeted = platforms.includes('facebook') && (post.type === 'reel' || isFbPhotoPost(post) || isFbTextPost(post));
    const fbStoryTargeted = platforms.includes('facebook') && storyLanes.includes('facebook');
    const fbTargeted = fbMainTargeted || fbStoryTargeted;
    if (fbTargeted && !fbEnabled) console.log(`[skip] ${post.id}: facebook publishing is disabled by platform policy (instagram unaffected).`);
    const wantsFb = fbMainTargeted && fbEnabled;
    const wantsFbStory = fbStoryTargeted && fbEnabled;
    const wantsIg = platforms.includes('instagram');
    const wantsIgStory = wantsIg && storyLanes.includes('instagram');
    if (!wantsFb && !wantsIg && !wantsFbStory) continue;
    const dueMs = Date.parse(post.scheduledAt);
    if (Number.isNaN(dueMs) || dueMs > now) continue;

    // Fresh-bytes caption backstop: platformValidate caps the caption at author time,
    // but a stale-queued cloud job (singletonKey dedupe) can carry a clean verdict past
    // a later edit. Refuse an over-cap caption per targeted lane BEFORE any Graph call so
    // the platform never rejects it for us (IG 2200, FB 63206 - lib/caption.mjs). Skip
    // only the over-cap lane; the other half may still be within its own cap.
    const igCapBlock = wantsIg ? captionBlocker(laneCaption(post, 'instagram'), 'instagram') : null;
    const fbCapBlock = wantsFb ? captionBlocker(laneCaption(post, 'facebook'), 'facebook') : null;
    if (igCapBlock || fbCapBlock) {
      if (igCapBlock) { console.log(`[warn] ${post.id}: ${igCapBlock} - skipping IG.`); RUN.results.push(captionBlockRow(post, 'instagram', igCapBlock)); }
      if (fbCapBlock) { console.log(`[warn] ${post.id}: ${fbCapBlock} - skipping FB.`); RUN.results.push(captionBlockRow(post, 'facebook', fbCapBlock)); }
      if ((!wantsIg || igCapBlock) && (!wantsFb || fbCapBlock) && !wantsFbStory) continue; // every wanted lane blocked
    }

    const lateMin = Math.round((now - dueMs) / 60000);
    if (lateMin > 15) console.log(`[warn] ${post.id}: publishing ${lateMin} min late (catch-up).`);

    // The FB half is done once its own id exists: fbReelId for a reel, fbPostId for a photo
    // post. Mark posted only when every wanted half is in (a mid-failure stays planned and
    // the minted half's id fences it from re-posting on the retry).
    const fbDone = () => !wantsFb || (post.type === 'reel' ? Boolean(post.fbReelId) : Boolean(post.fbPostId));
    const igDone = () => !wantsIg || Boolean(post.igMediaId);
    // The story targets count too: a post with alsoStory is posted only once its stories
    // are out as well (a failed story keeps it planned; the next run publishes only the
    // story, the minted main ids fence the reel/photo from posting twice).
    const storiesDone = () => (!wantsIgStory || Boolean(post.igStoryId)) && (!wantsFbStory || Boolean(post.fbStoryId));
    const markPostedIfDone = async () => {
      if (post.status === 'posted' || !fbDone() || !igDone() || !storiesDone()) return false;
      post.status = 'posted';
      post.postedAt = new Date(now).toISOString();
      await savePlan(abs, plan, [post.id]);
      published += 1;
      return true;
    };

    // Issue #7: the Facebook photo half (type=image single photo / type=carousel
    // multi-photo), from the LOCAL render bytes. Runs before the IG half so a mixed post's
    // FB outcome never depends on IG's. Idempotent via fbPostId.
    if (wantsFb && !fbCapBlock && (isFbPhotoPost(post) || isFbTextPost(post)) && !post.fbPostId) {
      const pre = fbPhotoPreflight(plan, post);
      const action = post.type === 'carousel' ? 'publish-carousel' : isFbTextPost(post) ? 'publish-text' : 'publish-photo';
      // C1: the intent marker, persisted before the publishing call leaves.
      const markIntent = async (marker) => { post.fbPublishPending = marker; await savePlan(abs, plan, [post.id]); };
      if (args['dry-run']) {
        console.log(`[dry] ${post.id}: would ${post.fbPublishPending ? 'check the Page for an unconfirmed FB publish, then maybe ' : ''}publish a FB ${post.type === 'carousel' ? `multi-photo post of ${(pre.photos || []).length}` : isFbTextPost(post) ? 'text post' : 'single-photo post'}`);
      } else {
        try {
          // C2: an earlier attempt left a marker. Settle, check the Page against the MARKER,
          // adopt the one strict match; publish only when the attempt provably did not land.
          let result = null;
          if (post.fbPublishPending) {
            const r = await resolvePendingFb(pageId, pageToken, post.fbPublishPending);
            if (r.wait) throw pendingCheckError(null, `checking the Page after ${new Date(r.at + PUBLISH_SETTLE_MS).toISOString()}`);
            if (r.adopt) result = { postId: r.adopt.id, adopted: true, permalink: r.adopt.permalink };
          }
          if (!result && pre.block) {
            console.log(`[warn] ${post.id}: ${pre.block.errorMessage} - skipping FB.`);
            RUN.results.push({ postId: post.id, platform: 'facebook', action: 'publish', ok: false, ...pre.block });
          } else {
            if (!result) {
              console.log(`[info] ${post.id}: publishing FB ${post.type === 'carousel' ? `multi-photo post (${pre.photos.length} photos)` : isFbTextPost(post) ? 'text post' : 'photo post'}...`);
              if (isFbTextPost(post)) result = await publishFacebookText(pageId, pageToken, { caption: laneCaption(post, 'facebook'), link: post.link, markIntent });
              else result = await publishFacebookPhotos(pageId, pageToken, pre.photos, { caption: laneCaption(post, 'facebook'), altText: post.altText || '', markIntent });
            }
            const postId = result.postId;
            post.fbPostId = postId;
            post.fbPublishPending = null;
            appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action, ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR, ...(result.adopted ? { adopted: true } : {}) });
            await savePlan(abs, plan, [post.id]);
            const permalink = result.permalink || await fbPermalink(postId, pageToken);
            RUN.results.push({ postId: post.id, platform: 'facebook', action, ok: true, id: postId, ...(permalink ? { permalink } : {}), ...(result.adopted ? { adopted: true } : {}) });
            console.log(result.adopted
              ? `[ok] ${post.id}: the Page already shows this post (${postId}) after an unconfirmed publish: adopted, not posted again.`
              : `[ok] ${post.id}: published on Facebook (post ${postId}).`);
          }
        } catch (err) {
          // A definitive 4xx refusal published nothing: the marker goes. Every other outcome
          // keeps it, so the next run checks before it publishes.
          if (err.clearMarker) post.fbPublishPending = null;
          appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action, ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
          await savePlan(abs, plan, [post.id]);
          RUN.results.push({ postId: post.id, platform: 'facebook', action, ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable, ...(post.fbPublishPending ? { fbPublishPending: post.fbPublishPending } : {}) });
          console.error(`[err] ${post.id}: FB ${isFbTextPost(post) ? 'text' : 'photo'} post failed - ${err.message}`);
          if (err.fbCode === 368) {
            RUN.blocked368 = true;
            await reportMetaBlock(err);
            break;
          }
        }
      }
    }

    // A text post has no media and no Instagram half: Facebook was all of it.
    if (isFbTextPost(post) && wantsFb) { await markPostedIfDone(); continue; }

    // Spec 05 + 39: a native Instagram carousel (media_type=CAROUSEL) - 2..20 child
    // containers. The FB multi-photo half ran above (issue #7); this is the IG half.
    // Fail-closed BEFORE any Graph call (count/cap + slides-on-disk).
    // IMAGE children publish from a PUBLIC per-slide `url` (Graph has no local-image
    // upload) via an image_url child container; an image slide WITHOUT a url emits an
    // honest ok:false row (no half-post). VIDEO children upload via the resumable path.
    if (isCarouselPost(post)) {
      if (!wantsIg || post.igMediaId) { await markPostedIfDone(); continue; }
      const postingCfg = loadClientConfig();
      const slides = carouselItems(post).map((it) => ({
        path: resolveMediaPath(plan, { file: it.file, path: it.path }),
        url: effectiveSlideUrl(it, postingCfg),
      }));
      const blocker = carouselBlocker(post, 'instagram', slides.map((s) => ({ exists: Boolean(s.path) })));
      if (blocker) {
        console.log(`[warn] ${post.id}: ${blocker} - skipping.`);
        RUN.results.push(carouselBlockRow(post, 'instagram', blocker));
        continue;
      }
      // The single-source degrade reason lives in lib/carousel.mjs carouselUnsupported
      // (spec 39: only image slides LACKING a url degrade) - the shared helper keeps
      // this engine, the validator and the mock driver on one string.
      const unsupported = carouselUnsupported(post, 'instagram', postingCfg);
      if (unsupported) {
        console.log(`[warn] ${post.id}: ${unsupported} - skipping.`);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish', ok: false, errorCode: 'unsupported', errorMessage: unsupported });
        continue;
      }
      if (args['dry-run']) { console.log(`[dry] ${post.id}: would publish an IG carousel of ${slides.length} children.`); continue; }
      // PRE-FIRE fail-safe (B1): if any IMAGE slide's public URL is DETERMINISTICALLY
      // dead (404/410 or non-image bytes), Meta's server-side fetch would 9004 every
      // child - skip the doomed Graph POSTs and record ONE honest failure whose
      // diagnosis (MEDIA_URL_DEAD_MARK) parks the post on strike 1, instead of the
      // 2026-08 storm of re-fires. Fail-open: a transient/inconclusive probe proceeds.
      let deadSlide = null;
      for (const s of slides) {
        if (carouselItemKind({ path: s.path }) === 'image' && s.url) {
          deadSlide = await deadMediaUrlDiagnosis(s.url);
          if (deadSlide) break;
        }
      }
      if (deadSlide) {
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-carousel', ok: false, errorCode: 9004, errorMessage: deadSlide.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish', ok: false, errorCode: 9004, errorMessage: deadSlide.slice(0, 300) });
        console.error(`[err] ${post.id}: IG carousel not fired - ${deadSlide}`);
        continue;
      }
      console.log(`[info] ${post.id}: assembling IG carousel (${slides.length} children)...`);
      try {
        const make = async (who) => {
        const childIds = [];
        for (const [i, slide] of slides.entries()) {
          if (carouselItemKind({ path: slide.path }) === 'image') {
            const named = slides.findIndex((s) => path.basename(s.path) === path.basename(slide.path)) === i; // two files of one name: the first
            // Spec 39 §4c: an IMAGE child is a plain image_url container (no
            // media_type param; IMAGE is the Graph default), fetched by Meta.
            const child = await namedContainer(igMedia, { image_url: slide.url, is_carousel_item: 'true', ...((post.altText || '').trim() ? { alt_text: post.altText.trim() } : {}), access_token: pageToken }, { tags: named ? who.tags.filter((t) => t.file === path.basename(slide.path)) : [] });
            await pollContainer(child.id, pageToken);
            childIds.push(child.id);
            continue;
          }
          const child = await graph('POST', `/${igUserId}/media`, { media_type: 'VIDEO', is_carousel_item: 'true', upload_type: 'resumable', access_token: pageToken });
          await igResumableUpload(child.id, slide.path, pageToken);
          await pollContainer(child.id, pageToken);
          childIds.push(child.id);
        }
        const parent = await namedContainer(igMedia, { media_type: 'CAROUSEL', caption: laneCaption(post, 'instagram'), children: childIds.join(','), access_token: pageToken }, { coauthors: who.coauthors });
        await pollContainer(parent.id, pageToken);
        return parent.id;
        };
        const media = await sendWithPeople(post, (who) => publishContainer({ abs, post, idField: 'igMediaId', graph, igUserId, token: pageToken, caption: laneCaption(post, 'instagram'), make: () => make(who) }));
        post.igMediaId = media.id;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-carousel', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish', ok: true, id: media.id });
        console.log(`[ok] ${post.id}: IG carousel published (media id ${media.id}).`);
        await markPostedIfDone();
      } catch (err) {
        if (err.fbCode === 9004) {
          let diag = null;
          for (const s of slides) {
            if (s.url) diag = await mediaFetchDiagnosis(s.url);
            if (diag) break;
          }
          if (diag) err.message = `${err.message} | ${diag}`;
        }
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-carousel', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable });
        console.error(`[err] ${post.id}: IG carousel failed - ${err.message}`);
        if (err.fbCode === 368) { RUN.blocked368 = true; await reportMetaBlock(err); break; }
      }
      continue;
    }

    const mediaPath = resolveMediaPath(plan, post);
    if (!mediaPath) {
      console.log(`[warn] ${post.id}: due but local media not found (${post.path || post.file}) - skipping.`);
      continue;
    }
    // Spec 39: type=image publishes via the IG IMAGE branch below (Graph fetches a
    // public image_url; the local render satisfies the media gates + preview). The
    // extension bailout stays for the genuinely-video types, whose resumable upload
    // needs a video file.
    if (!/\.(mp4|mov)$/i.test(mediaPath) && post.type !== 'image') {
      console.log(`[warn] ${post.id}: ${post.type} needs a video render (.mp4/.mov) - skipping.`);
      continue;
    }
    // Fresh-bytes A/V-sync backstop: probe the ACTUAL video bytes about to upload (not the
    // manifest's author-time avSyncOk, which is stale after a same-path re-render). A
    // measured desync over the drift ceiling is a non-retriable IG rupload rejection, so
    // refuse it here per targeted lane. Self-gates on non-video (the image branch below
    // uses a public URL, so its jpg render never probes).
    const avBlock = await avSyncBlocker(mediaPath);
    if (avBlock) {
      console.log(`[warn] ${post.id}: ${avBlock} - skipping.`);
      if (wantsIg) RUN.results.push(avSyncBlockRow(post, 'instagram', avBlock));
      if (wantsFb) RUN.results.push(avSyncBlockRow(post, 'facebook', avBlock));
      continue;
    }

    if (args['dry-run']) {
      const targets = [
        wantsFb && post.type === 'reel' && !post.fbReelId ? 'FB-reel' : null,
        wantsIg && !post.igMediaId ? `IG-${post.type}` : null,
        wantsIgStory && !post.igStoryId ? 'IG-story' : null,
        wantsFbStory && !post.fbStoryId ? 'FB-story' : null,
      ].filter(Boolean).join(' + ');
      console.log(`[dry] ${post.id}: would publish ${targets || '(nothing - already done)'} from ${mediaPath}`);
      continue;
    }

    // Facebook full-bleed Reel (POST /video_reels, PUBLISHED). Per-platform idempotent via fbReelId.
    if (wantsFb && post.type === 'reel' && !post.fbReelId) {
      console.log(`[info] ${post.id}: publishing full-bleed FB Reel...`);
      try {
        // C2/C3: an earlier finish left a marker. Settle, then the video's own status decides
        // (adopt an accepted reel, publish afresh only when it provably did not land).
        let vid = null;
        let adoptedReel = false;
        const pending = post.fbPublishPending;
        if (pending) {
          const r = await resolvePendingFb(pageId, pageToken, pending);
          if (r.wait) throw pendingCheckError(null, `checking the reel after ${new Date(r.at + PUBLISH_SETTLE_MS).toISOString()}`);
          if (r.adopt) { vid = r.adopt.id; adoptedReel = true; }
          if (r.refinish) {
            // C3 revised: the same video, finished again (a fresh marker first).
            const markIntent = async (marker) => { post.fbPublishPending = marker; await savePlan(abs, plan, [post.id]); };
            console.log(`[info] ${post.id}: FB reel ${r.refinish.videoId} is still a draft after an unconfirmed finish: finishing the same video again.`);
            await finishFacebookReel(pageId, pageToken, r.refinish.videoId, { caption: laneCaption(post, 'facebook'), markIntent });
            vid = r.refinish.videoId;
          }
        }
        if (!vid) {
          const markIntent = async (marker) => { post.fbPublishPending = marker; await savePlan(abs, plan, [post.id]); };
          ({ videoId: vid } = await publishFacebookReel(pageId, pageToken, mediaPath, { caption: laneCaption(post, 'facebook'), videoState: 'PUBLISHED', markIntent }));
        }
        // An adopted reel is accepted and may still be processing (C3): no wait for it here.
        if (!adoptedReel) await pollVideoReady(vid, pageToken);
        post.fbReelId = vid;
        post.fbPublishPending = null;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'publish-reel', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'publish-reel', ok: true, id: vid });
        console.log(`[ok] ${post.id}: published on Facebook (reel ${vid}).`);
        // Cover (override or render-sibling title card): cosmetic + non-fatal - the
        // publish stands either way.
        const fbCover = resolveCoverPath(post, mediaPath);
        if (fbCover) {
          try {
            await setFbReelThumbnail(vid, fbCover, pageToken);
            RUN.results.push({ postId: post.id, platform: 'facebook', action: 'set-thumbnail', ok: true, id: vid });
            console.log(`[ok] ${post.id}: custom FB cover applied.`);
          } catch (err) {
            RUN.results.push({ postId: post.id, platform: 'facebook', action: 'set-thumbnail', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
            console.log(`[warn] ${post.id}: FB cover failed (reel keeps the default cover) - ${err.message}`);
          }
        }
      } catch (err) {
        if (err.clearMarker) post.fbPublishPending = null;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'publish-reel', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'publish-reel', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable, ...(post.fbPublishPending ? { fbPublishPending: post.fbPublishPending } : {}) });
        console.error(`[err] ${post.id}: FB Reel failed - ${err.message}`);
        if (err.fbCode === 368) {
          RUN.blocked368 = true;
          await reportMetaBlock(err);
          break;
        }
      }
    }

    // Spec 39 §4b: the Instagram feed IMAGE. Graph has NO local-image upload - an
    // IMAGE container publishes from the operator's public URL (effectivePublicUrl:
    // manual imageUrl today, the §4.0 media-mirror seam later). No effective URL is
    // the FAIL-CLOSED BACKSTOP: a structured ok:false row, never the silent bare
    // continue this branch replaced (Pruefen is advisory, so only the engine can
    // prevent the silent skip). alt_text rides the IMAGE container only (spec 21's
    // IG coverage gate, closed here).
    if (wantsIg && !post.igMediaId && post.type === 'image') {
      const publicUrl = effectivePublicUrl(post, loadClientConfig());
      if (!publicUrl) {
        const msg = 'instagram feed image needs a public image URL (set imageUrl, or set a public media host in Settings)';
        console.log(`[warn] ${post.id}: ${msg} - skipping.`);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish', ok: false, errorCode: 'unsupported', errorMessage: msg });
        continue;
      }
      // PRE-FIRE fail-safe (B1): if the public URL is DETERMINISTICALLY dead, skip the
      // doomed container POST and record one honest failure (parks on strike 1) rather
      // than letting Meta 9004 it. Fail-open on a transient/inconclusive probe.
      const deadImg = await deadMediaUrlDiagnosis(publicUrl);
      if (deadImg) {
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-image', ok: false, errorCode: 9004, errorMessage: deadImg.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish-image', ok: false, errorCode: 9004, errorMessage: deadImg.slice(0, 300) });
        console.error(`[err] ${post.id}: IG feed image not fired - ${deadImg}`);
        continue;
      }
      try {
        const make = async (who) => {
        console.log(`[info] ${post.id}: creating IG IMAGE container from ${publicUrl}...`);
        const containerParams = { image_url: publicUrl, caption: laneCaption(post, 'instagram'), access_token: pageToken };
        if ((post.altText || '').trim()) containerParams.alt_text = post.altText.trim();
        const container = await namedContainer(igMedia, containerParams, who);
        await pollContainer(container.id, pageToken);
        return container.id;
        };
        const media = await sendWithPeople(post, (who) => publishContainer({ abs, post, idField: 'igMediaId', graph, igUserId, token: pageToken, caption: laneCaption(post, 'instagram'), make: () => make(who) }));
        post.igMediaId = media.id;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-image', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish-image', ok: true, id: media.id });
        console.log(`[ok] ${post.id}: feed image published on Instagram (media id ${media.id}).`);
        if (post.firstComment) {
          try {
            await graph('POST', `/${media.id}/comments`, { message: post.firstComment, access_token: pageToken });
            console.log(`[ok] ${post.id}: first comment added.`);
          } catch (err) {
            console.log(`[warn] ${post.id}: first comment failed - ${err.message}`);
          }
        }
      } catch (err) {
        if (err.fbCode === 9004) {
          const diag = await mediaFetchDiagnosis(publicUrl);
          if (diag) err.message = `${err.message} | ${diag}`;
        }
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: 'publish-image', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'publish-image', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable });
        console.error(`[err] ${post.id}: IG feed image failed - ${err.message}`);
        if (err.fbCode === 368) {
          RUN.blocked368 = true;
          await reportMetaBlock(err);
          break;
        }
      }
    }

    // Instagram Reel or Story. Stories take NO caption/share_to_feed/firstComment (API ignores them).
    if (wantsIg && !post.igMediaId && post.type !== 'image') {
      const isStory = post.type === 'story';
      try {
        const make = async (who) => {
        const people = { ...who, video: true, story: isStory };
        // Two ways to hand IG the bytes. rupload processes the video INSIDE the upload request
        // and gives up after ~35s with HTTP 400 ProcessingFailedError (measured 2026-10-22: every
        // pass returned in <=26s, every failure at 35-37s regardless of file size; a 70s reel
        // needs ~64s, so it passes only on a rare fast spell, and a failed container sits IN_PROGRESS).
        // video_url lets Meta fetch and process asynchronously; we poll status_code instead.
        // videoUrl is a transport field the cloud injects on its staged plan (a presigned GET of
        // the sha256-verified media object), never operator content (not in UPDATABLE_FIELDS).
        const videoUrl = /^https:\/\/\S+$/i.test(post.videoUrl || '') ? post.videoUrl.trim() : null;
        console.log(`[info] ${post.id}: creating IG ${videoUrl ? 'video_url' : 'resumable'} ${isStory ? 'STORIES' : 'REELS'} container...`);
        const containerParams = { media_type: isStory ? 'STORIES' : 'REELS', access_token: pageToken };
        if (videoUrl) containerParams.video_url = videoUrl;
        else containerParams.upload_type = 'resumable';
        if (!isStory) {
          containerParams.caption = laneCaption(post, 'instagram');
          containerParams.share_to_feed = 'true';
          // IG cover control exists ONLY at container creation. Two forms:
          //  - cover_url: a PUBLIC image URL (set_cover coverUrl mode) - lets a
          //    calling-app-designed GRID-SAFE title card survive the profile-grid
          //    centre-crop. Preferred when present; the retry below drops it if IG
          //    rejects the param so a publish can never fail over a cover.
          //  - thumb_offset: a frame offset (milliseconds) - the fallback.
          if (post.cover?.source === 'url' && /^https:\/\/\S+$/i.test(post.cover.url || '')) {
            containerParams.cover_url = post.cover.url.trim();
            console.log(`[info] ${post.id}: IG cover via cover_url (grid-safe title card).`);
          } else if (post.cover?.source === 'frame' && Number.isFinite(post.cover.offsetMs)) {
            containerParams.thumb_offset = String(Math.max(0, Math.round(post.cover.offsetMs)));
            console.log(`[info] ${post.id}: IG cover frame at ${containerParams.thumb_offset} ms (thumb_offset).`);
          } else if (post.cover) {
            containerParams.thumb_offset = '0';
            console.log(`[warn] ${post.id}: IG takes a frame offset or a public cover_url - a local file cover is not applied; used the frame-0 title card instead.`);
          } else {
            // No explicit cover: frame 0. The render pipeline BAKES the designed
            // title card into the video's first frame (a short hold), so frame 0
            // IS the cover the app displays. A client whose video fades in from
            // black sets an explicit frame/url cover via set_cover instead.
            // (The old 1000 ms default skipped exactly past the baked card.)
            containerParams.thumb_offset = '0';
            console.log(`[info] ${post.id}: IG cover = frame 0 (no explicit cover; the render pipeline bakes the title card there).`);
          }
        }
        let container;
        try {
          container = await namedContainer(igMedia, containerParams, people);
        } catch (coverErr) {
          // A rejected cover_url must never sink a publish: drop it, fall back to a
          // frame, and retry once. Any non-cover error rethrows unchanged.
          if (containerParams.cover_url && coverErr.fbCode !== IG_NAME_REFUSED) {
            console.log(`[warn] ${post.id}: IG rejected cover_url (${coverErr.message}) - retrying with a frame cover.`);
            delete containerParams.cover_url;
            containerParams.thumb_offset = containerParams.thumb_offset || '0';
            container = await namedContainer(igMedia, containerParams, people);
          } else {
            throw coverErr;
          }
        }
        if (videoUrl) {
          console.log(`[info] ${post.id}: IG fetches the video from the cloud media url; waiting for processing...`);
        } else {
          console.log(`[info] ${post.id}: uploading ${(fs.statSync(mediaPath).size / 1e6).toFixed(1)} MB from ${mediaPath}...`);
          await igResumableUpload(container.id, mediaPath, pageToken);
        }
        // Async processing of a ~70s reel took 64s; allow long reels room.
        await pollContainer(container.id, pageToken, videoUrl ? 10 * 60 * 1000 : undefined);
        return container.id;
        };
        const media = await sendWithPeople(post, (who) => publishContainer({ abs, post, idField: 'igMediaId', graph, igUserId, token: pageToken, story: isStory, caption: laneCaption(post, 'instagram'), make: () => make(who) }));
        post.igMediaId = media.id;
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: isStory ? 'publish-story' : 'publish-reel', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: isStory ? 'publish-story' : 'publish-reel', ok: true, id: media.id });
        console.log(`[ok] ${post.id}: published on Instagram (media id ${media.id}).`);

        if (!isStory && post.firstComment) {
          try {
            await graph('POST', `/${media.id}/comments`, { message: post.firstComment, access_token: pageToken });
            console.log(`[ok] ${post.id}: first comment added.`);
          } catch (err) {
            console.log(`[warn] ${post.id}: first comment failed - ${err.message}`);
          }
        }
      } catch (err) {
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'instagram', action: isStory ? 'publish-story' : 'publish-reel', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: isStory ? 'publish-story' : 'publish-reel', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable });
        console.error(`[err] ${post.id}: IG publish failed - ${err.message}`);
        if (err.fbCode === 368) {
          RUN.blocked368 = true;
          await reportMetaBlock(err);
          break;
        }
      }
    }

    // "Also as story": each story target runs once its lane's main publish has its id
    // (or, for a Facebook story on a type Facebook does not publish, on its own). Never
    // republishes the main post: the main ids fence those branches above.
    const storyTargets = [
      wantsIgStory && post.igMediaId && !post.igStoryId ? 'instagram' : null,
      wantsFbStory && fbDone() && !post.fbStoryId ? 'facebook' : null,
    ].filter(Boolean);
    if (storyTargets.length) {
      let video = { path: mediaPath, cut: false, tmp: null };
      let blocked368 = null;
      try {
        if (post.type !== 'image') video = await storyVideoSource(mediaPath, post.id);
        for (const lane of storyTargets) {
          let adopted = false;
          try {
            let id = null;
            if (lane === 'instagram') id = await publishIgStory(abs, post, { igUserId, pageToken, video });
            else {
              // C1/C3s: the same unconfirmed-publish contract as the FB reel and photo halves.
              // The story runs only once the main FB half has its id (fbDone), so any marker
              // here is the story's own; one of another kind is not ours to resolve or to
              // overwrite, so the owner decides.
              const markIntent = async (marker) => { post.fbPublishPending = marker; await savePlan(abs, plan, [post.id]); };
              const pending = post.fbPublishPending;
              if (pending && pending.kind !== 'story') throw unconfirmedError(null, `a pending Facebook ${pending.kind || 'publish'} that is not this story`);
              if (pending) {
                const r = await resolvePendingFb(pageId, pageToken, pending);
                if (r.wait) throw pendingCheckError(null, `checking the Page's stories after ${new Date(r.at + PUBLISH_SETTLE_MS).toISOString()}`);
                if (r.adopt) { id = r.adopt.id; adopted = true; }
                if (r.refinish) {
                  console.log(`[info] ${post.id}: FB story video ${r.refinish.videoId} is still a draft after an unconfirmed finish: finishing the same video again.`);
                  id = await finishFbVideoStory(pageId, pageToken, r.refinish.videoId, { markIntent });
                }
              }
              if (!id) id = await publishFbStory(post, { pageId, pageToken, mediaPath, video, markIntent });
              post.fbPublishPending = null;
            }
            if (lane === 'instagram') post.igStoryId = id; else post.fbStoryId = id;
            appendAttempt(post, { ts: new Date().toISOString(), platform: lane, action: 'publish-story', ok: true, errorCode: null, errorMessage: null, lateMin, actor: ACTOR, ...(adopted ? { adopted: true } : {}) });
            await savePlan(abs, plan, [post.id]);
            RUN.results.push({ postId: post.id, platform: lane, action: 'publish-story', ok: true, id, ...(video.cut ? { cutToSec: STORY_MAX_SECONDS } : {}), ...(adopted ? { adopted: true } : {}) });
            console.log(adopted
              ? `[ok] ${post.id}: the Page already shows this Facebook story (${id}) after an unconfirmed publish: adopted, not posted again.`
              : `[ok] ${post.id}: also published as a ${lane === 'instagram' ? 'Instagram' : 'Facebook'} story (${id}).`);
          } catch (err) {
            // A definitive refusal published nothing: the marker goes. Every other outcome
            // keeps it, so the next run checks the Page's stories before it publishes.
            if (lane === 'facebook' && err.clearMarker) post.fbPublishPending = null;
            appendAttempt(post, { ts: new Date().toISOString(), platform: lane, action: 'publish-story', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin, actor: ACTOR });
            await savePlan(abs, plan, [post.id]);
            RUN.results.push({ postId: post.id, platform: lane, action: 'publish-story', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), retriable: err.retriable, ...(lane === 'facebook' && post.fbPublishPending ? { fbPublishPending: post.fbPublishPending } : {}) });
            console.error(`[err] ${post.id}: ${lane} story failed - ${err.message}`);
            if (err.fbCode === 368) { blocked368 = err; break; }
          }
        }
      } catch (err) {
        // The cut itself failed (ffmpeg missing or broken): one honest failed attempt per
        // story target, nothing uploaded. The main publish already stands.
        for (const lane of storyTargets) {
          appendAttempt(post, { ts: new Date().toISOString(), platform: lane, action: 'publish-story', ok: false, errorCode: 'story_cut_failed', errorMessage: `could not cut the video to ${STORY_MAX_SECONDS}s for the story: ${err.message}`.slice(0, 300), lateMin, actor: ACTOR });
          RUN.results.push({ postId: post.id, platform: lane, action: 'publish-story', ok: false, errorCode: 'story_cut_failed', errorMessage: `could not cut the video to ${STORY_MAX_SECONDS}s for the story: ${err.message}`.slice(0, 300) });
        }
        await savePlan(abs, plan, [post.id]);
        console.error(`[err] ${post.id}: story video cut failed - ${err.message}`);
      } finally {
        if (video.tmp) fs.rmSync(video.tmp, { force: true });
      }
      if (blocked368) {
        RUN.blocked368 = true;
        await reportMetaBlock(blocked368);
        break;
      }
    }

    // Mark posted only when every required platform succeeded (mid-failure leaves it planned to retry).
    await markPostedIfDone();
  }

  console.log(`[done] publish-due complete - ${published} post(s) published.`);
}

async function cmdStatus(args) {
  const pageId = requireEnv('META_PAGE_ID');
  const pageToken = requireEnv('META_PAGE_TOKEN');
  console.log('[info] FB scheduled posts on the page (these are what the Planner shows):');
  const res = await graph('GET', `/${pageId}/scheduled_posts`, {
    fields: 'id,message,scheduled_publish_time',
    access_token: pageToken,
  });
  const rows = res.data || [];
  if (!rows.length) console.log('  (none)');
  for (const p of rows) {
    const when = new Date(p.scheduled_publish_time * 1000).toISOString();
    console.log(`  ${p.id}  ${when}  ${(p.message || '').slice(0, 60).replace(/\n/g, ' ')}`);
  }
  if (args.plan) {
    const { plan } = loadPlan(args.plan);
    console.log('\n[info] Plan entries (fb state fetched live - scheduled VIDEOS are hidden from the list edges above until they publish):');
    for (const post of plan.posts || []) {
      let fbState = '';
      if (post.fbPostId) {
        try {
          const v = await graph('GET', `/${post.fbPostId}`, { fields: 'scheduled_publish_time,published', access_token: pageToken });
          fbState = v.published ? ` fb=${post.fbPostId} PUBLISHED` : ` fb=${post.fbPostId} scheduled for ${v.scheduled_publish_time}`;
        } catch (err) {
          fbState = ` fb=${post.fbPostId} NOT FOUND (deleted?)`;
        }
      }
      console.log(`  ${post.id.padEnd(18)} ${post.status.padEnd(10)} ${post.scheduledAt}  mode=${post.executionMode}${fbState}${post.igMediaId ? ` ig=${post.igMediaId}` : ''}`);
    }
  }
}

// Delete/cancel a natively-scheduled FB post. Graph API's signature for "the
// object is already gone" on a DELETE is error code 100 (GraphMethodException)
// with error_subcode 33 ("Unsupported delete request... Object with ID ...
// does not exist"). That is precisely the end state a delete wants, so we
// swallow it as an idempotent success rather than raising engine_failure and
// stranding the plan row (mirrors yt-social.mjs cmdDelete / discord-social.mjs
// cmdDeleteEvent). Any OTHER error still throws.
async function cmdDelete(args) {
  if (!args.id) {
    console.error('Usage: node scripts/meta-social.mjs delete --id <fbPostId>');
    process.exit(2);
  }
  const pageToken = requireEnv('META_PAGE_TOKEN');
  try {
    await graph('DELETE', `/${args.id}`, { access_token: pageToken });
    console.log(`[ok] Deleted FB post ${args.id}.`);
  } catch (err) {
    if (err?.fbCode !== 100 || err?.fbSubcode !== 33) throw err;
    console.log(`[skip] FB post ${args.id} is already gone (code 100/33) - counting it cancelled.`);
    RUN.results.push({ platform: 'facebook', action: 'delete', ok: true, id: String(args.id), alreadyGone: true });
    return;
  }
  RUN.results.push({ platform: 'facebook', action: 'delete', ok: true, id: String(args.id) });
}

async function cmdFbReel(args) {
  if (metaLanePaused('fbreel')) return;
  // Facebook deny-by-default: refuse EVERY fbreel invocation (incl. DRAFT, which
  // still POSTs to graph-video.facebook.com against the Page) unless the active
  // client opts in. This is the last direct FB Graph path in the engine.
  if (!facebookPublishingEnabled()) {
    RUN.results.push({ platform: 'facebook', action: 'fbreel', ok: true, skipped: 'facebook_disabled' });
    console.log('[skip] facebook publishing is disabled by platform policy - fbreel is a no-op. Enable via config.platforms.facebook=true on a healthy Page.');
    return;
  }
  const pageId = requireEnv('META_PAGE_ID');
  const pageToken = requireEnv('META_PAGE_TOKEN');
  const state = (args.state || 'DRAFT').toUpperCase();
  let mediaPath = args.file || null;
  let caption = args.caption || '';
  let scheduledAt = args.at || null;
  if (args.plan && args.only) {
    const { plan } = loadPlan(args.plan);
    const post = (plan.posts || []).find((p) => p.id === args.only);
    if (!post) { console.error(`[err] post ${args.only} not found in plan`); process.exit(1); }
    // Fail-closed approval (SS-01) for anything that goes live; DRAFT uploads
    // stay allowed - they ARE the owner's quality-review path.
    if (state !== 'DRAFT' && (post.approval || 'draft') !== 'approved') {
      console.error(`[err] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish (DRAFT uploads are exempt).`);
      process.exit(1);
    }
    mediaPath = resolveMediaPath(plan, post);
    caption = laneCaption(post, 'facebook');
    scheduledAt = post.scheduledAt;
  }
  if (!mediaPath || !fs.existsSync(mediaPath)) { console.error(`[err] media not found: ${mediaPath}`); process.exit(1); }
  console.log(`[info] FB Reel ${state}: uploading ${(fs.statSync(mediaPath).size / 1e6).toFixed(1)} MB from ${mediaPath}...`);
  const { videoId } = await publishFacebookReel(pageId, pageToken, mediaPath, { caption, videoState: state, scheduledAt });
  console.log(`[ok] FB Reel created (video_id ${videoId}, state ${state}). Polling processing...`);
  const status = await pollVideoReady(videoId, pageToken);
  console.log(`[info] processing status: ${JSON.stringify(status)}`);
  try {
    const v = await graph('GET', `/${videoId}`, { fields: 'permalink_url,length,published,source,format', access_token: pageToken });
    console.log(`[info] permalink: ${v.permalink_url || '(draft - none yet)'}  length: ${v.length || '?'}s  published: ${v.published}`);
    if (Array.isArray(v.format)) {
      console.log('[info] renditions:');
      for (const f of v.format) console.log(`   ${f.filter}: ${f.width}x${f.height}`);
    }
    if (v.source) console.log(`[info] source URL present (HD master): ${v.source.slice(0, 90)}...`);
    console.log(`=RESULT=${JSON.stringify({ videoId, state, permalink: v.permalink_url || null, format: v.format || null, hasSource: Boolean(v.source) })}`);
  } catch (err) {
    console.log(`[warn] rendition query failed (often expected for DRAFT): ${err.message}`);
    console.log(`=RESULT=${JSON.stringify({ videoId, state, note: 'rendition fields unavailable for this state' })}`);
  }
}

// ---------- main ----------

// Post-hoc cover application for already-published FB reels (fbReelId set +
// post.cover materialized). IG has NO post-hoc cover API (container-creation
// only), so IG-only posts are skipped with an honest log line.
async function cmdSetThumbnail(args) {
  if (metaLanePaused('set-thumbnail')) return;
  const { abs, plan } = loadPlan(args.plan);
  const pageToken = requireEnv('META_PAGE_TOKEN');
  let applied = 0;
  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    const coverPath = resolveCoverPath(post, resolveMediaPath(plan, post));
    if (!coverPath) {
      if (args.only) console.log(`[skip] ${post.id}: no cover override and no <render>.jpg sibling (set one via pendpost first).`);
      continue;
    }
    if (!post.fbReelId) {
      if (post.igMediaId) console.log(`[skip] ${post.id}: IG has no post-hoc cover API (thumb_offset is container-creation-only) - cannot re-cover a published IG post.`);
      else if (args.only) console.log(`[skip] ${post.id}: no fbReelId yet - the cover applies automatically at publish.`);
      continue;
    }
    if (args['dry-run']) {
      console.log(`[dry] ${post.id}: would set FB reel ${post.fbReelId} cover from ${coverPath}.`);
      continue;
    }
    try {
      await setFbReelThumbnail(post.fbReelId, coverPath, pageToken);
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'set-thumbnail', ok: true, errorCode: null, errorMessage: null, lateMin: 0, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'facebook', action: 'set-thumbnail', ok: true, id: post.fbReelId });
      console.log(`[ok] ${post.id}: FB reel ${post.fbReelId} cover updated.`);
      applied += 1;
    } catch (err) {
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'facebook', action: 'set-thumbnail', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300), lateMin: 0, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'facebook', action: 'set-thumbnail', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${post.id}: FB cover failed - ${err.message}`);
      if (err.fbCode === 368) {
        RUN.blocked368 = true;
        await reportMetaBlock(err);
        break;
      }
    }
  }
  console.log(`[done] set-thumbnail complete - ${applied} cover(s) applied.`);
}

// Read-only metrics fetch (Phase E). Metric names on the Graph API churn
// across versions, so each surface tries a DESCENDING list of metric sets and
// falls back to plain count fields - whatever succeeds is reported, a total
// miss is an honest ok:false entry. Writes NOTHING (pendpost stores the
// envelope in its own state.json; plan files stay metric-free).
const IG_METRIC_SETS = [
  'views,reach,likes,comments,shares,saved,total_interactions',
  'reach,likes,comments,shares,saved',
  'plays,reach,likes,comments',
];
const FB_REEL_METRIC_SETS = [
  'blue_reels_play_count,post_impressions_unique',
  'total_video_views',
];

// FB Page post metrics (issue #7 photo posts), descending. post_impressions_unique is
// retired from Graph v25 (the insights reference), so it is only the last resort on the
// v24 the engine pins; post_media_view / post_total_media_view_unique are its successors.
const FB_POST_METRIC_SETS = [
  'post_media_view,post_total_media_view_unique,post_reactions_by_type_total,post_clicks',
  'post_media_view,post_total_media_view_unique',
  'post_impressions_unique',
];

function insightsToMetrics(data) {
  const metrics = {};
  for (const row of data?.data || []) {
    const value = row.values?.[0]?.value ?? row.total_value?.value;
    if (typeof value === 'number') metrics[row.name] = value;
    // A by-type breakdown (post_reactions_by_type_total = { like: n, love: n, ... }) reads
    // as its total.
    else if (value && typeof value === 'object' && Object.values(value).every((v) => typeof v === 'number')) {
      metrics[row.name] = Object.values(value).reduce((a, b) => a + b, 0);
    }
  }
  return metrics;
}

async function fetchIgInsights(mediaId, token) {
  for (const metric of IG_METRIC_SETS) {
    try {
      const metrics = insightsToMetrics(await graph('GET', `/${mediaId}/insights`, { metric, access_token: token }));
      if (Object.keys(metrics).length) return metrics;
    } catch (err) {
      if (metaPostGone(err)) throw err; // the media is gone: no other metric set will find it
      /* metric set not supported for this media - try the next */
    }
  }
  // Plain count fields exist on every media object - the floor, never empty.
  const media = await graph('GET', `/${mediaId}`, { fields: 'like_count,comments_count', access_token: token });
  return { likes: media.like_count ?? null, comments: media.comments_count ?? null };
}

async function fetchFbReelInsights(videoId, token) {
  for (const metric of FB_REEL_METRIC_SETS) {
    try {
      const metrics = insightsToMetrics(await graph('GET', `/${videoId}/video_insights`, { metric, access_token: token }));
      if (Object.keys(metrics).length) return metrics;
    } catch (err) {
      if (metaPostGone(err)) throw err; // surface the deletion, not a generic metric-set miss
      /* try the next set */
    }
  }
  throw new Error(`no supported video_insights metric set for ${videoId}`);
}

async function fetchFbPostInsights(postId, token) {
  for (const metric of FB_POST_METRIC_SETS) {
    try {
      const metrics = insightsToMetrics(await graph('GET', `/${postId}/insights`, { metric, access_token: token }));
      if (Object.keys(metrics).length) return metrics;
    } catch (err) {
      if (metaPostGone(err)) throw err;
      /* metric set not supported - try the next */
    }
  }
  // The count fields exist on every Page post: the floor, never empty.
  const p = await graph('GET', `/${postId}`, { fields: 'reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares', access_token: token });
  return {
    reactions: p.reactions?.summary?.total_count ?? null,
    comments: p.comments?.summary?.total_count ?? null,
    shares: p.shares?.count ?? 0,
  };
}

async function cmdInsights(args) {
  const { abs, plan } = loadPlan(args.plan);
  const pageToken = requireEnv('META_PAGE_TOKEN');
  // A permission (#10/#200) or token (#190) refusal is the same for every post: the
  // FIRST one ends the loop with one row, instead of failing every post the same way.
  // A per-post problem (a deleted media, #100) keeps going.
  const failRow = (post, platform, err) => {
    const stop = metaInsightsStopClass(err);
    RUN.results.push({
      postId: post.id, platform, action: 'insights', ok: false,
      ...(stop === 'needs_scope' ? { error: 'needs_scope' } : {}),
      errorCode: err.fbCode || 'engine_failure', errorMessage: describeFetchFailure(err).slice(0, 300),
    });
    console.log(`[warn] ${post.id}: ${platform === 'instagram' ? 'IG' : 'FB'} insights ${stop ? `stopped (${stop}) - the remaining posts would fail the same way` : 'failed'} - ${err.message}`);
    return Boolean(stop);
  };
  // A media deleted on the platform but still in the plan (#100 "does not exist") is a
  // per-post fact: one post_gone row, which pendpost records on that post's insights entry
  // and passes back here as --skip-gone (postId/platform, comma-separated) on later sweeps.
  const goneRow = (post, platform, id, err) => {
    RUN.results.push({ postId: post.id, platform, action: 'insights', ok: false, error: 'post_gone', id, errorCode: err.fbCode, errorMessage: err.message.slice(0, 300) });
    console.log(`[info] ${post.id}: ${platform === 'instagram' ? 'IG' : 'FB'} media ${id} no longer exists on the platform - recorded as gone.`);
  };
  const skipGone = new Set(typeof args['skip-gone'] === 'string' ? args['skip-gone'].split(',').map((x) => x.trim()).filter(Boolean) : []);
  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (post.igMediaId && !skipGone.has(`${post.id}/instagram`)) {
      try {
        const metrics = await fetchIgInsights(post.igMediaId, pageToken);
        RUN.results.push({ postId: post.id, platform: 'instagram', action: 'insights', ok: true, id: post.igMediaId, metrics });
        console.log(`[ok] ${post.id}: IG ${JSON.stringify(metrics)}`);
        // Its own try: numbers count without it, and the login may lack the right.
        try {
          const answers = await readCoauthors({ graph, id: post.igMediaId, token: pageToken, post });
          if (answers) { post.igCoauthors = answers; await savePlan(abs, plan, [post.id]); }
        } catch (err) { console.log(`[warn] ${post.id}: the co-authors' answers could not be read - ${err.message}`); }
      } catch (err) {
        if (metaPostGone(err)) goneRow(post, 'instagram', post.igMediaId, err);
        else if (failRow(post, 'instagram', err)) break;
      }
    }
    if (post.fbReelId && !skipGone.has(`${post.id}/facebook`)) {
      try {
        const metrics = await fetchFbReelInsights(post.fbReelId, pageToken);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'insights', ok: true, id: post.fbReelId, metrics });
        console.log(`[ok] ${post.id}: FB ${JSON.stringify(metrics)}`);
      } catch (err) {
        if (metaPostGone(err)) goneRow(post, 'facebook', post.fbReelId, err);
        else if (failRow(post, 'facebook', err)) break;
      }
    } else if (post.fbPostId && !skipGone.has(`${post.id}/facebook`)) {
      // Issue #7: a Page post (photo / multi-photo). A natively scheduled one has no
      // metrics before its slot, so it is read only once its due time has passed.
      const due = Date.parse(post.scheduledAt || '');
      if (post.status !== 'posted' && !(Number.isFinite(due) && due <= Date.now())) continue;
      try {
        const metrics = await fetchFbPostInsights(post.fbPostId, pageToken);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'insights', ok: true, id: post.fbPostId, metrics });
        console.log(`[ok] ${post.id}: FB ${JSON.stringify(metrics)}`);
      } catch (err) {
        if (metaPostGone(err)) goneRow(post, 'facebook', post.fbPostId, err);
        else if (failRow(post, 'facebook', err)) break;
      }
    }
  }
  console.log(`[done] insights complete - ${RUN.results.filter((r) => r.ok).length} fetched.`);
}

// Graph #100 "Unsupported get request. Object with ID '...' does not exist": the media was
// deleted on the platform. Per-post, never a lane failure. Other #100s (invalid parameter)
// are not deletions.
export function metaPostGone(err) {
  return err?.fbCode === 100 && /does not exist/i.test(String(err?.message || ''));
}

// The Graph refusals that are the same for every post: #10 / #200 (permission not
// granted) -> 'needs_scope', #190 (invalid or expired token) -> 'token', else null.
export function metaInsightsStopClass(err) {
  const code = err?.fbCode;
  if (code === 10 || code === 200) return 'needs_scope';
  if (code === 190) return 'token';
  return null;
}

// Parse the IG follower_demographics total_value.breakdowns array into
// {age:{...}, gender:{...}, country:{...}, city:{...}} - each requested
// dimension (age/gender/city/country) comes back as its own breakdown object
// (dimension_keys[0] names it), with `results[].dimension_values` joined as the
// bucket label and `value` as the count.
function parseIgDemographics(data) {
  const demographics = {};
  const breakdowns = data?.data?.[0]?.total_value?.breakdowns || [];
  for (const b of breakdowns) {
    const key = (b.dimension_keys || [])[0];
    if (!key) continue;
    const bucket = {};
    for (const r of b.results || []) {
      const label = (r.dimension_values || []).join(', ');
      if (label) bucket[label] = Number(r.value || 0);
    }
    demographics[key] = bucket;
  }
  return demographics;
}

// Account-scoped IG audience demographics (spec 07, Pattern P5) - called ONCE per
// evidence campaign by the insights sweep's generic account pass (spec 04). Needs
// Advanced Access to instagram_business_manage_insights; that gate degrades to the
// structured needs_scope shape (P9), never a throw. Emits ONE account row
// { postId:null, platform:'meta', action:'demographics', ok, scope:'account',
// demographics:{...} }.
async function cmdDemographics() {
  const accountRow = (extra) => ({ postId: null, platform: 'meta', action: 'demographics', scope: 'account', ...extra });
  const igUserId = readEnv('META_IG_USER_ID');
  const pageToken = readEnv('META_PAGE_TOKEN');
  if (!igUserId || !pageToken) {
    RUN.results.push(accountRow({ ok: false, errorCode: 'not_configured', errorMessage: 'META_IG_USER_ID / META_PAGE_TOKEN are not set' }));
    return;
  }
  try {
    const data = await graph('GET', `/${igUserId}/insights`, {
      metric: 'follower_demographics', metric_type: 'total_value', breakdown: 'age,gender,city,country', period: 'lifetime', access_token: pageToken,
    });
    RUN.results.push(accountRow({ ok: true, demographics: parseIgDemographics(data) }));
    console.log('[ok] demographics fetched.');
  } catch (err) {
    // Advanced Access not granted on instagram_business_manage_insights surfaces as
    // a generic permission error (code 10) rather than a distinct demographics code.
    if (err.fbCode === 10 || err.fbCode === 200) {
      RUN.results.push(accountRow({ ok: false, error: 'needs_scope', scope: 'instagram_business_manage_insights' }));
      console.log('[warn] demographics: instagram_business_manage_insights Advanced Access not granted - no audience data available yet.');
      return;
    }
    RUN.results.push(accountRow({ ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: describeFetchFailure(err).slice(0, 300) }));
    console.log(`[warn] demographics failed: ${err.message}`);
  }
}

// Download a served media_url to an OS temp file, ffprobe it for the actual
// width/height/bitrate, then always clean up. Fully fail-soft: any error (mock
// mode, timeout, non-200, unreadable mp4) returns null so the caller records no
// `served` block and the live/missing verdict is untouched.
async function probeServedRendition(mediaUrl) {
  if (resolveMode('meta') === 'mock') return null; // no real CDN in mock
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-verify-'));
  const tmp = path.join(dir, 'served.mp4');
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 30_000);
    let res;
    try {
      res = await fetch(mediaUrl, { signal: ctrl.signal });
    } finally {
      clearTimeout(to);
    }
    if (!res.ok) return null;
    fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
    const p = await probeMedia(tmp);
    if (!p || p.error || !p.width || !p.height) return null;
    return { width: p.width, height: p.height, bitrate: p.bitrate ?? null, probedAt: new Date().toISOString() };
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Read-only verification (read-back): confirm whether a handed-off post is
// actually live on Facebook/Instagram. Pure GET - NOT a write, so it is
// deliberately NOT in META_WRITE_COMMANDS and never gated by the lane-pause kill
// switch (pendpost's background sweep skips Meta when paused; the manual path
// always reads). Writes NOTHING - prints the envelope lib/verify.mjs persists.
async function cmdVerify(args) {
  const { plan } = loadPlan(args.plan);
  const pageToken = requireEnv('META_PAGE_TOKEN');
  const isMeta = (p) => { const pl = p.platforms || []; return pl.includes('facebook') || pl.includes('instagram'); };
  const missingRe = /does not exist|nonexisting|Unsupported get request|cannot be loaded/i;
  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (!isMeta(post)) continue;
    const platforms = post.platforms || [];
    const fbId = post.fbReelId || post.fbPostId;
    if (platforms.includes('facebook') && fbId) {
      try {
        const v = await graph('GET', `/${fbId}`, { fields: 'permalink_url,published', access_token: pageToken });
        const live = Boolean(v.published);
        RUN.results.push({ postId: post.id, platform: 'facebook', action: 'verify', ok: true, id: fbId, live, state: live ? 'published' : 'scheduled', permalink: v.permalink_url || null });
        console.log(`[ok] ${post.id}: FB verify live=${live}`);
      } catch (err) {
        if (missingRe.test(err.message || '')) {
          RUN.results.push({ postId: post.id, platform: 'facebook', action: 'verify', ok: true, id: fbId, live: false, state: 'missing', permalink: null });
        } else {
          RUN.results.push({ postId: post.id, platform: 'facebook', action: 'verify', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
        }
        console.log(`[warn] ${post.id}: FB verify - ${err.message}`);
      }
    }
    if (platforms.includes('instagram') && post.igMediaId) {
      try {
        // `username` rides along so the read-back also proves WHICH ACCOUNT the media
        // actually lives on. Nothing on a post recorded its destination before, which is
        // why the 25.07.2026 wrong-account publish had to be caught by eye four days
        // later. This is a platform-confirmed fact, strictly better than echoing back
        // the account id we already believed we used, and it costs no extra call.
        const v = await graph('GET', `/${post.igMediaId}`, { fields: 'permalink,username,media_url', access_token: pageToken });
        const row = { postId: post.id, platform: 'instagram', action: 'verify', ok: true, id: post.igMediaId, live: true, state: 'published', permalink: v.permalink || null, account: v.username || null };
        // Post-publish quality read-back: measure the rendition IG ACTUALLY serves for a
        // reel/video. A thin master (<8 Mbps) gets transcoded down to a pixelated 720p
        // (RCA 13.08.2026); this proves it after the fact. media_url is a MID-LADDER mp4
        // that under-measures the top rendition, so it is a floor (>=1080p = HD proof,
        // 720p = likely downscaled), never a ceiling. Fully fail-soft - a probe failure
        // returns null and never touches the live/state result above.
        const isVideo = post.type && post.type !== 'image' && post.type !== 'story';
        if (isVideo && v.media_url) {
          const served = await probeServedRendition(v.media_url);
          if (served) {
            row.served = served;
            console.log(`[ok] ${post.id}: IG served ${Math.min(served.width, served.height)}p @ ${served.bitrate ? (served.bitrate / 1e6).toFixed(1) : '?'} Mbps`);
          }
        }
        RUN.results.push(row);
        console.log(`[ok] ${post.id}: IG verify live=true${v.username ? ` account=@${v.username}` : ''}`);
      } catch (err) {
        if (missingRe.test(err.message || '')) {
          RUN.results.push({ postId: post.id, platform: 'instagram', action: 'verify', ok: true, id: post.igMediaId, live: false, state: 'missing', permalink: null });
        } else {
          RUN.results.push({ postId: post.id, platform: 'instagram', action: 'verify', ok: false, errorCode: err.fbCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
        }
        console.log(`[warn] ${post.id}: IG verify - ${err.message}`);
      }
    }
  }
  console.log(`[done] verify complete - ${RUN.results.length} checked.`);
}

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

// Read-only liveness probe for the pendpost health bar. GET /me?fields=id,name
// proves the PAGE TOKEN is valid (id must equal META_PAGE_ID); it says NOTHING
// about a 368 action block (a read is not a blocked action). pendpost MUST gate
// this behind isMetaBlocked and never spawn it while blocked, both to keep the
// block tile honest and to send zero Graph traffic during a block. Takes no --plan.
async function cmdProbe() {
  const pageToken = readEnv('META_PAGE_TOKEN');
  const pageId = readEnv('META_PAGE_ID');
  if (!pageToken || !pageId) {
    RUN.results.push({ platform: 'meta', action: 'probe', ok: false, detail: 'not configured (Page token/Page ID missing)' });
    return;
  }
  try {
    const me = await graph('GET', '/me', { fields: 'id,name', access_token: pageToken });
    const ok = String(me.id) === String(pageId);
    RUN.results.push({ platform: 'meta', action: 'probe', ok, detail: ok ? `${me.name || 'Page'} (${me.id})` : `Token belongs to ${me.id}, expected ${pageId}` });
  } catch (err) {
    RUN.results.push({ platform: 'meta', action: 'probe', ok: false, detail: String(err.message || err).slice(0, 200) });
  }
}

// The inbound-engagement seam (spec 02, Pattern P6): read + reply to inbound
// comments on this lane's own posts. Thin wrappers over the shared, source-agnostic
// REST in lib/comments.mjs (dynamic import so the publish hot path's module graph is
// untouched). The result is merged onto RUN so main() emits the normalized
// { items } / { id } envelope; a needs_scope degrade sets ok:false (P9).
async function cmdComments(args) {
  const { runLaneComments } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneComments('meta', args));
}
async function cmdReply(args) {
  const { runLaneReply } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneReply('meta', args));
}
async function cmdModerate(args) {
  const { runLaneModerate } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneModerate('meta', args));
}

// How many follow this account now (lib/follower-count.mjs). Takes no --plan.
async function cmdFollowers() {
  const token = readEnv('META_PAGE_TOKEN');
  const of = (id) => async () => (await graph('GET', `/${id}`, { fields: 'followers_count', access_token: token })).followers_count;
  const ig = token && readEnv('META_IG_USER_ID'); const page = token && facebookPublishingEnabled() && readEnv('META_PAGE_ID');
  await readCounts(RUN, [
    { platform: 'instagram', id: ig, scope: 'instagram_basic', count: of(ig) },
    { platform: 'facebook', id: page, scope: 'pages_read_engagement', count: of(page) },
  ]);
}

const COMMANDS = {
  setup: cmdSetup,
  'setup-system-user': cmdSetupSystemUser,
  comments: cmdComments,
  reply: cmdReply,
  moderate: cmdModerate,
  schedule: cmdSchedule,
  'publish-due': cmdPublishDue,
  status: cmdStatus,
  verify: cmdVerify,
  delete: cmdDelete,
  fbreel: cmdFbReel,
  'set-thumbnail': cmdSetThumbnail,
  insights: cmdInsights,
  followers: cmdFollowers,
  demographics: cmdDemographics,
  probe: cmdProbe,
};

async function main() {
  const args = parseArgs(process.argv);
  await enforceCeremonyClient({ argv: args, command: args._[0], lane: 'meta', scriptUrl: import.meta.url });
  // --json: human logs move to stderr; stdout carries exactly one JSON line
  // (the run envelope) for the pendpost scheduler. --actor tags attempts[].
  JSON_MODE = Boolean(args.json);
  ACTOR = typeof args.actor === 'string' ? args.actor : 'cli';
  if (JSON_MODE) console.log = (...a) => console.error(...a);
  const commandName = args._[0];
  // The lane-pause kill switch (NFR-ANTIBAN-03) is mode-INDEPENDENT: a paused
  // lane must never publish, even in mock mode. The mock dispatch below would
  // otherwise mint fake ids and bypass the brake, so the pause check runs FIRST
  // for WRITE commands. Reads (insights/probe/validate) are never paused. A
  // paused write emits the clean { ok:true, paused:true } no-op the scheduler
  // treats as a no-op, NOT an engine_failure.
  const META_WRITE_COMMANDS = new Set(['schedule', 'publish-due', 'publish', 'fbreel', 'set-thumbnail', 'reply', 'moderate']);
  if (META_WRITE_COMMANDS.has(commandName) && metaLanePaused(commandName)) {
    const envelope = { ok: true, ...RUN };
    if (JSON_MODE) process.stdout.write(`${JSON.stringify(envelope)}\n`);
    else console.error(`[paused] meta ${commandName}: lane paused, no-op`);
    return;
  }
  // Mock mode: publish/read commands never touch Graph - delegate to the shared
  // mock driver and emit its envelope. Credential commands still run for real.
  if (resolveMode('meta') === 'mock' && isMockableCommand(commandName)) {
    const envelope = await runMockCommand({
      platform: 'meta', command: commandName,
      planPath: typeof args.plan === 'string' ? path.resolve(String(args.plan)) : null,
      only: typeof args.only === 'string' ? args.only : null,
      // spec 06: the moderate verb carries its action so the mock can branch per-lane.
      action: typeof args.action === 'string' ? args.action : null,
      // Issue #7: which side of a meta post a comments read targets, so the mock answers
      // each side with its own thread (live: the Graph node's own fields).
      metaSide: typeof args.platform === 'string' ? args.platform : null,
    });
    if (JSON_MODE) process.stdout.write(`${JSON.stringify(envelope)}\n`);
    else console.error(`[mock] meta ${commandName}: ${envelope.results.length} result(s)`);
    return;
  }
  const cmd = COMMANDS[commandName];
  if (!cmd) {
    console.error(`Usage: node scripts/meta-social.mjs <${Object.keys(COMMANDS).join('|')}> [options]`);
    process.exit(2);
  }
  if (['schedule', 'publish-due', 'set-thumbnail', 'insights', 'verify', 'demographics'].includes(args._[0]) && !args.plan) {
    console.error(`[err] ${args._[0]} requires --plan <post-plan.json>`);
    process.exit(2);
  }
  await cmd(args);
  // A hand-run ceremony hands the new sign-in to the running pendpost (recheck + cloud reseal).
  await handOffAfterCeremony({ command: args._[0], lane: 'meta', results: RUN.results });
  if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: true, ...RUN })}\n`);
}

// Run only when executed directly (node scripts/meta-social.mjs ...), not when
// imported for a unit test of an exported command (cmdDelete) - mirrors the guard
// discord-social.mjs/mastodon-social.mjs/telegram-social.mjs/nostr-social.mjs use.
// The daemon invokes this as a subprocess, so argv[1] is this script and main()
// still runs in production. Unconditional invocation here would run main() against
// the TEST RUNNER's own argv on import, printing the usage line and calling
// process.exit(2), killing the test process itself (spec 12's discord-social.mjs
// review lesson, applied here for meta-delete-idempotent.test.mjs).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (err) => {
    console.error('[err]', err.message || err);
    if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: false, error: describeFetchFailure(err).slice(0, 300), ...RUN })}\n`);
    process.exit(1);
  });
}

// Test-only export: cmdDelete + RUN are exported so a delete-idempotency test can
// drive the real 100/33-swallow logic in-process against a stubbed global.fetch,
// with no network/credentials/subprocess - mirrors yt-social.mjs's cmdDelete export.
export { cmdDelete, cmdInsights, cmdPublishDue, cmdSchedule, cmdVerify, RUN, graph, igResumableUpload };
