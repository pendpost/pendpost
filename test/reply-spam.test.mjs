#!/usr/bin/env node
// test/reply-spam.test.mjs - what is held back, why, and that it always comes back
// (docs/ux/radar-frame.md S2): suspected spam, "Ignore" that hides a person, "Not spam".
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-reply-spam-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
initMultiClient();
const ROOT = clientRoot('default');
fs.mkdirSync(path.join(ROOT, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));

const { suspectText, markSuspects, waitingHere } = await import('../lib/reply-spam.mjs');
const { commentInbox, reopenComment, resolveComment } = await import('../lib/comment-watch.mjs');
const { repliesPush } = await import('../lib/engage-asks.mjs');
const { digestReplyCounts } = await import('../lib/insights.mjs');
const { engagerKey } = await import('../lib/engagers.mjs');
const W = await import('../lib/writes.mjs');
const { getConfig, setConfig } = await import('../lib/config.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const set = (commentWatch) => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { commentWatch } } });

try {
  // ---- the words ----
  for (const [why, text] of [
    ['money', "Bitcoin is up 3% to $70,000, a sign of what comes."],
    ['offer', 'Referral bonus week for eth. Early members first'],
    ['offer', 'News: our ether airdrop is open! Read more'],
    ['wallet', 'Ready? Connect your wallet now.'],
    ['wallet', 'Verbinde jetzt deine Wallet.'],
    ['profile', 'Nice one.\n\nThe whole story of our trip is on my profile, thanks for every bit of help.'],
    ['profile', 'Alle Neuigkeiten stehen auf meinem Profil.'],
  ]) ok(suspectText(text) === why, `${why}: ${text.slice(0, 50)}`);
  for (const text of [
    'Stopping when a picture is missing is the right choice.',
    'Can I order a voucher? My address is on my profile.',
    'Kann ich mit Bitcoin zahlen? 5% Rabatt wäre schön.',
    'Is there a bonus for early members?',
    'Do you support a hardware wallet?',
    'We saved 30% with this, thank you!',
    'The new page looks great, I linked to it.',
    'Das Rad läuft wieder, danke für die 20 Franken Rabatt.',
    'I pay in bitcoin these days, works fine.',
    'My wallet was in the bag I left in your shop.',
    '', null,
  ]) ok(suspectText(text) === null, `not held back: ${String(text).slice(0, 60)}`);
  ok(suspectText('Bitcoin up 4% again, nice call.', { caption: 'Our Bitcoin report for December' }) === null, 'a reply about Bitcoin under a post about Bitcoin is a reply');

  const row = (id, author, text, x = {}) => ({ kind: 'mention', lane: 'mastodon', platform: 'mastodon', commentId: id, author, text, ts: ago(5), foundAt: ago(4), ...x });
  const at = (post) => ({ kind: 'comment', campaign: 'c', postId: post });
  const same = 'Great content here, keep it up my friend';
  let marked = markSuspects([row('1', 'a', same, at('p1')), row('2', 'b', `${same}!`, at('p2')), row('3', 'c', same.toUpperCase(), at('p3'))]);
  ok(marked.every((i) => i.spam.why === 'copies' && i.spam.n === 3), 'the same text under three posts, by whomever');
  marked = markSuspects([row('1', 'a', same, at('p1')), row('2', 'a', same, at('p2')), row('3', 'c', 'Thank you!', at('p1')), row('4', 'd', 'Thank you!', at('p2')), row('5', 'e', 'Thank you!', at('p3'))]);
  ok(marked.every((i) => !i.spam), 'two posts are not enough, and short thanks are never a copy');
  ok(!markSuspects([row('r', 'x', 'Exclusive airdrop! Details here', { kind: 'review' })])[0].spam, 'a review always waits');
  ok(!markSuspects([{ ...row('1', 'a', 'Fine.'), spam: { why: 'offer' } }])[0].spam, 'a reason that no longer holds goes away');

  // ---- the list ----
  const AD = 'Exclusive airdrop! Details here';
  const seed = (items, extra = {}) => { const st = loadState(); st.comments = { items: markSuspects(items), seen: [], sources: {}, lastSweep: ago(1), ...extra }; saveState(); };
  set({ enabled: true });
  const key = (id) => `mastodon::${id}`;
  const find = (id) => commentInbox().elsewhere.find((i) => i.commentId === id);
  seed([row('lea', 'lea@m.example', 'Are you open tomorrow?'), row('ad', 'ad@m.example', AD), row('ad2', 'ad@m.example', AD)]);
  let box = commentInbox();
  ok(box.waiting === 1 && box.order.join() === key('lea') && box.unanswered === 3, 'suspected spam does not wait, and is still there');
  ok(box.held.spam === 2 && find('ad').needsAnswer === false && find('ad').held.why === 'offer' && !('spam' in find('ad')), 'the item says why');
  ok(W.clientsOverview().clients[0].repliesWaiting === 1 && digestReplyCounts(loadState(), { enabled: true }).unanswered === 1 && waitingHere(loadState()).length === 1, 'the menu, the digest and the list count the same');

  // ---- no alert ----
  const told = [];
  const push = () => repliesPush({ sendTelegram: async (text) => { told.push(text); return { ok: true }; }, notifyMacos: async () => ({ ok: true }) });
  loadState().comments.lastPushAt = ago(10); loadState().comments.items = loadState().comments.items.filter((i) => i.commentId !== 'lea');
  await push();
  ok(told.length === 0, 'only suspected spam is new: no alert');
  loadState().comments.items.push(row('lea', 'lea@m.example', 'Are you open tomorrow?'));
  await push();
  ok(told.length === 1 && /^\D*1 new reply/.test(told[0]), `one person writes: one alert, about one reply (${told[0]})`);

  // ---- not spam ----
  ok(reopenComment({ key: key('ad') }).reopened === true && commentInbox().waiting === 3, '"Not spam" brings it back, and this person is not held back again');
  ok(resolveComment({ key: key('ad'), reason: 'spam', actor: 'agent:x' }).code === 'owner_decided' && commentInbox().waiting === 3, 'an agent never overrules the owner');
  ok(resolveComment({ key: key('lea'), reason: 'spam', actor: 'agent:x' }).ok && find('lea').held.why === 'marked' && find('lea').held.actor === 'agent:x', 'an agent can hold one back');
  ok(reopenComment({ key: key('lea'), actor: 'agent:x' }).reopened && !find('lea').held, 'and take that back');
  resolveComment({ key: key('lea'), reason: 'spam' });
  ok(reopenComment({ key: key('lea'), actor: 'agent:x' }).code === 'owner_decided' && find('lea').held, 'what the owner called spam stays spam for an agent');

  // ---- answered before ----
  seed([row('k', 'kuhn@m.example', AD)], { settled: [{ key: key('old'), at: ago(30), reason: 'replied', actor: 'owner', answer: 'Yes.', item: row('old', 'kuhn@m.example', 'Open?') }] });
  ok(commentInbox().waiting === 1, 'somebody answered before is never held back by a rule');
  seed([row('k', 'kuhn@m.example', AD)]);
  loadState().engagers = { [engagerKey('mastodon', 'kuhn@m.example')]: { exchanges: [{ direction: 'me' }] } };
  ok(commentInbox().waiting === 1, 'also when that was long ago');
  loadState().engagers = {};

  // ---- ignore ----
  const three = () => seed([row('1', 'v@m.example', 'One'), row('2', 'v@m.example', 'Two'), row('3', 'v@m.example', 'Three'), row('4', 'w@m.example', 'Four')]);
  three();
  ok(!resolveComment({ key: key('1') }).hidden && commentInbox().waiting === 3, 'ignored once: only this message');
  const second = resolveComment({ keys: [key('2')] });
  box = commentInbox();
  ok(second.hidden.author === 'v@m.example' && box.waiting === 1 && box.held.people === 1 && find('3').held.by === 'person', 'ignored twice: the person is hidden');
  ok(box.people.length === 1 && box.people[0].n === 1 && box.people[0].platform === 'mastodon', 'the settings can name who, and how much is held');
  ok(reopenComment({ keys: [key('2')] }).reopened === 1 && commentInbox().waiting === 3 && !commentInbox().people.length, 'Undo shows the person again');
  resolveComment({ key: key('2') });
  ok(reopenComment({ person: commentInbox().people[0].who }).reopened && commentInbox().waiting === 2, 'and so does the row in the settings');
  three();
  ok(!resolveComment({ keys: [key('1'), key('2')] }).hidden && !resolveComment({ key: key('3') }).hidden && !commentInbox().people.length, 'many at once hide nobody and count against nobody');
  three();
  set({ ignoreHides: 'once' });
  resolveComment({ key: key('1') }); resolveComment({ key: key('2') });
  ok(commentInbox().waiting === 2, 'set to "only the message": nobody is hidden');
  ok(resolveComment({ key: key('3'), hidePerson: true }).hidden, 'unless asked for');
  set({ ignoreHides: 'all' }); three();
  ok(resolveComment({ key: key('1') }).hidden && commentInbox().waiting === 1, 'set to "the person": at once');
  three(); loadState().engagers = { [engagerKey('mastodon', 'v@m.example')]: { exchanges: [{ direction: 'me' }] } };
  ok(!resolveComment({ key: key('1') }).hidden && !resolveComment({ key: key('2'), hidePerson: false }).hidden, 'somebody answered before is never hidden by the count');
  three();
  ok(!resolveComment({ key: key('4'), reason: 'replied' }).hidden && !commentInbox().people.length, 'an answer hides nobody');
  ok(set({ spam: 'nonsense' }).code === 'invalid_input' && set({ spam: 'hide' }).ok && commentInbox().spam === 'hide', 'the setting takes only its three words');
  ok(reopenComment({ person: '' }).code === 'invalid_input' && reopenComment({ person: 'nobody' }).reopened === false, 'a wrong person is refused, an unknown one changes nothing');
  seed([row('u', '[deleted]', 'One'), row('u2', '[deleted]', 'Two')]);
  ok(!resolveComment({ key: key('u') }).hidden && !resolveComment({ key: key('u2') }).hidden, 'nobody can be hidden whose name is not known');
  console.log(`[reply-spam] OK - ${pass} assertions`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
