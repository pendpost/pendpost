#!/usr/bin/env node
// test/linkedin-files-engine.test.mjs - the real LinkedIn engine against a stubbed LinkedIn: what is
// sent for a PDF and a picture, and that no post goes out twice, whatever happens to the answer.
import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePdf } from './fixtures/make-pdf.mjs';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-liengine-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'live';
const SCENE = path.join(WS, 'scene.json');
const LOG = path.join(WS, 'calls.jsonl');
const STUB = path.join(WS, 'stub.mjs');
// The network as data: scene = { publish: 'ok' | 'lost' | 'noid' | 'crash' | 'offline' | <status>, file: <state>,
// page: [posts the page has], pageStatus }. A lost answer puts the post on the page and then fails.
fs.writeFileSync(STUB, `import fs from 'node:fs';
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', ...h } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)); const method = init.method || 'GET';
  const scene = JSON.parse(fs.readFileSync(${JSON.stringify(SCENE)}, 'utf8'));
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? { bytes: init.body.length } : null;
  fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ method, path: u.pathname, q: Object.fromEntries(u.searchParams), body, auth: init.headers?.Authorization || null }) + '\\n');
  const kind = /\\/rest\\/(document|image)s/.exec(u.pathname)?.[1];
  if (u.pathname === '/up') return new Response('', { status: 201 });
  if (kind && method === 'POST') return scene.uploadStatus ? J({ message: 'no role' }, scene.uploadStatus) : J({ value: { uploadUrl: 'https://www.linkedin.com/up', [kind]: 'urn:li:' + kind + ':F1' } });
  if (kind) return J({ status: scene.file || 'AVAILABLE' });
  if (u.pathname === '/rest/posts' && method === 'POST') {
    const land = () => { scene.page = [{ id: 'urn:li:share:9', author: body.author, commentary: body.commentary, content: body.content, createdAt: Date.now() }, ...(scene.page || [])]; fs.writeFileSync(${JSON.stringify(SCENE)}, JSON.stringify(scene)); };
    if (scene.publish === 'ok') { land(); return J({}, 201, { 'x-restli-id': 'urn:li:share:9' }); }
    if (scene.publish === 'noid') { land(); return J({}, 201); }
    if (scene.publish === 'lost') { land(); throw new TypeError('fetch failed'); }
    if (scene.publish === 'unsent') throw new TypeError('fetch failed');
    if (scene.publish === 'offline') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    if (scene.publish === 'crash') { land(); process.kill(process.pid, 'SIGKILL'); }
    return J({ message: 'no' }, scene.publish);
  }
  if (u.pathname === '/rest/posts') return scene.pageStatus ? J({ message: 'x' }, scene.pageStatus) : J({ elements: scene.page || [] });
  return J({}, 404);
};`);
const planFile = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
const MEDIA = path.join(WS, 'data', 'media');
fs.mkdirSync(path.dirname(planFile), { recursive: true });
fs.mkdirSync(MEDIA, { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
fs.writeFileSync(path.join(WS, '.env'), 'LINKEDIN_ACCESS_TOKEN=t\nLINKEDIN_CLIENT_ID=i\nLINKEDIN_CLIENT_SECRET=s\nLINKEDIN_ORG_URN=urn:li:organization:1\nLINKEDIN_PERSON_URN=urn:li:person:p\nLINKEDIN_TOKEN_EXPIRES_AT=99999999999999\n', { mode: 0o600 });
fs.writeFileSync(path.join(MEDIA, 'plan.pdf'), makePdf(3));
fs.writeFileSync(path.join(MEDIA, 'pic.png'), 'png');

const { readLiDocument } = await import('../lib/li-document.mjs');
const { postContentHash } = await import('../lib/plans.mjs');
const { plainCommentary } = await import('../lib/linkedin-pending.mjs');
const { reschedulePost } = await import('../lib/writes.mjs');
const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const beta = (on) => assert.ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { linkedinFiles: on } } }, [CONFIG_OWNER_ACTION]: true }).ok);
const liDocument = (await readLiDocument({ path: 'plan.pdf', title: 'Our plan' })).value;
const scene = (s) => fs.writeFileSync(SCENE, JSON.stringify({ publish: 'ok', ...s }));
const read = () => JSON.parse(fs.readFileSync(planFile, 'utf8')).posts[0];
const patch = (fn) => { const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); fn(plan.posts[0]); fs.writeFileSync(planFile, JSON.stringify(plan)); };
const seed = (extra = {}) => {
  const post = { id: 'p', type: 'text', platforms: ['linkedin'], caption: 'Hello (all) #plan', scheduledAt: new Date(Date.now() - 60000).toISOString(), status: 'planned', executionMode: 'fully-scheduled', approval: 'approved', approvalBy: 'owner', ...extra };
  post.approvedContentHash = postContentHash(post);
  fs.writeFileSync(planFile, JSON.stringify({ campaign: 'c', posts: [post] }));
  fs.rmSync(LOG, { force: true });
};
const run = () => {
  const r = spawnSync(process.execPath, ['--import', STUB, 'scripts/linkedin-social.mjs', 'publish-due', '--plan', planFile, '--json'], { cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, PENDPOST_LINKEDIN_POLL_MS: '5' } });
  return { ...r, row: (() => { try { return JSON.parse(r.stdout.slice(r.stdout.indexOf('{"'))).results[0]; } catch { return null; } })() };
};
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const sent = () => calls().filter((c) => c.method === 'POST' && c.path === '/rest/posts');
// The three minutes that LinkedIn gets to settle are over.
const open = () => read().publishSent?.liPostId || null;
const settle = () => patch((p) => { const m = p.publishSent.liPostId; for (const k of ['at', 'lost']) if (m[k]) m[k] = new Date(Date.parse(m[k]) - 4 * 60000).toISOString(); p.publishRetry = null; });
const older = (s) => s.page?.forEach((p) => { p.createdAt -= 4 * 60000; });
const settleAll = () => { const s = JSON.parse(fs.readFileSync(SCENE, 'utf8')); older(s); s.publish = 'ok'; fs.writeFileSync(SCENE, JSON.stringify(s)); settle(); };

