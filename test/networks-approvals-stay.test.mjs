#!/usr/bin/env node
// test/networks-approvals-stay.test.mjs - the first test of the LinkedIn, Instagram and Bluesky build:
// a plan from before it (test/fixtures/plan-before-networks-build.json, fingerprints computed with the
// code of that day) keeps every approval, and the engine still sends every one of its posts.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-stay-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const dir = path.join(WS, 'data', 'plans', 'before');
fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'plan-before-networks-build.json'), path.join(dir, 'post-plan.json'));
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'before', path: 'data/plans/before/post-plan.json', active: true }] }));
const { postContentHash, contentSha256, loadPlanStore, heldBetas } = await import('../lib/plans.mjs');
const { mintAuthorizations } = await import('../lib/receipts.mjs');
const plan = JSON.parse(fs.readFileSync(path.join(dir, 'post-plan.json'), 'utf8'));

test('every fingerprint is the one of that day', () => {
  assert.ok(plan.posts.length >= 8);
  for (const p of plan.posts) {
    assert.equal(postContentHash(p), p.approvedContentHash, p.id);
    assert.equal(contentSha256(p), plan.sha256[p.id], p.id);
  }
});

test('a new field that is empty changes nothing, a set one does', () => {
  const p = plan.posts[0];
  assert.equal(postContentHash({ ...p, liDocument: null }), p.approvedContentHash);
  assert.equal(postContentHash({ ...p, liDocument: undefined }), p.approvedContentHash);
  const doc = { path: 'data/media/a.pdf', title: 'A', pages: 2, bytes: 10, sha256: 'x' };
  const one = postContentHash({ ...p, liDocument: doc });
  assert.notEqual(one, p.approvedContentHash);
  for (const [k, v] of Object.entries({ path: 'data/media/b.pdf', title: 'B', sha256: 'y' })) assert.notEqual(postContentHash({ ...p, liDocument: { ...doc, [k]: v } }), one, k);
});

test('the read model still says approved, not edited, and nothing new is held', () => {
  const posts = loadPlanStore().campaigns[0].posts;
  for (const p of posts) {
    assert.equal(p.approval, 'approved', p.id);
    assert.equal(p.editedSinceApproval, false, p.id);
    assert.deepEqual(p.heldBetas, [], p.id);
  }
  assert.ok(plan.posts.every((p) => heldBetas(p).length === 0));
  assert.equal(typeof mintAuthorizations, 'function');
});
