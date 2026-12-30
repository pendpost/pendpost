#!/usr/bin/env node
// test/numbers-store.test.mjs - what the daily reading keeps for good (lib/numbers-store.mjs):
// the numbers at day 3 and 7, and what came in per network between two readings.
// No network: made-up readings, and once the real sweep over a fake engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-numbers-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const same = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (${JSON.stringify(a)}, wanted ${JSON.stringify(b)})`}`);

const S = await import('../lib/numbers-store.mjs');
const FILE = path.join(WS, 'numbers.json');
const T0 = Date.parse('2026-11-01T06:00:00Z') / 1000; const H = 3600; const D = 24 * H;
const iso = (s) => new Date(s * 1000).toISOString();
const reset = () => { for (const f of fs.readdirSync(WS)) if (f.startsWith('numbers.json')) fs.rmSync(path.join(WS, f), { recursive: true }); };
let out = {};
const read = (at, rows, more = {}) => S.recordReading({ rows: Object.entries(rows).map(([k, metrics]) => { const [platform, postId] = k.split(':'); return { campaign: 'c', postId, platform, metrics }; }), now: iso(at), postedAt: (c, id) => (out[id] === undefined ? null : iso(out[id])), ...more });
const G = (p) => S.readNumbers().gains[p] || [];
const E = (k) => S.readNumbers().posts[k];
const v = (n, l = 0) => ({ views: n, likes: l });

