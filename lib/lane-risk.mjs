// Posts at risk (owner decision 19.11.2026, P11).
//
// When a lane's most recent publish failed, every post still waiting on that lane is likely
// to fail the same way: X media uploads had been broken since August, and nothing said so
// until a launch post failed. This module answers, per platform, "did the last publish on
// this lane fail?", from the records pendpost already keeps, and marks that lane's upcoming
// posts. The mark clears by itself on the next success on the lane: a newer ok record wins.
//
// Records read (newest wins, per platform):
//   - post.attempts[] (lib/publish-hold.mjs recordAttempt): every local engine attempt, ok
//     or not, on actions that publish (PUBLISH_ACTIONS below; test/lane-risk.test.mjs reads the
//     names out of the engines, so a new one cannot be missed);
//   - state.cloudFailures[`${campaign}:${postId}`]: a cloud fire that failed (lane 'meta'
//     covers instagram + facebook, read against the post's own platforms);
//   - a posted post's postedAt without publishedVia: the cloud's (or an engine's) success.
//     publishedVia marks the owner posting by hand, which says nothing about the lane.
// Pure: no I/O. lib/plans.mjs loadPlanStore feeds it the raw plans and state.

const PUBLISH_ACTIONS = new Set([
  'publish', 'release', 'schedule-native',
  // Meta names the format it sent (scripts/meta-social.mjs), Instagram and Facebook alike.
  'publish-reel', 'publish-image', 'publish-photo', 'publish-text', 'publish-carousel', 'publish-story',
  // Mastodon took a post back from its queue and published it itself.
  'resolve-republish',
]);
// Failures pendpost decided on this machine, before any platform was asked: they say nothing
// about the next post on the lane.
const NOT_THE_LANE = new Set(['late_held', 'mock_publish', 'story_cut_failed']);
const META_LANE = new Set(['instagram', 'facebook']);

function ms(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : NaN;
}

// { [platform]: { at, code, message, campaign, postId } } for every platform whose newest
// publish record is a failure. `plans` = [{ id, posts: rawPosts[] }].
export function failingLanes({ plans = [], cloudFailures = {}, now = Date.now() } = {}) {
  const newest = new Map(); // platform -> { ms, ok, ...detail }
  const take = (platform, ev) => {
    if (!platform || !Number.isFinite(ev.ms)) return;
    const cur = newest.get(platform);
    // On a tie a success wins: never raise an alarm on an ambiguous order.
    if (!cur || ev.ms > cur.ms || (ev.ms === cur.ms && ev.ok && !cur.ok)) newest.set(platform, ev);
  };
  const byKey = new Map();
  for (const plan of plans) {
    for (const post of plan.posts || []) {
      if (!post || typeof post !== 'object') continue;
      byKey.set(`${plan.id}:${post.id}`, post);
      for (const a of Array.isArray(post.attempts) ? post.attempts : []) {
        if (!a || !PUBLISH_ACTIONS.has(a.action) || (a.ok !== true && a.ok !== false)) continue;
        if (a.ok === false && NOT_THE_LANE.has(a.errorCode)) continue;
        take(a.platform, {
          ms: ms(a.ts), ok: a.ok === true, at: a.ts || null, code: a.errorCode || null,
          message: a.errorMessage || null, campaign: plan.id, postId: post.id,
        });
      }
      if (post.status === 'posted' && !post.publishedVia) {
        for (const platform of post.platforms || []) take(platform, { ms: ms(post.postedAt), ok: true, at: post.postedAt || null, campaign: plan.id, postId: post.id });
      }
    }
  }
  for (const [key, f] of Object.entries(cloudFailures || {})) {
    if (!f || typeof f !== 'object') continue;
    const post = byKey.get(key);
    if (!post || post.status === 'posted') continue; // a stale echo for a post that is out
    // A cloud failure for a post scheduled in the FUTURE is a replayed old job's echo, not a
    // failed publish (the lib/plans.mjs lastFailureFor rule).
    if (ms(post.scheduledAt) > now) continue;
    const sep = key.indexOf(':');
    const ev = {
      ms: ms(f.at), ok: false, at: f.at || null, code: f.refusedCode || f.errorCode || null,
      message: f.message || null, campaign: key.slice(0, sep), postId: key.slice(sep + 1),
    };
    const lanes = f.lane === 'meta' ? (post.platforms || []).filter((p) => META_LANE.has(p)) : [f.lane];
    for (const platform of lanes) take(platform, ev);
  }
  const out = {};
  for (const [platform, ev] of newest) {
    if (ev.ok) continue;
    out[platform] = { at: ev.at, code: ev.code, message: ev.message, campaign: ev.campaign, postId: ev.postId };
  }
  return out;
}

// A post still waiting on its slot: not out, not a decided no, not parked, slot ahead.
export function isUpcoming(post, now = Date.now()) {
  if (!post || post.status === 'posted') return false;
  if (post.approval === 'rejected') return false;
  if (post.executionMode && post.executionMode !== 'fully-scheduled') return false;
  return ms(post.scheduledAt) > now;
}

// The at-risk mark for one post: one entry per platform of the post whose last publish
// failed, or null. The failed post itself is never "at risk" (it already failed).
export function atRiskFor(post, campaignId, lanes, now = Date.now()) {
  if (!lanes || !isUpcoming(post, now)) return null;
  const hits = [];
  for (const platform of post.platforms || []) {
    const f = lanes[platform];
    if (!f) continue;
    if (f.campaign === campaignId && f.postId === post.id) continue;
    hits.push({ platform, ...f });
  }
  return hits.length ? hits : null;
}

// A clean one-line reason for a failure message, for the blocker params the Studio and the
// agent read (blocker.laneAtRisk, blocker.overdueUnpublished, blocker.publishHeld). The
// engines record "<call>: HTTP <status> <body>" with the body cut at 300 chars, so the raw
// text is often a JSON fragment that does not even parse. When the message carries a JSON
// error body, its error.message is the platform's own sentence ("The user has exceeded the
// number of videos they may upload."); take that. Otherwise the message itself, on one line.
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim() || null;
export function cleanFailureReason(message) {
  if (message == null || message === '') return null;
  const s = String(message);
  const i = s.indexOf('{');
  if (i >= 0) {
    const body = s.slice(i);
    let found = null;
    try {
      const j = JSON.parse(body);
      found = (j && typeof j.error === 'object' && j.error && j.error.message)
        || (j && typeof j.error === 'string' && j.error)
        || (j && j.message)
        || null;
    } catch { /* a truncated body: read the first "message" string below */ }
    if (!found) {
      const m = body.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (m) {
        try { found = JSON.parse(`"${m[1]}"`); } catch { found = m[1]; }
      }
    }
    if (found && typeof found === 'string') return oneLine(found);
  }
  return oneLine(s);
}
