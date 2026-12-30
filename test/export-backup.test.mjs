#!/usr/bin/env node
// test/export-backup.test.mjs - the download of a project, the daily copy and the way back
// (lib/export.mjs, lib/backup.mjs, lib/project-copy.mjs, lib/restored.mjs). Temp folders only, no
// network. `node test/export-backup.test.mjs`
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-copy-'));
const WS = path.join(TMP, 'ws');
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const DAY = 24 * 3600e3; const HOUR = 3600e3;
const NOW = new Date(2026, 11, 29, 10, 0, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const json = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const root = (c) => path.join(WS, 'data', 'clients', c);
const planFile = (c) => path.join(root(c), 'data', 'plans', 'c1', 'post-plan.json');
const all = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
const mk = (n) => { const d = path.join(TMP, n); fs.mkdirSync(d, { recursive: true }); return d; };

const PLANTED = ['TOKEN-PLANTED', '777000111', 'RAW-ANSWER-PLANTED', 'review-link-PLANTED', 'KEY-PLANTED', 'PROFILE-PLANTED', 'NEWFIELD-PLANTED', 'agent-tool-PLANTED'];
const clean = (dir, m) => { for (const f of all(dir)) { const s = fs.readFileSync(f, 'latin1'); for (const x of PLANTED) assert.ok(!s.includes(x) && !path.basename(f).includes(x), `${m}: ${x} in ${path.basename(f)}`); } };

const media = (c, name, body) => { const f = path.join(root(c), 'data', 'media', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return `data/media/${name}`; };
const post = (id, over = {}) => ({ id, type: 'post', platforms: ['linkedin'], caption: `Text ${id}`, scheduledAt: iso(NOW + 5 * DAY), approval: 'approved', approvalBy: 'owner', createdBy: 'agent:x', secretNewField: 'NEWFIELD-PLANTED', ...over });
const setPosts = (c, posts) => {
  json(path.join(root(c), 'data', 'plans', 'active-plans.json'), { plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] });
  json(planFile(c), { campaign: 'c1', name: 'Winter', timezone: 'Europe/Zurich', token: 'TOKEN-PLANTED', posts });
};
json(path.join(WS, 'data', 'clients.json'), { version: 1, activeClientId: 'one', clients: [{ id: 'one', displayName: 'Bergbäckerei', status: 'active' }, { id: 'two', displayName: 'Two', status: 'archived' }] });
const outside = path.join(TMP, 'elsewhere', 'far.png'); fs.mkdirSync(path.dirname(outside)); fs.writeFileSync(outside, 'far away');
const pic = media('one', 'a.jpg', 'picture-a'); media('one', 'library-only.png', 'unused');
fs.writeFileSync(path.join(root('one'), 'data', 'media', 'notes.key'), 'KEY-PLANTED');
const base = () => [
  post('p1', { path: pic, platforms: ['linkedin', 'x'], xCaption: '=HYPERLINK("http://evil")' }),
  post('p2', { path: 'data/media/gone.mp4', caption: '-- "quoted", with, commas\nand lines' }),
  post('p3', { path: outside }),
  post('sent', { status: 'posted', liPostId: 'urn:li:share:1', postedAt: iso(NOW - DAY), scheduledAt: iso(NOW - DAY) }),
  post('fail', { scheduledAt: iso(NOW - HOUR), attempts: [{ ts: iso(NOW - HOUR), platform: 'linkedin', action: 'publish', ok: false, errorCode: 'http_error', errorMessage: 'RAW-ANSWER-PLANTED', response: 'RAW-ANSWER-PLANTED' }], publishHold: { at: iso(NOW), code: 'http_error', message: 'RAW-ANSWER-PLANTED' }, verify: { raw: 'RAW-ANSWER-PLANTED', platforms: { linkedin: { state: 'missing', body: 'RAW-ANSWER-PLANTED' } } } }),
];
setPosts('one', base()); setPosts('two', [post('t1')]);
fs.writeFileSync(path.join(root('one'), '.env'), 'LINKEDIN_ACCESS_TOKEN=TOKEN-PLANTED\n');
json(path.join(root('one'), 'config.json'), { locale: 'en', utm: 'utm_source=x', report: { best: 3, words: { '2026-11': 'Thank you' } }, notify: { telegramChatId: '777000111' }, autoApprove: { enabled: true }, radar: { enabled: true, queries: [], agent: { extraTools: ['agent-tool-PLANTED'] }, engage: { mode: 'live' } } });
json(path.join(root('one'), 'reviewers.json'), { reviewers: [{ id: 'r', link: 'review-link-PLANTED' }] });
json(path.join(root('one'), 'attest-key.json'), { key: 'KEY-PLANTED' });
json(path.join(root('one'), 'data', 'engage-profile', 'PROFILE-PLANTED.json'), { cookie: 'PROFILE-PLANTED' });
json(path.join(root('one'), 'state.json'), { scheduler: { enabled: true }, activity: Array.from({ length: 500 }, (_, i) => ({ ts: iso(NOW - i), campaign: 'c1', postId: 'p1', platform: 'x', action: 'publish', ok: false, errorCode: 'http_error', errorMessage: 'RAW-ANSWER-PLANTED', actor: '@SUM(1)' })) });

// Real numbers with a planted word and a mock section: only the checked numbers go into a copy.
const KEPT = { v: 1, since: 1790000000, live: { posts: { 'c1/sent/linkedin': { p: 1798441200, d7: { at: 1799050000, metrics: { impressions: 120, note: 'RAW-ANSWER-PLANTED' } }, at: 1799050000, last: { impressions: 130, likes: 4 }, g: [[1799050000, 10, 1]] } }, read: { linkedin: 1799050000 }, gains: { linkedin: [[1798963600, 1799050000, 10, 1, 1]] } } };
json(path.join(root('one'), 'numbers.json'), { ...KEPT, live: { ...KEPT.live, answer: 'RAW-ANSWER-PLANTED' }, mock: { posts: { 'c1/p1/x': { p: 1 } }, read: {}, gains: {} } });

// The followers of each day, with a line that is none and a planted word.
const DAYS = { v: 1, live: { instagram: { accounts: ['ab12'], days: [['2026-11-01', 4000, 1793527200, 0], ['2026-11-02', 4003, 1793613600, 0]] } }, mock: {} };
json(path.join(root('one'), 'followers.json'), { ...DAYS, live: { instagram: { ...DAYS.live.instagram, days: [...DAYS.live.instagram.days, ['2026-11-03', 'RAW-ANSWER-PLANTED', 1, 0]], tried: 5, why: 'token', answer: 'RAW-ANSWER-PLANTED' } }, mock: { facebook: { accounts: ['m'], days: [['2026-11-01', 1, 1, 0]] } } });

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const E = await import('../lib/export.mjs');
const B = await import('../lib/backup.mjs');
const { withClient } = await import('../lib/context.mjs');
const { loadPlanStore, clearPlanStoreCache } = await import('../lib/plans.mjs');
const S = await import('../lib/scheduler.mjs');
const { reschedulePost, RESTORE_OWNER_ACTION } = await import('../lib/writes.mjs');

try {
  // ---------- download
  const dl = mk('dl');
  const info = E.exportInfo({ project: 'one' });
  ok(info.ok && info.posts === 5 && info.missing === 1 && info.files === 3 && info.historyFull, 'before the download: posts, pictures, missing ones, and that the history is full');
  ok(E.startExport({ project: 'one', dir: dl }).ok, 'started');
  ok(E.startExport({ project: 'one', dir: dl }).code === 'in_flight', 'one at a time');
  let j = await E.exportDone();
  ok(j.state === 'done' && /bergbackerei-\d{4}-\d\d-\d\d\.zip$/.test(j.file) && j.missing === 1, `one file (${path.basename(j.file)})`);
  const un = mk('un');
  execFileSync('unzip', ['-q', j.file, '-d', un]);
  execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None', j.file]);
  ok(JSON.stringify(fs.readdirSync(un).sort()) === '["followers.csv","history.csv","media","missing.txt","numbers.csv","posts.csv","read-me.txt"]', 'tables, media, the list of missing files and a text');
  ok(fs.readFileSync(path.join(un, 'missing.txt'), 'utf8').includes('gone.mp4') && fs.readFileSync(path.join(un, 'media', 'a.jpg'), 'utf8') === 'picture-a', 'missing pictures are named, the others are whole');
  clean(un, 'download');
  const rows = JSON.parse(execFileSync('python3', ['-c', 'import sys,csv,json; print(json.dumps(list(csv.reader(open(sys.argv[1],encoding="utf-16",newline=""),delimiter="\\t"))))', path.join(un, 'posts.csv')]));
  for (const f of ['posts.csv', 'history.csv', 'numbers.csv', 'followers.csv']) { const b = fs.readFileSync(path.join(un, f)); assert.ok(b[0] === 0xff && b[1] === 0xfe && b.toString('utf16le').split('\r\n')[0].includes('\t'), f); }
  ok(true, 'both tables are UTF-16 with tabs: Excel shows columns with Swiss, German and US settings');
  ok(rows.length === 7 && rows.every((r) => r.length === rows[0].length), 'one line per post and network');
  const flat = [...rows, ...JSON.parse(execFileSync('python3', ['-c', 'import sys,csv,json; print(json.dumps(list(csv.reader(open(sys.argv[1],encoding="utf-16",newline=""),delimiter="\\t"))))', path.join(un, 'history.csv')]))].flat();
  ok(!flat.some((c) => /^\s*[=+\-@]/.test(c)) && flat.includes("'=HYPERLINK(\"http://evil\")") && flat.includes("'@SUM(1)"), 'no cell starts a formula');
  ok(rows.some((r) => r.includes('\'-- "quoted", with, commas\nand lines')), 'commas, quotes and line breaks survive');
  for (const bad of ['\t=1', '\n=1', ' =1', '\uff1d1', '\r+1']) assert.ok(/^"?'/.test(E.csvCell(bad)), JSON.stringify(bad));
  ok(true, 'nor behind a space, a tab or a line break');
  E.startExport({ project: 'one', media: false, dir: dl }); j = await E.exportDone();
  ok(j.state === 'done' && j.files === 0 && /-2\.zip$/.test(j.file), 'texts only, beside the first file');
  const before = fs.readdirSync(dl).length;
  E.startExport({ project: 'one', dir: dl, free: 10 }); j = await E.exportDone();
  ok(j.state === 'failed' && j.code === 'full' && j.needBytes > 0 && fs.readdirSync(dl).length === before, 'a full disk: says how much is missing, leaves no half file');
  E.startExport({ project: 'one', dir: dl }); E.cancelExport(); j = await E.exportDone();
  ok(j.state === 'cancelled' && fs.readdirSync(dl).length === before, 'cancelled: nothing stays');
  const half = path.join(dl, 'bergbackerei-2020-01-01.zip.part'); fs.writeFileSync(half, 'half');
  const brief = path.join(root('one'), media('one', 'brief.jpg', 'soon gone'));
  E.startExport({ project: 'one', dir: dl }); fs.rmSync(brief); j = await E.exportDone();
  ok(j.state === 'done' && fs.readFileSync(j.file, 'latin1').includes('missing.txt'), 'a picture that goes meanwhile is listed as missing, the file is made');
  ok(!fs.existsSync(half), 'a half file of a killed run is cleared away'); fs.rmSync(j.file);
  ok(E.startExport({ project: '../one' }).code === 'invalid_input' && E.exportInfo({ project: 'nope' }).code === 'invalid_input', 'an unknown project is refused');

  // ---------- folder rules
  ok(B.setBackup({ folder: path.join(WS, 'data') }).error === 'folder_own' && B.setBackup({ folder: mk('ws/sub') }).error === 'folder_own', 'a folder inside pendpost is refused');
  fs.symlinkSync(path.join(WS, 'sub'), path.join(TMP, 'link'));
  ok(B.setBackup({ folder: path.join(TMP, 'link') }).error === 'folder_own', 'also through a link');
  ok(B.setBackup({ folder: 'relative' }).error === 'folder_relative' && B.setBackup({ folder: path.join(TMP, 'none') }).error === 'folder_missing' && !fs.existsSync(path.join(TMP, 'none')), 'a relative or missing folder is refused and not created');
  ok(B.setBackup({ keep: 5 }).code === 'invalid_input', 'only 3, 7 or 30 copies');

  // ---------- copies
  const disk = mk('disk'); const store = path.join(disk, 'pendpost-backup');
  ok(B.setBackup({ folder: disk }, { start: false }).on, 'a folder switches it on');
  ok(B.backupStatus(NOW).sameDisk === true, 'it says when the folder is on the same disk');
  let r = await B.runBackup({ now: NOW, first: true });
  ok(r.ok && r.last.projects === 2, 'the first copy holds every project');
  clean(disk, 'backup');
  const count = () => fs.readdirSync(path.join(store, 'media')).length;
  const names = () => fs.readdirSync(path.join(store, 'copies'));
  ok(count() === 3, 'every picture is there once');
  await B.runBackup({ now: NOW + DAY });
  ok(count() === 3 && names().length === 2, 'a second copy stores no picture again');
  ok(Date.parse(B.nextBackupAt(NOW + DAY)) === new Date(2026, 11, 31, 3, 10).getTime(), 'the next one comes tomorrow at 03:10');
  ok(Date.parse(B.nextBackupAt(NOW + 5 * DAY)) === NOW + 5 * DAY, 'after a long sleep it is made up for at once');
  for (let d = 2; d < 12; d += 1) await B.runBackup({ now: NOW + d * DAY });
  ok(names().length === 7, 'seven copies stay');
  for (let h = 1; h < 9; h += 1) await B.runBackup({ now: NOW + 11 * DAY + h * 60e3 });
  ok(names().length === 7 && new Set(names().map((n) => n.slice(0, 10))).size === 7, 'copying again and again on one day does not push out the week');

  // ---------- failures never cost a good copy
  const kept = names().join();
  for (const [step, errCode, code] of [['media', 'ENOSPC', 'full'], ['before-rename', 'EIO', 'failed'], ['start', 'EACCES', 'denied']]) {
    media('one', 'new.jpg', `new-${step}`);
    r = await B.runBackup({ now: NOW + 13 * DAY, fault: (s) => { if (s === step) throw Object.assign(new Error('x'), { code: errCode }); } });
    ok(r.error === code && names().filter((n) => !n.startsWith('.')).join() === kept, `${code}: the copies stay as they were`);
  }
  ok(!B.listCopies().copies.some((c) => c.name.startsWith('.')), 'an unfinished copy is never shown as one');
  r = await B.runBackup({ now: NOW + 13 * DAY, free: 100 });
  ok(r.error === 'full', 'not enough space is seen before anything is written');
  const since = B.backupProblem().since;
  ok(B.backupProblem().code === 'full' && since === iso(NOW + 13 * DAY), 'the problem says since when');
  fs.renameSync(disk, `${disk}-away`);
  r = await B.runBackup({ now: NOW + 14 * DAY });
  ok(r.error === 'missing' && !fs.existsSync(disk) && B.backupProblem().since === since, 'an unplugged disk is missing and is not created again');
  ok(B.backupTick({ now: NOW + 14 * DAY + 60e3 }) === null && B.backupTick({ now: NOW + 14 * DAY + 2 * HOUR }) !== null, 'it tries again every hour');
  await B.runBackup({ now: NOW + 14 * DAY + 2 * HOUR });
  fs.mkdirSync(disk); r = await B.runBackup({ now: NOW + 14 * DAY + 3 * HOUR });
  ok(r.error === 'missing' && fs.readdirSync(disk).length === 0, 'an empty folder in its place is not taken for the disk');
  fs.rmdirSync(disk); fs.renameSync(`${disk}-away`, disk);
  r = await B.runBackup({ now: NOW + 14 * DAY + 4 * HOUR });
  ok(r.ok && B.backupProblem() === null, 'plugged in again it works and the problem is gone');
  fs.writeFileSync(path.join(root('two'), 'data', 'plans', 'c1', 'post-plan.json'), '{broken');
  const n0 = names().join(); r = await B.runBackup({ now: NOW + 15 * DAY });
  ok(r.code && names().join() === n0, 'a plan that cannot be read makes no copy that lacks it'); setPosts('two', [post('t1')]);
  // Another computer's copies in the same folder.
  const foreign = path.join(store, 'copies', '2020-01-01T031000-aaaaaaaa'); fs.cpSync(path.join(store, 'copies', names()[0]), foreign, { recursive: true });
  await B.runBackup({ now: NOW + 16 * DAY });
  ok(fs.existsSync(foreign), 'copies of another computer in the folder are left alone');

  // ---------- agents
  const seen = B.backupForAgents();
  ok(seen.lastCopyAt && !JSON.stringify(seen).includes(disk), 'agents see the time of the last copy, not the folder');

  // ---------- the way back
  setPosts('one', [...base(), post('native', { fbPublishPending: { at: iso(NOW) } }), post('draft', { approval: 'draft' })]);
  const View = await import('../lib/view-settings.mjs'); View.setViewSettings({ sections: { tiles: true } });
  await B.runBackup({ now: NOW + 17 * DAY });
  const copy = B.listCopies().copies[0];
  // After the copy, the old project sends p1; it still runs.
  setPosts('one', base().map((p) => (p.id === 'p1' ? { ...p, liPostId: 'urn:li:share:9' } : p)));
  const oldPlan = fs.readFileSync(planFile('one'), 'utf8'); const oldCfg = fs.readFileSync(path.join(root('one'), 'config.json'), 'utf8');
  fs.rmSync(path.join(WS, 'data', 'view-settings.json'));
  r = await B.restoreProject({ copy: copy.name, project: 'one', now: NOW });
  ok(View.getViewSettings().sections.tiles === true, 'what the owner sees on a page is in the copy and comes back');
  ok(r.ok && r.id === 'one-back' && /^Bergbäckerei, /.test(r.displayName), `it comes back beside the old one (${r.displayName})`);
  ok(fs.readFileSync(planFile('one'), 'utf8') === oldPlan && fs.readFileSync(path.join(root('one'), 'config.json'), 'utf8') === oldCfg, 'the old one is untouched');
  clean(root('one-back'), 'restored project');
  const wantKept = structuredClone(KEPT); delete wantKept.live.posts['c1/sent/linkedin'].d7.metrics.note;
  ok(JSON.stringify(read(path.join(root('one-back'), 'numbers.json'))) === JSON.stringify(wantKept), 'the numbers of day 3 and 7 and the gains per day come back, and nothing else that stood beside them');
  ok(JSON.stringify(read(path.join(root('one-back'), 'followers.json'))) === JSON.stringify(DAYS), 'the followers of each day come back, and nothing else');
  const { numbersFor } = await import('../lib/numbers.mjs');
  ok(JSON.stringify(numbersFor({ all: true, now: NOW }).projects.map((p) => p.id)) === '["one"]', 'until it is started, its posts do not count twice in the numbers of all projects');
  ok(!fs.existsSync(path.join(root('one-back'), '.env')) && r.lanes.includes('linkedin') && r.lanes.includes('x'), 'no logins, and it names the networks to connect');
  const cfg = read(path.join(root('one-back'), 'config.json'));
  ok(cfg.utm === 'utm_source=x' && cfg.report.best === 3 && cfg.report.words['2026-11'] === 'Thank you' && !cfg.autoApprove && !cfg.radar.engage && !cfg.notify, 'settings are back, except those that let pendpost act alone');
  const back = Object.fromEntries(read(planFile('one-back')).posts.map((p) => [p.id, p]));
  const held = (id) => back[id].publishHold?.code === 'restored_check';
  ok(held('p1') && held('native') && held('fail') && !held('p2') && !held('sent') && !held('draft'), 'marked: sent since, and on its way; not the planned, the posted or the drafts');
  ok(fs.readFileSync(path.join(root('one-back'), back.p3.path), 'utf8') === 'far away' && fs.readFileSync(path.join(root('one-back'), back.p1.path), 'utf8') === 'picture-a', 'the pictures are back, also one from outside the project');
  await S.appendActivity; // the module is loaded: the scheduler below is the real one
  const inBack = (fn) => withClient(root('one-back'), fn);
  ok(inBack(() => S.schedulerEnabledHere()) === false, 'it is stopped');
  ok(inBack(() => S.startScheduler()).code === 'restored_hold' && inBack(() => S.setScheduler(true)).code === 'restored_hold', 'the ordinary switch, which agents have too, does not start it');
  ok((await inBack(() => S.runDueExclusive('mcp', {}))).code === 'restored_hold', 'nor does a publish run');
  const view = inBack(() => { clearPlanStoreCache?.(); return loadPlanStore(); }).campaigns[0].posts.find((p) => p.id === 'p1');
  ok(view.derivedState === 'publish-failed' && view.lastFailure.code === 'restored_check', 'a marked post shows why it waits');
  let mv = await inBack(() => reschedulePost({ campaign: 'c1', postId: 'p1', scheduledAt: iso(Date.now() + DAY), actor: 'owner', [RESTORE_OWNER_ACTION]: true }));
  ok(mv.code === 'needs_confirm' && mv.error === 'restored_check', 'only the owner, after looking, releases a marked post');
  mv = await inBack(() => reschedulePost({ campaign: 'c1', postId: 'p1', scheduledAt: iso(Date.now() + DAY), actor: 'agent:x', confirm: true }));
  ok(read(planFile('one-back')).posts.find((p) => p.id === 'p1').publishHold?.code === 'restored_check', 'an agent does not');
  await inBack(() => reschedulePost({ campaign: 'c1', postId: 'p1', scheduledAt: iso(Date.now() + DAY), actor: 'owner', confirm: true }));
  ok(read(planFile('one-back')).posts.find((p) => p.id === 'p1').publishHold?.code === 'restored_check', 'nor does an agent that calls itself the owner');

  r = await B.restoreProject({ copy: copy.name, project: 'one', now: NOW });
  ok(r.id === 'one-back-2' && fs.existsSync(root('one-back')), 'twice makes two, nothing is overwritten');
  ok(B.deleteRestored({ id: 'one' }).code === 'invalid_input' && fs.existsSync(root('one')), 'an ordinary project cannot be deleted this way');
  ok(B.deleteRestored({ id: 'one-back-2' }).ok && !fs.existsSync(root('one-back-2')) && fs.existsSync(root('one-back')), 'a project that came back can');

  r = await B.startRestored({ id: 'one-back', now: NOW });
  ok(r.code === 'needs_confirm' && r.error === 'original_running', 'the old project still publishes the same posts: it asks first');
  r = await B.startRestored({ id: 'one-back', stopOriginal: true, now: NOW + 6 * DAY });
  ok(r.ok && r.stopped === 'one' && withClient(root('one'), () => S.schedulerEnabledHere()) === false && inBack(() => S.schedulerEnabledHere()) === true, 'then the old one stops and this one runs');
  ok(read(planFile('one-back')).posts.find((p) => p.id === 'p2').publishHold?.code === 'restored_check', 'what fell due while it waited is marked at the start');
  ok((await B.startRestored({ id: 'one-back' })).code === 'invalid_input' && B.deleteRestored({ id: 'one-back' }).code === 'invalid_input', 'started is started');
  S.stopScheduler(); inBack(() => S.stopScheduler());

  // A copy from another computer: nobody here knows what went out, so everything due is marked.
  const fr = read(path.join(foreign, 'copy.json')); json(path.join(foreign, 'copy.json'), { ...fr, installId: 'aaaaaaaa' });
  r = await B.restoreProject({ folder: disk, copy: path.basename(foreign), project: 'two', now: NOW + 6 * DAY });
  ok(r.ok && r.check === 1, 'from another computer: every approved post whose time has passed is marked');

  // ---------- copies are files anybody could have changed
  const evil = path.join(store, 'copies', '2020-01-02T031000-bbbbbbbb'); fs.cpSync(foreign, evil, { recursive: true });
  const ef = path.join(evil, 'project-one.json'); const e = read(ef);
  e.media = [{ rel: '../../../../pwned.jpg', sha: e.media[0].sha, bytes: 1 }, { rel: 'data/media/x.sh', sha: e.media[0].sha, bytes: 1 }, { rel: '.env', sha: e.media[0].sha, bytes: 1 }, { rel: 'data/media/bad.jpg', sha: '../../../clients', bytes: 1 }];
  e.posting = { ...e.posting, autoApprove: { enabled: true }, radar: { engage: { mode: 'live' } } }; e.campaigns[0].plan.posts[0].path = '/etc/passwd'; e.campaigns[0].plan.folder = '../../..'; e.numbers = { v: 1, since: 1, live: { posts: { '../x/y/z': { p: 1 }, __proto__x: 1 }, read: { linkedin: 5, x: 'soon' }, gains: 7 } };
  json(ef, e);
  r = await B.restoreProject({ copy: path.basename(evil), project: 'one', now: NOW });
  const er = root(r.id); const ep = read(path.join(er, 'data', 'plans', 'c1', 'post-plan.json')); const ec = read(path.join(er, 'config.json'));
  ok(r.ok && !all(TMP).some((f) => f.endsWith('pwned.jpg') || f.endsWith('x.sh')) && !fs.existsSync(path.join(er, '.env')) && !ep.posts[0].path && !ep.folder && !ec.autoApprove && !ec.radar.engage, 'a changed copy writes nowhere else and grants nothing');
  ok(JSON.stringify(read(path.join(er, 'numbers.json')).live.posts) === '{}', 'numbers that are none, and keys that are paths, stay outside');
  e.campaigns[0].id = '../../../up'; json(ef, e);
  const dirs = fs.readdirSync(path.join(WS, 'data', 'clients')).length;
  ok((await B.restoreProject({ copy: path.basename(evil), project: 'one' })).error === 'copy_broken' && fs.readdirSync(path.join(WS, 'data', 'clients')).length === dirs, 'or it is refused and leaves nothing behind');
  ok((await B.restoreProject({ copy: '../../x', project: 'one' })).code === 'invalid_input' && (await B.restoreProject({ copy: copy.name, project: '../one' })).code === 'invalid_input', 'names that are paths are refused');
  r = await B.restoreProject({ copy: copy.name, project: 'one', free: 5 });
  ok(r.error === 'full' && fs.readdirSync(path.join(WS, 'data', 'clients')).length === dirs, 'no space to bring it back: nothing half done');

  ok(B.setBackup({ on: false }).on === false && names().length > 5, 'switched off, the copies stay');
  console.log(`\n${pass} passed`);
} finally { fs.rmSync(TMP, { recursive: true, force: true }); }
process.exit(0);
