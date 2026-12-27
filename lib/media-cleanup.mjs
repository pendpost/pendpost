// media-cleanup.mjs - free disk space after posting, safely, and heal the inverse case.
// Spec: docs/specs/media-cleanup.md.
//
// Two halves that share one reference model:
//   - cleanup: a VIDEO in the brand's own data/media is deletable only when every post of
//     every plan file (active or not, listed or not, plus the trash) that references it is
//     done (posted / rejected / deleted / natively handed off) and the grace has passed.
//   - heal: an upcoming post whose local file is missing gets it back from the cloud by its
//     sha256 (state.fileHashes), or a clear attention row when that is impossible.
//
// The reference test is deliberately BROAD: any string anywhere in a post whose basename
// equals the file's basename counts. A false match only keeps a file; a missed reference
// would break a post. Every read that could hide a reference (an unreadable plan or trash
// file) aborts the cleanup instead of guessing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { activeRoot, boundClientId } from './context.mjs';
import { clientRoot, readRegistry, activeClientId } from './multi-client.mjs';
import { loadState, saveState, markProbeCacheChanged } from './state.mjs';
import { getPosting } from './config.mjs';
import { storyLanesFor, STORY_ID_FIELDS } from './capabilities.mjs';
import { appendActivity } from './scheduler.mjs';
import { logLine, describeFetchFailure, errorBody } from './util.mjs';

export const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm']);
export const DEFAULT_GRACE_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;
// Lanes that upload the media itself when a post is natively scheduled, so a scheduled post
// on them no longer needs the local file (the platform holds the bytes until publishAt).
export const NATIVE_UPLOAD_LANES = Object.freeze({ youtube: 'ytVideoId' });
// A post field holding text a basename could hide in is any string; these keys are the
// big free-text ones that never name a file, skipped only to keep the walk cheap.
const SKIP_KEYS = new Set(['caption', 'body', 'excerpt', 'description', 'firstComment', 'receipt', 'attestation']);
const MEDIA_STRING = /\.[a-z0-9]{2,5}(?:[?#].*)?$/i;
const HEAL_EVERY_MS = 10 * 60 * 1000;
// Hourly, so a grace set in minutes (posting.mediaCleanup.graceMinutes) is honoured within the hour.
const CLEANUP_EVERY_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// ---------- config ----------

export function cleanupConfig(posting = getPosting()) {
  const c = posting && typeof posting.mediaCleanup === 'object' && posting.mediaCleanup ? posting.mediaCleanup : {};
  const g = Number(c.graceDays);
  const gm = c.graceMinutes === null || c.graceMinutes === undefined ? NaN : Number(c.graceMinutes);
  return {
    enabled: c.enabled === true,
    graceDays: Number.isFinite(g) && g >= 0 ? g : DEFAULT_GRACE_DAYS,
    // When set, the project wait in minutes; it wins over graceDays.
    graceMinutes: Number.isFinite(gm) && gm >= 0 ? gm : null,
    // Section 5: the channels the project rule covers ([] = every channel) and whether the
    // covers of deleted videos go too (section 6).
    platforms: Array.isArray(c.platforms) ? c.platforms.filter((x) => typeof x === 'string') : [],
    covers: c.covers === true,
  };
}

// Section 5.2: what one post asks for its local media once it is done.
// { ask: 'keep'|'delete'|null, via: 'post-override'|'project-rule'|'all-done-run'|null }
export function postAsk(post, cfg = cleanupConfig(), { allDone = false } = {}) {
  const m = post && post.mediaAfterPost;
  if (m === 'keep') return { ask: 'keep', via: 'post-override' };
  if (m === 'delete') return { ask: 'delete', via: 'post-override' };
  const platforms = Array.isArray(post?.platforms) ? post.platforms : [];
  if (cfg.enabled && (!cfg.platforms.length || platforms.some((p) => cfg.platforms.includes(p)))) return { ask: 'delete', via: 'project-rule' };
  if (allDone) return { ask: 'delete', via: 'all-done-run' };
  return { ask: null, via: null };
}
const VIA_RANK = { 'post-override': 0, 'project-rule': 1, 'all-done-run': 2 };

// ---------- reading every plan + trash file of a root ----------

// Every plan-ish JSON under <root>/data/plans (post-plan.json files and their *.trash.json
// siblings, at any depth up to 4), plus whatever the manifest lists elsewhere. Returns
// { files: [{ abs, kind:'plan'|'trash', folder, rows:[{ post, trashedAt }] }], errors: [] }.
// A file that exists but cannot be parsed is an ERROR, never an empty plan.
export function readPlanFiles(root) {
  const plansDir = path.join(root, 'data', 'plans');
  const found = new Set();
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(abs, depth + 1); continue; }
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      if (e.name === 'post-plan.json' || e.name.endsWith('.trash.json') || e.name.endsWith('-plan.json')) found.add(abs);
    }
  };
  walk(plansDir, 0);
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(plansDir, 'active-plans.json'), 'utf8'));
    for (const e of manifest.plans || []) {
      if (!e || typeof e.path !== 'string') continue;
      const abs = path.resolve(root, e.path);
      if (fs.existsSync(abs)) {
        found.add(abs);
        const trash = path.join(path.dirname(abs), `${path.basename(abs, '.json')}.trash.json`);
        if (fs.existsSync(trash)) found.add(trash);
      }
    }
  } catch { /* no manifest: the directory walk above is the whole store */ }
  const files = [];
  const errors = [];
  for (const abs of [...found].sort()) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (err) {
      errors.push({ file: abs, error: err.message });
      continue;
    }
    if (abs.endsWith('.trash.json')) {
      const entries = Array.isArray(doc?.entries) ? doc.entries : [];
      files.push({ abs, kind: 'trash', folder: '', campaign: doc?.campaign || path.basename(path.dirname(abs)), rows: entries.filter((e) => e && e.post).map((e) => ({ post: e.post, trashedAt: e.trashedAt || null })) });
    } else if (Array.isArray(doc?.posts)) {
      files.push({ abs, kind: 'plan', folder: typeof doc.folder === 'string' ? doc.folder : '', campaign: path.basename(path.dirname(abs)), rows: doc.posts.filter((p) => p && typeof p === 'object').map((post) => ({ post, trashedAt: null })) });
    }
  }
  return { files, errors };
}

