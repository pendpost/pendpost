#!/usr/bin/env node
/**
 * wordpress-social.mjs - direct WordPress publishing via the REST API.
 *
 * Sibling of scripts/telegram-social.mjs / reddit-social.mjs: the same zero-dep,
 * plan-driven, publish-straight-from-the-local-render pattern - but this is the
 * first LONG-FORM lane: a plan entry maps to a full blog post (title + body +
 * excerpt + tags + featured image), not a short caption.
 *
 * Works against any SELF-HOSTED WordPress (>= 5.6) and wordpress.com sites - both
 * ship Application Passwords + the wp/v2 REST API out of the box. The REST API
 * must be enabled (it is by default; some security plugins turn it off, which
 * surfaces here as a 404 on /wp-json).
 *
 * NATIVE SCHEDULING (owner decision 2026-07-05, reversing the earlier
 * publish-at-due-time choice): `schedule` creates the post ahead of its due time
 * with status 'future' + date_gmt, so WordPress's own scheduler (wp-cron)
 * publishes it even when this machine is off - the same survives-power-off model
 * as yt-social.mjs. The plan stays the source of truth via a full reconcile
 * story: the post KEEPS ITS ID across the future->publish transition (like a
 * YouTube publishAt video, unlike a Mastodon queue entry), so it is findable,
 * verifiable (GET /posts/<id> reports 'future' vs 'publish') and cancellable
 * (`delete --id`; lib/writes.mjs nativeHandoff drives that on unschedule/
 * reschedule/edit). wp-cron only fires on site traffic, so a low-traffic site
 * can leave a post 'future' PAST its date - verify reads that back as
 * 'future-overdue' and the scheduler's wordpress-release lane flips it live
 * (`release`, a one-field status update - the exact yt private-overdue model).
 * `publish-due` is kept for manual/late runs - `schedule` falls back to the same
 * immediate publish when an entry is already past due.
 *
 * AUTH - an Application Password, no browser OAuth:
 *   WORDPRESS_SITE_URL      the site root, e.g. https://blog.example.com
 *                           (a trailing slash is tolerated - normalized away).
 *   WORDPRESS_USERNAME      the WP username the password was minted for.
 *   WORDPRESS_APP_PASSWORD  minted under Users -> Profile -> Application
 *                           Passwords in wp-admin. Long-lived until revoked, so
 *                           `refresh` is a no-op. Sent as HTTP Basic
 *                           (base64 of "username:appPassword") on EVERY request.
 * The user needs a role that may publish_posts (Author/Editor/Administrator);
 * `connect`/`auth` validates exactly that (GET /users/me) and writes nothing.
 *
 * CONTENT - the long-form mapping (raw plan post fields):
 *   post.title    REQUIRED - the article title. A due entry without one is
 *                 warn-skipped (a blog post cannot exist untitled).
 *   post.body     the article body in MARKDOWN (falls back to post.caption),
 *                 converted to HTML by lib/markdown.mjs - a deliberately small
 *                 subset (headings, emphasis, links, lists, code, blockquotes);
 *                 anything fancier is authored as literal HTML in the body.
 *   post.excerpt  optional hand-written excerpt (omitted -> WP auto-generates).
 *   post.tags     a comma-separated string ("launch, changelog"); each name is
 *                 resolved to an existing tag id (case-insensitive, entity-
 *                 decoded) or created on the fly - race-safe via term_exists.
 *   media         the post's local IMAGE (jpg/jpeg/png/webp/gif) uploads to
 *                 /media and becomes the featured image; a video cannot be a
 *                 WordPress featured image and is skipped with an [info] note.
 * The public permalink comes back on the created post's `link` field - it is
 * logged on publish and surfaced through verify.
 *
 * SEO metadata (spec 13, rich long-form metadata):
 *   post.wpCategories    comma-separated CATEGORY names ("News, Guides") - a
 *                        distinct WordPress taxonomy from tags. Each name is
 *                        resolved/created like a tag (resolveCategoryIds), but
 *                        UNLIKE a tag a create failure is NON-fatal: it soft-
 *                        warns, pushes a {action:'set-seo', ok:false} result
 *                        row, and the post publishes without that one category.
 *   post.metaTitle       optional SEO meta title -> Yoast's _yoast_wpseo_title.
 *   post.metaDescription optional SEO meta description -> Yoast's
 *                        _yoast_wpseo_metadesc.
 *   post.canonicalUrl    (already existed for Ghost) also threads to Yoast's
 *                        _yoast_wpseo_canonical when a post targets wordpress.
 *   All three meta keys are BEST-EFFORT: sent embedded in the SAME create/
 *   schedule body as the rest of the payload, never a separate call. A site
 *   that has not registered these keys with show_in_rest (the common Yoast/
 *   RankMath protected-meta default) just silently drops them - the article
 *   still publishes, never rejected over an unregistered meta key.
 *   post.featureImageAlt optional alt-text for the article's FEATURE IMAGE
 *                        specifically (distinct from the cross-lane altText
 *                        field, spec 21) - a follow-up attachment update, same
 *                        fail-soft mechanism as altText (a failure never blocks
 *                        the article; it pushes a {action:'set-seo', ok:false}
 *                        row instead).
 *
 * DRAFT / PENDING-REVIEW HANDOFF (spec 27):
 *   post.publishAsDraft  optional boolean. true creates the post with
 *                        status='draft' instead of 'publish' (or 'future') so a
 *                        human finishes it (internal links, blocks, etc.) in
 *                        wp-admin. Approval is UNCHANGED - only an already-
 *                        approved post reaches this code path; the flag only
 *                        picks the destination status. `schedule` falls back to
 *                        the immediate draft-create path (no date_gmt/'future' -
 *                        a draft has no scheduled fire). The local post is
 *                        marked posted/handed-off exactly like a live publish,
 *                        so it never re-fires; the result row carries draft:true.
 *
 * Commands:
 *   auth | connect   validate the application password (GET /users/me); writes nothing
 *   refresh          no-op (application passwords are long-lived) - sibling parity
 *   validate         --plan <p> [--only <id>]   side-effect-free preview, never posts
 *   schedule         --plan <p> [--only <id>] [--dry-run]   natively schedule (status 'future'); publishes NOW when past due
 *   release          --plan <p> [--only <id>]   flip a future-overdue post live (wp-cron backstop)
 *   publish-due      --plan <p> [--only <id>] [--dry-run]   publish any due WordPress entry (manual/late path)
 *   status           --plan <p>                 list WordPress plan entries
 *   verify           --plan <p> [--only <id>]   read-only liveness (GET /posts/<id>; 'future' reads scheduled/future-overdue)
 *   insights         --plan <p> [--only <id>]   no-op (core WP exposes no post metrics)
 *   probe                                        read-only health probe (/users/me)
 *   delete           --id <postId>               permanently delete a post (?force=true; also cancels a scheduled one)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveMode, isMockableCommand } from '../lib/mode.mjs';
import { enforceCeremonyClient } from '../lib/cli-client.mjs';
import { holdStops, recordAttempt } from '../lib/publish-hold.mjs';
import { sendViaDraft, lookAtDraft, lookOnly } from '../lib/lost-answer.mjs';
import { runMockCommand } from '../lib/drivers/mock-driver.mjs';
import { envPath } from '../lib/util.mjs';
import { mdToHtml } from '../lib/markdown.mjs';
import { resolveCredential } from '../lib/cli-prompt.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = envPath();

// ---------- env helpers (same shape as the sibling engines) ----------

function readEnvRaw() {
  return fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
}
function writeEnv(vars) {
  let raw = readEnvRaw();
  for (const [k, v] of Object.entries(vars)) {
    if (v == null) continue;
    // function replacer: token values may contain '$' which is special in a string replacement.
    if (new RegExp(`^${k}=`, 'm').test(raw)) {
      raw = raw.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${v}`);
    } else {
      raw += `${raw.endsWith('\n') || raw === '' ? '' : '\n'}${k}=${v}\n`;
    }
  }
  // Atomic + 0600: a crash mid-write must never truncate the secret-bearing .env.
  const tmp = `${ENV_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, raw, { mode: 0o600 });
  fs.renameSync(tmp, ENV_PATH);
}
function readEnv(name) {
  const m = readEnvRaw().match(new RegExp(`^${name}=(.+)$`, 'm'));
  return m ? m[1].trim() : null;
}

// The site root, normalized: a trailing slash would double up in `${site}/wp-json`.
function siteUrl() {
  const raw = readEnv('WORDPRESS_SITE_URL');
  return raw ? raw.replace(/\/+$/, '') : null;
}
const apiBase = () => `${siteUrl()}/wp-json/wp/v2`;

function siteHost() {
  const s = siteUrl();
  try { return new URL(s).host; } catch { return s || 'unknown'; }
}

// ---------- REST API helper ----------

function basicAuth() {
  const username = readEnv('WORDPRESS_USERNAME') || '';
  const appPassword = readEnv('WORDPRESS_APP_PASSWORD') || '';
  return `Basic ${Buffer.from(`${username}:${appPassword}`).toString('base64')}`;
}

// `raw` uploads bytes as-is (the /media sideload contract: raw body + the
// filename in Content-Disposition); `form` is urlencoded; `body` is JSON.
async function wp(method, pathname, { body, form, raw } = {}) {
  if (!siteUrl()) throw new Error('WORDPRESS_SITE_URL is not set in .env');
  const url = `${apiBase()}${pathname}`;
  const headers = { Authorization: basicAuth() };
  const init = { method, headers };
  if (raw) {
    headers['Content-Type'] = raw.contentType;
    headers['Content-Disposition'] = `attachment; filename="${raw.filename}"`;
    init.body = raw.buffer;
  } else if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`WordPress ${method} ${pathname}: HTTP ${res.status} - ${data.message || data.code || data.raw || text || 'unknown'}`);
    err.status = res.status;
    err.wpCode = data.code || null;
    err.wpData = data.data || null; // term_exists carries the winner's term_id here
    throw err;
  }
  return data;
}

// ---------- plan helpers (same shape as the sibling engines) ----------

function loadPlan(planPath) {
  const abs = path.resolve(planPath);
  return { abs, plan: JSON.parse(fs.readFileSync(abs, 'utf8')) };
}

const ENGINE_OWNED_FIELDS = ['fbPostId', 'fbReelId', 'igMediaId', 'liPostId', 'ytVideoId', 'xPostId', 'tgMessageId', 'dcMessageId', 'redditPostId', 'pinId', 'tiktokVideoId', 'mastodonStatusId', 'wordpressPostId', 'ghostPostId', 'nostrEventId', 'gbpPostId', 'status', 'postedAt', 'attempts', 'publishHold', 'publishRetry'];

async function withPlanLock(abs, fn) {
  const lockDir = `${abs}.lock.d`;
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lockDir); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let ageMs = 0;
      try { ageMs = Date.now() - fs.statSync(lockDir).mtimeMs; } catch { continue; }
      if (ageMs > 15 * 60 * 1000) { try { fs.rmdirSync(lockDir); } catch { /* racing steal */ } continue; }
      if (i >= 5) throw new Error(`plan lock busy: ${lockDir}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(lockDir); } catch { /* released */ } }
}

async function savePlan(abs, plan, touchedIds = null) {
  await withPlanLock(abs, () => {
    let out = plan;
    if (Array.isArray(touchedIds)) {
      try {
        const disk = JSON.parse(fs.readFileSync(abs, 'utf8'));
        for (const id of touchedIds) {
          const mem = (plan.posts || []).find((p) => p.id === id);
          const target = (disk.posts || []).find((p) => p.id === id);
          if (!mem || !target) continue;
          for (const f of ENGINE_OWNED_FIELDS) if (mem[f] !== undefined) target[f] = mem[f];
        }
        out = disk;
      } catch { /* unreadable disk copy - fall back to in-memory plan */ }
    }
    const tmp = `${abs}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
    fs.renameSync(tmp, abs);
  });
}

