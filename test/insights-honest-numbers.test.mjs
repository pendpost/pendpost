#!/usr/bin/env node
// test/insights-honest-numbers.test.mjs - the stored numbers say what the network said.
//
// The real engines run as subprocesses against a stubbed fetch (no network, no login), and the
// real sweep runs over fake engines. Proves:
//   1. Instagram's total_interactions is the sum of likes, comments, shares and saves, so it is
//      not counted a second time in "What is working" and in breakouts.
//   2. The keys of a Facebook photo post have a name in both languages, and its reactions count.
//   3. "Not known" is never stored as 0, and never wipes a number that was read before.
//   4. A login that fails at Google, Reddit or Pinterest is a failure of that network.
//   5. YouTube: 50 ids per call, and a deleted video is a fact about that video only.
//   6. Pinterest: the four numbers are taken out of the answer.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-honest-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;
for (const k of Object.keys(process.env)) if (/^(PENDPOST_\w+_ENGINE|(META|LINKEDIN|YT|GBP|PINTEREST|REDDIT|NOSTR)_)/.test(k)) delete process.env[k];

let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };

const PLAN = path.join(WS, 'data', 'plans', 'local.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'local', path: 'data/plans/local.json', active: true }] }));
const RECENT = new Date(Date.now() - 24 * 3600e3).toISOString();
const setPosts = (posts) => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'local', posts: posts.map((p) => ({ type: 'text', status: 'posted', postedAt: RECENT, scheduledAt: RECENT, caption: p.id, ...p })) }));
const setEnv = (o) => fs.writeFileSync(path.join(WS, '.env'), Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join(''));

// Run a real engine with `routes` = [[url part, body or function of the url, status]]; the stub
// writes every url it saw. An url without a route fails like a dead network.
const STUB = path.join(WS, 'stub.mjs'); const SEEN = path.join(WS, 'seen.log');
function engine(script, routes, { args = [], before = '' } = {}) {
  fs.rmSync(SEEN, { force: true });
  fs.writeFileSync(STUB, `import fs from 'node:fs';
${before}
const routes = [${routes.map(([part, body, status = 200]) => `[${JSON.stringify(part)}, ${typeof body === 'function' ? body.toString() : JSON.stringify(body)}, ${status}]`).join(',')}];
globalThis.fetch = async (u) => { const url = String(u); fs.appendFileSync(${JSON.stringify(SEEN)}, url + '\\n');
  const r = routes.find(([p]) => url.includes(p)); if (!r) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
  return new Response(JSON.stringify(typeof r[1] === 'function' ? r[1](url) : r[1]), { status: r[2], headers: { 'content-type': 'application/json' } }); };
`);
  const out = spawnSync(process.execPath, ['--import', STUB, path.join(REPO, 'scripts', script), 'insights', '--plan', PLAN, '--json', '--actor', 'pendpost', ...args], { cwd: REPO, env: { ...process.env }, encoding: 'utf8' });
  try { return JSON.parse(out.stdout.trim().split('\n').pop()); } catch { throw new Error(`${script}: ${out.stderr.slice(-600)}`); }
}
const seen = () => (fs.existsSync(SEEN) ? fs.readFileSync(SEEN, 'utf8').trim().split('\n') : []);
const row = (env, id) => (env.results || []).find((r) => r.postId === id);
const unknown = (r) => Boolean(r) && r.ok === true && !Object.values(r.metrics || {}).some((v) => typeof v === 'number');

