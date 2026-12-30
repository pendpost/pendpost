// Pre-flight before each slot (owner decision 19.11.2026, P10).
//
// X media uploads had been broken since August, and nothing said so until a launch post
// failed. So, a set time before a post is due (posting.preflightLeadMinutes, default 120,
// 0 = off), pendpost checks every lane it will publish on:
//   - the account token is valid: the engine's READ-ONLY `probe` subcommand (lib/health.mjs
//     probePlatform: LinkedIn introspection, Meta GET me, Telegram getMe, ...). It never posts
//     or uploads; a result younger than PROBE_FRESH_MS is reused;
//   - every media file exists and meets the platform's documented hard limits (type, size,
//     dimensions, duration, count), read from the local file (ffprobe facts, cached);
//   - the public image link Instagram and Pinterest fetch the image from still loads, the same
//     HEAD request the approve gate and the engines make (lib/public-media.mjs). It passed when
//     the post was approved, but days can lie between that and the slot;
//   - platform-validate passes (lib/writes.mjs lanePreflight, the SAME verdict the approve
//     gate and the publish fence use).
// Problems land in state.preflight[`${campaign}:${postId}`] and pendpost_health turns each
// flagged post into ONE "Needs you" row with its reason, before the slot. Nothing here posts,
// uploads or changes a post. A post that passes, goes out, or leaves the window drops off.

import fs from 'node:fs';
import path from 'node:path';

export const PREFLIGHT_LEAD_DEFAULT_MIN = 120;
export const PREFLIGHT_INTERVAL_MS = 10 * 60_000; // re-check a flagged or pending post every 10 min
export const PROBE_FRESH_MS = 30 * 60_000; // a token probe younger than this is reused

const MB = 1_000_000;
const MiB = 1_048_576;

// The documented HARD limits (an upload or publish call fails above them), per platform.
// Researched 19.11.2026 from the platforms' developer docs (O) and help centres (H); a limit
// only a third party states is left out, so the check never blocks on a guess. Sources:
//   x          docs.x.com/x-api/media/quickstart/best-practices (O)
//   linkedin   learn.microsoft.com .../shares/images-api, videos-api, multiimage-post-api (O)
//   instagram  developers.facebook.com/docs/instagram-platform/.../ig-user/media (O)
//   facebook   developers.facebook.com/docs/graph-api/reference/page/photos, video-api reels (O)
//   telegram   core.telegram.org/bots/api, sendPhoto / sendVideo / sendMediaGroup (O)
//   discord    docs.discord.com/developers/reference#uploading-files (O, 20 MiB since 2026-09-03)
//   mastodon   docs.joinmastodon.org/entities/Instance (O, mastodon.social defaults)
//   pinterest  github.com/pinterest/api-description v5 openapi (O)
//   tiktok     developers.tiktok.com/doc/content-posting-api-media-transfer-guide (O)
//   bluesky    has no row: pictures are made to fit on the way (lib/fit-picture.mjs), videos are refused before
//   gbp        developers.google.com/my-business/content/upload-photos (O), help 6103862 (H)
// Keys: image/gif/video { exts?, maxBytes?, minBytes?, maxPixels?, minShortEdge?, maxSideSum?,
// maxRatio?, aspect?: [min, max] (w/h), minSec?, maxSec?, minSide?, maxSide? }, maxItems,
// totalBytes (a whole-message cap). Facebook photo format/size is already a platform-validate
// rule (fbPhotoFileProblem), so it is not repeated here.
export const MEDIA_LIMITS = Object.freeze({
  x: { image: { exts: ['jpg', 'jpeg', 'png', 'webp'], maxBytes: 5 * MB }, gif: { maxBytes: 15 * MB }, video: { exts: ['mp4', 'mov'], minSec: 0.5, maxSec: 125 * 60, baseMaxSec: 20 * 60 }, maxItems: 4 },
  linkedin: { image: { exts: ['jpg', 'jpeg', 'png', 'gif'], maxPixels: 36_152_319 }, gif: { maxPixels: 36_152_319 }, video: { exts: ['mp4'], minBytes: 75_000, maxBytes: 5_000 * MB, minSec: 3, maxSec: 30 * 60 }, maxItems: 20 },
  instagram: { image: { exts: ['jpg', 'jpeg'], maxBytes: 8 * MB, aspect: [0.8, 1.91] }, video: { exts: ['mp4', 'mov'], maxBytes: 300 * MB, minSec: 3, maxSec: 15 * 60 }, story: { maxBytes: 100 * MB, minSec: 3, maxSec: 60 }, maxItems: 20 },
  facebook: { reel: { minSec: 3, maxSec: 90, minWidth: 540, minHeight: 960 } },
  telegram: { image: { maxBytes: 10 * MB, maxSideSum: 10_000, maxRatio: 20 }, gif: { maxBytes: 50 * MB }, video: { maxBytes: 50 * MB }, maxItems: 10 },
  discord: { image: { maxBytes: 20 * MiB }, gif: { maxBytes: 20 * MiB }, video: { maxBytes: 20 * MiB }, totalBytes: 25 * MiB, maxItems: 10 },
  mastodon: { image: { maxBytes: 16 * MiB, maxPixels: 33_177_600 }, gif: { maxBytes: 16 * MiB }, video: { maxBytes: 103_809_024, maxPixels: 8_294_400 }, maxItems: 4 },
  pinterest: { video: { minSec: 4 }, maxItems: 5 },
  tiktok: { video: { maxBytes: 4_000 * MB, minSide: 360, maxSide: 4096 } },
  gbp: { image: { exts: ['jpg', 'jpeg', 'png'], minBytes: 10_240, maxBytes: 5 * MB, minShortEdge: 250 }, video: { maxBytes: 75 * MB, maxSec: 30 } },
});

