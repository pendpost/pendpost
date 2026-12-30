#!/usr/bin/env node
// test/slots.test.mjs - the times of a project (lib/slots.mjs, pure): the next free slot, the
// posting times of a day, clashes, and where many posts go at once. Rows N1 to N4.2, C2, K1 to
// K4 of docs/ux/calendar-frame.md.
import assert from 'node:assert/strict';
import test from 'node:test';
import { slotBook, planMoves, zonedInstant, wallClock, openLanes, keptKey, postLabel, TIME_OF_DAY_RE } from '../lib/slots.mjs';

const Z = 'Europe/Zurich';
// Thursday 19 November 2026, 13:00 in Zurich.
const now = Date.parse('2026-11-19T12:00:00Z');
const at = (d, hh, mm = 0, m = 11) => new Date(zonedInstant({ y: 2026, m, d, hh, mm }, Z)).toISOString();
let n = 0;
const post = (scheduledAt, over = {}) => ({ id: over.id || `p${(n += 1)}`, platforms: ['linkedin'], caption: 'Words', scheduledAt, ...over });
const camp = (id, posts, over = {}) => ({ id, active: true, internal: false, timezone: 'UTC', posts, ...over });
const book = (campaigns, over = {}) => slotBook(campaigns, { now, projectZone: Z, ...over });

test('N1: the next time the campaign posts at that nobody holds', () => {
  const c = camp('a', [post(at(17, 9)), post(at(18, 9)), post(at(17, 17)), post(at(18, 17)), post(at(19, 17))]);
  assert.deepEqual(book([c]).next({ campaign: 'a', platforms: ['linkedin'] }), { at: at(20, 9), source: 'campaign' });
});

test('N1: a time used once does not count while another one repeats, and does until then', () => {
  const once = [post(at(17, 9)), post(at(18, 9)), post(at(18, 11, 37))];
  assert.equal(book([camp('a', once)]).next({ campaign: 'a', platforms: ['linkedin'] }).at, at(20, 9));
  assert.equal(book([camp('a', once)], { postingTimes: 'all' }).next({ campaign: 'a', platforms: ['linkedin'], after: Date.parse(at(20, 9)) }).at, at(20, 11, 37));
  const single = [post(at(17, 9)), post(at(18, 14, 5))];
  assert.equal(book([camp('a', single)]).next({ campaign: 'a', platforms: ['linkedin'] }).at, at(19, 14, 5));
});

test('N1: taken counts across campaigns, but only on a shared network', () => {
  const a = camp('a', [post(at(17, 9)), post(at(18, 9))]);
  const b = camp('b', [post(at(20, 9), { platforms: ['linkedin', 'x'] })]);
  assert.equal(book([a, b]).next({ campaign: 'a', platforms: ['linkedin'] }).at, at(21, 9));
  assert.equal(book([a, b]).next({ campaign: 'a', platforms: ['mastodon'] }).at, at(20, 9));
  assert.equal(book([a, b]).next({ campaign: 'a', platforms: [] }).at, at(21, 9), 'no network yet: only a time nobody holds is safe');
});

test('N1: what can no longer go out holds nothing, what a platform holds does', () => {
  const a = camp('a', [post(at(17, 9)), post(at(18, 9))]);
  const free = (over, campOver) => book([a, camp('b', [post(at(20, 9), over)], campOver)]).next({ campaign: 'a', platforms: ['linkedin', 'youtube'] }).at;
  assert.equal(free({ approval: 'rejected' }), at(20, 9));
  assert.equal(free({ status: 'posted' }), at(20, 9));
  assert.equal(free({ executionMode: 'parked' }), at(20, 9));
  assert.equal(free({ radarReplyTo: { url: 'x' } }), at(20, 9));
  assert.equal(free({ executionMode: 'parked', status: 'scheduled', ytVideoId: 'v', platforms: ['youtube'] }, { active: false }), at(21, 9));
  assert.deepEqual(openLanes(post(at(20, 9), { executionMode: 'parked', status: 'scheduled', ytVideoId: 'v', platforms: ['youtube', 'x'] })), ['youtube']);
});

test('N1: never in the next 15 minutes, never at the time it is told to leave', () => {
  const c = camp('a', [post(at(17, 13, 10)), post(at(18, 13, 10))]);
  assert.equal(book([c]).next({ campaign: 'a', platforms: ['linkedin'] }).at, at(20, 13, 10));
  assert.equal(book([c]).next({ campaign: 'a', platforms: ['linkedin'], after: Date.parse(at(20, 13, 10)) }).at, at(21, 13, 10));
});