beforeEach(() => { beta(true); scene(); });

test('a PDF: uploaded with its bytes, sent with its name, without a card or alt text', () => {
  seed({ liDocument, link: 'https://example.com', image: 'https://example.com/a.png', altText: 'x' });
  const r = run();
  assert.equal(read().liPostId, 'urn:li:share:9', r.stdout + r.stderr);
  assert.equal(open(), null);
  assert.equal(read().status, 'posted');
  const [init, put] = calls();
  assert.deepEqual([init.path, init.q.action, init.body.initializeUploadRequest.owner], ['/rest/documents', 'initializeUpload', 'urn:li:organization:1']);
  assert.deepEqual([put.method, put.body.bytes, put.auth], ['PUT', liDocument.bytes, 'Bearer t']);
  assert.deepEqual(sent()[0].body.content, { media: { title: 'Our plan', id: 'urn:li:document:F1' } });
  assert.equal(sent()[0].body.commentary, 'Hello \\(all\\) #plan');
});

test('a picture with its description, for the page and for the person', () => {
  seed({ type: 'image', path: 'data/media/pic.png', altText: 'a'.repeat(5000) });
  run();
  assert.equal(sent()[0].body.content.media.id, 'urn:li:image:F1');
  assert.equal(sent()[0].body.content.media.altText.length, 4086);
  seed({ type: 'image', path: 'data/media/pic.png', liAuthor: 'member' });
  run();
  assert.equal(sent()[0].body.author, 'urn:li:person:p');
  assert.deepEqual(sent()[0].body.content, { media: { id: 'urn:li:image:F1' } });
});

test('off in the engine: no call at all; approved while it was on: it goes', () => {
  beta(false);
  seed({ liDocument });
  const r = run();
  assert.equal(r.row.errorCode, 'unsupported', r.stdout);
  assert.deepEqual(calls(), []);
  seed({ type: 'image', path: 'data/media/pic.png' });
  run();
  assert.deepEqual(calls(), []);
  seed({ liDocument, approvedBetas: ['linkedinFiles'] });
  run();
  assert.equal(sent().length, 1);
  seed({ liDocument, approvedBetas: ['linkedinFiles'], editedSinceApproval: true });
  run();
  assert.deepEqual(calls(), []);
});

test('another file under the same name is not sent, a missing one neither', () => {
  seed({ liDocument: { ...liDocument, sha256: 'f'.repeat(64) } });
  assert.equal(run().row.errorCode, 'invalid_media');
  assert.deepEqual(calls(), []);
  seed({ liDocument: { ...liDocument, path: 'data/media/gone.pdf' } });
  assert.equal(run().row.errorCode, 'media_missing');
  seed({ liDocument: { ...liDocument, path: '../../etc/x.pdf' } });
  assert.equal(run().row.errorCode, 'media_missing');
  assert.deepEqual(calls(), []);
});

test('LinkedIn cannot process the file: nothing is posted, and it is not tried again by itself', () => {
  scene({ file: 'PROCESSING_FAILED' });
  seed({ liDocument });
  assert.equal(run().row.errorCode, 'li_file_refused');
  assert.equal(sent().length, 0);
  assert.equal(read().publishHold.code, 'li_file_refused');
  assert.ok(!open());
});

