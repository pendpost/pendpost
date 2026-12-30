#!/usr/bin/env node
// test/notify-approvals-projects.test.mjs - the note "posts wait for your approval" counts every
// active project, not only the one that is open, and stays quiet when nothing was added.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-approvals-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const json = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const post = (id) => ({ id, type: 'post', platforms: ['linkedin'], caption: 'x', scheduledAt: '2099-01-01T09:00:00Z', approval: 'draft' });
const plan = (client, n) => {
  const root = path.join(WS, 'data', 'clients', client);
  json(path.join(root, 'data', 'plans', 'active-plans.json'), { plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] });
  json(path.join(root, 'data', 'plans', 'c1', 'post-plan.json'), { campaign: 'C1', timezone: 'UTC', posts: Array.from({ length: n }, (_, i) => post(`p${i}`)) });
};
json(path.join(WS, 'data', 'clients.json'), {
  version: 1, activeClientId: 'one',
  clients: [{ id: 'one', displayName: 'One', status: 'active' }, { id: 'two', displayName: 'Two', status: 'active' }, { id: 'old', displayName: 'Old', status: 'archived' }],
});
plan('one', 1); plan('two', 1); plan('old', 1);

let pass = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); console.log(`  ok - ${m}`); pass += 1; };
const { approvalTick } = await import('../lib/notify.mjs');
const sent = [];
const run = () => approvalTick({ execImpl: (_t, body) => sent.push(body) });
try {
  run();
  eq(sent, [], 'the first look only remembers the numbers');
  plan('two', 3);
  run();
  eq(sent, ['4 posts are awaiting approval.'], 'a project that is not open counts too');
  run();
  eq(sent.length, 1, 'nothing new, no note');
  plan('two', 1);
  run();
  plan('old', 5);
  run();
  eq(sent.length, 1, 'fewer posts and archived projects are no news');
  console.log(`\n${pass} passed`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