// Every string a post carries that could name a file: { basenames:Set, absolutes:Set }.
export function postFileStrings(post) {
  const basenames = new Set();
  const absolutes = new Set();
  const visit = (v, key, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') {
      if (SKIP_KEYS.has(key) || v.length > 2048 || !MEDIA_STRING.test(v)) return;
      const clean = v.replace(/[?#].*$/, '');
      const base = clean.split(/[/\\]/).pop();
      if (base) basenames.add(base);
      if (path.isAbsolute(clean)) absolutes.add(path.resolve(clean));
      return;
    }
    if (Array.isArray(v)) { for (const x of v) visit(x, key, depth + 1); return; }
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, k, depth + 1);
  };
  visit(post, '', 0);
  return { basenames, absolutes };
}

// ---------- classifying a post ----------

const ts = (v) => {
  const n = Date.parse(v || '');
  return Number.isFinite(n) ? n : null;
};

// Is a natively scheduled post fully handed off to a lane that holds the bytes?
function handedOff(post) {
  if (post.status !== 'scheduled') return false;
  const platforms = Array.isArray(post.platforms) ? post.platforms : [];
  if (!platforms.length) return false;
  if (storyLanesFor(post).length) return false;
  return platforms.every((p) => NATIVE_UPLOAD_LANES[p] && post[NATIVE_UPLOAD_LANES[p]]);
}

// { state: 'needs'|'done'|'handed-off'|'unknown-time', at, why }
export function classifyPost(post, { trashedAt = null } = {}) {
  if (trashedAt) {
    const at = ts(trashedAt);
    return at === null ? { state: 'unknown-time', at: null, why: 'deleted' } : { state: 'done', at, why: 'deleted' };
  }
  if (post.status === 'posted') {
    const owed = storyLanesFor(post).filter((l) => !post[STORY_ID_FIELDS[l]]);
    if (owed.length) return { state: 'needs', at: null, why: 'story-pending' };
    const at = ts(post.postedAt) ?? ts(post.scheduledAt);
    return at === null ? { state: 'unknown-time', at: null, why: 'posted' } : { state: 'done', at, why: 'posted' };
  }
  if (post.approval === 'rejected') {
    const at = ts(post.approvalAt) ?? ts(post.scheduledAt);
    return at === null ? { state: 'unknown-time', at: null, why: 'rejected' } : { state: 'done', at, why: 'rejected' };
  }
  if (handedOff(post)) return { state: 'handed-off', at: null, why: 'scheduled-native' };
  return { state: 'needs', at: null, why: post.status || 'planned' };
}

// ---------- the cleanup plan ----------

