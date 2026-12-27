#!/usr/bin/env node
// test/media-after-post.test.mjs - docs/specs/media-cleanup.md sections 5 and 6 (2026-12-12):
// the per-post choice (mediaAfterPost / mediaGraceDays), the project rule by channel, allDone,
// covers, the media_after_post verb and the post fate read. The default deletes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-media-after-post-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';

const { planCleanup, mediaCleanup, mediaCleanupSweep, postAsk, cleanupConfig } = await import('../lib/media-cleanup.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const { setConfig, getConfig } = await import('../lib/config.mjs');
const { updatePost, createPost, setMediaAfterPost, getMediaAfterPost } = await import('../lib/writes.mjs');
const { postContentHash, postRev } = await import('../lib/plans.mjs');

const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const ahead = (days) => new Date(NOW + days * DAY).toISOString();
const mediaDir = path.join(WS, 'data', 'media');
const plansDir = path.join(WS, 'data', 'plans');

function setConfigCleanup(mc) {
  fs.rmSync(path.join(WS, 'config.json'), { force: true });
  if (!mc) return;
  const cfg = getConfig();
  const r = setConfig({ ifRev: cfg.rev, actor: 'agent:test', set: { posting: { mediaCleanup: mc } } });
  assert.equal(r.ok, true, JSON.stringify(r));
}

function setup({ files = {}, plans = {}, cleanup = null }) {
  fs.rmSync(path.join(WS, 'data'), { recursive: true, force: true });
  fs.rmSync(path.join(WS, 'state.json'), { force: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  for (const [name, spec] of Object.entries(files)) {
    const abs = path.join(mediaDir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, spec.content || `bytes of ${name}`);
    const t = (NOW - (spec.ageDays ?? 30) * DAY) / 1000;
    fs.utimesSync(abs, t, t);
  }
  const entries = [];
  for (const [id, posts] of Object.entries(plans)) {
    fs.mkdirSync(path.join(plansDir, id), { recursive: true });
    fs.writeFileSync(path.join(plansDir, id, 'post-plan.json'), JSON.stringify({ campaign: id, timezone: 'UTC', posts }, null, 2));
    entries.push({ id, path: `data/plans/${id}/post-plan.json`, active: true });
  }
  fs.mkdirSync(plansDir, { recursive: true });
  fs.writeFileSync(path.join(plansDir, 'active-plans.json'), JSON.stringify({ plans: entries }, null, 2));
  const st = loadState();
  for (const k of Object.keys(st)) delete st[k];
  st.assets = {};
  saveState();
  setConfigCleanup(cleanup);
}

const posted = (id, file, days, extra = {}) => ({ id, type: 'reel', platforms: ['instagram'], path: `data/media/${file}`, status: 'posted', postedAt: ago(days), scheduledAt: ago(days), approval: 'approved', ...extra });
const planned = (id, file, extra = {}) => ({ id, type: 'reel', platforms: ['youtube'], path: `data/media/${file}`, status: 'planned', scheduledAt: ahead(3), approval: 'approved', ...extra });
const names = (rows) => rows.map((r) => r.file).sort();
const kept = (plan, file) => plan.kept.find((k) => k.file === file);
const exists = (f) => fs.existsSync(path.join(mediaDir, f));
const readPost = (campaign, id) => JSON.parse(fs.readFileSync(path.join(plansDir, campaign, 'post-plan.json'), 'utf8')).posts.find((p) => p.id === id);

test('the default deletes nothing: a done post with no choice and no project rule stays', async () => {
  setup({ files: { 'a.mp4': {} }, plans: { c: [posted('p', 'a.mp4', 30)] } });
  const plan = planCleanup({ now: NOW });
  assert.equal(plan.deletable.length, 0);
  assert.equal(kept(plan, 'a.mp4').reason, 'no-delete-rule');
  const run = await mediaCleanup({ dryRun: false, actor: 'agent:test', fetchMedia: async () => ({ present: false }) });
  assert.equal(run.deleted.length, 0);
  assert.ok(exists('a.mp4'));
});

test('a post that says delete: deletable once done and past grace, named in the report and the activity row', async () => {
  setup({ files: { 'a.mp4': { content: 'x'.repeat(100) }, 'b.mp4': {} }, plans: { c: [posted('p', 'a.mp4', 30, { mediaAfterPost: 'delete' }), posted('q', 'b.mp4', 30)] } });
  const plan = planCleanup({ now: NOW });
  assert.deepEqual(names(plan.deletable), ['a.mp4']);
  assert.equal(plan.deletable[0].allowedBy, 'post-override');
  assert.deepEqual(plan.deletable[0].allowedByPosts, ['c/p']);
  const run = await mediaCleanup({ dryRun: false, actor: 'agent:test', fetchMedia: async () => ({ present: false }) });
  assert.deepEqual(run.deleted.map((d) => d.file), ['a.mp4']);
  assert.equal(run.deletable[0].estimate, undefined, 'internal fields stay internal');
  assert.equal(run.deletable[0]._refs, undefined);
  assert.ok(!exists('a.mp4') && exists('b.mp4'));
  const row = loadState().activity.find((a) => a.action === 'media-cleanup');
  assert.equal(row.files[0].allowedBy, 'post-override');
});

test('keep wins: a file two posts share stays when one says keep, even if the other says delete', () => {
  setup({
    files: { 'twin.mp4': {} },
    plans: { c: [posted('ig', 'twin.mp4', 30, { mediaAfterPost: 'delete' }), posted('x', 'twin.mp4', 30, { platforms: ['x'], mediaAfterPost: 'keep' })] },
    cleanup: { enabled: true },
  });
  const plan = planCleanup({ now: NOW, allDone: true });
  assert.equal(plan.deletable.length, 0);
  assert.equal(kept(plan, 'twin.mp4').reason, 'pinned-by-post');
  assert.deepEqual(kept(plan, 'twin.mp4').posts, ['c/x']);
});

test('the project rule deletes after every post, for the listed channels only', () => {
  setup({
    files: { 'ig.mp4': {}, 'yt.mp4': {} },
    plans: { c: [posted('ig', 'ig.mp4', 30), posted('yt', 'yt.mp4', 30, { platforms: ['youtube'] })] },
    cleanup: { enabled: true, platforms: ['instagram', 'x'] },
  });
  const plan = planCleanup({ now: NOW });
  assert.deepEqual(names(plan.deletable), ['ig.mp4']);
  assert.equal(plan.deletable[0].allowedBy, 'project-rule');
  assert.equal(kept(plan, 'yt.mp4').reason, 'no-delete-rule');
  // [] = every channel
  setConfigCleanup({ enabled: true, platforms: [] });
  assert.deepEqual(names(planCleanup({ now: NOW }).deletable), ['ig.mp4', 'yt.mp4']);
});

test('postAsk: keep, delete, project rule, allDone, neutral', () => {
  const on = { enabled: true, graceDays: 7, platforms: ['instagram'], covers: false };
  const off = { enabled: false, graceDays: 7, platforms: [], covers: false };
  assert.deepEqual(postAsk({ mediaAfterPost: 'keep', platforms: ['instagram'] }, on), { ask: 'keep', via: 'post-override' });
  assert.deepEqual(postAsk({ mediaAfterPost: 'delete', platforms: ['x'] }, off), { ask: 'delete', via: 'post-override' });
  assert.deepEqual(postAsk({ platforms: ['instagram'] }, on), { ask: 'delete', via: 'project-rule' });
  assert.deepEqual(postAsk({ platforms: ['x'] }, on), { ask: null, via: null });
  assert.deepEqual(postAsk({ platforms: ['x'] }, off, { allDone: true }), { ask: 'delete', via: 'all-done-run' });
});

test('allDone: a manual run frees every done file, keep still wins', async () => {
  setup({ files: { 'n.mp4': {}, 'k.mp4': {} }, plans: { c: [posted('n', 'n.mp4', 30), posted('k', 'k.mp4', 30, { mediaAfterPost: 'keep' })] } });
  const dry = await mediaCleanup({ actor: 'agent:test', allDone: true });
  assert.deepEqual(names(dry.deletable), ['n.mp4']);
  assert.equal(dry.deletable[0].allowedBy, 'all-done-run');
  assert.equal(dry.allDone, true);
  const bad = await mediaCleanup({ actor: 'agent:test', allDone: 'yes' });
  assert.equal(bad.code, 'invalid_input');
});

test('per-post grace: mediaGraceDays 0 goes now, the longest grace guards the mtime check', () => {
  setup({
    files: { 'fast.mp4': { ageDays: 3 }, 'shared.mp4': { ageDays: 3 } },
    plans: { c: [
      posted('f', 'fast.mp4', 2, { mediaAfterPost: 'delete', mediaGraceDays: 0 }),
      posted('s1', 'shared.mp4', 2, { mediaAfterPost: 'delete', mediaGraceDays: 0 }),
      posted('s2', 'shared.mp4', 2, { platforms: ['x'] }),
    ] },
  });
  const plan = planCleanup({ now: NOW });
  assert.deepEqual(names(plan.deletable), ['fast.mp4']);
  // s2 has the project grace (7 days): the file waits for it.
  assert.equal(kept(plan, 'shared.mp4').reason, 'in-grace');
});

test('a twin that is not posted yet keeps the file; the fate says it waits for that post', () => {
  setup({ files: { 'w.mp4': {} }, plans: { c: [posted('ig', 'w.mp4', 20, { mediaAfterPost: 'delete' }), planned('yt', 'w.mp4')] } });
  const plan = planCleanup({ now: NOW });
  assert.equal(kept(plan, 'w.mp4').reason, 'needed');
  const f = getMediaAfterPost({ campaign: 'c', postId: 'ig' });
  assert.equal(f.ok, true);
  assert.equal(f.mode, 'delete');
  assert.equal(f.fate.state, 'waits');
  assert.deepEqual(f.fate.by.map((b) => b.postId), ['yt']);
  assert.ok(f.fate.at, 'an estimate from the planned time + grace');
});

test('covers: with covers on, the render sibling and a cover-only image go with their video', async () => {
  setup({
    files: { 'v.mp4': {}, 'v.jpg': {}, 'thumbs/v-cover.png': {}, 'shared-cover.png': {}, 'other.mp4': {} },
    plans: { c: [
      posted('p', 'v.mp4', 30, { mediaAfterPost: 'delete', cover: { path: 'data/media/thumbs/v-cover.png' } }),
      posted('o', 'other.mp4', 30, { mediaAfterPost: 'delete', cover: { path: 'data/media/shared-cover.png' } }),
      // shared-cover.png is also a post's own image: never a cover to delete
      { id: 'img', type: 'image', platforms: ['instagram'], path: 'data/media/shared-cover.png', status: 'posted', postedAt: ago(30), approval: 'approved' },
    ] },
    cleanup: { covers: true },
  });
  const plan = planCleanup({ now: NOW });
  assert.deepEqual(names(plan.deletable), ['other.mp4', 'thumbs/v-cover.png', 'v.jpg', 'v.mp4']);
  assert.ok(plan.deletable.filter((d) => d.cover).every((d) => d.allowedBy === 'post-override'));
  await mediaCleanup({ dryRun: false, actor: 'agent:test', fetchMedia: async () => ({ present: false }) });
  assert.ok(exists('shared-cover.png'));
  assert.ok(!exists('v.jpg') && !exists('thumbs/v-cover.png'));
  // covers off: images always stay
  setup({ files: { 'v.mp4': {}, 'v.jpg': {} }, plans: { c: [posted('p', 'v.mp4', 30, { mediaAfterPost: 'delete' })] } });
  assert.deepEqual(names(planCleanup({ now: NOW }).deletable), ['v.mp4']);
});

test('a cover stays while its post still has a video that is not going', () => {
  setup({
    files: { 'a.mp4': {}, 'b.mp4': {}, 'c.png': {} },
    plans: { c: [
      { ...posted('p', 'a.mp4', 30, { mediaAfterPost: 'delete' }), file: 'b.mp4', cover: { path: 'data/media/c.png' } },
      planned('q', 'b.mp4'),
    ] },
    cleanup: { covers: true },
  });
  const plan = planCleanup({ now: NOW });
  assert.deepEqual(names(plan.deletable), ['a.mp4']);
});

test('the hourly run works for every project: a post that says delete is enough, the switch can stay off', async () => {
  setup({ files: { 'a.mp4': {} }, plans: { c: [posted('p', 'a.mp4', 30, { mediaAfterPost: 'delete' })] } });
  assert.equal(cleanupConfig().enabled, false);
  const res = await mediaCleanupSweep({ now: NOW });
  assert.equal(res.ok, true);
  assert.ok(!exists('a.mp4'));
  // and it runs at most once an hour
  assert.equal(await mediaCleanupSweep({ now: NOW + 30 * 60 * 1000 }), null);
  assert.equal((await mediaCleanupSweep({ now: NOW + 61 * 60 * 1000 })).ok, true);
});

test('update: the choice is not content - no re-approval, no failure reset, the hash stays (golden)', async () => {
  const base = posted('p', 'a.mp4', 30);
  const golden = postContentHash(base);
  assert.equal(postContentHash({ ...base, mediaAfterPost: 'delete', mediaGraceDays: 2 }), golden, 'mediaAfterPost/mediaGraceDays are outside the content hash');
  setup({ files: { 'a.mp4': {} }, plans: { c: [{ ...base, approvedContentHash: golden, publishRetry: { n: 1 } }] } });
  const r = await updatePost({ campaign: 'c', postId: 'p', ifRev: postRev(readPost('c', 'p')), fields: { mediaAfterPost: 'delete', mediaGraceDays: 2 }, actor: 'agent:test' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const after = readPost('c', 'p');
  assert.equal(after.mediaAfterPost, 'delete');
  assert.equal(after.mediaGraceDays, 2);
  assert.equal(after.editedSinceApproval, undefined);
  assert.equal(after.failureResetAt, undefined, 'a media-only edit is not a remediation');
  assert.deepEqual(after.publishRetry, { n: 1 });
  // 'default' and null clear it back to the project rule
  const r2 = await updatePost({ campaign: 'c', postId: 'p', ifRev: postRev(after), fields: { mediaAfterPost: 'default', mediaGraceDays: null }, actor: 'agent:test' });
  assert.equal(r2.ok, true);
  assert.equal(readPost('c', 'p').mediaAfterPost, undefined);
  assert.equal(readPost('c', 'p').mediaGraceDays, undefined);
  const bad = await updatePost({ campaign: 'c', postId: 'p', ifRev: postRev(readPost('c', 'p')), fields: { mediaAfterPost: 'shred' }, actor: 'agent:test' });
  assert.equal(bad.code, 'invalid_input');
  const bad2 = await updatePost({ campaign: 'c', postId: 'p', ifRev: postRev(readPost('c', 'p')), fields: { mediaGraceDays: 400 }, actor: 'agent:test' });
  assert.equal(bad2.code, 'invalid_input');
});

test('create: the choice persists only when set', async () => {
  setup({ files: { 'n.mp4': {} }, plans: { c: [] } });
  const a = await createPost({ campaign: 'c', post: { id: 'n1', type: 'reel', platforms: ['instagram'], scheduledAt: ahead(2), path: 'data/media/n.mp4', mediaAfterPost: 'delete', mediaGraceDays: 1 }, actor: 'agent:test' });
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = await createPost({ campaign: 'c', post: { id: 'n2', type: 'reel', platforms: ['instagram'], scheduledAt: ahead(2), path: 'data/media/n.mp4', mediaAfterPost: 'default' }, actor: 'agent:test' });
  assert.equal(b.ok, true);
  assert.equal(readPost('c', 'n1').mediaAfterPost, 'delete');
  assert.equal(readPost('c', 'n1').mediaGraceDays, 1);
  assert.equal('mediaAfterPost' in readPost('c', 'n2'), false);
});

test('media_after_post: many posts in one call, per-post results with the fate, one activity row per change', async () => {
  setup({ files: { 'a.mp4': {}, 'b.mp4': {} }, plans: { c: [planned('a', 'a.mp4'), planned('b', 'b.mp4')], d: [] } });
  const r = await setMediaAfterPost({ posts: [{ campaign: 'c', postId: 'a' }, { campaign: 'c', postId: 'b' }, { campaign: 'c', postId: 'nope' }, { campaign: 'zz', postId: 'a' }], mode: 'delete', actor: 'agent:test' });
  assert.equal(r.ok, false);
  assert.equal(r.changed, 2);
  assert.equal(r.failed, 2);
  assert.deepEqual(r.results.map((x) => x.ok), [true, true, false, false]);
  assert.equal(r.results[2].code, 'unknown_post');
  assert.equal(r.results[3].code, 'unknown_campaign');
  // a partial failure is an error body: a real code and message beside the per-post results
  assert.equal(r.code, 'invalid_input');
  assert.match(r.message, /2 of 4 posts could not be set and the other 2 were written/);
  assert.match(r.results[2].message, /unknown post nope/);
  assert.match(r.results[3].message, /unknown campaign: zz/);
  assert.equal(r.results[0].fate.state, 'deletes');
  assert.ok(r.results[0].fate.at);
  assert.equal(readPost('c', 'a').mediaAfterPost, 'delete');
  assert.equal(loadState().activity.filter((x) => x.action === 'post-update').length, 2);
  // idempotent: the same call again changes nothing and logs nothing
  const again = await setMediaAfterPost({ posts: [{ campaign: 'c', postId: 'a' }], mode: 'delete', actor: 'agent:test' });
  assert.equal(again.changed, 0);
  assert.equal(loadState().activity.filter((x) => x.action === 'post-update').length, 2);
  const keep = await setMediaAfterPost({ posts: [{ campaign: 'c', postId: 'a' }], mode: 'keep', actor: 'agent:test' });
  assert.equal(keep.results[0].fate.state, 'keeps');
  const def = await setMediaAfterPost({ posts: [{ campaign: 'c', postId: 'a' }], mode: 'default', actor: 'agent:test' });
  assert.equal(def.results[0].mode, null);
  assert.equal(def.results[0].fate.state, 'stays');
  for (const bad of [{ posts: [], mode: 'delete' }, { posts: [{ campaign: 'c', postId: 'a' }], mode: 'shred' }, { posts: [{ campaign: 'c', postId: 'a' }], mode: 'delete', graceDays: -1 }]) {
    assert.equal((await setMediaAfterPost({ ...bad, actor: 'agent:test' })).code, 'invalid_input');
  }
  assert.equal((await setMediaAfterPost({ posts: [{ campaign: 'c', postId: 'a' }], mode: 'delete' })).code, 'invalid_input');
});

test('media_after_post over MCP: a partial failure is a normal tool error that still carries the per-post results', async () => {
  const { handleRpc } = await import('../lib/mcp.mjs');
  const call = async (args) => {
    const out = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'media_after_post', arguments: args } });
    assert.equal(out.error, undefined, `no JSON-RPC error: ${JSON.stringify(out.error)}`);
    return { isError: Boolean(out.result.isError), payload: JSON.parse(out.result.content[0].text) };
  };
  // Over MCP the engine resolves the default client's own root (data/clients/default), so the
  // fixture lives there, not at the workspace root the direct calls above use.
  const base = path.join(WS, 'data', 'clients', 'default');
  setup({});
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(path.join(base, 'data', 'media'), { recursive: true });
  fs.mkdirSync(path.join(base, 'data', 'plans', 'c'), { recursive: true });
  fs.writeFileSync(path.join(base, 'data', 'media', 'a.mp4'), 'bytes of a.mp4');
  fs.writeFileSync(path.join(base, 'data', 'plans', 'c', 'post-plan.json'), JSON.stringify({ campaign: 'c', timezone: 'UTC', posts: [planned('a', 'a.mp4')] }, null, 2));
  fs.writeFileSync(path.join(base, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }, null, 2));
  const readMcp = (id) => JSON.parse(fs.readFileSync(path.join(base, 'data', 'plans', 'c', 'post-plan.json'), 'utf8')).posts.find((x) => x.id === id);
  const part = await call({ posts: [{ campaign: 'c', postId: 'a' }, { campaign: 'c', postId: 'ghost' }], mode: 'delete', actor: 'agent:test' });
  assert.equal(part.isError, true);
  assert.equal(part.payload.code, 'invalid_input');
  assert.equal(part.payload.changed, 1);
  assert.equal(part.payload.failed, 1);
  assert.deepEqual(part.payload.results.map((x) => x.ok), [true, false]);
  assert.equal(part.payload.results[1].code, 'unknown_post');
  assert.match(part.payload.results[1].message, /ghost/);
  assert.equal(readMcp('a').mediaAfterPost, 'delete', 'the valid post was written');
  const none = await call({ posts: [{ campaign: 'c', postId: 'ghost' }], mode: 'delete', actor: 'agent:test' });
  assert.equal(none.isError, true);
  assert.equal(none.payload.code, 'unknown_post');
  assert.equal(none.payload.failed, 1);
  const ok = await call({ posts: [{ campaign: 'c', postId: 'a' }], mode: 'keep', actor: 'agent:test' });
  assert.equal(ok.isError, false);
  assert.equal(ok.payload.ok, true);
});

test('the fate read: held by another post, project rule, gone after a run, none for an image post', async () => {
  setup({
    files: { 'h.mp4': {}, 'g.mp4': {}, 'pic.png': {} },
    plans: { c: [
      posted('ig', 'h.mp4', 30), posted('x', 'h.mp4', 30, { platforms: ['x'], mediaAfterPost: 'keep' }),
      posted('g', 'g.mp4', 30),
      { id: 'img', type: 'image', platforms: ['instagram'], path: 'data/media/pic.png', status: 'posted', postedAt: ago(30), approval: 'approved' },
    ] },
    cleanup: { enabled: true },
  });
  const held = getMediaAfterPost({ campaign: 'c', postId: 'ig' });
  assert.equal(held.fate.state, 'held');
  assert.equal(held.fate.viaProject, true);
  assert.deepEqual(held.fate.by.map((b) => [b.postId, b.platforms[0]]), [['x', 'x']]);
  assert.equal(getMediaAfterPost({ campaign: 'c', postId: 'g' }).fate.state, 'deletes');
  assert.equal(getMediaAfterPost({ campaign: 'c', postId: 'img' }).fate.state, 'none');
  await mediaCleanup({ dryRun: false, actor: 'agent:test', fetchMedia: async () => ({ present: false }) });
  const gone = getMediaAfterPost({ campaign: 'c', postId: 'g' });
  assert.equal(gone.fate.state, 'gone');
  assert.ok(gone.fate.at);
  assert.equal(getMediaAfterPost({ campaign: 'c', postId: 'nope' }).code, 'unknown_post');
});

test('config: platforms and covers validate and shallow-merge', () => {
  setup({});
  let cfg = getConfig();
  for (const bad of [{ platforms: 'instagram' }, { platforms: ['Insta gram'] }, { covers: 'yes' }, { other: 1 }]) {
    assert.equal(setConfig({ ifRev: cfg.rev, actor: 'agent:test', set: { posting: { mediaCleanup: bad } } }).code, 'invalid_input');
  }
  cfg = setConfig({ ifRev: cfg.rev, actor: 'agent:test', set: { posting: { mediaCleanup: { enabled: true } } } });
  cfg = setConfig({ ifRev: cfg.rev, actor: 'agent:test', set: { posting: { mediaCleanup: { platforms: ['instagram'], covers: true } } } });
  assert.deepEqual(cfg.posting.mediaCleanup, { enabled: true, graceDays: 7, platforms: ['instagram'], covers: true });
  fs.rmSync(path.join(WS, 'config.json'), { force: true });
});
