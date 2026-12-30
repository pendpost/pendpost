#!/usr/bin/env node
// test/replies-one-answer.test.mjs - the faults of r1-repairs part C: one person gets one answer
// under every name a message has, one X post waits once, "maybe sent" does not expire, the same
// Radar answer is queued once, and a Google review changed after Done waits again.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-reply-rules-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'live';
const HOUR = 3600e3; const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
initMultiClient();
const ROOT = clientRoot('default');
fs.mkdirSync(path.join(ROOT, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c.json', active: true }] }));
fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'c.json'), JSON.stringify({ campaign: 'c', posts: [
  { id: 'ig', type: 'image', platforms: ['instagram'], status: 'posted', postedAt: ago(2 * DAY), igMediaId: 'IG1', caption: 'Last places before New Year' },
  { id: 'td', type: 'text', platforms: ['mastodon'], status: 'posted', postedAt: ago(3 * DAY), mastodonStatusId: 'm1', caption: 'Wax or oil in winter?' },
] }));

// The stub engine: answers what stub.json says and writes one line per spawn.
const STUB = path.join(WS, 'stub.mjs'); const LOG = path.join(WS, 'sent.log'); const SAY = path.join(WS, 'say.json');
fs.writeFileSync(STUB, `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const say = JSON.parse(fs.readFileSync(${JSON.stringify(SAY)}, 'utf8'));
if (say.envelope === 'dies') process.exit(1);
await new Promise((r) => setTimeout(r, say.wait || 0));
console.log(JSON.stringify(say.envelope || { ok: true, id: 'sent-1', results: [] }));
`);
const say = (envelope, wait = 0) => fs.writeFileSync(SAY, JSON.stringify({ envelope, wait }));
const sent = () => { try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').length; } catch { return 0; } };
const { envPath } = await import('../lib/util.mjs');
fs.writeFileSync(envPath(), Object.entries({ X: 1 }).map(([k, v]) => `${k}=${v}`).join('\n'));
for (const lane of ['META', 'MASTODON', 'GBP', 'X']) process.env[`PENDPOST_${lane}_ENGINE`] = STUB;

const { needsAnswer, waitingSince } = await import('../lib/reply-rules.mjs');
const { commentInbox, commentWatchState, commentKey, commentSweep, pruneSettled, reopenComment, resolveComment } = await import('../lib/comment-watch.mjs');
const W = await import('../lib/writes.mjs');
const { getConfig, setConfig } = await import('../lib/config.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const set = (commentWatch) => { const r = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { commentWatch } } }); assert.ok(r.ok, JSON.stringify(r)); };

const row = (commentId, h, x = {}) => ({ kind: 'comment', lane: 'mastodon', platform: 'mastodon', campaign: 'c', postId: 'td', commentId, author: `a-${commentId}`, text: `t-${commentId}`, ts: ago(h * HOUR), foundAt: ago(h * HOUR - 60e3), ...x });
const LIST = () => [
  row('young', 1), row('old', 30), row('shared', 40, { kind: 'repost' }),
  row('ig1', 20, { lane: 'meta', platform: 'instagram', postId: 'ig' }),
  row('rev', 25, { kind: 'review', lane: 'gbp', platform: 'gbp', campaign: null, postId: null, rating: 4 }),
  row('zap', 26, { kind: 'zap', lane: 'nostr', platform: 'nostr', campaign: null, postId: null }),
  row('xm', 5, { kind: 'event', eventType: 'mention', lane: 'x', platform: 'x', campaign: null, postId: null }),
  row('xl', 6, { kind: 'event', eventType: 'reaction', lane: 'x', platform: 'x', campaign: null, postId: null }),
  row('rad', 3, { kind: 'radar-reply', lane: 'reddit', platform: 'reddit', campaign: null, postId: null }),
];
const seed = (items = LIST()) => { const st = loadState(); st.comments = { items, seen: [], sources: {}, lastSweep: ago(HOUR) }; saveState(); fs.rmSync(path.join(ROOT, 'answers.json'), { force: true }); fs.rmSync(LOG, { force: true }); say(null); };
const reply = (commentId, text = 'Yes, from 9.', x = {}) => W.replyToComment({ campaign: 'c', postId: 'td', commentId, text, actor: 'owner', ...x });
const listed = (id) => commentInbox().order.some((k) => k.endsWith(`:${id}`));
const settled = (id) => commentInbox().settled.find((s) => s.key.endsWith(`:${id}`));


const reads = { readComments: async () => ({ ok: true, items: [] }), readMentions: async () => ({ ok: true, items: [] }), readRadarReplies: async () => ({ items: [], sources: {} }), readReviews: async () => null, readEvents: async () => [] };
const sweep = (x = {}) => commentSweep({ force: true, ...reads, ...x });
const LOST = { ok: false, code: 'reply_unconfirmed', error: 'socket hang up' };
const age = (days) => { const f = path.join(ROOT, 'answers.json'); const a = JSON.parse(fs.readFileSync(f, 'utf8')); for (const k of Object.keys(a)) a[k].at = ago(days * DAY); fs.writeFileSync(f, JSON.stringify(a)); };

try {
  set({ enabled: true, windowDays: 30 });

  // ---- 10. after "maybe sent" every further text is held back ----
  seed([row('m1', 2)]); say(LOST);
  ok((await reply('m1')).code === 'reply_unconfirmed' && sent() === 1, 'the platform did not confirm the first answer');
  say(null);
  ok((await reply('m1', 'A different second text.')).code === 'reply_unconfirmed' && sent() === 1, 'a different second text is held back (it already was)');
  // The same message under another name: first a mention, then a check places it under the post.
  seed([row('m2', 2, { kind: 'mention', campaign: null, postId: null })]);
  const store = path.join(ROOT, 'answers.json');
  fs.writeFileSync(store, JSON.stringify({ 'mastodon::m2': { at: ago(HOUR), text: 'Yes.', actor: 'owner', maybe: true } }));
  await sweep({ readComments: async (t) => (t.platform === 'mastodon' ? { ok: true, items: [{ commentId: 'm2', author: 'ann', text: 'open?', ts: ago(2 * HOUR) }] } : { ok: true, items: [] }) });
  const moved = commentInbox().posts.flatMap((p) => p.comments).find((i) => i.key === 'mastodon:td:m2');
  ok(moved && moved.unconfirmed && moved.unconfirmed.text === 'Yes.', 'placed under the post, the row still says that an answer may be out');
  ok((await reply('m2', 'Another text.')).code === 'reply_unconfirmed' && sent() === 0, 'and a second text is held back under the new name too');
  ok((await reply('m2', 'Another text.', { again: true })).ok && sent() === 1, '"Not there, send again" sends');
  ok((await reply('m2', 'Another text.', { again: true })).code === 'already_answered' && sent() === 1, 'and closes the question under both names');
  ok(Object.keys(JSON.parse(fs.readFileSync(store, 'utf8'))).length === 1, 'one message, one entry');
  // While an answer is on its way under the new name, the row does not call it "maybe sent".
  seed([row('m6', 2)]); fs.writeFileSync(store, JSON.stringify({ 'mastodon::m6': { at: ago(HOUR), text: 'Yes.', actor: 'owner', maybe: true } }));
  say(null, 400); const going = reply('m6', 'New.', { again: true }); await new Promise((r) => setTimeout(r, 150));
  ok(!commentInbox().posts[0].comments[0].unconfirmed, 'on its way is not "maybe sent"'); await going; say(null);
  // A deleted comment takes our unconfirmed words with it.
  seed([row('m7', 2)]); say(LOST); await reply('m7'); say(null); resolveComment({ key: 'mastodon:td:m7', reason: 'deleted' });
  ok(!fs.readFileSync(store, 'utf8').includes('from 9'), 'the comment was deleted: the open question goes too');
  // Two posts are two threads: the same id under another post is somebody else's question.
  seed([row('m3', 2)]);
  fs.writeFileSync(store, JSON.stringify({ 'mastodon:other:m3': { at: ago(HOUR), text: 'Yes.', actor: 'owner', maybe: true } }));
  ok((await reply('m3')).ok && sent() === 1, 'an open question under another post holds nothing back here');

  // ---- 12. one X post reported twice is one person ----
  const ev = (eventId, type, x = {}) => ({ eventId, type, platform: 'x', clientId: 'default', postId: null, externalPostId: 'tw1', author: { id: 'u1', handle: 'ann' }, text: 'open on Sunday?', reaction: null, parentId: null, permalink: null, ts: ago(HOUR), ...x });
  const pair = [ev('e-mention', 'mention'), ev('e-comment', 'comment')];
  const events = [...pair, ev('e-like', 'reaction'), ev('e-other', 'mention', { externalPostId: 'tw2' }), ev('e-dm1', 'message', { externalPostId: null }), ev('e-dm2', 'message', { externalPostId: null })];
  const withStore = (list) => { const st = loadState(); st.inboundEvents = list; saveState(); };
  seed([]); withStore(events);
  await sweep({ readEvents: async () => events });
  ok(commentInbox().waiting === 4, `one post counts once, another post and two messages each for themselves: ${commentInbox().order}`);
  ok((await W.replyToInboundEvent({ eventId: 'e-comment', text: 'Yes, from 9.', actor: 'owner' })).ok && commentInbox().waiting === 3, 'answered under the name that is not listed: the row leaves');
  ok((await W.replyToInboundEvent({ eventId: 'e-mention', text: 'Yes, from 9.', actor: 'owner' })).code === 'already_answered' && sent() === 1, 'the other name cannot send it again');
  await sweep({ readEvents: async () => events });
  ok(commentInbox().waiting === 3, 'the next check does not bring it back under the other name');
  // The event store keeps only the newest: the other name is known without its event.
  const [em, ec] = pair; let n;
  seed([]); withStore([em]); await sweep({ readEvents: async () => [em] });
  await W.replyToInboundEvent({ eventId: 'e-mention', text: 'Yes.', actor: 'owner' });
  withStore([ec]); await sweep({ readEvents: async () => [ec] });
  ok(commentInbox().waiting === 0, 'answered, its event gone, the other one reported: nobody waits');
  ok((await W.replyToInboundEvent({ eventId: 'e-comment', text: 'Yes.', actor: 'owner' })).code === 'already_answered' && sent() === 1, 'and nothing goes out twice');
  seed([]); withStore(pair); await sweep({ readEvents: async () => pair }); say(LOST);
  await W.replyToInboundEvent({ eventId: 'e-comment', text: 'Yes.', actor: 'owner' }); say(null);
  withStore([em]); await sweep({ readEvents: async () => [em] }); n = sent();
  ok(commentInbox().elsewhere[0].unconfirmed && (await W.replyToInboundEvent({ eventId: 'e-mention', text: 'Other.', actor: 'owner' })).code === 'reply_unconfirmed' && sent() === n, '"maybe sent" under the gone name still holds');
  seed([]); withStore([em]); await sweep({ readEvents: async () => [em] });
  withStore([ec]); await sweep({ readEvents: async () => [ec] });
  ok(commentInbox().order.join() === 'x::e-mention', 'the listed row stays the only one when its event is gone');
  resolveComment({ key: 'x::e-mention' }); await sweep({ readEvents: async () => [ec] });
  ok(commentInbox().waiting === 0, 'done stays done under the other name');
  reopenComment({ key: 'x::e-mention' }); await sweep({ readEvents: async () => [ec] });
  ok(commentInbox().waiting === 1, 'and Undo brings the person back for good');
  withStore(pair);
  seed([row('e-mention', 5, { kind: 'event', eventType: 'mention', lane: 'x', platform: 'x', campaign: null, postId: null }), row('e-comment', 5, { kind: 'event', eventType: 'comment', lane: 'x', platform: 'x', campaign: null, postId: null })]);
  resolveComment({ keys: ['x::e-mention', 'x::e-comment'] }); reopenComment({ key: 'x::e-mention' });
  await sweep({ readEvents: async () => pair });
  ok(commentInbox().waiting === 1, 'both names done by an agent, one brought back: the person waits');
  // Both rows are on the list from an older build, and later reports keep the row that is there.
  const xrow = (id) => row(id, 5, { kind: 'event', eventType: 'mention', lane: 'x', platform: 'x', campaign: null, postId: null });
  seed([xrow('e-comment'), xrow('e-mention')]);
  await sweep({ readEvents: async () => pair });
  ok(commentInbox().waiting === 1, 'two rows of an older check become one');
  seed([xrow('e-comment')]);
  await sweep({ readEvents: async () => pair });
  ok(commentInbox().order.join() === 'x::e-comment', 'the row that is already there keeps its key');
  say(LOST);
  await W.replyToInboundEvent({ eventId: 'e-mention', text: 'Yes.', actor: 'owner' });
  ok(commentInbox().elsewhere[0].unconfirmed?.text === 'Yes.', 'the row says "maybe sent" whichever name was answered');
  say(null);
  ok((await W.replyToInboundEvent({ eventId: 'e-comment', text: 'Other words.', actor: 'owner' })).code === 'reply_unconfirmed', 'and holds a second text back');

  // ---- 13. "maybe sent" does not expire ----
  seed([row('m4', 2)]); say(LOST); await reply('m4'); say(null);
  age(20); pruneSettled();
  ok(commentInbox().posts[0].comments[0].unconfirmed && (await reply('m4', 'Second text')).code === 'reply_unconfirmed', 'after 20 days the question is still open and nothing goes out twice');
  seed([row('m5', 2)]); await reply('m5'); age(20); pruneSettled();
  ok(!fs.readFileSync(store, 'utf8').includes('from 9'), 'a confirmed answer still leaves the file after 14 days');

  // ---- 14. a Google review changed after Done ----
  const review = (ts, text) => async () => ({ ok: true, items: [{ commentId: 'accounts/1/locations/2/reviews/r1', author: 'Ann', text, rating: 2, ts, reply: null }] });
  const [first, later] = [ago(3 * DAY), ago(HOUR)];
  seed([]);
  await sweep({ readReviews: review(first, 'Slow.') });
  const key = commentInbox().order[0];
  resolveComment({ key });
  await sweep({ readReviews: review(first, 'Slow.') });
  ok(commentInbox().waiting === 0, 'an unchanged review stays done');
  // Changed before he clicked Done, but after the check he was looking at.
  await sweep({ readReviews: review(later, 'Slow, and rude.') });
  ok(commentInbox().waiting === 1 && commentInbox().elsewhere[0].text === 'Slow, and rude.' && !commentInbox().settled.length, 'a changed review waits again with its new words and is no longer under "done"');
  resolveComment({ key });
  await sweep({ readReviews: review(later, 'Slow, and rude.') });
  ok(commentInbox().waiting === 0, 'done again, it stays done');

  // Google's clock is ahead of this computer's: done stays done.
  seed([]); const ahead = new Date(Date.now() + HOUR).toISOString();
  await sweep({ readReviews: review(ahead, 'Slow.') }); resolveComment({ key }); await sweep({ readReviews: review(ahead, 'Slow.') });
  ok(commentInbox().waiting === 0, 'a slow computer clock does not bring a review back');

  // ---- 11. the same Radar answer is queued once ----
  const { createCampaign, queueRadarReply } = W;
  await createCampaign({ id: 'rad', note: 'n', timezone: 'UTC', actor: 'owner' });
  const queue = (x = {}) => queueRadarReply({ campaign: 'rad', signalUrl: 'https://reddit.com/r/x/comments/a/b', source: 'reddit', externalId: 't3_a', text: 'Wax works in winter.', actor: 'agent:radar', confirm: true, ...x });
  const { loadPlanStore } = await import('../lib/plans.mjs');
  const posts = () => loadPlanStore().campaigns.find((c) => c.id === 'rad').posts;
  const many = await Promise.all([queue(), queue(), queue()]);
  ok(many.every((r) => r.ok && r.postId === many[0].postId) && posts().length === 1, 'three times at once: one post waits in Approvals, and every caller learns which');
  ok(many.filter((r) => r.already).length === 2, 'the repeats say so');
  ok((await queue({ text: 'Oil needs a day to dry.' })).postId !== many[0].postId && posts().length === 2, 'other words are another answer to choose from');
  ok((await queue({ externalId: 't3_b', signalUrl: 'https://reddit.com/r/x/comments/c/d' })).ok && posts().length === 3, 'the same words in another thread are their own post');
  await W.rejectPost({ campaign: 'rad', postId: many[0].postId, actor: 'owner', note: 'no' });
  ok((await queue()).ok && posts().length === 4, 'after a rejection it can be queued again');

  // One that will not be tried again is not "on its way".
  const file = path.join(ROOT, loadPlanStore().campaigns.find((c) => c.id === 'rad').path);
  const edit = (id, x) => { const plan = JSON.parse(fs.readFileSync(file, 'utf8')); Object.assign(plan.posts.find((p) => p.id === id), x); fs.writeFileSync(file, JSON.stringify(plan)); };
  const again = await queue();
  edit(again.postId, { approval: 'approved', publishHold: { at: ago(HOUR), reason: 'x' }, attempts: [{ ts: ago(HOUR), platform: 'reddit', action: 'publish', ok: false }] });
  const fresh = await queue();
  ok(again.already && fresh.ok && !fresh.already && fresh.postId !== again.postId, 'after a failure that is not retried it can be queued again');
  edit(fresh.postId, { status: 'posted', postedAt: ago(HOUR), redditPostId: 't1_z' });
  ok((await queue()).code === 'already_answered', 'once it is out, the same words are refused');
  // The Studio and an agent's own process at the same moment.
  const { spawn } = await import('node:child_process');
  const code = `const { initMultiClient } = await import('./lib/multi-client.mjs'); initMultiClient(); const { queueRadarReply } = await import('./lib/writes.mjs'); while (Date.now() < ${Date.now() + 2500}); console.log(JSON.stringify(await queueRadarReply({ campaign: 'rad', signalUrl: 'https://reddit.com/r/x/comments/e/f', source: 'reddit', externalId: 't3_two', text: 'Wax works.', actor: 'agent:radar', confirm: true }))); process.exit(0);`;
  const run = () => new Promise((r) => { let out = ''; const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env }); p.stdout.on('data', (d) => { out += d; }); p.on('close', () => r(JSON.parse(out.trim().split('\n').pop()))); });
  const two = await Promise.all([run(), run()]);
  ok(two[0].postId === two[1].postId && two.filter((r) => r.already).length === 1, `two processes at once make one post (${JSON.stringify(two.map((r) => [r.postId, r.already]))})`);

  console.log(`[replies-one-answer] OK (${pass} assertions).`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
process.exit(0);