function realOrNull(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

// Every video file in the brand's data/media (recursive, symlinks skipped).
function candidateVideos(mediaDir) {
  const out = [];
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (depth < 4) walk(abs, depth + 1); continue; }
      if (e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  walk(mediaDir, 0);
  return out;
}

// The roots of the OTHER brands on this install (their posts count only by absolute path).
function otherRoots(root) {
  const reg = readRegistry();
  const ids = reg && Array.isArray(reg.clients) ? reg.clients.map((c) => c && c.id).filter((id) => typeof id === 'string') : [];
  const out = [];
  for (const id of ids) {
    try {
      const r = clientRoot(id);
      if (path.resolve(r) !== path.resolve(root)) out.push(r);
    } catch { /* malformed registry id: no root to read */ }
  }
  return out;
}

const fmtPost = (r) => `${r.campaign}/${r.postId}`;

// The full decision for the ACTIVE brand. Pure read. Returns
// { ok, aborted?, deletable[], kept[], bytesDeletable, graceDays, errors[] }.
export function planCleanup({ now = Date.now(), graceDays, root = activeRoot(), config = cleanupConfig(), allDone = false } = {}) {
  const explicitGrace = graceDays !== undefined;
  if (graceDays === undefined) graceDays = config.graceDays;
  const cfg = { ...config, graceDays };
  // An explicit graceDays argument wins; otherwise the project's graceMinutes, then its graceDays.
  const graceMs = explicitGrace || config.graceMinutes === null || config.graceMinutes === undefined
    ? Math.max(0, Number(graceDays) || 0) * DAY_MS
    : config.graceMinutes * MINUTE_MS;
  const refOf = (campaign, post, trashedAt, own) => {
    const { ask, via } = own ? postAsk(post, cfg, { allDone }) : { ask: post.mediaAfterPost === 'keep' ? 'keep' : null, via: post.mediaAfterPost === 'keep' ? 'post-override' : null };
    return {
      campaign, postId: post.id || '?', cls: classifyPost(post, { trashedAt }), ask, via,
      graceMs: Number.isInteger(post.mediaGraceDays) && post.mediaGraceDays >= 0 ? post.mediaGraceDays * DAY_MS : graceMs,
      plannedAt: ts(post.scheduledAt), platforms: Array.isArray(post.platforms) ? post.platforms : [],
    };
  };
  // basename -> refs that name the file as a post's cover and nothing else (section 6)
  const coverOnly = new Map();
  const mediaDir = path.join(root, 'data', 'media');
  const mediaReal = realOrNull(mediaDir);
  const own = readPlanFiles(root);
  const errors = [...own.errors];
  // basename -> [{ campaign, postId, cls }]
  const byBase = new Map();
  const add = (map, key, ref) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(ref);
  };
  for (const f of own.files) {
    for (const { post, trashedAt } of f.rows) {
      const ref = refOf(f.campaign, post, trashedAt, true);
      const { cover, ...rest } = post;
      const media = postFileStrings(rest).basenames;
      ref.videos = [...media].filter((b) => VIDEO_EXTS.has(path.extname(b).toLowerCase()));
      for (const b of media) add(byBase, b, ref);
      for (const b of postFileStrings({ cover }).basenames) {
        if (media.has(b)) continue;
        add(byBase, b, ref);
        add(coverOnly, b, ref);
      }
    }
  }
  // Other brands: only an absolute path into THIS brand's media counts.
  const byAbs = new Map();
  for (const r of otherRoots(root)) {
    const other = readPlanFiles(r);
    errors.push(...other.errors);
    for (const f of other.files) {
      for (const { post, trashedAt } of f.rows) {
        const ref = refOf(`${path.basename(r)}:${f.campaign}`, post, trashedAt, false);
        for (const a of postFileStrings(post).absolutes) add(byAbs, a, ref);
      }
    }
  }
  if (errors.length) {
    return { ok: false, aborted: true, reason: 'unreadable_plan', errors, deletable: [], kept: [], bytesDeletable: 0, graceDays };
  }
  const deletable = [];
  const kept = [];
  if (!mediaReal) return { ok: true, deletable, kept, bytesDeletable: 0, graceDays, errors };
  const refsFor = (abs, real) => [...(byBase.get(path.basename(abs)) || []), ...(byAbs.get(path.resolve(abs)) || []), ...(real !== abs ? byAbs.get(real) || [] : [])];
  for (const abs of candidateVideos(mediaDir)) {
    const real = realOrNull(abs);
    if (!real || !real.startsWith(mediaReal + path.sep)) continue; // never outside the brand's media
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    const row = { file: path.relative(mediaDir, abs), path: abs, bytes: st.size };
    const refs = refsFor(abs, real);
    const d = decideFile(refs, st, now);
    if (d.deletable) deletable.push({ ...row, ...d.fields, _refs: refs });
    else kept.push({ ...row, ...d.fields, _refs: refs });
  }
  // Section 6: covers go with their videos, in the same run, never an image a post uses as media.
  if (cfg.covers) {
    const going = new Set(deletable.map((x) => path.basename(x.path)));
    const coverRows = [];
    const seen = new Set(deletable.map((x) => x.path).concat(kept.map((x) => x.path)));
    const consider = (abs, why, from = null) => {
      if (seen.has(abs)) return;
      seen.add(abs);
      const real = realOrNull(abs);
      if (!real || !real.startsWith(mediaReal + path.sep)) return;
      let st;
      try { st = fs.lstatSync(abs); } catch { return; }
      if (!st.isFile()) return;
      const b = path.basename(abs);
      const refs = refsFor(abs, real);
      const viaCover = coverOnly.get(b) || [];
      // Any reference that is not "the cover of a post" (media of a post, another brand's path) keeps it.
      if (refs.length !== viaCover.length) return;
      // Every post whose cover it is must lose all its videos in this same run.
      if (viaCover.some((r) => !r.videos.length || r.videos.some((v) => !going.has(v)))) return;
      const d = decideFile(refs, st, now, { sibling: why === 'sibling' });
      if (!d.deletable) return;
      const via = from ? { allowedBy: from.allowedBy, allowedByPosts: from.allowedByPosts, posts: from.posts } : {};
      coverRows.push({ file: path.relative(mediaDir, abs), path: abs, bytes: st.size, ...d.fields, ...via, cover: true });
    };
    for (const x of deletable) {
      const stem = x.path.replace(/\.[^./\\]+$/, '');
      for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) consider(stem + ext, 'sibling', x);
    }
    for (const [b, refs] of coverOnly) {
      if (!refs.some((r) => r.videos.some((v) => going.has(v)))) continue;
      for (const x of candidateImages(mediaDir, b)) consider(x, 'cover');
    }
    deletable.push(...coverRows);
  }
  deletable.sort((a, b) => b.bytes - a.bytes);
  kept.sort((a, b) => a.reason.localeCompare(b.reason) || b.bytes - a.bytes);
  return { ok: true, deletable, kept, bytesDeletable: deletable.reduce((s, d) => s + d.bytes, 0), graceDays, errors };
}

