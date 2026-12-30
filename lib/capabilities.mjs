// capabilities.mjs - the LANE-CAPABILITY view the dashboard (and the website)
// badge lanes with, so a buyer knows BEFORE purchase which lanes the managed
// cloud fires 24/7, which the platform schedules natively, and which stay
// local-only (reddit: the free data API is licensed non-commercial; tiktok:
// unaudited apps post private-only).
//
// The single source of truth is the cloud's PUBLIC, unauthenticated
// GET /v1/capabilities (pendpost-cloud enabled-platforms.ts), fetched with a
// plain fetch against the baked-in connect origin - NOT cloudFetch, which
// requires an api key: the whole point is that this works pre-purchase, before
// any workspace exists. The response is cached in-memory for its own
// Cache-Control window and every failure degrades to the CONSERVATIVE baked-in
// fallback below, so the read never throws and never blocks a page on the
// network for long.
//
// The fallback deliberately claims ONLY what the live cloud provably runs today
// (the meta/linkedin/x guarantee): a lane the cloud MIGHT route someday is
// 'local_only' until the endpoint says otherwise. Under-claiming offline is
// honest; over-claiming would sell a guarantee nobody enforces. Capability
// flips (e.g. a new cloud lane) propagate through the endpoint without an app
// or website deploy.

// Mirrors cloud-client.mjs' CONNECT_CLOUD_BASE (the managed-cloud origin,
// env-overridable for staging/dev). Kept as one line of duplication rather than
// importing cloud-client's heavy module graph into a read-only surface.
const CLOUD_BASE = process.env.PENDPOST_CLOUD_BASE || 'https://pendpost-cloud-api.fly.dev';

/** The four capability values GET /v1/capabilities can assign a lane. */
export const CAPABILITIES = Object.freeze(['cloud', 'native', 'local_only', 'disabled']);

// H6: the post TYPES the managed cloud cannot fire, whatever the lane says. The
// capability endpoint is LANE-shaped and structurally cannot answer a per-type question,
// so this is a LOCALLY-known constant rather than a cloud read. It rides the same shape
// as the lanes so the dashboard reads one object, and it is what lets the per-post
// delivery line say "this needs your Mac awake" for an album on an otherwise cloud-fired
// lane.
//
// The authority is cloud-client.mjs cloudFiresPost. test/cloud-local-only-types.test.mjs
// DERIVES this list from that predicate and fails on disagreement, so adding a shape
// there breaks the build and forces a UI decision instead of quietly leaving a post type
// promising unattended delivery it will not get.
//
// Only PURE type exclusions can live here. The IG feed-image case is type AND platform,
// so it stays out by construction; it is still cloud-held and its own honesty line is a
// follow-up (spec 39).
export const LOCAL_ONLY_TYPES = Object.freeze(['carousel', 'nostr-longform']);

// Can the managed cloud fire this post at all? The PURE rule behind
// lib/cloud-client.mjs cloudFiresPost (which reads the flag from config), kept here with
// no imports so the plan read model (lib/plans.mjs, the post DTO's cloudFires) and the push
// share it without an import cycle.
//   - nostr-longform: never (a separate companion).
//   - a carousel or an Instagram feed image: only with posting.carouselViaCloud on (the
//     presigned-media seam the cloud companion deploys) ...
//   - ... EXCEPT a Facebook-ONLY album (issue #7, owner decision 2026-10-14): the cloud
//     uploads its slides' bytes to /{page-id}/photos itself, no presigned URL, so the flag
//     does not apply. A mixed album (Facebook plus any other lane) still follows the flag.
//   - a post with alsoStory:true: only when the cloud says it publishes stories
//     (`cloudStories`, GET /v1/capabilities `stories: true`, remembered by
//     lib/cloud-client.mjs cloudStoriesEnabled). A cloud whose engine has no story targets
//     would publish the reel and silently drop the story, so without that answer the post
//     stays local. The story rides the same post: same rules as the reel or photo after.
//   - a Facebook text post: only when the cloud says it publishes them (`cloudFacebookText`,
//     GET /v1/capabilities `facebookText: true`). An older cloud engine would skip the
//     Facebook half without a word, so without that answer the post stays local.
//   - a post with its own Instagram, Facebook or LinkedIn text (igCaption, fbCaption,
//     liCaption): only when the cloud says it sends the own text of each of those platforms
//     (`cloudOwnTexts`, GET /v1/capabilities `ownTextPlatforms`). A cloud engine that does not
//     know the fields would publish the shared text instead.
//   - everything else, including a Facebook single photo and reels: yes.
export function cloudFiresPostFor(post, carouselViaCloud = false, cloudStories = false, cloudFacebookText = false, cloudOwnTexts = []) {
  if (!post) return false;
  if (post.type === 'nostr-longform') return false;
  if (post.alsoStory === true && cloudStories !== true) return false;
  if (!cloudSendsOwnTexts(post, cloudOwnTexts)) return false;
  const platforms = Array.isArray(post.platforms) ? post.platforms : [];
  if (isFacebookText(post) && cloudFacebookText !== true) return false;
  const isCarousel = post.type === 'carousel';
  const fbOnlyAlbum = isCarousel && platforms.length === 1 && platforms[0] === 'facebook';
  const isIgImage = post.type === 'image' && platforms.includes('instagram');
  if ((isCarousel || isIgImage) && !fbOnlyAlbum && carouselViaCloud !== true) return false;
  return true;
}

