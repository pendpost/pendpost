// backup.mjs - a copy of all projects once a day into a folder the owner chose, and the way back.
//
//   <folder>/pendpost-backup/
//     media/<sha256>.<ext>            every picture and video once, however many copies name it
//     copies/<time>-<installation>/   copy.json (written last) and one project-<id>.json each
//
// What goes in is lib/project-copy.mjs's list: no login, chat id, review link or platform answer.
// Rules (docs/ux/messages-frame.md, B1 to B4):
//   - a copy is made under a temporary name, read back, then renamed. Only then may old ones go, so a
//     copy that failed never costs a good one. Two pendposts can share a folder: each removes its own;
//   - a folder that is gone is never created again by a run: the disk is unplugged, not new;
//   - what the owner wants to see on a page (lib/view-settings.mjs) lies in copy.json and comes back with
//     a project only onto a pendpost that has none yet;
//   - a project comes back as a new one beside the old one and publishes nothing until the owner
//     starts it (lib/restored.mjs). Posts that may have gone out since ask him to look first.
// The settings belong to the installation: data/backup.json, owner only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_ROOT, REPO_ROOT, WORKSPACE_ROOT, atomicWriteJson, errorBody, logLine } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { withClient } from './context.mjs';
import { clientRoot, readRegistry, readRegistryOrError, writeRegistry } from './multi-client.mjs';
import { isFirstRealClient } from './clients.mjs';
import { ALL_PLATFORM_ID_FIELDS, PLATFORM_ID_FIELDS, loadManifest } from './plans.mjs';
import { getPosting } from './config.mjs';
import { ACTIVITY_CAP, startScheduler, stopScheduler } from './scheduler.mjs';
import { setBrandAlwaysOn } from './cloud-config.mjs';
import { setClientAlwaysOn } from './cloud-client.mjs';
import { loadState } from './state.mjs';
import { MEDIA_EXT, lanesOf, pickActivity, pickPlan, pickPosting, snapshotProject } from './project-copy.mjs';
import { bringBackViewSettings, snapshotViewSettings } from './view-settings.mjs';
import { pickNumbers } from './numbers-store.mjs';
import { pickFollowers } from './followers.mjs';
import { recordAttempt, pendingLane } from './publish-hold.mjs';
import { RESTORED_CHECK, RESTORED_CHECK_MESSAGE, cloudMaySend, publishingRelatives, relatives, relativeError, restoredInfo, rootProject, writeRestored } from './restored.mjs';

const VERSION = 1;
const STORE = 'pendpost-backup';
const SETTINGS = () => path.join(DATA_ROOT, 'backup.json');
const CACHE = () => path.join(DATA_ROOT, 'backup-cache.json');
export const KEEP_CHOICES = Object.freeze([3, 7, 30]);
const DAY_START = { h: 3, m: 10 }; // once a day at 03:10, or as soon as the computer is awake
const RETRY_MS = 60 * 60 * 1000;
const ROOM = 20 * 1024 * 1024;
const DAY = 24 * 3600 * 1000;
const RECHECK = 30 * DAY; // a stored picture is read again from its source this often, so damage heals
const projectFile = (id) => `project-${id}.json`;
const COPY_RE = /^\d{4}-\d{2}-\d{2}T\d{6}-[a-f0-9]{8}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const bare = (root) => root.replace(/^x-[a-f0-9]{8}-/, '');
const isMock = () => String(process.env.PENDPOST_MODE || '').toLowerCase() === 'mock';

