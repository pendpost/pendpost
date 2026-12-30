#!/usr/bin/env node
// test/ig-people-engine.test.mjs - people on an Instagram post, from the agent's call to the network:
// the real writes, scheduler and engine against a fake Instagram (fixtures/more-networks.mjs).
import assert from 'node:assert';
import { DAY, WS, edit, finish, going, later, lose, net, ok, postOf, retries, run, setNet, w } from './fixtures/lost-answer-setup.mjs';
import fs from 'node:fs';
import path from 'node:path';

const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { loadPlanStore } = await import('../lib/plans.mjs');
const { cloudFiresPostFor } = await import('../lib/capabilities.mjs');
const cfg = (posting, owner = true) => setConfig({ ifRev: getConfig().rev, actor: owner ? 'owner' : 'agent:x', set: { posting }, ...(owner ? { [CONFIG_OWNER_ACTION]: true } : {}) });
const beta = (on) => assert.ok(cfg({ beta: { instagramPeople: on } }).ok);
for (const f of ['two.png', 'three.png']) fs.copyFileSync(path.join(WS, 'data', 'media', 'pic.png'), path.join(WS, 'data', 'media', f));
const img = 'https://img.test/p.png';
let n = 0;
const make = (igPeople, extra = {}) => { n += 1; return w.createPost({ campaign: 'c', actor: 'agent:claude', post: { id: `g${n}`, type: 'image', platforms: ['instagram'], caption: `N${n}N`, path: 'data/media/pic.png', imageUrl: img, scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString(), igPeople, ...extra } }); };
const due = (id) => edit(id, (p) => { p.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
const approve = (id) => w.approvePost({ campaign: 'c', postId: id, actor: 'owner' });
async function out(igPeople, extra = {}) {
  const c = await make(igPeople, extra);
  assert.ok(c.ok, JSON.stringify(c));
  const id = `g${n}`;
  const a = await approve(id);
  assert.ok(a.ok, JSON.stringify(a));
  due(id);
  setNet((d) => { d.calls = []; d.containers = {}; });
  await run();
  return { id, tag: `N${n}N`, post: postOf(id) };
}
const live = (tag) => going(tag)[0]?.sent;
const calls = (p) => net().calls.filter((c) => c.net === 'instagram' && c.method === 'POST' && c.path.endsWith(p)).length;
const luca = { tags: [{ name: 'luca' }] };

try {
  // off is off
  beta(false);
  let r = await make(luca);
  ok(!r.ok && r.code === 'disabled' && /posting\.beta\.instagramPeople/.test(r.message), 'off: a new post with people is refused, and says which switch');
  r = await make(null);
  ok(r.ok, 'off: a post without people is made as ever');
  let id = `g${n}`;
  const upd = (fields) => w.updatePost({ campaign: 'c', postId: id, ifRev: loadPlanStore().campaigns.flatMap((c) => c.posts).find((p) => p.id === id).rev, fields, actor: 'agent:claude' });
  r = await upd({ igPeople: luca });
  ok(r.code === 'disabled' && !postOf(id).igPeople, 'off: no name gets on a post by an edit');
  edit(id, (p) => { p.igPeople = { tags: [{ name: 'luca' }], coauthors: [] }; });
  r = await approve(id);
  ok(!r.ok && JSON.stringify(r).includes('posting.beta.instagramPeople'), 'off: a post with people from elsewhere is not approved');
  edit(id, (p) => { p.approval = 'approved'; p.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
  setNet((d) => { d.calls = []; });
  await run();
  ok(calls('/media') === 0 && calls('/media_publish') === 0, 'off: approved around the check, it still asks Instagram nothing');
  ok(cfg({ beta: { instagramPeople: true } }, false).code && cfg({ igNameRefused: 'drop' }, false).code, 'an agent can neither switch it on nor let posts go out without a name');

  // on
  beta(true);
  let p = await out({ tags: [{ name: '@Luca', x: 0.25, y: 0.5 }, { name: 'mia' }, { name: 'https://www.instagram.com/noa/' }], coauthors: ['Velo.Club'] });
  ok(p.post.igMediaId && p.post.status === 'posted', 'on: it goes out');
  assert.deepEqual(JSON.parse(live(p.tag).user_tags), [{ username: 'luca', x: 0.25, y: 0.5 }, { username: 'mia', x: 0.333, y: 0.92 }, { username: 'noa', x: 0.667, y: 0.92 }]);
  assert.deepEqual(JSON.parse(live(p.tag).collaborators), ['velo.club']);
  ok(true, 'the people are sent, those without a place at the bottom edge side by side');
  ok(postOf(p.id).approvedBetas.includes('instagramPeople'), 'the approval remembers that people were allowed');
  p = await out(null);
  ok(!('user_tags' in live(p.tag)) && !('collaborators' in live(p.tag)), 'a post without people is sent exactly as before');

  // what an approval covers
  r = await make({ tags: [{ name: 'luca', x: 0.1, y: 0.1 }], coauthors: ['mia'] });
  id = `g${n}`;
  await approve(id);
  for (const [what, igPeople] of [['another name', { tags: [{ name: 'lena', x: 0.1, y: 0.1 }], coauthors: ['mia'] }], ['another place', { tags: [{ name: 'luca', x: 0.2, y: 0.1 }], coauthors: ['mia'] }], ['a co-author less', { tags: [{ name: 'luca', x: 0.1, y: 0.1 }] }]]) {
    edit(id, (x) => { x.igPeople = { tags: igPeople.tags, coauthors: igPeople.coauthors || [] }; x.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
    setNet((d) => { d.calls = []; });
    await run();
    ok(calls('/media') === 0 && !postOf(id).igMediaId, `${what} after the approval: not sent`);
  }
  edit(id, (x) => { x.executionMode = 'parked'; });

  // switched off after the approval
  r = await make(luca);
  id = `g${n}`;
  await approve(id);
  beta(false);
  due(id);
  await run();
  ok(live(`N${n}N`)?.user_tags, 'switched off after the approval: it goes out as approved');
  beta(true);

  // kinds
  p = await out({ tags: [{ name: 'luca', file: 'two.png' }, { name: 'mia', file: 'data/media/pic.png' }, { name: 'noa', file: 'clip.mp4' }, { name: 'old', file: 'gone.png' }], coauthors: ['club'] }, { type: 'carousel', path: undefined, imageUrl: undefined, mediaItems: [{ path: 'data/media/pic.png', url: img }, { path: 'data/media/two.png', url: img }, { path: 'data/media/clip.mp4' }] });
  const kids = Object.values(net().containers).map((c) => c.sent);
  ok(kids.length === 4 && JSON.parse(kids[0].user_tags)[0].username === 'mia' && JSON.parse(kids[1].user_tags)[0].username === 'luca', 'carousel: a tag goes with its picture');
  ok(!kids[2].user_tags && !kids[3].user_tags && JSON.parse(kids[3].collaborators)[0] === 'club', 'carousel: none on the video, none on a picture that is gone, the co-author on the whole post');
  p = await out({ tags: [{ name: 'luca', x: 0.2, y: 0.2 }], coauthors: ['club'] }, { type: 'reel', path: 'data/media/clip.mp4', imageUrl: undefined });
  ok(live(p.tag).media_type === 'REELS' && live(p.tag).user_tags === '[{"username":"luca"}]' && live(p.tag).collaborators === '["club"]', 'reel: a tag without a place, and the co-author');
  p = await out({ tags: [{ name: 'luca' }], coauthors: ['club'] }, { type: 'story', path: 'data/media/clip.mp4', imageUrl: undefined });
  const story = Object.values(net().containers)[0]?.sent;
  ok(p.post.igMediaId && story.media_type === 'STORIES' && story.user_tags && !story.collaborators, 'story: the tag, no co-author');

  // a name Instagram does not take
  for (const [how, scene] of [['said with code 110', {}], ['said with a general code', { badSays: { code: 100, message: 'Invalid parameter' } }], ['said only when it is published', { badAt: 'publish' }]]) {
    setNet((d) => { d.badNames = ['ghost']; delete d.badSays; delete d.badAt; Object.assign(d, scene); });
    p = await out({ tags: [{ name: 'luca' }, { name: 'ghost' }], coauthors: ['club'] });
    ok(!p.post.igMediaId && going(p.tag).length === 0 && p.post.publishHold?.code === 'ig_name_refused' && p.post.publishHold.lane === 'instagram', `${how}: nothing is out, the post waits`);
    assert.deepEqual(p.post.igPeopleResult.refused, ['ghost']);
    ok(/@ghost/.test(p.post.publishHold.message) && !/luca|club/.test(p.post.publishHold.message), `${how}: the name is named, and no other`);
    const before = net().calls.length;
    await retries(p.id, 2);
    ok(net().calls.length === before, `${how}: not tried again by itself`);
  }
  // he takes the name out
  id = p.id;
  r = await upd({ igPeople: { tags: [{ name: 'luca' }], coauthors: ['club'] } });
  assert.ok(r.ok, JSON.stringify(r));
  r = await w.approvePost({ campaign: 'c', postId: id, actor: 'owner', late: 'now' });
  assert.ok(r.ok, JSON.stringify(r));
  await run();
  ok(postOf(id).igMediaId && going(p.tag).length === 1 && !postOf(id).igPeopleResult, 'the name taken out and approved again: out once');

  // he prefers it without the name
  assert.ok(cfg({ igNameRefused: 'drop' }).ok);
  for (const [how, scene] of [['container', {}], ['publish', { badAt: 'publish' }]]) {
    setNet((d) => { delete d.badAt; Object.assign(d, scene); });
    p = await out({ tags: [{ name: 'luca' }, { name: 'ghost' }], coauthors: ['club'] });
    ok(p.post.igMediaId && going(p.tag).length === 1 && !live(p.tag).user_tags.includes('ghost') && live(p.tag).user_tags.includes('luca') && live(p.tag).collaborators === '["club"]', `drop, ${how}: out once, without that name only`);
    assert.deepEqual(p.post.igPeopleResult.without, ['ghost']);
  }
  assert.ok(cfg({ igNameRefused: 'hold' }).ok);
  setNet((d) => { delete d.badNames; delete d.badAt; });

  // other troubles stay what they are
  setNet((d) => { d.fail = { 'instagram POST': 400 }; });
  p = await out(luca);
  ok(!p.post.igMediaId && p.post.publishHold?.code !== 'ig_name_refused' && !p.post.igPeopleResult, 'a refusal that has nothing to do with people is not blamed on them');
  setNet((d) => { delete d.fail; });
  await retries(p.id, 2);
  ok(postOf(p.id).igMediaId && live(p.tag).user_tags, 'and the next try sends it with the people');
  await make(luca); id = `g${n}`; const tag = `N${n}N`;
  await approve(id); due(id);
  lose('instagram', 'drop');
  await run();
  await retries(id);
  ok(going(tag).length === 1, 'a lost answer: there once');

  // this Mac only
  const dto = loadPlanStore().campaigns.flatMap((c) => c.posts);
  ok(dto.find((x) => x.id === id).cloudFires === false, 'a post with people stays on this Mac');
  assert.equal(typeof cloudFiresPostFor, 'function');

  // the answers of the co-authors
  p = await out({ coauthors: ['club', 'mia'] });
  setNet((d) => { d.answers = [{ id: '1', username: 'Club', invite_status: 'Accepted' }, { id: '2', username: 'mia', invite_status: 'Pending' }]; });
  const { execScript } = w;
  const read = () => execScript('scripts/meta-social.mjs', ['insights', '--plan', path.join(WS, 'data', 'plans', 'c', 'post-plan.json'), '--only', p.id, '--json'], 60_000);
  await read();
  assert.deepEqual(postOf(p.id).igCoauthors?.list, [{ name: 'club', state: 'accepted' }, { name: 'mia', state: 'open' }]);
  ok(true, 'read with the numbers: who accepted, and who gave no answer yet');
  ok(postOf(p.id).approvedContentHash && loadPlanStore().campaigns.flatMap((c) => c.posts).find((x) => x.id === p.id).editedSinceApproval === false, 'that is no edit of the post');
  setNet((d) => { delete d.answers; });
  const again = await read();
  ok(again.envelope?.results?.some((x) => x.ok) && postOf(p.id).igCoauthors.list[0].state === 'accepted', 'when Instagram does not say, the numbers count and the last answer stays');

  // an independent attempt to break it (29.12.2026)
  const once = (scene) => setNet((d) => { delete d.badNames; delete d.badAt; delete d.badSays; delete d.busyAt; d.nth = 0; Object.assign(d, scene); });
  const trio = { tags: [{ name: 'luca' }, { name: 'mia' }], coauthors: ['club'] };
  for (const mode of ['hold', 'drop']) {
    assert.ok(cfg({ igNameRefused: mode }).ok);
    once({ busyAt: { from: 1, to: 1, code: 24 } });
    p = await out(trio);
    ok(live(p.tag)?.collaborators === '["club"]' && JSON.parse(live(p.tag).user_tags).length === 2 && !p.post.igPeopleResult, `${mode}: one passing no loses nobody`);
    once({ badNames: ['ghost'], busyAt: { from: 4, to: 5, code: 80002 } });
    p = await out({ tags: [{ name: 'ghost' }, ...trio.tags], coauthors: ['club'] });
    ok(!p.post.igMediaId && !p.post.igPeopleResult && !p.post.publishHold, `${mode}: a limit while asking about the names blames nobody, it is tried again later`);
  }
  once({ badNames: ['ghost'] });
  lose('instagram', 'drop');
  p = await out({ tags: [{ name: 'luca' }, { name: 'ghost' }], coauthors: [] });
  await retries(p.id, 3);
  ok(going(p.tag).length === 1 && postOf(p.id).igPeopleResult?.without?.[0] === 'ghost', 'drop: he is told who was left out, also when the answer was lost');
  once({ badNames: ['ghost'] });
  assert.ok(cfg({ igNameRefused: 'hold' }).ok);
  p = await out({ tags: [{ name: 'ghost' }], coauthors: [] }, { platforms: ['instagram', 'telegram'] });
  await retries(p.id, 2);
  ok(!postOf(p.id).igMediaId && postOf(p.id).tgMessageId && postOf(p.id).publishHold?.lane === 'instagram' && going(p.tag).length === 1, 'a refused name stops Instagram alone: the other network is out once, and Instagram still waits for him');
  once({});
  fs.mkdirSync(path.join(WS, 'data/media/b'), { recursive: true });
  fs.copyFileSync(path.join(WS, 'data/media/pic.png'), path.join(WS, 'data/media/b/pic.png'));
  p = await out({ tags: [{ name: 'luca', file: 'pic.png' }] }, { type: 'carousel', path: undefined, imageUrl: undefined, mediaItems: [{ path: 'data/media/pic.png', url: img }, { path: 'data/media/b/pic.png', url: img }] });
  ok(Object.values(net().containers).filter((c) => c.sent.user_tags).length === 1, 'two pictures of the same name: one tag, on the first');
} catch (err) { ok(false, `the test itself broke: ${err.stack}`); }
finish('ig-people-engine');