try {
  // ---- 1. the gain between two readings
  out = { a: T0 - 20 * D, b: T0 - 9 * D, n: T0 + 5 * H };
  read(T0, { 'facebook:a': v(100, 5), 'facebook:b': v(50) });
  same(G('facebook'), [], 'the first reading ever is only the start, nothing "came in" on that day');
  read(T0 + D, { 'facebook:a': v(130, 7), 'facebook:b': v(50), 'facebook:n': v(20, 1) });
  same(G('facebook'), [[T0, T0 + D, 50, 3, 3]], 'old posts count with what they gained, a new one with all it has');
  read(T0 + 2 * D, { 'facebook:a': v(130, 7), 'facebook:b': v(50), 'facebook:n': v(20, 1) });
  same([E('c/a/facebook').g, E('c/b/facebook').g, E('c/n/facebook').g], [[[T0 + D, 30, 2]], undefined, [[T0 + D, 20, 1]]], 'each post notes what it brought, and nothing on a day without');
  same(G('facebook')[1], [T0 + D, T0 + 2 * D, 0, 0, 3], 'a day without a gain is a real 0');
  read(T0 + 5 * D, { 'facebook:a': v(160, 7), 'facebook:b': v(50), 'facebook:n': v(20, 1) });
  same(G('facebook')[2], [T0 + 2 * D, T0 + 5 * D, 30, 0, 3], 'after three missed days the gain says from when to when, no day gets it');
  read(T0 + 6 * D, { 'facebook:a': v(150, 6), 'facebook:b': v(50) });
  read(T0 + 7 * D, { 'facebook:a': v(161, 7), 'facebook:b': v(50) });
  same(G('facebook').slice(-2).map((g) => g.slice(2, 4)), [[0, 0], [1, 0]], 'a number that falls is no loss, and climbing back is not counted twice');
  same(read(T0 + 7 * D - H, { 'facebook:a': v(500) }) && G('facebook').length, 5, 'a clock that went back adds nothing');
  read(T0 + 8 * D, { 'facebook:a': v(170, 7), 'facebook:b': v(60), 'facebook:n': v(90, 4) });
  same(G('facebook').slice(-2), [[T0 + 7 * D, T0 + 8 * D, 19, 0, 2], [T0 + 5 * D, T0 + 8 * D, 70, 3, 1]], 'a post that failed for two days has a line of its own, over its own time');

  // ---- 2. what must not turn into a gain
  reset(); out = { a: T0 - 9 * D, old: T0 - 60 * D };
  read(T0, { 'facebook:a': { views: 10, likes: 1 }, 'gbp:a': { views: 9 }, 'pinterest:a': { IMPRESSION: 9 }, 'nostr:a': { reactions: 2 } });
  read(T0 + D, { 'facebook:a': { post_media_view: 400, likes: 3 }, 'facebook:old': v(9000), 'gbp:a': { views: 20 }, 'pinterest:a': { IMPRESSION: 30 }, 'nostr:a': { reactions: 9 } });
  same(G('facebook'), [[T0, T0 + D, null, 2, 1]], 'another name for the views, or an old post seen for the first time, is no gain');
  ok(!G('gbp').length && !G('pinterest').length && !G('nostr').length, 'Google, Pinterest and Nostr have no gain');
  read(T0 + 2 * D, { 'instagram:a': { views: 5, likes: 2, comments: 1, total_interactions: 3 } });
  read(T0 + 3 * D, { 'instagram:a': { views: 9, likes: 4, comments: 1, total_interactions: 5 } });
  same(G('instagram'), [[T0 + 2 * D, T0 + 3 * D, 4, 2, 1]], 'Instagram: the total alone, not on top of its parts');
  read(T0 + 3 * D + H, { 'instagram:a': { views: 99, total_interactions: 9 } }, { whole: false });
  same(G('instagram').length, 1, 'reading one campaign writes no gain');
  read(T0 + 4 * D, { 'instagram:a': { views: 100, total_interactions: 9 } }, { missed: { instagram: 2 } });
  same(G('instagram')[1], [T0 + 3 * D, T0 + 4 * D, 91, 4, 1, 2], 'the next full reading holds all of it, and names the posts that failed');
  read(T0 + 5 * D, {}, { quiet: ['instagram', 'x'] });
  same([G('instagram')[2], G('x')], [[T0 + 4 * D, T0 + 5 * D, null, null, 0], []], 'asked and nothing to read is a reading, not a gap');
  for (let i = 1; i <= 12; i += 1) read(T0 + 5 * D + i * 1800, { 'instagram:a': { views: 100 + i, total_interactions: 9 } });
  same(G('instagram').slice(3), [[T0 + 5 * D, T0 + 5 * D + 6 * H, 11, 0, 1], [T0 + 4 * D, T0 + 5 * D + 1800, 1, 0, 1]], 'refreshing by hand every half hour stays one line');

  // ---- 3. day 3 and day 7
  reset(); out = { a: T0, late: T0 - 10 * D };
  for (let d = 1; d <= 9; d += 1) if (d !== 7) read(T0 + d * D + 2 * H, { 'youtube:a': { views: d * 10, privacyStatus: 'public' }, 'youtube:late': { views: 1 } });
  same(E('c/a/youtube').d3, { at: T0 + 3 * D + 2 * H, metrics: { views: 30 } }, 'the first reading between day 3 and 4 is kept with its own time');
  ok(!E('c/a/youtube').d7, 'no reading between day 7 and 8: no number, the one of day 8 is not taken for it');
  ok(!E('c/late/youtube').d3 && !E('c/late/youtube').d7, 'an older post gets none afterwards');
  out.a = T0 + 9 * D + 3 * H;
  read(T0 + 10 * D + 2 * H, { 'youtube:a': { views: 4 } });
  ok(!E('c/a/youtube').d3 && G('youtube').at(-1)[2] === 4, 'another post under the same name starts anew');

  // ---- 3b. a file or a clock that is not right
  reset(); out = { a: T0 - 9 * D };
  for (let d = 0; d < 3; d += 1) read(T0 + d * D, { 'facebook:a': v(100 + d) });
  const hurt = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  hurt.live.gains.facebook.push('x', [1], [T0, 'soon', 5, 5, 1]); hurt.live.posts['c/bad/facebook'] = 7; hurt.live.posts['c/a/facebook'].d3 = { at: 'x' }; hurt.live.read.linkedin = 'now';
  fs.writeFileSync(FILE, JSON.stringify(hurt));
  same([G('facebook').length, E('c/bad/facebook'), E('c/a/facebook').d3, S.readNumbers().read.linkedin], [2, undefined, undefined, undefined], 'damaged entries are left out, the good ones stay');
  read(T0 + 3 * D, { 'facebook:a': v(110) });
  same(G('facebook').at(-1), [T0 + 2 * D, T0 + 3 * D, 8, 0, 1], 'and the next reading goes on from them');
  read(T0 + 400 * D, { 'facebook:a': v(500) });
  read(T0 + 4 * D, { 'facebook:a': v(120) }); read(T0 + 5 * D, { 'facebook:a': v(125) });
  same([G('facebook').at(-1), G('facebook').every((g) => g[1] <= T0 + 5 * D), S.readNumbers().read.facebook], [[T0 + 4 * D, T0 + 5 * D, 5, 0, 1], true, T0 + 5 * D], 'a clock that stood in the future for a while does not stop the counting');

  // ---- 4. right after the update: what the history still knows
  reset(); out = { a: T0 - 30 * D, n: T0 + 6 * H, cap: T0 - 90 * D };
  const h = (...l) => l.map(([d, metrics]) => ({ fetchedAt: iso(T0 + d * D), metrics }));
  const item = (postId, platform, d, history, more = {}) => ({ [`c/${postId}/${platform}`]: { campaign: 'c', postId, platform, metrics: history.at(-1).metrics, fetchedAt: iso(T0 + d * D), history, ...more } });
  let before = { ...item('a', 'facebook', 8, h([0, v(100)], [1, v(110)], [2, v(115)], [4, v(120)])), ...item('n', 'facebook', 8, h([1, v(7)], [2, v(9)], [3, v(10)], [8, v(11)])), ...item('a', 'linkedin', 8, h([0, { impressions: 0, likes: 0 }], [1, { impressions: 80, likes: 2 }], [2, { impressions: 90, likes: 2 }])) };
  const untouched = JSON.stringify(before);
  read(T0 + 9 * D, { 'facebook:a': v(121), 'facebook:n': v(15) }, { before });
  same(G('facebook').map((g) => [(g[0] - T0) / D, (g[1] - T0) / D, g[2]]), [[0, 1, 17], [1, 2, 7], [2, 3, 1], [3, 4, 5], [4, 8, 1], [8, 9, 5]], 'the gains of the last weeks come from the history, a gap stays one');
  same([E('c/n/facebook').d3, E('c/n/facebook').d7], [{ at: T0 + 4 * D, metrics: v(10), h: 1 }, { at: T0 + 8 * D, metrics: v(11), h: 1 }], 'so do day 3 and day 7, marked as taken from the history');
  same(G('linkedin').map((g) => g[2]), [null, 10, null].slice(0, G('linkedin').length), 'an old 0 of LinkedIn may mean "not known", so what follows is no gain');
  same(JSON.stringify(before), untouched, 'the old store is only read');
  reset(); out.cap = T0 - 90 * D;
  before = { ...item('a', 'facebook', 29, h([0, v(1)], [29, v(2)])), ...item('cap', 'facebook', 29, h(...Array.from({ length: 30 }, (_, i) => [i * 0.5 + 14.5, v(i)]))) };
  read(T0 + 30 * D, { 'facebook:a': v(2), 'facebook:cap': v(29) }, { before });
  ok(G('facebook').every((g) => g[0] >= T0 + 14.5 * D), 'where the history of a post is cut off, no sum over the network is made up');

  // ---- 5. the file
  reset(); out = { a: T0 - 9 * D };
  read(T0, { 'facebook:a': v(1) }); read(T0 + D, { 'facebook:a': v(5) }, { isMock: () => true }); read(T0 + 2 * D, { 'facebook:a': v(9) });
  same(G('facebook'), [[T0, T0 + 2 * D, 8, 0, 1]], 'mock numbers never mix with real ones');
  const good = fs.readFileSync(FILE, 'utf8');
  fs.writeFileSync(`${FILE}.tmp-1`, '{"v":1,"li'); ok(S.readNumbers().read.facebook === T0 + 2 * D, 'a write that was cut off leaves the last good file');
  fs.writeFileSync(FILE, '{ broken'); same(S.readNumbers().posts, {}, 'a broken file reads as empty');
  read(T0 + 3 * D, { 'facebook:a': v(9) });
  ok(fs.readdirSync(WS).some((f) => f.startsWith('numbers.json.corrupt-')) && S.readNumbers().read.facebook === T0 + 3 * D, 'it is put aside, not overwritten, and the keeping goes on');
  const newer = JSON.stringify({ ...JSON.parse(good), v: 2 }); fs.writeFileSync(FILE, newer);
  ok(read(T0 + 4 * D, { 'facebook:a': v(12) }) === false && fs.readFileSync(FILE, 'utf8') === newer, 'a file of a newer pendpost is left alone');
  reset(); fs.mkdirSync(FILE);
  ok(read(T0, { 'facebook:a': v(1) }) === false, 'a file that cannot be opened is not replaced'); fs.rmdirSync(FILE);

  // ---- 6. through the real sweep
  reset(); fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
  const RES = path.join(WS, 'res.json'); const eng = path.join(WS, 'fake.mjs');
  fs.writeFileSync(eng, `import fs from 'node:fs'; console.log(JSON.stringify(process.argv[2] === 'insights' ? JSON.parse(fs.readFileSync(${JSON.stringify(RES)}, 'utf8')) : { ok: true, results: [] }));`);
  process.env.PENDPOST_MASTODON_ENGINE = eng;
  fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: true }] }));
  const posted = iso(Math.floor(Date.now() / 1000) - 3 * D - H);
  fs.writeFileSync(path.join(WS, 'data', 'plans', 'c.json'), JSON.stringify({ campaign: 'c', posts: [{ id: 'm', type: 'text', status: 'posted', platforms: ['mastodon'], mastodonStatusId: '1', postedAt: posted, scheduledAt: posted, caption: 'm' }] }));
  const { fetchInsights, getInsights } = await import('../lib/insights.mjs');
  const engine = (r) => fs.writeFileSync(RES, JSON.stringify(r));
  const row = (more) => ({ ok: true, results: [{ postId: 'm', platform: 'mastodon', action: 'insights', ok: true, ...more }] });
  engine(row({ metrics: { favourites: 3, reblogs: 1, replies: 0 } })); await fetchInsights();
  const M = () => S.readNumbers({ mock: true });
  same(M().posts['c/m/mastodon'].d3.metrics, { favourites: 3, reblogs: 1, replies: 0 }, 'the sweep keeps day 3');
  const first = M().read.mastodon; const wait = () => new Promise((r) => { setTimeout(r, 1100); });
  await wait(); engine({ ok: false, error: 'HTTP 503', results: [] }); await fetchInsights();
  ok(M().read.mastodon === first, 'a network that failed was not read');
  await wait(); engine(row({ metrics: { favourites: 5, reblogs: 1, replies: 0 } })); await fetchInsights();
  same(M().gains.mastodon.map((g) => [g[0] === first, g[2], g[3]]), [[true, null, 2]], 'the next reading brings the gain since the last good one');
  fs.rmSync(FILE); fs.mkdirSync(FILE); await wait(); const res = await fetchInsights();
  ok(res.ok && getInsights().items.length === 1, 'when the file cannot be written, the reading itself still counts'); fs.rmdirSync(FILE);

  // ---- old gains of a post become one line per month
  reset(); out = { a: T0 - 200 * D };
  for (let d = 0; d <= 200; d += 1) read(T0 + d * D, { 'facebook:a': v(d, d) });
  const g = E('c/a/facebook').g;
  ok(g.length < 110 && g.reduce((n, x) => n + x[1], 0) === 200, `after 100 days one line per month, nothing lost (${g.length} lines)`);

  // ---- 7. the size after a year: ten networks, 2000 posts
  reset(); out = {}; const nets = ['instagram', 'facebook', 'linkedin', 'youtube', 'x', 'reddit', 'mastodon', 'ghost', 'gbp', 'pinterest'];
  for (let i = 0; i < 2000; i += 1) out[`post-${i}`] = T0 + Math.floor((i / 2000) * 365 * D);
  const t0 = Date.now();
  for (let d = 1; d <= 365; d += 1) {
    const rows = {}; const n = Math.floor((d / 365) * 2000);
    for (let i = 0; i < n; i += 1) { const p = nets[i % 10]; if (p !== 'x' || n - i < 80) rows[`${p}:post-${i}`] = { views: 1000 + (n - i < 400 ? d * 3 : i), reach: 900 + d, likes: 40 + (n - i < 400 ? d : 0), comments: 3, shares: 2, saved: 4 }; }
    read(T0 + d * D, rows);
  }
  const mb = fs.statSync(FILE).size / 1e6; const each = (Date.now() - t0) / 365;
  console.log(`  a year, ten networks, 2000 posts: ${mb.toFixed(2)} MB, ${each.toFixed(0)} ms per reading`);
  ok(mb < 4 && each < 400, 'the file stays under 4 MB');
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
console.log(`${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