const readJson = (f) => { try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const settings = () => ({ on: false, folder: null, keep: 7, last: null, problem: null, ...(readJson(SETTINGS()) || {}) });
function save(patch) {
  const s = { ...settings(), ...patch };
  if (!s.installId) s.installId = crypto.randomBytes(4).toString('hex');
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  atomicWriteJson(SETTINGS(), s);
  return s;
}

// ---------- the folder ----------

const CLOUD_RE = /(Mobile Documents|CloudStorage|iCloud ?Drive|Dropbox|OneDrive|Google ?Drive|Nextcloud|pCloud|Proton ?Drive)/i;
const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function openFolder(input) {
  if (typeof input !== 'string' || !input.trim()) return { error: errorBody('invalid_input', 'folder is required') };
  let f = input.trim().replace(/^~(?=$|[\\/])/, os.homedir());
  if (!path.isAbsolute(f)) return { error: errorBody('invalid_input', 'the folder needs its full path', { error: 'folder_relative' }) };
  f = path.resolve(f);
  if (path.basename(f) === STORE) f = path.dirname(f);
  try { if (!fs.statSync(f).isDirectory()) throw new Error('no folder'); } catch { return { error: errorBody('invalid_input', 'this folder does not exist', { error: 'folder_missing' }) }; }
  return { folder: f, store: path.join(f, STORE) };
}

function ownFolder(folder) {
  const f = real(folder);
  const roots = [DATA_ROOT, REPO_ROOT, ...(real(WORKSPACE_ROOT) === real(os.homedir()) ? [] : [WORKSPACE_ROOT])];
  return roots.some((r) => inside(f, real(r)));
}

function sameDisk(folder) {
  try { return fs.statSync(folder).dev === fs.statSync(DATA_ROOT).dev && !CLOUD_RE.test(folder); } catch { return false; }
}

// Places the owner is likely to mean. Nothing is created and nothing below them is read.
export function folderSuggestions() {
  const home = os.homedir();
  const out = [];
  const add = (p, kind, name = path.basename(p)) => { try { if (fs.statSync(p).isDirectory()) out.push({ path: p, name, kind }); } catch { /* not there */ } };
  if (isMock()) {
    const base = `${WORKSPACE_ROOT}-places`;
    for (const [n, k] of [['T7', 'disk'], ['iCloud Drive', 'cloud'], ['Documents', 'computer']]) { try { fs.mkdirSync(path.join(base, n), { recursive: true }); } catch { /* offered when there */ } add(path.join(base, n), k); }
    return { ok: true, folders: out };
  }
  const mounts = process.platform === 'darwin' ? ['/Volumes'] : process.platform === 'linux' ? [path.join('/media', os.userInfo().username), path.join('/run/media', os.userInfo().username)] : [];
  for (const m of mounts) { let l = []; try { l = fs.readdirSync(m); } catch { /* none */ } for (const n of l) { const p = path.join(m, n); if (!n.startsWith('.') && real(p) !== '/') add(p, 'disk'); } }
  add(path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'), 'cloud', 'iCloud Drive');
  for (const n of ['Dropbox', 'OneDrive', 'Google Drive', 'Nextcloud']) add(path.join(home, n), 'cloud');
  try { for (const n of fs.readdirSync(path.join(home, 'Library', 'CloudStorage'))) if (!n.startsWith('.')) add(path.join(home, 'Library', 'CloudStorage', n), 'cloud', n.split('-')[0]); } catch { /* none */ }
  add(path.join(home, 'Documents'), 'computer');
  return { ok: true, folders: out };
}

// ---------- one copy ----------

let run = null;
const codeOf = (err) => ({ ENOSPC: 'full', EDQUOT: 'full', EACCES: 'denied', EPERM: 'denied', EROFS: 'denied', FOLDER_GONE: 'missing' }[err.code] || 'failed');
const fail = (code) => Object.assign(new Error(code), { code });
const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

async function copyHashed(from, tmp, onBytes) {
  const hash = crypto.createHash('sha256');
  const out = await fs.promises.open(tmp, 'w', 0o600);
  let bytes = 0;
  try {
    for await (const chunk of fs.createReadStream(from, { highWaterMark: 1 << 20 })) { hash.update(chunk); bytes += chunk.length; await out.writeFile(chunk); onBytes?.(chunk.length); }
    await out.sync();
  } finally { await out.close(); }
  return { sha: hash.digest('hex'), bytes };
}
async function writeChecked(file, value) {
  const text = JSON.stringify(value);
  const h = await fs.promises.open(file, 'w', 0o600);
  try { await h.writeFile(text); await h.sync(); } finally { await h.close(); }
  if (await fs.promises.readFile(file, 'utf8') !== text) throw fail('EIO');
}

async function makeCopy({ store, installId, keep, now, first, fault, free, progress }) {
  if (!fs.existsSync(path.dirname(store))) throw fail('FOLDER_GONE');
  if (first) fs.mkdirSync(store, { recursive: true });
  if (!fs.existsSync(store)) throw fail('FOLDER_GONE');
  const mediaDir = path.join(store, 'media');
  const copiesDir = path.join(store, 'copies');
  for (const d of [mediaDir, copiesDir]) fs.mkdirSync(d, { recursive: true });
  fault?.('start');
  // A list of projects that cannot be read must fail the copy: an empty one would push out the good ones.
  const { registry, error } = readRegistryOrError();
  if (error && fs.existsSync(path.join(DATA_ROOT, 'clients.json'))) throw new Error('the list of projects is unreadable');
  if (error && fs.existsSync(path.join(DATA_ROOT, 'clients'))) throw new Error('the list of projects is missing');
  const list = registry?.clients?.length ? registry.clients : [{ id: 'default', displayName: 'Default', status: 'active' }];
  const snaps = list.map((c) => ({ entry: c, snap: withClient(clientRoot(c.id), () => snapshotProject(c)) }));

  const cache = readJson(CACHE()) || {};
  const nextCache = {};
  const wanted = [];
  for (const { snap } of snaps) for (const m of snap.media) {
    const key = `${m.abs}|${m.bytes}|${Math.round(fs.statSync(m.abs, { throwIfNoEntry: false })?.mtimeMs || 0)}`;
    const known = cache[key];
    const same = known && fs.statSync(path.join(mediaDir, known.sha + path.extname(m.rel).toLowerCase()), { throwIfNoEntry: false })?.size === m.bytes;
    if (same && now - known.at < RECHECK && now >= known.at) { m.sha = known.sha; nextCache[key] = known; } else wanted.push({ m, key, known: same ? known : null });
  }
  // A picture that is only read again takes no lasting room, just its own size for a moment. When not
  // even that is there, the reading waits: the picture is in the store already.
  const st = await fs.promises.statfs(store);
  const room = (free ?? Number(st.bavail) * Number(st.bsize)) - ROOM - wanted.reduce((n, w) => n + (w.known ? 0 : w.m.bytes), 0);
  if (room < 0) throw fail('ENOSPC');
  for (const w of wanted) if (w.known && w.m.bytes > room) { w.m.sha = w.known.sha; nextCache[w.key] = w.known; w.skip = true; }
  progress.totalBytes = wanted.reduce((n, w) => n + (w.skip ? 0 : w.m.bytes), 0);
  for (const { m, key } of wanted) {
    if (nextCache[key]) { m.sha = nextCache[key].sha; continue; }
    fault?.('media');
    const tmp = path.join(mediaDir, `.tmp-${installId}`);
    try {
      const { sha, bytes } = await copyHashed(m.abs, tmp, (n) => { progress.doneBytes += n; });
      await fs.promises.rename(tmp, path.join(mediaDir, sha + path.extname(m.rel).toLowerCase()));
      m.sha = sha; m.bytes = bytes; nextCache[key] = { sha, at: now };
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      // The picture itself went away meanwhile (cleanup after posting): it is a missing one.
      if (err.code === 'ENOENT' && !fs.existsSync(m.abs) && fs.existsSync(mediaDir)) { m.gone = true; continue; }
      throw err;
    }
  }

  const name = `${stamp(now)}-${installId}`;
  const tmpDir = path.join(copiesDir, `.tmp-${installId}`);
  await fs.promises.rm(tmpDir, { recursive: true, force: true });
  await fs.promises.mkdir(tmpDir);
  let bytes = 0;
  const projects = [];
  for (const { entry, snap } of snaps) {
    const media = snap.media.filter((m) => !m.gone).map((m) => ({ rel: m.rel, sha: m.sha, bytes: m.bytes }));
    bytes += media.reduce((n, m) => n + m.bytes, 0);
    const missing = [...snap.missing, ...snap.media.filter((m) => m.gone).map((m) => path.basename(m.rel))];
    await writeChecked(path.join(tmpDir, projectFile(entry.id)), { version: VERSION, ...snap, media, missing });
    projects.push({ id: entry.id, root: rootProject(entry.id), name: entry.displayName || entry.id, posts: snap.campaigns.reduce((n, c) => n + c.plan.posts.length, 0), status: entry.status || 'active' });
  }
  fault?.('before-rename');
  await writeChecked(path.join(tmpDir, 'copy.json'), { version: VERSION, at: new Date(now).toISOString(), installId, bytes, projects, view: snapshotViewSettings() });
  const target = path.join(copiesDir, name);
  await fs.promises.rm(target, { recursive: true, force: true });
  await fs.promises.rename(tmpDir, target);
  if (!readCopy(store, name)) throw fail('EIO');
  atomicWriteJson(CACHE(), nextCache);
  try { await prune({ copiesDir, mediaDir, store, installId, keep, now, made: name }); } catch (err) { logLine('warn', `backup: old copies stay for now (${err.code || err.message})`); }
  return { at: new Date(now).toISOString(), name, bytes, projects: projects.length };
}

// Keep the newest copy of each of the last `keep` days with a copy, of this installation only. Then
// drop pictures no copy names. If any copy cannot be read, nothing is dropped.
async function prune({ copiesDir, mediaDir, store, installId, keep, now, made }) {
  const all = fs.readdirSync(copiesDir).filter((n) => COPY_RE.test(n)).sort().reverse();
  // The copy just made stays whatever the clock says: after a wrong date others may look newer.
  const days = new Set([made.slice(0, 10)]);
  for (const n of all.filter((x) => x.endsWith(`-${installId}`) && x !== made)) {
    const day = n.slice(0, 10);
    if (!days.has(day) && days.size < keep) { days.add(day); continue; }
    await fs.promises.rm(path.join(copiesDir, n), { recursive: true, force: true });
  }
  const used = new Set();
  for (const n of fs.readdirSync(copiesDir).filter((x) => COPY_RE.test(x))) {
    const c = readCopy(store, n);
    if (!c) return;
    for (const p of c.projects) { const j = readJson(path.join(copiesDir, n, projectFile(p.id))); if (!Array.isArray(j?.media)) return; for (const m of j.media) used.add(m.sha); }
  }
  for (const f of fs.readdirSync(mediaDir)) {
    if (!/^(\.tmp-)?[a-f0-9]{8,64}(\.\w+)?$/.test(f)) continue; // not ours
    const st = fs.statSync(path.join(mediaDir, f), { throwIfNoEntry: false });
    // Young files may belong to a copy another computer is making in this folder right now.
    if (st && !used.has(f.split('.')[0]) && !f.startsWith(`.tmp-${installId}`) && now - st.mtimeMs > DAY) await fs.promises.rm(path.join(mediaDir, f), { force: true });
  }
}

export function runBackup({ now = Date.now(), first = false, fault = null, free = null } = {}) {
  if (isDevReadonly()) return Promise.resolve(errorBody('dev_readonly', 'the read-only dev instance makes no copies'));
  if (run) return run.promise;
  const s = settings();
  if (!s.on || !s.folder) return Promise.resolve(errorBody('not_configured', 'the backup is off'));
  const progress = { doneBytes: 0, totalBytes: 0 };
  const promise = (async () => {
    try {
      const last = await makeCopy({ store: path.join(s.folder, STORE), installId: s.installId, keep: s.keep, now, first, fault, free, progress });
      // Switched off or moved to another folder meanwhile: that stands, the copy is good anyway.
      if (settings().folder === s.folder) save({ last, problem: null });
      return { ok: true, last };
    } catch (err) {
      const code = codeOf(err);
      logLine('warn', `backup failed (${code}): ${err.code || err.message}`);
      const cur = settings();
      if (cur.folder === s.folder && cur.on) save({ problem: { code, since: cur.problem?.since || new Date(now).toISOString(), triedAt: new Date(now).toISOString() } });
      return errorBody('engine_failure', 'the copy could not be made', { error: code });
    } finally { run = null; }
  })();
  run = { promise, progress };
  return promise;
}

// ---------- the clock ----------

const slotBefore = (now) => { const d = new Date(now); d.setHours(DAY_START.h, DAY_START.m, 0, 0); if (d.getTime() > now) d.setDate(d.getDate() - 1); return d.getTime(); };
export function nextBackupAt(now = Date.now()) {
  const s = settings();
  if (!s.on) return null;
  // A copy from the future means the clock was wrong then: it does not count.
  const at = Date.parse(s.last?.at);
  const due = !(at >= slotBefore(now) && at <= now + RETRY_MS);
  if (due) return new Date(s.problem && Date.parse(s.problem.triedAt) <= now ? Math.max(now, Date.parse(s.problem.triedAt) + RETRY_MS) : now).toISOString();
  const d = new Date(slotBefore(now)); d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export function backupTick({ now = Date.now(), ...rest } = {}) {
  if (isDevReadonly() || run || !settings().on) return null;
  return Date.parse(nextBackupAt(now)) <= now ? runBackup({ now, ...rest }) : null;
}

// For the messages: a backup that does not work is a cause like any other.
export function backupProblem() { const s = settings(); return s.on && s.problem ? { code: s.problem.code, since: s.problem.since } : null; }

// ---------- settings ----------

export function setBackup({ on, folder, keep } = {}, opts = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance does not change the backup');
  if (on === undefined && folder === undefined && keep === undefined) return errorBody('invalid_input', 'nothing to change (on, folder, keep)');
  if (on !== undefined && typeof on !== 'boolean') return errorBody('invalid_input', 'on must be true or false');
  if (keep !== undefined && !KEEP_CHOICES.includes(keep)) return errorBody('invalid_input', `keep must be one of ${KEEP_CHOICES.join(', ')}`);
  const patch = { ...(keep !== undefined ? { keep } : {}) };
  let start = false;
  if (folder !== undefined && on !== false) {
    const f = openFolder(folder);
    if (f.error) return f.error;
    if (ownFolder(f.folder)) return errorBody('invalid_input', 'a copy inside the folder of pendpost would be lost together with the original', { error: 'folder_own' });
    try {
      fs.mkdirSync(f.store, { recursive: true });
      const probe = path.join(f.store, `.probe-${process.pid}`);
      fs.writeFileSync(probe, 'x'); fs.rmSync(probe);
    } catch (err) { return errorBody('invalid_input', 'pendpost may not write to this folder', { error: `folder_${codeOf(err)}` }); }
    Object.assign(patch, { on: true, folder: f.folder, problem: null, ...(settings().folder === f.folder ? {} : { last: null }) });
    start = true;
  } else if (on === true) {
    if (!settings().folder) return errorBody('invalid_input', 'choose a folder first');
    patch.on = true; start = true;
  } else if (on === false) Object.assign(patch, { on: false, problem: null });
  save(patch);
  if (start && opts.start !== false) runBackup({ first: true });
  return { ok: true, ...backupStatus() };
}

export function backupStatus(now = Date.now()) {
  const s = settings();
  return {
    on: s.on, folder: s.folder, keep: s.keep, last: s.last, problem: s.on ? s.problem : null, nextAt: nextBackupAt(now),
    running: run ? { ...run.progress } : null, sameDisk: Boolean(s.folder && s.on && sameDisk(s.folder)), restored: restoredProjects(),
  };
}
// For agents: when the last copy was made and whether it works. No folder.
export function backupForAgents() { const s = settings(); return { on: s.on, lastCopyAt: s.last?.at || null, problem: s.on ? s.problem?.code || null : null }; }

// ---------- the way back ----------

function readCopy(store, name) {
  if (!COPY_RE.test(name)) return null;
  const c = readJson(path.join(store, 'copies', name, 'copy.json'));
  if (!c || c.version !== VERSION || !Array.isArray(c.projects) || typeof c.at !== 'string' || Number.isNaN(Date.parse(c.at))) return null;
  return { ...c, projects: c.projects.filter((p) => p && ID_RE.test(p.id)).map((p) => ({ id: p.id, ...(ID_RE.test(p.root) ? { root: p.root } : {}), name: String(p.name || p.id).slice(0, 120), posts: Number(p.posts) || 0 })) };
}

export function listCopies({ folder } = {}) {
  const f = openFolder(folder ?? settings().folder);
  if (f.error) return f.error;
  let names = [];
  try { names = fs.readdirSync(path.join(f.store, 'copies')); } catch { /* no copies */ }
  const copies = names.map((name) => { const c = readCopy(f.store, name); return c && { name, at: c.at, bytes: Number(c.bytes) || 0, projects: c.projects.map(({ root, ...p }) => p) }; }).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at));
  return { ok: true, folder: f.folder, copies };
}

// A path from a copy, which is a file anybody could have changed: relative, and it stays inside.
const safeRel = (rel) => typeof rel === 'string' && rel !== '' && !rel.includes('\\') && !rel.includes('\0') && !path.isAbsolute(rel) && !rel.split('/').some((x) => x === '..' || x === '' || x.startsWith('.'));

// What the projects with the same posts (the original, others that came back) know about them.
function witnesses(ids, copyAt) {
  return ids.map((id) => {
    try {
      return withClient(clientRoot(id), () => {
        const activity = loadState().activity || [];
        return {
          posts: new Map(loadManifest().plans.flatMap((e) => (readJson(path.resolve(clientRoot(id), e.path))?.posts || []).map((p) => [`${e.id}/${p.id}`, p]))),
          went: new Set(activity.filter((a) => a.ok === true && a.postId && WENT_OUT.test(a.action || '')).map((a) => `${a.campaign}/${a.postId}`)),
          // Does its log reach back to the copy? If not, a post it no longer has may have gone out.
          whole: activity.length < ACTIVITY_CAP || Date.parse(activity.at(-1)?.ts) <= Date.parse(copyAt),
        };
      });
    } catch { return { posts: new Map(), went: new Set(), whole: false }; }
  });
}
const WENT_OUT = /^(publish|release|schedule-native|resolve-republish|cloud-reconcile|mark-posted)/;

// Mark the posts nobody can be sure about: another project sent them meanwhile (then drafts too: once
// approved they would go out again), their time has passed, or they were on their way.
// Returns how many are marked.
function markLookFirst(plan, campaign, others, now) {
  let n = 0;
  for (const p of plan.posts) {
    const unfinished = p.unfinished === true;
    delete p.unfinished;
    if (p.publishHold?.code === RESTORED_CHECK) { n += 1; continue; }
    if (p.status === 'posted') continue;
    const pending = (p.platforms || []).filter((l) => !(PLATFORM_ID_FIELDS[l] || []).some((k) => p[k]) && !p.manualCompletions?.[l]);
    if (!pending.length) continue;
    const key = `${campaign}/${p.id}`;
    const approved = p.approval === 'approved';
    const sent = others.some(({ posts, went, whole }) => {
      const o = posts.get(key);
      if (!o) return went.has(key) || (approved && !whole);
      return o.status === 'posted' || ALL_PLATFORM_ID_FIELDS.some((k) => o[k] && !p[k]) || pending.some((l) => o.manualCompletions?.[l]) || Boolean(pendingLane(o));
    });
    const due = Date.parse(p.scheduledAt || '');
    if (!sent && !(approved && (unfinished || due <= now))) continue;
    p.publishHold = null;
    // An attempt row as well: a hold alone would leave the Studio without a reason to show.
    recordAttempt(p, { ts: new Date(now).toISOString(), platform: pending[0], action: 'publish', ok: false, errorCode: RESTORED_CHECK, errorMessage: RESTORED_CHECK_MESSAGE, lateMin: null, actor: 'pendpost' });
    n += 1;
  }
  return n;
}


export async function restoreProject({ folder, copy, project, now = Date.now(), fault = null, free = null } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance brings nothing back');
  const f = openFolder(folder ?? settings().folder);
  if (f.error) return f.error;
  const c = typeof copy === 'string' ? readCopy(f.store, copy) : null;
  const inCopy = c?.projects.find((p) => p.id === project);
  if (!inCopy) return errorBody('invalid_input', 'this copy or project is not in the folder');
  const data = readJson(path.join(f.store, 'copies', copy, projectFile(project)));
  if (!data || data.version !== VERSION || !Array.isArray(data.campaigns)) return errorBody('invalid_input', 'this copy cannot be read, take another one', { error: 'copy_broken' });
  const registry = readRegistry();
  if (!registry?.clients) return errorBody('manifest_error', 'the list of projects cannot be read');

  const clientsDir = path.join(DATA_ROOT, 'clients');
  let id = `${project}-back`;
  for (let i = 2; registry.clients.some((x) => x.id === id) || fs.existsSync(path.join(clientsDir, id)); i += 1) id = `${project}-back-${i}`;
  const tmp = path.join(clientsDir, `.back-${crypto.randomBytes(4).toString('hex')}`);
  // Which projects here have the same posts? Those of the same origin, if the copy is from this
  // pendpost. When its settings were lost or the copy is another computer's, a shared post tells.
  const origin = inCopy.root || project;
  const sameRoot = registry.clients.filter((x) => bare(rootProject(x.id)) === bare(rootProject(origin))).map((x) => x.id);
  const inData = data.campaigns.flatMap((x) => (Array.isArray(x?.plan?.posts) ? x.plan.posts : []).map((p) => `${x.id}/${p?.id}`));
  const shares = sameRoot.filter((x) => { const [w] = witnesses([x], c.at); return inData.some((k) => w.posts.has(k)); });
  const mine = c.installId === settings().installId;
  const own = mine || shares.length > 0;
  // A project of another pendpost gets a root of its own, the same one each time it is brought back.
  const root = shares.length && !mine ? rootProject(shares[0]) : mine ? rootProject(origin) : bare(origin) === origin ? `x-${copy.slice(-8)}-${origin}` : origin;
  const others = witnesses(sameRoot.filter((x) => shares.includes(x) || rootProject(x) === root), c.at);
  try {
    const media = (Array.isArray(data.media) ? data.media : []).filter((m) => m && safeRel(m.rel) && MEDIA_EXT.has(path.extname(m.rel).toLowerCase()) && /^[a-f0-9]{64}$/.test(m.sha));
    fs.mkdirSync(path.join(tmp, 'data', 'plans'), { recursive: true });
    const st = await fs.promises.statfs(clientsDir);
    if ((free ?? Number(st.bavail) * Number(st.bsize)) < media.reduce((n, m) => n + (fs.statSync(path.join(f.store, 'media', m.sha + path.extname(m.rel).toLowerCase()), { throwIfNoEntry: false })?.size || 0), 0) + ROOM) throw fail('ENOSPC');
    const missing = [...(Array.isArray(data.missing) ? data.missing.map(String) : [])];
    for (const m of media) {
      fault?.('media');
      const to = path.join(tmp, m.rel);
      const from = path.join(f.store, 'media', m.sha + path.extname(m.rel).toLowerCase());
      if (!fs.statSync(from, { throwIfNoEntry: false })?.isFile()) { missing.push(path.basename(m.rel)); continue; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const { sha } = await copyHashed(from, to);
      if (sha !== m.sha) { await fs.promises.rm(to, { force: true }); missing.push(path.basename(m.rel)); }
    }
    const plans = [];
    let check = 0;
    for (const x of data.campaigns) {
      if (!x || typeof x.id !== 'string' || !/^[A-Za-z0-9][\w.-]{0,200}$/.test(x.id) || !x.plan) throw fail('BAD_COPY');
      const plan = pickPlan(x.plan);
      if (plan.folder && !safeRel(plan.folder)) delete plan.folder;
      for (const [i, p] of plan.posts.entries()) {
        if (x.plan.posts[i].unfinished) p.unfinished = true;
        for (const o of [p, ...(Array.isArray(p.mediaItems) ? p.mediaItems : []), ...(p.cover ? [p.cover] : [])]) { if (o.path && !safeRel(o.path)) delete o.path; if (o.file && !safeRel(o.file)) delete o.file; }
        if (p.captionPath && !safeRel(p.captionPath)) delete p.captionPath;
        if (p.liDocument && !safeRel(p.liDocument.path)) delete p.liDocument;
      }
      check += markLookFirst(plan, x.id, others, now);
      const rel = path.posix.join('data', 'plans', x.id, 'post-plan.json');
      fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true });
      atomicWriteJson(path.join(tmp, rel), plan);
      plans.push({ id: x.id, path: rel, active: x.active !== false, ...(x.demo ? { demo: true } : {}) });
    }
    atomicWriteJson(path.join(tmp, 'data', 'plans', 'active-plans.json'), { plans });
    atomicWriteJson(path.join(tmp, 'config.json'), pickPosting(data.posting));
    if (data.rules) atomicWriteJson(path.join(tmp, 'rules.json'), data.rules);
    if (data.savedTexts) atomicWriteJson(path.join(tmp, 'data', 'saved-texts.json'), data.savedTexts);
    const numbers = pickNumbers(data.numbers);
    if (numbers) fs.writeFileSync(path.join(tmp, 'numbers.json'), `${JSON.stringify(numbers)}\n`);
    const followers = pickFollowers(data.followers);
    if (followers) fs.writeFileSync(path.join(tmp, 'followers.json'), `${JSON.stringify(followers)}\n`);
    atomicWriteJson(path.join(tmp, 'state.json'), { scheduler: { enabled: false }, activity: (Array.isArray(data.activity) ? data.activity : []).map(pickActivity) });
    const lanes = lanesOf({ campaigns: data.campaigns });
    writeRestored(tmp, { from: project, root, fromName: inCopy.name, own, copyAt: c.at, restoredAt: new Date(now).toISOString(), lanes, check, missing: missing.length, startedAt: null });
    fault?.('before-rename');
    fs.renameSync(tmp, path.join(clientsDir, id));
    const locale = getPosting().locale || 'en';
    const day = new Date(c.at).toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { day: 'numeric', month: 'long' });
    let displayName = `${inCopy.name}, ${day}`;
    const fresh = readRegistry();
    for (let i = 2; fresh.clients.some((x) => x.displayName === displayName); i += 1) displayName = `${inCopy.name}, ${day} (${i})`;
    const p = data.project || {};
    const promote = isFirstRealClient(fresh);
    fresh.clients.push({ id, displayName, status: 'active', ...(typeof p.timezone === 'string' ? { timezone: p.timezone } : {}), ...(typeof p.accent === 'string' ? { accent: p.accent } : {}), ...(p.logo?.path && safeRel(p.logo.path) ? { logo: { path: p.logo.path } } : {}), createdAt: new Date(now).toISOString(), createdBy: 'owner' });
    if (promote) fresh.activeClientId = id;
    try { writeRegistry(fresh); } catch (err) { fs.rmSync(path.join(clientsDir, id), { recursive: true, force: true }); throw err; }
    bringBackViewSettings(c.view);
    logLine('ok', `backup: ${project} is back as ${id}`);
    return { ok: true, id, displayName, check, lanes, missing: missing.length };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    logLine('warn', `backup: ${project} could not be brought back: ${err.code || err.message}`);
    return err.code === 'BAD_COPY' ? errorBody('invalid_input', 'this copy cannot be read, take another one', { error: 'copy_broken' }) : errorBody('engine_failure', 'the project could not be brought back', { error: codeOf(err) });
  }
}

