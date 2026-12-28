#!/usr/bin/env node
// test/late-approval.test.mjs - P1 (owner decision 19.11.2026): approving a post whose slot
// has passed is a decision, never a silent late send. On 19.11.2026 d00-li-de went out
// 3 h 47 min late, 44 s after it was approved. Proves:
//   1. the pure helpers (lib/late-approval.mjs): the one-minute tolerance, the exemptions
//      (Radar reply, parked, posted), resolveLateChoice for every setting x caller, the
//      zone math, and nextFreeSlot from the campaign's cadence (taken slots, weekdays,
//      the 15-minute lead, a one-post campaign);
//   2. setApproval with posting.lateApproval 'ask' (the default): an owner or agent approve
//      of a late post is refused with late_choice + nextSlot and writes NOTHING;
//      late:'now' approves and keeps the slot; late:'next-slot' approves and moves it;
//      an on-time post is never asked; a bad late value is invalid_input;
//   3. the policy actor (auto-approve) is never asked: 'ask' resolves to next-slot;
//   4. the 'now' and 'next-slot' settings apply without an option, the explicit option
//      still wins, and only the owner may change the setting;
//   5. /api (HTTP 409 late_choice, then 200 with late) and MCP approve_post carry the same
//      contract, and the activity row says what happened.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';

let pass = 0;
let failures = 0;
function ok(cond, msg) {
  if (cond) { pass += 1; console.log(`  ok - ${msg}`); } else { failures += 1; console.error(`  FAIL - ${msg}`); }
}

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-late-approval-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });

const H = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