const label = (p) => ({ x: 'X', linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook', telegram: 'Telegram', discord: 'Discord', mastodon: 'Mastodon', pinterest: 'Pinterest', tiktok: 'TikTok', bluesky: 'Bluesky', gbp: 'Google Business Profile', youtube: 'YouTube', reddit: 'Reddit' }[p] || p);
const mb = (bytes) => `${Math.round((bytes / MB) * 10) / 10} MB`;

// One problem row: a stable code + params for the Studio (locales: preflight.<name>), and the
// English text agents read in pendpost_health.
function problem(platform, code, text, params = {}) {
  return { platform, code, params: { platform: label(platform), ...params }, text: `${label(platform)}: ${text}` };
}

// The media facts of one file: { file, ext, bytes, kind: image|gif|video, width, height, durationSec }.
export function fileFacts(absPath, probe) {
  const ext = path.extname(absPath || '').slice(1).toLowerCase();
  let bytes = null;
  try { bytes = fs.statSync(absPath).size; } catch { return null; }
  const kind = ext === 'gif' ? 'gif' : (probe?.kind || (['mp4', 'mov', 'm4v', 'webm'].includes(ext) ? 'video' : 'image'));
  return { file: path.basename(absPath), ext, bytes, kind, width: probe?.width || null, height: probe?.height || null, durationSec: probe?.durationSec ?? null };
}

// Every documented hard limit `files` break on `platform`, as problem rows. Pure. `post` is
// the read-model post (its type decides reel/story rules); `xBaseTier` is true unless the X
// account is known to post long videos (accounts.x.subscriptionType).
export function mediaProblems(platform, files, post = {}, { xBaseTier = true } = {}) {
  const L = MEDIA_LIMITS[platform];
  if (!L || !files.length) return [];
  const out = [];
  if (L.maxItems && files.length > L.maxItems) out.push(problem(platform, 'preflight.tooManyItems', `${files.length} media files, the limit is ${L.maxItems}`, { count: files.length, max: L.maxItems }));
  if (L.totalBytes) {
    const total = files.reduce((n, f) => n + (f.bytes || 0), 0);
    if (total > L.totalBytes) out.push(problem(platform, 'preflight.totalTooBig', `the files add up to ${mb(total)}, the limit per post is ${mb(L.totalBytes)}`, { size: mb(total), max: mb(L.totalBytes) }));
  }
  for (const f of files) {
    let rule = L[f.kind] || (f.kind === 'gif' ? L.image : null);
    if (platform === 'instagram' && f.kind === 'video' && post.type === 'story') rule = { ...L.video, ...L.story };
    if (platform === 'facebook' && f.kind === 'video' && post.type === 'reel') rule = L.reel;
    if (!rule) continue;
    const p = { file: f.file };
    if (rule.exts && !rule.exts.includes(f.ext)) out.push(problem(platform, 'preflight.fileType', `${f.file} is .${f.ext}, which it does not take (${rule.exts.join(', ')})`, { ...p, ext: f.ext, allowed: rule.exts.join(', ') }));
    if (rule.maxBytes && f.bytes > rule.maxBytes) out.push(problem(platform, 'preflight.fileTooBig', `${f.file} is ${mb(f.bytes)}, the limit is ${mb(rule.maxBytes)}`, { ...p, size: mb(f.bytes), max: mb(rule.maxBytes) }));
    if (rule.minBytes && f.bytes < rule.minBytes) out.push(problem(platform, 'preflight.fileTooSmall', `${f.file} is ${f.bytes} bytes, the minimum is ${rule.minBytes}`, { ...p, size: `${f.bytes}`, min: `${rule.minBytes}` }));
    const w = f.width;
    const h = f.height;
    if (w && h) {
      if (rule.maxPixels && w * h > rule.maxPixels) out.push(problem(platform, 'preflight.tooManyPixels', `${f.file} is ${w}x${h}, more pixels than it takes`, { ...p, size: `${w}x${h}` }));
      if (rule.minShortEdge && Math.min(w, h) < rule.minShortEdge) out.push(problem(platform, 'preflight.tooSmallImage', `${f.file} is ${w}x${h}, the short side must be at least ${rule.minShortEdge} px`, { ...p, size: `${w}x${h}`, min: rule.minShortEdge }));
      if (rule.maxSideSum && w + h > rule.maxSideSum) out.push(problem(platform, 'preflight.tooManyPixels', `${f.file} is ${w}x${h}, width plus height must stay under ${rule.maxSideSum}`, { ...p, size: `${w}x${h}` }));
      if (rule.maxRatio && Math.max(w, h) / Math.min(w, h) > rule.maxRatio) out.push(problem(platform, 'preflight.aspect', `${f.file} is ${w}x${h}, too long or too wide`, { ...p, size: `${w}x${h}` }));
      if (rule.aspect && (w / h < rule.aspect[0] - 0.005 || w / h > rule.aspect[1] + 0.005)) out.push(problem(platform, 'preflight.aspect', `${f.file} is ${w}x${h}, outside the ${rule.aspect[0]} to ${rule.aspect[1]} width-to-height range`, { ...p, size: `${w}x${h}` }));
      if ((rule.minWidth && w < rule.minWidth) || (rule.minHeight && h < rule.minHeight)) out.push(problem(platform, 'preflight.tooSmallImage', `${f.file} is ${w}x${h}, at least ${rule.minWidth}x${rule.minHeight} is needed`, { ...p, size: `${w}x${h}`, min: `${rule.minWidth}x${rule.minHeight}` }));
      if ((rule.minSide && Math.min(w, h) < rule.minSide) || (rule.maxSide && Math.max(w, h) > rule.maxSide)) out.push(problem(platform, 'preflight.sides', `${f.file} is ${w}x${h}, each side must be ${rule.minSide} to ${rule.maxSide} px`, { ...p, size: `${w}x${h}` }));
    }
    const d = f.durationSec;
    if (d != null && f.kind === 'video') {
      const maxSec = platform === 'x' && xBaseTier ? rule.baseMaxSec || rule.maxSec : rule.maxSec;
      if (rule.minSec && d < rule.minSec) out.push(problem(platform, 'preflight.tooShort', `${f.file} runs ${d} s, the minimum is ${rule.minSec} s`, { ...p, sec: d, min: rule.minSec }));
      if (maxSec && d > maxSec) out.push(problem(platform, 'preflight.tooLong', `${f.file} runs ${d} s, the limit is ${maxSec} s`, { ...p, sec: d, max: maxSec }));
    }
  }
  return out;
}

// The formats not every network takes, for the check BEFORE the approval (writes.mjs
// platformValidate): { code, params, text } for the first webp or gif this platform refuses, else
// null. `refs` are the file names, or for a lane that fetches a link the link it is sent.
// Facebook's own photo rule (fbPhotoFileProblem) already speaks for Facebook. A network that does
// not document its formats is not blocked on a guess.
export function formatProblem(platform, refs, { album = false } = {}) {
  for (const ref of refs) {
    const name = String(ref || '').split(/[?#]/)[0].split(/[\\/]/).pop();
    const ext = name.split('.').pop().toLowerCase();
    if (ext !== 'webp' && ext !== 'gif') continue;
    const L = MEDIA_LIMITS[platform];
    const exts = L?.image?.exts;
    if (exts && !exts.includes(ext) && !(ext === 'gif' && L.gif)) {
      return { code: 'validate.fileFormat', params: { platform: label(platform), file: name, allowed: exts.filter((e) => e !== 'jpeg').join(', ') }, text: `${label(platform)} does not take .${ext} files (${name}); use ${exts.join(', ')}` };
    }
    if (album && ext === 'gif' && ['x', 'telegram'].includes(platform)) {
      return { code: 'validate.gifInAlbum', params: { platform: label(platform), file: name }, text: `${label(platform)} takes a GIF only as a post of its own, not in a carousel (${name})` };
    }
  }
  return null;
}

// The lanes that fetch an image from its public link instead of taking the file.
const LINK_LANES = new Set(['instagram', 'pinterest']);

// The health lane a platform's token lives on (lib/health.mjs ENGINES): Meta covers both.
export function probeLaneFor(platform) {
  return platform === 'instagram' || platform === 'facebook' ? 'meta' : platform;
}

// The posts the check is for: approved, still owing a lane, fully scheduled, due within the
// lead window (and not yet due: a due post is the scheduler's, and its failure path speaks).
export function inWindow(post, now, leadMs) {
  if (!post || post.status === 'posted' || post.derivedState === 'posted') return false;
  if (post.approval !== 'approved' || post.editedSinceApproval === true) return false;
  if (post.executionMode && post.executionMode !== 'fully-scheduled') return false;
  const due = Date.parse(post.scheduledAt || '');
  return Number.isFinite(due) && due > now && due - now <= leadMs;
}

// The platforms of a read-model post that still have to go out (no platform id minted yet).
function openLanes(post, idFields) {
  return (post.platforms || []).filter((p) => !(idFields[p] || []).some((f) => post.ids?.[f]));
}

// Check ONE post. deps: { lanePreflight(post, platform, ctx), ctx, probeLane(lane) -> {ok,detail}|null,
// probeFile(abs) -> probe|null, idFields }. Returns problem rows (empty = clear).
export async function checkPost(post, deps) {
  const { lanePreflight, ctx, probeLane, probeFile, probeLinks = null, idFields = {} } = deps;
  const problems = [];
  const lanes = openLanes(post, idFields);
  // Media files, read once for all lanes.
  const refs = post.type === 'carousel'
    ? (post.media?.items || []).map((i) => ({ path: i.path, exists: i.exists, file: i.file }))
    : (post.media?.path ? [{ path: post.media.path, exists: post.media.exists, file: post.media.file }] : []);
  const files = [];
  const missing = [];
  for (const r of refs) {
    if (!r.path || !fs.existsSync(r.path)) { missing.push(r.file || (r.path ? path.basename(r.path) : '?')); continue; }
    const facts = fileFacts(r.path, await probeFile(r.path)); // eslint-disable-line no-await-in-loop
    if (facts) files.push(facts);
  }
  const probed = new Map();
  for (const platform of lanes) {
    // 1. The token: the read-only probe (cached per health lane for this run).
    const lane = probeLaneFor(platform);
    if (!probed.has(lane)) probed.set(lane, await probeLane(lane)); // eslint-disable-line no-await-in-loop
    const live = probed.get(lane);
    if (live && live.ok === false) problems.push(problem(platform, 'preflight.tokenInvalid', `the connection check failed (${String(live.detail || 'no detail').slice(0, 200)}); reconnect it before the slot`, { detail: String(live.detail || '').slice(0, 200) }));
    // 2. platform-validate: the same verdict the approve gate and the publish fence use. A lane
    // that is simply not connected (needsSetup) is already its own "Needs you" cause (Connect),
    // so it is not asked twice here.
    const v = lanePreflight(post, platform, ctx);
    if (!v.needsSetup) (v.problems || []).forEach((text, i) => {
      const pc = (v.problemCodes || [])[i] || null;
      problems.push({ platform, code: pc?.code || 'preflight.validate', params: { platform: label(platform), ...(pc?.params || {}) }, text: `${label(platform)}: ${text}` });
    });
    // 3. The files against the documented limits.
    const xBaseTier = !/premium/i.test(String(ctx?.accounts?.x?.subscriptionType || ''));
    // The format was already refused above (validate.fileFormat): one line for it, not two.
    const said = (v.problemCodes || []).some((c) => c?.code === 'validate.fileFormat');
    if (platform === 'linkedin' && post.liDocument) continue; // its own file, checked above
    problems.push(...mediaProblems(platform, files, post, { xBaseTier }).filter((p) => !(said && p.code === 'preflight.fileType')));
  }
  // 4. The public image link, once for the lanes that fetch it. Only a link that is certainly
  // dead counts (deadMediaUrlDiagnosis); a slow or blocked host says nothing.
  const linkLanes = lanes.filter((p) => LINK_LANES.has(p));
  if (linkLanes.length && probeLinks) {
    const dead = (await probeLinks(post)).find((l) => l.diagnosis);
    if (dead) {
      let host = dead.url;
      try { host = new URL(dead.url).host; } catch { /* keep the link as it is */ }
      for (const platform of linkLanes) {
        problems.push(problem(platform, dead.notOnlineYet ? 'preflight.mediaNotOnline' : 'preflight.mediaUrlDead', dead.diagnosis, { host, url: dead.url }));
      }
    }
  }
  if (missing.length && lanes.some((p) => p !== 'linkedin' || !post.liDocument) && !problems.some((p) => p.code === 'validate.mediaMissing')) {
    problems.unshift({ platform: lanes[0] || null, code: 'preflight.mediaMissing', params: { file: missing.join(', ') }, text: `media file missing on disk: ${missing.join(', ')}` });
  }
  return problems;
}

// The sweep, once per PREFLIGHT_INTERVAL_MS per project (scheduler tick). Writes ONLY
// state.preflight (flagged posts) and state.preflightRunAt. deps are injectable for tests;
// the defaults are the live seams.
let defaultDeps = null;
async function liveDeps() {
  if (defaultDeps) return defaultDeps;
  const writes = await import('./writes.mjs');
  const health = await import('./health.mjs');
  const { probedProbe, PLATFORM_ID_FIELDS } = await import('./plans.mjs');
  const { probeMedia } = await import('./assets.mjs');
  const { loadState } = await import('./state.mjs');
  const { resolveMode } = await import('./mode.mjs');
  const { deadMediaUrlDiagnosis, ownSitePendingUrl, underMirrorPath } = await import('./public-media.mjs');
  const { getPosting } = await import('./config.mjs');
  defaultDeps = {
    lanePreflight: writes.lanePreflight,
    preflightContext: writes.preflightContext,
    idFields: PLATFORM_ID_FIELDS,
    probeFile: async (abs) => probedProbe(abs) || (await probeMedia(abs).catch(() => null)),
    // [{ url, diagnosis, notOnlineYet }] for every public image link of the post, in parallel.
    // `notOnlineYet`: a link on the brand's own site, which goes live by itself or with the next
    // deploy, so the post is fine and only the image is missing there.
    probeLinks: async (post) => {
      if (resolveMode() === 'mock') return [];
      const raw = writes.rawPostOf(post.campaign, post.id);
      const base = getPosting().publicMediaBaseUrl;
      return Promise.all((raw ? writes.postPublicMediaUrls(raw) : []).map(async (url) => ({
        url, diagnosis: await deadMediaUrlDiagnosis(url), notOnlineYet: ownSitePendingUrl(url, base) || underMirrorPath(url, base),
      })));
    },
    // Reuse a fresh health row; otherwise run the engine's read-only probe (records it).
    probeLane: async (lane) => {
      const row = loadState().health?.[lane];
      // Mock mode (tests, demo workspaces) never reaches a real platform: cached result only.
      if (resolveMode() === 'mock') return row || null;
      if (row?.checkedAt && Date.now() - Date.parse(row.checkedAt) < PROBE_FRESH_MS) return row;
      try { return await health.probePlatform(lane); } catch { return null; }
    },
  };
  return defaultDeps;
}

export async function preflightSweep({ now = Date.now(), force = false, deps = null } = {}) {
  const { isDevReadonly } = await import('./dev-mode.mjs');
  if (isDevReadonly()) return { ok: true, skipped: 'dev_readonly' };
  const { getPosting } = await import('./config.mjs');
  const { loadState, saveState } = await import('./state.mjs');
  const { loadPlanStore } = await import('./plans.mjs');
  const lead = getPosting().preflightLeadMinutes;
  const leadMin = Number.isInteger(lead) ? lead : PREFLIGHT_LEAD_DEFAULT_MIN;
  const state = loadState();
  if (leadMin <= 0) {
    if (state.preflight && Object.keys(state.preflight).length) { state.preflight = {}; saveState(); }
    return { ok: true, enabled: false };
  }
  const last = Date.parse(state.preflightRunAt || '');
  if (!force && Number.isFinite(last) && now - last < PREFLIGHT_INTERVAL_MS && now >= last) return { ok: true, throttled: true };
  const d = deps || (await liveDeps());
  const leadMs = leadMin * 60_000;
  const next = {};
  let checked = 0;
  for (const c of loadPlanStore().campaigns || []) {
    if (!c.active || c.error) continue;
    for (const post of c.posts || []) {
      if (!inWindow(post, now, leadMs)) continue;
      checked += 1;
      let problems;
      try {
        problems = await checkPost({ ...post, campaign: c.id }, { ...d, ctx: d.ctx || d.preflightContext(post) }); // eslint-disable-line no-await-in-loop
      } catch (err) {
        problems = [{ platform: null, code: 'preflight.error', params: {}, text: `the pre-flight check could not run: ${String(err.message).slice(0, 200)}` }];
      }
      if (problems.length) next[`${c.id}:${post.id}`] = { campaign: c.id, postId: post.id, dueAt: post.scheduledAt, checkedAt: new Date(now).toISOString(), problems };
    }
  }
  const fresh = loadState();
  fresh.preflight = next;
  fresh.preflightRunAt = new Date(now).toISOString();
  saveState();
  return { ok: true, enabled: true, checked, flagged: Object.keys(next).length };
}

// The flagged posts still worth showing (the post may have gone out or moved since the run):
// read by pendpost_health with the live plan store, so a stale entry never asks for nothing.
export function openPreflight(state, campaigns, now = Date.now()) {
  const out = [];
  for (const entry of Object.values(state?.preflight || {})) {
    const c = campaigns.find((x) => x.id === entry.campaign);
    const post = c?.posts?.find((p) => p.id === entry.postId);
    if (!post || post.status === 'posted' || post.approval !== 'approved') continue;
    const due = Date.parse(post.scheduledAt || '');
    if (!Number.isFinite(due) || due <= now || post.scheduledAt !== entry.dueAt) continue;
    out.push({ ...entry, post });
  }
  return out;
}
