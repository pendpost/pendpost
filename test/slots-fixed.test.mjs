#!/usr/bin/env node
// test/slots-fixed.test.mjs - fixed posting times in the slot rules (lib/slots.mjs with `fixed`, pure).
// Rows T-3 to T-7 of docs/ux/s3-times-frame.md.
import assert from 'node:assert/strict';
import test from 'node:test';
import { slotBook, planMoves, zonedInstant, wallClock } from '../lib/slots.mjs';

const Z = 'Europe/Zurich';
const now = Date.parse('2026-12-29T09:00:00Z'); // Tuesday, 10:00 in Zurich
const at = (d, hh, mm = 0, m = 12, y = 2026, zone = Z) => new Date(zonedInstant({ y, m, d, hh, mm }, zone)).toISOString();
let n = 0;
const post = (scheduledAt, over = {}) => ({ id: over.id || `p${(n += 1)}`, platforms: ['instagram'], caption: 'Words', scheduledAt, ...over });
const camp = (id, posts, over = {}) => ({ id, active: true, internal: false, timezone: 'UTC', posts, ...over });
const WORK = ['mon', 'tue', 'wed', 'thu', 'fri'];
const TIMES = { instagram: { '09:00': WORK, '17:30': ['tue', 'thu'] }, facebook: { '09:00': ['mon', 'wed', 'fri'] }, linkedin: { '12:30': ['tue', 'thu'] } };
const book = (campaigns, times = TIMES, over = {}, fixed = {}) => slotBook(campaigns, { now, projectZone: Z, ...over, fixed: { times, ...fixed } });
const next = (b, platforms, over = {}) => b.next({ platforms, ...over });

test('T-3: the next fixed time of the network, with whose time it is', () => {
  assert.deepEqual(next(book([]), ['instagram']), { at: at(29, 17, 30), source: 'fixed', networks: ['instagram'] });
  assert.deepEqual(next(book([]), ['linkedin']), { at: at(29, 12, 30), source: 'fixed', networks: ['linkedin'] });
  assert.equal(next(book([]), ['facebook']).at, at(30, 9));
});

test('T-3: used times of other posts do not matter any more', () => {
  const c = camp('a', [post(at(22, 11, 11)), post(at(23, 11, 11))]);
  assert.equal(next(book([c]), ['instagram'], { campaign: 'a' }).at, at(29, 17, 30));
});

test('a network without fixed times keeps the guess, read from its own posts', () => {
  const c = camp('a', [post(at(22, 9)), post(at(23, 9)), post(at(21, 14), { platforms: ['x'] }), post(at(22, 14), { platforms: ['x'] })]);
  const b = book([c], {});
  assert.deepEqual(next(b, ['x']), { at: at(29, 14), source: 'project', networks: ['x'] });
  assert.deepEqual(next(b, ['instagram'], { campaign: 'a' }), { at: at(30, 9), source: 'campaign', networks: ['instagram'] });
  assert.deepEqual(next(b, ['mastodon']), { at: at(30, 9), source: 'first', networks: ['mastodon'] }, 'no post there yet: the first time, from tomorrow on');
});

test('the guess keeps the weekdays of each time once there is a week of posts to read', () => {
  // 09:00 on Mondays and Wednesdays, 17:30 on Fridays (December 2026: the 7th is a Monday).
  const c = camp('a', [7, 9, 14, 16, 21, 23].map((d) => post(at(d, 9))).concat([11, 18].map((d) => post(at(d, 17, 30)))));
  const { rows, source } = book([c], {}).laneTimes(null, 'instagram');
  assert.equal(source, 'project');
  assert.deepEqual([...rows].map(([m, d]) => [m, [...d].sort()]), [[540, [1, 3]], [1050, [5]]]);
});

test('T-3.2: several networks take a time they share, free on all of them', () => {
  assert.deepEqual(next(book([]), ['instagram', 'facebook']), { at: at(30, 9), source: 'fixed', networks: ['instagram', 'facebook'] });
  const held = camp('a', [post(at(30, 9), { platforms: ['facebook'] })]);
  assert.equal(next(book([held]), ['instagram', 'facebook']).at, at(1, 9, 0, 1, 2027), 'taken on one of them is taken');
});

test('T-3.2: networks that never share a time: the next of any, and it says whose', () => {
  assert.deepEqual(next(book([]), ['instagram', 'linkedin']), { at: at(29, 12, 30), source: 'fixed', networks: ['linkedin'] });
  const held = camp('a', [post(at(29, 12, 30))]);
  assert.deepEqual(next(book([held]), ['instagram', 'linkedin']), { at: at(29, 17, 30), source: 'fixed', networks: ['instagram'] }, 'Instagram holds 12:30, so the post cannot go out then');
});