// Every image under data/media whose basename is b (a cover named by basename can sit in a subfolder).
function candidateImages(mediaDir, b) {
  const out = [];
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(abs, depth + 1); continue; }
      if (e.isFile() && e.name === b) out.push(abs);
    }
  };
  walk(mediaDir, 0);
  return out;
}

const listPosts = (rs) => `${rs.slice(0, 5).map(fmtPost).join(', ')}${rs.length > 5 ? ` and ${rs.length - 5} more` : ''}`;

// Sections 2 and 5.3 for one file. Returns { deletable, fields } where fields is the report row
// minus file/path/bytes, plus `estimate` (when it would go, or null) for the post fate read.
// A render sibling (a cover image next to its video) has no references of its own: it follows
// its video, which was already decided deletable.
function decideFile(refs, st, now, { sibling = false } = {}) {
  if (!refs.length && !sibling) return { deletable: false, fields: { reason: 'unreferenced', detail: 'no post references this file' } };
  const keepers = refs.filter((r) => r.ask === 'keep');
  if (keepers.length) {
    return { deletable: false, fields: { reason: 'pinned-by-post', detail: `kept by ${listPosts(keepers)}`, posts: keepers.map(fmtPost) } };
  }
  const askers = refs.filter((r) => r.ask === 'delete');
  // When it would go: every referencing post done (or planned) plus its own grace.
  const until = (r) => {
    const at = r.cls.state === 'done' ? r.cls.at : r.cls.state === 'needs' ? r.plannedAt : null;
    return at === null ? null : at + r.graceMs;
  };
  const timed = refs.filter((r) => r.cls.state !== 'handed-off').map(until);
  const estimate = askers.length && timed.every((t) => t !== null) ? Math.max(now, ...timed, st.mtimeMs + Math.max(0, ...refs.map((r) => r.graceMs))) : null;
  const base = { estimate: estimate === null ? null : new Date(estimate).toISOString(), asked: askers.length > 0 };
  const needs = refs.filter((r) => r.cls.state === 'needs');
  if (needs.length) return { deletable: false, fields: { ...base, reason: 'needed', detail: `still needed by ${listPosts(needs)}`, posts: needs.map(fmtPost) } };
  const unknown = refs.filter((r) => r.cls.state === 'unknown-time');
  if (unknown.length) return { deletable: false, fields: { ...base, reason: 'no-time', detail: `${unknown.map(fmtPost).join(', ')} has no posted or decided time`, posts: unknown.map(fmtPost) } };
  if (!askers.length && !sibling) return { deletable: false, fields: { reason: 'no-delete-rule', detail: 'no post and no project rule asks to delete it', posts: refs.map(fmtPost) } };
  const done = refs.filter((r) => r.cls.state === 'done');
  const lastUntil = done.length ? Math.max(...done.map((r) => r.cls.at + r.graceMs)) : null;
  if (lastUntil !== null && lastUntil > now) {
    const lastDone = Math.max(...done.map((r) => r.cls.at));
    return { deletable: false, fields: { ...base, reason: 'in-grace', detail: `last post done ${new Date(lastDone).toISOString()}`, until: new Date(lastUntil).toISOString() } };
  }
  const longest = refs.length ? Math.max(...refs.map((r) => r.graceMs)) : 0;
  if (st.mtimeMs + longest > now) {
    return { deletable: false, fields: { ...base, reason: 'recently-changed', detail: `file changed ${new Date(st.mtimeMs).toISOString()}`, until: new Date(st.mtimeMs + longest).toISOString() } };
  }
  const top = askers.length ? askers.reduce((a, r) => (VIA_RANK[r.via] < VIA_RANK[a.via] ? r : a)).via : 'post-override';
  return {
    deletable: true,
    fields: {
      posts: refs.map((r) => `${fmtPost(r)} (${r.cls.why})`),
      allowedBy: top,
      allowedByPosts: askers.filter((r) => r.via === top).map(fmtPost),
    },
  };
}

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

