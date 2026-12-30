// Many posts at once, the Studio's part without a screen: what an open change says, what a word change
// shows, one row in Activity per change, and what a change of an agent's draft writes.
import { describe, expect, it } from 'vitest';
import { around, changeWhat, diff, editOf, linkOk, newEdit, skipsOf, takeEdit } from '../bulkEdit.js';
import { canUndo, mergeBulk } from '../bulkLog.js';
import { agentDrafts, fieldsOf, patchOf, sameBefore } from '../bulkAgent.js';
import { fixRow, nameNetwork, newSession, nextFault, takeAnswer, toggleRow } from '../bulkImport.js';

const post = (id, over = {}) => ({ id, campaign: 'c', clientId: 'a', ...over });

describe('one change in many posts', () => {
  it('shows a changed phrase in one piece, and the words around it as they are', () => {
    expect(diff('Our winter service is back.', 'Our winter full service is back.', { find: 'winter service', to: 'winter full service' }))
      .toEqual([['=', 'Our '], ['-', 'winter service'], ['+', 'winter full service'], ['=', ' is back.']]);
  });
  it('joins to the old and to the new text, whatever changed', () => {
    for (const [a, b] of [['a b c', 'c b a'], ['', 'new'], ['old', ''], ['Salz \u{1F9C2}, 5 km', 'Salz \u{1F9C2}\u{1F9C2}, 6 km'], ['x https://a.example/b?c=1 y', 'x https://a.example/d?c=1 y'], ['same', 'same']]) {
      const parts = diff(a, b);
      expect(parts.filter(([k]) => k !== '+').map(([, v]) => v).join('')).toBe(a);
      expect(parts.filter(([k]) => k !== '-').map(([, v]) => v).join('')).toBe(b);
    }
  });
  it('cuts only stretches that did not change', () => {
    const parts = around([['=', 'x'.repeat(600)], ['-', 'y'.repeat(400)], ['=', 'z'.repeat(600)]]);
    expect(parts[1][1]).toHaveLength(400);
    expect(parts[0][1].length).toBeLessThan(120);
  });
  it('waits for a real link, and offers the one most posts have', () => {
    expect(['https://alpenrad.example/x', 'http://a.example'].every(linkOk)).toBe(true);
    expect(['alpenrad', 'https://', 'https://no spaces.example/a b', 'mailto:a@b.example'].some(linkOk)).toBe(false);
    let s = changeWhat(newEdit({ posts: [post('1'), post('2')], clientId: 'a' }), { mode: 'link' });
    s = takeEdit(s, { a: { posts: [], links: [{ url: 'https://one.example', posts: 1 }, { url: 'https://two.example', posts: 2 }] } }, s.rev);
    expect(s.from).toBe('https://two.example');
    expect(editOf(s)).toBeNull();
  });
  it('drops an answer to older words', () => {
    const s = changeWhat(newEdit({ posts: [post('1')], clientId: 'a' }), { find: 'x' });
    expect(takeEdit(s, { a: { posts: [] } }, s.rev - 1)).toBe(s);
  });
  it('keeps the approved ones out where he says so, each in its own project', () => {
    const s = { ...newEdit({ posts: [post('1'), post('2'), post('1', { clientId: 'b' })], clientId: 'a', all: true, takeApproved: false }), answers: { a: { posts: [{ campaign: 'c', postId: '1', approval: 'approved' }, { campaign: 'c', postId: '2', approval: 'draft' }] }, b: { posts: [{ campaign: 'c', postId: '1', approval: 'draft' }] } } };
    expect(skipsOf(s, 'a')).toEqual(['c/1']);
    expect(skipsOf(s, 'b')).toEqual([]);
  });
});