async function rpc(handleMcp, msg) {
  const req = Readable.from([Buffer.from(JSON.stringify(msg), 'utf8')]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  const chunks = [];
  const res = new Writable({ write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  res.writeHead = () => {};
  await handleMcp(req, res);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : null;
}
let nextId = 100;
async function mcpCall(handleMcp, name, args) {
  const reply = await rpc(handleMcp, { jsonrpc: '2.0', id: (nextId += 1), method: 'tools/call', params: { name, arguments: args } });
  const result = reply && reply.result;
  const payload = result && result.content && result.content[0] ? JSON.parse(result.content[0].text) : null;
  return { isError: Boolean(result && result.isError), payload };
}
function mockReq(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json', host: '127.0.0.1' };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}
function mockRes() {
  return { statusCode: 0, body: null, headers: {}, setHeader() {}, writeHead(s) { this.statusCode = s; }, end(b) { this.body = b; } };
}

try {
  const L = await import('../lib/late-approval.mjs');

  // ===== (1) pure helpers =====
  const now = Date.parse('2026-11-19T12:00:00Z');
  ok(L.lateMinutes({ scheduledAt: iso(now - 30_000) }, now) === 0, 'a slot 30 s ago is inside the one-minute tolerance (not late)');
  ok(L.lateMinutes({ scheduledAt: iso(now - (3 * H + 47 * 60_000)) }, now) === 227, 'the incident slot (3 h 47 min ago) reads 227 min late');
  ok(L.lateMinutes({ scheduledAt: iso(now + H) }, now) === 0, 'a future slot is not late');
  ok(L.lateMinutes({ scheduledAt: iso(now - H), radarReplyTo: { source: 'x' } }, now) === 0, 'a Radar reply keeps its own contract (never asked)');
  ok(L.lateMinutes({ scheduledAt: iso(now - H), executionMode: 'parked' }, now) === 0, 'a parked post has no due clock (never asked)');
  ok(L.lateMinutes({ scheduledAt: iso(now - H), status: 'posted' }, now) === 0, 'a posted post is done (never asked)');
  ok(L.lateMinutes({ scheduledAt: 'nope' }, now) === 0, 'an unparseable slot is never late');

  ok(L.resolveLateChoice({}) === 'ask', 'no option + no setting = ask (the default)');
  ok(L.resolveLateChoice({ setting: 'now' }) === 'now' && L.resolveLateChoice({ setting: 'next-slot' }) === 'next-slot', 'the setting applies when no option is given');
  ok(L.resolveLateChoice({ explicit: 'now', setting: 'next-slot' }) === 'now' && L.resolveLateChoice({ explicit: 'next-slot', setting: 'now' }) === 'next-slot', 'an explicit option always wins');
  ok(L.resolveLateChoice({ setting: 'ask', interactive: false }) === 'next-slot', 'a caller that cannot answer never sends late: ask resolves to next-slot');
  ok(L.resolveLateChoice({ setting: 'now', interactive: false }) === 'now', 'the owner\'s "now" setting still applies to a non-interactive caller');
  ok(L.resolveLateChoice({ setting: 'bogus' }) === 'ask', 'a bad stored setting falls back to ask');

  const zurich = L.zonedInstant({ y: 2026, m: 11, d: 20, hh: 9, mm: 0 }, 'Europe/Zurich');
  ok(iso(zurich) === '2026-11-20T08:00:00.000Z', `09:00 in Zurich in November is 08:00Z (got ${iso(zurich)})`);
  const summer = L.zonedInstant({ y: 2026, m: 7, d: 1, hh: 9, mm: 0 }, 'Europe/Zurich');
  ok(iso(summer) === '2026-07-01T07:00:00.000Z', `09:00 in Zurich in July is 07:00Z (got ${iso(summer)})`);
  const w = L.wallClock(Date.parse('2026-11-20T08:00:00Z'), 'Europe/Zurich');
  ok(w.hh === 9 && w.mm === 0 && w.wd === 5, 'wallClock reads 09:00 Friday back');

  // A campaign posting at 09:00 and 17:00 Zurich. It is 12:00Z (13:00 Zurich) on Thursday.
  const zone = 'Europe/Zurich';
  const at = (d, hh) => iso(L.zonedInstant({ y: 2026, m: 11, d, hh, mm: 0 }, zone));
  const late = { id: 'late', platforms: ['linkedin'], scheduledAt: at(19, 9) };
  const posts = [
    late,
    { id: 'a', platforms: ['linkedin'], scheduledAt: at(19, 17), approval: 'approved' },
    { id: 'b', platforms: ['x'], scheduledAt: at(20, 9) },
    { id: 'c', platforms: ['linkedin'], scheduledAt: at(20, 9) },
  ];
  // 17:00 today is taken on linkedin by 'a'; 09:00 tomorrow by 'c' -> 17:00 tomorrow.
  ok(L.nextFreeSlot({ post: late, posts, now, timeZone: zone }) === at(20, 17), 'next free slot skips cadence times taken on a shared platform');
  // On x, 17:00 today is free ('a' is linkedin only).
  const lateX = { ...late, id: 'lx', platforms: ['x'] };
  ok(L.nextFreeSlot({ post: lateX, posts: [...posts, lateX], now, timeZone: zone }) === at(19, 17), 'a slot taken only on another platform is free for this one');
  // A rejected or posted neighbour does not hold its slot.
  const freed = posts.map((p) => (p.id === 'a' ? { ...p, approval: 'rejected' } : p));
  ok(L.nextFreeSlot({ post: late, posts: freed, now, timeZone: zone }) === at(19, 17), 'a rejected post does not hold its slot');
  // The 15-minute lead: at 16:50 Zurich the 17:00 slot is too close.
  const near = Date.parse(at(19, 17)) - 10 * 60_000;
  ok(L.nextFreeSlot({ post: late, posts: freed, now: near, timeZone: zone }) === at(20, 17), 'a slot less than 15 minutes away is skipped');
  // One-post campaign: its own time, next day.
  ok(L.nextFreeSlot({ post: late, posts: [late], now, timeZone: zone }) === at(20, 9), 'a one-post campaign keeps its own time of day, next day');
  // Weekdays: a Mon-Fri campaign over two weeks never moves a post onto the weekend.
  const weekdays = [];
  for (const d of [9, 10, 11, 12, 13, 16, 17, 18, 19]) weekdays.push({ id: `w${d}`, platforms: ['linkedin'], scheduledAt: at(d, 9), status: d < 19 ? 'posted' : undefined });
  const fri = Date.parse(at(20, 12));
  const wlate = { id: 'wl', platforms: ['linkedin'], scheduledAt: at(20, 9) };
  ok(L.nextFreeSlot({ post: wlate, posts: [...weekdays, wlate], now: fri, timeZone: zone }) === at(23, 9), 'a Mon-Fri campaign moves a Friday post to Monday, not Saturday');

  // ===== (2..5) setApproval end to end =====
  const { initMultiClient } = await import('../lib/multi-client.mjs');
  const { createClient, setActiveClient } = await import('../lib/clients.mjs');
  const wr = await import('../lib/writes.mjs');
  const { loadManifest } = await import('../lib/plans.mjs');
  const { activeRoot } = await import('../lib/context.mjs');
  const { getConfig, setConfig } = await import('../lib/config.mjs');
  const { loadState } = await import('../lib/state.mjs');
  initMultiClient();
  createClient({ id: 'acme', displayName: 'Acme Co', actor: 'owner' });
  setActiveClient({ id: 'acme', actor: 'owner' });
  await wr.createCampaign({ id: 'c1', note: 'c1', timezone: 'UTC', actor: 'owner' });
  const base = Date.now();
  const slot = (hoursFromNow) => iso(Math.floor((base + hoursFromNow * H) / 60_000) * 60_000);
  await wr.createCampaign({ id: 'c2', note: 'cadence', timezone: 'UTC', actor: 'owner' });
  const mk = async (id, scheduledAt, extra = {}, actor = 'agent:claude', campaign = 'c1') => {
    const r = await wr.createPost({ campaign, post: { id, type: 'text', platforms: ['linkedin'], caption: 'a plain and tidy caption', scheduledAt, ...extra }, actor });
    if (!r.ok) throw new Error(`createPost ${id}: ${JSON.stringify(r)}`);
  };
  // Cadence: the campaign posts at the same minute every day (base - 4h, a day apart).
  const cadence = Math.floor((base - 4 * H) / 60_000) * 60_000;
  // c2 holds only the cadence posts, so its grid is one time of day.
  await mk('cad1', iso(cadence + 24 * H), {}, 'agent:claude', 'c2');
  await mk('cad2', iso(cadence + 48 * H), {}, 'agent:claude', 'c2');
  await mk('movepost', iso(cadence), {}, 'agent:claude', 'c2');
  await mk('late', iso(cadence));
  await mk('ontime', slot(2));
  await mk('nowpost', iso(cadence - 60_000));
  await mk('agentpost', iso(cadence - 180_000), {}, 'owner');
  await mk('setnow', iso(cadence - 240_000));
  await mk('setnext', iso(cadence - 300_000));
  await mk('apipost', iso(cadence - 360_000));
  await mk('mcppost', iso(cadence - 420_000));

  const raw = (id, campaign = id === 'movepost' || id.startsWith('cad') ? 'c2' : 'c1') => {
    const entry = loadManifest().plans.find((p) => p.id === campaign);
    return JSON.parse(fs.readFileSync(path.resolve(activeRoot(), entry.path), 'utf8')).posts.find((p) => p.id === id);
  };
  ok(getConfig().posting.lateApproval === 'ask', 'posting.lateApproval defaults to ask');

  const before = raw('late');
  const r1 = await wr.approvePost({ campaign: 'c1', postId: 'late', actor: 'owner' });
  ok(r1.ok !== true && r1.code === 'late_choice', `owner approve of a late post is refused with late_choice (got ${JSON.stringify(r1).slice(0, 300)})`);
  ok(r1.lateMinutes >= 239 && r1.scheduledAt === before.scheduledAt, 'the refusal says how late and the slot');
  ok(typeof r1.nextSlot === 'string' && Date.parse(r1.nextSlot) > Date.now() + 14 * 60_000, 'the refusal carries a future nextSlot');
  ok(Array.isArray(r1.choices) && r1.choices.join(',') === 'now,next-slot', 'the refusal names both choices');
  ok(!/—/.test(r1.message), 'the message has no em dash');
  const after = raw('late');
  ok((after.approval || 'draft') !== 'approved' && after.scheduledAt === before.scheduledAt, 'nothing was written: still unapproved, slot unchanged');

  const r2 = await wr.approvePost({ campaign: 'c1', postId: 'ontime', actor: 'owner' });
  ok(r2.ok === true && !('late' in r2), 'an on-time post is approved without a question');

  const bad = await wr.approvePost({ campaign: 'c1', postId: 'late', actor: 'owner', late: 'later' });
  ok(bad.code === 'invalid_input', 'an unknown late value is invalid_input');

  const r3 = await wr.approvePost({ campaign: 'c1', postId: 'nowpost', actor: 'owner', late: 'now' });
  ok(r3.ok === true && r3.late && r3.late.choice === 'now', 'late:"now" approves and says so');
  ok(raw('nowpost').approval === 'approved' && raw('nowpost').scheduledAt === iso(cadence - 60_000), 'late:"now" keeps the past slot, so the scheduler sends it on its next tick');
  const row3 = (loadState().activity || []).find((e) => e.postId === 'nowpost' && e.action === 'approve');
  ok(row3 && row3.lateMin >= 240 && /sent now/.test(row3.errorMessage || ''), 'the activity row records the late minutes and "sent now"');

  const r4 = await wr.approvePost({ campaign: 'c2', postId: 'movepost', actor: 'owner', late: 'next-slot' });
  ok(r4.ok === true && r4.late && r4.late.choice === 'next-slot', 'late:"next-slot" approves and says so');
  const moved = raw('movepost');
  ok(moved.approval === 'approved' && moved.scheduledAt === r4.late.scheduledAt && Date.parse(moved.scheduledAt) > Date.now(), 'late:"next-slot" moves the slot into the future');
  ok(new Date(moved.scheduledAt).getUTCHours() === new Date(cadence).getUTCHours() && new Date(moved.scheduledAt).getUTCMinutes() === new Date(cadence).getUTCMinutes(),
    'the move lands on the campaign\'s cadence time of day');
  ok(moved.scheduledAt !== raw('cad1').scheduledAt, 'the move does not land on a slot another linkedin post already holds');
  ok(moved.approvedContentHash, 'the approval is stamped (a slot move is not a content change)');
  const row4 = (loadState().activity || []).find((e) => e.postId === 'movepost' && e.action === 'approve');
  ok(row4 && /moved to the next free slot/.test(row4.errorMessage || ''), 'the activity row says where the post moved');

  // An agent (approving a post the owner created) gets the same refusal.
  const r5 = await wr.approvePost({ campaign: 'c1', postId: 'agentpost', actor: 'agent:claude' });
  ok(r5.code === 'late_choice', 'an agent approve without late is refused too (never a late send by accident)');

  // (3) the auto-approve policy actor is never asked.
  await mk('pol', iso(cadence - 480_000));
  const r6 = await wr.approvePost({ campaign: 'c1', postId: 'pol', actor: 'policy:auto-approve' });
  ok(r6.ok === true && r6.late?.choice === 'next-slot' && Date.parse(raw('pol').scheduledAt) > Date.now(), 'the policy actor is not asked: ask resolves to next-slot');

  // (4) settings.
  const denied = setConfig({ ifRev: getConfig().rev, actor: 'agent:claude', set: { posting: { lateApproval: 'now' } } });
  ok(denied.ok !== true && /owner/.test(denied.message || ''), 'only the owner may change lateApproval');
  const invalid = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { lateApproval: 'always' } } });
  ok(invalid.ok !== true, 'an unknown lateApproval value is refused');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { lateApproval: 'now' } } }).ok === true, 'the owner sets lateApproval now');
  const r7 = await wr.approvePost({ campaign: 'c1', postId: 'setnow', actor: 'owner' });
  ok(r7.ok === true && r7.late?.choice === 'now' && raw('setnow').scheduledAt === iso(cadence - 240_000), 'with the "now" setting a late approve sends now without asking');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { lateApproval: 'next-slot' } } }).ok === true, 'the owner sets lateApproval next-slot');
  const r8 = await wr.approvePost({ campaign: 'c1', postId: 'setnext', actor: 'owner' });
  ok(r8.ok === true && r8.late?.choice === 'next-slot' && Date.parse(raw('setnext').scheduledAt) > Date.now(), 'with the "next-slot" setting a late approve moves without asking');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { lateApproval: 'ask' } } }).ok === true, 'back to ask');

  // (5) /api + MCP.
  const { handleApi } = await import('../lib/api.mjs');
  const { handleMcp } = await import('../lib/mcp.mjs');
  const a1 = mockRes();
  await handleApi(mockReq({ actor: 'owner' }), a1, new URL('http://127.0.0.1/api/plans/c1/posts/apipost/approve'));
  const b1 = JSON.parse(a1.body);
  ok(a1.statusCode === 409 && b1.code === 'late_choice' && b1.nextSlot, `/api: HTTP 409 late_choice with nextSlot (got ${a1.statusCode} ${String(a1.body).slice(0, 200)})`);
  const a2 = mockRes();
  await handleApi(mockReq({ actor: 'owner', late: 'next-slot' }), a2, new URL('http://127.0.0.1/api/plans/c1/posts/apipost/approve'));
  const b2 = JSON.parse(a2.body);
  ok(a2.statusCode === 200 && b2.ok === true && b2.late?.choice === 'next-slot', '/api: late:"next-slot" in the body approves and moves');
  await rpc(handleMcp, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  const m1 = await mcpCall(handleMcp, 'approve_post', { campaign: 'c1', postId: 'mcppost', actor: 'owner' });
  ok(m1.isError && m1.payload?.code === 'late_choice' && m1.payload.nextSlot, `MCP approve_post without late: late_choice with nextSlot (got ${JSON.stringify(m1).slice(0, 300)})`);
  const m2 = await mcpCall(handleMcp, 'approve_post', { campaign: 'c1', postId: 'mcppost', actor: 'owner', late: 'now' });
  ok(!m2.isError && m2.payload?.ok === true && m2.payload.late?.choice === 'now', 'MCP approve_post with late:"now" approves');

  // (6) a platform already holds the post as scheduled: approving never moves it.
  const { mutatePlan } = await import('../lib/planWrite.mjs');
  const c1Abs = path.resolve(activeRoot(), loadManifest().plans.find((p) => p.id === 'c1').path);
  const hold = (id, ids) => mutatePlan(c1Abs, (plan) => { const p = plan.posts.find((x) => x.id === id); Object.assign(p, { status: 'scheduled' }, ids); return p; });
  for (const [i, id] of ['heldapi', 'heldset', 'heldnow'].entries()) await mk(id, iso(cadence - (540 + i * 60) * 1000));
  await hold('heldapi', { ytVideoId: 'v1' });
  await hold('heldset', { fbPostId: 'f1' });
  await hold('heldnow', { ytVideoId: 'v1' });
  const viaApi = async (id, late) => { const r = mockRes(); await handleApi(mockReq({ actor: 'owner', ...(late ? { late } : {}) }), r, new URL(`http://127.0.0.1/api/plans/c1/posts/${id}/approve`)); return JSON.parse(r.body); };
  const viaMcp = async (id, late) => (await mcpCall(handleMcp, 'approve_post', { campaign: 'c1', postId: id, actor: 'owner', ...(late ? { late } : {}) })).payload;
  for (const late of [undefined, 'next-slot']) {
    const out = {};
    for (const [face, id, call] of [['/api', 'heldapi', viaApi], ['MCP', 'heldapi', viaMcp]]) {
      const was = JSON.stringify(raw(id));
      const r = await call(id, late);
      ok(r.code === 'late_choice' && r.nextSlot === null && r.choices?.join() === 'now', `${face} late:${late}: a held post is refused with only "now" on offer (${JSON.stringify(r).slice(0, 120)})`);
      ok(/youtube/.test(r.message) && /verify_post/.test(r.message) && /reschedule/.test(r.message), `${face} late:${late}: the message names the platform, verify_post and reschedule`);
      ok(JSON.stringify(raw(id)) === was, `${face} late:${late}: nothing was written`);
      out[face] = JSON.stringify(Object.entries({ ...r, lateMinutes: 0, message: r.message.replace(/due \d+ min/, '') }).sort());
    }
    ok(out['/api'] === out.MCP, `late:${late}: both faces answer the same`);
  }
  ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { lateApproval: 'next-slot' } } }).ok === true, 'the owner sets lateApproval next-slot');
  const heldAt = raw('heldset').scheduledAt;
  const s1 = await wr.approvePost({ campaign: 'c1', postId: 'heldset', actor: 'owner' });
  const s2 = await wr.approvePost({ campaign: 'c1', postId: 'heldset', actor: 'policy:auto-approve' });
  ok(s1.code === 'late_choice' && s2.code === 'late_choice' && raw('heldset').scheduledAt === heldAt && raw('heldset').approval !== 'approved', 'the next-slot setting and the policy actor do not move it either');
  const n = await wr.approvePost({ campaign: 'c1', postId: 'heldnow', actor: 'owner', late: 'now' });
  ok(n.ok === true && raw('heldnow').scheduledAt === n.late.scheduledAt && raw('heldnow').ytVideoId === 'v1' && raw('heldnow').status === 'scheduled', 'late:"now" approves it and leaves the slot and the platform object alone');
  ok((loadState().activity || []).some((e) => e.postId === 'heldnow' && /not moved, natively scheduled on youtube/.test(e.errorMessage || '')), 'the activity row does not claim it was sent');

  console.log(`\n[late-approval] ${pass} passed, ${failures} failed`);
  if (failures) process.exit(1);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
