#!/usr/bin/env node
// test/report.test.mjs - the report for a client (lib/report*.mjs, posting.beta.reports): off is off, it
// says the numbers of the numbers page and nothing else, what is missing is named, and the PDF is always
// a new file. Two made-up projects, read by the real keepers. The PDF itself needs a Chrome and is
// skipped without one; every way it can fail is tried with a made-up one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-reporttest-'));
process.env.PENDPOST_ROOT = WS; process.env.PENDPOST_MODE = 'mock';
let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const same = (a, b, m) => { const x = JSON.stringify(a); const y = JSON.stringify(b); ok(x === y, `${m}${x === y ? '' : ` (${x}, wanted ${y})`}`); };

const { withClient } = await import('../lib/context.mjs');
const { recordReading } = await import('../lib/numbers-store.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const { CONFIG_OWNER_ACTION, getConfig, setConfig } = await import('../lib/config.mjs');
const { getActivity } = await import('../lib/scheduler.mjs');
const { keepFollowers, followersFor } = await import('../lib/followers.mjs');
const N = await import('../lib/numbers.mjs');
const { reportFor } = await import('../lib/report.mjs');
const { onPaper, reportPage } = await import('../lib/report-page.mjs');
const { wordsFor } = await import('../lib/report-words.mjs');
const F = await import('../lib/report-file.mjs');
const { chromeExecutable } = await import('../lib/engage-browser.mjs');

const H = 3600e3; const D = 24 * H; const ZONE = 'Europe/Zurich'; const NOW = Date.parse('2026-12-29T17:00:00Z');
const at = (day, time = '10:00') => Date.parse(`${day}T${time}:00Z`); const iso = (ms) => new Date(ms).toISOString();
const ID = { instagram: 'igMediaId', facebook: 'fbPostId', x: 'xPostId', gbp: 'gbpPostId', mastodon: 'mastodonPostId' };
const root = (id) => path.join(WS, 'data', 'clients', id); const inside = (id, fn) => withClient(root(id), fn);
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'clients.json'), JSON.stringify({ activeClientId: 'one', clients: [{ id: 'one', displayName: 'Café <b>Müller</b> & Co', status: 'active', timezone: ZONE, accent: '#ffe08a' }, { id: 'two', displayName: 'Studio', status: 'active', timezone: ZONE }, { id: 'three', displayName: 'Three', status: 'active', timezone: ZONE }] }));
function project(id, posts, { config = {}, unavailable = {}, start = '2026-09-01', until = '2026-12-29', skip = {} } = {}) {
  fs.rmSync(root(id), { recursive: true, force: true }); fs.mkdirSync(path.join(root(id), 'data', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(root(id), 'config.json'), JSON.stringify({ beta: { reports: true, followers: true }, locale: 'en', ...config }));
  fs.writeFileSync(path.join(root(id), 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: true }] }));
  fs.writeFileSync(path.join(root(id), 'data', 'plans', 'c.json'), JSON.stringify({ campaign: 'c', name: 'Autumn', posts: posts.map(({ on, t, rate, ...p }) => ({ status: 'posted', type: 'image', platforms: [on], [ID[on]]: `n-${p.id}`, postedAt: iso(t), scheduledAt: iso(t), caption: `Post ${p.id}`, ...p })) }));
  inside(id, () => {
    const st = loadState(); st.insights = { data: {}, unavailable }; const postedAt = (c, pid) => iso(posts.find((p) => p.id === pid).t);
    for (let day = start; day <= until; day = N.addDays(day, 1)) {
      const now = at(day, '05:10'); const rows = [];
      for (const p of posts) {
        if (p.t > now || p.on === 'x' || (skip[p.on] && day >= skip[p.on])) continue;
        const v = Math.floor((p.rate * (now - p.t)) / D); const metrics = p.on === 'mastodon' ? { likes: v } : { views: v, ...(p.on === 'gbp' ? {} : { likes: Math.floor(v / 10) }) };
        rows.push({ campaign: 'c', postId: p.id, platform: p.on, metrics });
        const k = `c/${p.id}/${p.on}`; st.insights.data[k] = { campaign: 'c', postId: p.id, platform: p.on, metrics, fetchedAt: iso(now), history: [...(st.insights.data[k]?.history || []), { fetchedAt: iso(now), metrics }].slice(-30) };
      }
      recordReading({ rows, now: iso(now), postedAt, isMock: () => true }); st.insights.lastFetch = iso(now);
    }
    saveState(st);
  });
}
let k = 0; const P = (on, day, rate, more = {}) => ({ id: `p${k += 1}`, on, t: at(day), rate, ...more });
const set = (id, posting) => inside(id, () => { const r = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting }, [CONFIG_OWNER_ACTION]: true }); if (!r.ok) throw new Error(r.message); });
const ask = (o = {}, id = 'one') => inside(id, () => reportFor({ period: '2026-11', now: NOW, ...o }));
const page = (o = {}, id = 'one', how = { print: true }) => inside(id, () => { const r = reportFor({ period: '2026-11', now: NOW, ...o }); if (!r.ok) throw new Error(r.message); return reportPage(r, how); });
// What a reader sees: no style, no script, no tags.
const text = (html) => html.replace(/<(style|script|title)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (m, c) => String.fromCharCode(c)).replace(/\s+/g, ' ');
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => { const s = fs.statSync(path.join(dir, f)); return `${f} ${s.isFile() ? s.size : ''} ${s.mtimeMs}`; }).join('\n');
const count = (day, rows) => keepFollowers(rows.map(([platform, c, more]) => ({ platform, ok: true, count: c, account: 'a', ...more })), at(day, '05:10'));

