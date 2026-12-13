// lib/youtube-pacing.mjs - pace YouTube's native uploads under the channel's 24h upload limit.
//
// WHY: the youtube lane uploads a video the moment it is approved (videos.insert with a future
// publishAt; YouTube itself fires it at the slot). On 12.12.2026 the owner approved 13 videos at
// once, the scheduler fired 13 uploads within minutes, and YouTube refused the rest with HTTP 400
// "The user has exceeded the number of videos they may upload". The refusal is ridden out
// elsewhere (publishRetry kind 'uploadLimit'); this module PREVENTS it: per channel (one client
// is one channel) at most posting.youtube.dailyUploadCap uploads start in any rolling 24h,
// nearest slot first. The rest wait, still owed and still approved, until the window frees up.
// A waiting video whose projected upload lands too close to (or after) its slot is reported, so
// the owner sees it in pendpost_health instead of finding a late video.
//
// Pure: planYoutubeUploads takes the candidates and the past upload times and returns the
// decision. The scheduler builds the candidates (its own eligibility walk + lanesOwed) and
// stores the late projections in state.youtubePacing; openYoutubePacing re-checks them against
// the plans for pendpost_health, the lib/preflight.mjs openPreflight pattern.

export const YT_DAILY_UPLOAD_CAP_DEFAULT = 6;
export const YT_DAILY_UPLOAD_CAP_MAX = 500;
export const YT_UPLOAD_WINDOW_MS = 24 * 3600 * 1000;
// A video should be on YouTube a while before its publishAt: processing a long upload takes
// minutes, and a publishAt that has already passed is clamped to "now + 2 min" by the engine
// (a late video). A projected upload inside this lead counts as missing the slot.
export const YT_UPLOAD_LEAD_MS = 30 * 60_000;

// The effective cap from posting.youtube.dailyUploadCap (a whole number >= 1), else the default.
export function youtubeUploadCap(posting) {
  const v = posting && posting.youtube ? posting.youtube.dailyUploadCap : undefined;
  return Number.isInteger(v) && v >= 1 && v <= YT_DAILY_UPLOAD_CAP_MAX ? v : YT_DAILY_UPLOAD_CAP_DEFAULT;
}

// Start times (ms, ascending) of the successful native uploads in the trailing window, read from
// each post's own attempt record (scripts/yt-social.mjs cmdSchedule appends action
// 'schedule-native' on success). The plan files outlive the capped activity feed, so this count
// survives restarts and a busy feed.
export function youtubeUploadTimes(campaigns, now = Date.now()) {
  const from = now - YT_UPLOAD_WINDOW_MS;
  const out = [];
  for (const c of campaigns || []) {
    for (const p of c.posts || []) {
      for (const a of p.attempts || []) {
        if (!a || !a.ok || a.platform !== 'youtube' || a.action !== 'schedule-native') continue;
        const ts = Date.parse(a.ts || '');
        if (Number.isFinite(ts) && ts > from && ts <= now) out.push(ts);
      }
    }
  }
  return out.sort((a, b) => a - b);
}

// candidates: [{ campaign, postId, scheduledAt, readyAt? }] - every post that still owes the
// youtube upload lane. readyAt (ms) is when it may fire at the earliest (a publishRetry backoff),
// default now. Returns:
//   { cap, used, allowed: Set<'campaign/postId'>, queue: [{ ...candidate, key, dueMs,
//     projectedAt (ms), allowedNow, late }] } ordered nearest slot first.
// The projection is a greedy simulation: each video, in slot order, takes the first moment at
// or after readyAt when fewer than `cap` uploads sit in the trailing 24h, and then counts
// against the window itself.
export function planYoutubeUploads({ candidates = [], uploads = [], cap = YT_DAILY_UPLOAD_CAP_DEFAULT, now = Date.now() } = {}) {
  const window = uploads.filter((t) => t > now - YT_UPLOAD_WINDOW_MS && t <= now).sort((a, b) => a - b);
  const used = window.length;
  const queue = candidates
    .map((c) => ({ ...c, key: `${c.campaign}/${c.postId}`, dueMs: Date.parse(c.scheduledAt || '') }))
    .filter((c) => Number.isFinite(c.dueMs))
    .sort((a, b) => a.dueMs - b.dueMs || String(a.key).localeCompare(String(b.key)));
  const allowed = new Set();
  const taken = [...window];
  for (const item of queue) {
    let t = Math.max(now, Number.isFinite(item.readyAt) ? item.readyAt : now);
    for (;;) {
      const inWindow = taken.filter((u) => u > t - YT_UPLOAD_WINDOW_MS && u <= t);
      if (inWindow.length < cap) break;
      // The oldest upload in the window leaves it 24h after it started.
      t = Math.min(...inWindow) + YT_UPLOAD_WINDOW_MS + 1;
    }
    taken.push(t);
    taken.sort((a, b) => a - b);
    item.projectedAt = t;
    item.allowedNow = t <= now;
    // Late = it would still be waiting when its slot (minus the processing lead) arrives. A post
    // already past due is the overdue guard's to report, not this one's.
    item.late = !item.allowedNow && item.dueMs > now && t > item.dueMs - YT_UPLOAD_LEAD_MS;
    if (item.allowedNow) allowed.add(item.key);
  }
  return { cap, used, allowed, queue };
}

// The stored late projections that still hold: the post is still approved, still owes the upload
// (no ytVideoId), still on the slot the projection was made for, and the slot is still ahead.
export function openYoutubePacing(state, campaigns, now = Date.now()) {
  const out = [];
  for (const entry of Object.values(state?.youtubePacing || {})) {
    if (!entry || typeof entry !== 'object') continue;
    const c = (campaigns || []).find((x) => x.id === entry.campaign);
    const post = c?.posts?.find((p) => p.id === entry.postId);
    if (!post || post.status === 'posted' || post.approval !== 'approved') continue;
    if (post.ids?.ytVideoId || post.ytVideoId) continue;
    const due = Date.parse(post.scheduledAt || '');
    if (!Number.isFinite(due) || due <= now || post.scheduledAt !== entry.dueAt) continue;
    out.push({ ...entry, post });
  }
  return out;
}
