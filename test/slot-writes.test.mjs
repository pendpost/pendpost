#!/usr/bin/env node
// test/slot-writes.test.mjs - the next free slot and the clash on the write path, archiving and
// bringing a campaign back, and naming a new one (docs/ux/calendar-frame.md, N1 to N4, C1 to C5, K).
import assert from 'node:assert/strict';
import test, { beforeEach, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-slotw-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const PLANS = path.join(WS, 'data/plans');
const DAY = 86_400_000;
const actor = 'agent:claude';
const day = new Date(); day.setUTCHours(0, 0, 0, 0);
const at = (d, hh = 9, mm = 0) => new Date(day.getTime() + d * DAY + hh * 3_600_000 + mm * 60_000).toISOString();
const post = (id, scheduledAt, over = {}) => ({ id, type: 'text', platforms: ['x'], caption: `Post ${id}`, scheduledAt, executionMode: 'fully-scheduled', status: 'planned', approval: 'draft', createdBy: 'owner', ...over });
const plan = (c) => JSON.parse(fs.readFileSync(path.join(PLANS, `${c}.json`), 'utf8'));
const raw = (c, id) => plan(c).posts.find((p) => p.id === id);
function seed(campaigns) {
  fs.rmSync(PLANS, { recursive: true, force: true });
  fs.mkdirSync(PLANS, { recursive: true });
  fs.writeFileSync(path.join(PLANS, 'active-plans.json'), JSON.stringify({ plans: Object.keys(campaigns).map((id) => ({ id, path: `data/plans/${id}.json`, active: true })) }));
  for (const [id, posts] of Object.entries(campaigns)) fs.writeFileSync(path.join(PLANS, `${id}.json`), JSON.stringify({ campaign: id, timezone: 'UTC', posts }));
}
const nines = () => [post('h1', at(-3), { status: 'posted', xPostId: '1' }), post('h2', at(-2), { status: 'posted', xPostId: '2' })];
fs.mkdirSync(PLANS, { recursive: true });
const w = await import('../lib/writes.mjs');
const { loadPlanStore, clearPlanStoreCache, postRev } = await import('../lib/plans.mjs');
const { keepClash } = await import('../lib/slot-store.mjs');
const { getConfig, setConfig } = await import('../lib/config.mjs');
const { loadState } = await import('../lib/state.mjs');
const config = (posting) => { const r = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting } }); assert.ok(r.ok, r.message); };
beforeEach(() => { clearPlanStoreCache(); delete loadState().clashKept; });
after(() => fs.rmSync(WS, { recursive: true, force: true }));
// The first free 09:00: today's while it is 15 minutes away, else tomorrow's.
const free = (n = 0) => at((Date.parse(at(0)) > Date.now() + 16 * 60_000 ? 0 : 1) + n);

test('N1: "next" picks the slot while writing, also many at once', async () => {
  seed({ a: nines(), b: [post('b1', free())] });
  const make = (id, over) => w.createPost({ campaign: 'a', post: { id, type: 'text', platforms: ['x'], caption: 'Words', scheduledAt: 'next', ...over }, actor });
  const got = await Promise.all([make('n1'), make('n2'), make('n3')]);
  assert.ok(got.every((r) => r.ok), JSON.stringify(got));
  assert.deepEqual(got.map((r) => r.post.scheduledAt).sort(), [free(1), free(2), free(3)], 'the slot of the other campaign is skipped, nobody shares one');
  assert.ok(got.every((r) => r.post.approval === 'draft' && !r.clashes));
  assert.equal((await make('part', { xReplyTo: 'n1' })).post.scheduledAt, raw('a', 'n1').scheduledAt, 'a further part goes out with the part it answers');
});

test('N3: "next" moves one post, refuses a published one', async () => {
  seed({ a: [...nines(), post('p', at(9)), post('q', free())] });
  const r = await w.reschedulePost({ campaign: 'a', postId: 'p', scheduledAt: 'next', actor });
  assert.equal(r.post.scheduledAt, free(1));
  assert.ok(!(await w.reschedulePost({ campaign: 'a', postId: 'h1', scheduledAt: 'next', actor })).ok);
  assert.equal((await w.reschedulePost({ campaign: 'a', postId: 'nope', scheduledAt: 'next', actor })).code, 'unknown_post');
  assert.equal((await w.reschedulePost({ campaign: 'a', postId: 'p', scheduledAt: 'soon', actor })).code, 'invalid_input');
});