function restoredProjects() {
  return (readRegistry()?.clients || []).map((c) => { const r = restoredInfo(clientRoot(c.id)); return r && !r.startedAt ? { id: c.id, displayName: c.displayName || c.id, from: r.from || null, copyAt: r.copyAt || null, lanes: r.lanes || [], check: r.check || 0, missing: r.missing || 0 } : null; }).filter(Boolean);
}
const heldEntry = (id) => { const c = (readRegistry()?.clients || []).find((x) => x.id === id); const r = c && restoredInfo(clientRoot(id)); return r && !r.startedAt ? r : null; };

// "Start publishing". Every other project with the same posts would send them once more, so it stops
// first, here and in the cloud. If the cloud cannot be told, nothing starts.
export async function startRestored({ id, stopOriginal = false, now = Date.now() } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance starts nothing');
  const r = heldEntry(id);
  if (!r) return errorBody('invalid_input', 'this project is not waiting to be started');
  const running = publishingRelatives(id);
  if (running.length && stopOriginal !== true) return relativeError(running);
  for (const o of running) {
    try { if (cloudMaySend(o.id)) await setClientAlwaysOn(o.id, false); } catch (err) {
      setBrandAlwaysOn(o.id, true); // the cloud still sends for it, so it still says so
      logLine('warn', `backup: the cloud could not be told to stop ${o.id}: ${err.code || err.message}`);
      return errorBody('engine_failure', `the cloud could not be told to stop ${o.displayName || o.id}, so nothing was started`, { error: 'cloud_unreachable' });
    }
    withClient(clientRoot(o.id), () => stopScheduler());
  }
  if (!heldEntry(id)) return errorBody('invalid_input', 'this project is not waiting to be started');
  const others = witnesses(relatives(id).map((c) => c.id), r.copyAt);
  const root = clientRoot(id);
  let check = 0;
  return withClient(root, () => {
    const { plans, error } = loadManifest();
    if (error) return errorBody('manifest_error', 'the plans of this project cannot be read');
    for (const e of plans) {
      const file = path.resolve(root, e.path);
      const plan = readJson(file);
      if (!Array.isArray(plan?.posts)) return errorBody('manifest_error', 'the plans of this project cannot be read');
      check += markLookFirst(plan, e.id, others, now);
      atomicWriteJson(file, plan);
    }
    writeRestored(root, { ...r, check, startedAt: new Date(now).toISOString() });
    // Another project started while this waited for the cloud: the scheduler refuses, so stay on hold.
    const started = startScheduler();
    if (started?.code) { writeRestored(root, r); return started; }
    return { ok: true, id, check, ...(running.length ? { stopped: running.map((o) => o.id).join(', ') } : {}) };
  });
}

// Only a project that came back and was never started: the copy it came from still has everything.
export function deleteRestored({ id } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance deletes nothing');
  if (typeof id !== 'string' || !ID_RE.test(id) || !heldEntry(id)) return errorBody('invalid_input', 'only a project that came back and was not started yet can be deleted here');
  const registry = readRegistry();
  const rest = registry.clients.filter((c) => c.id !== id);
  const next = registry.activeClientId === id ? rest.find((c) => (c.status || 'active') === 'active') : null;
  if (registry.activeClientId === id && !next) return errorBody('invalid_input', 'the only project cannot be deleted');
  writeRegistry({ ...registry, clients: rest, ...(next ? { activeClientId: next.id } : {}) });
  fs.rmSync(path.join(DATA_ROOT, 'clients', id), { recursive: true, force: true });
  return { ok: true, id };
}
