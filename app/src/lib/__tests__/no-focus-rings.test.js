// Owner, 29.12.2026: "We'd never want a focus ring anywhere." The one mark for the keyboard is the
// soft fill in index.css. If this fails after a merge: node ops/no-focus-rings.mjs
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { APP_SRC, FOCUS_RING, sources } from '../../../../ops/no-focus-rings.mjs';

describe('no focus ring anywhere in the Studio', () => {
  it('no component draws one', () => {
    const found = sources().flatMap((f) => {
      const m = fs.readFileSync(f, 'utf8').match(new RegExp(FOCUS_RING, 'g'));
      return m ? [`${path.relative(APP_SRC, f)}: ${m[0]}`] : [];
    });
    expect(found).toEqual([]);
  });

  it('the browser draws none, and the keyboard still leaves a mark', () => {
    const css = fs.readFileSync(path.join(APP_SRC, 'index.css'), 'utf8');
    expect(css).toMatch(/\*:focus, \*:focus-visible \{ outline: none; \}/);
    expect(css).toMatch(/:focus-visible,\n\.focus-mark:focus \{\n\s+background-image: linear-gradient\(color-mix/);
  });
});
