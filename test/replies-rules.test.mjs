#!/usr/bin/env node
// test/replies-rules.test.mjs - who waits for an answer, and nobody gets two (docs/ux/replies-frame.md:
// F-1.1, F-1.2, F-3, F-5, U-1, U-1.1, U-4 to U-4.5, A-1 to A-2.5, A-4, A-5, A-7).
// Temp workspace; the answer engines are replaced by one stub script that counts what it "sent".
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

try {
  // ---- who waits (U-1.1) ----
  for (const [k, w] of [['comment', 1], ['reply', 1], ['mention', 1], ['quote', 1], ['review', 1], ['radar-reply', 1], ['repost', 0], ['zap', 0]]) ok(needsAnswer({ kind: k }) === Boolean(w), `${k} ${w ? 'waits' : 'does not wait'}`);
  ok(needsAnswer({ kind: 'event', eventType: 'mention' }) && !needsAnswer({ kind: 'event', eventType: 'reaction' }) && !needsAnswer({ kind: 'event', eventType: 'follow' }), 'an X mention waits, a like and a follow do not');
  ok(needsAnswer({}) && !needsAnswer(null), 'an item from an older build without a kind is a comment');
  ok(waitingSince({ ts: '2099-01-01T00:00:00Z', foundAt: '2026-12-01T00:00:00Z' }) === Date.parse('2026-12-01T00:00:00Z'), 'a time in the future counts from when we saw it');

  // ---- off, then on (F-1.2) ----
  seed();
  let box = commentInbox();
  ok(box.enabled === false && box.waiting === 0 && box.order.length === 0, 'checking is off: nobody waits, whatever an earlier check left');
  ok(W.clientsOverview().clients[0].repliesWaiting === 0, 'project menu: no number while checking is off');
  set({ enabled: true });
  box = commentInbox();
  ok(box.waiting === 6 && box.order.map((k) => k.split(':').pop()).join() === 'old,rev,ig1,xm,rad,young', `longest first, reposts, zaps and likes left out: ${box.order}`);
  ok(getConfig().posting.radar?.enabled !== true, 'all of this with Radar off (F-1.1)');
  ok(W.clientsOverview().clients[0].repliesWaiting === 6, 'project menu: the same number (F-3)');
  const atPosts = box.posts.reduce((n, g) => n + g.waiting, 0);
  ok(atPosts === 3 && atPosts < box.waiting, 'the numbers at the posts add up to less: a review, a mention and an answer to Radar belong to no post');
  ok(box.posts.every((g) => g.waiting === g.comments.filter((c) => c.needsAnswer).length) && box.elsewhere.every((i) => typeof i.needsAnswer === 'boolean' && i.waitingSince), 'every item says whether it waits and since when (F-5)');

  // ---- answered from here (U-4, A-1) ----
  let r = await reply('old');
  ok(r.ok && sent() === 1 && !listed('old'), 'an answer takes the comment off the list in the engine');
  ok(settled('old').reason === 'replied' && settled('old').answer === 'Yes, from 9.' && settled('old').item.text === 't-old', 'and it stands under answered, with the text of both');
  r = await reply('old');
  ok(r.code === 'already_answered' && sent() === 1, 'the same answer again: refused, nothing sent');
  r = await reply('old', 'One more thing: bring the key.');
  ok(r.ok && sent() === 2, 'a second, different answer is possible');
  ok(reopenComment({ key: 'mastodon:td:old' }).code === 'not_found', 'an answered one cannot be brought back');

  // ---- double click and a second tab ----
  seed(); say(null, 300);
  const both = await Promise.all([reply('old'), reply('old')]);
  ok(both.filter((x) => x.ok).length === 1 && both.some((x) => x.code === 'answer_in_flight') && sent() === 1, 'two clicks at once: one answer');

  // ---- an agent (U-4.5, A-7) ----
  seed();
  r = await reply('old', 'Hi', { actor: 'agent:claude' });
  ok(r.code === 'needs_confirm' && sent() === 0 && listed('old'), 'an agent without confirm: refused, still waiting');
  r = await reply('old', 'Hi', { actor: 'agent:claude', confirm: true });
  ok(r.ok && settled('old').actor === 'agent:claude', 'with confirm: sent, and the entry names the agent');

  // ---- refused (A-2) ----
  seed(); say({ ok: false, error: 'HTTP 429 rate limited' });
  r = await reply('old');
  ok(r.code === 'engine_failure' && listed('old'), 'a refusal is a failure and the person still waits');
  say(null); r = await reply('old');
  ok(r.ok && sent() === 2, 'trying again after a refusal sends it');

  // ---- maybe sent (A-2.1) ----
  for (const error of ['request timed out after 30000ms', 'read ECONNRESET', 'socket hang up', 'HTTP 504 Gateway Timeout']) {
    seed(); say({ ok: false, error });
    r = await reply('old');
    ok(r.code === 'reply_unconfirmed', `${error}: maybe sent, never "failed"`);
  }
  seed(); say('dies');
  r = await reply('old');
  ok(r.code === 'reply_unconfirmed' && sent() === 1, 'an engine that ends without a word: maybe sent');
  for (const error of ['HTTP 500', 'HTTP 503 Service Unavailable', 'fetch failed', 'terminated', 'create tweet returned no id: {}']) ok(W.answerRefusal({ error }).code === 'reply_unconfirmed', `${error}: maybe sent`);
  for (const error of ['fetch failed: ENOTFOUND graph.example', 'X could not reach X to renew access: fetch failed', 'Validation failed: Text character limit of 500 exceeded']) ok(W.answerRefusal({ error }).code === 'engine_failure', `${error}: failed`);
  ok(W.noReplyEnvelope({ code: 'ENOENT' }, '', 'x').code === 'engine_failure', 'an engine that never started sent nothing: failed');
  seed(); say({ ok: false, error: 'socket hang up' }); await reply('old');
  ok(W.answerRefusal({ error: 'connect ECONNREFUSED 1.2.3.4:443' }).code === 'engine_failure', 'a connection that never opened carried nothing: failed');
  ok(listed('old') && commentInbox().posts.flatMap((g) => g.comments).find((c) => c.commentId === 'old').unconfirmed.text === 'Yes, from 9.', 'it stays on the list and carries the text that may be out');
  say(null); const before = sent();
  r = await reply('old');
  ok(r.code === 'reply_unconfirmed' && sent() === before, 'sending again is refused');
  r = await reply('old', 'Another text', { actor: 'agent:claude', confirm: true });
  ok(r.code === 'reply_unconfirmed' && sent() === before, 'an agent with another text is refused too');
  resolveComment({ key: 'mastodon:td:old', reason: 'replied', actor: 'owner' });
  ok(!listed('old') && settled('old').answer === 'Yes, from 9.', '"It is there": answered, with that text');
  r = await reply('old');
  ok(r.code === 'already_answered' && sent() === before, 'and it cannot go out once more after that');
  seed(); say({ ok: false, error: 'socket hang up' }); await reply('old'); say(null);
  r = await reply('old', 'Yes, from 9.', { again: true });
  ok(r.ok && sent() === 2 && !listed('old'), '"Not there, send again" sends it');
  r = await reply('old', 'Yes, from 9.', { again: true });
  ok(r.code === 'already_answered' && sent() === 2, 'the same button in a second tab: nothing goes out, the first one was confirmed');
  seed(); say(null); await reply('old'); say({ ok: false, error: 'HTTP 429 rate limited' });
  await reply('old', 'And one more.'); say(null);
  ok((await reply('old')).code === 'already_answered' && sent() === 2, 'a refused second answer does not make the first one forgotten');

  // ---- pendpost dies on the way, and a second pendpost process ----
  const { spawn } = await import('node:child_process');
  const other = (text, x = {}) => new Promise((done) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', `
      const { initMultiClient } = await import(${JSON.stringify(new URL('../lib/multi-client.mjs', import.meta.url).href)}); initMultiClient();
      const W = await import(${JSON.stringify(new URL('../lib/writes.mjs', import.meta.url).href)});
      const r = await W.replyToComment(${JSON.stringify({ campaign: 'c', postId: 'td', commentId: 'old', text, actor: 'owner', ...x })});
      console.log('RESULT ' + JSON.stringify(r));`], { env: process.env });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', () => { const m = out.match(/RESULT (.*)/); done(m ? JSON.parse(m[1]) : { died: true, out }); });
    if (x.kill) { const t = setInterval(() => { if (sent() === 1) { clearInterval(t); p.kill('SIGKILL'); } }, 20); }
  });
  seed(); say(null, 1500);
  ok((await other('Yes, from 9.', { kill: true })).died === true && sent() === 1, 'pendpost is killed while the answer is on its way');
  say(null);
  r = await reply('old');
  ok(r.code === 'reply_unconfirmed' && sent() === 1 && listed('old'), 'after that nobody knows, so nothing is sent again without a look');
  seed(); say(null, 1200);
  const [mine, theirs] = await Promise.all([reply('old'), new Promise((d) => { setTimeout(d, 400); }).then(() => other('Yes, from 9.'))]);
  ok(mine.ok && theirs.code === 'answer_in_flight' && sent() === 1, `two pendpost processes at once: one answer (${theirs.code || theirs.out})`);
  say(null);
  ok((await other('Yes, from 9.')).code === 'already_answered' && sent() === 1, 'and the other process knows it afterwards');
  seed(); fs.mkdirSync(path.join(ROOT, 'answers.json'));
  r = await reply('old');
  ok(r.code === 'engine_failure' && sent() === 0 && /nothing was sent/.test(r.message), 'when it cannot be written down first, nothing goes out');
  fs.rmdirSync(path.join(ROOT, 'answers.json'));
  fs.writeFileSync(path.join(ROOT, 'answers.json'), '{ broken');
  ok((await reply('old')).ok, 'a ledger broken by hand is put aside');

  // the next check settles it where the platform proves it was us
  seed([row('igq', 20, { lane: 'meta', platform: 'instagram', postId: 'ig' })]); say({ ok: false, error: 'socket hang up' });
  await W.replyToComment({ campaign: 'c', postId: 'ig', commentId: 'igq', text: 'Yes!', actor: 'agent:claude', confirm: true });
  fs.appendFileSync(envPath(), '\nMETA_IG_USER_ID=777\n');
  const sweep = (items) => commentSweep({ force: true, readComments: async ({ postId }) => ({ ok: true, items: postId === 'ig' ? items : [] }), readRadarReplies: async () => ({ items: [] }), readMentions: async () => ({ ok: true, items: [] }), readReviews: async () => null, readEvents: async () => [] });
  await sweep([{ commentId: 'igq', author: 'x', text: 'q', ts: ago(20 * HOUR) }]);
  ok(commentInbox().posts[0].comments[0].unconfirmed, 'a check that does not find the answer leaves the question open');
  await sweep([{ commentId: 'igq', author: 'x', text: 'q', ts: ago(20 * HOUR) }, { commentId: 'mine', authorId: '777', author: 'us', text: 'Yes!', ts: ago(0), parentId: 'igq' }]);
  ok(!listed('igq') && settled('igq').actor === 'agent:claude' && settled('igq').answer === 'Yes!' && settled('igq').item.text === 'q', 'the check that finds it settles it, for whoever sent it');

  // the owner answered in their own words while the agent's answer was in doubt
  seed([row('igq', 20, { lane: 'meta', platform: 'instagram', postId: 'ig' })]); say({ ok: false, error: 'socket hang up' });
  await W.replyToComment({ campaign: 'c', postId: 'ig', commentId: 'igq', text: 'Yes!', actor: 'agent:claude', confirm: true }); say(null);
  await sweep([{ commentId: 'igq', author: 'x', text: 'q', ts: ago(20 * HOUR) }, { commentId: 'mine2', authorId: '777', author: 'us', text: 'No, sorry.', ts: ago(0), parentId: 'igq' }]);
  ok(settled('igq').actor === 'owner' && settled('igq').answer === 'No, sorry.' && settled('igq').reason === 'answered-on-platform', 'other words on the network are the owner\'s, not the agent\'s');

  // ---- handled before the first check (nothing is on a list yet) ----
  for (const act of ['answer', 'hide', 'like']) {
    seed([]); set({ likeAnswers: true });
    const at = { campaign: 'c', postId: act === 'hide' ? 'ig' : 'td', commentId: 'early', actor: 'owner' };
    r = act === 'answer' ? await W.replyToComment({ ...at, text: 'Hi' }) : act === 'hide' ? await W.moderateComment({ ...at, action: 'hide', confirm: true }) : await W.reactToPost({ ...at, reaction: 'favourite' });
    ok(r.ok, `${act}: done on the post`);
    await commentSweep({ force: true, readComments: async ({ postId }) => ({ ok: true, items: postId === at.postId ? [{ commentId: 'early', author: 'x', text: 'q', ts: ago(HOUR) }] : [] }), readRadarReplies: async () => ({ items: [] }), readMentions: async () => ({ ok: true, items: [] }), readReviews: async () => null, readEvents: async () => [] });
    ok(!listed('early'), `${act}: the first check does not bring it in as waiting`);
  }
  set({ likeAnswers: false });

  // ---- gone (A-2.2) ----
  seed(); say({ ok: false, error: 'Mastodon 404: Record not found' });
  r = await reply('old');
  ok(r.code === 'target_gone' && commentInbox().posts.flatMap((g) => g.comments).find((c) => c.commentId === 'old').gone === true, 'a deleted comment has its own code');

  // ---- the list cannot be written after a sent answer (A-2.5) ----
  seed();
  Object.defineProperty(loadState().comments, 'seen', { configurable: true, get() { throw new Error('disk full'); } });
  r = await reply('old');
  ok(r.ok, 'sent stays sent when the list cannot be updated');

  // ---- done and back (U-4.3) ----
  seed();
  resolveComment({ key: 'mastodon:td:old', actor: 'owner' });
  ok(!listed('old') && settled('old').reason === 'dismissed', 'done: off the list, kept with its text');
  ok(reopenComment({ key: 'mastodon:td:old' }).reopened === true && listed('old') && !settled('old') && commentInbox().order[0] === 'mastodon:td:old', 'brought back: waits again, at its old place');
  resolveComment({ key: 'mastodon:td:old', actor: 'owner' });
  await sweep([]);
  ok(!listed('old'), 'done stays done after the next check');

  // ---- 14 days, and in no copy ----
  loadState().comments.settled[0].at = ago(13.9 * DAY); saveState();
  ok(settled('old'), 'still there after 13.9 days');
  const { snapshotProject } = await import('../lib/project-copy.mjs');
  ok(!JSON.stringify(snapshotProject({ id: 'default', displayName: 'Default', status: 'active' })).includes('t-old'), 'what other people wrote is in no export and no backup');
  loadState().comments.settled[0].at = ago(14.01 * DAY); saveState();
  ok(!settled('old') && reopenComment({ key: 'mastodon:td:old' }).code === 'not_found', 'after 14 days it is not shown and cannot come back');
  set({ enabled: false });
  await commentSweep({});
  ok(!JSON.stringify(loadState()).includes('t-old'), 'and gone from the file, also while checking is off');
  ok(loadState().comments.seen.some((s) => s.key === 'mastodon:td:old'), 'only the key stays, so it does not come back');
  set({ enabled: true });

  // ---- a like (U-4.2) ----
  seed();
  r = await W.reactToPost({ campaign: 'c', postId: 'td', commentId: 'old', reaction: 'favourite', actor: 'owner' });
  ok(r.ok && listed('old'), 'a like is no answer');
  set({ likeAnswers: true });
  ok(getConfig().posting.commentWatch.enabled === true, 'the like setting leaves its neighbours alone');
  await W.reactToPost({ campaign: 'c', postId: 'td', commentId: 'old', reaction: 'favourite', actor: 'owner' });
  ok(!listed('old') && settled('old').reason === 'liked', 'unless the owner says so');
  ok(reopenComment({ key: 'mastodon:td:old' }).reopened, 'and it can be brought back');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { commentWatch: { likeAnswers: 'yes' } } } }).ok !== true, 'the setting takes only on and off');

  // ---- a review and an X event leave the list in the engine (A-4) ----
  seed();
  r = await W.replyToReview({ reviewId: 'rev', text: 'Thank you!', actor: 'owner' });
  ok(r.ok && !listed('rev') && settled('rev').answer === 'Thank you!', 'an answered review');
  loadState().inboundEvents = [{ eventId: 'xm', type: 'mention', platform: 'x', externalPostId: '9', author: { id: '1' } }];
  r = await W.replyToInboundEvent({ eventId: 'xm', text: 'Hello', actor: 'agent:claude', confirm: true });
  ok(r.ok && !listed('xm') && settled('xm').actor === 'agent:claude', 'an answered X event');
  seed(); await W.replyToReview({ reviewId: 'rev', text: '', actor: 'owner' });
  ok(listed('rev'), 'taking an answer back settles nothing');

  // ---- hidden and deleted (A-6) ----
  seed();
  const mod = (action, confirm) => W.moderateComment({ campaign: 'c', postId: 'ig', commentId: 'ig1', action, actor: 'owner', confirm });
  await mod('delete');
  ok(listed('ig1') && sent() === 0, 'delete without a confirm does nothing');
  await mod('delete', true);
  ok(!listed('ig1') && !JSON.stringify(loadState().comments.settled || []).includes('t-ig1'), 'a deleted comment leaves the list and its text is not kept');
  ok(commentKey({ lane: 'gbp', commentId: 'rev' }) === 'gbp::rev' && commentWatchState().items.length > 0 && pruneSettled() === 0, 'keys stay as they were');
  seed(); resolveComment({ key: 'meta:ig:ig1', actor: 'owner' });
  await mod('delete', true);
  ok(!JSON.stringify(loadState().comments).includes('t-ig1') && reopenComment({ key: 'meta:ig:ig1' }).code === 'not_found', 'done first and deleted later: its text goes too, and it cannot come back');

  // ---- a list edited by hand ----
  seed([null, ...LIST(), 'x']); loadState().comments.seen = [null]; loadState().comments.settled = [null];
  ok(commentInbox().waiting === 6 && resolveComment({ key: 'mastodon:td:old' }).ok && !listed('old'), 'broken rows are left out');

  // ---- many at once, and back ----
  seed(Array.from({ length: 20000 }, (_, i) => row(`n${i}`, i % 300)));
  const many = Array.from({ length: 2000 }, (_, i) => `mastodon:td:n${i}`);
  const t0 = Date.now();
  ok(resolveComment({ keys: many }).removed === 2000 && commentInbox().waiting === 18000, '2,000 of 20,000 done in one call');
  ok(reopenComment({ keys: many }).reopened === 2000 && commentInbox().waiting === 20000, 'and its Undo brings back every one');
  ok(Date.now() - t0 < 3000, `quickly (${Date.now() - t0} ms)`);
  seed();
  const two = ['mastodon:td:old', 'mastodon:td:young'];
  ok(resolveComment({ keys: two }).removed === 2 && !listed('old') && !listed('young'), 'several are done in one call');
  ok(reopenComment({ keys: two }).reopened === 2 && listed('old') && listed('young'), 'and come back in one call');
  ok(resolveComment({ keys: [] }).code === 'invalid_input' && resolveComment({ keys: ['', 'x'] }).code === 'invalid_input' && listed('old'), 'an empty or broken list does nothing');
  ok(commentInbox().actions.meta.moderate.includes('delete') && commentInbox().actions.gbp === undefined, 'the list says what each network allows');
  console.log(`\nreplies-rules: ${pass} checks passed`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
