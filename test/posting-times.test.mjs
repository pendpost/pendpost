#!/usr/bin/env node
// test/posting-times.test.mjs - the posting times and the suggestion as the Studio (REST) and agents
// (MCP) get them (lib/posting-times.mjs). Rows T-1 to T-9 and B-1 to B-5 of docs/ux/s3-times-frame.md.
import assert from 'node:assert/strict';
import test, { beforeEach, after } from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-times-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_HOST;
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
initMultiClient();
const ROOT = clientRoot('default');
const PLANS = path.join(ROOT, 'data/plans');
fs.mkdirSync(PLANS, { recursive: true });
const { handleApi } = await import('../lib/api.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { withClient } = await import('../lib/context.mjs');
const { clearPlanStoreCache } = await import('../lib/plans.mjs');
const { loadState, saveState } = await import('../lib/state.mjs');
const { getConfig, setConfig, CONFIG_PATH, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { STUDIO_TOKEN_HEADER, studioToken } = await import('../lib/studio-token.mjs');
const server = http.createServer((req, res) => handleApi(req, res, new URL(req.url, 'http://127.0.0.1')));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.close(); fs.rmSync(WS, { recursive: true, force: true }); });

const DAY = 86_400_000;
const day0 = new Date(); day0.setUTCHours(0, 0, 0, 0);
const at = (d, hh = 9, mm = 0) => new Date(day0.getTime() + d * DAY + hh * 3_600_000 + mm * 60_000).toISOString();
const wd = (d) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(at(d)).getUTCDay()];
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ig = (id, scheduledAt, over = {}) => ({ id, type: 'image', platforms: ['instagram'], caption: `Post ${id}`, scheduledAt, executionMode: 'fully-scheduled', status: 'planned', approval: 'draft', createdBy: 'owner', ...over });
function seed(campaigns, manifest = {}) {
  fs.rmSync(PLANS, { recursive: true, force: true });
  fs.mkdirSync(PLANS, { recursive: true });
  fs.writeFileSync(path.join(PLANS, 'active-plans.json'), JSON.stringify({ plans: Object.keys(campaigns).map((id) => ({ id, path: `data/plans/${id}.json`, active: true, ...manifest[id] })) }));
  for (const [id, posts] of Object.entries(campaigns)) fs.writeFileSync(path.join(PLANS, `${id}.json`), JSON.stringify({ campaign: id, timezone: 'UTC', posts }));
  clearPlanStoreCache();
}
const inProject = (fn) => withClient(ROOT, fn);
const posting = (set) => { const r = inProject(() => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: set }, [CONFIG_OWNER_ACTION]: true })); assert.ok(r.ok, r.message); };
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (p) => (await fetch(base + p)).json();
const send = async (body, { owner = true, p = '/api/slots/times' } = {}) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(owner ? { [STUDIO_TOKEN_HEADER]: studioToken() } : {}) }, body: JSON.stringify({ actor: 'owner', ...body }) })).json();
const call = async (name, args = {}) => JSON.parse((await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.content[0].text);
const planner = () => inProject(() => getConfig().posting.planner);
const readPlan = (id) => JSON.parse(fs.readFileSync(path.join(PLANS, `${id}.json`), 'utf8'));
const net = (r, n = 'instagram') => r.networks.find((x) => x.network === n);
// A past of one network: [[hh, mm, posts, reactions], ...], one post a day from 8 days ago on.
function past(groups, { network = 'instagram', readAt = at(0, 0) } = {}) {
  const posts = []; const data = {};
  groups.forEach(([hh, mm, count, each], g) => {
    for (let i = 0; i < count; i += 1) {
      const id = `m${g}x${i}`;
      posts.push(ig(id, at(-9 - i, hh, mm), { platforms: [network], status: 'posted', postedAt: new Date(Date.parse(at(-9 - i, hh, mm)) + 90_000).toISOString() }));
      data[`old/${id}/${network}`] = { campaign: 'old', postId: id, platform: network, metrics: { likes: each - (i % 3), comments: 2 }, fetchedAt: readAt, history: [] };
    }
  });
  inProject(() => { const s = loadState(); s.insights = { data }; saveState(); });
  return posts;
}
beforeEach(() => {
  const f = inProject(() => CONFIG_PATH());
  fs.rmSync(f, { force: true });
  inProject(() => { const s = loadState(); delete s.insights; saveState(); });
  seed({ a: [] });
});

test('off is off: the tools answer disabled, nothing is written, stored times are not used', async () => {
  seed({ a: [ig('p1', at(-3, 11), { status: 'posted' }), ig('p2', at(-2, 11), { status: 'posted' })] });
  posting({ planner: { times: { instagram: { '20:00': ALL } } } });
  const before = fs.readFileSync(inProject(() => CONFIG_PATH()), 'utf8');
  for (const r of [await get('/api/slots/times'), await call('posting_times'), await send({ network: 'instagram', set: { '08:00': ['mon'] } }), await call('posting_times_set', { network: 'instagram', set: { '08:00': ['mon'] }, actor: 'owner' })]) assert.equal(r.code, 'disabled');
  assert.equal(fs.readFileSync(inProject(() => CONFIG_PATH()), 'utf8'), before);
  const slot = await call('plan_next_slot', { campaign: 'a', platforms: ['instagram'] });
  assert.deepEqual(Object.keys(slot).sort(), ['at', 'ok', 'source', 'timeZone'], 'the answer has no new field');
  assert.equal(slot.source, 'campaign');
  assert.equal(slot.at.slice(11, 16), '11:00');
});

test('T-1: switched on nothing is fixed yet, the times in use become visible, no post moves', async () => {
  seed({ a: [ig('p1', at(-3, 11), { status: 'posted' }), ig('p2', at(-2, 11), { status: 'posted' }), ig('p3', at(5, 7))] });
  const plan = readPlan('a');
  posting({ beta: { slots: true } });
  const r = await get('/api/slots/times?networks=linkedin');
  assert.deepEqual(net(r), { network: 'instagram', source: 'project', times: { '11:00': ALL }, perWeek: 7 });
  assert.deepEqual(net(r, 'linkedin'), { network: 'linkedin', source: 'first', times: { '09:00': ALL }, perWeek: 7 }, 'T-2.1');
  assert.deepEqual(readPlan('a'), plan);
  assert.deepEqual(planner().times, {});
});

test('T-2: the first change fixes what was shown, plus the change; undo takes both back', async () => {
  seed({ a: [ig('p1', at(-3, 11), { status: 'posted' }), ig('p2', at(-2, 11), { status: 'posted' })] });
  posting({ beta: { slots: true } });
  const r = await send({ network: 'instagram', set: { '17:30': ['thu', 'tue'] } });
  assert.deepEqual(net(r), { network: 'instagram', source: 'fixed', guess: 'project', times: { '11:00': ALL, '17:30': ['tue', 'thu'] }, perWeek: 9 });
  assert.deepEqual(planner().times, { instagram: { '11:00': ALL, '17:30': ['tue', 'thu'] } });
  const back = await send(r.undo);
  assert.equal(net(back).source, 'project');
  assert.deepEqual(planner().times, {});
});

test('T-2: change a day, change the time, add it twice, and undo each', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ['mon', 'wed'] }, linkedin: { '12:30': ['tue'] } } } });
  let r = await send({ network: 'instagram', set: { '09:00': ['mon', 'wed', 'fri'] } });
  assert.deepEqual(net(await send(r.undo)).times, { '09:00': ['mon', 'wed'] });
  r = await send({ network: 'instagram', set: { '09:00': [], '10:15': ['mon', 'wed'] } });
  assert.deepEqual(net(r).times, { '10:15': ['mon', 'wed'] });
  assert.deepEqual(net(await send(r.undo)).times, { '09:00': ['mon', 'wed'] });
  r = await send({ network: 'instagram', set: { '09:00': ['wed', 'mon'] } });
  assert.deepEqual([r.changed, r.undo.changes], [false, []], 'T-2.2');
  assert.deepEqual(planner().times.linkedin, { '12:30': ['tue'] }, 'the other network is untouched');
});