function appendAttempt(post, entry) {
  // Shared recorder (lib/publish-hold.mjs): trims the attempts tail and maintains
  // the publishHold failure cap - the local mirror of the cloud re-fire cap.
  recordAttempt(post, entry);
}

const RUN = { results: [] };
let JSON_MODE = false;
let ACTOR = 'cli';

function resolveMediaPath(plan, post) {
  const root = process.env.PENDPOST_ROOT ? path.resolve(process.env.PENDPOST_ROOT) : path.resolve(__dirname, '..');
  if (post.path) {
    const abs = path.isAbsolute(post.path) ? post.path : path.resolve(root, post.path);
    if (fs.existsSync(abs)) return abs;
  }
  if (post.file) {
    const rel = path.join(plan.folder || '', post.file);
    const abs = path.isAbsolute(rel) ? rel : path.resolve(root, rel);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

const isWordpress = (post) => (post.platforms || []).includes('wordpress');
const titleFor = (post) => (post.title ? String(post.title).trim() : '');
const bodyMarkdown = (post) => (post.body || post.caption || '').trim();
const excerptFor = (post) => (post.excerpt ? String(post.excerpt).trim() : '');

// post.tags is a comma-separated string ("a, b, c") - split, trim, drop empties.
function tagNames(post) {
  return String(post.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
}

// Only an image can be a WordPress featured image - keyed off the extension.
const IMAGE_CONTENT_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
function imageContentType(localPath) {
  return IMAGE_CONTENT_TYPES[path.extname(localPath).toLowerCase()] || null;
}

// WP returns tag names HTML-entity-encoded (e.g. "&amp;") - decode before the
// case-insensitive exact match. Named non-amp entities first, &amp; last.
function decodeEntities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// Resolve each tag name to an id: exact match on the decoded name first, then
// create. A concurrent create loses with 400 term_exists - the error body
// carries the winner's id in .data.term_id, so the race resolves to the same id.
async function resolveTagIds(names) {
  const ids = [];
  for (const name of names) {
    const found = await wp('GET', `/tags?search=${encodeURIComponent(name)}&per_page=100`);
    const hit = (Array.isArray(found) ? found : []).find((t) => decodeEntities(t.name).toLowerCase() === name.toLowerCase());
    if (hit) { ids.push(hit.id); continue; }
    try {
      const created = await wp('POST', '/tags', { body: { name } });
      ids.push(created.id);
    } catch (err) {
      const existingId = err.wpCode === 'term_exists' ? err.wpData?.term_id : null;
      if (!existingId) throw err;
      ids.push(existingId);
    }
  }
  return ids;
}

// post.wpCategories is a comma-separated string ("News, Guides") - mirrors
// tagNames(post), but a distinct WordPress taxonomy (categories vs tags).
function categoryNames(post) {
  return String(post.wpCategories || '').split(',').map((c) => c.trim()).filter(Boolean);
}

// Resolve each category name to an id: exact match (decoded, case-insensitive)
// first, then create - race-safe via term_exists, same as resolveTagIds. UNLIKE
// resolveTagIds, a genuine create failure is NON-FATAL here (spec 13 §3: "on a
// create error, soft-warns and publishes without that category - never blocks
// the post"), so it logs + pushes a structured result row and skips the name
// rather than throwing (which would abort the whole article).
async function resolveCategoryIds(post, names) {
  const ids = [];
  for (const name of names) {
    const found = await wp('GET', `/categories?search=${encodeURIComponent(name)}&per_page=100`);
    const hit = (Array.isArray(found) ? found : []).find((c) => decodeEntities(c.name).toLowerCase() === name.toLowerCase());
    if (hit) { ids.push(hit.id); continue; }
    try {
      const created = await wp('POST', '/categories', { body: { name } });
      ids.push(created.id);
    } catch (err) {
      const existingId = err.wpCode === 'term_exists' ? err.wpData?.term_id : null;
      if (existingId) { ids.push(existingId); continue; }
      console.log(`[warn] ${post.id}: category "${name}" could not be created - publishing without it (${err.message}).`);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'set-seo', ok: false, errorMessage: `category "${name}": ${err.message}`.slice(0, 300) });
    }
  }
  return ids;
}

// Shared content assembly for publish-due and schedule: resolve tag/category
// ids, upload the featured image, render the markdown - everything except
// status/date.
async function buildPayload(post, { title, md, featuredPath }) {
  const tagIds = await resolveTagIds(tagNames(post));
  const categoryIds = await resolveCategoryIds(post, categoryNames(post));
  let featuredMediaId = null;
  if (featuredPath) {
    const media = await wp('POST', '/media', {
      raw: { buffer: fs.readFileSync(featuredPath), contentType: imageContentType(featuredPath), filename: path.basename(featuredPath) },
    });
    featuredMediaId = media.id;
    // Spec 21: alt-text - the raw sideload above cannot carry metadata, so a
    // follow-up attachment update sets alt_text + caption. Fail-soft: a failed
    // metadata update never blocks the article publish, but (matching the X lane,
    // scripts/x-social.mjs) it pushes a structured set-alt:ok:false result row so
    // the failure is visible to the operator as an Activity sub-row (spec §6).
    if (post.altText) {
      try {
        await wp('POST', `/media/${media.id}`, { body: { alt_text: post.altText, caption: post.altText } });
      } catch (err) {
        console.error(`[warn] ${post.id}: alt-text update failed for media ${media.id} - ${err.message}`);
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'set-alt', ok: false, errorMessage: err.message.slice(0, 300) });
      }
    }
    // Spec 13: feature-image alt - a SEPARATE optional field from the generic
    // altText above (describes specifically the article's feature image, wired
    // for wordpress AND ghost). Same fail-soft mechanism, own result-row action
    // ('set-seo') so it is distinguishable from a spec-21 altText failure.
    if (post.featureImageAlt) {
      try {
        await wp('POST', `/media/${media.id}`, { body: { alt_text: post.featureImageAlt } });
      } catch (err) {
        console.error(`[warn] ${post.id}: feature-image alt update failed for media ${media.id} - ${err.message}`);
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'set-seo', ok: false, errorMessage: err.message.slice(0, 300) });
      }
    }
  }
  const payload = { title, content: mdToHtml(md), tags: tagIds };
  if (categoryIds.length) payload.categories = categoryIds;
  const excerpt = excerptFor(post);
  if (excerpt) payload.excerpt = excerpt;
  if (featuredMediaId) payload.featured_media = featuredMediaId;
  // Spec 13: SEO meta (Yoast key names; RankMath's rank_math_title/
  // rank_math_description are a documented per-site alias, not a second field -
  // §4). Best-effort, embedded in the SAME body as the rest of the payload (see
  // the file-header gotcha): an unregistered/protected key is silently dropped
  // by WordPress rather than rejecting the whole post.
  if (post.metaTitle || post.metaDescription || post.canonicalUrl) {
    payload.meta = {
      ...(post.metaTitle ? { _yoast_wpseo_title: post.metaTitle } : {}),
      ...(post.metaDescription ? { _yoast_wpseo_metadesc: post.metaDescription } : {}),
      ...(post.canonicalUrl ? { _yoast_wpseo_canonical: post.canonicalUrl } : {}),
    };
  }
  return payload;
}

