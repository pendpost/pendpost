// covers.mjs - Phase C cover overrides (COVER-01..11, UPLOAD-1, C4).
//
// A cover override is a pendpost-derived JPEG at
//   data/plans/<campaign>/covers/<postId>.jpg            (gitignored)
// plus a pendpost-owned plan field written under the shared plan lock:
//   post.cover = { source: 'frame'|'file', offsetMs?, path }   (repo-relative)
//
// Three input sources, exactly one per call: { frameSec } extracts a frame
// from the post's own media via ffmpeg; { filePath } re-encodes a local image;
// { base64 } re-encodes uploaded bytes. Every source materializes the same
// destination JPEG, so engines that take a file (YouTube thumbnails.set,
// LinkedIn uploadThumbnail) work for all three, while IG consumes offsetMs as
// thumb_offset at publish. The render-sibling JPEG (<render>.jpg) is NEVER
// touched - overrides live only under covers/.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { errorBody, resolveBin } from './util.mjs';
import { activeRoot } from './context.mjs';
import { resolveMode } from './mode.mjs';
import { loadManifest, resolveMediaPath } from './plans.mjs';
import { mutatePlan } from './planWrite.mjs';
import { nativeOpen, noteNativeHeld } from './native-held.mjs';

const execFileP = promisify(execFile);
const FFMPEG = resolveBin('ffmpeg');
const FFPROBE = resolveBin('ffprobe');
// The covers tree lives under the ACTIVE client's data/plans (activeRoot()),
// resolved at call time so withClient()/the active client are honored.
function socialRoot() {
  return path.join(activeRoot(), 'data', 'plans');
}
const FFMPEG_TIMEOUT_MS = 60 * 1000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // matches the HTTP body cap

// Single-flight per campaign/post: ffmpeg runs are not reentrant on the same
// destination file (423 in_flight, same contract as the scheduler).
const inFlight = new Set();

const ID_RE = /^[a-zA-Z0-9_-]+$/;

function sniffImageFormat(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function findPost(campaignId, postId) {
  const { plans, error } = loadManifest();
  if (error) return { error: errorBody('manifest_error', error) };
  const entry = plans.find((p) => p.id === campaignId);
  if (!entry) return { error: errorBody('unknown_campaign', `unknown campaign: ${campaignId}`) };
  const absPlan = path.resolve(activeRoot(), entry.path);
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(absPlan, 'utf8'));
  } catch (err) {
    return { error: errorBody('manifest_error', `plan file unreadable: ${err.message}`) };
  }
  const post = (plan.posts || []).find((p) => p.id === postId);
  if (!post) return { error: errorBody('unknown_post', `unknown post ${postId} in ${campaignId}`) };
  return { entry, absPlan, plan, post };
}

// Server-derived destination + realpath containment: the only path input that
// reaches the filesystem layout is the (sanitized) campaign/post id pair.
export function coverDest(campaignId, postId) {
  const socialRootAbs = socialRoot();
  const dir = path.join(socialRootAbs, campaignId, 'covers');
  const dest = path.resolve(dir, `${postId}.jpg`);
  if (!dest.startsWith(socialRootAbs + path.sep)) throw new Error(`cover destination escapes data/plans: ${dest}`);
  return { dir, dest };
}

async function ffprobeDuration(mediaPath) {
  const { stdout } = await execFileP(
    FFPROBE,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', mediaPath],
    { timeout: FFMPEG_TIMEOUT_MS },
  );
  const dur = Number(JSON.parse(stdout)?.format?.duration);
  return Number.isFinite(dur) && dur > 0 ? dur : null;
}

async function ffmpegToJpeg(inputArgs, outPath) {
  await execFileP(
    FFMPEG,
    ['-y', '-v', 'error', ...inputArgs, '-frames:v', '1', '-q:v', '2', outPath],
    { timeout: FFMPEG_TIMEOUT_MS },
  );
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    throw new Error('ffmpeg produced no output');
  }
}