// "Also as story": one boolean on a plan post (alsoStory:true) makes the same post ALSO
// publish as a story on every story-capable lane in its platforms. The story is an extra
// TARGET of the one post (one row, one approval, one status), not a second post.
// Only Instagram and the Facebook Page have a story publishing API: YouTube retired
// stories in 2023, LinkedIn in 2021, X Fleets in 2021, TikTok has none, and Telegram bot
// stories are business-only. STORY_LANES is the single source the validator, the read
// model, the owed-lane predicate, the mock driver and the meta engine share.
export const STORY_LANES = Object.freeze(['instagram', 'facebook']);
// The post types whose single photo or video can also go out as a story. A carousel,
// text, poll or a story-type post (already a story) cannot.
export const STORY_TYPES = Object.freeze(['reel', 'video', 'image']);
// Story videos run 3-60s on both lanes; the engine cuts a longer video to its first 59s
// (a one-second margin under Meta's 60s cap) before it uploads the story.
export const STORY_MAX_SECONDS = 59;

// Can this post's media also publish as a story at all? A reel, video or single image
// post with one media file (no carousel slide set).
export function storyEligible(post) {
  if (!post || !STORY_TYPES.includes(post.type)) return false;
  if (Array.isArray(post.mediaItems) && post.mediaItems.length) return false;
  return true;
}

// The story targets of a post: its platforms that have a story API, when it asked for a
// story (alsoStory === true) and is eligible. [] for every other post, so a post that
// never set alsoStory behaves exactly as before.
export function storyLanesFor(post) {
  if (!post || post.alsoStory !== true || !storyEligible(post)) return [];
  const platforms = Array.isArray(post.platforms) ? post.platforms : [];
  return STORY_LANES.filter((l) => platforms.includes(l));
}

// The plan field each story lane records its own minted id in.
export const STORY_ID_FIELDS = Object.freeze({ instagram: 'igStoryId', facebook: 'fbStoryId' });

// The story targets still owed: storyLanesFor minus a lane whose story id exists or that
// the owner marked posted by hand (manualCompletions, the same evidence lanesOwed reads).
// Reads both post shapes: a raw plan post (top-level ids) and the scheduler's normalized
// row (ids under post.ids). Every "mark posted" path reads this, so a post whose main
// publish is in never flips to posted while its story is still out.
export function storyLanesOwed(post) {
  if (!post) return [];
  const ids = post.ids && typeof post.ids === 'object' ? post.ids : null;
  const manual = (post.manualCompletions && typeof post.manualCompletions === 'object') ? post.manualCompletions : {};
  return storyLanesFor(post).filter((l) => {
    const f = STORY_ID_FIELDS[l];
    return !((ids && ids[f]) || post[f]) && !manual[l];
  });
}

// Why alsoStory:true cannot apply to this post, or null. { code, reason }: code is a
// stable handle, reason the plain English the write path and the checker return.
export function alsoStoryProblem(post) {
  if (!post || post.alsoStory !== true) return null;
  if (!storyEligible(post)) {
    const what = post.type === 'carousel' ? 'a carousel (stories take one photo or video)' : `a ${post.type || 'typeless'} post`;
    return { code: 'storyNotEligible', reason: `alsoStory works only on a reel, video or single image post, and this is ${what}. Set alsoStory to false or change the format.` };
  }
  const platforms = Array.isArray(post.platforms) ? post.platforms : [];
  if (!STORY_LANES.some((l) => platforms.includes(l))) {
    return { code: 'storyNoLane', reason: 'alsoStory needs Instagram or Facebook in platforms: stories exist only on Instagram and Facebook Page. Add one of them or set alsoStory to false.' };
  }
  return null;
}