// Delete what planCleanup proves deletable. Re-checks each file right before the unlink
// (still a regular file, same size) and keeps its sha256 in state.fileHashes.
function deleteFiles(deletable, actor) {
  const deleted = [];
  const failed = [];
  const state = loadState();
  for (const d of deletable) {
    try {
      const st = fs.lstatSync(d.path);
      if (!st.isFile() || st.size !== d.bytes) { failed.push({ file: d.file, error: 'changed since the check' }); continue; }
      fs.unlinkSync(d.path);
      if (state.assets && state.assets[d.path]) delete state.assets[d.path];
      state.mediaDeleted = { ...(state.mediaDeleted || {}), [d.file]: new Date().toISOString() };
      deleted.push({ file: d.file, bytes: d.bytes, sha256: state.fileHashes?.[d.path]?.sha256 || null, allowedBy: d.allowedBy || null, ...(d.cover ? { cover: true } : {}) });
    } catch (err) {
      failed.push({ file: d.file, error: err.message });
    }
  }
  const bytesFreed = deleted.reduce((s, d) => s + d.bytes, 0);
  // Keep the deleted-file record bounded (newest 2000): the post fate read says "deleted on".
  if (state.mediaDeleted) {
    const keep = Object.entries(state.mediaDeleted).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 2000);
    state.mediaDeleted = Object.fromEntries(keep);
  }
  if (deleted.length) {
    markProbeCacheChanged();
    saveState();
    appendActivity({
      campaign: null, postId: null, platform: null, action: 'media-cleanup', ok: true, errorCode: null,
      errorMessage: `Freed ${mb(bytesFreed)}: ${deleted.map((d) => `${d.file} (${mb(d.bytes)})`).join(', ')}`,
      lateMin: null, actor, bytesFreed, files: deleted.map((d) => ({ file: d.file, bytes: d.bytes, allowedBy: d.allowedBy || null, ...(d.cover ? { cover: true } : {}) })),
    });
    logLine('info', `media-cleanup: deleted ${deleted.length} file(s), freed ${mb(bytesFreed)}`);
  }
  return { deleted, failed, bytesFreed };
}

// ---------- the post fate (section 5.5) ----------