test('a network that only has the start time does not count beside one with times', () => {
  assert.deepEqual(next(book([]), ['instagram', 'mastodon']), { at: at(29, 17, 30), source: 'fixed', networks: ['instagram', 'mastodon'] }, 'it takes any time, so nothing is missing there');
  const two = book([], { instagram: { '08:00': ['wed'], '09:00': ['wed'] }, linkedin: { '09:00': ['wed'] } });
  assert.equal(next(two, ['instagram', 'linkedin', 'mastodon']).at, at(30, 9), 'and the others still share their own');
  assert.equal(book([], { instagram: {} }).noTimes(null, ['instagram']), true);
  assert.equal(book([], { instagram: {} }).noTimes(null, ['instagram', 'mastodon']), false);
});

test('T-3.3: never in the past, never within 15 minutes', () => {
  assert.equal(next(book([], { instagram: { '10:10': ['tue'], '10:20': ['tue'] } }), ['instagram']).at, at(29, 10, 20));
});

test('T-3.4: a weekday without a time has no slot', () => {
  const b = book([]);
  const list = (d) => b.slotsOf({ date: { y: 2027, m: 1, d }, platforms: ['instagram'] }).map((s) => s.at);
  assert.deepEqual(list(2), [], 'Saturday');
  assert.deepEqual(list(5), [at(5, 9, 0, 1, 2027), at(5, 17, 30, 1, 2027)], 'Tuesday');
});

test('T-3.5: all taken for more than a week is said, one taken slot is not', () => {
  const only = { instagram: { '09:00': ['wed'] } };
  assert.equal(next(book([camp('a', [post(at(30, 9))])], { instagram: { '09:00': ['wed', 'mon'] } }), ['instagram']).full, undefined, 'the Monday after is near enough');
  const r = next(book([camp('a', [post(at(30, 9)), post(at(6, 9, 0, 1, 2027))])], only), ['instagram']);
  assert.deepEqual([r.at, r.full], [at(13, 9, 0, 1, 2027), true]);
  assert.equal(next(book([], { instagram: { '09:00': ['mon'] } }), ['instagram']).full, undefined);
  const all = Array.from({ length: 70 }, (_, i) => post(new Date(Date.parse(at(29, 9)) + i * 86_400_000).toISOString()));
  assert.equal(next(book([camp('a', all)], { instagram: { '09:00': WORK } }), ['instagram']), null);
});

test('T-2.6: the last time taken away: no slot at all, and other networks go on', () => {
  const b = book([], { ...TIMES, instagram: {} });
  assert.equal(next(b, ['instagram']), null);
  assert.equal(b.offerOf(null, ['instagram']).empty, true);
  assert.deepEqual(next(b, ['instagram', 'linkedin']).networks, ['linkedin']);
});

test('T-3.6: one post per slot and network', () => {
  const b = book([camp('a', [post(at(29, 17, 30))])]);
  assert.equal(next(b, ['instagram']).at, at(30, 9));
  assert.equal(next(b, ['linkedin']).at, at(29, 12, 30));
});

test('without a network every network counts for itself', () => {
  const b = book([camp('a', [post(at(30, 9))])]);
  const day = b.slotsOf({ date: { y: 2026, m: 12, d: 30 }, days: 1, strict: true });
  assert.deepEqual(day.map((s) => [s.at, s.networks, s.taken]), [[at(30, 9), ['facebook'], null]], 'Facebook is still free then');
  const both = book([camp('a', [post(at(30, 9), { platforms: ['instagram', 'facebook'] })])]).slotsOf({ date: { y: 2026, m: 12, d: 30 }, days: 1 });
  assert.equal(both[0].taken.campaign, 'a');
  assert.deepEqual(b.next({}), { at: at(29, 12, 30), source: 'fixed', networks: ['linkedin'] });
  assert.equal(slotBook([], { now, projectZone: Z, fixed: { times: {} } }).next({}).at, at(30, 9), 'an empty project');
});