const STORY_IMAGE_RE = /\.(jpe?g|png|gif|webp|heic|bmp|tiff?)$/i;
// A type:'story' post on Instagram publishes a VIDEO story only (the engine skips an image
// file there), so an image file on it is refused up front instead of never publishing.
// null when fine.
export function storyTypeImageProblem(post) {
  if (!post || post.type !== 'story') return null;
  const platforms = Array.isArray(post.platforms) ? post.platforms : [];
  if (!platforms.includes('instagram')) return null;
  const media = String(post.path || post.file || (post.media && (post.media.path || post.media.file)) || '');
  if (!media || !STORY_IMAGE_RE.test(media)) return null;
  return { code: 'storyNeedsVideo', reason: 'an Instagram story post needs a video (.mp4 or .mov). To post a photo as a story, make it an image post and set alsoStory to true.' };
}

// The lanes that publish a single-image (type:image) post. Like LOCAL_ONLY_TYPES this is a
// per-TYPE fact the lane-shaped capability endpoint structurally cannot answer, so it is a
// locally-known constant and the SINGLE SOURCE OF TRUTH shared by three surfaces that used to
// drift: the readiness validator (lib/writes.mjs imports this), the composer format select
// (app/src/lib/format.js PLATFORM_FORMATS, twin-guarded against this by
// app/src/lib/__tests__/format-image.test.js), and the engines (proven per-lane by
// test/image-type-lanes.test.mjs). The drift this kills stranded 7 live X image posts:
// the validator allowed type:image on X while the composer never offered it.
//
// Two publishing shapes sit behind one list:
//   - CONTAINER lanes (reddit, pinterest, instagram) branch on type to pick a submit-kind /
//     image container (reddit local upload, pinterest + instagram public imageUrl).
//   - BYTE lanes (x, telegram, discord, mastodon) are media-kind driven: the engine uploads
//     the attached file and detects still-vs-video by extension, so type:image just names
//     what was already publishable.
//
// Deliberately EXCLUDED, each a verified engine fact, not an oversight:
//   - nostr: a type:image note falls through to a text-only publish and DROPS the image
//     (scripts/nostr-social.mjs is isTextPost-gated, not media-kind). An image already
//     publishes there via a type:text note (NIP-96/NIP-92), so the type would be redundant
//     and would need an engine widening + a NOSTR_MEDIA_SERVER readiness gate. Follow-up.
//   - linkedin: still images exist only as carousel slides / an article hero, no single-image share.
//   - youtube, tiktok: video-only. wordpress, ghost, gbp: no image post (featured image / media verb).
//
// facebook (issue #7) is a CONTAINER-style lane with local bytes: the meta engine uploads the
// local render to /{page-id}/photos as multipart `source`, so unlike instagram it needs no
// public URL.
export const IMAGE_LANES = Object.freeze(['reddit', 'pinterest', 'instagram', 'facebook', 'x', 'telegram', 'discord', 'mastodon']);

// Issue #7: the post TYPES the Facebook half of the meta lane publishes. reel is the
// full-bleed video_reels path; image is a single-photo Page post (/{page-id}/photos);
// carousel is a multi-photo Page post (each slide unpublished to /photos, then one /feed
// post with attached_media). The SINGLE SOURCE shared by the readiness validator
// (lib/writes.mjs), the owed-lane predicate (lib/scheduler.mjs lanesOwed), the mock driver
// and the engine (scripts/meta-social.mjs), so no surface can offer a type another drops.
// The Studio twin is app/src/lib/format.js PLATFORM_FORMATS.facebook.
// text is a plain Page post, with the link preview when the post carries a link (/{page-id}/feed).
export const FACEBOOK_TYPES = Object.freeze(['reel', 'image', 'carousel', 'text']);

// The photo-post subset of FACEBOOK_TYPES, and the per-photo limits Meta documents for
// /{page-id}/photos (developers.facebook.com/docs/graph-api/reference/page/photos): files
// up to 4 MB in JPEG, BMP, PNG, GIF or TIFF. The validator and the engine refuse anything
// else BEFORE a Graph call, so a doomed upload never burns an attempt.
export const FACEBOOK_PHOTO_TYPES = Object.freeze(['image', 'carousel']);
export const FB_PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export const FB_PHOTO_EXT_RE = /\.(jpe?g|png|gif|bmp|tiff?)$/i;

