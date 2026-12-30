#!/usr/bin/env node
// test/discord-alt-text.test.mjs - media-alt: the image description rides each Discord
// attachment (attachments[].description), and a post without one sends what it always sent.
import assert from 'node:assert';
import { attachmentList } from '../scripts/discord-social.mjs';

assert.deepEqual(attachmentList(['/x/a.jpg', '/x/b.png'], ' A red bicycle '), [
  { id: 0, filename: 'a.jpg', description: 'A red bicycle' },
  { id: 1, filename: 'b.png', description: 'A red bicycle' },
]);
assert.deepEqual(attachmentList(['/x/a.jpg'], ''), [{ id: 0, filename: 'a.jpg' }]);
assert.equal(attachmentList(['/x/a.jpg'], 'a'.repeat(2000))[0].description.length, 1024);
console.log('[discord-alt-text] OK - 3 checks');
process.exit(0);