// What will happen to each post's local video: [{ campaign, postId, ok, mode, fate }] in the
// order asked, one plan run for all of them. fate = { state, at, by[], viaProject, file } with
// state deletes|keeps|held|waits|stays|gone|missing|none. Pure read.
export function mediaFates(keys, { now = Date.now(), root = activeRoot() } = {}) {
  const cfg = cleanupConfig();
  const own = readPlanFiles(root);
  const posts = new Map();
  for (const f of own.files) {
    if (f.kind !== 'plan') continue;
    for (const { post } of f.rows) posts.set(`${f.campaign}/${post.id}`, post);
  }
  const plan = planCleanup({ now, config: cfg, root });
  const rows = plan.ok ? [...plan.deletable.map((r) => ({ ...r, deletable: true })), ...plan.kept] : [];
  const deletedAt = loadState().mediaDeleted || {};
  const byRef = (r) => ({ campaign: r.campaign, postId: r.postId, platforms: r.platforms });
  return keys.map(({ campaign, postId }) => {
    const key = `${campaign}/${postId}`;
    const post = posts.get(key);
    if (!post) return { campaign, postId, ok: false, code: 'unknown_post', error: `unknown post ${postId} in ${campaign}` };
    const mode = post.mediaAfterPost === 'delete' || post.mediaAfterPost === 'keep' ? post.mediaAfterPost : null;
    const { ask, via } = postAsk(post, cfg);
    const viaProject = !mode && via === 'project-rule';
    const out = (state, extra = {}) => ({ campaign, postId, ok: true, mode, mediaGraceDays: Number.isInteger(post.mediaGraceDays) ? post.mediaGraceDays : null, fate: { state, at: null, by: [], viaProject, file: null, ...extra } });
    if (!plan.ok) return { campaign, postId, ok: false, code: 'manifest_error', error: 'a plan file could not be read' };
    const { cover, ...rest } = post;
    const videos = [...postFileStrings(rest).basenames].filter((b) => VIDEO_EXTS.has(path.extname(b).toLowerCase()));
    if (!videos.length) return out('none');
    const mine = rows.filter((r) => videos.includes(path.basename(r.path)) && (r._refs || []).some((x) => x.campaign === campaign && x.postId === postId));
    if (!mine.length) {
      const file = Object.keys(deletedAt).find((f) => videos.includes(path.basename(f)));
      return file ? out('gone', { at: deletedAt[file], file }) : out('missing', { file: videos[0] });
    }
    const r = mine.sort((a, b) => b.bytes - a.bytes)[0];
    const others = (r._refs || []).filter((x) => !(x.campaign === campaign && x.postId === postId));
    const file = r.file;
    if (r.deletable) return out('deletes', { at: new Date(now).toISOString(), file });
    switch (r.reason) {
      case 'pinned-by-post':
        return mode === 'keep' ? out('keeps', { file }) : out('held', { file, by: others.filter((x) => x.ask === 'keep').map(byRef) });
      case 'no-delete-rule':
        return out('stays', { file });
      case 'in-grace':
      case 'recently-changed':
        return out('deletes', { at: r.until, file });
      case 'needed': {
        if (!r.asked) return out('stays', { file });
        const waiting = others.filter((x) => x.cls.state === 'needs');
        return waiting.length ? out('waits', { at: r.estimate, file, by: waiting.map(byRef) }) : out('deletes', { at: r.estimate, file });
      }
      case 'no-time':
        return r.asked ? out('waits', { file, by: others.filter((x) => x.cls.state === 'unknown-time').map(byRef) }) : out('stays', { file });
      default:
        return out(ask === 'delete' ? 'waits' : 'stays', { file });
    }
  });
}

// ---------- self-heal ----------

// The extensions a restore may write (the media the cloud push uploads).
const RESTORE_EXTS = new Set([...VIDEO_EXTS, '.jpg', '.jpeg', '.png', '.webp', '.gif']);

// May the self-heal write abs? Only a media file strictly inside the brand's data/media, judged
// on the normalized path AND on the realpath of its nearest existing parent, so neither a '..'
// segment nor a symlinked directory can carry a write outside it.
export function restoreTargetOk(abs, mediaDir) {
  const norm = path.resolve(abs);
  if (!RESTORE_EXTS.has(path.extname(norm).toLowerCase())) return false;
  const rel = path.relative(path.resolve(mediaDir), norm);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const mediaReal = realOrNull(mediaDir);
  if (!mediaReal) return false;
  let parent = path.dirname(norm);
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
  const parentReal = realOrNull(parent);
  return Boolean(parentReal) && (parentReal === mediaReal || parentReal.startsWith(mediaReal + path.sep));
}