// The per-entry content gate shared by publish-due and schedule: returns
// { title, md, featuredPath } or null (with the warn logged) when unpublishable.
function publishableContent(plan, post) {
  const title = titleFor(post);
  if (!title) { console.log(`[warn] ${post.id}: no title (post.title is required for a blog post) - skipping.`); return null; }
  const md = bodyMarkdown(post);
  if (!md) { console.log(`[warn] ${post.id}: no body (post.body/caption) - skipping.`); return null; }
  let featuredPath = null;
  const mediaPath = resolveMediaPath(plan, post);
  if (mediaPath) {
    if (imageContentType(mediaPath)) featuredPath = mediaPath;
    else console.log(`[info] ${post.id}: video media is not used as a WordPress featured image.`);
  }
  return { title, md, featuredPath };
}

// ---------- commands ----------

async function cmdAuth() {
  // .env still wins; otherwise, on an interactive terminal, prompt the operator to paste
  // what they copied (the application password hidden, never echoed, never in shell
  // history) and persist it so the /users/me probe below (and every later run) can read
  // it. A non-interactive run (daemon/CI/mock) skips the prompt and fails closed below.
  const site = await resolveCredential({
    value: siteUrl(),
    hint: 'Paste your WordPress site URL (e.g. https://blog.example.com): ',
  });
  const username = await resolveCredential({
    value: readEnv('WORDPRESS_USERNAME'),
    hint: 'Paste your WordPress username: ',
  });
  const appPassword = await resolveCredential({
    value: readEnv('WORDPRESS_APP_PASSWORD'),
    secret: true,
    hint: 'Paste your WordPress application password (Users > Profile > Application Passwords): ',
  });
  const missing = [];
  if (!site) missing.push('WORDPRESS_SITE_URL');
  if (!username) missing.push('WORDPRESS_USERNAME');
  if (!appPassword) missing.push('WORDPRESS_APP_PASSWORD');
  if (missing.length) { console.error(`[err] WordPress credentials missing in .env: ${missing.join(', ')}`); process.exit(2); }
  writeEnv({ WORDPRESS_SITE_URL: site, WORDPRESS_USERNAME: username, WORDPRESS_APP_PASSWORD: appPassword });
  const me = await wp('GET', '/users/me?context=edit');
  console.log(`[ok] authenticated as ${me.name} (${me.slug}) on ${siteUrl()}`);
  if (!me?.capabilities?.publish_posts) console.log('[warn] this user cannot publish_posts - publish-due will fail (needs an Author/Editor/Administrator role).');
  RUN.results.push({ platform: 'wordpress', action: 'auth', ok: true, detail: `${me.name} (${me.slug}) on ${siteHost()}` });
}

