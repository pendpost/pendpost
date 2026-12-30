#!/usr/bin/env node
// test/lost-answer-decision.test.mjs - a network that publishes on its own took a post, its answer
// was lost, and then the owner says no, edits, moves, deletes or marks it posted. pendpost has no id
// yet: it has to look first (lib/lost-held.mjs), or the network publishes anyway. Real engine CLIs
// against fake networks (fixtures/fake-networks.mjs). The sending itself: lost-answer.test.mjs.
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { DAY, LANES, asked, edit, finish, going, idOf, later, lose, net, newPost, ok, planAbs, postOf, retries, run, say, setNet, w } from './fixtures/lost-answer-setup.mjs';

const { postRev, loadPlanStore } = await import('../lib/plans.mjs');
const { ENGINES, cloudWithdrawReason } = await import('../lib/scheduler.mjs');
const { sweepNativeHeld } = await import('../lib/native-settle.mjs');
const only = process.argv[2] || null;
const change = async (id, fields) => { const r = await w.updatePost({ campaign: 'c', postId: id, ifRev: postRev(postOf(id)), fields, actor: 'agent:claude' }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const approve = async (id) => { const r = await w.approvePost({ campaign: 'c', postId: id, actor: 'owner' }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const decline = async (id) => { const r = await w.rejectPost({ campaign: 'c', postId: id, actor: 'owner' }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const newWords = (lane, tag) => (lane === 'mastodon' ? { caption: `${tag} new` } : { title: `${tag} new` });
const open = (id) => loadPlanStore().campaigns.find((c) => c.id === 'c').posts.find((p) => p.id === id).nativeOpen;
// Handed over ahead of its time, the answer lost, twenty minutes ago.
async function lostPost(lane, how = 'drop', { fresh = false } = {}) {
  const p = await newPost(lane);
  lose(lane, how);
  await run();
  assert.ok(!net().lost && going(p.tag).length === (how === 'before' ? 0 : 1) && !idOf(postOf(p.id), lane), `fixture: ${lane} has ${p.id} without an answer (${say(postOf(p.id))})`);
  if (!fresh) later(p.id);
  return p;
}
const NATIVE = ['youtube', 'mastodon', 'wordpress', 'ghost'].filter((l) => !only || only.split(',').includes(l));
const NAME = { youtube: 'YouTube', mastodon: 'Mastodon', wordpress: 'WordPress', ghost: 'Ghost' };

const step = async (name, fn) => { try { await fn(); } catch (err) { ok(false, `${name}: ${err.message}`); setNet((d) => { delete d.lost; delete d.fail; d.down = []; }); } };
for (const lane of NATIVE) {
  await step(`${lane} no`, async () => {
    const p = await lostPost(lane);
    await decline(p.id);
    ok(going(p.tag).length === 0, `${lane}: a No takes back what nobody confirmed (${JSON.stringify(going(p.tag))})`);
    ok(!postOf(p.id).publishSent, `${lane}: and nothing is open any more (${say(postOf(p.id))})`);
  });
  await step(`${lane} no at once`, async () => {
    // YouTube may still be taking the bytes, a slow call may still land: not settled in the same minute
    const p = await lostPost(lane, 'before', { fresh: true });
    await decline(p.id);
    ok(postOf(p.id).publishSent && open(p.id)?.[0]?.work === 'look', `${lane}: a call cut off a moment ago stays open (${JSON.stringify(open(p.id))})`);
    later(p.id);
    await sweepNativeHeld();
    ok(!postOf(p.id).publishSent && !open(p.id) && going(p.tag).length === 0, `${lane}: the next look settles it (${say(postOf(p.id))})`);
    await approve(p.id);
    await run();
    ok(going(p.tag).length === 1 && idOf(postOf(p.id), lane), `${lane}: approved again it goes out once`);
  });
  await step(`${lane} no, network away`, async () => {
    const p = await lostPost(lane);
    setNet((d) => { d.down = [lane]; });
    const r = await decline(p.id);
    ok(r.native?.[0]?.outcome === 'open' && r.native[0].message.includes(NAME[lane]), `${lane}: no answer to the look is said, with its name (${JSON.stringify(r.native)})`);
    const del = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
    ok(del.ok !== true && postOf(p.id), `${lane}: a delete waits too (${JSON.stringify(del)})`);
    setNet((d) => { d.down = []; });
    later(p.id);
    await sweepNativeHeld();
    ok(going(p.tag).length === 0, `${lane}: the next look takes it back`);
  });
  await step(`${lane} edit`, async () => {
    const p = await lostPost(lane);
    await change(p.id, newWords(lane, p.tag));
    ok(going(p.tag).length === 0, `${lane}: an edit takes the old version back`);
    await approve(p.id);
    await run();
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('new'), `${lane}: approved again, only the new version goes out (${JSON.stringify(out)})`);
  });
  await step(`${lane} edit and approve in between`, async () => {
    const p = await lostPost(lane);
    setNet((d) => { d.down = [lane]; });
    await change(p.id, newWords(lane, p.tag));
    await approve(p.id);
    setNet((d) => { d.down = []; });
    for (let i = 0; i < 3; i += 1) { later(p.id); await sweepNativeHeld(); await run(); }
    const out = going(p.tag);
    ok(out.length === 1 && out[0].text.includes('new'), `${lane}: changed and approved while the network was away: one post, the new one (${JSON.stringify(out)})`);
  });
  await step(`${lane} delete`, async () => {
    const p = await lostPost(lane);
    let r = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
    ok(r.ok && !postOf(p.id) && going(p.tag).length === 0, `${lane}: a delete reaches it (${JSON.stringify(r)})`);
    const q = await lostPost(lane, 'before');
    r = await w.deletePost({ campaign: 'c', postId: q.id, force: true, actor: 'owner' });
    ok(r.ok && !postOf(q.id), `${lane}: and goes through when the network never got it (${JSON.stringify(r)})`);
  });
  await step(`${lane} park`, async () => {
    const p = await lostPost(lane);
    const r = await w.unschedulePost({ campaign: 'c', postId: p.id, confirm: true, actor: 'owner' });
    await run();
    ok(r.ok && going(p.tag).length === 0 && postOf(p.id).executionMode === 'parked', `${lane}: parking takes it off (${JSON.stringify(r)})`);
  });
  await step(`${lane} new time`, async () => {
    const p = await lostPost(lane);
    const at = new Date(Math.round(Date.now() / 60_000) * 60_000 + 120 * DAY).toISOString();
    const r = await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: at, confirm: true, actor: 'owner' });
    ok(r.ok, `${lane}: a new time (${JSON.stringify(r)})`);
    later(p.id);
    await sweepNativeHeld();
    await run();
    const out = going(p.tag);
    ok(out.length === 1 && Date.parse(out[0].at) === Date.parse(at), `${lane}: stands there once, at the new time (${JSON.stringify(out)}, ${say(postOf(p.id))})`);
    const q = await lostPost(lane);
    const u = await w.updatePost({ campaign: 'c', postId: q.id, ifRev: postRev(postOf(q.id)), fields: { scheduledAt: at }, actor: 'owner' });
    ok(u.ok !== true && /reschedule/.test(u.message), `${lane}: a plain edit does not move it past the network`);
    await run();
  });
  await step(`${lane} marked posted`, async () => {
    const p = await lostPost(lane);
    const r = await w.markPosted({ campaign: 'c', postId: p.id, actor: 'owner' });
    ok(r.ok !== true && r.error === 'still_scheduled', `${lane}: marking it posted says the network would publish it too (${JSON.stringify(r)})`);
  });
  await step(`${lane} past its time`, async () => {
    const p = await lostPost(lane);
    edit(p.id, (x) => { x.scheduledAt = new Date(Date.now() - 120_000).toISOString(); x.publishSent[Object.keys(x.publishSent)[0]].slot = x.scheduledAt; });
    setNet((d) => { for (const o of Object.values(d.objects)) if (String(o.text).includes(p.tag)) o.at = new Date(Date.now() - 120_000).toISOString(); });
    await retries(p.id, 2);
    ok(going(p.tag).length === 1, `${lane}: out at its time, not a second time (${say(postOf(p.id))})`);
    await decline(p.id).catch(() => {});
    ok(going(p.tag).length === 1, `${lane}: and a late No does not delete a live post`);
  });
}

// The app is stopped while its engine still prepares the post, and the engine lives on.
const SLOW = { instagram: ['POST', '/media'], wordpress: ['POST', '/posts'], ghost: ['POST', '/posts/'] };
for (const [lane, [method, path]] of Object.entries(SLOW).filter(([l]) => !only || only.split(',').includes(l))) await step(`${lane} orphan`, async () => {
  for (const act of ['tick', 'no']) {
    const p = await newPost(lane);
    setNet((d) => { d.slow = { net: lane, method, path, ms: 2500 }; });
    const e = ENGINES[lane === 'instagram' ? 'meta' : lane];
    const child = spawn(process.execPath, [e.script, e.command, '--plan', planAbs, '--only', p.id, '--json', '--actor', 'owner'], { stdio: 'ignore' });
    const through = new Promise((r) => { child.on('exit', r); });
    while (net().slow) await new Promise((r) => { setTimeout(r, 50); });
    if (act === 'tick') await run(); else await decline(p.id);
    await through;
    ok(going(p.tag).length === (act === 'tick' ? 1 : 0), `${lane}: an engine from before a restart, then ${act}: ${going(p.tag).length} (${say(postOf(p.id))})`);
  }
});

for (const lane of NATIVE) await step(`${lane} 503 and silence`, async () => {
  let p = await newPost(lane);
  lose(lane, 'gateway', { status: 503 });
  await run();
  later(p.id);
  await decline(p.id);
  ok(going(p.tag).length === 0, `${lane}: a No reaches a post a 503 hid`);
  p = await lostPost(lane);
  setNet((d) => { d.down = [lane]; });
  let r = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
  ok(r.ok !== true, `${lane}: a silent network is waited for`);
  edit(p.id, (x) => { for (const m of Object.values(x.publishSent)) m.error.since = new Date(Date.now() - 11 * 60_000).toISOString(); });
  r = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
  ok(r.ok && !postOf(p.id), `${lane}: but not for good (${JSON.stringify(r)})`);
  setNet((d) => { d.down = []; });
});

if (!only || only.includes('nostr')) await step('nostr, a relay that shows nothing', async () => {
  const p = await newPost('nostr');
  setNet((d) => { d.hideReads = true; });
  lose('nostr', 'drop');
  await run();
  await retries(p.id);
  setNet((d) => { delete d.hideReads; });
  ok(going(p.tag).length === 1 && idOf(postOf(p.id), 'nostr'), `nostr: the same event again, not a second note (${say(postOf(p.id))})`);
});

if (!only || only.includes('x')) await step('the cloud', async () => {
  const p = await newPost('x');
  const view = () => loadPlanStore().campaigns.find((c) => c.id === 'c').posts.find((x) => x.id === p.id);
  ok(cloudWithdrawReason(view(), 'x') === null, 'x: the cloud may have the job');
  lose('x', 'kill');
  await run();
  ok(postOf(p.id).publishSent && cloudWithdrawReason(view(), 'x') === 'unconfirmed', 'x: the engine died in the call: the job is taken back from the cloud');
  await retries(p.id);
  ok(asked(postOf(p.id), 'x') && cloudWithdrawReason(view(), 'x') === 'unconfirmed', 'x: and stays back while the owner is asked');
});

if (NATIVE.includes('youtube')) await step('nobody can say', async () => {
  const gone = async () => { const p = await lostPost('youtube'); setNet((d) => { for (const s of Object.values(d.sessions)) s.expired = true; }); return p; };
  let p = await gone();
  await decline(p.id);
  ok(asked(postOf(p.id), 'youtube') && /YouTube/.test(postOf(p.id).publishHold.message), `youtube: when nobody can say, the owner is asked (${say(postOf(p.id))})`);
  p = await gone();
  let r = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
  ok(r.ok !== true && /YouTube/.test(r.message) && postOf(p.id), `youtube: a delete asks to look first (${JSON.stringify(r)})`);
  r = await w.deletePost({ campaign: 'c', postId: p.id, force: true, actor: 'owner' });
  ok(r.ok && !postOf(p.id), 'youtube: and goes through the second time');
  p = await gone();
  await retries(p.id);
  ok(going(p.tag).length === 1 && asked(postOf(p.id), 'youtube'), 'youtube: never sent again without a word');
  r = await w.markPosted({ campaign: 'c', postId: p.id, actor: 'owner' });
  ok(r.ok && !postOf(p.id).publishSent, `youtube: marked posted, nothing is open (${JSON.stringify(r)})`);
});

if (NATIVE.includes('mastodon')) await step('mastodon later than an hour', async () => {
  // The instance forgets the key after an hour. The queue still shows the entry.
  const p = await newPost('mastodon');
  lose('mastodon', 'drop');
  await run();
  setNet((d) => { d.keys = {}; });
  later(p.id, 90);
  await run();
  ok(going(p.tag).length === 1 && postOf(p.id).mastodonScheduledId, `mastodon: found in the queue after the key is gone (${say(postOf(p.id))})`);
  const q = await newPost('mastodon', {}, { due: true });
  lose('mastodon', 'drop');
  await run();
  setNet((d) => { d.keys = {}; });
  later(q.id, 90);
  await run();
  ok(going(q.tag).length === 1 && asked(postOf(q.id), 'mastodon'), `mastodon: a post sent at once cannot be found after that, so the owner looks (${say(postOf(q.id))})`);
});

for (const lane of ['x', 'telegram'].filter((l) => !only || only.split(',').includes(l))) await step(`${lane} try again`, async () => {
  const p = await newPost(lane);
  lose(lane, 'before');
  await run();
  const at = postOf(p.id).scheduledAt;
  let r = await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: at, actor: 'owner' });
  ok(r.ok !== true && r.error === 'publish_unconfirmed' && r.message.includes(lane === 'x' ? 'X' : 'Telegram'), `${lane}: Try again asks first, with the name (${JSON.stringify(r)})`);
  r = await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: at, confirm: true, actor: 'agent:claude' });
  await run();
  ok(going(p.tag).length === 0, `${lane}: nobody but the owner releases it`);
  r = await w.reschedulePost({ campaign: 'c', postId: p.id, scheduledAt: at, confirm: true, actor: 'owner' });
  await run();
  ok(r.ok && going(p.tag).length === 1 && idOf(postOf(p.id), lane) && !postOf(p.id).publishSent, `${lane}: the owner's word sends it once more (${say(postOf(p.id))})`);
});

