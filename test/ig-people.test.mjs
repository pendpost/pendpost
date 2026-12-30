#!/usr/bin/env node
// test/ig-people.test.mjs - the rules for people on an Instagram post (lib/ig-people.mjs), and that the
// Studio's copy of them says the same.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-igpeople-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const E = await import('../lib/ig-people.mjs');
const S = await import('../app/src/lib/ig-people.js');
const { usedBetas, staysOnThisMac } = await import('../lib/network-betas.mjs');
const { postContentHash } = await import('../lib/plans.mjs');
const beta = (on) => assert.ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { instagramPeople: on } } }, [CONFIG_OWNER_ACTION]: true }).ok);
const take = (v, was) => E.takeIgPeople(v, was);

test('names: one form, and what cannot be one', () => {
  for (const raw of ['luca', '@Luca', ' https://www.instagram.com/luca/ ', 'instagram.com/luca?igsh=1', 'https://instagram.com/LUCA#x']) assert.equal(E.cleanIgName(raw), 'luca');
  for (const [name, why] of [['', 'empty'], ['a b', 'space'], ['a'.repeat(31), 'long'], ['müller', 'sign'], ['a-b', 'sign'], ['a.', 'dot'], ['a..b', 'dot'], ['instagram.com/p', 'link'], ['a.b_1', null], ['a'.repeat(30), null]]) assert.equal(E.igNameProblem(name), why, name);
});

test('an address that is no person never becomes a name', () => {
  for (const raw of ['https://www.instagram.com/p/Cabc/', 'instagram.com/reel/Cabc', 'https://instagram.com/explore/', 'https://www.instagram.com/stories/highlights/1/']) assert.equal(E.igNameProblem(E.cleanIgName(raw)), 'link', raw);
  for (const raw of ['https://de.instagram.com/luca/', 'https://www.instagram.com/stories/luca/123/', 'https://instagram.com/_u/luca', 'https://www.instagram.com/luca/reels/']) assert.equal(E.cleanIgName(raw), 'luca', raw);
});

test('what is stored', () => {
  beta(true);
  assert.deepEqual(take({ tags: ['@Luca', { name: 'luca' }, { name: 'mia', x: 0.12345, y: 1, file: 'data/media/a.jpg' }], coauthors: ['Luca', '@luca'] }).value, { tags: [{ name: 'luca' }, { name: 'mia', x: 0.123, y: 1, file: 'a.jpg' }], coauthors: ['luca'] });
  assert.deepEqual(take({ tags: [{ name: 'luca', file: 'a.jpg' }, { name: 'luca', file: 'b.jpg' }] }).value.tags.length, 2, 'once per picture');
  for (const nobody of [null, undefined, {}, { tags: [], coauthors: [] }]) assert.equal(take(nobody).value, null);
  const twenty = Array.from({ length: 20 }, (_, i) => `n${i}`);
  assert.ok(take({ tags: twenty, coauthors: ['a', 'b', 'c'] }).value);
  for (const wrong of [[], 'x', false, { tags: 'x' }, { people: [] }, { tags: [{ name: 'a b' }] }, { tags: [{}] }, { tags: [null] }, { tags: [{ name: 'a', x: 0.5 }] }, { tags: [{ name: 'a', x: 2, y: 0 }] }, { tags: [{ name: 'a', x: '0', y: '0' }] }, { tags: [{ name: 'a', file: 1 }] }, { tags: [...twenty, 'one.more'] }, { coauthors: ['a', 'b', 'c', 'd'] }, { coauthors: [{}] }]) {
    assert.equal(take(wrong).error?.code, 'invalid_input', JSON.stringify(wrong)?.slice(0, 80));
  }
});

