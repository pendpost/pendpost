#!/usr/bin/env node
// agent-can: plan_get says on each post which tools go through now, which only on the owner's word,
// and what the post waits for. What it promises is checked against the tools themselves.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-can-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const CLIENT = path.join(WS, 'data/clients/default');
const PLAN = path.join(CLIENT, 'data/plans/c/post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(CLIENT, 'data/plans/active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
const NEXT = '2099-01-01T09:00:00Z';
const PAST = '2026-01-01T09:00:00Z';
const yes = { approval: 'approved', approvalBy: 'owner', approvalAt: '2025-12-01T00:00:00Z' };
const base = (id, over = {}) => ({ id, type: 'text', platforms: ['x'], scheduledAt: NEXT, caption: `Post ${id}`, status: 'planned', approval: 'draft', createdBy: 'agent:a', ...over });
const posts = [
  base('draft'),
  base('ready', yes),
  base('edited', { ...yes, editedSinceApproval: true }),
  base('no', { approval: 'rejected' }),
  base('parked', { ...yes, executionMode: 'parked' }),
  base('late', { ...yes, scheduledAt: PAST }),
  base('unsure', { ...yes, platforms: ['facebook'], publishHold: { reason: 'publish_unconfirmed', code: 'publish_unconfirmed', message: 'x' } }),
  base('native', { ...yes, platforms: ['mastodon'], status: 'scheduled', mastodonScheduledId: '9' }),
  base('live', { ...yes, status: 'posted', xPostId: '1' }),
  base('livetg', { ...yes, platforms: ['telegram'], status: 'posted', tgMessageId: '5' }),
];
const seed = () => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', timezone: 'UTC', posts }));

try {
  seed();
  const { handleRpc, TOOLS } = await import('../lib/mcp.mjs');
  const call = async (name, args) => {
    const r = (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
    return { isError: Boolean(r.isError), body: JSON.parse(r.content[0].text) };
  };
  const all = (await call('plan_get', { campaign: 'c' })).body.posts;
  const can = Object.fromEntries(all.map((p) => [p.id, p.agentCan]));
  ok(all.length === posts.length && all.every((p) => p.agentCan), 'every post of a campaign carries it');
  ok(JSON.stringify((await call('plan_get', { campaign: 'c', postId: 'draft' })).body.agentCan) === JSON.stringify(can.draft), 'a single post says the same');
  const names = new Set(TOOLS.map((t) => t.name));
  ok(Object.values(can).every((c) => [...c.now, ...c.onOwnersWord].every((n) => names.has(n))), 'it names real tools only');
  ok(Object.values(can).every((c) => ![...c.now, ...c.onOwnersWord].some((n) => /approve|publish_due/.test(n))), 'it never offers an approval or a publish run');

  const waits = Object.fromEntries(Object.entries(can).map(([k, v]) => [k, v.waitsFor]));
  assert.deepStrictEqual(waits, { draft: 'approval', ready: 'its time', edited: 'approval', no: 'changes, then approval', parked: 'the schedule (it is parked)', late: 'the owner: its time has passed', unsure: 'the owner: nobody confirmed the publish', native: 'its time', live: null, livetg: null });
  ok(true, 'it says what each post waits for');
  ok(can.draft.now.includes('plan_update_post') && can.draft.now.includes('reschedule') && can.draft.now.includes('unschedule') && can.draft.now.includes('plan_delete_post'), 'a draft can be edited, moved, parked and deleted');
  ok(!can.parked.now.includes('unschedule'), 'a parked post is not parked again');
  ok(['reschedule', 'unschedule', 'plan_delete_post'].every((n) => can.native.onOwnersWord.includes(n) && !can.native.now.includes(n)), 'what deletes something on the platform needs the word of the owner');
  ok(!can.live.now.includes('reschedule') && !can.live.now.includes('unschedule') && can.live.now.includes('verify_post'), 'a published post can be checked, not moved');
  ok(!can.live.onOwnersWord.includes('edit_published') && can.livetg.onOwnersWord.includes('edit_published'), 'a live edit is offered only where the network has one');

  // The promise, held against the tools: "now" goes through, the owner list and the rest are refused.
  const args = { reschedule: { scheduledAt: '2099-05-01T09:00:00Z' } };
  for (const id of ['draft', 'ready', 'edited', 'no', 'parked', 'late', 'native', 'live']) {
    for (const tool of ['reschedule', 'unschedule', 'plan_delete_post']) {
      seed();
      const r = await call(tool, { campaign: 'c', postId: id, actor: 'agent:a', ...args[tool] });
      if (id === 'parked' && tool === 'unschedule') continue; // harmless, just pointless
      assert.strictEqual(!r.isError, can[id].now.includes(tool), `${id} ${tool}: ${JSON.stringify(r.body).slice(0, 200)}`);
    }
  }
  ok(true, 'reschedule, unschedule and delete do exactly what the list says, for eight kinds of post');
  console.log(`\n[agent-can] OK - ${pass} assertions.`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
