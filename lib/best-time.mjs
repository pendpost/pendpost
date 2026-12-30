// lib/best-time.mjs - which time of day did better so far on one network, or why nothing can be said
// (beta "Suggest a time", docs/ux/s3-times-frame.md, "When may a suggestion speak?").
//
//   - posts of the last 90 days that are at least 7 days old, also the ones nobody reacted to
//   - each compared with the usual (median) post of its own format on this network; a format with
//     fewer than 5 posts is left out
//   - a time needs `need` such posts, and a second time needs them too, or there is nothing to compare
//   - it must be a quarter above the usual, and stay above that and ahead of the second when its best
//     post is taken out
// A hint, no proof: whoever shows it says "did better so far" and on how many posts it rests.
//
// Pure: no I/O. lib/posting-times.mjs feeds it.
const DAY_MS = 86_400_000;
export const BEST_WINDOW_DAYS = 90;
export const BEST_MIN_AGE_DAYS = 7;
export const BEST_STALE_DAYS = 14;
const FORMAT_MIN = 5;
const AHEAD = 1.25;
const STEP = 30;

// The networks whose numbers tell what people did with a post. The others give none, or only views
// and clicks (Telegram, Ghost, Google Business).
const REACTION_NETWORKS = new Set(['instagram', 'facebook', 'linkedin', 'youtube', 'pinterest', 'nostr', 'x', 'reddit', 'mastodon']);

const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// 17:28 and 17:34 are one time. Posts are compared per half hour.
export const timeBin = (minute) => (Math.round(minute / STEP) * STEP) % 1440;
const mostUsed = (minutes) => {
  const n = new Map();
  for (const m of minutes) n.set(m, (n.get(m) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
};

// The reactions each post is judged by. Day 7 for all of them or for none: a post from before the
// marks has only its latest count, which is higher than its day 7 was, and beside day-7 counts the
// older time would look better than it is.
function counted(posts, need) {
  const marked = posts.filter((p) => Number.isFinite(p.day7));
  const bins = Map.groupBy(marked, (p) => timeBin(p.minute));
  return marked.length === posts.length || [...bins.values()].filter((b) => b.length >= need).length > 1
    ? marked.map((p) => ({ ...p, n: p.day7 }))
    : posts.filter((p) => Number.isFinite(p.reactions)).map((p) => ({ ...p, n: p.reactions }));
}

// posts: [{ ms, minute (wall clock), type, reactions, day7? }] of ONE network.
// readAt (ms): the last time its numbers were read. billed: its numbers are off because they cost.
// Returns { need, posts, by: { <bin>: { minute, posts, ratio } } } and either
//   { minute, ratio, from }  the time that did better, how much, on how many posts
//   { why, since? }          no_numbers | billed | none | stale | few | one | even | usual
export function suggestTime(posts, { network, now = Date.now(), need = 10, readAt = null, billed = false } = {}) {
  const old = Number.isFinite(readAt) && now - readAt > BEST_STALE_DAYS * DAY_MS;
  const list = counted(posts.filter((p) => now - p.ms >= BEST_MIN_AGE_DAYS * DAY_MS && now - p.ms <= BEST_WINDOW_DAYS * DAY_MS), need);
  const out = { need, posts: list.length, by: {} };
  if (!REACTION_NETWORKS.has(network)) return { ...out, posts: 0, why: 'no_numbers' };
  if (billed && (old || !list.length)) return { ...out, why: 'billed' };
  if (old) return { ...out, why: 'stale', since: new Date(readAt).toISOString() };
  if (!list.length) return { ...out, why: 'none' };

  const formats = Map.groupBy(list, (p) => p.type || '');
  const ratios = new Map(); // bin -> [ratio]
  const minutes = new Map();
  for (const same of formats.values()) {
    if (same.length < FORMAT_MIN) continue;
    const usual = Math.max(1, median(same.map((p) => p.n))); // where most get nothing, one reaction is the measure
    for (const p of same) {
      const bin = timeBin(p.minute);
      ratios.set(bin, [...(ratios.get(bin) || []), p.n / usual]);
      minutes.set(bin, [...(minutes.get(bin) || []), p.minute]);
    }
  }
  for (const [bin, r] of ratios) out.by[bin] = { minute: mostUsed(minutes.get(bin)), posts: r.length, ratio: median(r) };
  const enough = [...ratios.keys()].filter((b) => out.by[b].posts >= need).sort((a, b) => out.by[b].ratio - out.by[a].ratio || out.by[b].posts - out.by[a].posts || a - b);
  if (enough.length < 2) return { ...out, why: ratios.size === 1 && enough.length === 1 ? 'one' : 'few' };
  const [best, second] = enough;
  const rest = median([...ratios.get(best)].sort((a, b) => b - a).slice(1));
  if (out.by[best].ratio < AHEAD || rest < AHEAD || rest <= out.by[second].ratio) {
    // Clearly ahead of the second, but not of the usual post, because most posts go out then.
    return { ...out, why: out.by[best].ratio >= AHEAD * out.by[second].ratio && rest >= AHEAD * out.by[second].ratio ? 'usual' : 'even' };
  }
  return { ...out, minute: out.by[best].minute, ratio: out.by[best].ratio, from: out.by[best].posts };
}
