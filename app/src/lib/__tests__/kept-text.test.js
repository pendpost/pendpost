import { describe, it, expect, vi, afterEach } from 'vitest';
import { writeKept, dropKept, listKept, mergeKept, changedKeys, KEEP_DAYS } from '../keptText.js';

const row = (id, more = {}) => ({ id, client: 'a', kind: 'post', post: null, at: Date.now(), values: { caption: id }, ...more });
afterEach(() => vi.restoreAllMocks());

describe('kept texts in this browser', () => {
  it('lists the newest first, per project', () => {
    writeKept(row('old', { at: Date.now() - 5000 }));
    writeKept(row('new'));
    writeKept(row('other', { client: 'b' }));
    expect(listKept('a').map((r) => r.id)).toEqual(['new', 'old']);
    expect(listKept('b').map((r) => r.id)).toEqual(['other']);
    dropKept('new');
    expect(listKept('a').map((r) => r.id)).toEqual(['old']);
  });
  it('drops what is older than the limit, and what cannot be read', () => {
    writeKept(row('gone', { at: Date.now() - (KEEP_DAYS + 1) * 86400000 }));
    localStorage.setItem('pendpost.kept.broken', '{');
    expect(listKept('a')).toEqual([]);
    expect(localStorage.length).toBe(0);
  });
  it('says so when the browser does not keep it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(writeKept(row('x'))).toBe(false);
  });
});

describe('a post that changed while its text was being written', () => {
  const base = { caption: 'a', altText: '', title: 't' };
  it('different fields: both changes stand', () => {
    expect(mergeKept(base, { ...base, caption: 'mine' }, { ...base, altText: 'theirs' }))
      .toEqual({ values: { caption: 'mine', altText: 'theirs', title: 't' }, taken: ['altText'], conflicts: [] });
  });
  it('the same field: his stays and the other one is handed back', () => {
    const m = mergeKept(base, { ...base, caption: 'mine' }, { ...base, caption: 'theirs' });
    expect(m.values.caption).toBe('mine');
    expect(m.conflicts).toEqual([{ key: 'caption', theirs: 'theirs' }]);
  });
  it('the same change on both sides is no conflict; an emptied field counts as his', () => {
    expect(mergeKept(base, { ...base, caption: 'same' }, { ...base, caption: 'same' }).conflicts).toEqual([]);
    expect(mergeKept(base, { ...base, caption: '' }, base).values.caption).toBe('');
  });
  it('names what differs', () => { expect(changedKeys(base, { ...base, title: 'x' })).toEqual(['title']); });
});
