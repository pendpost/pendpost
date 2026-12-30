// project-copy.mjs - what a download (lib/export.mjs) and a backup (lib/backup.mjs) may contain.
//
// This is a list of what goes IN, field by field. Nothing is copied because nobody thought of leaving
// it out: a new secret file, a new raw platform answer on a post or a new setting stays outside until
// somebody adds it here. Not in the list, on purpose: .env, the owner's Telegram chat, reviewers and
// their links, the signing key, browser profiles, transcripts, Radar finds, what a platform answered,
// and every setting that lets pendpost act on its own.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import {
  ALL_PLATFORM_ID_FIELDS, POST_CONTENT_FIELDS, loadManifest, postContentHash, resolveMediaPath,
} from './plans.mjs';
import { loadState } from './state.mjs';
import { numbersToCopy } from './numbers-store.mjs';
import { followersToCopy } from './followers.mjs';
import { pendingLane } from './publish-hold.mjs';
import { getPosting, postingConfigError } from './config.mjs';

export const MEDIA_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.avif', '.pdf', '.srt', '.vtt']);

const POST_FIELDS = [
  'id', 'status', 'executionMode', 'createdBy', 'createdAt', 'scheduledAt', 'approval', 'approvalBy', 'approvalAt', 'approvalNote',
  'editedSinceApproval', 'approvedContentHash', 'legacyBaselineHash', 'rejectedContentHash', 'approvedBetas', 'postedAt', 'externalUrl', 'publishedVia',
  'manualCompletions', 'igStoryId', 'fbStoryId', 'redditPermalink', 'demo', 'origin', 'audience', 'mediaAfterPost', 'mediaGraceDays',
  'imported', 'title', 'file', 'path', 'mediaItems', 'captionPath', 'captionLang', 'hashtags',
];
const PLAN_FIELDS = ['campaign', 'name', 'title', 'note', 'timezone', 'folder', 'demo'];
const POSTING_FIELDS = [
  'defaultLink', 'utm', 'hashtagPresets', 'defaultTimezone', 'locale', 'contentLanguage', 'platforms', 'skippedPlatforms', 'publicMediaBaseUrl',
  'approvalExpiryHours', 'slotSlipMinutes', 'overdueGraceSeconds', 'demoLiveGuard', 'waitForConnect', 'reelsAlsoStory', 'lateApproval', 'igNameRefused',
  'preflightLeadMinutes', 'youtube', 'planner', 'bulk', 'report',
];
const RADAR_FIELDS = ['enabled', 'competitorsDefault', 'replyVoiceDefault', 'blockedDomains', 'ownHandles', 'ambiguousTerms', 'queries', 'dailyAt', 'dailyTarget', 'lookbackDays', 'geo', 'brand', 'watchlist'];
const ACTIVITY_FIELDS = ['ts', 'campaign', 'postId', 'platform', 'action', 'ok', 'lateMin', 'actor'];
const VERIFY_FIELDS = ['state', 'permalink'];

const pick = (o, fields) => Object.fromEntries(fields.filter((f) => o && o[f] !== undefined).map((f) => [f, o[f]]));
// Error codes are short machine words. Anything longer is a sentence from somewhere else.
// A token is one word too: long parts that mix letters and digits stay outside.
const code = (c) => (typeof c === 'number' || (typeof c === 'string' && /^[\w.-]{1,60}$/.test(c) && c.split(/[_.-]/).every((x) => x.length <= 24 && !(x.length > 8 && /\d/.test(x) && /[a-z]/i.test(x)))) ? c : null);