// Extract a single frame to a JPEG at destJpeg, written atomically (tmp +
// rename). This is the SAME mechanism setCover uses for { frameSec }: ffprobe the
// duration, clamp the requested second into the clip, then ffmpeg -frames:v 1
// -q:v 2. frameSec defaults to 0 (the first frame) - what the asset auto-cover
// wants. Stdlib-only (execFile to the resolved ffmpeg/ffprobe binaries; no npm
// dependency). Returns { ok, bytes, offsetMs }; THROWS on an ffmpeg/ffprobe
// failure so callers decide whether a missing cover is fatal (setCover) or
// best-effort (uploadAsset / backfillCovers never fail an upload over it).
export const DEFAULT_COVER_FRACTION = 0.2; // 20% in - past blank intros/title cards

// The auto/default cover frame: 20% into the clip, where there's usually real
// content instead of a blank opening frame. Falls back to frame 0 when the
// duration can't be probed. `probe`/`extract` injectable (same seam as
// uploadAsset/backfillCovers) so the 20% math is unit-testable without real ffmpeg.
export async function extractDefaultCover(
  mediaPath, destJpeg,
  { probe = ffprobeDuration, extract = extractCoverFrame } = {},
) {
  const duration = await probe(mediaPath).catch(() => null);
  const sec = duration ? duration * DEFAULT_COVER_FRACTION : 0;
  return extract(mediaPath, destJpeg, sec); // extractCoverFrame already clamps to the clip
}