test('T-2.3: what is no time or no day is refused, with an example', async () => {
  posting({ beta: { slots: true } });
  for (const bad of [{ network: 'instagram', set: { '25:00': ['mon'] } }, { network: 'instagram', set: { '9:00': ['mon'] } }, { network: 'instagram', set: { '09:00': ['monday'] } }, { network: 'instagram', set: {} }, { network: 'instagram' }, { set: { '09:00': ['mon'] } }, { network: 'instagram', rows: { '09:00': [] } }, { network: '__proto__', set: { '09:00': ['mon'] } }, { changes: [] }, { changes: [null] }]) assert.equal((await send(bad)).code, 'invalid_input', JSON.stringify(bad));
  assert.match((await send({ network: 'instagram', set: { '25:00': ['mon'] } })).message, /14:45/);
  assert.deepEqual(planner().times, {});
});

test('T-2.5: two windows at the same moment both keep their change, and an undo keeps what came after', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ['mon'] } } } });
  const [first] = await Promise.all([
    send({ network: 'instagram', set: { '17:30': ['tue'] } }),
    send({ network: 'instagram', set: { '12:00': ['wed'] } }),
    send({ network: 'facebook', set: { '08:00': ['fri'] } }),
  ]);
  assert.deepEqual(planner().times.instagram, { '09:00': ['mon'], '17:30': ['tue'], '12:00': ['wed'] });
  assert.ok(planner().times.facebook['08:00']);
  await send(first.undo);
  assert.deepEqual(planner().times.instagram, { '09:00': ['mon'], '12:00': ['wed'] });
});

