// test/restored-safety.test.mjs - what an independent tester broke in the backup and the way back, each
// kept shut: two projects with the same posts never both publish, a restored one touches no network
// before its start, and neither a damaged file nor a wrong clock costs a good copy. Temp folders only,
// mock engines, the cloud is a stub. `node test/restored-safety.test.mjs`
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-restored-'));
const WS = path.join(TMP, 'ws');
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
process.env.PENDPOST_STUDIO_TOKEN_DIR = path.join(TMP, 'token');
const HOUR = 3600e3; const DAY = 24 * HOUR; const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const json = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const root = (c) => path.join(WS, 'data', 'clients', c);
const planFile = (c) => path.join(root(c), 'data', 'plans', 'c1', 'post-plan.json');
const post = (id, o = {}) => ({ id, type: 'text', platforms: ['x'], caption: `Text ${id}`, scheduledAt: iso(NOW + 5 * DAY), approval: 'approved', approvalBy: 'owner', createdBy: 'agent:x', executionMode: 'fully-scheduled', ...o });
const setPosts = (c, posts) => { json(path.join(root(c), 'data', 'plans', 'active-plans.json'), { plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] }); json(planFile(c), { campaign: 'c1', name: 'Winter', timezone: 'UTC', posts }); };
const REG = path.join(WS, 'data', 'clients.json');
const reg = (...ids) => json(REG, { version: 1, activeClientId: ids[0], clients: ids.map((id) => ({ id, displayName: id, status: 'active' })) });
const mk = (n) => { const d = path.join(TMP, n); fs.mkdirSync(d, { recursive: true }); return d; };
const fresh = (posts) => { fs.rmSync(path.join(WS, 'data'), { recursive: true, force: true }); reg('one'); json(path.join(root('one'), 'config.json'), {}); json(path.join(root('one'), 'state.json'), {}); setPosts('one', posts); withClient(root('one'), () => S.startScheduler()); };
const marks = (c) => Object.fromEntries(read(planFile(c)).posts.map((p) => [p.id, p.publishHold?.code === 'restored_check']));

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const calls = []; let cloudDown = false;
globalThis.fetch = async (u, i = {}) => { calls.push(`${i.method || 'GET'} ${new URL(u).pathname} ${i.body || ''}`); if (cloudDown) throw new Error('offline'); return { ok: true, status: 200, text: async () => '{"ok":true}', json: async () => ({ ok: true }) }; };

const { withClient } = await import('../lib/context.mjs');
const B = await import('../lib/backup.mjs');
const S = await import('../lib/scheduler.mjs');
const W = await import('../lib/writes.mjs');
const { snapshotProject, scrub } = await import('../lib/project-copy.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');
const { setClientAlwaysOn } = await import('../lib/cloud-client.mjs');
const { cloudEnabledForClient } = await import('../lib/cloud-config.mjs');
const on = (c) => withClient(root(c), () => S.schedulerEnabledHere());
const tool = async (name, args) => { const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { actor: 'agent:x', confirm: true, ...args } } }); return JSON.parse(r.result.content[0].text); };

