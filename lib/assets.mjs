// assets.mjs - scans data/media/ for publishable media, pairs cover JPEGs,
// ffprobes specs (cached in state.json keyed by path+mtime), and maps which
// plan posts use each render.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveBin } from './util.mjs';
import { activeRoot } from './context.mjs';
import { loadState, saveState, markProbeCacheChanged } from './state.mjs';
import { loadCampaigns, postMediaPaths } from './plans.mjs';
import { betaOn } from './config.mjs';
import { inspectPdf } from './pdf-check.mjs';
import { extractDefaultCover, coverExtractionEnabled } from './covers.mjs';

const execFileP = promisify(execFile);
const FFPROBE = resolveBin('ffprobe');
const FFMPEG = resolveBin('ffmpeg');
// The renders + captions directories live under the ACTIVE client's data/
// (activeRoot()), resolved at call time so withClient()/the active client are
// honored, with the legacy WORKSPACE_ROOT fallback when un-migrated.
export function rendersDir() {
  return path.join(activeRoot(), 'data', 'media');
}
function captionsRoot() {
  return path.join(activeRoot(), 'data', 'captions');
}

// Accepted upload extensions. Videos + the cover/thumbnail still-image formats.
// A PDF is for LinkedIn only (lib/li-document.mjs) and is checked before it is stored.
const ASSET_EXT_RE = /\.(mp4|mov|jpg|jpeg|png|webp|gif|pdf)$/i;
// The video container extensions. A render is a video; a still image is anything
// else accepted. Cover JPEGs are <videobase>.jpg siblings (writes.mjs
// coverSibling), so the scan must pair them to a video, not list them standalone.
const VIDEO_EXT_RE = /\.(mp4|mov)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)$/i;
// ffprobe reports a still image as a single "video" stream whose codec is one of
// these still-image codecs (a JPEG is mjpeg, a PNG is png, ...). It also fabricates
// a bogus avg_frame_rate like "25/1" for a still, so codec - not fps - is the honest
// image signal.
const IMAGE_CODECS = new Set(['mjpeg', 'png', 'webp', 'bmp', 'tiff', 'gif']);

// Bounded ffprobe fan-out cap (C8): the cold scan must probe cache-miss renders
// in parallel WITHOUT spawning an ffprobe-per-file storm. os.availableParallelism
// needs Node >=19.4; fall back to cpus().length, then a hard floor of 4. Always
// >=1 so a single-CPU box degrades to serial, never starves.
function probeConcurrency() {
  const n = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : (os.cpus()?.length || 4);
  return Math.max(1, n || 4);
}

// Run worker(item) over items with at most `cap` in flight at once, preserving
// each result at its input index. NOT a naive Promise.all over the whole list -
// the cap is the storm valve. worker must never reject (probeMedia swallows its
// own errors into {error}); a stray throw is isolated into {error} per item so
// one bad file never rejects the whole scan.
async function mapBounded(items, cap, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runner = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      try {
        results[i] = await worker(items[i], i);
      } catch (err) {
        results[i] = { error: err?.message || String(err) };
      }
    }
  };
  const lanes = Math.min(cap, items.length);
  await Promise.all(Array.from({ length: lanes }, runner));
  return results;
}

// Sanitize an uploaded filename into a safe basename under data/media:
// no path segments (traversal), a tight charset, an allowed extension. Throws
// on anything suspicious so the caller maps it to invalid_input.
export function sanitizeAssetName(filename) {
  const raw = typeof filename === 'string' ? filename.trim() : '';
  if (!raw) throw new Error('filename is required');
  const base = path.basename(raw);
  if (base !== raw) throw new Error('filename must not contain a path');
  if (base.startsWith('.')) throw new Error('filename must not start with a dot');
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) throw new Error('filename may only contain a-z, 0-9, dot, underscore, hyphen');
  if (!ASSET_EXT_RE.test(base)) throw new Error('only .mp4, .mov, .jpg, .png, .webp, .gif files are allowed, and .pdf for LinkedIn');
  return base;
}

