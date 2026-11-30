import { describe, it, expect } from 'vitest';
import { splitLinks, linkChipLabel } from '../format.js';

// P8: the editor shows links as chips; the stored text never changes, so splitting must be
// lossless: the parts join back to the exact input.
describe('splitLinks / linkChipLabel', () => {
  it('cuts text and links, keeps trailing punctuation as text, and is lossless', () => {
    const text = 'Read https://www.till.ch/launch/?utm_source=x. Or (https://pendpost.com/docs) now';
    const parts = splitLinks(text);
    expect(parts.map((p) => (p.type === 'link' ? p.url : p.value)).join('')).toBe(text);
    expect(parts.filter((p) => p.type === 'link').map((p) => p.label)).toEqual(['till.ch/launch', 'pendpost.com/docs']);
  });

  it('labels a bare domain without a slash and caps a long one', () => {
    expect(linkChipLabel('https://till.ch/')).toBe('till.ch');
    const long = linkChipLabel('https://example.com/a/very/long/path/that/goes/on/and/on');
    expect(long.length).toBe(32);
    expect(long.endsWith('…')).toBe(true);
  });

  it('a text without links is one text run', () => {
    expect(splitLinks('no links here')).toEqual([{ type: 'text', value: 'no links here' }]);
  });
});