test('T-2.5: single days of one time from two windows are both kept, and undo takes back only its own', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ['mon'] } } } });
  const [a, b] = await Promise.all([send({ network: 'instagram', days: { '09:00': { add: ['tue'] } } }), send({ network: 'instagram', days: { '09:00': { add: ['wed'] } } })]);
  assert.deepEqual(net(b).times, { '09:00': ['mon', 'tue', 'wed'] });
  assert.deepEqual(net(await send(a.undo)).times, { '09:00': ['mon', 'wed'] });
  const renamed = await send({ network: 'instagram', days: { '09:00': { remove: ['mon', 'wed'] }, '10:00': { add: ['mon', 'wed'] } } });
  await send({ network: 'instagram', days: { '10:00': { add: ['fri'] } } });
  assert.deepEqual(net(await send(renamed.undo)).times, { '09:00': ['mon', 'wed'], '10:00': ['fri'] });
  const given = await send({ network: 'instagram', rows: null });
  await send({ network: 'instagram', days: { '20:00': { add: ['fri'] } } });
  assert.deepEqual(net(await send(given.undo)).times, { '09:00': ['mon', 'wed'], '10:00': ['fri'], '20:00': ['fri'] });
  for (const days of [[], { '9': {} }, { '09:00': { add: ['mon', 'mon'] } }, { '09:00': { put: ['mon'] } }, { '09:00': ['mon'] }]) assert.equal((await send({ network: 'instagram', days })).code || (await send({ network: 'instagram', days })).error?.code, 'invalid_input');
  assert.equal(JSON.stringify(await send({ network: 'nosuchnet', set: { '09:00': ['mon'] } })).includes('invalid_input'), true);
});

test('T-2.6: the last time taken away: no slot, said as such, and the way back', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ['mon'] } } } });
  const r = await send({ network: 'instagram', set: { '09:00': [] } });
  assert.deepEqual([net(r).source, net(r).times, net(r).perWeek], ['fixed', {}, 0]);
  const slot = await get('/api/slots?campaign=a&platforms=instagram');
  assert.deepEqual([slot.at, slot.noTimes, slot.full], [null, true, undefined]);
  assert.equal(net(await send({ network: 'instagram', rows: null })).source, 'first');
  assert.equal((await get('/api/slots?campaign=a&platforms=instagram')).source, 'first');
});

test('T-1.2: switched off again the times stay stored, unused, and nothing moves', async () => {
  seed({ a: [ig('p1', at(4, 20))] });
  posting({ beta: { slots: true }, planner: { times: { instagram: { '20:00': ALL } } } });
  const plan = readPlan('a');
  assert.equal((await get('/api/slots?campaign=a&platforms=instagram')).source, 'fixed');
  posting({ beta: { slots: false } });
  assert.equal((await get('/api/slots?campaign=a&platforms=instagram')).source, 'campaign');
  assert.deepEqual(planner().times, { instagram: { '20:00': ALL } });
  assert.deepEqual(readPlan('a'), plan);
});

