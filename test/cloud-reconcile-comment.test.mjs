#!/usr/bin/env node
// A cloud job answers with a row per step: the publish, and the first comment, the cover or the
// captions after it. Only the publish row carries the id of the post. The id of a comment written
// into liPostId / ytVideoId would send every later look (check, numbers, comments, delete) to the
// comment instead of the post.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-reconcile-comment-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
fs.writeFileSync(path.join(WS, 'data', 'media', 'clip.mp4'), Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
fs.writeFileSync(path.join(WS, '.env'), 'PENDPOST_CLOUD_API_KEY=ppc_test_secret_abcdef0123456789\n');

const { createCampaign, createPost, approvePost } = await import('../lib/writes.mjs');
const { loadPlanStore } = await import('../lib/plans.mjs');
const { activeClientId } = await import('../lib/multi-client.mjs');
const cloud = await import('../lib/cloud-client.mjs');

const CAMP = 'comments-2026';
const CLIENT = activeClientId();
let payload = [];
global.fetch = async (input) => {
  const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  if (String(input).endsWith('/v1/health')) return json({ ok: true });
  if (String(input).includes('/v1/sync/results')) return json({ results: payload });
  return { ok: false, status: 404, text: async () => '{}' };
};
const raw = (id) => {
  const c = loadPlanStore().campaigns.find((x) => x.id === CAMP);
  return JSON.parse(fs.readFileSync(path.resolve(WS, c.path), 'utf8')).posts.find((p) => p.id === id);
};
const make = async (id, platform, extra = {}) => {
  const r = await createPost({ campaign: CAMP, actor: 'agent:a', post: { id, type: 'video', platforms: [platform], scheduledAt: '2020-01-01T00:00:00Z', path: 'data/media/clip.mp4', caption: `clip ${id}`, title: id, firstComment: 'The link', ...extra } });
  assert.ok(r.ok !== false, JSON.stringify(r));
  const a = await approvePost({ late: 'now', campaign: CAMP, postId: id, actor: 'owner' });
  assert.ok(a.ok !== false, JSON.stringify(a));
};
const done = (postId, lane, results) => ({ jobId: `${CLIENT}:${CAMP}:${postId}:${lane}`, clientId: CLIENT, campaign: CAMP, postId, lane, state: 'done', firedAt: '2026-12-30T10:00:00.000Z', refusedCode: null, results });

try {
  await createCampaign({ id: CAMP, timezone: 'UTC', actor: 'owner' });
  await make('li', 'linkedin');
  await make('yt', 'youtube');
  await cloud.connectWorkspace({ baseUrl: 'https://cloud.test', workspaceId: 'ws_test' });
  payload = [
    done('li', 'linkedin', [
      { platform: 'linkedin', action: 'publish', ok: true, id: 'urn:li:share:1' },
      { platform: 'linkedin', action: 'post-comment', ok: true, id: 'urn:li:comment:(urn:li:activity:1,2)' },
    ]),
    done('yt', 'youtube', [
      { platform: 'youtube', action: 'publish', ok: true, id: 'video1' },
      { platform: 'youtube', action: 'set-thumbnail', ok: true, id: 'video1' },
      { platform: 'youtube', action: 'post-comment', ok: true, id: 'thread1' },
    ]),
  ];
  await cloud.reconcileCloudResults();
  assert.strictEqual(raw('li').liPostId, 'urn:li:share:1', 'the LinkedIn post keeps its own id');
  assert.strictEqual(raw('li').liCommentId, 'urn:li:comment:(urn:li:activity:1,2)', 'the comment has its own field, so no second one is sent');
  assert.strictEqual(raw('li').status, 'posted');
  assert.strictEqual(raw('yt').ytVideoId, 'video1', 'the video keeps its own id');
  assert.strictEqual(raw('yt').ytCommentId, 'thread1');
  console.log('cloud-reconcile-comment: ok');
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