// The one per-photo verdict the validator, the engine and the mock driver share, so the
// three can never disagree on what Facebook accepts. `name` is the file name or path,
// `bytes` its size (null = unknown, never blocks). Returns { code, reason } - code is the
// Studio localisation handle (blockers.<code>), reason the stable English engine/MCP
// bytes - or null when the photo is acceptable.
export function fbPhotoFileProblem(name, bytes = null) {
  const base = String(name || '').split(/[\\/]/).pop();
  if (!FB_PHOTO_EXT_RE.test(base)) {
    return { code: 'validate.fbPhotoFormat', params: { file: base }, reason: `facebook photo posts take JPEG, PNG, GIF, BMP or TIFF images - ${base || 'this file'} is not one` };
  }
  if (Number.isFinite(bytes) && bytes > FB_PHOTO_MAX_BYTES) {
    const mb = (bytes / 1024 / 1024).toFixed(1);
    return { code: 'validate.fbPhotoTooLarge', params: { file: base, mb }, reason: `facebook photos must be 4 MB or smaller (Meta's Page photo limit) - ${base} is ${mb} MB` };
  }
  return null;
}

// B4 (ux-audit 2026-08-04, dim-6 parity P2): the per-lane caption-override field
// each engine resolves BEFORE publishing - the additive `override || caption`
// pattern x-social.mjs established for xCaption (tweetText, line ~523) and every
// override lane copied verbatim (telegram/discord/tiktok/mastodon/nostr/reddit/
// pinterest engines each carry the same one-liner). This map is the SINGLE
// engine-side source of truth for that resolution, shared by the publish-time
// lint gate (lib/scheduler.mjs lintBlock) and the readiness validator
// (lib/writes.mjs platformValidate), so both always judge the text the engine
// actually sends - never a shared caption the lane's override shadows.
//
// The app has its own client-side twin (app/src/lib/format.js
// LANE_TEXT_PRECEDENCE, wave 1) - deliberately NOT imported here: lib/ never
// imports app code, and the client table also models lanes whose primary text
// is not the caption at all (wordpress/ghost body, youtube description), which
// the caption-linting seams below judge separately.
export const LANE_CAPTION_OVERRIDES = Object.freeze({
  x: 'xCaption',
  telegram: 'tgCaption',
  discord: 'dcCaption',
  tiktok: 'ttCaption',
  mastodon: 'mastodonCaption',
  nostr: 'nostrCaption',
  reddit: 'redditText',
  pinterest: 'pinDescription',
  instagram: 'igCaption',
  facebook: 'fbCaption',
  linkedin: 'liCaption',
  bluesky: 'bskyCaption',
});

// The three lanes whose own text came later (frame docs/ux/writing-frame.md, O). Their
// engines read it through laneCaption below, never through post.caption.
export const OWN_TEXT_LANES = Object.freeze(['instagram', 'facebook', 'linkedin']);

// The text the Instagram, Facebook and LinkedIn engines send, exactly as stored (not
// trimmed): the lane's own text, or the shared caption when the own text is empty or blank.
export function laneCaption(post, platform) {
  const own = post?.[LANE_CAPTION_OVERRIDES[platform]];
  if (typeof own === 'string' && own.trim()) return own;
  return post?.caption || '';
}

// The targeted lanes among those three that have a text of their own.
export function ownTextLanes(post) {
  const platforms = Array.isArray(post?.platforms) ? post.platforms : [];
  return OWN_TEXT_LANES.filter((p) => platforms.includes(p) && String(post[LANE_CAPTION_OVERRIDES[p]] || '').trim());
}

// Whether this post is one the cloud publishes only once it has said that it can: the push
// asks GET /v1/capabilities while such a post is open, and not otherwise.
export function needsCloudAnswer(post) {
  if (!post || post.status === 'posted') return false;
  return post.alsoStory === true || isFacebookText(post) || ownTextLanes(post).length > 0;
}

// A text or link post that goes to Facebook.
export function isFacebookText(post) {
  return post?.type === 'text' && Array.isArray(post.platforms) && post.platforms.includes('facebook');
}

// Whether the cloud sends every own text this post has (`cloudOwnTexts`: the platforms it
// named). True for a post without own texts.
export function cloudSendsOwnTexts(post, cloudOwnTexts = []) {
  return ownTextLanes(post).every((p) => cloudOwnTexts.includes(p));
}