test('switched off: names can go, none can come or move', () => {
  beta(false);
  const was = { tags: [{ name: 'luca', x: 0.1, y: 0.2 }, { name: 'mia' }], coauthors: ['club'] };
  assert.deepEqual(take(was, was).value, was);
  assert.deepEqual(take({ tags: [was.tags[1]] }, was).value, { tags: [{ name: 'mia' }], coauthors: [] });
  assert.equal(take(null, was).value, null);
  for (const more of [{ ...was, coauthors: ['club', 'x'] }, { ...was, tags: [{ name: 'luca', x: 0.3, y: 0.2 }] }, { tags: [], coauthors: ['mia'] }]) assert.equal(take(more, was).error?.code, 'disabled');
});

test('the Studio says the same as the engine', () => {
  for (const raw of ['@Luca', 'instagram.com/a/b', 'a b', 'ä', '', 'x'.repeat(40), 'HTTPS://WWW.Instagram.com/Q/', 'instagram.com/p/x', 'a.', 'a..b', 'https://de.instagram.com/stories/luca/1']) {
    assert.equal(S.cleanIgName(raw), E.cleanIgName(raw));
    assert.equal(S.igNameProblem(S.cleanIgName(raw)), E.igNameProblem(E.cleanIgName(raw)));
  }
  for (const k of ['IG_TAGS_MAX', 'IG_COAUTHORS_MAX', 'IG_NAME_MAX']) assert.equal(S[k], E[k]);
  const igPeople = { tags: [{ name: 'a' }, { name: 'b', file: 'two.jpg' }, { name: 'c', file: 'v.mp4' }, { name: 'd', file: 'gone.jpg' }, { name: 'e', x: 0.5, y: 0.5, file: 'one.jpg' }], coauthors: ['k'] };
  for (const [type, files] of [['carousel', ['one.jpg', 'two.jpg', 'v.mp4']], ['carousel', ['v.mp4', 'one.jpg']], ['image', ['one.jpg']], ['reel', ['v.mp4']], ['image', [null]]]) {
    const post = { type, igPeople, ...(type === 'carousel' ? { mediaItems: files.map((f) => ({ path: `data/media/${f}` })) } : { path: files[0] }) };
    const [e, s] = [E.igPeopleOf(post), S.sentTags(post, files)];
    assert.deepEqual([s.tags, s.left], [e.tags, e.left], `${type} ${files}`);
    if (type === 'image') assert.deepEqual(S.placed(s.tags).map(({ x, y }) => [x, y]), E.userTags(e.tags).map(({ x, y }) => [x, y]));
  }
});

test('one person once per picture, also when a tag names no file', () => {
  const post = { type: 'carousel', mediaItems: [{ path: 'a.jpg' }, { path: 'b.jpg' }], igPeople: { tags: [{ name: 'luca' }, { name: 'luca', file: 'a.jpg', x: 0.2, y: 0.3 }, { name: 'luca', file: 'b.jpg' }], coauthors: [] } };
  const want = [{ name: 'luca', file: 'a.jpg', x: 0.2, y: 0.3 }, { name: 'luca', file: 'b.jpg' }];
  assert.deepEqual(E.igPeopleOf(post).tags, want);
  assert.deepEqual(S.sentTags(post, ['a.jpg', 'b.jpg']).tags, want);
});

test('part of what is approved, and only on this Mac', () => {
  const post = { type: 'image', platforms: ['instagram'], path: 'a.jpg' };
  assert.equal(postContentHash({ ...post, igPeople: null }), postContentHash(post));
  assert.notEqual(postContentHash({ ...post, igPeople: { tags: [{ name: 'a' }], coauthors: [] } }), postContentHash(post));
  const withPeople = { ...post, igPeople: { tags: [], coauthors: ['a'] } };
  assert.deepEqual(usedBetas(withPeople), ['instagramPeople']);
  assert.equal(staysOnThisMac(withPeople), true);
  assert.equal(staysOnThisMac(post), false);
  assert.deepEqual(usedBetas({ ...withPeople, platforms: ['x'] }), [], 'the names do nothing without Instagram');
});
