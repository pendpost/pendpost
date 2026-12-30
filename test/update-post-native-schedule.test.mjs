#!/usr/bin/env node
// test/update-post-native-schedule.test.mjs - plan_update_post / PATCH must not change the time
// of a post a platform already holds as scheduled: the platform would still publish at the old
// time. That goes through reschedule. The same holds for parking it (executionMode), which goes
// through unschedule. Both faces, every native lane, mock driver only, no network.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-updnative-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_MOCK_FAIL;

const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
const { withClient } = await import('../lib/context.mjs');
initMultiClient();
const ROOT = clientRoot('default');
const asClient = (fn) => withClient(ROOT, fn);
fs.mkdirSync(path.join(ROOT, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
fs.writeFileSync(path.join(ROOT, 'data', 'media', 'clip.mp4'), Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));

const { createCampaign, createPost, approvePost, reschedulePost } = await import('../lib/writes.mjs');
const { runDueExclusive } = await import('../lib/scheduler.mjs');
const { postRev } = await import('../lib/plans.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { handleApi } = await import('../lib/api.mjs');

const DAY = 24 * 3600 * 1000;
const planAbs = path.join(ROOT, 'data', 'plans', 'c', 'post-plan.json');
const readPlan = () => JSON.parse(fs.readFileSync(planAbs, 'utf8'));
const postOf = (id) => readPlan().posts.find((p) => p.id === id);
const edit = (id, fn) => { const d = readPlan(); fn(d.posts.find((p) => p.id === id)); fs.writeFileSync(planAbs, JSON.stringify(d, null, 2)); };

// The two faces, each answering { ok, code, message, ... }.
const faces = {
  '/mcp': async (postId, fields) => {
    const out = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan_update_post', arguments: { campaign: 'c', postId, ifRev: postRev(postOf(postId)), fields, actor: 'agent:claude' } } });
    return out.result.structuredContent;
  },
  '/api': async (postId, fields) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ ifRev: postRev(postOf(postId)), fields, actor: 'agent:claude' }))]);
    Object.assign(req, { method: 'PATCH', headers: { 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } });
    const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.statusCode = s; return this; }, end(b) { this.body += b || ''; } };
    await handleApi(req, res, new URL(`http://127.0.0.1/api/plans/c/posts/${postId}`));
    return JSON.parse(res.body);
  },
};

try {
  assert.ok((await asClient(() => createCampaign({ id: 'c', note: 'c', timezone: 'UTC', actor: 'owner' }))).ok);
  const at = new Date(Date.now() + 3 * DAY).toISOString();
  const later = new Date(Date.now() + 9 * DAY).toISOString();
  for (const id of ['yt', 'plain']) {
    const c = await asClient(() => createPost({ campaign: 'c', post: { id, type: 'video', platforms: ['youtube'], scheduledAt: at, path: 'data/media/clip.mp4', title: id, description: 'D' }, actor: 'agent:claude' }));
    assert.ok(c.ok, JSON.stringify(c));
  }
  assert.ok((await asClient(() => approvePost({ campaign: 'c', postId: 'yt', actor: 'owner' }))).ok);
  await asClient(() => runDueExclusive('owner'));
  ok(postOf('yt').status === 'scheduled' && postOf('yt').ytVideoId, 'fixture: YouTube holds the video as scheduled');

  // --- a different instant is refused, on both faces, and nothing is written ---
  const refusals = {};
  for (const [face, call] of Object.entries(faces)) {
    const before = JSON.stringify(postOf('yt'));
    const r = await call('yt', { scheduledAt: later, caption: 'new words' });
    ok(r.ok !== true && r.code === 'invalid_input', `${face}: a new time on a natively scheduled post is refused (${JSON.stringify(r).slice(0, 200)})`);
    ok(/youtube/.test(r.message) && /\breschedule\b/.test(r.message), `${face}: the message names the platform and reschedule`);
    ok(JSON.stringify(postOf('yt')) === before, `${face}: nothing was written, not the caption either`);
    refusals[face] = r;
  }
  assert.deepStrictEqual(refusals['/api'], refusals['/mcp']);
  ok(true, 'both faces answer the same');

  // --- the same instant passes, also spelled with another offset ---
  const sameOtherZone = new Date(Date.parse(at) + 2 * 3600 * 1000).toISOString().replace('Z', '+02:00');
  for (const [face, call] of Object.entries(faces)) {
    for (const same of [at, sameOtherZone]) {
      const r = await call('yt', { scheduledAt: same, executionMode: 'fully-scheduled', audience: `a ${face}` });
      ok(r.ok === true && Date.parse(postOf('yt').scheduledAt) === Date.parse(at), `${face}: an unchanged time (${same}) still passes with the other fields`);
    }
  }

  // --- a post no platform holds ---
  for (const [i, [face, call]] of Object.entries(faces).entries()) {
    const t = new Date(Date.now() + (10 + i) * DAY).toISOString();
    ok((await call('plain', { scheduledAt: t })).ok === true && postOf('plain').scheduledAt === t, `${face}: a post that is not natively scheduled takes the new time`);
    ok((await call('plain', { executionMode: 'parked' })).ok === true && (await call('plain', { executionMode: 'fully-scheduled' })).ok === true, `${face}: and can be parked and resumed`);
  }

  // The edits above took the publish time off the video; the new Yes puts it back, in place.
  const again = await asClient(() => approvePost({ campaign: 'c', postId: 'yt', actor: 'owner' }));
  ok(again.ok === true && again.native?.[0]?.outcome === 'updated' && postOf('yt').status === 'scheduled', 'approving the edited video again puts it back on the schedule');

  // --- parking: the platform would publish anyway ---
  for (const [face, call] of Object.entries(faces)) {
    const r = await call('yt', { executionMode: 'parked' });
    ok(r.code === 'invalid_input' && /\bunschedule\b/.test(r.message) && postOf('yt').executionMode === 'fully-scheduled', `${face}: parking a natively scheduled post is refused and points to unschedule`);
  }
  // A deactivated campaign parks without touching the platform; such a post can be re-sent
  // unchanged and resumed.
  edit('yt', (p) => { p.executionMode = 'parked'; });
  ok((await faces['/api']('yt', { executionMode: 'parked' })).ok === true, 'an already parked one may be sent back unchanged');
  ok((await faces['/api']('yt', { executionMode: 'fully-scheduled' })).ok === true && postOf('yt').executionMode === 'fully-scheduled', 'and resumed');

  // --- every other native lane ---
  for (const [lane, ids] of Object.entries({ facebook: { fbPostId: 'f1' }, mastodon: { mastodonScheduledId: 'm1' }, wordpress: { wordpressPostId: 'w1' }, ghost: { ghostPostId: 'g1' } })) {
    edit('plain', (p) => { for (const k of ['fbPostId', 'mastodonScheduledId', 'wordpressPostId', 'ghostPostId']) delete p[k]; Object.assign(p, ids, { status: 'scheduled' }); });
    const r = await faces['/mcp']('plain', { scheduledAt: later });
    ok(r.code === 'invalid_input' && r.message.includes(lane), `${lane}: refused too`);
  }

  // --- the way the message points to works ---
  const moved = await asClient(() => reschedulePost({ campaign: 'c', postId: 'yt', scheduledAt: later, confirm: true, actor: 'owner' }));
  ok(moved.ok === true && postOf('yt').scheduledAt === later, 'reschedule moves it');

  const tool = (await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools.find((t) => t.name === 'plan_update_post');
  ok(/natively scheduled[^.]*reschedule/i.test(tool.description), 'the tool description says so');

  console.log(`\nupdate-post-native-schedule: ${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