test('N4: "next" in a bulk write leaves the fixed rows their time', async () => {
  seed({ a: [...nines(), post('p', at(20)), post('q', at(21))] });
  const r = await w.bulkWrite({ campaign: 'a', move: [{ postId: 'p', scheduledAt: 'next' }, { postId: 'q', scheduledAt: free() }], create: [{ id: 'new', type: 'text', platforms: ['x'], caption: 'Words', scheduledAt: 'next' }], actor });
  assert.ok(r.ok, r.message);
  assert.deepEqual([raw('a', 'q').scheduledAt, raw('a', 'p').scheduledAt, raw('a', 'new').scheduledAt], [free(), free(1), free(2)]);
});

test('K1: a clash is written, said and shown, and never blocks', async () => {
  seed({ a: [...nines(), post('p', at(5))], b: [post('q', at(8))] });
  const r = await w.reschedulePost({ campaign: 'b', postId: 'q', scheduledAt: at(5), actor });
  assert.equal(r.ok, true);
  assert.deepEqual(r.clashes[0].clash.map((c) => `${c.campaign}/${c.postId}`), ['a/p']);
  assert.ok(Date.parse(r.clashes[0].nextFree) > Date.parse(at(5)), 'the way out is forwards');
  const view = () => { clearPlanStoreCache(); return loadPlanStore().campaigns.flatMap((c) => c.posts).filter((p) => p.clash).map((p) => p.id).sort(); };
  assert.deepEqual(view(), ['p', 'q']);
  keepClash('a/p', 'b/q', Date.parse(at(5)));
  assert.deepEqual(view(), [], 'kept');
  await w.reschedulePost({ campaign: 'b', postId: 'q', scheduledAt: at(6), actor });
  await w.reschedulePost({ campaign: 'b', postId: 'q', scheduledAt: at(5), actor });
  assert.deepEqual(view(), ['p', 'q'], 'a new time asks again, also back on the old one');
  config({ planner: { warnClash: false } });
  assert.deepEqual(view(), []);
  config({ planner: { warnClash: true } });
});

test('the planner settings keep their neighbours and refuse nonsense', () => {
  config({ planner: { firstTime: '08:15' } });
  config({ planner: { postingTimes: 'all' } });
  assert.deepEqual(getConfig().posting.planner, { firstTime: '08:15', postingTimes: 'all', warnClash: true, calendarDrafts: true, calendarEntry: 'short', times: {}, campaignTimes: false, agentTimes: false, bestPosts: 10 });
  for (const bad of [{ firstTime: '8:15' }, { postingTimes: 'x' }, { warnClash: 1 }, { calendarEntry: '' }, { other: 1 }, []]) {
    assert.ok(!setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { planner: bad } } }).ok, JSON.stringify(bad));
  }
  config({ planner: { firstTime: '09:00', postingTimes: 'repeated' } });
});

test('C3: archiving pauses what waits, says what a platform still holds', async () => {
  const yt = { platforms: ['youtube'], type: 'video', status: 'scheduled', ytVideoId: 'vid', approval: 'approved' };
  seed({ a: [...nines(), post('p', at(3)), post('hand', at(4), { executionMode: 'parked' }), post('old', at(3), { executionMode: undefined }), post('yt', at(5), yt), post('ytpast', at(-1), yt)] });
  const before = JSON.stringify(plan('a'));
  const c = await w.setCampaignActive({ id: 'a', active: false, check: true, actor });
  assert.deepEqual([c.pausing, c.stillScheduled.map((h) => h.postId)], [2, ['yt']]);
  assert.equal(JSON.stringify(plan('a')), before, 'asking changes nothing');
  const r = await w.setCampaignActive({ id: 'a', active: false, actor });
  assert.equal(r.ok, true);
  assert.deepEqual(r.stillScheduled.map((h) => h.postId), ['yt']);
  for (const id of ['p', 'old', 'yt']) assert.equal(raw('a', id).executionMode, 'parked', id);
  assert.equal(raw('a', 'hand').parkedByDeactivation, undefined);
  assert.equal(raw('a', 'yt').ytVideoId, 'vid');
});

test('C3.1: stopping the video too needs its file', async () => {
  seed({ a: [post('yt', at(5), { platforms: ['youtube'], type: 'video', status: 'scheduled', ytVideoId: 'vid', approval: 'approved', path: 'data/media/gone.mp4' })] });
  const r = await w.setCampaignActive({ id: 'a', active: false, stopScheduled: true, actor });
  assert.equal(r.code, 'media_missing');
  assert.equal(raw('a', 'yt').ytVideoId, 'vid');
  assert.equal(raw('a', 'yt').executionMode, 'fully-scheduled');
  assert.equal(JSON.parse(fs.readFileSync(path.join(PLANS, 'active-plans.json'))).plans[0].active, true);
});