export async function extractCoverFrame(mediaPath, destJpeg, frameSec = 0) {
  const sec = Number.isFinite(Number(frameSec)) ? Math.max(0, Number(frameSec)) : 0;
  const duration = await ffprobeDuration(mediaPath);
  const clamped = duration ? Math.min(sec, Math.max(0, duration - 0.05)) : sec;
  const dir = path.dirname(destJpeg);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-frame-${process.pid}-${path.basename(destJpeg)}`);
  try {
    await ffmpegToJpeg(['-ss', String(clamped), '-i', mediaPath], tmp);
    fs.renameSync(tmp, destJpeg);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { ok: true, bytes: fs.statSync(destJpeg).size, offsetMs: Math.round(clamped * 1000) };
}

// The SINGLE guard shared by every auto-cover path (assets.scanAssets,
// writes.uploadAsset, writes.backfillCovers): a REAL cover extraction may run only
// when we are NOT in mock mode (PENDPOST_MODE=mock keeps hosted demos + CI
// network/binary-free, exactly like the mock-gated engine lanes) AND ffmpeg is
// actually present. resolveBin returns an absolute path only when the binary
// exists in a known install dir; a bare name means "hope it's on PATH" (attempted,
// and any real failure is caught by callers), so only a resolved-but-missing
// absolute path is a definite no. Keeping this in one place is what stops the
// guard from drifting between the scan and the upload/backfill paths.
export function coverExtractionEnabled() {
  if (resolveMode() === 'mock') return false;
  return !FFMPEG.startsWith('/') || fs.existsSync(FFMPEG);
}

// The DEFAULT cover extractor for the boot/upload/scan paths. It carries the
// coverExtractionEnabled() guard so a mock demo or an ffmpeg-less box NEVER shells
// out: it returns { skipped:true } WITHOUT writing, instead of spawning ffmpeg.
// When extraction IS enabled it delegates to extractDefaultCover verbatim. Callers
// that inject their OWN extractor (the tests) bypass this guard entirely - the
// same seam probeMedia uses in assets.scanAssets. Returning a { skipped } marker
// (rather than throwing or silently no-writing) lets backfillCovers count a
// binary-free skip as a skip, never a failure.
export async function extractDefaultCoverGuarded(mediaPath, destJpeg, opts) {
  if (!coverExtractionEnabled()) return { ok: false, skipped: true };
  return extractDefaultCover(mediaPath, destJpeg, opts);
}

// Trust gate for cover swaps. A cover is a publishable content decision like the
// caption, but `cover` is deliberately excluded from POST_CONTENT_FIELDS, so a cover
// change never moves postContentHash and the hash-comparison path in updatePost cannot
// catch it. When the post is already approved we therefore raise editedSinceApproval
// directly, so the shared publish fences (eligibleDuePosts + buildPublishJob) refuse it
// until re-approval - consistent with every other post-approval content edit. Approval
// stays 'approved' (a flag, not an auto-revert); a cover set on a not-yet-approved draft
// has nothing to invalidate and is left untouched.
// stickyEditReason records that the flag was raised for a reason the hash cannot see, so
// updatePost's "content matches the approved hash" branch never clears it (a reschedule
// after set_cover would otherwise publish the unreviewed cover). There is no approved cover
// fingerprint, so set_cover then clear_cover is not a restore either: any cover change on
// an approved post waits for re-approval. setApproval clears both.
function flagCoverEditIfApproved(post) {
  // A network that already holds the post holds it with the old cover.
  noteNativeHeld(post, structuredClone(post), { dirty: true });
  if (post.approval !== 'approved') return;
  post.editedSinceApproval = true;
  if (!post.stickyEditReason) post.stickyEditReason = 'cover';
}

// The post changed, so what a network holds of it has to come back (lib/native-settle.mjs).
async function settleCover(campaign, postId) {
  const { post } = findPost(campaign, postId);
  if (!post || !nativeOpen(post)?.some((o) => o.work)) return {};
  const { settleNative } = await import('./native-settle.mjs');
  const native = await settleNative({ campaign, postId });
  return native.length ? { native } : {};
}

// Honest per-platform map of what this cover can actually do (C4): the API
// reality differs per platform and per source - never imply more than the
// engines can deliver. Verified against official docs 2026-06-11; details +
// sources in docs/plans/platform/PLATFORM-MATRIX.md.
export function coverApplicability(post, source) {
  const map = {};
  for (const platform of post.platforms || []) {
    if (platform === 'facebook') {
      map.facebook = {
        canApply: true,
        when: 'publish + set-thumbnail',
        note: 'Applied after publish via POST /{video-id}/thumbnails (is_preferred) - works for frame AND file covers; meta-social.mjs set-thumbnail re-applies post-hoc.',
      };
    } else if (platform === 'instagram') {
      if (post.type === 'story') {
        map.instagram = { canApply: false, note: 'IG stories have no cover concept.' };
      } else if (source === 'frame') {
        map.instagram = { canApply: true, when: 'publish', note: 'Applied as thumb_offset (milliseconds) on the reel container at publish; no post-hoc change via API.' };
      } else if (source === 'url') {
        map.instagram = { canApply: true, when: 'publish', note: 'Applied as cover_url (a public image) on the reel container at publish - the calling app hosts a grid-safe title card; the engine falls back to a frame if IG rejects it. No post-hoc change via API.' };
      } else {
        map.instagram = {
          canApply: false,
          note: 'IG accepts only a frame offset (thumb_offset) or a PUBLIC cover_url (source:url) - a local FILE cover cannot reach IG; the engine publishes frame 0 instead (where the render pipeline bakes the title card). Pick a frame or pass coverUrl for a different cover.',
        };
      }
    } else if (platform === 'youtube') {
      map.youtube = {
        canApply: true,
        when: 'publish + set-thumbnail',
        note: 'thumbnails.set (JPEG, <= 2 MB, post-hoc ok); channel must be phone-verified (403 otherwise); the Shorts FEED always shows a video frame - the custom thumbnail appears on search/channel surfaces.',
      };
    } else if (platform === 'linkedin') {
      map.linkedin = {
        canApply: true,
        when: 'publish',
        note: 'Uploaded via uploadThumbnail during the video upload ceremony (before finalize) - applies only to a NOT-YET-published post; no post-hoc change via API.',
      };
    }
  }
  return map;
}

// The cover of a copied post (createPost copyOf): a url cover as it is, a picture as a file of
// its own. null when the picture is gone.
export function copyCover(cover, campaign, postId) {
  if (cover.source === 'url') return { ...cover };
  if (!cover.path) return null;
  const { dir, dest } = coverDest(campaign, postId);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.resolve(activeRoot(), cover.path), dest);
  } catch { return null; }
  return { ...cover, path: path.relative(activeRoot(), dest) };
}

// The cover is one of the files a post goes out with, so it is locked while the post is being
// sent (the same answer writes.mjs gives for its text, time and other files).
async function sendingGuard(campaign, postId) {
  const { inFlight: publishing } = await import('./scheduler.mjs');
  return publishing.has(`${campaign}/${postId}`)
    ? errorBody('in_flight', `${campaign}/${postId} is being published right now`, { retryAfter: 60 })
    : null;
}

// args: { campaign, postId } + exactly one of { frameSec, filePath, base64 }.
export async function setCover(args = {}) {
  const { campaign, postId } = args;
  if (typeof campaign !== 'string' || !ID_RE.test(campaign)) {
    return errorBody('invalid_input', 'campaign must be a [a-zA-Z0-9_-]+ id');
  }
  if (typeof postId !== 'string' || !ID_RE.test(postId)) {
    return errorBody('invalid_input', 'postId must be a [a-zA-Z0-9_-]+ id');
  }
  const sending = await sendingGuard(campaign, postId);
  if (sending) return sending;

  // coverUrl mode (COVER-12): a PUBLIC image URL the calling app already hosts
  // (its own grid-safe title card - pendpost stays dependency-free and never
  // renders text). Stored as { source:'url', url } and consumed by Instagram as
  // cover_url at publish; there is no local JPEG to materialize, so this branch
  // skips the ffmpeg path entirely. The other platforms fall back to their own
  // default cover (render-sibling / frame) since they take a file, not a URL.
  if (args.coverUrl !== undefined && args.coverUrl !== null) {
    const otherSources = ['frameSec', 'filePath', 'base64'].filter((k) => args[k] !== undefined && args[k] !== null);
    if (otherSources.length) return errorBody('invalid_input', 'coverUrl cannot be combined with frameSec/filePath/base64');
    const url = String(args.coverUrl).trim();
    if (!/^https:\/\/\S+$/i.test(url)) return errorBody('invalid_input', 'coverUrl must be an absolute https URL');
    const foundU = findPost(campaign, postId);
    if (foundU.error) return foundU.error;
    const { absPlan: absPlanU, post: postU } = foundU;
    const coverField = { source: 'url', url };
    await mutatePlan(absPlanU, (freshPlan) => {
      const freshPost = (freshPlan.posts || []).find((p) => p.id === postId);
      if (!freshPost) throw new Error(`post ${postId} vanished mid-write`);
      freshPost.cover = coverField;
      flagCoverEditIfApproved(freshPost);
    });
    return { ok: true, cover: coverField, applicability: coverApplicability(postU, 'url'), ...(await settleCover(campaign, postId)) };
  }

  const sources = ['frameSec', 'filePath', 'base64'].filter((k) => args[k] !== undefined && args[k] !== null);
  if (sources.length !== 1) {
    return errorBody('invalid_input', 'pass exactly one source: frameSec (number) | filePath (string) | base64 (string) | coverUrl (https)');
  }

  const found = findPost(campaign, postId);
  if (found.error) return found.error;
  const { entry, absPlan, plan, post } = found;

  const key = `${campaign}/${postId}`;
  if (inFlight.has(key)) {
    return errorBody('in_flight', `a cover operation for ${key} is already running`, { retryAfter: 10 });
  }
  inFlight.add(key);
  try {
    const { dir, dest } = coverDest(campaign, postId);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.tmp-${postId}-${process.pid}.jpg`);
    let coverField;

    try {
      if (sources[0] === 'frameSec') {
        const frameSec = Number(args.frameSec);
        if (!Number.isFinite(frameSec) || frameSec < 0) {
          return errorBody('invalid_input', 'frameSec must be a non-negative number');
        }
        const mediaPath = resolveMediaPath(plan, post);
        if (!mediaPath) {
          return errorBody('media_missing', `post ${postId} has no local media to extract a frame from`);
        }
        const duration = await ffprobeDuration(mediaPath);
        const clamped = duration ? Math.min(frameSec, Math.max(0, duration - 0.05)) : frameSec;
        await ffmpegToJpeg(['-ss', String(clamped), '-i', mediaPath], tmp);
        coverField = { source: 'frame', offsetMs: Math.round(clamped * 1000), path: path.relative(activeRoot(), dest) };
      } else {
        let buf;
        if (sources[0] === 'filePath') {
          const abs = path.resolve(activeRoot(), String(args.filePath));
          // Containment: source images must live inside the active client subtree
          // (media, exported stills) - this is a local tool, not a general file reader.
          let real;
          try {
            real = fs.realpathSync(abs);
          } catch {
            return errorBody('media_missing', `file not found: ${args.filePath}`);
          }
          if (!real.startsWith(fs.realpathSync(activeRoot()) + path.sep)) {
            return errorBody('invalid_input', 'filePath must point inside the workspace');
          }
          if (fs.statSync(real).size > MAX_IMAGE_BYTES) {
            return errorBody('invalid_input', `image exceeds ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
          }
          buf = fs.readFileSync(real);
        } else {
          try {
            buf = Buffer.from(String(args.base64), 'base64');
          } catch {
            return errorBody('invalid_input', 'base64 payload is not decodable');
          }
          if (!buf.length) return errorBody('invalid_input', 'base64 payload is empty');
          if (buf.length > MAX_IMAGE_BYTES) {
            return errorBody('invalid_input', `image exceeds ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
          }
        }
        const format = sniffImageFormat(buf);
        if (!format) {
          return errorBody('invalid_input', 'unsupported image format - JPEG, PNG or WebP required (magic-byte check)');
        }
        // Re-encode through ffmpeg regardless of input format: normalizes to
        // baseline JPEG and refuses anything whose content lies about its bytes.
        const tmpIn = path.join(dir, `.tmp-in-${postId}-${process.pid}.${format}`);
        fs.writeFileSync(tmpIn, buf);
        try {
          await ffmpegToJpeg(['-i', tmpIn], tmp);
        } finally {
          fs.rmSync(tmpIn, { force: true });
        }
        coverField = { source: 'file', path: path.relative(activeRoot(), dest) };
      }

      const late = await sendingGuard(campaign, postId); // the picture took a moment to make
      if (late) return late;
      fs.renameSync(tmp, dest);
    } finally {
      fs.rmSync(tmp, { force: true });
    }

    await mutatePlan(absPlan, (freshPlan) => {
      const freshPost = (freshPlan.posts || []).find((p) => p.id === postId);
      if (!freshPost) throw new Error(`post ${postId} vanished from ${entry.path} mid-write`);
      freshPost.cover = coverField;
      flagCoverEditIfApproved(freshPost);
    });

    inFlight.delete(key);
    return {
      ok: true,
      ...(await settleCover(campaign, postId)),
      cover: { ...coverField, bytes: fs.statSync(dest).size },
      applicability: coverApplicability(post, coverField.source),
    };
  } catch (err) {
    return errorBody('engine_failure', `cover operation failed: ${err.message}`);
  } finally {
    inFlight.delete(key);
  }
}