// LinkedIn sends at the post's time and can be asked about the page's own posts for a while after.
if (!only || only.split(',').includes('linkedin')) await step('linkedin decisions', async () => {
  const { pendingLane } = await import('../lib/publish-hold.mjs');
  const { pickPost } = await import('../lib/project-copy.mjs');
  const { undoImport } = await import('../lib/import-posts.mjs');
  const open = async () => {
    const p = await newPost('linkedin');
    lose('linkedin', 'drop');
    await run();
    assert.ok(going(p.tag).length === 1 && !idOf(postOf(p.id), 'linkedin') && pendingLane(postOf(p.id)) === 'linkedin', `fixture: linkedin lost the answer (${say(postOf(p.id))})`);
    return p;
  };
  const once = (p) => going(p.tag).length === 1;
  // Approved again ahead of its time, and then its time comes.
  const again = async (id) => {
    edit(id, (x) => { x.scheduledAt = new Date(Date.now() + 5 * DAY).toISOString(); });
    await approve(id);
    edit(id, (x) => { x.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
    await retries(id);
  };

  const a = await open();
  ok(pickPost(postOf(a.id)).unfinished === true, 'linkedin: a backup knows that nobody confirmed it');
  await decline(a.id);
  await retries(a.id);
  ok(once(a) && pendingLane(postOf(a.id)) === 'linkedin', `linkedin: after a No nothing is sent, and the open answer is not forgotten (${say(postOf(a.id))})`);
  await again(a.id);
  ok(once(a) && idOf(postOf(a.id), 'linkedin'), `linkedin: approved again, it is found and not sent again (${say(postOf(a.id))})`);

  const b = await open();
  await change(b.id, { caption: `${b.tag} corrected` });
  await again(b.id);
  ok(once(b) && idOf(postOf(b.id), 'linkedin'), `linkedin: an edited text does not go out beside the first one (${say(postOf(b.id))})`);

  const c = await open();
  const m = await w.reschedulePost({ campaign: 'c', postId: c.id, scheduledAt: new Date(Date.now() + 5 * DAY).toISOString(), actor: 'owner' });
  ok(pendingLane(postOf(c.id)) === 'linkedin', `linkedin: a new time keeps the open answer (${JSON.stringify(m).slice(0, 200)})`);
  edit(c.id, (x) => { x.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
  await retries(c.id);
  ok(once(c) && idOf(postOf(c.id), 'linkedin'), `linkedin: at the new time it is found, not sent again (${say(postOf(c.id))})`);

  const d = await open();
  const r = await w.deletePost({ campaign: 'c', postId: d.id, actor: 'owner' });
  await run();
  ok(r.ok && once(d) && !postOf(d.id), `linkedin: deleted, nothing more goes out (${JSON.stringify(r).slice(0, 200)})`);
  assert.ok((await w.restorePost({ campaign: 'c', postId: d.id, actor: 'owner' })).ok);
  ok(pendingLane(postOf(d.id)) === 'linkedin', `linkedin: and back from the trash the answer is still open (${say(postOf(d.id))})`);

  const importId = '0123456789abcdef';
  const f = await open();
  edit(f.id, (x) => { x.approval = 'draft'; x.imported = { id: importId, hash: 'x', time: x.scheduledAt }; });
  const u = await undoImport({ importId, actor: 'owner' });
  ok(u.ok && !u.removed.length && u.stay[0]?.why === 'published', `linkedin: taking an import back leaves it (${JSON.stringify(u)})`);

  // Two networks open: "Try again" for the one asked about leaves the other one's mark.
  const g = await newPost('linkedin');
  edit(g.id, (x) => { x.publishSent = { liPostId: { lane: 'linkedin', at: x.scheduledAt }, xPostId: { lane: 'x', at: x.scheduledAt } }; x.fbPublishPending = { at: x.scheduledAt }; x.publishHold = { at: x.scheduledAt, lane: 'x', code: 'publish_unconfirmed', message: 'x' }; });
  await w.reschedulePost({ campaign: 'c', postId: g.id, scheduledAt: new Date(Date.now() + 6 * DAY).toISOString(), confirm: true, actor: 'owner' });
  const left = postOf(g.id);
  ok(!left.publishHold && !left.publishSent?.xPostId && left.publishSent?.liPostId && left.fbPublishPending, `linkedin: the owner's word on X counts for X alone (${say(left)})`);
});

// A reply to somebody else's post (Radar) goes through its own calls.
const REPLY = {
  reddit: { externalId: 't3_abc', url: 'https://www.reddit.com/r/t/comments/abc/' },
  mastodon: { externalId: '999', url: 'https://masto.test/@u/999' },
  youtube: { externalId: 'vid12345678', url: 'https://www.youtube.com/watch?v=vid12345678' },
  bluesky: { externalId: 'at://did:plc:u/app.bsky.feed.post/1', url: 'https://bsky.app/profile/u/post/1' },
};
const REPLY_CALL = { reddit: ['reddit', 'POST', '/api/comment'], youtube: ['youtube', 'POST', '/commentThreads'], bluesky: ['bluesky', 'POST', 'createRecord'], mastodon: ['mastodon', 'POST', '/statuses'] };
for (const [lane, target] of Object.entries(REPLY).filter(([l]) => !only || only.split(',').includes(l))) await step(`${lane} reply`, async () => {
  if (!LANES[lane]) LANES[lane] = { shape: (tag) => ({ type: 'text', caption: tag }) };
  const p = await newPost(lane, { type: 'text', path: undefined, caption: `reply ${Date.now()} to you`, radarReplyTo: { source: lane, ...target } }, { due: true });
  const words = postOf(p.id).caption;
  const out = () => Object.values(net().objects).filter((o) => o.text === words && o.state === 'live').length;
  const [n, method, path] = REPLY_CALL[lane];
  setNet((d) => { d.lost = { net: n, method, path, how: 'drop' }; });
  await run();
  assert.ok(!net().lost && out() === 1, `fixture: ${lane} took the reply (${out()}, ${say(postOf(p.id))})`);
  await retries(p.id);
  ok(out() === 1 && (idOf(postOf(p.id), lane) || asked(postOf(p.id), lane) || postOf(p.id).ytCommentId), `${lane}: a reply whose answer was lost stands there once (${out()}, ${say(postOf(p.id))})`);
});

if (NATIVE.includes('wordpress')) await step('archive', async () => {
  const p = await lostPost('wordpress');
  const seen = await w.setCampaignActive({ id: 'c', active: false, check: true, actor: 'owner' });
  ok(seen.stillScheduled?.some((h) => h.postId === p.id), `archive: the post nobody confirmed is named (${JSON.stringify(seen).slice(0, 300)})`);
  const r = await w.setCampaignActive({ id: 'c', active: false, stopScheduled: true, actor: 'owner' });
  ok(r.ok && going(p.tag).length === 0, `archive: and taken off (${JSON.stringify(r).slice(0, 400)})`);
});
finish('lost-answer-decision');
