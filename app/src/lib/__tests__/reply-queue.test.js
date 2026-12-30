import { beforeEach, describe, expect, it, vi } from 'vitest';
import { capPerPost, idOf, replyQueue, settledOf, threadOf, waitingByPost } from '../replyQueue.js';
import { answerLength, answerRoom, gapsIn, insertSaved, nameFor } from '../replyText.js';
import { hideIds, later, resetPendingActs, sendAllNow, UNDO_MS } from '../pendingActs.js';
import { draftOf, resetReplyDrafts, setDraft } from '../replyDrafts.js';
import { ANSWER_LIMITS } from '../../../../lib/reply-rules.mjs';

// The rules behind "Replies to you" (docs/ux/replies-frame.md U, A and S), without the page.
const item = (id, over = {}) => ({ commentId: id, lane: 'facebook', kind: 'comment', author: `P ${id}`, text: id, ts: '2026-12-29T08:00:00Z', ...over });
const body = (comments, elsewhere = [], over = {}) => ({ enabled: true, posts: [{ campaign: 'c', postId: 'p', platform: 'facebook', caption: 'x', comments }], elsewhere, ...over });

describe('who waits', () => {
  it('U-1.1: a repost and a zap do not wait; comment, reply, mention, quote, review and a Radar reply do; the engine has the last word', () => {
    const kinds = ['comment', 'reply', 'mention', 'quote', 'review', 'radar-reply', 'repost', 'zap'].map((kind) => item(kind, { kind }));
    const q = replyQueue(body([], [...kinds, item('like', { kind: 'event', needsAnswer: false }), item('dm', { kind: 'event', needsAnswer: true })]));
    expect(q.waiting.map((i) => i.commentId).sort()).toEqual(['comment', 'dm', 'mention', 'quote', 'radar-reply', 'reply', 'review']);
    expect(q.quiet.map((i) => i.commentId).sort()).toEqual(['like', 'repost', 'zap']);
  });

  it('longest wait first, the engine\'s order between equal times; the other way round newest first', () => {
    const d = body([item('b'), item('a'), item('old', { waitingSince: '2026-12-20T08:00:00Z' })], [], { order: ['facebook:p:old', 'facebook:p:a', 'facebook:p:b'] });
    expect(replyQueue(d).waiting.map((i) => i.commentId)).toEqual(['old', 'a', 'b']);
    expect(replyQueue(d, { order: 'new' }).waiting.map((i) => i.commentId)).toEqual(['b', 'a', 'old']);
  });

  it('the numbers at the posts add up to no more than the one in the menu', () => {
    const d = body([item('a'), item('b'), item('r', { kind: 'repost' })], [item('rev', { kind: 'review' })]);
    const sum = [...waitingByPost(d, { project: 'x' }).values()].reduce((s, n) => s + n, 0);
    expect([sum, replyQueue(d).waiting.length]).toEqual([2, 3]);
    expect(waitingByPost(d, { project: 'x' }).get('x|c:p')).toBe(2);
    expect(waitingByPost({ ...d, enabled: false }).size).toBe(0);
  });

  it('U-2: at most three of one post, the rest behind its number, the one on show always in it, others stay in sight', () => {
    const d = body(Array.from({ length: 200 }, (_, n) => item(`n${n}`, { ts: new Date(1767000000000 + n * 1000).toISOString() })), [item('rev', { kind: 'review', ts: '2027-01-01T00:00:00Z' })]);
    const list = replyQueue(d).waiting;
    const at = (o) => capPerPost(list, o).map((r) => (r.more ? r.n : r.item.commentId));
    expect(at({})).toEqual(['n0', 'n1', 'n2', 197, 'rev']);
    expect(at({ current: idOf(list[150]) })).toEqual(['n0', 'n1', 'n2', 196, 'n150', 'rev']);
    expect(at({ more: { '|c:p': 500 } })).toHaveLength(201);
  });

  it('U-3: up from parent to parent, our answers marked, and a ring of parents ends', () => {
    const a = item('a', { postId: 'p' });
    const d = body([item('m', { parentId: 'o' }), item('o', { parentId: 'a' })], [], { settled: [{ key: 'k', at: '2026-12-29T09:00:00Z', reason: 'replied', answer: 'Yes', item: a }] });
    const m = replyQueue(d).waiting.find((i) => i.commentId === 'm');
    expect(threadOf(m, d).map((r) => [r.own === true, r.text])).toEqual([[false, 'a'], [true, 'Yes'], [false, 'o']]);
    const ring = body([item('m', { parentId: 'o' }), item('o', { parentId: 'm' })]);
    expect(threadOf(replyQueue(ring).waiting[0], ring).length).toBeLessThan(3);
    expect(settledOf(d)).toHaveLength(1);
  });
});

