#!/usr/bin/env node
// camp-archived: an archived campaign takes no new posts, by any way in. What lives in it can still
// be edited, moved and published: approval stays the only gate (publish-ignores-campaign-active).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-arch-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const PLANS = path.join(WS, 'data/plans');
fs.mkdirSync(PLANS, { recursive: true });
const T = '2099-01-01T09:00:00Z';
const post = (id, over = {}) => ({ id, type: 'text', platforms: ['x'], scheduledAt: T, caption: `Post ${id}`, ...over });
const read = (c) => JSON.parse(fs.readFileSync(path.join(PLANS, `${c}.json`), 'utf8')).posts;
fs.writeFileSync(path.join(PLANS, 'active-plans.json'), JSON.stringify({ plans: [{ id: 'old', path: 'data/plans/old.json', active: false }, { id: 'now', path: 'data/plans/now.json' }] }));
for (const c of ['old', 'now']) fs.writeFileSync(path.join(PLANS, `${c}.json`), JSON.stringify({ campaign: c, posts: [{ ...post(`${c}1`), status: 'planned', approval: 'draft', createdBy: 'owner' }] }));

try {
  const { createPost, bulkWrite, updatePost, reschedulePost, setCampaignActive } = await import('../lib/writes.mjs');
  const { findCampaign } = await import('../lib/plans.mjs');
  const actor = 'agent:claude';
  const r = await createPost({ campaign: 'old', post: post('n'), actor });
  ok(r.code === 'campaign_archived' && read('old').length === 1, 'a new post in an archived campaign is refused');
  ok(/archived/.test(r.message) && /campaign_set_active/.test(r.message) && /another campaign/.test(r.message), 'with the reason and both ways out');
  ok((await createPost({ campaign: 'old', post: { id: 'cp', copyOf: { campaign: 'now', id: 'now1' }, scheduledAt: T }, actor })).code === 'campaign_archived', 'a copy into it is refused');
  ok((await createPost({ campaign: 'now', post: { id: 'cp', copyOf: { campaign: 'old', id: 'old1' }, scheduledAt: T }, actor })).ok === true, 'a copy out of it works');
  ok((await bulkWrite({ campaign: 'old', create: [post('b')], actor })).code === 'campaign_archived' && read('old').length === 1, 'many at once are refused too');
  ok((await bulkWrite({ campaign: 'old', move: [{ postId: 'old1', scheduledAt: '2099-03-01T09:00:00Z' }], actor })).ok === true, 'a post that lives there can be moved in bulk');
  const rev = findCampaign('old').campaign.posts[0].rev;
  ok((await updatePost({ campaign: 'old', postId: 'old1', ifRev: rev, fields: { caption: 'New words' }, actor })).ok === true && read('old')[0].caption === 'New words', 'and edited');
  ok((await reschedulePost({ campaign: 'old', postId: 'old1', scheduledAt: T, actor })).ok === true, 'and moved alone');
  ok((await createPost({ campaign: 'now', post: post('n'), actor })).ok === true, 'a campaign without the flag counts as active');
  await setCampaignActive({ id: 'old', active: true, actor: 'owner' });
  ok((await createPost({ campaign: 'old', post: post('n'), actor })).ok === true, 'brought back, it takes posts again');

  const { TOOLS } = await import('../lib/mcp.mjs');
  const text = TOOLS.find((t) => t.name === 'campaign_set_active').description;
  ok(!/ignored by the scheduler/.test(text) && /parks/.test(text) && /approv/.test(text) && /new posts/.test(text), 'the tool text says what archiving really does');
  const src = fs.readFileSync(new URL('../lib/engage-api.mjs', import.meta.url), 'utf8');
  ok(/find\(\(p\) => p\.active !== false\)/.test(src), 'a reply sent by the policy goes into an active campaign');
  console.log(`\n[archived-campaign] OK - ${pass} assertions.`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