// Every not-done post of an ACTIVE campaign whose local media file is missing:
// [{ campaign, postId, scheduledAt, path, file }]. Mirrors resolveMediaPath (path wins, else
// folder + file; carousel items each the same way) and only targets paths inside data/.
export function findMissingMedia({ root = activeRoot() } = {}) {
  const plansDir = path.join(root, 'data', 'plans');
  const mediaDir = path.join(root, 'data', 'media');
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(plansDir, 'active-plans.json'), 'utf8')); } catch { return []; }
  const out = [];
  for (const e of manifest.plans || []) {
    if (!e || e.active === false || typeof e.path !== 'string') continue;
    let plan;
    try { plan = JSON.parse(fs.readFileSync(path.resolve(root, e.path), 'utf8')); } catch { continue; }
    const folder = typeof plan.folder === 'string' ? plan.folder : '';
    for (const post of plan.posts || []) {
      if (!post || ['text', 'poll', 'nostr-longform'].includes(post.type)) continue;
      if (classifyPost(post).state !== 'needs') continue;
      const refs = post.type === 'carousel' && Array.isArray(post.mediaItems) ? post.mediaItems : [post];
      for (const ref of refs) {
        if (!ref || (!ref.path && !ref.file)) continue;
        const cands = [];
        // path.resolve normalizes every candidate (a '..' segment can never survive into the
        // containment check below), exactly the anchoring resolveMediaPath uses.
        if (typeof ref.path === 'string' && ref.path) cands.push(path.resolve(root, ref.path));
        if (typeof ref.file === 'string' && ref.file) cands.push(path.resolve(root, folder, ref.file));
        if (cands.some((c) => fs.existsSync(c))) continue;
        const target = cands.find((c) => restoreTargetOk(c, mediaDir));
        if (!target) continue;
        out.push({ campaign: e.id, postId: post.id, scheduledAt: post.scheduledAt || null, path: target, file: path.relative(path.join(root, 'data', 'media'), target) });
      }
    }
  }
  return out;
}

// The sha256 the cloud stores a missing file under: its own fileHashes row, else the one
// sha every row with the same basename agrees on (the key can differ when a checkout moved).
export function knownSha(abs, state = loadState()) {
  const hashes = state.fileHashes || {};
  if (hashes[abs]?.sha256) return { sha256: hashes[abs].sha256, bytes: hashes[abs].bytes || null };
  const base = path.basename(abs);
  const shas = new Map();
  for (const [k, v] of Object.entries(hashes)) if (path.basename(k) === base && v?.sha256) shas.set(v.sha256, v.bytes || null);
  return shas.size === 1 ? { sha256: [...shas.keys()][0], bytes: [...shas.values()][0] } : null;
}