test('C3.1: a stopped post is named with its platforms, and the campaign is archived', async () => {
  fs.mkdirSync(path.join(path.dirname(path.dirname(PLANS)), 'data/media'), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(path.dirname(PLANS)), 'data/media/here.mp4'), 'x');
  seed({ a: [post('yt', at(5), { platforms: ['youtube'], type: 'video', status: 'scheduled', ytVideoId: 'vid', approval: 'approved', path: 'data/media/here.mp4', title: 'Tyres' })] });
  const r = await w.setCampaignActive({ id: 'a', active: false, stopScheduled: true, actor });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.stopped.map((h) => [h.postId, h.title, h.lanes]), [['yt', 'Tyres', ['youtube']]]);
  assert.deepEqual([r.autoParked, r.stillScheduled], [1, []]);
  assert.equal(raw('a', 'yt').ytVideoId, undefined);
});

test('C4: bringing back never sends a late post', async () => {
  const parked = { executionMode: 'parked', parkedByDeactivation: true };
  const ok = { ...parked, approval: 'approved', approvalAt: at(-20) };
  seed({ a: [...nines(),
    post('ahead', free(), ok),
    post('late1', at(-2), { ...ok, lateAcceptedAt: at(-2), publishRetry: { nextAt: at(-2) } }), post('late2', at(-1), ok),
    post('t1', at(-1, 8), ok), post('t2', at(-1, 8), { ...ok, xReplyTo: 't1' }),
    post('reply', at(-1), { ...ok, radarReplyTo: { url: 'https://x.com/a/status/1', source: 'x', externalId: '1' } }),
    post('partly', at(-1), { ...ok, platforms: ['x', 'linkedin'], xPostId: '9' }),
    post('video', at(-1), { ...ok, platforms: ['youtube'], type: 'video', status: 'scheduled', ytVideoId: 'v' }),
    post('no', at(-1), { ...parked, approval: 'rejected' }),
    post('hand', at(-1), { executionMode: 'parked', approval: 'approved' }),
  ] });
  config({ lateApproval: 'now' });
  await w.setCampaignActive({ id: 'a', active: false, actor });
  const r = await w.setCampaignActive({ id: 'a', active: true, actor });
  config({ lateApproval: 'ask' });
  assert.equal(r.ok, true, r.message);
  assert.equal(raw('a', 'ahead').scheduledAt, free());
  assert.deepEqual(['late1', 't1', 't2', 'late2'].map((id) => raw('a', id).scheduledAt), [free(1), free(2), free(2), free(3)], 'in their order, after the one still to come');
  assert.equal(raw('a', 'late1').approval, 'approved');
  assert.equal(raw('a', 'late1').lateAcceptedAt, undefined);
  assert.deepEqual([r.review, r.held], [['reply'], ['partly']]);
  assert.equal(raw('a', 'reply').approval, 'draft');
  assert.equal(raw('a', 'partly').publishHold.code, 'late_held');
  assert.equal(raw('a', 'video').scheduledAt, at(-1));
  assert.equal(raw('a', 'video').publishHold, undefined);
  assert.equal(raw('a', 'hand').executionMode, 'parked');
  const { eligibleDuePosts } = await import('../lib/scheduler.mjs');
  clearPlanStoreCache();
  assert.deepEqual([...eligibleDuePosts(loadPlanStore().campaigns)].map((e) => e.post).filter((p) => Date.parse(p.scheduledAt) <= Date.now() && !p.publishHold).map((p) => p.id), [], 'nothing late can go out');
  // Undo: back into the archive, the new times stay.
  await w.setCampaignActive({ id: 'a', active: false, actor });
  assert.deepEqual([raw('a', 'late1').executionMode, raw('a', 'late1').scheduledAt], ['parked', free(1)]);
});

test('C3: a post paused by hand while archived stays paused', async () => {
  const ok = { approval: 'approved', approvalAt: at(-1) };
  seed({ a: [post('p', at(3), ok), post('q', at(4), ok), post('auto', at(5), ok)] });
  await w.setCampaignActive({ id: 'a', active: false, actor });
  assert.ok((await w.unschedulePost({ campaign: 'a', postId: 'p', actor: 'owner' })).ok);
  for (const executionMode of ['fully-scheduled', 'parked']) assert.ok((await w.updatePost({ campaign: 'a', postId: 'q', ifRev: postRev(raw('a', 'q')), fields: { executionMode }, actor: 'owner' })).ok);
  await w.setCampaignActive({ id: 'a', active: true, actor });
  assert.deepEqual(['p', 'q', 'auto'].map((id) => raw('a', id).executionMode), ['parked', 'parked', 'fully-scheduled']);
});

test('C2: a check that is not understood changes nothing', async () => {
  seed({ a: [post('p', at(3))] });
  const before = JSON.stringify(plan('a'));
  for (const args of [{ active: false, check: 'true' }, { active: false, check: 1 }, { active: false, stopScheduled: 'yes' }, { active: true, check: true }]) {
    assert.equal((await w.setCampaignActive({ id: 'a', actor, ...args })).code, 'invalid_input', JSON.stringify(args));
  }
  assert.equal(JSON.stringify(plan('a')), before);
});

