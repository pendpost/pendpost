#!/usr/bin/env node
// test/numbers.test.mjs - what lib/numbers.mjs says about a period. Two made-up projects, read once a
// day by the real keeper; every expected number is worked out by hand from the rules in the test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-numbersfor-'));
process.env.PENDPOST_ROOT = WS; process.env.PENDPOST_MODE = 'mock';
let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const same = (a, b, m) => { const x = JSON.stringify(a); const y = JSON.stringify(b); ok(x === y, `${m}${x === y ? '' : ` (${x}, wanted ${y})`}`); };

const { withClient } = await import('../lib/context.mjs');
const { recordReading } = await import('../lib/numbers-store.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const N = await import('../lib/numbers.mjs');

const H = 3600e3; const D = 24 * H; const ZONE = 'Europe/Zurich';
const NOW = Date.parse('2026-12-29T17:00:00Z'); // 18:00 in Zurich
const at = (day, time = '10:00') => Date.parse(`${day}T${time}:00Z`);
const iso = (ms) => new Date(ms).toISOString();
const ID = { instagram: 'igMediaId', facebook: 'fbPostId', linkedin: 'liPostId', x: 'xPostId', pinterest: 'pinId', gbp: 'gbpPostId', reddit: 'redditPostId', youtube: 'ytVideoId' };
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'clients.json'), JSON.stringify({ activeClientId: 'default', clients: [{ id: 'default', displayName: 'Bakery', status: 'active', timezone: ZONE }, { id: 'studio', displayName: 'Studio', status: 'active', timezone: ZONE }] }));
const root = (id) => path.join(WS, 'data', 'clients', id);
const inside = (id, fn) => withClient(root(id), fn);

// A project from its posts. rate(post) = views per day; reactions are a tenth. `skip` = days without
// a reading, `until` = the last reading.
function project(id, posts, { config = {}, start = '2026-09-01', skip = [], until = '2026-12-29', skipLane = {}, unavailable = {} } = {}) {
  fs.rmSync(root(id), { recursive: true, force: true });
  fs.mkdirSync(path.join(root(id), 'data', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(root(id), 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(root(id), 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: true }] }));
  fs.writeFileSync(path.join(root(id), 'data', 'plans', 'c.json'), JSON.stringify({ campaign: 'c', name: 'Autumn', posts: posts.map(({ on, t, rate, key, ...p }) => ({ status: 'posted', type: 'image', platforms: [on], [ID[on]]: `n-${p.id}`, postedAt: iso(t), scheduledAt: iso(t), caption: `Post ${p.id}`, ...p })) }));
  inside(id, () => {
    const st = loadState(); st.insights = { data: {}, unavailable };
    const postedAt = (c, pid) => iso(posts.find((p) => p.id === pid).t);
    for (let day = start; day <= until; day = N.addDays(day, 1)) {
      if (skip.includes(day)) continue;
      const now = at(day, '05:10'); const rows = [];
      for (const p of posts) {
        if (p.t > now || (skipLane[p.on] || []).includes(day)) continue;
        const v = Math.floor((p.rate * (now - p.t)) / D);
        const metrics = p.on === 'reddit' ? { score: v } : { [p.key || 'views']: v, ...(p.on === 'gbp' ? {} : { likes: Math.floor(v / 10) }) };
        rows.push({ campaign: 'c', postId: p.id, platform: p.on, metrics });
        const k = `c/${p.id}/${p.on}`; const old = st.insights.data[k];
        st.insights.data[k] = { campaign: 'c', postId: p.id, platform: p.on, metrics, fetchedAt: iso(now), history: [...(old?.history || []), { fetchedAt: iso(now), metrics }].slice(-30) };
      }
      recordReading({ rows, now: iso(now), postedAt, isMock: () => true });
      st.insights.lastFetch = iso(now);
    }
    saveState(st);
  });
}
const ask = (o = {}, id = 'default') => inside(id, () => N.numbersFor({ now: NOW, ...o }));
const net = (r, p) => r.networks.find((n) => n.platform === p);
const post = (r, id) => r.posts.find((p) => p.id === id);
const cut = (o, ...k) => k.map((x) => o[x] ?? null);
let n = 0; const P = (on, day, rate, more = {}) => ({ id: more.id || `p${n += 1}`, on, t: at(day), rate, ...more });

