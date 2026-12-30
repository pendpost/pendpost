#!/usr/bin/env node
// test/utm.test.mjs - write-utm: the project's link tracking goes on the links of a post while
// it is written, is part of what the owner approves, and never changes an approved post.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const eq = (a, b, m) => { assert.equal(a, b, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-utm-'));
process.env.PENDPOST_ROOT = WS;
const PLAN = path.join(WS, 'data', 'plans', 'c1', 'post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] }));
fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'C1', timezone: 'UTC', posts: [] }));
const config = (utm) => fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ utm }));

const { tagUrl, tagLinks, utmQuery } = await import('../lib/utm.mjs');
const U = 'utm_source=pendpost&utm_medium=social';
const Q = U;

try {
  eq(fs.readFileSync(path.join(REPO, 'lib/utm.mjs'), 'utf8'), fs.readFileSync(path.join(REPO, 'app/src/lib/utm.js'), 'utf8'), 'the engine and the Studio share one rule');

  // ===== one link =====
  eq(utmQuery('?utm_source=my shop&foo=1&utm_medium='), 'utm_source=my%20shop', 'only utm parameters with a value count');
  eq(tagUrl('https://a.example/x', U), `https://a.example/x?${Q}`, 'plain link');
  eq(tagUrl('https://a.example/x?p=1#top', U), `https://a.example/x?p=1&${Q}#top`, 'query and anchor stay in place');
  eq(tagUrl('https://a.example/x?utm_campaign=mine', U), 'https://a.example/x?utm_campaign=mine', 'a link with its own utm is left alone');
  eq(tagUrl('https://www.youtube.com/watch?v=1', U), 'https://www.youtube.com/watch?v=1', 'a link to a network is left alone');
  eq(tagUrl('https://a.example/p.jpg', U), 'https://a.example/p.jpg', 'a media file is left alone');
  eq(tagUrl('https://a.example/x?X-Amz-Signature=1', U), 'https://a.example/x?X-Amz-Signature=1', 'a signed link is left alone');
  eq(tagUrl('https://storage.googleapis.com/b/x?X-Goog-Algorithm=A&X-Goog-Signature=1', U), 'https://storage.googleapis.com/b/x?X-Goog-Algorithm=A&X-Goog-Signature=1', 'a signed Google Cloud link is left alone');
  eq(tagUrl('https://a.example/x', ''), 'https://a.example/x', 'no setting, no change');

  // ===== links in a text =====
  eq(tagLinks('See https://a.example/x. Or (https://b.example/y_(z)), ok?', U), `See https://a.example/x?${Q}. Or (https://b.example/y_(z)?${Q}), ok?`, 'sentence marks and brackets stay outside the link');
  eq(tagLinks('[shop](https://a.example)[x] ![p](https://a.example/pic) **https://a.example**', U), `[shop](https://a.example?${Q})[x] ![p](https://a.example/pic) **https://a.example?${Q}**`, 'markdown links, not markdown pictures');
  const once = tagLinks('https://a.example/x', U);
  eq(tagLinks(once, U), once, 'applying it twice changes nothing');
  eq(tagLinks('new https://a.example/x', U, { before: 'https://a.example/x' }), 'new https://a.example/x', 'a link saved without tracking stays as it is');
  eq(tagLinks('https://a.example/x', U, { before: once, keepRemoved: true }), 'https://a.example/x', 'the owner can take it off one link');
  eq(tagLinks('https://a.example/x', U, { before: once }), once, 'an agent that retypes the bare link does not take it off');

  // ===== the break attempt (28.12.2026) =====
  const P = 'utm_source=pp';
  const t = `?${P}`;
  for (const link of ["https://a.example/O'Reilly", 'https://a.example/f?ids[]=1&utm_source=mine', 'https://a.example/d/1aBcD_', 'https://a.example/日本/x', 'https://a.example/a\\_b', 'https://a.example/a)b(c']) {
    eq(tagLinks(`See ${link} now`, P), `See ${link} now`, `a link whose end is not certain is left alone: ${link}`);
  }
  for (const [text, want] of [
    ['«https://a.example/x»', `«https://a.example/x${t}»`], ['„https://a.example/x“', `„https://a.example/x${t}“`],
    ['https://a.example/x… bald', `https://a.example/x${t}… bald`], ['https://a.example/x。', `https://a.example/x${t}。`],
    ['https://a.example/x🎉', `https://a.example/x${t}🎉`], ['https://a.example/x\u200b y', `https://a.example/x${t}\u200b y`],
    ['&quot;https://a.example/x&quot;', `&quot;https://a.example/x${t}&quot;`], ['&lt;https://a.example/x&gt;', `&lt;https://a.example/x${t}&gt;`],
    ["'https://a.example/x'", `'https://a.example/x${t}'`], ['_https://a.example/x_', `_https://a.example/x${t}_`],
    ['https://a.example/über.', `https://a.example/über${t}.`], ['https://a.example/x?a=1&b=2', `https://a.example/x?a=1&b=2&${P}`],
  ]) eq(tagLinks(text, P), want, `the tag goes to the end of the link: ${text}`);
  for (const text of ['`https://a.example/x`', '```\ncurl https://a.example/x\n```', '<img src="https://a.example/x">', '<svg xmlns="http://www.w3.org/2000/svg">', '{"@context": "https://schema.org"}', '![a [b]](https://a.example/x)', '![a](<https://a.example/x>)']) eq(tagLinks(text, P), text, `not a link to click: ${text}`);
  eq(tagLinks('![p](https://a.example/p) [t](https://a.example/x)', P), `![p](https://a.example/p) [t](https://a.example/x${t})`, 'a link after a picture is one');
  const { tagPostLinks } = await import('../lib/utm.mjs');
  const f = tagPostLinks({ link: "https://a.example/O'Reilly", redditUrl: 'https://a.example/f?ids[]=1', tgCta: { buttons: [{ url: 'https://a.example/d_' }] }, gbp: { ctaUrl: 'https://a.example/a', redeemUrl: 'https://a.example/b' } }, P);
  eq(JSON.stringify([f.link, f.redditUrl, f.tgCta.buttons[0].url, f.gbp.ctaUrl, f.gbp.redeemUrl]), JSON.stringify([`https://a.example/O'Reilly${t}`, `https://a.example/f?ids[]=1&${P}`, `https://a.example/d_${t}`, `https://a.example/a${t}`, `https://a.example/b${t}`]), 'a link field is one whole link');
  eq(tagLinks('https://a.example/x', 'utm_source=new', { before: 'https://a.example/x?utm_source=old', keepRemoved: true }), 'https://a.example/x', 'taking it off also works after the setting changed');
  for (const odd of ['utm_source=hi!', "utm_source=o'b", 'utm_source=a_', 'utm_source=(a)']) {
    const on = tagLinks('https://a.example/x', odd);
    ok(on !== 'https://a.example/x' && tagLinks(on, odd) === on && tagLinks('https://a.example/x', odd, { before: on, keepRemoved: true }) === 'https://a.example/x', `a setting that ends in a mark: ${odd}`);
  }
  eq(utmQuery('utm_source=\ud800'), '', 'half a character in the setting is no value and no crash');
  const { mdToHtml } = await import('../lib/markdown.mjs');
  const bareUrl = tagLinks('**Read** https://a.example/x today, _now_ **https://b.example**', U);
  ok(mdToHtml(bareUrl).includes('https://a.example/x?utm_source=pendpost&amp;utm_medium=social today, <em>now</em> <strong>https://b.example?utm_source=pendpost&amp;utm_medium=social</strong>'), 'a bare link in an article is not read as emphasis');
  for (const [name, text] of [['dots', `https://a.example/x${'.'.repeat(200000)}`], ['pictures', '![ https://a.example/x '.repeat(8000)], ['brackets', `${'['.repeat(100000)}https://a.example/x`], ['backticks', '` https://a.example/x\n'.repeat(8000)]]) {
    const t0 = Date.now(); tagLinks(text, U);
    ok(Date.now() - t0 < 1500, `a long odd text does not stall the server: ${name} (${Date.now() - t0} ms)`);
  }

  // ===== in the plan =====
  const w = await import('../lib/writes.mjs');
  const { postRev, postContentHash } = await import('../lib/plans.mjs');
  const read = (id) => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts.find((p) => p.id === id);
  const at = new Date(Date.now() + 86400e3).toISOString();
  const create = (id, over, actor = 'agent:claude') => w.createPost({ campaign: 'c1', actor, post: { id, type: 'text', platforms: ['telegram'], scheduledAt: at, caption: 'Hi https://a.example/x', ...over } });
  const update = (id, fields, actor = 'agent:claude') => w.updatePost({ campaign: 'c1', postId: id, ifRev: postRev(read(id)), fields, actor });

  config('');
  await create('old');
  eq(read('old').caption, 'Hi https://a.example/x', 'without the setting the text is stored as written');
  await w.approvePost({ campaign: 'c1', postId: 'old', actor: 'owner' });
  const oldHash = read('old').approvedContentHash;
  config(U);
  ok(postContentHash(read('old')) === oldHash, 'switching it on does not make an approved post stale');
  await update('old', { scheduledAt: new Date(Date.now() + 2 * 86400e3).toISOString(), caption: read('old').caption });
  ok(postContentHash(read('old')) === oldHash && !read('old').editedSinceApproval, 'nor does a new time with the text sent back');

  await update('old', { caption: 'short' });
  ok(read('old').editedSinceApproval === true, 'an edit asks for approval again');
  await update('old', { caption: 'Hi https://a.example/x' });
  ok(postContentHash(read('old')) === oldHash && !read('old').editedSinceApproval, 'the exact approved words again are approved again');

  await create('p', { platforms: ['telegram', 'linkedin', 'discord'], title: 'T', link: 'https://a.example/l', canonicalUrl: 'https://a.example/c', tgCta: { buttons: [{ label: 'Go', url: 'https://a.example/b' }] }, dcEmbed: { title: 'T', url: 'https://a.example/e' } });
  const p = read('p');
  eq(p.caption, `Hi https://a.example/x?${Q}`, 'the stored text carries it, so preview and count do too');
  ok([p.link, p.tgCta.buttons[0].url, p.dcEmbed.url].every((u) => u.endsWith(`?${Q}`)), 'the link field, a Telegram button and a Discord card too');
  eq(p.canonicalUrl, 'https://a.example/c', 'never the canonical URL');
  await w.approvePost({ campaign: 'c1', postId: 'p', actor: 'owner' });
  const approved = JSON.stringify(read('p').approvedContentHash);
  config('utm_source=other');
  await update('p', { scheduledAt: new Date(Date.now() + 3 * 86400e3).toISOString() });
  ok(read('p').caption === p.caption && JSON.stringify(read('p').approvedContentHash) === approved && !read('p').editedSinceApproval, 'an approved post keeps the exact link when the setting changes');
  config(U);
  await update('p', { caption: 'Hi https://a.example/x' }, 'owner');
  eq(read('p').caption, 'Hi https://a.example/x', 'the owner takes it off one link by editing');
  await update('p', { caption: 'Hi https://a.example/x and https://a.example/new' });
  eq(read('p').caption, `Hi https://a.example/x and https://a.example/new?${Q}`, 'a new link still gets it');

  await create('reply', { radarReplyTo: { source: 'telegram', externalId: '1', url: 'https://t.me/a/1' } });
  eq(read('reply')?.caption ?? 'Hi https://a.example/x', 'Hi https://a.example/x', 'a Radar reply is never tagged');

  // ===== the setting =====
  const { setConfig, getConfig } = await import('../lib/config.mjs');
  const rev = () => getConfig().rev;
  const bad = setConfig({ ifRev: rev(), set: { posting: { utm: 'pendpost' } }, actor: 'owner' });
  ok(bad.code === 'invalid_input' && /utm_source=/.test(bad.message), 'a value that would add nothing is refused, with an example');
  fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ utm: 'pendpost' }));
  const old = setConfig({ ifRev: rev(), set: { posting: { utm: 'pendpost', defaultLink: 'https://a.example' } }, actor: 'owner' });
  ok(!old.code, `an old value that adds nothing does not block other settings (${old.message || 'ok'})`);
  const good = setConfig({ ifRev: rev(), set: { posting: { utm: '' } }, actor: 'owner' });
  ok(!good.code, 'an empty value turns it off');
  console.log(`\n# utm: ${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
process.exit(0);