const I = await import('../lib/insights.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const { makeT } = await import('../lib/i18n.mjs');
const LATER = Date.now() + 3600e3 * 24 * 20;

try {
  // ---- 1. Instagram counts once
  const ig = (id, m) => ({ campaign: 'c', postId: id, platform: 'instagram', postType: 'reel', postedAt: RECENT, metrics: m });
  const parts = { views: 900, likes: 10, comments: 2, shares: 1, saved: 2 };
  let s = I.performanceSummary([ig('a', { ...parts, total_interactions: 15 }), ig('b', { ...parts, total_interactions: 15 }), ig('c', { ...parts, total_interactions: 15 })]);
  ok(s.byLane[0].avg === 15, `total_interactions is not added to its own parts (${s.byLane[0].avg}, wanted 15)`);
  s = I.performanceSummary([ig('a', parts), ig('b', { total_interactions: 15 }), ig('c', { ...parts, total_interactions: 0 })]);
  ok(s.byLane[0].avg === 15, 'parts alone, the total alone, and a total that lags behind its parts all count 15');
  const base = [1, 2, 3].map((i) => ig(`n${i}`, { likes: 10 }));
  ok(I.outliers([...base, ig('x', { likes: 16, total_interactions: 16 })]).breakout.length === 0, 'a post 1.6 times the usual is no breakout');

  // ---- 2. Facebook photo posts
  const fb = { post_media_view: 100, post_total_media_view_unique: 80, post_reactions_by_type_total: 9, post_clicks: 4 };
  s = I.performanceSummary(['a', 'b', 'c'].map((id) => ({ ...ig(id, fb), platform: 'facebook' })));
  ok(s.measured === 3 && s.byLane[0].avg === 13, 'reactions and clicks of a photo post count, views do not');
  const labels = I.getInsights().metricLabels;
  for (const k of Object.keys(fb)) {
    ok(labels[k] && labels[k] !== k, `${k} has a name for agents (${labels[k]})`);
    for (const loc of ['en', 'de-CH']) {
      ok(makeT(loc)(`metric.${k}`) !== `metric.${k}`, `${k} has a name in the digest (${loc})`);
      ok(JSON.parse(fs.readFileSync(path.join(REPO, 'app', 'src', 'locales', `${loc}.json`), 'utf8')).messages?.[`metric.${k}`] || fs.readFileSync(path.join(REPO, 'app', 'src', 'locales', `${loc}.json`), 'utf8').includes(`"metric.${k}"`), `${k} has a name in the Studio (${loc})`);
    }
  }

  // ---- 3. not known is not 0
  setPosts([{ id: 'l1', platforms: ['linkedin'], liPostId: 'urn:li:share:1' }]);
  setEnv({ LINKEDIN_ACCESS_TOKEN: 'x', LINKEDIN_TOKEN_EXPIRES_AT: LATER, LINKEDIN_ORG_URN: 'urn:li:organization:1', LINKEDIN_ORG_ID: '1' });
  let e = engine('linkedin-social.mjs', [['organizationalEntityShareStatistics', { elements: [] }]]);
  ok(unknown(row(e, 'l1')), 'LinkedIn without data for a post: no numbers');
  e = engine('linkedin-social.mjs', [['organizationalEntityShareStatistics', { elements: [{ totalShareStatistics: { likeCount: 0, impressionCount: 3 } }] }]]);
  ok(row(e, 'l1').metrics.likes === 0 && row(e, 'l1').metrics.impressions === 3, 'a real 0 from LinkedIn stays 0');

  setPosts([{ id: 'g1', platforms: ['gbp'], gbpPostId: 'accounts/1/locations/2/localPosts/1' }, { id: 'g2', platforms: ['gbp'], gbpPostId: 'accounts/1/locations/2/localPosts/2' }]);
  const GBP = { GBP_ACCESS_TOKEN: 'x', GBP_TOKEN_EXPIRES_AT: LATER, GBP_ACCOUNT_ID: '1', GBP_LOCATION_ID: '2' };
  setEnv(GBP);
  e = engine('gbp-social.mjs', [['reportInsights', { localPostMetrics: [{ localPostName: 'accounts/1/locations/2/localPosts/1', metricValues: [{ metric: 'LOCAL_POST_VIEWS_SEARCH', totalValue: { value: '7' } }, { metric: 'LOCAL_POST_ACTIONS_CALL_TO_ACTION', totalValue: {} }] }] }]]);
  ok(row(e, 'g1').metrics.views === 7 && row(e, 'g1').metrics.ctaClicks === 0, 'Google: a post in the answer has its numbers, an empty value is 0');
  ok(unknown(row(e, 'g2')), 'Google: a post that is not in the answer has none');

  setPosts([{ id: 'n1', platforms: ['nostr'], nostrEventId: 'a'.repeat(64) }]);
  setEnv({ NOSTR_RELAYS: 'wss://a,wss://b' });
  ok(unknown(row(engine('nostr-social.mjs', [], { before: 'delete globalThis.WebSocket;' }), 'n1')), 'Nostr without WebSocket: no numbers');
  const socket = (dead) => `globalThis.WebSocket = class { constructor(u) { this.u = u; this.l = {}; setTimeout(() => this.on(${dead}.includes(u) ? 'error' : 'open'), 0); } on(t, e) { this.l[t]?.(e || {}); } addEventListener(t, f) { this.l[t] = f; } send(m) { const f = JSON.parse(m); if (f[0] === 'REQ') setTimeout(() => this.on('message', { data: JSON.stringify(['EOSE', f[1]]) }), 0); } close() {} };`;
  ok(unknown(row(engine('nostr-social.mjs', [], { before: socket('["wss://a","wss://b"]') }), 'n1')), 'Nostr with no relay answering: no numbers');
  ok(row(engine('nostr-social.mjs', [], { before: socket('["wss://a"]') }), 'n1').metrics.reactions === 0, 'Nostr with one relay answering "nothing": a real 0');
  setEnv({});
  ok(unknown(row(engine('nostr-social.mjs', []), 'n1')), 'Nostr without relays: no numbers');

  // ---- 4. a login that fails
  const token = (env, lane) => env.results.length === 1 && env.results[0].ok === false && env.results[0].platform === lane && I.failureClass(env.results[0]) === 'token';
  setPosts([{ id: 'g1', platforms: ['gbp'], gbpPostId: 'accounts/1/locations/2/localPosts/1' }]);
  setEnv({ ...GBP, GBP_TOKEN_EXPIRES_AT: 1 });
  ok(token(engine('gbp-social.mjs', []), 'gbp'), 'Google: an expired login is a failure of the network');
  setEnv(GBP);
  ok(engine('gbp-social.mjs', [['reportInsights', { error: { message: 'no' } }, 403]]).results[0]?.error === 'needs_scope', 'Google: not yet allowed is needs_scope');
  ok(I.failureClass(engine('gbp-social.mjs', [['reportInsights', { error: { message: 'boom' } }, 500]]).results[0] || { ok: true, errorMessage: 'token' }) === 'error', 'Google: an error of its own is a failure too');
  setPosts([{ id: 'p1', platforms: ['pinterest'], pinId: '9' }]);
  setEnv({ PINTEREST_ACCESS_TOKEN: 'x', PINTEREST_TOKEN_EXPIRES_AT: 1 });
  ok(token(engine('pinterest-social.mjs', []), 'pinterest'), 'Pinterest: an expired login is a failure of the network');
  setPosts([{ id: 'r1', platforms: ['reddit'], redditPostId: 't3_1' }]);
  const RED = { REDDIT_CLIENT_ID: 'a', REDDIT_CLIENT_SECRET: 'SECRET-PLANTED', REDDIT_USERNAME: 'c', REDDIT_PASSWORD: 'PASS-PLANTED' };
  setEnv(RED);
  e = engine('reddit-social.mjs', [['access_token', { error: 'invalid_grant' }]]);
  ok(token(e, 'reddit') && !/PLANTED/.test(JSON.stringify(e)), 'Reddit: a refused login is a failure of the network, without the password');
  ok(/ENOTFOUND/.test(engine('reddit-social.mjs', []).results[0]?.errorMessage || ''), 'Reddit: without a network the row says so, so it is not taken for a login problem');
  ok(I.failureClass(engine('reddit-social.mjs', [['access_token', { message: 'Too Many Requests' }, 429]]).results[0] || { errorMessage: 'token' }) === 'error', 'Reddit: "too many requests" is not a login problem');
  setEnv({});
  ok(I.failureClass(engine('reddit-social.mjs', []).results[0] || {}) === 'not_configured', 'Reddit: never connected stays quiet');

  // ---- 5. YouTube
  setPosts(Array.from({ length: 120 }, (_, i) => ({ id: `y${i}`, platforms: ['youtube'], ytVideoId: `vid${i}` })));
  setEnv({ YT_REFRESH_TOKEN: 'x', YT_CLIENT_ID: 'x', YT_CLIENT_SECRET: 'x' });
  const YT = [['oauth2', { access_token: 't' }], ['youtubeanalytics', { error: { message: 'off' } }, 403],
    ['/videos', (url) => { const ids = new URL(url).searchParams.get('id').split(','); return ids.length > 50 ? { error: 'too many' } : { items: ids.filter((v) => v !== 'vid7').map((id) => ({ id, statistics: { viewCount: '5', likeCount: '1' }, status: { privacyStatus: 'public' } })) }; }]];
  e = engine('yt-social.mjs', YT);
  const lists = seen().filter((u) => u.includes('/videos?'));
  ok(lists.length === 3 && lists.every((u) => new URL(u).searchParams.get('id').split(',').length <= 50), `120 videos are asked for in 3 calls (${lists.length})`);
  ok(e.results.filter((r) => r.ok).length === 119 && row(e, 'y119').metrics.views === 5, 'every video that is there has its numbers');
  ok(row(e, 'y7').ok === false && row(e, 'y7').error === 'post_gone', 'the deleted one is post_gone');
  ok(row(e, 'y1').metrics.comments == null, 'comments switched off: not known, not 0');
  e = engine('yt-social.mjs', YT, { args: ['--skip-gone', 'y7/youtube'] });
  ok(!row(e, 'y7') && !seen().some((u) => /vid7(,|%2C|&|$)/.test(u)), 'a video known to be gone is not asked for again');

  // ---- 6. Pinterest
  setPosts([{ id: 'p1', platforms: ['pinterest'], pinId: '9' }]);
  setEnv({ PINTEREST_ACCESS_TOKEN: 'x', PINTEREST_TOKEN_EXPIRES_AT: LATER });
  const summary = { IMPRESSION: 40, PIN_CLICK: 3, SAVE: 2, OUTBOUND_CLICK: 1 };
  e = engine('pinterest-social.mjs', [['/analytics', { all: { summary_metrics: summary, lifetime_metrics: {}, daily_metrics: [{ date: '2026-12-01', data_status: 'READY', metrics: summary }] } }]]);
  assert.deepStrictEqual(row(e, 'p1').metrics, summary); ok(true, 'the numbers of the period, nothing else');
  ok(unknown(row(engine('pinterest-social.mjs', [['/analytics', { all: { daily_metrics: [], lifetime_metrics: {} } }]]), 'p1')), 'an answer without numbers has none');

  // ---- the sweep: what is stored
  const FAKE = path.join(WS, 'fake.mjs'); const SAY = path.join(WS, 'say.json');
  fs.writeFileSync(FAKE, `import fs from 'node:fs'; console.log(process.argv[2] === 'insights' ? fs.readFileSync(${JSON.stringify(SAY)}, 'utf8') : '{"ok":true,"results":[]}');`);
  process.env.PENDPOST_LINKEDIN_ENGINE = FAKE;
  setPosts([{ id: 'l1', platforms: ['linkedin'], liPostId: 'urn:li:share:1' }, { id: 'l2', platforms: ['linkedin'], liPostId: 'urn:li:share:2' }, { id: 'l3', platforms: ['linkedin'], liPostId: 'urn:li:share:3' }]);
  const li = (id, metrics, more = {}) => ({ postId: id, platform: 'linkedin', action: 'insights', ok: true, metrics, ...more });
  const sweep = async (...results) => { fs.writeFileSync(SAY, JSON.stringify({ ok: true, results })); await I.fetchInsights({}); return (id) => loadState().insights.data[`local/${id}/linkedin`]; };
  let at = await sweep(li('l1', { likes: 4 }), li('l2', {}, { noData: true }), li('l3', { likes: 0 }));
  const first = at('l1').fetchedAt;
  ok(at('l2').noData === true && at('l2').history.length === 0 && at('l2').fetchedAt, 'never measured: stored as "no data", with the date of the look');
  ok(at('l3').metrics.likes === 0 && !at('l3').noData, 'a real 0 is stored as 0');
  await new Promise((r) => { setTimeout(r, 5); });
  at = await sweep(li('l1', {}, { noData: true }), li('l2', { likes: 1 }), li('l3', { likes: null }));
  ok(at('l1').metrics.likes === 4 && at('l1').fetchedAt === first && at('l1').history.length === 1, 'measured before: the last number stays, with its own date');
  ok(at('l2').metrics.likes === 1 && !('noData' in at('l2')), 'the first real number takes the mark away');
  ok(at('l3').noData === true && at('l3').history.length === 1, 'an answer of nothing but blanks is no number either, and an old 0 does not outlive it');
  ok(I.getInsights().items.find((i) => i.postId === 'l2').metrics.likes === 1, 'read back');

  // a network whose login fails becomes stale
  const st = loadState(); st.insights = { data: {} }; saveState();
  fs.writeFileSync(SAY, JSON.stringify({ ok: true, results: [{ postId: null, platform: 'gbp', action: 'insights', ok: false, errorCode: 'engine_failure', errorMessage: 'GBP access token expired' }] }));
  process.env.PENDPOST_GBP_ENGINE = FAKE;
  setPosts([{ id: 'g1', platforms: ['gbp'], gbpPostId: 'x' }]);
  await I.fetchInsights({});
  ok(loadState().insights.unavailable?.gbp?.reason === 'token' && I.staleLanes(loadState().insights, Date.now() + 3 * 24 * 3600e3).some((x) => x.lane === 'gbp'), 'after more than two days it is named as stale');

  assert.ok(failures === 0, `${failures} assertion(s) failed`);
  console.log(`[insights-honest-numbers] OK (${pass} assertions).`);
} catch (err) {
  console.error(`[insights-honest-numbers] FAIL - ${err.stack || err.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