try {
  // ---- periods
  same(N.periodOf('30', '2026-12-29'), { from: '2026-11-30', to: '2026-12-29', before: { from: '2026-10-31', to: '2026-11-29' } }, 'the last 30 days, and the 30 before');
  same(N.periodOf('this_month', '2026-03-31').before, { from: '2026-02-01', to: '2026-02-28' }, 'this month against the month before, which is shorter');
  same(N.periodOf('last_month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31', before: { from: '2025-11-01', to: '2025-11-30' } }, 'last month over the new year');
  same(N.periodOf('this_year', '2028-02-29').before, { from: '2027-01-01', to: '2027-02-28' }, 'this year on a 29 February');
  for (const bad of [{ from: '2026-02-30', to: '2026-03-01' }, { from: '2026-03-02', to: '2026-03-01' }, { from: '2026-03-01' }, { period: '31' }, { from: 5, to: 6 }]) same(ask(bad).code, 'invalid_input', `refused: ${JSON.stringify(bad)}`);

  // ---- published
  project('default', [
    P('facebook', '2026-11-05', 10), P('facebook', '2026-11-10', 20), P('facebook', '2026-11-15', 30),
    P('facebook', '2026-12-01', 20), P('facebook', '2026-12-05', 40, { id: 'best' }), P('facebook', '2026-12-10', 60), P('facebook', '2026-12-26', 500, { id: 'young' }),
    P('linkedin', '2026-12-01', 5, { key: 'impressions' }), P('x', '2026-12-02', 5), P('gbp', '2026-12-03', 3), P('pinterest', '2026-11-20', 3, { id: 'pin' }),
    P('reddit', '2026-12-04', 2), P('instagram', '2026-12-04', 3, { id: 'reply', radarReplyTo: { source: 'instagram', url: 'https://example.com' } }),
    P('telegram', '2026-12-04', 3, { id: 'tg' }),
  ], { config: { insights: { meteredAuto: ['x'] } } });
  let r = ask();
  const f = net(r, 'facebook');
  // The reading at 05:10 UTC comes 6 days 19 hours after 10:00 UTC, so day 7 is held by the next one: 7 days and 19:10 hours.
  const d7 = (rate) => Math.floor(rate * (7 + 19 / 24 + 10 / 1440));
  same(cut(f.views, 'typical', 'before', 'counted', 'countedBefore', 'state', 'percent'), [d7(40), d7(20), 3, 3, 'up', 101], 'typical is the middle post after 7 days, against the period before');
  same([f.posts, f.views.missing, f.views.from], [4, { young: 1 }, '2027-01-02'], 'a young post is no part of it, and says when it will be');
  same(cut(post(r, 'young').views, 'after', 'why', 'from', 'times'), [null, 'young', '2027-01-02', null], 'nor does it have a "times typical"');
  ok(post(r, 'young').views.soFar > 1000, 'its number so far is there');
  same([net(r, 'linkedin').views.state, net(r, 'linkedin').views.percent], ['no_post_before', null], 'no post before: no percent');
  same([net(r, 'gbp').reactions.state, net(r, 'reddit').views.state], ['not_given', 'not_given'], 'a number the network does not give');
  ok(!net(r, 'instagram') && !net(r, 'telegram') && !post(r, 'reply'), 'answers in other threads and networks without numbers are not in it');
  ok(!r.networks.some((x) => x.platform === 'pinterest' && x.posts) && ask({ from: '2026-11-15', to: '2026-11-25' }).posts.find((p) => p.id === 'pin').last30Days, 'a pin older than 30 days says that its number is the last 30 days only');
  same(post(r, 'best').views.times, 1, 'times typical');
  // ---- 3 days, fewer than three posts
  project('studio', [P('facebook', '2026-12-10', 10), P('facebook', '2026-12-12', 20), P('facebook', '2026-11-10', 5)], { config: { insights: { countAfterDays: 3 } } });
  r = ask({}, 'studio');
  same([r.afterDays, net(r, 'facebook').views.typical, net(r, 'facebook').views.state, net(r, 'facebook').views.percent], [3, Math.round((Math.floor(10 * (3 + 1150 / 1440)) + Math.floor(20 * (3 + 1150 / 1440))) / 2), 'few', null], '3 days when set so; two posts are too few for a percent');
  same(ask({ all: true }).afterDays, 7, 'over projects with different settings, 7 days');
  r = ask({ all: true });
  same([r.projects.length, r.posts.length, net(r, 'facebook').posts], [2, ask().posts.length + 2, 6], 'all projects together');
  same([net(r, 'facebook').cameIn.views.state, net(r, 'facebook').cameIn.views.percent, net(r, 'facebook').cameIn.views.from], ['joined', null, '2026-11-10'], 'one project began later: together no percent, or it would look like growth');

  // ---- came in
  r = ask({ from: '2026-12-20', to: '2026-12-24' }); const c = net(r, 'facebook').cameIn.views;
  const day = 10 + 20 + 30 + 20 + 40 + 60;
  ok(Math.abs(c.now - 5 * day) <= 6 && c.state === 'up' === (c.percent > 0) && Math.abs(c.before - 5 * day) <= 6, `old posts count: 5 days bring 5 times the day (${c.now}, ${c.before})`);
  same(c.state, 'same', 'less than five percent is about the same');
  const o = net(r, 'facebook').over;
  same([o.step, o.list.length, o.list.every((b) => Math.abs(b.views - day) <= 6)], ['day', 5, true], 'a bar for each day');
  same(net(r, 'facebook').brought.reduce((s, x) => s + x.views, 0), c.now, 'the posts that brought it add up to it');
  ok(r.older.length && r.older.every((p) => p.day < '2026-12-20'), 'with the rows of the older ones');
  same([net(r, 'gbp').cameIn.views.state, 'over' in net(r, 'gbp')], ['last_30_days', false], 'Google has no gain');
  // The very first post goes out in the evening, the next reading comes in the morning: nothing is missing.
  project('studio', [P('youtube', '2026-12-10', 100, { t: at('2026-12-10', '18:00') })], { start: '2026-12-01' });
  r = ask({}, 'studio'); const yt = net(r, 'youtube');
  same([yt.cameIn.views.state, yt.cameIn.views.days ?? null, yt.over.list.find((b) => b.from === '2026-12-10').why, yt.over.list.some((b) => b.why === 'not_read')], ['nothing_before', null, 'with', false], 'the evening of the first post is no gap');
  r = ask(); same(net(r, 'facebook').over.list.at(-1), { from: '2026-12-29', to: '2026-12-29', why: 'not_over', before: { from: '2026-11-29', to: '2026-11-29', views: net(r, 'facebook').over.list.at(-1).before.views, reactions: net(r, 'facebook').over.list.at(-1).before.reactions } }, 'today is not over, which is no gap and no 0');
  same(cut(net(r, 'facebook').cameIn.views, 'state', 'percent', 'from'), ['joined', null, '2026-11-05'], 'a network whose first post came during the period before has no percent, and today makes no period incomplete');
  same([ask({ period: '90' }).networks[0].over.step, ask({ period: 'this_year' }).networks[0].over.step], ['week', 'month'], 'weeks and months for longer periods');

  // ---- gaps
  const few = [P('facebook', '2026-10-05', 24, { id: 'a' }), P('facebook', '2026-10-07', 24, { id: 'b' }), P('facebook', '2026-12-12', 24, { id: 'g' })];
  project('default', few, { skip: ['2026-12-20', '2026-12-21', '2026-12-22'] });
  r = ask(); const bar = (d) => net(r, 'facebook').over.list.find((b) => b.from === d);
  same([bar('2026-12-20').why, bar('2026-12-21').why, bar('2026-12-20').views], ['not_read', 'not_read', undefined], 'days without a reading say so');
  same([net(r, 'facebook').cameIn.views.state, net(r, 'facebook').cameIn.views.now > 1000], ['up', true], 'the gain over a gap inside the period still counts in full');
  same(post(r, 'g').views.why, 'not_read', 'no reading on day 7: no number, and the reason');
  r = ask({ from: '2026-12-21', to: '2026-12-25' });
  same([net(r, 'facebook').cameIn.views.state, net(r, 'facebook').cameIn.views.percent], ['part', null], 'a gap over the edge of the period: partly known, no percent');
  // a single missed day whose gain stands with the neighbour's
  project('default', few, { skip: ['2026-12-20'] });
  r = ask({ from: '2026-12-15', to: '2026-12-24' });
  same([net(r, 'facebook').over.list.filter((b) => b.why).map((b) => [b.from, b.why]), net(r, 'facebook').cameIn.views.state], [[['2026-12-19', 'not_read'], ['2026-12-20', 'not_read']], 'up'], 'one missed reading: two days cannot be told apart, the period still can');
  // stopped
  project('default', few, { skipLane: { facebook: ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29'] }, unavailable: { meta: { reason: 'token_expired', since: '2026-12-24T05:10:00Z', at: '2026-12-29T05:10:00Z' } } });
  r = ask(); const s = net(r, 'facebook');
  same([s.stale, s.cameIn.views.state, s.cameIn.views.percent, s.cameIn.views.until], [[{ project: 'default', since: '2026-12-24T05:10:00.000Z', reason: 'token_expired' }], 'part', null, '2026-12-22'], 'a network that stopped: since when, why, and how far the numbers go');
  // before the build
  project('default', few, { start: '2026-12-15' });
  r = ask(); same([net(r, 'facebook').views.state, cut(net(r, 'facebook').cameIn.views, 'state', 'why', 'percent')], ['no_post_before', ['part', 'before_build', null]], 'started in the middle of the period: partly known, because pendpost did not keep it before');
  same(ask({ from: '2026-10-01', to: '2026-10-20' }).networks[0].views, { typical: null, before: null, counted: 0, countedBefore: 0, missing: { before_build: 2 }, percent: null, state: 'before_build' }, 'older than the first reading: said, not guessed');
  // X switched off
  project('default', [P('x', '2026-12-02', 5)], { start: '2026-12-30' });
  r = ask(); same([net(r, 'x').off, net(r, 'x').views.state, net(r, 'x').cameIn.views.state, r.posts[0].views.why, r.posts[0].views.soFar, r.posts[0].views.soFarWhy], [true, 'off', 'off', 'off', null, 'off'], 'X without a reading is off, not 0');
  // another way of counting
  project('default', [P('facebook', '2026-12-01', 9, { id: 'o1', key: 'impressions' }), ...['02', '03', '04'].map((d) => P('facebook', `2026-12-${d}`, 90, { id: `n${d}` }))]);
  r = ask(); same([post(r, 'o1').views.why, net(r, 'facebook').views.counted, net(r, 'facebook').views.missing], ['changed', 3, { changed: 1 }], 'a number that counts something else is not compared');
  // nothing at all, and everything
  // a campaign that is not active, and a post deleted in pendpost
  project('default', few); const FILES = path.join(root('default'), 'data', 'plans'); const all = ask({ period: 'all' }).posts.length;
  fs.writeFileSync(path.join(FILES, 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: false }] }));
  r = ask({ period: 'all' }); same([r.posts.length, r.posts.every((p) => p.campaignOff && p.views.after !== null)], [all, true], 'a campaign that is not active keeps its numbers, marked');
  const plan = JSON.parse(fs.readFileSync(path.join(FILES, 'c.json'), 'utf8')); plan.posts = plan.posts.filter((p) => p.id !== 'g'); fs.writeFileSync(path.join(FILES, 'c.json'), JSON.stringify(plan));
  same(ask({ period: 'all' }).posts.map((p) => p.id).includes('g'), false, 'a post deleted in pendpost is out of the period, its numbers go with it');
  project('default', []); r = ask();
  same([r.total, r.first, r.networks, r.posts], [0, null, [], []], 'nothing published yet');
  project('default', few); r = ask({ period: 'all' });
  same([r.from, r.before, r.posts.length], ['2026-10-05', null, 3], 'everything, for the file');
  const course = inside('default', () => N.courseOf('c/g/facebook', { now: NOW }));
  ok(course.course.length > 10 && course.course.every((x, i, l) => !i || x.views >= l[i - 1].views), 'the course of one post');
  same(inside('default', () => N.courseOf('c/none/facebook')).code, 'unknown_post', 'an unknown post');
  // midnight and summer time belong to the project's clock
  project('default', [P('facebook', '2026-10-24', 5, { id: 'late', t: Date.parse('2026-10-24T22:30:00Z') })]);
  same(ask({ from: '2026-10-25', to: '2026-10-25' }).posts.map((p) => [p.id, p.day, p.hour]), [['late', '2026-10-25', 0]], 'half past midnight in Zurich is the next day');
  // a project that cannot be read
  fs.writeFileSync(path.join(root('studio'), 'data', 'plans', 'active-plans.json'), '{ broken');
  r = ask({ all: true }); same([r.ok, r.failed.map((x) => x.name), r.posts.length >= 0], [true, ['Studio'], true], 'a project that cannot be read is named, the others stand');

  // ---- what an attack on the numbers found (29.12.2026): each made a gap or an extra reading look like a fact
  const T = (p, id = 'default') => cut(net(ask(p, id), 'facebook').cameIn.views, 'state', 'percent');
  const bars = (p) => net(ask(p), 'facebook').over.list;
  const steady = () => [P('facebook', '2026-08-01', 240, { id: 's' })];
  // one more reading, or one in which only some posts answered
  const extra = (when, only, missed = {}) => inside('default', () => {
    const plan = JSON.parse(fs.readFileSync(path.join(root('default'), 'data', 'plans', 'c.json'), 'utf8')).posts;
    recordReading({ now: iso(when), postedAt: (c, pid) => plan.find((p) => p.id === pid).postedAt, isMock: () => true, missed, rows: plan.filter((p) => !only || only.includes(p.id)).map((p) => ({ campaign: 'c', postId: p.id, platform: 'facebook', metrics: { views: Math.floor((240 * (when - Date.parse(p.postedAt))) / D), likes: 1 } })) });
  });
  project('default', steady()); same(T({ period: '7' }), ['same', 0], 'steady is about the same');
  extra(at('2026-12-29', '06:10')); r = bars({ period: '7' });
  same([T({ period: '7' }), r.at(-1).why, r.at(-2).views], [['same', 0], 'not_over', 240], 'a reading by hand an hour later changes nothing, and today is still not over');
  same(net(ask({ from: '2026-12-29', to: '2026-12-29' }), 'facebook').cameIn.views.state, 'not_over', 'today alone is not over: no fall of 96 percent');
  project('default', steady(), { until: '2026-12-20' });
  for (let d = '2026-12-20'; d < '2026-12-29'; d = N.addDays(d, 1)) extra(at(d, '13:10'));
  same([T({ from: '2026-12-14', to: '2026-12-20' }), T({ from: '2026-12-21', to: '2026-12-27' }), bars({ from: '2026-12-18', to: '2026-12-22' }).map((b) => b.views ?? b.why)], [['same', 0], ['same', 0], [240, 240, 'with', 320, 240]], 'when the readings move to another hour, the hours left over go to the neighbour');
  project('default', steady(), { until: '2026-12-20' }); extra(at('2026-12-20', '06:00'));
  same(bars({ from: '2026-12-19', to: '2026-12-21' }).map((b) => b.views ?? b.why), [240, 'not_read', 'not_read'], 'fifty minutes are no day');
  // a post that could not be read for a while
  const two = [P('facebook', '2026-08-01', 10, { id: 'small' }), P('facebook', '2026-08-01', 1000, { id: 'big' })];
  const partly = (days) => {
    project('default', two, { until: N.addDays(days[0], -1) });
    for (let d = days[0]; d <= '2026-12-29'; d = N.addDays(d, 1)) inside('default', () => { const w = at(d, '05:10'); const l = days.includes(d) ? ['small'] : ['small', 'big']; recordReading({ now: iso(w), postedAt: () => iso(at('2026-08-01')), isMock: () => true, missed: days.includes(d) ? { facebook: 1 } : {}, rows: l.map((id) => ({ campaign: 'c', postId: id, platform: 'facebook', metrics: { views: Math.floor(((id === 'big' ? 1000 : 10) * (w - at('2026-08-01'))) / D), likes: 1 } })) }); });
  };
  partly(['2026-12-20', '2026-12-21', '2026-12-22']);
  same([T({ from: '2026-12-14', to: '2026-12-20' }), T({ from: '2026-12-21', to: '2026-12-27' })], [['part', null], ['part', null]], 'a post that failed for three days: no fall, and no rise when it is back');
  same([T({ from: '2026-12-15', to: '2026-12-28' }), bars({ from: '2026-12-18', to: '2026-12-24' }).map((b) => b.views ?? b.why)], [['same', 0], [1010, 'missed', 'missed', 'missed', 'missed', 1010, 1010]], 'where all of it lies inside, the sum is whole; the days themselves say that not everything was read');
  partly(['2026-12-27', '2026-12-28', '2026-12-29']);
  same(T({ from: '2026-12-22', to: '2026-12-28' }), ['part', null], 'a post that still fails: partly known');
  // months are not equally long
  project('default', steady(), { start: '2026-08-05' }); r = net(ask({ from: '2026-10-29', to: '2026-11-28' }), 'facebook').cameIn.views;
  project('default', [P('facebook', '2025-10-01', 240, { id: 's' })], { start: '2025-12-01', until: '2026-04-02' });
  r = net(inside('default', () => N.numbersFor({ period: 'last_month', now: at('2026-04-02', '12:00') })), 'facebook').cameIn.views;
  same(cut(r, 'state', 'percent', 'perDay', 'now', 'before'), ['same', 0, true, 7440, 6720], 'March against February: compared per day, and says so');
  // a campaign put aside in between
  project('default', steady()); const other = path.join(root('default'), 'data', 'plans');
  project('default', [P('facebook', '2026-08-01', 240, { id: 's' }), P('facebook', '2026-08-01', 240, { id: 'gone' })], { until: '2026-11-29' });
  extra(at('2026-11-30', '05:10')); for (let d = '2026-12-01'; d <= '2026-12-29'; d = N.addDays(d, 1)) extra(at(d, '05:10'), ['s']);
  { const c = JSON.parse(fs.readFileSync(path.join(other, 'c.json'), 'utf8')); fs.writeFileSync(path.join(other, 'd.json'), JSON.stringify({ campaign: 'd', name: 'Old', posts: [] })); void c; }
  fs.writeFileSync(path.join(other, 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: false }] }));
  same(T({}), ['campaign_off', null], 'posts of a campaign that is no longer read are no fall');
  // the network does not give it
  project('default', [P('facebook', '2026-08-01', 50, { id: 'reel' })]);
  { const f2 = path.join(root('default'), 'numbers.json'); const doc = JSON.parse(fs.readFileSync(f2, 'utf8')); doc.mock.gains.facebook.forEach((l) => { l[3] = null; }); fs.writeFileSync(f2, JSON.stringify(doc)); }
  same(net(ask(), 'facebook').cameIn.reactions, { state: 'not_given' }, 'only reels, so no reactions: not given, not 0');
  // Instagram: with or without shares and saves is not the same number
  const ig = (from, metrics) => [1, 3, 5, 7].map((d) => ({ id: `${from}${d}`, on: 'instagram', t: at(N.addDays(from, d)), rate: 5, metrics }));
  { const old = ig('2026-11-01', { views: 100, likes: 10, comments: 5, total_interactions: 60 }); const fresh = ig('2026-12-01', { plays: 100, likes: 10, comments: 5 }); project('default', [...old, ...fresh].map(({ metrics, ...p }) => p), { until: '2026-09-02' });
    const doc = { v: 1, since: at('2026-09-01') / 1000, live: {}, mock: { read: { instagram: at('2026-12-29', '05:10') / 1000 }, gains: {}, posts: Object.fromEntries([...old, ...fresh].map((p) => [`c/${p.id}/instagram`, { p: p.t / 1000, d7: { at: p.t / 1000 + 7 * 86400 + 60, metrics: p.metrics } }])) } };
    fs.writeFileSync(path.join(root('default'), 'numbers.json'), JSON.stringify(doc)); }
  same(cut(net(ask({ from: '2026-12-01', to: '2026-12-20' }), 'instagram').reactions, 'state', 'percent'), ['no_post_before', null], 'nothing before is nothing before');
  same(cut(net(ask({ from: '2026-11-26', to: '2026-12-20' }), 'instagram').reactions, 'state', 'why', 'percent'), ['before_unknown', 'changed', null], 'reactions counted another way are not compared');
  same(ask({ period: 'all' }).posts.map((p) => p.reactions.after).sort((a, b) => a - b), [15, 15, 15, 15, 60, 60, 60, 60], 'and in the table of everything each keeps its number');
  // most posts of one side unknown
  project('default', [...Array.from({ length: 9 }, (_, i) => P('facebook', `2026-11-0${i + 1}`, 100)), ...['20', '21', '22'].map((d) => P('facebook', `2026-11-${d}`, 10)), ...['01', '03', '05'].map((d) => P('facebook', `2026-12-${d}`, 50))], { skip: Array.from({ length: 11 }, (_, i) => N.addDays('2026-11-07', i)) });
  same(cut(net(ask({ from: '2026-12-01', to: '2026-12-28' }), 'facebook').views, 'state', 'percent', 'countedBefore', 'unknownBefore'), ['before_unknown', null, 3, 7], 'three known of ten say nothing about before');
  // a time that was corrected
  project('default', [P('facebook', '2026-12-05', 100, { id: 'm' })]);
  { const f2 = path.join(root('default'), 'numbers.json'); const doc = JSON.parse(fs.readFileSync(f2, 'utf8')); doc.mock.posts['c/m/facebook'].n = 'n-m'; fs.writeFileSync(f2, JSON.stringify(doc)); const pl = path.join(other, 'c.json'); const c2 = JSON.parse(fs.readFileSync(pl, 'utf8')); c2.posts[0].postedAt = iso(at('2026-12-09')); fs.writeFileSync(pl, JSON.stringify(c2)); }
  r = ask(); same([post(r, 'm').day, post(r, 'm').views.after, net(r, 'facebook').brought[0].views > 2000], ['2026-12-09', d7(100), true], 'a post whose time was corrected keeps its day 7 and what it brought');
  // nothing or next to nothing
  const tiny = (a, b) => project('default', [...['01', '03', '05'].map((d) => P('facebook', `2026-11-${d}`, a)), ...['01', '03', '05'].map((d) => P('facebook', `2026-12-${d}`, b))]);
  tiny(0, 3);
  same(cut(net(ask({ from: '2026-11-28', to: '2026-12-28' }), 'facebook').views, 'state', 'before', 'percent'), ['zero_before', 0, null], 'before really was 0: said, no percent');
  tiny(1.3, 1.5); same(net(ask({ from: '2026-11-28', to: '2026-12-28' }), 'facebook').views.state, 'same', '10 against 11: one more is chance');
  // old zeros, and a post in a campaign that is off before it could count
  project('default', [P('linkedin', '2026-12-02', 0, { id: 'z', key: 'impressions' }), P('facebook', '2026-12-26', 9, { id: 'y' })]);
  { const f2 = path.join(root('default'), 'numbers.json'); const doc = JSON.parse(fs.readFileSync(f2, 'utf8')); doc.since = NOW / 1000; fs.writeFileSync(f2, JSON.stringify(doc)); fs.writeFileSync(path.join(other, 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: false }] })); }
  r = ask(); same([post(r, 'z').views.soFar, post(r, 'z').views.soFarWhy, post(r, 'z').parts.likes, post(r, 'y').views.why], [null, 'no_data', null, 'campaign_off'], 'an old 0 of LinkedIn proves nothing; a campaign that is off is not "too young"');

  // ---- size
  const big = []; for (let i = 0; i < 2000; i += 1) big.push(P(['facebook', 'instagram', 'linkedin', 'youtube'][i % 4], N.addDays('2026-01-01', Math.floor(i * 0.18)), 5 + (i % 9), { id: `b${i}` }));
  project('default', big, { start: '2026-10-01' });
  const t0 = performance.now(); r = ask({ period: 'this_year' }); const ms = performance.now() - t0;
  console.log(`  a year of 2000 posts: ${ms.toFixed(0)} ms, ${(JSON.stringify(r).length / 1e6).toFixed(2)} MB`);
  ok(ms < 3000, 'a year answers fast enough');
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
console.log(`${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