export async function clearCover({ campaign, postId } = {}) {
  if (typeof campaign !== 'string' || !ID_RE.test(campaign)) {
    return errorBody('invalid_input', 'campaign must be a [a-zA-Z0-9_-]+ id');
  }
  if (typeof postId !== 'string' || !ID_RE.test(postId)) {
    return errorBody('invalid_input', 'postId must be a [a-zA-Z0-9_-]+ id');
  }
  const sending = await sendingGuard(campaign, postId);
  if (sending) return sending;
  const found = findPost(campaign, postId);
  if (found.error) return found.error;
  const { absPlan } = found;
  try {
    const { dest } = coverDest(campaign, postId);
    await mutatePlan(absPlan, (freshPlan) => {
      const freshPost = (freshPlan.posts || []).find((p) => p.id === postId);
      if (freshPost) {
        // Only a real change re-trips approval: clearing a cover the post never had
        // is a no-op and must not fence an approved post (mirrors restoring content).
        const hadCover = freshPost.cover !== undefined && freshPost.cover !== null;
        delete freshPost.cover;
        if (hadCover) flagCoverEditIfApproved(freshPost);
      }
    });
    fs.rmSync(dest, { force: true });
    return { ok: true, cleared: true, ...(await settleCover(campaign, postId)) };
  } catch (err) {
    return errorBody('engine_failure', `clear cover failed: ${err.message}`);
  }
}
