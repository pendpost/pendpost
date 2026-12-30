#!/usr/bin/env node
// test/failure-key.test.mjs - the messages and the Studio must name one cause the same way, so the
// rule exists twice word for word (the Studio bundle cannot import from lib/). Every cause also has
// its words in both languages.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeT } from '../lib/i18n.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const body = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').trim();
const engine = body('lib/failure-key.mjs');
assert.equal(code(engine), code(body('app/src/lib/failureKey.js')), 'lib/failure-key.mjs and app/src/lib/failureKey.js drifted apart');
console.log('  ok - the two copies are the same');
const keys = [...new Set([...engine.matchAll(/'(?:failure|issue)\.([A-Za-z]+)'/g)].map((m) => m[1]))].filter((k) => k !== 'pendingCheck');
assert.ok(keys.length > 20);
for (const loc of ['en', 'de-CH']) {
  const t = makeT(loc);
  for (const k of keys) assert.notEqual(t(`msg.why.${k}`), `msg.why.${k}`, `${loc}: no words for ${k}`);
}
console.log(`  ok - ${keys.length} causes have words in both languages`);