async function cmdRefresh() {
  console.log('[info] WordPress application passwords are long-lived (no refresh).');
}

async function cmdValidate(args) {
  const { plan } = loadPlan(args.plan);
  console.log('================ VALIDATION ONLY - NOTHING WILL BE PUBLISHED ================');
  try {
    const me = await wp('GET', '/users/me?context=edit');
    console.log(`[ok] Credentials valid - authenticated as ${me.name} (${me.slug}).`);
    if (!me?.capabilities?.publish_posts) console.log('[warn] this user cannot publish_posts.');
  } catch (err) {
    console.log(`[warn] auth check failed (${err.message}). Continuing to content preview.`);
  }
  const targets = (plan.posts || []).filter((p) => isWordpress(p) && (!args.only || p.id === args.only));
  if (!targets.length) { console.log('[warn] No WordPress entries match.'); return; }
  for (const post of targets) {
    const title = titleFor(post);
    const md = bodyMarkdown(post);
    const excerpt = excerptFor(post);
    const tags = tagNames(post);
    console.log(`\n----- ${post.id} -----`);
    console.log(`[preview] title:   ${title || '(MISSING - required)'}`);
    console.log(`[preview] body:    ${md.length} chars of markdown${md ? '' : ' (EMPTY)'}`);
    console.log(`[preview] excerpt: ${excerpt || '(none - WordPress auto-generates)'}`);
    console.log(`[preview] tags:    ${tags.length ? tags.join(', ') : '(none)'}`);
    const mediaPath = resolveMediaPath(plan, post);
    if (!mediaPath) {
      console.log('[preview] featured image: (none)');
    } else if (imageContentType(mediaPath)) {
      console.log(`[preview] featured image: ${path.basename(mediaPath)} (${(fs.statSync(mediaPath).size / 1e6).toFixed(1)} MB)`);
    } else {
      console.log(`[info] ${post.id}: video media is not used as a WordPress featured image.`);
    }
  }
  console.log('\n================ VALIDATION COMPLETE ================');
}