test('C2: an archive that does not go through pauses nothing', async () => {
  seed({ a: [post('p', at(3))] });
  fs.mkdirSync(path.join(PLANS, 'active-plans.json.lock.d'));
  const r = await w.setCampaignActive({ id: 'a', active: false, actor });
  fs.rmdirSync(path.join(PLANS, 'active-plans.json.lock.d'));
  assert.notEqual(r.ok, true);
  assert.equal(raw('a', 'p').executionMode, 'fully-scheduled');
});

test('C2.1: off one platform, refused by the other: the post is named', async () => {
  seed({ a: [post('both', at(5), { status: 'scheduled', approval: 'approved', platforms: ['facebook', 'mastodon'], fbPostId: 'f', mastodonScheduledId: 'm', title: 'Tyres' })] });
  process.env.PENDPOST_MOCK_FAIL = 'mastodon';
  const r = await w.setCampaignActive({ id: 'a', active: false, stopScheduled: true, actor });
  delete process.env.PENDPOST_MOCK_FAIL;
  assert.deepEqual([r.postId, r.title, r.off, r.platform], ['both', 'Tyres', ['facebook'], 'mastodon']);
  assert.equal(raw('a', 'both').executionMode, 'fully-scheduled');
  // The way back it names: a new time takes the other one off too and puts both up again.
  assert.ok((await w.reschedulePost({ campaign: 'a', postId: 'both', scheduledAt: at(6), confirm: true, actor: 'owner' })).ok);
  assert.deepEqual([raw('a', 'both').status, raw('a', 'both').mastodonScheduledId], ['planned', undefined]);
});

test('N3.2: "next" moves all parts of a thread or none', async () => {
  seed({ a: [...nines(), post('1', at(20)), post('2', at(20), { xReplyTo: '1' })] });
  const one = await w.reschedulePost({ campaign: 'a', postId: '2', scheduledAt: 'next', actor });
  assert.equal(one.code, 'invalid_input');
  assert.match(one.message, /plan_bulk_write/);
  assert.notEqual((await w.bulkWrite({ campaign: 'a', move: [{ postId: '1', scheduledAt: 'next' }], actor })).ok, true);
  assert.ok((await w.bulkWrite({ campaign: 'a', move: ['1', '2'].map((postId) => ({ postId, scheduledAt: 'next' })), actor })).ok);
  assert.deepEqual([raw('a', '1').scheduledAt, raw('a', '2').scheduledAt], [free(), free()]);
});

test('K2.2: "Keep both" ends when one of the two is deleted', async () => {
  seed({ a: [post('p', at(3)), post('q', at(3))] });
  keepClash('a/p', 'a/q', Date.parse(at(3)));
  await w.deletePost({ campaign: 'a', postId: 'q', confirm: true, actor });
  const r = await w.createPost({ campaign: 'a', post: { id: 'q', type: 'text', platforms: ['x'], caption: 'New', scheduledAt: at(3) }, actor });
  assert.equal(r.clashes?.length > 0, true, JSON.stringify(r));
});

test('C1: a campaign gets its id from the name, a name exists once', async () => {
  seed({ 'summer-push': [], old: [] });
  const make = (name) => w.createCampaign({ name, actor: 'owner' });
  const r = await make('  Grüsse  für Zürich! ');
  assert.deepEqual([r.campaign.id, r.campaign.name], ['gruesse-fuer-zuerich', 'Grüsse für Zürich!']);
  assert.equal(loadPlanStore().campaigns.find((c) => c.id === r.campaign.id).name, 'Grüsse für Zürich!');
  const twin = await make('grüsse für zürich!');
  assert.deepEqual([twin.code, twin.campaign], ['campaign_exists', { id: 'gruesse-fuer-zuerich', active: true }]);
  assert.equal((await make('Gruesse fuer Zuerich')).campaign.id, 'gruesse-fuer-zuerich-2');
  assert.equal((await make('Summer Push')).code, 'campaign_exists', 'an older one is known by its id');
  assert.equal((await make('!!!')).campaign.id, 'campaign');
  assert.equal((await make('???')).campaign.id, 'campaign-2');
  await w.setCampaignActive({ id: 'summer-push', active: false, actor });
  assert.equal((await make('summer push')).campaign.active, false);
  for (const bad of ['', '   ', 'x'.repeat(81), 5]) assert.equal((await make(bad)).code, 'invalid_input');
  assert.equal((await w.createCampaign({ id: 'old', actor })).code, 'campaign_exists');
});