try {
  // --- the same posts in two, three projects: one publishes
  fresh([post('p')]);
  const disk = mk('disk'); B.setBackup({ folder: disk }, { start: false });
  let r = await B.runBackup({ now: NOW, first: true }); const copy = r.last.name;
  const a = await B.restoreProject({ copy, project: 'one', now: NOW });
  const b = await B.restoreProject({ copy, project: 'one', now: NOW });
  ok((await B.startRestored({ id: a.id, stopOriginal: true })).stopped === 'one' && on(a.id) && !on('one'), 'the first one back runs instead of the old one');
  r = await B.startRestored({ id: b.id });
  ok(r.error === 'original_running' && r.original === a.displayName && !on(b.id), 'the second one back asks about the first');
  r = await B.runBackup({ now: NOW + DAY });
  const c = await B.restoreProject({ copy: r.last.name, project: a.id, now: NOW + DAY });
  ok((await B.startRestored({ id: c.id })).error === 'original_running', 'also when the copy was made of the one that came back');
  ok((await tool('scheduler_set', { clientId: 'one', running: true })).error === 'original_running' && !on('one'), 'nobody switches the old one on beside it');
  ok((await B.startRestored({ id: b.id, stopOriginal: true })).ok && [on('one'), on(a.id), on(b.id), on(c.id)].join() === 'false,false,true,false', 'one of four publishes');

  ok((await tool('publish_due_run', { clientId: 'one' })).error === 'original_running' || /publishes the same posts/.test(JSON.stringify(await tool('publish_due_run', { clientId: 'one' }))), 'nor sends its due posts by hand');
  const bState = path.join(root(b.id), 'state.json'); ok(read(bState).scheduler.enabled === true, 'the one that runs says so in its file');
  fs.rmSync(path.join(root('one'), 'state.json'));
  const boot = (ids) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import('${path.resolve('lib/context.mjs')}').then(async ({ withClient }) => { const S = await import('${path.resolve('lib/scheduler.mjs')}'); const out = ${JSON.stringify(ids)}.map((i) => withClient('${path.join(WS, 'data', 'clients')}/' + i, () => S.schedulerEnabledHere())); process.stdout.write('\\n' + JSON.stringify(out)); process.exit(0); })`], { encoding: 'utf8' }).trim().split('\n').pop());
  ok(boot(['one', b.id]).join() === 'false,true', 'the state of the old one is lost: after a restart it still waits');
  fs.rmSync(bState);
  ok(boot(['one', b.id]).filter(Boolean).length === 1, 'both are lost: still only one publishes');

  // --- another computer: the same copy twice
  fresh([post('p')]); B.setBackup({ folder: disk }, { start: false }); r = await B.runBackup({ now: NOW, first: true });
  reg('other'); json(path.join(root('other'), 'config.json'), {}); json(path.join(root('other'), 'state.json'), {}); setPosts('other', [post('q')]); fs.rmSync(root('one'), { recursive: true }); fs.rmSync(path.join(WS, 'data', 'backup.json'), { force: true });
  const f1 = await B.restoreProject({ folder: disk, copy: r.last.name, project: 'one', now: NOW });
  const f2 = await B.restoreProject({ folder: disk, copy: r.last.name, project: 'one', now: NOW });
  ok((await B.startRestored({ id: f1.id })).ok && (await B.startRestored({ id: f2.id })).error === 'original_running' && on('other'), 'only one of them publishes there, and the project of that computer goes on');

  // --- the settings of the backup are lost
  fresh([post('p'), post('sent'), post('draft', { approval: 'draft' }), post('gone'), post('back')]);
  B.setBackup({ folder: disk }, { start: false }); r = await B.runBackup({ now: NOW, first: true });
  setPosts('one', [post('p'), post('sent', { status: 'posted', xPostId: '1' }), post('draft', { status: 'posted', xPostId: '2' })]);
  withClient(root('one'), () => S.appendActivity({ campaign: 'c1', postId: 'gone', platform: 'x', action: 'publish', ok: true }));
  fs.rmSync(path.join(WS, 'data', 'backup.json'));
  const lost = await B.restoreProject({ folder: disk, copy: r.last.name, project: 'one', now: NOW });
  const m = marks(lost.id);
  ok((await B.startRestored({ id: lost.id })).error === 'original_running', 'the old project is still recognised by its posts');
  ok(m.sent && m.draft && m.gone, 'marked: sent since, a draft sent since, and one sent and then deleted');
  ok(!m.p && !m.back, 'not marked: still planned, or deleted without being sent');

  // --- a project that waits for its start touches no network
  json(path.join(root(lost.id), '.env'), 'X_ACCESS_TOKEN=x\nMASTODON_ACCESS_TOKEN=x\nMASTODON_BASE_URL=https://m.invalid\n');
  setPosts(lost.id, [post('nat', { platforms: ['mastodon'], status: 'scheduled', mastodonScheduledId: 'S1' }), post('out', { platforms: ['mastodon'], status: 'posted', mastodonStatusId: '5', postedAt: iso(NOW - DAY), scheduledAt: iso(NOW - DAY) })]);
  const before = fs.readFileSync(planFile(lost.id), 'utf8');
  const held = async (n, args) => !(await tool(n, { clientId: lost.id, campaign: 'c1', ...args })).ok;
  ok(await held('reschedule', { postId: 'nat', scheduledAt: iso(NOW + 6 * DAY) }) && await held('unschedule', { postId: 'nat' }) && fs.readFileSync(planFile(lost.id), 'utf8') === before, 'it does not cancel what the old project scheduled on the network');
  ok(await held('reply_to_comment', { postId: 'out', commentId: '9', text: 'hello', platform: 'mastodon' }) && await held('mastodon_pin', { postId: 'out', pin: true }), 'nor does it answer or pin');
  const asked = await withClient(root(lost.id), () => W.execScript('scripts/x-social.mjs', ['no-such-verb'], 5000));
  ok(asked.envelope.errorCode === 'restored_hold', 'every verb that is no question is refused');

  // --- the 24/7 cloud
  fresh([post('p')]); json(path.join(WS, '.env'), 'PENDPOST_CLOUD_API_KEY=ppc_test_abcdef0123456789\n');
  const CC = await import('../lib/cloud-config.mjs'); CC.setConnection({ baseUrl: 'https://cloud.invalid', workspaceId: 'ws1' }); CC.setBrandAlwaysOn('one', true);
  withClient(root('one'), () => S.stopScheduler());
  B.setBackup({ folder: disk }, { start: false }); r = await B.runBackup({ now: NOW, first: true });
  const cl = await B.restoreProject({ copy: r.last.name, project: 'one', now: NOW });
  ok((await B.startRestored({ id: cl.id })).error === 'original_running', 'the cloud sending for the old project counts as publishing');
  cloudDown = true; r = await B.startRestored({ id: cl.id, stopOriginal: true });
  ok(r.error === 'cloud_unreachable' && !on(cl.id) && cloudEnabledForClient('one'), 'the cloud cannot be told: nothing starts, and it can be tried again');
  cloudDown = false; calls.length = 0; r = await B.startRestored({ id: cl.id, stopOriginal: true });
  ok(r.ok && calls.some((x) => x.startsWith('PUT /v1/brands/one') && x.includes('"always_on":false')) && !cloudEnabledForClient('one') && on(cl.id), 'the cloud is told to stop, then it starts');
  ok(await setClientAlwaysOn('one', true).then(() => false, (e) => /publishes the same posts/.test(e.message)), 'and the old one does not go back into the cloud beside it');

  const { handleApi } = await import('../lib/api.mjs'); const { studioToken, STUDIO_TOKEN_HEADER } = await import('../lib/studio-token.mjs');
  const req = Object.assign(Readable.from([Buffer.from('{"enabled":true}')]), { method: 'POST', headers: { 'content-type': 'application/json', [STUDIO_TOKEN_HEADER]: studioToken() } });
  let status = 0; const res = { writeHead(x) { status = x; return res; }, end() {} };
  await handleApi(req, res, new URL('http://127.0.0.1/api/cloud/enabled'));
  ok(status === 409 && !cloudEnabledForClient('one'), 'the older switch for the cloud refuses too');
  fs.rmSync(path.join(WS, '.env')); CC.setBrandAlwaysOn('one', true);
  const { publishes } = await import('../lib/restored.mjs');
  ok(publishes('one'), 'a cloud that was never told to stop counts, also when its key is gone from here');
  CC.setBrandAlwaysOn('one', false);

  // --- nothing costs a good copy
  fresh([post('p')]);
  const d2 = mk('disk2'); const store = path.join(d2, 'pendpost-backup'); B.setBackup({ folder: d2 }, { start: false });
  r = await B.runBackup({ now: NOW, first: true }); const good = r.last.name; const goodReg = fs.readFileSync(REG, 'utf8');
  setPosts('default', []); fs.writeFileSync(REG, '{broken');
  ok((await B.runBackup({ now: NOW + DAY })).error === 'failed' && fs.existsSync(path.join(store, 'copies', good)), 'a damaged list of projects makes no copy');
  fs.rmSync(REG);
  ok((await B.runBackup({ now: NOW + DAY })).error === 'failed', 'nor does a missing one');
  fs.writeFileSync(REG, goodReg);
  reg('one', 'copy'); setPosts('copy', [post('x1')]); json(path.join(root('copy'), 'config.json'), {});
  r = await B.runBackup({ now: NOW + DAY });
  ok((await B.restoreProject({ copy: r.last.name, project: 'copy', now: NOW })).ok, 'a project called "copy" is in it');

  // --- a wrong clock
  await B.runBackup({ now: NOW + 1500 * DAY });
  ok(Date.parse(B.nextBackupAt(NOW + 2 * DAY)) <= NOW + 2 * DAY, 'a copy dated years ahead does not stop the next one');
  B.setBackup({ keep: 3 }, { start: false });
  for (let i = 0; i < 3; i += 1) await B.runBackup({ now: NOW + (1400 + i) * DAY });
  r = await B.runBackup({ now: NOW + 2 * DAY });
  ok(fs.existsSync(path.join(store, 'copies', r.last.name)), 'the copy just made stays, though others look newer');

  // --- pictures in the store
  const mediaDir = path.join(store, 'media');
  json(path.join(root('one'), 'data', 'media', 'a.jpg'), 'picture'); setPosts('one', [post('p', { path: 'data/media/a.jpg' })]);
  await B.runBackup({ now: NOW + 3 * DAY });
  const stored = path.join(mediaDir, fs.readdirSync(mediaDir).find((f) => f.endsWith('.jpg')));
  fs.writeFileSync(stored, 'pXcture'); await B.runBackup({ now: NOW + 40 * DAY });
  ok(fs.readFileSync(stored, 'utf8') === 'picture', 'a picture damaged in the store is replaced within a month');
  const big = 30 * 1024 * 1024; json(path.join(root('one'), 'data', 'media', 'b.mp4'), 'x'.repeat(big)); setPosts('one', [post('p', { path: 'data/media/b.mp4' })]);
  await B.runBackup({ now: NOW + 41 * DAY });
  ok((await B.runBackup({ now: NOW + 80 * DAY, free: 40 * 1024 * 1024 })).ok, 'reading the pictures again asks for no room they already have');
  const mine = path.join(mediaDir, 'holiday.jpg'); fs.writeFileSync(mine, 'x'); fs.utimesSync(mine, new Date(NOW - 9 * DAY), new Date(NOW - 9 * DAY));
  await B.runBackup({ now: NOW + 81 * DAY });
  ok(fs.existsSync(mine), 'a file of the owner in that folder is not touched');
  json(path.join(store, 'copies', '2020-01-01T010101-cccccccc', 'copy.json'), { version: 1, at: 5, projects: [] });
  ok(B.listCopies().copies.length >= 1, 'one odd copy does not hide the others');

  // --- secrets in places nobody expects
  json(path.join(root('one'), 'config.json'), { publicMediaBaseUrl: 'https://user:PLANTED@cdn.example/x', youtube: { apiKey: 'PLANTED' }, planner: { deep: { accessToken: 'PLANTED' } } });
  json(path.join(root('one'), 'rules.json'), { note: 'see http://127.0.0.1:8091/review/PLANTED9xYz77abcdEFGHi now', sub: { password: 'PLANTED' } });
  setPosts('one', [post('p', { approvalNote: 'ok http://127.0.0.1:8091/review/PLANTED9xYz77abcdEFGHi', origin: { secret: 'PLANTED' }, attempts: [{ ok: false, errorCode: 'EAAG1PLANTED9xYz77', platform: 'x' }] })]);
  const snap = withClient(root('one'), () => snapshotProject({ id: 'one', logo: { path: 'a.jpg', url: 'https://x.example/a.jpg?sig=PLANTED' } }));
  ok(!JSON.stringify(snap).includes('PLANTED') && snap.posting.publicMediaBaseUrl === 'https://cdn.example/x', 'no login, review link or signed address, however deep');
  const links = { a: 'https://www.trustpilot.com/review/acme.com', b: 'https://acme.com?contact=info@acme.com', c: 'https://acme.com/review/my-favourite-restaurant-in-town' };
  ok(JSON.stringify(scrub(links)) === JSON.stringify(links), 'ordinary links stay as they are');
  console.log(`\n${pass} passed`);
} finally { fs.rmSync(TMP, { recursive: true, force: true }); }
process.exit(0);
