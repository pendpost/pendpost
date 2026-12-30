#!/usr/bin/env node
// bulk-agent: many posts created or moved in one write. All or nothing, with a limit, an error that
// names every bad row, and no way to an approval.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bulk-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const PLAN = path.join(WS, 'data/plans/c/post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(WS, 'data/plans/active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
// The owner's own auto-approval, as wide as it goes.
fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ autoApprove: { enabled: true, platforms: ['x', 'linkedin'], requireLintClean: false } }));

const T1 = '2099-01-01T09:00:00Z';
const T2 = '2099-02-01T09:00:00Z';
const base = (id, over = {}) => ({ id, type: 'text', platforms: ['x'], scheduledAt: T1, caption: `Post ${id}`, status: 'planned', approval: 'draft', createdBy: 'owner', ...over });
const seed = () => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', timezone: 'UTC', posts: [
  base('d1'),
  base('a1', { approval: 'approved', approvalBy: 'owner', approvalAt: '2026-12-01T00:00:00Z' }),
  base('parked', { approval: 'approved', publishHold: { reason: 'failure_cap', message: 'x' }, publishRetry: { n: 3 } }),
  base('done', { status: 'posted', xPostId: '1' }),
  base('native', { platforms: ['facebook'], approval: 'approved', status: 'scheduled', fbPostId: '1_2', fbScheduled: true }),
  base('unsure', { platforms: ['facebook'], approval: 'approved', publishHold: { reason: 'publish_unconfirmed', code: 'publish_unconfirmed', message: 'x' } }),
] }, null, 2));
const read = () => fs.readFileSync(PLAN, 'utf8');
const postOf = (id) => JSON.parse(read()).posts.find((p) => p.id === id);
const fresh = (id, over = {}) => ({ id, type: 'text', platforms: ['x'], scheduledAt: T1, caption: `New ${id}`, ...over });

