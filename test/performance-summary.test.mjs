#!/usr/bin/env node
// test/performance-summary.test.mjs - R8 / dim-3 M2 (performance memory, the
// measure -> iterate loop). Two faces:
//   1. performanceSummary() is a PURE ranking over enriched insights items -
//      average engagement per bucket along lane / post type / publish hour,
//      honest below SUMMARY_MIN_MEASURED measured posts.
//   2. getInsights() exposes that summary in its envelope (additive `summary`
//      field) with no new fetch, so the stored-read MCP tool + the "What is
//      working" strip read the same view.
//
// Zero-dep node:assert. A fresh temp PENDPOST_ROOT is set BEFORE importing lib
// (util binds WORKSPACE_ROOT at import); no clients.json so activeRoot()===WS.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-perfsum-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;

// Empty active-plans manifest so getInsights()'s loadPlanStore() is happy (no
// posts -> items fall back to ids/nulls, which the pure-function tests seed
// around directly).
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));

const { performanceSummary, getInsights } = await import('../lib/insights.mjs');

try {
  // ---- pure function: honesty gate below the minimum -------------------------
  const thin = performanceSummary([
    { platform: 'x', postType: 'text', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 5 } },
    { platform: 'x', postType: 'text', postedAt: '2026-06-16T10:00:00Z', metrics: { likes: 3 } },
  ], { timezone: 'UTC' });
  ok(thin.hasEnough === false, 'below SUMMARY_MIN_MEASURED (2 measured) hasEnough is false');
  ok(thin.measured === 2, 'measured counts only posts with an engagement-count signal');
  ok(thin.minMeasured === 3, 'the minimum is surfaced so a face can render an honest empty state');

  // ---- exposure-only and rate-only rows never count as engagement ------------
  const noEngage = performanceSummary([
    { platform: 'youtube', postType: 'video', postedAt: '2026-06-16T09:00:00Z', metrics: { views: 9999, impressions: 500 } },
    { platform: 'reddit', postType: 'text', postedAt: '2026-06-16T10:00:00Z', metrics: { upvote_ratio: 0.98 } },
  ], { timezone: 'UTC' });
  ok(noEngage.measured === 0, 'a views/impressions/upvote_ratio-only row carries no engagement signal');
  ok(noEngage.byLane.length === 0 && noEngage.byType.length === 0, 'no buckets form from pure-exposure rows');

  // ---- ranking by AVERAGE, not volume ---------------------------------------
  // reddit: one post scoring 100. x: three posts scoring 10 each (avg 10). By
  // average engagement reddit leads even though x has the higher TOTAL and more
  // posts - effectiveness, not activity.
  const items = [
    { platform: 'reddit', postType: 'text', postedAt: '2026-06-16T14:00:00Z', metrics: { score: 60, num_comments: 40 } },
    { platform: 'x', postType: 'image', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 6, shares: 4 } },
    { platform: 'x', postType: 'image', postedAt: '2026-06-16T09:30:00Z', metrics: { likes: 5, shares: 5 } },
    { platform: 'x', postType: 'text', postedAt: '2026-06-16T14:00:00Z', metrics: { likes: 8, shares: 2 } },
  ];
  const sum = performanceSummary(items, { timezone: 'UTC' });
  ok(sum.hasEnough === true, '4 measured posts clears the honesty gate');
  ok(sum.byLane[0].key === 'reddit' && sum.byLane[0].avg === 100, 'byLane ranks reddit first by average engagement (100)');
  ok(sum.byLane[1].key === 'x' && sum.byLane[1].posts === 3, 'the busier x lane comes second despite the higher post count');
  ok(sum.byType[0].key === 'text', 'byType ranks the highest-average post type first');
  // instagram/facebook both fold into the meta lane (PLATFORM_LANE), same as the rest of insights.
  const metaFold = performanceSummary([
    { platform: 'instagram', postType: 'reel', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 10 } },
    { platform: 'facebook', postType: 'reel', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 20 } },
    { platform: 'facebook', postType: 'reel', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 30 } },
  ], { timezone: 'UTC' });
  ok(metaFold.byLane.length === 1 && metaFold.byLane[0].key === 'meta' && metaFold.byLane[0].posts === 3,
    'instagram + facebook rows fold into ONE meta lane bucket');

  // ---- by-hour honours the passed timezone ----------------------------------
  const busy = [...items, ...items, ...items];
  const tzUTC = performanceSummary(busy, { timezone: 'UTC' });
  ok(tzUTC.byHour.some((b) => b.key === 14), 'byHour buckets on the publish hour in the given tz (UTC 14:00)');
  const tzTokyo = performanceSummary(busy, { timezone: 'Asia/Tokyo' });
  ok(tzTokyo.byHour.some((b) => b.key === 23), 'byHour re-buckets under a different tz (UTC 14:00 -> JST 23:00)');
  const tzBad = performanceSummary(
    [{ platform: 'x', postType: 'text', postedAt: 'not-a-date', metrics: { likes: 5 } },
     { platform: 'x', postType: 'text', postedAt: '2026-06-16T09:00:00Z', metrics: { likes: 5 } },
     { platform: 'x', postType: 'text', postedAt: '2026-06-16T09:10:00Z', metrics: { likes: 5 } },
     { platform: 'x', postType: 'text', postedAt: '2026-06-16T09:20:00Z', metrics: { likes: 5 } }],
    { timezone: 'UTC' });
  ok(tzBad.measured === 4 && tzBad.byHour.reduce((n, b) => n + b.posts, 0) === 3, 'an unparseable postedAt drops out of by-hour but not measured');

  // ---- r1-repairs 17: what "Best hour" may claim -----------------------------
  const at = (h, likes, x = {}) => ({ platform: 'x', postType: 'text', postedAt: `2026-06-16T${h}:00:00Z`, metrics: { likes }, ...x });
  const quiet = performanceSummary([at('08', 0), at('08', 0), at('08', 0), at('08', 40), at('12', 15), at('12', 15), at('12', 15)]);
  ok(quiet.byHour[0].key === 12, 'an hour in which most posts get nothing does not win through its one good post');
  ok(quiet.byHour[1].avg === 10 && quiet.byHour[1].posts === 4 && quiet.measured === 7, 'a counted zero is a result, for the hour, the network and the format');
  const lone = performanceSummary([at('07', 500), at('12', 5), at('12', 5), at('12', 5)]);
  ok(lone.byHour.length === 1 && lone.byHour[0].key === 12, 'one single post is no best hour');
  ok(performanceSummary([at('07', 5), at('08', 5), at('09', 5)]).byHour.length === 0, 'no hour with three posts: no best hour at all');
  const big = (h, likes) => at(h, likes, { platform: 'instagram' });
  const mixed = performanceSummary([big('09', 90), big('09', 90), big('09', 90), at('09', 2), at('20', 12), at('20', 12), at('20', 14)]);
  ok(mixed.byHour[0].key === 20, `a network with bigger numbers does not make its hour the best (${mixed.byHour.map((b) => b.key)})`);
  const none = performanceSummary([at('08', 0), at('08', 0), at('08', 0)]);
  ok(none.hasEnough === false && none.byHour.length === 0, 'no reaction anywhere: nothing "is working"');

  // ---- getInsights() exposes the summary in its envelope --------------------
  const now = '2026-06-16T14:00:00.000Z';
  fs.writeFileSync(path.join(WS, 'state.json'), JSON.stringify({
    insights: {
      lastFetch: now,
      data: {
        'acme/p1/x': { campaign: 'acme', postId: 'p1', platform: 'x', metrics: { likes: 8, shares: 2 }, fetchedAt: now, history: [] },
        'acme/p2/x': { campaign: 'acme', postId: 'p2', platform: 'x', metrics: { likes: 6, shares: 4 }, fetchedAt: now, history: [] },
        'acme/p3/reddit': { campaign: 'acme', postId: 'p3', platform: 'reddit', metrics: { score: 90, num_comments: 10 }, fetchedAt: now, history: [] },
      },
    },
  }, null, 2));
  const env = getInsights();
  ok(env.ok && env.summary && typeof env.summary === 'object', 'getInsights() carries an additive summary object');
  ok(env.summary.measured === 3 && env.summary.hasEnough === true, 'the envelope summary reflects the stored data (3 measured)');
  ok(env.summary.byLane[0].key === 'reddit', 'the envelope summary ranks lanes by average engagement');
  ok(Array.isArray(env.items) && env.items.length === 3, 'items envelope stays backward compatible');

  // The clock is the one the free slots use: the client registry's, or the campaign's own.
  const { initMultiClient, readRegistry, clientRoot } = await import('../lib/multi-client.mjs');
  initMultiClient();
  const { projectZone } = await import('../lib/slot-store.mjs');
  const root = clientRoot('default');
  const reg = readRegistry();
  reg.clients[0].timezone = 'Asia/Tokyo';
  const regFile = [path.join(WS, 'clients.json'), path.join(WS, 'data', 'clients.json')].find((f) => fs.existsSync(f));
  fs.writeFileSync(regFile, JSON.stringify(reg));
  const post = (id) => ({ id, type: 'text', platforms: ['x'], status: 'posted', postedAt: '2026-06-16T14:00:00Z', xPostId: id, caption: id });
  fs.mkdirSync(path.join(root, 'data', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'jp', path: 'data/plans/jp.json', active: true }, { id: 'ch', path: 'data/plans/ch.json', active: true }] }));
  fs.writeFileSync(path.join(root, 'data', 'plans', 'jp.json'), JSON.stringify({ campaign: 'jp', timezone: 'UTC', posts: ['a', 'b', 'c'].map(post) }));
  fs.writeFileSync(path.join(root, 'data', 'plans', 'ch.json'), JSON.stringify({ campaign: 'ch', timezone: 'Europe/Zurich', posts: ['d', 'e', 'f'].map(post) }));
  const { loadState, saveState } = await import('../lib/state.mjs');
  loadState().insights = { data: Object.fromEntries([['jp', 'a'], ['jp', 'b'], ['jp', 'c'], ['ch', 'd'], ['ch', 'e'], ['ch', 'f']].map(([c, id]) => [`${c}/${id}/x`, { campaign: c, postId: id, platform: 'x', metrics: { likes: 5 }, history: [] }])) };
  saveState();
  ok(projectZone() === 'Asia/Tokyo', 'control: the slots read the registry zone');
  const hours = getInsights().summary.byHour.map((b) => b.key).sort((a, b) => a - b).join();
  ok(hours === '16,23', `14:00 UTC is 23:00 in the project and 16:00 in the campaign with its own zone (got ${hours})`);

  console.log(`[performance-summary] OK - pure ranking (avg not volume, tz-aware, honest gate) + getInsights envelope (${pass} assertions).`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
