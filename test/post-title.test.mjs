#!/usr/bin/env node
// test/post-title.test.mjs - what a network shows as the title of a post without one: the first
// line of its text, never the name of this tool (seen on a real LinkedIn film, 2026-12-30).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { postTitle, POST_TITLE_MAX } from '../lib/post-title.mjs';
import { buildMeta } from '../scripts/yt-social.mjs';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

ok(postTitle({ title: ' My film ' }, 'Text') === 'My film', 'the own title wins');
ok(postTitle({}, '\n\n  First   line \nSecond') === 'First line', 'without a title the first line of the text stands there');
ok(postTitle({ title: '  ' }, 'a <b> c') === 'a b c', 'signs YouTube refuses in a title are left out');
ok(postTitle({}, '', 'example.com') === 'example.com' && postTitle({}) === 'Video', 'without a text the fallback stands there');
const long = postTitle({}, 'word '.repeat(60));
ok(long.length <= POST_TITLE_MAX && long.endsWith('word…'), 'a long line ends between two words');
const emoji = postTitle({}, '🙂'.repeat(80));
ok(emoji.length <= POST_TITLE_MAX && !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(emoji), 'a cut never leaves half an emoji');
ok(buildMeta({ caption: 'Hello\nthere' }).snippet.title === 'Hello', 'YouTube takes the first line too');
for (const f of ['linkedin-social.mjs', 'yt-social.mjs']) {
  ok(!/title \|\| 'pendpost'/.test(fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8')), `${f} never calls a post by the name of this tool`);
}
console.log(`\n${pass} checks passed`);