// ---------- one post, once (lib/lost-answer.mjs) ----------

const WP_STATE = { publish: 'live', private: 'live', future: 'held', trash: 'gone' };
async function readBack(id) {
  try {
    const p = await wp('GET', `/posts/${encodeURIComponent(id)}?context=edit&_fields=id,status,link,date_gmt`);
    return { ...p, state: WP_STATE[p.status] || 'draft' };
  } catch (err) {
    if (err.status === 404 || err.status === 410) return { id, state: 'gone' };
    throw err;
  }
}

// `when` = { status, date_gmt? }. The draft carries the whole post, the second call only makes it
// public or gives it its time.
async function putOut(abs, post, content, when) {
  const draftOnly = when.status === 'draft';
  return sendViaDraft({
    abs, post, lane: 'wordpress', idField: 'wordpressPostId', immediate: when.status !== 'future', draftOnly, read: readBack,
    create: async () => wp('POST', '/posts', { body: { ...(await buildPayload(post, content)), status: 'draft' } }),
    flip: async (draft) => wp('POST', `/posts/${draft.id}`, { body: { ...(draft.stale ? await buildPayload(post, content) : {}), ...when } }),
  });
}

// `look`: what became of a hand-over whose answer was lost, without sending anything.
async function cmdLook(args) {
  const { abs, plan } = loadPlan(args.plan);
  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    const seen = await lookOnly({ abs, post, lane: 'wordpress', idField: 'wordpressPostId', look: lookAtDraft(readBack), idOf: (r) => r.id, held: true });
    RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'look', ok: true, ...seen });
  }
}