describe('the words of an answer', () => {
  it('defect 5: each network counts its own way; X weighs links and emoji', () => {
    expect(answerLength('x', 'https://alpenrad.example/a/very/long/path/that/x/counts/as/23')).toBe(23);
    expect(answerLength('x', '🚲')).toBe(2);
    expect(answerLength('bluesky', '👩‍👩‍👧')).toBe(1);
    expect(answerLength('facebook', 'Grüezi')).toBe(6);
    expect(answerRoom('bluesky', 'x'.repeat(312), ANSWER_LIMITS)).toMatchObject({ max: 300, over: 12, near: false });
    expect(answerRoom('x', 'x'.repeat(300), ANSWER_LIMITS, 25000)).toMatchObject({ max: 25000, over: 0 });
    expect(answerRoom('nostr', 'x'.repeat(9999), ANSWER_LIMITS)).toMatchObject({ max: null, over: 0, near: false });
  });

  it('S-1.3: what is still open; a link on Reddit is no gap', () => {
    expect(gapsIn('Hi [name], see [link] and [link]')).toEqual(['[name]', '[link]']);
    expect(gapsIn('See [our guide](https://alpenrad.example)', 'reddit')).toEqual([]);
    expect(gapsIn('See [our guide](https://alpenrad.example)', 'instagram')).toEqual(['[our guide]']);
    expect(gapsIn('It is [price](incl. VAT)', 'reddit')).toEqual(['[price]']);
    expect(gapsIn('Hi [the full name of the person who wrote this to us]')).toHaveLength(1);
    expect(gapsIn('Hi [first\nname]')).toHaveLength(1);
    expect(gapsIn('Hi \uFF3Bname\uFF3D')).toHaveLength(1);
  });

  it('safety: [name] brings in the shown name and nothing else', () => {
    expect(nameFor({ author: 'Lea Brunner', platform: 'facebook' })).toBe('Lea');
    expect(nameFor({ author: 'velo_nina', platform: 'instagram' })).toBe('@velo_nina');
    expect(nameFor({ author: 'ops_tobi', platform: 'reddit' })).toBe('u/ops_tobi');
    expect(nameFor({ author: 'x', authorPlaceholder: true })).toBeNull();
    expect(nameFor({ author: 'a'.repeat(64), platform: 'nostr' })).toBeNull();
    const evil = nameFor({ author: 'Eve\n[link] \u202eBuy\u200b now https://bad.example', platform: 'mastodon' });
    expect(evil).not.toMatch(/[[\]\n\u202e\u200b]/);
    // A pattern sign in a name is not read as one.
    expect(insertSaved('', null, 'Hi [name]!', { author: '$& $1', platform: 'facebook' }).text).toBe('Hi $&!');
    // The text of the message itself never gets in.
    expect(nameFor({ author: 'Foo Bar', platform: 'x' })).toBe('Foo');
    expect(nameFor({ author: 'Foo Bar', authorHandle: 'foobar', platform: 'x' })).toBe('@foobar');
    expect(insertSaved('', null, 'Hi [name]!', { author: 'Lea', text: 'SECRET', platform: 'facebook' }).text).toBe('Hi Lea!');
  });

  it('S-1: at the cursor, over a selection, kept apart from the words around it', () => {
    expect(insertSaved('Hi! See you.', [3, 3], 'Open from 9.', {})).toEqual({ text: 'Hi! Open from 9. See you.', select: [16, 16] });
    expect(insertSaved('abc', [0, 3], 'X', {}).text).toBe('X');
    expect(insertSaved('Hi', null, 'at [link] now', {})).toEqual({ text: 'Hi at [link] now', select: [6, 12] });
  });
});

describe('what can still be undone, and what is half written', () => {
  beforeEach(() => { resetPendingActs(); resetReplyDrafts(); vi.useFakeTimers(); });

  it('A-6: runs once after 10 seconds; undone in time it never runs; a closing window sends it at once', () => {
    const run = vi.fn();
    const undo = later(run);
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(run).not.toHaveBeenCalled();
    expect(undo()).toBe(true);
    vi.advanceTimersByTime(UNDO_MS);
    expect(run).not.toHaveBeenCalled();
    const late = later(run);
    sendAllNow();
    sendAllNow();
    vi.advanceTimersByTime(UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ closing: true });
    expect(late()).toBe(false);
    hideIds(['a']);
    vi.useRealTimers();
  });

  it('A-1.1: a draft belongs to one message; with storage off it still holds for all of them', () => {
    vi.useRealTimers();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('off'); } });
    resetReplyDrafts();
    setDraft('a', 'one');
    setDraft('b', 'two');
    expect([draftOf('a'), draftOf('b'), draftOf('c')]).toEqual(['one', 'two', '']);
    setDraft('a', '');
    expect([draftOf('a'), draftOf('b')]).toEqual(['', 'two']);
    vi.unstubAllGlobals();
  });
});

describe('an answer written on the network', () => {
  it('U-2: carries its own time, not the time of the check that saw it', () => {
    const anna = { lane: 'meta', platform: 'facebook', campaign: 'c', postId: 'p', commentId: 'anna', author: 'Anna', text: 'Open?', ts: '2026-12-28T11:10:00Z' };
    const s = { key: 'k', at: '2026-12-29T09:00:00Z', answerAt: '2026-12-28T12:05:00Z', reason: 'answered-on-platform', actor: 'owner', answer: 'Yes', item: anna };
    const later = { key: 'l', at: '2026-12-28T13:00:00Z', reason: 'dismissed', actor: 'owner', item: { ...anna, commentId: 'x' } };
    expect(threadOf({ ...anna, commentId: 'marco', parentId: 'anna' }, { settled: [s] }).at(-1)).toMatchObject({ own: true, ts: s.answerAt });
    expect(settledOf({ settled: [s, later] }).map((e) => e.key)).toEqual(['l', 'k']);
  });
});
