#!/usr/bin/env node
// test/slots-unchanged.test.mjs - with "Fixed posting times" switched off every slot is exactly what
// it was before the feature came. test/fixtures/slots-before.json holds the answers of lib/slots.mjs
// of develop 36bd98e (29.12.2026) for 160 made-up projects, written by this same file:
//   SLOTS_FROM=<that lib/slots.mjs> node test/slots-unchanged.test.mjs --write
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const FILE = new URL('./fixtures/slots-before.json', import.meta.url);
const { slotBook, planMoves } = await import(process.env.SLOTS_FROM ? pathToFileURL(process.env.SLOTS_FROM) : '../lib/slots.mjs');
const LANES = ['instagram', 'facebook', 'linkedin', 'x', 'youtube', 'mastodon'];
const ZONES = ['Europe/Zurich', 'America/New_York', 'UTC', 'Asia/Kolkata'];
const DAY = 86_400_000;

// A small fixed random generator (mulberry32), so every run builds the same projects.
function random(seed) {
  let a = seed;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function answers(seed, extra) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const some = (list) => list.filter(() => rnd() < 0.4);
  // Half of them around a clock change.
  const now = Date.parse(pick(['2026-11-19T12:00:00Z', '2026-12-29T08:10:00Z', '2027-03-26T11:00:00Z', '2026-10-23T17:40:00Z'])) + Math.floor(rnd() * 1440) * 60_000;
  const minutes = [pick([540, 545, 150]), pick([750, 1050]), pick([1020, 90])];
  const campaigns = ['a', 'b', 'c'].slice(0, 1 + Math.floor(rnd() * 3)).map((id) => ({
    id, active: rnd() < 0.85, internal: rnd() < 0.1, timezone: pick(['UTC', 'UTC', 'Europe/Zurich', 'America/New_York']),
    posts: Array.from({ length: Math.floor(rnd() * 22) }, (_, i) => ({
      id: `${id}${i}`, platforms: some(LANES), caption: `Post ${id}${i}`,
      scheduledAt: rnd() < 0.05 ? null : new Date(Math.floor(now / DAY) * DAY + Math.floor(rnd() * 40 - 18) * DAY + (rnd() < 0.85 ? pick(minutes) : Math.floor(rnd() * 1440)) * 60_000).toISOString(),
      status: pick(['planned', 'planned', 'planned', 'posted', 'scheduled']), approval: pick(['draft', 'approved', 'rejected']),
      executionMode: pick(['fully-scheduled', 'fully-scheduled', 'parked']),
      ...(rnd() < 0.1 ? { ytVideoId: 'v' } : {}), ...(rnd() < 0.05 ? { radarReplyTo: { url: 'u' } } : {}), ...(i && rnd() < 0.1 ? { xReplyTo: `${id}${i - 1}` } : {}),
    })),
  }));
  const settings = { now, projectZone: pick(ZONES), firstTime: pick(['09:00', '14:30']), postingTimes: pick(['repeated', 'repeated', 'all']), ...extra };
  const book = slotBook(campaigns, settings);
  const out = [];
  for (const campaign of [null, ...campaigns.map((c) => c.id)]) {
    const t = book.timesOf(campaign);
    out.push([t.source, t.times, t.weekdays && [...t.weekdays]]);
    for (const platforms of [[], ['instagram'], some(LANES)]) {
      const q = { campaign, platforms };
      const date = { y: new Date(now).getUTCFullYear(), m: new Date(now).getUTCMonth() + 1, d: new Date(now).getUTCDate() };
      out.push(book.next(q), book.next({ ...q, after: now + 3 * DAY }), book.next({ ...q, horizonDays: 4 }), book.slotsOf({ ...q, date, days: 9 }), book.slotsOf({ ...q, date, days: 9, strict: true }));
    }
  }
  const posts = campaigns.flatMap((c) => c.posts.filter(() => rnd() < 0.4).map((p) => ({ campaign: c.id, postId: p.id })));
  for (const how of [{ mode: 'next' }, { mode: 'next', forward: true }, { mode: 'days', days: 2 }, { mode: 'date', date: '2027-01-05' }]) out.push(planMoves(campaigns, posts, { ...how, ...settings }));
  out.push([...book.allClashes()]);
  return crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex').slice(0, 16);
}
const all = (extra) => Array.from({ length: 160 }, (_, i) => answers(i + 1, extra));

if (process.argv.includes('--write')) fs.writeFileSync(FILE, `${JSON.stringify(all({}))}\n`);
else {
  test('switched off, every answer is what it was before', () => {
    const before = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    assert.deepEqual(all({ fixed: null }), before);
    assert.deepEqual(all({}), before);
  });
  test('the comparison would see a change', () => {
    assert.notDeepEqual(all({ fixed: { times: {} } }), JSON.parse(fs.readFileSync(FILE, 'utf8')));
  });
}