async function cmdPublishDue(args) {
  const { abs, plan } = loadPlan(args.plan);
  if (!siteUrl()) throw new Error('WORDPRESS_SITE_URL is not set - cannot publish.');
  const now = Date.now();
  let published = 0;

  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (!isWordpress(post)) continue;
    if (post.executionMode !== 'fully-scheduled') continue;
    if (post.status !== 'planned') continue;
    // Publish hold (lib/publish-hold.mjs): the failure cap is spent - never re-fire on
    // its own. Backstop for direct CLI runs; the scheduler's lanesOwed already drops a
    // held post from the fire loop. Reschedule or edit clears the hold.
    if (holdStops(post, 'wordpress')) {
      console.log(`[skip] ${post.id}: publish hold after repeated failures (${post.publishHold.code ?? post.publishHold.message ?? 'unknown'}) - reschedule or edit the post to retry.`);
      continue;
    }
    if ((post.approval || 'draft') !== 'approved') {
      console.log(`[skip] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish.`);
      continue;
    }
    const dueMs = Date.parse(post.scheduledAt);
    if (Number.isNaN(dueMs) || dueMs > now) continue;

    const content = publishableContent(plan, post);
    if (!content) continue;
    const { title, md, featuredPath } = content;

    if (args['dry-run']) {
      console.log(`[dry] ${post.id}: would publish "${title}" (${md.length} chars markdown, ${tagNames(post).length} tag(s)${featuredPath ? `, featured image ${path.basename(featuredPath)}` : ''}).`);
      continue;
    }

    // Spec 27: publishAsDraft hands off a native draft instead of a live post -
    // the engine still only reaches here for an APPROVED, due post (the
    // approval fence above is untouched); the flag only picks the status.
    const draftHandoff = post.publishAsDraft === true;
    console.log(`[info] ${post.id}: ${draftHandoff ? 'creating a draft of' : 'publishing'} "${title}" on ${siteHost()}...`);
    try {
      const resp = await putOut(abs, post, content, { status: draftHandoff ? 'draft' : 'publish' });
      if (!resp?.id) throw new Error(`create returned no id: ${JSON.stringify(resp).slice(0, 200)}`);

      post.wordpressPostId = String(resp.id);
      post.status = 'posted';
      post.postedAt = new Date(now).toISOString();
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'publish', ok: true, errorCode: null, errorMessage: null, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'publish', ok: true, id: String(resp.id), ...(draftHandoff ? { draft: true } : {}) });
      console.log(`[ok] ${post.id}: ${draftHandoff ? 'created as a draft' : 'published'} on WordPress (post ${resp.id})${resp.link ? ` - ${resp.link}` : ''}.`);
      published += 1;
    } catch (err) {
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'publish', ok: false, errorCode: err.publishCode || 'engine_failure', errorMessage: err.message.slice(0, 300), actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'publish', ok: false, errorCode: err.publishCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${post.id}: WordPress publish failed - ${err.message}`);
      continue;
    }
  }
  console.log(`[done] publish-due complete - ${published} post(s) published.`);
}

// Native scheduling: create every approved future entry NOW with status 'future'
// + date_gmt, so wp-cron publishes it with this machine off. The post id is
// minted at schedule time and survives the future->publish transition, so
// verify/release/delete all address the same object. A past-due entry publishes
// immediately instead (the old publish-due behavior - never strand a late
// approval); there is no minimum lead (any future date_gmt is accepted).
async function cmdSchedule(args) {
  const { abs, plan } = loadPlan(args.plan);
  if (!siteUrl()) throw new Error('WORDPRESS_SITE_URL is not set - cannot schedule.');
  const now = Date.now();
  let scheduled = 0;
  let published = 0;

  for (const post of plan.posts || []) {
    if (args.only && post.id !== args.only) continue;
    if (!isWordpress(post)) continue;
    if (post.executionMode !== 'fully-scheduled') continue;
    // 'scheduled' without an own id: another network holds the post already, this one is still owed.
    if (post.status !== 'planned' && !(post.status === 'scheduled' && !post.wordpressPostId)) continue;
    // Publish hold (lib/publish-hold.mjs): the failure cap is spent - never re-fire on
    // its own. Backstop for direct CLI runs; the scheduler's lanesOwed already drops a
    // held post from the fire loop. Reschedule or edit clears the hold.
    if (holdStops(post, 'wordpress')) {
      console.log(`[skip] ${post.id}: publish hold after repeated failures (${post.publishHold.code ?? post.publishHold.message ?? 'unknown'}) - reschedule or edit the post to retry.`);
      continue;
    }
    if ((post.approval || 'draft') !== 'approved') {
      console.log(`[skip] ${post.id}: approval is "${post.approval || 'draft'}" - only approved posts publish.`);
      continue;
    }
    if (post.wordpressPostId) { console.log(`[skip] ${post.id}: already has wordpressPostId ${post.wordpressPostId}.`); continue; }
    const dueMs = Date.parse(post.scheduledAt);
    if (Number.isNaN(dueMs)) { console.log(`[warn] ${post.id}: unparseable scheduledAt "${post.scheduledAt}" - skipping.`); continue; }

    const content = publishableContent(plan, post);
    if (!content) continue;
    const { title, md, featuredPath } = content;
    const pastDue = dueMs <= now;
    // Spec 27: a draft handoff always falls back to the immediate draft-create
    // path - a draft has no scheduled fire, so there is nothing for wp-cron to
    // do with a future date_gmt. Approval was already checked above; this only
    // changes which status the immediate create uses.
    const draftHandoff = post.publishAsDraft === true;
    const immediate = pastDue || draftHandoff;

    if (args['dry-run']) {
      console.log(immediate
        ? `[dry] ${post.id}: would ${draftHandoff ? 'create a draft of' : 'publish'} "${title}" immediately${pastDue && !draftHandoff ? ' (past due)' : ''}.`
        : `[dry] ${post.id}: would natively schedule "${title}" (status 'future', date_gmt ${new Date(dueMs).toISOString()}${featuredPath ? `, featured image ${path.basename(featuredPath)}` : ''}).`);
      continue;
    }

    console.log(immediate
      ? `[info] ${post.id}: ${draftHandoff ? 'creating a draft of' : 'past due - publishing'} "${title}" on ${siteHost()}...`
      : `[info] ${post.id}: natively scheduling "${title}" on ${siteHost()} for ${new Date(dueMs).toISOString()}...`);
    try {
      // date_gmt (not date): unambiguous UTC, independent of the site timezone.
      // WP's REST date format takes no milliseconds/zone suffix.
      const when = immediate ? { status: draftHandoff ? 'draft' : 'publish' } : { status: 'future', date_gmt: new Date(dueMs).toISOString().slice(0, 19) };
      const resp = await putOut(abs, post, content, when);
      if (!resp?.id) throw new Error(`create returned no id: ${JSON.stringify(resp).slice(0, 200)}`);

      post.wordpressPostId = String(resp.id);
      if (immediate) {
        post.status = 'posted';
        post.postedAt = new Date(now).toISOString();
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'publish', ok: true, errorCode: null, errorMessage: null, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'publish', ok: true, id: String(resp.id), ...(draftHandoff ? { draft: true } : {}) });
        console.log(`[ok] ${post.id}: ${draftHandoff ? 'created as a draft' : 'published'} on WordPress (post ${resp.id})${resp.link ? ` - ${resp.link}` : ''}.`);
        published += 1;
      } else {
        post.status = 'scheduled';
        appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'schedule-native', ok: true, errorCode: null, errorMessage: null, actor: ACTOR });
        await savePlan(abs, plan, [post.id]);
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'schedule-native', ok: true, id: String(resp.id) });
        console.log(`[ok] ${post.id}: natively scheduled (post ${resp.id}, status=${resp.status}, publishes ${resp.date_gmt || when.date_gmt} UTC).`);
        scheduled += 1;
      }
    } catch (err) {
      const action = immediate ? 'publish' : 'schedule-native';
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action, ok: false, errorCode: err.publishCode || 'engine_failure', errorMessage: err.message.slice(0, 300), actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action, ok: false, errorCode: err.publishCode || 'engine_failure', errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${post.id}: WordPress ${immediate ? (draftHandoff ? 'draft-create' : 'publish') : 'schedule'} failed - ${err.message}`);
    }
  }
  console.log(`[done] schedule complete - ${scheduled} natively scheduled, ${published} published (past due/draft).`);
}