// Download a presigned url to a temp file beside abs, verify the sha256, rename into place
// only when abs is still missing. Throws on any mismatch; never leaves a partial file.
async function downloadVerified(url, abs, sha256, mediaDir) {
  if (!restoreTargetOk(abs, mediaDir)) throw Object.assign(new Error('restore target is outside data/media'), { reason: 'cloud-error' });
  const tmp = `${abs}.restore-${process.pid}-${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw Object.assign(new Error(`download HTTP ${res.status}`), { reason: 'cloud-error' });
  const hash = crypto.createHash('sha256');
  const tap = new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(res.body), tap, fs.createWriteStream(tmp, { flags: 'wx' }));
    const got = hash.digest('hex');
    if (got !== sha256) throw Object.assign(new Error(`sha256 mismatch (${got.slice(0, 12)})`), { reason: 'hash-mismatch' });
    if (fs.existsSync(abs)) { fs.rmSync(tmp, { force: true }); return false; }
    fs.renameSync(tmp, abs);
    return true;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

// Restore every missing file the cloud still holds. `fetchMedia(sha256)` resolves to
// { present, url, bytes } (lib/cloud-client.mjs fetchCloudMedia) and is injectable for tests.
// Records state.mediaHeal = { checkedAt, missing:[...still missing, with reason] }.
export async function healMissingMedia({ actor = 'scheduler', fetchMedia = null, root = activeRoot(), now = Date.now() } = {}) {
  const missing = findMissingMedia({ root });
  const restored = [];
  const still = [];
  if (missing.length) {
    const fetcher = fetchMedia || (await import('./cloud-client.mjs')).fetchCloudMedia;
    const byPath = new Map();
    for (const m of missing) {
      if (!byPath.has(m.path)) byPath.set(m.path, []);
      byPath.get(m.path).push(m);
    }
    for (const [abs, posts] of byPath) {
      const known = knownSha(abs);
      let reason = null;
      let detail = null;
      if (!known) reason = 'never-uploaded';
      else {
        try {
          const r = await fetcher(known.sha256);
          if (!r || r.present !== true || !r.url) reason = 'purged';
          // false = the file came back on its own while downloading: nothing to record.
          else if (!(await downloadVerified(r.url, abs, known.sha256, path.join(root, 'data', 'media')))) continue;
          else {
            const bytes = fs.statSync(abs).size;
            restored.push({ file: posts[0].file, bytes, sha256: known.sha256, posts: posts.map(fmtPost) });
            appendActivity({
              campaign: posts[0].campaign, postId: posts[0].postId, platform: null, action: 'media-restore', ok: true, errorCode: null,
              errorMessage: `Restored ${posts[0].file} (${mb(bytes)}) from the cloud for ${posts.map(fmtPost).join(', ')}`,
              lateMin: null, actor, bytes, file: posts[0].file,
            });
            logLine('info', `media-heal: restored ${posts[0].file} from the cloud (${mb(bytes)})`);
            continue;
          }
        } catch (err) {
          if (err.reason) reason = err.reason;
          else if (err.code === 'not_configured' || err.code === 'no_api_key') reason = 'no-cloud';
          else if (err.status === 404 || err.status === 405) reason = 'endpoint-missing';
          else reason = 'cloud-error';
          detail = err.code === 'network_error' ? describeFetchFailure(err) : err.message;
        }
      }
      for (const p of posts) still.push({ campaign: p.campaign, postId: p.postId, scheduledAt: p.scheduledAt, file: p.file, path: abs, reason, ...(detail ? { detail: String(detail).slice(0, 200) } : {}) });
    }
  }
  const state = loadState();
  state.mediaHeal = { checkedAt: new Date(now).toISOString(), missing: still };
  saveState();
  return { restored, missing: still };
}

// The still-missing rows pendpost_health raises, re-checked against the disk so a file the
// owner put back clears at once.
export function lostMedia(state = loadState()) {
  const rows = state.mediaHeal && Array.isArray(state.mediaHeal.missing) ? state.mediaHeal.missing : [];
  return rows.filter((r) => r && r.path && !fs.existsSync(r.path));
}

// ---------- the verb + the sweeps ----------

// media_cleanup { dryRun = true, actor }. A dry run reports; a run heals first, then deletes.
// Works whether or not posting.mediaCleanup.enabled is on.
export async function mediaCleanup({ dryRun = true, allDone = false, actor, fetchMedia = null, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return errorBody('invalid_input', 'actor is required');
  if (dryRun !== true && dryRun !== false) return errorBody('invalid_input', 'dryRun must be a boolean');
  if (allDone !== true && allDone !== false) return errorBody('invalid_input', 'allDone must be a boolean');
  const cfg = cleanupConfig();
  const clientId = boundClientId() || activeClientId();
  let heal = null;
  if (!dryRun) heal = await healMissingMedia({ actor: actor.trim(), fetchMedia, now });
  const plan = planCleanup({ now, config: cfg, allDone });
  const missing = heal ? heal.missing : findMissingMedia().map((m) => ({ ...m, sha256Known: Boolean(knownSha(m.path)) }));
  const base = { clientId, dryRun, allDone, enabled: cfg.enabled, graceDays: cfg.graceDays, graceMinutes: cfg.graceMinutes, platforms: cfg.platforms, covers: cfg.covers, missing, ...(heal ? { restored: heal.restored } : {}) };
  if (!plan.ok) return errorBody('manifest_error', `nothing deleted: a plan file could not be read, so a reference could be hidden (${plan.errors.map((e) => `${e.file}: ${e.error}`).join('; ')})`, { errors: plan.errors });
  const strip = ({ estimate, asked, _refs, ...r }) => r;
  const out = { ...base, ok: true, bytesDeletable: plan.bytesDeletable, deletable: plan.deletable.map(strip), kept: plan.kept.map(strip) };
  if (dryRun) return out;
  const { deleted, failed, bytesFreed } = deleteFiles(plan.deletable, actor.trim());
  const state = loadState();
  state.mediaCleanup = { lastRunAt: new Date(now).toISOString(), lastFreed: bytesFreed, lastDeleted: deleted.length };
  saveState();
  return { ...out, deleted, failed, bytesFreed };
}

// Scheduler hooks (lib/scheduler.mjs tick, inside the per-client scope). Both are fail-soft.
export async function mediaHealSweep({ now = Date.now() } = {}) {
  try {
    const last = Date.parse(loadState().mediaHeal?.checkedAt || 0) || 0;
    if (now - last < HEAL_EVERY_MS) return null;
    return await healMissingMedia({ now });
  } catch (err) {
    logLine('warn', `media-heal sweep failed: ${err.message}`);
    return null;
  }
}

export async function mediaCleanupSweep({ now = Date.now() } = {}) {
  try {
    // Section 5.4: runs for every project; with no post and no project rule asking delete it
    // deletes nothing. Its heal half is mediaHealSweep's job, so a quiet project costs one read.
    const last = Date.parse(loadState().mediaCleanup?.lastRunAt || 0) || 0;
    if (now - last < CLEANUP_EVERY_MS) return null;
    return await mediaCleanup({ dryRun: false, actor: 'scheduler', now });
  } catch (err) {
    logLine('warn', `media-cleanup sweep failed: ${err.message}`);
    return null;
  }
}