describe('an open table', () => {
  const row = (n, over = {}) => ({ n, state: 'add', skipped: false, faults: [], looks: [], notes: [], scheduledAt: null, ...over });
  const bad = { state: 'fault', faults: [{ code: 'network', params: { value: 'Instagramm' } }] };
  const answer = { counts: { add: 1, faults: 2, looks: 0, here: 0, published: 0, twice: 0, rows: 3 }, rows: [row(2, bad), row(3), row(4, bad)] };
  const s = newSession({ name: 'a.csv', data: 'x', campaign: 'c', clientId: 'a', answer });
  it('starts with what needs him, and one name mends every row that has it', () => {
    expect([s.filter, s.hold]).toEqual(['fault', [2, 4]]);
    const x = nameNetwork(s, 'Instagramm', 'instagram');
    expect([x.networks, x.touched]).toEqual([{ Instagramm: 'instagram' }, [2, 4]]);
    expect(nextFault(s, 2)).toBe(4);
  });
  it('keeps every earlier answer to a row, and ignores an answer that comes too late', () => {
    const x = fixRow(fixRow(s, 2, { own: { linkedin: 'A' } }), 2, { own: { facebook: 'B' }, text: 'T' });
    expect(x.fixes[2]).toEqual({ own: { linkedin: 'A', facebook: 'B' }, text: 'T' });
    expect(takeAnswer(x, { rows: [] }, 1)).toBe(x);
    expect(toggleRow(toggleRow(s, 3), 3).skip).toEqual([]);
  });
});

describe('Activity', () => {
  const now = Date.now();
  const e = (action, bulkId, over = {}) => ({ ts: new Date(now - 1000).toISOString(), action, bulkId, posts: 2, ...over });
  it('shows one change of two campaigns as one row, and its undo as a mark', () => {
    const rows = mergeBulk([e('text-change-undo', 'x'), { action: 'approve', ts: '' }, e('text-change', 'x', { campaign: 'c', cost: 1 }), e('text-change', 'x', { campaign: 'd', cost: 2 })]);
    expect(rows.map((r) => [r.action, r.posts, r.cost, r.undone])).toEqual([['approve', undefined, undefined, undefined], ['text-change', 4, 3, true]]);
  });
  it('keeps an undo whose change has left the list, and two projects apart', () => {
    expect(mergeBulk([e('import-undo', 'y')])).toHaveLength(1);
    expect(mergeBulk([e('import', 'z', { clientId: 'a' }), e('import', 'z', { clientId: 'b' })])).toHaveLength(2);
  });
  it('offers the way back for 30 days', () => {
    expect(canUndo(e('import', 'x'))).toBe(true);
    expect(canUndo(e('import', 'x', { ts: new Date(now - 31 * 864e5).toISOString() }))).toBe(false);
    expect(canUndo({ ...e('text-change', 'x'), undone: true })).toBe(false);
    expect(canUndo(e('import-undo', 'x'))).toBe(false);
  });
});

describe("an agent's drafts", () => {
  const draft = { id: '1', campaign: 'c', importId: 'i', createdBy: 'claude', approval: 'draft', derivedState: 'draft', platforms: ['instagram', 'linkedin'], type: 'text', caption: 'A', liCaption: 'L', media: { file: null, items: [] } };
  it('are only what an agent brought in and nobody approved', () => {
    expect(agentDrafts([draft, { ...draft, id: '2', createdBy: 'owner' }, { ...draft, id: '3', approval: 'approved' }, { ...draft, id: '4', importId: null }, { ...draft, id: '5', approval: 'rejected' }]).map((p) => p.id)).toEqual(['1']);
  });
  it('take a picture with the type it needs, and give it back', () => {
    expect(patchOf(draft, { picture: 'a.jpg' })).toEqual({ path: 'data/media/a.jpg', type: 'image' });
    expect(patchOf(draft, { picture: 'a.mp4' }).type).toBe('reel');
    expect(patchOf({ ...draft, type: 'carousel', media: { items: [{ file: 'a.jpg' }, { file: 'b.jpg' }] } }, { picture: '' })).toEqual({ path: null, mediaItems: null, type: 'text' });
  });
  it('take one own text without touching the others', () => {
    expect(fieldsOf(draft).own).toEqual({ linkedin: 'L' });
    expect(patchOf(draft, { own: { linkedin: null } })).toEqual({ liCaption: null });
    expect(patchOf(draft, { text: '' })).toEqual({ caption: '' });
  });
  it('know when somebody else changed the very same thing', () => {
    expect(sameBefore(draft, { ...draft, liCaption: 'Other' }, { text: 'B' })).toBe(true);
    expect(sameBefore(draft, { ...draft, caption: 'Other' }, { text: 'B' })).toBe(false);
  });
});