// Recover a natively-scheduled post wp-cron left 'future' past its date (verify
// read-back 'future-overdue' - the low-traffic-site failure mode, since wp-cron
// only runs on page hits): flip it live with a one-field status update - NEVER a
// re-create. Idempotent and safe on a bare CLI run: an already-published post is
// a no-op, a still-future schedule is left untouched (the exact yt release model).
async function cmdRelease(args) {
  const { abs, plan } = loadPlan(args.plan);
  const now = Date.now();
  for (const post of (plan.posts || []).filter(isWordpress)) {
    if (args.only && post.id !== args.only) continue;
    if (!post.wordpressPostId) continue;
    try {
      const resp = await wp('GET', `/posts/${encodeURIComponent(post.wordpressPostId)}?context=edit`);
      if (resp?.status === 'publish') {
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'release', ok: true, id: post.wordpressPostId, live: true, state: 'published', permalink: resp.link || null });
        console.log(`[ok] ${post.id}: already published - no action.`);
        continue;
      }
      if (resp?.status !== 'future') {
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'release', ok: false, errorCode: 'invalid_input', errorMessage: `post ${post.wordpressPostId} is '${resp?.status}' - release only flips a 'future' post` });
        console.log(`[skip] ${post.id}: post is '${resp?.status}' - nothing to release.`);
        continue;
      }
      const fireMs = Date.parse(`${resp.date_gmt}Z`);
      if (Number.isFinite(fireMs) && fireMs > now) {
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'release', ok: false, errorCode: 'invalid_input', errorMessage: `still natively scheduled for ${resp.date_gmt} UTC - not releasing early` });
        console.log(`[skip] ${post.id}: still scheduled (${resp.date_gmt} UTC) - not releasing early.`);
        continue;
      }
      const updated = await wp('POST', `/posts/${encodeURIComponent(post.wordpressPostId)}`, { body: { status: 'publish' } });
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'release', ok: true, errorCode: null, errorMessage: null, actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'release', ok: true, id: post.wordpressPostId, live: true, state: 'published', permalink: updated?.link || null });
      console.log(`[ok] ${post.id}: released - post ${post.wordpressPostId} is now published.`);
    } catch (err) {
      appendAttempt(post, { ts: new Date().toISOString(), platform: 'wordpress', action: 'release', ok: false, errorCode: 'engine_failure', errorMessage: err.message.slice(0, 300), actor: ACTOR });
      await savePlan(abs, plan, [post.id]);
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'release', ok: false, errorCode: 'engine_failure', errorMessage: err.message.slice(0, 300) });
      console.error(`[err] ${post.id}: release failed - ${err.message}`);
    }
  }
  console.log('[done] release complete.');
}

async function cmdStatus(args) {
  const { plan } = loadPlan(args.plan);
  console.log('[info] WordPress plan entries:');
  for (const post of (plan.posts || []).filter(isWordpress)) {
    console.log(`  ${post.id.padEnd(18)} ${String(post.status).padEnd(10)} ${post.scheduledAt}  mode=${post.executionMode}${post.wordpressPostId ? ` wp=${post.wordpressPostId}` : ''}`);
  }
}

// Real read-back liveness: GET /posts/<id> returns the current status + the
// public permalink; a 404 (deleted/trashed with force) reads as missing. A
// natively-scheduled post reads 'scheduled' while its date is still ahead and
// 'future-overdue' once wp-cron has missed it (which owes the scheduler's
// wordpress-release lane, mirroring yt's private-overdue).
async function cmdVerify(args) {
  const { plan } = loadPlan(args.plan);
  const now = Date.now();
  for (const post of (plan.posts || []).filter(isWordpress)) {
    if (args.only && post.id !== args.only) continue;
    if (!post.wordpressPostId) continue;
    try {
      const resp = await wp('GET', `/posts/${encodeURIComponent(post.wordpressPostId)}?context=edit`);
      const live = resp?.status === 'publish';
      let state = live ? 'published' : String(resp?.status || 'unknown');
      if (resp?.status === 'future') {
        const fireMs = Date.parse(`${resp.date_gmt}Z`);
        state = Number.isFinite(fireMs) && fireMs <= now ? 'future-overdue' : 'scheduled';
      }
      RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'verify', ok: true, live, state, permalink: live ? (resp?.link || null) : null, id: post.wordpressPostId });
    } catch (err) {
      if (err.status === 404) {
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'verify', ok: true, live: false, state: 'missing', permalink: null, id: post.wordpressPostId });
      } else {
        RUN.results.push({ postId: post.id, platform: 'wordpress', action: 'verify', ok: false, errorCode: 'engine_failure', errorMessage: String(err.message || err).slice(0, 200), id: post.wordpressPostId });
      }
    }
  }
}

// Core WordPress has no view/engagement counters (that is a plugin concern,
// e.g. Jetpack Stats) - honest no-op.
async function cmdInsights(args) {
  const { plan } = loadPlan(args.plan);
  void plan;
  console.log('[info] WordPress core exposes no post metrics - insights is a no-op.');
}

// A 404 (rest_post_invalid_id) means the post is ALREADY GONE (deleted in the
// dashboard, previously cancelled, or never resolvable) - exactly the end
// state a delete wants, so it is swallowed as an idempotent success rather
// than raising engine_failure and stranding the plan row (mirrors
// yt-social.mjs cmdDelete / discord-social.mjs cmdDeleteEvent). Any OTHER
// error still throws.
async function cmdDelete(args) {
  if (!args.id) { console.error('[err] delete requires --id <postId>'); process.exit(2); }
  try {
    await wp('DELETE', `/posts/${encodeURIComponent(String(args.id))}?force=true`);
    console.log(`[ok] deleted WordPress post ${args.id} (permanently - force=true).`);
  } catch (err) {
    if (err?.status !== 404) throw err;
    console.log(`[skip] WordPress post ${args.id} is already gone (404) - counting it deleted.`);
    RUN.results.push({ platform: 'wordpress', action: 'delete', ok: true, id: String(args.id), alreadyGone: true });
    return;
  }
  RUN.results.push({ platform: 'wordpress', action: 'delete', ok: true, id: String(args.id) });
}

async function cmdProbe() {
  if (!readEnv('WORDPRESS_APP_PASSWORD')) {
    RUN.results.push({ platform: 'wordpress', action: 'probe', ok: false, detail: 'not configured (WORDPRESS_APP_PASSWORD missing)' });
    return;
  }
  try {
    const me = await wp('GET', '/users/me?context=edit');
    RUN.results.push({ platform: 'wordpress', action: 'probe', ok: true, detail: `connected as ${me.name} on ${siteHost()}`, tokenExpiresAt: null });
  } catch (err) {
    RUN.results.push({ platform: 'wordpress', action: 'probe', ok: false, detail: String(err.message || err).slice(0, 200) });
  }
}