test('N1: a campaign on workdays stays on workdays', () => {
  const c = camp('a', [9, 10, 11, 12, 13, 16, 17, 18, 19, 20].map((d) => post(at(d, 9))));
  assert.equal(book([c]).next({ campaign: 'a', platforms: ['linkedin'] }).at, at(23, 9));
});

test('N1.1: a new campaign takes the times of the project, not of archived or internal ones', () => {
  const a = camp('a', [post(at(17, 8)), post(at(18, 8))]);
  const off = camp('off', [post(at(17, 6)), post(at(18, 6))], { active: false });
  const inner = camp('inner', [post(at(17, 5)), post(at(18, 5))], { internal: true });
  assert.deepEqual(book([a, off, inner, camp('new', [])]).next({ campaign: 'new', platforms: ['linkedin'] }), { at: at(20, 8), source: 'project' });
});

test('N1.2: a project without posts starts tomorrow at the first time', () => {
  assert.deepEqual(book([camp('new', [])]).next({ campaign: 'new', platforms: ['x'] }), { at: at(20, 9), source: 'first' });
  assert.equal(book([], { firstTime: '14:30' }).next({}).at, at(20, 14, 30));
  assert.equal(book([], { firstTime: '99:99' }).next({}).at, at(20, 9), 'a broken setting falls back');
  assert.ok(TIME_OF_DAY_RE.test('00:00') && !TIME_OF_DAY_RE.test('24:00') && !TIME_OF_DAY_RE.test('9:00'));
});

test('N1: 60 full days give no slot instead of a wrong one', () => {
  const posts = [];
  for (let d = 0; d <= 60; d += 1) posts.push(post(new Date(zonedInstant({ y: 2026, m: 11, d: 19 + d, hh: 18, mm: 0 }, Z)).toISOString()));
  const b = book([camp('a', posts)]);
  assert.equal(b.next({ campaign: 'a', platforms: ['linkedin'] }), null);
  assert.ok(b.next({ campaign: 'a', platforms: ['linkedin'], horizonDays: 366 }).at > posts.at(-1).scheduledAt);
});

test('the wall clock survives the clock change', () => {
  const winter = Date.parse('2027-03-27T12:00:00Z');
  const c = camp('a', [post('2027-03-25T08:00:00Z'), post('2027-03-26T08:00:00Z')]);
  const slot = slotBook([c], { now: winter, projectZone: Z }).next({ campaign: 'a', platforms: ['linkedin'] });
  assert.equal(slot.at, '2027-03-28T07:00:00.000Z');
  assert.equal(wallClock(Date.parse(slot.at), Z).hh, 9);
  // 02:30 does not exist that night.
  const gap = camp('a', [post('2027-03-25T01:30:00Z'), post('2027-03-26T01:30:00Z')]);
  const s = slotBook([gap], { now: winter, projectZone: Z }).next({ campaign: 'a', platforms: ['linkedin'] });
  assert.ok(Date.parse(s.at) > winter);
});

test('N2: the posting times of a day, free or with the post that holds them', () => {
  const holder = post(at(20, 9), { id: 'h', title: 'Winter launch', platforms: ['linkedin', 'x'] });
  const c = camp('a', [post(at(17, 9)), post(at(17, 17)), post(at(18, 17)), holder]);
  const day = book([c]).slotsOf({ date: { y: 2026, m: 11, d: 20 }, campaign: 'a', platforms: ['linkedin'] });
  assert.deepEqual(day, [
    { at: at(20, 9), taken: { campaign: 'a', postId: 'h', title: 'Winter launch', platforms: ['linkedin'] } },
    { at: at(20, 17), taken: null },
  ]);
  assert.deepEqual(book([c]).slotsOf({ date: { y: 2026, m: 11, d: 20 }, campaign: 'a', platforms: ['linkedin'], exclude: new Set(['a/h']) })[0].taken, null);
  assert.deepEqual(book([c]).slotsOf({ date: { y: 2026, m: 11, d: 19 }, campaign: 'a' }).map((s) => s.at), [at(19, 17)], 'what is over is not offered');
  assert.deepEqual(book([c]).slotsOf({ date: { y: 2026, m: 11, d: 18 }, campaign: 'a' }), []);
});