// Does `buf` really hold the media type its destination extension promises? An agent-named
// upload source (asset_upload filePath) must be an actual image or video, so the served media
// library can never become a channel for copying a key file, a config or any other local file
// out through GET /media (security audit 2026-11). Magic bytes only, no decoding.
export function mediaBytesMatchExtension(name, buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const ext = path.extname(String(name)).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === '.pdf') return buf.subarray(0, 1024).includes('%PDF-');
  if (ext === '.png') return buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a;
  if (ext === '.gif') return ['GIF87a', 'GIF89a'].includes(buf.toString('latin1', 0, 6));
  if (ext === '.webp') return buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
  if (ext === '.mp4' || ext === '.mov') return buf.toString('latin1', 4, 8) === 'ftyp' || ['moov', 'mdat', 'wide', 'free', 'skip'].includes(buf.toString('latin1', 4, 8));
  return false;
}

// Index of caption SRTs (the voiceover transcript source for social copy):
// data/captions/<feature>/captions/<name>-vo[-<variant>]-<lang>.srt (SS-08).
function loadCaptionIndex() {
  const index = [];
  const captionsRootAbs = captionsRoot();
  let features = [];
  try {
    features = fs.readdirSync(captionsRootAbs, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return index;
  }
  for (const feature of features) {
    const dir = path.join(captionsRootAbs, feature, 'captions');
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.srt'));
    } catch {
      continue;
    }
    for (const file of files) {
      const m = file.replace(/\.srt$/, '').match(/-vo(?:-([a-z0-9]+))?-([a-z]{2})$/i);
      if (!m) continue; // only the documented -vo[-variant]-lang voiceover SRTs
      const srtPath = path.join(dir, file);
      index.push({
        feature,
        file,
        variant: m[1] || null,
        lang: m[2] || null,
        srtPath,
        srtUrl: `/media?p=${encodeURIComponent(path.relative(activeRoot(), srtPath))}`,
      });
    }
  }
  return index;
}

// Best-effort join: a render belongs to the feature whose slug appears in its
// filename; on multiple hits the longest slug wins ("crm" vs "crm-pro").
function matchCaptions(fileName, captionIndex) {
  const lower = fileName.toLowerCase();
  const hits = captionIndex.filter((c) => lower.includes(c.feature.toLowerCase()));
  if (!hits.length) return [];
  const longest = Math.max(...hits.map((c) => c.feature.length));
  return hits.filter((c) => c.feature.length === longest);
}