// The engine-effective caption text for one lane: the lane's override field when
// set, else the shared caption, trimmed. An override of nothing but blanks is none. The
// engines read their text through this, so what the Studio shows is what goes out. Lanes
// without an override field resolve to the shared caption.
// Nothing a reader would see: spaces, and characters without a picture (zero width, fillers).
const BLANK_TEXT = /^[\s\p{Cf}\p{Cc}\u2800\u3164\u115f\u1160\uffa0\ufe00-\ufe0f]*$/u;
export const isBlankText = (v) => BLANK_TEXT.test(String(v ?? ''));
export function effectiveLaneText(post, platform) {
  if (OWN_TEXT_LANES.includes(platform)) return String(laneCaption(post, platform)).trim();
  const field = LANE_CAPTION_OVERRIDES[platform];
  const own = String((field && post?.[field]) || '').trim();
  return (isBlankText(own) ? '' : own) || String(post?.caption || '').trim();
}

// The same fields with every own text of nothing but blanks set to null ("no own text"). An
// empty string stays as it was sent: approved posts hold it, and their fingerprint must not move.
export function withoutBlankOwnTexts(fields) {
  const out = { ...fields };
  for (const k of Object.values(LANE_CAPTION_OVERRIDES)) if (typeof out[k] === 'string' && out[k] && isBlankText(out[k])) out[k] = null;
  return out;
}

// YouTube's assignable standard video categories (issue #39): the ids videos.insert
// accepts as snippet.categoryId. The other ids in YouTube's list (18, 21, 30-44) are
// not assignable to an upload, so they are refused at authoring time instead of failing
// at publish. One table for the post field, the brand default (posting.youtube), the
// MCP description and the engine log, so none of them can drift.
export const YT_CATEGORIES = Object.freeze({
  1: 'Film & Animation',
  2: 'Autos & Vehicles',
  10: 'Music',
  15: 'Pets & Animals',
  17: 'Sports',
  19: 'Travel & Events',
  20: 'Gaming',
  22: 'People & Blogs',
  23: 'Comedy',
  24: 'Entertainment',
  25: 'News & Politics',
  26: 'Howto & Style',
  27: 'Education',
  28: 'Science & Technology',
  29: 'Nonprofits & Activism',
});
export const YT_CATEGORY_IDS = Object.freeze(Object.keys(YT_CATEGORIES));
// The fallback when neither the post nor the brand sets one: Education, what every
// upload used before the category became configurable.
export const YT_DEFAULT_CATEGORY_ID = '27';
// "28 (Science & Technology)" - for Check warnings, logs and validation messages.
export function ytCategoryLabel(id) {
  return YT_CATEGORIES[id] ? `${id} (${YT_CATEGORIES[id]})` : String(id);
}

// YouTube's snippet.defaultLanguage / defaultAudioLanguage take a BCP-47 language tag;
// the primary subtag is enough and is what YouTube Studio lists ('de-CH' -> 'de').
// Anything unusable falls back to 'en' (the getContentLocale() default), never a
// hard-coded 'de' (issue #38: every upload was declared German).
export function ytLanguageTag(locale) {
  const primary = String(locale || '').split(/[-_]/)[0].toLowerCase();
  return /^[a-z]{2,3}$/.test(primary) ? primary : 'en';
}
// The per-post language (post.language): a BCP-47 tag such as 'de' or 'de-CH', for a
// brand that posts in more than one language from one channel. The strict shape check
// authoring uses (lib/writes.mjs) - ytLanguageTag alone would quietly turn a typo into
// 'en', which is the wrong-language upload this field exists to prevent.
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:[-_][a-z0-9]{1,8})*$/i;
export function isLanguageTag(v) {
  return typeof v === 'string' && LANGUAGE_TAG_RE.test(v);
}
// The language an upload is declared in: the post's own language when it sets a usable
// one, else the brand's content language. An unusable value on a hand-edited plan is
// skipped (authoring validation already refuses it), so it never becomes 'en' by accident.
export function ytLanguageFor(post, brandLanguage = 'en') {
  return isLanguageTag(post?.language) ? ytLanguageTag(post.language) : ytLanguageTag(brandLanguage);
}