test('K1: two posts in one minute on one network clash, whatever the campaign', () => {
  const a = post(at(20, 9), { id: 'a1', platforms: ['linkedin', 'x'] });
  const b = post(at(20, 9).replace(':00.000Z', ':40.000Z'), { id: 'b1', caption: 'Second\nline' });
  const all = book([camp('a', [a]), camp('b', [b])]).allClashes();
  assert.deepEqual([...all.keys()].sort(), ['a/a1', 'b/b1']);
  assert.deepEqual(all.get('a/a1'), [{ campaign: 'b', postId: 'b1', title: 'Second', approval: 'draft', platforms: ['linkedin'] }]);
});

test('K1.1: no clash on other networks, in the past, inside a thread or once kept', () => {
  const key = keptKey('a/1', 'a/2', Date.parse(at(20, 9)));
  const clash = (p1, p2, kept) => book([camp('a', [post(at(20, 9), { id: '1', ...p1 }), post(at(20, 9), { id: '2', ...p2 })])]).allClashes(kept).size;
  assert.equal(clash({}, {}), 2);
  assert.equal(clash({}, { platforms: ['x'] }), 0);
  assert.equal(clash({ scheduledAt: at(18, 9) }, { scheduledAt: at(18, 9) }), 0);
  assert.equal(clash({ platforms: ['x'] }, { platforms: ['x'], xReplyTo: '1' }), 0);
  assert.equal(clash({}, {}, { [key]: true }), 0);
  assert.equal(clash({ scheduledAt: at(21, 9) }, { scheduledAt: at(21, 9) }, { [key]: true }), 2, 'a new time asks again');
});

test('a thread counts once and a ring of replies does not hang', () => {
  const c = camp('a', [post(at(18, 7), { id: '1', platforms: ['x'] }), post(at(18, 7), { id: '2', platforms: ['x'], xReplyTo: '1' }), post(at(18, 7), { id: '3', platforms: ['x'], xReplyTo: '2' }), post(at(17, 9)), post(at(18, 9))]);
  assert.deepEqual(book([c]).timesOf('a').times, [540]);
  const ring = camp('a', [post(at(20, 7), { id: '1', xReplyTo: '2' }), post(at(20, 7), { id: '2', xReplyTo: '1' })]);
  assert.equal(book([ring]).allClashes().size, 0);
});

const move = (campaigns, ids, opts) => planMoves(campaigns, ids.map((k) => { const [campaign, postId] = k.split('/'); return { campaign, postId }; }), { now, projectZone: Z, ...opts });

test('N4: many posts to the next free slots, in the same order', () => {
  const c = camp('a', [post(at(17, 9)), post(at(18, 9)), post(at(21, 9), { id: 'stay' }), post(at(28, 9), { id: 'late' }), post(at(25, 9), { id: 'early' })]);
  assert.deepEqual(move([c], ['a/late', 'a/early'], { mode: 'next' }).moves, [
    { campaign: 'a', postId: 'early', scheduledAt: at(20, 9) },
    { campaign: 'a', postId: 'late', scheduledAt: at(22, 9) },
  ]);
});

test('N4: one post sent to the next free slot may take a slot before its own', () => {
  const c = camp('a', [post(at(17, 9)), post(at(18, 9)), post(at(28, 9), { id: 'x' })]);
  assert.equal(move([c], ['a/x'], { mode: 'next' }).moves[0].scheduledAt, at(20, 9));
  assert.equal(move([c], ['a/x'], { mode: 'next', forward: true }).moves[0].scheduledAt, at(29, 9));
});

test('N4.1: to a date or days later spreads what would land on one minute', () => {
  const c = camp('a', [post(at(17, 9)), post(at(18, 9)), post(at(20, 9), { id: '1' }), post(at(21, 9), { id: '2' }), post(at(25, 9), { id: 'taken' })]);
  const r = move([c], ['a/1', 'a/2'], { mode: 'date', date: '2026-11-25' });
  assert.deepEqual(r.moves, [
    { campaign: 'a', postId: '1', scheduledAt: at(26, 9), spread: true },
    { campaign: 'a', postId: '2', scheduledAt: at(27, 9), spread: true },
  ]);
  const later = move([c], ['a/1', 'a/2'], { mode: 'days', days: 1 });
  assert.deepEqual(later.moves.map((m) => [m.postId, m.scheduledAt, Boolean(m.spread)]), [['1', at(21, 9), false], ['2', at(22, 9), false]]);
});

