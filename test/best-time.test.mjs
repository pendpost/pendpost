#!/usr/bin/env node
// test/best-time.test.mjs - when a time may be suggested and when not (lib/best-time.mjs, pure).
// Rows B-1 to B-2.6 of docs/ux/s3-times-frame.md.
import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestTime, timeBin } from '../lib/best-time.mjs';

const now = Date.parse('2026-12-29T09:00:00Z');
const DAY = 86_400_000;
const WOBBLE = [1, 0.9, 1.1, 0.95, 1.05];
// `n` posts at `minute`, about `each` reactions, one a day from 8 days ago on.
const at = (minute, n, each, over = {}) => Array.from({ length: n }, (_, i) => ({ ms: now - (8 + i) * DAY, minute, type: 'image', reactions: Math.round(each * WOBBLE[i % 5]), ...over }));
const ask = (posts, over = {}) => suggestTime(posts, { network: 'instagram', now, readAt: now - DAY, ...over });

test('B-1: a time that did better, by how much, on how many posts', () => {
  const r = ask([...at(540, 14, 100), ...at(1050, 12, 160)]);
  assert.equal(r.minute, 1050); assert.equal(r.from, 12); assert.equal(r.posts, 26);
  assert.ok(r.ratio > 1.3 && r.ratio < 1.7, String(r.ratio));
  assert.equal(r.why, undefined);
});

test('silent, with the true reason, where most posts already go out at the better time', () => {
  assert.equal(ask([...at(1050, 30, 100), ...at(540, 10, 25)]).why, 'usual');
});

test('day-7 counts at one time only: the latest counts compare the two', () => {
  const r = ask([...at(540, 20, 100, { day7: 90 }), ...at(1050, 21, 100)]);
  assert.equal(r.why, 'even');
});

test('minutes around a time are one time, named by the minute used most', () => {
  assert.deepEqual([1050, 1052, 1064, 1066, 1439].map(timeBin), [1050, 1050, 1050, 1080, 0]);
  const r = ask([...at(540, 14, 100), ...at(1050, 6, 160), ...at(1055, 4, 160)]);
  assert.deepEqual([r.minute, r.from], [1050, 10]);
});

test('B-2: silent without numbers, with too few, at one time only, when nothing stands out', () => {
  assert.equal(ask([]).why, 'none');
  const few = ask(at(540, 3, 100));
  assert.deepEqual([few.why, few.posts, few.need], ['few', 3, 10]);
  assert.equal(ask([...at(540, 14, 100), ...at(1050, 9, 300)]).why, 'few', 'nine are not ten');
  assert.equal(ask(at(540, 25, 100)).why, 'one');
  assert.equal(ask([...at(540, 14, 100), ...at(1050, 14, 110)]).why, 'even');
  assert.equal(ask([...at(540, 14, 100), ...at(1050, 12, 160)], { need: 20 }).why, 'few', 'he asked for 20');
});

test('one lucky post is no advice', () => {
  const lucky = [...at(1050, 5, 80), ...at(1050, 4, 120), ...at(1050, 1, 9000)];
  assert.equal(ask([...at(540, 14, 100), ...lucky]).why, 'even');
});

test('posts without any reaction count', () => {
  const r = ask([...at(540, 12, 100), ...at(1050, 4, 400), ...at(1050, 8, 0)]);
  assert.notEqual(r.minute, 1050, 'most posts at 17:30 got nothing');
});

test('a format is compared with itself, and one with fewer than five posts is left out', () => {
  const r = ask([...at(540, 14, 40), ...at(1050, 14, 400, { type: 'reel' })]);
  assert.equal(r.why, 'even', 'reels get more at any time, that says nothing about 17:30');
  const four = ask([...at(540, 14, 40), ...at(1050, 8, 80), ...at(1050, 4, 900, { type: 'reel' })]);
  assert.deepEqual([four.why, four.by[1050].posts], ['few', 8]);
});

test('younger than 7 days and older than 90 days do not count', () => {
  const young = at(1050, 12, 160).map((p, i) => ({ ...p, ms: now - (i / 2) * DAY }));
  const old = at(1050, 12, 160).map((p, i) => ({ ...p, ms: now - (91 + i) * DAY }));
  assert.equal(ask([...at(540, 14, 100), ...young, ...old]).posts, 14);
});

test('day 7 is used for all posts or for none, never mixed', () => {
  const list = [...at(540, 14, 100, { day7: 50 }), ...at(1050, 12, 160)];
  assert.equal(ask(list).minute, 1050, 'not all have it: the latest counts of all');
  const all = [...at(540, 14, 300, { day7: 50 }), ...at(1050, 12, 160, { day7: 90 })];
  assert.equal(ask(all).minute, 1050, 'the old posts collected more since, at day 7 they had less');
  assert.equal(ask([...at(540, 14, 300, { day7: 50 }), ...at(1050, 12, 160, { day7: 90 }), ...at(1050, 5, 1)]).from, 12, 'enough with day 7: only those');
});

test('B-2.4 to B-2.6: no numbers there, billed, stale', () => {
  assert.equal(ask([], { network: 'telegram' }).why, 'no_numbers');
  assert.equal(ask([], { network: 'tiktok' }).why, 'no_numbers');
  const x = [...at(540, 14, 100), ...at(1050, 12, 160)];
  assert.equal(ask([], { network: 'x', billed: true, readAt: null }).why, 'billed');
  assert.equal(ask(x, { network: 'x', billed: true, readAt: now - 20 * DAY }).why, 'billed');
  assert.equal(ask(x, { network: 'x', billed: true }).minute, 1050, 'he had them read by hand yesterday');
  const stale = ask(x, { readAt: now - 15 * DAY });
  assert.deepEqual([stale.why, stale.since, stale.minute], ['stale', new Date(now - 15 * DAY).toISOString(), undefined]);
});