test('T-4: many posts go to the fixed times of their own networks, in order, a thread as one', () => {
  const c = camp('a', [post(at(2, 7, 0, 1, 2027), { id: 'i1' }), post(at(3, 7, 0, 1, 2027), { id: 'l1', platforms: ['linkedin'] }), post(at(4, 7, 0, 1, 2027), { id: 'i2' }),
    post(at(5, 7, 0, 1, 2027), { id: 't1', platforms: ['x'] }), post(at(5, 7, 1, 1, 2027), { id: 't2', platforms: ['x'], xReplyTo: 't1' })]);
  const { moves, skipped } = planMoves([c], ['i2', 'i1', 'l1', 't2'].map((postId) => ({ campaign: 'a', postId })), { now, projectZone: Z, fixed: { times: { ...TIMES, x: { '08:00': ['fri'] } } } });
  assert.deepEqual(skipped, []);
  assert.deepEqual(Object.fromEntries(moves.map((m) => [m.postId, m.scheduledAt])), { i1: at(29, 17, 30), l1: at(29, 12, 30), i2: at(30, 9), t1: at(1, 8, 0, 1, 2027), t2: at(1, 8, 0, 1, 2027) });
});

test('T-6: fixed times count for every campaign, or a campaign keeps its own if it has some', () => {
  const own = camp('a', [post(at(22, 20), { status: 'posted' }), post(at(23, 20), { status: 'posted' })]);
  const follows = camp('b', [post(at(21, 9)), post(at(22, 9))]);
  assert.equal(next(book([own, follows]), ['instagram'], { campaign: 'a' }).at, at(29, 17, 30));
  const b = book([own, follows], TIMES, {}, { campaignTimes: true });
  assert.deepEqual(next(b, ['instagram'], { campaign: 'a' }), { at: at(29, 20), source: 'campaign', networks: ['instagram'] });
  assert.equal(next(b, ['instagram'], { campaign: 'b' }).at, at(29, 17, 30), 'its posts stand at fixed times, so it has none of its own');
  assert.equal(next(b, ['instagram']).at, at(29, 17, 30));
  const planned = camp('c', [post(at(30, 20)), post(at(31, 20))]);
  assert.equal(next(book([planned], TIMES, {}, { campaignTimes: true }), ['instagram'], { campaign: 'c' }).source, 'fixed', 'planned posts at a time he took away do not bring it back');
});

test('T-6.1: a campaign with a zone of its own reads the times in that zone', () => {
  const b = book([camp('ny', [], { timezone: 'America/New_York' })]);
  assert.equal(next(b, ['instagram'], { campaign: 'ny' }).at, at(29, 9, 0, 12, 2026, 'America/New_York'));
});

test('T-7.1: 09:00 stays 09:00 over the clock changes, 02:30 in the lost hour goes out right after', () => {
  const every = { instagram: { '09:00': ['sat', 'sun', 'mon'] } };
  for (const [from, dates] of [['2027-03-26T12:00:00Z', [[27, 8], [28, 7], [29, 7]]], ['2027-10-29T12:00:00Z', [[30, 7], [31, 8]]]]) {
    const b = slotBook([], { now: Date.parse(from), projectZone: Z, fixed: { times: every } });
    let after = null;
    for (const [d, utc] of dates) {
      const slot = b.next({ platforms: ['instagram'], after });
      const w = wallClock(Date.parse(slot.at), Z);
      assert.deepEqual([w.d, w.hh, w.mm, new Date(slot.at).getUTCHours()], [d, 9, 0, utc]);
      after = Date.parse(slot.at);
    }
  }
  const lost = slotBook([], { now: Date.parse('2027-03-27T20:00:00Z'), projectZone: Z, fixed: { times: { instagram: { '02:30': ['sun'] } } } }).next({ platforms: ['instagram'] });
  assert.equal(lost.at, '2027-03-28T01:30:00.000Z', '03:30, the clock jumped from 2 to 3');
});

test('B-1: the next date a time of day is free, on the days the network has it, within 14 days', () => {
  const b = book([camp('a', [post(at(29, 17, 30))])]);
  assert.equal(b.nextAt({ minute: 1050, platforms: ['instagram'], keep: ['instagram'] }), at(31, 17, 30), 'Thursday, not Wednesday');
  assert.equal(b.nextAt({ minute: 900, platforms: ['instagram'], keep: ['instagram'] }), at(29, 15), 'B-1.2: not one of his times');
  assert.equal(b.nextAt({ minute: 1054, platforms: ['instagram'], keep: ['instagram'] }), at(31, 17, 30), '17:34 means his 17:30, on its days');
  const full = Array.from({ length: 16 }, (_, i) => post(new Date(Date.parse(at(29, 15)) + i * 86_400_000).toISOString()));
  assert.equal(book([camp('a', full)]).nextAt({ minute: 900, platforms: ['instagram'] }), null, 'B-1.3');
});