test('N4.2: what cannot move is named, and stays where it was', () => {
  const c = camp('a', [post(at(18, 9), { id: 'out', status: 'posted' }), post(at(20, 9), { id: 'ok' })]);
  const r = move([c], ['a/out', 'a/ok', 'a/gone', 'a/ok'], { mode: 'date', date: '2026-11-18' });
  assert.deepEqual(r.moves, []);
  assert.deepEqual(r.skipped, [
    { campaign: 'a', postId: 'out', reason: 'posted' },
    { campaign: 'a', postId: 'ok', reason: 'past' },
    { campaign: 'a', postId: 'gone', reason: 'unknown' },
  ]);
});

test('N4: the parts of a thread move together, also the ones nobody picked', () => {
  const c = camp('a', [post(at(17, 9), { platforms: ['x'] }), post(at(18, 9), { platforms: ['x'] }), post(at(24, 9), { id: '1', platforms: ['x'] }), post(at(24, 9), { id: '2', platforms: ['x'], xReplyTo: '1' })]);
  const r = move([c], ['a/2'], { mode: 'next' });
  assert.deepEqual(r.moves.map((m) => [m.postId, m.scheduledAt]).sort(), [['1', at(20, 9)], ['2', at(20, 9)]]);
});

test('paused posts moved together do not land on one minute', () => {
  const c = camp('a', [post(at(17, 9)), post(at(18, 9)), post(at(24, 9), { id: '1', executionMode: 'parked' }), post(at(25, 9), { id: '2', executionMode: 'parked' })]);
  assert.deepEqual(move([c], ['a/1', 'a/2'], { mode: 'next' }).moves.map((m) => m.scheduledAt), [at(20, 9), at(21, 9)]);
});

test('a label is the first line, never cut through a character', () => {
  assert.equal(postLabel({ id: 'x' }), 'x');
  assert.equal(postLabel({ caption: '\n Hello \nthere' }), 'Hello');
  const long = postLabel({ caption: '😀'.repeat(100) });
  assert.equal([...long].length, 80);
  assert.ok(long.isWellFormed());
});

test('every wall time names its own instant, also on the days around a clock change', () => {
  for (const zone of ['Europe/Zurich', 'America/Los_Angeles', 'America/New_York', 'Australia/Sydney', 'Pacific/Auckland', 'Australia/Lord_Howe', 'America/Santiago']) {
    let gaps = 0;
    for (let i = 0; i < 390; i += 1) {
      const u = new Date(Date.UTC(2026, 10, 1 + i));
      for (let hh = 0; hh < 24; hh += 1) {
        const want = { y: u.getUTCFullYear(), m: u.getUTCMonth() + 1, d: u.getUTCDate(), hh, mm: 30 };
        const got = wallClock(zonedInstant(want, zone), zone);
        if (got.hh === hh && got.mm === 30 && got.d === want.d) continue;
        gaps += 1;
        assert.ok(got.d === want.d && got.hh * 60 + got.mm > hh * 60 + 30, `${zone} ${JSON.stringify(want)}: a gap ends later the same day`);
      }
    }
    assert.ok(gaps <= 1, `${zone}: ${gaps}`);
  }
});

test('N3: a post that finds no slot keeps its place, and nobody else gets it', () => {
  const posts = [post(at(18, 9), { id: 'late' })];
  for (let d = 0; d <= 61; d += 1) posts.push(post(at(19 + d, 9), { id: `f${d}` }));
  const r = move([camp('a', posts)], ['a/late', 'a/f6'], { mode: 'next' });
  assert.deepEqual(r.moves, []);
  assert.deepEqual(r.skipped.map((s) => [s.postId, s.reason]).sort(), [['f6', 'full'], ['late', 'full']]);
});

test('a part that cannot move keeps holding its minute', () => {
  const c = camp('a', [post(at(16, 9)), post(at(17, 9)), post(at(18, 8), { id: 'root' }), post(at(20, 9), { id: 'part', xReplyTo: 'root', stuck: true }), post(at(18, 9), { id: 'late' })]);
  const r = move([c], ['a/root', 'a/late'], { mode: 'next', stays: (p) => p.stuck === true });
  assert.deepEqual(r.moves.map((m) => [m.postId, m.scheduledAt]), [['root', at(21, 9)], ['late', at(22, 9)]]);
});
