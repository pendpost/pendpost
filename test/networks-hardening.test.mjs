#!/usr/bin/env node
// test/networks-hardening.test.mjs - what an independent attempt to break the three network betas found
// (29.12.2026): hostile pages and PDFs, the review link, the owner's setting, a copied project.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePdf } from './fixtures/make-pdf.mjs';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-nethard-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { cardOf } = await import('../lib/link-card.mjs');
const { checkPdf } = await import('../lib/pdf-check.mjs');
const { holdStops, recordAttempt } = await import('../lib/publish-hold.mjs');
const { lanesOwed } = await import('../lib/scheduler.mjs');
const quick = (what, fn) => { const at = performance.now(); const r = fn(); assert.ok(performance.now() - at < 1500, `${what} took ${Math.round(performance.now() - at)} ms`); return r; };

test('a page cannot keep pendpost busy', () => {
  quick('titles', () => cardOf('<title '.repeat(60_000), 'https://a.example'));
  quick('letters', () => cardOf(`<meta ${'a'.repeat(5900)}>`.repeat(60), 'https://a.example'));
  quick('blanks', () => cardOf(`<meta a${' '.repeat(5900)}>`.repeat(60), 'https://a.example'));
  assert.equal(cardOf('<head><TITLE lang="en">Salt &amp; chains</TITLE>', 'https://a.example').title, 'Salt & chains');
  assert.equal(cardOf('<meta property = "og:title" content = \'Hello\'>', 'https://a.example').title, 'Hello');
});

test('a PDF: many small parts are read quickly, a hidden lock is found', () => {
  const pdf = makePdf(3).toString('latin1');
  const parts = Array.from({ length: 60_000 }, (_, i) => `${i + 5000} 0 obj\n<< /S /P /K ${i} >>\nendobj\n`).join('');
  assert.equal(quick('60,000 objects', () => checkPdf(Buffer.from(pdf.replace('\n', `\n${parts}`), 'latin1'))).pages, 3);
  for (const lock of ['/Encrypt 4 0 R', '/#45ncrypt 4 0 R', '%x\n/Encrypt 4 0 R', `${' '.repeat(5000)}/Encrypt 4 0 R`]) assert.equal(checkPdf(makePdf(1, { trailer: lock })).reason, 'locked', lock.trim());
});

test('only the owner in the Studio lets posts go out without a refused name', () => {
  const set = (v, owner) => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { igNameRefused: v } }, ...(owner === undefined ? {} : { [CONFIG_OWNER_ACTION]: owner }) });
  assert.equal(set('drop', false).code, 'owner_token_required');
  assert.equal(set('drop').code, 'owner_token_required');
  assert.ok(set('drop', true).ok && set('drop', false).ok, 'saying what it is already changes nothing');
  assert.equal(set('hold', false).code, 'owner_token_required');
});

test('a hold of one network, and one of the whole post', () => {
  const post = (code, lane) => ({ platforms: ['instagram', 'linkedin', 'telegram'], ids: {}, publishHold: { code, lane } });
  assert.deepEqual(lanesOwed(post('ig_name_refused', 'instagram')), ['linkedin', 'telegram']);
  assert.deepEqual(lanesOwed(post('li_file_refused', 'linkedin')), ['meta', 'telegram']);
  for (const code of ['invalid_content', 'publish_unconfirmed', 'needs_scope', 9004, null]) assert.deepEqual(lanesOwed(post(code, 'instagram')), [], String(code));
  assert.equal(holdStops({}, 'x'), false);
  const p = post('ig_name_refused', 'instagram');
  recordAttempt(p, { platform: 'telegram', action: 'publish', ok: true });
  assert.equal(p.publishHold.lane, 'instagram', 'another network that worked does not send Instagram again');
  for (let i = 0; i < 3; i += 1) recordAttempt(p, { platform: 'linkedin', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: 'HTTP 422' });
  assert.equal(p.publishHold.lane, 'linkedin', 'another network that fails has its own limit');
  assert.deepEqual(lanesOwed(p), []);
});

test('the review link shows everything that goes out, and a copy keeps the tag on its picture', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-outside-'));
  after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'face.jpg'), 'x');
  const { readRegistry, clientRoot } = await import('../lib/multi-client.mjs');
  const client = readRegistry()?.clients?.[0]?.id || 'default';
  const ROOT = clientRoot(client);
  fs.mkdirSync(path.join(ROOT, 'data/media'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'data/plans/c'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'data/media/offer.pdf'), makePdf(4));
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const base = { platforms: ['instagram', 'linkedin', 'bluesky'], status: 'planned', approval: 'pending', scheduledAt: at };
  const posts = [
    { ...base, id: 'a', type: 'image', path: path.join(outside, 'face.jpg'), caption: 'Hello', igPeople: { tags: [{ name: 'luca', file: 'face.jpg' }], coauthors: ['club'] }, liDocument: { path: 'data/media/offer.pdf', title: 'Price list', pages: 4 } },
    { ...base, id: 'b', type: 'text', platforms: ['bluesky'], caption: 'See https://alpenrad.example/winter' },
    { ...base, id: 'c', type: 'text', platforms: ['telegram'], caption: 'Plain' },
  ];
  fs.writeFileSync(path.join(ROOT, 'data/plans/active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
  fs.writeFileSync(path.join(ROOT, 'data/plans/c/post-plan.json'), JSON.stringify({ campaign: 'c', name: 'C', active: true, posts }));
  const { createReviewer } = await import('../lib/reviewers.mjs');
  const { handleRequest } = await import('../lib/review-server.mjs');
  const made = createReviewer({ clientId: client, name: 'Mia', actor: 'owner' });
  const token = made.token || made.reviewer?.token || String(made.url || made.path || '').split('/').pop();
  assert.ok(token, JSON.stringify(made));
  const get = async (p) => { const out = { chunks: [] }; const res = { setHeader() {}, writeHead(s, h) { out.status = s; out.headers = h; }, write(c) { out.chunks.push(Buffer.from(c)); return true; }, end(c) { if (c) out.chunks.push(Buffer.from(c)); out.done?.(); }, on() { return this; }, once() { return this; }, emit() {} }; await handleRequest({ method: 'GET', url: p, headers: {}, socket: { remoteAddress: '127.0.0.9' }, on() {} }, res); return out; };
  const pending = JSON.parse(Buffer.concat((await get(`/review/${token}/bundle`)).chunks)).pending;
  const [a, b, c] = ['a', 'b', 'c'].map((id) => pending.find((x) => x.postId === id));
  assert.deepEqual(a.pdf, { title: 'Price list', pages: 4, ref: 'data/media/offer.pdf' });
  assert.deepEqual(a.people, { tagged: ['luca'], coauthors: ['club'] });
  assert.equal(b.card, 'https://alpenrad.example/winter');
  assert.ok(!('pdf' in c) && !('people' in c) && !('card' in c));

  const { withClient } = await import('../lib/context.mjs');
  const { snapshotProject } = await import('../lib/project-copy.mjs');
  const { igPeopleOf } = await import('../lib/ig-people.mjs');
  const copy = withClient(ROOT, () => snapshotProject()).campaigns[0].plan.posts[0];
  assert.notEqual(path.basename(copy.path), 'face.jpg');
  assert.deepEqual(igPeopleOf(copy).tags.map((x) => x.name), ['luca']);
});