// Walk top-level mp4 atoms; faststart = moov atom appears before mdat.
function isFaststart(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    let offset = 0;
    const header = Buffer.alloc(8);
    let moovAt = -1;
    let mdatAt = -1;
    while (offset + 8 <= size) {
      fs.readSync(fd, header, 0, 8, offset);
      let atomSize = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      if (type === 'moov' && moovAt < 0) moovAt = offset;
      if (type === 'mdat' && mdatAt < 0) mdatAt = offset;
      if (moovAt >= 0 && mdatAt >= 0) break;
      if (atomSize === 1) {
        const big = Buffer.alloc(8);
        fs.readSync(fd, big, 0, 8, offset + 8);
        atomSize = Number(big.readBigUInt64BE(0));
      }
      if (atomSize < 8) break;
      offset += atomSize;
    }
    if (moovAt < 0 || mdatAt < 0) return null;
    return moovAt < mdatAt;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export async function probeMedia(filePath) {
  try {
    const { stdout } = await execFileP(FFPROBE, [
      '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath,
    ]);
    const data = JSON.parse(stdout);
    const video = (data.streams || []).find((s) => s.codec_type === 'video');
    const audio = (data.streams || []).find((s) => s.codec_type === 'audio');
    // A still image is a single image-codec "video" stream. ffprobe still emits a
    // fake avg_frame_rate ("25/1") and a duration for it, so we trust the codec and
    // NULL OUT the video-only fields (fps/duration/audio/faststart) - reporting them
    // for a JPEG would be a lie the Library would render as a broken <video>.
    const isImage = IMAGE_CODECS.has(video?.codec_name);
    if (isImage) {
      return {
        kind: 'image',
        width: video?.width || null,
        height: video?.height || null,
        videoCodec: video?.codec_name || null,
        pixFmt: video?.pix_fmt || null,
        audioCodec: null,
        fps: null,
        durationSec: null,
        bitrate: data.format?.bit_rate ? Number(data.format.bit_rate) : null,
        faststart: null,
      };
    }
    const fps = video?.avg_frame_rate?.includes('/')
      ? (() => { const [a, b] = video.avg_frame_rate.split('/').map(Number); return b ? Math.round((a / b) * 100) / 100 : null; })()
      : null;
    // A/V drift: a well-formed mux has matching video/audio stream lengths. A reel whose
    // tracks differ by seconds is a malformed export that Instagram's transcoder rejects
    // at rupload with a non-retriable ProcessingFailedError (seen live: a 5s desync ->
    // HTTP 400). Capture the per-STREAM durations (NOT format.duration, which is just the
    // longer of the two) so specChecks can flag it before publish. null when either stream
    // omits its duration (some MP4s) or there is no audio track (a silent reel is valid) ->
    // the check degrades to "unknown", never a false block.
    const streamDur = (s) => (s?.duration != null && !Number.isNaN(Number(s.duration))) ? Number(s.duration) : null;
    const vDur = streamDur(video);
    const aDur = streamDur(audio);
    const avDriftSec = (vDur != null && aDur != null) ? Math.round(Math.abs(vDur - aDur) * 100) / 100 : null;
    return {
      kind: 'video',
      width: video?.width || null,
      height: video?.height || null,
      videoCodec: video?.codec_name || null,
      pixFmt: video?.pix_fmt || null,
      audioCodec: audio?.codec_name || null,
      fps,
      durationSec: data.format?.duration ? Math.round(Number(data.format.duration) * 10) / 10 : null,
      avDriftSec,
      bitrate: data.format?.bit_rate ? Number(data.format.bit_rate) : null,
      faststart: isFaststart(filePath),
    };
  } catch (err) {
    return { error: err.message };
  }
}

// A PDF has pages instead of a size and a length. `error` names why LinkedIn would not take it.
async function probePdf(abs) {
  const r = await inspectPdf(abs);
  return r.ok ? { kind: 'pdf', pages: r.pages, sha256: r.sha256 } : { kind: 'pdf', pages: r.pages || null, error: r.reason };
}

// Cut a video to its first `seconds` (the "Also as story" path: a story video runs at most
// 60s on Instagram and Facebook, so the meta engine cuts a longer reel before it uploads
// the story). Stream copy (-c copy, no re-encode, so it is fast and lossless; the cut lands
// on the keyframe at or after `seconds`, which is why callers pass a margin under the cap)
// plus +faststart. Written atomically (tmp + rename) like extractCoverFrame. THROWS when
// ffmpeg is missing or fails, so the caller records an honest failed attempt.
export async function cutVideo(src, dest, seconds) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) throw new Error(`cutVideo: seconds must be a positive number (got ${seconds})`);
  if (FFMPEG.startsWith('/') && !fs.existsSync(FFMPEG)) throw new Error('cutVideo: ffmpeg is not installed');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.tmp-cut-${process.pid}-${path.basename(dest)}`);
  try {
    await execFileP(FFMPEG, ['-y', '-v', 'error', '-i', src, '-t', String(sec), '-c', 'copy', '-movflags', '+faststart', tmp], { timeout: 120_000 });
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) throw new Error('cutVideo: ffmpeg produced no output');
    fs.renameSync(tmp, dest);
  } catch (err) {
    if (err && err.code === 'ENOENT') throw new Error('cutVideo: ffmpeg is not installed', { cause: err });
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { ok: true, path: dest, bytes: fs.statSync(dest).size };
}

// Max tolerated audio/video stream-duration drift (seconds) before a video counts as a
// malformed mux. A clean export matches within a frame or two (AAC encoder priming adds
// <~0.1s); anything over a second is always an authoring defect. The live failure that
// motivated this was a 5.0s desync Instagram rejected at rupload with a non-retriable
// ProcessingFailedError; the re-encode that fixed it landed at 0.03s.
export const AV_DRIFT_MAX_SEC = 1;

// Video bitrate floor (bits/s) below which platforms build only a low rendition ladder.
// Measured 2026-08-13 (a client reel's RCA): every ~0.7-2.5 Mbps master uploaded to
// Instagram was served at 720x1280 @ ~0.4 Mbps - IG derives its HD ladder from SOURCE quality.
// hdReady is a WARNING surface only (drafting UX + agents); it never blocks a publish here -
// the hard gate lives in the render pipeline that produces the master.
export const HD_BITRATE_FLOOR = 8_000_000;

export function specChecks(p) {
  if (!p || p.error || p.kind === 'pdf') return null;
  const vertical = p.width === 1080 && p.height === 1920;
  const feed = p.width === 1080 && p.height === 1350;
  const square = p.width === 1080 && p.height === 1080;
  const resolution = vertical ? 'story-9x16' : feed ? 'feed-4x5' : square ? 'square-1x1' : 'other';
  // A still image has no codec/faststart/audio-sync concept (those are H.264/MP4-atom
  // checks). Report resolution ONLY, with the video-only flags explicitly null so the
  // UI knows to skip their badges rather than render a misleading "not H.264".
  if (p.kind === 'image') {
    return { resolution, codecOk: null, faststart: null, avSyncOk: null, hdReady: null };
  }
  return {
    resolution,
    codecOk: p.videoCodec === 'h264' && (!p.pixFmt || p.pixFmt === 'yuv420p'),
    faststart: p.faststart,
    // null (not false) when drift is unknown/no-audio, so an unprobed or silent file is
    // never falsely blocked; only a measured drift over the ceiling reads false.
    avSyncOk: p.avDriftSec == null ? null : p.avDriftSec <= AV_DRIFT_MAX_SEC,
    // null when bitrate is unprobed; false = thin master, platforms will serve a low ladder.
    hdReady: p.bitrate == null ? null : p.bitrate >= HD_BITRATE_FLOOR,
  };
}

// The byte-stable reason platformValidate (lib/writes.mjs lanePreflight) emits for a
// desynced mux, shared so the engine backstop below and Pruefen never disagree.
export const AV_SYNC_REASON = 'media audio and video tracks are different lengths, re-encode before publishing';

// A single-video upload path (the only shape with an A/V-sync concept). Broader than
// the render-scan's VIDEO_EXT_RE (mp4/mov) since an engine may upload an m4v/webm the
// operator dropped in; images have no audio track so the probe self-gates on them.
const AVSYNC_VIDEO_RE = /\.(mp4|mov|m4v|webm)$/i;
export function isVideoPath(filePath) {
  return typeof filePath === 'string' && AVSYNC_VIDEO_RE.test(filePath);
}

// Pure decision (Pattern: the testable half of the I/O wrapper below): given a
// specChecks() result, block ONLY on a MEASURED desync (avSyncOk===false). A null
// checks object (unprobable file / ffprobe absent) or a null avSyncOk (no audio /
// unknown drift) fails OPEN - we never refuse a publish because the probe couldn't run.
export function avSyncReason(checks) {
  return checks && checks.avSyncOk === false ? AV_SYNC_REASON : null;
}

// Fail-closed fresh-bytes backstop (spec: pre-flight choke point follow-up). The cloud
// worker stages the FRESH bytes of a queued job whose stamped pre-flight verdict can be
// stale (singletonKey dedupe re-uses the old message even after an edit-and-re-approve),
// so the vendored engine PROBES the actual file it is about to upload rather than trusting
// the manifest's author-time avSyncOk. Returns null when publishable (or when there is
// nothing to probe: a non-video, an absent file, or no ffprobe), else the shared reason.
// Mirrors pollBlocker/carouselBlocker so scripts/*-social.mjs consult one guard.
export async function avSyncBlocker(filePath) {
  if (!isVideoPath(filePath)) return null; // images / no file: nothing to check, no ffprobe spawn
  return avSyncReason(specChecks(await probeMedia(filePath)));
}

// The structured publish-failure row an engine pushes when the fresh bytes are desynced
// (avSyncBlocker returned a reason) - mirrors poll.mjs pollBlockRow / carousel.mjs
// carouselBlockRow so a blocked reel surfaces in Activity (and the cloud lastFailure)
// instead of a silent {ok:true,results:[]} envelope. errorCode 'invalid_media' (a media
// defect the operator fixes by re-encoding and re-approving).
export function avSyncBlockRow(post, platform, reason) {
  return { postId: post.id, platform, action: 'publish', ok: false, errorCode: 'invalid_media', errorMessage: reason };
}

// A video's render-sibling cover is <base>.jpg (mirrors writes.mjs coverSibling) -
// the SAME path scanAssets reports as media.cover and the whole cover machinery
// (uploadAsset/backfillCovers/set_cover) owns. Returns the file itself for a
// non-video (no cover concept), so callers skip on coverAbs === absPath.
function coverSibling(absPath) {
  return absPath.replace(VIDEO_EXT_RE, '.jpg');
}

// Engine-facing read of the same convention: the render-sibling JPEG for a video,
// or null when there is none (non-video ref, or the JPEG was never written). This
// is what the publish engines fall back to when a post carries no explicit
// post.cover override - the read model (plans.mjs findCover) resolves the display
// cover from the SAME <base>.jpg, so what the app shows is what publishes.
export function findCoverSibling(absMediaPath) {
  if (!absMediaPath) return null;
  const coverAbs = coverSibling(absMediaPath);
  if (coverAbs === absMediaPath) return null;
  return fs.existsSync(coverAbs) ? coverAbs : null;
}

// The default scan-time cover extractor: writes the <base>.jpg render sibling via
// the SAME 20%-frame ffmpeg extraction uploadAsset/backfillCovers use
// (covers.extractDefaultCover). It is the injectable seam scanAssets calls for a
// cover-less/stale video, mirroring the probeMedia seam. coverExtractionEnabled()
// is the SHARED guard (covers.mjs) that also gates the upload/backfill defaults, so
// PENDPOST_MODE=mock and a missing ffmpeg no-op here identically (the demo/test loop
// stays network/binary-free, exactly like the injected probe). Any extraction
// failure is swallowed so a bad frame leaves cover:null and the frontend degrades to
// its text tile - a missing cover NEVER fails the Library. Returns whether a cover
// now exists.
async function defaultCoverExtract(absMedia, coverAbs) {
  if (!coverExtractionEnabled()) return false;
  try {
    await extractDefaultCover(absMedia, coverAbs);
    return fs.existsSync(coverAbs);
  } catch {
    return false;
  }
}

// A cover must be (re)generated when it is missing OR older than its source video
// (a re-render leaves a stale frame). A newer-or-equal cover is fresh -> skip. This
// is the idempotency gate; the extraction itself is delegated to extractCover.
function coverNeedsGen(coverAbs, srcMtimeMs) {
  let st;
  try { st = fs.statSync(coverAbs); } catch { return true; } // missing -> generate
  return st.mtimeMs < srcMtimeMs; // stale -> regenerate
}

// `probe` is an optional override (default: the real ffprobe-backed probeMedia)
// used ONLY by the test harness to inject a fake async probe and observe peak
// in-flight concurrency - the public callers keep the zero-arg signature.
// `extractCover` is the paired seam for scan-time cover generation (defaults to the
// mock/ffmpeg-guarded defaultCoverExtract); tests inject a fake that just writes a
// sibling JPEG so cover generation is verifiable while mock mode stays binary-free.
export async function scanAssets(probe = probeMedia, extractCover = defaultCoverExtract) {
  const state = loadState();
  const root = activeRoot();
  const RENDERS_DIR = rendersDir();
  let entries = [];
  try {
    const all = fs.readdirSync(RENDERS_DIR);
    // A4: list videos AND standalone images, but NEVER a video's cover sibling.
    // Covers are <videobase>.jpg (writes.mjs coverSibling), so build the set of
    // video basenames first, then admit an image only when no same-basename video
    // exists - that pairs every cover to its video instead of listing it as its
    // own asset, while a genuinely standalone image (no video twin) still appears.
    const videoBases = new Set(
      all.filter((f) => VIDEO_EXT_RE.test(f)).map((f) => f.replace(VIDEO_EXT_RE, '')),
    );
    entries = all
      .filter((f) => {
        if (VIDEO_EXT_RE.test(f)) return true;
        if (PDF_EXT_RE.test(f)) return betaOn('linkedinFiles');
        if (IMAGE_EXT_RE.test(f)) return !videoBases.has(f.replace(IMAGE_EXT_RE, ''));
        return false;
      })
      .sort();
  } catch {
    return { dir: RENDERS_DIR, assets: [], error: 'renders directory not found' };
  }

  // usedBy map from every campaign in the manifest
  const usedBy = new Map();
  for (const campaign of loadCampaigns()) {
    for (const post of campaign.posts || []) {
      // H5: postMediaPaths, not post.media.path - a carousel's media.path is always
      // null, so every album slide used to read as unused here.
      for (const abs of postMediaPaths(post)) {
        const list = usedBy.get(abs) || [];
        list.push({ campaign: campaign.id, postId: post.id, scheduledAt: post.scheduledAt, state: post.derivedState });
        usedBy.set(abs, list);
      }
    }
  }

  const captionIndex = loadCaptionIndex();

  // Pass 1: stat every render (assembly order = readdir().sort()) and split into
  // cache hits (mtimeMs matches) vs misses. Only misses need an ffprobe.
  const rows = entries.map((file) => {
    const abs = path.join(RENDERS_DIR, file);
    const stat = fs.statSync(abs);
    const cached = state.assets[abs];
    const cachedProbe = cached && cached.mtimeMs === stat.mtimeMs ? cached.probe : null;
    return { file, abs, stat, cachedProbe };
  });
  const misses = rows.filter((r) => !r.cachedProbe);

  // Pass 2: probe ONLY the cache misses through a bounded-concurrency map (cap =
  // probeConcurrency()), never a naive Promise.all over the whole list. Collect
  // results first - no state mutation inside the parallel phase (avoids a
  // cache-write race). One bad probe surfaces as {error} (probeMedia + mapBounded
  // both isolate failures) and the scan still resolves.
  const probed = await mapBounded(misses, probeConcurrency(), (row) => (PDF_EXT_RE.test(row.file) ? probePdf(row.abs) : probe(row.abs)));

  // Pass 3: ONE deterministic state write for every miss, then saveState() once.
  let dirty = false;
  misses.forEach((row, i) => {
    const probeData = probed[i];
    row.probe = probeData;
    state.assets[row.abs] = { mtimeMs: row.stat.mtimeMs, size: row.stat.size, probe: probeData };
    dirty = true;
  });
  if (dirty) {
    markProbeCacheChanged(); // the plan store's file views read this cache (lib/plans.mjs)
    saveState();
  }

  // Pass 3.5: ensure a real <base>.jpg cover exists for every VIDEO that lacks a
  // fresh one, so media.cover is reliably populated WITHOUT the frontend having to
  // seek a client-side <video> to paint a frame (US-ASSET-13, the "empty grey
  // square" class of bug). Reuses the render-sibling convention the whole cover
  // machinery shares (uploadAsset/backfillCovers/set_cover), so a scan-time cover is
  // byte-for-byte what a boot backfill would produce. Only missing/stale covers are
  // (re)generated (coverNeedsGen = idempotent); the extraction is best-effort
  // (extractCover swallows failures, mock mode + a missing ffmpeg no-op) so a failed
  // frame leaves cover:null and the tile degrades gracefully. Bounded exactly like
  // the probe fan-out so a cold Library never spawns an ffmpeg-per-video storm.
  const coverJobs = rows.filter((row) => {
    const probeData = row.cachedProbe || row.probe;
    const kind = probeData?.kind || 'video';
    if (kind === 'image') return false;
    const coverAbs = coverSibling(row.abs);
    if (coverAbs === row.abs) return false; // not a video extension -> no cover
    return coverNeedsGen(coverAbs, row.stat.mtimeMs);
  });
  await mapBounded(coverJobs, probeConcurrency(), (row) => extractCover(row.abs, coverSibling(row.abs)));

  // Pass 4: assemble the asset rows in readdir().sort() order.
  const assets = rows.map((row) => {
    const probeData = row.cachedProbe || row.probe;
    // Default 'video' so a legacy cached probe (written before A4, with no kind)
    // degrades safely to the historical video behaviour.
    const kind = probeData?.kind || 'video';
    const rel = path.relative(root, row.abs);
    // An image has no separate cover (its own bytes ARE the preview); coverSibling
    // also no-ops for a .png/.jpg (returns the file itself), so set cover null
    // explicitly. Pass 3.5 has already generated any missing/stale video cover, so
    // this existsSync now reflects the freshly written sibling too.
    let cover = null;
    if (kind !== 'image') {
      const coverAbs = coverSibling(row.abs);
      if (coverAbs !== row.abs && fs.existsSync(coverAbs)) {
        cover = `/media?p=${encodeURIComponent(path.relative(root, coverAbs))}`;
      }
    }
    return {
      file: row.file,
      kind,
      bytes: row.stat.size,
      modifiedAt: new Date(row.stat.mtimeMs).toISOString(),
      url: `/media?p=${encodeURIComponent(rel)}`,
      cover,
      probe: probeData,
      checks: specChecks(probeData),
      usedBy: usedBy.get(row.abs) || [],
      captions: matchCaptions(row.file, captionIndex),
    };
  });
  return { dir: RENDERS_DIR, assets };
}