export function pickPost(post) {
  const out = pick(post, [...new Set([...POST_FIELDS, ...POST_CONTENT_FIELDS, ...ALL_PLATFORM_ID_FIELDS])]);
  for (const k of ['origin', 'manualCompletions', 'approvalNote']) if (out[k] !== undefined) out[k] = scrub(out[k]);
  if (post.liDocument) out.liDocument = pick(post.liDocument, ['path', 'title', 'pages', 'bytes', 'sha256']);
  if (post.cover?.path) out.cover = pick(post.cover, ['path', 'source', 'atMs', 'updatedAt']);
  if (Array.isArray(post.attempts)) {
    out.attempts = post.attempts.map((a) => ({ ...pick(a, ['ts', 'platform', 'action', 'ok', 'lateMin', 'actor']), ...(a?.ok === false ? { errorCode: code(a.errorCode) } : {}) }));
  }
  const v = post.verify?.platforms;
  if (v && typeof v === 'object') out.verify = { platforms: Object.fromEntries(Object.entries(v).map(([p, x]) => [p, pick(x, VERIFY_FIELDS)])) };
  if (post.publishHold) out.publishHold = { ...pick(post.publishHold, ['at', 'lane']), code: code(post.publishHold.code), message: null };
  // A publish that was on its way when the copy was made: nobody knows how it ended.
  if (pendingLane(post)) out.unfinished = true;
  return out;
}

export const pickPlan = (plan) => ({ ...pick(plan, PLAN_FIELDS), posts: (Array.isArray(plan.posts) ? plan.posts : []).map(pickPost) });
export const pickActivity = (a) => ({ ...pick(a, ACTIVITY_FIELDS), ...(a.errorCode != null ? { errorCode: code(a.errorCode) } : {}) });
export function pickPosting(posting) {
  const out = pick(posting, POSTING_FIELDS);
  if (posting?.review?.required !== undefined) out.review = { required: posting.review.required };
  if (posting?.radar) out.radar = pick(posting.radar, RADAR_FIELDS);
  return scrub(out);
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };
// A url may carry a name and a password, a free text a review link (lib/reviewers.mjs: 22 random
// characters at the end, so an ordinary page under /review/ stays). Neither goes in, at any depth.
const PRIVATE_KEY = /token|secret|passw|cookie|credential|authorization|api_?key|chat_?id|private_?key/i;
const plainText = (s) => s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/gi, '$1').replace(/https?:\/\/\S*\/review\/(?=[\w-]*[A-Z\d])[\w-]{22}(?![\w-])\S*/g, '');
export function scrub(v) {
  if (typeof v === 'string') return plainText(v);
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !PRIVATE_KEY.test(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
}

const isMedia = (f) => MEDIA_EXT.has(path.extname(f).toLowerCase());

function walk(dir, out = []) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    if (e.name.startsWith('.')) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (e.isFile() && isMedia(f)) out.push(f);
  }
  return out;
}

