import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { RING_SAFE_SCROLL, MODAL_SCROLL } from '../recipes.js';

// Owner report 2026-11-19 (post d00-x-en): the failure banner's top edge and a selected
// thumbnail's ring were cut off at the border of the post-detail scroller. An overflow
// container clips the OUTSET paint (ring-1, 2px focus rings) of its first/last child unless
// it has slack on EVERY side. jsdom has no layout, so the geometric proof lives in the
// browser flow (.claude/ui-tests/flows/verify-modal-clipping.cjs); this test pins the
// source contract that keeps the fix from regressing: one shared recipe, used by every
// dialog scroller that holds bordered or focusable children.

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('RING_SAFE_SCROLL', () => {
  it('pads all four sides and cancels it with a matching negative margin', () => {
    expect(RING_SAFE_SCROLL.split(' ')).toEqual(expect.arrayContaining(['p-1', '-m-1']));
  });

  it('MODAL_SCROLL is the flex-child scroller built on it, with no one-axis padding', () => {
    expect(MODAL_SCROLL).toContain(RING_SAFE_SCROLL);
    expect(MODAL_SCROLL).toMatch(/overflow-y-auto/);
    expect(MODAL_SCROLL).not.toMatch(/(^|\s)-?m[xy]-1|(^|\s)p[xy]-1/);
  });
});

describe('dialog scrollers use the shared recipe', () => {
  const files = ['../../PostDetail.jsx', '../CarouselPreview.jsx', '../../PlannerRunNowDialog.jsx', '../../Composer.jsx'];
  for (const rel of files) {
    it(`${rel.split('/').pop()}: every overflow-*-auto className carries the recipe`, () => {
      const src = read(rel);
      const offenders = src
        .split('\n')
        .map((line, i) => ({ line, n: i + 1 }))
        // className strings only (comments mention the class names too)
        .filter(({ line }) => /className=/.test(line) && /overflow-(y-|x-)?auto/.test(line))
        .filter(({ line }) => !/RING_SAFE_SCROLL|MODAL_SCROLL/.test(line));
      expect(offenders.map((o) => `${rel}:${o.n}`)).toEqual([]);
    });
  }

  it('the post-detail sticky media column leaves room for its top ring', () => {
    expect(read('../../PostDetail.jsx')).toContain('lg:sticky lg:top-1 ');
  });
});