// The conservative offline truth (see the header note). Keys are LANE ids -
// the same ids lib/setup.mjs lists as platforms, plus the two non-UI lanes
// (youtube-release, bluesky) so the map covers everything the contract knows.
export const FALLBACK_LANES = Object.freeze({
  meta: 'cloud',
  linkedin: 'cloud',
  x: 'cloud',
  youtube: 'native', // status.publishAt - the platform holds the schedule
  mastodon: 'native', // POST /statuses with scheduled_at
  wordpress: 'native', // status=future
  ghost: 'native', // status=scheduled
  telegram: 'local_only', // cloud-routable upstream, but claimed only via the live endpoint
  discord: 'local_only',
  nostr: 'local_only',
  pinterest: 'local_only',
  gbp: 'local_only',
  reddit: 'local_only', // free data API is non-commercial-only - never cloud
  tiktok: 'local_only', // unaudited apps post SELF_ONLY (private) - never cloud
  'youtube-release': 'local_only', // the local recovery lane behind the CASA-gated API
  bluesky: 'disabled',
});

// One in-memory cache slot on the long-lived local server. A cloud answer is
// held for the endpoint's own Cache-Control window; a failure is held briefly
// so an offline Mac does not re-probe the network on every dashboard paint.
const OK_TTL_MS = 5 * 60_000; // matches the endpoint's public, max-age=300
const ERR_TTL_MS = 60_000;
let cache = null; // { at: ms, data }

const byCapability = (lanes, cap) => Object.keys(lanes).filter((l) => lanes[l] === cap);

// Validate + normalize a cloud response into our shape, or null when it does
// not look like a capability map (a proxy error page, an old api, ...). Only
// known capability values survive; an unknown value degrades that lane to the
// fallback so a future taxonomy addition can never render as a blank badge.
function normalize(data) {
  if (!data || typeof data !== 'object' || !data.lanes || typeof data.lanes !== 'object') return null;
  const lanes = {};
  let known = 0;
  for (const [lane, cap] of Object.entries(data.lanes)) {
    if (typeof lane !== 'string' || !lane) continue;
    if (CAPABILITIES.includes(cap)) { lanes[lane] = cap; known += 1; }
    else if (FALLBACK_LANES[lane]) lanes[lane] = FALLBACK_LANES[lane];
  }
  if (!known) return null;
  return lanes;
}

function shape(lanes, source, { stories = false, facebookText = false, ownTextPlatforms = [] } = {}) {
  return {
    ok: true,
    source, // 'cloud' | 'fallback' - the UI can tell a live map from the baked one
    lanes,
    // "Also as story": the cloud publishes alsoStory story targets (GET /v1/capabilities
    // `stories: true`). The fallback never claims it, so offline an alsoStory post stays local.
    stories: stories === true,
    // The same for Facebook text posts, and for the platforms whose own text the cloud sends.
    facebookText: facebookText === true,
    ownTextPlatforms,
    cloudLanes: byCapability(lanes, 'cloud'),
    nativeLanes: byCapability(lanes, 'native'),
    localOnlyLanes: byCapability(lanes, 'local_only'),
    // H6: locally known, so it is present on the degraded fallback shape too - the
    // delivery line must stay honest when the capability endpoint is unreachable.
    localOnlyTypes: LOCAL_ONLY_TYPES,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * The lane-capability map: { ok, source, lanes, cloudLanes, nativeLanes,
 * localOnlyLanes, stories, facebookText, ownTextPlatforms, fetchedAt }. Never throws, never returns a partial shape -
 * a transport failure, a timeout, or a malformed body all degrade to the
 * baked-in fallback (source 'fallback'). `fetchImpl`/`baseUrl`/`now` exist for
 * tests only.
 */
export async function laneCapabilities({ fetchImpl = fetch, baseUrl = CLOUD_BASE, now = Date.now } = {}) {
  const nowMs = now();
  if (cache && nowMs - cache.at < (cache.data.source === 'cloud' ? OK_TTL_MS : ERR_TTL_MS)) {
    return cache.data;
  }
  let lanes = null;
  let said = {};
  try {
    const res = await fetchImpl(new URL('/v1/capabilities', baseUrl), {
      signal: AbortSignal.timeout(3500),
    });
    if (res && res.ok) {
      const body = await res.json();
      lanes = normalize(body);
      said = {
        stories: body?.stories === true,
        facebookText: body?.facebookText === true,
        ownTextPlatforms: OWN_TEXT_LANES.filter((p) => Array.isArray(body?.ownTextPlatforms) && body.ownTextPlatforms.includes(p)),
      };
    }
  } catch { /* offline / timeout / bad JSON -> fallback below */ }
  const data = lanes ? shape(lanes, 'cloud', said) : shape({ ...FALLBACK_LANES }, 'fallback');
  cache = { at: nowMs, data };
  return data;
}

/** Test-only: drop the memoized answer so each case starts cold. */
export function resetCapabilitiesCache() {
  cache = null;
}
