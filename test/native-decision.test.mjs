#!/usr/bin/env node
// test/native-decision.test.mjs - a post a network already holds follows the decision. YouTube,
// Mastodon, WordPress and Ghost get an approved post ahead of its time and publish it on their
// own. What is not approved must not go out there, and what goes out must be the approved
// version, once. The real engine CLIs run here, against fake networks (fixtures/fake-networks).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0;
const failures = [];
const ok = (cond, msg) => { if (cond) { console.log(`  ok - ${msg}`); pass += 1; } else { console.log(`  NOT OK - ${msg}`); failures.push(msg); } };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-nativedecision-'));
const NET = path.join(WS, 'net.json');
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;
process.env.FAKE_NET_FILE = NET;
process.env.NODE_OPTIONS = `--import=${path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-networks.mjs')}`;
const CREDS = {
  YT_CLIENT_ID: 'cid', YT_CLIENT_SECRET: 'csec', YT_REFRESH_TOKEN: 'rtok',
  MASTODON_INSTANCE_URL: 'https://masto.test', MASTODON_ACCESS_TOKEN: 'mt',
  WORDPRESS_SITE_URL: 'https://blog.test', WORDPRESS_USERNAME: 'u', WORDPRESS_APP_PASSWORD: 'p',
  META_PAGE_ID: 'page', META_PAGE_TOKEN: 'pt', META_IG_USER_ID: 'ig', META_IG_TOKEN: 'it',
  GHOST_SITE_URL: 'https://ghost.test', GHOST_ADMIN_API_KEY: `${'a'.repeat(24)}:${'b'.repeat(64)}`,
};
fs.writeFileSync(path.join(WS, '.env'), `${Object.entries(CREDS).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
for (const f of ['clip.mp4', 'other.mp4']) fs.writeFileSync(path.join(WS, 'data', 'media', f), Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
fs.writeFileSync(NET, JSON.stringify({ objects: {}, calls: [] }));

const { getConfig, setConfig } = await import('../lib/config.mjs');
const cfg = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { youtube: { dailyUploadCap: 100 }, platforms: { facebook: true } } } });
assert.ok(cfg.ok, JSON.stringify(cfg));
const w = await import('../lib/writes.mjs');
const { runDueExclusive } = await import('../lib/scheduler.mjs');
const { postRev } = await import('../lib/plans.mjs');

const planAbs = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
const readPlan = () => JSON.parse(fs.readFileSync(planAbs, 'utf8'));
const postOf = (id) => readPlan().posts.find((p) => p.id === id);
const edit = (id, fn) => { const d = readPlan(); fn(d.posts.find((p) => p.id === id)); fs.writeFileSync(planAbs, JSON.stringify(d, null, 2)); };
const net = () => JSON.parse(fs.readFileSync(NET, 'utf8'));
const setNet = (fn) => { const d = net(); fn(d); fs.writeFileSync(NET, JSON.stringify(d)); };
const run = () => runDueExclusive('owner');
const ID = { youtube: 'ytVideoId', mastodon: 'mastodonScheduledId', wordpress: 'wordpressPostId', ghost: 'ghostPostId' };
const LANES = Object.keys(ID);
// Everything a network would show the public for this post, now or at its time.
const going = (tag) => Object.values(net().objects).filter((o) => String(o.text).includes(tag) && ['scheduled', 'live'].includes(o.state));

const shape = {
  youtube: (tag) => ({ type: 'video', path: 'data/media/clip.mp4', title: `${tag} old`, description: 'D' }),
  mastodon: (tag) => ({ type: 'text', caption: `${tag} old` }),
  wordpress: (tag) => ({ type: 'text', title: `${tag} old`, body: 'body', caption: 'x' }),
  ghost: (tag) => ({ type: 'text', title: `${tag} old`, body: 'body', caption: 'x' }),
};
const newWords = (lane, tag) => (lane === 'mastodon' ? { caption: `${tag} new` } : { title: `${tag} new` });
const DAY = 86_400_000;
let n = 0;
async function heldPost(lane, extra = {}) {
  n += 1;
  const id = `p${n}-${lane}`;
  const tag = `T${n}T`;
  const c = await w.createPost({ campaign: 'c', post: { id, platforms: [lane], scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString(), ...shape[lane](tag), ...extra }, actor: 'agent:claude' });
  assert.ok(c.ok, JSON.stringify(c));
  const a = await w.approvePost({ campaign: 'c', postId: id, actor: 'owner' });
  assert.ok(a.ok, JSON.stringify(a));
  const ran = await run();
  const p = postOf(id);
  assert.ok(p.status === 'scheduled' && p[ID[lane]] && going(tag).length === 1, `fixture: ${lane} holds ${id}: ${JSON.stringify({ ran, going: going(tag), id: p[ID[lane]] || null, last: (await import('../lib/state.mjs')).loadState().activity.slice(0, 4) })}`);
  return { id, tag, lane, held: p[ID[lane]] };
}
const change = async (id, fields) => { const r = await w.updatePost({ campaign: 'c', postId: id, ifRev: postRev(postOf(id)), fields, actor: 'agent:claude' }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const approve = async (id, extra = {}) => { const r = await w.approvePost({ campaign: 'c', postId: id, actor: 'owner', ...extra }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const decline = async (id) => { const r = await w.rejectPost({ campaign: 'c', postId: id, actor: 'owner' }); assert.ok(r.ok, JSON.stringify(r)); return r; };

try {
  assert.ok((await w.createCampaign({ id: 'c', note: 'c', timezone: 'UTC', actor: 'owner' })).ok);

  for (const lane of LANES) {
    // 1. declined after approval
    const a = await heldPost(lane);
    await decline(a.id);
    await run();
    ok(going(a.tag).length === 0, `${lane}: a declined post does not go out (${JSON.stringify(going(a.tag))})`);

    // 3. edited, not approved again
    const b = await heldPost(lane);
    await change(b.id, newWords(lane, b.tag));
    await run();
    ok(going(b.tag).length === 0, `${lane}: an edited post that is not approved again does not go out`);

    // 2. edited and approved again
    await approve(b.id);
    await run();
    const out = going(b.tag);
    ok(out.length === 1 && out[0].text.includes('new'), `${lane}: approved again, exactly the new version goes out (${JSON.stringify(out)})`);
  }

  const calls = (net_, method) => net().calls.filter((c) => c.net === net_ && c.method === method).length;
  const activity = async (id) => { const { loadState } = await import('../lib/state.mjs'); return (loadState().activity || []).filter((e) => e.postId === id); };
  const view = async (id) => { const { loadPlanStore } = await import('../lib/plans.mjs'); return loadPlanStore().campaigns.find((c) => c.id === 'c').posts.find((p) => p.id === id); };
  const wake = (id) => edit(id, (p) => { for (const r of Object.values(p.nativeHeld || {})) delete r.nextAt; });

  // --- the unchanged version approved again: nothing moves ---
  for (const lane of LANES) {
    const p = await heldPost(lane);
    const writes = () => net().calls.filter((c) => c.net === lane && c.method !== 'GET').length;
    const before = writes();
    const r = await approve(p.id);
    await run();
    ok(writes() === before && postOf(p.id)[ID[lane]] === p.held && !r.native, `${lane}: approving the unchanged version again touches nothing there`);
    // An edit and its undo: it goes out once, as approved.
    await change(p.id, newWords(lane, p.tag));
    await change(p.id, lane === 'mastodon' ? { caption: `${p.tag} old` } : { title: `${p.tag} old` });
    await run();
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('old'), `${lane}: an edit taken back leaves exactly the approved version (${JSON.stringify(out)})`);
  }

  // --- Facebook: only the terminal command hands a post to its own scheduler, the decision
  // reaches it all the same, and the approved version then goes out from here ---
  {
    const { execFileSync } = await import('node:child_process');
    const fb = async () => {
      n += 1;
      const p = { id: `p${n}-facebook`, tag: `T${n}T` };
      assert.ok((await w.createPost({ campaign: 'c', post: { id: p.id, type: 'text', platforms: ['facebook'], caption: `${p.tag} old`, scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString() }, actor: 'agent:claude' })).ok);
      await approve(p.id);
      execFileSync(process.execPath, ['scripts/meta-social.mjs', 'schedule', '--plan', planAbs, '--only', p.id, '--json'], { stdio: 'pipe' });
      assert.ok(postOf(p.id).fbPostId && postOf(p.id).status === 'scheduled' && going(p.tag).length === 1, `fixture: facebook holds ${JSON.stringify(postOf(p.id)).slice(0, 500)}`);
      return p;
    };
    const a = await fb();
    const r = await decline(a.id);
    ok(going(a.tag).length === 0 && r.native?.[0]?.outcome === 'withdrawn', `facebook: a declined post does not go out (${JSON.stringify(r.native)})`);
    const b = await fb();
    await change(b.id, { caption: `${b.tag} new` });
    ok(going(b.tag).length === 0 && !postOf(b.id).fbPostId, 'facebook: an edited post that is not approved again does not go out');
    await approve(b.id);
    edit(b.id, (p) => { p.scheduledAt = new Date(Date.now() - 1000).toISOString(); });
    await run();
    ok(going(b.tag).length === 1 && going(b.tag)[0].text.includes('new'), `facebook: approved again, exactly the new version goes out (${JSON.stringify(going(b.tag))})`);
    const c = await fb();
    setNet((d) => { Object.values(d.objects).find((o) => o.text?.includes(c.tag)).state = 'live'; });
    ok((await decline(c.id)).native?.[0]?.outcome === 'published' && going(c.tag).length === 1, 'facebook: a post that is already out is reported as published');
  }

  // --- the network does not answer ---
  for (const lane of LANES) {
    const p = await heldPost(lane);
    setNet((d) => { d.down = [lane]; });
    const r = await decline(p.id);
    ok(postOf(p.id).approval === 'rejected' && r.rev === postRev(postOf(p.id)), `${lane} down: the No stands in pendpost`);
    ok(r.native?.[0]?.outcome === 'open' && /still holds this post/.test(r.native[0].message), `${lane} down: the answer says the network still holds it`);
    const v = await view(p.id);
    ok(v.nativeOpen?.[0]?.work === 'withdraw' && v.nativeOpen[0].error === 'no_answer', `${lane} down: the read model says so too (${JSON.stringify(v.nativeOpen)})`);
    await run();
    ok((await activity(p.id)).filter((e) => e.action === 'unschedule').length === 1, `${lane} down: one activity row, not one per try`);
    setNet((d) => { d.down = []; });
    wake(p.id);
    await run();
    ok(going(p.tag).length === 0 && !(await view(p.id)).nativeOpen?.some((o) => o.work), `${lane} back: the open cancel is settled by the next tick`);
  }

  // --- it is out already ---
  for (const lane of LANES) {
    const p = await heldPost(lane);
    setNet((d) => { d.objects[p.held].at = new Date(Date.now() - 60_000).toISOString(); });
    edit(p.id, (x) => { x.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
    const r = await decline(p.id);
    ok(r.native?.[0]?.outcome === 'published' && /already published/.test(r.native[0].message), `${lane}: a No that comes too late says that the post is out (${JSON.stringify(r.native)})`);
    ok(going(p.tag).length === 1 && postOf(p.id).status === 'posted', `${lane}: and the live post is left alone`);
    const v = await view(p.id);
    ok(v.nativeOpen?.[0]?.state === 'published', `${lane}: the read model keeps saying so`);
    // edited afterwards or approved again: never a second copy
    await w.approvePost({ campaign: 'c', postId: p.id, actor: 'owner', late: 'now' });
    await run();
    ok(going(p.tag).length === 1, `${lane}: a later Yes sends no second copy`);
  }
  for (const lane of LANES) {
    const p = await heldPost(lane);
    setNet((d) => { d.down = [lane]; });
    await change(p.id, newWords(lane, p.tag));
    await approve(p.id);
    setNet((d) => { d.down = []; d.objects[p.held].at = new Date(Date.now() - 60_000).toISOString(); });
    edit(p.id, (x) => { x.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
    wake(p.id);
    await run(); await run();
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('old') && (await view(p.id)).nativeOpen?.[0]?.state === 'published', `${lane}: the old version went out while it was unreachable: said, and not sent twice (${JSON.stringify(out)})`);
  }

  // --- the cancel worked, the new hand-over fails ---
  for (const lane of LANES) {
    const p = await heldPost(lane);
    await change(p.id, newWords(lane, p.tag));
    setNet((d) => { d.fail = lane === 'youtube' ? { 'youtube PUT': 500 } : { [`${lane} POST`]: 500 }; });
    await approve(p.id);
    await run();
    ok(going(p.tag).length === 0, `${lane}: hand-over refused: nothing goes out, the old version neither`);
    setNet((d) => { d.fail = {}; });
    edit(p.id, (x) => { delete x.publishRetry; });
    wake(p.id);
    await run();
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('new'), `${lane}: and the next try sends the approved version once (${JSON.stringify(out)})`);
  }

  // --- a crash between the cancel and the plan ---
  for (const lane of LANES) {
    const p = await heldPost(lane);
    const was = postOf(p.id);
    await decline(p.id);
    // The plan as it was right after the decision, the network already done.
    edit(p.id, (x) => { x[ID[lane]] = was[ID[lane]]; x.status = 'scheduled'; delete x.nativeHeld; });
    await run();
    ok(going(p.tag).length === 0 && (lane === 'youtube' || !postOf(p.id)[ID[lane]]), `${lane}: a crash after the cancel settles on the next tick`);
    await approve(p.id);
    await run();
    ok(going(p.tag).length === 1, `${lane}: and a later Yes sends it once`);
  }

  // --- held by two networks, one cancelled and one not ---
  {
    n += 1;
    const id = `two${n}`; const tag = `T${n}T`;
    assert.ok((await w.createPost({ campaign: 'c', post: { id, platforms: ['wordpress', 'ghost'], scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString(), type: 'text', title: `${tag} old`, body: 'b', caption: 'x' }, actor: 'agent:claude' })).ok);
    await approve(id);
    await run();
    ok(going(tag).length === 2, 'two networks: both hold the approved post');
    setNet((d) => { d.down = ['ghost']; });
    const r = await decline(id);
    ok(going(tag).length === 1 && going(tag)[0].net === 'ghost', 'two networks: the reachable one gave it back');
    ok(r.native.find((x) => x.platform === 'wordpress').outcome === 'withdrawn' && r.native.find((x) => x.platform === 'ghost').outcome === 'open', `two networks: each is reported by name (${JSON.stringify(r.native)})`);
    ok(postOf(id).status === 'scheduled' && postOf(id).ghostPostId && !postOf(id).wordpressPostId, 'two networks: the plan keeps only the open one');
    setNet((d) => { d.down = []; });
    wake(id);
    await run();
    ok(going(tag).length === 0 && postOf(id).status === 'planned', 'two networks: settled');
    await change(id, { title: `${tag} new` });
    await approve(id);
    await run(); await run();
    ok(going(tag).length === 2 && going(tag).every((o) => o.text.includes('new')), `two networks: approved again, each gets the new version once (${JSON.stringify(going(tag))})`);
  }

  // --- YouTube: in place, or a new upload ---
  {
    const uploads = () => calls('youtube', 'POST');
    const p = await heldPost('youtube');
    const up = uploads();
    await change(p.id, { title: `${p.tag} new`, description: 'New D' });
    ok(net().objects[p.held]?.state === 'parked' && postOf(p.id).status === 'scheduled', 'youtube: an edit takes the publish time off and keeps the video');
    ok((await view(p.id)).derivedState !== 'scheduled-native', 'youtube: a parked video does not read as scheduled there');
    const later = new Date(Date.now() + 40 * DAY).toISOString();
    ok((await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: later, actor: 'owner' })).ok, 'youtube: a parked post moves without a confirm');
    await approve(p.id);
    const o = net().objects[p.held];
    ok(uploads() === up && calls('youtube', 'DELETE') === 0 && o.state === 'scheduled' && o.text.includes('new') && o.description === 'New D' && Date.parse(o.at) === Date.parse(later), `youtube: approved again: same video, new text, new time, no upload (${JSON.stringify(o)})`);
    await run();
    ok(uploads() === up && going(p.tag).length === 1, 'youtube: and the next tick does nothing more');
    ok((await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: new Date(Date.now() + 41 * DAY).toISOString(), actor: 'owner' })).nativeMoved === 'youtube', 'youtube: it moves in place afterwards too');
    await change(p.id, { path: 'data/media/other.mp4' });
    await approve(p.id);
    await run();
    ok(uploads() === up + 1 && going(p.tag).length === 1 && !net().objects[p.held], 'youtube: another video is a new upload, and the old one is gone');
    // The only copy is on YouTube.
    const q = await heldPost('youtube');
    await change(q.id, { path: 'data/media/gone.mp4' });
    await w.approvePost({ campaign: 'c', postId: q.id, actor: 'owner', force: true });
    await run();
    ok(net().objects[q.held]?.state === 'parked', 'youtube: a changed video that is not on the computer never costs the one that is on YouTube');
    // Cover.
    const c = await heldPost('youtube');
    const { setCover } = await import('../lib/covers.mjs');
    ok((await setCover({ campaign: 'c', postId: c.id, coverUrl: 'https://img.test/a.jpg' })).ok && net().objects[c.held].state === 'parked', 'youtube: a new cover takes the time off as well');
  }

  // --- Mastodon: the instance answers a used key with the first entry for an hour ---
  {
    const p = await heldPost('mastodon');
    // The entry exists but its id never reached the plan (a crash after the create).
    edit(p.id, (x) => { delete x.mastodonScheduledId; x.status = 'planned'; x.attempts = []; });
    await change(p.id, { caption: `${p.tag} new` });
    await approve(p.id);
    await run();
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('new'), `mastodon: an entry the plan lost is replaced, not doubled (${JSON.stringify(out)})`);
  }

  // --- auto-approvals taken back ---
  {
    const p = await heldPost('wordpress');
    edit(p.id, (x) => { x.approvalBy = 'policy:auto-approve'; });
    const r = await w.revokeAutoApprovals({ actor: 'owner' });
    ok(r.reverted === 1 && going(p.tag).length === 0, 'an auto-approval taken back takes the post off the network');
  }

  // --- what an independent break attempt proved (docs/planning/lanes/r2-approval.md) ---
  const passed = (id, tag, min = 3) => {
    const at = new Date(Date.now() - min * 60_000).toISOString();
    setNet((d) => { for (const o of Object.values(d.objects)) if (String(o.text).includes(tag) && o.state === 'scheduled') o.at = at; });
    edit(id, (x) => { x.scheduledAt = at; });
  };
  {
    // YouTube took the new time, its answer got lost, then the owner says no.
    const p = await heldPost('youtube');
    await change(p.id, { title: `${p.tag} new` });
    setNet((d) => { d.dropAfterTime = true; });
    const yes = await approve(p.id);
    ok(yes.native?.[0]?.outcome === 'open' && !/take it back/.test(yes.native[0].message), `youtube: a lost answer to the new time is said as such (${yes.native?.[0]?.message})`);
    setNet((d) => { d.down = []; });
    assert.ok(going(p.tag).length === 1, 'fixture: YouTube has the time');
    await decline(p.id);
    ok(going(p.tag).length === 0, 'youtube: a No after that takes the time off again');
    await approve(p.id);
    ok(going(p.tag).length === 1 && going(p.tag)[0].text.includes('new'), 'youtube: and a Yes gives it back, once');
  }
  {
    // YouTube is taken off a post that WordPress carries too.
    n += 1;
    const id = `off${n}`; const tag = `T${n}T`;
    assert.ok((await w.createPost({ campaign: 'c', post: { id, platforms: ['youtube', 'wordpress'], type: 'video', path: 'data/media/clip.mp4', description: 'D', title: `${tag} old`, body: 'b', caption: 'x', scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString() }, actor: 'agent:claude' })).ok);
    await approve(id);
    await run();
    await change(id, { platforms: ['wordpress'] });
    ok(!going(tag).some((o) => o.net === 'youtube') && !postOf(id).ytVideoId, 'youtube: taken off the post, it does not go out there');
    await approve(id);
    await run();
    ok(going(tag).length === 1 && going(tag)[0].net === 'wordpress', `youtube: and the other network gets its post (${JSON.stringify(going(tag))})`);
  }
  {
    const p = await heldPost('youtube');
    const { setCover } = await import('../lib/covers.mjs');
    await setCover({ campaign: 'c', postId: p.id, coverUrl: 'https://img.test/a.jpg' });
    await approve(p.id);
    await run();
    ok(going(p.tag).length === 1, 'youtube: a cover link approved again goes out');
  }
  {
    // A stopped project sends nothing, not even the time of an approved video.
    const sch = await import('../lib/scheduler.mjs');
    const p = await heldPost('youtube');
    await change(p.id, { title: `${p.tag} new` });
    const q = await heldPost('wordpress');
    sch.stopScheduler();
    await approve(p.id);
    ok(going(p.tag).length === 0, 'stopped project: a Yes schedules nothing on YouTube');
    setNet((d) => { d.down = ['wordpress']; });
    await decline(q.id);
    setNet((d) => { d.down = []; });
    wake(q.id);
    await sch.sweepHeldEverywhere();
    ok(going(q.tag).length === 0 && going(p.tag).length === 0, 'stopped project: a No still reaches the network later');
    ok(sch.isRunning() === false, 'and no publish run was started for it');
    // Without its clock: a tick of its own would run engines beside run(), and two of them writing the
    // one file of the fake networks lose an object.
    const { setTimeout: once, setInterval: every } = globalThis;
    globalThis.setTimeout = globalThis.setInterval = () => ({ unref() {} });
    try { sch.startScheduler(); } finally { globalThis.setTimeout = once; globalThis.setInterval = every; }
    await run();
    ok(going(p.tag).length === 1, 'started again: the approved video gets its time');
  }
  {
    // Connected to another account since: it cannot see the post, which is no proof that it is gone.
    const p = await heldPost('youtube');
    edit(p.id, (x) => { x.attestation.youtube.payload.account = 'UC-old'; });
    fs.appendFileSync(path.join(WS, '.env'), 'YT_CHANNEL_ID=UC-new\n');
    const r = await decline(p.id);
    ok(r.native?.[0]?.code === 'other_account' && postOf(p.id).ytVideoId === p.held, `another account: nothing is claimed and the id is kept (${r.native?.[0]?.message})`);
    fs.writeFileSync(path.join(WS, '.env'), fs.readFileSync(path.join(WS, '.env'), 'utf8').replace('YT_CHANNEL_ID=UC-new\n', ''));
    wake(p.id);
    const q = await heldPost('wordpress');
    setNet((d) => { delete d.objects[q.held]; });
    ok(/connected account/.test((await decline(q.id)).native?.[0]?.message || ''), 'a post the network does not show is said as such, with its id in the activity');
  }
  for (const lane of LANES) {
    const p = await heldPost(lane);
    const r = await w.markPosted({ campaign: 'c', postId: p.id, actor: 'owner' });
    ok(r.ok !== true && /unschedule/.test(r.message) && postOf(p.id).status === 'scheduled', `${lane}: marked posted by hand while it is on the schedule there: refused, it would go out twice`);
  }
  {
    n += 1;
    const id = `hand${n}`; const tag = `T${n}T`;
    assert.ok((await w.createPost({ campaign: 'c', post: { id, platforms: ['wordpress', 'reddit'], type: 'text', title: `${tag} old`, body: 'b', caption: 'x', scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString() }, actor: 'agent:claude' })).ok);
    await approve(id, { force: true });
    await run();
    assert.ok(going(tag).length === 1, 'fixture: WordPress holds it');
    ok((await w.markPosted({ campaign: 'c', postId: id, platform: 'reddit', actor: 'owner' })).ok, 'one network marked by hand');
    await decline(id);
    ok(going(tag).length === 0, 'and a No still reaches the other one');
  }
  // Mastodon: a cancel failed, the instance published, and its text does not match ours.
  for (const extra of [{ mastodonCaption: 'x new' }, null]) {
    const p = await heldPost('mastodon');
    setNet((d) => { d.fail = { 'mastodon DELETE': 500 }; });
    if (extra) await change(p.id, extra); else await decline(p.id);
    passed(p.id, p.tag);
    setNet((d) => { d.fail = {}; if (!extra) d.objects[p.held].text += ' (shown differently)'; });
    wake(p.id);
    await run();
    await approve(p.id, { late: 'now' });
    await run();
    ok(Object.values(net().objects).filter((o) => o.net === 'mastodon' && ['live', 'scheduled'].includes(o.state) && (o.text.includes(p.tag) || o.text.includes('x new'))).length === 1, `mastodon: never a second copy after a failed cancel (${extra ? 'recorded as published' : postOf(p.id).publishHold?.code})`);
    if (!extra) ok(postOf(p.id).publishHold?.code === 'publish_unconfirmed', 'mastodon: when nobody can tell, the owner is asked');
  }
  // It went out on time while the computer slept, then it is moved, parked or deleted.
  for (const lane of LANES) {
    const verbs = {
      reschedule: (id) => w.reschedulePost({ campaign: 'c', postId: id, scheduledAt: new Date(Date.now() + DAY).toISOString(), confirm: true, actor: 'owner' }),
      unschedule: (id) => w.unschedulePost({ campaign: 'c', postId: id, confirm: true, actor: 'owner' }),
    };
    for (const [verb, fn] of Object.entries(verbs)) {
      const p = await heldPost(lane);
      passed(p.id, p.tag);
      const r = await fn(p.id);
      await run();
      ok(r.ok !== true && going(p.tag).length === 1 && going(p.tag)[0].state === 'live', `${lane}: ${verb} of a post that is live leaves it alone and sends no second one (${r.message?.slice(0, 80)})`);
    }
    const p = await heldPost(lane);
    passed(p.id, p.tag);
    assert.ok((await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' })).ok);
    await w.restorePost({ campaign: 'c', postId: p.id, actor: 'owner' });
    await run();
    ok(going(p.tag).length === 1 && going(p.tag)[0].state === 'live', `${lane}: deleted and brought back, still one copy`);
  }
} finally {
  if (process.env.KEEP_WS) console.log(WS); else fs.rmSync(WS, { recursive: true, force: true });
}
console.log(`\nnative-decision: ${pass} ok, ${failures.length} not ok`);
if (failures.length) { console.error(failures.map((f) => ` - ${f}`).join('\n')); process.exit(1); }