// Connected-account discovery (spec 22, Pattern P3): who does this Application
// Password authenticate as? WordPress is a single-site identity, so it is one
// identity + one "page" asset (the site). Reads creds via readEnv so a missing
// password degrades to an ok:false row, never process.exit past the envelope. Reuses
// the same /users/me?context=edit identity read. Takes no --plan.
async function cmdDiscover() {
  const { discoverOk, discoverNeedsScope, discoverAuthError } = await import('../lib/discovery.mjs');
  if (!siteUrl() || !readEnv('WORDPRESS_USERNAME') || !readEnv('WORDPRESS_APP_PASSWORD')) {
    RUN.results.push(discoverNeedsScope('wordpress'));
    return;
  }
  try {
    const me = await wp('GET', '/users/me?context=edit');
    const host = siteHost();
    RUN.results.push(discoverOk('wordpress', {
      identity: { id: String(me.id ?? host), handle: me.slug || null, name: me.name || host, avatarUrl: me.avatar_urls?.['96'] },
      assets: [{ kind: 'page', id: host, name: host, current: true, meta: me.capabilities?.publish_posts ? { canPublish: true } : undefined }],
      selected: {},
    }));
  } catch (err) {
    RUN.results.push(discoverAuthError('wordpress', err.message || err));
  }
}

// ---------- main ----------

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else args[key] = argv[++i];
    } else args._.push(a);
  }
  return args;
}

// The inbound-engagement seam (spec 02, Pattern P6): read + reply to inbound
// comments on this lane's own posts. Thin wrappers over the shared, source-agnostic
// REST in lib/comments.mjs (dynamic import so the publish hot path's module graph is
// untouched). The result is merged onto RUN so main() emits the normalized
// { items } / { id } envelope; a needs_scope degrade sets ok:false (P9).
async function cmdComments(args) {
  const { runLaneComments } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneComments('wordpress', args));
}
async function cmdReply(args) {
  const { runLaneReply } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneReply('wordpress', args));
}
async function cmdModerate(args) {
  const { runLaneModerate } = await import('../lib/comments.mjs');
  Object.assign(RUN, await runLaneModerate('wordpress', args));
}

const COMMANDS = {
  auth: cmdAuth,
  connect: cmdAuth,
  comments: cmdComments,
  reply: cmdReply,
  moderate: cmdModerate,
  refresh: cmdRefresh,
  validate: cmdValidate,
  schedule: cmdSchedule,
  look: cmdLook,
  release: cmdRelease,
  'publish-due': cmdPublishDue,
  status: cmdStatus,
  verify: cmdVerify,
  insights: cmdInsights,
  delete: cmdDelete,
  probe: cmdProbe,
  discover: cmdDiscover,
};

async function main() {
  const args = parseArgs(process.argv);
  await enforceCeremonyClient({ argv: args, command: args._[0], lane: 'wordpress', scriptUrl: import.meta.url });
  JSON_MODE = Boolean(args.json);
  ACTOR = typeof args.actor === 'string' ? args.actor : 'cli';
  if (JSON_MODE) console.log = (...a) => console.error(...a);
  const commandName = args._[0];
  if (resolveMode('wordpress') === 'mock' && isMockableCommand(commandName)) {
    const envelope = await runMockCommand({
      platform: 'wordpress', command: commandName,
      planPath: typeof args.plan === 'string' ? path.resolve(String(args.plan)) : null,
      only: typeof args.only === 'string' ? args.only : null,
      // spec 06: the moderate verb carries its action so the mock can branch per-lane.
      action: typeof args.action === 'string' ? args.action : null,
    });
    if (JSON_MODE) process.stdout.write(`${JSON.stringify(envelope)}\n`);
    else console.error(`[mock] wordpress ${commandName}: ${envelope.results.length} result(s)`);
    return;
  }
  const cmd = COMMANDS[commandName];
  if (!cmd) {
    console.error(`Usage: node scripts/wordpress-social.mjs <${Object.keys(COMMANDS).join('|')}> [options]`);
    process.exit(2);
  }
  if (['validate', 'schedule', 'look', 'release', 'publish-due', 'status', 'verify', 'insights'].includes(commandName) && !args.plan) {
    console.error(`[err] ${commandName} requires --plan <post-plan.json>`);
    process.exit(2);
  }
  await cmd(args);
  if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: true, ...RUN })}\n`);
}

// Run only when executed directly (node scripts/wordpress-social.mjs ...), not
// when imported for a unit test of an exported command (cmdDelete) - mirrors the
// guard discord-social.mjs/mastodon-social.mjs/telegram-social.mjs/nostr-social.mjs
// use. The daemon invokes this as a subprocess, so argv[1] is this script and
// main() still runs in production. Unconditional invocation here would run main()
// against the TEST RUNNER's own argv on import, printing the usage line and calling
// process.exit(2), killing the test process itself (spec 12's discord-social.mjs
// review lesson, applied here for wordpress-delete-idempotent.test.mjs).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (err) => {
    console.error('[err]', err.message || err);
    if (JSON_MODE) process.stdout.write(`${JSON.stringify({ ok: false, error: String(err.message || err).slice(0, 300), ...RUN })}\n`);
    process.exit(1);
  });
}

// Test-only export: cmdDelete + RUN are exported so a delete-idempotency test can
// drive the real 404-swallow logic in-process against a stubbed global.fetch, with
// no network/credentials/subprocess - mirrors yt-social.mjs's cmdDelete export.
export { cmdDelete, RUN };
