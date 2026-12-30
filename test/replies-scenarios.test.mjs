// The example states of "Replies to you" (.claude/ui-tests/fixtures/replies-scenarios.cjs) through a real
// server in mock mode, each in a temporary folder of its own: who waits, in which order, and what an
// answer meets when it goes out, is refused, stays unconfirmed, or finds the comment deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

// .claude/ is private and not in the public repository; only there may the example states be missing.
if (!fs.existsSync(new URL('../ops', import.meta.url))) {
  console.log('  skip - no example states here (public checkout), this test is site-only');
  process.exit(0);
}
const { SCENARIOS, boot } = createRequire(import.meta.url)('../.claude/ui-tests/fixtures/replies-scenarios.cjs');
let port = 18300 + (process.pid % 700);
const run = async (name, fn, opts = {}) => { const s = await boot(name, { port: port += 1, ...opts }); try { await fn(s, await s.api('GET', '/api/comments/inbox')); } finally { await s.stop(); assert.equal(fs.existsSync(s.ws), false, 'the folder is gone'); } };
const answer = (s, postId, commentId, extra = {}) => s.api('POST', '/api/comments/reply', { campaign: 'winter', postId, commentId, text: 'Yes, tomorrow at 8.', actor: 'owner', ...extra });
const mine = (o, id) => o.clients.find((c) => c.id === id).repliesWaiting;

// [name, waiting, first in the order]
const WAIT = { 'rep-three': [3, 'meta:p1:lea'], 'rep-radar-off': [3, 'meta:p1:lea'], 'rep-off': [0], 'rep-first': [0], 'rep-two': [3, 'meta:p1:lea'], 'rep-many': [214, 'meta:p1:lea'], 'rep-done': [0], 'rep-none': [0], 'rep-nonet': [3, 'meta:p1:hid'], 'rep-fail': [3, 'meta:p1:lea'], 'rep-half': [3, 'meta:p1:lea'], 'rep-gone': [3, 'meta:p1:lea'] };

test('every scenario has an expectation', () => { assert.deepEqual(Object.keys(WAIT).sort(), [...SCENARIOS].sort()); });

for (const [name, [waiting, first]] of Object.entries(WAIT)) {
  test(`${name}: ${waiting} wait, and the page and the menu say the same`, () => run(name, async (s, box) => {
    assert.equal(box.ok, true);
    assert.equal(box.waiting, waiting);
    assert.equal(box.enabled, name !== 'rep-off');
    if (first) assert.equal(box.order[0], first);
    const over = await s.api('GET', '/api/clients/overview');
    assert.equal(mine(over, 'alpenrad') || 0, waiting);
    assert.equal(mine(over, 'bergbaeckerei') || 0, name === 'rep-two' ? 2 : 0);
  }));
}

test('rep-nonet: a network that cannot be read is named, never counted as nobody', () => run('rep-nonet', async (s, box) => {
  assert.equal(box.sources.tiktok.ok, false);
  assert.equal(box.sources.linkedin.ok, false);
}));

test('rep-three: an answer goes out once and that person no longer waits', () => run('rep-three', async (s) => {
  assert.equal((await answer(s, 'p1', 'lea')).ok, true);
  const second = await answer(s, 'p1', 'lea');
  assert.equal(second.code, 'already_answered');
  const box = await s.api('GET', '/api/comments/inbox');
  assert.equal(box.waiting, 2);
  assert.equal(box.settled.find((x) => x.item.commentId === 'lea').reason, 'replied');
}));

for (const [name, post, id, code, waiting] of [['rep-fail', 'p1', 'lea', 'engine_failure', 3], ['rep-half', 'p2', 'marco', 'reply_unconfirmed', 3], ['rep-gone', 'p1', 'lea', 'target_gone', null]]) {
  test(`${name}: the answer meets ${code}`, () => run(name, async (s) => {
    const r = await answer(s, post, id);
    assert.equal(r.code, code);
    const box = await s.api('GET', '/api/comments/inbox');
    if (waiting != null) assert.equal(box.waiting, waiting, 'an answer that is not out settles nobody');
  }));
}

test('an answer given on the network keeps its own time', () => run('rep-three', async (s, box) => {
  const anna = box.settled.find((x) => x.item.commentId === 'anna');
  assert.equal(anna.reason, 'answered-on-platform');
  assert.ok(Date.parse(anna.at) - Date.parse(anna.answerAt) > 3600e3, `${anna.answerAt} is long before the check at ${anna.at}`);
}));

test('the example data is the same in Swiss German, without a sharp s', () => run('rep-three', async (s, box) => {
  const text = JSON.stringify(box);
  assert.match(text, /Habt ihr vor Neujahr noch einen Platz/);
  assert.doesNotMatch(text, /ß/);
}, { locale: 'de-CH' }));
