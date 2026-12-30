// What counts as a focus ring in the Studio's class strings, and where to look. The Studio's test
// (src/lib/__tests__/no-focus-rings.test.js) keeps them out.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FOCUS_RING = '(?:dark:)?(?:focus|focus-visible|focus-within):(?:ring|outline)(?:-[\\w/[\\].%#-]+)?';
export const APP_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');

export function sources(dir = APP_SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(p);
    return /\.jsx?$/.test(e.name) ? [p] : [];
  });
}