try {
  seed();
  const { bulkWrite, BULK_LIMIT, createPost, approvePost } = await import('../lib/writes.mjs');
  const run = (over) => bulkWrite({ campaign: 'c', actor: 'agent:claude', ...over });

  // --- the good case
  const r = await run({ create: [fresh('n1'), fresh('n2', { platforms: ['linkedin'], approval: 'approved', approvalBy: 'owner', status: 'posted' })], move: [{ postId: 'd1', scheduledAt: T2 }, { postId: 'a1', scheduledAt: T2 }, { postId: 'parked', scheduledAt: T2 }] });
  ok(r.ok === true && r.created.length === 2 && r.moved.length === 3, `two created and three moved in one call (${r.message || 'ok'})`);
  ok(['n1', 'n2'].every((id) => postOf(id).approval === 'draft' && postOf(id).status === 'planned' && !postOf(id).approvalBy), 'every new post is a draft, whatever the row says and whatever the auto-approval allows');
  ok(postOf('n1').createdBy === 'agent:claude', 'the actor is on the post, so it can never approve it');
  ok((await approvePost({ campaign: 'c', postId: 'n1', actor: 'agent:claude' })).ok !== true, 'and it cannot');
  ok(postOf('d1').scheduledAt === T2 && postOf('d1').approval === 'draft', 'a moved draft stays a draft');
  ok(postOf('a1').scheduledAt === T2 && postOf('a1').approval === 'approved' && postOf('a1').approvalBy === 'owner', 'a moved approved post keeps the approval of its owner, as with reschedule');
  ok(!postOf('parked').publishHold && !postOf('parked').publishRetry, 'moving releases a post parked after failures, as with reschedule');
  const single = await createPost({ campaign: 'c', post: fresh('one'), actor: 'agent:claude' });
  ok(single.autoApproved === true && postOf('one').approval === 'approved', 'the same post made alone is approved by that policy, so the check above means something');
  await createPost({ campaign: 'c', post: fresh('alone', { platforms: ['mastodon'] }), actor: 'agent:claude' });
  await run({ create: [fresh('bulk', { platforms: ['mastodon'] })] });
  const strip = ({ id: _i, createdAt: _c, caption: _t, ...p }) => JSON.stringify(p);
  ok(strip(postOf('bulk')) === strip(postOf('alone')), 'a bulk post is stored exactly like one made alone');

  // --- all or nothing
  seed();
  const before = read();
  const bad = await run({
    create: [fresh('ok1'), fresh('d1'), fresh('x y'), fresh('t', { type: 'nope' }), fresh('late', { scheduledAt: '2020-01-01T00:00:00Z' }), fresh('ok1'), 'text', fresh('notime', { scheduledAt: undefined })],
    move: [{ postId: 'd1', scheduledAt: T2 }, { postId: 'nobody', scheduledAt: T2 }, { postId: 'done', scheduledAt: T2 }, { postId: 'native', scheduledAt: T2 }, { postId: 'unsure', scheduledAt: T2 }, { postId: 'a1', scheduledAt: 'soon' }, { postId: 'a1', scheduledAt: '2020-01-01T00:00:00Z' }, { postId: 'ok1', scheduledAt: T2 }, { postId: 'd1', scheduledAt: T1 }, null],
  });
  ok(bad.ok !== true && read() === before, 'one bad row and nothing is written, byte for byte');
  const seen = (bad.results || []).map((x) => `${x.list}[${x.index}]`);
  ok(JSON.stringify(seen) === JSON.stringify(['create[1]', 'create[2]', 'create[3]', 'create[4]', 'create[5]', 'create[6]', 'create[7]', 'move[1]', 'move[2]', 'move[3]', 'move[4]', 'move[5]', 'move[6]', 'move[7]', 'move[8]', 'move[9]']), `every bad row is named, the good ones are not (${seen.join(' ')})`);
  ok(bad.results.every((x) => x.ok === false && x.message && x.code) && bad.failed === 16 && bad.changed === 0, 'each with its reason');
  ok(/reschedule/.test(bad.results.find((x) => x.id === 'native').message), 'a post a platform already holds points to reschedule');
  ok(/nothing was written/i.test(bad.message) && /create\[1\]/.test(bad.message), 'the message says so and names rows');

  // --- limit and shape
  const many = Array.from({ length: BULK_LIMIT }, (_, i) => fresh(`m${i}`));
  ok(BULK_LIMIT === 100 && (await run({ create: many, move: [{ postId: 'd1', scheduledAt: T2 }] })).code === 'invalid_input' && read() === before, 'more than 100 rows are refused');
  ok((await run({})).code === 'invalid_input' && (await run({ create: 'x' })).code === 'invalid_input', 'no rows, or rows that are no list, are refused');
  ok((await bulkWrite({ campaign: 'c', create: [fresh('q')] })).code === 'invalid_input', 'an actor is required');
  ok((await bulkWrite({ campaign: 'nope', create: [fresh('q')], actor: 'a' })).code === 'unknown_campaign', 'an unknown campaign is refused');
  ok((await run({ create: many })).ok === true && JSON.parse(read()).posts.length === 106, '100 rows go through');
  const { getActivity } = await import('../lib/scheduler.mjs');
  ok(getActivity(500).filter((a) => a.action === 'post-create' && /^m\d+$/.test(a.postId)).length === 100, 'every post has its own line in the activity log');

  // --- copies
  seed();
  const copy = await run({ create: [{ id: 'cp', copyOf: { id: 'a1' }, scheduledAt: T2 }, { id: 'cp2', copyOf: { id: 'gone' }, scheduledAt: T2 }] });
  ok(copy.failed === 1 && copy.results[0].id === 'cp2', 'a copy of a post that does not exist is a bad row');
  const cp = await run({ create: [{ id: 'cp', copyOf: { id: 'a1' }, scheduledAt: T2 }] });
  ok(cp.ok && postOf('cp').caption === 'Post a1' && postOf('cp').approval === 'draft', 'a copy works and is a draft');

  // --- what an independent break attempt proved
  seed();
  const odd = await run({ create: [null, { id: 'z', copyOf: { id: 'a1' }, path: 123, scheduledAt: T2 }, { id: 'z2', copyOf: { id: 'a1' }, path: {}, scheduledAt: T2 }] });
  ok(odd.failed === 3 && odd.results[1].id === 'z' && /path/.test(odd.results[1].message), 'a copy with a path that is no text is a named row, not a crash');
  ok((await createPost({ campaign: 'c', post: { id: 'z', copyOf: { id: 'a1' }, path: 123, scheduledAt: T2 }, actor: 'a' })).code === 'invalid_input', 'and refused by the single tool as well');
  fs.mkdirSync(path.join(WS, 'data/covers'), { recursive: true });
  const pic = path.join(WS, 'data/covers/orig.jpg');
  fs.writeFileSync(pic, 'jpg');
  const withCover = JSON.parse(read());
  withCover.posts[0].cover = { source: 'upload', path: 'data/covers/orig.jpg' };
  fs.writeFileSync(PLAN, JSON.stringify(withCover, null, 2));
  const files = () => fs.readdirSync(WS, { recursive: true }).filter((f) => /\.jpg$/.test(f)).length;
  const rename = fs.renameSync;
  const failOn = (re) => { fs.renameSync = (a, b) => { if (re.test(b)) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); return rename(a, b); }; };
  const copies = { create: [{ id: 'c1', copyOf: { id: 'd1' }, scheduledAt: T2 }, { id: 'c2', copyOf: { id: 'd1' }, scheduledAt: T2 }] };
  failOn(/post-plan\.json$/);
  const full = await run(copies);
  fs.renameSync = rename;
  ok(full.code === 'engine_failure' && files() === 1, 'a write that fails leaves no cover files behind');
  failOn(/state\.json$/);
  const noState = await run(copies);
  fs.renameSync = rename;
  ok(noState.ok === true && /do not send them again/.test(noState.note) && files() === 3 && postOf('c2'), 'an activity log that cannot be saved is told, and the posts count as written');
  const { withPlanLock } = await import('../lib/planWrite.mjs');
  const soon = new Date(Date.now() + 150).toISOString();
  const held = withPlanLock(PLAN, () => new Promise((r2) => { setTimeout(r2, 400); }));
  const tooLate = await run({ create: [fresh('soon', { scheduledAt: soon })] });
  await held;
  ok(tooLate.ok !== true && !postOf('soon'), 'a time that passes while the call waits is refused');

  // --- both faces, and the fence around the fix agent
  // An MCP call runs in the default client's own folder.
  const CLIENT = path.join(WS, 'data/clients/default');
  fs.cpSync(path.join(WS, 'data/plans'), path.join(CLIENT, 'data/plans'), { recursive: true });
  const { TOOLS, handleRpc } = await import('../lib/mcp.mjs');
  const callTool = async (name, args) => (await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const tool = TOOLS.find((t) => t.name === 'plan_bulk_write');
  ok(tool && tool.inputSchema.properties.create.maxItems === 100 && /draft/.test(tool.description), 'the tool states the limit and that posts stay drafts');
  const viaMcp = await callTool('plan_bulk_write', { campaign: 'c', actor: 'agent:claude', create: [fresh('d1')] });
  ok(viaMcp.isError && /create\[0\]/.test(viaMcp.content[0].text) && /"results"/.test(viaMcp.content[0].text), 'the MCP answer carries the rows');
  const { beginFixFence, endFixFence } = await import('../lib/agent-runner.mjs');
  beginFixFence({ root: CLIENT, campaign: 'c', postId: 'd1' });
  const fenced = await callTool('plan_bulk_write', { campaign: 'c', actor: 'agent:fix', move: [{ postId: 'd1', scheduledAt: T2 }] });
  ok(fenced.isError && /target_fenced/.test(fenced.content[0].text) && endFixFence().length === 1, 'the agent that fixes one post cannot use it');
  beginFixFence({ root: CLIENT, campaign: 'c', postId: 'd1' });
  const free = await callTool('plan_bulk_write', { campaign: 'c', actor: 'agent:chat', create: [fresh('free')] });
  ok(!free.isError && endFixFence().length === 0, 'another agent may still create drafts while a fix runs, as with plan_create_post');
  const { CORE_TOOLS, TOOLSET_GROUPS } = await import('../lib/toolsets.mjs');
  ok(!CORE_TOOLS.includes('plan_bulk_write') && TOOLSET_GROUPS.posts.includes('plan_bulk_write'), 'it is in the posts group and does not grow the core list');
  console.log(`\n[bulk-write] OK - ${pass} assertions.`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