test('T-5: a time taken away: the posts stay, are counted, the approved one apart', async () => {
  seed({ a: [ig('p1', at(6, 17, 30)), ig('p2', at(7, 17, 30), { approval: 'approved' }), ig('odd', at(6, 13, 7)), ig('gone', at(-6, 17, 30), { status: 'posted' }), ig('both', at(8, 17, 30), { platforms: ['instagram', 'facebook'] })] });
  posting({ beta: { slots: true }, planner: { times: { instagram: { '17:30': ALL, '09:00': ALL }, facebook: { '17:30': ALL } } } });
  const plan = readPlan('a');
  const r = await send({ network: 'instagram', set: { '17:30': [] } });
  assert.deepEqual(r.left.map((p) => [p.postId, p.approved]), [['p1', false], ['p2', true]], 'not the odd one (T-5.2), not the one that stands at a Facebook time');
  assert.deepEqual(readPlan('a'), plan, 'nothing moved');
  assert.deepEqual((await send(r.undo)).left, []);
  const one = await send({ network: 'instagram', set: { '17:30': ALL.filter((d) => d !== wd(6)) } });
  assert.deepEqual(one.left.map((p) => p.postId), ['p1'], 'only the weekday that is gone');
});

test('T-9: the agent and the Studio get the same slot, twice the same without writing', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ALL } } } });
  const studio = await get('/api/slots?campaign=a&platforms=instagram');
  const agent = await call('plan_next_slot', { campaign: 'a', platforms: ['instagram'] });
  assert.deepEqual(agent, studio);
  assert.deepEqual(await call('plan_next_slot', { campaign: 'a', platforms: ['instagram'] }), agent);
  assert.deepEqual([agent.source, agent.networks], ['fixed', ['instagram']]);
});

test('T-9.1, T-3.6: many drafts with "next" at the same moment never share a slot', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ALL } } } });
  const make = (i) => (i % 2
    ? call('plan_create_post', { campaign: 'a', actor: 'agent:claude', post: { id: `n${i}`, type: 'image', platforms: ['instagram'], caption: `N ${i}`, scheduledAt: 'next' } })
    : send({ post: { id: `n${i}`, type: 'image', platforms: ['instagram'], caption: `N ${i}`, scheduledAt: 'next' } }, { p: '/api/plans/a/posts' }));
  const out = await Promise.all(Array.from({ length: 8 }, (_, i) => make(i)));
  assert.ok(out.every((r) => r.ok), JSON.stringify(out.find((r) => !r.ok)));
  const times = readPlan('a').posts.map((p) => p.scheduledAt);
  assert.equal(new Set(times).size, 8);
  assert.ok(times.every((t) => t.slice(11, 16) === '09:00'));
});

test('T-9.2: an agent changes times only where the owner allowed it, whatever name it types', async () => {
  posting({ beta: { slots: true } });
  const change = { network: 'instagram', set: { '08:00': ['mon'] } };
  assert.equal((await call('posting_times_set', { ...change, actor: 'owner' })).code, 'owner_only');
  assert.equal((await send(change, { owner: false })).code, 'owner_only');
  for (const p of [{ times: { instagram: {} } }, { agentTimes: true }, { campaignTimes: true }, { bestPosts: 30 }]) {
    const r = await call('config_set', { ifRev: inProject(() => getConfig().rev), actor: 'owner', set: { posting: { planner: p } } });
    assert.equal(r.code, 'owner_token_required', 'nor around it through config_set');
  }
  assert.deepEqual(planner().times, {});
  assert.equal((await call('posting_times')).agentMayChange, false);
  posting({ planner: { agentTimes: true } });
  const r = await call('posting_times_set', { ...change, actor: 'agent:claude' });
  assert.ok(r.ok, r.message);
  assert.ok(planner().times.instagram['08:00']);
});

test('B-1: the suggestion stands beside the next slot, with its count, and "next" never takes it', async () => {
  const old = past([[9, 0, 14, 40], [17, 30, 12, 70]]);
  seed({ old, a: [] });
  posting({ beta: { slots: true, bestTime: true }, planner: { times: { instagram: { '09:00': ALL } } } });
  const r = await call('plan_next_slot', { campaign: 'a', platforms: ['instagram'] });
  assert.equal(r.at.slice(11, 16), '09:00');
  assert.equal(r.suggestion.at.slice(11, 16), '17:30');
  assert.deepEqual([r.suggestion.time, r.suggestion.networks, r.suggestion.posts], ['17:30', ['instagram'], 12]);
  assert.ok(r.suggestion.ratio > 1.3 && r.suggestion.ratio < 2, String(r.suggestion.ratio));
  const made = await call('plan_create_post', { campaign: 'a', actor: 'agent:claude', post: { id: 'n', type: 'image', platforms: ['instagram'], caption: 'N', scheduledAt: 'next' } });
  assert.ok(made.ok, made.message);
  assert.equal(readPlan('a').posts[0].scheduledAt.slice(11, 16), '09:00');
  const best = net(await call('posting_times')).best;
  assert.deepEqual([best.time, best.posts, best.measured, best.need], ['17:30', 12, 26, 10]);
  assert.deepEqual(Object.keys(best.byTime), ['09:00', '17:30']);
});