// The project in scope, read into one object. Throws when a plan cannot be read: a copy that silently
// lacks a campaign is worse than none. `media`: [{ rel, abs, bytes }]; `missing`: names of files a post
// still points to and the disk no longer has.
export function snapshotProject(entry = {}) {
  const root = activeRoot();
  const { plans, error } = loadManifest();
  if (error) throw new Error('plans unreadable');
  // Broken settings read as defaults: a copy of those would lose the real ones without a word.
  if (postingConfigError()) throw new Error('settings unreadable');
  const real = (() => { try { return fs.realpathSync(root); } catch { return root; } })();
  const media = new Map();
  const missing = new Set();
  const addFile = (abs) => {
    if (!isMedia(abs)) return null;
    let st; let target;
    try { target = fs.realpathSync(abs); st = fs.statSync(target); } catch { return null; }
    if (!st.isFile() || !isMedia(target)) return null;
    let rel = path.relative(root, path.resolve(root, abs));
    if (rel.startsWith('..') || path.isAbsolute(rel)) rel = path.relative(real, target);
    // Outside the project (a post may name any file of this computer): it gets a place inside.
    if (rel.startsWith('..') || path.isAbsolute(rel)) rel = path.join('data', 'media', 'linked', `${Buffer.from(target).toString('base64url').slice(-12)}-${path.basename(target)}`);
    rel = rel.split(path.sep).join('/');
    media.set(rel, { rel, abs: target, bytes: st.size });
    return rel;
  };
  const campaigns = plans.map((p) => {
    const plan = readJson(path.resolve(root, p.path));
    if (!plan) throw new Error('a plan is missing');
    const copy = pickPlan(plan);
    copy.posts.forEach((c, i) => {
      const post = plan.posts[i];
      const same = c.approvedContentHash && c.approvedContentHash === postContentHash(post);
      const take = (ref, set) => {
        if (!ref || (!ref.path && !ref.file)) return;
        const abs = resolveMediaPath(plan, ref);
        const rel = abs ? addFile(abs) : null;
        if (!rel) { missing.add(path.basename(String(ref.path || ref.file))); return; }
        // An absolute path, or one that leaves the project, means nothing on another computer.
        const asked = ref.path && path.resolve(root, ref.path) === abs ? ref.path : path.join(plan.folder || '', ref.file || '');
        if (path.isAbsolute(asked) || path.posix.normalize(asked.split(path.sep).join('/')) !== rel) set(rel);
        const cover = abs.replace(/\.(mp4|mov)$/i, '.jpg');
        if (cover !== abs && fs.existsSync(cover)) addFile(cover);
      };
      // A tag names its picture by file, so it follows a file that gets another name.
      const renamed = new Map();
      const moved = (ref, rel) => { const was = path.basename(String(ref.path || ref.file)); if (was !== path.basename(rel)) renamed.set(was, path.basename(rel)); };
      take(post, (rel) => { c.path = rel; moved(post, rel); });
      if (Array.isArray(post.mediaItems)) c.mediaItems = post.mediaItems.map((it) => { const o = pick(it, ['file', 'path', 'altText', 'alt']); take(it, (rel) => { o.path = rel; moved(it, rel); }); return o; });
      if (renamed.size && c.igPeople?.tags) c.igPeople = { ...c.igPeople, tags: c.igPeople.tags.map((x) => (renamed.has(x.file) ? { ...x, file: renamed.get(x.file) } : x)) };
      if (post.cover?.path) take({ path: post.cover.path }, (rel) => { c.cover.path = rel; });
      if (post.liDocument?.path) take({ path: post.liDocument.path }, (rel) => { c.liDocument.path = rel; });
      if (post.captionPath) take({ path: post.captionPath }, (rel) => { c.captionPath = rel; });
      // The same content at another place on the disk is still the content the owner approved.
      if (same) c.approvedContentHash = postContentHash(c);
    });
    return { id: p.id, active: p.active !== false, demo: p.demo === true || undefined, plan: copy };
  });
  for (const f of [...walk(path.join(root, 'data', 'media')), ...walk(path.join(root, 'data', 'captions'))]) addFile(f);
  if (entry.logo?.path) { const f = path.resolve(root, 'data', 'media', entry.logo.path); addFile(fs.existsSync(f) ? f : path.resolve(root, entry.logo.path)); }
  return {
    project: { id: entry.id || 'default', ...pick(entry, ['displayName', 'timezone', 'accent']), ...(entry.logo?.path ? { logo: { path: entry.logo.path } } : {}) },
    posting: pickPosting(getPosting()),
    rules: scrub(readJson(path.join(root, 'rules.json'))),
    savedTexts: scrub(readJson(path.join(root, 'data', 'saved-texts.json'))),
    // The numbers of day 3 and 7 and what came in per day: no network gives them a second time.
    numbers: numbersToCopy(),
    // Nor the followers of an earlier day.
    followers: followersToCopy(),
    campaigns,
    activity: (loadState().activity || []).map(pickActivity),
    media: [...media.values()],
    missing: [...missing].sort(),
  };
}

// The networks a project posts to, for "connect these again".
export const lanesOf = (snap) => [...new Set(snap.campaigns.flatMap((c) => c.plan.posts.flatMap((p) => p.platforms || [])))];