try {
  // ---- off is off
  project('one', [P('facebook', '2026-11-05', 10)], { config: { beta: {} } });
  const bin = path.join(WS, 'chrome'); const trace = path.join(WS, 'started'); const fake = (body) => fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const out = path.join(WS, 'Downloads'); fs.mkdirSync(out); fake(`touch ${trace}`);
  let was = tree(root('one'));
  const codes = await inside('one', async () => [reportFor({ now: NOW }), F.readReportFor({}), F.reportHtml({}), await F.makeReport({ actor: 'agent:x', dir: out, bin, now: NOW }), await F.makeReport({ owner: true, dir: out, bin, now: NOW })].map((r) => r.code));
  same(codes, Array(5).fill('disabled'), 'off: read, page and PDF answer disabled, for the agent and the owner');
  same([tree(root('one')) === was, fs.existsSync(trace), fs.readdirSync(out)], [true, false, []], 'off: nothing is written and no Chrome starts');

  // ---- the numbers of the numbers page
  const posts = [
    P('facebook', '2026-10-05', 10), P('facebook', '2026-10-10', 20), P('facebook', '2026-10-15', 30), P('mastodon', '2026-10-15', 3),
    P('facebook', '2026-11-05', 20, { caption: 'A <script>alert(1)</script> & more' }), P('facebook', '2026-11-10', 40, { id: 'best', caption: 'مرحبا بالعالم 👋' }), P('facebook', '2026-11-15', 60, { id: 'top', caption: `${'Very long '.repeat(60)}` }),
    P('instagram', '2026-11-12', 7), P('mastodon', '2026-11-20', 2), P('gbp', '2026-11-03', 3), P('x', '2026-11-04', 5), P('facebook', '2026-12-26', 500, { id: 'young' }),
  ];
  project('one', posts); project('two', [P('facebook', '2026-12-02', 999, { caption: 'Of the other client' })]);
  for (const [day, fb, yt] of [['2026-11-01', 100, 4310], ['2026-11-02', 101, 4310], ['2026-11-04', 90, 4310], ['2026-11-30', 95, 4310], ['2026-12-20', 96, 4320]]) inside('one', () => count(day, [['facebook', fb], ['youtube', yt, { rounded: true }]]));
  let r = ask();
  const n = inside('one', () => N.numbersFor({ period: '2026-11', now: NOW })); const f = inside('one', () => followersFor({ from: '2026-11-01', to: '2026-11-30', now: NOW }));
  ok(r.parts.networks.length === 5 && r.parts.networks.every((x) => { const o = n.networks.find((y) => y.platform === x.platform); const v = o[x.metric]; return o.posts === x.posts && ['typical', 'before', 'percent', 'state', 'counted'].every((c) => JSON.stringify(v[c]) === JSON.stringify(x[c])); }), 'every network line holds the numbers of the numbers page');
  same(r.parts.followers, f.networks, 'and the followers are the ones of the numbers page');
  same([r.key, r.from, r.to, r.before, r.count, r.running, r.next], ['2026-11', '2026-11-01', '2026-11-30', { from: '2026-10-01', to: '2026-10-31' }, 7, false, null], 'a month, against the month before');
  same(r.parts.networks.find((x) => x.platform === 'mastodon').metric, 'reactions', 'Mastodon is told by its reactions');
  same(Object.keys(r.parts), ['words', 'sum', 'networks', 'followers', 'best'], 'the parts chosen at first');
  same(r.parts.best[0].id, 'top', 'the best post first');
  same(ask({ period: null }).key, '2026-11', 'without a period: last month');
  same([ask({ period: 'all' }).code, ask({ period: '2026-13' }).code, ask({ period: null, from: '2026-02-30', to: '2026-03-01' }).code], ['invalid_input', 'invalid_input', 'invalid_input'], 'refused periods');
  same(r.periods, [{ key: '2026-Q4', months: ['2026-12', '2026-11', '2026-10'] }], 'the months and quarters since the first post, newest first');

  // ---- the paper
  let t = text(page());
  if (process.env.SHOW) console.log(t);
  for (const w of ['November 2026', 'Café <b>Müller</b> & Co', '7 posts on 5 networks.', 'better on Facebook', '101% more', 'reactions', 'change under 10', 'about 4\'310', '5 fewer', '26 days not read', 'not measured, because X charges for reading', 'Mastodon gives no views', 'Google has no followers', 'YouTube rounds the number of followers down to steps of 10', 'A change in percent needs 3 posts on both sides', 'مرحبا بالعالم']) ok(t.includes(w), `the paper says: ${w}`);
  ok(!t.includes('Of the other client') && !t.includes('Studio'), 'nothing of another project');
  ok(!/pendpost/i.test(t.replace('Print', '')), 'the client reads no word about pendpost');
  set('one', { report: { parts: { posts: true } } }); ok(!/<script>alert|<b>Müller/.test(page()), 'text of a post or a project is never a tag'); set('one', { report: { parts: { posts: false } } });
  ok(!/https?:\/\/(?!www\.w3\.org)/.test(page({}, 'one', { file: (x) => `file://${x}` }).replace(/<style>[\s\S]*?<\/style>/, '')), 'the page asks no address outside');
  ok(!/undefined|NaN|\[object/.test(t), 'no undefined, no NaN');
  const de = text(page({}, 'one', { print: true, language: 'de' }));
  for (const w of ['7 Beiträge auf 5 Netzwerken.', '101 % mehr', 'Seite', 'etwa 4', '5 weniger', 'nicht gemessen, weil X für das Lesen Geld verlangt']) ok(de.includes(w) || (w === 'Seite' && page({}, 'one', { print: true, language: 'de' }).includes('Seite {a} von {b}')), `German: ${w}`);
  ok(!/ß|—|–/.test(t + de), 'no sharp s, no long dash');
  const alone = text(page({}, 'one', { file: (x) => x })); const ed = page({}, 'one', { edit: { id: 'a', language: 'de' } });
  ok(!alone.includes('Leave out') && ed.includes('Weglassen: Netzwerke') && ed.includes('Best posts') && ed.includes('data-leave="followers"') && !/data-leave="how"/.test(ed), 'buttons only in the Studio and in its language, the paper in its own');
  same(text(page({}, 'one', { file: (x) => x })).includes(text(ed).match(/7 posts on 5 networks\.[^.]+\./)[0]), true, 'preview and PDF say the same sentence');

  // ---- chosen
  set('one', { report: { parts: { worked: true, came: true, posts: true }, best: 3, words: { '2026-11': 'Good month.\nThank you <3' } } });
  r = ask(); t = text(page());
  same([r.settings.best, r.parts.words, r.parts.posts.length], [3, 'Good month.\nThank you <3', 7], 'his words, three best, every post');
  for (const w of ['A <script>alert(1)</script> & more', 'Good month.', 'Thank you <3', 'Every post', 'What came in', 'Google does not say what came in']) ok(t.includes(w), `with it on: ${w}`);
  ok(!text(page({ period: '2026-10' })).includes('Good month'), 'words belong to their month');
  set('one', { report: { parts: { networks: false } } });
  same([ask().chosen.networks, ask().chosen.posts, ask().parts.words], [false, true, 'Good month.\nThank you <3'], 'the choices stay for the next month, one save changes one thing');
  set('one', { beta: { followers: false } });
  r = ask(); same([r.followersOn, 'followers' in r.parts, r.settings.parts.followers], [false, false, true], 'followers off: the report stands without the part');
  ok(!/follower/i.test(text(page())), 'and says nothing about followers');
  set('one', { report: { parts: { words: false, sum: false, best: false, worked: false, came: false, posts: false } } });
  same([ask().empty, text(page()).includes('Nothing is chosen for this report.')], [true, true], 'everything off: it says so');
  same((await inside('one', () => F.makeReport({ owner: true, period: '2026-11', dir: out, bin, now: NOW }))).error, 'empty', 'and no PDF of an empty page');
  set('one', { beta: { followers: true }, report: { parts: { words: true, sum: true, networks: true, followers: true, best: true } } });

  // ---- days that are missing, a period that still runs, nothing published
  t = text(page({ period: '2026-12' })); r = ask({ period: '2026-12' });
  same([r.running, r.next], [true, '2026-11'], 'December still runs, November is offered');
  ok(t.includes('until 29 Dec, still running') && t.includes('counts from 2 Jan 2027') && t.includes('1 post is younger than 7 days and not counted yet') && t.includes('No post of this period has a number yet.'), 'a period that runs, a young post');
  same(ask({ period: '2026-Q4' }).next, '2026-Q3', 'and the quarter before');
  set('two', { report: { parts: { came: true } } });
  t = text(page({ period: '2026-11' }, 'two')); ok(t.includes('Nothing was published from 1 Nov to 30 Nov.') && !t.includes('Best posts') && !t.includes('Networks '), 'a month without a post: one sentence, no empty table');
  t = text(page({ period: '2026-12' }, 'two')); ok(t.includes('1 post on Facebook. There was nothing before, so there is nothing to compare with yet.') && !t.includes('before 0') && !t.includes('1 Nov to') && t.includes('No followers were counted in this period.'), 'the first month, one network');
  inside('two', () => count('2026-12-28', [['facebook', 0]])); t = text(page({ period: '2026-12' }, 'two'));
  ok(t.includes('one day so far') && t.includes('Followers are counted since 28 Dec'), 'one day of followers, a real 0');
  inside('two', () => count('2026-12-29', [['facebook', 50, { account: 'b' }]])); t = text(page({ period: '2026-12' }, 'two'));
  ok(t.includes('On Facebook another account was connected until 28 Dec') && !t.includes('50 more'), 'another account is another line');
  project('two', [P('facebook', '2026-10-02', 5), P('facebook', '2026-11-20', 5)], { skip: { facebook: '2026-11-22' }, unavailable: { meta: { reason: 'token', since: '2026-11-21T05:10:00.000Z' } } }); r = ask({}, 'two'); t = text(page({}, 'two'));
  ok(r.stopped[0]?.platform === 'facebook' && /Facebook was not read from 2[12] Nov/.test(t) && t.includes('not read') && !t.includes('Connect'), `a network that stopped: its date for the client, the way out only for the owner (${JSON.stringify(r.stopped)})`);
  // A post the network no longer has keeps its number and says so (R-21).
  project('two', [1, 4, 6, 8, 10, 12].map((d, i) => P('facebook', `2026-11-${String(d).padStart(2, '0')}`, 10 + i * 10, { title: `Post ${i}` })));
  { const best = (x) => x.replace(/\s+/g, ' ').match(/.{0,20}Facebook, 12 Nov[^0-9]*[0-9]+/)?.[0]; const was = best(text(page({}, 'two')));
    inside('two', () => { const st = loadState(); const e = Object.values(st.insights.data).find((x) => x.postId === `p${k}`); e.gone = { at: iso(at('2026-12-20')) }; saveState(st); });
    const now = best(text(page({}, 'two'))); ok(was && now === was.replace('12 Nov', '12 Nov, deleted since'), `a post deleted at the network keeps its number (${now})`); }

  // ---- colours, copies, words
  same([Math.round(onPaper('#ffffff')), Math.round(onPaper('#000000'))], [1, 21], 'contrast against paper');
  ok(page().includes('--ca:#ffe08a;--cl:#27272a;') && page().includes('inset 0 0 0 1px'), 'a colour too light fills areas with an edge, lines stay dark');
  set('one', { report: { colour: 'black' } }); ok(page().includes('--ca:#27272a;'), 'or black');
  const sameFile = (a, b) => fs.readFileSync(new URL(`../${a}`, import.meta.url)).equals(fs.readFileSync(new URL(`../${b}`, import.meta.url)));
  ok(sameFile('lib/report/marks.json', 'app/src/components/ui/brand-marks.json'), 'the marks are the ones of the Studio');
  ok(sameFile('lib/report/inter.woff2', 'app/src/fonts/inter-latin-variable.woff2'), 'the letters too');
  const w1 = wordsFor(ask(), 'en'); const w2 = wordsFor(ask(), 'de'); const keys = (o, p = '') => Object.entries(o).flatMap(([a, b]) => (b && typeof b === 'object' ? keys(b, `${p}${a}.`) : [`${p}${a}`])).sort();
  same(keys(w1), keys(w2), 'both languages have every word');
  for (const s of ['zero_before', 'no_post_before', 'before_unknown', 'few', 'same', 'no_post', 'now_part', 'not_over', 'starts', 'part', 'nothing_before', 'joined', ...['not_given', 'young', 'not_read', 'no_data', 'off', 'before_build', 'changed', 'campaign_off', 'gone']]) for (const w of [w1, w2]) { const x = w.stateOf({ state: s, from: '2026-12-02', counted: 1, posts: 2, days: 1 }); if (!x || /undefined/.test(x)) ok(false, `no word for ${s}`); }

  // ---- the agent
  const make = (o) => inside('one', () => F.makeReport({ period: '2026-11', dir: out, now: NOW, bin, ...o }));
  same([(await make({})).code, (await make({ actor: 'agent:x', language: 'fr' })).code], ['invalid_input', 'invalid_input'], 'an agent says who it is, and a language there is');
  ok(inside('one', () => F.readReportFor({ period: '2026-11' })).parts.followers.every((x) => !('days' in x) && 'count' in x), 'it reads the same numbers, without the single days');

  // ---- what an outside check proved wrong
  const before = (o) => { const x = ask(o); return [x.name, x.before.from, x.before.to]; }; const jan = Date.parse('2027-01-20T12:00:00Z');
  same(before({ period: 'this_year', now: jan }), [null, '2026-01-01', '2026-01-20'], 'this year in January is compared with a year ago, so it is not called January');
  same(before({ period: '30', now: Date.parse('2026-11-30T12:00:00Z') }), [null, '2026-10-02', '2026-10-31'], '30 days that are November are still 30 days');
  same([ask({ period: 'this_year' }).key, ask({ period: '30' }).key], ['2026', 'last-30'], 'a period that moves keeps its key'); set('one', { report: { words: { 2026: 'A good year' } } });
  same(ask({ period: 'this_year', now: NOW + D }).parts.words, 'A good year', 'and his words the next day');
  const ahead = ask({ period: null, from: '2026-12-01', to: '2027-01-15' }); same([ahead.to, ahead.running, ask({ period: null, from: '2027-02-01', to: '2027-02-05' }).code], ['2026-12-29', true, 'invalid_input'], 'days to come: it ends today, or is refused');
  const sixty = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`${2000 + i}-01`, 'x'])); set('one', { report: { words: sixty } }); set('one', { report: { words: { '1999-01': 'old' } } }); ok(ask({ period: null, from: '2026-11-01', to: '2026-11-30' }).ok && inside('one', () => getConfig().posting.report.words['1999-01']) === 'old', 'what he writes now is kept, however old the month');
  set('one', { report: { words: Object.fromEntries(Object.keys(sixty).concat('1999-01', '2026').map((x) => [x, ''])) } });
  const img = (id) => path.join(root(id), 'data', 'media', 'p.png'); for (const x of ['one', 'two']) { fs.mkdirSync(path.dirname(img(x)), { recursive: true }); fs.writeFileSync(img(x), 'x'); }
  project('three', [P('facebook', '2026-11-02', 5, { path: img('two') }), P('facebook', '2026-11-03', 5, { path: '../two/data/media/p.png' }), P('facebook', '2026-11-04', 5, { path: 'data/media/own.png' }), P('facebook', '2026-11-05', 5, { path: 'data/media/link.png' })]);
  fs.mkdirSync(path.join(root('three'), 'data', 'media'), { recursive: true }); fs.writeFileSync(path.join(root('three'), 'data', 'media', 'own.png'), 'x'); fs.symlinkSync(img('two'), path.join(root('three'), 'data', 'media', 'link.png'));
  same([...page({}, 'three', { file: (x) => x }).matchAll(/<img class="pic" src="([^"]+)"/g)].map((x) => path.basename(x[1])), ['own.png'], 'only pictures that lie in this project');
  t = text(page({ period: '2026-11' }, 'three')); ok(t.includes('There was nothing before, so there is nothing to compare with yet.'), 'the first month');
  project('three', [P('facebook', '2026-09-02', 5), P('facebook', '2026-11-03', 5)]); ok(text(page({}, 'three')).includes('Nothing was published in the time before, so there is nothing to compare with.'), 'an empty month before is not the beginning');
  project('three', [1, 2, 3].flatMap((d) => [P('facebook', `2026-10-0${d}`, 0), P('facebook', `2026-11-0${d}`, 10)])); ok(text(page({}, 'three')).includes('A typical post had 0 in the time before, so there is no change in percent.'), 'a 0 before is a number');
  project('three', [1, 2, 3, 4].map((d) => P('facebook', `2026-11-0${d}`, d === 4 ? 50 : 0))); ok(text(page({}, 'three')).includes('A typical post has 0, so no post can be measured against it.'), 'a typical 0 names no best post');
  project('three', [7, 8, 8, 9].map((v, i) => P('facebook', `2026-11-0${i + 1}`, v / 7 + 0.01)).concat([11, 11, 12, 13].map((v, i) => P('facebook', `2026-10-0${i + 1}`, v / 7)))); const [fb] = ask({}, 'three').parts.networks;
  same(fb.percent, Math.round((fb.typical / fb.before - 1) * 100), 'the percent is the one of the two numbers beside it'); ok(text(page({}, 'three')).includes('a typical post did worse.'), 'one network is named once');
  project('three', [P('facebook', '2026-11-03', 5)], { unavailable: { meta: { reason: 'token', since: '2026-12-11T05:10:00.000Z' } } }); same([ask({}, 'three').stopped.length, ask({ period: '2026-12' }, 'three').stopped.length], [0, 1], 'a network that stopped later is no news about November');
  project('three', [1, 2].map((d) => P('telegram', `2026-11-0${d}`, 0, { tgMessageId: `${d}` }))); same(text(page({}, 'three')).includes('2 posts on Telegram. There are no numbers from there.'), true, 'posts without numbers were published all the same');
  project('three', [P('telegram', '2026-11-01', 0, { tgMessageId: '1' }), P('facebook', '2026-11-03', 5)]); ok(text(page({}, 'three')).includes('Also published: 1 post on Telegram. There are no numbers from there.'), 'beside others they are named at the end');
  set('three', { report: { parts: { words: false, sum: false, followers: false } } }); t = text(page({ period: '2026-10' }, 'three')); ok(t.includes('Nothing was published from 1 Oct to 31 Oct.') && !t.includes('Nothing is chosen'), 'chosen, but nothing there');
  project('three', [P('facebook', '2026-11-20', 5)], { unavailable: { meta: { reason: 'token', since: '2026-11-30T23:10:00.000Z' } } }); ok(!text(page({}, 'three')).includes('was not read from'), 'a network that stopped after midnight here did not stop in November');

  // ---- every way the PDF can fail
  same((await make({ owner: true, bin: null })).error, 'no_browser', 'no Chrome');
  same((await make({ owner: true, bin: path.join(WS, 'gone') })).error, 'no_browser', 'a Chrome that cannot start');
  fake('exit 1'); same((await make({ owner: true })).error, 'failed', 'a Chrome that closes at once');
  fake('exec sleep 30'); const slow = make({ owner: true }); await new Promise((x) => { setTimeout(x, 300); });
  same((await make({ owner: true })).code, 'in_flight', 'one at a time');
  ok(inside('two', () => F.stopReport()).stopped === false, 'another project cannot stop it');
  const t0 = Date.now(); inside('one', () => F.stopReport()); same([(await slow).error, Date.now() - t0 < 4000], ['stopped', true], 'stopped');
  same([fs.readdirSync(out), fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('pendpost-report-') && fs.existsSync(path.join(os.tmpdir(), x, 'report.html')) && fs.statSync(path.join(os.tmpdir(), x)).mtimeMs > t0 - 5000)], [[], []], 'nothing is left behind');

  // ---- the PDF
  const real = chromeExecutable() || ['/opt/pw-browsers/chromium'].find((x) => fs.existsSync(x));
  if (!real) console.log('  (no Chrome here: the PDF itself is not tried)');
  else {
    set('one', { report: { parts: { posts: true } } });
    const a = await make({ owner: true, bin: real }); const raw = fs.readFileSync(a.file); const before = getActivityOf('one');
    ok(a.ok && a.name === 'cafe-b-muller-b-co_report_2026-11.pdf' && raw.subarray(0, 5).toString() === '%PDF-' && a.pages >= 2, `the PDF: ${a.name}, ${a.pages} pages, ${Math.round(raw.length / 1000)} kB`);
    const b = await make({ actor: 'agent:claude', bin: real, language: 'de' }); const c = await make({ owner: true, bin: real });
    same([b.name, c.name, fs.readFileSync(a.file).equals(raw)], ['cafe-b-muller-b-co_bericht_2026-11.pdf', 'cafe-b-muller-b-co_report_2026-11-2.pdf', true], 'made again: a new name, the first file stays');
    same([before, getActivityOf('one')], [0, 1], 'the owner sees what the agent made, his own is no news');
    const made = inside('one', () => F.readReportFor({ period: '2026-11' })).made; same([made.by, made.file], ['agent:claude', b.name], 'with who and which file');
    // Over the door: the name of the key counts, "owner" never does, and it is no writing of posts, so no
    // switch of the owner's closes it. The switch of the report itself is only his.
    const { handleRpc } = await import('../lib/mcp.mjs'); const { createAgentKey } = await import('../lib/agent-keys.mjs'); const perm = await import('../lib/agent-permission.mjs');
    process.env.PENDPOST_CHROME_BIN = real; const { key } = createAgentKey({ name: 'Berta' }); const call = async (name, args) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { clientId: 'one', ...args } } }, { agentKey: key })).result.structuredContent;
    perm.writePermissions(perm.withRow(perm.readPermissions().file, 'one', { kinds: { w: false, c: false } })); same((await call('plan_delete_post', { campaign: 'c', postId: 'p1', actor: 'agent:x' })).code, 'owner_only', 'writing posts is closed for agents, the report stays open:');
    const door = await call('make_report', { period: '2026-11', actor: 'owner' }); const who = inside('one', () => F.readReportFor({ period: '2026-11' })).made;
    ok(door.ok === true && who.by !== 'owner' && /berta/i.test(who.by) && who.file === door.name, `an agent that types "owner" goes by its key (${who?.by}, ${door.code || door.name})`);
    const rev = inside('one', () => getConfig().rev); same([(await call('config_set', { ifRev: rev, actor: 'owner', set: { posting: { beta: { reports: false } } } })).code, inside('one', () => F.readReportFor({})).ok], ['owner_token_required', true], 'and cannot touch the switch');
    fs.chmodSync(out, 0o500); if (process.getuid?.() !== 0) same((await make({ owner: true, bin: real })).error, 'denied', 'a folder that refuses'); fs.chmodSync(out, 0o700);
    same((await make({ owner: true, bin: real, dir: path.join(WS, 'nowhere') })).error, 'failed', 'a folder that is not there');
    ok(fs.readdirSync(out).length === 4 && fs.readdirSync(out).every((x) => x.endsWith('.pdf')), 'no half file');
    // Words longer than a sheet go on overleaf, none is lost. Many empty lines are no pages.
    const reads = (f) => { const x = spawnSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }); return x.status === 0 ? x.stdout : null; };
    set('one', { report: { parts: { posts: false }, words: { '2026-11': `${'漢'.repeat(1990)}ENDE` } } });
    const long = await make({ owner: true, bin: real }); const got = reads(long.file); ok(long.ok && (got === null || ((got.match(/漢/g) || []).length === 1990 && got.includes('ENDE'))), `2000 wide letters: ${long.pages} pages, ${got === null ? 'not read' : (got.match(/漢/g) || []).length} letters`);
    set('one', { report: { words: { '2026-11': `a${'\n'.repeat(1900)}b` } } }); ok((await make({ owner: true, bin: real })).pages <= 3, 'empty lines fill no pages');
    set('one', { report: { words: { '2026-11': '' } } });
    const name = (n) => { const f = path.join(WS, 'data', 'clients.json'); const d = JSON.parse(fs.readFileSync(f)); d.clients[0].displayName = n; fs.writeFileSync(f, JSON.stringify(d)); };
    name('Long name '.repeat(40)); const named = await make({ owner: true, bin: real }); ok(named.ok && named.name.length < 110, 'a very long project name');
    const blocked = path.join(WS, 'file'); fs.writeFileSync(blocked, ''); same([(await make({ owner: true, bin: real, dir: blocked })).error, (await make({ owner: true, bin: real, dir: blocked })).error, (await make({ owner: true, bin: real })).ok], ['failed', 'failed', true], 'a write that fails does not block the next one');
    name('Café <b>Müller</b> & Co');
  }
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
function getActivityOf(id) { return inside(id, () => getActivity(100).filter((x) => x.action === 'report-made').length); }
console.log(`${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