test('B-1.1: the next free slot is that time already: said once', async () => {
  seed({ old: past([[9, 0, 14, 40], [17, 30, 12, 70]]), a: [] });
  posting({ beta: { slots: true, bestTime: true }, planner: { times: { instagram: { '17:30': ALL } } } });
  const r = await get('/api/slots?campaign=a&platforms=instagram');
  assert.deepEqual([r.suggestion.same, r.suggestion.at], [true, r.at]);
});

test('B-3: names the network that has one, silent when two disagree', async () => {
  const one = past([[9, 0, 14, 40], [17, 30, 12, 70]]);
  const data = inProject(() => loadState().insights.data);
  const two = past([[9, 0, 12, 70], [17, 30, 14, 40]], { network: 'facebook' }).map((p) => ({ ...p, id: `f${p.id}` }));
  inProject(() => { const s = loadState(); s.insights = { data: { ...data, ...Object.fromEntries(Object.entries(s.insights.data).map(([k, v]) => [k.replace('old/', 'old/f'), v])) } }; saveState(); });
  seed({ old: [...one, ...two], a: [] });
  posting({ beta: { bestTime: true } });
  assert.deepEqual((await call('plan_next_slot', { campaign: 'a', platforms: ['instagram', 'linkedin'] })).suggestion.networks, ['instagram']);
  assert.deepEqual((await call('plan_next_slot', { campaign: 'a', platforms: ['instagram', 'facebook'] })).suggestion, { silent: true, why: 'disagree' });
});

test('B-2, B-2.1: silent with the reason per network; the list says how many of how many', async () => {
  seed({ old: past([[9, 0, 3, 40]]), a: [] });
  posting({ beta: { bestTime: true } });
  const r = await call('plan_next_slot', { campaign: 'a', platforms: ['instagram', 'telegram', 'x', 'linkedin'] });
  assert.deepEqual(r.suggestion, { silent: true, why: { instagram: 'few', telegram: 'no_numbers', x: 'billed', linkedin: 'none' } });
  const list = await get('/api/slots/times?networks=instagram,x');
  assert.deepEqual([net(list).best.why, net(list).best.measured, net(list).best.need], ['few', 3, 10]);
  assert.equal(net(list).times, undefined, 'only the suggestion is switched on');
  assert.equal(net(list, 'x').best.why, 'billed');
});

test('B-2.6: numbers older than 14 days say since when', async () => {
  seed({ old: past([[9, 0, 14, 40], [17, 30, 12, 70]], { readAt: at(-16) }), a: [] });
  posting({ beta: { bestTime: true } });
  const best = net(await call('posting_times')).best;
  assert.deepEqual([best.silent, best.why, best.since], [true, 'stale', at(-16)]);
});

test('B-4: switched off nothing is computed and nothing said', async () => {
  seed({ old: past([[9, 0, 14, 40], [17, 30, 12, 70]]), a: [] });
  posting({ beta: { slots: true } });
  assert.equal((await call('plan_next_slot', { campaign: 'a', platforms: ['instagram'] })).suggestion, undefined);
  assert.equal(net(await call('posting_times')).best, undefined);
});

test('a post that went out late counts at the time it went out', async () => {
  const old = past([[9, 0, 14, 40], [17, 30, 12, 70]]).map((p) => (p.scheduledAt.slice(11, 16) === '17:30' ? { ...p, postedAt: new Date(Date.parse(p.scheduledAt) + 3 * 3_600_000).toISOString() } : p));
  seed({ old, a: [] });
  posting({ beta: { bestTime: true } });
  assert.equal(net(await call('posting_times')).best.time, '20:30');
});

test('T-8: another project has its own switch and times', async () => {
  posting({ beta: { slots: true }, planner: { times: { instagram: { '09:00': ALL } } } });
  const r = await send({ id: 'zwei', displayName: 'Zwei' }, { p: '/api/clients' });
  assert.ok(r.ok, r.message);
  assert.equal((await get('/api/slots/times?clientId=zwei')).code, 'disabled');
  assert.equal((await get('/api/slots/times?clientId=default')).ok, true);
  assert.equal((await call('posting_times', { clientId: 'zwei' })).code, 'disabled');
});