test('a login without a role on the page', () => {
  scene({ uploadStatus: 403 });
  seed({ liDocument });
  assert.equal(run().row.errorCode, 'li_page_role');
  assert.equal(read().publishHold.code, 'li_page_role');
  scene({ publish: 403 });
  seed();
  assert.equal(run().row.errorCode, 'li_page_role');
  assert.equal(open(), null, 'a clear no leaves nothing open');
});

for (const [name, extra] of [['a PDF', { liDocument }], ['a picture', { type: 'image', path: 'data/media/pic.png' }], ['a text', {}], ['a link', { caption: '', link: 'https://example.com/a', title: 'T' }]]) {
  for (const publish of ['lost', 'noid', 'crash']) {
    test(`${name}, the answer is gone (${publish}): it is found on the page and never sent twice`, () => {
      scene({ publish });
      seed(extra);
      run();
      assert.equal(sent().length, 1);
      assert.ok(open()?.at, 'the plan knows that something is open');
      assert.ok(!read().liPostId);
      patch((p) => { p.publishRetry = null; });
      assert.equal(run().row.errorCode, 'publish_pending_check', 'too early: it waits');
      assert.equal(sent().length, 1);
      settleAll();
      run();
      assert.equal(sent().length, 1);
      assert.equal(read().liPostId, 'urn:li:share:9');
      assert.equal(read().status, 'posted');
      assert.equal(open(), null);
    });
  }
}

test('it did not land: sent once more, and only once', () => {
  scene({ publish: 'unsent', page: [{ id: 'urn:li:share:1', commentary: 'Something else', createdAt: Date.now() }] });
  seed({ liDocument });
  run();
  settleAll();
  run();
  assert.equal(sent().length, 2);
  assert.equal(read().liPostId, 'urn:li:share:9');
});

test('not certain: the owner decides, and "Try again" sends it without another look', async () => {
  const twin = (n) => ({ id: `urn:li:share:${n}`, commentary: 'Hello \\(all\\) {hashtag|\\#|plan}', createdAt: Date.now() });
  for (const s of [{ publish: 'unsent', page: [twin(1), twin(2)] }, { publish: 'unsent', pageStatus: 403 }]) {
    scene(s);
    seed();
    run();
    settle();
    const r = run();
    assert.equal(r.row.errorCode, 'publish_unconfirmed', r.stdout);
    assert.equal(read().publishHold.lane, 'linkedin');
    assert.equal(sent().length, 1);
  }
  const at = read().scheduledAt;
  const agent = await reschedulePost({ campaign: 'c', postId: 'p', scheduledAt: at, actor: 'agent:x', confirm: true });
  assert.ok(agent.ok);
  assert.equal(read().publishHold.code, 'publish_unconfirmed', 'an agent cannot release it');
  const ask = await reschedulePost({ campaign: 'c', postId: 'p', scheduledAt: at, actor: 'owner' });
  assert.deepEqual([ask.code, ask.error, /LinkedIn/.test(ask.message)], ['needs_confirm', 'publish_unconfirmed', true]);
  assert.match(ask.message, /LinkedIn/);
  assert.ok((await reschedulePost({ campaign: 'c', postId: 'p', scheduledAt: at, actor: 'owner', confirm: true })).ok);
  assert.ok(!open());
  scene();
  run();
  assert.equal(sent().length, 2);
  assert.equal(read().status, 'posted');
});

test('the page cannot be reached for the look: it waits, it does not send', () => {
  scene({ publish: 'lost', pageStatus: 503 });
  seed();
  run();
  settle();
  assert.equal(run().row.errorCode, 'publish_pending_check');
  assert.equal(sent().length, 1);
  assert.ok(read().publishRetry.nextAt);
});

test('a post of a person cannot be read back: the owner looks at once. No connection at all: tried again', () => {
  scene({ publish: 'lost' });
  seed({ liAuthor: 'member' });
  assert.equal(run().row.errorCode, 'publish_unconfirmed');
  assert.equal(sent().length, 1);
  scene({ publish: 'offline' });
  seed({ liAuthor: 'member' });
  run();
  assert.equal(open(), null);
  assert.ok(!read().publishHold);
  assert.ok(read().publishRetry.nextAt);
});

test('words as LinkedIn gives them back', () => {
  assert.equal(plainCommentary('Hi \\(you\\)  {hashtag|\\#|plan} @[Example Ltd](urn:li:organization:2)'), 'Hi (you) #plan Example Ltd');
});
