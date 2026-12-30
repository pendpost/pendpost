// writes.mjs - the Phase D write matrix (MCP-4): post CRUD, approval,
// scheduling moves, campaign CRUD, token refresh, health.
//
// Every plan mutation goes through planWrite.mjs#mutatePlan (shared mkdir
// lockfile + atomic write - the same protocol the engines use), re-reads the
// post from disk INSIDE the lock and enforces ifRev there, so a 409 can never
// race an engine save. Approval is fail-closed end to end: plan_create_post
// forces approval:'draft'; plan_update_post refuses approval fields outright;
// only approve_post/reject_post (required actor, no self-approval) flip it.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { REPO_ROOT, WORKSPACE_ROOT, errorBody, ERROR_CODES, atomicWriteJson, logLine, readEnv } from './util.mjs';
import { takeSending } from './answer-ledger.mjs';
import { activeRoot, withClient, boundClientId as alsClientId } from './context.mjs';
import { mayNotApprove } from './caller.mjs';
import { ONCE_ACTOR, PERMISSION_ACTOR, agentCould, agentHasAll, agentMay, ownerMay } from './agent-permission.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { listClients, archiveClient } from './clients.mjs';
import { loadManifest, loadPlanStore, postRev, postContentHash, POST_CONTENT_FIELDS, ALL_PLATFORM_ID_FIELDS, PLATFORM_ID_FIELDS, openPlatforms, resolveMediaPath, resolveMediaItems, heldBetas, probedChecks, probedProbe, postMediaPaths, postNeedsMedia, findCampaign, awaitingApproval, isLatePost } from './plans.mjs';
import { cleanFailureReason } from './lane-risk.mjs';
import { POLL_LANE_LIMITS } from './poll.mjs';
import { CAROUSEL_LANE_LIMITS, CAROUSEL_MIN_ITEMS, carouselItems, carouselItemKind, carouselUnsupported, carouselUnsupportedCode } from './carousel.mjs';
import { BLUESKY_MAX_BYTES, blueskyBytes, blueskyLength, CAPTION_LIMITS as GENERIC_CAPTION_LIMITS, mastodonStatusLength } from './caption.mjs';
import { BLUESKY_MAX_PICTURES, BLUESKY_TYPES, blueskyPictures, blueskyText } from './bluesky-post.mjs';
import { effectivePublicUrl, effectiveSlideUrl, deadMediaUrlDiagnosis, MEDIA_URL_DEAD_MARK, ownSitePendingUrl, underMirrorPath } from './public-media.mjs';
import { mutatePlan, withPlanLock, resolvePlanPath } from './planWrite.mjs';
// Spec 41: the agent spawner + the research brief. agent-runner sits at radar.mjs's layer and
// never imports this file, so there is no cycle.
import {
  runAgentJob, isJobRunning, killJob, AGENT_SCAN_TOOLS, AGENT_DRAFT_TOOLS, AGENT_TIMEOUT_MS, planAgentScanLanes,
  beginDraftFence, endDraftFence, draftTargetAllowed, draftFenceHoldsApproval, foreignLinksIn, AGENT_COMPARISON_TOOLS,
  AGENT_GEO_TOOLS, scrubCredential, normalizeTail,
  followupTargetAllowed, beginFollowupFence, endFollowupFence, AGENT_FOLLOWUP_TOOLS,
  validExtraTools, extraMcpServersFor,
} from './agent-runner.mjs';
import { citedThread, urlDedupKey, coerceCitations, EVERGREEN_PER_RUN_CAP } from './radar-evergreen.mjs';

// The home Mastodon instance's hostname: cited statuses map to the mastodon lane only on it.
function mastodonHomeHost() {
  try { return new URL(readEnv('MASTODON_INSTANCE_URL') || '').hostname.toLowerCase(); } catch { return ''; }
}
import { radarFactsMissing, radarScanPrompt, radarSearchLocale, radarDraftPrompt, radarComparisonPrompt, radarGeoPrompt, radarFollowupPrompt, AGENT_MAX_PER_RUN_DEFAULT } from './radar-prompt.mjs';
import { notifyRadarScanDone } from './notify.mjs';
import { inFlight, appendActivity, runDueExclusive } from './scheduler.mjs';
import { probeMedia, specChecks, rendersDir, sanitizeAssetName, AV_SYNC_REASON, mediaBytesMatchExtension } from './assets.mjs';
import { extractDefaultCoverGuarded, copyCover, coverDest } from './covers.mjs';
import { accountStatus, replyLaneAccounts } from './accounts.mjs';
import { loadState, saveState, isMetaBlocked, persistRedditWarmth, getLaneBlock, clearLaneBlock } from './state.mjs';
import { messagesForAgents } from './messages.mjs';
import { backupForAgents } from './backup.mjs';
import { RESTORED_CHECK, RESTORED_CHECK_MESSAGE, restoredHeld, restoredHoldError, yieldsTo } from './restored.mjs';
import { ACCOUNT_DISABLED, isCredentialFailure, isUnconfirmedHold, PUBLISH_UNCONFIRMED, pendingLane, recordAttempt } from './publish-hold.mjs';
import { stampEngager, engagerKey } from './engagers.mjs';
import { allLanes } from './drivers/interface.mjs';
import { resolveMode, platformEnabled, resolveEnginePath, isMockPlatformId } from './mode.mjs';
import { COMMENT_PLATFORMS, PLATFORM_LANE, LANE_OBJECT_FIELD, LANE_SCRIPT, metaObjectIdFor, metaPlatformOf, COMMENT_CAPABILITIES, MODERATE_ACTIONS, DESTRUCTIVE_MODERATE_ACTIONS, REACT_ACTIONS, isOwnAuthor } from './comments.mjs';
import { engineDropReason, emptyDropTally, textFingerprint, isOwnHandle } from './radar-prefilter.mjs';
import { judgeCandidates, runJsonAgentJob } from './radar-judge.mjs';
import { withClassification, coerceClassification, isClassified, radarEligibility, selectInbox, dailyTargetOf, RADAR_ROLE_DROP_CODE, RADAR_DROP_ROLES } from './radar-verdict.mjs';
import { bumpShown, bumpForSignal, bumpQueryStat, labelSignalImplicit, RADAR_OWNER_ACTION, lessEntry, pruneLessLog, autoMutesFor, removeMutesByTrigger, tuneCandidates, radarTunePrompt, validateTuneOutput, applyQueryChanges, revertQueryChange, writeQueriesWithRetry, newQueryId, tuneId, queryStatsOf, TUNE_LOG_CAP, TUNE_PROPOSAL_CAP, TUNE_TIMEOUT_MS } from './radar-tuner.mjs';
import { createRedditRssPacer, searchRedditRss } from './radar-reddit-rss.mjs';
import { DISCOVER_LANES, DISCOVER_SCRIPT, DISCOVER_ASSET_KIND } from './discovery.mjs';
import { IMAGE_LANES, FACEBOOK_TYPES, fbPhotoFileProblem, effectiveLaneText, withoutBlankOwnTexts, OWN_TEXT_LANES, laneCaption, YT_CATEGORY_IDS, ytCategoryLabel, isLanguageTag, ytLanguageTag, STORY_LANES, alsoStoryProblem, storyTypeImageProblem } from './capabilities.mjs';
import { RADAR_OPTIONAL_ENGINES, radarOptionalLanes, radarOptionalSources, radarXSettings, xSearchActive, xReadsThisMonth, X_SEARCH_MIN_PAGE } from './radar.mjs';
import { isWatchedAuthor, watchedHandles, suggestWatchAuthor, watchlistSuggestionsOf } from './radar-watchlist.mjs';
import { RADAR_SOURCES, RADAR_REPLY_SOURCES, RADAR_COPY_DRAFT_SOURCES, RADAR_CAPABILITIES, RADAR_SOURCE_SCOPE, RADAR_EXCERPT_MAX, RADAR_AGENT_FOLLOWUP_SOURCES, effectiveRadarCapabilities, radarReplySources, radarCopyDraftSources, effectiveRadarSources, radarSourceSkipped, radarQueryLanes, agentResearchSources, runLaneRadar, mergeRadarSourceRows, scoreInto, normalizeSignal, sortByIntent, mergeSignals, radarQueryMinMap, meetsQueryMin, isFeedVisible, rescoreStaleSignals, feedbackExample, addFeedback, addImplicitFeedback, removeFeedback, pruneFeedback, RADAR_FEEDBACK_IMPLICIT, RADAR_FEEDBACK_SIDES, pruneSeen, signalKey, isExcluded, suggestAction, RADAR_UNJUDGED_CAP, replyContextFrom, resolveReplyPermalink, stampFollowup, stampFollowupEngager, normAuthor, needsAgentFollowupCheck, comparisonBacklog, footprintMentionRate, shareOfVoice, withinLookback } from './radar.mjs';
import { waitingHere } from './reply-spam.mjs';
import { getPosting, getContentLocale, postingConfigError, betaOn } from './config.mjs';
import { tagPostLinks } from './utm.mjs';
import { readLiDocument, sameLiDocument, asLinkedInDocument, laneMediaReady, isPdfName, PDF_REFUSED } from './li-document.mjs';
import { inspectPdf } from './pdf-check.mjs';
import { hasIgPeople, igPeopleOf, takeIgPeople } from './ig-people.mjs';
import { betaAllows, betasAtApproval, betaOffMessage, isBlueskyPost, postPlatforms } from './network-betas.mjs';
import { LATE_CHOICES, lateMinutes, resolveLateChoice, lateSendBlocked } from './late-approval.mjs';
import { nativeHolds, slotKey, postLabel, planMoves } from './slots.mjs';
import { dropMarks, networkName } from './lost-answer.mjs';
import { lostHolds, strayHolds } from './lost-held.mjs';
import { forgetNativeHeld, heldRecord, nativeWork, noteNativeHeld, tidyNativeHeld } from './native-held.mjs';
import { projectBook, slotCampaigns, slotSettings, withSlotLock, clashReport, dropKept, keepClash } from './slot-store.mjs';
import { openPreflight, formatProblem, MEDIA_LIMITS } from './preflight.mjs';
import { openYoutubePacing } from './youtube-pacing.mjs';
import { diagnosisSummaryFor } from './agent-diagnose-view.mjs';
import { humanize, humanizeFields, POST_PROSE_FIELDS } from './humanize.mjs';
import { setupStatus } from './setup.mjs';
import { refuseReviewerActor, REVIEWER_TRUST } from './reviewers.mjs';
import { autoApproveDecision, radarReplyAutoApproveDecision, AUTO_APPROVE_ACTOR, AUTO_APPROVE_DEFAULTS } from './auto-approve.mjs';
// The SAME brand-lint the auto-approve policy and the publish gate use, so the Radar
// auto-reply gate (spec 40 6.7) cannot be laxer than the rest of the pipeline. Issue #40:
// setApproval refuses on the same per-lane verdict the publish fence drops a lane on.
import { captionLintFindings } from './lint.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { cloudEnabledForActive, cloudEnabledForClient } from './cloud-config.mjs';
import { xWeightedLength, X_TWEET_LIMIT, X_TCO_LENGTH } from './x-text.mjs';
// Spec 56: uploadAsset refuses the Studio token file as a filePath source.
import { readUploadSource } from './studio-token.mjs';
import { lostMedia, mediaFates, NATIVE_UPLOAD_LANES } from './media-cleanup.mjs';

const ID_RE = /^[a-zA-Z0-9_-]+$/;
// The four built-in post platforms PLUS any platform a registered lane owns
// (drivers/registry.json, extensibility-sdk.md #3), resolved at call time so a
// dropped-in driver is accepted without a restart. Absent registry -> the four.
const PLATFORMS = () => postPlatforms();
// 'text' is a media-less LinkedIn text/article post (carries an optional `link`);
// the LinkedIn engine posts commentary + an article share with no upload.
// 'poll' (spec 10) is a media-less native-poll TYPE - the question is the caption
// and the choices/duration ride a persisted `poll:{options[],durationMinutes,multiple?}`
// object; each poll-capable lane attaches its native poll at publish time.
// 'carousel' (spec 05) is a media-BACKED multi-image/video album TYPE - the ordered
// slides ride a persisted `mediaItems:[{file}|{path}]` array (the plural of file/path);
// each carousel-capable lane assembles its native album at publish time. Unlike poll it
// is NOT media-less (readiness rides the resolved items, not the media-less predicates).
// 'image' (specs 16/17/39) is a media-BACKED single-image TYPE on reddit (native
// image submission from the local render), pinterest (image pin fetched from the
// public post.imageUrl) and instagram (feed IMAGE container fetched from the same
// URL); every other lane blocks it in platformValidate. Like video it needs a
// render, so it rides the existing media predicates (type!=='text').
const TYPES = ['reel', 'story', 'video', 'text', 'youtube-short', 'youtube-longform', 'poll', 'carousel', 'image', 'nostr-longform'];
// The lanes whose engines publish the single-image `image` TYPE now live in one place -
// IMAGE_LANES in capabilities.mjs, the single source of truth the composer format select
// is twin-guarded against - so the two can never drift (the class of bug that stranded 7
// live X image posts). Every OTHER lane blocks it in platformValidate below, so the
// composer can never strand the type on a lane whose engine cannot publish it.
// The manifest lives under the ACTIVE client's data/ (activeRoot()), resolved at
// call time so withClient()/the active client are honored; the legacy fallback
// (no clients.json) resolves to DATA_ROOT exactly as before.
function manifestPath() {
  return path.join(activeRoot(), 'data', 'plans', 'active-plans.json');
}

// Owner-editable fields plan_update_post may touch. NEVER approval fields
// (approve_post/reject_post own those), never engine-owned publish results,
// never cover (set_cover/clear_cover own that). Derived from the canonical
// POST_CONTENT_FIELDS (the copy an owner reviews) PLUS the two non-content
// scheduling knobs, so the content-hash list and this list can never drift.
const UPDATABLE_FIELDS = [...POST_CONTENT_FIELDS, 'scheduledAt', 'executionMode', 'mediaAfterPost', 'mediaGraceDays'];

// Media after posting (docs/specs/media-cleanup.md section 5): what happens to the post's local
// video once it is done. NOT content (not in POST_CONTENT_FIELDS): setting it never touches the
// approval hash and works on a published post. Only 'delete' and 'keep' are stored; absence means
// "follow the project rule". An edit of only these fields is housekeeping, not a remediation.
export const MEDIA_AFTER_POST_FIELDS = Object.freeze(['mediaAfterPost', 'mediaGraceDays']);
const MEDIA_AFTER_POST_MODES = ['delete', 'keep'];
const MEDIA_AFTER_POST_CLEAR = ['default', 'brand-default'];
export function normalizeMediaAfterPost(v) {
  if (v === undefined) return undefined;
  if (v === null || MEDIA_AFTER_POST_CLEAR.includes(v)) return null;
  return v;
}
function mediaAfterPostProblem(fields) {
  const m = fields.mediaAfterPost;
  if (m !== undefined && m !== null && !MEDIA_AFTER_POST_MODES.includes(m) && !MEDIA_AFTER_POST_CLEAR.includes(m)) {
    return errorBody('invalid_input', "mediaAfterPost must be 'delete', 'keep' or 'default' (null also clears it back to the project rule)");
  }
  const g = fields.mediaGraceDays;
  if (g !== undefined && g !== null && !(Number.isInteger(g) && g >= 0 && g <= 365)) {
    return errorBody('invalid_input', 'mediaGraceDays must be an integer 0-365 (null clears it back to the project grace)');
  }
  return null;
}

// Google Business Profile post intent (post.gbp): the three local-post shapes the
// v4 API publishes. STANDARD is "What's New"; OFFER/EVENT unlock their extra
// fields. CTA action types are the API's own enum (CALL uses the location's
// number, so it carries no URL).
const GBP_TOPICS = ['standard', 'offer', 'event'];
const GBP_CTA_TYPES = ['BOOK', 'ORDER', 'SHOP', 'LEARN_MORE', 'SIGN_UP', 'CALL'];

// Spec 14: rich link/CTA. Telegram inline-button formatting; Discord embeds have
// no format enum (plain title/description/url/color).
const TG_CTA_FORMATS = ['plain', 'html'];

// Spec 26: Discord guild-scheduled-event entity types the Composer's Discord
// event group can author (mirrors the Guild Scheduled Event resource's
// entity_type enum: EXTERNAL=3, VOICE=2, STAGE_INSTANCE=1 - the engine maps
// these strings to the numeric wire values).
const DC_EVENT_ENTITY_TYPES = ['external', 'voice', 'stage'];

// Spec 25: disclosure & interaction settings. TikTok's post_info boolean flags
// (duet/stitch/comment toggles, AI-label, branded-content); X's reply_settings
// enum (who can reply) - X has NO paid-partnership/branded-content create param
// (not API-exposed, UI-only - documented, not shipped). Mastodon's content-warning
// needs no new scope (write:statuses already covers spoiler_text/sensitive).
const TT_INTERACTION_BOOL_KEYS = ['disableComment', 'disableDuet', 'disableStitch', 'aiGenerated', 'brandedContent', 'brandOrganic'];
// X's CREATE enum is following|mentionedUsers|subscribers|verified. 'everyone' is
// NOT a create value - it is the implicit default when reply_settings is OMITTED
// (a read-side value only), and POST /2/tweets 400s on reply_settings:'everyone'.
// So "everyone" is expressed by clearing the field (drop the param), never stored.
const X_REPLY_SETTINGS = ['following', 'mentionedUsers', 'subscribers', 'verified'];

// Spec 50 §7.10: where a post CAME FROM, for any later audit. A closed set, because
// an open provenance string is a claim nobody can verify - absence is the default
// ("authored in the calendar") and 'radar-theme' is the one machine-set marker
// (engageApiPost, the "Respond for me" policy). Create-only: it is not in
// POST_CONTENT_FIELDS, so no edit path can rewrite a post's own history.
const POST_ORIGINS = ['radar-theme'];

// The seven Instagram story sticker kinds (US-FR-04). Per ../platform-constraints.md
// every kind except 'mention' is preview-only via the Graph API: pendpost models +
// previews them, but NEVER claims it applies them automatically (mention is the only
// programmatically-eligible kind, IG-only). The data model captures intent; the
// publish path/checklist surfaces the honesty - it does not over-promise the API.
const STICKER_KINDS = ['poll', 'question', 'link', 'mention', 'location', 'hashtag', 'music'];

// "Does this post have a real Termin?" - the ONE definition, shared by every gate that
// asks it: validateFieldValues (update), createPost (create), reschedulePost, and
// backfillMissingSchedules (repair). A post whose scheduledAt fails this mints zero
// publish lanes (scheduler.lanesFor) and would silently never publish, so the four must
// never drift on what "valid" means. null/undefined are NOT a Termin - that is the whole
// point; the sanctioned "hold" is executionMode:'parked', which keeps the time.
const isTermin = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

// What a project that came back from a copy and was not started may ask a network: questions only.
// Its posts carry the ids of the project it was copied from, so a delete or an edit would hit that one.
const READ_VERBS = new Set(['probe', 'refresh', 'comments', 'mentions', 'zap-provider', 'reviews', 'attributes-get', 'media-list', 'discover', 'presubmit', 'insights',
  'performance', 'demographics', 'followers', 'playlists-list', 'flairs', 'board-list', 'board-sections', 'members', 'newsletters', 'list-get', 'relay-list-get']);

export function execScript(script, args, timeoutMs) {
  if (restoredHeld() && !READ_VERBS.has(args[0]) && !args.includes('--probe')) {
    return Promise.resolve({ err: null, envelope: { ok: false, errorCode: 'restored_hold', error: restoredHoldError().message, results: [] }, stderrTail: '' });
  }
  return new Promise((resolve) => {
    // process.execPath, never bare 'node' (launchd PATH lacks Homebrew/nvm).
    // The engines self-root on PENDPOST_ROOT; point them at the ACTIVE client
    // subtree so refresh/insights operate inside that client's data/ + .env.
    execFile(process.execPath, [script, ...args], { cwd: REPO_ROOT, env: { ...process.env, PENDPOST_ROOT: activeRoot() }, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      let envelope = null;
      try {
        envelope = JSON.parse(String(stdout).trim().split('\n').pop());
      } catch { /* script died before printing an envelope */ }
      resolve({ err, envelope, stderrTail: String(stderr).slice(-400) });
    });
  });
}

function findPlanEntry(campaignId) {
  const { plans, error } = loadManifest();
  if (error) return { error: errorBody('manifest_error', error) };
  const entry = plans.find((p) => p.id === campaignId);
  if (!entry) return { error: errorBody('unknown_campaign', `unknown campaign: ${campaignId}`) };
  return { entry, absPlan: path.resolve(activeRoot(), entry.path) };
}

// An archived campaign takes no new posts. What lives in it can still be edited and published:
// approval is the only publish gate (owner policy 2026-06-19), so this is a rule of creating.
function archivedCampaign(entry) {
  if (entry.active !== false) return null;
  return errorBody('campaign_archived', `the campaign ${entry.id} is archived and takes no new posts: bring it back (campaign_set_active with active: true) or choose another campaign`);
}

function requireIds(campaign, postId = undefined) {
  if (typeof campaign !== 'string' || !ID_RE.test(campaign)) {
    return errorBody('invalid_input', 'campaign must be a [a-zA-Z0-9_-]+ id');
  }
  if (postId !== undefined && (typeof postId !== 'string' || !ID_RE.test(postId))) {
    return errorBody('invalid_input', 'postId must be a [a-zA-Z0-9_-]+ id');
  }
  return null;
}

function requireActor(actor, trusted = false) {
  if (typeof actor !== 'string' || !actor.trim() || actor.trim().toLowerCase() === 'unknown') {
    return errorBody('invalid_input', 'actor is required (who is doing this - e.g. "owner", "agent:claude")');
  }
  // Spoof guard (spec 48 §3.2): the `reviewer:` actor namespace is reserved and
  // minted server-side from a review token. A body-supplied `reviewer:...` actor
  // is refused on EVERY operator write face; only the review ingest, which passes
  // the process-private REVIEWER_TRUST marker through to setApproval, is trusted
  // to carry a reviewer actor.
  if (!trusted) {
    const reserved = refuseReviewerActor(actor);
    if (reserved) return reserved;
  }
  return null;
}

function inFlightGuard(campaign, postId) {
  if (inFlight.has(`${campaign}/${postId}`)) {
    return errorBody('in_flight', `${campaign}/${postId} is being published right now`, { retryAfter: 60 });
  }
  return null;
}

// The files of a post that is being sent are locked like its text and time: the sender is a
// separate program that opens them again by name, so a swap in that moment sends another file
// than the approved one. Compared by name without the ending, over the RAW rows, because the
// file may be gone already (delete, then upload under the same name) and a video and the
// picture beside it (clip.mp4, clip.jpg) go out together.
function filesInFlightGuard(...names) {
  if (!inFlight.size) return null;
  const stem = (f) => path.basename(String(f)).replace(/\.[^.]*$/, '').toLowerCase();
  const wanted = new Set(names.map(stem));
  for (const key of inFlight) {
    const [campaign, postId] = key.split('/');
    const post = rawPostOf(campaign, postId);
    if (!post) continue;
    const refs = [post, ...(Array.isArray(post.mediaItems) ? post.mediaItems : []), post.cover]
      .flatMap((r) => [r?.path, r?.file]).concat(post.captionPath).filter((f) => typeof f === 'string');
    if (refs.some((f) => wanted.has(stem(f)))) return inFlightGuard(campaign, postId);
  }
  return null;
}

export function validateFieldValues(fields, stored = null) {
  const mediaErr = mediaAfterPostProblem(fields);
  if (mediaErr) return mediaErr;
  if (fields.type !== undefined && !TYPES.includes(fields.type)) {
    return errorBody('invalid_input', `type must be one of ${TYPES.join('|')}`);
  }
  if (fields.platforms !== undefined) {
    // Posts on Bluesky are behind a switch. A post that goes there already may be edited while it is off.
    if (Array.isArray(fields.platforms) && fields.platforms.includes('bluesky') && !fields.radarReplyTo && !stored?.platforms?.includes('bluesky') && !betaOn('blueskyPosts')) {
      return errorBody('disabled', betaOffMessage('blueskyPosts'), { feature: 'blueskyPosts' });
    }
    // A Radar reply-to-external post (spec 34) targets its source lane. reddit/mastodon
    // are ordinary post platforms; BLUESKY is a search-only lane (not in allPostPlatforms,
    // so it never appears in the Composer/publish picker) - a reply may always go there, a
    // post only with posting.beta.blueskyPosts (network-betas.mjs postPlatforms).
    const allowed = stored?.platforms?.includes('bluesky') ? [...PLATFORMS(), 'bluesky'] : fields.radarReplyTo ? [...PLATFORMS(), ...radarReplySources(getPosting().radar, radarSourceRows())] : PLATFORMS();
    if (!Array.isArray(fields.platforms) || !fields.platforms.length || fields.platforms.some((p) => !allowed.includes(p))) {
      return errorBody('invalid_input', `platforms must be a non-empty array out of ${allowed.join('|')}`);
    }
  }
  // A Termin (date+time) is mandatory: a post with no scheduledAt mints zero
  // publish lanes (scheduler.lanesFor) and would silently never publish. So an
  // OFFERED scheduledAt may not be null - it must be a valid ISO datetime.
  // (Omitting it entirely on a partial update is fine - undefined is skipped;
  // the sanctioned "hold" is executionMode:'parked', which keeps the time.)
  if (fields.scheduledAt !== undefined && !isTermin(fields.scheduledAt)) {
    return errorBody('invalid_input', 'scheduledAt must be an ISO-8601 datetime');
  }
  if (fields.executionMode !== undefined && !['fully-scheduled', 'parked'].includes(fields.executionMode)) {
    return errorBody('invalid_input', 'executionMode must be fully-scheduled|parked');
  }
  // xReplyTo references a sibling POST id (not a tweet id) - same charset as ids.
  if (fields.xReplyTo !== undefined && fields.xReplyTo !== null && (typeof fields.xReplyTo !== 'string' || !ID_RE.test(fields.xReplyTo))) {
    return errorBody('invalid_input', 'xReplyTo must be a [a-zA-Z0-9_-]+ post id (or null)');
  }
  // radarReplyTo (spec 34) generalizes xReplyTo to an EXTERNAL thread: { url, source,
  // externalId, resolvedId? }. Fail-closed shape validation: url is an absolute http(s)
  // URL, source is a reply-capable Radar source (reddit/mastodon/bluesky - NOT the
  // surface-only hackernews), externalId is a bounded opaque token (platform ids: reddit
  // t1_/t3_ fullnames, mastodon numeric, bluesky at:// uris). null clears it. Never a
  // media/type change - it is a text reply.
  if (fields.radarReplyTo !== undefined && fields.radarReplyTo !== null) {
    const r = fields.radarReplyTo;
    if (typeof r !== 'object' || Array.isArray(r)) {
      return errorBody('invalid_input', 'radarReplyTo must be an object { url, source, externalId } (or null)');
    }
    if (typeof r.url !== 'string' || !/^https?:\/\//.test(r.url)) {
      return errorBody('invalid_input', 'radarReplyTo.url must be an absolute http(s) URL');
    }
    const replyable = radarReplySources(getPosting().radar, radarSourceRows());
    if (!replyable.includes(r.source)) {
      return errorBody('invalid_input', `radarReplyTo.source must be a reply-capable Radar source (${replyable.join('|')})`);
    }
    if (typeof r.externalId !== 'string' || !/^[A-Za-z0-9_:/.@%-]{1,300}$/.test(r.externalId)) {
      return errorBody('invalid_input', 'radarReplyTo.externalId must be a bounded opaque id ([A-Za-z0-9_:/.@%-], 1-300 chars)');
    }
    if (r.resolvedId !== undefined && r.resolvedId !== null && (typeof r.resolvedId !== 'string' || r.resolvedId.length > 300)) {
      return errorBody('invalid_input', 'radarReplyTo.resolvedId must be a string (or null)');
    }
    // parentExternalId (R11/N2): a DEEPER reply target than externalId - the author's
    // follow-up comment id (reddit t1_ fullname, mastodon status id, bluesky at:// uri). When
    // present the source engine threads the reply UNDER it instead of the thread root, so a
    // round-2 answer continues the conversation. Same bounded opaque charset as externalId; the
    // engine falls back to externalId when it is absent (an honest root reply, never a broken
    // target). queueRadarReply vets it against the captured author-reply id before it lands here.
    if (r.parentExternalId !== undefined && r.parentExternalId !== null && (typeof r.parentExternalId !== 'string' || !/^[A-Za-z0-9_:/.@%-]{1,300}$/.test(r.parentExternalId))) {
      return errorBody('invalid_input', 'radarReplyTo.parentExternalId must be a bounded opaque id ([A-Za-z0-9_:/.@%-], 1-300 chars, or null)');
    }
    // The DISPLAY-ONLY context snapshot (author / community / excerpt): what the approver
    // reads to know which question they are answering. queueRadarReply projects it from the
    // cached signal via radar.mjs#replyContextFrom; it is validated here because createPost
    // is the one door every post walks through, including an agent-authored one.
    //
    // These NEVER address anything. The reply fires at url/source/externalId above, so a
    // wrong excerpt is a cosmetic defect, not a mis-sent reply. Bounded so a hostile or
    // sloppy caller cannot inflate the plan file with a whole thread.
    for (const [k, max] of [['author', 120], ['community', 120], ['excerpt', RADAR_EXCERPT_MAX], ['reason', RADAR_EXCERPT_MAX]]) {
      if (r[k] !== undefined && (typeof r[k] !== 'string' || r[k].length > max)) {
        return errorBody('invalid_input', `radarReplyTo.${k} must be a string of at most ${max} chars (display-only context)`);
      }
    }
    if (r.intentScore !== undefined && r.intentScore !== null && !(typeof r.intentScore === 'number' && r.intentScore >= 0 && r.intentScore <= 100)) {
      return errorBody('invalid_input', 'radarReplyTo.intentScore must be a number 0-100 (display-only context)');
    }
    // WRONG-TARGET guard (spec 34 safety review): a Radar reply MUST target exactly its
    // source lane - platforms:[source]. Reject a source<->platform MISMATCH (e.g.
    // platforms:['mastodon'] + radarReplyTo.source:'reddit'), which would otherwise fire a
    // Mastodon reply to whatever status carries the reddit id - a human approves one thread
    // but the reply lands elsewhere. Checked whenever platforms is supplied alongside
    // radarReplyTo (always true on create); the per-engine fire-time guard is the backstop.
    if (Array.isArray(fields.platforms) && !(fields.platforms.length === 1 && fields.platforms[0] === r.source)) {
      return errorBody('invalid_input', `a radar reply must target exactly its source lane: platforms must be ["${r.source}"] to match radarReplyTo.source`);
    }
  }
  for (const k of ['caption', 'firstComment', 'title', 'file', 'path', 'link', 'image', 'imageUrl', 'description', 'liDescription', 'xCaption', 'tags', 'blogSlug', 'audience', 'captionPath', 'captionLang', 'language', 'body', 'excerpt', 'canonicalUrl', 'mastodonCaption', 'nostrCaption', 'tgCaption', 'dcCaption', 'ttCaption', 'igCaption', 'fbCaption', 'liCaption', 'bskyCaption', 'redditText', 'redditUrl', 'redditFlairId', 'redditFlairText', 'redditSubreddit', 'pinTitle', 'pinDescription', 'pinBoardSection', 'altText', 'newsletter', 'emailSegment', 'metaTitle', 'metaDescription', 'wpCategories', 'featureImageAlt', 'spoilerText', 'dcThreadName', 'dcThreadId']) {
    if (fields[k] !== undefined && fields[k] !== null && typeof fields[k] !== 'string') {
      return errorBody('invalid_input', `${k} must be a string`);
    }
  }
  if (fields.bskyCard !== undefined && fields.bskyCard !== null && typeof fields.bskyCard !== 'boolean') return errorBody('invalid_input', 'bskyCard must be true or false');
  if (fields.liDocument !== undefined && fields.liDocument !== null && (typeof fields.liDocument !== 'object' || Array.isArray(fields.liDocument))) {
    return errorBody('invalid_input', 'liDocument must be { path, title } (or null)');
  }
  // captionPath names a subtitle file the YouTube engine reads and uploads at publish. Only a
  // subtitle file (.srt/.vtt) outside any dot directory may be named, so an agent cannot point it
  // at a .env, a key or any other local file (security audit 2026-11). The engine re-checks the
  // real path and the content before it uploads anything.
  if (typeof fields.captionPath === 'string' && fields.captionPath) {
    const cp = fields.captionPath;
    if (!/\.(srt|vtt)$/i.test(cp) || cp.split(/[\\/]/).some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..') || cp.includes('\0')) {
      return errorBody('invalid_input', 'captionPath must name a subtitle file (.srt or .vtt) outside any dot directory');
    }
  }
  // language is the post's own language, a BCP-47 tag ('de', 'de-CH'). YouTube declares the
  // upload in it in place of the brand's content language. A value that is not a language
  // tag is refused here: the engine would otherwise fall back and upload the video under
  // the wrong language without saying so. '' or null clears it back to the brand language.
  if (typeof fields.language === 'string' && fields.language && !isLanguageTag(fields.language)) {
    return errorBody('invalid_input', `language must be a BCP-47 language tag such as "de" or "de-CH" (got ${JSON.stringify(fields.language.slice(0, 40))})`);
  }
  // link (article URL), image (article-card/hero thumbnail URL), imageUrl (the
  // public Pinterest pin image / Reddit video poster), redditUrl (the Reddit link
  // submission target, spec 16) and canonicalUrl (the article's canonical source)
  // are absolute http(s) URLs.
  for (const k of ['link', 'image', 'imageUrl', 'redditUrl', 'canonicalUrl']) {
    if (fields[k] !== undefined && fields[k] !== null && fields[k] !== '' && !/^https?:\/\//.test(fields[k])) {
      return errorBody('invalid_input', `${k} must be an absolute http(s) URL`);
    }
  }
  // redditFlairId (spec 16) is a Reddit link-flair TEMPLATE id - the API's own
  // [a-zA-Z0-9-] charset (a UUID-shaped token), never free text.
  if (fields.redditFlairId !== undefined && fields.redditFlairId !== null && fields.redditFlairId !== '' && !/^[a-zA-Z0-9-]+$/.test(fields.redditFlairId)) {
    return errorBody('invalid_input', 'redditFlairId must be a Reddit flair template id ([a-zA-Z0-9-])');
  }
  // redditSubreddit (spec 36) is a subreddit NAME - Reddit's own [A-Za-z0-9_], 3-21
  // chars (a leading r/ is stripped). Falls back to the connection default when unset.
  if (fields.redditSubreddit !== undefined && fields.redditSubreddit !== null && fields.redditSubreddit !== '' && !/^[A-Za-z0-9_]{3,21}$/.test(String(fields.redditSubreddit).replace(/^\/?r\//, ''))) {
    return errorBody('invalid_input', 'redditSubreddit must be a subreddit name ([A-Za-z0-9_], 3-21 chars)');
  }
  // pinBoardSection (spec 17) is a Pinterest board-SECTION id - a [A-Za-z0-9]
  // token from pinterest_list_board_sections, never a URL or free text.
  if (fields.pinBoardSection !== undefined && fields.pinBoardSection !== null && fields.pinBoardSection !== '' && !/^[A-Za-z0-9]+$/.test(fields.pinBoardSection)) {
    return errorBody('invalid_input', 'pinBoardSection must be a Pinterest board-section id ([A-Za-z0-9])');
  }
  // ghostEmail: "also send this article as a Ghost newsletter" - a plain opt-in flag.
  if (fields.ghostEmail !== undefined && fields.ghostEmail !== null && typeof fields.ghostEmail !== 'boolean') {
    return errorBody('invalid_input', 'ghostEmail must be a boolean');
  }
  // emailOnly: spec 01 - Ghost SENDS the post (member email) without web-publishing it.
  if (fields.emailOnly !== undefined && fields.emailOnly !== null && typeof fields.emailOnly !== 'boolean') {
    return errorBody('invalid_input', 'emailOnly must be a boolean');
  }
  // publishAsDraft: spec 27 - hand off a native WordPress draft / the TikTok
  // inbox instead of a live publish. Never touches the approval gate itself.
  if (fields.publishAsDraft !== undefined && fields.publishAsDraft !== null && typeof fields.publishAsDraft !== 'boolean') {
    return errorBody('invalid_input', 'publishAsDraft must be a boolean');
  }
  // Issue #39: youtubeCategoryId must be one of YouTube's ASSIGNABLE standard category ids
  // (a string, as the Data API takes it); '' or null clears it back to the brand default.
  // containsSyntheticMedia is the altered/synthetic disclosure, a plain boolean.
  if (fields.youtubeCategoryId !== undefined && fields.youtubeCategoryId !== null && fields.youtubeCategoryId !== ''
    && (typeof fields.youtubeCategoryId !== 'string' || !YT_CATEGORY_IDS.includes(fields.youtubeCategoryId))) {
    return errorBody('invalid_input', `youtubeCategoryId must be one of YouTube's assignable category ids as a string: ${YT_CATEGORY_IDS.map(ytCategoryLabel).join(', ')}`);
  }
  if (fields.containsSyntheticMedia !== undefined && fields.containsSyntheticMedia !== null && typeof fields.containsSyntheticMedia !== 'boolean') {
    return errorBody('invalid_input', 'containsSyntheticMedia must be a boolean (true discloses altered or synthetic content to YouTube)');
  }
  if (fields.madeForKids !== undefined && fields.madeForKids !== null && typeof fields.madeForKids !== 'boolean') {
    return errorBody('invalid_input', 'madeForKids must be a boolean (true tells YouTube that the video is made for children)');
  }
  // "Also as story": a plain boolean. Whether it can apply (type, platforms) depends on
  // the RESULTING post, so createPost/updatePost judge that on the merged post.
  if (fields.alsoStory !== undefined && fields.alsoStory !== null && typeof fields.alsoStory !== 'boolean') {
    return errorBody('invalid_input', 'alsoStory must be a boolean (true also publishes the photo or video as a story on Instagram and Facebook Page)');
  }
  // liAuthor: LinkedIn per-post author target (organization Company Page | member personal
  // profile). Value-validated only, like every other lane-specific field; readiness (member
  // needs a captured person URN) is a platform_validate concern, not an input error.
  if (fields.liAuthor !== undefined && fields.liAuthor !== null && fields.liAuthor !== '' && !['organization', 'member'].includes(fields.liAuthor)) {
    return errorBody('invalid_input', 'liAuthor must be one of organization|member');
  }
  // gbp: { topic, ctaType?, ctaUrl?, eventTitle?, eventStart?, eventEnd?,
  // couponCode?, redeemUrl?, terms? }; null clears it. Validate the envelope +
  // enums + URL/date shapes, NOT cross-field completeness (the engine warn-skips
  // an event post without dates, mirroring how a missing caption is handled).
  if (fields.gbp !== undefined && fields.gbp !== null) {
    const g = fields.gbp;
    if (typeof g !== 'object' || Array.isArray(g)) {
      return errorBody('invalid_input', 'gbp must be an object { topic, ctaType?, ctaUrl?, ... } (or null)');
    }
    if (!GBP_TOPICS.includes(g.topic)) {
      return errorBody('invalid_input', `gbp.topic must be one of ${GBP_TOPICS.join('|')}`);
    }
    if (g.ctaType !== undefined && g.ctaType !== null && !GBP_CTA_TYPES.includes(g.ctaType)) {
      return errorBody('invalid_input', `gbp.ctaType must be one of ${GBP_CTA_TYPES.join('|')}`);
    }
    for (const k of ['ctaUrl', 'redeemUrl']) {
      if (g[k] !== undefined && g[k] !== null && g[k] !== '' && !/^https?:\/\//.test(g[k])) {
        return errorBody('invalid_input', `gbp.${k} must be an absolute http(s) URL`);
      }
    }
    for (const k of ['eventTitle', 'couponCode', 'terms']) {
      if (g[k] !== undefined && g[k] !== null && typeof g[k] !== 'string') {
        return errorBody('invalid_input', `gbp.${k} must be a string`);
      }
    }
    for (const k of ['eventStart', 'eventEnd']) {
      if (g[k] !== undefined && g[k] !== null && Number.isNaN(Date.parse(g[k]))) {
        return errorBody('invalid_input', `gbp.${k} must be an ISO-8601 date`);
      }
    }
  }
  // poll (spec 10): { options: string[], durationMinutes: positive integer,
  // multiple?: boolean }; null clears it. Validate the ENVELOPE + member types
  // only - the min-2/per-lane-cap READINESS check lives in platformValidate
  // (mirroring how gbp's event-completeness is checked there, not here), so a poll
  // with too few options is still SAVEABLE as a draft and surfaces its blocking
  // problem via Prüfen rather than failing the create/update outright.
  if (fields.poll !== undefined && fields.poll !== null) {
    const p = fields.poll;
    if (typeof p !== 'object' || Array.isArray(p)) {
      return errorBody('invalid_input', 'poll must be an object { options: string[], durationMinutes, multiple? } (or null)');
    }
    if (!Array.isArray(p.options) || p.options.some((o) => typeof o !== 'string' || !o.trim())) {
      return errorBody('invalid_input', 'poll.options must be an array of non-empty strings');
    }
    if (!Number.isInteger(p.durationMinutes) || p.durationMinutes <= 0) {
      return errorBody('invalid_input', 'poll.durationMinutes must be a positive integer (minutes)');
    }
    if (p.multiple !== undefined && p.multiple !== null && typeof p.multiple !== 'boolean') {
      return errorBody('invalid_input', 'poll.multiple must be a boolean');
    }
  }
  // mediaItems (spec 05): the ordered native-carousel slide set - an array of <=20
  // objects, each carrying a string `file` XOR `path` (a relative ref under data/media,
  // the plural of the single-media file/path). null clears it. Validate the ENVELOPE +
  // member shape only - the min-2/per-lane-cap READINESS check lives in platformValidate
  // (mirroring the poll block above), so an under-count carousel is still SAVEABLE as a
  // draft and surfaces its blocking problem via Pruefen rather than failing create/update.
  // The structural bound is the MAX any lane supports (LinkedIn/Reddit 20, CAROUSEL_LANE_LIMITS)
  // so a lawful 20-slide LinkedIn carousel SAVES; the tighter per-lane cap (Facebook 10, X 4, ...)
  // is enforced by Pruefen, exactly the poll precedent (shape-permissive create, readiness
  // enforces) - it must NOT reject at create/update or the Composer offers a carousel it 400s.
  if (fields.mediaItems !== undefined && fields.mediaItems !== null) {
    const items = fields.mediaItems;
    if (!Array.isArray(items)) {
      return errorBody('invalid_input', 'mediaItems must be an array of { file } | { path } refs (or null)');
    }
    if (items.length > 20) {
      return errorBody('invalid_input', `mediaItems allows at most 20 items (has ${items.length})`);
    }
    for (const it of items) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) {
        return errorBody('invalid_input', 'each mediaItems entry must be an object { file } or { path }');
      }
      const hasFile = typeof it.file === 'string' && it.file.trim();
      const hasPath = typeof it.path === 'string' && it.path.trim();
      if (!hasFile && !hasPath) {
        return errorBody('invalid_input', 'each mediaItems entry needs a non-empty string file or path');
      }
      if (hasFile && hasPath) {
        return errorBody('invalid_input', 'each mediaItems entry takes file XOR path, not both');
      }
      // Spec 39: an OPTIONAL per-slide public `url` (absolute http(s)) alongside the
      // local ref - the transport for IG image children + pinterest per-slide URLs
      // (the URL-only lanes; lib/public-media.mjs effectiveSlideUrl resolves it).
      // Shape-checked here so a junk URL fails at save, not at the platform.
      if (it.url !== undefined && it.url !== null) {
        if (typeof it.url !== 'string' || !/^https?:\/\/\S+$/i.test(it.url.trim())) {
          return errorBody('invalid_input', 'a mediaItems entry url must be an absolute http(s) URL (or omitted)');
        }
      }
    }
  }
  // tgCta: Telegram inline CTA buttons + link-preview/format control (spec 14).
  // { buttons?: [{label,url}], linkPreview?: boolean, format?: 'plain'|'html' };
  // null clears it. Each button url reuses the http(s) URL rule above.
  if (fields.tgCta !== undefined && fields.tgCta !== null) {
    const c = fields.tgCta;
    if (typeof c !== 'object' || Array.isArray(c)) {
      return errorBody('invalid_input', 'tgCta must be an object { buttons?, linkPreview?, format? } (or null)');
    }
    if (c.buttons !== undefined) {
      if (!Array.isArray(c.buttons)) {
        return errorBody('invalid_input', 'tgCta.buttons must be an array');
      }
      for (const b of c.buttons) {
        if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.label !== 'string' || !b.label.trim()) {
          return errorBody('invalid_input', 'each tgCta button must be an object { label: non-empty string, url: http(s) URL }');
        }
        if (typeof b.url !== 'string' || !/^https?:\/\//.test(b.url)) {
          return errorBody('invalid_input', 'each tgCta button url must be an absolute http(s) URL');
        }
      }
    }
    if (c.linkPreview !== undefined && c.linkPreview !== null && typeof c.linkPreview !== 'boolean') {
      return errorBody('invalid_input', 'tgCta.linkPreview must be a boolean');
    }
    if (c.format !== undefined && c.format !== null && !TG_CTA_FORMATS.includes(c.format)) {
      return errorBody('invalid_input', `tgCta.format must be one of ${TG_CTA_FORMATS.join('|')}`);
    }
  }
  // dcEmbed: Discord rich embed card (spec 14). { title?, description?, url?,
  // color? }; null clears it. No `components`/buttons field until the
  // app-owned-webhook path exists (Pattern P9) - never accept one here.
  if (fields.dcEmbed !== undefined && fields.dcEmbed !== null) {
    const d = fields.dcEmbed;
    if (typeof d !== 'object' || Array.isArray(d)) {
      return errorBody('invalid_input', 'dcEmbed must be an object { title?, description?, url?, color? } (or null)');
    }
    for (const k of ['title', 'description']) {
      if (d[k] !== undefined && d[k] !== null && typeof d[k] !== 'string') {
        return errorBody('invalid_input', `dcEmbed.${k} must be a string`);
      }
    }
    if (d.url !== undefined && d.url !== null && d.url !== '' && !/^https?:\/\//.test(d.url)) {
      return errorBody('invalid_input', 'dcEmbed.url must be an absolute http(s) URL');
    }
    if (d.color !== undefined && d.color !== null && (!Number.isInteger(d.color) || d.color < 0 || d.color > 0xFFFFFF)) {
      return errorBody('invalid_input', 'dcEmbed.color must be an integer 0-16777215 (0x000000-0xFFFFFF)');
    }
  }
  // dcEvent: a Discord guild-scheduled-event intent (spec 26), modelled on the
  // gbp clause above. { name, startTime (ISO), endTime? (ISO), location?,
  // entityType? ('external'|'voice'|'stage'), channelId? }; null clears it.
  // UNLIKE gbp's event fields (which the ENGINE warn-skips at fire time, since a
  // gbp post rides the deferred publish-due path), a dcEvent has NO deferred
  // readiness gate to catch an incomplete group later - discordScheduleEvent is
  // an ON-DEMAND, confirm-gated write that calls the live Discord API directly,
  // so an incomplete group reaching it would surface a raw HTTP 400 with no
  // earlier catch (spec 26 review, MAJOR-1). Enforce entity-type completeness
  // HERE (belt) and again in cmdScheduleEvent's pre-flight guard (suspenders,
  // for a hand-edited/migrated plan that never passed through this gate).
  if (fields.dcEvent !== undefined && fields.dcEvent !== null) {
    const e = fields.dcEvent;
    if (typeof e !== 'object' || Array.isArray(e)) {
      return errorBody('invalid_input', 'dcEvent must be an object { name, startTime, endTime?, location?, entityType?, channelId? } (or null)');
    }
    if (typeof e.name !== 'string' || !e.name.trim()) {
      return errorBody('invalid_input', 'dcEvent.name is required (a non-empty string)');
    }
    if (typeof e.startTime !== 'string' || Number.isNaN(Date.parse(e.startTime))) {
      return errorBody('invalid_input', 'dcEvent.startTime must be an ISO-8601 datetime');
    }
    if (e.endTime !== undefined && e.endTime !== null && (typeof e.endTime !== 'string' || Number.isNaN(Date.parse(e.endTime)))) {
      return errorBody('invalid_input', 'dcEvent.endTime must be an ISO-8601 datetime');
    }
    if (e.location !== undefined && e.location !== null) {
      if (typeof e.location !== 'string') return errorBody('invalid_input', 'dcEvent.location must be a string');
      if (e.location.length > 100) return errorBody('invalid_input', 'dcEvent.location must be at most 100 characters (Discord entity_metadata.location)');
    }
    if (e.entityType !== undefined && e.entityType !== null && !DC_EVENT_ENTITY_TYPES.includes(e.entityType)) {
      return errorBody('invalid_input', `dcEvent.entityType must be one of ${DC_EVENT_ENTITY_TYPES.join('|')}`);
    }
    if (e.channelId !== undefined && e.channelId !== null && typeof e.channelId !== 'string') {
      return errorBody('invalid_input', 'dcEvent.channelId must be a string');
    }
    // Discord's REQUIRED fields per entity type, checked BEFORE a live event is
    // ever created: VOICE/STAGE need a channelId; EXTERNAL (entityType unset/
    // null - the default, and the ONLY type the Composer's authoring surface can
    // produce) needs both an endTime and a non-empty location.
    const isVoiceOrStage = e.entityType === 'voice' || e.entityType === 'stage';
    if (isVoiceOrStage) {
      if (typeof e.channelId !== 'string' || !e.channelId.trim()) {
        return errorBody('invalid_input', 'dcEvent.channelId is required for a voice/stage event');
      }
    } else {
      if (typeof e.endTime !== 'string' || !e.endTime.trim()) {
        return errorBody('invalid_input', 'dcEvent.endTime is required for an external event (or set entityType to voice|stage)');
      }
      if (typeof e.location !== 'string' || !e.location.trim()) {
        return errorBody('invalid_input', 'dcEvent.location is required for an external event (1-100 chars)');
      }
    }
  }
  // xReplySettings: X's reply_settings enum (who may reply to the tweet). null
  // clears it, falling back to X's own default (everyone).
  if (fields.xReplySettings !== undefined && fields.xReplySettings !== null && !X_REPLY_SETTINGS.includes(fields.xReplySettings)) {
    return errorBody('invalid_input', `xReplySettings must be one of ${X_REPLY_SETTINGS.join('|')}`);
  }
  // origin: the spec 50 §7.10 provenance marker. Absent (or empty) is the default -
  // the post was authored in the calendar; 'radar-theme' says the "Respond for me"
  // policy wrote it out of a Radar theme. A closed set, same shape as the enum above.
  if (fields.origin !== undefined && fields.origin !== null && fields.origin !== '' && !POST_ORIGINS.includes(fields.origin)) {
    return errorBody('invalid_input', `origin must be one of ${POST_ORIGINS.join('|')}`);
  }
  // ttInteraction: TikTok interaction/disclosure post_info flags (spec 25).
  // { disableComment?, disableDuet?, disableStitch?, aiGenerated?, brandedContent?,
  // brandOrganic?: boolean, coverTimestampMs?: non-negative integer }; null clears
  // it. Envelope + type validation only - TikTok enforces the branded-content/
  // wider-privacy audit gate server-side (Pattern P9, mirrors privacyFor below).
  if (fields.ttInteraction !== undefined && fields.ttInteraction !== null) {
    const i = fields.ttInteraction;
    if (typeof i !== 'object' || Array.isArray(i)) {
      return errorBody('invalid_input', 'ttInteraction must be an object { disableComment?, disableDuet?, disableStitch?, aiGenerated?, brandedContent?, brandOrganic?, coverTimestampMs? } (or null)');
    }
    for (const k of TT_INTERACTION_BOOL_KEYS) {
      if (i[k] !== undefined && i[k] !== null && typeof i[k] !== 'boolean') {
        return errorBody('invalid_input', `ttInteraction.${k} must be a boolean`);
      }
    }
    if (i.coverTimestampMs !== undefined && i.coverTimestampMs !== null && (!Number.isInteger(i.coverTimestampMs) || i.coverTimestampMs < 0)) {
      return errorBody('invalid_input', 'ttInteraction.coverTimestampMs must be a non-negative integer');
    }
  }
  // hashtags: the topic tags of a Nostr article, an array of strings. null clears it.
  if (fields.hashtags !== undefined && fields.hashtags !== null) {
    if (!Array.isArray(fields.hashtags) || fields.hashtags.some((t) => typeof t !== 'string')) {
      return errorBody('invalid_input', 'hashtags must be an array of strings');
    }
  }
  // interactiveStory: { stickers: [ { kind, ...fields, x?, y? } ] }; null clears it.
  // Validate the envelope + each sticker's kind + optional 0..1 x/y layout, NOT every
  // per-kind field (the kinds carry free-form authoring fields the composer owns).
  if (fields.interactiveStory !== undefined && fields.interactiveStory !== null) {
    const is = fields.interactiveStory;
    if (typeof is !== 'object' || Array.isArray(is)) {
      return errorBody('invalid_input', 'interactiveStory must be an object { stickers: [...] } (or null)');
    }
    if (is.stickers !== undefined) {
      if (!Array.isArray(is.stickers)) {
        return errorBody('invalid_input', 'interactiveStory.stickers must be an array');
      }
      for (const s of is.stickers) {
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
          return errorBody('invalid_input', 'each interactiveStory sticker must be an object');
        }
        if (!STICKER_KINDS.includes(s.kind)) {
          return errorBody('invalid_input', `sticker kind must be one of ${STICKER_KINDS.join('|')}`);
        }
        for (const axis of ['x', 'y']) {
          if (s[axis] !== undefined && (typeof s[axis] !== 'number' || s[axis] < 0 || s[axis] > 1)) {
            return errorBody('invalid_input', `sticker ${axis} must be a number between 0 and 1`);
          }
        }
      }
    }
  }
  return null;
}

// H3: keep a post's media shape coherent with its TYPE. A carousel's slides live on
// mediaItems[]; its single file/path is meaningless and actively harmful, because
// normalizePost still derives media.file/url/path/cover/resolution from it. A leftover
// path made a switched post paint the old video, UNLOCK the cover editor (gated on
// media.url), let set_cover stamp a cover onto a video that will never publish, and
// poison the in-use map.
//
// Switching AWAY from carousel deliberately KEEPS mediaItems. Deleting them would
// destroy up to 20 authored slides on a mis-click, and the type gate in
// plans.postMediaPaths already makes the orphan inert: it claims no file, and
// resolveMediaItems returns [] for a non-carousel so nothing renders it.
//
// Keyed on the RESULTING type rather than on "did the type change", so a legacy album
// that already carries a stale path is healed on its next save instead of needing a
// migration.
function reconcileTypeMedia(post) {
  if (post.type === 'carousel') {
    delete post.file;
    delete post.path;
  }
}

// ---------- the next free slot (lib/slots.mjs) ----------

// scheduledAt: 'next' = pendpost picks the time while it writes. Always under withSlotLock, so two
// callers never get the same slot.
const NEXT_SLOT = 'next';
// A late post must land somewhere: search a year, not the 60 days a person is offered.
const LATE_HORIZON_DAYS = 366;
const noTimesText = 'these networks have no posting time in this project (posting_times)';
const noSlot = (none = false) => Object.assign(new Error(none ? `${noTimesText}, so there is no free slot: pick a time. Nothing was changed.` : 'no free slot in the next 60 days: pick a time. Nothing was changed.'), { code: 'invalid_input' });
const hasNoTimes = (campaign, plan, post) => projectBook({ fresh: { [campaign]: plan } }).noTimes(campaign, post.platforms || []);

// The next free slot for a post, or null. `plan` is the campaign's plan as the caller holds it.
function pickSlot(campaign, plan, post, { horizonDays } = {}) {
  const book = projectBook({ fresh: { [campaign]: plan } });
  const slot = book.next({ campaign, platforms: post.platforms || [], exclude: new Set([slotKey(campaign, post.id), ...book.threadOf(slotKey(campaign, post.id))]), ...(horizonDays ? { horizonDays } : {}) });
  return slot ? slot.at : null;
}

// The parts of a thread go out together, so "next" moves all of them or none.
const waitingParts = (book, campaign, plan, postId) => {
  const thread = new Set(book.threadOf(slotKey(campaign, postId)));
  return (plan.posts || []).filter((p) => p.status !== 'posted' && thread.has(slotKey(campaign, p.id))).map((p) => p.id);
};
const threadTogether = (ids) => `part of a thread, whose parts go out together: move ${ids.join(', ')} too, in one plan_bulk_write call with "next" for each part`;

// The same for a post that is being created: a further part of a thread goes out with the part it
// answers, so it takes that time. Also when another post holds it on a network only this part uses:
// that is a clash like any other, and the answer names it.
function pickNewSlot(campaign, plan, post) {
  const parent = post.xReplyTo ? (plan.posts || []).find((p) => p.id === post.xReplyTo) : null;
  if (parent && Date.parse(parent.scheduledAt || '') > Date.now()) return parent.scheduledAt;
  const at = pickSlot(campaign, plan, post);
  if (!at) throw noSlot(hasNoTimes(campaign, plan, post));
  return at;
}

// ---------- post CRUD ----------

// A copy (post.copyOf) brings everything the owner wrote or chose along, and nothing that
// belongs to the life of the original: no approval, no publish record or native id, no hold, no
// time. A Radar reply target stays behind too, a second answer in the same thread is never meant.
const COPY_FIELDS = [...POST_CONTENT_FIELDS.filter((k) => k !== 'radarReplyTo'), 'mediaAfterPost', 'mediaGraceDays'];

// The copied fields under what the caller sent (theirs win, null clears). A file name is read
// from the campaign's own folder, so a copy into another campaign names the file by its path.
function copiedPost({ copyOf, ...own }, campaign) {
  if (typeof copyOf !== 'object' || Array.isArray(copyOf)) return { error: errorBody('invalid_input', 'copyOf must be { campaign, id }') };
  const from = copyOf.campaign || campaign;
  const idErr = requireIds(from, copyOf.id);
  if (idErr) return { error: idErr };
  const found = findPlanEntry(from);
  if (found.error) return { error: found.error };
  let plan;
  try { plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8')); } catch (err) { return { error: errorBody('engine_failure', err.message) }; }
  const source = (plan.posts || []).find((p) => p.id === copyOf.id);
  if (!source) return { error: errorBody('unknown_post', `unknown post to copy: ${from}/${copyOf.id}`) };
  const fields = {};
  for (const k of COPY_FIELDS) if (source[k] !== undefined && source[k] !== null) fields[k] = structuredClone(source[k]);
  const badRef = ['path', 'file'].find((k) => own[k] !== undefined && own[k] !== null && typeof own[k] !== 'string');
  if (badRef) return { error: errorBody('invalid_input', `${badRef} must be a string`) };
  const media = resolveMediaPath(plan, source);
  const absOwn = own.path ? path.resolve(activeRoot(), own.path) : null;
  const otherMedia = Boolean(own.file || own.mediaItems?.length || (absOwn && absOwn !== media) || (own.path === null && media));
  if (own.file || own.path || (own.path === null && media)) { delete fields.file; delete fields.path; }
  const merged = { ...fields, ...own };
  if (from !== campaign) {
    const byPath = (ref) => {
      const abs = ref?.file && !ref.path ? resolveMediaPath(plan, { file: ref.file }) : null;
      if (!abs) return ref;
      const { file: _file, ...rest } = ref;
      return { ...rest, path: path.relative(activeRoot(), abs) };
    };
    if (!own.file && merged.file) {
      const abs = byPath({ file: merged.file });
      if (abs.path) { delete merged.file; merged.path = merged.path || abs.path; }
    }
    if (Array.isArray(merged.mediaItems)) merged.mediaItems = merged.mediaItems.map(byPath);
    // The post this one answers on X lives in the other campaign and would hold the copy forever.
    if (own.xReplyTo === undefined || own.xReplyTo === source.xReplyTo) delete merged.xReplyTo;
  }
  return { post: merged, cover: source.cover && !otherMedia ? source.cover : null, document: source.liDocument || null };
}

// The PDF for LinkedIn on its way into the plan (lib/li-document.mjs): what is stored is read from
// the file, never taken from the caller. `stored` is what the post (or the copied one) has now.
// { value } or { error }. The PDF the post already has may always stay, anything new needs the switch.
async function takeLiDocument(value, stored = null) {
  if (value === null || value === undefined) return { value };
  const same = sameLiDocument(value, stored);
  if (same && value.sha256 === stored.sha256) return { value: stored };
  if (!same && !betaOn('linkedinFiles')) return { error: errorBody('disabled', betaOffMessage('linkedinFiles'), { feature: 'linkedinFiles' }) };
  const read = await readLiDocument(value);
  if (read.error) return same && read.error.reason === 'missing' ? { value: stored } : { error: errorBody('invalid_input', read.error.message, read.error.reason ? { reason: `pdf_${read.error.reason}` } : {}) };
  if (same && read.value.sha256 !== stored.sha256 && !betaOn('linkedinFiles')) return { error: errorBody('disabled', betaOffMessage('linkedinFiles'), { feature: 'linkedinFiles' }) };
  return read;
}

// People on Instagram (lib/ig-people.mjs). `stored` is what the post has now: with the beta off names
// can only be taken away.
function takePeople(value, stored = null) {
  const { value: people, error } = takeIgPeople(value, stored);
  return error ? { error: errorBody(error.code, error.message, error.code === 'disabled' ? { feature: 'instagramPeople' } : {}) } : { people };
}

// The parts for one network of a prepared new post. A copy brings the PDF of its original along.
async function takeNewParts(prepared) {
  if (!prepared.error && prepared.post.igPeople !== undefined) {
    const { people, error } = takePeople(prepared.post.igPeople);
    if (error) return { error };
    prepared = { ...prepared, post: { ...prepared.post, igPeople: people } };
  }
  if (prepared.error || !prepared.post.liDocument) return prepared;
  if (!betaOn('linkedinFiles')) return { error: errorBody('disabled', betaOffMessage('linkedinFiles'), { feature: 'linkedinFiles' }) };
  const { value, error } = await takeLiDocument(prepared.post.liDocument, prepared.isCopy ? prepared.copiedDocument : null);
  return error ? { error } : { ...prepared, post: { ...prepared.post, liDocument: value } };
}

// Everything about a new post that needs no plan file: shape, copy, field values, prose clean-up,
// link tracking. { error } or { post, cover, isCopy, humanized }. createPost and bulkWrite share it.
function preparePost(post, campaign) {
  const refuse = (error) => ({ error });
  if (!post || typeof post !== 'object' || Array.isArray(post)) {
    return refuse(errorBody('invalid_input', 'post must be an object'));
  }
  if (typeof post.id !== 'string' || !ID_RE.test(post.id)) {
    return refuse(errorBody('invalid_input', 'post.id must be a [a-zA-Z0-9_-]+ id'));
  }
  let cover = null;
  let copiedDocument = null;
  const isCopy = post.copyOf !== undefined && post.copyOf !== null;
  if (isCopy) {
    const copied = copiedPost(post, campaign);
    if (copied.error) return refuse(copied.error);
    ({ post, cover, document: copiedDocument } = copied);
  }
  const fieldErr = validateFieldValues(post);
  if (fieldErr) return refuse(fieldErr);
  // Always-on humanizer gate (Layer A): clean the prose fields at authoring time so the
  // transmit-only engines send humanized copy. Curated PROSE fields only - ids, slugs, flair
  // labels, lang codes and urls stay untouched (POST_PROSE_FIELDS in humanize.mjs). This one
  // seam also covers Radar replies, which are created as posts carrying radarReplyTo + caption.
  // R6b receipt: the gate's own change report ({fixes, findings}) is threaded into the
  // response below instead of discarded, so the operator (Composer line) and the agent
  // (MCP envelope) see WHAT was auto-fixed. The mutation itself is byte-identical.
  const humanized = humanizeFields(post, POST_PROSE_FIELDS, getContentLocale());
  // Link tracking (posting.utm) goes on while the post is written, never after approval.
  post = tagPostLinks(post, getPosting().utm);
  if (!post.type || !Array.isArray(post.platforms)) {
    return refuse(errorBody('invalid_input', 'post.type and post.platforms are required'));
  }
  // Every post is created WITH a Termin - no time-less drafts (a null scheduledAt
  // never publishes; see validateFieldValues). This single create-side gate covers
  // every path: HTTP, MCP plan_create_post, the Composer and ThreadComposer.
  if (!isTermin(post.scheduledAt)) {
    return refuse(errorBody('invalid_input', 'scheduledAt is required (ISO-8601 datetime)'));
  }
  return { post, cover, isCopy, humanized, copiedDocument };
}

// The plan entry of a prepared post. Throws (code invalid_input) when the merged post breaks a rule.
// The cover of a copy is a file and is added by the caller, once the post is sure to be written.
function newPlanPost(post, actor) {
  post = withoutBlankOwnTexts(post);
  const fresh = {
    id: post.id,
    type: post.type,
    platforms: post.platforms,
    scheduledAt: post.scheduledAt || null,
    caption: post.caption || '',
    firstComment: post.firstComment || '',
    title: post.title || undefined,
    link: post.link || undefined,
    image: post.image || undefined,
    // The public Pinterest pin image (v5 create-pin takes media by URL only).
    imageUrl: post.imageUrl || undefined,
    description: post.description || undefined,
    liDescription: post.liDescription || undefined,
    xCaption: post.xCaption || undefined,
    // Reply-chain intent: the sibling post id this tweet replies to (the X
    // engine resolves it to the parent's xPostId at publish time, fail-closed).
    xReplyTo: post.xReplyTo || undefined,
    // Spec 34: reply-to-EXTERNAL target { url, source, externalId } - the Radar
    // signal thread this post replies to. NEVER auto-approved (auto-approve.mjs).
    radarReplyTo: post.radarReplyTo || undefined,
    // Spec 50 §7.10: the provenance marker ('radar-theme') the auto-engage policy
    // stamps on a post it wrote out of a Radar theme. Absent on an owner-authored
    // post. Dropped on create if NOT whitelisted here - the same create-drop trap
    // that hid it in the first place (spec 50 §5.5 P6-3).
    origin: post.origin || undefined,
    tags: post.tags || undefined,
    blogSlug: post.blogSlug || undefined,
    audience: post.audience || undefined,
    // Long-form article fields (wordpress/ghost lanes): markdown body, short
    // excerpt, canonical source URL, the Ghost newsletter opt-in - plus the
    // per-platform note overrides (the same additive pattern as xCaption).
    body: post.body || undefined,
    excerpt: post.excerpt || undefined,
    canonicalUrl: post.canonicalUrl || undefined,
    ghostEmail: post.ghostEmail === true ? true : undefined,
    // Spec 01: Ghost newsletter refinements - pick the newsletter, narrow the
    // audience segment, or go email-only (no web version). Ride the same
    // ghostEmail opt-in; all three are no-ops on every other lane.
    newsletter: post.newsletter || undefined,
    emailSegment: post.emailSegment || undefined,
    emailOnly: post.emailOnly === true ? true : undefined,
    mastodonCaption: post.mastodonCaption || undefined,
    nostrCaption: post.nostrCaption || undefined,
    gbp: post.gbp || undefined,
    // Spec 10: native-poll intent ({ options[], durationMinutes, multiple? }) or
    // absent. Media-less; the question is the caption. Dropped on create if not
    // whitelisted here (P2 trap: a new field NOT listed is silently discarded).
    poll: post.poll || undefined,
    // Spec 05: the ordered native-carousel slide set ([{ file } | { path }, ...]) or
    // absent. Media-BACKED; each carousel-capable lane assembles its native album.
    // Dropped on create if not whitelisted here (same P2 trap as poll above).
    mediaItems: Array.isArray(post.mediaItems) && post.mediaItems.length ? post.mediaItems : undefined,
    // Cross-lane image alt-text (spec 21): threaded to X media/metadata,
    // WordPress attachment alt_text/caption, Pinterest pin alt_text at publish
    // time. Instagram has no feed-image attach point today (coverage gate).
    altText: post.altText || undefined,
    // Spec 13: rich long-form metadata - SEO meta title/description (Yoast/
    // RankMath on WordPress, native on Ghost), WordPress-only category
    // taxonomy (distinct from tags), and the feature-image alt text.
    metaTitle: post.metaTitle || undefined,
    metaDescription: post.metaDescription || undefined,
    wpCategories: post.wpCategories || undefined,
    featureImageAlt: post.featureImageAlt || undefined,
    // Spec 27: draft/pending-review publish status (wordpress/tiktok) - the
    // engine still refuses an unapproved post; this only changes the
    // destination status once approval has already cleared it to publish.
    publishAsDraft: post.publishAsDraft === true ? true : undefined,
    // Issue #39: the YouTube category + the altered/synthetic disclosure. Only a set
    // category and a true flag persist, so an untouched post keeps its legacy content
    // hash (LATE_OPTIONAL_FIELDS in lib/plans.mjs).
    youtubeCategoryId: post.youtubeCategoryId || undefined,
    containsSyntheticMedia: post.containsSyntheticMedia === true ? true : undefined,
    madeForKids: post.madeForKids === true ? true : undefined,
    // The post's own language (YouTube declares the upload in it). Only a set value
    // persists, so an untouched post keeps its legacy content hash (LATE_OPTIONAL_FIELDS).
    language: post.language || undefined,
    // The YouTube subtitle track: the .srt/.vtt file and its language. Both were accepted
    // and validated on create but not whitelisted here, so only a later update kept them
    // (the create-drop trap, found 2026-12-11).
    captionPath: post.captionPath || undefined,
    captionLang: post.captionLang || undefined,
    // "Also as story": only a true flag persists, so an untouched post keeps its legacy
    // content hash (LATE_OPTIONAL_FIELDS in lib/plans.mjs). The brand default
    // posting.reelsAlsoStory fills it in below for a new reel that did not say.
    alsoStory: post.alsoStory === true ? true : undefined,
    // LinkedIn per-post author target: persist only the non-default 'member' so
    // absence == Company Page (keeps the approved-copy hash stable, mirroring
    // publishAsDraft - an explicit 'organization' normalizes back to absence).
    liAuthor: post.liAuthor === 'member' ? 'member' : undefined,
    // Media after posting (spec media-cleanup 5): not content, stored only when set.
    mediaAfterPost: normalizeMediaAfterPost(post.mediaAfterPost) || undefined,
    mediaGraceDays: Number.isInteger(post.mediaGraceDays) ? post.mediaGraceDays : undefined,
    // Per-platform text overrides for the telegram/discord/tiktok/reddit/
    // pinterest lanes (the same additive pattern as xCaption; the engines
    // fall back to caption - pinTitle to title).
    tgCaption: post.tgCaption || undefined,
    dcCaption: post.dcCaption || undefined,
    ttCaption: post.ttCaption || undefined,
    igCaption: post.igCaption || undefined,
    fbCaption: post.fbCaption || undefined,
    liCaption: post.liCaption || undefined,
    liDocument: post.liDocument || undefined,
    bskyCaption: post.bskyCaption || undefined,
    bskyCard: post.bskyCard === false ? false : undefined,
    igPeople: post.igPeople || undefined,
    redditText: post.redditText || undefined,
    // Spec 16: the Reddit link/flair fields. redditUrl turns a type=text reddit
    // post into a `link` submission; redditFlairId/redditFlairText carry the picked
    // link-flair template (dropped on create if NOT whitelisted here - the P1 trap).
    redditUrl: post.redditUrl || undefined,
    redditFlairId: post.redditFlairId || undefined,
    redditFlairText: post.redditFlairText || undefined,
    // Spec 36: the per-post subreddit target (dropped on create if NOT
    // whitelisted here - the P1 create-drop trap).
    redditSubreddit: post.redditSubreddit || undefined,
    // Spec 37: organic-vs-promotional. ONLY persisted when explicitly organic
    // (isPromo === false); absence reads as promo (the safe default that keeps the
    // post on the manual tier). NOT `|| undefined` (that would drop the false).
    isPromo: post.isPromo === false ? false : undefined,
    pinTitle: post.pinTitle || undefined,
    pinDescription: post.pinDescription || undefined,
    // Spec 17: the Pinterest board-section target (dropped on create if NOT
    // whitelisted here - the P1 create-drop trap). Rides both the image and
    // video pin bodies.
    pinBoardSection: post.pinBoardSection || undefined,
    // Spec 14: rich link/CTA - Telegram inline buttons + link-preview/format
    // control, and a Discord rich embed card. Both undefined unless authored.
    tgCta: post.tgCta || undefined,
    dcEmbed: post.dcEmbed || undefined,
    // Spec 26: Discord forum/thread targeting (plain content strings, mutually
    // exclusive - platformValidate warns) + the guild-scheduled-event intent
    // ({name, startTime, endTime?, location?, entityType?, channelId?}).
    dcThreadName: post.dcThreadName || undefined,
    dcThreadId: post.dcThreadId || undefined,
    dcEvent: post.dcEvent || undefined,
    // Spec 25: disclosure & interaction settings - TikTok post_info flags,
    // Mastodon content-warning, X reply-audience enum. All optional; each
    // engine no-ops when absent (byte-identical "empty" scenario).
    ttInteraction: post.ttInteraction || undefined,
    spoilerText: post.spoilerText || undefined,
    xReplySettings: post.xReplySettings || undefined,
    // FR4: interactive-story intent + per-post hashtag override. Both optional;
    // absent -> stripped below, then normalizePost defaults them (null / []).
    interactiveStory: post.interactiveStory || undefined,
    hashtags: Array.isArray(post.hashtags) && post.hashtags.length ? post.hashtags : undefined,
    file: post.file || undefined,
    path: post.path || undefined,
    executionMode: post.executionMode || 'fully-scheduled',
    status: 'planned',
    // Fail-closed (SS-01): EVERY created post is a draft, no exceptions -
    // approval only ever flips via approve_post with a distinct actor.
    approval: 'draft',
    createdBy: actor.trim(),
    createdAt: new Date().toISOString(),
  };
  Object.keys(fresh).forEach((k) => fresh[k] === undefined && delete fresh[k]);
  // H3: the same coherence rule updatePost applies, so a fresh album can never be
  // born stale either.
  reconcileTypeMedia(fresh);
  // "Also as story" brand default: a NEW reel on Instagram or Facebook whose caller did
  // not pass alsoStory gets the brand's posting.reelsAlsoStory. Creation only, never
  // retroactive; an explicit alsoStory:false always wins.
  if (post.alsoStory === undefined && fresh.type === 'reel'
    && fresh.platforms.some((p) => STORY_LANES.includes(p)) && getPosting().reelsAlsoStory === true) {
    fresh.alsoStory = true;
  }
  const storyErr = alsoStoryProblem(fresh) || storyTypeImageProblem(fresh);
  if (storyErr) throw Object.assign(new Error(storyErr.reason), { code: 'invalid_input' });
  return fresh;
}

export async function createPost({ campaign, post, actor } = {}) {
  const idErr = requireIds(campaign) || requireActor(actor);
  if (idErr) return idErr;
  const pick = post?.scheduledAt === NEXT_SLOT;
  const prepared = await takeNewParts(preparePost(pick ? { ...post, scheduledAt: new Date().toISOString() } : post, campaign));
  if (prepared.error) return prepared.error;
  const { cover, isCopy, humanized } = prepared;
  ({ post } = prepared);
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const archived = archivedCampaign(found.entry);
  if (archived) return archived;
  try {
    const write = () => mutatePlan(found.absPlan, (plan) => {
      plan.posts = plan.posts || [];
      if (plan.posts.some((p) => p.id === post.id)) {
        throw Object.assign(new Error(`post ${post.id} already exists in ${campaign}`), { code: 'invalid_input' });
      }
      const fresh = newPlanPost(post, actor);
      if (pick) fresh.scheduledAt = pickNewSlot(campaign, plan, fresh);
      // The original's cover, as a file of its own: a new cover there must not change the copy.
      const ownCover = cover ? copyCover(cover, campaign, post.id) : null;
      if (ownCover) fresh.cover = ownCover;
      plan.posts.push(fresh);
      return fresh;
    });
    const created = await (pick ? withSlotLock(write) : write());
    appendActivity({ campaign, postId: post.id, platform: null, action: 'post-create', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
    // Opt-in progressive autonomy: if the OWNER has enabled an auto-approve
    // policy that this post matches, approve it now via setApproval under the
    // distinct policy actor. The drafting agent never approves its own post -
    // setApproval stays the single no-self-approval enforcement point, and since
    // the approver (policy:auto-approve) differs from the creator and is not
    // 'owner', isSelfApproved() is false. Best-effort: a policy/lint hiccup must
    // never block creation, so the post simply stays a draft on any failure.
    // Every publish-time gate (lint, breaker, cadence, due-time) still applies.
    let autoApproved = false;
    let finalRev = postRev(created);
    try {
      const policy = getPosting().autoApprove;
      // A copy always waits for a person: the same words going out twice is their decision.
      if (policy && policy.enabled && !isCopy && created.createdBy !== AUTO_APPROVE_ACTOR) {
        const decision = autoApproveDecision(created, policy, campaign);
        if (decision.approve) {
          const appr = await setApproval({ campaign, postId: post.id, actor: AUTO_APPROVE_ACTOR, note: 'auto-approved by policy', verdict: 'approved' });
          if (appr && appr.ok) {
            created.approval = 'approved';
            created.approvalBy = AUTO_APPROVE_ACTOR;
            created.approvalAt = appr.post.approvalAt;
            if (appr.post.approvalNote) created.approvalNote = appr.post.approvalNote;
            autoApproved = true;
            finalRev = appr.rev;
          } else if (appr && appr.code === 'lint_blocked') {
            // Issue #40: the policy matched, but setApproval's per-lane brand-lint gate (it
            // also reads lane overrides such as xCaption) refused. Same legible refusal row
            // as the policy's own lint check below; the post stays a draft for a human.
            appendActivity({ campaign, postId: post.id, platform: null, action: 'auto-approve-refused', ok: true, errorCode: null, errorMessage: null, reason: 'lint', lateMin: null, actor: AUTO_APPROVE_ACTOR });
          }
        } else if (String(decision.reason || '').startsWith('brand_lint')) {
          // The digest's autonomy report (R2, dim-5 AU3) reports refusals BY REASON CLASS.
          // Only a post that MATCHED scope but failed the lint gate is a real "held back"
          // event worth surfacing - an out-of-scope post is simply not covered, never nagged.
          appendActivity({ campaign, postId: post.id, platform: null, action: 'auto-approve-refused', ok: true, errorCode: null, errorMessage: null, reason: 'lint', lateMin: null, actor: AUTO_APPROVE_ACTOR });
        }
      }
    } catch { /* leave the post a draft - never block creation on the policy */ }
    // Additive humanizer receipt: only present when the gate touched something or has
    // advisory findings, so a clean save's envelope is byte-identical to before.
    const receipt = humanized.fixes.length || humanized.findings.length
      ? { humanizer: { fixes: humanized.fixes, findings: humanized.findings } }
      : {};
    return { ok: true, post: created, autoApproved, rev: finalRev, ...receipt, ...clashReport(campaign, [created]) };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// What an edit does to the stamps of a failed publish. Shared with the change of many posts (lib/bulk-edit.mjs).
function clearFailureStamps(post) {
  if (!isUnconfirmedHold(post.publishHold)) delete post.publishHold;
  delete post.publishRetry;
  // Durable twin of the post-update activity row: lib/plans.mjs lastFailureFor reads
  // it to supersede the pre-edit failure after that row has aged out of ACTIVITY_CAP.
  post.failureResetAt = new Date().toISOString();
}

// Trust gate: an edit that changes a publishable content field of an
// already-approved post silently invalidates the meaning of that approval -
// the scheduler would otherwise fire copy the owner never reviewed. Keep
// approval === 'approved' (owner chose the flag over an auto-revert) but raise
// editedSinceApproval so the publish chokepoints (eligibleDuePosts,
// buildPublishJob) fail closed and the UI shows a re-approve badge. Comparing
// against the stamped approvedContentHash means a scheduling-only edit never
// trips it, and an edit that RESTORES the approved content clears the flag.
function gateAfterEdit(post, contentBefore) {
  if (post.approval === 'approved') {
    // Legacy approval with no stamp: the first CONTENT edit records the pre-edit hash as
    // legacyBaselineHash (the content the owner left approved), then the comparison
    // below raises the flag and a later restore clears it, exactly like a hashed post.
    // The baseline is deliberately NOT written to approvedContentHash: nobody approved
    // it through the approve path, so receipts (lib/receipts.mjs, which read only
    // approvedContentHash) must never sign it as an owner-approved fingerprint - the
    // post keeps firing unattested (no_fingerprint) until a real re-approval stamps it.
    // A scheduling-only edit records nothing. A legacy post that is ALREADY flagged has
    // no known baseline: none is invented, it stays flagged until re-approval.
    if (!post.approvedContentHash && !post.legacyBaselineHash) {
      if (post.editedSinceApproval === true) return;
      if (postContentHash(post) !== contentBefore) post.legacyBaselineHash = contentBefore;
    }
    // A flag raised for a reason the hash cannot see (stickyEditReason: a cover change in
    // lib/covers.mjs, an agent-fix hold in lib/agent-fix.mjs) is NOT the hash's to clear:
    // the content hash still matching the approved one says nothing about the cover or
    // the agent's touch, so a scheduling-only edit or a caption round trip must leave it
    // raised. Only a decision (setApproval) or a revert to draft releases it.
    const baseline = post.approvedContentHash || post.legacyBaselineHash;
    if (baseline && postContentHash(post) !== baseline) {
      post.editedSinceApproval = true;
    } else if (!post.stickyEditReason) {
      delete post.editedSinceApproval;
    }
  } else if (post.approval === 'rejected') {
    // A CONTENT edit to a rejected post is the rework the rejection asked for:
    // revert it to an undecided draft so it re-enters the review queue for a fresh
    // decision (the owner sees it back under "To review"). Comparing against the
    // stamped rejectedContentHash means a scheduling-only edit leaves the rejection
    // intact - only a real copy change revives the post. The stale approval metadata
    // (who rejected it, when, the note) is cleared so the draft carries no phantom
    // decision.
    if (post.rejectedContentHash && postContentHash(post) !== post.rejectedContentHash) {
      post.approval = 'draft';
      delete post.rejectedContentHash;
      delete post.approvalBy;
      delete post.approvalAt;
      delete post.approvalNote;
    }
  }
}

export async function updatePost({ campaign, postId, ifRev, fields, actor } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  if (typeof ifRev !== 'string' || !ifRev) {
    return errorBody('invalid_input', 'ifRev is required - read the post (plan_get) and echo its rev');
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return errorBody('invalid_input', 'fields must be an object');
  }
  const offered = Object.keys(fields);
  const illegal = offered.filter((k) => !UPDATABLE_FIELDS.includes(k));
  if (illegal.length) {
    return errorBody('invalid_input', `field(s) not updatable: ${illegal.join(', ')} (approval has its own tools; cover has set_cover)`);
  }
  if (!offered.length) return errorBody('invalid_input', 'fields is empty');
  const fieldErr = validateFieldValues(fields, fields.platforms ? rawPostOf(campaign, postId) : null);
  if (fieldErr) return fieldErr;
  const sent = fields;
  fields = withoutBlankOwnTexts(fields);
  if (fields.liDocument) {
    const { value, error } = await takeLiDocument(fields.liDocument, rawPostOf(campaign, postId)?.liDocument);
    if (error) return error;
    fields = { ...fields, liDocument: value };
  }
  if (fields.igPeople !== undefined) {
    const { people, error } = takePeople(fields.igPeople, rawPostOf(campaign, postId)?.igPeople);
    if (error) return error;
    fields = { ...fields, igPeople: people };
  }
  // Always-on humanizer gate (Layer A) on the edited prose fields, same curated subset as
  // create. R6b receipt: the change report rides the response (see createPost).
  const humanized = humanizeFields(fields, POST_PROSE_FIELDS, getContentLocale());
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  let moved = false;
  try {
    let updated = await mutatePlan(found.absPlan, (plan) => {
      const post = (plan.posts || []).find((p) => p.id === postId);
      if (!post) throw Object.assign(new Error(`unknown post ${postId} in ${campaign}`), { code: 'unknown_post' });
      const rev = postRev(post);
      if (rev !== ifRev) {
        throw Object.assign(new Error(`rev mismatch: post is at ${rev}, you sent ${ifRev} - re-read, merge, retry once`), { code: 'stale_write' });
      }
      // WRONG-TARGET guard, update half (spec 40 6.10). validateFieldValues holds the
      // same invariant but is PURE over the supplied fields, so it only fires when
      // `platforms` arrives ALONGSIDE `radarReplyTo` - always true on create, never
      // guaranteed on update. An edit supplying ONLY `platforms` therefore walked past it
      // and could re-aim an approved reply at a different lane, where it would fire at
      // whatever post carries the other platform's id. Re-validate against the STORED
      // radarReplyTo (unless this same call clears it, which releases the post).
      const storedReply = post.radarReplyTo;
      const clearingReply = offered.includes('radarReplyTo') && fields.radarReplyTo === null;
      if (storedReply && !clearingReply && Array.isArray(fields.platforms)
        && !(fields.platforms.length === 1 && fields.platforms[0] === storedReply.source)) {
        throw Object.assign(
          new Error(`a radar reply must target exactly its source lane: platforms must be ["${storedReply.source}"] to match the stored radarReplyTo.source`),
          { code: 'invalid_input' },
        );
      }
      // A platform that already holds this post as scheduled keeps its own copy of the time and
      // publishes at it, whatever the plan says. Only reschedule/unschedule change the platform
      // object, so a time change or a park here would make the plan lie. Sending the stored
      // values back is fine (clients PATCH the whole post), and so is resuming a post that
      // deactivating its campaign parked (sweepCampaignParking leaves the platform object).
      const held = heldOn(post).join(' + ');
      if (held && offered.includes('scheduledAt') && Date.parse(fields.scheduledAt) !== Date.parse(post.scheduledAt || '')) {
        throw Object.assign(
          new Error(`${postId} is natively scheduled on ${held}, which would still publish it at the old time (${post.scheduledAt}). Use reschedule to change the time: it moves the platform object too. Nothing was changed.`),
          { code: 'invalid_input' },
        );
      }
      if (held && fields.executionMode === 'parked' && post.executionMode !== 'parked') {
        throw Object.assign(
          new Error(`${postId} is natively scheduled on ${held}, which would still publish it at ${post.scheduledAt}. Use unschedule to park it: it removes the platform object too. Nothing was changed.`),
          { code: 'invalid_input' },
        );
      }
      // Stored blanks sent back as they are change nothing, so an approval stays.
      for (const k of Object.keys(sent)) if (fields[k] === null && typeof sent[k] === 'string' && sent[k] === post[k]) fields = { ...fields, [k]: sent[k] };
      // The content as it stood BEFORE this edit, for the approval-hash gate below: a
      // legacy approved post (approved before approvedContentHash existed) has no stamp
      // to compare against, so the gate compares before vs after instead.
      const contentBefore = postContentHash(post);
      const before = nativeHolds(post).length ? structuredClone(post) : null;
      moved = offered.includes('scheduledAt') && Date.parse(fields.scheduledAt) !== Date.parse(post.scheduledAt || '');
      // Exactly the approved words again (an edit undone) stay as approved, without tracking too.
      const restored = Boolean(post.approvedContentHash) && postContentHash({ ...post, ...fields }) === post.approvedContentHash;
      if (!restored) fields = tagPostLinks(fields, getPosting().utm, { before: post, keepRemoved: actor.trim() === 'owner' });
      for (const k of offered) {
        const v = k === 'mediaAfterPost' ? normalizeMediaAfterPost(fields[k]) : fields[k];
        if (v === null) delete post[k];
        else post[k] = v;
      }
      // Paused or resumed by hand: bringing the campaign back leaves it as it is.
      if (offered.includes('executionMode')) delete post.parkedByDeactivation;
      // H3: reconcile the media shape to the RESULTING type. This sits AFTER the
      // offered-apply loop deliberately: a caller that sends `type` and a stale `path`
      // in one PATCH would otherwise re-persist the path, and the Composer does exactly
      // that on every carousel save (it sends `path: mediaPath || null` while its single
      // picker is hidden). Running here means no caller can defeat it, including
      // plan_update_post over MCP. It also sits BEFORE the approval-hash gate below, so
      // the clear is part of the content the gate compares.
      reconcileTypeMedia(post);
      // "Also as story": judged on the RESULTING post, so an edit that drops the last
      // story-capable lane or switches to a carousel is refused with the reason, as is
      // turning alsoStory on for a post that cannot carry it. The story-type image rule is
      // judged only when the edit touches the media or the format, so an untouched legacy
      // post stays editable.
      const storyErr = alsoStoryProblem(post)
        || (offered.some((k) => ['type', 'file', 'path', 'platforms'].includes(k)) ? storyTypeImageProblem(post) : null);
      if (storyErr) throw Object.assign(new Error(storyErr.reason), { code: 'invalid_input' });
      // A network that already holds the old words has to give them back (settleHeld below).
      if (before && postContentHash(post) !== contentBefore) noteNativeHeld(post, before);
      // An operator edit is remediation: clear the local failure-cap stamp
      // (lib/publish-hold.mjs) so the fixed post re-enters the fire loop. Whole-file
      // mutatePlan write, so the engines' field-merge cannot resurrect it.
      // An unconfirmed Facebook publish stays parked: only the owner's confirmed retry
      // (reschedulePost) or mark_posted releases it, never an edit.
      // A media-after-posting-only edit (spec media-cleanup 5.1) is housekeeping, not a fix:
      // it leaves the failure stamps alone.
      const mediaOnly = offered.every((k) => MEDIA_AFTER_POST_FIELDS.includes(k));
      if (!mediaOnly) clearFailureStamps(post);
      gateAfterEdit(post, contentBefore);
      return post;
    });
    appendActivity({ campaign, postId, platform: null, action: 'post-update', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
    const receipt = humanized.fixes.length || humanized.findings.length
      ? { humanizer: { fixes: humanized.fixes, findings: humanized.findings } }
      : {};
    if (moved) dropKept([slotKey(campaign, postId)]);
    const settled = await settleHeld(campaign, found.absPlan, updated, actor.trim());
    updated = settled.post;
    return { ok: true, post: updated, rev: postRev(updated), ...(settled.native ? { native: settled.native } : {}), ...receipt, ...(offered.includes('scheduledAt') || offered.includes('platforms') ? clashReport(campaign, [updated]) : {}) };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// ---------- media after posting (docs/specs/media-cleanup.md section 5.5) ----------

// media_after_post { posts:[{campaign, postId}], mode, graceDays?, actor }: what happens to the
// local video of many posts once they are done, in one call ("delete these videos once they are
// posted"). No ifRev: the fields are not content and the write is idempotent inside the plan
// lock. A media-only write never touches the approval hash nor the failure stamps.
export const MEDIA_AFTER_POST_MAX = 500;
export async function setMediaAfterPost({ posts, mode, graceDays, actor } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  if (!Array.isArray(posts) || !posts.length || posts.length > MEDIA_AFTER_POST_MAX) {
    return errorBody('invalid_input', `posts must be a non-empty array (at most ${MEDIA_AFTER_POST_MAX}) of { campaign, postId }`);
  }
  if (!['delete', 'keep', 'default'].includes(mode)) {
    return errorBody('invalid_input', "mode must be 'delete', 'keep' or 'default' (follow the project rule)");
  }
  const fields = { mediaAfterPost: mode === 'default' ? null : mode };
  if (graceDays !== undefined) fields.mediaGraceDays = graceDays;
  const fieldErr = mediaAfterPostProblem(fields);
  if (fieldErr) return fieldErr;
  const results = posts.map((p) => {
    const err = p && typeof p === 'object' ? requireIds(p.campaign, p.postId) : errorBody('invalid_input', 'each post must be { campaign, postId }');
    return err ? { campaign: p?.campaign ?? null, postId: p?.postId ?? null, ok: false, code: err.code, message: err.message } : { campaign: p.campaign, postId: p.postId, ok: null };
  });
  const byCampaign = new Map();
  results.forEach((r, i) => {
    if (r.ok === false) return;
    const flight = inFlightGuard(r.campaign, r.postId);
    if (flight) { results[i] = { ...r, ok: false, code: flight.code, message: flight.message }; return; }
    if (!byCampaign.has(r.campaign)) byCampaign.set(r.campaign, []);
    byCampaign.get(r.campaign).push(i);
  });
  const changed = [];
  for (const [campaign, idxs] of byCampaign) {
    const found = findPlanEntry(campaign);
    if (found.error) { for (const i of idxs) results[i] = { ...results[i], ok: false, code: found.error.code, message: found.error.message }; continue; }
    try {
      await mutatePlan(found.absPlan, (plan) => {
        for (const i of idxs) {
          const post = (plan.posts || []).find((x) => x.id === results[i].postId);
          if (!post) { results[i] = { ...results[i], ok: false, code: 'unknown_post', message: `unknown post ${results[i].postId} in ${campaign}` }; continue; }
          const before = JSON.stringify([post.mediaAfterPost ?? null, post.mediaGraceDays ?? null]);
          for (const [k, v] of Object.entries(fields)) {
            if (v === null) delete post[k];
            else post[k] = v;
          }
          if (JSON.stringify([post.mediaAfterPost ?? null, post.mediaGraceDays ?? null]) !== before) changed.push(i);
          results[i] = { ...results[i], ok: true };
        }
      });
    } catch (err) {
      for (const i of idxs) if (results[i].ok === null) results[i] = { ...results[i], ok: false, code: err.code || 'engine_failure', message: err.message };
    }
  }
  for (const i of changed) {
    appendActivity({ campaign: results[i].campaign, postId: results[i].postId, platform: null, action: 'post-update', ok: true, errorCode: null, errorMessage: `after posting: ${mode}${graceDays !== undefined ? `, grace ${graceDays ?? 'project'}` : ''}`, lateMin: null, actor: actor.trim() });
  }
  const okKeys = results.filter((r) => r.ok).map((r) => ({ campaign: r.campaign, postId: r.postId }));
  const fates = okKeys.length ? mediaFates(okKeys) : [];
  const fateOf = new Map(fates.map((f) => [`${f.campaign}/${f.postId}`, f]));
  const out = results.map((r) => {
    if (!r.ok) return r;
    const f = fateOf.get(`${r.campaign}/${r.postId}`);
    return { ...r, mode: f?.mode ?? (mode === 'default' ? null : mode), fate: f?.fate ?? null };
  });
  const failed = out.filter((r) => !r.ok).length;
  if (failed === 0) return { ok: true, mode, changed: changed.length, failed, results: out };
  // A partial or total failure is still an error body (code + message) so the MCP face and /api
  // answer the same way; the per-post results ride along, and the posts that were valid are
  // already written (the write is idempotent, so a retry of the failed ones is safe).
  const message = failed === out.length
    ? 'no post could be set, see results'
    : `${failed} of ${out.length} posts could not be set and the other ${out.length - failed} were written, see results`;
  return { ok: false, code: failed === out.length && out.every((r) => r.code === out[0].code) ? out[0].code : 'invalid_input', message, mode, changed: changed.length, failed, results: out };
}

// GET twin for the Studio row: one post's mode and fate.
export function getMediaAfterPost({ campaign, postId } = {}) {
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  const [f] = mediaFates([{ campaign, postId }]);
  if (!f.ok) return errorBody(f.code, f.error);
  return { ok: true, campaign, postId, mode: f.mode, mediaGraceDays: f.mediaGraceDays, fate: f.fate };
}

// ---------- post trash (planner bulk contract 2026-11-01, package T) ----------
// A deleted post is kept for TRASH_TTL_MS in a trash file BESIDE its plan
// (<plan>.trash.json, so data/plans/<campaign>/post-plan.trash.json), which is what lets
// the Studio delete with no confirm dialog and offer Undo instead. It is never a post
// field and never in the plan file: the content hash (lib/plans.mjs POST_CONTENT_FIELDS),
// the manifest, plan_get/plan_list, the scheduler, lint and every count read the plan
// file only, so a trashed post can never be published, counted or listed. Both writers
// (deletePost, restorePost) touch the trash INSIDE the plan lock, so a delete, a restore
// and an engine save can never interleave on one campaign. Write order is "copy first,
// remove second" in both directions: a crash between the two writes leaves a duplicate
// (a restore then answers conflict), never a lost post.
export const TRASH_TTL_MS = 30 * 24 * 3600 * 1000;

function trashPathFor(absPlan) {
  return path.join(path.dirname(absPlan), `${path.basename(absPlan, '.json')}.trash.json`);
}

// { entries: [...] }; an absent file is an empty trash. An unreadable one THROWS: the
// callers must never overwrite (and so lose) entries they could not read.
function readTrash(absTrash) {
  try {
    const t = JSON.parse(fs.readFileSync(absTrash, 'utf8'));
    return { entries: Array.isArray(t && t.entries) ? t.entries : [] };
  } catch (err) {
    if (err.code === 'ENOENT') return { entries: [] };
    throw err;
  }
}

// An emptied trash removes its file, so the plan folder carries nothing it does not need.
function writeTrash(absTrash, campaign, entries) {
  if (entries.length) return atomicWriteJson(absTrash, { campaign, entries });
  try { fs.unlinkSync(absTrash); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return undefined;
}

const trashEntryLive = (e, now) => Date.parse(e && e.restorableUntil) > now;

// The trash copy of a deleted row. The platform objects the delete just cancelled are
// gone, so their ids are dropped here: a restored post must never point at a dead FB
// scheduled post or YouTube publishAt video. With the publish-side objects gone (the
// Discord guild event is a separate calendar object, not a publish) a 'scheduled' row is
// plannable again, exactly what unschedulePost leaves behind minus the park, so after a
// restore the scheduler hands it off anew. contentHash records the copy as it went in.
function trashEntryFor(row, { index, handoffs, trashedAt, restorableUntil, actor }) {
  const post = JSON.parse(JSON.stringify(row));
  for (const h of handoffs) delete post[h.field];
  delete post.nativeHeld;
  const publishCancelled = handoffs.filter((h) => h.field !== 'dcEventId');
  if (publishCancelled.length && post.status === 'scheduled') post.status = 'planned';
  return {
    post,
    index,
    trashedAt,
    trashedBy: actor,
    restorableUntil,
    contentHash: postContentHash(post),
    nativeCancelled: handoffs.map((h) => h.lane),
    rescheduleLanes: publishCancelled.map((h) => h.lane),
    eventCancelled: handoffs.some((h) => h.field === 'dcEventId'),
  };
}

export async function deletePost({ campaign, postId, force, abandonUnreachable, actor } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  try {
    let plan;
    try {
      plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    } catch (err) {
      return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
    }
    let post = (plan.posts || []).find((p) => p.id === postId);
    if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
    const seen = await lookBefore(campaign, post, actor.trim());
    if (seen.error) return seen.error;
    ({ post } = seen);
    // Publish-evidence gate FIRST: EVERY lane's minted platform id counts, derived
    // from the shared PLATFORM_ID_FIELDS registry (lib/plans.mjs) - never a
    // hardcoded subset a newer lane can fall through. force means "I accept that
    // an already published copy stays live on the platforms".
    const evidence = ALL_PLATFORM_ID_FIELDS.filter((k) => post[k]);
    if ((post.status === 'posted' || evidence.length) && force !== true) {
      return errorBody('invalid_input', `post has publish evidence (${post.status === 'posted' ? 'posted' : evidence.join(', ')}) - anything still scheduled platform-side is cancelled by the delete, but an already published copy stays live; pass force: true if you really mean it`);
    }
    // "Delete always works" (owner directive 2026-08-18): a natively scheduled
    // platform object (FB scheduled post, YouTube publishAt, Mastodon queue
    // entry, WP future, Ghost scheduled, Discord guild event) no longer refuses
    // the delete with an "unschedule first" ceremony - pendpost itself cancels
    // the platform object(s) BEFORE removing the row, exactly the order
    // unschedulePost proved. A cancel failure returns verbatim with the post
    // intact: the one remaining refusal, an honest engine_failure. Its one exception:
    // mastodon answers 403 because it switched the ACCOUNT off, so no cancel can succeed and
    // the row would be stuck for good. Only the separate abandonUnreachable:true accepts that
    // the queue entry stays behind (force alone never does: the Studio sends it routinely), and
    // only when that entry is the post's one platform object, so a restored copy keeps its id
    // and its 'scheduled' status and can still be cancelled later.
    const out = await publishedAlready(campaign, post, actor.trim());
    if (out && out.error !== 'already_published') return out;
    // What went out stays there, also when the post is restored from the trash later.
    const allHandoffs = deleteSideHandoffs(out ? rawPostOf(campaign, postId) || post : post);
    let notCancelled = null;
    if (allHandoffs.length) {
      const cancelErr = await cancelAllNative(allHandoffs, found.absPlan, postId, actor.trim());
      if (cancelErr) {
        const accountOff = allHandoffs.length === 1 && allHandoffs[0].lane === 'mastodon'
          && /HTTP 403/.test(cancelErr.message) && ACCOUNT_DISABLED.test(cancelErr.message);
        if (abandonUnreachable !== true || !accountOff) return cancelErr;
        notCancelled = 'mastodon';
      }
    }
    const handoffs = notCancelled ? [] : allHandoffs;
    // The row moves to the campaign's trash (restorePost undoes it for TRASH_TTL_MS). The
    // trash copy is written INSIDE the plan lock and BEFORE the plan write (mutatePlan
    // writes after the mutator returns). "Delete always works": a trash that cannot be
    // written (unreadable file, full disk) never refuses the delete, it answers
    // trashed:false and the delete is final, as it was before the trash existed.
    const trashedAt = new Date();
    const restorableUntil = new Date(trashedAt.getTime() + TRASH_TTL_MS).toISOString();
    let trashed = false;
    const removed = await mutatePlan(found.absPlan, (freshPlan) => {
      const idx = (freshPlan.posts || []).findIndex((p) => p.id === postId);
      if (idx < 0) throw Object.assign(new Error(`unknown post ${postId} in ${campaign}`), { code: 'unknown_post' });
      const row = freshPlan.posts.splice(idx, 1)[0];
      try {
        const absTrash = trashPathFor(found.absPlan);
        const trash = readTrash(absTrash);
        trash.entries.push(trashEntryFor(row, { index: idx, handoffs, trashedAt: trashedAt.toISOString(), restorableUntil, actor: actor.trim() }));
        writeTrash(absTrash, campaign, trash.entries);
        trashed = true;
      } catch (err) {
        logLine('warn', `delete: ${campaign}/${postId} could not be kept in the trash (${err.message}); deleted without undo`);
      }
      return row;
    });
    dropKept([slotKey(campaign, postId)]);
    appendActivity({ campaign, postId, platform: handoffs.map((h) => h.lane).join('+') || null, action: 'post-delete', ok: true, errorCode: null, errorMessage: notCancelled ? `not cancelled on ${notCancelled}: the platform disabled the account` : null, lateMin: null, actor: actor.trim() });
    // AU-3: cascade the cleanup to state.insights.data (keyed
    // `${campaign}/${postId}/${platform}` - see lib/insights.mjs#fetchInsights) so a
    // deleted post's per-post insights rows don't linger, pointing at a post that no
    // longer exists. Best-effort: an insights-store hiccup must never block the
    // delete itself (the plan mutation above already committed).
    try {
      const state = loadState();
      const data = state.insights?.data;
      if (data) {
        const prefix = `${campaign}/${postId}/`;
        let changed = false;
        for (const key of Object.keys(data)) {
          if (key.startsWith(prefix)) { delete data[key]; changed = true; }
        }
        if (changed) saveState();
      }
    } catch { /* insights cleanup is best-effort - never fail the delete on it */ }
    return {
      ok: true,
      deleted: { id: removed.id },
      nativeCancelled: handoffs.length ? handoffs.map((h) => h.lane).join('+') : null,
      ...(notCancelled ? { notCancelled } : {}),
      trashed,
      ...(trashed ? { restorableUntil } : {}),
    };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// Undo a delete: put the post back where it was in its plan. Codes: not_in_trash (never
// deleted, already restored, or past restorableUntil), conflict (a post with that id
// exists again; nothing changes, the trashed copy stays restorable). The newest live copy
// wins when one id was deleted more than once.
//   - Approval: an approved post whose content hash is unchanged since it went into the
//     trash stays approved ONLY on the owner's own restore (RESTORE_OWNER_ACTION, set by the
//     Studio REST route from the Studio token); a changed copy, or any other restorer (an
//     agent, or a caller that only types actor "owner"), brings it back to review. Without
//     this an agent could undo the owner's delete of an approved post and have it publish
//     (security review 2026-11-01). A restore never approves anything.
//   - A platform-side schedule the delete cancelled left no id on the trash copy, so the
//     scheduler hands the post off again (rescheduleNeeded); a cancelled Discord guild event
//     is a separate object the owner re-creates (discord_schedule_event), named in `note`.
//   - A slot that came due while the post sat in the trash is NOT fired by surprise: the
//     post comes back parked (parked:true) and the owner picks a new time.
export const RESTORE_OWNER_ACTION = Symbol('pendpost.restoreOwnerAction');

export async function restorePost({ campaign, postId, actor, [RESTORE_OWNER_ACTION]: ownerAction = false } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const absTrash = trashPathFor(found.absPlan);
  const coded = (code, message) => Object.assign(new Error(message), { code });
  try {
    const now = Date.now();
    const out = await withPlanLock(found.absPlan, () => {
      const plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
      let trash;
      try { trash = readTrash(absTrash); } catch (err) { throw coded('engine_failure', `trash file unreadable: ${err.message}`); }
      let at = -1;
      trash.entries.forEach((e, i) => {
        if (!e || !e.post || e.post.id !== postId || !trashEntryLive(e, now)) return;
        if (at < 0 || (Date.parse(e.trashedAt) || 0) >= (Date.parse(trash.entries[at].trashedAt) || 0)) at = i;
      });
      if (at < 0) throw coded('not_in_trash', `post ${postId} is not in the trash of ${campaign} (never deleted, already restored, or deleted more than 30 days ago)`);
      if (!Array.isArray(plan.posts)) plan.posts = [];
      if (plan.posts.some((p) => p.id === postId)) throw coded('conflict', `a post with id ${postId} exists in ${campaign} again; delete or rename it, then restore`);
      const entry = trash.entries[at];
      const post = entry.post;
      let approvalKept = null;
      let approvalReason = null;
      if (post.approval === 'approved') {
        const unchanged = typeof entry.contentHash === 'string' && postContentHash(post) === entry.contentHash;
        approvalKept = unchanged && (ownerAction === true || Boolean(agentMay('a', { post, campaign })));
        if (!approvalKept) {
          approvalReason = unchanged ? 'not-owner' : 'changed';
          post.approval = 'draft';
          delete post.approvalBy;
          delete post.approvalAt;
          delete post.approvedContentHash;
          delete post.legacyBaselineHash;
          delete post.editedSinceApproval;
          delete post.stickyEditReason;
          post.approvalNote = unchanged
            ? 'restored from the trash outside the Studio: review and approve again to publish'
            : 'restored from the trash with changed content: review and approve again to publish';
        }
      }
      const slot = Date.parse(post.scheduledAt);
      const trashedAtMs = Date.parse(entry.trashedAt);
      const parked = post.status !== 'posted' && post.executionMode !== 'parked'
        && Number.isFinite(slot) && Number.isFinite(trashedAtMs) && slot > trashedAtMs && slot <= now;
      if (parked) post.executionMode = 'parked';
      const index = Math.min(Math.max(Number.isInteger(entry.index) ? entry.index : plan.posts.length, 0), plan.posts.length);
      plan.posts.splice(index, 0, post);
      trash.entries.splice(at, 1);
      // Back in the plan FIRST, out of the trash second (see the trash header above).
      atomicWriteJson(found.absPlan, plan);
      writeTrash(absTrash, campaign, trash.entries);
      return { post, entry, approvalKept, approvalReason, parked };
    });
    const { post, entry, approvalKept, approvalReason, parked } = out;
    const lanes = Array.isArray(entry.nativeCancelled) ? entry.nativeCancelled : [];
    const rescheduleLanes = Array.isArray(entry.rescheduleLanes) ? entry.rescheduleLanes : [];
    const rescheduleNeeded = rescheduleLanes.length > 0;
    const notes = [];
    if (approvalReason === 'changed') notes.push('Its content changed while it was in the trash, so it is back in review.');
    if (approvalReason === 'not-owner') notes.push('It was approved, but only your own restore in the Studio keeps an approval, so it needs your approval again.');
    if (rescheduleNeeded) {
      notes.push(`The delete cancelled its platform-side schedule on ${rescheduleLanes.join(' + ')}; the scheduler schedules it again ${post.approval === 'approved' ? 'on its next run' : 'once it is approved'}.`);
    }
    if (entry.eventCancelled === true) notes.push('The delete cancelled its Discord event; create it again with discord_schedule_event.');
    if (parked) notes.push('Its slot passed while it was in the trash, so it is parked: pick a new time to publish it.');
    const note = notes.length ? notes.join(' ') : null;
    appendActivity({ campaign, postId, platform: lanes.join('+') || null, action: 'post-restore', ok: true, errorCode: null, errorMessage: note, lateMin: null, actor: actor.trim() });
    return {
      ok: true,
      restored: { id: post.id },
      post: { id: post.id, approval: post.approval || null, status: post.status || null, executionMode: post.executionMode || null, scheduledAt: post.scheduledAt || null },
      rev: postRev(post),
      approvalKept,
      nativeCancelled: lanes.length ? lanes.join('+') : null,
      rescheduleNeeded,
      parked,
      note,
    };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// Drop trash entries past restorableUntil, for every campaign of the ACTIVE client. Cost:
// one manifest read plus one existence check per campaign; a trash file is read only when
// it exists and rewritten (under the plan lock) only when it holds an expired entry. No
// plan-store walk, no per-post work. `now` is injectable for tests.
export async function purgeTrash({ now = Date.now() } = {}) {
  const { plans, error } = loadManifest();
  if (error) return { ok: false, code: 'manifest_error', message: error, purged: 0 };
  let purged = 0;
  for (const entry of plans) {
    if (!entry || typeof entry.path !== 'string') continue;
    const absPlan = path.resolve(activeRoot(), entry.path);
    const absTrash = trashPathFor(absPlan);
    if (!fs.existsSync(absTrash)) continue;
    try {
      if (readTrash(absTrash).entries.every((e) => trashEntryLive(e, now))) continue;
      purged += await withPlanLock(absPlan, () => {
        const fresh = readTrash(absTrash);
        const keep = fresh.entries.filter((e) => trashEntryLive(e, now));
        const n = fresh.entries.length - keep.length;
        if (n) writeTrash(absTrash, entry.id, keep);
        return n;
      });
    } catch (err) {
      logLine('warn', `trash purge skipped ${entry.id}: ${err.message}`);
    }
  }
  return { ok: true, purged };
}

// The scheduler-tick face of purgeTrash, throttled to once per TRASH_PURGE_EVERY_MS per
// client root (the tick fires every minute; an expiry measured in days needs no more). The
// throttle is in memory, so a restart purges on its first tick. Never throws.
const TRASH_PURGE_EVERY_MS = 3600 * 1000;
const trashPurgedAt = new Map(); // client root -> ms of the last purge
export async function trashPurgeSweep({ now = Date.now() } = {}) {
  const root = activeRoot();
  const last = trashPurgedAt.get(root);
  if (last !== undefined && now - last < TRASH_PURGE_EVERY_MS) return { ok: true, ran: false };
  trashPurgedAt.set(root, now);
  try {
    const r = await purgeTrash({ now });
    if (r.purged) logLine('info', `trash: purged ${r.purged} post(s) older than 30 days`);
    return { ...r, ran: true };
  } catch (err) {
    logLine('warn', `trash purge failed: ${err.message}`);
    return { ok: false, ran: true, purged: 0 };
  }
}

// ---------- approval (ships on MCP) ----------

// The first of `platforms` the owner skipped at onboarding that is STILL not configured,
// as { platform, label }, or null. Reads the same setup signal as the Setup page and
// pendpost_health (setupStatus: status 'skipped' = listed in skippedPlatforms AND no
// credential), so approve can never disagree with what Setup shows. instagram/facebook
// share the one 'meta' setup row.
const SETUP_PLATFORM_LABEL = { instagram: 'Instagram', facebook: 'Facebook' };
function skippedUnconfiguredLane(platforms) {
  if (!Array.isArray(platforms) || !platforms.length) return null;
  const rows = setupStatus().platforms || [];
  for (const p of platforms) {
    const row = rows.find((r) => r.platform === (SETUP_PLATFORM_LABEL[p] ? 'meta' : p));
    if (row && row.status === 'skipped') return { platform: p, label: SETUP_PLATFORM_LABEL[p] || row.label || p };
  }
  return null;
}

async function setApproval({ campaign, postId, actor, note, verdict, force = false, late = null, ifRev = null, [REVIEWER_TRUST]: reviewerTrusted = false }) {
  // dev:live READ/COMPOSE-ONLY (lib/dev-mode.mjs): the dev instance makes NO approval
  // decisions on live data - approving would hand the live daemon a post to fire, rejecting
  // would mutate live approval state the daemon reads. Refuse BOTH verdicts; composing/editing
  // drafts still works. The launchd daemon stays the sole writer of approval/publish state.
  if (isDevReadonly()) return errorBody('dev_readonly', `${verdict === 'approved' ? 'approving' : 'rejecting'} a post is disabled in read-only dev (dev:live)`);
  const idErr = requireIds(campaign, postId) || requireActor(actor, reviewerTrusted === true);
  if (idErr) return idErr;
  // P1 (19.11.2026): `late` answers "this post's slot has passed - send it now or move it to
  // the next free slot?" (lib/late-approval.mjs). Absent = posting.lateApproval decides.
  if (late !== null && late !== undefined && !LATE_CHOICES.includes(late)) {
    return errorBody('invalid_input', `late must be one of ${LATE_CHOICES.join(', ')} (or left out to follow the project setting)`);
  }
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  // Enforced pre-flight gate: an approve that would queue a post carrying a
  // content-integrity blocker on any targeted lane (a caption over the cap, an
  // A/V-desynced reel, a malformed poll/carousel, ...) is refused with the blockers so
  // the owner fixes them at approve time - not at the silent scheduled fire. Run on the
  // READ-MODEL post (loadPlanStore attaches media/derived fields the raw plan row lacks)
  // and BEFORE the lock (a read needs none). needsSetup lanes are excluded (laneBlockers):
  // a not-yet-connected lane is environment state, not a content fault, and unauth already
  // fails closed downstream. force:true overrides (the publish fence is the fail-closed
  // backstop); an override is recorded on the activity row below. Reject is never gated.
  // When force overrides real blockers, the list is kept for the activity note.
  let forcedOver = null;
  let lintWarnings = [];
  let mediaPending = [];
  if (verdict === 'approved') {
    // Onboarding fence (2026-10-07, a Reddit post on a lane the owner skipped at
    // onboarding and never connected was approved, then failed on every fire): a post
    // targeting a platform that is in posting.skippedPlatforms AND still not configured
    // can never publish, so approving it only schedules a guaranteed failure. Refused
    // with the one-step fix, and NOT force-overridable (no override makes it publish).
    // skippedPlatforms semantics are unchanged: setupStatus counts a skip only while the
    // lane is not connected, so a lane skipped at onboarding and connected later approves.
    const skipped = skippedUnconfiguredLane(rawPostOf(campaign, postId)?.platforms);
    if (skipped) {
      return errorBody('not_configured',
        `${skipped.label} is not set up in this project. Connect it in Setup or remove ${skipped.label} from the post.`,
        { platform: skipped.platform });
    }
    const view = (loadPlanStore().campaigns.find((x) => x.id === campaign)?.posts || []).find((p) => p.id === postId);
    if (view) {
      const blocked = laneBlockers(view, preflightContext(view));
      if (blocked.length) {
        if (force !== true) {
          const summary = `post ${postId} is not ready: ${blocked.map((b) => `${b.platform} - ${b.problems[0]}`).join('; ')}`;
          return errorBody('not_ready', summary, { blocked });
        }
        forcedOver = blocked;
      }
    }
    // Approve-time dead-URL gate (2026-08-26, third mirror-404 incident): a post whose
    // public media URL(s) are ALREADY deterministically dead (404/410, or a 2xx HTML
    // catch-all) must not be approvable into a guaranteed publish failure - the mirror
    // (web/public/media/ + prod deploy) is a manual step and this is the human moment to
    // catch a missed one. Same probe seams as the pre-fire fail-safe + guarded retry
    // (postPublicMediaUrls -> deadMediaUrlDiagnosis), so approve, dry-run and live fire
    // can never disagree. Fail-open on transient/inconclusive probes (403/5xx/timeout
    // proceed); zero cost for every post without an instagram/pinterest public URL.
    // Probed in PARALLEL so a slow host costs one timeout window, not one per slide.
    // force:true overrides like the blocker gate above, recorded on the activity row.
    // Auto-approve (createPost -> setApproval under the policy actor) flows through here
    // too: a dead URL simply leaves the post a draft instead of scheduling a doomed fire.
    // Own-site rule (owner decision 2026-10-28, lib/public-media.mjs ownSitePendingUrl): a
    // dead URL on the brand's own site but outside the mirror path (a blog OG card that goes
    // live on release day) on a post whose slot is still ahead is ACCEPTED and returned as
    // mediaPending. The pre-fire probe in the engines stays fail-closed, so it still never
    // fires while dead. Every other dead URL refuses as before, now with {url, platform}.
    const rawApprovee = rawPostOf(campaign, postId);
    const mediaUrls = rawApprovee ? postPublicMediaUrls(rawApprovee) : [];
    if (mediaUrls.length) {
      const urlLanes = (rawApprovee.platforms || []).filter((p) => p === 'instagram' || p === 'pinterest');
      const diags = await Promise.all(mediaUrls.map((u) => deadMediaUrlDiagnosis(u)));
      const slotAhead = (Date.parse(rawApprovee.scheduledAt) || 0) > Date.now();
      const base = getPosting().publicMediaBaseUrl;
      const pending = slotAhead ? mediaUrls.filter((u, i) => diags[i] && ownSitePendingUrl(u, base)) : [];
      const deadAt = diags.findIndex((d, i) => d && !pending.includes(mediaUrls[i]));
      if (deadAt !== -1) {
        // Two different recoveries (round 2): a render under the mirror path is simply not
        // published to the site yet (fix: 'publish-media' = mirror + deploy); any other dead
        // link is the post's to change (fix: 'edit' = a working image link, or drop the lane).
        const unpublished = underMirrorPath(mediaUrls[deadAt], base);
        const diag = unpublished
          ? `${diags[deadAt]} - this file is not published to your site yet: run node ops/mirror-media.mjs, then deploy the site, and approve again`
          : `${diags[deadAt]} - the image link is dead: set a working image link on the post (or remove that platform), then approve again`;
        if (force !== true) return errorBody('media_url_dead', diag, { url: mediaUrls[deadAt], platform: urlLanes[0] || 'media', fix: unpublished ? 'publish-media' : 'edit' });
        forcedOver = [...(forcedOver || []), { platform: urlLanes.join('+') || 'media', problems: [diag] }];
      }
      mediaPending = pending.flatMap((url) => urlLanes.map((platform) => ({ platform, url })));
    }
    // Brand-lint gate (issue #40, owner decision 2026-10-28: refuse, no override). The
    // publish fence (lib/scheduler.mjs lintBlock) drops any lane whose caption has a
    // brand-lint ERROR, so approving such a post only schedules a lane that will quietly
    // not go out. Refuse now, while the human is looking at the post, with every finding.
    // The SAME helper (captionLintFindings) judges both gates, on each platform's
    // effective text (the lane override such as xCaption, else the caption), so they can
    // never disagree. NOT force-overridable: force covers the pre-flight and media gates
    // only; no override makes the publish fence let the lane through. Warnings never
    // block; they ride the success body as lintWarnings. Every caller of setApproval
    // inherits this (dashboard, MCP approve_post, auto-approve, Radar auto-reply, engage,
    // the reviewer link).
    const lint = captionLintFindings(rawApprovee || {}, (rawApprovee?.platforms || []).filter((p) => laneCanStillFire(rawApprovee, p)));
    if (lint.errors.length) {
      return errorBody('lint_blocked', lintBlockedMessage(postId, lint.errors), { findings: lint.errors });
    }
    lintWarnings = lint.warnings;
  }
  let lateApplied = null;
  let held = '';
  let unchanged = false;
  try {
    const decide = () => mutatePlan(found.absPlan, (plan) => {
      const post = (plan.posts || []).find((p) => p.id === postId);
      if (!post) throw Object.assign(new Error(`unknown post ${postId} in ${campaign}`), { code: 'unknown_post' });
      // ifRev: the state the owner had on the screen. A text nobody has seen is not approved.
      if (ifRev !== null && ifRev !== undefined && postRev(post) !== ifRev) {
        throw Object.assign(new Error(`post ${postId} changed since it was shown. Nothing was ${verdict === 'approved' ? 'approved' : 'decided'}: look at it again.`), { code: 'stale_write', extra: { rev: postRev(post) } });
      }
      // No self-approval: whoever created/submitted a post never flips its
      // approval - the rule exists so an AGENT can never bless its own draft.
      // The owner is the platform's approval authority and is exempt
      // (otherwise composer-created posts could never be approved at all).
      // An agent with the owner's permission may (lib/agent-permission.mjs). The approval then stands on
      // his word, like policy:auto-approve, and approvalAgent says who gave it.
      const mine = post.createdBy && post.createdBy === actor.trim() && actor.trim() !== 'owner';
      const notOwn = verdict === 'approved' ? mayNotApprove(post, actor) : null;
      const permitted = mine || notOwn ? agentMay('a', { post, campaign }) : null;
      if (mine && !permitted) {
        throw Object.assign(new Error(`${actor.trim()} created this post and cannot ${verdict === 'approved' ? 'approve' : 'reject'} it (no self-approval)`), { code: 'invalid_input' });
      }
      // The same rule by connection (lib/caller.mjs): a second typed name is not a second pair of eyes.
      if (notOwn && !permitted) throw Object.assign(new Error(`post ${postId}: ${notOwn}`), { code: 'invalid_input' });
      // Approving an approved, unchanged post again changes nothing: an agent would otherwise
      // take the owner's (or the client's) place as the approver. The owner may approve again,
      // and the client's sign-off is a decision of its own.
      if (verdict === 'approved' && actor.trim() !== 'owner' && reviewerTrusted !== true
        && post.approval === 'approved' && post.editedSinceApproval !== true
        && [undefined, null, postContentHash(post)].includes(post.approvedContentHash || post.legacyBaselineHash)) {
        unchanged = true;
        return post;
      }
      // P1: approving a post whose slot has passed is a decision, never a silent late send
      // (19.11.2026: a LinkedIn post went out 3 h 47 min late, 44 s after its approval).
      // Decided here, under the lock, on the raw row, so the answer and the write agree.
      if (verdict === 'approved') {
        const nowMs = Date.now();
        const lateMin = lateMinutes(post, nowMs);
        if (lateMin > 0) {
          const interactive = reviewerTrusted !== true && !/^policy:/i.test(actor.trim());
          const choice = resolveLateChoice({ explicit: late, setting: getPosting().lateApproval, interactive });
          // A platform that already holds the post as scheduled keeps its own time and may have
          // published it by now, so writing a new slot here would only make the plan lie. The
          // one answer left is "now" (keep the slot); a move is reschedule's job. Refused for
          // every caller that did not say "now", also the ones that are normally never asked.
          held = heldOn(post).join(' + ');
          if (held && choice !== 'now') {
            throw Object.assign(
              new Error(`post ${postId} was due ${lateMin} min ago and is natively scheduled on ${held}, which may have published it already, so it cannot move to a free slot here. Check it with verify_post first. If it is not live, use reschedule: it moves the platform object too. To approve it without moving it, approve again with late "now" (platforms that do not hold it yet send right away). Nothing was changed.`),
              { code: 'late_choice', extra: { scheduledAt: post.scheduledAt, lateMinutes: lateMin, nextSlot: null, choices: ['now'] } },
            );
          }
          const nextSlot = pickSlot(campaign, plan, post, { horizonDays: LATE_HORIZON_DAYS });
          if (choice !== 'now' && !nextSlot) {
            throw Object.assign(
              new Error(`post ${postId} was due ${lateMin} min ago and ${hasNoTimes(campaign, plan, post) ? noTimesText : 'every slot of the coming year is taken'}. Approve it again with late "now" to send it right away, or give it a time with reschedule.`),
              { code: 'late_choice', extra: { scheduledAt: post.scheduledAt, lateMinutes: lateMin, nextSlot: null, choices: ['now'] } },
            );
          }
          if (choice === 'ask') {
            throw Object.assign(
              new Error(`post ${postId} was due ${lateMin} min ago. Approve it again with late "now" to send it right away, or late "next-slot" to move it to ${nextSlot}.`),
              { code: 'late_choice', extra: { scheduledAt: post.scheduledAt, lateMinutes: lateMin, nextSlot, choices: [...LATE_CHOICES] } },
            );
          }
          if (choice === 'next-slot') {
            lateApplied = { choice, lateMinutes: lateMin, from: post.scheduledAt, scheduledAt: nextSlot };
            post.scheduledAt = nextSlot;
          } else {
            lateApplied = { choice, lateMinutes: lateMin, from: post.scheduledAt, scheduledAt: post.scheduledAt };
          }
        }
      }
      // What is still being tried out and part of this approval: it goes on for this post when
      // the switch goes off later. Read before the decision, which ends the earlier one.
      const betas = verdict === 'approved' ? betasAtApproval({ ...post, heldBetas: heldBetas(post) }) : [];
      if (betas.length) post.approvedBetas = betas;
      else delete post.approvedBetas;
      if (nativeHolds(post).length) noteNativeHeld(post, structuredClone(post));
      post.approval = verdict;
      post.approvalBy = verdict === 'approved' && permitted ? (permitted === 'once' ? ONCE_ACTOR : PERMISSION_ACTOR) : actor.trim();
      if (verdict === 'approved' && permitted) post.approvalAgent = actor.trim();
      else delete post.approvalAgent;
      post.approvalAt = new Date().toISOString();
      if (lateApplied?.choice === 'now') post.lateAcceptedAt = post.approvalAt;
      else delete post.lateAcceptedAt;
      if (note) post.approvalNote = String(note);
      else delete post.approvalNote;
      // Stamp the content fingerprint the approval attests to, and clear any stale
      // edited-since-approval flag: on approve it records WHAT was blessed (so a later
      // edit can detect divergence); on reject it is meaningless. A subsequent edit
      // that changes a content field re-sets editedSinceApproval (updatePost).
      // Stamp the content fingerprint the DECISION attests to. On approve it records
      // what was blessed (so a later edit trips editedSinceApproval); on reject it
      // records what was turned down (so a later CONTENT edit - the rework the reject
      // asked for - reverts the post to an undecided draft in updatePost, re-queuing
      // it, while a scheduling-only edit leaves the rejection standing). The two are
      // mutually exclusive: a post is either the last-approved or the last-rejected copy.
      if (verdict === 'approved') {
        post.approvedContentHash = postContentHash(post);
        delete post.legacyBaselineHash;
        delete post.rejectedContentHash;
        // Restore the "approved => fireable" invariant. createPost births a post
        // status:'planned', but some plan writers (e.g. the reel builders) seed an entry
        // status:'draft' directly, and the native engines only schedule a plannable status.
        // An approved-but-draft post would then be dispatched by the scheduler yet silently
        // skipped by the engine (the reason-less "engine returned no result"). Promote it
        // here so approval alone makes it fireable; a live/terminal status is left untouched.
        if (post.status === 'draft') post.status = 'planned';
        // An approve is a remediation verb (lib/plans.mjs failureResetMs): stamp it
        // durably, so the superseded failure stays superseded once the activity feed
        // has rolled past ACTIVITY_CAP. A reject re-arms nothing and does not stamp.
        post.failureResetAt = post.approvalAt;
      } else {
        delete post.approvedContentHash;
        delete post.legacyBaselineHash;
        post.rejectedContentHash = postContentHash(post);
      }
      delete post.editedSinceApproval;
      delete post.stickyEditReason;
      // A radar reply carries its DRAFT time as scheduledAt, so by the moment a human
      // approves it, it is usually already "overdue" - red badge, then it fires whenever
      // the next due-run happens to tick. The honest contract (owner 2026-07-20): an
      // approved reply goes out shortly AFTER the approval, so approval time is the
      // anchor. Only radar replies, and only when the stamp is already in the past - a
      // reply deliberately scheduled for later is respected.
      if (verdict === 'approved' && post.radarReplyTo && Date.parse(post.scheduledAt) < Date.now()) {
        post.scheduledAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      }
      tidyNativeHeld(post);
      return post;
    });
    // An approve may pick a slot.
    const decided = await (verdict === 'approved' ? withSlotLock(decide) : decide());
    if (unchanged) {
      return {
        ok: true,
        unchanged: true,
        post: { id: decided.id, approval: decided.approval, approvalBy: decided.approvalBy, approvalAt: decided.approvalAt, approvalNote: decided.approvalNote || null },
        rev: postRev(decided),
      };
    }
    const notes = [];
    if (forcedOver) notes.push(`force-approved over ${forcedOver.length} blocker(s): ${forcedOver.map((b) => `${b.platform} - ${b.problems[0]}`).join('; ')}`);
    if (mediaPending.length) notes.push(`own-site media not live yet, accepted for the future slot (it must be live when the post is due or it will not fire): ${[...new Set(mediaPending.map((m) => m.url))].join(', ')}`);
    if (lateApplied) notes.push(lateApplied.choice === 'next-slot'
      ? `approved ${lateApplied.lateMinutes} min after its slot - moved to the next free slot ${lateApplied.scheduledAt}`
      : `approved ${lateApplied.lateMinutes} min after its slot - ${held ? `not moved, natively scheduled on ${held}` : 'sent now'}`);
    const overrideNote = notes.length ? notes.join(' | ') : null;
    appendActivity({ campaign, postId, platform: null, action: verdict === 'approved' ? 'approve' : 'reject', ok: true, errorCode: null, errorMessage: overrideNote, lateMin: lateApplied ? lateApplied.lateMinutes : null, actor: actor.trim() });
    const { post: result, native } = await settleHeld(campaign, found.absPlan, decided, actor.trim());
    return {
      ok: true,
      ...(native ? { native } : {}),
      post: { id: result.id, approval: result.approval, approvalBy: result.approvalBy, approvalAt: result.approvalAt, approvalNote: result.approvalNote || null },
      rev: postRev(result),
      ...(lintWarnings.length ? { lintWarnings } : {}),
      ...(mediaPending.length ? { mediaPending } : {}),
      ...(lateApplied ? { late: { choice: lateApplied.choice, lateMinutes: lateApplied.lateMinutes, scheduledAt: lateApplied.scheduledAt } } : {}),
    };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message, err.extra || {});
  }
}

// The lint_blocked sentence (issue #40): what happened, why, and the two fixes, readable
// as-is by the owner in the Studio, on the reviewer page, or relayed by an agent.
// findings[] carries the same rows for a caller that renders its own list.
function lintBlockedMessage(postId, errors) {
  const byPlatform = new Map();
  for (const e of errors) {
    if (!byPlatform.has(e.platform)) byPlatform.set(e.platform, []);
    const rules = byPlatform.get(e.platform);
    if (!rules.includes(e.rule)) rules.push(e.rule);
  }
  const where = [...byPlatform].map(([platform, rules]) => `${platform} (${rules.join(', ')})`).join('; ');
  const them = byPlatform.size === 1 ? 'that platform' : 'those platforms';
  const firstHint = errors[0].hint ? ` ${String(errors[0].hint).trim()}` : '';
  return `Post ${postId} was not approved: its caption breaks a brand-lint rule on ${where}, so ${them} would not publish.${firstHint} `
    + `Fix it by editing the caption (or that platform's own caption text) until the rule passes, or remove ${them} from the post, then approve again.`;
}

export function approvePost(args = {}) {
  return setApproval({ ...args, verdict: 'approved' });
}

export function rejectPost(args = {}) {
  return setApproval({ ...args, verdict: 'rejected' });
}

// ---------- the autonomy ledger reads + revoke sweep (ux-audit R7) ----------

// The candidate set for the auto-approve dry-run + a shared honest predicate for
// "a draft YOU authored" - the posts the owner would review by hand. Excludes the
// auto-approve machinery's own output (createdBy is the policy actor) and Radar
// replies (a separate autonomy door that autoApproveDecision always refuses), so a
// preview reads over the planner drafts the policy is actually about, never inflated
// or deflated by posts it could never legitimately cover.
function isOwnerAuthoredDraft(post) {
  return post && post.createdBy !== AUTO_APPROVE_ACTOR && !post.radarReplyTo;
}

// AU5 dry-run: replay the deterministic, side-effect-free autoApproveDecision
// (lib/auto-approve.mjs) over the most recent authored drafts, so the owner can
// enable a rung against EVIDENCE ("this scope matched 14 of your last 14 drafts")
// instead of hope. `enabled` is forced true so the preview works BEFORE the toggle
// is on; every other axis (platforms/campaigns/types/lint) is the stored policy as
// currently edited. An empty platforms list scores 0 - the B5 fail-closed behaviour
// made legible rather than surprising. Reads only; never writes, never publishes.
export function autoApproveDryRun({ limit = 20 } = {}) {
  const n = Number.isInteger(limit) && limit > 0 && limit <= 100 ? limit : 20;
  const stored = getPosting().autoApprove || {};
  const preview = { ...AUTO_APPROVE_DEFAULTS, ...stored, enabled: true };
  const { campaigns } = loadPlanStore();
  const drafts = [];
  for (const c of campaigns) {
    for (const p of (c.posts || [])) if (isOwnerAuthoredDraft(p)) drafts.push(p);
  }
  drafts.sort((a, b) => (Date.parse(b.createdAt || b.scheduledAt || 0) || 0) - (Date.parse(a.createdAt || a.scheduledAt || 0) || 0));
  const recent = drafts.slice(0, n);
  let matched = 0;
  for (const p of recent) {
    if (autoApproveDecision(p, preview, p.campaign).approve) matched += 1;
  }
  return { ok: true, matched, total: recent.length, limit: n };
}

// The count of live policy-approvals the revoke sweep would unwind: posts blessed
// by the auto-approve policy actor (draft OR Radar reply, both stamped
// policy:auto-approve) that have NOT yet published. Drives the confirm on the
// revoke ("also return N scheduled posts to review?").
function countRevocable() {
  const { campaigns } = loadPlanStore();
  let n = 0;
  for (const c of campaigns) {
    for (const p of (c.posts || [])) {
      if (p.approvalBy === AUTO_APPROVE_ACTOR && p.approval === 'approved' && p.derivedState !== 'posted') n += 1;
    }
  }
  return n;
}

// The one read the autonomy ledger needs beyond config_get + pendpost_health: the
// dry-run count for the current scope, and how many live policy-approvals a revoke
// would unwind. Pure derivation over plans; no new engine state.
export function autonomyStatus({ limit = 20 } = {}) {
  const dry = autoApproveDryRun({ limit });
  return { ok: true, dryRun: { matched: dry.matched, total: dry.total, limit: dry.limit }, revocable: countRevocable() };
}

// Every approval given by `by` for a post that is not out yet goes back to review, and a network that
// holds the post has to drop it. Returns [{ campaign, id }].
export async function returnApprovals({ by, actor, action, only = null }) {
  const { campaigns } = loadPlanStore();
  const reverted = [];
  for (const c of campaigns) {
    const eligibleIds = (c.posts || [])
      .filter((p) => (!only || (c.id === only.campaign && p.id === only.postId)) && p.approvalBy === by && p.approval === 'approved' && p.derivedState !== 'posted')
      .map((p) => p.id);
    if (!eligibleIds.length) continue;
    const found = findPlanEntry(c.id);
    if (found.error) continue;
    const done = await mutatePlan(found.absPlan, (plan) => {
      const ids = [];
      for (const post of (plan.posts || [])) {
        if (!eligibleIds.includes(post.id)) continue;
        // Re-check on the RAW post under the lock (the read model could be a tick stale):
        // only sweep a still-live policy approval that has not since published.
        if (post.approvalBy !== by || (post.approval || 'draft') !== 'approved' || post.status === 'posted') continue;
        if (nativeHolds(post).length) noteNativeHeld(post, structuredClone(post));
        delete post.approval; // back to a pending draft (normalizePost fails it closed to 'draft')
        delete post.approvalBy;
        delete post.approvalAgent;
        delete post.approvalAt;
        delete post.approvalNote;
        delete post.approvedContentHash;
        delete post.legacyBaselineHash;
        delete post.editedSinceApproval;
        delete post.stickyEditReason;
        ids.push(post.id);
      }
      return ids;
    });
    for (const id of done) {
      appendActivity({ campaign: c.id, postId: id, platform: null, action, ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
      reverted.push({ campaign: c.id, id });
      const raw = rawPostOf(c.id, id);
      if (raw) await settleHeld(c.id, found.absPlan, raw, actor.trim());
    }
  }
  return reverted;
}

// AU4 revocation-that-unwinds: disabling a policy stops FUTURE approvals; this
// returns the BACKLOG - every not-yet-published post the policy already approved -
// to review. A filtered setApproval sweep over approvalBy === policy:auto-approve
// and status !== posted: it CLEARS the approval (back to a pending draft the owner
// re-decides), never fabricates a reject. Covers both auto-approved planner drafts
// AND auto-posted Radar replies (both carry the same policy actor). Owner-gated
// like every autonomy write; dev:live stays read-only. De-escalation only - it can
// never approve or publish anything.
export async function revokeAutoApprovals({ actor, clientId } = {}) { // eslint-disable-line no-unused-vars
  if (isDevReadonly()) return errorBody('dev_readonly', 'returning auto-approved posts to review is disabled in read-only dev (dev:live)');
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  if (!ownerMay('a', actor)) {
    return errorBody('invalid_input', 'only the owner can revoke auto-approvals (autonomy is owner-authorized)');
  }
  try {
    const reverted = await returnApprovals({ by: AUTO_APPROVE_ACTOR, actor, action: 'auto-approve-revoke' });
    // Spec 50 row 17: revoke reaches "Respond for me" too. Queued rows HOLD, and every row
    // inside its 15-minute grace window - the ones the owner could still have called back -
    // becomes a confirm ask, so nothing already decided goes out unread. Best-effort and
    // dynamic (lib/engage-asks.mjs imports engageState from this module): a project that
    // never turned engage on gets a byte-unchanged revoke.
    let engage = null;
    try {
      const { holdForRevoke } = await import('./engage-asks.mjs');
      engage = holdForRevoke();
      // ---- P6 BLOCK (spec 50 row 17): make the hold DURABLE -------------------------------
      // holdForRevoke marks the queued rows `waitingOn:'paused'`, but the pacer rewrites that
      // field on its very next pass: measured, a held row released and reached its executor
      // sixty seconds after the revoke. The flag the pacer actually honours is the config one
      // (D18's resumable pause, the same one engage_pause writes), so revoke sets it. Not Off:
      // the owner resumes from the ledger's own Resume control when they are ready.
      const { getConfig: readCfg, setConfig: writeCfg, CONFIG_OWNER_ACTION } = await import('./config.mjs');
      const mode = ((readCfg().posting || {}).radar || {}).engage || {};
      if (mode.mode && mode.mode !== 'off' && mode.paused !== true) {
        const paused = writeCfg({ ifRev: readCfg().rev, actor: 'owner', set: { posting: { radar: { engage: { paused: true } } } }, [CONFIG_OWNER_ACTION]: true });
        if (paused && paused.ok && engage && engage.ok) engage.paused = true;
      }
      // ---- end P6 BLOCK ---------------------------------------------------------------------
    } catch { /* no engage store - the planner sweep above is the whole answer */ }
    return { ok: true, reverted: reverted.length, posts: reverted, ...(engage && engage.ok ? { engage: { held: engage.held, asks: engage.asked, paused: engage.paused === true } } : {}) };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// ---------- scheduling moves (native-vs-due mechanics hidden) ----------

// A post is natively handed off when a platform already holds a scheduled
// object for it: FB scheduled post (fbPostId), YouTube private+publishAt video
// (ytVideoId), Mastodon scheduled queue entry (mastodonScheduledId), WordPress
// 'future' post (wordpressPostId) or Ghost 'scheduled' post (ghostPostId) -
// always with post.status 'scheduled'. Cancelling those means DELETING EVERY such
// platform object via the engine CLIs - a real platform mutation, hence
// confirm: true. Moving them does too, except a YouTube date change (movesInPlace). Returns ALL handoffs: a multi-platform post holds one
// scheduled object PER native lane, and a cancel that missed one would leave it
// to fire from a plan that says parked.
const NATIVE_CANCEL = {
  youtube: { script: 'scripts/yt-social.mjs' },
  facebook: { script: 'scripts/meta-social.mjs' },
  // Its own `unschedule` command (DELETE /scheduled_statuses/:id, not the live-status delete).
  mastodon: { script: 'scripts/mastodon-social.mjs', command: 'unschedule' },
  wordpress: { script: 'scripts/wordpress-social.mjs' },
  ghost: { script: 'scripts/ghost-social.mjs' },
};
export const nativeHandoff = (hold) => ({ ...hold, ...NATIVE_CANCEL[hold.lane] });
export const nativeScript = (lane) => NATIVE_CANCEL[lane].script;
const nativeHandoffs = (post) => nativeHolds(post).map(nativeHandoff);
// The networks that may publish this at its old time by themselves: they hold it, or took it without
// an answer (lib/lost-held.mjs).
const heldOn = (post) => [...new Set([...armedHandoffs(post), ...lostHolds(post)].map((h) => h.lane))];
// What would still go out by itself. A parked YouTube video (lib/native-held.mjs) would not.
const armedHandoffs = (post) => nativeHandoffs(post).filter((h) => !h.parked);

// The DELETE-side cancel list: everything nativeHandoffs cancels for
// unschedule/reschedule, PLUS the Discord guild scheduled event (dcEventId,
// spec 26). The event is deliberately NOT in nativeHandoffs: un/re-scheduling
// moves a post's PUBLISH, and the guild event is a separate calendar object
// with its own intent (dcEvent) that should survive a schedule move. Deleting
// the plan row is different - the row is the ONLY record and cancel path
// pendpost holds for that event, so an upcoming event would otherwise fire
// orphaned. The engine's delete-event verb counts an already-gone event (404,
// e.g. auto-removed after completion) as cancelled, so a past event never
// blocks the delete. Unlike nativeHandoffs this branch is status-agnostic:
// even a posted row's event orphans without its row.
function deleteSideHandoffs(post) {
  const handoffs = nativeHandoffs(post);
  if (post.dcEventId) handoffs.push({ lane: 'discord', script: 'scripts/discord-social.mjs', id: post.dcEventId, field: 'dcEventId', command: 'delete-event' });
  return handoffs;
}

export async function cancelNative(handoff, actor) {
  const { err, envelope, stderrTail } = await execScript(handoff.script, [handoff.command || 'delete', '--id', handoff.id, '--json', '--actor', actor], 120_000);
  if (err || envelope?.ok === false) {
    return errorBody('engine_failure', `native cancel failed on ${handoff.lane}: ${String(envelope?.error || stderrTail || err?.message).slice(0, 300)}`);
  }
  handoff.alreadyGone = (envelope?.results || []).some((r) => r.alreadyGone === true);
  return null;
}

// After a decision or an edit: bring the networks that already hold the post in line, and answer
// with the post as it stands then. The decision is saved before this runs and never depends on it.
async function settleHeld(campaign, absPlan, post, actor) {
  if (!nativeHolds(post).some((h) => nativeWork(post, h)) && !strayHolds(post).length) return { post, native: null };
  const { settleNative } = await import('./native-settle.mjs');
  const native = await settleNative({ campaign, postId: post.id, actor });
  try {
    const fresh = (JSON.parse(fs.readFileSync(absPlan, 'utf8')).posts || []).find((p) => p.id === post.id);
    if (fresh) post = fresh;
  } catch { /* the write above is the answer */ }
  return { post, native: native.length ? native : null };
}

// Before a post is moved, parked, deleted or marked posted: a network may have it although its answer
// was lost (lib/native-settle.mjs lookForLost). { error } to answer with, or the post as it stands now.
async function lookBefore(campaign, post, actor, opts = {}) {
  if (!lostHolds(post).length) return { post };
  const { lookForLost } = await import('./native-settle.mjs');
  const problem = await lookForLost({ campaign, postId: post.id, actor, ...opts });
  return problem ? { error: errorBody('engine_failure', problem) } : { post: rawPostOf(campaign, post.id) || post };
}

// Before a cancel on a post whose time has passed: is it out already? Null = go on. Otherwise the
// answer to give: it is live (recorded as published now), or a network did not say.
async function publishedAlready(campaign, post, actor) {
  if (!nativeHolds(post).length || !(Date.parse(post.scheduledAt || '') <= Date.now())) return null;
  const { lookAfterSlot } = await import('./native-settle.mjs');
  const { live, error } = await lookAfterSlot({ campaign, postId: post.id, actor });
  if (error) return errorBody('engine_failure', error);
  if (live.length) return errorBody('invalid_input', `This post is already live on ${live.join(' and ')}: it went out at its time, and pendpost has recorded that now. Nothing was moved or deleted there.`, { error: 'already_published' });
  return null;
}

// Can this reschedule move the video on YouTube itself (videos.update: same id, no upload, no
// local file) instead of deleting and re-uploading it? Only when it is purely a date change:
//   - YouTube holds the post's only native object. A sibling (Facebook, Mastodon, ...) must be
//     deleted and re-queued, which needs status 'planned', and a 'planned' post hides the
//     video from nativeHandoffs.
//   - what YouTube holds is what the owner approved: an unapproved post, one edited since, or
//     one re-approved after the upload has to go up again with its current content.
//   - the automatic slot slip never touches a platform object.
function movesInPlace(post, handoffs, slotSlip) {
  if (slotSlip || handoffs.length !== 1 || handoffs[0].lane !== 'youtube') return false;
  if (post.approval !== 'approved' || post.editedSinceApproval === true) return false;
  const rec = heldRecord(post, handoffs[0]);
  if (rec?.state === 'current' && rec.hash === post.approvedContentHash) return true; // updated in place since
  const uploads = (post.attempts || []).filter((a) => a && a.ok && a.platform === 'youtube' && a.action === 'schedule-native');
  const uploadedAt = Date.parse(uploads.at(-1)?.ts || '');
  return !(Date.parse(post.approvalAt || '') > uploadedAt);
}

async function moveYoutubeVideo(absPlan, postId, scheduledAt, actor) {
  const script = resolveEnginePath('youtube', 'scripts/yt-social.mjs');
  const { err, envelope, stderrTail } = await execScript(script, ['reschedule', '--plan', absPlan, '--only', postId, '--publish-at', new Date(scheduledAt).toISOString(), '--json', '--actor', actor], 120_000);
  if (err || envelope?.ok !== true) return String(envelope?.error || stderrTail || err?.message || 'no answer from the YouTube engine').slice(0, 300);
  return null;
}

// Cancel every native handoff in sequence. On a mid-list failure the fields of
// the objects that ARE already gone are dropped from the plan first (best
// effort), so the plan never keeps pointing at deleted platform objects.
async function cancelAllNative(handoffs, absPlan, postId, actor) {
  const cancelled = [];
  for (const handoff of handoffs) {
    const cancelErr = await cancelNative(handoff, actor);
    if (cancelErr) {
      if (cancelled.length) {
        try {
          await mutatePlan(absPlan, (freshPlan) => {
            const p = (freshPlan.posts || []).find((x) => x.id === postId);
            if (!p) throw Object.assign(new Error(`post ${postId} vanished mid-write`), { code: 'unknown_post' });
            for (const h of cancelled) { delete p[h.field]; forgetNativeHeld(p, h.lane); }
            return p;
          });
        } catch { /* the cancel error below is the one to surface */ }
      }
      return { ...cancelErr, platform: handoff.lane, off: cancelled.map((h) => h.lane) };
    }
    cancelled.push(handoff);
  }
  return null;
}

export async function unschedulePost({ campaign, postId, confirm, actor } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  try {
    let plan;
    try {
      plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    } catch (err) {
      return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
    }
    let post = (plan.posts || []).find((p) => p.id === postId);
    if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
    if (post.status === 'posted') return errorBody('invalid_input', 'post is already published - unschedule cannot unpublish');
    const seen = await lookBefore(campaign, post, actor.trim());
    if (seen.error) return seen.error;
    ({ post } = seen);

    const handoffs = nativeHandoffs(post);
    if (handoffs.length) {
      if (confirm !== true) {
        return errorBody('needs_confirm', `This post is natively scheduled on ${handoffs.map((h) => h.lane).join(' + ')} - parking it will delete the platform object(s) (${handoffs.map((h) => h.id).join(', ')}).`);
      }
      const out = await publishedAlready(campaign, post, actor.trim());
      if (out) return out;
      const cancelErr = await cancelAllNative(handoffs, found.absPlan, postId, actor.trim());
      if (cancelErr) return cancelErr;
    }
    const updated = await mutatePlan(found.absPlan, (freshPlan) => {
      const p = (freshPlan.posts || []).find((x) => x.id === postId);
      if (!p) throw Object.assign(new Error(`post ${postId} vanished mid-write`), { code: 'unknown_post' });
      for (const h of handoffs) { delete p[h.field]; forgetNativeHeld(p, h.lane); }
      p.status = 'planned';
      p.executionMode = 'parked';
      delete p.parkedByDeactivation; // paused by hand now, so bringing the campaign back leaves it paused
      return p;
    });
    appendActivity({ campaign, postId, platform: handoffs.map((h) => h.lane).join('+') || null, action: 'unschedule', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
    return { ok: true, post: { id: updated.id, executionMode: updated.executionMode, status: updated.status }, nativeCancelled: handoffs.length ? handoffs.map((h) => h.lane).join('+') : null, rev: postRev(updated) };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// `slotSlip` is INTERNAL (sweepSlotSlip only, never a tool/API face): the move is
// the same reschedule, but the activity row must say WHY the slot moved - a
// machine-initiated "slot slip", not an operator reschedule.
// The PUBLIC media URL(s) a post would hand to a platform's server-side fetch (IG feed
// image, IG/pinterest carousel image slides, pinterest image pin) - the URLs whose
// liveness the pre-fire fail-safe + the readiness blocker + the guarded retry all probe.
// Empty for every post that does NOT publish from a public URL (no instagram/pinterest
// lane, a video/reel/text post, or no derivable URL). Resolution goes through the SAME
// effectivePublicUrl/effectiveSlideUrl precedence the engines use, so all three surfaces
// and the live publish can never disagree on which URL is checked.
export function postPublicMediaUrls(post) {
  const lanes = post.platforms || [];
  if (!lanes.includes('instagram') && !lanes.includes('pinterest')) return [];
  const posting = getPosting();
  if (post.type === 'carousel') {
    return carouselItems(post)
      .filter((it) => carouselItemKind(it) === 'image')
      .map((it) => effectiveSlideUrl(it, posting))
      .filter((u) => typeof u === 'string' && u);
  }
  if (post.type === 'image') {
    const u = effectivePublicUrl(post, posting);
    return u ? [u] : [];
  }
  return [];
}

// The raw (on-disk) post for a campaign/postId, or null. Used where a surface needs
// fields the slim read-model omits (mediaItems / imageUrl for the media-URL probe).
export function rawPostOf(campaign, postId) {
  const found = findPlanEntry(campaign);
  if (found.error) return null;
  try {
    const plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    return (plan.posts || []).find((p) => p.id === postId) || null;
  } catch { return null; }
}

export const UNCONFIRMED_RETRY_MESSAGE = 'Facebook never confirmed the earlier publish of this post and pendpost could not find it on the Page. Look at the Page first: if the post is there, mark it posted instead. Retrying with confirm: true (owner only) clears the pending check and publishes the post again without checking the Page.';
// Facebook has its own words, because there pendpost looked at the Page itself.
const unconfirmedMessage = (hold) => (hold?.lane === 'facebook' ? UNCONFIRMED_RETRY_MESSAGE
  : `Nobody could confirm whether the earlier publish of this post on ${laneLabel(hold?.lane)} went live. Look there first: if the post is there, mark it posted instead. Retrying with confirm: true (owner only) publishes the post again.`);
const UNCONFIRMED_KEPT_NOTE = 'the unconfirmed publish stays parked: only the owner can release it (reschedule with actor "owner" and confirm: true, after looking at the network), or mark it posted';

// The owner's reschedule supersedes the post's older failure (lib/plans.mjs lastFailureFor). Stamp
// it on the post, not only as the activity row, because that row falls off after ACTIVITY_CAP. The
// automatic slot-slip move is not the owner acting, so it leaves the stamp alone.
// slotConfirmedAt says the owner chose this time, also when it has passed: "Try again" reschedules
// onto the unchanged slot, and must not be asked about it (late-approval.mjs).
function stampMove(p, slotSlip = false) {
  if (!slotSlip) {
    p.failureResetAt = new Date().toISOString();
    p.slotConfirmedAt = p.failureResetAt;
  }
  if (!slotSlip && Date.parse(p.scheduledAt) <= Date.now()) p.lateAcceptedAt = p.failureResetAt;
  else delete p.lateAcceptedAt;
}

function forgetCloudAttempt(campaign, postId) {
  // The CLOUD twin of the local hold-clear in a reschedule. A prior cloud attempt leaves
  // relics in state (cloudFailures = a reconciled failure, cloudAccepted /
  // cloudRetriggered = the push round-trip). Because a rescheduled post is still
  // OPEN (approved + unposted), the openness-keyed pruneCloudMarkers can't reap
  // them - so a stale failure held the health dot RED with a phantom "Cloud: 1
  // nicht zugestellt" for a post that isn't even due yet. Rescheduling = "retry
  // from scratch", so wipe every cloud marker for this post here too.
  const stKey = `${campaign}:${postId}`;
  const postOf = (k) => k.split(':').slice(0, 2).join(':');
  const st = loadState();
  let clearedCloud = false;
  // The cloud is NOT told about the reschedule, so it may still hold (and fire) the
  // job at its old time. Before the round-trip markers go, carry their evidence into
  // state.cloudEverAcked (never cleared here): the backstop's fail-closed claim gate
  // must keep holding this post while the cloud cannot answer, or a reschedule of a
  // held post would turn straight into a duplicate (critic repro, 2026-10-14).
  for (const map of ['cloudAccepted', 'cloudRetriggered']) {
    const m = st[map];
    if (!m || typeof m !== 'object') continue;
    for (const [k, v] of Object.entries(m)) {
      if (postOf(k) !== stKey) continue;
      if (!st.cloudEverAcked || typeof st.cloudEverAcked !== 'object') st.cloudEverAcked = {};
      if (!st.cloudEverAcked[k]) st.cloudEverAcked[k] = { jobId: (v && v.jobId) || null, at: (v && v.at) || new Date().toISOString() };
    }
  }
  // cloudClaimWait (the fail-closed hold STREAK) goes too: the reschedule is the owner
  // acting, so the 2-hour needs-you clock (lib/plans.mjs) restarts from here. The hold
  // itself is untouched: cloudEverAcked above still says the cloud has the job, so a
  // later unanswerable claim holds again and starts a fresh streak.
  for (const map of ['cloudFailures', 'cloudAccepted', 'cloudRetriggered', 'cloudClaimWait']) {
    const m = st[map];
    if (!m || typeof m !== 'object') continue;
    for (const k of Object.keys(m)) if (postOf(k) === stKey) { delete m[k]; clearedCloud = true; }
  }
  if (clearedCloud) saveState();
}

export async function reschedulePost(args = {}) {
  const { campaign, postId, scheduledAt, actor } = args;
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  if (scheduledAt !== NEXT_SLOT) return rescheduleTo(args);
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  return withSlotLock(async () => {
    const plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    const post = (plan.posts || []).find((p) => p.id === postId);
    if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
    const others = waitingParts(projectBook({ fresh: { [campaign]: plan } }), campaign, plan, postId).filter((id) => id !== postId);
    if (others.length) return errorBody('invalid_input', threadTogether(others));
    const at = pickSlot(campaign, plan, post);
    return at ? rescheduleTo({ ...args, scheduledAt: at }) : errorBody('invalid_input', noSlot(hasNoTimes(campaign, plan, post)).message);
  }).catch((err) => errorBody('engine_failure', err.message));
}

async function rescheduleTo({ campaign, postId, scheduledAt, confirm, actor, slotSlip = false, lateMove = null, [RESTORE_OWNER_ACTION]: ownerAction = false }) {
  if (!isTermin(scheduledAt)) {
    return errorBody('invalid_input', 'scheduledAt must be an ISO-8601 datetime, or "next" for the next free slot');
  }
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  try {
    let plan;
    try {
      plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    } catch (err) {
      return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
    }
    let post = (plan.posts || []).find((p) => p.id === postId);
    if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
    if (post.status === 'posted') return errorBody('invalid_input', 'post is already published - reschedule cannot move it');
    const seen = await lookBefore(campaign, post, actor.trim());
    if (seen.error) return seen.error;
    ({ post } = seen);

    // Guarded retry (B3): a "retry now" (a slot at/before now) on a post parked by a
    // PROBE-CONFIRMED dead media URL should not silently re-arm into an immediate re-fail -
    // that was the app's dead-end "Erneut versuchen" loop. Re-probe; if the URL is STILL
    // deterministically dead, refuse with the diagnosis so the operator re-mirrors first. A
    // FUTURE reschedule (runway to fix the mirror) is always allowed, and a non-mirror hold
    // is untouched. Fail-open: a transient/inconclusive probe re-arms as before.
    const heldDead = post.publishHold && typeof post.publishHold.message === 'string' && post.publishHold.message.includes(MEDIA_URL_DEAD_MARK);
    if (heldDead && (Date.parse(scheduledAt) || 0) <= Date.now()) {
      for (const url of postPublicMediaUrls(post)) {
        const diag = await deadMediaUrlDiagnosis(url);
        if (diag) return errorBody('media_url_dead', diag);
      }
    }

    // An unconfirmed Facebook publish (lib/publish-hold.mjs PUBLISH_UNCONFIRMED): neither
    // Facebook nor the Page check could say whether the post went live. Only the OWNER,
    // explicitly (confirm: true), releases it, and the release clears the intent marker so
    // the post publishes WITHOUT another Page check: they have looked at the Page, it is
    // their decision (critic round 2 #3: an empty-caption marker can never be adopted, so
    // keeping it parked the post forever). Anyone else's reschedule moves the time and keeps
    // the park and the marker; mark_posted is the other exit.
    const unconfirmed = isUnconfirmedHold(post.publishHold);
    // After a restore only the Studio itself counts: any agent can type the name "owner", and here
    // the post may well be on the network already.
    const ownerRelease = unconfirmed && ownerMay('a', actor, { post, campaign }) && (post.publishHold.code !== RESTORED_CHECK || ownerAction === true || Boolean(agentMay('a', { post, campaign })));
    if (ownerRelease && confirm !== true) {
      const back = post.publishHold.code === RESTORED_CHECK;
      return errorBody('needs_confirm', back ? RESTORED_CHECK_MESSAGE : unconfirmedMessage(post.publishHold), { error: post.publishHold.code });
    }

    // A parked video has no time on YouTube: only the plan moves, then the settle below sends it.
    const native = armedHandoffs(post);
    const inPlace = movesInPlace(post, native, slotSlip);
    const oldAt = Date.parse(post.scheduledAt || '');
    // The same slot, already reached: a plain "try again". There is no time to move on YouTube
    // (the video is out, or the youtube-release lane recovers it), only the hold to release.
    const moveOnYoutube = inPlace && !(oldAt === Date.parse(scheduledAt) && oldAt <= Date.now());
    // What still gets deleted and queued again. Empty for an in-place move, so it also needs
    // no confirm: nothing is destroyed.
    const handoffs = inPlace ? [] : native;
    // Moving any other natively scheduled video deletes the platform's copy and uploads it again. When
    // the cleanup already removed the local file (lib/media-cleanup.mjs: the platform holds the
    // bytes), that copy is the ONLY one: refuse before anything is deleted.
    const lastCopy = handoffs.find((h) => NATIVE_UPLOAD_LANES[h.lane]);
    if (lastCopy && postNeedsMedia(post) && !resolveMediaPath(plan, post)) {
      return errorBody('media_missing', `The video is already on ${lastCopy.lane} (${lastCopy.id}) and its local file is gone, so pendpost cannot upload it again at a new time. Change the time on ${lastCopy.lane} itself, or put the file back (${post.path || post.file || 'no file set'}) and move the post again. Nothing was changed.`, { error: 'only_copy_on_platform' });
    }
    if (handoffs.length) {
      if (confirm !== true) {
        return errorBody('needs_confirm', `This post is natively scheduled on ${handoffs.map((h) => h.lane).join(' + ')} - rescheduling will delete the platform object(s) (${handoffs.map((h) => h.id).join(', ')}) and re-schedule it.`);
      }
      const out = await publishedAlready(campaign, post, actor.trim());
      if (out) return out;
      const cancelErr = await cancelAllNative(handoffs, found.absPlan, postId, actor.trim());
      if (cancelErr) return cancelErr;
    }
    if (moveOnYoutube) {
      const problem = await moveYoutubeVideo(found.absPlan, postId, scheduledAt, actor.trim());
      if (problem) {
        // Never a fallback to delete + upload: the video and the old slot stay as they are.
        const message = `YouTube did not move the video (${native[0].id}): ${problem}. The post keeps its old time.`;
        appendActivity({ campaign, postId, platform: 'youtube', action: 'reschedule', ok: false, errorCode: 'engine_failure', errorMessage: message, lateMin: null, actor: actor.trim() });
        return errorBody('engine_failure', message, { error: 'youtube_move_failed' });
      }
    }
    const applyReschedule = (freshPlan) => {
      const p = (freshPlan.posts || []).find((x) => x.id === postId);
      if (!p) throw Object.assign(new Error(`post ${postId} vanished mid-write`), { code: 'unknown_post' });
      // The automatic move decided on an earlier read: a new time or approval wins over it.
      if (lateMove && (p.scheduledAt !== post.scheduledAt || !lateMove.stillLate(p))) {
        throw Object.assign(new Error('the post changed meanwhile'), { code: 'late_superseded' });
      }
      for (const h of handoffs) { delete p[h.field]; forgetNativeHeld(p, h.lane); }
      // A read-back from the old slot says nothing about the new one: a stale
      // 'private-overdue' would owe the youtube-release lane.
      if (moveOnYoutube && p.verify?.platforms?.youtube) {
        delete p.verify.platforms.youtube;
        if (!Object.keys(p.verify.platforms).length) delete p.verify;
      }
      p.scheduledAt = scheduledAt;
      if (handoffs.length && !nativeHolds(p).length) p.status = 'planned';
      // Rescheduling is the operator's "retry now" verb for a post parked under the
      // local failure cap (lib/publish-hold.mjs) - even a same-time reschedule
      // re-arms it. Safe to delete here: mutatePlan writes the whole file, so the
      // engines' field-merge cannot resurrect the stale hold. The transient-retry
      // backoff schedule is reset too, so "retry now" fires immediately. An unconfirmed
      // publish is the exception (above): only the owner's confirmed retry releases it.
      const unconfirmedNow = isUnconfirmedHold(p.publishHold);
      const release = ownerRelease && confirm === true;
      if (unconfirmedNow && release) {
        // The owner's confirmed retry: the marker goes, and the clear is stamped so a
        // replayed cloud report of the same attempt never writes it back (lib/cloud-client.mjs).
        // Only the network the owner was asked about: another one is still looked up first.
        const { lane, code } = p.publishHold;
        const all = !lane || code === RESTORED_CHECK;
        if (all || ['facebook', 'meta'].includes(lane)) {
          if (p.fbPublishPending !== undefined) p.fbPublishPending = null;
          if (p.fbReelPending !== undefined) p.fbReelPending = null;
          p.fbPendingClearedAt = new Date().toISOString();
        }
        dropMarks(p, all ? null : lane);
        // For this network only: another one nobody confirmed asks its own question.
        p.publishCheckedAt = { ...(p.publishCheckedAt || {}), [p.publishHold.lane]: new Date().toISOString() };
      }
      if (!unconfirmedNow || release) {
        delete p.publishHold;
        delete p.publishRetry;
      }
      stampMove(p, slotSlip);
      return p;
    };
    let updated;
    try {
      updated = await mutatePlan(found.absPlan, applyReschedule);
    } catch (err) {
      if (!moveOnYoutube) throw err;
      // YouTube has the new time but the plan could not record it: put YouTube back, so the two
      // agree. Not for an old slot that has passed, which would publish the video now.
      const back = oldAt > Date.now() ? await moveYoutubeVideo(found.absPlan, postId, post.scheduledAt, actor.trim()) : 'the old time has passed';
      return errorBody(err.code || 'engine_failure', back
        ? `${err.message}. YouTube already has the new time ${scheduledAt} and could not be set back (${back}): move the post again.`
        : `${err.message}. The post keeps its old time, on YouTube too.`);
    }
    forgetCloudAttempt(campaign, postId);
    if (oldAt !== Date.parse(scheduledAt)) dropKept([slotKey(campaign, postId)]);
    appendActivity({
      campaign, postId, platform: moveOnYoutube ? 'youtube' : handoffs.map((h) => h.lane).join('+') || null,
      action: lateMove ? 'late-moved' : slotSlip ? 'slot-slip' : 'reschedule', ok: true, errorCode: null,
      // The slip row NAMES the new time: the operator reading Activity must see where
      // the slot went, and the sweep's standing de-dupe compares this exact string
      // (same post, same target time = the same move, never a second row).
      errorMessage: lateMove ? lateMovedMessage(lateMove.lateMinutes, scheduledAt) : slotSlip ? slotSlipMessage(scheduledAt) : (ownerRelease ? (post.publishHold.lane === 'facebook' ? 'owner retried an unconfirmed Facebook publish: the Page check was cleared' : 'owner retried an unconfirmed publish') : null),
      lateMin: lateMove ? lateMove.lateMinutes : null, actor: actor.trim(),
    });
    const settled = await settleHeld(campaign, found.absPlan, updated, actor.trim());
    updated = settled.post;
    const notes = [];
    if (moveOnYoutube) notes.push(`the scheduled YouTube video ${native[0].id} moved to the new time (same video, no new upload)`);
    if (handoffs.length) notes.push(`${handoffs.map((h) => h.lane).join('+')} native schedule cancelled - the post re-queues for the new time (scheduler or next engine run re-hands it off)`);
    if (unconfirmed && !ownerRelease) notes.push(UNCONFIRMED_KEPT_NOTE);
    if (ownerRelease && post.publishHold.lane !== 'facebook') notes.push('the unconfirmed publish is released: the post publishes again');
    else if (ownerRelease) notes.push('the unconfirmed Facebook publish is released: the pending Page check is cleared and the post publishes again without it');
    return {
      ok: true,
      post: { id: updated.id, scheduledAt: updated.scheduledAt, status: updated.status, executionMode: updated.executionMode },
      nativeCancelled: handoffs.length ? handoffs.map((h) => h.lane).join('+') : null,
      nativeMoved: moveOnYoutube ? 'youtube' : null,
      note: notes.length ? notes.join('; ') : null,
      ...(settled.native ? { native: settled.native } : {}),
      rev: postRev(updated),
      ...clashReport(campaign, [updated]),
    };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// ---------- what an agent may do next with a post (agent-can) ----------

// Read-only, for plan_get: { now, onOwnersWord, waitsFor }. `now` = the tools that go through for
// this post as it is, `onOwnersWord` = the ones that need confirm/force and so the owner's explicit
// instruction, `waitsFor` = what stands between the post and its publish (null = published).
// Approving is listed only where the owner lets this agent do it (lib/agent-permission.mjs). `post` is the read model (lib/plans.mjs), whose
// platform ids live under post.ids. The tools keep their own gates; this only saves failed calls.
export function agentCan(post, campaign) {
  if (inFlight.has(`${campaign}/${post.id}`)) return { now: [], onOwnersWord: [], waitsFor: 'the publish that is running right now' };
  const ids = post.ids || {};
  const flat = { ...ids, status: post.status };
  const evidence = post.status === 'posted' || ALL_PLATFORM_ID_FIELDS.some((k) => ids[k]);
  const canEditLive = EDIT_LANES.some((lane) => (post.platforms || []).includes(lane) && ids[LANE_OBJECT_FIELD[lane]]);
  if (post.status === 'posted') {
    return {
      now: ['verify_post', ...(canEditLive ? ['plan_update_post'] : [])],
      onOwnersWord: [...(canEditLive ? ['edit_published'] : []), 'plan_delete_post'],
      waitsFor: null,
    };
  }
  const parked = Boolean(post.executionMode && post.executionMode !== 'fully-scheduled');
  const native = nativeHandoffs(flat).length > 0;
  const time = ['reschedule', ...(parked ? [] : ['unschedule'])];
  const mayApprove = post.approval !== 'approved' && agentCould('a', { post, campaign });
  const now = [...(mayApprove ? ['approve_post'] : []), 'plan_update_post', 'platform_validate', ...(native ? [] : time), ...(evidence ? [] : ['plan_delete_post'])];
  const onOwnersWord = [...(native ? time : []), ...(evidence ? ['plan_delete_post'] : []), 'mark_posted', ...(canEditLive ? ['edit_published'] : [])];
  let waitsFor = 'its time';
  if (post.approval === 'rejected') waitsFor = 'changes, then approval';
  else if (post.approval !== 'approved' || post.editedSinceApproval) waitsFor = 'approval';
  else if (post.reviewPending) waitsFor = 'the sign-off of the client';
  else if (isUnconfirmedHold(post.publishHold)) waitsFor = post.publishHold.code === RESTORED_CHECK ? 'the owner: the post may have gone out after the copy was made' : 'the owner: nobody confirmed the publish';
  else if (post.publishHold) waitsFor = 'a new time (reschedule): it failed too often';
  else if (parked) waitsFor = 'the schedule (it is parked)';
  else if (lateSendBlocked(post, getPosting())) waitsFor = 'the owner: its time has passed';
  return { now, onOwnersWord, waitsFor };
}

// ---------- many posts in one step (bulk-agent) ----------

// Create and move many posts of ONE campaign in ONE plan write, all or nothing: every row is judged
// first, and one bad row leaves the file as it was. The gates are those of createPost and
// reschedulePost. Two differences, both stricter: a new post always waits for a person (the owner's
// auto-approval is for single posts), and a row that needs a platform call (a post a platform
// already holds, an unconfirmed Facebook publish) is refused, because such a call cannot be undone
// when a later row fails.
export const BULK_LIMIT = 100;

export async function bulkWrite({ campaign, create = [], move = [], actor } = {}) {
  const idErr = requireIds(campaign) || requireActor(actor);
  if (idErr) return idErr;
  if (!Array.isArray(create) || !Array.isArray(move)) return errorBody('invalid_input', 'create and move must be lists');
  const total = create.length + move.length;
  if (!total) return errorBody('invalid_input', 'nothing to do: pass create and/or move');
  if (total > BULK_LIMIT) return errorBody('invalid_input', `${total} rows, the limit is ${BULK_LIMIT} per call: split them up. Nothing was written.`);
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const archived = create.length ? archivedCampaign(found.entry) : null;
  if (archived) return archived;

  const bad = [];
  const refuse = (list, index, id, err) => bad.push({ list, index, id: typeof id === 'string' ? id.slice(0, 100) : null, ok: false, code: err.code || 'invalid_input', message: String(err.message).slice(0, 300) });
  const past = (at) => Date.parse(at) <= Date.now();
  const picking = [...create, ...move].some((row) => row?.scheduledAt === NEXT_SLOT);
  const PAST = { message: 'scheduledAt has passed: pick a time in the future' };

  const fresh = [];
  const takeRow = async (row, index) => {
    const pick = row?.scheduledAt === NEXT_SLOT;
    // A row so odd that a check throws is still a bad row, never the end of the call.
    let prepared;
    try { prepared = await takeNewParts(preparePost(pick ? { ...row, scheduledAt: new Date().toISOString() } : row, campaign)); } catch (err) { prepared = { error: { message: err.message } }; }
    if (prepared.error) return refuse('create', index, row?.id, prepared.error);
    const { post, cover, humanized } = prepared;
    if (!pick && past(post.scheduledAt)) return refuse('create', index, post.id, PAST);
    if (fresh.some((f) => f.post.id === post.id)) return refuse('create', index, post.id, { message: `the id ${post.id} is used twice in this call` });
    try {
      fresh.push({ index, pick, post: newPlanPost(post, actor), cover, humanized });
    } catch (err) { refuse('create', index, post.id, err); }
    return undefined;
  };
  for (const [index, row] of Array.from(create).entries()) await takeRow(row, index);

  const newCovers = []; // cover files this call made, taken away again when the plan write fails
  let moved;
  try {
    const write = () => mutatePlan(found.absPlan, (plan) => {
      plan.posts = plan.posts || [];
      // The first one wins on a doubled id, as in reschedulePost.
      const byId = new Map([...plan.posts].reverse().map((p) => [p.id, p]));
      for (const f of fresh) {
        // Again, now that the lock is held: waiting for it may have used up the time.
        if (!f.pick && past(f.post.scheduledAt)) refuse('create', f.index, f.post.id, PAST);
        else if (byId.has(f.post.id)) refuse('create', f.index, f.post.id, { message: `post ${f.post.id} already exists in ${campaign}` });
      }
      const moves = new Map();
      Array.from(move).forEach((row, index) => {
        const id = row?.postId;
        const no = (message, code) => refuse('move', index, id, { message, code });
        if (typeof id !== 'string' || !ID_RE.test(id)) return no('postId must be a [a-zA-Z0-9_-]+ id');
        const pick = row.scheduledAt === NEXT_SLOT;
        if (!pick && !isTermin(row.scheduledAt)) return no('scheduledAt must be an ISO-8601 datetime, or "next" for the next free slot');
        if (!pick && past(row.scheduledAt)) return no(PAST.message);
        if (moves.has(id)) return no(`the post ${id} is moved twice in this call`);
        const p = byId.get(id);
        if (!p) return no(`unknown post ${id} in ${campaign}`, 'unknown_post');
        if (p.status === 'posted') return no('post is already published');
        const flight = inFlightGuard(campaign, id);
        if (flight) return no(flight.message, flight.code);
        if (isUnconfirmedHold(p.publishHold)) return no('nobody confirmed whether this post is out: use reschedule or mark_posted for it alone');
        const native = nativeHandoffs(p);
        if (native.length) return no(`already scheduled on ${native.map((h) => h.lane).join(' + ')}: use reschedule for it alone`);
        if (lostHolds(p).length) return no(`${networkName(lostHolds(p)[0].lane)} has not confirmed this post yet: use reschedule for it alone`);
        moves.set(id, { p, index, pick, from: p.scheduledAt, scheduledAt: row.scheduledAt });
        return undefined;
      });
      if (bad.length) throw Object.assign(new Error('bad rows'), { code: 'bulk_refused' });
      for (const f of fresh) {
        const { dest } = coverDest(campaign, f.post.id);
        if (f.cover && !fs.existsSync(dest)) newCovers.push(dest);
        const cover = f.cover ? copyCover(f.cover, campaign, f.post.id) : null;
        if (cover) f.post.cover = cover;
        if (f.pick) f.post.scheduledAt = null;
        plan.posts.push(f.post);
      }
      // The rows with a time of their own stand first, then the others take what is free, in the
      // order they were given.
      for (const m of moves.values()) if (!m.pick) m.p.scheduledAt = m.scheduledAt;
      if (picking) {
        const book = projectBook({ fresh: { [campaign]: plan } });
        const rows = [...[...moves.values()].filter((m) => m.pick), ...fresh.filter((f) => f.pick)];
        const keyOf = (r) => slotKey(campaign, (r.p || r.post).id);
        for (const r of rows) book.remove(keyOf(r));
        const threads = new Map(); // first part -> the time all its parts take
        for (const r of rows) {
          const post = r.p || r.post;
          const parent = !r.p && post.xReplyTo ? plan.posts.find((x) => x.id === post.xReplyTo) : null;
          const parts = r.p ? waitingParts(book, campaign, plan, post.id) : [post.id];
          const left = r.p ? parts.filter((id) => !moves.get(id)?.pick) : [];
          if (left.length) { refuse('move', r.index, post.id, { message: threadTogether(left) }); continue; }
          const lanes = [...new Set(parts.flatMap((id) => byId.get(id)?.platforms || post.platforms || []))];
          const at = parent && Date.parse(parent.scheduledAt || '') > Date.now() ? parent.scheduledAt
            : (r.p && threads.get(parts[0])) || book.next({ campaign, platforms: lanes, exclude: new Set(book.threadOf(keyOf(r))) })?.at;
          if (at && r.p) threads.set(parts[0], at);
          if (!at) { refuse(r.p ? 'move' : 'create', r.index, post.id, noSlot(book.noTimes(campaign, lanes))); continue; }
          r.scheduledAt = at;
          if (!r.p) post.scheduledAt = at;
          book.put({ campaign, postId: post.id, lanes: post.platforms || [], ms: Date.parse(at), label: postLabel(post) });
        }
        if (bad.length) throw Object.assign(new Error('bad rows'), { code: 'bulk_refused' });
      }
      for (const { p, scheduledAt } of moves.values()) {
        p.scheduledAt = scheduledAt;
        delete p.publishHold;
        delete p.publishRetry;
        stampMove(p);
      }
      return [...moves.values()].map(({ p, from }) => ({ p, from }));
    });
    moved = await (picking ? withSlotLock(write) : write());
  } catch (err) {
    for (const file of newCovers) fs.rmSync(file, { force: true });
    if (err.code !== 'bulk_refused') return errorBody(ERROR_CODES.has(err.code) ? err.code : 'engine_failure', err.message);
    bad.sort((a, b) => a.list.localeCompare(b.list) || a.index - b.index);
    const named = bad.slice(0, 5).map((x) => `${x.list}[${x.index}]${x.id ? ` ${x.id}` : ''}: ${x.message}`).join('; ');
    return errorBody('invalid_input', `${bad.length} of ${total} rows are refused, nothing was written. ${named}${bad.length > 5 ? `; and ${bad.length - 5} more in results` : ''}`, { results: bad, failed: bad.length, changed: 0 });
  }
  const who = actor.trim();
  const log = (postId, action) => appendActivity({ campaign, postId, platform: null, action, ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  // The posts are written. A state file that cannot be saved now must not read as "nothing happened".
  let note = null;
  try {
    for (const { p } of moved) { forgetCloudAttempt(campaign, p.id); log(p.id, 'reschedule'); }
    dropKept(moved.filter(({ p, from }) => Date.parse(p.scheduledAt) !== Date.parse(from || '')).map(({ p }) => slotKey(campaign, p.id)));
    for (const f of fresh) log(f.post.id, 'post-create');
  } catch (err) { note = `all rows are written, but the activity log could not be saved (${err.message}): do not send them again`; }
  const receipts = fresh.filter((f) => f.humanized.fixes.length || f.humanized.findings.length)
    .map((f) => ({ id: f.post.id, fixes: f.humanized.fixes, findings: f.humanized.findings }));
  return {
    ok: true,
    created: fresh.map((f) => ({ id: f.post.id, scheduledAt: f.post.scheduledAt, approval: f.post.approval, rev: postRev(f.post) })),
    moved: moved.map(({ p }) => ({ id: p.id, scheduledAt: p.scheduledAt, approval: p.approval, rev: postRev(p) })),
    ...(note ? { note } : {}),
    ...(receipts.length ? { humanizer: receipts } : {}),
    ...clashReport(campaign, [...fresh.map((f) => f.post), ...moved.map(({ p }) => p)]),
  };
}

// ---------- R6a gate refinements: approval expiry + slot slip (both opt-in, default OFF) ----------
// ux-audit 2026-08-04 dim-1 proposals 3+5 (L5/L3). Two sweeps the publish walk runs
// BEFORE eligibleDuePosts enumerates (lib/scheduler.mjs runDueExclusive), so a
// refused/aged gate takes effect on the SAME run, never one tick late. Both are
// fail-closed by construction: each can only REVOKE eligibility (expiry) or MOVE
// time (slip) - neither can ever publish, approve, or widen anything.

// The slip row's message. ONE builder shared by the row writer (reschedulePost)
// and the sweep's standing de-dupe below, so the two strings can never drift.
export function slotSlipMessage(scheduledAt) {
  return `still awaiting approval - slot moved to ${scheduledAt} (opt-in slot slip; approve earlier to publish earlier)`;
}

// Take an approval back: the post is an undecided draft again. Nothing is deleted or published.
function backToDraft(p) {
  p.approval = 'draft';
  delete p.lateAcceptedAt;
  delete p.approvalBy;
  delete p.approvalAt;
  delete p.approvedContentHash;
  delete p.legacyBaselineHash;
  delete p.editedSinceApproval;
  delete p.stickyEditReason;
}

// posting.approvalExpiryHours (owner-only, null = off): an approved post still
// unpublished after the window drops back to draft - the human gate attests to
// content that is STILL current, and editedSinceApproval only guards content
// drift, not time drift. The revert re-enters the normal review queue and the
// existing re-approve UX; nothing is deleted or published.
export async function sweepApprovalExpiry({ actor = 'pendpost' } = {}) {
  if (isDevReadonly()) return { ok: true, enabled: false, reverted: 0 };
  const hours = getPosting().approvalExpiryHours;
  if (!Number.isInteger(hours) || hours < 1) return { ok: true, enabled: false, reverted: 0 };
  const now = Date.now();
  const windowMs = hours * 3600 * 1000;
  let reverted = 0;
  for (const c of loadPlanStore().campaigns || []) {
    for (const post of c.posts || []) {
      if (post.approval !== 'approved') continue;
      if (post.status === 'posted') continue;
      const at = Date.parse(post.approvalAt || '');
      // No parseable approvalAt = no clock to age against - fail closed on the
      // REVERT (touch nothing), since reverting on a guess would thrash legacy posts.
      if (Number.isNaN(at) || now - at <= windowMs) continue;
      // A natively handed-off post (FB scheduled_publish_time, YouTube publishAt, ...)
      // already spent its approval on the platform; reverting the local flag would
      // not stop the platform and would lie about what is armed. This walks the READ
      // MODEL, whose minted ids live under post.ids, so flatten them the way
      // nativeHandoffs reads a raw plan row (the same idiom as the dry-run preview).
      if (nativeHandoffs({ status: post.status, ...post.ids }).length) continue;
      if (inFlight.has(`${c.id}/${post.id}`)) continue;
      const found = findPlanEntry(c.id);
      if (found.error) continue;
      let didRevert = false;
      try {
        await mutatePlan(found.absPlan, (freshPlan) => {
          const p = (freshPlan.posts || []).find((x) => x.id === post.id);
          if (!p) throw Object.assign(new Error(`post ${post.id} vanished mid-write`), { code: 'unknown_post' });
          // Re-check on the FRESH read (the same in-lock discipline as every other
          // write here): a publish or re-approve that raced this sweep wins.
          if (p.approval !== 'approved' || p.status === 'posted') return p;
          // The raw row too: a handoff that landed between the read and this lock wins.
          if (nativeHandoffs(p).length) return p;
          const freshAt = Date.parse(p.approvalAt || '');
          if (Number.isNaN(freshAt) || now - freshAt <= windowMs) return p;
          backToDraft(p);
          // The note rides the post into the review queue so the detail view says WHY
          // it is back (PostDetail renders approvalNote); re-approving overwrites it.
          p.approvalNote = `approval aged out after ${hours}h - review and approve again to publish`;
          didRevert = true;
          return p;
        });
      } catch { continue; } // a raced/failed revert is retried next run - never fatal to the walk
      // A race the fresh read lost (published, re-approved, handed off) reverted nothing:
      // no activity row and no count for it.
      if (!didRevert) continue;
      appendActivity({
        campaign: c.id, postId: post.id, platform: null, action: 'approval-expired', ok: true,
        errorCode: null, errorMessage: `approval aged out after ${hours}h - the post is back in review`,
        lateMin: null, actor,
      });
      logLine('info', `gate: ${c.id}/${post.id} approval aged out (> ${hours}h) - reverted to draft for re-approval`);
      reverted += 1;
    }
  }
  return { ok: true, enabled: true, reverted };
}

// ---------- an approved post whose slot is long past (lib/late-approval.mjs) ----------

export function lateMovedMessage(lateMin, scheduledAt) {
  return `could not go out at its time (${lateMin} min late) - moved to the next free slot ${scheduledAt}`;
}
// Read back by the Studio (app/src/lib/lateChoice.js) to say the same in the owner's language.
export const LATE_HELD_NOTE = 'could not go out at its time and is now late - approve it again to send it now or move it to the next free slot';

// Does any network have this post already, or may it have? A minted id, a native handoff, a
// lane marked posted by hand, or a Facebook publish still waiting for its Page check.
function alreadyStarted(p) {
  return ALL_PLATFORM_ID_FIELDS.some((f) => p[f]) || Object.keys(p.manualCompletions || {}).length > 0
    || Boolean(pendingLane(p));
}

// The scheduler is about to send an approved post past the grace. Follow posting.lateApproval
// instead: 'next-slot' moves it and keeps the approval, 'ask' puts it back in review, where
// approving it asks the existing question (send now, or the next free slot). An approval
// nobody can be asked about (a client signature, the auto-approve policy) moves too, the rule
// setApproval applies to the same callers. A post that is partly out cannot move or be
// un-approved as a whole, so only the rest is held, for "Try again" or "mark posted".
// Called only from the publish run, under the slot lock. Whatever it answers, the caller does not send. The clock is
// read here, not taken from the run: a run can be minutes old, and an answer the owner gave
// meanwhile must count.
export function holdLateApproved(args) {
  return withSlotLock(() => holdLate(args));
}
async function holdLate({ campaign, postId, lane, graceMs = null, actor = 'pendpost' } = {}) {
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const stillLate = (p) => (p && p.approval === 'approved' && p.status !== 'posted' && !p.publishHold
    ? lateSendBlocked(p, getPosting(), { now: Date.now(), graceMs }) : 0);
  try {
    const plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
    const raw = (plan.posts || []).find((p) => p.id === postId);
    const lateMin = stillLate(raw);
    if (!lateMin) return { ok: true, action: null };
    const interactive = !/^(?:policy|reviewer):/i.test(raw.approvalBy || '');
    const choice = resolveLateChoice({ setting: getPosting().lateApproval, interactive });
    const nextSlot = choice === 'next-slot' && !alreadyStarted(raw) && !raw.radarReplyTo ? pickSlot(campaign, plan, raw, { horizonDays: LATE_HORIZON_DAYS }) : null;
    if (nextSlot) {
      const res = await reschedulePost({ campaign, postId, scheduledAt: nextSlot, actor, slotSlip: true, lateMove: { lateMinutes: lateMin, stillLate } });
      if (res.code === 'late_superseded') return { ok: true, action: null };
      return res.ok ? { ok: true, action: 'moved', scheduledAt: nextSlot, lateMinutes: lateMin } : res;
    }
    let action = null;
    let message = null;
    let heldLane = lane;
    await mutatePlan(found.absPlan, (fresh) => {
      const p = (fresh.posts || []).find((x) => x.id === postId);
      if (!stillLate(p)) return null; // published, re-approved or edited meanwhile: that wins
      if (alreadyStarted(p)) {
        const ts = new Date().toISOString();
        // A publish nobody confirmed may be live: never say it was not sent. The
        // existing "look at the Page first" park says the right thing and guards the retry.
        const unconfirmed = pendingLane(p);
        const code = unconfirmed ? PUBLISH_UNCONFIRMED : 'late_held';
        if (unconfirmed) heldLane = unconfirmed;
        message = unconfirmed
          ? `${networkName(unconfirmed)} did not confirm whether the post went live, and its time passed ${lateMin} min ago. Look ${unconfirmed === 'facebook' ? 'at the Page' : 'there'}: if the post is there, mark it posted; if not, confirm Try again to publish it again.`
          : `its time passed ${lateMin} min ago, so the part that is not out yet was not sent. Try again sends it now, or mark it posted.`;
        recordAttempt(p, { ts, platform: heldLane, action: 'publish', ok: false, errorCode: code, errorMessage: message, lateMin, actor });
        p.publishRetry = null;
        p.publishHold = { at: ts, lane: heldLane, code, message };
        action = 'held';
      } else {
        backToDraft(p);
        p.approvalNote = LATE_HELD_NOTE;
        action = 'review';
      }
      return p;
    });
    if (!action) return { ok: true, action: null };
    appendActivity({
      campaign, postId, platform: action === 'held' ? heldLane : null, action: 'late-held', ok: true, errorCode: null,
      errorMessage: action === 'held' ? message : LATE_HELD_NOTE, lateMin, actor,
    });
    logLine('info', `gate: ${campaign}/${postId} would go out ${lateMin} min late - ${action === 'held' ? 'the open part is held' : 'back in review'}`);
    return { ok: true, action, lateMinutes: lateMin };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// posting.slotSlipMinutes (owner-only, null = off): a post still unapproved N
// minutes before its slot MOVES to the next same-time occurrence (+24h steps
// until it clears the window again) instead of bleeding into the red overdue
// alarm. There is no slot/cadence grid to snap to - scheduledAt is free-form -
// so "next occurrence" = same clock time, next day(s). Reuses reschedulePost
// (slotSlip arm) so the move rides the exact operator reschedule path.
export async function sweepSlotSlip({ actor = 'pendpost' } = {}) {
  if (isDevReadonly()) return { ok: true, enabled: false, moved: 0 };
  const minutes = getPosting().slotSlipMinutes;
  if (!Number.isInteger(minutes) || minutes < 1) return { ok: true, enabled: false, moved: 0 };
  const now = Date.now();
  const windowMs = minutes * 60 * 1000;
  let moved = 0;
  for (const c of loadPlanStore().campaigns || []) {
    for (const post of c.posts || []) {
      // Only a post the approval gate still blocks can slip: an approved, unedited
      // post will fire on time (nothing to move), and a rejected post is a DECIDED
      // no - rolling its slot forward forever would fake an open question.
      const blocked = post.approval !== 'approved' ? post.approval !== 'rejected' : post.editedSinceApproval === true;
      if (!blocked) continue;
      if (post.status === 'posted') continue;
      if (post.executionMode && post.executionMode !== 'fully-scheduled') continue; // parked = no due clock
      // The exported plans.mjs helper: a post that never shows red overdue while
      // unapproved (radar replies, self-post-only lanes) has no alarm to prevent,
      // so it never slips - in particular a Radar reply keeps its approve-then-
      // fire-promptly contract untouched.
      if (awaitingApproval(post)) continue;
      const due = Date.parse(post.scheduledAt || '');
      if (Number.isNaN(due)) continue;
      if (due - now > windowMs) continue; // slot still comfortably ahead
      // A late post waiting for its answer (send now, or the next slot) is asked once: moving
      // it here would answer for the owner.
      if (due <= now && post.approvalNote === LATE_HELD_NOTE) continue;
      if (inFlight.has(`${c.id}/${post.id}`)) continue;
      // Next same-time occurrence that clears the window with slack, so one move is
      // always enough (a window wider than 24h skips whole days in one hop).
      let next = due;
      while (next - now <= windowMs) next += 24 * 3600 * 1000;
      const nextIso = new Date(next).toISOString();
      // Standing de-dupe (the media-missing-defer pattern): the same move (same post,
      // same target time) never writes a second row, even if a raced tick re-enters.
      const latestForPost = (loadState().activity || []).find((e) => e.campaign === c.id && e.postId === post.id);
      if (latestForPost && latestForPost.action === 'slot-slip' && latestForPost.errorMessage === slotSlipMessage(nextIso)) continue;
      const res = await reschedulePost({ campaign: c.id, postId: post.id, scheduledAt: nextIso, actor, slotSlip: true });
      if (res.ok) {
        logLine('info', `gate: ${c.id}/${post.id} still unapproved ${minutes}min before its slot - moved to ${nextIso} (slot slip)`);
        moved += 1;
      }
    }
  }
  return { ok: true, enabled: true, moved };
}

// ---------- mark posted (owner published natively, outside pendpost) ----------

// A controlled terminal transition (like approve/unschedule, NOT a raw field
// edit - status is engine-owned, so it is deliberately absent from
// UPDATABLE_FIELDS). Sets status:'posted' so deriveState excludes it from
// publish-due and the insights sweep skips it (no platform id is ever minted -
// a fake id would later send fetch_insights chasing a post that does not exist).
export async function markPosted({ campaign, postId, actor, externalUrl, platform } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  if (externalUrl !== undefined && externalUrl !== null && (typeof externalUrl !== 'string' || !/^https?:\/\//.test(externalUrl))) {
    return errorBody('invalid_input', 'externalUrl must be an absolute http(s) URL');
  }
  // R5/G4/L4 - lane-scoped mark. A `platform` records manual completion for THAT
  // lane only, so a mixed multi-lane post keeps owing its still-open siblings
  // (the post-scoped path below closes ALL lanes at once, which is wrong when
  // pendpost still owes one). The platform must be a real registered lane; that
  // it is one the POST targets is validated per-post inside mutatePlan.
  const laneScoped = platform !== undefined && platform !== null;
  if (laneScoped && (typeof platform !== 'string' || !PLATFORM_ID_FIELDS[platform])) {
    return errorBody('invalid_input', `platform must be one of ${Object.keys(PLATFORM_ID_FIELDS).join('|')}`);
  }
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  // A network that still holds the post would publish it too, at its time.
  const raw = rawPostOf(campaign, postId);
  if (raw && Date.parse(raw.scheduledAt || '') > Date.now()) {
    const seen = await lookBefore(campaign, raw, actor.trim(), { unsureIsFine: true });
    if (seen.error) return seen.error;
  }
  const waiting = nativeHolds(rawPostOf(campaign, postId)).filter((h) => !h.parked);
  if (waiting.length && !laneScoped && Date.parse(rawPostOf(campaign, postId).scheduledAt || '') > Date.now()) {
    const { lookAfterSlot } = await import('./native-settle.mjs');
    const { live, error } = await lookAfterSlot({ campaign, postId, actor: actor.trim(), force: true });
    if (error) return errorBody('engine_failure', error);
    const still = nativeHolds(rawPostOf(campaign, postId)).filter((h) => !h.parked);
    if (still.length) return errorBody('invalid_input', `${still.map((h) => laneLabel(h.lane)).join(' and ')} still has this post on the schedule and would publish it too. Take it off the schedule first (unschedule), then mark it posted.${live.length ? ` It is live on ${live.join(' and ')}.` : ''}`, { error: 'still_scheduled' });
  }
  try {
    let laneResult = null;
    const updated = await mutatePlan(found.absPlan, (plan) => {
      const post = (plan.posts || []).find((p) => p.id === postId);
      if (!post) throw Object.assign(new Error(`unknown post ${postId} in ${campaign}`), { code: 'unknown_post' });

      if (laneScoped) {
        const platforms = post.platforms || [];
        if (!platforms.includes(platform)) {
          throw Object.assign(new Error(`post ${postId} does not target ${platform}`), { code: 'invalid_input' });
        }
        // A lane that already minted its platform id was engine-published - a manual
        // marker would falsely claim the owner posted it by hand. Refuse it.
        const minted = (PLATFORM_ID_FIELDS[platform] || []).some((f) => post[f]);
        if (minted) {
          throw Object.assign(new Error(`${platform} already carries a published id on ${postId}`), { code: 'invalid_input' });
        }
        post.manualCompletions = (post.manualCompletions && typeof post.manualCompletions === 'object') ? post.manualCompletions : {};
        const existing = post.manualCompletions[platform];
        if (existing) {
          // ONE legal re-entry per lane: attaching or correcting the lane's live
          // URL (the copy-draft flow often marks a lane first, gets the permalink
          // later). A bare re-mark with no new url is a no-op error, not silent.
          if (!externalUrl) {
            throw Object.assign(new Error(`${platform} on ${postId} is already marked posted`), { code: 'invalid_input' });
          }
          existing.externalUrl = String(externalUrl);
        } else {
          post.manualCompletions[platform] = { at: new Date().toISOString(), ...(externalUrl ? { externalUrl: String(externalUrl) } : {}) };
        }
        dropMarks(post, platform);
        // He looked and it is there: that answers the question the post was held for, and the other
        // networks go on.
        if (post.publishHold?.lane === platform && post.publishHold.code === PUBLISH_UNCONFIRMED && platform !== 'facebook') { post.publishHold = null; post.publishRetry = null; }
        // Which lanes still owe publish evidence (a minted id OR a manual marker) -
        // the same predicate plans.platformPending / scheduler.lanesOwed use.
        const pendingPlatforms = platforms.filter((p) => {
          if (post.manualCompletions && post.manualCompletions[p]) return false;
          return !(PLATFORM_ID_FIELDS[p] || []).some((f) => post[f]);
        });
        // Still on a network's schedule: not out yet, and a No has to reach it until then.
        const queued = nativeHolds(post).some((h) => !h.parked) && Date.parse(post.scheduledAt || '') > Date.now();
        if (pendingPlatforms.length === 0 && post.status !== 'posted' && !queued) {
          post.status = 'posted';
          post.postedAt = new Date().toISOString();
          // publishedVia:'manual' ONLY when EVERY lane's evidence is manual. A mix
          // of engine-minted + manual leaves it unset - an honest "not all by hand".
          const anyMinted = platforms.some((p) => (PLATFORM_ID_FIELDS[p] || []).some((f) => post[f]));
          if (!anyMinted) post.publishedVia = 'manual';
        }
        laneResult = { platform, pendingPlatforms };
        return post;
      }

      // Post-scoped path (every lane at once) - unchanged.
      if (post.status === 'posted') {
        // ONE legal re-entry: recording (or correcting) the live URL of a post
        // that was already hand-published. The copy-draft flow often marks the
        // post first and only later has the permalink - without this, the link
        // could never be attached and the post detail stays linkless forever.
        if (post.publishedVia === 'manual' && externalUrl) {
          post.externalUrl = String(externalUrl);
          return post;
        }
        throw Object.assign(new Error(`post ${postId} is already marked posted`), { code: 'invalid_input' });
      }
      post.status = 'posted';
      post.postedAt = new Date().toISOString();
      post.publishedVia = 'manual';
      dropMarks(post);
      if (externalUrl) post.externalUrl = String(externalUrl);
      return post;
    });
    appendActivity({ campaign, postId, platform: laneScoped ? platform : null, action: 'mark-posted', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
    if (laneScoped) {
      return { ok: true, platform: laneResult.platform, pendingPlatforms: laneResult.pendingPlatforms, post: { id: updated.id, status: updated.status, postedAt: updated.postedAt || null, publishedVia: updated.publishedVia || null, externalUrl: updated.externalUrl || null }, rev: postRev(updated) };
    }
    return { ok: true, post: { id: updated.id, status: updated.status, postedAt: updated.postedAt, publishedVia: updated.publishedVia, externalUrl: updated.externalUrl || null }, rev: postRev(updated) };
  } catch (err) {
    return errorBody(err.code || 'engine_failure', err.message);
  }
}

// ---------- campaign CRUD (manifest) ----------

// Manifest writes MUST round-trip the WHOLE manifest object - writing a bare
// { plans } would silently drop sibling keys (the top-level note, anything a
// future phase adds). Caught live on the first write-matrix probe.
function readManifestRaw() {
  try {
    const data = JSON.parse(fs.readFileSync(manifestPath(), 'utf8'));
    if (!Array.isArray(data.plans)) return { error: `manifest has no "plans" array` };
    return { manifest: data };
  } catch (err) {
    return { error: `manifest unreadable: ${err.message}` };
  }
}

// The id behind a name: letters without their marks (German ones spelled out), the rest a hyphen.
// A name of signs or another script only still gets one.
export function campaignIdFor(name) {
  const german = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
  return String(name).normalize('NFC').toLowerCase().replace(/[äöüß]/g, (c) => german[c])
    .normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'campaign';
}
export const CAMPAIGN_NAME_MAX = 80;
const sameName = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

// A new campaign, by `name` (the way a person makes one: pendpost picks the id) or by `id`. A name
// or an id that exists comes back as campaign_exists with that campaign, so the caller can open it
// or bring it back.
export async function createCampaign({ id, name, note, timezone, folder, actor } = {}) {
  let title = null;
  if (name !== undefined && name !== null) {
    title = typeof name === 'string' ? name.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
    if (!title || [...title].length > CAMPAIGN_NAME_MAX) return errorBody('invalid_input', `name must be 1 to ${CAMPAIGN_NAME_MAX} characters`);
  }
  const idErr = (title && !id ? null : requireIds(id)) || requireActor(actor);
  if (idErr) return idErr;
  try {
    const root = activeRoot();
    return await withPlanLock(manifestPath(), () => {
      const { manifest, error } = readManifestRaw();
      if (error) return errorBody('manifest_error', error);
      const nameOf = (entry) => {
        try { return JSON.parse(fs.readFileSync(path.resolve(root, entry.path), 'utf8')).name || null; } catch { return null; }
      };
      const exists = (entry) => errorBody('campaign_exists', `campaign ${entry.id} already exists${entry.active === false ? ' in the archive: bring it back (campaign_set_active) or choose another name' : ''}`, { campaign: { id: entry.id, active: entry.active !== false } });
      const dirOf = (x) => path.join(root, 'data', 'plans', x);
      let newId = id;
      if (!newId) {
        const base = campaignIdFor(title);
        // An older campaign has no name of its own: its id is what it is called.
        const twin = manifest.plans.find((p) => { const n = nameOf(p); return n ? sameName(n, title) : p.id.toLowerCase() === base && base !== 'campaign'; });
        if (twin) return exists(twin);
        newId = base;
        for (let i = 2; manifest.plans.some((p) => p.id.toLowerCase() === newId) || fs.existsSync(dirOf(newId)); i += 1) newId = `${base}-${i}`;
      }
      const entry = manifest.plans.find((p) => p.id === newId);
      if (entry) return exists(entry);
      const planPath = path.join(dirOf(newId), 'post-plan.json');
      if (fs.existsSync(planPath)) return errorBody('invalid_input', `${path.relative(root, planPath)} already exists on disk`);
      fs.mkdirSync(path.dirname(planPath), { recursive: true });
      atomicWriteJson(planPath, {
        campaign: newId,
        name: title || undefined,
        note: note || undefined,
        timezone: timezone || 'UTC',
        folder: folder || undefined,
        posts: [],
      });
      manifest.plans.push({ id: newId, path: path.relative(root, planPath), active: true });
      atomicWriteJson(manifestPath(), manifest);
      appendActivity({ campaign: newId, postId: null, platform: null, action: 'campaign-create', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
      return { ok: true, campaign: { id: newId, ...(title ? { name: title } : {}), path: path.relative(root, planPath), active: true } };
    });
  } catch (err) {
    return errorBody('engine_failure', err.message);
  }
}

// Archiving parks a campaign's posts, bringing it back restores them. Parking flips ONLY the
// executionMode field: an object a platform already holds stays there (unlike unschedulePost), which
// is why setCampaignActive names those posts. The parkedByDeactivation marker says which posts this
// mechanism parked, so a post somebody parked by hand stays parked. Idempotent.
const runs = (p) => (p.executionMode || 'fully-scheduled') === 'fully-scheduled';

async function parkCampaign(absPlan) {
  return mutatePlan(absPlan, (plan) => {
    let n = 0;
    for (const p of plan.posts || []) {
      if (!runs(p) || p.status === 'posted') continue;
      p.executionMode = 'parked';
      p.parkedByDeactivation = true;
      n += 1;
    }
    return n;
  });
}

// The way back when an archive did not go through.
const unparkCampaign = (absPlan) => mutatePlan(absPlan, (plan) => {
  for (const p of plan.posts || []) if (p.parkedByDeactivation) { p.executionMode = 'fully-scheduled'; delete p.parkedByDeactivation; }
});

// What is still to come on a platform by itself, whatever the plan says: [{ postId, title, lanes,
// scheduledAt }].
function heldOnPlatforms(plan, now = Date.now()) {
  return (plan.posts || []).filter((p) => p.status !== 'posted' && Date.parse(p.scheduledAt || '') > now && heldOn(p).length)
    .map((p) => ({ postId: p.id, title: postLabel(p), lanes: heldOn(p), scheduledAt: p.scheduledAt }));
}

// Take those objects off the platforms, before the campaign is archived. Each post is parked in the
// write that forgets its object, so no tick can hand it off again in between. A platform that says
// no ends it: the ones already taken off go back on the schedule and the campaign stays as it was.
async function stopHeld(campaign, absPlan, actor) {
  let plan = JSON.parse(fs.readFileSync(absPlan, 'utf8'));
  for (const { postId } of heldOnPlatforms(plan)) {
    const { error } = await lookBefore(campaign, plan.posts.find((p) => p.id === postId), actor);
    if (error) return { ...error, postId, message: `${error.message} The campaign was not archived.` };
  }
  plan = JSON.parse(fs.readFileSync(absPlan, 'utf8'));
  const held = heldOnPlatforms(plan);
  for (const { postId, lanes } of held) {
    const flight = inFlightGuard(campaign, postId);
    if (flight) return flight;
    const post = plan.posts.find((p) => p.id === postId);
    // The cleanup may have removed the local file: then the platform has the only copy.
    if (lanes.some((l) => NATIVE_UPLOAD_LANES[l]) && postNeedsMedia(post) && !resolveMediaPath(plan, post)) {
      return errorBody('media_missing', `"${postLabel(post)}" is only on ${lanes.join(' + ')}: its local file is gone, so stopping it there would lose it. Nothing was changed.`, { error: 'only_copy_on_platform', postId, lanes });
    }
  }
  const stopped = [];
  const write = (ids, change) => mutatePlan(absPlan, (fresh) => { for (const p of fresh.posts || []) if (ids.includes(p.id)) change(p); });
  for (const { postId } of held) {
    const handoffs = armedHandoffs(plan.posts.find((p) => p.id === postId));
    const failed = await cancelAllNative(handoffs, absPlan, postId, actor);
    if (failed) {
      await unparkCampaign(absPlan);
      const title = postLabel(plan.posts.find((p) => p.id === postId));
      // Off one platform, still on another: only a new time puts both back, so the owner has to know.
      const half = failed.off.length ? ` "${title}" is off ${failed.off.join(' + ')} but still on ${failed.platform}: reschedule it to put it back on both.` : '';
      return { ...failed, postId, title, message: `${failed.message}. The campaign was not archived.${half}${stopped.length ? ` ${stopped.length} post(s) were already taken off and go up again at their time.` : ''}` };
    }
    await write([postId], (p) => {
      for (const h of handoffs) { delete p[h.field]; forgetNativeHeld(p, h.lane); }
      if (!nativeHolds(p).length) p.status = 'planned';
      if (runs(p)) { p.executionMode = 'parked'; p.parkedByDeactivation = true; }
    });
    stopped.push(postId);
    appendActivity({ campaign, postId, platform: handoffs.map((h) => h.lane).join('+'), action: 'unschedule', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor });
  }
  return { ok: true, stopped: held };
}

// Restore what archiving parked. A post whose time passed meanwhile never goes out late: it gets
// the next free slot, and its thread moves with it. What cannot move (partly out already) is held
// for "Try again", an approved reply or a post without any slot left waits for approval again.
async function restoreCampaign(campaign, absPlan) {
  return mutatePlan(absPlan, (plan) => {
    const now = Date.now();
    const posts = plan.posts || [];
    const back = posts.filter((p) => p.parkedByDeactivation === true);
    const out = { restored: back.length, moved: [], review: [], held: [] };
    const lane = (p) => openPlatforms(p)[0];
    // On the schedule first, so the ones still to come hold their time while the late ones look for one.
    for (const p of back) {
      p.executionMode = 'fully-scheduled';
      delete p.parkedByDeactivation;
    }
    const late = back.filter((p) => p.approval !== 'rejected' && p.status !== 'posted' && !p.publishHold && !(Date.parse(p.scheduledAt || '') > now) && lane(p));
    const movable = (p) => p.status !== 'posted' && !alreadyStarted(p);
    const wanted = late.filter((p) => movable(p) && !p.radarReplyTo);
    const targets = new Map(wanted.length ? planMoves(slotCampaigns({ [campaign]: plan }), wanted.map((p) => ({ campaign, postId: p.id })), { mode: 'next', now, stays: (p) => !movable(p), ...slotSettings(), horizonDays: LATE_HORIZON_DAYS })
      .moves.map((m) => [m.postId, m.scheduledAt]) : []);
    for (const p of posts) {
      const at = targets.get(p.id);
      if (!at || !movable(p)) continue;
      out.moved.push({ postId: p.id, title: postLabel(p), from: p.scheduledAt || null, scheduledAt: at });
      p.scheduledAt = at;
      delete p.publishRetry;
      delete p.lateAcceptedAt;
    }
    for (const p of late) {
      if (targets.has(p.id) && movable(p)) continue;
      if (movable(p)) {
        if (p.approval !== 'approved') continue;
        backToDraft(p);
        p.approvalNote = LATE_HELD_NOTE;
        out.review.push(p.id);
      } else {
        const ts = new Date(now).toISOString();
        const message = 'its time passed while the campaign was in the archive, so the part that is not out yet was not sent. Try again sends it now, or mark it posted.';
        const unconfirmed = pendingLane(p);
        p.publishRetry = null;
        p.publishHold = { at: ts, lane: unconfirmed || lane(p), code: unconfirmed ? PUBLISH_UNCONFIRMED : 'late_held', message: unconfirmed ? unconfirmedMessage({ lane: unconfirmed }) : message };
        out.held.push(p.id);
      }
    }
    return out;
  });
}

// Archive a campaign (active: false) or bring it back (active: true).
//   check: true        says what archiving would do and changes nothing
//   stopScheduled: true also takes the posts off the platforms that already hold them
export async function setCampaignActive({ id, active, check = false, stopScheduled = false, actor } = {}) {
  const idErr = requireIds(id) || requireActor(actor);
  if (idErr) return idErr;
  if (typeof active !== 'boolean') return errorBody('invalid_input', 'active must be a boolean');
  // Strict: a check that is not understood must never turn into the real thing.
  if (typeof check !== 'boolean' || typeof stopScheduled !== 'boolean') return errorBody('invalid_input', 'check and stopScheduled must be booleans');
  if (active && (check || stopScheduled)) return errorBody('invalid_input', 'check and stopScheduled only go with active: false');
  const who = actor.trim();
  const flip = () => withPlanLock(manifestPath(), () => {
    const { manifest, error } = readManifestRaw();
    if (error) return errorBody('manifest_error', error);
    const entry = manifest.plans.find((p) => p.id === id);
    if (!entry) return errorBody('unknown_campaign', `unknown campaign: ${id}`);
    entry.active = active;
    atomicWriteJson(manifestPath(), manifest);
    appendActivity({ campaign: id, postId: null, platform: null, action: active ? 'campaign-activate' : 'campaign-deactivate', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
    return { ok: true };
  });
  try {
    const found = findPlanEntry(id);
    if (found.error) return found.error;
    const readPlan = () => JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));

    if (!active) {
      if (check === true) {
        const plan = readPlan();
        const held = heldOnPlatforms(plan);
        const names = new Set(held.map((h) => h.postId));
        const pausing = (plan.posts || []).filter((p) => runs(p) && p.status !== 'posted' && p.approval !== 'rejected' && !names.has(p.id) && Date.parse(p.scheduledAt || '') > Date.now()).length;
        return { ok: true, check: true, campaign: { id, active: found.entry.active !== false }, pausing, stillScheduled: held };
      }
      let stopped = [];
      if (stopScheduled === true) {
        const res = await stopHeld(id, found.absPlan, who);
        if (!res.ok) return res;
        ({ stopped } = res);
      }
      // Park BEFORE flipping the manifest: the scheduler ignores the active flag (approval is the
      // sole gate), so executionMode 'parked' is the only thing that stops a publish.
      const parked = await parkCampaign(found.absPlan) + stopped.length;
      let flipped = null;
      try {
        flipped = await flip();
      } finally {
        if (!flipped?.ok) await unparkCampaign(found.absPlan); // also when it threw: not archived, so nothing pauses
      }
      if (!flipped.ok) return flipped;
      if (parked) appendActivity({ campaign: id, postId: null, platform: null, action: 'auto-park', ok: true, errorCode: null, errorMessage: `${parked} scheduled post(s) parked by deactivation`, lateMin: null, actor: who });
      return { ok: true, campaign: { id, active }, autoParked: parked, stopped, stillScheduled: heldOnPlatforms(readPlan()) };
    }

    return await withSlotLock(async () => {
      const flipped = await flip();
      if (!flipped.ok) return flipped;
      const { restored, moved, review, held } = await restoreCampaign(id, found.absPlan);
      for (const m of moved) {
        forgetCloudAttempt(id, m.postId);
        appendActivity({ campaign: id, postId: m.postId, platform: null, action: 'late-moved', ok: true, errorCode: null, errorMessage: `its time passed while the campaign was in the archive - moved to the next free slot ${m.scheduledAt}`, lateMin: null, actor: who });
      }
      dropKept(moved.map((m) => slotKey(id, m.postId)));
      if (restored) appendActivity({ campaign: id, postId: null, platform: null, action: 'auto-unpark', ok: true, errorCode: null, errorMessage: `${restored} post(s) restored on reactivation`, lateMin: null, actor: who });
      return { ok: true, campaign: { id, active }, autoUnparked: restored, moved, review, held };
    });
  } catch (err) {
    return errorBody('engine_failure', err.message);
  }
}

// Flag a campaign internal (or not) in the manifest. Purely a display concern:
// internal campaigns (e.g. cloud-lane-validation) drop out of the operator views
// by default while staying fully active/schedulable - so a validation campaign
// can keep running yet not clutter Published/Planner/Approvals. Mirrors the
// setCampaignActive manifest round-trip (whole object, preserving sibling keys);
// no parking, no scheduler impact. No activity log - a config flag, not an event.
export async function setCampaignInternal({ id, internal, actor } = {}) {
  const idErr = requireIds(id) || requireActor(actor);
  if (idErr) return idErr;
  if (typeof internal !== 'boolean') return errorBody('invalid_input', 'internal must be a boolean');
  try {
    const found = findPlanEntry(id);
    if (found.error) return found.error;
    const flip = await withPlanLock(manifestPath(), () => {
      const { manifest, error } = readManifestRaw();
      if (error) return errorBody('manifest_error', error);
      const entry = manifest.plans.find((p) => p.id === id);
      if (!entry) return errorBody('unknown_campaign', `unknown campaign: ${id}`);
      entry.internal = internal;
      atomicWriteJson(manifestPath(), manifest);
      return { ok: true };
    });
    if (!flip.ok) return flip;
    return { ok: true, campaign: { id, internal } };
  } catch (err) {
    return errorBody('engine_failure', err.message);
  }
}

// ---------- Meta publishing lane: cadence + pause/resume (C1) ----------

// data/plans/meta-lane.json carries BOTH the anti-ban cadence cap (read by the
// scheduler's loadMetaCadence) AND the pause/reason kill switch (read by the
// engine's metaLaneState). They share one file, so a write MUST read-merge-write
// the WHOLE object - a naive whole-file overwrite would drop the sibling key
// (cadence when writing paused, or vice-versa). The whole-object round-trip
// mirrors the manifest write rule above. The file lives under the ACTIVE client
// root (activeRoot()), resolved per call; the read-merge-write runs inside
// withPlanLock so a scheduler tick reading cadence never races a half-written
// file. NEVER reads/writes post.approval, and resuming (paused:false) NEVER
// clears a recorded Meta-368 - isMetaBlocked stays independent of this lane flag.
function metaLanePath() {
  return path.join(activeRoot(), 'data', 'plans', 'meta-lane.json');
}

function isCount(n, min) {
  return Number.isInteger(n) && n >= min;
}

export async function setMetaLane({ cadence, paused, reason, actor } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  // Validate every supplied field BEFORE acquiring the lock so a rejected call
  // writes nothing. cadence is an anti-ban FLOOR: maxPer24h>=1 (the cap can never
  // be disabled), minGapMinutes>=0, both integers.
  if (cadence !== undefined) {
    if (!cadence || typeof cadence !== 'object' || Array.isArray(cadence)) {
      return errorBody('invalid_input', 'cadence must be an object { maxPer24h, minGapMinutes }');
    }
    if (!isCount(cadence.maxPer24h, 1)) {
      return errorBody('invalid_input', 'cadence.maxPer24h must be an integer >= 1 (the anti-ban cap can never be disabled)');
    }
    if (!isCount(cadence.minGapMinutes, 0)) {
      return errorBody('invalid_input', 'cadence.minGapMinutes must be an integer >= 0');
    }
  }
  if (paused !== undefined && typeof paused !== 'boolean') {
    return errorBody('invalid_input', 'paused must be a boolean');
  }
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return errorBody('invalid_input', 'reason must be a string or null');
  }
  if (cadence === undefined && paused === undefined && reason === undefined) {
    return errorBody('invalid_input', 'nothing to set: pass cadence and/or paused (with an optional reason)');
  }
  try {
    return await withPlanLock(metaLanePath(), () => {
      // Read-merge-write the WHOLE file so the sibling key survives.
      let lane = {};
      try {
        const parsed = JSON.parse(fs.readFileSync(metaLanePath(), 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) lane = parsed;
      } catch { /* no file yet -> start from {} */ }
      if (cadence !== undefined) {
        lane.cadence = { maxPer24h: cadence.maxPer24h, minGapMinutes: cadence.minGapMinutes };
      }
      if (paused !== undefined) lane.paused = paused;
      if (reason !== undefined) lane.reason = reason;
      fs.mkdirSync(path.dirname(metaLanePath()), { recursive: true });
      atomicWriteJson(metaLanePath(), lane);
      appendActivity({ campaign: null, postId: null, platform: 'meta', action: 'meta-lane-set', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
      return { ok: true, lane: { cadence: lane.cadence || null, paused: Boolean(lane.paused), reason: lane.paused ? (lane.reason ?? null) : null } };
    });
  } catch (err) {
    return errorBody('engine_failure', err.message);
  }
}

// ---------- generic lane block: resume (the X credits breaker etc.) ----------

// Clear a lane-wide publish block (lib/state.mjs recordLaneBlock - e.g. X after
// an HTTP 402 credits refusal) AND release the posts that block's failure
// streak parked, so they re-enter the fire loop on the next tick. The Meta 368
// breaker keeps its own explicit-clear write (pendpost_record_block) - refusing
// 'meta' here keeps the two clear ceremonies from blurring.
export async function resumeLane({ platform, actor } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  const p = String(platform || '').trim().toLowerCase();
  if (!p) return errorBody('invalid_input', 'platform is required (e.g. "x")');
  if (p === 'meta') return errorBody('invalid_input', 'the Meta 368 block is cleared via pendpost_record_block (blockedUntil: null), not the lane resume');
  const block = getLaneBlock(p);
  const cleared = clearLaneBlock(p);
  // Release the publishHolds this block's failure streak stamped: only holds on
  // THIS lane that carry the credits code (or the raw HTTP 402 message from a
  // pre-'credits' engine) - unrelated holds (media faults etc.) stay parked.
  const heldByBlock = (hold) => hold && hold.lane === p
    && (hold.code === 'credits' || (block && block.code && hold.code === block.code) || /HTTP 402/.test(String(hold.message || '')));
  let released = 0;
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns) {
      if (c.error) continue;
      const anyHeld = (c.posts || []).some((post) => heldByBlock(post.publishHold));
      if (!anyHeld) continue;
      await mutatePlan(resolvePlanPath(c.path), (plan) => {
        for (const rawPost of plan.posts || []) {
          if (!heldByBlock(rawPost.publishHold)) continue;
          rawPost.publishHold = null; // null, never delete - the engines' field-merge rule
          released += 1;
        }
      });
    }
  } catch (err) {
    return errorBody('engine_failure', `lane block cleared but releasing held posts failed: ${err.message}`);
  }
  appendActivity({ campaign: null, postId: null, platform: p, action: 'lane-resumed', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  // ---- SPEC 50 P3 BLOCK: end an auto-engage cool-down (§8) ---------------------------------
  // A lane can be halted TWICE over, by two different mechanisms: the publish-side lane block
  // above (an X 402, a Meta 368) and the "Respond for me" circuit breaker, which cools a lane
  // down for 24h after a rate limit or three failed actions. The spec names resume_lane as the
  // one control that ends a cool-down (row 2e3's "Resume now" calls it), so it has to clear
  // both - a resume that only cleared half would leave the operator pressing a button that
  // visibly does nothing. Dynamic import: lib/engage.mjs imports this module.
  let engageCooldownCleared = null;
  try {
    const { clearLaneCooldown } = await import('./engage.mjs');
    const cleared = clearLaneCooldown(p);
    if (cleared) {
      engageCooldownCleared = cleared.wasCoolingFor || true;
      appendActivity({ campaign: null, postId: null, platform: p, action: 'engage-lane-resumed', ok: true, errorCode: null, errorMessage: null, reason: cleared.wasCoolingFor || null, lateMin: null, actor: actor.trim() });
    }
  } catch { /* no engage state for this client - nothing to clear, and never a reason to fail */ }
  // ---- end SPEC 50 P3 BLOCK -----------------------------------------------------------------
  // Credit recheck (owner-chosen): X exposes no credits-balance read, so the only real
  // test that credits are back is attempting the post. Fire the now-unblocked lane's due
  // posts NOW through the one existing fire path instead of waiting up to a tick. Gate on
  // `cleared` (a block existed) OR a released hold: the COMMON case is posts the lane block
  // dropped before dispatch, which never accrue a per-post publishHold - clearing the block
  // is what un-gates them, so releasing 0 holds must NOT skip the recheck. A repeat 402
  // re-arms the lane block (lib/scheduler.mjs) - reported as stillDepleted. `runDueExclusive`
  // is single-flight: an in_flight/dev-readonly return just means the posts fire on the next
  // natural sweep (pending), never a double-post (the publish-claim lease guards that).
  let published = 0;
  let stillDepleted = false;
  let pending = false;
  if (cleared || released > 0) {
    const run = await runDueExclusive(actor.trim(), {});
    if (run && run.ok === false) {
      pending = true; // in_flight or dev_readonly - the posts fire on the next tick
    } else {
      // `ran` is the per-run per-lane truth (lib/scheduler.mjs): ok ONLY when a result
      // row actually succeeded. Count what fired on THIS lane (both released-hold posts
      // and lane-block-dropped due posts); the lane re-blocks (getLaneBlock) iff the
      // re-fire hit the same 402 - the honest recheck signal.
      const ran = Array.isArray(run?.ran) ? run.ran : [];
      published = ran.filter((r) => r.lane === p && r.ok).length;
      stillDepleted = Boolean(getLaneBlock(p));
    }
  }
  return { ok: true, platform: p, cleared, released, published, stillDepleted, pending, ...(engageCooldownCleared ? { engageCooldownCleared } : {}) };
}

// Release the publishHolds a LOCAL credential failure stamped on a lane, once that lane
// proves live again. Reconnect-first (lib/publish-hold.mjs isCredentialFailure): such a
// post parks on its first failure and the Studio's one action is "Neu verbinden". Setup
// runs a forced health recheck after the reconnect ceremony (lib/health.mjs probeAll); a
// PASSING recheck calls this, so the reconnected post re-enters the fire loop on the next
// tick instead of still waiting on a reconnect that already happened (a dead end: its
// "Try again" is hidden while the recovery reads 'reconnect'). Only credential holds on
// this lane are released; a duplicate, a content block or a dead media URL stays parked.
// `platform` is a health lane: 'meta' covers the facebook + instagram holds. Returns the
// number of released posts. Null, never delete - the engines' field-merge rule.
export async function releaseCredentialHolds(platform) {
  const lanes = platform === 'meta' ? new Set(['facebook', 'instagram', 'meta']) : new Set([platform]);
  const heldForCredential = (hold) => Boolean(hold && lanes.has(hold.lane) && isCredentialFailure({ code: hold.code, message: hold.message }));
  let released = 0;
  const { campaigns } = loadPlanStore();
  for (const c of campaigns) {
    if (c.error || !(c.posts || []).some((post) => heldForCredential(post.publishHold))) continue;
    await mutatePlan(resolvePlanPath(c.path), (plan) => {
      for (const rawPost of plan.posts || []) {
        if (!heldForCredential(rawPost.publishHold)) continue;
        rawPost.publishHold = null;
        released += 1;
      }
    });
  }
  if (released) logLine('info', `credential holds released on ${platform} after a passing recheck: ${released} post(s) back in the fire loop`);
  return released;
}

// ---------- token refresh ----------

const REFRESH_ENGINES = { linkedin: 'scripts/linkedin-social.mjs', x: 'scripts/x-social.mjs' };

// Re-seal the freshly refreshed .env tokens into the cloud vault, for an always-on client.
// Dynamic import: cloud-client.mjs reaches back into this module.
async function resealIntoCloud(clientId) {
  const { handLocalTokens } = await import('./cloud-client.mjs');
  return handLocalTokens(clientId);
}

// `deps` is for tests only (the MCP/REST faces pass just the args): cloudEnabled() says
// whether this client is always-on, reseal(clientId) hands the tokens to the cloud vault.
export async function tokenRefresh({ platform } = {}, { cloudEnabled = cloudEnabledForActive, reseal = resealIntoCloud } = {}) {
  const shipped = REFRESH_ENGINES[platform];
  if (!shipped) {
    return errorBody('invalid_input', 'only platform: "linkedin" or "x" has a programmatic refresh (Meta uses a long-lived page token; YouTube refreshes per call)');
  }
  const script = resolveEnginePath(platform, shipped);
  const { err, envelope, stderrTail } = await execScript(script, ['refresh', '--json'], 60_000);
  if (err || envelope?.ok === false) {
    return errorBody('engine_failure', `${platform} refresh failed: ${String(envelope?.error || stderrTail || err?.message).slice(0, 300)}`, {
      hint: `if the refresh token itself expired, re-auth interactively: node ${shipped} auth`,
    });
  }
  appendActivity({ campaign: null, postId: null, platform, action: 'token-refresh', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'pendpost' });
  // An always-on client publishes from the cloud with the token sealed in its vault. A
  // refresh that only lands in the local .env would leave the cloud on the old token until
  // it expires (and X rotates its refresh token), so the fresh one is re-sealed right away.
  // Best effort: a failed re-seal is one row and a warn, never a failed refresh.
  let resealed = false;
  try {
    if (cloudEnabled()) {
      await reseal(alsClientId());
      resealed = true;
    }
  } catch (e) {
    logLine('warn', `token refresh: ${platform} renewed locally but the cloud re-seal failed: ${e.message}`);
    appendActivity({
      campaign: null, postId: null, platform, action: 'token-refresh', ok: false, errorCode: 'cloud_reseal_failed',
      errorMessage: `${platform} token renewed locally, but handing it to the cloud failed (${String(e.message || e).slice(0, 160)}). pendpost tries again on the next renewal.`,
      lateMin: null, actor: 'pendpost',
    });
  }
  return { ok: true, platform, refreshed: true, resealed };
}

// After a successful interactive (re)connect the new token sits only in the brand's local
// .env. A cloud-managed (always-on) brand publishes from the cloud with the token sealed in
// its vault, so without this the cloud kept failing on the old token after a reconnect that
// looked done locally. Same seal as the refresh writer above (handLocalTokens), for the brand
// that was connected. Best effort: a failed reseal is one row and a warn, never a throw.
// Callers: the Studio connect run (lib/api.mjs noteConnectExit) and a passing forced health
// recheck (lib/health.mjs probeAll), the step that follows a CLI `auth` ceremony.
export async function resealAfterReconnect(platform, clientId = alsClientId(), { cloudEnabled = cloudEnabledForClient, reseal = resealIntoCloud } = {}) {
  if (!clientId || !cloudEnabled(clientId)) return { resealed: false, managed: false };
  try {
    await reseal(clientId);
    return { resealed: true, managed: true };
  } catch (e) {
    logLine('warn', `reconnect: ${platform} connected locally but the cloud re-seal for ${clientId} failed: ${e.message}`);
    // Its own code (not the refresh writer's cloud_reseal_failed): no renewal is coming to
    // retry it, so the Studio names the one manual fix, Re-sync now on the cloud page.
    const row = () => appendActivity({
      campaign: null, postId: null, platform, action: 'token-refresh', ok: false, errorCode: 'cloud_reseal_failed_reconnect',
      errorMessage: `${platform} reconnected locally, but handing the new sign-in to the cloud failed (${String(e.message || e).slice(0, 160)}). Choose Re-sync now on the cloud page to retry.`,
      lateMin: null, actor: 'pendpost',
    });
    if (clientId === alsClientId()) row(); else withClient(clientRoot(clientId), row);
    return { resealed: false, managed: true, error: String(e.message || e) };
  }
}

// The daily renew (scheduler tick, once per 24h per client): every lane that CAN renew
// itself (a refresh token is stored) and expires within 14 days is refreshed through the
// same writer as the manual token_refresh, long before the cloud's 7-day warning. A lane
// without a refresh token is left alone: Setup shows its expiry with a Reconnect instead.
// Success is the writer's quiet ok row; a failure is ONE row naming the re-auth command,
// not repeated while the same failure stands (the scheduler's sameStandingSkip idea).
const AUTO_RENEW_LANES = {
  linkedin: { refreshVar: 'LINKEDIN_REFRESH_TOKEN', expiresVar: 'LINKEDIN_TOKEN_EXPIRES_AT' },
  x: { refreshVar: 'X_REFRESH_TOKEN', expiresVar: 'X_TOKEN_EXPIRES_AT' },
};
export const AUTO_RENEW_WINDOW_MS = 14 * 24 * 3600 * 1000;

export async function dailyTokenRefresh({ now = Date.now() } = {}) {
  const state = loadState();
  const last = Date.parse(state.tokenRefresh?.lastRunAt || '') || 0;
  if (now - last < 24 * 3600 * 1000) return null;
  state.tokenRefresh = { ...(state.tokenRefresh || {}), lastRunAt: new Date(now).toISOString() };
  saveState();
  const out = [];
  for (const [platform, { refreshVar, expiresVar }] of Object.entries(AUTO_RENEW_LANES)) {
    if (!readEnv(refreshVar)) continue;
    const expiresAt = Number(readEnv(expiresVar) || 0);
    if (!expiresAt || expiresAt - now > AUTO_RENEW_WINDOW_MS) continue;
    let res;
    try { res = await tokenRefresh({ platform }); } catch (e) { res = errorBody('engine_failure', String(e.message || e)); }
    if (res && res.ok === true) { out.push({ platform, ok: true }); continue; }
    const errorMessage = `${platform} could not renew its sign-in (${String(res?.message || 'refresh failed').slice(0, 200)}). Reconnect: node ${REFRESH_ENGINES[platform]} auth`;
    const latest = (loadState().activity || []).find((a) => a.action === 'token-refresh' && a.platform === platform);
    const sameStanding = latest && latest.ok === false && latest.errorCode === 'token_refresh_failed';
    if (!sameStanding) {
      appendActivity({ campaign: null, postId: null, platform, action: 'token-refresh', ok: false, errorCode: 'token_refresh_failed', errorMessage, lateMin: null, actor: 'scheduler' });
    }
    out.push({ platform, ok: false });
  }
  return out;
}

// ---------- X profile edit (account-level, not a post) ----------

// Edits the connected X profile (name/bio/url/location/image/banner) via the X
// engine's v1.1 account/* path (OAuth 1.0a). Account-level, so no campaign/post:
// it execScripts x-social.mjs `profile`, which is PENDPOST_ROOT-scoped to the active
// (or per-call clientId) client and self-guards the target account
// (screen_name === X_HANDLE) before any mutation. probe:true runs the read-only
// access-tier gate (STEP 0) and mutates nothing. image/banner are LOCAL file paths
// (mirroring set_cover's filePath); the engine reads them under PENDPOST_ROOT.
export async function xUpdateProfile({ name, bio, url, location, image, banner, probe, actor } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  const argv = ['profile', '--json', '--actor', actor.trim()];
  if (probe === true) argv.push('--probe');
  const xLoc = getContentLocale();
  const xProse = new Set(['--name', '--bio']);
  for (const [flag, val] of [['--name', name], ['--bio', bio], ['--url', url], ['--location', location], ['--image', image], ['--banner', banner]]) {
    if (typeof val !== 'string') continue;
    argv.push(flag, xProse.has(flag) ? humanize(val, { locale: xLoc }).text : val);
  }
  if (probe !== true && argv.length === 4) {
    return errorBody('invalid_input', 'nothing to update - pass at least one of name, bio, url, location, image, banner (or probe:true)');
  }
  const { err, envelope, stderrTail } = await execScript('scripts/x-social.mjs', argv, 120_000);
  if (err || envelope?.ok === false) {
    return errorBody('engine_failure', `x profile ${probe === true ? 'probe' : 'update'} failed: ${String(envelope?.error || stderrTail || err?.message).slice(0, 300)}`);
  }
  appendActivity({ campaign: null, postId: null, platform: 'x', action: probe === true ? 'profile-probe' : 'profile-update', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  return { ok: true, ...envelope };
}

// ---------- cross-lane profile edit (spec 28 - the shipped X `profile` pattern,
// generalized to mastodon/nostr/telegram/youtube) ----------
//
// One profileUpdate() helper shared by the four lane-specific exports below (each
// lane's argv/field set differs, so the export stays per-lane per the spec's design
// decision - a sibling of xUpdateProfile, not a fold into it). UNLIKE xUpdateProfile
// (whose confirm gate lives ONLY in the MCP dispatch block + the REST route,
// duplicated on both faces), the confirm check here lives INSIDE this shared fn - so
// BOTH the MCP tool (the generic WRITE_TOOLS dispatch, like send_zap) AND the REST
// route inherit ONE gate. A confirm check on only one face is a hole (the spec-06/
// spec-12 lesson this spec's review corrects for the profile-edit surface).
// probe:true bypasses the gate (a read-only access-tier check, never a confirm gate).
async function profileUpdate({ platform, script, fields, extraFlags = [], probe, confirm, actor } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  if (probe !== true && confirm !== true) {
    return errorBody('needs_confirm', `${platform}_update_profile makes a REAL change to the live ${platform} profile - pass confirm: true (and only on the owner's explicit instruction). Use probe: true for a read-only access-tier check.`);
  }
  const argv = ['profile', '--json', '--actor', actor.trim()];
  if (probe === true) argv.push('--probe');
  const profLoc = getContentLocale();
  const profProse = new Set(['--bio', '--about', '--description', '--title', '--name']);
  for (const [flag, val] of fields) {
    if (typeof val !== 'string') continue;
    argv.push(flag, profProse.has(flag) ? humanize(val, { locale: profLoc }).text : val);
  }
  argv.push(...extraFlags);
  const baseLen = 4 + (probe === true ? 1 : 0);
  if (probe !== true && argv.length === baseLen) {
    return errorBody('invalid_input', `nothing to update - pass at least one editable ${platform} profile field (or probe:true)`);
  }
  const { err, envelope, stderrTail } = await execScript(resolveEnginePath(platform, script), argv, 120_000);
  const label = probe === true ? 'probe' : 'update';
  if (err || !envelope) {
    return errorBody('engine_failure', `${platform} profile ${label} failed: ${String(stderrTail || err?.message || 'no envelope').slice(0, 300)}`);
  }
  const rows = (envelope.results || []).filter((r) => r && typeof r.action === 'string' && r.action.startsWith('profile-'));

  // A PROBE row IS the tier report, never a failure of the probe CALL itself - a row
  // reading tier:'blocked'/'auth_error' (ok:false) is exactly what --probe exists to
  // surface. Ride it back inside an ok:true envelope, matching the X precedent
  // (xUpdateProfile above never inspects an individual row's .ok at all): converting
  // a probe's ok:false row into an error envelope here meant the app's non-2xx throw
  // swallowed it before probeResult ever set, so the "authorize profile edit"
  // (needsScope) badge could never render (spec 28 review, MINOR-5). Error envelopes
  // stay reserved for APPLIES below, where ok:false really is a failure.
  if (probe === true) {
    appendActivity({ campaign: null, postId: null, platform, action: 'profile-probe', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
    return { ok: true, ...envelope };
  }

  const scopeRow = rows.find((r) => r.error === 'needs_scope');
  if (scopeRow) {
    return errorBody('not_configured', `authorize a write scope on ${platform} to edit the profile (scope: ${scopeRow.scope || 'unknown'})`, { scope: scopeRow.scope || null, needsScope: true, platform });
  }
  if (envelope.ok === false) {
    return errorBody('engine_failure', `${platform} profile ${label} failed: ${String(envelope.error || stderrTail || 'unknown error').slice(0, 300)}`);
  }
  const failedRow = rows.find((r) => r.ok === false);
  if (failedRow) {
    // NIT (spec 28 review, NIT-7): a multi-call lane (telegram: title -> description
    // -> photo, independent Bot API calls) may have ALREADY mutated the live profile
    // on an earlier field before a later one failed - discarding the envelope here
    // would hide that real mutation from the Activity trail. Record the attempt (so
    // the live change is audited) and surface EVERY row (success AND failure) on the
    // error body, rather than silently dropping the evidence of what changed.
    appendActivity({ campaign: null, postId: null, platform, action: 'profile-update', ok: false, errorCode: 'engine_failure', errorMessage: String(failedRow.errorMessage || 'unknown error').slice(0, 300), lateMin: null, actor: actor.trim() });
    return errorBody('engine_failure', `${platform} profile ${label} failed: ${String(failedRow.errorMessage || 'unknown error').slice(0, 300)}`, { results: rows });
  }
  appendActivity({ campaign: null, postId: null, platform, action: 'profile-update', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  return { ok: true, ...envelope };
}

// Edits the connected Mastodon account (display name/bio/website/avatar/header) via
// the mastodon engine's `profile` verb (PATCH accounts/update_credentials, scope
// write:accounts). image/header are LOCAL file paths, mirroring xUpdateProfile.
export async function mastodonUpdateProfile({ name, bio, url, image, banner, probe, confirm, actor } = {}) {
  return profileUpdate({
    platform: 'mastodon', script: 'scripts/mastodon-social.mjs', probe, confirm, actor,
    fields: [['--name', name], ['--bio', bio], ['--url', url], ['--image', image], ['--banner', banner]],
  });
}

// Edits the connected Nostr kind-0 profile metadata event (name/about/picture/
// nip05/website) via the nostr engine's `profile` verb - a GET-merge-PUT over the
// relay-hosted replaceable event, signed with the sealed NOSTR_PRIVATE_KEY (no
// OAuth scope; the key IS the identity, so there is no wrong-account degrade).
export async function nostrUpdateProfile({ name, about, picture, nip05, website, probe, confirm, actor } = {}) {
  return profileUpdate({
    platform: 'nostr', script: 'scripts/nostr-social.mjs', probe, confirm, actor,
    fields: [['--name', name], ['--about', about], ['--picture', picture], ['--nip05', nip05], ['--website', website]],
  });
}

// Edits the MANAGED Telegram channel's title/description/photo (NOT the bot's own
// BotFather profile) via the telegram engine's `profile` verb (setChatTitle /
// setChatDescription / setChatPhoto) - the bot must be a channel admin with
// "Change info" rights. image is a LOCAL file path.
export async function telegramUpdateProfile({ title, description, image, probe, confirm, actor } = {}) {
  return profileUpdate({
    platform: 'telegram', script: 'scripts/telegram-social.mjs', probe, confirm, actor,
    fields: [['--title', title], ['--description', description], ['--image', image]],
  });
}

// Edits the YouTube channel's brandingSettings (description/keywords/country/
// defaultLanguage) + localizations via the yt engine's `profile` verb (a
// GET-merge-PUT over channels?part=brandingSettings,localizations, scope youtube) -
// NOT snippet.title, which channels.update never accepts. localizations is an
// optional JSON object ({"<lang>":{"description":"..."}}) passed through verbatim.
export async function youtubeUpdateProfile({ description, keywords, country, defaultLanguage, localizations, probe, confirm, actor } = {}) {
  return profileUpdate({
    platform: 'youtube', script: 'scripts/yt-social.mjs', probe, confirm, actor,
    fields: [['--description', description], ['--keywords', keywords], ['--country', country], ['--defaultLanguage', defaultLanguage]],
    extraFlags: localizations != null ? ['--localizations', typeof localizations === 'string' ? localizations : JSON.stringify(localizations)] : [],
  });
}

// ---------- edit a published post in place (spec 12) ----------

// The three lanes that expose a first-class edit-in-place API (videos.update /
// editMessageText|Caption / PATCH .../messages/{id}), keyed to the plan field
// carrying the minted id (LANE_OBJECT_FIELD, comments.mjs - the SAME table
// resolveCommentTarget uses, so this can never drift from the comment/react seam).
const EDIT_LANES = ['youtube', 'telegram', 'discord'];

// editPublished({campaign, postId, actor, confirm}) pushes the post's CURRENT
// content fields (already persisted via plan_update_post/updatePost - the
// Composer's normal Save) out to the already-minted object on each edit-capable
// lane the post reached. Modelled on xUpdateProfile (the confirm-gated on-demand
// write) + cancelAllNative (the per-lane execScript loop, writes.mjs:723). This is
// a DISTINCT verb from re-publish, enforced structurally: it is dispatched
// directly here (MCP/API -> execScript), NEVER by the scheduler tick (edit is not
// in ENGINES/CLOUD_LANES); the engine `edit` verb never clears a minted id, resets
// `status`, or touches approval, so `lanesOwed` (scheduler.mjs, gated on
// `!post.ids.<lane>Id`) can never reopen a publish after an edit.
export async function editPublished({ campaign, postId, actor, confirm } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  // Real live mutation - fail closed unless the caller explicitly confirmed. This
  // check lives INSIDE editPublished (not just the MCP dispatch block) so BOTH the
  // MCP tool AND the REST route inherit the gate - a confirm check on only one
  // face is a hole (the spec-06 lesson).
  if (confirm !== true) {
    return errorBody('needs_confirm', 'edit_published pushes a REAL edit to the live post - pass confirm: true (and only on the owner\'s explicit instruction).');
  }
  const who = actor.trim();
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
  } catch (err) {
    return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
  }
  const post = (plan.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);

  // Owed edit lanes = this post's platforms intersected with the edit-capable set,
  // restricted to lanes that actually carry a minted id (nothing to push to on a
  // not-yet-published lane).
  const lanes = EDIT_LANES.filter((lane) => (post.platforms || []).includes(lane) && post[LANE_OBJECT_FIELD[lane]]);
  if (!lanes.length) return errorBody('invalid_input', 'no published, edit-capable lane on this post');

  // Fix #3 (spec 12 review, partial success swallowed): attempt EVERY owed lane -
  // never return on the first failure. A youtube success followed by a telegram
  // failure used to discard the youtube `edited` entry and return a bare
  // {ok:false}, so a retry would re-push the (already-changed) youtube content
  // with no way to know it wasn't needed. Collect a per-lane result instead, write
  // a per-lane activity trace for every lane (success AND failure), and return an
  // honest aggregate: {ok, edited, failed}.
  const edited = [];
  const failed = [];
  for (const lane of lanes) {
    const script = resolveEnginePath(lane, LANE_SCRIPT[lane]);
    const { envelope, err, stderrTail } = await execScript(script, ['edit', '--plan', found.absPlan, '--only', postId, '--json', '--actor', who], 120_000);
    if (!envelope) {
      const message = `${lane} edit produced no envelope: ${stderrTail || (err && err.message) || 'unknown'}`;
      appendActivity({ campaign, postId, platform: lane, action: 'post-edit', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
      failed.push({ platform: lane, errorCode: 'engine_failure', errorMessage: message.slice(0, 300) });
      continue;
    }
    const row = (envelope.results || []).find((r) => r && r.action === 'edit');
    if (!row) {
      appendActivity({ campaign, postId, platform: lane, action: 'post-edit', ok: false, errorCode: 'engine_failure', errorMessage: null, lateMin: null, actor: who });
      failed.push({ platform: lane, errorCode: 'engine_failure', errorMessage: `${lane} edit produced no result row` });
      continue;
    }
    if (row.error === 'needs_scope') {
      appendActivity({ campaign, postId, platform: lane, action: 'post-edit', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
      failed.push({ platform: lane, errorCode: 'needs_scope', errorMessage: `authorize a write scope on ${lane} to edit this post`, scope: row.scope || null });
      continue;
    }
    if (row.ok === false) {
      appendActivity({ campaign, postId, platform: lane, action: 'post-edit', ok: false, errorCode: row.errorCode || 'engine_failure', errorMessage: (row.errorMessage || '').slice(0, 200), lateMin: null, actor: who });
      failed.push({ platform: lane, errorCode: row.errorCode || 'engine_failure', errorMessage: row.errorMessage || 'unknown error' });
      continue;
    }
    appendActivity({ campaign, postId, platform: lane, action: 'post-edit', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
    edited.push({ platform: lane, id: row.id || post[LANE_OBJECT_FIELD[lane]], ...(row.unchanged ? { unchanged: true } : {}), ...(row.skipped ? { skipped: row.skipped } : {}) });
  }
  const ok = failed.length === 0;
  if (ok) {
    appendActivity({ campaign, postId, platform: null, action: 'post-edit', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
    return { ok: true, edited, failed };
  }
  // A SINGLE owed lane's failure still surfaces its OWN top-level code - unchanged
  // behavior for every caller that only ever sends one lane (needs_scope ->
  // not_configured with scope/needsScope/platform, exactly as before; the lane's
  // own invalid_input code also passes through rather than being collapsed to a
  // generic engine_failure). A MULTI-lane call folds the failures into ONE
  // mappable top-level code (still a real HTTP status via ERROR_STATUS) but ALSO
  // carries edited/failed, so a partial youtube-succeeded/telegram-failed outcome
  // is reported truthfully - never swallowed behind a single error code.
  appendActivity({ campaign, postId, platform: null, action: 'post-edit', ok: false, errorCode: 'engine_failure', errorMessage: `${failed.length}/${lanes.length} lane(s) failed (${failed.map((f) => f.platform).join(', ')})`, lateMin: null, actor: who });
  const primary = failed[0];
  if (lanes.length === 1) {
    if (primary.errorCode === 'needs_scope') {
      return { ...errorBody('not_configured', `authorize a write scope on ${primary.platform} to edit this post (scope: ${primary.scope || 'unknown'})`, { scope: primary.scope || null, needsScope: true, platform: primary.platform }), edited, failed };
    }
    const code = primary.errorCode === 'invalid_input' ? 'invalid_input' : 'engine_failure';
    return { ...errorBody(code, `${primary.platform} edit failed: ${primary.errorMessage}`), edited, failed };
  }
  return { ...errorBody('engine_failure', `edit failed on ${failed.map((f) => f.platform).join(', ')} (${edited.length ? `${edited.map((e) => e.platform).join(', ')} still succeeded` : 'no lane succeeded'})`), edited, failed };
}

// ---------- Discord guild scheduled events (spec 26) ----------

// discordScheduleEvent({campaign, postId, actor, confirm}) creates a REAL guild
// scheduled event from the post's dcEvent intent, via the discord-social.mjs
// `schedule-event` verb (a bot-token REST call, distinct from the static-webhook
// publish path - Pattern P3, modelled on xUpdateProfile/editPublished: the
// confirm-gated on-demand write). Dispatched directly here, NEVER by the
// scheduler tick (not in ENGINES/CLOUD_LANES) - a webhook carries no
// MANAGE_EVENTS permission, so events cannot ride publish-due. IDEMPOTENT: a
// post that already carries dcEventId re-runs the verb, which GETs the existing
// event and no-ops rather than minting a second one (mirrors editPublished's
// re-push-is-safe contract).
export async function discordScheduleEvent({ campaign, postId, actor, confirm } = {}) {
  const idErr = requireIds(campaign, postId) || requireActor(actor);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const flightErr = inFlightGuard(campaign, postId);
  if (flightErr) return flightErr;
  // Real live mutation - fail closed unless the caller explicitly confirmed. This
  // check lives INSIDE discordScheduleEvent (not just the MCP dispatch block) so
  // BOTH the MCP tool AND the REST route inherit the gate - a confirm check on
  // only one face is a hole (the spec-06 lesson).
  if (confirm !== true) {
    return errorBody('needs_confirm', 'discord_schedule_event creates a REAL guild scheduled event - pass confirm: true (and only on the owner\'s explicit instruction).');
  }
  const who = actor.trim();
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
  } catch (err) {
    return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
  }
  const post = (plan.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  // NIT-8 (spec 26 review): a dcEvent post that doesn't even target discord
  // would otherwise clear every gate below and only fail at the live API call
  // with an unhelpful engine_failure - catch it here, mirroring the nostr/
  // youtube "is this even a <platform> post" precedent elsewhere in this file.
  if (!(post.platforms || []).includes('discord')) return errorBody('invalid_input', `${postId} is not a discord post`);
  if (!post.dcEvent) return errorBody('invalid_input', `${postId} carries no dcEvent intent - author one first (plan_update_post)`);

  const script = resolveEnginePath('discord', 'scripts/discord-social.mjs');
  const { envelope, err, stderrTail } = await execScript(script, ['schedule-event', '--plan', found.absPlan, '--only', postId, '--json', '--actor', who], 120_000);
  if (!envelope) {
    appendActivity({ campaign, postId, platform: 'discord', action: 'discord-event', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'schedule-event engine produced no envelope');
  }
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'schedule-event') : null;
  if (!row) {
    appendActivity({ campaign, postId, platform: 'discord', action: 'discord-event', ok: false, errorCode: 'engine_failure', errorMessage: null, lateMin: null, actor: who });
    return errorBody('engine_failure', envelope.error || 'schedule-event produced no result row');
  }
  if (row.error === 'needs_scope') {
    appendActivity({ campaign, postId, platform: 'discord', action: 'discord-event', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `add a Discord bot token with MANAGE_EVENTS to create guild events (scope: ${row.scope || 'discord_bot_token+MANAGE_EVENTS'})`, { scope: row.scope || 'discord_bot_token+MANAGE_EVENTS', needsScope: true, platform: 'discord' });
  }
  if (row.ok === false) {
    appendActivity({ campaign, postId, platform: 'discord', action: 'discord-event', ok: false, errorCode: row.errorCode || 'engine_failure', errorMessage: (row.errorMessage || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', row.errorMessage || 'schedule-event failed');
  }
  appendActivity({ campaign, postId, platform: 'discord', action: 'discord-event', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  // MINOR-7 (spec 26 review): a save-failure-after-create row still carries
  // ok:true (see cmdScheduleEvent) plus a `warning` - forward it so the MCP
  // tool / REST caller sees "the event is live, do not retry" instead of the
  // warning being silently dropped here.
  return { ok: true, event: { id: row.id, ...(row.warning ? { warning: row.warning } : {}) } };
}

// ---------- media + platform validation ----------

// H1: fold N per-slide spec checks into ONE aggregate in the EXISTING {resolution,
// codecOk, faststart} shape, so the dashboard's mediaCheckRows renders an album with no
// carousel branch at all. Worst case wins, because the album publishes as a unit: one
// off-spec slide makes the album off-spec.
//
// The two count fields are additive and carousel-only. They exist so the advisory row
// can say "2 of 7 slides" - the single-media copy ("not a standard size") would
// otherwise imply one file and send the owner looking for the wrong thing.
//
// `resolution` deliberately folds to NULL when the slides disagree among standard sizes
// (4:5 next to 1:1). There is no single honest answer, nothing is off-spec, and the
// mixed-ratio fact is already carried by CarouselPreview's meta line - a second amber
// row here would be two answers to one question.
function foldSlideChecks(perSlide) {
  const withChecks = perSlide.filter(Boolean);
  if (!withChecks.length) return null; // nothing probed -> the same honest unknown a single file gives
  const failing = {
    resolution: withChecks.filter((c) => c.resolution === 'other').length,
    codecOk: withChecks.filter((c) => c.codecOk === false).length,
    faststart: withChecks.filter((c) => c.faststart === false).length,
  };
  const distinct = [...new Set(withChecks.map((c) => c.resolution))];
  const resolution = failing.resolution > 0 ? 'other' : distinct.length === 1 ? distinct[0] : null;
  const fold = (key) => {
    if (failing[key] > 0) return false;
    return withChecks.every((c) => c[key] === null) ? null : true;
  };
  return { resolution, codecOk: fold('codecOk'), faststart: fold('faststart'), slides: withChecks.length, failing };
}

// H1: the carousel arm of validateMedia. Per-slide truth (so a caller can name the ONE
// bad slide) plus the folded aggregate. Reuses resolveMediaItems for the resolve rules
// and probedChecks for the cached probe, so there is no second anchoring or probing
// policy here: NO new ffprobe call is made on this read path.
function validateCarouselMedia(plan, post, postId) {
  const resolved = resolveMediaItems(plan, post);
  const items = resolved.map((it, index) => ({
    index,
    file: it.file,
    path: it.path,
    exists: it.exists,
    bytes: it.bytes,
    checks: it.exists ? probedChecks(it.path) : null,
  }));
  const present = items.filter((it) => it.exists);
  // Zero resolvable slides is genuinely "no local media" and keeps the honest 404.
  if (!present.length) {
    return errorBody('media_missing', `no local media for ${postId} (${items.length ? `${items.length} slide(s), none resolve on disk` : 'no slides set'})`);
  }
  return {
    ok: true,
    media: {
      path: null, // an album has no single file; per-slide paths are on items[]
      bytes: present.reduce((sum, it) => sum + (it.bytes || 0), 0),
      slides: items.length,
      resolved: present.length,
    },
    probe: null, // per-slide probes are folded into items[].checks
    checks: foldSlideChecks(items.map((it) => it.checks)),
    items,
  };
}

export async function validateMedia({ campaign, postId } = {}) {
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8'));
  } catch (err) {
    return errorBody('manifest_error', `plan file unreadable: ${err.message}`);
  }
  const post = (plan.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  // H1: a carousel NEVER has a single resolvable path - its slides live on mediaItems[]
  // - so the single-path resolve below would 404 media_missing on a complete album and
  // tell agents over MCP that a healthy 7-slide post had no media. Branch BEFORE the
  // resolve, and keep the probe rather than suppressing it client-side: suppressing
  // would hide the lie from the dashboard while the MCP tool kept telling it.
  if (post.type === 'carousel') return validateCarouselMedia(plan, post, postId);
  const mediaPath = resolveMediaPath(plan, post);
  if (!mediaPath) return errorBody('media_missing', `no local media for ${postId} (${post.path || post.file || 'no file set'})`);
  const probe = await probeMedia(mediaPath);
  return {
    ok: true,
    media: { path: mediaPath, bytes: fs.statSync(mediaPath).size },
    probe,
    checks: specChecks(probe),
  };
}

// Caption/data limits that silently truncate or hard-fail at publish time. The numbers
// live in lib/caption.mjs now (the SAME map the engine fail-closed backstop reads), so
// Pruefen and the engine can never name different caps; this narrow VIEW keeps only the
// four Composer lanes the generic-caption gate owns - x/gbp have their own effective-text
// checks below and are deliberately NOT capped through this generic path.
const CAPTION_LIMITS = {
  instagram: GENERIC_CAPTION_LIMITS.instagram,
  facebook: GENERIC_CAPTION_LIMITS.facebook,
  linkedin: GENERIC_CAPTION_LIMITS.linkedin,
  youtube: GENERIC_CAPTION_LIMITS.youtube,
};
// X caps a tweet at the ACCOUNT's post limit (accounts.x.postLimit: 280, or 25,000 when
// the X subscription includes long posts), but the effective tweet text is the per-platform
// xCaption override when set (else the shared caption) - so X's cap is checked in
// the platform loop against that effective text, not via the generic caption cap.
// US-VAL-10: X counts a URL as a fixed 23 (t.co), an emoji as 2 and CJK as 2. The
// SAME counter gates publish in scripts/x-social.mjs, so a tweet that passes here
// is never refused there (lib/x-text.mjs).
// YouTube snippet limits (scripts/yt-social.mjs buildMeta uploads title, description
// + tags), counted the way the Data API does (developers.google.com/youtube/v3/docs/videos):
// title 100 CHARACTERS, description 5000 BYTES (UTF-8, so umlauts and emoji cost more),
// neither may contain < or >; tags 500 characters for the whole list, where the commas
// between tags count and a tag with a space counts as if wrapped in quotes.
const YT_LIMITS = { title: 100, description: 5000, tags: 500 };
export function ytTagsLength(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  if (!list.length) return 0;
  return list.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + (list.length - 1);
}
// Wave-2 lane caps: Mastodon's default instance note cap (mastodonCaption
// override checked like xCaption), Ghost's custom-excerpt cap (engine
// truncates; advisory here), GBP's local-post summary cap.
const MASTODON_NOTE_LIMIT = 500;
// Can this platform of the post still fire? False once the post is posted, the lane minted
// its platform id, or the owner marked the lane posted by hand: the same evidence the
// scheduler's lanesOwed reads. Takes the raw plan post (ids at top level) or the read
// model (ids under post.ids). The brand-lint gates (setApproval, Check) judge only lanes
// that can still fire, so a lane already published never blocks a re-approval.
function laneCanStillFire(post, platform) {
  if (!post || post.status === 'posted') return false;
  if (post.manualCompletions && post.manualCompletions[platform]) return false;
  return !(PLATFORM_ID_FIELDS[platform] || []).some((f) => post[f] || (post.ids && post.ids[f]));
}

// Where the fix for each pre-flight problem lives (round-2 contract), riding every
// problemCodes entry as `fix`: 'edit' = the post editor (rewrite, re-attach, change the
// format, or remove that platform), 'setup' = the Setup page (connect a lane, pick its
// channel/board/server), 'wait' = nothing to do now (a Meta block lifts on Meta's side;
// a test-run marker is cleared by pendpost when the post comes due, then Try again).
// Explicit for every code, no default: test/preflight-problem-codes.test.mjs fails on a
// code missing here, so a new problem cannot ship without saying where it is fixed.
export const PROBLEM_FIX = Object.freeze({
  'validate.imageTypeLane': 'edit',
  'validate.igImageUrlMissing': 'edit',
  'validate.igNeedsMedia': 'edit',
  'validate.igCarouselSlideUrl': 'edit',
  'validate.carouselLaneUnsupported': 'edit',
  'validate.carouselMinItems': 'edit',
  'validate.carouselMaxItems': 'edit',
  'validate.carouselNoMix': 'edit',
  'validate.carouselMissingSlides': 'edit',
  'validate.carouselPinterestVideo': 'edit',
  'validate.carouselPinterestSlideUrl': 'edit',
  'validate.carouselMastodonVideo': 'edit',
  'validate.carouselFacebookVideo': 'edit',
  'validate.carouselRedditVideo': 'edit',
  'validate.carouselRedditUnwired': 'edit',
  'validate.fbTypeLane': 'edit',
  'validate.fbTextMissing': 'edit',
  'validate.fileFormat': 'edit',
  'validate.gifInAlbum': 'edit',
  'validate.fbLinkInvalid': 'edit',
  'validate.fbPhotoFormat': 'edit',
  'validate.fbPhotoTooLarge': 'edit',
  'validate.pinImageUrlMissing': 'edit',
  'validate.mediaMissing': 'edit',
  'validate.avSync': 'edit',
  'validate.nostrArticleLane': 'edit',
  'validate.draftHandoffLane': 'edit',
  'validate.pollQuestionMissing': 'edit',
  'validate.pollMinOptions': 'edit',
  'validate.pollMaxOptions': 'edit',
  'validate.pollMinDuration': 'edit',
  'validate.pollMaxDuration': 'edit',
  'validate.pollQuestionTooLong': 'edit',
  'validate.captionTooLong': 'edit',
  'validate.fbDisabled': 'edit',
  'validate.youtubeTitleMissing': 'edit',
  'validate.youtubeTitleTooLong': 'edit',
  'validate.youtubeDescriptionMissing': 'edit',
  'validate.youtubeDescriptionTooLong': 'edit',
  'validate.youtubeAngleBrackets': 'edit',
  'validate.youtubeTagsTooLong': 'edit',
  'validate.xTooLong': 'edit',
  'validate.telegramTextMissing': 'edit',
  'validate.telegramMessageTooLong': 'edit',
  'validate.telegramCaptionTooLong': 'edit',
  'validate.discordTextMissing': 'edit',
  'validate.discordTooLong': 'edit',
  'validate.redditTitleMissing': 'edit',
  'validate.pinTitleTooLong': 'edit',
  'validate.pinDescriptionTooLong': 'edit',
  'validate.tiktokTextPost': 'edit',
  'validate.tiktokNotVideo': 'edit',
  'validate.mastodonTooLong': 'edit',
  'validate.mastodonTooLongWithWarning': 'edit',
  'validate.articleTitleMissing': 'edit',
  'validate.articleBodyMissing': 'edit',
  'validate.ghostDraftNewsletter': 'edit',
  'validate.nostrTextMissing': 'edit',
  'validate.gbpEventIncomplete': 'edit',
  'validate.brandLint': 'edit',
  'validate.betaOff': 'edit',
  'validate.liDocMissing': 'edit',
  'validate.liDocChanged': 'edit',
  'validate.liPictureTooLarge': 'edit',
  'validate.bskyTooLong': 'edit',
  'validate.bskyTooManyBytes': 'edit',
  'validate.bskyType': 'edit',
  'validate.bskyTextMissing': 'edit',
  'validate.metaNotConfigured': 'setup',
  'validate.laneNotConnected': 'setup',
  'validate.laneNotSetUp': 'setup',
  'validate.linkedinMemberUrn': 'setup',
  'validate.telegramChannelMissing': 'setup',
  'validate.redditSubredditMissing': 'setup',
  'validate.pinterestBoardMissing': 'setup',
  'validate.mastodonInstanceMissing': 'setup',
  'validate.nostrRelaysMissing': 'setup',
  'validate.gbpLocationMissing': 'setup',
  'validate.metaBlocked': 'wait',
  'validate.mockIdStored': 'wait',
  'validate.storyNotEligible': 'edit',
  'validate.storyNoLane': 'edit',
  'validate.storyNeedsVideo': 'edit',
});

// Display names for the {platform} param of a lanePreflight problem code, so the Studio's
// localized row reads "YouTube", not the lane id.
const PREFLIGHT_LANE_LABEL = {
  instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', x: 'X',
  telegram: 'Telegram', discord: 'Discord', reddit: 'Reddit', pinterest: 'Pinterest', tiktok: 'TikTok',
  mastodon: 'Mastodon', wordpress: 'WordPress', ghost: 'Ghost', nostr: 'Nostr', gbp: 'Google Business Profile', bluesky: 'Bluesky',
};
const laneLabel = (platform) => PREFLIGHT_LANE_LABEL[platform] || platform;
const GHOST_EXCERPT_LIMIT = 300;
const GBP_SUMMARY_LIMIT = 1500;
// Spec 01: Ghost newsletter audience-segment presets the Composer's <select>
// offers ('all'/'free'/'paid'); anything else is an advanced raw NQL filter.
const GHOST_SEGMENT_PRESETS = ['all', 'free', 'paid'];
// Static/beta lane caps - each mirrors what its engine warn-SKIPS on at publish
// time, so an over-cap post would otherwise park forever with ready:true.
// Telegram sends a text post as a message (4096) and a media post's text as the
// upload caption (1024); Discord caps webhook content; Reddit truncates the
// title (advisory, never a skip); Pinterest skips over-cap pins; TikTok skips
// an over-cap video caption.
const TG_TEXT_LIMIT = 4096;
const TG_CAPTION_LIMIT = 1024;
const DISCORD_CONTENT_LIMIT = 2000;
// Spec 26: Discord's forum/media-channel thread-name cap (Execute Webhook's
// thread_name parameter).
const DC_THREAD_NAME_LIMIT = 100;
const REDDIT_TITLE_LIMIT = 300;
const PIN_TITLE_LIMIT = 100;
const PIN_DESC_LIMIT = 800;
const TIKTOK_CAPTION_LIMIT = 2200;
// Spec 10 poll caps: the readiness check platformValidate enforces reads the SAME
// POLL_LANE_LIMITS (lib/poll.mjs) the engines re-check as the fail-closed backstop, so
// the pre-flight and the engine can never drift. Option/duration/question caps per lane
// live there. Telegram has no hard duration ceiling (Bot API 9.6 auto-closes up to
// ~30 days, beyond which the poll is created open-ended) - a WARNING, not a block.
const TG_POLL_AUTOCLOSE_MAX_MIN = 43800; // 2,628,000 s (Bot API 9.6, 2026-04)

export async function platformValidate({ campaign, postId } = {}) {
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) return errorBody('manifest_error', manifestError);
  const c = campaigns.find((x) => x.id === campaign);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);

  const accounts = accountStatus();
  const state = loadState();
  const now = Date.now();
  const metaBlocked = isMetaBlocked(state);
  const result = {};
  const ctx = { accounts, state, now, metaBlocked, captionLen: (post.caption || '').length };

  for (const platform of post.platforms || []) {
    const { problems, problemCodes, warnings, warningCodes, needsSetup } = lanePreflight(post, platform, ctx);
    result[platform] = laneResult(post, problems, problemCodes, warnings, needsSetup, warningCodes);
  }
  // `approval` + `editedSinceApproval` ride at the top level so publishPreview and the
  // dashboard can re-add the dry-run blocker / re-approve badge without re-reading the
  // post (additive; problems[] shape intact).
  return { ok: true, postId, approval: post.approval, editedSinceApproval: post.editedSinceApproval === true, platforms: result };
}

// The per-lane pre-flight check: pure over (post, platform, ctx) so the enforced
// seams (setApproval gate, scheduler publish fence) share the SAME verdict
// platform_validate surfaces - no second checker can drift. ctx carries the
// per-invocation reads (accounts/state/now/metaBlocked/captionLen); everything
// else is a module fn (getPosting, IMAGE_LANES, ...). Returns the raw
// accumulators; laneResult below turns them into the {ready, ...} verdict.
export function lanePreflight(post, platform, ctx) {
  const { accounts, state, now, metaBlocked } = ctx;
  // LinkedIn gets the PDF in place of the shared file, so its checks see a post without one.
  const liDocument = platform === 'linkedin' && post.liDocument ? { ...post.liDocument, replaces: post.type !== 'text' } : null;
  if (liDocument) post = asLinkedInDocument(post);
  // Instagram, Facebook and LinkedIn are measured on the text they send (their own, when set).
  const captionLen = OWN_TEXT_LANES.includes(platform) ? laneCaption(post, platform).length : ctx.captionLen;
  const problems = [];
  // problemCodes: machine codes (+ params) kept 1:1 with problems[] (nulls where
  // a problem has no code yet) so the SPA localizes via t(code) while REST/MCP
  // keep the stable English problems[] - the pendpost_health blockerCodes idiom.
  // Every problem carries a code (2026-10-28; test/preflight-problem-codes.test.mjs fails
  // the build on an uncoded one): push through block(), which keeps the English text and
  // its { code: 'validate.<name>', params } in lockstep. The Studio renders
  // blockers.<code> from app/src/locales/{en,de-CH}.json; REST/MCP keep problems[].
  const problemCodes = [];
  const block = (text, code, params = {}) => { problems.push(text); problemCodes[problems.length - 1] = { code, params, fix: PROBLEM_FIX[code] || null }; };
  const label = laneLabel(platform);
  // Advisory-only: surfaced in pendpost but never affects `ready` (a post may
  // legitimately ship without the optional thing the warning is about).
  const warnings = [];
  // warningCodes: the advisory twin of problemCodes, kept 1:1 with warnings[] through warn()
  // (test/preflight-warning-codes.test.mjs fails the build on an uncoded warning). The Studio
  // renders blockers.<code> (codes 'advise.<name>'); REST/MCP keep the English warnings[].
  const warningCodes = [];
  const warn = (text, code, params = {}) => { warnings.push(text); warningCodes[warnings.length - 1] = { code, params }; };
  // True when the blocking problem is that the lane isn't connected/credentialed,
  // i.e. the fix lives on the Setup page (which holds the per-lane connect action).
  // The GUI turns this into one "Set up <lane>" link instead of raw auth jargon;
  // additive sibling of problems[] so the platform_validate contract is unchanged.
  let needsSetup = false;
    // Mock-id fence (defense in depth beside the scheduler's auto-clear): in LIVE
    // mode an id minted by the mock driver is FAKE publish evidence - block the
    // lane plainly instead of trusting it (lanesOwed would otherwise treat the
    // post as already published on this lane, forever).
    if (resolveMode() !== 'mock') {
      for (const f of PLATFORM_ID_FIELDS[platform] || []) {
        const v = post.ids ? post.ids[f] : post[f];
        if (isMockPlatformId(v)) {
          block(`a mock (test-run) ${platform} id is stored on this post - fake publish evidence, not a real publish; clear it to publish for real`, 'validate.mockIdStored', { platform: label });
          break;
        }
      }
    }
    // Text/article posts (LinkedIn) carry no media; only media-backed types need a file.
    // A carousel is media-backed but multi-file: its readiness (count + per-lane caps +
    // slides-on-disk) is owned by the dedicated carousel block below, so it is excluded
    // here to avoid a confusing singular "local media file is missing" over an album.
    // A video the platform already holds needs no local file any more.
    const handedOffId = NATIVE_UPLOAD_LANES[platform];
    const onPlatform = Boolean(handedOffId && (post.ids?.[handedOffId] || post[handedOffId]));
    if (postNeedsMedia(post) && post.type !== 'carousel' && !post.media.exists && !onPlatform) block('local media file is missing', 'validate.mediaMissing');
    // A present-but-malformed video: its audio and video tracks are different lengths
    // (avSyncOk===false, drift over AV_DRIFT_MAX_SEC). Instagram rejects such a reel at
    // rupload with a non-retriable ProcessingFailedError (found live: a 5s desync -> HTTP
    // 400), so block it at author time rather than letting the cloud fire fail. Gated on a
    // MEASURED false only - null (unprobed/no-audio) never blocks. Media-level, but pushed
    // per-lane like the missing-file line above since every lane shares the one file.
    if (postNeedsMedia(post) && post.type !== 'carousel' && post.media.exists && post.media.avSyncOk === false) {
      block(AV_SYNC_REASON, 'validate.avSync');
    }
    // Specs 16/17/39 (+ X media tweet): the `image` TYPE publishes on the lanes in
    // IMAGE_LANES (capabilities.mjs) - container lanes (reddit local upload,
    // pinterest/instagram public imageUrl) and byte lanes (x/telegram/discord/mastodon,
    // direct kind-driven upload). Block it on every other lane (mirrors the type==='reel'
    // FB gate below) so the Composer's format select can never strand it on a lane whose
    // engine cannot publish it (youtube, nostr). The honest lane list is derived from the
    // allowlist so the message can never drift from the rule.
    if (post.type === 'image' && !IMAGE_LANES.includes(platform) && platform !== 'bluesky' && !(platform === 'linkedin' && betaAllows(post, 'linkedinFiles'))) {
      const lanes = `${IMAGE_LANES.slice(0, -1).join(', ')} and ${IMAGE_LANES[IMAGE_LANES.length - 1]}`;
      block(`${platform} does not publish an image post (the image TYPE is for ${lanes})`, 'validate.imageTypeLane', { platform });
    }
    // Spec 39: the instagram readiness rule - a feed image without an effective
    // public URL can never build its IMAGE container (Graph has no local-image
    // upload). Blocking at author time; the engine's structured ok:false row is
    // the fail-closed backstop for approved posts that never saw Pruefen.
    if (post.type === 'image' && platform === 'instagram' && !effectivePublicUrl(post, getPosting())) {
      block('Instagram needs a public image URL (set imageUrl, or set a public media host in Settings)', 'validate.igImageUrlMissing', {});
    }
    // Instagram has no text post and no poll. The engine publishes the Facebook half and never says
    // that nothing went to Instagram, so the check has to, before the approval.
    if (platform === 'instagram' && (post.type === 'text' || post.type === 'poll') && laneCanStillFire(post, platform)) {
      block(`Instagram publishes pictures and videos only - a type:${post.type} post has neither`, 'validate.igNeedsMedia');
    }
    // "Also as story" (the write path refuses these up front; this is the checker for a
    // hand-edited plan): alsoStory on a post that cannot carry it blocks the story lanes,
    // or every lane when the post has no story lane at all. An image file on an Instagram
    // story-type post never publishes (the engine needs a video there), so it blocks.
    const storyProblem = alsoStoryProblem(post);
    if (storyProblem && (STORY_LANES.includes(platform) || !(post.platforms || []).some((p) => STORY_LANES.includes(p)))) {
      if (storyProblem.code === 'storyNoLane') block(storyProblem.reason, 'validate.storyNoLane');
      else block(storyProblem.reason, 'validate.storyNotEligible');
    }
    if (platform === 'instagram' && storyTypeImageProblem(post)) {
      block(storyTypeImageProblem(post).reason, 'validate.storyNeedsVideo');
    }
    // Spec 18: the `nostr-longform` TYPE is a Nostr-only NIP-23 article - block it on
    // every other lane (mirrors the image/reddit + type==='reel' FB gates), so the
    // Composer's format select (which only offers it on nostr) can never strand it.
    if (post.type === 'nostr-longform' && platform !== 'nostr') {
      block(`${platform} does not publish a Nostr article (the nostr-longform TYPE is Nostr-only)`, 'validate.nostrArticleLane', { platform: label });
    }
    // Spec 43 §4.2: publishAsDraft is honored by wordpress (status=draft), ghost
    // (draft handoff, no publish flip) and tiktok (inbox) - on any other lane the
    // flag would silently publish live while promising a draft, so block it with
    // the lane named. Validation, not silent coercion: the operator asked for a
    // draft, and quietly publishing instead is worse than refusing.
    if (post.publishAsDraft === true && !['wordpress', 'ghost', 'tiktok'].includes(platform)) {
      block(`${platform} cannot hand off a draft (publishAsDraft is honored on wordpress/ghost/tiktok only) - clear the flag or retarget`, 'validate.draftHandoffLane', { platform: label });
    }
    // Carousel readiness (spec 05): a media-backed carousel needs 2..cap resolved slides;
    // the per-lane cap + the X image/video-mix rule surface as blocking Pruefen problems,
    // and a slide missing on disk is a block (never a half-posted album). min-2 lives HERE
    // (not validateFieldValues) so an under-count carousel is SAVEABLE and surfaces its
    // problem via Pruefen (spec §2), mirroring the poll block below. Reads the SAME
    // CAROUSEL_LANE_LIMITS the engine fail-closed backstop + mock driver consult.
    if (post.type === 'carousel') {
      const items = Array.isArray(post.media?.items) ? post.media.items : [];
      const authored = items.length; // one entry per well-formed authored ref
      const missing = items.filter((i) => !i.exists).length;
      const limits = CAROUSEL_LANE_LIMITS[platform];
      // H2: every carousel row below is CODED. The English bytes are the stable
      // REST/MCP + engine face (the mock driver emits the same reasons); the parallel
      // problemCodes[i] entry is what stops a de-CH operator reading raw English in the
      // Pruefen panel. block() keeps the two in lockstep at one call site, so a new
      // carousel blocker cannot ship with a string and no code.
      if (platform === 'bluesky') {
        // It gets the first four pictures: said below, with the rest of what Bluesky takes.
      } else if (!limits) {
        // A lane with NO carousel engine branch (mastodon/nostr/youtube/facebook/tiktok/
        // wordpress/ghost/gbp) would otherwise strand a carousel forever - its publish-due
        // treats a carousel as single-media -> null -> a silent warn-skip every sweep. Block
        // it at Pruefen with an honest reason so the operator retargets or changes the type.
        block(`carousel is not supported on ${platform}`, 'validate.carouselLaneUnsupported', { platform });
      } else {
        if (authored < CAROUSEL_MIN_ITEMS) {
          block(`carousel needs at least ${CAROUSEL_MIN_ITEMS} media items`, 'validate.carouselMinItems', { min: CAROUSEL_MIN_ITEMS });
        }
        if (limits.maxItems && authored > limits.maxItems) {
          block(`${platform} allows at most ${limits.maxItems} carousel items (this carousel has ${authored})`, 'validate.carouselMaxItems', { platform, max: limits.maxItems, count: authored });
        }
        if (limits.noMix && new Set(items.map((i) => carouselItemKind(i))).size > 1) {
          block(`${platform} cannot mix images and video in one carousel`, 'validate.carouselNoMix', { platform });
        }
        // Validator<->engine coherence (spec 05 review): a lane whose live engine can never
        // assemble a carousel from local slides degrades to a structured `unsupported` row at
        // publish - so a GREEN Pruefen here would let the operator approve something the engine
        // silently drops. Block the degradation up front. Instagram has NO feed-IMAGE publish
        // seam (the meta engine builds VIDEO children only), so an IG carousel with any image
        // slide is blocked; an ALL-VIDEO IG carousel is fine. pinterest/reddit degrade wholesale
        // (no local media-upload seam) - the same "post manually" reason the engine emits.
        const unsupported = carouselUnsupported(post, platform, getPosting());
        if (unsupported) {
          // H2: the code comes from carousel.mjs, which owns both halves of the pair, so
          // the instagram-only special case that used to live here is gone: pinterest's
          // two reasons and reddit's now localise too.
          block(unsupported, carouselUnsupportedCode(post, platform, getPosting()));
        }
        if (authored >= CAROUSEL_MIN_ITEMS && missing) {
          block(`${missing} of ${authored} carousel media items are missing on disk`, 'validate.carouselMissingSlides', { missing, count: authored });
        }
      }
    }
    // media-gif: webp and gif can be uploaded, but not every network takes them. Said here, so it
    // is known before the approval. Instagram and Pinterest are judged by the link they fetch.
    {
      const cfg = getPosting();
      const byLink = platform === 'instagram' || platform === 'pinterest';
      const items = post.type === 'carousel' ? (Array.isArray(post.media?.items) ? post.media.items : []) : [];
      const refs = post.type === 'carousel'
        ? items.map((i) => (byLink && effectiveSlideUrl(i, cfg)) || i.path || i.file)
        : postNeedsMedia(post) ? [(byLink && effectivePublicUrl(post, cfg)) || post.media?.path || post.media?.file || ''] : [];
      const bad = formatProblem(platform, refs, { album: post.type === 'carousel' });
      if (bad) block(bad.text, bad.code, bad.params);
    }
    // Poll readiness (spec 10): the media-less poll TYPE needs a non-empty question
    // (the caption) and 2..cap non-empty options within this lane's native limit; the
    // per-lane duration floor/ceiling is checked where the platform imposes one. min-2
    // lives HERE (not validateFieldValues) so an under-options poll is SAVEABLE and
    // surfaces its blocking problem via Prüfen (spec §2), mirroring how gbp's event
    // completeness is checked here rather than at create/update time.
    if (post.type === 'poll') {
      const opts = Array.isArray(post.poll?.options) ? post.poll.options.map((o) => String(o || '').trim()).filter(Boolean) : [];
      const durMin = Number(post.poll?.durationMinutes) || 0;
      // The question is the caption, or the lane's caption override where one exists
      // (tg/dc) - the same effective text the engine sends, so the char-cap never
      // false-flags a short override behind a long shared caption.
      const question = effectiveLaneText(post, platform);
      const limits = POLL_LANE_LIMITS[platform] || {};
      if (!question) block('a poll needs a question (the caption is the question)', 'validate.pollQuestionMissing');
      if (opts.length < 2) block('a poll needs at least 2 options', 'validate.pollMinOptions', { min: 2 });
      if (limits.maxOptions && opts.length > limits.maxOptions) block(`${platform} allows at most ${limits.maxOptions} poll options (this poll has ${opts.length})`, 'validate.pollMaxOptions', { platform: label, max: limits.maxOptions, count: opts.length });
      if (limits.minDurationMin && durMin > 0 && durMin < limits.minDurationMin) block(`${platform} needs a poll duration of at least ${limits.minDurationMin} minutes (this poll has ${durMin})`, 'validate.pollMinDuration', { platform: label, min: limits.minDurationMin, minutes: durMin });
      if (limits.maxDurationMin && durMin > limits.maxDurationMin) block(`${platform} caps a poll at ${limits.maxDurationMin} minutes (this poll has ${durMin})`, 'validate.pollMaxDuration', { platform: label, max: limits.maxDurationMin, minutes: durMin });
      if (limits.maxQuestionLen && question.length > limits.maxQuestionLen) block(`${platform} caps a poll question at ${limits.maxQuestionLen} chars (this question has ${question.length})`, 'validate.pollQuestionTooLong', { platform: label, max: limits.maxQuestionLen, length: question.length });
      // Telegram honors a duration up to the Bot API auto-close max; a longer poll is
      // still created, just open-ended (no auto-close) - warn, never block.
      if (platform === 'telegram' && durMin > TG_POLL_AUTOCLOSE_MAX_MIN) {
        warn(`Telegram auto-closes a poll after at most ${TG_POLL_AUTOCLOSE_MAX_MIN} minutes - this poll (${durMin} min) stays open until closed manually`, 'advise.telegramPollAutoClose', { max: TG_POLL_AUTOCLOSE_MAX_MIN, minutes: durMin });
      }
    }
    if (captionLen > (CAPTION_LIMITS[platform] || Infinity)) {
      block(`caption is ${captionLen} chars - ${platform} caps at ${CAPTION_LIMITS[platform]}`, 'validate.captionTooLong', { platform: label, length: captionLen, max: CAPTION_LIMITS[platform] });
    }
    if (platform === 'facebook' || platform === 'instagram') {
      if (!accounts.meta?.configured) { block('Meta credentials not configured', 'validate.metaNotConfigured'); needsSetup = true; }
      if (metaBlocked) block(`Meta action block active (recorded ${state.meta.blockedUntil}; clear it manually once Meta lifts it)`, 'validate.metaBlocked', { until: String(state.meta.blockedUntil || '') });
      // Issue #7: the FB half publishes reels plus single- and multi-photo Page posts
      // (capabilities.mjs FACEBOOK_TYPES, the engine's own list). Any other type would
      // strand, so it stays a blocking problem.
      if (platform === 'facebook' && !FACEBOOK_TYPES.includes(post.type)) {
        block('the FB lane publishes reels, single photos and multi-photo posts, and text posts (type=reel, image, carousel or text)', 'validate.fbTypeLane', {});
      }
      // A text post: words, a link, or both. Facebook builds the link card from the linked page,
      // so a picture set on the post does not go along: said here, before the approval.
      if (platform === 'facebook' && post.type === 'text') {
        const link = String(post.link || '').trim();
        if (!link && !laneCaption(post, 'facebook').trim()) block('Facebook needs text or a link', 'validate.fbTextMissing');
        if (link && !/^https?:\/\/\S+$/i.test(link)) block('the link must be a full web address (https://...)', 'validate.fbLinkInvalid');
        if (post.path || post.file || post.media?.path || post.media?.file) warn('Facebook publishes this text post without the picture or video - change the format to Image to send it along', 'advise.facebookTextMedia');
      }
      // Issue #7: each Facebook photo must be a format and size /{page-id}/photos accepts
      // (the engine refuses the same files before any Graph call, via the same verdict).
      // A carousel's video slide is the carousel block's own problem (image-only), so only
      // image slides are judged here.
      if (platform === 'facebook' && (post.type === 'image' || post.type === 'carousel')) {
        const files = post.type === 'image'
          ? (post.media?.exists ? [{ name: post.media.path || post.media.file, bytes: post.media.bytes }] : [])
          : (Array.isArray(post.media?.items) ? post.media.items : [])
            .filter((i) => i.exists && carouselItemKind(i) === 'image')
            .map((i) => ({ name: i.path || i.file, bytes: i.bytes }));
        for (const f of files) {
          const bad = fbPhotoFileProblem(f.name, f.bytes);
          if (bad) {
            block(bad.reason, bad.code, bad.params);
            break;
          }
        }
      }
      // A Facebook photo post with no caption publishes, but if Facebook leaves that publish
      // unconfirmed the Page check has nothing to recognise it by (an empty caption never
      // adopts), so the post parks for the owner. Advisory: Facebook accepts it.
      if (platform === 'facebook' && ['image', 'carousel', 'text'].includes(post.type) && !laneCaption(post, 'facebook').trim()) {
        warn('no caption - if Facebook does not confirm the publish, pendpost cannot recognise the post on the Page and parks it until you check the Page yourself', 'advise.facebookNoCaption');
      }
      // Facebook is deny-by-default (per-client platform policy); never ready unless opted in.
      if (platform === 'facebook' && !platformEnabled('facebook', getPosting())) {
        // locked: the ops hard-lock (PENDPOST_DISABLED_PLATFORMS) holds it off, so a config
        // write cannot turn it on and the Studio hides its "turn on" button.
        const locked = String(process.env.PENDPOST_DISABLED_PLATFORMS || '').split(',').map((x) => x.trim().toLowerCase()).includes('facebook');
        // Say where the post still goes: nowhere (Facebook is its only platform, variant
        // 'only'), its other platforms (no Instagram, variant 'others'), or Instagram.
        const plats = (post.platforms || []).map(String);
        const variant = plats.every((x) => x === 'facebook') ? 'only' : plats.includes('instagram') ? null : 'others';
        const reach = variant === 'only' ? 'so this post would publish nowhere'
          : variant === 'others' ? 'so this post would publish only to its other platforms' : '(instagram unaffected)';
        block(`facebook publishing is disabled by platform policy ${reach} - enable via config.platforms.facebook=true on a healthy Page`, 'validate.fbDisabled', { platform: 'facebook', ...(variant ? { variant } : {}), ...(locked ? { locked: true } : {}) });
      }
      // Story-sticker honesty (platform-constraints): the engine sends NO sticker
      // parameters - Meta's API makes every sticker except @mention preview-only,
      // and pendpost does not send the mention parameter either - so authored
      // stickers are stored and previewed but never published. Advisory, never
      // blocking: the story itself publishes fine, and the operator adds the
      // stickers by hand in the Instagram app afterwards (PostDetail shows the
      // add-by-hand checklist once posted).
      if (platform === 'instagram' && hasIgPeople(post)) {
        if (!betaAllows(post, 'instagramPeople')) block(betaOffMessage('instagramPeople'), 'validate.betaOff', { feature: 'instagramPeople' });
        const { left, uninvited } = igPeopleOf(post);
        const at = (l) => l.map((n) => `@${n}`).join(', ');
        if (left.length) warn(`${at(left.map((t) => t.name))}: tagged on a file that Instagram does not get with this post, or on a video in a carousel, so not sent`, 'advise.igTagsLeft', { names: at(left.map((t) => t.name)) });
        if (uninvited.length) warn(`a story has no co-authors: ${at(uninvited)} will not be invited`, 'advise.igStoryCoauthors', { names: at(uninvited) });
      }
      if (platform === 'instagram' && post.type === 'story') {
        const stickerCount = Array.isArray(post.interactiveStory?.stickers) ? post.interactiveStory.stickers.filter(Boolean).length : 0;
        if (stickerCount) {
          warn(`${stickerCount} story sticker(s) are stored for preview only - the engine publishes no sticker parameters (Meta's API keeps stickers manual) - add them by hand in the Instagram app once the story is live`, 'advise.instagramStickersManual', { count: stickerCount });
        }
      }
    }
    if (platform === 'linkedin') {
      // The publish gate is the usable token (authenticated); the app credentials
      // only decide the WORDING - no credentials at all reads "nicht eingerichtet",
      // credentials present but no token yet reads "nicht verbunden" (no jargon).
      if (!accounts.linkedin?.authenticated) {
        if (accounts.linkedin?.configured) block('LinkedIn ist nicht verbunden', 'validate.laneNotConnected', { platform: label });
        else block('LinkedIn ist nicht eingerichtet', 'validate.laneNotSetUp', { platform: label });
        needsSetup = true;
      }
      // A LinkedIn article share with no image gets the JS-less preview crawl (blank
      // for our SPA /blog/* URLs). Warn, never block - the owner may want a text share.
      // LinkedIn Images API: at most 36,152,320 pixels. Judged only when the size is known.
      if (post.type === 'image' && betaAllows(post, 'linkedinFiles')) {
        const probe = probedProbe(post.media?.path);
        if (probe?.width * probe?.height > MEDIA_LIMITS.linkedin.image.maxPixels) block(`the picture has ${probe.width} x ${probe.height} pixels, more than LinkedIn takes (36 million)`, 'validate.liPictureTooLarge', { width: probe.width, height: probe.height });
      }
      if (liDocument) {
        if (!betaAllows(post, 'linkedinFiles')) block(betaOffMessage('linkedinFiles'), 'validate.betaOff', { feature: 'linkedinFiles' });
        if (!liDocument.exists) block(`the PDF for LinkedIn (${liDocument.file}) is no longer in the library`, 'validate.liDocMissing', { file: liDocument.file });
        else if (liDocument.changed) block(`the PDF for LinkedIn (${liDocument.file}) is another file than the one on this post: choose it again`, 'validate.liDocChanged', { file: liDocument.file });
        if (liDocument.replaces) warn('LinkedIn gets the PDF in place of the picture, video or poll of this post; the other platforms are not affected', 'advise.liDocReplaces');
        if (liDocument.pages === 1) warn('the PDF has one page, so there is nothing to swipe on LinkedIn', 'advise.liDocOnePage');
      } else if (post.type === 'text' && !(post.image || '').trim()) {
        warn('no image set - the LinkedIn article card will have no thumbnail (set post.image to the Cloudinary hero URL)', 'advise.linkedinNoImage');
      }
      // Per-post member (personal-profile) target: fail closed if no person URN has been
      // captured yet. Reconnecting LinkedIn (auth) with the member scope granted writes it.
      // Block, not coerce: silently publishing to the Company Page instead is the wrong
      // destination, exactly what DestinationStrip exists to prevent.
      if (post.liAuthor === 'member' && !accounts.linkedin?.personUrn) {
        block('LinkedIn member posting needs a captured person URN - reconnect LinkedIn (Setup: auth) to grant the member scope, or switch this post back to the Company Page', 'validate.linkedinMemberUrn');
        needsSetup = true;
      }
    }
    if (platform === 'youtube') {
      if (!accounts.youtube?.authenticated) { block('YouTube not authenticated', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      const title = (post.title || '').trim();
      if (!title) block('YouTube needs a title', 'validate.youtubeTitleMissing');
      else if ([...title].length > YT_LIMITS.title) block(`title is ${[...title].length} chars - YouTube caps at ${YT_LIMITS.title}`, 'validate.youtubeTitleTooLong', { length: [...title].length, max: YT_LIMITS.title });
      const desc = post.description || '';
      const descBytes = Buffer.byteLength(desc, 'utf8');
      if (!desc.length) block('YouTube needs a description (yt-social uploads it as the video description)', 'validate.youtubeDescriptionMissing');
      else if (descBytes > YT_LIMITS.description) block(`description is ${descBytes} bytes - YouTube caps at ${YT_LIMITS.description} bytes (umlauts, emoji and other non-ASCII characters take 2 to 4 bytes each)`, 'validate.youtubeDescriptionTooLong', { bytes: descBytes, max: YT_LIMITS.description });
      if (/[<>]/.test(title) || /[<>]/.test(desc)) block('YouTube rejects < and > in the title and description', 'validate.youtubeAngleBrackets');
      const tagsLen = ytTagsLength(post.tags);
      if (tagsLen > YT_LIMITS.tags) block(`tags total ${tagsLen} chars as YouTube counts them (commas count, a tag with a space counts its quotes) - YouTube caps at ${YT_LIMITS.tags}`, 'validate.youtubeTagsTooLong', { length: tagsLen, max: YT_LIMITS.tags });
      const due = Date.parse(post.scheduledAt || '');
      if (post.executionMode === 'fully-scheduled' && !post.ids.ytVideoId && !Number.isNaN(due) && due <= now) {
        // A past scheduledAt is NOT a hard block: the engine clamps an overdue publishAt to
        // ~2 min out and ships the video late (yt-social.mjs cmdSchedule), so an overdue
        // approved Short auto-ships instead of stranding. Refusing here was the LAST gate
        // defeating that auto-ship - it left an overdue post blocked with "reschedule first"
        // even though the engine can ship it. Warn (it publishes a little after its slot),
        // never refuse.
        warn('scheduledAt is in the past - it will publish shortly (YouTube publishAt is clamped to about 2 minutes from now), a little later than its slot', 'advise.youtubePastSlot');
      }
      // Issue #39: show the human, before approving, what THIS post sets on the upload: its
      // own category and the altered/synthetic disclosure. Advisory lines, never a block.
      // The brand default stays silent (a line on every YouTube post would put a warning
      // row on all of them); a post that sets neither gets nothing here.
      if (post.youtubeCategoryId) {
        warn(`YouTube category ${ytCategoryLabel(post.youtubeCategoryId)} will be sent (set on this post)`, 'advise.youtubeCategory', { youtubeCategoryId: String(post.youtubeCategoryId), category: ytCategoryLabel(post.youtubeCategoryId) });
      }
      if (post.containsSyntheticMedia === true) {
        warn('the video will be disclosed to YouTube as altered or synthetic content (containsSyntheticMedia)', 'advise.youtubeSynthetic');
      }
      if (post.madeForKids === true) {
        warn('the video will be declared to YouTube as made for kids (madeForKids)', 'advise.youtubeMadeForKids');
        if (String(post.firstComment || '').trim()) warn('YouTube turns comments off on a video made for kids, so the first comment will not go out', 'advise.youtubeKidsComment');
      }
      // The post's own language: name the tag YouTube will be sent (the primary subtag), so
      // the human sees before approving that this video is not declared in the brand language.
      if (isLanguageTag(post.language)) {
        warn(`YouTube language ${ytLanguageTag(post.language)} will be sent (set on this post)`, 'advise.youtubeLanguage', { language: ytLanguageTag(post.language) });
      }
    }
    if (platform === 'x') {
      if (!accounts.x?.authenticated) { block('X not authenticated (token_refresh or re-auth)', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      // Tweet text is the per-platform xCaption override when set, else the shared
      // caption; cap the EFFECTIVE text so a long shared caption with a short
      // xCaption override is never falsely flagged.
      const xText = effectiveLaneText(post, 'x');
      // US-VAL-10: the WEIGHTED length decides (each URL counts as t.co's 23).
      const xLen = xWeightedLength(xText);
      // Per account (lib/accounts.mjs): the tier the last health probe saw; never probed = 280.
      const xMax = accounts.x?.postLimit ?? X_TWEET_LIMIT;
      if (xLen > xMax) block(`tweet text is ${xLen} chars weighted (URLs count as ${X_TCO_LENGTH}) - X caps at ${xMax} for this account (set a shorter xCaption)`, 'validate.xTooLong', { length: xLen, max: xMax });
    }
    if (platform === 'telegram') {
      if (!accounts.telegram?.authenticated) { block('Telegram not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      else if (!accounts.telegram?.channelId) { block('Telegram channel not set (TELEGRAM_CHANNEL_ID)', 'validate.telegramChannelMissing'); needsSetup = true; }
      // Effective text = the per-platform override when set (the xCaption rule).
      // A text post sends a message (4096); a media post sends the text as the
      // upload caption (1024) - the engine warn-skips both overruns.
      const tgText = effectiveLaneText(post, 'telegram');
      if (post.type === 'text' && !tgText) block('Telegram needs message text (tgCaption or caption)', 'validate.telegramTextMissing');
      const tgLimit = post.type === 'text' ? TG_TEXT_LIMIT : TG_CAPTION_LIMIT;
      if (tgText.length > tgLimit) {
        block(`text is ${tgText.length} chars - Telegram caps a ${post.type === 'text' ? 'message' : 'media caption'} at ${tgLimit}`, post.type === 'text' ? 'validate.telegramMessageTooLong' : 'validate.telegramCaptionTooLong', { length: tgText.length, max: tgLimit });
      }
    }
    if (platform === 'discord') {
      if (!accounts.discord?.authenticated) { block('Discord not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      const dcText = effectiveLaneText(post, 'discord');
      if (post.type === 'text' && !dcText) block('Discord needs message text (dcCaption or caption)', 'validate.discordTextMissing');
      if (dcText.length > DISCORD_CONTENT_LIMIT) block(`text is ${dcText.length} chars - Discord caps webhook content at ${DISCORD_CONTENT_LIMIT}`, 'validate.discordTooLong', { length: dcText.length, max: DISCORD_CONTENT_LIMIT });
      // Spec 26: thread targeting is ADVISORY-only (never blocks publish - the
      // engine prefers thread_id when both are set, matching cmdPublishDue).
      if ((post.dcThreadName || '').trim() && (post.dcThreadId || '').trim()) {
        warn('dcThreadName and dcThreadId are mutually exclusive - publishing will prefer dcThreadId', 'advise.discordThreadBoth');
      }
      if ((post.dcThreadName || '').length > DC_THREAD_NAME_LIMIT) {
        warn(`thread name is ${post.dcThreadName.length} chars - Discord caps a forum thread name at ${DC_THREAD_NAME_LIMIT}`, 'advise.discordThreadNameLong', { count: post.dcThreadName.length, max: DC_THREAD_NAME_LIMIT });
      }
    }
    if (platform === 'reddit') {
      // CONNECTIVITY is never exempted: a Radar reply is a comment, and a comment needs a
      // token exactly like a submission does.
      if (!accounts.reddit?.authenticated) { block('Reddit not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      // Everything below is SUBMIT-PATH shape (cmdPublishDue's submit branch) and does not
      // apply to a Radar reply, which scripts/reddit-social.mjs:596-626 POSTs to
      // /api/comment: the parent fullname in radarReplyTo is the whole address, so there is
      // no destination subreddit, and a comment carries no title (and no 300-char cap - the
      // limit is ~10k). Judging a reply by these rules produced two live falsehoods: "Reddit
      // subreddit not set" against a reply that needs none, and "title is 611 chars" against
      // a reply BODY that is not a title. The radarReplyTo FIELD is the discriminator, the
      // same one app/src/lib/format.js:434 already uses to exempt a reply from the warmth judge.
      else if (!post.radarReplyTo && !accounts.reddit?.subreddit) { block('Reddit subreddit not set (REDDIT_SUBREDDIT)', 'validate.redditSubredditMissing'); needsSetup = true; }
      // Title = post.title, else the first non-empty caption line (the engine's
      // fallback); with neither, publish-due warn-skips forever. An over-cap
      // title is engine-TRUNCATED, so that is an advisory warning, not a block.
      if (!post.radarReplyTo) {
        const redditTitle = (post.title || '').trim() || (post.caption || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
        if (!redditTitle) block('Reddit needs a title (post.title, or a caption whose first line becomes the title)', 'validate.redditTitleMissing');
        else if (redditTitle.length > REDDIT_TITLE_LIMIT) {
          warn(`title is ${redditTitle.length} chars - Reddit caps at ${REDDIT_TITLE_LIMIT} (the engine truncates)`, 'advise.redditTitleLong', { count: redditTitle.length, max: REDDIT_TITLE_LIMIT });
        }
      }
    }
    if (platform === 'pinterest') {
      if (!accounts.pinterest?.authenticated) { block('Pinterest not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      else if (!accounts.pinterest?.boardId) { block('Pinterest board not set (PINTEREST_BOARD_ID)', 'validate.pinterestBoardMissing'); needsSetup = true; }
      // Spec 17: a type=video post takes the native video-pin sub-flow (a local
      // render uploaded to Pinterest) instead of the image-pin path. A missing
      // local render already surfaces via the generic "local media file is
      // missing" check above (postNeedsMedia) - no duplicate message here. It
      // still needs the public imageUrl as its REQUIRED cover_image_url (checked
      // below, same as the image-pin path).
      // Pins take a cover/image by PUBLIC image URL only (v5 create-pin
      // media_source image_url, or cover_image_url on a video pin) - the engine
      // never uploads a local render as the image-pin's own media.
      // Spec 39: resolved through the shared seam - manual imageUrl wins, else the
      // §4.0 mirror derives base + render path (so a mirror-on workspace is green).
      if (!effectivePublicUrl(post, getPosting())) {
        block('Pinterest needs a public image URL (set imageUrl, or set a public media host in Settings)', 'validate.pinImageUrlMissing', {});
      }
      const pinTitle = (post.pinTitle || post.title || '').trim();
      if (pinTitle.length > PIN_TITLE_LIMIT) block(`title is ${pinTitle.length} chars - Pinterest caps at ${PIN_TITLE_LIMIT}`, 'validate.pinTitleTooLong', { length: pinTitle.length, max: PIN_TITLE_LIMIT });
      const pinDesc = effectiveLaneText(post, 'pinterest');
      if (pinDesc.length > PIN_DESC_LIMIT) block(`description is ${pinDesc.length} chars - Pinterest caps at ${PIN_DESC_LIMIT}`, 'validate.pinDescriptionTooLong', { length: pinDesc.length, max: PIN_DESC_LIMIT });
    }
    if (platform === 'tiktok') {
      if (!accounts.tiktok?.authenticated) { block('TikTok not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      // Video-only lane: a text post has nothing to upload, and a non-video
      // render (the engine accepts .mp4/.mov/.m4v) warn-skips forever.
      if (post.type === 'text') block('TikTok publishes video only - a type:text post has no media', 'validate.tiktokTextPost');
      else if (post.media.exists && !/\.(mp4|mov|m4v)$/i.test(post.media.file || '')) {
        block(`media ${post.media.file} is not a video - TikTok publishes video only`, 'validate.tiktokNotVideo', { file: String(post.media.file || '') });
      }
      const ttText = effectiveLaneText(post, 'tiktok');
      if (ttText.length > TIKTOK_CAPTION_LIMIT) block(`caption is ${ttText.length} chars - TikTok caps at ${TIKTOK_CAPTION_LIMIT}`, 'validate.captionTooLong', { platform: label, length: ttText.length, max: TIKTOK_CAPTION_LIMIT });
    }
    if (platform === 'mastodon') {
      if (!accounts.mastodon?.authenticated) { block('Mastodon not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      else if (!accounts.mastodon?.instanceUrl) { block('Mastodon instance not set (MASTODON_INSTANCE_URL)', 'validate.mastodonInstanceMissing'); needsSetup = true; }
      // Effective text = the per-platform override when set (same rule as X).
      // Spec 25: the content warning (spoilerText) counts toward the SAME 500-char
      // cap as the body (Mastodon combines them), so measure them together or the
      // instance 422s on a body that fits alone but overflows once the CW is added.
      const mText = effectiveLaneText(post, 'mastodon');
      // Counted the way Mastodon counts (links 23, remote mentions as @user): mastodonStatusLength.
      const mLen = mastodonStatusLength(mText, post.spoilerText);
      if (mLen > MASTODON_NOTE_LIMIT) block(`note text${post.spoilerText ? ' + content warning' : ''} is ${mLen} chars - Mastodon caps at ${MASTODON_NOTE_LIMIT} (set a shorter mastodonCaption${post.spoilerText ? '/content warning' : ''})`, post.spoilerText ? 'validate.mastodonTooLongWithWarning' : 'validate.mastodonTooLong', { length: mLen, max: MASTODON_NOTE_LIMIT, override: Boolean((post.mastodonCaption || '').trim()) });
    }
    if (platform === 'wordpress' || platform === 'ghost') {
      const acct = accounts[platform];
      if (!acct?.authenticated) { block(`${label} not connected`, 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      // The blog lanes publish an ARTICLE: title is required, and the body
      // markdown (falling back to the caption) is the content.
      if (!(post.title || '').trim()) block(`${label} needs a title`, 'validate.articleTitleMissing', { platform: label });
      if (!(post.body || post.caption || '').trim()) block(`${label} needs a body (markdown; the caption is the fallback)`, 'validate.articleBodyMissing', { platform: label });
      if (platform === 'ghost' && (post.excerpt || '').length > GHOST_EXCERPT_LIMIT) {
        warn(`excerpt is ${post.excerpt.length} chars - Ghost caps custom excerpts at ${GHOST_EXCERPT_LIMIT} (the engine truncates)`, 'advise.ghostExcerptLong', { count: post.excerpt.length, max: GHOST_EXCERPT_LIMIT });
      }
      // Spec 01: emailSegment is either a known preset or an advanced raw NQL
      // filter (label:<slug> / status:<...>) - advisory only, never blocks publish.
      if (platform === 'ghost' && post.emailSegment && !GHOST_SEGMENT_PRESETS.includes(post.emailSegment) && !/^(label|status):/.test(post.emailSegment)) {
        warn(`emailSegment "${post.emailSegment}" is a raw NQL filter - verify it matches Ghost's syntax`, 'advise.ghostSegmentRaw', { segment: post.emailSegment });
      }
      // Spec 01: emailOnly presupposes a newsletter send (ghostEmail). Without it,
      // the engine drops email_only (would else transition to 'sent' with no email
      // AND no web version - content vanishes) - warn so the operator turns on the
      // newsletter opt-in or clears email-only.
      if (platform === 'ghost' && post.emailOnly === true && post.ghostEmail !== true) {
        warn('email-only is set but "also send as newsletter" is off - email-only needs the newsletter send, so it will be ignored', 'advise.ghostEmailOnlyIgnored');
      }
      // Spec 43 §4.2 (S5): Ghost hangs the member email on the draft->published
      // transition, and a draft HANDOFF never makes that transition - so a post
      // asking for both a handoff and a newsletter send promises an email that can
      // never go out. Blocking, not advisory: silently dropping the send would be
      // the same defect class as the emailOnly trap above.
      if (platform === 'ghost' && post.publishAsDraft === true && post.ghostEmail === true) {
        block('publishAsDraft and the newsletter send exclude each other - a handed-off draft never makes the publish transition Ghost emails on (clear one)', 'validate.ghostDraftNewsletter');
      }
    }
    if (platform === 'nostr') {
      if (!accounts.nostr?.authenticated) { block('Nostr not connected (no signing key)', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      else if (!accounts.nostr?.relays) { block('Nostr relays not set (NOSTR_RELAYS)', 'validate.nostrRelaysMissing'); needsSetup = true; }
      if (post.type === 'nostr-longform') {
        // Spec 18: a NIP-23 article (kind 30023). The content is the Markdown body
        // (title/summary/image ride tags), NOT the short-note caption - so require a
        // non-empty body here (the engine [warn]-skips an empty article otherwise).
        if (!(post.body || '').trim()) block('Nostr article needs a body (the NIP-23 kind-30023 content is the Markdown body)', 'validate.articleBodyMissing', { platform: label });
      } else {
        const nText = effectiveLaneText(post, 'nostr');
        if (!nText) block('Nostr needs note text (nostrCaption or caption)', 'validate.nostrTextMissing');
        // Spec 18: a type=text SHORT note now embeds an attached image via a NIP-92 imeta
        // tag when a NIP-96 media server (NOSTR_MEDIA_SERVER) is configured; without one it
        // publishes text only. Other media types (reel/video/image) always publish text only
        // (the imeta embed is a type=text feature) - keep the existing advisory for those.
        const textNoteImage = post.type === 'text' && Boolean(post.path || post.file || (post.image || '').trim());
        if (textNoteImage && accounts.nostr?.mediaServer) {
          warn('nostr embeds this note image via a NIP-92 imeta tag (media server configured)', 'advise.nostrImageEmbedded');
        } else if (textNoteImage) {
          warn('nostr embeds a note image only when NOSTR_MEDIA_SERVER is set - otherwise the note publishes text only', 'advise.nostrImageNeedsServer');
        } else if (postNeedsMedia(post)) {
          warn('nostr carries no media - the note publishes text only', 'advise.nostrNoMedia');
        }
      }
    }
    if (platform === 'gbp') {
      if (!accounts.gbp?.authenticated) { block('Google Business Profile not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      else if (!accounts.gbp?.accountId || !accounts.gbp?.locationId) {
        block('GBP account/location not set (gbpAccountId + gbpLocationId identifiers)', 'validate.gbpLocationMissing'); needsSetup = true;
      }
      if (captionLen > GBP_SUMMARY_LIMIT) block(`caption is ${captionLen} chars - GBP local posts cap at ${GBP_SUMMARY_LIMIT}`, 'validate.captionTooLong', { platform: label, length: captionLen, max: GBP_SUMMARY_LIMIT });
      const g = post.gbp || {};
      if (g.topic === 'event' && !(g.eventTitle && g.eventStart && g.eventEnd)) {
        block('a GBP Event post needs an event title, start and end date', 'validate.gbpEventIncomplete');
      }
      // Media reaches GBP only as a public URL (v4 takes sourceUrl, not uploads).
      if (!(post.image || '').trim() && postNeedsMedia(post)) {
        warn('GBP takes media by public URL only - set post.image (the local file cannot be uploaded)', 'advise.gbpNeedsPublicImage');
      }
    }
    // A post on Bluesky (beta). The answers from Radar have their own checks and stay out of here.
    if (platform === 'bluesky' && isBlueskyPost(post)) {
      if (!betaAllows(post, 'blueskyPosts')) block(betaOffMessage('blueskyPosts'), 'validate.betaOff', { feature: 'blueskyPosts' });
      if (!(accounts.bluesky || replyLaneAccounts().bluesky).authenticated) { block('Bluesky is not connected', 'validate.laneNotConnected', { platform: label }); needsSetup = true; }
      const words = blueskyText(post);
      const long = blueskyLength(words);
      const max = GENERIC_CAPTION_LIMITS.bluesky;
      if (long > max) block(`the text is ${long - max} characters too long for Bluesky (${long} of ${max}): give Bluesky a text of its own (bskyCaption)`, 'validate.bskyTooLong', { over: long - max, length: long, max });
      else if (blueskyBytes(words) > BLUESKY_MAX_BYTES) block('the text has too many emoji for Bluesky (more than 3,000 bytes)', 'validate.bskyTooManyBytes');
      if (!BLUESKY_TYPES.includes(post.type)) block(`Bluesky gets texts and pictures from pendpost, not a type:${post.type} post: leave Bluesky out of this one`, 'validate.bskyType');
      else if (post.type === 'text' && !words) block('Bluesky needs a text', 'validate.bskyTextMissing');
      else if (post.type === 'carousel') {
        const { pictures, more, videos } = blueskyPictures(post);
        const gone = (post.media?.items || []).filter((i) => !i.exists).length;
        if (gone) block(`${gone} of the pictures are missing on disk`, 'validate.carouselMissingSlides', { missing: gone, count: post.media.items.length });
        if (!pictures.length) block('Bluesky gets pictures from pendpost, and this carousel has none: leave Bluesky out of this one', 'validate.bskyType');
        else if (more) warn(`Bluesky takes ${BLUESKY_MAX_PICTURES} pictures: it gets the first ${pictures.length} of ${pictures.length + more}`, 'advise.bskyFirstPictures', { sent: pictures.length, count: pictures.length + more });
        if (pictures.length && videos) warn('Bluesky does not mix pictures and videos: it gets the pictures', 'advise.bskyNoMix', { count: pictures.length });
      }
    }
    // Brand-lint at Check (critic B, issue #40): the errors setApproval refuses on, shown
    // up front so the Studio card can say why Approve will not work instead of failing on
    // the click. One row per broken rule, on the lane's effective text, only while the lane
    // can still fire. setApproval's lint_blocked stays the authority (no force), so
    // laneBlockers leaves these rows to it rather than turning them into a not_ready.
    if (laneCanStillFire(post, platform)) {
      const seenRules = new Set();
      // The X length is already on this lane as validate.xTooLong (same count, same limit):
      // a second caption-hard-cap line would only say it again.
      if (problemCodes.some((c) => c?.code === 'validate.xTooLong' || c?.code === 'validate.bskyTooLong')) seenRules.add('caption-hard-cap');
      for (const e of captionLintFindings(post, [platform]).errors) {
        if (seenRules.has(e.rule)) continue;
        seenRules.add(e.rule);
        block(`brand-lint error (${e.rule}) on the ${platform} text - approval is refused until it is fixed: ${e.hint}`, 'validate.brandLint', { platform: label, rule: e.rule });
      }
    }
  return { problems, problemCodes, warnings, warningCodes, needsSetup };
}

// Assemble the per-lane verdict from lanePreflight's accumulators. Approval is NOT
// a per-platform problem: a draft/pending/rejected post is the normal pre-publish
// state (shown by the post-level Entwurf badge), not a fault to flag on every lane.
// It still gates `ready` here, and publishPreview re-adds the dry-run blocker - but
// it never pollutes problems[] / the GUI panel. An edited-since-approval post reads
// as NOT ready for the same reason: the gate (eligibleDuePosts/buildPublishJob) will
// refuse it until re-approval. problemCodes normalizes to a same-length array (null
// where uncoded) so the SPA can zip problems[i]/problemCodes[i] without a dance.
function laneResult(post, problems, problemCodes, warnings, needsSetup, warningCodes = []) {
  const approved = post.approval === 'approved' && !post.editedSinceApproval;
  return { ready: approved && !problems.length, problems, problemCodes: problems.map((_, i) => problemCodes[i] || null), warnings, warningCodes: warnings.map((_, i) => warningCodes[i] || null), needsSetup };
}

// The enforced blocking set, shared by the approve gate and the publish fence: a
// lane blocks when it has any content-integrity problem. needsSetup lanes are
// EXCLUDED - a not-yet-connected lane is environment state, not a defective post,
// and unauth already fails closed downstream (engine refusal + publishHold). Meta-368
// and the FB policy toggle keep their own fence gates; they may also appear here and
// coarsely block approval, which is harmless (the owner can force). Returns
// [{ platform, problems, problemCodes }] for every blocking lane, or [] when the post is clear.
export function laneBlockers(post, ctx) {
  const blocked = [];
  for (const platform of post.platforms || []) {
    const { problems, problemCodes, needsSetup } = lanePreflight(post, platform, ctx);
    // Brand-lint rows are owned by setApproval's lint_blocked gate (never force-overridable)
    // and by the scheduler's own lint drop, so they never make a lane not_ready here.
    // problemCodes ride along 1:1 (round-2 contract) so the not_ready refusal can be
    // rendered as the localized sentence with its recovery (fix: edit|setup|wait).
    const keep = problems.map((_, i) => problemCodes[i]?.code !== 'validate.brandLint');
    const content = problems.filter((_, i) => keep[i]);
    if (content.length && needsSetup !== true) {
      blocked.push({ platform, problems: content, problemCodes: problems.map((_, i) => problemCodes[i] || null).filter((_, i) => keep[i]) });
    }
  }
  return blocked;
}

// Build the lanePreflight ctx from module state - the same five reads
// platformValidate computes inline, factored so the enforced seams share them.
export function preflightContext(post) {
  const state = loadState();
  return { accounts: accountStatus(), state, now: Date.now(), metaBlocked: isMetaBlocked(state), captionLen: (post.caption || '').length };
}

// ---------- pendpost health (SS-10) ----------

// Human label for a validation state, used as the C2 blocker reason when the
// last probe carried no detail string (e.g. an unproven lane never probed yet).
const STATE_LABEL = {
  live: 'live', failed: 'failed', unproven: 'not yet proven', skipped: 'skipped', blocked: 'action block active',
};

// Every post still on the due clock (waiting-due / overdue / publish-failed) across the
// active campaigns. ONE predicate for the health preview (horizon-capped) and the
// clientsOverview counts (uncapped), so the count and the list can never disagree on
// what "pending" means. A rejected post derives 'parked' (lib/plans.mjs), so it is never here.
function dueQueue(campaigns) {
  return (campaigns || [])
    .filter((c) => c.active && !c.error)
    .flatMap((c) => (c.posts || []).map((p) => ({ ...p, campaign: c.id })))
    .filter((p) => p.derivedState === 'waiting-due' || p.derivedState === 'overdue' || p.derivedState === 'publish-failed');
}
// Late = the slot passed (lib/plans.mjs isLatePost). A HELD failure before its slot is in
// the due queue (it needs the owner) but is not late, so it never inflates the overdue count.
const isLateDue = (p) => isLatePost(p);

// Why the self-heal could not restore a missing file, and what the owner does about it.
const MEDIA_LOST_TEXT = {
  'no-cloud': 'this install has no cloud copy to restore from: put the file back or re-render it',
  'never-uploaded': 'it was never uploaded to the cloud: put the file back or re-render it',
  purged: 'the cloud no longer holds it: re-render it',
  'endpoint-missing': 'the cloud cannot hand files back yet (update pending): put the file back or re-render it',
  'cloud-error': 'the cloud restore failed and is retried every 10 minutes',
  'hash-mismatch': 'the cloud copy did not match and was discarded: re-render it',
};

const MEDIA_LOST_CODE = { 'no-cloud': 'noCloud', 'never-uploaded': 'neverUploaded', purged: 'purged', 'endpoint-missing': 'endpointMissing', 'cloud-error': 'cloudError', 'hash-mismatch': 'hashMismatch' };

export function pendpostHealth({ horizon = 5, includeSetup = true } = {}) {
  const { campaigns, manifestError } = loadPlanStore();
  const state = loadState();
  // Compute the setup signal once: its per-platform `validation` drives the C2
  // credential/liveness blockers below AND is embedded verbatim when includeSetup.
  const setup = setupStatus();
  const blockers = [];
  // blockerCodes: machine codes (+ params) kept PARALLEL (1:1, same order) to the
  // English blockers[], so the SPA localizes the readiness panel via t(code) while
  // REST/MCP keep stable, locale-INDEPENDENT bytes. Additive - blockers[] is the
  // unchanged English face (agent prose + clientsOverview's /overdue/i detection).
  const blockerCodes = [];
  if (manifestError) {
    blockers.push(`manifest: ${manifestError}`);
    blockerCodes.push({ code: 'blocker.manifest', params: { error: manifestError } });
  }
  // The config hold (owner decision 2026-10-14): while this client's config.json exists but
  // cannot be read, every publish run refuses (lib/scheduler.mjs, lib/cloud-client.mjs). Say so
  // here, or the hold is visible only in the daemon log.
  const configError = postingConfigError();
  if (configError) {
    blockers.push(`config: ${configError} - publishing is on hold until it reads again`);
    blockerCodes.push({ code: 'blocker.config', params: { error: configError } });
  }
  // C2: one UNIQUE blocker per lane that is neither PROVEN live nor explicitly
  // skipped - the verbatim ASCII string ReadinessChecklist renders. Keyed by the
  // platform label so each lane gets its own row (never a single merged line).
  for (const p of setup.platforms) {
    if (p.validation.state === 'live' || p.status === 'skipped') continue;
    const reason = p.validation.detail || STATE_LABEL[p.validation.state] || p.validation.state;
    blockers.push(`${p.label}: ${reason} - ${String(p.validation.fix).replace(/\.+$/, '')}.${/\bSetup\b/.test(p.validation.fix) ? '' : ' Open Setup.'}`);
    // The lane's code is its validation state; a never-connected lane and a probed
    // failure get distinct keys (different owner action). cmd is the connectAction
    // CLI - locale-independent; the SPA's de-CH string interpolates it.
    const laneCode = p.validation.state === 'blocked' ? 'blocker.lane.blocked'
      : p.validation.state === 'failed' ? (ACCOUNT_DISABLED.test(String(p.validation.detail || '')) ? 'blocker.lane.accountDisabled' : 'blocker.lane.failed')
        : p.connected ? 'blocker.lane.unproven'
          : 'blocker.lane.notConnected';
    blockerCodes.push({ code: laneCode, params: { label: p.label, cmd: p.connectAction } });
  }

  const upcoming = dueQueue(campaigns)
    .sort((a, b) => Date.parse(a.scheduledAt || 0) - Date.parse(b.scheduledAt || 0))
    .slice(0, Math.min(Math.max(horizon, 1), 20))
    .map((p) => {
      const postBlockers = [];
      // Parallel machine codes, pushed in lockstep with postBlockers (see above).
      const postBlockerCodes = [];
      if (p.approval !== 'approved') {
        postBlockers.push(`approval: ${p.approval}`);
        postBlockerCodes.push({ code: 'blocker.approval', params: { state: p.approval } });
      } else if (p.editedSinceApproval) {
        // Approved, but the content changed after approval - the gate refuses it until
        // re-approval. A DISTINCT blocker from the plain approval one (different owner
        // action: re-approve, not first-approve).
        postBlockers.push('edited since approval - re-approve');
        postBlockerCodes.push({ code: 'blocker.editedSinceApproval' });
      }
      if ((p.platforms || []).some((x) => !laneMediaReady(p, x, !postNeedsMedia(p) || p.media.exists))) {
        postBlockers.push('media missing');
        postBlockerCodes.push({ code: 'blocker.mediaMissing' });
      }
      // The public media URL is not live (a probe-confirmed dead mirror: 404/non-image).
      // A DISTINCT blocker from mediaMissing - the render IS on local disk, but the URL a
      // platform's server-side fetch would hit is dead, so IG/pinterest cannot publish it.
      // State-only here (this health surface stays fast + cached, no live network); the
      // LIVE probe that catches it BEFORE the first failure lives in publishPreview.
      if (p.lastFailure && typeof p.lastFailure.message === 'string' && p.lastFailure.message.includes(MEDIA_URL_DEAD_MARK)) {
        postBlockers.push('public media URL not live - re-mirror the render');
        postBlockerCodes.push({ code: 'blocker.mediaUrlDead' });
      }
      // Late is a FACT independent of approval: a post nobody approved in time has
      // still missed its slot, so an unapproved past-due post reports BOTH blockers -
      // "overdue" (what went wrong) and "approval" (the action that fixes it). Neither
      // is redundant. Radar replies are exempt upstream in deriveState.
      if (isLatePost(p)) {
        postBlockers.push('overdue - due time already passed');
        postBlockerCodes.push({ code: 'blocker.overdue' });
      } else if (p.derivedState === 'publish-failed' && p.publishHold) {
        // A HELD failure before the slot (a native lane hands off early, e.g. YouTube
        // publishAt): nothing retries it, and it is not late yet. Say that, not "overdue".
        const reason = cleanFailureReason(p.lastFailure?.message || p.publishHold?.message);
        postBlockers.push(`publish failed and is on hold - reschedule or edit to retry${reason ? `: ${reason}` : ''}`);
        postBlockerCodes.push({ code: 'blocker.publishHeld', params: { reason } });
      }
      // Mandate B: forward the fields a content-rich readiness card needs (type,
      // caption, a slim media {cover,url}, and the image fallback for type:text).
      // normalizePost already computed these on `p`; this is a pure READ payload
      // enrichment, so MCP pendpost_health and REST /api/pendpost-health inherit it
      // identically (no new write capability, parity untouched).
      return {
        campaign: p.campaign,
        postId: p.id,
        scheduledAt: p.scheduledAt,
        platforms: p.platforms,
        blockers: postBlockers,
        blockerCodes: postBlockerCodes,
        type: p.type,
        caption: p.caption || '',
        media: { cover: p.media?.cover || null, url: p.media?.url || null },
        image: p.image || null,
      };
    });

  // US-MC-10: schedulerRunning is the PER-CLIENT flag, default-ON - a client is
  // scheduling unless the operator EXPLICITLY stopped it (enabled === false). Same
  // predicate as scheduler.schedulerEnabledHere (inlined to avoid a static
  // scheduler<->writes import cycle), so the displayed flag matches the honored
  // behavior. The old `=== true` misreported a never-toggled default-on client as off.
  const schedulerRunning = state.scheduler?.enabled !== false && !restoredHeld() && !yieldsTo().length;
  if (!schedulerRunning && upcoming.length) {
    blockers.push('scheduler is OFF - waiting-due posts will not publish (C5 activation order applies)');
    blockerCodes.push({ code: 'blocker.schedulerOff' });
  }
  // Generic lane block (lib/state.mjs recordLaneBlock): a lane the scheduler
  // halted after an account-level terminal refusal. The first case is X HTTP
  // 402: the X API plan ran out of paid credits, so every X post is halted so
  // retries are not burned; the owner tops up credits in the X developer portal
  // and resumes the lane (POST /api/state/lane-resume). Meta's 368 breaker is
  // surfaced separately (setup/metaBlocked) and is not repeated here.
  for (const [lanePlatform, lb] of Object.entries(state.laneBlocks || {})) {
    if (!lb || !lb.at) continue;
    const text = lb.code === 'credits'
      ? `${lanePlatform === 'x' ? 'X' : lanePlatform} refused to publish: API credits depleted - the API plan ran out of paid credits, so every ${lanePlatform} post is halted so retries are not burned. Top up credits${lanePlatform === 'x' ? ' in the X developer portal' : ''}, then resume the lane.`
      : `${lanePlatform} lane is halted after a terminal refusal${lb.reason ? ` (${lb.reason})` : ''} - fix the account, then resume the lane.`;
    blockers.push(text);
    blockerCodes.push({ code: 'blocker.laneBlocked', params: { platform: lanePlatform, reason: lb.reason || null } });
  }
  // Silent-overdue guard: an APPROVED post past its due time by > grace and still not
  // posted is the cloud-managed silent failure the incident exposed (every signal green,
  // the post never published). Surface it as a TOP-LEVEL blocker (ready:false) naming the
  // post and, when reconcile cached WHY the cloud fire failed, the sanitized reason - so
  // "silently overdue forever" is impossible regardless of cause (never pushed, worker
  // down, or a real key issue). Only meaningful when the scheduler runs (an OFF scheduler
  // is already surfaced above). Scans ALL posts, not the horizon slice.
  if (schedulerRunning) {
    const OVERDUE_GRACE_MS = 10 * 60_000;
    const cloudFailures = state.cloudFailures || {};
    const nowMs = Date.now();
    for (const c of campaigns) {
      if (!c.active || c.error) continue;
      for (const p of c.posts || []) {
        // 'publish-failed' is 'overdue' plus a recorded reason (lib/plans.mjs), so it must
        // be caught here too - it is the very case this guard was written for.
        // isLatePost: a HELD failure before its slot is not past due (lib/plans.mjs).
        const late = isLatePost(p, nowMs);
        if (p.approval !== 'approved' || !late || p.status === 'posted') continue;
        const t = Date.parse(p.scheduledAt || '');
        if (!Number.isFinite(t) || nowMs - t <= OVERDUE_GRACE_MS) continue;
        const fail = cloudFailures[`${c.id}:${p.id}`];
        // Prefer the cloud's cached reason; a purely LOCAL failure (the engine's own
        // attempt record, lib/plans.mjs lastFailureFor) previously surfaced as a bare
        // "overdue" with no reason at all - the 2026-08 IG 9004 storm ran three days
        // that way. p.lastFailure is the normalized post's derived view of both halves.
        // A long fail-closed cloud hold is not a repeated failure: a reschedule or an edit
        // does not end it (the cloud still has the job), only the cloud answering does.
        const localMsg = (!fail || !fail.message) && p.lastFailure && p.lastFailure.message
          ? (p.lastFailure.recovery === 'cloud'
            ? `waiting for the cloud: ${cleanFailureReason(p.lastFailure.message)}`
            : `${p.lastFailure.terminal ? 'publish failed (held after repeated failures - reschedule or edit to retry)' : 'publish failing'}: ${cleanFailureReason(p.lastFailure.message)}`)
          : null;
        // cleanFailureReason: a JSON error body reads as its error.message, one line.
        const cloudMsg = fail && fail.message ? cleanFailureReason(fail.message) : null;
        const reason = cloudMsg ? ` - cloud fire failed: ${cloudMsg}` : (localMsg ? ` - ${localMsg}` : '');
        blockers.push(`overdue: ${c.id}/${p.id} is approved and past due but not published${reason}`);
        // diagnosis: the agent's first look at this failure (lib/agent-diagnose.mjs), when one exists.
        const diagnosis = diagnosisSummaryFor(state, c.id, p.id);
        blockerCodes.push({ code: 'blocker.overdueUnpublished', params: { campaign: c.id, postId: p.id, reason: cloudMsg || localMsg || null, ...(diagnosis ? { diagnosis } : {}) } });
      }
    }
  }
  // A HELD failure before its slot (owner, 12.12.2026): a native lane hands off ahead of its
  // slot (YouTube publishAt), so a refusal can stamp the hold weeks early. Nothing retries it
  // and it is not late, so the overdue guard above never names it: without this row it was in
  // no count at all. ONE top-level row per post, the same shape as blocker.overdueUnpublished
  // (campaign, postId, the clean reason, the agent's first look), so the Studio's Needs you tray
  // and the agent read every held post, slot or no slot.
  const heldNow = Date.now();
  for (const c of campaigns) {
    if (!c.active || c.error) continue;
    for (const p of c.posts || []) {
      if (p.approval !== 'approved' || p.status === 'posted' || !p.publishHold) continue;
      if (p.derivedState !== 'publish-failed' || isLatePost(p, heldNow)) continue;
      const reason = cleanFailureReason(p.lastFailure?.message || p.publishHold?.message);
      blockers.push(`held: ${c.id}/${p.id} failed before its slot and pendpost will not retry it on its own${reason ? `: ${reason}` : ''}`);
      const diagnosis = diagnosisSummaryFor(state, c.id, p.id);
      blockerCodes.push({ code: 'blocker.publishHeld', params: { campaign: c.id, postId: p.id, platform: p.lastFailure?.lane || p.publishHold?.lane || null, reason, ...(diagnosis ? { diagnosis } : {}) } });
    }
  }
  // P11 (owner decision 19.11.2026): a lane whose most recent publish failed puts its
  // upcoming posts at risk (lib/lane-risk.mjs, marked on the read model as post.atRisk).
  // ONE row per lane, naming the failed post and how many upcoming posts share the lane,
  // so the owner looks before the next slot instead of finding out from the next failure.
  // Clears itself on the lane's next success.
  const riskByLane = new Map();
  for (const c of campaigns) {
    if (!c.active || c.error) continue;
    for (const p of c.posts || []) {
      for (const r of p.atRisk || []) {
        const row = riskByLane.get(r.platform) || { platform: r.platform, campaign: r.campaign, postId: r.postId, code: r.code || null, reason: cleanFailureReason(r.message), at: r.at || null, count: 0 };
        row.count += 1;
        riskByLane.set(r.platform, row);
      }
    }
  }
  for (const row of riskByLane.values()) {
    // diagnosis: the agent's first look at the failure behind the risk (lib/agent-diagnose.mjs).
    const diagnosis = diagnosisSummaryFor(state, row.campaign, row.postId);
    if (diagnosis) row.diagnosis = diagnosis;
    blockers.push(`at risk: the last ${row.platform} publish failed (${row.campaign}/${row.postId}${row.reason ? `: ${row.reason}` : ''}) - ${row.count} upcoming ${row.platform} post${row.count === 1 ? '' : 's'} may fail the same way`);
    blockerCodes.push({ code: 'blocker.laneAtRisk', params: row });
  }
  // P10 (owner decision 19.11.2026): the pre-flight run before each slot (lib/preflight.mjs).
  // ONE row per flagged post, with its first reason, while the post is still ahead and
  // unchanged since the check (a reschedule or a publish drops a stale entry at once).
  for (const f of openPreflight(state, campaigns)) {
    const first = f.problems[0] || {};
    blockers.push(`pre-flight: ${f.campaign}/${f.postId} (due ${f.dueAt}) will likely fail - ${f.problems.map((x) => x.text).join('; ')}`);
    blockerCodes.push({ code: 'blocker.preflight', params: { campaign: f.campaign, postId: f.postId, dueAt: f.dueAt, checkedAt: f.checkedAt, platform: first.platform || null, problem: { code: first.code || null, params: first.params || {} }, reason: first.text || null, count: f.problems.length } });
  }
  // YouTube upload pacing (lib/youtube-pacing.mjs): a held upload whose projected start is past
  // its slot (minus the processing lead). The scheduler stores the projection each run; this
  // re-checks it against the plans, so an upload that went out, a moved slot or a revoked
  // approval drops the row at once. ONE row per post: the owner moves the slot or raises the cap.
  for (const u of openYoutubePacing(state, campaigns)) {
    blockers.push(`upload pacing: ${u.campaign}/${u.postId} (due ${u.dueAt}) would miss its slot - YouTube's upload limit (${u.cap} per 24h) holds the upload until about ${u.projectedAt}. Move the slot later, or raise posting.youtube.dailyUploadCap if the channel allows more uploads.`);
    blockerCodes.push({ code: 'blocker.youtubeUploadPacing', params: { campaign: u.campaign, postId: u.postId, dueAt: u.dueAt, projectedAt: u.projectedAt, cap: u.cap } });
  }
  // Missing media the self-heal could not put back (lib/media-cleanup.mjs healMissingMedia):
  // an upcoming post's local file is gone and the cloud cannot restore it. State-only and
  // re-checked against the disk, so a file the owner put back clears the row at once.
  for (const m of lostMedia(state)) {
    blockers.push(`media lost: ${m.campaign}/${m.postId} needs ${m.file}, which is missing on disk - ${MEDIA_LOST_TEXT[m.reason] || MEDIA_LOST_TEXT['cloud-error']}`);
    // One code per reason (blocker.mediaLost.<reason>): each asks the owner for a different fix.
    blockerCodes.push({ code: `blocker.mediaLost.${MEDIA_LOST_CODE[m.reason] || 'cloudError'}`, params: { campaign: m.campaign, postId: m.postId, file: m.file, reason: m.reason } });
  }
  return {
    ok: true,
    ready: blockers.length === 0,
    schedulerRunning,
    blockers,
    blockerCodes,
    nextDue: upcoming,
    // Machine-readable setup-completeness breakdown (per-platform status +
    // validation + missing inputs + next action), read by the agent (pendpost_health)
    // and the dashboard Setup page. Already computed above to drive the C2 blockers;
    // omitted in the cross-client overview roll-up (includeSetup:false) where only
    // the counts are used.
    // What the owner was told about (failed posts, ending logins) and when next, and the time of the
    // last backup. Read-only for agents: the switches, the chat and the folder are the owner's.
    ...(includeSetup ? { setup, messages: messagesForAgents(), backup: backupForAgents() } : {}),
  };
}

// ---------- cross-client overview (C4) ----------

// READ-ONLY cross-client roll-up. Iterates the client registry (listClients)
// and reads each client's metrics under that client's OWN
// withClient(clientRoot(id), ...) scope - one client per scope, assembled
// SYNCHRONOUSLY (no concurrency) so AsyncLocalStorage bindings never overlap and
// no read crosses into another client's secrets/plans. Each row carries booleans
// + counts only (never the 368's blockedUntil/reason/fbTraceId, never a secret).
//
// Per-row metrics, reusing pendpostHealth() with an EXPLICIT horizon so the
// pending/overdue counts are well-defined and never silently truncated:
//   ready             - pendpostHealth.ready (per-client readiness)
//   schedulerRunning  - pendpostHealth.schedulerRunning (per-client state flag)
//   pending           - count of EVERY due post (waiting-due + overdue + publish-failed),
//                       not capped by the horizon (the horizon only caps the preview list)
//   overdue           - count of those that are past due
//   metaBlocked       - isMetaBlocked(loadState()) - the 368 breaker, READ ONLY
//   nextDue           - the soonest due post's scheduledAt (ISO string), or null
//
// FAIL-SOFT: a corrupt/unreadable client subtree turns into a row that carries an
// `error` marker while every sibling row still resolves - the roll-up never
// throws / 500s for the whole set. It NEVER auto-retries or pokes a 368: it only
// reads metaBlocked. ZERO writes anywhere.
export function clientsOverview({ horizon = 20 } = {}) {
  const { activeClientId, clients } = listClients();
  const rows = clients.map((c) => {
    const base = { id: c.id, displayName: c.displayName, status: c.status };
    try {
      return withClient(clientRoot(c.id), () => {
        // A corrupt/unreadable manifest is the per-client subtree corruption
        // case: loadPlanStore() reports it as manifestError (it does not throw),
        // so detect it HERE and mark the row's error while siblings still
        // resolve. pendpostHealth still returns (ready:false) so the row stays
        // shaped, but error takes precedence as the incident signal.
        const { manifestError, campaigns } = loadPlanStore();
        const health = pendpostHealth({ horizon, includeSetup: false });
        const due = health.nextDue || [];
        // The counts are taken over EVERY due post, not the horizon-capped preview list:
        // pending = nextDue.length read 20 for any client with 20+ due posts.
        const queue = dueQueue(campaigns);
        const overdue = queue.filter(isLateDue).length;
        const metaBlocked = isMetaBlocked(loadState());
        // A4 archive safety: the in-flight COUNTS ride every row (booleans/counts
        // rule) so the Clients archive confirm can be honest with zero extra reads.
        const flight = inFlightWorkHere();
        return {
          ...base,
          ready: health.ready,
          schedulerRunning: health.schedulerRunning,
          pending: queue.length,
          overdue,
          metaBlocked,
          nextDue: due.length ? (due[0].scheduledAt || null) : null,
          inFlight: { total: flight.total, local: flight.local, native: flight.native },
          // How many people wait for an answer here, by the rule of the menu; 0 while checking is off.
          repliesWaiting: getPosting().commentWatch?.enabled === true ? waitingHere(loadState()).length : 0,
          error: manifestError ? { code: 'manifest_error', message: manifestError } : null,
        };
      });
    } catch (err) {
      // Fail-soft per row: a corrupt subtree (unreadable manifest/state) is
      // marked, not fatal. Counts degrade to nulls; siblings still resolve.
      return {
        ...base,
        ready: null,
        schedulerRunning: null,
        pending: null,
        overdue: null,
        metaBlocked: null,
        nextDue: null,
        inFlight: null,
        error: { code: err.code || 'manifest_error', message: err.message },
      };
    }
  });
  return { activeClientId, clients: rows };
}

// ---------- archive safety sweep (A4: make archive mean what it says) ----------

// A client's IN-FLIGHT work: the posts that would still publish (or silently die)
// if the client were archived and forgotten. Two kinds, split because their
// failure modes differ (ux-audit dim-4 matrix row 10):
//   native - the PLATFORM already holds a scheduled object (FB scheduled post,
//            YouTube publishAt, mastodon queue entry, WP 'future', Ghost
//            'scheduled'). It fires from the platform REGARDLESS of the local
//            registry status - an "archived" client that keeps publishing.
//            Detected via the same nativeHandoffs list the unschedule verb
//            cancels, so the count and the cancel can never disagree. NOT
//            filtered on approval/executionMode: parking or un-approving locally
//            does not delete the platform object.
//   local  - approved + fully-scheduled and not yet posted. The scheduler skips
//            archived clients, so these silently stop and sit overdue behind the
//            hidden health cell; on restore they fire unexpectedly.
// Runs on the CALLER's already-bound scope; clientInFlightWork wraps it per id.
function inFlightWorkHere() {
  const { campaigns } = loadPlanStore({ includePosts: true });
  const posts = [];
  for (const c of campaigns || []) {
    for (const p of c.posts || []) {
      if (p.status === 'posted') continue;
      // Normalized posts nest the platform ids under .ids; flatten them so
      // nativeHandoffs (the ONE cancel-list source of truth) is reused verbatim.
      const native = [...new Set([...nativeHandoffs({ status: p.status, ...p.ids }).map((h) => h.lane), ...(p.unconfirmedOn || []).filter((l) => NATIVE_CANCEL[l])])];
      const localFires = p.approval === 'approved' && p.executionMode === 'fully-scheduled' && Boolean(p.scheduledAt);
      if (!native.length && !localFires) continue;
      posts.push({ campaign: p.campaign || c.id, postId: p.id, platforms: p.platforms || [], scheduledAt: p.scheduledAt || null, native });
    }
  }
  const native = posts.filter((p) => p.native.length > 0).length;
  return { total: posts.length, native, local: posts.length - native, posts };
}

// READ-ONLY: one client's in-flight work, scoped exactly like a clientsOverview
// row (its own withClient binding, no cross-client read).
export function clientInFlightWork(id) {
  return withClient(clientRoot(id), () => inFlightWorkHere());
}

// The guarded archive: compute the client's in-flight work FIRST, refuse a blind
// archive while the platform itself still holds scheduled objects, and offer the
// sweep (fan-out over the existing unschedule verb, which cancels the native
// objects and parks the post) as part of the same call. Shared by the REST route
// and the MCP client_archive tool so both faces keep identical semantics.
// Restores, unknown ids, bad input and the active-client refusal delegate
// STRAIGHT to archiveClient - validation and messages never fork.
export async function archiveClientSweep({ id, actor, acknowledgeInFlight = false, unscheduleInFlight = false } = {}) {
  const roster = listClients();
  const entry = (roster.clients || []).find((c) => c.id === id);
  const archiving = Boolean(entry) && (entry.status || 'active') === 'active';
  // Not an active->archived flip (restore/unknown/invalid), a malformed actor, or
  // the active-client case: archiveClient owns the answer, sweep does not apply.
  if (!archiving || typeof actor !== 'string' || !actor.trim() || roster.activeClientId === id) {
    return archiveClient({ id, actor });
  }
  let work;
  try {
    work = clientInFlightWork(id);
  } catch (err) {
    // Fail CLOSED: a subtree we cannot read is a subtree whose in-flight work we
    // cannot rule out - never archive over it blind.
    return errorBody(err.code === 'invalid_input' ? 'invalid_input' : 'manifest_error', `cannot read client ${id}'s plans before archiving: ${err.message}`);
  }
  if (work.native > 0 && acknowledgeInFlight !== true && unscheduleInFlight !== true) {
    return errorBody('needs_confirm',
      `client ${id} still has in-flight work (${work.local} waiting to publish locally, ${work.native} already scheduled on the platform itself). The platform-scheduled posts KEEP firing after archive. Pass unscheduleInFlight:true to cancel them as part of archiving, or acknowledgeInFlight:true to archive anyway.`,
      { inFlight: work });
  }
  let unscheduled = 0;
  if (unscheduleInFlight === true && work.total > 0) {
    const failures = [];
    await withClient(clientRoot(id), async () => {
      for (const p of work.posts) {
        // confirm:true is carried by the caller's acknowledge of THIS sweep - the
        // same consent the standalone unschedule confirm collects.
        const res = await unschedulePost({ campaign: p.campaign, postId: p.postId, confirm: true, actor });
        if (res && res.ok === true) unscheduled += 1;
        else failures.push(`${p.campaign}/${p.postId}: ${(res && (res.message || res.code)) || 'unschedule failed'}`);
      }
    });
    if (failures.length > 0) {
      // Abort the archive: a half-swept client must stay visible, not vanish with
      // live platform objects still attached.
      return errorBody('engine_failure',
        `archive aborted - ${failures.length} of ${work.total} in-flight posts could not be unscheduled (nothing was archived): ${failures.join('; ')}`,
        { inFlight: work, unscheduled });
    }
  }
  const result = archiveClient({ id, actor });
  if (!result || result.ok !== true) return result;
  return { ...result, inFlight: work, unscheduled };
}

// ---------- publish preview / dry-run (C3) ----------

// The publishing LANE that owns a post platform - NOT the post platform itself.
// facebook AND instagram both publish through the 'meta' lane, so resolveMode
// must be called with the lane key or mock/live is wrong (the one easy C3 bug).
// Built-in + registered lanes (allLanes) are searched so a dropped-in driver's
// platform maps to its own lane; an unknown platform falls back to itself.
function laneForPlatform(platform) {
  for (const [lane, entry] of Object.entries(allLanes())) {
    if (entry.platforms.includes(platform)) return lane;
  }
  return platform;
}

// STRICTLY READ-ONLY dry-run: describe, for each due post in the horizon, which
// posts would fire, on which lanes, in which mode ('mock'|'live'), and with what
// blockers. It NEVER spawns an engine (no execScript/execFile) and NEVER mutates
// (no plan/state/activity write). It only stitches existing reads:
//   pendpostHealth   -> the due-post horizon + global readiness/schedulerRunning,
//   platformValidate -> per-platform ready + problems (approval, media, 368, ...),
//   resolveMode(LANE) -> the same mock|live derivation ModeBadge shows.
// A recorded Meta-368 surfaces as a per-platform blocker (inherited from
// platformValidate) and the preview STILL returns ok:true - it describes, never
// pokes the blocked lane.
export async function publishPreview({ horizon = 5, campaign = null } = {}) {
  // Same clamp as pendpostHealth (1..20, default 5); pendpostHealth re-clamps too.
  const h = Math.min(Math.max(Number.isFinite(horizon) ? horizon : 5, 1), 20);
  const health = pendpostHealth({ horizon: h, includeSetup: false });
  const due = (health.nextDue || []).filter((p) => !campaign || p.campaign === campaign);

  const posts = [];
  for (const p of due) {
    // platformValidate re-reads the post from the manifest and returns per-platform
    // { ready, problems[], warnings[] }; warnings are advisory and never block.
    const validation = await platformValidate({ campaign: p.campaign, postId: p.postId });
    const perPlatform = (validation && validation.ok && validation.platforms) || {};
    // platformValidate no longer lists approval in problems[] (it's the post-level
    // Entwurf state, not a per-lane fault). The dry-run preview, however, must still
    // explain WHY an unapproved post won't fire, so re-add it as the first blocker.
    const unapproved = validation?.ok && validation.approval !== 'approved';
    // An approved-but-edited post also won't fire (the gate refuses it); the dry-run
    // must explain that too, as a distinct re-approve blocker.
    const editedSinceApproval = validation?.ok && !unapproved && validation.editedSinceApproval === true;
    // LIVE media-URL liveness (B2): for an instagram/pinterest post, probe the public
    // URL(s) a platform's server-side fetch would hit and, if one is DETERMINISTICALLY
    // dead (404/non-image), add a per-lane blocker BEFORE the post is ever fired - a
    // mirror drift is caught at dry-run time instead of at due-time. Fail-open: a
    // transient/inconclusive probe adds nothing. This is the deliberate-dry-run home of
    // the live probe; pendpostHealth stays fast/cached (state-only mediaUrlDead there).
    let deadMediaDiag = null;
    if ((p.platforms || []).some((pl) => pl === 'instagram' || pl === 'pinterest')) {
      const rawPost = rawPostOf(p.campaign, p.postId);
      for (const url of (rawPost ? postPublicMediaUrls(rawPost) : [])) {
        const d = await deadMediaUrlDiagnosis(url);
        if (d) { deadMediaDiag = d; break; }
      }
    }
    const platforms = (p.platforms || []).map((platform) => {
      const lane = laneForPlatform(platform);
      const entry = perPlatform[platform] || { ready: false, problems: [] };
      const blockers = Array.isArray(entry.problems) ? [...entry.problems] : [];
      const deadHere = Boolean(deadMediaDiag) && (platform === 'instagram' || platform === 'pinterest');
      if (deadHere) blockers.unshift(deadMediaDiag);
      if (unapproved) blockers.unshift(`approval is "${validation.approval}" - only approved posts publish`);
      if (editedSinceApproval) blockers.unshift('edited since approval - re-approve before it can publish');
      return {
        platform,
        lane,
        // resolveMode is called with the LANE key (meta for fb/ig), not the
        // platform, so the dry-run's mock|live matches the engine + ModeBadge.
        mode: resolveMode(lane),
        // A dead public media URL genuinely won't fire (the engine pre-flight skips it),
        // so this lane is not ready even though platformValidate only checks URL derivability.
        ready: entry.ready === true && !deadHere,
        blockers,
      };
    });
    posts.push({ campaign: p.campaign, postId: p.postId, scheduledAt: p.scheduledAt, platforms });
  }

  return {
    ok: true,
    ready: health.ready,
    schedulerRunning: health.schedulerRunning,
    posts,
  };
}

// Ingest a new media file into data/media. Bytes arrive one of three ways:
// a raw Buffer (the HTTP upload route hands the readBodyRaw buffer straight
// through - no base64 round-trip), base64 (MCP back-compat), or a repo-local
// filePath (the MCP face - an agent points at a render to copy in).
// Refuses overwrite, validates the name (no traversal, allowed extensions),
// writes atomically (tmp + rename), and logs one asset-upload activity entry.
export async function uploadAsset({ filename, filePath = null, base64 = null, bytes = null, actor } = {}, extract = extractDefaultCoverGuarded) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  let safe;
  try {
    safe = sanitizeAssetName(filename);
  } catch (err) {
    return errorBody('invalid_input', err.message);
  }
  const RENDERS_DIR = rendersDir();
  const dest = path.join(RENDERS_DIR, safe);
  if (fs.existsSync(dest)) {
    return errorBody('invalid_input', `a file named ${safe} already exists in data/media - rename or delete it first`);
  }
  let buf;
  try {
    if (bytes != null) {
      // Raw Buffer from the HTTP upload route (readBodyRaw) - used as-is, no
      // base64 encode/decode round-trip.
      buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    } else if (base64 != null) {
      buf = Buffer.from(String(base64), 'base64');
    } else if (filePath != null) {
      const abs = path.resolve(String(filePath));
      if (!fs.existsSync(abs)) return errorBody('invalid_input', `source file not found: ${filePath}`);
      // Spec 56: an MCP caller must not copy a secret into the served media library (where
      // GET /media would hand it to any local fetch). readUploadSource refuses any dot segment
      // of the real path and the Studio token file (by identity), and reads the very file it
      // checked (no symlink swap between check and read).
      const src = readUploadSource(abs, [REPO_ROOT, WORKSPACE_ROOT]);
      if (!src.ok) return errorBody('invalid_input', src.message);
      // The source must really be the image or video its new name says it is. Without this an
      // agent could copy any non-dot local file (another client's files, the attest signing
      // key, files in the owner's home) into data/media under a .png name and read it back
      // through GET /media (security audit 2026-11).
      if (!mediaBytesMatchExtension(safe, src.buf)) {
        return errorBody('invalid_input', `${filePath} is not a ${path.extname(safe).slice(1)} file (magic-byte check); only real images and videos can be uploaded`);
      }
      buf = src.buf;
    } else {
      return errorBody('invalid_input', 'provide bytes/base64 (HTTP upload) or filePath (a repo-local source)');
    }
  } catch (err) {
    return errorBody('invalid_input', `could not read the upload: ${err.message}`);
  }
  if (!buf.length) return errorBody('invalid_input', 'the upload is empty');
  // A PDF is for LinkedIn only. It is checked before it is stored: what LinkedIn or a reader there
  // cannot open never gets into the library.
  let pdf = null;
  if (isPdfName(safe)) {
    if (!betaOn('linkedinFiles')) return errorBody('disabled', betaOffMessage('linkedinFiles'), { feature: 'linkedinFiles' });
    pdf = await inspectPdf(buf);
    if (!pdf.ok) return errorBody('invalid_input', `${safe}: ${PDF_REFUSED[pdf.reason]}`, { reason: `pdf_${pdf.reason}` });
  }
  const sending = filesInFlightGuard(safe);
  if (sending) return sending;
  try {
    fs.mkdirSync(RENDERS_DIR, { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
  } catch (err) {
    return errorBody('engine_failure', `could not write the asset: ${err.message}`);
  }
  const stat = fs.statSync(dest);
  // US-ASSET-13 follow-up: a freshly ingested VIDEO gets its default cover JPEG
  // sibling auto-extracted right here (best-effort, at the 20% frame), so
  // scanAssets()/the Library + Composer always have a real preview and never need
  // a client-side <video>. A still image has no cover concept and is left alone.
  const cover = await autoCoverFor(dest, extract);
  appendActivity({ campaign: null, postId: null, platform: null, action: 'asset-upload', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  return { ok: true, file: safe, bytes: stat.size, cover, dir: RENDERS_DIR, ...(pdf ? { pages: pdf.pages, sha256: pdf.sha256 } : {}) };
}

// Which plan posts reference the asset at `targetAbs`? Keyed on post.media.path -
// the EXACT same abs-path key scanAssets()/the Library use (resolveMediaPath in
// normalizePost). This MUST run BEFORE any fs mutation: resolveMediaPath returns
// null once the file is gone, so a post-delete scan would always read "unused"
// (the TOCTOU the in-use guard exists to close). Returns [{campaign, postId}].
function usingPosts(targetAbs) {
  const { campaigns } = loadPlanStore();
  const hits = [];
  for (const campaign of campaigns) {
    for (const post of campaign.posts || []) {
      // H5: the SAME type-gated path set the Library's usedBy map reads, so
      // delete_asset and rename_asset can never disagree with what the Library shows.
      if (postMediaPaths(post).includes(targetAbs)) {
        hits.push({ campaign: campaign.id, postId: post.id });
      }
    }
  }
  return hits;
}

// "campaign/postId, campaign/postId" - a stable, human + agent readable list of
// the posts that reference an asset, for the needs_confirm message.
function namePosts(hits) {
  return hits.map((h) => `${h.campaign}/${h.postId}`).join(', ');
}

// The render-sibling cover for a media file (same basename, .jpg). uploadAsset
// does not manage covers; set_cover/clear_cover own override JPEGs - here we only
// ever touch the EXACT <base>.jpg sibling so cover ownership stays clean.
function coverSibling(absPath) {
  return absPath.replace(/\.(mp4|mov)$/i, '.jpg');
}

// Best-effort: generate the <base>.jpg default cover for a freshly written VIDEO
// via the SAME ffmpeg frame extraction set_cover uses (covers.mjs). The default
// frame is taken at 20% of the clip (extractDefaultCover) - past blank intros, so
// the thumbnail shows real content. A still image has no cover concept
// (coverSibling === the file itself) and is skipped, as is a video that somehow
// already has a sibling. NEVER throws - a missing cover must not fail an
// otherwise-good upload; the client paints a frame itself in that rare case.
// `extract` is injectable (tests) and defaults to covers.extractDefaultCoverGuarded,
// which no-ops (writes nothing) in mock mode / without ffmpeg, so a demo upload
// stays binary-free and simply reports cover:false. Returns whether a cover landed.
async function autoCoverFor(absMedia, extract) {
  const cover = coverSibling(absMedia);
  if (cover === absMedia) return false; // not a video (.jpg/.png have no cover)
  if (fs.existsSync(cover)) return false; // already covered - never clobber
  try {
    await extract(absMedia, cover);
    return fs.existsSync(cover);
  } catch {
    return false;
  }
}

// One-time, best-effort backfill: extract a default cover (20% frame) for every
// cover-less VIDEO in the active client's data/media so EXISTING libraries get
// real previews without a client-side <video>. Idempotent (videos that already
// have a <base>.jpg sibling are skipped) and failure-isolated (one ffmpeg error
// is counted, never aborts the sweep). Additive maintenance run from boot - NOT a
// REST route or MCP tool, so the API/MCP parity surface is untouched (44/38).
// The default extractor is covers.extractDefaultCoverGuarded: in mock mode / without
// ffmpeg it returns { skipped } WITHOUT shelling out, so a hosted demo's boot sweep
// stays binary-free and reports those videos as skipped (a binary-free skip is NOT
// a failure). Returns { scanned, created, skipped, failed }.
export async function backfillCovers(extract = extractDefaultCoverGuarded) {
  const RENDERS_DIR = rendersDir();
  let files;
  try {
    files = fs.readdirSync(RENDERS_DIR).filter((f) => /\.(mp4|mov)$/i.test(f)).sort();
  } catch {
    return { scanned: 0, created: 0, skipped: 0, failed: 0 };
  }
  let created = 0;
  let skipped = 0;
  let failed = 0;
  for (const file of files) {
    const abs = path.join(RENDERS_DIR, file);
    const cover = coverSibling(abs);
    if (fs.existsSync(cover)) { skipped += 1; continue; }
    try {
      // eslint-disable-next-line no-await-in-loop -- serial on purpose: a one-time
      // boot sweep must NOT spawn an ffmpeg-per-video storm (cf. assets.scanAssets).
      const res = await extract(abs, cover);
      // A binary-free skip (mock mode / no ffmpeg from the guarded default) is NOT a
      // failure: nothing was attempted, so count it as skipped, not failed.
      if (res && res.skipped) skipped += 1;
      else if (fs.existsSync(cover)) created += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }
  return { scanned: files.length, created, skipped, failed };
}

// The active clients to backfill at boot. Mirrors scheduler.activeClientIds:
// null = the legacy single-workspace fallback (run unscoped, activeRoot() already
// resolves the right data/). Otherwise every active client gets its own scope.
export function backfillClientIds() {
  const registry = readRegistry();
  if (!registry || !Array.isArray(registry.clients)) return [null];
  const ids = registry.clients.filter((c) => c && c.status === 'active' && typeof c.id === 'string').map((c) => c.id);
  return ids.length ? ids : [null];
}

// The repair half of the Termin invariant. createPost/validateFieldValues fence every
// WRITE path (HTTP, MCP, Composer, ThreadComposer), but a gate cannot reach rows already
// on disk: posts written before the gate landed, a hand-edited plan file, or a restored
// backup can all still carry scheduledAt:null. Such a post mints zero publish lanes
// (scheduler.lanesFor) AND can never read as overdue (Date.parse(null) is NaN, so
// pastDue is permanently false in plans.deriveState) - it rots as 'waiting-due' forever,
// silently never publishing. So the gate alone is not enough; the data needs healing too.
//
// Gives each dateless post a Termin 3 days out. Deliberately NOT a slot-planner (none
// exists in this codebase and none is warranted): a concrete near-future slot the owner
// can see and move beats a null that silently never fires. Touches scheduledAt ONLY -
// approval is untouched, so a repaired post still needs its distinct-human approval
// before anything publishes; this only gives it a slot to eventually fire in.
//
// `now` is injected for tests, the same way backfillCovers injects `extract`.
export async function backfillMissingSchedules({ now = Date.now(), actor = 'pendpost' } = {}) {
  const { plans, error } = loadManifest();
  if (error) return { scanned: 0, repaired: 0, skipped: 0, failed: 0 };
  const when = new Date(now + 3 * 24 * 60 * 60 * 1000).toISOString();
  let scanned = 0;
  let repaired = 0;
  let skipped = 0;
  let failed = 0;
  for (const entry of plans) {
    const absPlan = path.resolve(activeRoot(), entry.path);
    let dateless = [];
    try {
      const plan = JSON.parse(fs.readFileSync(absPlan, 'utf8'));
      const posts = plan.posts || [];
      scanned += posts.length;
      dateless = posts.filter((p) => p && !isTermin(p.scheduledAt)).map((p) => p.id);
      skipped += posts.length - dateless.length;
    } catch {
      // An unreadable/absent plan is loadPlanStore's incident to report, not the
      // backfill's to crash on. Skip it; the next boot retries.
      continue;
    }
    // The overwhelmingly common case: nothing to heal, so take the plan lock zero times.
    if (!dateless.length) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- serial on purpose: one plan lock at
      // a time, same posture as the cover backfill above.
      await mutatePlan(absPlan, (plan) => {
        for (const p of plan.posts || []) {
          if (!isTermin(p.scheduledAt)) p.scheduledAt = when;
        }
      });
      for (const id of dateless) {
        // Never silent: an invented date must always be attributable.
        appendActivity({ campaign: entry.id, postId: id, platform: null, action: 'schedule-backfill', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor });
        repaired += 1;
      }
    } catch (err) {
      failed += dateless.length;
      logLine('err', `schedule-backfill failed for ${entry.id}: ${err.message}`);
    }
  }
  return { scanned, repaired, skipped, failed };
}

// Boot hook: heal dateless posts for EVERY active client, mirroring bootCoverBackfill.
//
// UNLIKE the cover backfill, this one is dev-readonly GUARDED. A cover is media; a
// scheduledAt is SCHEDULE STATE, and dev:live's hard invariant (lib/dev-mode.mjs) is that
// the read/compose-only dev instance never writes publish/schedule state - the live
// launchd daemon stays the sole writer. dev:live boots this same server.mjs with
// PENDPOST_DEV_READONLY=1, so without this guard the dev Studio would repair the
// operator's LIVE plans behind the daemon's back: two writers, the exact failure the
// guard exists to prevent. Chokepoint 4 in dev-mode.mjs's list.
export async function bootScheduleBackfill() {
  if (isDevReadonly()) {
    logLine('warn', 'dev:live read-only: schedule backfill NOT run (the live daemon is the only writer of schedule state)');
    return;
  }
  for (const id of backfillClientIds()) {
    const run = async () => {
      try {
        const r = await backfillMissingSchedules();
        if (r.repaired || r.failed) {
          logLine(r.failed ? 'warn' : 'ok', `schedule-backfill: ${r.repaired} given a Termin (+3d), ${r.failed} failed (${r.scanned} posts)`);
        }
      } catch (err) {
        logLine('err', `schedule-backfill failed: ${err.message}`);
      }
    };
    // eslint-disable-next-line no-await-in-loop -- one client at a time: never
    // overlap withClient scopes (AsyncLocalStorage), same posture as the scheduler.
    if (id === null) await run();
    else await withClient(clientRoot(id), run);
  }
}

// Boot hook: backfill covers for EVERY active client, each scoped inside its own
// withClient(clientRoot(id)) so it reads that client's data/media. Fire-and-forget
// from server boot (never blocks listen); a per-client failure is logged, never
// thrown. One-time by nature - already-covered videos are skipped on every boot.
export async function bootCoverBackfill() {
  for (const id of backfillClientIds()) {
    const run = async () => {
      try {
        const r = await backfillCovers();
        if (r.created || r.failed) {
          logLine(r.failed ? 'warn' : 'ok', `cover-backfill: ${r.created} generated, ${r.skipped} present, ${r.failed} failed (${r.scanned} videos)`);
        }
      } catch (err) {
        logLine('err', `cover-backfill failed: ${err.message}`);
      }
    };
    // eslint-disable-next-line no-await-in-loop -- one client at a time: never
    // overlap withClient scopes (AsyncLocalStorage), same posture as the scheduler.
    if (id === null) await run();
    else await withClient(clientRoot(id), run);
  }
}

// Delete one asset from data/media (C2). Confirm-gated + in-use-protected:
// refuses with needs_confirm (naming the using post(s)) when any plan post
// references it, unless confirm:true. The paired .jpg cover sibling is removed
// alongside the media. Mirrors deletePost's force posture: with confirm:true the
// plan rows are intentionally left dangling, not auto-rewritten.
export async function deleteAsset({ file, actor, confirm = false } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  let safe;
  try {
    safe = sanitizeAssetName(file);
  } catch (err) {
    return errorBody('invalid_input', err.message);
  }
  const RENDERS_DIR = rendersDir();
  const abs = path.join(RENDERS_DIR, safe);
  if (!fs.existsSync(abs)) {
    return errorBody('invalid_input', `no file named ${safe} in data/media`);
  }
  const sending = filesInFlightGuard(safe);
  if (sending) return sending;
  // In-use scan BEFORE the fs mutation (TOCTOU): resolveMediaPath returns null
  // once the file is gone, so this must precede the unlink.
  const hits = usingPosts(abs);
  if (hits.length && confirm !== true) {
    return errorBody('needs_confirm', `${safe} is used by ${hits.length} post(s) (${namePosts(hits)}); deleting it leaves those posts pointing at a missing render. Pass confirm: true to delete anyway.`, { usedBy: hits });
  }
  let coverRemoved = false;
  try {
    fs.unlinkSync(abs);
  } catch (err) {
    return errorBody('engine_failure', `could not delete the asset: ${err.message}`);
  }
  // Best-effort cover removal AFTER the media is gone - a failure here is a
  // partial state (media deleted, cover orphaned) reported honestly, never a
  // silent half-state.
  const cover = coverSibling(abs);
  let coverError = null;
  if (cover !== abs && fs.existsSync(cover)) {
    try {
      fs.unlinkSync(cover);
      coverRemoved = true;
    } catch (err) {
      coverError = err.message;
    }
  }
  appendActivity({ campaign: null, postId: null, platform: null, action: 'asset-delete', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  const result = { ok: true, deleted: { file: safe, cover: coverRemoved }, dir: RENDERS_DIR };
  if (coverError) result.partial = `media deleted but the cover sibling could not be removed: ${coverError}`;
  return result;
}

// Rename one asset within data/media (C2). sanitizeAssetName runs on BOTH names
// (reject traversal/leading-dot/bad-charset/disallowed-ext), the extension may
// not change (a rename never re-types the asset), the target must not already
// exist (never an overwrite, same posture as uploadAsset), and an in-use asset
// is confirm-gated (renaming breaks the post.file/path reference). The .jpg
// cover sibling is renamed to match - media first, then best-effort the cover.
export async function renameAsset({ file, toName, actor, confirm = false } = {}) {
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  let from;
  let to;
  try {
    from = sanitizeAssetName(file);
  } catch (err) {
    return errorBody('invalid_input', err.message);
  }
  try {
    to = sanitizeAssetName(toName);
  } catch (err) {
    return errorBody('invalid_input', err.message);
  }
  const fromExt = path.extname(from).toLowerCase();
  const toExt = path.extname(to).toLowerCase();
  if (fromExt !== toExt) {
    return errorBody('invalid_input', `rename cannot change the extension (${fromExt} -> ${toExt}); a rename never re-types the asset`);
  }
  if (from === to) {
    return errorBody('invalid_input', 'the new name is identical to the current one');
  }
  const RENDERS_DIR = rendersDir();
  const fromAbs = path.join(RENDERS_DIR, from);
  const toAbs = path.join(RENDERS_DIR, to);
  if (!fs.existsSync(fromAbs)) {
    return errorBody('invalid_input', `no file named ${from} in data/media`);
  }
  if (fs.existsSync(toAbs)) {
    return errorBody('invalid_input', `a file named ${to} already exists in data/media - rename or delete it first`);
  }
  const sending = filesInFlightGuard(from, to);
  if (sending) return sending;
  // In-use scan BEFORE the fs mutation (TOCTOU).
  const hits = usingPosts(fromAbs);
  if (hits.length && confirm !== true) {
    return errorBody('needs_confirm', `${from} is used by ${hits.length} post(s) (${namePosts(hits)}); renaming it breaks those posts' media reference. Pass confirm: true to rename anyway.`, { usedBy: hits });
  }
  try {
    fs.renameSync(fromAbs, toAbs);
  } catch (err) {
    return errorBody('engine_failure', `could not rename the asset: ${err.message}`);
  }
  // Best-effort cover rename AFTER the media is moved. A failure here is a
  // partial state (media renamed, cover stranded) reported honestly.
  let coverRenamed = false;
  let coverError = null;
  const fromCover = coverSibling(fromAbs);
  const toCover = coverSibling(toAbs);
  if (fromCover !== fromAbs && fs.existsSync(fromCover)) {
    if (fs.existsSync(toCover)) {
      coverError = `the cover sibling ${path.basename(toCover)} already exists; left ${path.basename(fromCover)} in place`;
    } else {
      try {
        fs.renameSync(fromCover, toCover);
        coverRenamed = true;
      } catch (err) {
        coverError = err.message;
      }
    }
  }
  appendActivity({ campaign: null, postId: null, platform: null, action: 'asset-rename', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim() });
  const result = { ok: true, renamed: { from, to, cover: coverRenamed }, dir: RENDERS_DIR };
  if (coverError) result.partial = `media renamed but the cover sibling was not moved: ${coverError}`;
  return result;
}

// --- The inbound-engagement (inbox) seam (spec 02, Pattern P6) --------------
// listComments (READ) + replyToComment (WRITE). Both resolve a post's minted
// object id and dispatch the lane's `comments`/`reply` engine verb (shared REST in
// lib/comments.mjs). Reads are pull-on-demand + transient - NEVER persisted into a
// plan (§H: plans carry no inbound data). A reply is operator-triggered and logged
// as a 'comment-reply' Activity entry so it lands in the Activity `inbox` chip; it
// is NOT a scheduled publish and never touches approval/publish-job state.
const COMMENTS_TIMEOUT_MS = 30_000;

// A lane kill switch (today: the Meta anti-ban pause) emits a CLEAN no-op envelope on
// a WRITE it refuses: { ok:true, paused:true, results:[{ ...ok:true, skipped:'lane_paused' }] }.
// envelope.ok is TRUE, so a naive check would badge the row "moderated"/"replied" while
// the comment is still live / the reply never sent (spec 06 review #3). This returns the
// skip reason (e.g. 'lane_paused') so replyToComment/moderateComment map it to a
// structured non-success + an honest ok:false Activity entry; a real success (an
// ok:true row with no `skipped`) returns null and flows through unchanged.
function laneSkipReason(envelope) {
  if (!envelope) return null;
  const row = Array.isArray(envelope.results)
    ? envelope.results.find((r) => r && (typeof r.skipped === 'string' || r.ok === false))
    : null;
  if (envelope.paused === true || row) {
    return (row && typeof row.skipped === 'string' && row.skipped)
      || (envelope.paused === true ? 'lane_paused' : 'lane_skipped');
  }
  return null;
}

// The comment-capable target a post published to: an explicit `platform` (else the
// first comment-capable target) that carries a minted object id. Returns null when
// the post reached no commentable lane (the panel shows the empty/not-applicable
// state). meta prefers the IG media id, falling back to the FB post/reel id.
// An explicit objectId (spec §5, optional) takes PRECEDENCE over resolving the id
// from the post's minted ids (the direct-object read path); the lane is still picked
// from `platform`/the post so the right engine is spawned.
function resolveCommentTarget(post, platform, objectId) {
  const platforms = post.platforms || [];
  const ids = post.ids || {};
  const candidates = platforms.filter((p) => COMMENT_PLATFORMS.includes(p));
  const explicit = platform && candidates.includes(platform) ? platform : null;
  let pick = explicit || candidates[0];
  if (!pick) return null;
  const lane = PLATFORM_LANE[pick];
  const given = typeof objectId === 'string' && objectId.trim() ? objectId.trim() : '';
  if (lane === 'meta') {
    // Issue #7: Instagram and Facebook are different Graph nodes. The target's platform is
    // the SIDE its object belongs to (it picks the comment fields and edges), never just the
    // first entry of post.platforms: an explicit platform reads only its own side, a given
    // objectId names its side, and otherwise the first side that has an id answers.
    if (given) return { lane, platform: explicit || metaPlatformOf(ids, given) || pick, objectId: given };
    if (explicit) {
      const id = metaObjectIdFor(ids, explicit);
      return id ? { lane, platform: explicit, objectId: id } : null;
    }
    for (const p of candidates.filter((c) => PLATFORM_LANE[c] === 'meta')) {
      const id = metaObjectIdFor(ids, p);
      if (id) return { lane, platform: p, objectId: id };
    }
    return null;
  }
  const resolved = given || ids[LANE_OBJECT_FIELD[lane]] || '';
  if (!resolved) return null;
  return { lane, platform: pick, objectId: String(resolved) };
}

// The engine's --platform hint for a meta target (which Graph node the object is), so a
// Facebook reel's plain video id is read and answered with the Facebook fields and edges.
function metaSideArgs(target) {
  return target && target.lane === 'meta' && target.platform ? ['--platform', target.platform] : [];
}

// Relationship-memory accretion on a READ (spec 49 R12): stamp each read item's author as an
// engager, and persist state.json ONLY when a stamp changed something. stampEngager is idempotent
// per (kind, ref), so re-reading a thread usually changes nothing, and rewriting the whole
// state.json synchronously on every comment / review read was a large share of what a burst of
// GETs cost the event loop (the 2026-10-13 stall). Callers wrap it in their own try/catch.
function accreteEngagersOnRead(lane, items, toStamp) {
  const state = loadState();
  const keys = [...new Set(items.map((it) => engagerKey(lane, it && it.author)).filter(Boolean))];
  const snap = (k) => JSON.stringify(state.engagers && typeof state.engagers === 'object' ? state.engagers[k] : undefined);
  const before = keys.map(snap);
  for (const it of items) stampEngager(state, toStamp(it));
  if (keys.some((k, i) => snap(k) !== before[i])) saveState();
}

// Read the comments on ONE posted post via the lane's `comments` verb. Always
// resolves ok:true for a REACHABLE state (populated / empty / needs-scope) so the
// Studio panel can render an honest affordance; a lookup/engine error is ok:false.
// Never persists anything.
// `known.post` is an internal seam for the comment sweep, which already walked the store to
// pick its targets: handing the post over skips a whole-store walk per target (incident
// 2026-10-24). It is not part of the tool/route args, and a post whose id does not match is
// ignored.
export async function listComments({ campaign, postId, platform, objectId } = {}, known = {}) {
  const idErr = requireIds(campaign, postId);
  if (idErr) return { ok: false, ...idErr };
  let post = known && known.post && known.post.id === postId ? known.post : null;
  if (!post) {
    const { campaign: c, manifestError } = findCampaign(campaign);
    if (manifestError) return { ok: false, ...errorBody('manifest_error', manifestError) };
    if (!c) return { ok: false, ...errorBody('unknown_campaign', `unknown campaign: ${campaign}`) };
    post = (c.posts || []).find((p) => p.id === postId);
    if (!post) return { ok: false, ...errorBody('unknown_post', `unknown post ${postId} in ${campaign}`) };
  }

  const target = resolveCommentTarget(post, typeof platform === 'string' ? platform : null, typeof objectId === 'string' ? objectId : null);
  if (!target) return { ok: true, items: [], platform: null, postId, empty: true, reason: 'no_commentable_target' };

  // Issue #7: a post that reached BOTH Instagram and Facebook has two meta objects with two
  // comment threads. Without an explicit platform/objectId both sides are read and merged,
  // so a comment on either side reaches the owner and the agent. Each comment carries its
  // own platform, which reply/moderate then route by.
  const sides = (!platform && !objectId && target.lane === 'meta') ? metaCommentSides(post) : [target];
  const reads = [];
  // known.extraArgs: engine flags the comment sweep adds (nostr --zap-provider); never from a caller.
  const extra = Array.isArray(known && known.extraArgs) ? known.extraArgs.filter((a) => typeof a === 'string') : [];
  for (const t of sides.length ? sides : [target]) reads.push({ target: t, res: await readCommentTarget(t, postId, extra) });
  if (reads.length === 1) {
    const { res } = reads[0];
    if (!res.ok || res.needsScope) return res;
    accreteCommentReads(target.lane, res.items);
    return res;
  }
  const good = reads.filter((r) => r.res.ok && !r.res.needsScope);
  const sources = Object.fromEntries(reads.map(({ target: t, res }) => [t.platform, res.ok && !res.needsScope
    ? { ok: true }
    : { ok: false, ...(res.needsScope ? { needsScope: true, scope: res.scope || null } : { error: res.error || res.message || 'read_failed' }) }]));
  // Every side failed: the first side's own failure shape, so a caller sees the same
  // ok:false / needsScope it would for a single read (never a false "zero comments").
  if (!good.length) return { ...reads[0].res, sources };
  const items = good.flatMap((r) => r.res.items)
    .sort((a, b) => (Date.parse(b && b.ts) || 0) - (Date.parse(a && a.ts) || 0));
  accreteCommentReads(target.lane, items);
  return { ok: true, items, platform: target.lane, targetPlatform: null, targetPlatforms: reads.map((r) => r.target.platform), sources, postId, ...(good.some((r) => r.res.truncated) ? { truncated: true } : {}), moderateActions: COMMENT_CAPABILITIES[target.lane]?.moderate || [], reactActions: COMMENT_CAPABILITIES[target.lane]?.react || [] };
}

// Every meta side of a post that has its own object id (instagram, facebook), in the
// post's platform order.
function metaCommentSides(post) {
  const ids = post.ids || {};
  return (post.platforms || [])
    .filter((p) => COMMENT_PLATFORMS.includes(p) && PLATFORM_LANE[p] === 'meta')
    .map((p) => ({ lane: 'meta', platform: p, objectId: metaObjectIdFor(ids, p) }))
    .filter((t) => t.objectId);
}

// Read ONE comment target through its lane engine. Returns the list_comments shape for that
// target (no engager accretion). Meta items are tagged with the side they came from.
async function readCommentTarget(target, postId, extraArgs = []) {
  const script = resolveEnginePath(target.lane, LANE_SCRIPT[target.lane]);
  const { envelope, err, stderrTail } = await execScript(script, ['comments', '--id', target.objectId, ...metaSideArgs(target), ...extraArgs, '--json', '--actor', 'inbox'], COMMENTS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'comments engine produced no envelope') };
  if (envelope.error === 'needs_scope') {
    return { ok: true, items: [], needsScope: true, scope: envelope.scope || null, platform: target.lane, targetPlatform: target.platform, postId };
  }
  if (!envelope.ok) {
    // A lane API failure (rate limit, deleted object, ...) is a REAL error, not an
    // empty thread - surface it as ok:false with a code + message so neither the MCP
    // caller nor the Studio panel mistakes "read failed" for "zero comments" (review
    // #1). code stays a known MCP error code so list_comments' toolError is valid.
    const msg = envelope.error || 'read_failed';
    return { ok: false, code: envelope.code === 'invalid_input' ? 'invalid_input' : 'engine_failure', error: msg, message: msg, items: [], platform: target.lane, targetPlatform: target.platform, postId };
  }
  // moderateActions (spec 06) + reactActions (spec 24) ride the read so the Studio
  // Comments panel renders EXACTLY the lane's supported moderation actions + reactions
  // (GUI honesty - it never offers an action/reaction the verb cannot perform). Both are
  // derived from the ONE capability table, so the panel can never drift from the engine.
  const raw = Array.isArray(envelope.items) ? envelope.items : [];
  // `own` marks our answers in the thread, by the identity stored for the lane.
  const items = raw.filter(Boolean).map((it) => ({ ...it, ...(target.lane === 'meta' ? { platform: it.platform || target.platform } : {}), ...(isOwnAuthor(target.lane, it) ? { own: true } : {}) }));
  // truncated: the lane read hit a paging cap (lib/comments.mjs READ_CAPS), so the sweep keeps
  // cached comments this shortened read did not see instead of dropping them as deleted.
  return { ok: true, items, platform: target.lane, targetPlatform: target.platform, postId, ...(envelope.truncated === true ? { truncated: true } : {}), moderateActions: COMMENT_CAPABILITIES[target.lane]?.moderate || [], reactActions: COMMENT_CAPABILITIES[target.lane]?.react || [] };
}

// Relationship-memory accretion (spec 49 R12): stamp each commenter as a 'they'-direction
// exchange at the SINGLE comment-read chokepoint, so BOTH the REST and MCP faces accrete
// from one place. Idempotent per (kind, ref) - re-reading the same thread never double-counts.
// Fully wrapped + non-throwing: a stamp failure must never break the comment read.
function accreteCommentReads(lane, items) {
  try {
    accreteEngagersOnRead(lane, items, (it) => ({
      lane, handle: it && it.author, kind: 'comment',
      ts: it && it.ts, ref: it && it.commentId, permalink: it && it.permalink,
      direction: 'they', excerpt: it && it.text,
    }));
  } catch { /* accretion never breaks a comment read */ }
}

// An answer engine that was stopped by its time limit, or that ended without saying what happened,
// may already have posted: the platform can have taken the text while the confirmation was still on
// its way. That is not a failure, and calling it one invites a second public answer, so it gets a
// code of its own. Only an engine that never started (err.code is then a name, not an exit number)
// has sent nothing for sure.
export function noReplyEnvelope(err, stderrTail, fallback) {
  const neverStarted = Boolean(err) && !err.killed && !err.signal && typeof err.code === 'string' && err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
  if (!neverStarted) return errorBody('reply_unconfirmed', 'the platform did not confirm the answer; it may already be public. Check the thread before sending it again, a retry can post it twice.');
  return errorBody('engine_failure', stderrTail || (err && err.message) || fallback);
}

// The answer is out. A log that cannot be written (a full disk) must not report it as failed: that
// would invite a second public answer.
function logSent(entry) {
  try { appendActivity(entry); } catch (err) { logLine('warn', `an answer went out but could not be logged: ${(err && err.message) || err}`); }
}

// What an answer engine's refusal means for the person who wrote the answer. A connection that
// broke while we waited says nothing about whether the platform took the text, so it is
// unconfirmed, not failed; a refused or unresolved connection never carried it and stays a
// failure. A comment that is gone gets its own code: trying again can never work.
// The engines on lib/comments.mjs say so themselves (code reply_unconfirmed); the others are read here.
const MAYBE_SENT = /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|EPIPE|socket hang up|other side closed|operation was aborted|fetch failed|terminated|returned no id|HTTP 5\d\d|\b(502|504)\b/i;
const NEVER_SENT = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|to renew access|token refresh failed|access token expired/i;
const COMMENT_GONE = /\b(404|410)\b|does not exist|not[ _]?found|no longer (exists|available)|(been|was) (deleted|removed)|DELETED_COMMENT/i;
export function answerRefusal(envelope, fallback = 'reply failed') {
  const text = String((envelope && envelope.error) || '');
  const code = envelope && envelope.code;
  if (code === 'target_gone') return errorBody('target_gone', text || fallback);
  if (code === 'reply_unconfirmed' || (MAYBE_SENT.test(text) && !NEVER_SENT.test(text))) return errorBody('reply_unconfirmed', `the connection broke before the platform confirmed the answer; it may already be public. Check the thread before sending it again. (${text.slice(0, 160)})`);
  if (NEVER_SENT.test(text)) return errorBody('engine_failure', text);
  if (COMMENT_GONE.test(text)) return errorBody('target_gone', text);
  return errorBody('engine_failure', text || fallback);
}

// Reply to one comment via the lane's `reply` verb. Operator-triggered, required
// actor (no empty/"unknown"), logged as a 'comment-reply' Activity entry. A missing
// scope degrades to not_configured (carrying the scope) so the UI can prompt to
// authorize; the reply is NOT a publish and touches no plan/approval state.
// B2 confirm gate (ux-audit 2026-08-04, dim 2 G7/I9): a comment reply posts PUBLIC
// text on the live thread immediately - unlike the Radar reply lane there is no
// approval fence, so a prompt-injected chat agent could publish unseen. Gated HERE
// (the shared twin behind the MCP tool AND POST /api/comments/reply, mirroring
// moderateComment) so both faces inherit it: actor 'owner' (the Studio Comments
// panel, app/src/lib/api.js ACTOR) stays one-click; ANY other actor must pass
// confirm:true or is refused fail-closed with needs_confirm, BEFORE campaign
// resolution (garbage input never leaks past the gate).
export async function replyToComment({ campaign, postId, commentId, text, platform, actor, confirm, author, again } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const who = actor.trim();
  if (who !== 'owner' && confirm !== true && !agentHasAll()) {
    return errorBody('needs_confirm', 'reply_to_comment posts public text to the live thread immediately; a non-owner actor must pass confirm: true (B2 comment-reply gate).');
  }
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  if (typeof commentId !== 'string' || !commentId.trim()) return errorBody('invalid_input', 'commentId is required');
  if (typeof text !== 'string' || !text.trim()) return errorBody('invalid_input', 'text is required (the reply body)');
  // Always-on humanizer gate on the outbound reply body.
  text = humanize(text, { locale: getContentLocale() }).text;

  const { campaign: c, manifestError } = findCampaign(campaign);
  if (manifestError) return errorBody('manifest_error', manifestError);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  const target = resolveCommentTarget(post, typeof platform === 'string' ? platform : null);
  if (!target) return errorBody('invalid_input', `${postId} has no comment-capable published target to reply on`);

  const script = resolveEnginePath(target.lane, LANE_SCRIPT[target.lane]);
  // Nobody gets two answers: lib/comment-watch.mjs sendOnce guards every face, and an answered
  // comment leaves "Replies to you" there, wherever the answer came from.
  const { commentKey, sendOnce } = await import('./comment-watch.mjs');
  return sendOnce({ key: commentKey({ lane: target.lane, postId, commentId: commentId.trim() }), text, actor: who, again: again === true }, async () => {
  const { envelope, err, stderrTail } = await execScript(
    script,
    ['reply', '--comment-id', commentId.trim(), '--text', text, '--id', target.objectId, ...metaSideArgs(target), '--only', postId, '--json', '--actor', who],
    COMMENTS_TIMEOUT_MS,
  );
  if (!envelope) {
    const refusal = noReplyEnvelope(err, stderrTail, 'reply engine produced no envelope');
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-reply', ok: false, errorCode: refusal.code, errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return refusal;
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-reply', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize comments on ${target.lane} to reply (scope: ${envelope.scope || 'unknown'})`, { scope: envelope.scope || null, needsScope: true, platform: target.lane });
  }
  if (!envelope.ok) {
    const refusal = answerRefusal(envelope);
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-reply', ok: false, errorCode: refusal.code === 'engine_failure' ? envelope.code || 'engine_failure' : refusal.code, errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return refusal;
  }
  // Kill-switch honesty (spec 06 review #3, shared with moderateComment): a paused lane
  // returns { ok:true, paused:true, skipped:'lane_paused' } - the reply never sent, so
  // map it to a structured non-success, never a false ok:true "reply sent" row.
  const replySkip = laneSkipReason(envelope);
  if (replySkip) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-reply', ok: false, errorCode: replySkip, errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `reply not sent - ${target.lane} is ${replySkip === 'lane_paused' ? 'paused' : 'unavailable'} (${replySkip})`, { error: replySkip, platform: target.lane, paused: envelope.paused === true });
  }
  const id = envelope.id || (envelope.results || []).find((r) => r.action === 'reply')?.id || null;
  logSent({ campaign, postId, platform: target.lane, action: 'comment-reply', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  // Relationship-memory accretion (spec 49 R12): a sent reply is a 'me'-direction exchange with
  // the person I replied TO (the comment's author, passed in by the caller). Keyed on the reply
  // TARGET's identity, so my side of the conversation accretes under the same person as their
  // comments. Wrapped + non-throwing: the reply already succeeded; a stamp failure must not turn
  // a sent reply into an error. Skipped when the caller carries no author (nothing to key on).
  if (author != null && String(author).trim()) {
    try {
      const state = loadState();
      stampEngager(state, {
        lane: target.lane, handle: author, kind: 'comment',
        ts: new Date().toISOString(), ref: commentId.trim(),
        direction: 'me', excerpt: text,
      });
      saveState();
    } catch { /* accretion never breaks a sent reply */ }
  }
  return { ok: true, id, platform: target.lane, postId, commentId: commentId.trim() };
  });
}

// Take one comment off "Replies to you" after something other than an answer. The act itself has
// already happened on the platform, so a list that cannot be written never turns it into an error.
async function settleComment({ lane, postId, commentId, reason, actor, answer = null }) {
  try {
    const { commentKey, resolveComment } = await import('./comment-watch.mjs');
    // Also when it is on no list yet: the next check must not bring it in as waiting.
    resolveComment({ key: commentKey({ lane, postId, commentId: String(commentId).trim() }), reason, actor, answer });
  } catch { /* the list is only a view of what waits */ }
}

// Moderate one comment via the lane's `moderate` verb (spec 06, Pattern P3/P4).
// Operator-triggered, required actor, logged as a 'comment-moderate' Activity entry
// (feeds the spec-02 inbox chip). It is NOT a publish and touches no plan/approval
// state. GUI-honesty pre-guard: the lane must actually support the action
// (COMMENT_CAPABILITIES - the SAME table that drives the panel overflow), so a
// tiktok/nostr post or an out-of-set action returns a structured unsupported_action
// WITHOUT spawning an engine that lacks the verb. A missing scope degrades to
// not_configured (carrying the scope) so the UI can prompt to authorize.
export async function moderateComment({ campaign, postId, commentId, platform, action, actor, confirm } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  if (typeof commentId !== 'string' || !commentId.trim()) return errorBody('invalid_input', 'commentId is required');
  const act = typeof action === 'string' ? action.trim() : '';
  if (!MODERATE_ACTIONS.includes(act)) return errorBody('invalid_input', `action must be one of ${MODERATE_ACTIONS.join(', ')}`);
  // Confirm-gate the content-SUPPRESSING actions on BOTH faces (spec 06 review #1/#4).
  // moderateComment is the shared twin behind moderate_comment (MCP) AND POST
  // /api/comments/moderate (REST), so gating HERE means a bare `curl` can no longer
  // silently delete/hide/remove/spam a live comment - it returns needs_confirm (HTTP 428
  // on the route via ERROR_STATUS, matching publish_due_run). Restorative approve/unhide/
  // hold execute without confirm - they restore, never suppress.
  if (DESTRUCTIVE_MODERATE_ACTIONS.includes(act) && confirm !== true) {
    return errorBody('needs_confirm', `moderate '${act}' suppresses a live comment - pass confirm: true.`);
  }
  const who = actor.trim();

  const { campaign: c, manifestError } = findCampaign(campaign);
  if (manifestError) return errorBody('manifest_error', manifestError);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  const target = resolveCommentTarget(post, typeof platform === 'string' ? platform : null);
  if (!target) return errorBody('invalid_input', `${postId} has no comment-capable published target to moderate`);
  // GUI-honesty pre-guard: never spawn an engine for an action the lane can't do.
  const supported = COMMENT_CAPABILITIES[target.lane]?.moderate || [];
  if (!supported.includes(act)) {
    return errorBody('invalid_input', `${target.lane} does not support moderate '${act}'`, { error: 'unsupported_action', lane: target.lane });
  }

  const script = resolveEnginePath(target.lane, LANE_SCRIPT[target.lane]);
  const { envelope, err, stderrTail } = await execScript(
    script,
    ['moderate', '--comment-id', commentId.trim(), '--action', act, '--id', target.objectId, ...metaSideArgs(target), '--only', postId, '--json', '--actor', who],
    COMMENTS_TIMEOUT_MS,
  );
  if (!envelope) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'moderate engine produced no envelope');
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize comments on ${target.lane} to moderate (scope: ${envelope.scope || 'unknown'})`, { scope: envelope.scope || null, needsScope: true, platform: target.lane });
  }
  if (envelope.error === 'unsupported_action') {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: false, errorCode: 'unsupported_action', errorMessage: null, lateMin: null, actor: who });
    return errorBody('invalid_input', `${target.lane} does not support moderate '${act}'`, { error: 'unsupported_action', lane: target.lane });
  }
  if (!envelope.ok) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: false, errorCode: envelope.code || 'engine_failure', errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', envelope.error || 'moderate failed');
  }
  // Kill-switch honesty (spec 06 review #3): a paused lane returns { ok:true,
  // paused:true, skipped:'lane_paused' } - the comment is STILL LIVE, so this is NOT a
  // success. Map it to a structured non-success the GUI badges as not-applied, with an
  // honest ok:false Activity entry (never a false ok:true "moderated" row).
  const skip = laneSkipReason(envelope);
  if (skip) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: false, errorCode: skip, errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `${target.lane} moderation not applied - the lane is ${skip === 'lane_paused' ? 'paused' : 'unavailable'} (${skip}); the comment is still live`, { error: skip, lane: target.lane, paused: envelope.paused === true });
  }
  const id = envelope.id || (envelope.results || []).find((r) => r.action === 'moderate')?.id || null;
  appendActivity({ campaign, postId, platform: target.lane, action: 'comment-moderate', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  // Hidden or taken down: nobody waits under it any more. The text of a deleted one is not kept.
  if (DESTRUCTIVE_MODERATE_ACTIONS.includes(act)) await settleComment({ lane: target.lane, postId, commentId, reason: act === 'delete' ? 'deleted' : 'hidden', actor: who });
  return { ok: true, id, platform: target.lane, postId, commentId: commentId.trim(), action: act };
}

// React to one comment/mention via the lane's `react` verb (spec 24, Pattern P3/P4).
// Operator-triggered, required actor, logged as a 'comment-react' Activity entry (feeds
// the spec-02 inbox chip). It is NOT a publish (touches no plan/approval/publish-job
// state) and NOT destructive: react is idempotent (a repeat same reaction is the same
// end state) and un-react (remove:true) restores, so there is no confirm gate - unlike
// moderateComment. GUI-honesty pre-guard: the lane must actually support the reaction
// (COMMENT_CAPABILITIES.react - the SAME table that drives the panel), so a meta/reddit
// post or an out-of-set reaction returns a structured unsupported_reaction WITHOUT
// spawning an engine that lacks it. A missing scope degrades to not_configured (carrying
// the scope) so the UI can prompt to authorize; a paused lane maps to a structured
// non-success (never a false "reacted") for defence-in-depth parity with reply/moderate.
export async function reactToPost({ campaign, postId, commentId, objectId, platform, reaction, emoji, remove, actor, authorPubkey } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  const cid = typeof commentId === 'string' && commentId.trim() ? commentId.trim()
    : (typeof objectId === 'string' && objectId.trim() ? objectId.trim() : '');
  if (!cid) return errorBody('invalid_input', 'commentId (or objectId) is required');
  const react = typeof reaction === 'string' ? reaction.trim() : '';
  if (!REACT_ACTIONS.includes(react)) return errorBody('invalid_input', `reaction must be one of ${REACT_ACTIONS.join(', ')}`);
  const who = actor.trim();

  const { campaign: c, manifestError } = findCampaign(campaign);
  if (manifestError) return errorBody('manifest_error', manifestError);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  const target = resolveCommentTarget(post, typeof platform === 'string' ? platform : null);
  if (!target) return errorBody('invalid_input', `${postId} has no comment-capable published target to react on`);
  // GUI-honesty pre-guard: never spawn an engine for a reaction the lane can't do.
  const supported = COMMENT_CAPABILITIES[target.lane]?.react || [];
  if (!supported.includes(react)) {
    return errorBody('invalid_input', `${target.lane} does not support react '${react}'`, { error: 'unsupported_reaction', lane: target.lane });
  }
  // nostr reactions are NIP-25 kind-7 events that MUST tag the reacted-to note's author (the
  // 'p' tag). The Studio threads it from the spec-02 read (author = e.pubkey); absent a valid
  // pubkey degrade to an honest structured non-success rather than sign a malformed event
  // (spec 24 review #2). Other lanes ignore authorPubkey, so it is only enforced here.
  const pubkey = typeof authorPubkey === 'string' ? authorPubkey.trim() : '';
  if (target.lane === 'nostr' && !/^[0-9a-f]{64}$/i.test(pubkey)) {
    return errorBody('invalid_input', `${target.lane} react needs the comment author pubkey (authorPubkey) for the NIP-25 p tag`, { error: 'needs_author', lane: target.lane });
  }

  const removeFlag = remove === true;
  const script = resolveEnginePath(target.lane, LANE_SCRIPT[target.lane]);
  const cliArgs = ['react', '--comment-id', cid, '--reaction', react, '--id', target.objectId, '--only', postId, '--json', '--actor', who];
  if (typeof emoji === 'string' && emoji.trim()) cliArgs.push('--emoji', emoji.trim());
  // Thread the author pubkey ONLY to the nostr engine (the sole lane whose react needs it).
  if (target.lane === 'nostr' && pubkey) cliArgs.push('--pubkey', pubkey);
  if (removeFlag) cliArgs.push('--remove');
  const { envelope, err, stderrTail } = await execScript(script, cliArgs, COMMENTS_TIMEOUT_MS);
  if (!envelope) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'react engine produced no envelope');
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize reactions on ${target.lane} to react (scope: ${envelope.scope || 'unknown'})`, { scope: envelope.scope || null, needsScope: true, platform: target.lane });
  }
  if (envelope.error === 'unsupported_reaction') {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: false, errorCode: 'unsupported_reaction', errorMessage: null, lateMin: null, actor: who });
    return errorBody('invalid_input', `${target.lane} does not support react '${react}'`, { error: 'unsupported_reaction', lane: target.lane });
  }
  if (!envelope.ok) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: false, errorCode: envelope.code || 'engine_failure', errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', envelope.error || 'react failed');
  }
  // Kill-switch honesty (shared with reply/moderate, spec 06 review #3): a paused lane
  // returns { ok:true, paused:true, skipped:'lane_paused' } - the reaction never landed,
  // so map it to a structured non-success + an honest ok:false Activity entry. No react
  // lane is in META_WRITE_COMMANDS today, so this is defence-in-depth, not a live path.
  const skip = laneSkipReason(envelope);
  if (skip) {
    appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: false, errorCode: skip, errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `${target.lane} reaction not applied - the lane is ${skip === 'lane_paused' ? 'paused' : 'unavailable'} (${skip})`, { error: skip, lane: target.lane, paused: envelope.paused === true });
  }
  const id = envelope.id || (envelope.results || []).find((r) => r.action === 'react')?.id || null;
  appendActivity({ campaign, postId, platform: target.lane, action: 'comment-react', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  // Only when the owner says that a like is answer enough (posting.commentWatch.likeAnswers).
  if (!removeFlag && getPosting().commentWatch?.likeAnswers === true) await settleComment({ lane: target.lane, postId, commentId: cid, reason: 'liked', actor: who });
  return { ok: true, id, platform: target.lane, postId, commentId: cid, reaction: react, removed: removeFlag };
}

// Inbound-reply round-trip (spec 23, Pattern P6/P8): the operator answers ONE inbound
// X Activity event from the Studio inbox - the paired WRITE of list_inbound_events.
// The event comes from the LOCAL inbound-event store (state.inboundEvents, per-client
// via activeRoot(), the same store reconcileInboundEvents merges into); we find it by
// eventId and ROUTE by its type: mention/comment -> a tweet reply (X's mention-
// exemption reaches the mentioner), message -> a DM to the sender, reaction/follow ->
// NOT repliable (a FINAL skip - there is no thread to answer). For X we spawn the
// x-social `reply`/`dm` verb (a FRESH spawn - X is NOT a comment lane, so this does not
// reuse the reply_to_comment argv); the engine threads the vaulted token and returns
// { ok, id } or a mapped code (needs_scope/credits/target_gone) which we surface in the
// shared error envelope so the inbox prompts to authorize / top up / stop retrying a
// gone target. B2 confirm gate (shared with replyToComment): this posts PUBLIC text /
// a DM immediately with no approval fence, so actor 'owner' (the Studio inbox) is
// one-click while ANY other actor must pass confirm:true or is refused fail-closed.
const INBOUND_REPLY_TIMEOUT_MS = 120_000;
const INBOUND_REPLY_CODES = new Set(['needs_scope', 'credits', 'target_gone', 'invalid_input']);
export async function replyToInboundEvent({ actor, eventId, text, confirm, clientId, again } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const who = actor.trim();
  if (who !== 'owner' && confirm !== true && !agentHasAll()) {
    return errorBody('needs_confirm', 'reply_to_inbound_event posts public text / a DM immediately; a non-owner actor must pass confirm: true (B2 inbound-reply gate).');
  }
  if (typeof eventId !== 'string' || !eventId.trim()) return errorBody('invalid_input', 'eventId is required (from list_inbound_events events[].eventId)');
  if (typeof text !== 'string' || !text.trim()) return errorBody('invalid_input', 'text is required (the reply body)');

  // Find the event in the local per-client store (loadState resolves under activeRoot(),
  // the same access reconcileInboundEvents uses). A store miss is not_found, never a
  // blind spawn against an unknown target.
  let event = null;
  try {
    const state = loadState();
    const store = Array.isArray(state.inboundEvents) ? state.inboundEvents : [];
    event = store.find((e) => e && e.eventId === eventId) || null;
  } catch { event = null; }
  if (!event) return errorBody('not_found', `no inbound event ${eventId} in the local inbox store`);

  // Route by type. reaction/follow carry no thread to answer - a structured, final skip.
  const type = event.type;
  if (type === 'reaction' || type === 'follow') {
    return errorBody('not_repliable', `a ${type} event has no thread to answer (only mention/comment/message are repliable)`);
  }
  if (type !== 'mention' && type !== 'comment' && type !== 'message') {
    return errorBody('not_repliable', `event type '${type}' is not repliable`);
  }
  // This seam wires the X lane (spec 23 is the X Activity round-trip); other platforms
  // answer through their own reply_to_comment path, never this DM/tweet-reply engine.
  const platform = event.platform;
  if (platform && platform !== 'x') {
    return errorBody('not_configured', `inbound reply via this seam is wired for x only (got ${platform}); use reply_to_comment for that lane`);
  }

  // Always-on humanizer gate on the outbound body (shared with replyToComment).
  text = humanize(text, { locale: getContentLocale() }).text;

  const script = resolveEnginePath('x', 'scripts/x-social.mjs');
  let argv;
  let action;
  if (type === 'message') {
    // DM the sender: event.author.id is the X user id the message came from.
    const recipient = event.author && typeof event.author.id === 'string' ? event.author.id.trim() : '';
    if (!recipient) return errorBody('invalid_input', `inbound event ${eventId} carries no author id to DM`);
    argv = ['dm', '--recipient', recipient, '--text', text, '--json', '--actor', who];
    action = 'inbound-dm';
  } else {
    // Reply to the tweet: event.externalPostId is the tweet id to reply to.
    const replyTo = typeof event.externalPostId === 'string' ? event.externalPostId.trim() : '';
    if (!replyTo) return errorBody('invalid_input', `inbound event ${eventId} carries no externalPostId to reply to`);
    argv = ['reply', '--reply-to', replyTo, '--text', text, '--json', '--actor', who];
    action = 'inbound-reply';
  }

  const { commentKey, sendOnce } = await import('./comment-watch.mjs');
  return sendOnce({ key: commentKey({ lane: 'x', commentId: eventId }), text, actor: who, again: again === true }, async () => {
  const { envelope, err, stderrTail } = await execScript(script, argv, INBOUND_REPLY_TIMEOUT_MS);
  if (!envelope) {
    const refusal = noReplyEnvelope(err, stderrTail, 'inbound reply engine produced no envelope');
    appendActivity({ campaign: null, postId: event.postId || null, platform: 'x', action, ok: false, errorCode: refusal.code, errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return refusal;
  }
  if (!envelope.ok) {
    // The engine's code (needs_scope/credits/target_gone/invalid_input) rides through
    // verbatim so the inbox surfaces the right remediation; anything else is engine_failure.
    const code = INBOUND_REPLY_CODES.has(envelope.code) ? envelope.code : answerRefusal(envelope).code;
    appendActivity({ campaign: null, postId: event.postId || null, platform: 'x', action, ok: false, errorCode: code, errorMessage: String(envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody(code, envelope.error || 'inbound reply failed', code === 'needs_scope' ? { needsScope: true, platform: 'x' } : {});
  }
  const id = envelope.id || (envelope.results || []).find((r) => r && (r.action === 'reply' || r.action === 'dm'))?.id || null;
  logSent({ campaign: null, postId: event.postId || null, platform: 'x', action, ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  return { ok: true, id, platform: event.platform, eventId };
  });
}

// Nostr zaps (spec 20, Pattern P4 write - the MONEY path). WRITE: send a Lightning
// zap (real sats via NWC) to a PUBLISHED nostr note, the paired lib twin of the
// send_zap MCP tool + POST /api/plans/:campaign/posts/:postId/zap. execScripts the
// nostr engine's `zap` verb (--plan --only so it resolves the post's minted
// nostrEventId). CONFIRM-GATED here (like the tool layer) because it spends money;
// requireActor. DELIBERATELY LOCAL-ONLY - never wired into CLOUD_LANES/buildPublishJob
// (operator-initiated, not a scheduled publish; approval fences untouched). Degrades
// honestly: no NWC wallet -> not_configured (scope nwc); a wallet reject/timeout ->
// engine_failure, with NOTHING double-charged (the engine pays in a single attempt,
// no retry). Logged as a 'zap' Activity entry.
//
// The outer execFile budget is DELIBERATELY WIDER than the engine's own pre-pay budget
// (ZAP_ENGINE_BUDGET_DEFAULT_MS ~90s in scripts/nostr-social.mjs) plus its 30s NWC wait,
// so the engine ALWAYS returns a structured result BEFORE this SIGTERMs the child. The
// engine only publishes the pay request when enough of its budget remains to await the
// wallet, so a SIGTERM here can only ever land in the pre-publish phase (no payment) -
// closing the timeout-mid-payment double-charge window. A published-but-unconfirmed pay
// surfaces as payment_status_unknown (below), never a retry-inviting engine_failure.
const ZAP_TIMEOUT_MS = 130_000;
export async function sendZap({ campaign, postId, amount, comment, confirm, actor, clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  // Real money: fail closed unless the caller explicitly confirmed (the Studio modal
  // submit is that confirmation; an MCP agent must pass confirm:true).
  if (confirm !== true) {
    return errorBody('needs_confirm', 'send_zap spends REAL sats from the connected Lightning wallet - pass confirm: true (and only on the owner\'s explicit instruction).');
  }
  const sats = Number(amount);
  if (!Number.isInteger(sats) || sats <= 0) return errorBody('invalid_input', 'amount must be a positive whole number of sats');
  const trimmedComment = typeof comment === 'string' ? comment.trim() : '';
  if (trimmedComment.length > 280) return errorBody('invalid_input', 'comment must be 280 chars or fewer');
  const who = actor.trim();

  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) return errorBody('manifest_error', manifestError);
  const c = campaigns.find((x) => x.id === campaign);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
  if (!(post.platforms || []).includes('nostr')) return errorBody('invalid_input', `${postId} is not a nostr post`);
  // The normalized DTO carries the minted id at post.ids.nostrEventId - a note must
  // have published before it can be zapped (you cannot zap a note that does not exist).
  if (!post.ids?.nostrEventId) return errorBody('invalid_input', `${postId} has no published nostr note yet - it must publish before it can be zapped`);

  const argv = ['zap', '--plan', found.absPlan, '--only', postId, '--amount', String(sats)];
  if (trimmedComment) argv.push('--comment', trimmedComment);
  argv.push('--json', '--actor', who);
  const script = resolveEnginePath('nostr', 'scripts/nostr-social.mjs');
  const { envelope, err, stderrTail } = await execScript(script, argv, ZAP_TIMEOUT_MS);
  if (!envelope) {
    appendActivity({ campaign, postId, platform: 'nostr', action: 'zap', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'zap engine produced no envelope');
  }
  if (envelope.error === 'not_configured') {
    appendActivity({ campaign, postId, platform: 'nostr', action: 'zap', ok: false, errorCode: 'not_configured', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', 'connect a Lightning wallet (NWC) on nostr to send zaps', { scope: 'nwc', needsScope: true, platform: 'nostr' });
  }
  if (envelope.error === 'invalid_input') return errorBody('invalid_input', 'amount must be a positive whole number of sats');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'zap') : null;
  if (!row) {
    appendActivity({ campaign, postId, platform: 'nostr', action: 'zap', ok: false, errorCode: 'engine_failure', errorMessage: null, lateMin: null, actor: who });
    return errorBody('engine_failure', envelope.error || 'zap produced no result row');
  }
  if (row.ok === false) {
    // payment_status_unknown is DISTINCT from engine_failure: the pay request WAS
    // published but no confirmed response arrived, so the wallet MAY have settled. Pass
    // it through (with its operator-facing "check your wallet before retrying" message)
    // so the modal warns instead of inviting a blind retry that could double-charge.
    const code = row.errorCode === 'payment_status_unknown' ? 'payment_status_unknown' : 'engine_failure';
    appendActivity({ campaign, postId, platform: 'nostr', action: 'zap', ok: false, errorCode: code, errorMessage: (row.errorMessage || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody(code, row.errorMessage || 'zap failed');
  }
  appendActivity({ campaign, postId, platform: 'nostr', action: 'zap', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  return { ok: true, id: row.id || null, platform: 'nostr', postId, sats: row.metrics?.sats ?? sats };
}

// GBP reviews (spec 03, Pattern P6 engagement + P4). listReviews (READ) reads the
// location's reviews via the gbp `reviews` verb (NOT post-scoped - reviews are about
// the location, so no campaign/postId), DIFFS them against the seen-id set persisted in
// state.json (gbpReviews.seen[] - reviews NEVER enter a plan file, only state, mirroring
// how metrics live in state), and logs each NEW review as a 'review-received' Activity
// entry so it lands in the Activity inbox chip. Always resolves ok:true for a REACHABLE
// state (populated / empty / needs-scope); a genuine read failure is ok:false (never a
// false-empty { ok:true, items:[] } - a failed read must not read as "zero reviews").
const REVIEWS_TIMEOUT_MS = 30_000;

function seenReviewIds() {
  const st = loadState();
  const seen = st.gbpReviews && Array.isArray(st.gbpReviews.seen) ? st.gbpReviews.seen : [];
  return new Set(seen.map(String));
}
function persistSeenReviewIds(ids) {
  const st = loadState();
  st.gbpReviews = st.gbpReviews || {};
  // Cap so the seen list can never grow unbounded (mirrors the ACTIVITY_CAP intent).
  st.gbpReviews.seen = [...new Set(ids.map(String))].slice(-2000);
  saveState();
}

export async function listReviews({ limit } = {}) {
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const { envelope, err, stderrTail } = await execScript(script, ['reviews', '--json', '--actor', 'inbox'], REVIEWS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'reviews engine produced no envelope') };
  if (envelope.error === 'needs_scope') {
    return { ok: true, items: [], needsScope: true, scope: envelope.scope || 'business.manage', detail: envelope.detail || null, platform: 'gbp', averageRating: null, totalReviewCount: null };
  }
  if (!envelope.ok) {
    // A lane API failure (403/404/quota) is a REAL error, not an empty list - surface it
    // as ok:false so neither the MCP caller nor the Studio mistakes "read failed" for
    // "zero reviews" (the flair-read honesty rule). PRESERVE the engine's own code where
    // it is a stable class: not_configured (the GBP account/location ids are unset) is
    // "the lane is NOT connected", NOT a read failure - the Studio renders that as SILENCE
    // (no red alert), mirroring the spec-06 paused-lane honesty fix. invalid_input stays a
    // known MCP code too; everything else is a genuine engine_failure.
    const msg = envelope.error || envelope.errorMessage || 'read_failed';
    const code = envelope.code === 'not_configured' ? 'not_configured'
      : envelope.code === 'invalid_input' ? 'invalid_input'
      : 'engine_failure';
    return { ok: false, code, error: msg, message: msg, items: [], platform: 'gbp' };
  }
  const row = (envelope.results || []).find((r) => r && r.action === 'reviews') || {};
  const items = Array.isArray(row.items) ? row.items : [];
  // Diff + log NEW reviews as inbound Activity entries. The entry carries the review's
  // own fields (reviewId/rating/author/text/reply) so the inbox row renders + replies
  // without a second read. Seen ids live in state.json (never a plan file).
  const seen = seenReviewIds();
  const candidates = items.filter((it) => it.commentId && !seen.has(String(it.commentId)));
  if (candidates.length) {
    // Re-read the seen-set immediately before the append+persist. A concurrent Studio poll
    // + MCP call can each diff against a stale set (the read above sits behind an awaited
    // execScript, so the two can interleave); re-reading here, then appending + persisting
    // with NO await in between, means a second caller sees the first caller's persist and
    // skips the dup - appendActivity/persistSeenReviewIds are synchronous and share the one
    // in-process state cache, so re-read -> append -> persist runs without yielding the
    // event loop (effectively atomic per process). Audit-row dedup only - keep it simple.
    const seenNow = seenReviewIds();
    const fresh = candidates.filter((it) => !seenNow.has(String(it.commentId)));
    for (const it of fresh) {
      appendActivity({
        campaign: null, postId: null, platform: 'gbp', action: 'review-received',
        ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: 'inbox',
        reviewId: String(it.commentId), rating: it.rating ?? null,
        author: it.author || null, text: it.text || '', reply: it.reply || null,
      });
    }
    if (fresh.length) persistSeenReviewIds([...seenNow, ...fresh.map((it) => String(it.commentId))]);
  }
  // Relationship-memory accretion (spec 49 R12): stamp each reviewer as a 'they'-direction
  // 'review' exchange carrying its star rating, so a returning reviewer's history (and rating
  // trend) accretes under the same person as their comments. Idempotent per (kind, reviewId).
  // Wrapped + non-throwing: a stamp failure must never break the review read.
  try {
    accreteEngagersOnRead('gbp', items, (it) => ({
      lane: 'gbp', handle: it && it.author, kind: 'review',
      ts: it && it.ts, ref: it && it.commentId, permalink: it && it.permalink,
      direction: 'they', excerpt: it && it.text, rating: it && it.rating,
    }));
  } catch { /* accretion never breaks a review read */ }
  const capped = Number.isInteger(limit) && limit > 0 ? items.slice(0, limit) : items;
  return { ok: true, items: capped, averageRating: row.averageRating ?? null, totalReviewCount: row.totalReviewCount ?? null, platform: 'gbp' };
}

// replyToReview (WRITE): upsert/remove the OWNER reply on one review via the gbp
// `reply-to-review` verb. Operator-triggered, required actor (no empty/"unknown"),
// logged as a 'review-reply' Activity entry. A review reply is reversible (edit/
// remove) but still PUBLIC text posted immediately, so it carries the same B2
// confirm gate as replyToComment (ux-audit 2026-08-04, dim 2 G7/I9), gated HERE so
// the MCP tool AND POST /api/reviews/reply inherit it together: actor 'owner' (the
// Studio Reviews panel) stays one-click; any other actor must pass confirm:true or
// is refused fail-closed with needs_confirm. A missing scope degrades to
// not_configured (carrying the scope) so the UI can prompt to authorize; an empty text
// removes the reply; over-length -> invalid_input; a stale id -> review_missing (mapped
// to invalid_input carrying the finer error, since review_missing is not an MCP code).
export async function replyToReview({ reviewId, text, actor, confirm, again } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const who = actor.trim();
  if (who !== 'owner' && confirm !== true && !agentHasAll()) {
    return errorBody('needs_confirm', 'reply_to_review posts a public owner reply immediately; a non-owner actor must pass confirm: true (B2 comment-reply gate).');
  }
  if (typeof reviewId !== 'string' || !reviewId.trim()) return errorBody('invalid_input', 'reviewId is required (the full review resource name)');
  // Always-on humanizer gate on the outbound owner reply (empty text still removes the reply).
  const body = humanize(typeof text === 'string' ? text : '', { locale: getContentLocale() }).text;
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const argv = ['reply-to-review', '--review-id', reviewId.trim(), '--json', '--actor', who];
  if (body.trim()) argv.push('--text', body);
  else argv.push('--delete');
  const send = async () => {
  const { envelope, err, stderrTail } = await execScript(script, argv, REVIEWS_TIMEOUT_MS);
  if (!envelope) {
    const refusal = noReplyEnvelope(err, stderrTail, 'reply-to-review engine produced no envelope');
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'review-reply', ok: false, errorCode: refusal.code, errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return refusal;
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'review-reply', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize Business Profile on gbp to reply (scope: ${envelope.scope || 'business.manage'})`, { scope: envelope.scope || null, needsScope: true, platform: 'gbp' });
  }
  if (!envelope.ok) {
    const missing = envelope.code === 'review_missing';
    const code = (envelope.code === 'invalid_input' || missing) ? 'invalid_input' : answerRefusal(envelope).code;
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'review-reply', ok: false, errorCode: envelope.code || 'engine_failure', errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody(code, envelope.error || 'reply failed', missing ? { error: 'review_missing' } : undefined);
  }
  const id = (envelope.results || []).find((r) => r.action === 'reply-to-review')?.id || reviewId.trim();
  logSent({ campaign: null, postId: null, platform: 'gbp', action: 'review-reply', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who, reviewId: reviewId.trim() });
  return { ok: true, id, platform: 'gbp', reviewId: reviewId.trim() };
  };
  // Taking an answer back is no answer: the review is not settled by it.
  if (!body.trim()) return send();
  const { commentKey, sendOnce } = await import('./comment-watch.mjs');
  return sendOnce({ key: commentKey({ lane: 'gbp', commentId: reviewId.trim() }), text: body, actor: who, again: again === true, replaces: true }, send);
}

// GBP location media gallery + attributes (spec 19, account management, Pattern P3 + P4).
// FOUR faces: listGbpMedia/getGbpAttributes (READ) + gbpMediaAdd/gbpAttributesSet (WRITE).
// Location-scoped (not post-scoped - no campaign/postId), mirroring listReviews/replyToReview
// (spec 03). A FAILED read is ok:false (never a false-empty { ok:true, items:[] }); an
// ungranted project (the Business Profile API pending Google approval) resolves ok:true +
// needsScope on a READ (the honest "reachable, not yet authorized" state) and not_configured
// (carrying the scope) on a WRITE - same convention listReviews/replyToReview already use.
// Spec 19 review, MINOR-5: this ONE child covers refresh + startUpload + the whole
// raw byte upload (fs.readFileSync's WHOLE FILE, unstreamed) + media.create for
// media-add --file - 30s is enough for a photo but SIGKILLs a modest video on a
// slow uplink. Raised to match PLAYLIST_WRITE_TIMEOUT_MS (:3036), the analogous
// single-child-does-everything write. (Streaming fs.readFileSync instead of
// buffering the whole file is a follow-up, not done here.)
const GBP_ASSETS_TIMEOUT_MS = 60_000;

// Spec 19 review, NIT-8: pageSize/pageToken were accepted here but no caller (the
// REST route, the MCP tool) ever threads them through - dead params. Removed; the
// engine's own media-list still supports --page-size/--page-token for a future
// caller that needs them.
export async function listGbpMedia() {
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const argv = ['media-list', '--json', '--actor', 'inbox'];
  const { envelope, err, stderrTail } = await execScript(script, argv, GBP_ASSETS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'media-list engine produced no envelope') };
  if (envelope.error === 'needs_scope') {
    return { ok: true, items: [], needsScope: true, scope: envelope.scope || 'business.manage', detail: envelope.detail || null, platform: 'gbp' };
  }
  if (!envelope.ok) {
    const msg = envelope.error || envelope.errorMessage || 'read_failed';
    const code = envelope.code === 'not_configured' ? 'not_configured' : envelope.code === 'invalid_input' ? 'invalid_input' : 'engine_failure';
    return { ok: false, code, error: msg, message: msg, items: [], platform: 'gbp' };
  }
  const row = (envelope.results || []).find((r) => r && r.action === 'media-list') || {};
  const items = Array.isArray(row.items) ? row.items : [];
  return { ok: true, items, platform: 'gbp' };
}

export async function getGbpAttributes() {
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const { envelope, err, stderrTail } = await execScript(script, ['attributes-get', '--json', '--actor', 'inbox'], GBP_ASSETS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'attributes-get engine produced no envelope') };
  if (envelope.error === 'needs_scope') {
    return { ok: true, items: [], needsScope: true, scope: envelope.scope || 'business.manage', detail: envelope.detail || null, platform: 'gbp' };
  }
  if (!envelope.ok) {
    const msg = envelope.error || envelope.errorMessage || 'read_failed';
    const code = envelope.code === 'not_configured' ? 'not_configured' : envelope.code === 'invalid_input' ? 'invalid_input' : 'engine_failure';
    return { ok: false, code, error: msg, message: msg, items: [], platform: 'gbp' };
  }
  const row = (envelope.results || []).find((r) => r && r.action === 'attributes-get') || {};
  const items = Array.isArray(row.items) ? row.items : [];
  return { ok: true, items, platform: 'gbp' };
}

// gbpMediaAdd (WRITE): add a photo/video to the location gallery, either by public
// sourceUrl OR a client-root-relative local filePath (exactly one, category required).
// Low-risk + additive (no confirm gate). Logged as a 'gbp-media-add' Activity entry.
export async function gbpMediaAdd({ sourceUrl, filePath, category, format, actor } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const hasUrl = typeof sourceUrl === 'string' && sourceUrl.trim();
  const hasFile = typeof filePath === 'string' && filePath.trim();
  if (!hasUrl && !hasFile) return errorBody('invalid_input', 'pass exactly one of sourceUrl (public http(s) URL) or filePath (client-root-relative path)');
  if (hasUrl && hasFile) return errorBody('invalid_input', 'pass sourceUrl OR filePath, not both');
  if (typeof category !== 'string' || !category.trim()) return errorBody('invalid_input', 'category is required');
  const who = actor.trim();
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const argv = ['media-add', '--category', category.trim(), '--json', '--actor', who];
  if (hasUrl) argv.push('--source-url', sourceUrl.trim());
  else argv.push('--file', filePath.trim());
  if (typeof format === 'string' && format.trim()) argv.push('--format', format.trim());
  const { envelope, err, stderrTail } = await execScript(script, argv, GBP_ASSETS_TIMEOUT_MS);
  if (!envelope) {
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-media-add', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'media-add engine produced no envelope');
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-media-add', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize Business Profile on gbp to add media (scope: ${envelope.scope || 'business.manage'})`, { scope: envelope.scope || null, needsScope: true, platform: 'gbp' });
  }
  if (!envelope.ok) {
    const code = envelope.code === 'invalid_input' ? 'invalid_input' : 'engine_failure';
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-media-add', ok: false, errorCode: envelope.code || 'engine_failure', errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody(code, envelope.error || 'media-add failed');
  }
  const row = (envelope.results || []).find((r) => r && r.action === 'media-add');
  appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-media-add', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  return { ok: true, id: row?.id || null, googleUrl: row?.googleUrl || null, platform: 'gbp' };
}

// gbpAttributesSet (WRITE): upsert one location attribute (PATCH is idempotent - the
// same attribute+value is the same end state). Logged as a 'gbp-attributes-set' Activity
// entry.
export async function gbpAttributesSet({ attribute, value, actor } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof attribute !== 'string' || !attribute.trim()) return errorBody('invalid_input', 'attribute is required (e.g. attributes/has_wifi, from gbp_attributes_get items[].id)');
  if (value === undefined || value === null) return errorBody('invalid_input', 'value is required');
  const who = actor.trim();
  const script = resolveEnginePath('gbp', 'scripts/gbp-social.mjs');
  const argv = ['attributes-set', '--attribute', attribute.trim(), '--value', String(value), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, GBP_ASSETS_TIMEOUT_MS);
  if (!envelope) {
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-attributes-set', ok: false, errorCode: 'engine_failure', errorMessage: (stderrTail || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody('engine_failure', stderrTail || (err && err.message) || 'attributes-set engine produced no envelope');
  }
  if (envelope.error === 'needs_scope') {
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-attributes-set', ok: false, errorCode: 'needs_scope', errorMessage: null, lateMin: null, actor: who });
    return errorBody('not_configured', `authorize Business Profile on gbp to update attributes (scope: ${envelope.scope || 'business.manage'})`, { scope: envelope.scope || null, needsScope: true, platform: 'gbp' });
  }
  if (!envelope.ok) {
    const code = envelope.code === 'invalid_input' ? 'invalid_input' : 'engine_failure';
    appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-attributes-set', ok: false, errorCode: envelope.code || 'engine_failure', errorMessage: (envelope.error || '').slice(0, 200), lateMin: null, actor: who });
    return errorBody(code, envelope.error || 'attributes-set failed');
  }
  const row = (envelope.results || []).find((r) => r && r.action === 'attributes-set');
  appendActivity({ campaign: null, postId: null, platform: 'gbp', action: 'gbp-attributes-set', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: who });
  return { ok: true, id: row?.id || attribute.trim(), platform: 'gbp' };
}

// Connected-account discovery (spec 22, Pattern P4-read). Read WHO one connected lane
// authenticates as + WHICH assets (pages/channels/boards/locations) it can manage, by
// spawning that lane's `discover` verb (shared shape in lib/discovery.mjs). Pull-on-
// demand + transient - NEVER persisted (discovery reads identity, never a post). The
// only WRITE a pick triggers flows through the EXISTING config_set path (Setup's
// IdentifierFields), not here. Always resolves ok:true for a REACHABLE state
// (populated / empty / needs-scope / auth-error) so the Studio card renders an honest
// affordance; only an unsupported platform / engine crash is ok:false.
const DISCOVER_TIMEOUT_MS = 30_000;

export async function connectDiscover({ platform, clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const lane = String(platform || '').trim().toLowerCase();
  if (!DISCOVER_LANES.includes(lane)) {
    return { ok: false, ...errorBody('invalid_input', `discover is not available for '${platform}' (lanes: ${DISCOVER_LANES.join(', ')})`) };
  }
  // The lane's asset NOUN (channel/board/location/…) travels on every reachable state
  // so the Studio copy reads per-lane ("no manageable boards yet") even when the asset
  // list is empty. Sourced from the ONE server map (DISCOVER_ASSET_KIND), not duplicated.
  const assetKind = DISCOVER_ASSET_KIND[lane] || null;
  const script = resolveEnginePath(lane, DISCOVER_SCRIPT[lane]);
  const { envelope, err, stderrTail } = await execScript(script, ['discover', '--json', '--actor', 'discover'], DISCOVER_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'discover engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'discover') : null;
  // No discover row: the engine ran but emitted nothing usable (older top-level merge
  // shape or a hard fail) - degrade to an honest reachable state, never ok:false.
  if (!row) {
    if (envelope.error === 'needs_scope') return { ok: true, platform: lane, connected: true, assetKind, needsScope: true, scope: envelope.scope || null, identity: null, assets: [], selected: {} };
    return { ok: true, platform: lane, connected: false, assetKind, error: 'auth_error', identity: null, assets: [], selected: {} };
  }
  if (row.ok === false) {
    if (row.error === 'needs_scope') return { ok: true, platform: lane, connected: true, assetKind, needsScope: true, scope: row.scope || null, identity: row.identity || null, assets: [], selected: row.selected || {} };
    return { ok: true, platform: lane, connected: false, assetKind, error: row.error || 'auth_error', message: row.message || null, identity: null, assets: [], selected: {} };
  }
  // Spec 37 (review fix #1): reddit discover carries the account warmth - persist it
  // server-side, in-process, so it survives the scheduler's state rewrites (no subprocess
  // clobber). Discover fires when Setup opens after connect, so this is the connect-time refresh.
  if (lane === 'reddit' && row.warmth) persistRedditWarmth(row.warmth);
  return { ok: true, platform: lane, connected: true, assetKind, identity: row.identity || null, assets: Array.isArray(row.assets) ? row.assets : [], selected: row.selected || {} };
}

// The Radar (beta) listening seam (spec 32, Pattern P4-read + P9). runRadarScan runs
// the project's saved queries against each source's `radar` search verb (via
// lib/radar.mjs#runLaneRadar - mock short-circuit today, spec-33 live engines
// tomorrow), SCORES each hit with the zero-dep intent scorer, DEDUPES by
// source+externalId, PRUNES the retention window, and PERSISTS the scored feed to
// state.radar (state.json, per-client via activeRoot - NEVER config/plans, the
// volatile feed contract). listRadar reads that cached feed back with client-side
// filters. Both are BETA + fail-closed: posting.radar.enabled===false ⇒ inert (no
// scan, empty feed). Per-source errors/needs-scope are NON-FATAL (one throttled
// source never aborts the others - spec 32 §2). Never throws (P9).

// The state.radar cache, always the full { signals, seen, lastScan, sources } shape even
// on a fresh state.json so callers never see an undefined feed. `seen` is the dismissed-
// signal ledger ({ source, externalId, at }); `sources` is the LAST scan's per-source
// status ({ <source>:{ ok }|{ ok:false, error, scope } }) persisted so the panel renders
// the rate-limit/needs-scope notes after a reload (review #9), not just live in-component.
// Mutated in place + saved by the scan; read (never mutated) by the list.
function radarState() {
  const state = loadState();
  state.radar = state.radar && typeof state.radar === 'object' ? state.radar : {};
  if (!Array.isArray(state.radar.signals)) state.radar.signals = [];
  if (!Array.isArray(state.radar.seen)) state.radar.seen = [];
  // Per-signal steering (2026-09-25): { [queryId]: { less:[Example], more:[Example] } }, the
  // owner's "less/more like this" examples (lib/radar.mjs addFeedback). STATE, like seen.
  if (!state.radar.feedback || typeof state.radar.feedback !== 'object' || Array.isArray(state.radar.feedback)) state.radar.feedback = {};
  // Muted authors and domains (relevance plan 2026-09-30): { authors:[{ value, at, by }],
  // domains:[{ value, at, by }] }. STATE, like feedback, so a mute never races a config ifRev.
  // The engine-lane pre-filter (lib/radar-prefilter.mjs isMuted) drops their posts.
  if (!state.radar.muted || typeof state.radar.muted !== 'object' || Array.isArray(state.radar.muted)) state.radar.muted = {};
  if (!Array.isArray(state.radar.muted.authors)) state.radar.muted.authors = [];
  if (!Array.isArray(state.radar.muted.domains)) state.radar.muted.domains = [];
  // The learning loop (lib/radar-tuner.mjs, relevance plan 1d/1e). queryStats: per-search
  // precision counters { shown, less, done, drafted, replied, skipped, since, tunedAt?, lessAtTune?, skippedAtTune? }.
  // lessLog: the "not relevant" taps of the last 60 days ({ source, externalId, queryId, author,
  // domain, at }), what the auto-mute counts. tuneLog: every tuner change with its before/after,
  // so each undoes. tuneProposals: broadening changes waiting for the owner.
  if (!state.radar.queryStats || typeof state.radar.queryStats !== 'object' || Array.isArray(state.radar.queryStats)) state.radar.queryStats = {};
  if (!Array.isArray(state.radar.lessLog)) state.radar.lessLog = [];
  if (!Array.isArray(state.radar.ignored)) state.radar.ignored = [];
  if (!Array.isArray(state.radar.tuneLog)) state.radar.tuneLog = [];
  if (!Array.isArray(state.radar.tuneProposals)) state.radar.tuneProposals = [];
  // R5 piece 2 (dim-2 G2/N1): the copy-posted ledger ({ source, externalId, postedUrl?,
  // at, actor }) - the `seen`-ledger pattern applied to copy-draft lanes. A copy-draft /
  // karma post-idea has no engine publish path, so this is the ONLY durable record that
  // the operator posted it by hand; it must outlive the signal's presence in the volatile
  // cache, so listRadar can join it (-> signal.copyPosted) even after a re-scan.
  if (!Array.isArray(state.radar.copyPosted)) state.radar.copyPosted = [];
  if (!('lastScan' in state.radar)) state.radar.lastScan = null;
  if (!state.radar.sources || typeof state.radar.sources !== 'object') state.radar.sources = {};
  // Spec 35 GEO: the comparison-page backlog (derived from signals) + the LLM-footprint
  // append log (agent-reported results). Always the full shape so callers never see undefined.
  if (!state.radar.geo || typeof state.radar.geo !== 'object') state.radar.geo = {};
  if (!Array.isArray(state.radar.geo.comparisonBacklog)) state.radar.geo.comparisonBacklog = [];
  if (!Array.isArray(state.radar.geo.footprint)) state.radar.geo.footprint = [];
  // The declined-backlog ledger ({ key, at }) - the seen-ledger pattern applied to GEO
  // backlog entries (G8): comparisonBacklog() filters these at every derivation.
  if (!Array.isArray(state.radar.geo.dismissedBacklog)) state.radar.geo.dismissedBacklog = [];
  // Spec 41: the agent research jobs. STATE, not config - the volatile-feed contract. Capped,
  // newest first. This is what makes "Scan now" answerable: without it the operator presses a
  // button and has no way to know whether anything is happening, which was the whole complaint.
  if (!Array.isArray(state.radar.jobs)) state.radar.jobs = [];
  return state;
}

// The active client's standing per-source rows (state.radar.sources), read-only. The capability
// helpers take it so a lane searched read-only through RSS (row mode:'rss') never claims a reply
// path (lib/radar.mjs effectiveRadarCapabilities). Fail-soft: a state hiccup reads as no rows,
// which is the unchanged capability table.
function radarSourceRows() {
  try {
    const r = loadState().radar;
    return r && r.sources && typeof r.sources === 'object' ? r.sources : {};
  } catch { return {}; }
}

// Re-score cached engine signals the current scorer has never seen (lib/radar.mjs
// rescoreStaleSignals: agent scores untouched, idempotent via scorerVersion). Called on every
// path that reads or merges the feed, so a scorer fix cleans the live feed on the next read with
// no hand edit of state.json - and so a merge never lets a stale inflated score win the
// best-score-wins dedupe against a fresh, honestly scored copy of the same thread.
// Mutates state.radar.signals in place; returns true when anything changed (caller saves).
function healRadarScores(state, radar) {
  const r = radar && typeof radar === 'object' ? radar : {};
  const { signals, changed } = rescoreStaleSignals(state.radar.signals, Array.isArray(r.queries) ? r.queries : [], {
    competitorsDefault: Array.isArray(r.competitorsDefault) ? r.competitorsDefault : [],
    ambiguousTerms: Array.isArray(r.ambiguousTerms) ? r.ambiguousTerms : [],
    now: Date.now(),
  });
  if (!changed) return false;
  state.radar.signals = signals;
  return true;
}

// The state.engage store (spec 50 §7.3), the radarState() pattern applied to auto-engage.
// STATE, not config: the action list, the open asks, the community-rule cache, the themes,
// the push record, the per-lane runtime and the daily counters are all volatile, per-client
// and rewritten by the pacer - exactly the reason state.radar's feed is not in config.json.
// It lives in the SAME per-client state.json as state.radar (same atomic writer, same
// withClient binding), so a decision written on a signal and the action row it produced can
// never land in two different files.
//
//  queue       Action rows (§3.1): { id, signalKey, lane, kind, payload, status, waitingOn,
//              releaseAt, graceUntil, attempts, rung, result, askId }. Pruned 30 days after
//              a terminal status.
//  asks        Ask rows - what the "Needs you" strip renders. Pruned 90 days after resolution.
//  communities `${lane} ${community}` -> CommunityRule { rule:none|disclose|noAutomation, ... },
//              so a community that bans automation is skipped without opening Chrome again.
//  themes      clustered topics an original post may be enqueued from (D10).
//  pushes      { askId, channel, sentAt } - the ledger that makes "one push per ask per
//              channel" true across restarts, not just within one run.
//  lanes       lane -> LaneRuntime: what the platform is ACTUALLY doing (usable, reason,
//              handleSeen, pausedUntil), deliberately separate from the owner's intent in
//              config (engage.lanes[lane].enabled) so no control ever has an undefined middle.
//  counters    `${lane} ${kind} ${YYYY-MM-DD}` -> n, in the client's local date: the daily
//              cap accounting. Incremented on `done` only.
//
// Always the FULL shape, even on a fresh state.json, so no caller ever branches on undefined
// (a missing counters map would read as "nothing posted today" at exactly the wrong moment).
// Mutated in place by the caller, then persisted with the shared saveState().
export function engageState() {
  const state = loadState();
  state.engage = state.engage && typeof state.engage === 'object' && !Array.isArray(state.engage) ? state.engage : {};
  for (const k of ['queue', 'asks', 'themes', 'pushes']) {
    if (!Array.isArray(state.engage[k])) state.engage[k] = [];
  }
  for (const k of ['communities', 'lanes', 'counters']) {
    if (!state.engage[k] || typeof state.engage[k] !== 'object' || Array.isArray(state.engage[k])) state.engage[k] = {};
  }
  if (typeof state.engage.lastTriageRunId !== 'string') state.engage.lastTriageRunId = '';
  return state;
}

const RADAR_JOB_CAP = 20;

// Stage 4: roots with a research pipeline in flight. Between per-source lane spawns the
// agent-runner's `running` map is momentarily empty (one child exits before the next starts),
// but the job is NOT done - so isJobRunning() alone would let a concurrent scan slip into that
// gap and start a second row. This in-memory flag spans the WHOLE pipeline. Per-process, so a
// daemon restart clears it (a genuinely orphaned running row is settled by listRadar stale repair).
const activePipelines = new Set();
// Read-only view for the agent fix job (lib/agent-fix.mjs): a radar pipeline sits between two
// spawns with no child running, and a fix spawned into that gap would make the next radar spawn
// refuse with job_running. The fix job asks first, exactly like the radar scopes above do.
export const radarPipelineActive = (root = activeRoot()) => activePipelines.has(root);

// Find this client's RUNNING job. There is at most one (lib/agent-runner.mjs refuses a second
// at the spawn chokepoint), which is what makes the ingest attribution below sound.
function runningRadarJob(state) {
  return (state.radar.jobs || []).find((j) => j.state === 'running') || null;
}

// The enabled queries to run: a single one by id, else every enabled query. A query
// missing `enabled` counts as enabled (opt-out, not opt-in, once Radar itself is on).
// Cadence is no longer per-query (it is the global posting.radar.dailyEnabled switch), so both
// the daily sweep and a manual scan run the SAME set: every enabled query. The daily arming
// lives in radar-sweep.mjs (dailyEnabled + dueDailyAt); this only selects what to scan.
function radarQueriesToRun(radar, queryId) {
  const all = Array.isArray(radar.queries) ? radar.queries : [];
  const enabled = all.filter((q) => q && q.enabled !== false);
  if (queryId) return enabled.filter((q) => q && q.id === queryId);
  return enabled;
}

export async function runRadarScan({ clientId, queryId, cadence } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  void cadence; // deprecated: per-query cadence retired; still accepted so an older caller never errors
  const posting = getPosting();
  const radar = posting.radar || {};
  // Beta gate / fail-closed default: Radar off ⇒ inert, no scan, no engine spawn.
  if (radar.enabled !== true) {
    const st = radarState().radar;
    return { ok: true, enabled: false, items: [], sources: st.sources || {}, lastScan: st.lastScan, scanned: 0 };
  }
  const queries = radarQueriesToRun(radar, typeof queryId === 'string' && queryId.trim() ? queryId.trim() : null);
  const competitorsDefault = Array.isArray(radar.competitorsDefault) ? radar.competitorsDefault : [];
  // Keywords that are also everyday words (lib/radar.mjs isAmbiguousKeyword): they anchor only on
  // an exact case match, so "bLink" stops anchoring every post that says "blink".
  const ambiguousTerms = Array.isArray(radar.ambiguousTerms) ? radar.ambiguousTerms : [];
  const now = Date.now();
  const fresh = [];
  const sources = {}; // source -> { ok } | { ok:false, error, scope? } (non-fatal per-source status)
  // The engine-lane pre-filters (lib/radar-prefilter.mjs, relevance plan 2026-09-30 1a). Every
  // drop is tallied per reason and returned, so an audit can tell which rule removed what.
  // `known` counts candidates already in the feed and judged (skipped, never re-judged).
  const dropped = { ...emptyDropTally(), excluded: 0, stale: 0 };
  let known = 0;
  const cache = radarState(); // the cached state object: read the mutes + the stored feed up front
  const muted = cache.radar.muted;
  const stored = new Map((cache.radar.signals || []).map((s) => [signalKey(s), s]));
  const dismissed = new Set((cache.radar.seen || []).map(signalKey));
  // Near-duplicates collapse against what is already stored too, not only within this scan.
  const fingerprints = new Map();
  for (const s of cache.radar.signals || []) { const fp = textFingerprint(s && s.text); if (fp && !fingerprints.has(fp)) fingerprints.set(fp, signalKey(s)); }
  const ownHandles = Array.isArray(radar.ownHandles) ? radar.ownHandles : [];
  // The Bluesky login identifier is a handle unless it is an e-mail address (it may be either).
  const blueskyHandles = [readEnv('BLUESKY_HANDLE'), readEnv('BLUESKY_IDENTIFIER')].filter((h) => h && !String(h).includes('@'));
  const preCtx = {
    blockedDomains: Array.isArray(radar.blockedDomains) ? radar.blockedDomains : [],
    muted,
    // Own posts: the Mastodon env identity (isOwnAuthor), the connected Bluesky handle, and the
    // explicit posting.radar.ownHandles for lanes pendpost holds no identity for (HN, Reddit).
    isOwn: (s) => isOwnAuthor(s.source, { author: s.author }) || isOwnHandle(s, [...ownHandles, ...(s.source === 'bluesky' ? blueskyHandles : [])]),
    fingerprints,
    competitorsDefault,
    ambiguousTerms,
    // Radar 2.0 step 3: a watched author (posting.radar.watchlist) or a post from one of the owner's
    // X lists is a topic anchor, like a watched community: the owner picked these people.
    isWatched: (s) => isWatchedAuthor(s, radar.watchlist) || (s.source === 'x' && /^x-list:/.test(String(s.community || ''))),
    // The brand's own names (the client's display name + its brand-mention keywords): a "Show HN"
    // thread naming one is the brand's own launch, not a foreign one (foreign_launch_thread).
    brandNames: [
      radarBrandContext().brand,
      ...(Array.isArray(radar.queries) ? radar.queries : []).filter((q) => q && q.mention === true).flatMap((q) => (Array.isArray(q.keywords) ? q.keywords : [])),
    ].filter((n) => typeof n === 'string' && n.trim() && n.trim().toLowerCase() !== 'default'),
  };
  const candidates = []; // { signal (regex-scored), query } awaiting the judge
  // The default fan-out for a query with no sources[] is the SAME derived set the agent brief
  // and the Studio strips read (effectiveRadarSources: Setup-card flags, then
  // posting.skippedPlatforms), narrowed to the searchable engines - not a blanket
  // RADAR_SOURCES. That blanket is how a skipped lane (bluesky, live client) was searched on
  // every scan and parked a standing not_connected row. Connection state is irrelevant for
  // the searchable lanes (their default is ON), so no accountStatus() read here.
  const defaultLanes = effectiveRadarSources(radar, () => false, posting.skippedPlatforms);
  let rssPacer = null; // the read-only Reddit RSS budget for THIS scan, made on first use
  // Radar 2.0 step 3: the optional engines (radarOptionalLanes). The X engine search is metered:
  // the month's posts read live in state.radar.xReads, and a lane whose budget cannot start a page
  // reports `paused` (cap reached) and is skipped, never an error. The watchlist's from: queries and
  // the owner's X lists ride the FIRST x run of a scan only, so N queries never read them N times.
  const xEngine = xSearchActive(radar, { skippedPlatforms: posting.skippedPlatforms });
  const xCap = radarXSettings(radar).monthlyReadCap;
  const xMonth = xReadsThisMonth(cache.radar.xReads, now);
  const xScan = { posts: 0, requests: 0 };
  let xExtrasSent = false;
  for (const query of queries) {
    const wanted = [...radarQueryLanes(query, defaultLanes), ...radarOptionalLanes(query, radar, { xEngine })];
    for (const source of wanted) {
      // D7 (audit 2026-08-31): forward the CONFIGURED lookback to the engine so a lane with
      // fixed search windows (reddit's `t`) can size its query to it, instead of hardcoding
      // a week while withinLookback below enforces something else. Only a configured value
      // is forwarded - engines keep their historical defaults otherwise.
      let laneQuery = Number.isFinite(Number(radar.lookbackDays)) && Number(radar.lookbackDays) > 0
        ? { ...query, lookbackDays: Number(radar.lookbackDays) }
        : query;
      // The feed engine's private-host allowlist comes from the owner-only config, never the query.
      if (source === 'feed') laneQuery = { ...laneQuery, feedAllowPrivate: Array.isArray(radar.feedAllowPrivate) ? radar.feedAllowPrivate : [] };
      if (source === 'x') {
        const used = xMonth.posts + xScan.posts;
        const left = Math.max(0, xCap - used);
        if (left < X_SEARCH_MIN_PAGE) {
          if (!sources.x || sources.x.ok !== true) sources.x = { ok: false, error: 'paused', reason: 'read_cap', scope: null, detail: `X monthly read cap reached (${used} of ${xCap} posts this month)`, reads: { month: used, cap: xCap } };
          continue;
        }
        laneQuery = { ...laneQuery, readBudget: left };
        if (!xExtrasSent) {
          xExtrasSent = true;
          laneQuery = { ...laneQuery, watchHandles: watchedHandles(radar.watchlist, 'x'), xLists: radarXSettings(radar).lists };
        }
      }
      let res = await runLaneRadar(source, laneQuery, { optional: RADAR_OPTIONAL_ENGINES.includes(source) });
      if (source === 'x' && res && res.reads && typeof res.reads === 'object') {
        xScan.posts += Math.max(0, Number(res.reads.posts) || 0);
        xScan.requests += Math.max(0, Number(res.reads.requests) || 0);
      }
      // An UNCONNECTED reddit lane (never configured: not_connected, not a refused credential)
      // searches read-only through Reddit's public search feeds instead (lib/radar-reddit-rss.mjs),
      // under ONE pacer per scan: >= 10s between requests, at most 12 per client scan, a 429 or
      // 403 stops the lane for the rest of the scan. Its rows say mode:'rss', which keeps the lane
      // on the copy-paste path (no reply, no followup). A connected lane never gets here. The
      // query-level lane choice above already applied the skip rules (a query naming reddit wins
      // over posting.skippedPlatforms). Never in mock mode: a mock scan makes no network call.
      if (source === 'reddit' && res && res.error === 'not_connected' && resolveMode('reddit') !== 'mock') {
        rssPacer = rssPacer || createRedditRssPacer();
        res = await searchRedditRss(laneQuery, { pacer: rssPacer });
      }
      const mode = res && res.mode ? { mode: res.mode } : {};
      if (!res || res.ok !== true) {
        // Non-fatal (spec 32 §2): record the throttle/needs-scope so the panel shows an
        // inline per-source note, but keep scanning the other sources. A later ok result
        // for the same source in another query wins (a real hit beats a stale error).
        if (!sources[source] || sources[source].ok !== true) {
          sources[source] = { ok: false, error: (res && res.error) || 'engine_failure', ...(res && res.scope ? { scope: res.scope } : { scope: RADAR_SOURCE_SCOPE[source] || null }), ...(res && res.detail ? { detail: res.detail } : {}), ...(res && res.retryAfter != null && res.mode ? { retryAfter: res.retryAfter } : {}), ...(res && res.degraded === true ? { degraded: true } : {}), ...mode };
        }
        continue;
      }
      // D6/D8 (audit 2026-08-31): a HALF-failed lane (items collected, then a sub-search
      // degraded - reddit's per-subreddit loop, mastodon's keyword-vs-hashtag split) used
      // to read as plain ok, masking a failing credential for as long as any other
      // sub-search still yielded. The ok result now carries the degrade; record it as the
      // per-source status (partial:true - items DID ingest) unless a clean ok already
      // stands. A later clean ok for the same source still wins (real health beats a
      // stale error - the same rule as the failure branch above).
      if (res.degrade && typeof res.degrade === 'object') {
        if (!sources[source] || sources[source].ok !== true) {
          sources[source] = {
            ok: false,
            partial: true,
            error: res.degrade.error || 'engine_failure',
            scope: res.degrade.scope || RADAR_SOURCE_SCOPE[source] || null,
            ...(res.degrade.retryAfter != null ? { retryAfter: res.degrade.retryAfter } : {}),
            ...(res.degrade.detail ? { detail: res.degrade.detail } : {}),
            ...(res.degrade.degraded === true ? { degraded: true } : {}),
            ...mode,
          };
        }
      } else {
        sources[source] = { ok: true, ...mode };
      }
      for (const raw of res.items || []) {
        // Honor excludeKeywords (review #6): a signal whose text matches an excluded
        // keyword never enters the feed - dropped here BEFORE scoring/dedupe.
        if (isExcluded(raw.text, query)) { dropped.excluded += 1; continue; }
        // Honor the lookback window (posting.radar.lookbackDays, default 7): a thread older
        // than it never enters the feed, so a 7-year-old question can never surface looking
        // "found 3 hours ago". Undated is kept (fail-open) and flagged in the card - see
        // withinLookback. Applied here, BEFORE scoring/dedupe, exactly like excludeKeywords.
        if (!withinLookback(raw.ts, radar.lookbackDays, now)) { dropped.stale += 1; continue; }
        // Already in the feed and already decided (judged, curated or scored before the judge
        // existed): leave the stored copy alone. Re-judging it would spend a model call to
        // repeat a verdict, and a fresh regex copy could out-score (and so replace) the judged
        // one in mergeSignals' best-score-wins. Only an UNJUDGED stored copy gets another try.
        // A dismissed thread (the owner's, or a judge drop) is decided too: mergeSignals would
        // discard it anyway, so it must not cost a judge call first.
        const prev = stored.get(signalKey(raw));
        if ((prev && prev.unjudged !== true) || dismissed.has(signalKey(raw))) { known += 1; continue; }
        // The deterministic pre-filters: own account, mutes, bots, relays, language, the phrase
        // gate (no anchor = drop on the engine lanes), near-duplicates.
        const reason = engineDropReason(raw, query, preCtx);
        if (reason) { dropped[reason] += 1; continue; }
        candidates.push({ signal: scoreInto(raw, query, { competitorsDefault, ambiguousTerms, now }), query });
      }
    }
  }
  // The RSS lane's scan-level truth on its row: how many requests this scan spent and how many
  // searches the budget (or a stop) left out. A stop part-way through (a 429 after earlier queries
  // yielded) must not hide behind an earlier clean ok: the row turns partial, like any half-failed
  // lane, and the items already collected still ingest.
  if (rssPacer && sources.reddit) {
    const stop = rssPacer.stopped;
    const tally = { requests: rssPacer.used, ...(rssPacer.skipped ? { skipped: rssPacer.skipped } : {}) };
    sources.reddit = stop && sources.reddit.ok === true
      ? { ok: false, partial: true, error: stop.error, scope: RADAR_SOURCE_SCOPE.reddit || null, ...(stop.retryAfter != null ? { retryAfter: stop.retryAfter } : {}), ...(stop.detail ? { detail: stop.detail } : {}), ...(stop.degraded ? { degraded: true } : {}), mode: 'rss', ...tally }
      : { ...sources.reddit, ...tally };
  }

  // The AI relevance judge (lib/radar-judge.mjs, plan 1b). A brand-mention query is exempt: a
  // mention of the brand is always relevant. Everything else is read by the judge; a kept
  // candidate takes the judge's score through scoreInto's agentScore slot, a dropped one is filed
  // in state.radar.seen with its reason so no later scan brings it back. FAIL-CLOSED: when the
  // judge cannot run (no agent provider, another agent job holds this client's lock, error,
  // timeout), the unjudged candidates are capped below the medium tier and flagged, and the
  // judge status says "not judged". A thinner feed is the lesser harm; the feed's whole problem
  // was false positives.
  const toJudge = candidates.filter((c) => c.query.mention !== true);
  for (const c of candidates) if (c.query.mention === true) fresh.push(c.signal);
  const seenAdds = [];
  const judge = { at: new Date(now).toISOString(), status: toJudge.length ? 'not_judged' : 'idle', candidates: toJudge.length, judged: 0, kept: 0, dropped: 0, unjudged: 0, byReason: {} };
  if (toJudge.length) {
    const provider = (radar.agent || {}).provider || '';
    let verdicts = new Array(toJudge.length).fill(null);
    if (!provider) {
      judge.error = 'no_provider';
    } else if (isJobRunning() || activePipelines.has(activeRoot())) {
      // The one-job-per-client lock: never run beside an agent scan. Checked here as well as at
      // runAgentJob's chokepoint, so the status names the reason instead of a spawn refusal.
      judge.error = 'job_running';
    } else {
      const res = await judgeCandidates({
        client: { provider, brand: radar.brand || null, clientId: alsClientId(), feedback: cache.radar.feedback || {}, now },
        queries: radar.queries,
        candidates: toJudge.map((c) => c.signal),
      });
      verdicts = res.verdicts;
      judge.judged = res.judged;
      judge.batches = res.batches;
      if (res.errors.length) { judge.error = res.errors[0].error; if (res.errors[0].detail) judge.detail = String(res.errors[0].detail).slice(0, 300); }
      judge.status = res.judged === toJudge.length ? 'judged' : (res.judged ? 'partial' : 'not_judged');
    }
    const keptKeys = new Set();
    const droppedHere = [];
    toJudge.forEach((c, i) => {
      const v = verdicts[i];
      // Radar 2.0 step 2: the ENGINE derives the action from the structured verdict. A kept
      // candidate whose author is a vendor, a competitor or a bot is a drop all the same (the
      // live case: coaches advertising themselves, kept and scored 42-48 "reply").
      const roleDrop = v && v.keep && RADAR_DROP_ROLES.includes(v.authorRole);
      if (v && v.keep && !roleDrop) {
        keptKeys.add(signalKey(c.signal));
        // Re-scored from the signal minus its engine stamp: an agent score carries no scorerVersion.
        const { scorerVersion: _engineStamp, ...base } = c.signal;
        const scored = scoreInto(base, c.query, { competitorsDefault, ambiguousTerms, now, agentScore: v.score });
        fresh.push({ ...withClassification(scored, v, { by: 'judge', scoreAction: scored.suggestedAction }), judged: true, ...(v.reason ? { reason: v.reason } : {}) });
        judge.kept += 1;
      } else if (roleDrop) {
        droppedHere.push({ signal: c.signal, v: { ...v, reasonCode: RADAR_ROLE_DROP_CODE[v.authorRole] } });
      } else if (v) {
        droppedHere.push({ signal: c.signal, v });
      } else {
        const capped = Math.min(c.signal.intentScore, RADAR_UNJUDGED_CAP);
        fresh.push({ ...c.signal, intentScore: capped, suggestedAction: capped === c.signal.intentScore ? c.signal.suggestedAction : suggestAction(capped, new Set(c.signal.intentTags)), unjudged: true });
        judge.unjudged += 1;
      }
    });
    // A thread one query's verdict drops but another's keeps stays (the keep wins).
    const at = new Date(now).toISOString();
    for (const { signal, v } of droppedHere) {
      const k = signalKey(signal);
      if (keptKeys.has(k)) continue;
      judge.dropped += 1;
      judge.byReason[v.reasonCode] = (judge.byReason[v.reasonCode] || 0) + 1;
      if (!seenAdds.some((e) => signalKey(e) === k)) seenAdds.push({ source: signal.source, externalId: signal.externalId, at, by: 'judge', reason: v.reasonCode });
    }
  }

  // Merge (dedupe by source+externalId with BEST-score-wins, drop dismissed `seen`, keep
  // watched pinned, prune the retention window + cap) and persist. A per-query minScore is
  // a SURFACE threshold applied at read/render time, NOT here - the cache keeps the honest
  // scored signal so the panel can re-threshold client-side without a re-scan. The
  // dismissed-ledger is pruned too so it cannot grow unbounded (review #3), and the
  // per-source status map is persisted so its notes survive a reload (review #9).
  const state = radarState();
  healRadarScores(state, radar);
  // Radar 2.0 step 3: the X month counter and a short per-scan read log (the last 30 scans that read).
  let xReads = null;
  if (xEngine) {
    const month = xReadsThisMonth(state.radar.xReads, now);
    if (xScan.requests > 0) {
      const history = (Array.isArray(state.radar.xReads && state.radar.xReads.history) ? state.radar.xReads.history : []).slice(-29);
      state.radar.xReads = { month: month.month, posts: month.posts + xScan.posts, requests: month.requests + xScan.requests, history: [...history, { at: new Date(now).toISOString(), posts: xScan.posts, requests: xScan.requests }] };
    }
    xReads = { scan: xScan.posts, requests: xScan.requests, month: month.posts + xScan.posts, cap: xCap };
    if (sources.x) sources.x = { ...sources.x, reads: { scan: xScan.posts, month: xReads.month, cap: xCap } };
  }
  // Judge drops go into the dismissed ledger BEFORE the merge, so they never land at all. The
  // stored copy of a judge-dropped thread (an unjudged one from an earlier scan) goes with it,
  // unless the owner pinned it.
  if (seenAdds.length) {
    const dropKeys = new Set(seenAdds.map(signalKey));
    state.radar.seen = [...state.radar.seen.filter((e) => !dropKeys.has(signalKey(e))), ...seenAdds];
    state.radar.signals = state.radar.signals.filter((s) => !dropKeys.has(signalKey(s)) || s.watched === true);
  }
  const shownBefore = visibleKeys(state.radar.signals, radar);
  state.radar.signals = mergeSignals(state.radar.signals, fresh, state.radar.seen, now, { lookbackDays: radar.lookbackDays });
  // Per-search precision (plan 1d): every signal this merge ADDED counts once as shown.
  bumpShown(state.radar.queryStats, shownBefore, state.radar.signals, now, feedVisibleFor(radar));
  state.radar.seen = pruneSeen(state.radar.seen, now);
  state.radar.lastScan = new Date(now).toISOString();
  // The judge's standing status row ("not judged" when it could not run), next to the per-source
  // rows but never inside them: the panel renders every key of `sources` as a lane.
  state.radar.judge = judge;
  // B4/D12 (audit 2026-08-31): MERGE per source key, never overwrite the whole map - a scan
  // that ran only sources A,B must not erase C's persisted degrade note (the agent-scan lane
  // loop writes rows for ITS sources into the same map). Within-scan "a later clean ok wins"
  // is already applied while building `sources` above; across scans, the newest scan's row
  // for a source it actually ran replaces that source's standing row.
  state.radar.sources = mergeRadarSourceRows(state.radar.sources, sources);
  // A SKIPPED lane has no status to report: drop its standing row unless this very scan ran it
  // (a query naming it explicitly). Without this the not_connected row a skipped lane earned
  // before the skip reached Radar would outlive the skip forever (B4/D12 merges, never prunes).
  for (const id of Object.keys(state.radar.sources || {})) {
    if (!(id in sources) && radarSourceSkipped(id, posting.skippedPlatforms)) delete state.radar.sources[id];
  }
  // Spec 35 review #3: the GEO comparison-page backlog has ONE source of truth - it is
  // recomputed + PERSISTED on EVERY scan (manual radar_scan OR the daily sweep) here, so
  // listRadar (panel) and the digest both read the SAME state.radar.geo.comparisonBacklog
  // (never a live-recompute that could disagree with the persisted digest value). The
  // footprint is the second derivation input (R4/P1): rivals AI assistants repeatedly
  // name instead of the brand mint entries too.
  state.radar.geo.comparisonBacklog = comparisonBacklog(state.radar.signals, state.radar.geo.dismissedBacklog, state.radar.geo.footprint, radarBrandContext());
  saveState();

  // Radar 2.0 step 2: stored signals nobody classified yet (an agent ingest without the
  // structured fields, a signal judged before step 2) get one judge pass, so they can reach the
  // inbox or leave the feed. Never beside a running agent job; a skipped pass retries next scan.
  if (!isJobRunning() && !activePipelines.has(activeRoot())) {
    try { const c = await classifyStoredSignals(radar); if (c.pending) judge.classify = c; } catch (err) { judge.classify = { error: 'failed', detail: String((err && err.message) || err).slice(0, 200) }; }
  }

  // The MERGED map rides the response (not just this scan's slice), so a caller reads the
  // same per-source truth the panel renders from state.
  const after = radarState();
  return { ok: true, enabled: true, items: sortByIntent(after.radar.signals), sources: after.radar.sources, lastScan: after.radar.lastScan, scanned: fresh.length, dropped, known, judge, ...(xReads ? { xReads } : {}) };
}

// ---------------------------------------------------------------------------
// Radar 2.0 step 2: CLASSIFY what is stored but unclassified. The engine only acts on a signal
// whose author role, intent and replyability are known (lib/radar-verdict.mjs). Two kinds of
// stored signal lack them: an agent-ingested find whose agent left the fields out (flagged
// `unclassified`, listed under "more" until classified), and a signal judged before step 2 (judged or
// ingested, no fields; visible under "more", never in the inbox). One judge pass reads up to
// RADAR_CLASSIFY_MAX of them: a keep with a seeker stays and gains its facts, a drop (or a
// vendor, competitor or bot) leaves the feed and is filed in the seen ledger like any judge drop.
// A candidate the judge could not read stays exactly as it was and is retried next pass.
// Watched signals, unjudged engine hits (their own retry path) and brand-mention searches (not
// buying intent) are never sent. Returns { pending, classified, dropped, error? }.
export const RADAR_CLASSIFY_MAX = 80;
// `classifiedBy` set = the judge (or the agent) already answered under step 2, even when it left a
// field out; such a signal stays non-actionable and is NOT re-sent, so a judge that never fills the
// fields cannot turn into a spawn on every scan.
function needsClassification(s, mentionIds) {
  return Boolean(s) && s.watched !== true && s.unjudged !== true && !s.classifiedBy && !isClassified(s)
    && !RADAR_DROP_ROLES.includes(s.authorRole)
    && (s.unclassified === true || s.judged === true || s.ingested === true)
    && !mentionIds.has(s.matchedQuery);
}
async function classifyStoredSignals(radar, { run } = {}) {
  const queries = Array.isArray(radar && radar.queries) ? radar.queries : [];
  const mentionIds = new Set(queries.filter((q) => q && q.mention === true && q.id).map((q) => q.id));
  const state = radarState();
  // Never re-judge what the owner already acted on: a drafted, hand-posted or replied-to signal
  // keeps its row whatever a fresh read says.
  const acted = new Set([...(state.radar.copyPosted || []).map(signalKey), ...radarReplyKeys()]);
  const pending = (state.radar.signals || []).filter((s) => needsClassification(s, mentionIds) && !s.draft && !acted.has(signalKey(s))).slice(0, RADAR_CLASSIFY_MAX);
  const out = { pending: pending.length, classified: 0, dropped: 0 };
  if (!pending.length) return out;
  const provider = ((radar && radar.agent) || {}).provider || '';
  if (!provider) return { ...out, error: 'no_provider' };
  if (isJobRunning()) return { ...out, error: 'job_running' };
  const res = await judgeCandidates({
    client: { provider, brand: (radar && radar.brand) || null, clientId: alsClientId(), feedback: state.radar.feedback || {}, now: Date.now(), maxBatches: Math.ceil(RADAR_CLASSIFY_MAX / 40) },
    queries,
    candidates: pending,
    ...(run ? { run } : {}),
  });
  if (res.errors.length) { out.error = res.errors[0].error; if (res.errors[0].detail) out.detail = String(res.errors[0].detail).slice(0, 200); }
  const byKey = new Map(pending.map((s, i) => [signalKey(s), res.verdicts[i]]));
  // Re-read after the await: a triage may have landed while the judge was reading.
  const st = radarState();
  const at = new Date().toISOString();
  const dropKeys = new Set();
  const seenAdds = [];
  st.radar.signals = (st.radar.signals || []).map((s) => {
    const v = byKey.get(signalKey(s));
    if (!v || s.watched === true) return s;
    if (!v.keep || RADAR_DROP_ROLES.includes(v.authorRole)) {
      dropKeys.add(signalKey(s));
      seenAdds.push({ source: s.source, externalId: s.externalId, at, by: 'judge', reason: RADAR_DROP_ROLES.includes(v.authorRole) ? RADAR_ROLE_DROP_CODE[v.authorRole] : v.reasonCode });
      return s;
    }
    out.classified += 1;
    const scoreAction = suggestAction(Number(s.intentScore) || 0, new Set(Array.isArray(s.intentTags) ? s.intentTags : []));
    return { ...withClassification(s, v, { by: 'judge', scoreAction }), judged: true, ...(!s.reason && v.reason ? { reason: v.reason } : {}) };
  }).filter((s) => !dropKeys.has(signalKey(s)));
  out.dropped = dropKeys.size;
  if (seenAdds.length) {
    st.radar.seen = pruneSeen([...st.radar.seen.filter((e) => !dropKeys.has(signalKey(e))), ...seenAdds], Date.now());
  }
  st.radar.signals = sortByIntent(st.radar.signals);
  saveState();
  return out;
}

// Ingest agent-found conversations as scored signals (spec 38, Pattern P4 write). The
// CREDENTIAL-FREE scan path: the connected agent (which already has web-search / browse
// tools) does the SEARCH and submits candidates here; pendpost only SCORES, DEDUPES,
// persists and gates - it makes NO new outbound request and calls NO model. It is
// logRadarFootprint's sibling (agent does the outbound work, engine validates + stores)
// and mirrors runRadarScan's persist logic EXACTLY, so an ingested signal is byte-identical
// downstream to an engine-scanned one (same scorer, same dedupe, same feed).
//
// Trust boundary (load-bearing): every ingested field is untrusted DATA. The two real
// injection surfaces are the rendered <a href> and the reply-prompt url interpolation;
// both are closed by the strict ^https?:// url validation below (the SAME guard
// queueRadarReply uses). pendpost never parses a field as an instruction, never follows a
// url on its own. radar_ingest writes ONLY state.radar - it can never post, approve, or
// touch plans/approval/config.
// Keys (source externalId) of every signal a plan reply post exists for, whatever its state.
// A plan store that will not read yields the empty set (the caller then relies on the other guards).
function radarReplyKeys() {
  const out = new Set();
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) for (const p of c.posts || []) {
      const r = p && p.radarReplyTo;
      if (r && r.externalId) out.add(`${String(r.source || '').toLowerCase()} ${r.externalId}`);
    }
  } catch { /* unreadable -> empty */ }
  return out;
}
const RADAR_INGEST_CAP = 50;
const RADAR_TEXT_CAP = 2000;
const RADAR_FIELD_CAP = 200;
export async function radarIngest({ clientId, actor, queryId, signals, suggestions } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const posting = getPosting();
  const radar = posting.radar || {};
  // Beta gate / fail-closed default (matches runRadarScan): Radar off => inert, no persist.
  if (radar.enabled !== true) return { ok: true, enabled: false, accepted: 0 };
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  // Resolve the queryId to a SAVED query and score with THAT query's fields (competitors /
  // excludeKeywords / intentPatterns) + competitorsDefault - the SAME scorer/args runRadarScan
  // uses, so agent and engine signals are truly indistinguishable downstream.
  const qid = typeof queryId === 'string' ? queryId.trim() : '';
  const query = (Array.isArray(radar.queries) ? radar.queries : []).find((q) => q && q.id === qid);
  if (!query) return errorBody('invalid_input', 'queryId must resolve to a saved query (posting.radar.queries[].id); read them with config_get first');
  if (!Array.isArray(signals)) return errorBody('invalid_input', 'signals must be an array of found conversations ([] is a valid "ran, found nothing")');

  const competitorsDefault = Array.isArray(radar.competitorsDefault) ? radar.competitorsDefault : [];
  // Keywords that are also everyday words (lib/radar.mjs isAmbiguousKeyword): they anchor only on
  // an exact case match, so "bLink" stops anchoring every post that says "blink".
  const ambiguousTerms = Array.isArray(radar.ambiguousTerms) ? radar.ambiguousTerms : [];
  const now = Date.now();
  const fresh = [];
  let dropped = 0;
  let staleDropped = 0; // of `dropped`, how many were a KNOWN-old post beyond the lookback window
  let droppedUndated = 0; // of `dropped`, how many carried NO usable ts while a lookback window was set
  let roleDropped = 0; // of `dropped`, how many the agent itself named a vendor, competitor or bot
  let unclassified = 0; // accepted, but without the structured facts: hidden until the judge classifies them
  const roleSeen = []; // the seen-ledger entries for the role drops
  // Size cap: at most 50 signals per call; the excess is reported dropped, never silently cut.
  const batch = signals.slice(0, RADAR_INGEST_CAP);
  dropped += Math.max(0, signals.length - batch.length);
  for (const raw of batch) {
    const source = String((raw && raw.source) || '').trim().toLowerCase();
    // source must be a key of RADAR_CAPABILITIES (the four lanes + web); else drop.
    if (!Object.keys(RADAR_CAPABILITIES).includes(source)) { dropped += 1; continue; }
    const url = String((raw && (raw.url ?? raw.permalink)) || '').trim();
    // url must be an absolute http(s) URL (the SAME guard queueRadarReply uses) - this closes
    // the XSS via the rendered href AND the reply-prompt url interpolation. Else drop.
    if (!/^https?:\/\//.test(url)) { dropped += 1; continue; }
    const normalized = normalizeSignal({ ...raw, source, url }, source);
    // Deterministic externalId fallback: sha256(trimmed url) when the agent gave none, so
    // re-ingest is idempotent and the seen/dismissed ledger suppresses a dismissed thread.
    if (!normalized.externalId) normalized.externalId = createHash('sha256').update(url).digest('hex');
    // Size caps (mirror logRadarFootprint's excerpt slicing): clip, never drop.
    normalized.text = normalized.text.slice(0, RADAR_TEXT_CAP);
    normalized.author = normalized.author.slice(0, RADAR_FIELD_CAP);
    if (normalized.community != null) normalized.community = normalized.community.slice(0, RADAR_FIELD_CAP);
    // Honor excludeKeywords (as runRadarScan does) BEFORE scoring/dedupe - an excluded signal
    // never enters the feed and is reported dropped (honest, never silently discarded).
    if (isExcluded(normalized.text, query)) { dropped += 1; continue; }
    // The lookback window applies to the agent path too (same call as runRadarScan, same
    // BEFORE-scoring seam): the scan prompt already asks for posts inside the window, but the
    // prompt is an instruction and this is the fence. A known-old find is reported dropped,
    // never silently discarded. An UNDATED find (normalizeSignal's coerceTs yields null for a
    // missing or unparseable ts) is dropped too - fail closed (Wave 3 Q3) - and itemized apart
    // from the stale ones, because the two have different fixes: stale = the child searched too
    // far back; undated = the child did not read the date, which the result text below names.
    if (!withinLookback(normalized.ts, radar.lookbackDays, now)) {
      dropped += 1;
      if (normalized.ts == null) droppedUndated += 1; else staleDropped += 1;
      continue;
    }
    // Mark the signal as agent-CURATED so mergeSignals exempts it from the 30-day age prune
    // (the agent deliberately submitted it; a niche market surfaces older-but-relevant threads).
    // Recency still scores it, so fresh threads rank above it; it is still capped by the signal cap.
    // Spec 42: the agent's own relevance verdict, for a thread it actually READ. Optional - an
    // agent that reports no score falls back to the regex, so spec 38's contract still holds - but
    // when present it WINS, because the regex measured 16/0/0 on three threads a model had verified.
    // Bounded 0..100 and clamped in scoreInto. An injected thread inflating its own score buys one
    // thing: a higher slot in a list a human reads. It cannot reach a publish path.
    const agentScore = Number.isFinite(Number(raw.score)) ? Number(raw.score) : null;
    // The model's one-line WHY. This is the thing a regex structurally cannot produce, and the thing
    // the operator actually wants when deciding whether to open a thread.
    const reason = typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim().slice(0, RADAR_FIELD_CAP) : null;
    const scored = scoreInto(normalized, query, { competitorsDefault, ambiguousTerms, now, agentScore });
    // Radar 2.0 step 2: the same structured facts the engine judge returns (author role, intent,
    // replyable, timing), asked of the agent in the scan brief. The engine derives the action from
    // them, never from the score. A vendor, competitor or bot is dropped here and filed in the
    // seen ledger so no later scan brings it back. A find WITHOUT the facts is stored flagged
    // `unclassified`: listed under "more" but never actionable (no inbox, no draft) until the
    // engine judge classifies it (after the research spawn, or on the next scan). A brand-mention search is exempt: a mention is not
    // buying intent, so there is no seeker to find.
    const facts = coerceClassification(raw);
    let signal;
    if (query.mention === true) {
      signal = scored;
    } else if (RADAR_DROP_ROLES.includes(facts.authorRole)) {
      dropped += 1;
      roleDropped += 1;
      roleSeen.push({ source: normalized.source, externalId: normalized.externalId, at: new Date(now).toISOString(), by: 'judge', reason: RADAR_ROLE_DROP_CODE[facts.authorRole] });
      continue;
    } else if (facts.intent && facts.authorRole && typeof facts.replyable === 'boolean') {
      signal = withClassification(scored, facts, { by: 'agent', scoreAction: scored.suggestedAction });
    } else {
      signal = { ...scored, unclassified: true };
      unclassified += 1;
    }
    fresh.push({
      ...signal,
      ingested: true,
      ...(reason ? { reason } : {}),
    });
  }

  // Merge + persist EXACTLY as runRadarScan does (best-score-wins dedup by source+externalId,
  // drop dismissed `seen`, keep watched, prune the 30-day window + cap), prune the seen ledger,
  // recompute + persist the GEO comparison backlog, and stamp lastScan. deduped counts fresh
  // signals whose key already existed (in the cache or the dismissed ledger, or a dup within
  // the same call) - i.e. accepted but not net-new. radar_ingest never touches state.radar.sources
  // (that is the engine per-source status) and never posts/approves.
  const state = radarState();
  healRadarScores(state, radar);
  const existingKeys = new Set([...(state.radar.signals || []).map(signalKey), ...(state.radar.seen || []).map(signalKey)]);
  const seenNew = new Set();
  let deduped = 0;
  for (const s of fresh) {
    const k = signalKey(s);
    if (existingKeys.has(k) || seenNew.has(k)) deduped += 1; else seenNew.add(k);
  }
  // A role drop from INGEST only ever affects the fresh candidate of this batch (security review
  // 2026-10-29): the ingest is untrusted agent input, so it can never delete a cached signal or
  // rewrite a seen entry. A seen entry is appended only when the key is unknown everywhere: not
  // cached (which covers watched and drafted rows), not already in the ledger (an owner triage
  // or an earlier drop), not hand-posted (copyPosted) and not replied to (a plan reply post).
  if (roleSeen.length) {
    const known = new Set([
      ...(state.radar.signals || []).map(signalKey),
      ...(state.radar.seen || []).map(signalKey),
      ...(state.radar.copyPosted || []).map(signalKey),
      ...radarReplyKeys(),
    ]);
    for (const e of roleSeen) {
      const k = signalKey(e);
      if (known.has(k)) continue;
      known.add(k);
      state.radar.seen.push(e);
    }
  }
  const shownBefore = visibleKeys(state.radar.signals, radar);
  state.radar.signals = mergeSignals(state.radar.signals, fresh, state.radar.seen, now, { lookbackDays: radar.lookbackDays });
  bumpShown(state.radar.queryStats, shownBefore, state.radar.signals, now, feedVisibleFor(radar));
  state.radar.seen = pruneSeen(state.radar.seen, now);
  state.radar.lastScan = new Date(now).toISOString();
  state.radar.geo.comparisonBacklog = comparisonBacklog(state.radar.signals, state.radar.geo.dismissedBacklog, state.radar.geo.footprint, radarBrandContext());

  // Spec 41 §4.5: THE COUNTS ARE THE SERVER'S TALLY, never the child's self-report. A job
  // that says "I found 12" is a claim; this is a measurement, taken here because here is
  // where signals actually land. The child's own summary line is kept only as `tail` material.
  //
  // A NEW COUPLING, deliberately: radarIngest has never known about client identity (it does
  // `void clientId` - binding is AsyncLocalStorage at the MCP/HTTP layer). It does not need to
  // here either: radarState() already resolves through activeRoot(), so "the running job" is
  // by construction THIS client's. One-job-per-client is what makes the attribution sound -
  // there is at most one job a concurrent ingest could belong to. A stray ingest from another
  // agent mid-job is at worst counted, never lost from the feed.
  const job = runningRadarJob(state);
  if (job) {
    // A8/B6: the zero-result witness - count the CALL itself, before any per-signal verdicts,
    // so an all-dropped batch (and even an honest empty []) still proves the child tried.
    job.ingestCalls = (job.ingestCalls || 0) + 1;
    job.accepted += fresh.length;
    job.dropped += dropped;
    job.deduped += deduped;
    // WS2: accumulate the child's refined-search suggestions onto the job (deduped by label,
    // capped) so a low/zero-yield run ends with an actionable next step, not a dead end.
    const sugg = sanitizeSuggestions(suggestions);
    if (sugg.length) {
      const prev = Array.isArray(job.suggestions) ? job.suggestions : [];
      const seenLabels = new Set(prev.map((x) => String(x.label || '').toLowerCase()));
      job.suggestions = [...prev, ...sugg.filter((x) => !seenLabels.has(x.label.toLowerCase()))].slice(0, 5);
    }
  }
  saveState();

  // The result is what the child READS (the MCP face renders it as text), so the undated tally
  // carries a sentence, not only a number: a child that sees "3 dropped for missing ts" sends ts on
  // its next call; a child that sees dropped:3 shrugs.
  const note = droppedUndated > 0
    ? `${droppedUndated} signal${droppedUndated === 1 ? '' : 's'} dropped for missing ts: the lookback window (${Number(radar.lookbackDays)} days) needs the post date, and an undated find is outside it. Send ts (ISO-8601) on every signal whose date you can read from the page; never guess one.`
    : null;
  // Spec 50 §7.4: triage after an ingest BATCH, so a chat agent's findings get decided without
  // waiting for the next scan. During a scan the runner refuses the second child anyway and the
  // scan's own post-draft hook covers those signals, so this never doubles up.
  if (fresh.length) triggerEngageTriage('ingest');
  const classNote = unclassified > 0
    ? `${unclassified} signal${unclassified === 1 ? '' : 's'} arrived without authorRole/intent/replyable: they are not actionable (no inbox, no draft) until pendpost's judge classifies them. Send all three on every signal.`
    : null;
  return { ok: true, accepted: fresh.length, dropped, staleDropped, droppedUndated, roleDropped, unclassified, deduped, total: state.radar.signals.length, lastScan: state.radar.lastScan, ...(note ? { note } : {}), ...(classNote ? { classifyNote: classNote } : {}) };
}

// ---------------------------------------------------------------------------
// Spec 50 P1 (§7.4): THE TRIAGE HOOK. Two call sites - after a scan's draft phase, and after an
// ingest batch - and both are this one line, so the trigger rules live in exactly one place
// (lib/engage-triage.mjs owns the mode gate, the 15-minute floor, the candidate pick and the
// fence; this only decides WHEN to ask).
//
// Deliberately DETACHED and deliberately silent on failure. Detached because triage spawns a
// child that can take minutes, and a scan that already landed its signals must settle its job
// row now rather than wait; silent because a triage that could not run is not a failure of the
// scan or the ingest that triggered it - the signals stay undecided and the next run retries
// them, which is spec 50 row 3e's whole design.
//
// The dynamic import is what keeps the static module graph acyclic: engage-triage imports
// engageState from THIS file. Same idiom as the radar-sweep import further down.
function triggerEngageTriage(reason) {
  try {
    const engage = (getPosting().radar || {}).engage || {};
    if ((engage.mode || 'off') === 'off') return;
    const root = activeRoot();
    withClient(root, async () => {
      const { runEngageTriage } = await import('./engage-triage.mjs');
      return runEngageTriage({ reason });
    }).catch(() => { /* see the note above: an undecided signal is a retry, not an incident */ });
  } catch { /* never let the hook break its caller */ }
}

// ---------------------------------------------------------------------------
// AGENT SCANNING (spec 41). "Scan now" spawns the OPERATOR'S OWN agent, which researches and
// calls radar_ingest itself. pendpost composes the brief, tallies what lands, and never calls
// a model (spec 39 holds).
//
// There is NO engine fallback (owner decision 2026-07-15: "the agent route is the only route
// to go for scanning"). A scan that cannot use an agent does not run and never pretends to.
// runRadarScan/radar_scan stay shipped as headless MCP surface for agents that still call
// them; retiring that machinery is its own net-simplify diff, not a rider on this one.

function newJob(queryId, providerId, sources = [], scope = 'feed', actor = null) {
  return {
    // L7 (audit 2026-08-31): WHO initiated this spend, stamped at creation - 'scheduler'
    // for the unattended daily scan, the operator/GUI/MCP actor otherwise. The daily
    // budget counts only scheduler-actor feed rows (agentJobsToday in radar-sweep.mjs +
    // the inline mirror below), because manual scans are documented budget-exempt.
    actor: typeof actor === 'string' && actor.trim() ? actor.trim() : null,
    id: `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    queryId: queryId || null, // null = every enabled query, rendered as "all queries"
    // 'feed' = the normal signal scan (may also carry a folded GEO check); 'geo' = the standalone
    // KI-Sichtbarkeit recheck (no signal research, no drafting); 'draft-one' = the operator's
    // draft-this-signal-for-review tap (no research, one held-pending draft); 'followup' = the
    // agent-lane author-reply read (owner decision 4: x/youtube/nostr follow-up via the
    // connected agent - read-and-report only, never drafts, never posts). The row reads its
    // lead from this.
    // 'tune' = the query tuner (relevance plan 1e): one tool-less spawn that reads the searches'
    // learning and answers with a diff; narrowing is applied, broadening becomes a proposal.
    scope: scope === 'geo' || scope === 'draft-one' || scope === 'followup' || scope === 'tune' ? scope : 'feed',
    providerId,
    // The effective scan scope, stamped by the SERVER at spawn time - the row names the
    // real sources the brief points the agent at, never a guess the client recomputes.
    sources,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    state: 'running',
    // Spec 42: ONE job, two spawns. `phase` is a progress detail, not a second state machine beside
    // `state` - it is null the moment the job settles.
    phase: 'research',
    accepted: 0,
    dropped: 0,
    deduped: 0,
    // A8/B6 (audit 2026-08-31): the ZERO-RESULT WITNESS - how many radar_ingest CALLS the
    // server saw while this job ran (tallied where `accepted` is, in radarIngest). It is the
    // server's measurement, never the child's claim, and it splits two states that used to be
    // byte-identical: "searched, found nothing" (ingestCalls>0 possible with everything
    // dropped - the counts tell the story) vs "never even tried" (ingestCalls===0).
    ingestCalls: 0,
    drafted: 0,
    exitCode: null,
    // Machine-readable WHY on the settled row. Failure reasons come from the runner
    // (timeout/sleep/limit/agent_error/...; 'sleep' = a timeout that overlapped metered
    // computer sleep, R4); 'stopped' is the operator's own act; 'partial'/
    // 'partial_timeout' caveat a promoted partial. A8/B6: a feed run that settles CLEAN
    // `done` with zero ingest calls AND zero accepted carries reason:'no_results' - a
    // DEGRADE MARKER on a done row (state stays 'done', it is not a failure and not in any
    // retry whitelist); the UI/MCP reads it to say "the agent never called radar_ingest"
    // instead of a bare "done, 0 signals".
    reason: null,
    // Stage 2: a research spawn that overran the budget but had already ingested signals is
    // promoted to a done-with-a-caveat run instead of a red dead-end. `partial` is what the row
    // reads to render an amber caveat + retry rather than a failure. False on a clean run.
    partial: false,
    // Stage 3: bounded auto-retry bookkeeping. `attempt` is 1-based; `retrying` is true only during
    // the backoff between a transient failure and the next try, so the row can say "retrying".
    attempt: 1,
    maxAttempts: 2,
    retrying: false,
    tail: null,
    // NOT initialized here, stamped at settle only when it applies (B9, audit 2026-08-31):
    // `draftSkipped` - machine-readable reason the drafting phase was skipped on an otherwise
    // successful run ('no_campaign': signals landed but no active campaign existed to file
    // replies under, and no copy-lane signal was picked). Locale-independent, so the UI/MCP can
    // render a real CTA (create a campaign) instead of parsing the prose tail.
    // Also NOT initialized here (B11): `draftRefusals` - a { code: count } tally of
    // queueRadarReply refusals seen while this job was in flight (below_threshold, the target
    // fence's invalid_input, ...), stamped by the queueRadarReply wrapper. Present only when a
    // refusal happened, so old rows and clean runs carry nothing.
    // The live transcript (capped ring, newest last): what the child is actually doing,
    // one entry per observed stream event - a search it ran, a page it read, findings it
    // reported, a line it said. KEPT when the job settles, so the operator can review the
    // run afterwards the way they would read a subagent's transcript.
    activity: [],
    // WS2: refined searches the child proposes when a query yielded little or nothing, so an
    // empty result becomes an actionable next step instead of "press Scan again". Each is
    // { label, keywords[], reason? }; the empty state offers them as one-click "add search" chips.
    suggestions: [],
  };
}

// A suggested refined search the agent proposes when a query yielded little/nothing (WS2).
// Structured, capped, and deduped by label, so the empty state can offer one-click "add".
function sanitizeSuggestions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw.slice(0, 8)) {
    const label = typeof s?.label === 'string' ? s.label.trim().slice(0, RADAR_FIELD_CAP) : '';
    if (!label) continue;
    const keywords = Array.isArray(s?.keywords) ? s.keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 8) : [];
    const reason = typeof s?.reason === 'string' ? s.reason.trim().slice(0, RADAR_FIELD_CAP) : '';
    out.push({ label, keywords, ...(reason ? { reason } : {}) });
  }
  return out;
}

// How much transcript a job keeps. Enough to read a whole run back; small enough that
// RADAR_JOB_CAP jobs of it stay a footnote in state.json.
const JOB_ACTIVITY_CAP = 80;

// Fold ONE stream event into job.activity. Language-neutral {ts, kind, ...} entries - the
// GUI localizes the verbs, the server never writes prose in a language. Re-reads state on
// every event for the same reason finishJob does: the child's own ingests mutate it while
// we await. Saves are throttled - the 3s GUI poll cannot read faster than 1s writes anyway.
function jobActivityRecorder(jobId, providerId) {
  let lastSave = 0;
  const scrub = (s) => normalizeTail(scrubCredential(String(s || ''), providerId)).trim();
  const record = (entry) => {
    const state = radarState();
    const job = (state.radar.jobs || []).find((j) => j.id === jobId);
    if (!job) return;
    const list = [...(job.activity || [])];
    const last = list[list.length - 1];
    // A child re-fetching the same page (or re-running a search) writes ONE line with a
    // quiet xN, not N identical lines - three "Reading news.ycombinator.com" in a row read
    // as noise, not progress (owner 2026-07-20).
    if (last && last.kind === entry.kind && last.text === entry.text && (entry.kind === 'fetch' || entry.kind === 'search')) {
      last.x = (last.x || 1) + 1;
      last.ts = new Date().toISOString();
    } else {
      list.push({ ts: new Date().toISOString(), ...entry });
    }
    job.activity = list.slice(-JOB_ACTIVITY_CAP);
    const now = Date.now();
    if (now - lastSave > 1000) { lastSave = now; saveState(); }
  };
  return (evt) => {
    try {
      if (!evt || evt.type !== 'assistant') return;
      for (const c of evt.message?.content || []) {
        if (c && c.type === 'tool_use') {
          const name = String(c.name || '');
          if (name === 'WebSearch') record({ kind: 'search', text: scrub(c.input?.query).slice(0, 160) });
          else if (name === 'WebFetch') {
            let domain = '';
            try { domain = new URL(String(c.input?.url || '')).hostname.replace(/^www\./, ''); } catch { /* keep '' */ }
            if (domain) record({ kind: 'fetch', text: domain });
          } else if (name.endsWith('radar_ingest')) {
            // `keys` let the GUI's transcript line jump to the signals it announced.
            const sigs = Array.isArray(c.input?.signals) ? c.input.signals : [];
            const keys = sigs.slice(0, 10)
              .map((s) => `${String(s?.source || '').toLowerCase()} ${String(s?.externalId || '')}`)
              .filter((k) => k.trim().includes(' ') && k.trim().length > 2);
            record({ kind: 'found', n: sigs.length || 1, ...(keys.length ? { keys } : {}) });
          } else if (name.endsWith('radar_queue_reply')) record({ kind: 'queued' });
        } else if (c && c.type === 'text' && c.text) {
          const line = String(c.text).split('\n').map((s) => s.trim()).find(Boolean);
          if (line) record({ kind: 'note', text: scrub(line).slice(0, 200) });
        }
      }
    } catch { /* progress is a bonus - a bad event must never hurt the job */ }
  };
}

// WHICH signals the drafter may reply to (spec 42 §4.4). Chosen SERVER-SIDE, never by the child -
// that is the whole point of the target fence, and this is the function it fences to.
//
// This picks the CANDIDATE SET, not the replies. The division of labour is the same one spec 41
// established: pendpost decides what is ALLOWED (a mechanical, fenceable question - can this lane
// reply, did the operator dismiss it, have we replied already), and the model decides what is WORTH
// answering (a judgement). The prompt tells the child to skip a thread rather than pad it.
//
// DELIBERATELY NOT filtered on suggestedAction === 'reply'. That was the first cut, and it was wrong:
// `reply` needs intentScore >= 40 from the regex scorer, and the regex almost never gets there on a
// real thread - "can anyone recommend a tool to schedule social posts?" scores 32. The first live
// scan's three model-verified finds scored 16, 0 and 0. Gating the drafter on that would hand the
// regex a veto over what the model judged, which is the dead end this whole line of specs deletes.
// The score still ORDERS the candidates; it no longer decides them.
function draftableSignals(state) {
  const dismissed = new Set((state.radar.seen || []).map(signalKey));
  const replied = new Set();
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const r = p && p.radarReplyTo;
        // ANY existing reply post counts, whatever its approval: a pending draft the owner has not
        // read yet must not be drafted over on the next scan.
        if (r && r.externalId) replied.add(`${String(r.source || '').toLowerCase()} ${r.externalId}`);
      }
    }
  } catch { /* plan store unreadable -> draft nothing rather than double-reply */ return []; }

  // THE DRAFT THRESHOLD (engagement engine, owner decision 2026-08-17): drafting.minScore,
  // DECOUPLED from autoReply.minScore. The old coupling under-drafted by design: the shared
  // threshold guarded auto-POSTING, so it had to fail closed (engine-scored and unscored
  // signals dropped too). A draft that lands PENDING is harmless by construction - the human
  // gate is still in front of it - so the drafting rule is LOOSENED: only a signal the AGENT
  // scored BELOW drafting.minScore is skipped (the agent judged it not worth answering);
  // engine-scored and unscored signals draft regardless, ranked by score, capped below.
  // The auto-approve gate in queueRadarReply keeps the strict agent-scored-only rule on
  // autoReply.minScore, byte-unchanged - volume changed, autonomy did not.
  // The cap is drafting.maxPerRun (the DRAFT-pick budget); agent.maxPerRun stays the
  // research-ingest ask - two knobs, two budgets, no longer one knob serving both.
  const radarCfg = (() => { try { return getPosting().radar || {}; } catch { return {}; } })();
  const drafting = radarCfg.drafting || {};
  const draftMin = Number.isInteger(drafting.minScore) ? drafting.minScore : 30;
  const draftCap = Number.isInteger(drafting.maxPerRun) ? drafting.maxPerRun : 20;
  // PER-CLIENT source sets (owner round 3, point 6): an xEnterprise client's x signals route to
  // the real reply lane, everyone else's to the copy path - the same effectiveRadarCapabilities
  // view queueRadarReply already applies at the door, so the pick and the door can never disagree.
  const replyLanes = radarReplySources(radarCfg, radarSourceRows());
  const copyLanes = radarCopyDraftSources(radarCfg, radarSourceRows());
  const mentionIds = new Set((Array.isArray(radarCfg.queries) ? radarCfg.queries : []).filter((q) => q && q.mention === true && q.id).map((q) => q.id));

  return (state.radar.signals || [])
    // The lane must be able to CARRY an answer: a real reply write-API, or the copy-paste path
    // (hackernews - the draft lands ON the signal for the operator to post by hand). `web` stays
    // out on both counts - no thread, nothing to answer.
    .filter((s) => replyLanes.includes(s.source) || copyLanes.includes(s.source))
    // A dismissed signal is the operator saying "not this one". Never draft over that. A signal
    // already carrying a copy draft is the copy path's "replied" - never draft over that either.
    .filter((s) => !dismissed.has(signalKey(s)) && !replied.has(signalKey(s)) && !(s.draft && s.draft.mode === 'copy'))
    // Skip ONLY what the agent itself judged below the drafting threshold; a not-yet-judged
    // signal drafts (pending is harmless; see the header comment).
    .filter((s) => !(s.scoredBy === 'agent' && Number(s.intentScore) < draftMin))
    // An UNJUDGED engine hit is not actionable (Radar 2.0 step 1): nobody read it, and the feed
    // hides it, so it must not come back as a drafted reply either.
    .filter((s) => s.unjudged !== true || s.watched === true)
    // Radar 2.0 step 2: only a signal the structured facts make actionable (a seeker, a replyable
    // place, a real intent) is drafted for. A vendor never reaches here (dropped), a peer or a
    // closed thread is "watch", and an unclassified one waits for the judge. A watched signal is
    // the owner's own pick and a brand mention is not buying intent, so both keep drafting.
    .filter((s) => s.watched === true || mentionIds.has(s.matchedQuery) || radarEligibility(s).tier === 'act')
    // The scorer orders the candidates; it does not decide them (see above).
    .sort((a, b) => (b.intentScore || 0) - (a.intentScore || 0))
    .slice(0, draftCap);
}

// Where a drafted reply is filed. The GUI makes the operator pick per reply (a select on the row);
// an unattended job cannot ask, so it uses the first ACTIVE campaign - the same one the composer
// pre-selects. Returns null when there is none, which phase 2 reports honestly rather than
// inventing a campaign to hold posts the operator never asked for.
function defaultRadarCampaign() {
  try {
    const { campaigns } = loadPlanStore();
    const active = (campaigns || []).find((c) => c && c.active !== false && c.internal !== true);
    return active ? active.id : null;
  } catch { return null; }
}

// Count the reply posts that ACTUALLY exist for these signals. The server's tally again (spec 41
// §4.5): a child claiming "I wrote 5" is a claim; a post in the plan store is a fact.
function countRadarRepliesFor(signals) {
  const want = new Set(signals.map(signalKey));
  let n = 0;
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const r = p && p.radarReplyTo;
        if (r && r.externalId && want.has(`${String(r.source || '').toLowerCase()} ${r.externalId}`)) n += 1;
      }
    }
  } catch { /* unreadable -> report 0 rather than guess */ }
  return n;
}

// The copy-path sibling of countRadarRepliesFor: a copy draft is a fact ON the signal
// ({ text, mode:'copy' }), not a plan post, so it is counted where it lives.
function countCopyDraftsFor(signals) {
  const want = new Set(signals.map(signalKey));
  const state = radarState();
  return (state.radar.signals || []).filter((s) => want.has(signalKey(s)) && s.draft && s.draft.mode === 'copy' && s.draft.text).length;
}

// Spec C: of the reply-posts drafted for these signals, how many the auto-reply threshold cleared
// (approval:'approved') - so the scan's done state can report "N posted automatically" and nothing
// fires invisibly. Counts what EXISTS, never the child's claim (mirrors countRadarRepliesFor).
function countApprovedRadarRepliesFor(signals) {
  const want = new Set(signals.map(signalKey));
  let n = 0;
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const r = p && p.radarReplyTo;
        if (r && r.externalId && p.approval === 'approved' && want.has(`${String(r.source || '').toLowerCase()} ${r.externalId}`)) n += 1;
      }
    }
  } catch { /* unreadable -> report 0 rather than guess */ }
  return n;
}

// A8/B6 (audit 2026-08-31): should a CLEAN done row carry the 'no_results' degrade marker?
// Only for a FEED-scope run (geo/followup/draft-one jobs do not ingest signals by design),
// and only when the server witnessed ZERO ingest calls AND zero accepted signals - the
// "authenticated-but-idle child settles done with only free-text evidence" case. An
// all-dropped run (ingestCalls>0, accepted 0) is NOT stamped: the child demonstrably tried,
// and the dropped/deduped counts already tell that story. Pure; exported for tests.
export function radarNoResultsReason({ scope = 'feed', ingestCalls = 0, accepted = 0 } = {}) {
  return scope === 'feed' && ingestCalls === 0 && accepted === 0 ? 'no_results' : null;
}

// Close a job out. Re-reads state because the child's ingests mutated it while we awaited -
// the in-memory job object we started with is stale by definition.
function finishJob(jobId, patch) {
  const state = radarState();
  const job = (state.radar.jobs || []).find((j) => j.id === jobId);
  if (!job) return null;
  const now = new Date().toISOString();
  // L8 (audit 2026-08-31): finishedAt is stamped ONLY by a patch that SETTLES the row
  // (state done|failed). This function is also the mid-run patcher (phase transitions,
  // attempt/retrying bookkeeping), and stamping those left live rows reading
  // state:'running' with a finishedAt 16ms after start - which `lastProduced` and the
  // panel then read as "when the run ended". A running row honestly has finishedAt:null.
  const settles = patch && (patch.state === 'done' || patch.state === 'failed');
  Object.assign(job, patch, ...(settles ? [{ finishedAt: now }] : []));
  // A completed run IS a result the operator just watched finish, even when it ingested nothing.
  // radar_ingest is the only other writer of lastScan, and an empty scan never calls it - so a
  // run that honestly found nothing would leave the panel's "letztes Resultat" subtitle stuck on
  // the previous run ("gestern" right after a fresh scan). Stamp it here on a `done` transition so
  // the subtitle reflects reality. Only on `done`: a failed run has no result, and a phase change
  // (research -> drafting) is not a finish. A scope:'geo' recheck is excluded: it produces footprint
  // results, not signals, so it must not claim the signal feed is freshly scanned.
  // A scope:'tune' run reads the learning and writes config; it finds no signals either.
  if (patch && patch.state === 'done' && job.scope !== 'geo' && job.scope !== 'tune') state.radar.lastScan = now;
  saveState();
  return job;
}

// Stage 3: run ONE research spawn with a bounded auto-retry. A TRANSIENT start failure - the child
// would not spawn, or quit before saying anything - is retried once after a short backoff before the
// operator ever sees an error, the kind of blip a second press would have fixed anyway. NOT retried:
// timeout / sleep (wall-clock facts, promoted to partial instead; a slept lane is the daily
// resume's job, radar-sweep.mjs resumeFailedLanes), stopped (the operator's own act),
// agent_error / limit / no_credential / unknown_provider (permanent - a retry just re-spends the
// subscription). The retry lives inside the SAME job row, so the daily budget still counts it once;
// the spend is up to 2x. The caller keeps the draft fence armed across the whole call.
const RETRYABLE_RESEARCH = new Set(['spawn_failed', 'exit']);
async function researchWithRetry(job, runArgs, { maxAttempts = 2, backoffMs = 2000 } = {}) {
  let run;
  let attempt = 0;
  while (true) {
    attempt++;
    finishJob(job.id, { attempt, retrying: false });
    run = await runAgentJob(runArgs);
    if (run.ok || attempt >= maxAttempts || !RETRYABLE_RESEARCH.has(run.error)) break;
    finishJob(job.id, { retrying: true }); // the row reads "retrying" during the backoff
    await new Promise((resolve) => { const timer = setTimeout(resolve, backoffMs); timer.unref?.(); });
  }
  finishJob(job.id, { retrying: false });
  return run;
}

// Spec 55: the owner's extra read-only research tools for the scan child, re-validated at spawn time
// (a hand-edited config.json is not trusted either) and resolved against the operator's own Claude
// config. `tools` = what the child actually gets; `servers` = their http/sse definitions for the
// per-job --mcp-config (never stored, never returned); `unavailable` = what was dropped and why.
const EXTRA_TOOLS_ROW_CAP = 20;
function scanExtraTools(agentCfg) {
  const { tools, rejected } = validExtraTools(agentCfg && agentCfg.extraTools);
  const r = extraMcpServersFor(tools);
  return { tools: r.tools, servers: r.servers, unavailable: [...rejected, ...r.unavailable] };
}

// The active client's own display name, used to tell the GEO child what "the brand is named" means.
// Degrades to '' (a generic phrasing in the prompt) when the registry is absent or still "Default".
function activeBrandName(clientId) {
  try {
    const reg = readRegistry();
    const entry = (reg?.clients || []).find((c) => c && c.id === clientId) || null;
    return String(entry?.displayName || '').trim();
  } catch { return ''; }
}

// The active tenant's identity for GEO comparison-backlog derivation: the brand DISPLAY name
// (this client's own, never a hardcoded 'pendpost' - the leak that emailed a second client's
// operator "pendpost vs Buffer") plus the union of the operator's DECLARED rivals
// (competitorsDefault ∪ every saved query's competitors). comparisonBacklog + shareOfVoice
// take these to (a) label pages "<brand> vs X" and (b) constrain the vs/alt/better extractor
// to real competitor comparisons for THIS tenant, so an off-topic "Arduino vs Evil" HN thread
// mints nothing. Reads the ALS-bound client (the scan/ingest/footprint verbs void their
// clientId arg - scoping is the withClient boundary), so it is correct wherever it is called.
function radarBrandContext() {
  const radar = (getPosting().radar) || {};
  const competitors = [
    ...(Array.isArray(radar.competitorsDefault) ? radar.competitorsDefault : []),
    ...((Array.isArray(radar.queries) ? radar.queries : [])
      .flatMap((q) => (Array.isArray(q && q.competitors) ? q.competitors : []))),
  ];
  return { brand: activeBrandName(alsClientId()), competitors };
}

// The owner's saved buying questions (KI-Sichtbarkeit), cleaned. Empty when none configured.
function radarGeoQuestions(radar) {
  const qs = Array.isArray(radar?.geo?.buyingQuestions) ? radar.geo.buyingQuestions : [];
  return qs.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 20);
}

// The standalone KI-Sichtbarkeit recheck job (scope:'geo'). One spawn, GEO brief only: the child
// checks each buying question against its own model and records footprint via radar_footprint_log.
// No phase 2, no drafting. The caller creates + saves the running row (scope:'geo') so the panel
// shows live progress before this returns; this only runs the spawn and settles the row.
// Engagement engine (owner decision 4): enumerate the AGENT-lane follow-up targets due
// right now - the server-side twin of reconcileAuthorReplies' engine-lane grouping. ONE
// derivation shared by the followup-scope job, the reconcile's arming decision, and
// listRadar's nextScan.followup.agentDue, so the three can never disagree:
//   - posted reply plan posts on an agent lane, non-terminal (needsAgentFollowupCheck),
//     carrying the author snapshot recorded at queue time (without an author there is
//     nobody to look for - skipped fail-soft, the reconcileCopyFollowups posture);
//   - PLUS non-terminal copy-posted ledger entries on agent lanes (the non-Enterprise x
//     path), joined to their cached signal for the author.
// Pure read; never throws (an unreadable plan store just yields the ledger targets).
export function agentFollowupTargets() {
  const targets = [];
  const seen = new Set();
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        if (!needsAgentFollowupCheck(p)) continue;
        const rr = p.radarReplyTo;
        const author = rr.author || null;
        if (!author) continue;
        const key = `${String(rr.source || '').toLowerCase()} ${rr.externalId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const evidence = resolveReplyPermalink(p);
        targets.push({
          kind: 'post',
          source: String(rr.source || '').toLowerCase(),
          externalId: rr.externalId,
          threadUrl: rr.url || null,
          author,
          ourReplyUrl: (evidence && evidence.url) || null,
          // The engine-minted id of OUR reply (loadPlanStore projects the minted ids into
          // post.ids; raw plan files carry them top-level - accept both).
          ourReplyId: (p.ids && (p.ids.ytCommentId || p.ids.xPostId || p.ids.nostrEventId)) || p.ytCommentId || p.xPostId || p.nostrEventId || null,
          postedAt: p.postedAt || null,
        });
      }
    }
  } catch { /* plan store unreadable -> the ledger targets below still enumerate */ }
  const state = radarState();
  const signalsByKey = new Map();
  for (const s of state.radar.signals || []) signalsByKey.set(signalKey(s), s);
  for (const e of state.radar.copyPosted || []) {
    const src = String(e.source || '').toLowerCase();
    if (!RADAR_AGENT_FOLLOWUP_SOURCES.includes(src)) continue;
    if (e.radarReplyState === 'author_replied' || e.radarReplyState === 'target_gone') continue;
    const key = `${src} ${e.externalId}`;
    if (seen.has(key)) continue;
    const sig = signalsByKey.get(signalKey(e));
    const author = sig && sig.author;
    if (!author) continue; // fail-soft: without the author there is nobody to look for
    seen.add(key);
    targets.push({
      kind: 'copy', source: src, externalId: e.externalId,
      threadUrl: (sig && sig.url) || null, author,
      ourReplyUrl: e.postedUrl || null, ourReplyId: null, postedAt: e.at || null,
    });
  }
  return targets;
}

// How many targets ONE follow-up job may carry. Bounded like the draft pick: a read pass over
// ten threads is one cheap spawn; an unbounded one is a job whose length nobody chose.
const FOLLOWUP_MAX_PER_RUN = 10;

// The followup-scope spawn (execGeoJob's sibling): ONE read-and-report child over the
// server-enumerated targets, the follow-up fence armed with exactly those keys for the
// child's lifetime (disarmed in finally - fail-closed again the moment the job settles),
// and the tally counted from DISK (spec 41 §4.5), never from the child's closing line.
async function execFollowupJob({ job, boundClientId, providerId, targets }) {
  const onEvent = jobActivityRecorder(job.id, providerId);
  const jobStartMs = Date.parse(job.startedAt) || Date.now();
  let run;
  beginFollowupFence(targets.map((t) => `${t.source} ${t.externalId}`));
  try {
    run = await runAgentJob({
      providerId,
      prompt: radarFollowupPrompt(targets, { clientId: boundClientId, noteLocale: getPosting().locale || null }),
      allowedTools: [...AGENT_FOLLOWUP_TOOLS],
      jobId: job.id,
      stream: true,
      onEvent,
    });
  } catch (err) {
    run = { ok: false, error: 'agent_error', tail: err?.message || String(err), exitCode: null };
  } finally {
    endFollowupFence();
  }
  const tally = tallyFollowupStamps(targets, jobStartMs);
  const finished = finishJob(job.id, {
    phase: null,
    checked: tally.checked,
    replied: tally.replied,
    state: run.ok ? 'done' : 'failed',
    reason: run.ok ? null : (run.error || 'failed'),
    exitCode: run.exitCode ?? null,
    tail: run.detail || run.tail || null,
  });
  notifyRadarScanDone(finished);
  return { ok: true, enabled: true, job: finished, checked: tally.checked, replied: tally.replied, repliedSources: tally.sources };
}

// The disk tally for a follow-up job: an enumerated target counts CHECKED when its
// radarFollowup.lastCheckedTs is at/after the job start, and REPLIED when it now carries the
// terminal author_replied stamped in this window (enumeration excluded already-terminal
// targets, so a terminal state + a fresh lastCheckedTs is NEW). Plan files are re-read from
// disk (the in-process plan store caches; the reconcile reads fresh for the same reason).
function tallyFollowupStamps(targets, sinceMs) {
  let checked = 0;
  let replied = 0;
  const sources = new Set();
  const want = new Map();
  for (const t of targets) want.set(`${t.source} ${t.externalId}`, t);
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      if (!c || !c.path || !want.size) continue;
      const absPath = path.isAbsolute(c.path) ? c.path : path.resolve(activeRoot(), c.path);
      let fresh = null;
      try { fresh = JSON.parse(fs.readFileSync(absPath, 'utf8')); } catch { continue; }
      for (const p of fresh.posts || []) {
        const rr = p && p.radarReplyTo;
        if (!rr || !rr.externalId) continue;
        const key = `${String(rr.source || '').toLowerCase()} ${rr.externalId}`;
        if (!want.has(key)) continue;
        const ts = Date.parse((p.radarFollowup && p.radarFollowup.lastCheckedTs) || '') || 0;
        if (ts >= sinceMs) {
          checked += 1;
          if (p.radarReplyState === 'author_replied') { replied += 1; sources.add(String(rr.source || '').toLowerCase()); }
        }
        want.delete(key); // each target counts once
      }
    }
  } catch { /* plan store unreadable -> the ledger half still counts */ }
  const state = radarState();
  for (const e of state.radar.copyPosted || []) {
    const key = `${String(e.source || '').toLowerCase()} ${e.externalId}`;
    if (!want.has(key)) continue;
    const ts = Date.parse((e.radarFollowup && e.radarFollowup.lastCheckedTs) || '') || 0;
    if (ts >= sinceMs) {
      checked += 1;
      if (e.radarReplyState === 'author_replied') { replied += 1; sources.add(String(e.source || '').toLowerCase()); }
    }
    want.delete(key);
  }
  return { checked, replied, sources: [...sources] };
}

async function execGeoJob({ job, boundClientId, radar, providerId, geoQuestions }) {
  const onEvent = jobActivityRecorder(job.id, providerId);
  const competitors = (radar.queries || []).flatMap((q) => (Array.isArray(q.competitors) ? q.competitors : []));
  let run;
  try {
    run = await runAgentJob({
      providerId,
      prompt: radarGeoPrompt(geoQuestions, { clientId: boundClientId, brandName: activeBrandName(boundClientId), competitors, noteLocale: getPosting().locale || null }),
      allowedTools: [...AGENT_GEO_TOOLS],
      jobId: job.id,
      stream: true,
      onEvent,
    });
  } catch (err) {
    run = { ok: false, error: 'agent_error', tail: err?.message || String(err), exitCode: null };
  }

  const finished = finishJob(job.id, {
    phase: null,
    state: run.ok ? 'done' : 'failed',
    reason: run.ok ? null : (run.error || 'failed'),
    exitCode: run.exitCode ?? null,
    tail: run.detail || run.tail || null,
  });
  notifyRadarScanDone(finished);
  return { ok: true, enabled: true, job: finished };
}

// ---- the query tuner (relevance plan 1e) -------------------------------------------------
// What one tune run changed, applied. Query changes (excludeKeywords / minScore / disable) go
// through writeQueriesWithRetry (the FULL queries array, ifRev, one retry on a revision clash);
// mutes, proposals, the log and the per-search tune clocks are state. Every applied change gets a
// tuneLog row with its before/after, which is what Undo reads.
function applyTuneResult({ v, due, now = Date.now(), actor = 'radar-tuner' }) {
  const at = new Date(now).toISOString();
  const queryChanges = v.narrowing.filter((c) => c.kind === 'excludeKeywords' || c.kind === 'minScore' || c.kind === 'disable');
  const muteChanges = v.narrowing.filter((c) => c.kind === 'muteAuthor' || c.kind === 'muteDomain');
  const logs = [];
  let configError = null;
  if (queryChanges.length) {
    const res = writeQueriesWithRetry({
      actor,
      mutate: (current) => {
        const out = applyQueryChanges(current, queryChanges);
        return out.made.length ? out : { error: 'nothing to change' };
      },
    });
    if (res.ok) {
      const why = (m) => (queryChanges.find((c) => c.queryId === m.queryId && c.kind === m.kind) || {}).why || null;
      for (const m of res.extra.made) logs.push({ id: tuneId('tl'), at, ...m, auto: true, why: why(m) });
    } else if (res.message !== 'nothing to change') {
      configError = res.code || 'engine_failure';
    }
  }
  const state = radarState();
  for (const c of muteChanges) {
    const kind = c.kind === 'muteAuthor' ? 'authors' : 'domains';
    const exists = state.radar.muted[kind].some((e) => String((e && typeof e === 'object' ? e.value : e) || '').toLowerCase() === c.value
      && (kind === 'domains' || !c.source || !e || !e.source || e.source === c.source));
    if (exists) continue;
    const id = tuneId('tl');
    state.radar.muted[kind].push({ value: c.value, at, by: 'tuner', logId: id, ...(c.source ? { source: c.source } : {}) });
    logs.push({ id, at, queryId: c.queryId, kind: c.kind, before: null, after: c.value, ...(c.source ? { source: c.source } : {}), auto: true, why: c.why || null });
  }
  // Broadening: proposals only. A proposal the owner already has (open) or already turned down
  // (dismissed) is not proposed again.
  const sig = (p) => `${p.queryId} ${p.kind} ${JSON.stringify(p.add || p.query || null).toLowerCase()}`;
  const known = new Set(state.radar.tuneProposals.map(sig));
  let proposed = 0;
  for (const p of v.proposals) {
    if (known.has(sig(p))) continue;
    known.add(sig(p));
    state.radar.tuneProposals.push({ id: tuneId('tp'), at, ...p, status: 'open' });
    proposed += 1;
  }
  state.radar.tuneProposals = state.radar.tuneProposals.slice(-TUNE_PROPOSAL_CAP);
  state.radar.tuneLog = [...state.radar.tuneLog, ...logs].slice(-TUNE_LOG_CAP);
  // The per-search tune clock: the trigger counts "less" + "skipped" from here on, the week restarts.
  for (const q of due) {
    const e = queryStatsOf(state.radar.queryStats, q.id);
    if (!e) continue;
    state.radar.queryStats[q.id] = { ...e, tunedAt: at, lessAtTune: e.less, skippedAtTune: e.skipped };
  }
  saveState();
  return { applied: logs.length, proposed, rejected: v.rejected, configError };
}

async function execTuneJob({ job, providerId, radar, due }) {
  const st = radarState();
  const prompt = radarTunePrompt({ brand: radar.brand || null, clientId: alsClientId(), queries: due, stats: st.radar.queryStats, feedback: st.radar.feedback });
  finishJob(job.id, { phase: 'tuning' });
  let res;
  try {
    res = await runJsonAgentJob({ providerId, prompt, model: null, timeoutMs: TUNE_TIMEOUT_MS });
  } catch (err) {
    res = { ok: false, error: 'agent_error', detail: String((err && err.message) || err).slice(0, 300) };
  }
  let finished;
  if (!res.ok) {
    finished = finishJob(job.id, { phase: null, state: 'failed', reason: res.error || 'failed', tail: res.detail || null });
  } else {
    // Validated against the searches the job was SHOWN, with the stats it was shown: a change to
    // any other search, or a "disable" the numbers do not back, never lands.
    const v = validateTuneOutput(res.data, { queries: due, stats: radarState().radar.queryStats });
    if (!v.ok) {
      finished = finishJob(job.id, { phase: null, state: 'failed', reason: 'bad_output', tail: null });
    } else {
      const out = applyTuneResult({ v, due });
      finished = finishJob(job.id, { phase: null, state: 'done', reason: out.configError ? 'config_write_failed' : null, applied: out.applied, proposed: out.proposed, rejected: out.rejected });
    }
  }
  return { ok: true, enabled: true, job: finished };
}

// The tuner's one verb (radar_tune / POST /api/radar/tune): run a tune now, apply or dismiss a
// proposal, or undo a logged change. LOCAL writes except `run`, which spawns the operator's agent.
export const RADAR_TUNE_ACTIONS = Object.freeze(['run', 'apply', 'dismiss', 'undo']);
export async function radarTune({ clientId, action, proposalId, logId, actor, wait = true } = {}) {
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const act = String(action || '').trim();
  if (!RADAR_TUNE_ACTIONS.includes(act)) return errorBody('invalid_input', `action must be one of ${RADAR_TUNE_ACTIONS.join('|')}`);
  if (act === 'run') return radarAgentScan({ clientId, actor, scope: 'tune', force: true, wait });
  const who = actor.trim();
  const at = new Date().toISOString();

  if (act === 'apply' || act === 'dismiss') {
    const pid = String(proposalId || '').trim();
    if (!pid) return errorBody('invalid_input', 'proposalId is required (from radar_list tune.proposals[].id)');
    const p = radarState().radar.tuneProposals.find((x) => x && x.id === pid);
    if (!p || p.status !== 'open') return errorBody('invalid_input', 'no open proposal with that id - read radar_list tune.proposals first');
    if (act === 'dismiss') {
      Object.assign(p, { status: 'dismissed', decidedAt: at, decidedBy: who });
      saveState();
      return { ok: true, action: 'dismiss', proposalId: pid };
    }
    let made = null;
    const res = writeQueriesWithRetry({
      actor: who,
      mutate: (current) => {
        if (!current.some((q) => q && q.id === p.queryId)) return { error: 'the search this proposal belongs to no longer exists' };
        if (p.kind === 'newQuery') {
          const id = newQueryId(p.query.label, current);
          made = { queryId: p.queryId, kind: 'newQuery', before: null, after: id };
          return { queries: [...current, { id, ...p.query }] };
        }
        const out = applyQueryChanges(current, [p]);
        if (!out.made.length) return { error: 'the search already has these values' };
        made = out.made[0];
        return out;
      },
    });
    if (!res.ok) return res;
    const st = radarState();
    const live = st.radar.tuneProposals.find((x) => x && x.id === pid);
    if (live) Object.assign(live, { status: 'applied', decidedAt: at, decidedBy: who });
    const log = { id: tuneId('tl'), at, ...made, auto: false, proposalId: pid, why: p.why || null };
    st.radar.tuneLog = [...st.radar.tuneLog, log].slice(-TUNE_LOG_CAP);
    saveState();
    return { ok: true, action: 'apply', proposalId: pid, log };
  }

  // undo
  const lid = String(logId || '').trim();
  if (!lid) return errorBody('invalid_input', 'logId is required (from radar_list tune.log[].id)');
  const log = radarState().radar.tuneLog.find((x) => x && x.id === lid);
  if (!log || log.undoneAt) return errorBody('invalid_input', 'no change with that id to undo - read radar_list tune.log first');
  if (log.kind === 'muteAuthor' || log.kind === 'muteDomain') {
    const st = radarState();
    const kind = log.kind === 'muteAuthor' ? 'authors' : 'domains';
    st.radar.muted[kind] = st.radar.muted[kind].filter((e) => !(e && e.logId === lid));
  } else {
    const res = writeQueriesWithRetry({
      actor: who,
      mutate: (current) => {
        const out = revertQueryChange(current, log);
        if (out.ok) return out;
        return out.error === 'changed_since'
          ? { error: 'the search was changed since this tune; edit it in Settings instead', code: 'stale_write' }
          : { error: 'the search this change belongs to no longer exists', code: 'invalid_input' };
      },
    });
    if (!res.ok) return res;
  }
  const st = radarState();
  const live = st.radar.tuneLog.find((x) => x && x.id === lid);
  if (live) Object.assign(live, { undoneAt: at, undoneBy: who });
  saveState();
  return { ok: true, action: 'undo', logId: lid };
}

export async function radarAgentScan({ clientId, queryId, actor, cadence, scope, target, sources, force = false, wait = true } = {}) {
  void cadence; // deprecated: per-query cadence retired (global posting.radar.dailyEnabled now); still accepted so an older caller never errors
  // NOT `void clientId` - the ONE write in this file that genuinely needs the id, not just the
  // bound root. Every other write is already inside withClient and simply uses activeRoot();
  // this one has to TELL A SEPARATE PROCESS which client to file its findings against, and a
  // process cannot inherit AsyncLocalStorage. `|| alsClientId()` (lib/context.mjs boundClientId)
  // resolves the withClient binding FIRST - the scheduler tick calls this with no clientId from
  // inside withClient(clientRoot(id)), and the registry's activeClientId is whichever client the
  // operator's GUI happens to have open, NOT the client this sweep is for. Reading the registry
  // here is exactly how months of daily scans embedded the WRONG clientId in the child prompt
  // (campaign computed for client A, findings filed against client B - the 2026-08-31 audit's
  // L2/L9). MCP/HTTP entries are unchanged: callTool/handleApi bind the same id they resolved.
  const boundClientId = clientId || alsClientId();
  // Captured once for the guards, the withClient re-binding, and the pipeline-flag cleanup - the
  // detached continuation runs after our caller's AsyncLocalStorage scope unwinds, so activeRoot()
  // inside a .finally could resolve differently; this is the stable client key.
  const root = activeRoot();
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const posting = getPosting();
  const radar = posting.radar || {};
  if (radar.enabled !== true) return { ok: true, enabled: false, job: null };

  const agentCfg = radar.agent || {};
  const providerId = String(agentCfg.provider || '');
  if (!providerId) return errorBody('not_configured', 'no agent provider is connected - open Setup and connect your agent (Radar scanning runs on YOUR agent, there is no fallback)');

  // ---- scope:'geo' - the standalone KI-Sichtbarkeit recheck (the per-card "Jetzt pruefen") -------
  // One cheap spawn that only checks the owner's buying questions and records footprint; no signal
  // research, no drafting. Shares the one-job-per-client guard so it never runs beside a full scan.
  if (scope === 'geo') {
    const geoQuestions = radarGeoQuestions(radar);
    if (!geoQuestions.length) return errorBody('invalid_input', 'no KI-Sichtbarkeit questions saved - add one in Radar settings before rechecking');
    if (isJobRunning() || activePipelines.has(root)) return errorBody('in_flight', 'an agent job is already running for this client - stop it or wait for it to finish', { retryAfter: 30 });
    // Stage 1: create the running row synchronously, then run the check DETACHED. A geo recheck is
    // a live spawn too, and awaiting it here is what let the browser's multi-second POST die at the
    // network layer and dump a raw "Load failed". The row is saved before we return, so the panel
    // renders it from GET /api/radar polling. wait:true (the MCP twin) still returns the result.
    const geoState = radarState();
    const geoJob = newJob(null, providerId, [], 'geo', actor);
    geoState.radar.jobs = [geoJob, ...geoState.radar.jobs].slice(0, RADAR_JOB_CAP);
    saveState();
    activePipelines.add(root);
    const gp = withClient(root, () => execGeoJob({ job: geoJob, boundClientId, radar, providerId, geoQuestions })).finally(() => activePipelines.delete(root));
    if (wait) return await gp;
    gp.catch(() => {});
    return { ok: true, enabled: true, job: geoJob };
  }

  // ---- scope:'draft-one' - the operator's draft-THIS-signal-for-review tap -----------------------
  // The "Wird automatisch gepostet" badge's action: the agent drafts a reply for exactly one
  // cached signal NOW, with the fence armed holdApproval - the auto-reply policy stands down and
  // the draft lands PENDING for the human who asked to read it. No research spawn, one cheap
  // drafting spawn. Auto-post for every untapped signal is untouched.
  if (scope === 'draft-one') {
    const src = String(target?.source || '').trim().toLowerCase();
    const ext = String(target?.externalId || '').trim();
    if (!src || !ext) return errorBody('invalid_input', 'scope:"draft-one" needs target { source, externalId } (from radar_list items[])');
    const st0 = radarState();
    const sig = (st0.radar.signals || []).find((s) => s && s.source === src && s.externalId === ext);
    if (!sig) return errorBody('invalid_input', 'target signal is not in the cached feed - run a scan first');
    if (sig.draft) return errorBody('invalid_input', 'this signal already carries a draft - open it on the card');
    if (countRadarRepliesFor([sig]) > 0) return errorBody('invalid_input', 'this signal already has a queued or posted reply');
    const draftCampaign = defaultRadarCampaign();
    const copyLane = radarCopyDraftSources(radar, radarSourceRows()).includes(src);
    if (!draftCampaign && !copyLane) return errorBody('invalid_input', 'no active campaign to file the reply under - create one in the planner first');
    if (isJobRunning() || activePipelines.has(root)) return errorBody('in_flight', 'an agent job is already running for this client - stop it or wait for it to finish', { retryAfter: 30 });
    const doState = radarState();
    const doJob = newJob(null, providerId, [src], 'draft-one', actor);
    // The target key rides the job row so the one signal card can render its own busy
    // state ("Entwurf wird erstellt") while the child runs - same `source externalId`
    // key the fence and the DOM anchor use.
    doJob.target = signalKey(sig);
    doState.radar.jobs = [doJob, ...doState.radar.jobs].slice(0, RADAR_JOB_CAP);
    saveState();
    activePipelines.add(root);
    const dp = withClient(root, async () => {
      const onEvent = jobActivityRecorder(doJob.id, providerId);
      finishJob(doJob.id, { phase: 'drafting', draftTargets: 1 });
      // ARM THE FENCE for exactly this signal, WITH the review hold (see queueRadarReply).
      beginDraftFence([signalKey(sig)], { holdApproval: true });
      let draftRun;
      try {
        draftRun = await runAgentJob({
          providerId,
          prompt: radarDraftPrompt([sig], {
            voice: (getPosting().radar || {}).replyVoiceDefault || '',
            brand: (getPosting().radar || {}).brand || null,
            copySources: radarCopyDraftSources(getPosting().radar, radarSourceRows()),
            campaign: draftCampaign,
            clientId: boundClientId,
            // Held for review BY CONSTRUCTION: this child's words never post unread.
            autoPosts: false,
            // The operator picked this exact thread; a threshold skip would be refusing them.
            minScore: null,
            noteLocale: getPosting().locale || null,
          }),
          allowedTools: [...AGENT_DRAFT_TOOLS],
          model: ((getPosting().radar || {}).agent || {}).draftModel || null,
          jobId: doJob.id,
          stream: true,
          onEvent,
        });
      } finally {
        endDraftFence();
      }
      // The tally is OURS (spec 41 §4.5): count what exists on disk, never the child's claim.
      const drafted = countRadarRepliesFor([sig]) + countCopyDraftsFor([sig]);
      // An agent that examined the thread and WROTE nothing made a decision, not an error.
      // Stamp it on the signal so the pre-fire badge stops predicting an auto-post the agent
      // already declined (best-effort: a later re-scan may replace the signal object).
      if (draftRun.ok && drafted === 0) {
        const st1 = radarState();
        const live = (st1.radar.signals || []).find((s) => s && s.source === src && s.externalId === ext);
        if (live) {
          live.agentDeclined = { ts: new Date().toISOString(), reason: String(draftRun.detail || draftRun.tail || '').slice(0, RADAR_FIELD_CAP) || null };
          saveState();
        }
      }
      const finished = finishJob(doJob.id, {
        phase: null,
        drafted,
        state: draftRun.ok ? 'done' : 'failed',
        reason: draftRun.ok ? (drafted > 0 ? null : 'declined') : (draftRun.error || 'failed'),
        exitCode: draftRun.exitCode ?? null,
        tail: draftRun.detail || draftRun.tail || null,
      });
      notifyRadarScanDone(finished);
      return { ok: true, enabled: true, job: finished };
    }).finally(() => activePipelines.delete(root));
    if (wait) return await dp;
    dp.catch(() => {});
    return { ok: true, enabled: true, job: doJob };
  }

  // ---- scope:'followup' - the agent-lane author-reply read (owner decision 4) ------------------
  // The x/youtube/nostr twin of the engine-verb reconcile. The SERVER enumerates the due
  // targets (never the child), spawns ONE read-and-report child with the follow-up fence
  // armed for exactly those keys, and tallies from disk afterwards. Budget-wise it sits
  // with scope:'geo' BEFORE the scheduler budget gate below: the CALLER owns the spend
  // decision (the scheduled reconcile refuses over-budget before spawning; a forced check
  // is the operator's own money) - and the job row still counts toward agentJobsToday by
  // construction, so the budget is respected without a second gate.
  if (scope === 'followup') {
    const due = agentFollowupTargets();
    // ZERO due targets -> no spawn, no job row, no spend. An honest empty, not a failure.
    if (!due.length) return { ok: true, enabled: true, job: null, checked: 0, replied: 0 };
    if (isJobRunning() || activePipelines.has(root)) return errorBody('in_flight', 'an agent job is already running for this client - stop it or wait for it to finish', { retryAfter: 30 });
    const targets = due.slice(0, FOLLOWUP_MAX_PER_RUN);
    const fuState = radarState();
    const fuJob = newJob(null, providerId, [...new Set(targets.map((t) => t.source))], 'followup', actor);
    // Additive row facts: how many targets this job carries (the cap made visible) and the
    // disk-counted results (finished by execFollowupJob).
    fuJob.targets = targets.length;
    fuJob.checked = 0;
    fuJob.replied = 0;
    fuState.radar.jobs = [fuJob, ...fuState.radar.jobs].slice(0, RADAR_JOB_CAP);
    saveState();
    activePipelines.add(root);
    const fp = withClient(root, () => execFollowupJob({ job: fuJob, boundClientId, providerId, targets })).finally(() => activePipelines.delete(root));
    if (wait) return await fp;
    fp.catch(() => {});
    return { ok: true, enabled: true, job: fuJob };
  }

  // ---- scope:'tune' - the query tuner (relevance plan 1e) -------------------------------------
  // The SERVER picks the searches whose learning calls for a tune (lib/radar-tuner.mjs
  // tuneCandidates: >= 5 new "not relevant" since the last tune, or a week and >= 10 shown;
  // `force`, the owner's own "tune now", takes any search with learning to read). Zero due = no
  // spawn, no job row, no spend. One tool-less spawn covers them all, under the same
  // one-job-per-client guard as every other scope.
  if (scope === 'tune') {
    const st0 = radarState();
    const due = tuneCandidates(radar.queries, st0.radar.queryStats, st0.radar.feedback, Date.now(), { force: force === true });
    if (!due.length) return { ok: true, enabled: true, job: null, tuned: 0 };
    if (isJobRunning() || activePipelines.has(root)) return errorBody('in_flight', 'an agent job is already running for this client - stop it or wait for it to finish', { retryAfter: 30 });
    const tuState = radarState();
    const tuJob = newJob(null, providerId, [], 'tune', actor);
    tuJob.queryIds = due.map((q) => q.id);
    tuState.radar.jobs = [tuJob, ...tuState.radar.jobs].slice(0, RADAR_JOB_CAP);
    saveState();
    activePipelines.add(root);
    const tp = withClient(root, () => execTuneJob({ job: tuJob, providerId, radar, due })).finally(() => activePipelines.delete(root));
    if (wait) return await tp;
    tp.catch(() => {});
    return { ok: true, enabled: true, job: tuJob };
  }

  // Every enabled query (per-query cadence retired; the daily arming is the global
  // posting.radar.dailyEnabled switch, applied in radar-sweep.mjs before we get here).
  const queries = radarQueriesToRun(radar, queryId);
  if (!queries.length) {
    return errorBody('invalid_input', queryId
      ? `queryId must resolve to an enabled saved query (posting.radar.queries[].id); read them with config_get first`
      : 'no enabled Radar queries - add one before scanning');
  }

  // Refuse a second child BEFORE writing a job row, so a double-click leaves no orphan
  // `running` row that nothing will ever finish. The activePipelines flag also closes the
  // between-lane gap (Stage 4), where the per-source loop is mid-pipeline but no child is live.
  if (isJobRunning() || activePipelines.has(root)) return errorBody('in_flight', 'an agent research job is already running for this client - stop it or wait for it to finish', { retryAfter: 30 });

  const state = radarState();

  // The budget binds the AUTONOMOUS path only (spec 41 S7). An operator pressing Scan now is
  // making the spend decision in the moment, with the cost stated on the button - refusing
  // them because a scheduled job already ran today would be pendpost second-guessing a human
  // about their own money. `dailyBudget` exists to bound what runs while NOBODY is watching.
  if (actor.trim() === 'scheduler') {
    const budget = Number.isInteger(agentCfg.dailyBudget) ? agentCfg.dailyBudget : 1;
    // Mirrors agentJobsToday() in radar-sweep.mjs (kept inline - importing it here would be a
    // cycle): a limit-refused job spent nothing, so it does not consume the unattended budget;
    // and (L7) only scheduler-actor FEED rows count - manual scans are budget-exempt, and
    // geo/followup/draft-one rows are separately gated. Legacy actor-less rows count.
    const spent = (state.radar.jobs || []).filter((j) => j.reason !== 'limit'
      && (Date.parse(j.startedAt) || 0) > Date.now() - 24 * 3600 * 1000
      && (j.scope || 'feed') === 'feed'
      && (!j.actor || j.actor === 'scheduler')).length;
    if (spent >= budget) return errorBody('disabled', `daily agent budget reached (${spent}/${budget} jobs in the last 24h)`);
  }
  // The effective scan scope (WP6): Setup-card flags + auto-ready connected lanes decide
  // where the brief points the agent. accountStatus is the same connection evidence the
  // Setup page reads, so the toggle and the brief can never disagree. Computed BEFORE the
  // job row so the row carries the same set the brief does.
  const acct = accountStatus();
  const scanSources = effectiveRadarSources(radar, (id) => {
    // accountStatus() is keyed by LANE, not radar source id: Instagram lives under the
    // `meta` lane (there is no top-level `instagram` key), so map it or auto-arm-on-connect
    // would never fire for an `instagram` source. linkedin/x/youtube/nostr key directly.
    const a = acct[id === 'instagram' ? 'meta' : id];
    return Boolean(a && (a.authenticated || a.configured));
  }, posting.skippedPlatforms);
  // The agent researches only the AGENT-FOUND sources (search:false: x/youtube/nostr/linkedin/
  // instagram). The SEARCH lanes (reddit/mastodon/bluesky/hackernews) are the native ENGINE's
  // job (runRadarScan, real API search) - having the agent WebFetch them is wasted budget (Reddit
  // is even blocked for the agent) and, because lanes run sequentially under the 15-min job cap,
  // it pushes the agent-found lanes to the back where they may never run. Fallback: if nothing is
  // agent-found, keep the full set so a GEO-only feed scan still has a lane to ride. The job row
  // keeps the full `scanSources` (coverage = engine + agent), so the strip is unchanged.
  // Radar 2.0 step 3: with the X engine search on, X is the engine's job too (fresh API reads).
  const researchSources = agentResearchSources(scanSources, { xEngine: xSearchActive(radar, { skippedPlatforms: posting.skippedPlatforms }) });
  let scanLanes = researchSources.length ? researchSources : scanSources;
  // Wave 1 R3 (2026-09-04): an OPTIONAL `sources` narrows the research to exactly those lanes -
  // the daily resume (radar-sweep.mjs resumeFailedLanes) re-runs only the lanes that died at
  // their slice, and an operator/agent can re-run one lane without re-spending on the rest.
  // Validated against BOTH fences: a key of RADAR_CAPABILITIES (a real source id) AND a member
  // of the effective scan set above (the operator's toggles + connections still decide what may
  // be researched at all - `sources` can narrow that set, never widen it). The job row keeps the
  // full `scanSources` as its coverage strip; `lanes` below names what this job actually ran.
  if (sources !== undefined && sources !== null) {
    if (!Array.isArray(sources) || !sources.length || !sources.every((x) => typeof x === 'string' && x.trim())) {
      return errorBody('invalid_input', 'sources must be a non-empty array of radar source ids (e.g. ["x","youtube"])');
    }
    const want = [...new Set(sources.map((x) => x.trim().toLowerCase()))];
    const unknown = want.filter((x) => !RADAR_CAPABILITIES[x]);
    if (unknown.length) return errorBody('invalid_input', `unknown radar source '${unknown[0]}' (sources: ${Object.keys(RADAR_CAPABILITIES).join(', ')})`);
    const outside = want.filter((x) => !scanSources.includes(x));
    if (outside.length) return errorBody('invalid_input', `source '${outside[0]}' is not in the effective scan set (${scanSources.join(', ') || 'none'}) - enable it in Setup (posting.radar.sources) or connect its lane first`);
    scanLanes = want;
  }

  const job = newJob(queryId, providerId, scanSources, 'feed', actor);
  // Additive row fact (R3): the lanes this job researches - the narrowed set when `sources` was
  // given, else the derived agent-found subset. `sources` above stays the coverage strip.
  job.lanes = [...scanLanes];
  // Spec 55: the extra research tools this job's child holds (names only; the server definitions
  // stay in the per-job file). Absent when none are configured, so an unconfigured job row is
  // byte-identical to before.
  const extra = scanExtraTools(agentCfg);
  if (extra.tools.length || extra.unavailable.length) job.extraTools = { active: [...extra.tools], unavailable: extra.unavailable.slice(0, EXTRA_TOOLS_ROW_CAP) };
  state.radar.jobs = [job, ...state.radar.jobs].slice(0, RADAR_JOB_CAP);
  saveState();

  // Stage 1: run the scan DETACHED. The running row is already saved above, and useSignals polls
  // GET /api/radar every 3s while a job runs - so the multi-minute agent spawn does NOT need the
  // browser to hold the POST open (that is exactly what died at the network layer and dumped a raw
  // "Load failed" into the panel). withClient(root) keeps this client's AsyncLocalStorage alive
  // across the detached awaits; wait:true (the MCP twin, the scheduler) still awaits the settle.
  activePipelines.add(root);
  const p = withClient(root, async () => {
  const maxPerRun = Number.isInteger(agentCfg.maxPerRun) ? agentCfg.maxPerRun : AGENT_MAX_PER_RUN_DEFAULT;

  // ARM THE FENCE FOR THE WHOLE JOB, empty during research (spec 42 §4.3).
  //
  // The research child has NO business queueing a reply - its allow-list does not carry
  // radar_queue_reply, and `--allowed-tools` is a real, enforced fence (proven 2026-07-15). But that
  // fence lives in someone else's binary, and this one does not: a test with a stub that ignored the
  // CLI's permission layer queued an arbitrary reply here and had it AUTO-APPROVED. That stub was
  // unfaithful to the real CLI and entirely faithful to the question worth asking, which is what
  // happens when the only thing standing between an untrusted child and the publish path is a flag
  // we do not own. An empty fence costs one Set lookup and answers it.

  // One recorder for the WHOLE job: research and drafting write into the same transcript,
  // exactly as the row displays them - one job, two spawns.
  const onEvent = jobActivityRecorder(job.id, providerId);

  // Fold the KI-Sichtbarkeit check into THIS research spawn when the owner has buying questions
  // saved (owner decision: "scan does it + per-card recheck"). Near-zero extra cost - the same
  // child, one added instruction block and one extra tool. Absent -> the scan is exactly as before.
  const geoQuestions = radarGeoQuestions(radar);
  const geoContext = geoQuestions.length
    ? { questions: geoQuestions, brandName: activeBrandName(boundClientId), competitors: queries.flatMap((q) => (Array.isArray(q.competitors) ? q.competitors : [])) }
    : null;

  // Stage 4: PER-SOURCE ISOLATION. The one-child chokepoint (lib/agent-runner.mjs) refuses a second
  // concurrent spawn per client - by design, for cost + tally soundness - so isolation is SEQUENTIAL:
  // one research spawn per source, each with its own slice of the budget. A source that hangs dies at
  // its own sub-cap; the others still land, and signals ingest onto the running row as each lane runs.
  // The GEO buying-question check folds into the LAST lane only (once, no N-fold duplicate checks),
  // and only when the deadline still leaves room - signal research runs first and is never starved
  // by the 10-question visibility check (see the loop's laneGeo guard). The SCHEDULER packs exactly
  // like a manual scan (Wave 1 R1, 2026-09-04): the
  // old scheduler-only single-spawn exception was justified by "the daily budget counts jobs, not
  // spawns" - and it still does (one job row, however many spawns), so the exception bought nothing
  // but the cap-death the packing exists to prevent. A single-source scan => one combined spawn.
  // (agent.perSourceIsolation was a DEAD read here: never in the validator or the defaults, so no
  // config could ever set it - the planner alone decides the spawn count.)
  // The per-spawn slice FOLLOWS THE WORK (incident 2026-09-04): one lane per spawn only while
  // each spawn can still fit every saved query; otherwise lanes pack into fewer, longer spawns,
  // and in the limit into today's one combined spawn. The packed slices never sum past
  // AGENT_TIMEOUT_MS, so the job's total wall-clock (and the stale-repair bound) is unchanged.
  const { lanes, perLaneMs } = planAgentScanLanes({ actor, scanLanes, queryCount: queries.length });
  const sourceResults = {};
  let stoppedMid = false;
  let run = null;
  // FAIL-SAFE (2026-09-06): ONE overall deadline for the whole scan. Before, per-lane retries
  // (researchWithRetry, up to 2 attempts each) could push the total past AGENT_TIMEOUT into the
  // 20-min stale-repair cut (repairStaleRadarJobs), which then marked a STILL-RUNNING job
  // failed/stale - the exact 20-min death seen on 2026-09-06. Now: each lane gets the SMALLER of
  // its planned slice and the time actually left; a lane retries only if a full retry still fits;
  // and once the budget is spent the loop STOPS starting lanes and settles clean partial_timeout
  // with whatever already ingested. Many small, individually-bounded searches - never one monolith
  // that runs until the watchdog kills it. LANE_FLOOR: below this a spawn can't do useful work.
  const LANE_FLOOR_MS = 30_000;
  const scanDeadline = Date.now() + AGENT_TIMEOUT_MS;
  // The owner's per-signal steering (state.radar.feedback) rides each query as a transient
  // `feedback` field, so the brief lists "not relevant" / "more like these" examples under the
  // query they belong to. Read once per scan; never written back to config.
  const feedbackMap = radarState().radar.feedback || {};
  const queriesWithFeedback = queries.map((q) => (q && feedbackMap[q.id] ? { ...q, feedback: feedbackMap[q.id] } : q));
  beginDraftFence([]);
  try {
    for (let i = 0; i < lanes.length; i++) {
      const remaining = scanDeadline - Date.now();
      if (remaining < LANE_FLOOR_MS) break; // budget spent: stop cleanly, keep what already landed
      const laneSources = lanes[i];
      // GEO folds into the LAST lane, not the first, so the 10-question KI-Sichtbarkeit check never
      // STARVES signal research (it did: a single-lane scan for one client spent its whole budget on GEO
      // and ingested nothing). And only when the deadline still leaves room for it - else it is the
      // first thing dropped, because a found buying-signal is worth more than a visibility check.
      const laneGeo = (i === lanes.length - 1 && remaining > LANE_FLOOR_MS * 3) ? geoContext : null;
      // The lane's own budget: never more than the time left, so no lane can overrun the deadline.
      const laneMs = Math.max(LANE_FLOOR_MS, Math.min(perLaneMs, remaining));
      // Retry only if a SECOND full attempt (plus the 2s backoff) still fits before the deadline.
      const laneAttempts = remaining >= laneMs * 2 + 3_000 ? 2 : 1;
      // Stage 3 retry applies PER LANE; the fence stays armed across the whole loop.
      const laneRun = await researchWithRetry(job, {
        providerId,
        // noteLocale: the closing log line renders in the operator's UI + digest, so it follows
        // posting.locale (the UI language), NOT getContentLocale() - a de-CH dashboard posting
        // English content still reads its own job notes in German.
        // noteLocale = getPosting().locale (the UI-log language); searchLocale = radarSearchLocale
        // (the SEARCH language + regional-source default). Deliberately two different locales: a
        // de-CH dashboard posting English content reads its job notes in German, but the search
        // follows the QUERIES' own lang, then the brand's explicit contentLanguage, and never the
        // UI locale (Radar 2.0 step 1: getContentLocale() fell back to posting.locale, so a de-CH
        // dashboard over English queries searched in German). ALS-bound: THIS client's posting.
        prompt: radarScanPrompt(queriesWithFeedback, maxPerRun, boundClientId, laneSources, laneGeo, getPosting().locale || null, radar.brand || null, radar.lookbackDays, laneMs, radarSearchLocale(queriesWithFeedback, getPosting()), extra.tools),
        // footprint_log is a local state append (no publish, no reach); added only when there are
        // questions to check, so a scan with no GEO config keeps the exact same minimal allow-list.
        // Spec 55: plus the owner's extra read-only tools (exact names, http/sse servers only).
        allowedTools: [...AGENT_SCAN_TOOLS, ...(laneGeo ? ['mcp__pendpost__radar_footprint_log'] : []), ...extra.tools],
        ...(extra.tools.length ? { mcpServers: extra.servers } : {}),
        timeoutMs: laneMs,
        jobId: job.id,
        stream: true,
        onEvent,
      }, { maxAttempts: laneAttempts });
      for (const s of laneSources) sourceResults[s] = laneRun.ok ? { ok: true } : { ok: false, error: laneRun.error };
      run = laneRun; // keep the last lane's envelope for tail/detail/exitCode
      if (laneRun.stopped) { stoppedMid = true; break; } // operator Stop halts the whole loop
    }
  } finally {
    endDraftFence();
  }

  // B4/D12 (audit 2026-08-31): persist the per-lane outcomes into state.radar.sources - the
  // SAME map the keyword engine writes and the panel's per-source degrade notice reads.
  // Before this, agent-scan lane failures were rolled into the job verdict but never reached
  // the sources map, so a dead x/youtube lane looked healthy on the Setup strip for as long
  // as no keyword scan touched it. Merged per source key (mergeRadarSourceRows): this scan
  // updates exactly the lanes it ran; every other source keeps its standing row.
  {
    const rows = {};
    for (const [s, r] of Object.entries(sourceResults)) {
      rows[s] = r.ok ? { ok: true } : { ok: false, error: r.error || 'agent_error', scope: RADAR_SOURCE_SCOPE[s] || null };
    }
    if (Object.keys(rows).length) {
      const st = radarState();
      st.radar.sources = mergeRadarSourceRows(st.radar.sources, rows);
      saveState();
    }
  }

  // ---- Roll the per-lane outcomes into ONE research verdict (Stage 2 partial-success folds in) ----
  //  - every lane ok             -> clean success, draft normally.
  //  - some lanes ok, some not   -> PARTIAL ('partial'): the sources that finished still landed.
  //  - no lane ok but signals in -> PARTIAL ('partial_timeout' when a lane timed out or slept): promote what
  //    already ingested rather than discard the operator's spend.
  //  - no lane ok, nothing found -> honest FAILURE with the dominant lane error.
  //  - operator Stop mid-loop    -> honest FAILURE ('stopped'), ingested signals kept, no drafting.
  // `radar_ingest` tallies onto the running row, so `accepted` is the sound count of what landed.
  const laneVals = Object.values(sourceResults);
  const laneErrors = laneVals.filter((r) => !r.ok).map((r) => r.error);
  const liveJob = runningRadarJob(radarState());
  const ingested = liveJob?.accepted || 0;
  // A8/B6: the witness count, read at the same seam as `accepted` (ingest only happens
  // during research, so this is final by the time the verdict rolls up).
  const ingestCallsSeen = liveJob?.ingestCalls || 0;
  // laneVals is empty only when there were no sources to scan; fall back to the single run's verdict.
  const researchOk = laneVals.length ? laneVals.some((r) => r.ok) : Boolean(run && run.ok);
  const anyFailed = laneVals.length ? laneVals.some((r) => !r.ok) : !researchOk;
  const partial = !stoppedMid && ((researchOk && anyFailed) || (!researchOk && ingested > 0));
  const clockErr = (e) => e === 'timeout' || e === 'sleep';
  const partialReason = researchOk ? 'partial' : ((laneErrors.some(clockErr) || (run && clockErr(run.error))) ? 'partial_timeout' : 'partial');
  // Draft when the research half succeeded OR there is a promotable partial - but never after a Stop.
  let drafted = 0;
  let autoPosted = 0;
  let draftTail = null;
  // B9 (audit 2026-08-31): WHY the drafting phase was skipped, machine-readable. The prose
  // draftTail alone left the UI/MCP nothing to key a CTA on - "done, drafted 0, no campaign"
  // was a locale-bound sentence, not a state. Research still succeeded, so the row settles
  // `done`; this field is the honest degrade marker ('no_campaign'/'disabled' today; the field,
  // not the value list, is the contract). Absent on rows where drafting ran or had nothing to draft.
  let draftSkipped = null;
  // issue #37: drafting.enabled off ⇒ research/ingest/score still run (the ranked feed is the
  // part the operator wants), the automatic draft phase is skipped entirely. Defaults true.
  const draftingEnabled = (() => { try { return (getPosting().radar || {}).drafting?.enabled !== false; } catch { return true; } })();
  // Radar 2.0 step 2: what the research child ingested WITHOUT the structured fields (author role,
  // intent, replyable) is classified here, between the two spawns, so the draft pick below and the
  // inbox only ever see signals whose facts are known. The research child has exited, so the
  // one-child lock is free; a judge that cannot run leaves them unclassified (not actionable) for
  // the next pass. Best-effort: a judge hiccup never fails the research that already landed.
  if (!stoppedMid && (researchOk || partial)) {
    try { const c = await classifyStoredSignals(getPosting().radar || {}); if (c.pending) finishJob(job.id, { classified: c.classified, classifyDropped: c.dropped }); } catch { /* the signals stay unclassified (not actionable); the next pass retries */ }
  }
  if (!stoppedMid && (researchOk || partial) && !draftingEnabled) {
    draftTail = 'drafting is off: researched and scored signals, drafted nothing';
    draftSkipped = 'disabled';
  } else if (!stoppedMid && (researchOk || partial)) {
    // The DRAFT pick reads its own budget (drafting.maxPerRun) inside draftableSignals;
    // maxPerRun above stays the research-ingest ask only.
    let picked = draftableSignals(radarState());
    if (picked.length) {
      finishJob(job.id, { phase: 'drafting' }); // the row says which half is running
      const campaign = defaultRadarCampaign();
      // A reply-post needs a campaign to live in; a COPY draft lives on its signal and needs
      // none. With no campaign, drafting still runs for the copy-path signals rather than
      // skipping the whole phase - only the reply-post half is honestly reported as blocked.
      if (!campaign) picked = picked.filter((s) => radarCopyDraftSources(getPosting().radar, radarSourceRows()).includes(s.source));
      if (!picked.length) {
        // S6's sibling: honest, and NOT a failure of the research that already landed.
        draftTail = 'found signals but drafted nothing: no campaign to file replies under';
        draftSkipped = 'no_campaign';
      } else {
        // After the campaign filter, so the row's "N threads picked" is the number the child
        // actually drafts for. Additive progress detail, nulled with `phase` when the job settles.
        finishJob(job.id, { draftTargets: picked.length });
        const policy = (getPosting().autoApprove || {}).radarReplies || {};
        // The child is told whether its words post unread. It should know - it changes how it writes.
        const autoPosts = policy.enabled === true && Array.isArray(policy.lanes) && policy.lanes.length > 0;
        // ARM THE FENCE around exactly this spawn, and disarm it in a finally: an armed fence that
        // outlived its job would refuse the operator's own next reply from the GUI.
        beginDraftFence(picked.map(signalKey));
        let draftRun;
        try {
          draftRun = await runAgentJob({
            providerId,
            prompt: radarDraftPrompt(picked, {
              // The dead config finally gets a reader (spec 42 §1): shipped, validated and
              // documented since spec 34, consumed by nothing until now.
              voice: (getPosting().radar || {}).replyVoiceDefault || '',
              // What the project says it offers. Empty: the draft says nothing about it (radarBrandFacts).
              brand: (getPosting().radar || {}).brand || null,
              copySources: radarCopyDraftSources(getPosting().radar, radarSourceRows()),
              campaign,
              clientId: boundClientId,
              autoPosts,
              // The DRAFT threshold (drafting.minScore, decoupled from the auto-post
              // policy), restated in the child's RULES: the picked list is already
              // filtered to it, and radar_queue_reply refuses below it - the line tells
              // the child a below_threshold refusal is a final skip, not a retry.
              minScore: (() => { const d = (getPosting().radar || {}).drafting || {}; return Number.isInteger(d.minScore) ? d.minScore : 30; })(),
              // No reply locale: a reply's language is the thread's, chosen by the child at
              // draft time (radarDraftPrompt's humanizerBlock matchThread mode). The
              // deterministic Layer-A backstop on the resulting createPost still routes
              // off getContentLocale(), and its fixes are locale-safe either way.
              // noteLocale governs ONLY the closing log line, which renders in the
              // operator's own UI - so it follows posting.locale, never the threads.
              noteLocale: getPosting().locale || null,
            }),
            allowedTools: [...AGENT_DRAFT_TOOLS],
            // Spec C: drafting is light, so it MAY run on a cheaper model when the owner sets one.
            // Research above keeps the operator's default. Empty/absent -> no --model, unchanged.
            model: ((getPosting().radar || {}).agent || {}).draftModel || null,
            jobId: job.id,
            stream: true,
            onEvent,
          });
        } finally {
          endDraftFence();
        }
        // The tally is OURS, again (spec 41 §4.5): count the reply posts that actually exist, never
        // the child's "I wrote 5". Copy drafts count too - they live on the signal, not in a plan.
        drafted = countRadarRepliesFor(picked) + countCopyDraftsFor(picked);
        autoPosted = countApprovedRadarRepliesFor(picked);
        if (!draftRun.ok) draftTail = draftRun.detail || draftRun.tail || null;
        else draftTail = draftRun.detail || null;
      }
    }
  }

  // Spec 50 §7.4 row 3: triage runs AFTER the draft phase of every agent scan, so it judges the
  // signals this run just landed (and any older ones still undecided) with the drafts in hand.
  // It fires whether or not drafting produced anything: a scan that found signals and drafted
  // none still has threads worth a skip decision.
  if (!stoppedMid) triggerEngageTriage('scan');

  const finished = finishJob(job.id, {
    phase: null,
    drafted,
    autoPosted,
    // R3: the per-lane verdicts, persisted on the row so the daily resume (radar-sweep.mjs
    // resumeFailedLanes) and the panel can name WHICH lanes died and why. Same shape as the
    // sources map rows written above: { ok:true } | { ok:false, error }.
    sourceResults,
    // B9: only stamped when drafting was skipped for a machine-readable reason; the field is
    // simply absent otherwise (additive - old rows and clean runs carry nothing).
    ...(draftSkipped ? { draftSkipped } : {}),
    // A promoted partial settles `done` (results DID land) with partial:true, so the row reads as an
    // amber caveat, not a red failure. A Stop is always an honest `failed` (the operator ended it).
    state: stoppedMid ? 'failed' : (researchOk || partial ? 'done' : 'failed'),
    partial: partial || undefined,
    // `reason` is the machine-readable why; `tail` is the child's own words. S6: the operator
    // sees "Not logged in - Please run /login", not a button that shrugged. A clean run (every lane
    // ok) has no reason; a partial carries its caveat; otherwise the dominant failure.
    // A8/B6: a CLEAN done with zero ingest calls and zero accepted is stamped
    // reason:'no_results' (a degrade marker on a done row, never a failure) - see
    // radarNoResultsReason. An all-dropped run (ingestCalls>0) keeps reason null: the
    // counts already show the story.
    reason: stoppedMid ? 'stopped' : ((researchOk && !anyFailed)
      ? radarNoResultsReason({ scope: job.scope, ingestCalls: ingestCallsSeen, accepted: ingested })
      : partial ? partialReason : (run?.error || laneErrors[0] || 'failed')),
    exitCode: run?.exitCode ?? null,
    // KEPT ON SUCCESS TOO, and that is not cosmetic: a job that researched for eight minutes
    // and honestly found nothing is byte-identical, in counts alone, to one that was quietly
    // broken. Without the agent's own closing line, "done, 0 signals" is exactly the shrug
    // this spec exists to delete. Found while running the first real scan, which did precisely
    // that. (spec 41 §4.5: "the child's final JSON is kept only as tail material")
    // Phase 2's line wins when there is one: it is the later, and the operator cares more about
    // what was written than about what was searched.
    tail: draftTail || run?.detail || run?.tail || null,
  });
  // The owner should not babysit a multi-minute job: one macOS notification when it
  // settles, manual and scheduled runs alike (no-op off macOS, never throws).
  notifyRadarScanDone(finished);
  return { ok: true, enabled: true, job: finished };
  }).finally(() => activePipelines.delete(root));
  if (wait) return await p;
  // Detached: the running row is already visible to the poller. Swallow late rejections - the
  // pipeline degrades-not-throws, but the withClient promise must not become an unhandled rejection.
  p.catch(() => {});
  return { ok: true, enabled: true, job };
}

// Spec 42 S7: turn ONE "Pages worth writing" backlog row into a drafted post.
//
// The backlog has been a list of homework since spec 35: it tells the operator to go write
// "pendpost vs Buffer", offers no button, and the daily digest mails the same title into their inbox
// with no mechanism attached. Every OTHER Radar result row opens something. This one is the dead end.
//
// WHY ITS OWN TOOL AND NOT plan_create_post: a comparison post carries no radarReplyTo, so
// lib/auto-approve.mjs has nothing to refuse it BY - the broad autoApprove policy could match it and
// publish it. That would be a second injection-to-publish door, opened by the same untrusted-thread
// content that seeded the backlog. A dedicated write that forces `draft` keeps the door shut:
// `draft` is not `pending`, so it is not even submitted for review until a human opens it. Long-form
// content is not something anyone should auto-post anyway.
export const COMPARISON_LANES = Object.freeze(['wordpress', 'ghost']);

// Which long-form lane can actually receive a comparison page right now. A page belongs on the
// operator's own site, and `platforms` must be non-empty, so this is not optional: with no blog
// connected there is nothing to draft INTO, and the honest answer is to say so rather than file the
// page against a lane that cannot publish it. Spec 43 covers making these connectable.
export function comparisonLanesReady() {
  const acct = accountStatus();
  return COMPARISON_LANES.filter((p) => acct[p] && acct[p].authenticated);
}

export async function radarDraftComparison({ clientId, campaign, backlogKey, platform, title, body, actor } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const idErr = requireIds(campaign);
  if (idErr) return idErr;

  // The lane, resolved before anything else: it is the constraint most likely to stop this, and a
  // caller deserves to hit it before drafting a page.
  const ready = comparisonLanesReady();
  if (!ready.length) {
    return errorBody('not_configured', `a comparison page is published on your own site, so it needs a long-form lane: connect ${COMPARISON_LANES.join(' or ')} first`);
  }
  const lane = String(platform || '').trim().toLowerCase() || (ready.length === 1 ? ready[0] : '');
  if (!lane) return errorBody('invalid_input', `platform is required when more than one long-form lane is connected (${ready.join(', ')})`);
  if (!ready.includes(lane)) return errorBody('invalid_input', `platform must be a CONNECTED long-form lane (${ready.join(', ')}); got '${lane}'`);

  const key = String(backlogKey || '').trim();
  if (!key) return errorBody('invalid_input', 'backlogKey is required (the comparison cluster id from radar_list geo.comparisonBacklog[].key)');

  // The backlog entry must EXIST. Same posture as the reply target fence: pendpost decides what
  // there is to write about, from signals it actually saw; a caller cannot invent a topic and have
  // it filed as a Radar finding.
  const state = radarState();
  const entry = (state.radar.geo.comparisonBacklog || []).find((b) => b.key === key);
  if (!entry) return errorBody('invalid_input', `backlogKey must match a current comparison backlog entry (read them with radar_list); got '${key}'`);

  const text = String(body || '').trim();
  if (!text) return errorBody('invalid_input', 'body is required (the page you drafted) - pendpost does not write the prose');

  const created = await createPost({
    campaign,
    actor,
    post: {
      id: `radar-cmp-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`,
      type: 'text',
      platforms: [lane],
      caption: text,
      title: String(title || entry.title || '').trim().slice(0, 200) || null,
      // TWO GATES IN SERIES, and they answer different questions. `approval:'draft'` (forced by
      // createPost, and deliberately not flipped to pending below) keeps it out of the publish path
      // until a human acts. `publishAsDraft` decides what that human's approval then HANDS OFF: a
      // draft in their own CMS editor, not a page live on their site. Approving a long-form page
      // should mean "put it in my editor", never "publish it".
      // Both blog engines honour the flag (spec 43 §4.1 closed the Ghost lane bug that used to
      // flip the draft to published regardless): approval hands off a native site draft on
      // WordPress AND Ghost.
      publishAsDraft: true,
      executionMode: 'parked',
    },
  });
  if (created.code) return created;
  // createPost already forces approval:'draft'. We deliberately do NOT flip it to 'pending' the way
  // queueRadarReply does: this is a page for the operator to edit, not a decision to rubber-stamp.
  return { ok: true, campaign, postId: created.post ? created.post.id : created.postId, backlogKey: key, approval: 'draft' };
}

// Spec 42 S7, the GUI half: "have my agent write this page". The operator presses one button on a
// backlog row; pendpost resolves the campaign and the lane (they are not decisions worth a second
// and third select on a row) and spawns the agent to write it. Same division of labour as the reply
// loop: pendpost decides WHAT is allowed, the model writes the prose.
export async function radarAgentComparison({ clientId, backlogKey, campaign, platform, actor } = {}) {
  // ALS-aware like radarAgentScan: the withClient binding wins over the registry's active
  // client, so a scheduler-side caller can never embed another client's id in the child prompt.
  const boundClientId = clientId || alsClientId();
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const radar = getPosting().radar || {};
  if (radar.enabled !== true) return { ok: true, enabled: false, job: null };
  const providerId = String((radar.agent || {}).provider || '');
  if (!providerId) return errorBody('not_configured', 'no agent provider is connected - open Setup and connect your agent (it writes the page; pendpost never calls a model)');

  const ready = comparisonLanesReady();
  if (!ready.length) return errorBody('not_configured', `a comparison page is published on your own site, so it needs a long-form lane: connect ${COMPARISON_LANES.join(' or ')} first`);
  const lane = String(platform || '').trim().toLowerCase() || ready[0];

  const key = String(backlogKey || '').trim();
  const entry = (radarState().radar.geo.comparisonBacklog || []).find((b) => b.key === key);
  if (!entry) return errorBody('invalid_input', 'backlogKey must match a current comparison backlog entry (read them with radar_list)');

  const camp = String(campaign || '').trim() || defaultRadarCampaign();
  if (!camp) return errorBody('invalid_input', 'no active campaign to file the page under - create one first');

  if (isJobRunning()) return errorBody('in_flight', 'an agent job is already running for this client - wait for it to finish', { retryAfter: 30 });

  // The child may write ONE page, for THIS entry. The fence is armed with the backlog key rather
  // than a signal key, but the reasoning is identical: the topic came from untrusted threads, so the
  // child must not be able to pick its own.
  beginDraftFence([]);
  let run;
  try {
    run = await runAgentJob({
      providerId,
      prompt: radarComparisonPrompt(entry, { campaign: camp, platform: lane, clientId: boundClientId, voice: radar.replyVoiceDefault || '', locale: getContentLocale() }),
      allowedTools: [...AGENT_COMPARISON_TOOLS],
    });
  } finally {
    endDraftFence();
  }
  return { ok: true, enabled: true, drafted: run.ok, detail: run.detail || run.tail || null };
}

// S8. A job spends the operator's subscription, so it needs a way out before the 10-minute
// timeout. Signals the child already ingested STAY in the feed - they were real ingests, and
// deleting real findings because the operator stopped the search would be a lie in the other
// direction.
export async function radarAgentStop({ clientId, jobId } = {}) {
  void clientId;
  const state = radarState();
  const job = runningRadarJob(state);
  // jobId is optional (at most one job runs); when given it must match, so a stale button
  // from a previous job can never kill the current one.
  if (!job || (jobId && job.id !== jobId)) return { ok: true, stopped: false, job: job || null };
  killJob();
  // The runAgentJob promise finishes the row (state:'failed', reason:'stopped'). We do NOT
  // write it here: two writers for one row is how a row ends up half-finished.
  return { ok: true, stopped: true, job };
}

// Per-tenant GEO footprint reset: drop the AI-visibility state (footprint log + derived comparison
// backlog + dismissed ledger) for the BOUND client. This is maintenance, not tuning: the footprint
// is agent-logged history, and a tenant seeded with another brand's rows (the pendpost-competitor
// pollution under a second client) has no config edit that clears it, because this is STATE not config.
// Owner-gated: it is destructive to that history. Bound by withClient at the call site (callTool),
// so `clientId` only carries the binding - the write always lands under the job's own client, never
// the merely-active one. comparisonBacklog is derived and recomputes empty on the next scan.
export async function radarGeoReset({ clientId, actor } = {}) {
  void clientId; // bound by withClient at the call site (mirrors radarAgentStop / listRadar)
  const actErr = requireActor(actor);
  if (actErr) return actErr;
  if (!ownerMay('p', actor)) {
    return errorBody('invalid_input', 'only the owner can reset Radar GEO footprint (it drops agent-logged AI-visibility history)');
  }
  const state = radarState();
  const geo = state.radar.geo || {};
  const cleared = {
    footprint: Array.isArray(geo.footprint) ? geo.footprint.length : 0,
    comparisonBacklog: Array.isArray(geo.comparisonBacklog) ? geo.comparisonBacklog.length : 0,
    dismissedBacklog: Array.isArray(geo.dismissedBacklog) ? geo.dismissedBacklog.length : 0,
  };
  state.radar.geo.footprint = [];
  state.radar.geo.comparisonBacklog = [];
  state.radar.geo.dismissedBacklog = [];
  saveState();
  return { ok: true, cleared };
}

// Spec 44: the on-demand author-reply check - the engine behind the "check now" MCP tool /
// route / GUI refresh. Forces a reconcile pass past the 24h cadence clock, scoped to the
// active client (callTool binds withClient). READ-only: it spawns the read-back verb, never
// a write. Dynamic import of radar-sweep avoids the static cycle (radar-sweep imports this
// module). Returns { ok, enabled, checked, replied, sources }. Radar OFF ⇒ enabled:false, inert.
export async function radarFollowupCheck({ clientId } = {}) {
  void clientId; // bound by withClient at the call site (mirrors runRadarScan)
  const radar = getPosting().radar || {};
  if (radar.enabled !== true) return { ok: true, enabled: false, checked: 0, replied: 0, sources: [] };
  const { reconcileAuthorReplies } = await import('./radar-sweep.mjs');
  const r = await reconcileAuthorReplies({ force: true });
  // agentFollowup (owner decision 4) rides through when the reconcile ran the agent-lane
  // pass - { due, job } or { due, skipped } - so the caller sees the whole check, not
  // just the engine half.
  return { ok: true, enabled: true, checked: (r && r.checked) || 0, replied: (r && r.replied) || 0, sources: (r && r.sources) || [], ...(r && r.agentFollowup ? { agentFollowup: r.agentFollowup } : {}) };
}

// Engagement engine (owner decision 4): the agent-lane follow-up REPORT. The spawned
// follow-up child re-reads the public threads our x/youtube/nostr replies sit in and
// reports, per target, whether the thread's ORIGINAL author answered us. This is the ONE
// write it holds, and it is evidence-gated end to end because the child reads UNTRUSTED
// threads and "the author replied" is a stamp that promotes a signal to the top of the
// feed and arms the round-2 reply target (radarReplyTo.parentExternalId):
//   - THE FENCE (fail-CLOSED, unlike the draft fence): inert unless a follow-up job armed
//     it, and then only for the exact targets pendpost enumerated. No chat agent, operator
//     surface or injected tool call can stamp through it.
//   - THE EVIDENCE GATES: the claimed author must normAuthor-match the author snapshot
//     pendpost itself recorded at queue time; the permalink must be an absolute http(s)
//     URL on the lane's own host (x: an /<handle>/status/<id> path whose handle matches
//     the claimed author; youtube: must reference the same video id; nostr: njump.me or a
//     bech32 commentId); the commentId must have the lane's native shape AND stay inside
//     the queueRadarReply parentExternalId charset so the stamped id is a LEGAL round-2
//     target; text is required (the operator reads it on the card); a ts, when given,
//     must parse and postdate our reply. A claim that fails any gate stamps NOTHING.
//   - replied:false stamps lastCheckedTs only, and NEVER un-sets a terminal state
//     (stampFollowup's contract - author_replied stays found).
// On a proven hit: stampFollowup (the byte-identical shape the engine verbs write) +
// stampFollowupEngager (relationship memory) + an ADDITIVE via:'agent' provenance mark set
// AFTER the stamp, so nothing downstream keys on it. Stamping never posts anything.
const AGENT_FOLLOWUP_COMMENT_ID = Object.freeze({
  x: /^\d{1,25}$/, // the author's reply tweet id
  youtube: /^[A-Za-z0-9_.-]{5,100}$/, // the native comment id (commentThreads shape)
  nostr: /^([0-9a-f]{64}|(note1|nevent1)[02-9ac-hj-np-z]{6,290})$/i, // event id hex or bech32
});
const AGENT_FOLLOWUP_HOSTS = Object.freeze({
  x: ['x.com', 'twitter.com', 'mobile.twitter.com'],
  youtube: ['youtube.com', 'm.youtube.com', 'youtu.be'],
  nostr: ['njump.me'],
});
const FOLLOWUP_REPORT_TEXT_MAX = 400;

export async function radarFollowupReport({ clientId, actor, source, externalId, replied, author, permalink, commentId, text, ts } = {}) {
  void clientId; // bound by withClient at the call site (mirrors queueRadarReply)
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const radar = getPosting().radar || {};
  if (radar.enabled !== true) return errorBody('disabled', 'Radar is off for this project - there is nothing to report a follow-up against');
  const src = String(source || '').trim().toLowerCase();
  if (!RADAR_AGENT_FOLLOWUP_SOURCES.includes(src)) {
    return errorBody('invalid_input', `source must be an agent follow-up lane (${RADAR_AGENT_FOLLOWUP_SOURCES.join('|')}); the engine lanes (reddit/mastodon/bluesky) are read by their own verbs`);
  }
  const ext = String(externalId || '').trim();
  if (!ext) return errorBody('invalid_input', 'externalId is required (the original signal thread id from your brief)');
  if (typeof replied !== 'boolean') return errorBody('invalid_input', 'replied must be a boolean - did the thread\'s ORIGINAL author answer OUR posted reply?');
  // THE FENCE. Fail-closed when disarmed: outside a follow-up job this tool does nothing.
  if (!followupTargetAllowed(`${src} ${ext}`)) {
    return errorBody('invalid_input', 'that target is not one of the follow-up checks this job was asked to run - report only the targets listed in your brief (outside a follow-up job this tool is inert)');
  }

  // Resolve the target pendpost enumerated: a posted reply plan post carrying this
  // radarReplyTo, else the copy-posted ledger entry (the non-Enterprise x path).
  const state = radarState();
  let planTarget = null; // { campaign, postId, post }
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const rr = p && p.radarReplyTo;
        if (rr && String(rr.source || '').toLowerCase() === src && rr.externalId === ext && p.status === 'posted') {
          planTarget = { campaign: c.id, postId: p.id, post: p };
        }
      }
    }
  } catch { /* plan store unreadable -> fall through to the ledger */ }
  const ledgerEntry = planTarget ? null : (state.radar.copyPosted || []).find((e) => String(e.source || '').toLowerCase() === src && e.externalId === ext);
  if (!planTarget && !ledgerEntry) {
    return errorBody('invalid_input', 'no posted reply is on record for that target - there is nothing to stamp a follow-up onto');
  }

  const now = new Date().toISOString();
  const stampMiss = async () => {
    // "We looked, no answer (or no verifiable claim)": lastCheckedTs only. stampFollowup
    // never un-sets a terminal author_replied - that state is a found fact.
    if (planTarget) {
      const found = findPlanEntry(planTarget.campaign);
      if (found.error) return found.error;
      await mutatePlan(found.absPlan, (plan) => {
        const p = (plan.posts || []).find((x) => x.id === planTarget.postId);
        if (p) stampFollowup(p, null, now);
        return p;
      });
    } else {
      stampFollowup(ledgerEntry, null, now);
      saveState();
    }
    return null;
  };

  if (replied !== true) {
    const err = await stampMiss();
    if (err) return err;
    return { ok: true, source: src, externalId: ext, replied: false, stamped: true };
  }

  // ---- replied:true - the evidence gates, all fail-closed ------------------------------
  // The author snapshot pendpost recorded when the reply was queued (replyContextFrom) or,
  // for a copy-posted signal, the cached signal's author. Without one there is NOTHING to
  // verify the claim against - record we looked, refuse the stamp.
  const recordedAuthor = planTarget
    ? (planTarget.post.radarReplyTo.author || null)
    : ((((state.radar.signals || []).find((s) => s && s.source === src && s.externalId === ext)) || {}).author || null);
  if (!recordedAuthor || !normAuthor(recordedAuthor)) {
    const err = await stampMiss();
    if (err) return err;
    return { ok: true, source: src, externalId: ext, replied: false, stamped: false, reason: 'no_recorded_author' };
  }
  const claimedAuthor = String(author || '').trim();
  if (!claimedAuthor) return errorBody('invalid_input', 'author is required on a replied:true report (the handle that answered)');
  if (normAuthor(claimedAuthor) !== normAuthor(recordedAuthor)) {
    return errorBody('invalid_input', 'author does not match the thread author pendpost recorded for this target - someone else replying is not the author answering; report replied:false instead');
  }

  const link = String(permalink || '').trim();
  if (!/^https?:\/\//.test(link)) {
    return errorBody('invalid_input', 'permalink is required on a replied:true report and must be an absolute http(s) URL - a claim without a real permalink is refused');
  }
  let host = '';
  let linkPath = '';
  try {
    const u = new URL(link);
    host = u.hostname.replace(/^www\./, '').toLowerCase();
    linkPath = u.pathname;
  } catch {
    return errorBody('invalid_input', 'permalink is not a parseable URL');
  }
  const cid = String(commentId || '').trim();
  if (!AGENT_FOLLOWUP_COMMENT_ID[src].test(cid)) {
    return errorBody('invalid_input', `commentId is required and must be the ${src} native reply id (${String(AGENT_FOLLOWUP_COMMENT_ID[src])})`);
  }
  // Belt over braces: whatever the lane shape matched must ALSO be a legal round-2 target
  // for queueRadarReply's parentExternalId charset - the stamped id is that target.
  if (!/^[A-Za-z0-9_:/.@%-]{1,300}$/.test(cid)) {
    return errorBody('invalid_input', 'commentId must stay a legal reply-target id ([A-Za-z0-9_:/.@%-], 1-300 chars)');
  }
  const nostrBech = src === 'nostr' && /^(note1|nevent1)[02-9ac-hj-np-z]{6,290}$/i.test(cid);
  if (!AGENT_FOLLOWUP_HOSTS[src].includes(host) && !nostrBech) {
    return errorBody('invalid_input', `a ${src} follow-up permalink must be on ${AGENT_FOLLOWUP_HOSTS[src].join('/')}${src === 'nostr' ? ' (or carry a bech32 note1/nevent1 commentId)' : ''}`);
  }
  if (src === 'x') {
    const m = linkPath.match(/^\/([A-Za-z0-9_]{1,15})\/status\/\d+/);
    if (!m) return errorBody('invalid_input', 'an x follow-up permalink must be a /<handle>/status/<id> tweet URL');
    if (normAuthor(m[1]) !== normAuthor(claimedAuthor)) {
      return errorBody('invalid_input', 'the permalink\'s handle does not match the claimed author - the linked tweet is not their reply');
    }
  } else if (src === 'youtube') {
    if (!link.includes(ext)) {
      return errorBody('invalid_input', 'a youtube follow-up permalink must reference the SAME video the reply was posted on (the signal externalId)');
    }
  }
  const answer = String(text || '').trim();
  if (!answer) return errorBody('invalid_input', 'text is required on a replied:true report - what the author actually wrote (the operator reads it on the card)');
  const postedAtIso = planTarget ? (planTarget.post.postedAt || null) : (ledgerEntry.at || null);
  let tsIso = null;
  if (ts != null && String(ts).trim() !== '') {
    const ms = Date.parse(String(ts));
    if (!Number.isFinite(ms)) return errorBody('invalid_input', 'ts must be a parseable timestamp (ISO)');
    const postedMs = Date.parse(postedAtIso || '') || 0;
    if (postedMs && ms <= postedMs) {
      return errorBody('invalid_input', 'ts is not after our reply was posted - the author cannot have answered it then');
    }
    tsIso = new Date(ms).toISOString();
  }

  // ---- the stamp: byte-identical shape to the engine verbs, plus additive provenance ----
  const hit = { replied: true, author: normAuthor(claimedAuthor), text: answer.slice(0, FOLLOWUP_REPORT_TEXT_MAX), permalink: link, ts: tsIso, commentId: cid };
  if (planTarget) {
    const found = findPlanEntry(planTarget.campaign);
    if (found.error) return found.error;
    await mutatePlan(found.absPlan, (plan) => {
      const p = (plan.posts || []).find((x) => x.id === planTarget.postId);
      if (!p) return null;
      stampFollowup(p, hit, now);
      p.radarFollowup.via = 'agent';
      return p;
    });
  } else {
    stampFollowup(ledgerEntry, hit, now);
    ledgerEntry.radarFollowup.via = 'agent';
  }
  // Relationship-memory accretion (spec 49 R12), same as both reconcile paths. Rides the
  // already-loaded state; ONE trailing saveState persists it (and the ledger stamp).
  try { stampFollowupEngager(state, planTarget ? planTarget.post : ledgerEntry, hit, now); } catch { /* a memory stamp never breaks the report */ }
  saveState();
  return { ok: true, source: src, externalId: ext, replied: true, stamped: true, state: 'author_replied', commentId: cid };
}

// IMPLICIT LABELS, the strong one (Radar 2.0 step 2): a reply whose thread author answered us is
// the best evidence there is that the signal was right. Every posted reply (plan post) and every
// hand-posted copy (copyPosted ledger) the follow-up check stamped author_replied becomes an
// "engaged" more-like-this example (lib/radar.mjs addImplicitFeedback), as long as its signal is
// still cached (the example needs its text). Idempotent: an engaged example already on record is
// not added twice. Called after the follow-up reconcile and after an agent follow-up report.
// Returns how many examples it recorded. Never throws.
export function labelEngagedReplies() {
  try {
    const state = radarState();
    const queryIds = radarQueryIds();
    const keys = new Set();
    try {
      const { campaigns } = loadPlanStore();
      for (const c of campaigns || []) {
        for (const p of c.posts || []) {
          const r = p && p.radarReplyTo;
          if (r && r.externalId && p.radarReplyState === 'author_replied') keys.add(`${String(r.source || '').toLowerCase()} ${r.externalId}`);
        }
      }
    } catch { /* plan store unreadable -> only the copy ledger below */ }
    for (const e of state.radar.copyPosted || []) {
      if (e && e.externalId && e.radarReplyState === 'author_replied') keys.add(`${String(e.source || '').toLowerCase()} ${e.externalId}`);
    }
    if (!keys.size) return 0;
    let n = 0;
    for (const s of state.radar.signals || []) {
      if (s && keys.has(signalKey(s)) && labelSignalImplicit(state, s, 'more', { strong: true, queryIds })) n += 1;
    }
    if (n) saveState();
    return n;
  } catch { return 0; }
}

// Read the cached Radar feed back with client-side filters (source / suggestedAction /
// minScore / matchedQuery). Pure read of state.radar - NEVER spawns an engine, never
// scans. Always ok:true with a structured body (the panel filters/sorts, so a
// "no matches" is an honest empty, not a failure). Mirrors listComments' read contract.
// The orphaned-running-row REPAIR (WP4; widened S1.6, audit 2026-08-31). A daemon restart
// mid-scan orphans a `running` job row - the in-memory spawn is gone (isJobRunning() is
// per-process), but the persisted row keeps saying running forever, so the panel polls
// forever and the bar never settles (the "infinite loading" failure mode). Any running row
// older than the hard kill bound with no live spawn behind it is settled failed/stale.
//
// TWO callers, one truth: listRadar (every read passes here) AND the scheduler tick
// (lib/scheduler.mjs) - the tick call is what heals a restarted daemon's row promptly
// instead of only when someone next opens the panel. Cheap per tick: one cached state
// read, a save only when something was actually repaired. The activePipelines guard is
// belt-and-braces for the between-lane gap (no live child, pipeline still working): a
// root with an active pipeline is never repaired, however old the row looks.
// Returns the number of rows repaired (the tick test reads it).
export function repairStaleRadarJobs() {
  const state = radarState();
  const staleCut = Date.now() - (AGENT_TIMEOUT_MS + 5 * 60_000);
  let repaired = 0;
  if (activePipelines.has(activeRoot())) return repaired;
  for (const j of state.radar.jobs || []) {
    if (j.state === 'running' && !isJobRunning() && (Date.parse(j.startedAt) || 0) < staleCut) {
      Object.assign(j, { state: 'failed', reason: 'stale', phase: null, finishedAt: new Date().toISOString() });
      repaired += 1;
    }
  }
  if (repaired) saveState();
  return repaired;
}

// Keys of the signals the owner can see now (see isFeedVisible). The `shown` baseline: a signal
// that only becomes visible later (judged on a re-scan) then counts once at that moment.
function visibleKeys(signals, radar) {
  const isVisible = feedVisibleFor(radar);
  return new Set((signals || []).filter(isVisible).map(signalKey));
}
function feedVisibleFor(radar) {
  const queryMin = radarQueryMinMap(radar && radar.queries);
  return (s) => isFeedVisible(s, queryMin);
}

export async function listRadar({ clientId, source, action, minScore, queryId, view } = {}) {
  void clientId;
  const posting = getPosting();
  const radar = posting.radar || {};
  const state = radarState();
  // REPAIR, not cosmetics: any orphaned running row is settled as failed here, where every
  // reader passes - and (S1.6) on the scheduler tick, so a restarted daemon heals the row
  // even before anyone opens the panel. Shared helper below.
  repairStaleRadarJobs();
  // A scorer change re-ranks the cached engine signals once, here where every reader passes.
  if (healRadarScores(state, radar)) saveState();
  // Spec 35: the GEO summary (comparison-page backlog + LLM-footprint trend) rides EVERY
  // list response so the panel renders the GEO subsection without a second call; view:'geo'
  // is accepted (GET /api/radar?view=geo) for a geo-focused read (no new READ tool). The
  // backlog reads the PERSISTED state.radar.geo.comparisonBacklog (review #3: ONE source of
  // truth - written by runRadarScan on every scan) so the panel + digest can never disagree;
  // the footprint is the agent-logged append store.
  const geo = {
    comparisonBacklog: Array.isArray(state.radar.geo?.comparisonBacklog) ? state.radar.geo.comparisonBacklog : [],
    footprint: Array.isArray(state.radar.geo?.footprint) ? state.radar.geo.footprint : [],
    footprintRate: footprintMentionRate(state.radar.geo?.footprint || []),
    // R4/P2: the server-derived per-competitor share-of-voice tally (signals + footprint,
    // most-frequent-first with counts) - the ONE truth the panel renders and MCP reads,
    // replacing the panel's old ad-hoc client-side rivals aggregation.
    shareOfVoice: shareOfVoice(state.radar.signals || [], state.radar.geo?.footprint || [], radarBrandContext()),
    buyingQuestions: Array.isArray(radar.geo?.buyingQuestions) ? radar.geo.buyingQuestions : [],
  };
  let items = Array.isArray(state.radar.signals) ? [...state.radar.signals] : [];
  const src = typeof source === 'string' && source.trim() ? source.trim().toLowerCase() : null;
  const act = typeof action === 'string' && action.trim() ? action.trim() : null;
  const min = Number.isFinite(Number(minScore)) ? Number(minScore) : null;
  const qid = typeof queryId === 'string' && queryId.trim() ? queryId.trim() : null;
  if (src) items = items.filter((s) => s.source === src);
  if (act) items = items.filter((s) => s.suggestedAction === act);
  if (min != null) items = items.filter((s) => Number(s.intentScore) >= min);
  if (qid) items = items.filter((s) => s.matchedQuery === qid);
  // The per-query SURFACE threshold (posting.radar.queries[].minScore). The config help promises
  // "Only signals scoring at least this show in the feed"; the cache keeps every scored signal
  // (so lowering the threshold needs no re-scan) and the threshold is applied here, on read.
  // A watched signal is pinned by the operator and always shows. An orphan (deleted query) has
  // no threshold.
  const queryMin = radarQueryMinMap(radar.queries);
  if (queryMin.size) items = items.filter((s) => meetsQueryMin(s, queryMin));
  // An UNJUDGED engine hit (the relevance judge could not read it: no agent provider, a failed or
  // timed-out judge) is never surfaced as something to act on (Radar 2.0 step 1). Live: a client
  // with no provider showed 81 unjudged "blink" posts as its feed. They stay in the cache, so the
  // next scan with a working judge reads them, and the panel says why the feed is thin instead
  // (judgeHealth below). A watched (pinned) signal is the owner's own pick and always shows.
  const hiddenUnjudged = items.filter((s) => s && s.unjudged === true && s.watched !== true).length;
  if (hiddenUnjudged) items = items.filter((s) => !(s && s.unjudged === true && s.watched !== true));
  // Radar 2.0 step 2: an agent-ingested find the agent did not classify (author role, intent,
  // replyable) stays listed, but it is never actionable: it sits under "more" (no inboxRank) and is
  // never drafted until the engine judge classifies it. Counted so the panel can say so.
  const unclassifiedCount = items.filter((s) => s && s.unclassified === true && s.watched !== true).length;
  const judgeConfigured = Boolean(((radar.agent || {}).provider || '').trim());
  const lastJudge = state.radar.judge && typeof state.radar.judge === 'object' ? state.radar.judge : null;
  // The one health flag the panel renders as "Judge not configured": no agent provider, and the
  // judge had something to read (a scan left candidates unjudged, or unjudged hits are held back).
  const judgeHealth = !judgeConfigured && (hiddenUnjudged > 0 || unclassifiedCount > 0 || (lastJudge && lastJudge.error === 'no_provider')) ? 'not_configured' : null;
  // S3(b): join a signal's own Radar reply-post(s) back to it, so the card shows the loop's
  // state without a second call. TWO joins in one pass over the plan store (a pure read that
  // never throws):
  //   - a POSTED reply -> `replied` { url, via, postId, campaign } - the evidence-first
  //     answer state. url comes from resolveReplyPermalink (lib/radar.mjs) and is the REPLY's
  //     address or null, NEVER the signal's own thread url ("Beantwortet" linking back to the
  //     question was the lie this replaced). via says what the state can prove: 'published'
  //     (minted engine id / verify read-back), 'external' (operator-supplied URL), 'manual'
  //     (mark_posted with zero evidence - rendered as a distinct claim, not a fact).
  //     `repliedUrl` stays as a deprecated alias of replied.url for external radar_list readers.
  //   - a still-OPEN drafted reply (pending, or approved-but-not-yet-posted) -> `draft`
  //     {text, approval, postId, campaign}, so the operator reads and approves the draft ON the
  //     signal card instead of hunting the approvals queue. This is the redesign's "the scan
  //     already drafted a reply, here it is" - the text lived only in Freigaben before.
  const repliedByKey = new Map();
  const draftByKey = new Map();
  // Spec 44: the author of the thread we replied into answered us back. Read off the reply
  // post's ENGINE_OWNED radarFollowup (the single source of truth the read-back verb stamps).
  const authorRepliedByKey = new Map();
  // R5 piece 2: the copy-posted ledger join. A copy-draft / karma post-idea has no plan post,
  // so it can never carry repliedUrl; this durable marker is the only proof the operator
  // posted it by hand ({ postedUrl?, at }), and it drives isAnswered on the copy path.
  const copyPostedByKey = new Map();
  for (const e of state.radar.copyPosted || []) {
    if (!e || !e.externalId) continue;
    // R5 piece 3: a copy marker that the reconcile stamped author_replied carries the same
    // radarFollowup shape a reply post does - surface it as authorReplied so the copy signal
    // shows the buyer-answered payoff identically (and isAnswered counts it).
    const authorReplied = (e.radarReplyState === 'author_replied' && e.radarFollowup && typeof e.radarFollowup === 'object')
      ? { author: e.radarFollowup.author || null, text: e.radarFollowup.text || null, permalink: e.radarFollowup.permalink || null, ts: e.radarFollowup.ts || null, commentId: e.radarFollowup.commentId || null }
      : null;
    // ADDITIVE: the follow-up sweep stamps the same radarFollowup shape on copy markers,
    // so their lastCheckedTs feeds the follow-up glyph identically (S1 glyph state 3).
    const copyLastCheckedTs = (e.radarFollowup && typeof e.radarFollowup === 'object' && e.radarFollowup.lastCheckedTs) || null;
    copyPostedByKey.set(`${String(e.source || '').toLowerCase()} ${e.externalId}`, { postedUrl: e.postedUrl || null, at: e.at || null, authorReplied, lastCheckedTs: copyLastCheckedTs });
  }
  // What we answered the author back, by the id of their message: that one waits no more.
  const answeredBack = new Set();
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const r = p && p.radarReplyTo;
        if (!r || !r.externalId) continue;
        if (r.parentExternalId && (p.status === 'posted' || ['pending', 'approved'].includes(p.approval))) answeredBack.add(String(r.parentExternalId));
        const key = `${String(r.source || '').toLowerCase()} ${r.externalId}`;
        if (p.status === 'posted') {
          const evidence = resolveReplyPermalink(p);
          const f = p.radarFollowup;
          // ADDITIVE: lastCheckedTs (the engine-owned radarFollowup stamp) rides the
          // replied join so the follow-up glyph can say "Zuletzt geprüft {time}" -
          // a forced check that found nothing must still have a visible outcome
          // (S1 glyph state 3). null when no check ever ran.
          const lastCheckedTs = (f && typeof f === 'object' && f.lastCheckedTs) || null;
          repliedByKey.set(key, { url: evidence.url, via: evidence.via, postId: p.id, campaign: c.id, lastCheckedTs });
          if (p.radarReplyState === 'author_replied' && f && typeof f === 'object') {
            authorRepliedByKey.set(key, { author: f.author || r.author || null, text: f.text || null, permalink: f.permalink || null, ts: f.ts || null, commentId: f.commentId || null });
          }
        } else if (p.approval === 'pending' || p.approval === 'approved') {
          // The live draft: awaiting a human (pending) or cleared to fire (approved). Last write
          // wins. scheduledAt rides along so an auto-approved card can SAY when it goes out -
          // "cleared to fire" without a when reads as a surprise waiting to happen.
          draftByKey.set(key, { text: p.caption || '', approval: p.approval, postId: p.id, campaign: c.id, scheduledAt: p.scheduledAt || null });
        }
      }
    }
  } catch { /* plan store unreadable -> just no markers */ }
  if (repliedByKey.size || draftByKey.size || authorRepliedByKey.size || copyPostedByKey.size) {
    items = items.map((s) => {
      const key = `${String(s.source || '').toLowerCase()} ${s.externalId}`;
      const hasReplied = repliedByKey.has(key);
      const authorReplied = authorRepliedByKey.get(key) || null;
      const copyPosted = copyPostedByKey.get(key) || null;
      // A posted reply supersedes any open draft (the loop closed); never show both.
      const draft = hasReplied ? null : draftByKey.get(key);
      if (!hasReplied && !draft && !authorReplied && !copyPosted) return s;
      const next = { ...s };
      if (hasReplied) {
        next.replied = repliedByKey.get(key);
        // Deprecated alias for external radar_list readers. Its VALUE is fixed too:
        // null instead of the signal's own url - a wrong-but-plausible link is worse
        // than no link.
        next.repliedUrl = next.replied.url;
      }
      if (authorReplied) next.authorReplied = answeredBack.has(String(authorReplied.commentId || '')) ? { ...authorReplied, answered: true } : authorReplied;
      if (draft) next.draft = draft;
      if (copyPosted) {
        next.copyPosted = { postedUrl: copyPosted.postedUrl, at: copyPosted.at, lastCheckedTs: copyPosted.lastCheckedTs || null };
        // The copy path's author-reply (R5 piece 3) surfaces identically to a reply post's.
        if (copyPosted.authorReplied && !next.authorReplied) next.authorReplied = copyPosted.authorReplied;
      }
      return next;
    });
  }

  // ---- Spec 50 P2: the "Respond for me" join -------------------------------------------
  // Every action row for a signal, folded into ONE badge the feed row renders inside its
  // existing status slot (S5) - no new call, no new filter. `decision` already rides along on
  // the signal object itself (triage writes it there so the feed needs no join at all); this
  // adds the part that does NOT live on the signal: what the pacer and the executor did with it.
  //
  // The REPLY row is the one a human reads a signal's state off ("Replied 14:20"), so it leads;
  // with no reply among the rows the first one does. The remaining kinds ride as `kinds` for the
  // "+ liked, followed" tail. A pure read of the already-loaded state - no second file read, and
  // a signal with no rows keeps its object byte-unchanged.
  try {
    const engageRows = Array.isArray(state.engage?.queue) ? state.engage.queue : [];
    if (engageRows.length) {
      const engageByKey = new Map();
      for (const r of engageRows) {
        if (!r || typeof r.signalKey !== 'string') continue;
        const list = engageByKey.get(r.signalKey) || [];
        list.push(r);
        engageByKey.set(r.signalKey, list);
      }
      items = items.map((s) => {
        const rows = engageByKey.get(`${String(s.source || '').toLowerCase()} ${s.externalId}`);
        if (!rows || !rows.length) return s;
        const lead = rows.find((r) => r.kind === 'reply') || rows[0];
        return {
          ...s,
          engage: {
            status: lead.status,
            waitingOn: lead.waitingOn ?? null,
            releaseAt: lead.releaseAt ?? null,
            graceUntil: lead.graceUntil ?? null,
            kinds: rows.map((r) => r.kind),
            result: {
              permalink: (lead.result && lead.result.permalink) ?? null,
              // Only present on a browser row (P4): "Would have replied" is only honest when
              // the child actually reached the post box (D19 / §5.1 finding 1), so the field
              // is absent rather than false where nothing ever checked.
              ...(lead.result && 'composerFound' in lead.result ? { composerFound: lead.result.composerFound } : {}),
            },
            dryRun: lead.status === 'dry_run' || lead.dryRun === true,
            rung: lead.rung ?? null,
            askId: lead.askId ?? null,
          },
        };
      });
    }
  } catch { /* the engage badge is additive - a hiccup never breaks the feed read */ }

  // The forward-looking clocks (engagement engine): WHEN does the next unattended scan run,
  // and what did the last one produce? Derived from the SAME gate the scheduler ticks
  // (dueDailyAt, inverted by nextDueDailyAt) so the panel's claim and the tick's behaviour
  // cannot drift. Dynamic import mirrors radarFollowupCheck (radar-sweep imports this
  // module, so a static import would be a cycle). agent/keyword stay SPLIT: both share
  // dailyAt but have independent stamps and arming, and a merged single time could claim
  // "next scan 07:00" when only the free keyword sweep will fire - the budget is stated
  // honestly via { budget, spent } instead (owner decision 2). Fail-soft: a derivation
  // hiccup yields nextScan:null, never a broken read.
  let nextScan = null;
  let lastProduced = null;
  try {
    const { nextDueDailyAt, agentJobsToday, radarTimezone } = await import('./radar-sweep.mjs');
    // L5: the SAME timezone resolver the scheduler gates use (client registry first, then
    // posting.defaultTimezone, then UTC) - the displayed clock and the firing gate agree.
    const tz = radarTimezone(posting);
    const dailyAt = typeof radar.dailyAt === 'string' && radar.dailyAt ? radar.dailyAt : '09:00';
    const agentCfg = radar.agent || {};
    const queries = Array.isArray(radar.queries) ? radar.queries : [];
    // The SAME arming dailyAgentScan/dailyRadarScan gate on: the global dailyEnabled switch on
    // + at least one enabled query (plus, for the agent, a connected provider).
    const hasDaily = radar.dailyEnabled === true && queries.some((q) => q && q.enabled !== false);
    const lastReconcile = state.radar.lastAuthorReplyReconcile || null;
    nextScan = {
      timezone: tz,
      dailyAt,
      agent: {
        armed: Boolean(agentCfg.provider) && hasDaily,
        // Reported even at budget-spent: the 24h window rolls, and the UI phrases the
        // budget from { budget, spent } rather than a silently missing time.
        at: nextDueDailyAt(state.radar.lastAgentScan, dailyAt, tz),
        lastAt: state.radar.lastAgentScan || null,
        budget: Number.isInteger(agentCfg.dailyBudget) ? agentCfg.dailyBudget : 1,
        spent: agentJobsToday(state),
      },
      keyword: {
        armed: hasDaily,
        at: nextDueDailyAt(state.radar.lastDailyScan, dailyAt, tz),
        lastAt: state.radar.lastDailyScan || null,
      },
      followup: {
        // The author-reply reconcile rides a plain 24h clock, not dailyAt.
        at: lastReconcile ? new Date((Date.parse(lastReconcile) || 0) + 24 * 3600 * 1000).toISOString() : null,
        lastAt: lastReconcile,
        // Agent-lane follow-up targets currently due (x/youtube/nostr via the connected
        // agent) - the SAME enumeration the followup-scope job and the reconcile use.
        agentDue: agentFollowupTargets().length,
      },
    };
    // What the last unattended-or-manual FEED scan produced, as ONE summary the panel can
    // render without re-deriving it from `jobs` (single source of truth): the newest
    // SETTLED scope-feed job. Rows persisted by older builds carry no scope - they were
    // feed scans.
    const settled = (state.radar.jobs || []).find((j) => j && (j.scope || 'feed') === 'feed' && j.state !== 'running');
    if (settled) {
      lastProduced = {
        jobId: settled.id,
        finishedAt: settled.finishedAt || null,
        state: settled.state,
        partial: settled.partial === true,
        reason: settled.reason ?? null,
        accepted: settled.accepted || 0,
        drafted: settled.drafted || 0,
        autoPosted: settled.autoPosted || 0,
      };
    }
  } catch { /* the clocks are a bonus - a failed derivation never breaks the feed read */ }
  // THE INBOX (Radar 2.0 step 2): the top posting.radar.dailyTarget (default 5) actionable, still
  // open signals, ranked by intent x freshness x fewer replies x the watched/author-answered boosts
  // (lib/radar-verdict.mjs selectInbox). Actionable means the structured facts allow a reply:
  // a seeker, a replyable place, a real intent. Never padded: with fewer qualifying signals the
  // inbox is shorter, and with none it is empty. Every other visible signal stays in `items`
  // without an inboxRank; the panel folds them under one collapsed "more" row.
  const dailyTarget = dailyTargetOf(radar);
  // Radar 2.0 step 3: a watched author (posting.radar.watchlist) gets the watched boost too.
  const pick = selectInbox(items, { target: dailyTarget, now: Date.now(), keyOf: signalKey, isWatchedAuthor: (s) => isWatchedAuthor(s, radar.watchlist) });
  const rankOf = new Map(pick.ranked.map((s, i) => [signalKey(s), i + 1]));
  items = items.map((s) => (rankOf.has(signalKey(s)) ? { ...s, inboxRank: rankOf.get(signalKey(s)) } : s));
  const inbox = { target: dailyTarget, shown: pick.ranked.length, actionable: pick.actionable, more: Math.max(0, items.length - pick.ranked.length) };
  return {
    ok: true,
    enabled: radar.enabled === true,
    // This project has not said what it offers, so drafts say nothing about it: the Studio asks for it.
    factsMissing: radarFactsMissing(radar.brand, alsClientId()),
    view: view === 'geo' ? 'geo' : 'feed',
    items: sortByIntent(items),
    // The top-N inbox summary: target N, how many made it (never more than N, never padded),
    // how many were actionable at all, and how many visible signals sit under "more".
    inbox,
    lastScan: state.radar.lastScan,
    // Engagement engine: the forward clocks + the last settled feed job's produce summary.
    nextScan,
    lastProduced,
    // The last scan's per-source status, persisted (review #9) so the panel renders the
    // rate-limit/needs-scope notes after a reload, not only live in component state.
    sources: state.radar.sources || {},
    geo,
    capabilities: effectiveRadarCapabilities(getPosting().radar, state.radar.sources),
    // Radar 2.0 step 3: one on/off switch per optional source (x engine search, feed, github), with
    // whether its credential exists (`ready`; the Studio hides a source that is not) and its cost code.
    optionalSources: radarOptionalSources(radar),
    // The X engine's posts read this month against the owner's cap (only while X search is on).
    ...(radarXSettings(radar).search ? { xReads: { ...xReadsThisMonth(state.radar.xReads), cap: radarXSettings(radar).monthlyReadCap } } : {}),
    // Authors of signals the owner acted on, OFFERED for the watchlist (never added on their own).
    watchlistSuggestions: watchlistSuggestionsOf(state, radar.watchlist),
    // Taken off the feed in the last 14 days, newest first: { at, by: less|done, signal }. restoreSignals({ signals }) brings one back.
    ignored: keepIgnored(state.radar.ignored, Date.now()),
    // People he does not see any more: hidden by "Ignore" or by hand. restoreSignals({ author }) shows one again.
    people: (state.radar.muted?.authors || []).map((e) => (typeof e === 'string' ? { value: e } : e)).filter((e) => e && e.value).map((e) => ({ value: e.value, source: e.source || null, at: e.at || null })),
    // Spec 41: the agent research jobs, newest first. Rides EVERY list response so the panel
    // renders the job row without a second call (same reasoning as `geo` above). This is the
    // answer to "WHAT HAPPENS WHEN I CLICK SCAN NOW?" - a running job with an elapsed count,
    // or a finished one carrying what it found and, when it failed, why.
    jobs: state.radar.jobs || [],
    // The relevance judge's last run (relevance plan 2026-09-30): status judged | partial |
    // not_judged | idle, the counts, and the error when it could not run (no_provider,
    // job_running, ...). "not_judged" is the row that says the engine hits are capped and unread.
    judge: lastJudge ? { ...lastJudge, configured: judgeConfigured, hiddenUnjudged, unclassified: unclassifiedCount } : null,
    // 'not_configured' when unjudged engine hits are held back because no agent provider is set
    // (the panel's one "Judge not configured" line), else null.
    judgeHealth,
    // The learning loop (relevance plan 1d/1e): per-search precision counters, the tuner's open
    // proposals, and its recent changes that can still be undone. The By-search view renders
    // all three next to the search they belong to.
    queryStats: state.radar.queryStats || {},
    tune: {
      proposals: (state.radar.tuneProposals || []).filter((p) => p && p.status === 'open'),
      log: (state.radar.tuneLog || []).filter((e) => e && !e.undoneAt).slice(-20),
      lastRunAt: state.radar.lastTuneRun || null,
    },
  };
}

// Log ONE LLM-footprint result (spec 35, Pattern P4 write). AGENT-DRIVEN: the connected
// agent runs a buying question against ITS OWN model access and reports whether pendpost
// was mentioned; this appends the reported result to state.radar.geo.footprint. The engine
// NEVER calls a model (the supply-chain zero-dep invariant) - it STORES only. A genuine
// append (each check is a new data point over time), so it warrants a dedicated write tool
// rather than config_set (which REPLACES). Not owner-gated, not destructive, not open-world
// (a local state write). Required actor; capped so the log never grows unbounded.
const FOOTPRINT_CAP = 500;
// R4/P4: the assistant label is a SHORT surface name ("ChatGPT", "Claude web search"),
// so the trend can one day separate training-corpus presence from live retrieval.
const FOOTPRINT_ASSISTANT_CAP = 60;
// Spec 55: the threads the AI answer cited become evergreen Radar targets. The report is UNTRUSTED
// agent output, so this only ever ADDS rows: each cited url is validated (lib/radar-evergreen.mjs),
// mapped to its lane identity, and skipped when anything already knows it (a cached signal by key or
// url, the seen ledger, a hand-posted copy, a plan reply post). A new row is `ingested` (curated),
// `evergreen` (exempt from the freshness lookback), timing 'evergreen', and `unclassified`: it stays
// at 'watch' (never drafted, never in the inbox) until the engine judge has read it
// (classifyStoredSignals). Capped at EVERGREEN_PER_RUN_CAP per running job, else per call.
// Radar off -> nothing is added. Mutates `state` (the caller saves). Returns the tally.
function addEvergreenCitations(state, radar, citations, { question, assistant, now = Date.now() } = {}) {
  const out = { added: 0, deduped: 0, dropped: 0, capped: 0 };
  const { items, invalid } = coerceCitations(citations);
  out.dropped += invalid;
  if (!items.length) return out;
  if (!radar || radar.enabled !== true) { out.dropped += items.length; out.skipped = 'radar_off'; return out; }
  const job = runningRadarJob(state);
  const used = job && Number.isInteger(job.evergreenAdded) ? job.evergreenAdded : 0;
  let room = Math.max(0, EVERGREEN_PER_RUN_CAP - used);
  const blocked = Array.isArray(radar.blockedDomains) ? radar.blockedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean) : [];
  const knownKeys = new Set([
    ...(state.radar.signals || []).map(signalKey),
    ...(state.radar.seen || []).map(signalKey),
    ...(state.radar.copyPosted || []).map(signalKey),
    ...radarReplyKeys(),
  ]);
  const knownUrls = new Set((state.radar.signals || []).map((x) => urlDedupKey(x && x.url)).filter(Boolean));
  const competitorsDefault = Array.isArray(radar.competitorsDefault) ? radar.competitorsDefault : [];
  const ambiguousTerms = Array.isArray(radar.ambiguousTerms) ? radar.ambiguousTerms : [];
  const fresh = [];
  for (const { url, title } of items) {
    const thread = citedThread(url, { capabilities: RADAR_CAPABILITIES, mastodonHost: mastodonHomeHost() });
    if (!thread) { out.dropped += 1; continue; }
    const host = new URL(url).hostname.toLowerCase();
    if (blocked.some((d) => host === d || host.endsWith(`.${d}`))) { out.dropped += 1; continue; }
    const k = signalKey(thread);
    const uk = urlDedupKey(url);
    if (knownKeys.has(k) || (uk && knownUrls.has(uk))) { out.deduped += 1; continue; }
    if (room <= 0) { out.capped += 1; continue; }
    knownKeys.add(k);
    if (uk) knownUrls.add(uk);
    room -= 1;
    const base = normalizeSignal({ source: thread.source, externalId: thread.externalId, url, text: title || url, community: thread.community, ...(title ? { threadTitle: title } : {}) }, thread.source);
    const scored = scoreInto(base, {}, { competitorsDefault, ambiguousTerms, now });
    fresh.push({
      ...scored,
      // 'watch' until classified: the action is derived from the judge's facts, never from a score.
      suggestedAction: 'watch',
      ingested: true,
      evergreen: true,
      timing: 'evergreen',
      unclassified: true,
      reason: `Cited by an AI answer to: ${String(question).slice(0, 160)}`,
      citedFor: { question: String(question).slice(0, 300), ...(assistant ? { assistant } : {}), at: new Date(now).toISOString() },
    });
  }
  if (fresh.length) {
    state.radar.signals = mergeSignals(state.radar.signals, fresh, state.radar.seen, now, { lookbackDays: radar.lookbackDays });
    out.added = fresh.length;
    if (job) job.evergreenAdded = used + fresh.length;
  }
  return out;
}

export async function logRadarFootprint({ clientId, actor, question, mentioned, competitorsMentioned, excerpt, assistant, citedUrls } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const q = String(question || '').trim();
  if (!q) return errorBody('invalid_input', 'question is required (the buying question the agent asked its model)');
  if (typeof mentioned !== 'boolean') return errorBody('invalid_input', 'mentioned must be a boolean (was pendpost mentioned in the model answer?)');
  if (competitorsMentioned !== undefined && !(Array.isArray(competitorsMentioned) && competitorsMentioned.every((x) => typeof x === 'string'))) {
    return errorBody('invalid_input', 'competitorsMentioned must be an array of strings');
  }
  if (excerpt !== undefined && excerpt !== null && typeof excerpt !== 'string') {
    return errorBody('invalid_input', 'excerpt must be a string');
  }
  if (assistant !== undefined && assistant !== null && typeof assistant !== 'string') {
    return errorBody('invalid_input', 'assistant must be a short string (the assistant surface checked, e.g. "ChatGPT")');
  }
  if (citedUrls !== undefined && citedUrls !== null && !Array.isArray(citedUrls)) {
    return errorBody('invalid_input', 'citedUrls must be an array of { url, title } (the threads the answer cites)');
  }
  const state = radarState();
  const entry = {
    question: q,
    mentioned,
    competitorsMentioned: Array.isArray(competitorsMentioned) ? competitorsMentioned.map((x) => String(x)).slice(0, 20) : [],
    excerpt: typeof excerpt === 'string' ? excerpt.slice(0, 500) : null,
    // Optional and clipped, never dropped: a label is context, not a gate.
    assistant: typeof assistant === 'string' && assistant.trim() ? assistant.trim().slice(0, FOOTPRINT_ASSISTANT_CAP) : null,
    ts: new Date().toISOString(),
    actor: actor.trim(),
  };
  // Spec 55: the cited threads become evergreen targets (validated, deduped, capped, unclassified).
  const evergreen = Array.isArray(citedUrls) && citedUrls.length
    ? addEvergreenCitations(state, getPosting().radar || {}, citedUrls, { question: q, assistant: entry.assistant })
    : null;
  if (evergreen) entry.cited = evergreen.added + evergreen.deduped;
  state.radar.geo.footprint.push(entry);
  if (state.radar.geo.footprint.length > FOOTPRINT_CAP) state.radar.geo.footprint = state.radar.geo.footprint.slice(-FOOTPRINT_CAP);
  // R4/P1: a fresh check is a derivation input now, so the backlog recomputes HERE too -
  // the third persist site beside the scan and the ingest. Without this, the bridge would
  // only fire on the NEXT scan, and a standalone geo recheck would never close the loop.
  state.radar.geo.comparisonBacklog = comparisonBacklog(state.radar.signals, state.radar.geo.dismissedBacklog, state.radar.geo.footprint, radarBrandContext());
  saveState();
  return { ok: true, question: q, mentioned, footprintRate: footprintMentionRate(state.radar.geo.footprint), count: state.radar.geo.footprint.length, ...(evergreen ? { evergreen } : {}) };
}

// Triage ONE cached signal (spec 32, review #3): dismiss / watch / clear. A LOCAL state
// write (no engine, no network) - IDEMPOTENT, NOT destructive, NOT open-world. It makes
// US6 (dismiss removes it and it never re-surfaces) + US7 (watch keeps it pinned) DURABLE
// across page + client changes, which the panel's ephemeral useState could not.
//   - dismiss: append { source, externalId, at } to state.radar.seen[] AND drop the
//     signal from state.radar.signals[] (mergeSignals then keeps it out on every re-scan).
//   - watch: set watched:true on the matching signal (exempt from prune, sorted first).
//   - clear: remove from seen[] AND set watched:false (undoes both).
// Operator/agent-triggered, required actor; never touches approval/publish state.
//
// G8 (ux-audit 2026-08-04): the SAME machinery also triages one GEO comparison-backlog
// entry, identified by `backlogKey` INSTEAD of source+externalId. A backlog entry has
// no thread to pin, so only dismiss/clear apply:
//   - dismiss: drop it from the persisted state.radar.geo.comparisonBacklog AND append
//     { key, at } to state.radar.geo.dismissedBacklog - the seen-ledger pattern, which
//     comparisonBacklog() filters at every scan recompute so it never resurrects.
//   - clear: remove the ledger entry (the next scan may honestly surface it again).
//
// Per-signal STEERING (2026-09-25): an optional `feedback` teaches the scanning agent.
//   - feedback:'less' = the dismiss above (action defaults to, and must be, dismiss) PLUS the
//     signal is remembered as a NOT-relevant example under its matchedQuery.
//   - feedback:'more' = remembered as a MORE-like-this example; the row stays (no action, or
//     'watch' to also pin it).
// Examples live in state.radar.feedback (lib/radar.mjs addFeedback: capped, newest wins, one
// judgement per signal) and reach the next agent scan brief. A signal whose query was deleted
// still triages; its example is simply not kept (nothing would ever read it), and feedback of
// deleted queries is pruned on every feedback write.
// The saved query ids, for the implicit-label writes (an example for a deleted search is not kept).
function radarQueryIds() {
  try { return (Array.isArray(getPosting().radar?.queries) ? getPosting().radar.queries : []).map((q) => q && q.id).filter(Boolean); } catch { return []; }
}
// Radar 2.0 step 3: OFFER the author of a signal the owner acted on for the watchlist (never add):
// state.radar.watchlistSuggestions, returned by listRadar. Called ONLY on the server-verified owner
// paths (RADAR_OWNER_ACTION), beside the implicit label. `ref` is a signal or { source, externalId }.
function offerWatchAuthor(state, ref) {
  try {
    const key = signalKey(ref);
    const sig = ref && ref.author ? ref : (state.radar.signals || []).find((s) => signalKey(s) === key);
    return sig ? suggestWatchAuthor(state, sig, (getPosting().radar || {}).watchlist) : false;
  } catch { return false; }
}
const RADAR_TRIAGE_ACTIONS = ['dismiss', 'watch', 'clear'];
const RADAR_BACKLOG_TRIAGE_ACTIONS = ['dismiss', 'clear'];
// What was taken off the feed, newest first and each once, so that it can be brought back later than
// the ten seconds of the Undo: 14 days like the replies, at most 50.
const keepIgnored = (list, now) => list.filter((e, i) => e && e.signal && now - Date.parse(e.at) < 14 * 86_400_000 && list.findIndex((x) => x && x.signal && signalKey(x.signal) === signalKey(e.signal)) === i).slice(0, 50);
export async function triageSignal({ clientId, source, externalId, action, actor, backlogKey, feedback, hidePerson, [RADAR_OWNER_ACTION]: ownerAction = false } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const bKey = typeof backlogKey === 'string' ? backlogKey.trim() : '';
  if (bKey) {
    // The backlog path. Naming BOTH a signal and a backlog entry is ambiguous - refuse
    // rather than guess which one the caller meant.
    if (String(source || '').trim() || String(externalId || '').trim()) {
      return errorBody('invalid_input', 'pass EITHER source+externalId (a signal) OR backlogKey (a GEO backlog entry), not both');
    }
    const act = String(action || '').trim();
    if (!RADAR_BACKLOG_TRIAGE_ACTIONS.includes(act)) {
      return errorBody('invalid_input', `action for a backlog entry must be one of ${RADAR_BACKLOG_TRIAGE_ACTIONS.join('|')} (a backlog entry has no thread to watch)`);
    }
    const state = radarState();
    const now = Date.now();
    const geo = state.radar.geo;
    geo.dismissedBacklog = geo.dismissedBacklog.filter((e) => e && e.key !== bKey);
    if (act === 'dismiss') {
      geo.comparisonBacklog = geo.comparisonBacklog.filter((b) => b && b.key !== bKey);
      geo.dismissedBacklog.push({ key: bKey, at: new Date(now).toISOString() });
      geo.dismissedBacklog = pruneSeen(geo.dismissedBacklog, now);
    }
    saveState();
    return { ok: true, backlogKey: bKey, action: act };
  }
  if (!String(source || '').trim() && !String(externalId || '').trim()) {
    return errorBody('invalid_input', 'identify what to triage: source+externalId (a signal) or backlogKey (a GEO backlog entry)');
  }
  const src = String(source || '').trim().toLowerCase();
  // Every source in RADAR_CAPABILITIES is triageable, not just the four ENGINE lanes
  // (RADAR_SOURCES): spec 38 adds `web` (agent-ingested, no engine), and a web signal must
  // be dismissable/watchable like any other. RADAR_SOURCES stays the four search lanes.
  if (!Object.keys(RADAR_CAPABILITIES).includes(src)) return errorBody('invalid_input', `unknown radar source '${source}' (sources: ${Object.keys(RADAR_CAPABILITIES).join(', ')})`);
  const ext = String(externalId || '').trim();
  if (!ext) return errorBody('invalid_input', 'externalId is required (from a signal in the feed)');
  const fbSide = feedback == null || feedback === '' ? null : String(feedback).trim();
  if (fbSide != null && !RADAR_FEEDBACK_SIDES.includes(fbSide)) return errorBody('invalid_input', `feedback must be one of ${RADAR_FEEDBACK_SIDES.join('|')}`);
  let act = String(action || '').trim();
  if (fbSide === 'less') {
    if (act && act !== 'dismiss') return errorBody('invalid_input', 'feedback "less" always dismisses; omit action or pass action "dismiss"');
    act = 'dismiss';
  } else if (fbSide === 'more') {
    if (act && act !== 'watch') return errorBody('invalid_input', 'feedback "more" keeps the signal; omit action or pass action "watch"');
  }
  if (!(fbSide === 'more' && !act) && !RADAR_TRIAGE_ACTIONS.includes(act)) return errorBody('invalid_input', `action must be one of ${RADAR_TRIAGE_ACTIONS.join('|')}`);

  const state = radarState();
  const key = signalKey({ source: src, externalId: ext });
  const now = Date.now();
  // Read the cached signal BEFORE a dismiss drops it: the steering example, the per-search stats
  // and the auto-mute all need it.
  const target = state.radar.signals.find((s) => signalKey(s) === key) || null;
  let feedbackQuery = null;
  const autoMuted = [];
  if (fbSide) {
    const queryIds = (Array.isArray(getPosting().radar?.queries) ? getPosting().radar.queries : []).map((q) => q && q.id).filter(Boolean);
    let fbMap = pruneFeedback(state.radar.feedback, queryIds);
    if (target && target.matchedQuery && queryIds.includes(target.matchedQuery)) {
      fbMap = addFeedback(fbMap, target.matchedQuery, fbSide, feedbackExample(target, now));
      feedbackQuery = target.matchedQuery;
    }
    state.radar.feedback = fbMap;
  }
  let watched = false;
  if (!act) {
    // feedback:'more' alone: the example above is the whole write; the row stays as it is.
    watched = state.radar.signals.some((s) => signalKey(s) === key && s.watched === true);
  } else if (act === 'dismiss') {
    state.radar.signals = state.radar.signals.filter((s) => signalKey(s) !== key);
    if (target) state.radar.ignored = keepIgnored([{ at: new Date(now).toISOString(), by: fbSide === 'less' ? 'less' : 'done', signal: target }, ...state.radar.ignored], now);
    // "Erledigt" (done) and "Nicht relevant" (less) both leave the feed, but they are different
    // verdicts and stay separate: the seen entry says which one it was, so an Undo takes back the
    // right counter, and only "less" feeds the auto-mute below. A repeat on a signal that is no
    // longer cached counts nothing (idempotent).
    const verdict = fbSide === 'less' ? 'less' : 'done';
    if (!state.radar.seen.some((e) => signalKey(e) === key)) {
      state.radar.seen.push({ source: src, externalId: ext, at: new Date(now).toISOString(), ...(target ? { by: verdict, queryId: target.matchedQuery || null } : {}) });
    }
    state.radar.seen = pruneSeen(state.radar.seen, now);
    if (target && target.matchedQuery) bumpQueryStat(state.radar.queryStats, target.matchedQuery, verdict, 1, now);
    // Implicit label (Radar 2.0 step 2): "Done" means the owner acted on it, so it is a "more like
    // this" example for the judge. The owner's own explicit tap on the same signal outranks it.
    // Only on the server-verified owner path (RADAR_OWNER_ACTION, set by the Studio REST route):
    // an MCP or agent "done" never teaches the judge.
    if (target && verdict === 'done' && ownerAction === true) { labelSignalImplicit(state, target, 'more', { queryIds: radarQueryIds(), now }); offerWatchAuthor(state, target); }
    if (target && verdict === 'less') {
      // Instant learning (plan 1d): the tap is logged for 60 days, and the second tap on the same
      // author (per lane) or the same author home domain mutes it for the engine lanes. The mute
      // carries this tap's key, so Undo of this tap removes exactly the mute it created.
      const entry = lessEntry(target, target.matchedQuery || null, now);
      state.radar.lessLog = pruneLessLog([...state.radar.lessLog.filter((e) => signalKey(e) !== key), entry], now);
      // The owner's word on what "Ignore" does (posting.commentWatch.ignoreHides, the same as in the
      // replies), or this call's own: hidePerson true hides the person now, false never does.
      const rule = hidePerson === true ? 'all' : hidePerson === false ? 'once' : (getPosting().commentWatch || {}).ignoreHides || 'two';
      const mutes = rule === 'once' ? [] : autoMutesFor(state.radar.lessLog, entry, state.radar.muted, now, rule === 'all' ? 1 : undefined);
      // At the first time only the person goes, never everybody who writes at that place.
      for (const { kind, entry: mute } of rule === 'all' ? mutes.filter((m) => m.kind === 'authors') : mutes) {
        state.radar.muted[kind].push(mute);
        autoMuted.push({ kind: kind === 'authors' ? 'author' : 'domain', value: mute.value });
      }
    }
  } else if (act === 'watch') {
    // Un-dismiss if it was dismissed, then pin. If the signal is not in the cache
    // (never scanned / pruned) this is a no-op ok:true (idempotent) - a later scan
    // that surfaces it will not carry the flag, which is the honest end state.
    state.radar.seen = state.radar.seen.filter((e) => signalKey(e) !== key);
    state.radar.signals = state.radar.signals.map((s) => (signalKey(s) === key ? { ...s, watched: true } : s));
    watched = true;
  } else { // clear
    state.radar.seen = state.radar.seen.filter((e) => signalKey(e) !== key);
    state.radar.signals = state.radar.signals.map((s) => (signalKey(s) === key ? { ...s, watched: false } : s));
  }
  state.radar.signals = sortByIntent(state.radar.signals);
  saveState();
  return { ok: true, source: src, externalId: ext, action: act || null, watched, ...(fbSide ? { feedback: fbSide, queryId: feedbackQuery } : {}), ...(autoMuted.length ? { muted: autoMuted } : {}) };
}

// Record that the operator posted a COPY-DRAFT signal by hand (spec R5 piece 2, Pattern P4
// write). Signal-level, durable, idempotent - the paired twin of triageSignal for the copy
// path. A copy-draft lane (HN, non-Enterprise X) and a karma post-idea have NO engine
// publish path (no plan post, so no repliedUrl), so before this the feed could not tell a
// drafted-but-unposted reply from an answered one - isAnswered over-counted. This stores a
// durable {postedUrl?, ts} on the copyPosted ledger (the `seen` pattern) keyed by signal, so
// isAnswered / listRadar can join it even after the signal leaves the volatile cache. Never
// touches approval/publish, no platform reach. Source validation matches triageSignal (any
// known Radar source) rather than the copy-draft subset, because a reddit KARMA post-idea is
// a reddit signal posted by hand too - the feed, not the source id, decides where the
// affordance appears. Required actor; last write wins (a bare mark, then a link correction).
export async function markCopyPosted({ clientId, source, externalId, postedUrl, actor, [RADAR_OWNER_ACTION]: ownerAction = false } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const src = String(source || '').trim().toLowerCase();
  if (!Object.keys(RADAR_CAPABILITIES).includes(src)) return errorBody('invalid_input', `unknown radar source '${source}' (sources: ${Object.keys(RADAR_CAPABILITIES).join(', ')})`);
  const ext = String(externalId || '').trim();
  if (!ext) return errorBody('invalid_input', 'externalId is required (from a signal in the feed)');
  if (postedUrl !== undefined && postedUrl !== null && String(postedUrl).trim() !== '' && !/^https?:\/\//.test(String(postedUrl).trim())) {
    return errorBody('invalid_input', 'postedUrl must be an absolute http(s) URL');
  }
  const url = (typeof postedUrl === 'string' && postedUrl.trim()) ? postedUrl.trim() : null;
  const state = radarState();
  const key = signalKey({ source: src, externalId: ext });
  const now = Date.now();
  const prior = (state.radar.copyPosted || []).find((e) => signalKey(e) === key);
  if (prior) {
    prior.at = new Date(now).toISOString();
    prior.actor = actor.trim();
    if (url) prior.postedUrl = url; // a bare re-mark never wipes an existing link
  } else {
    state.radar.copyPosted.push({ source: src, externalId: ext, postedUrl: url, at: new Date(now).toISOString(), actor: actor.trim() });
    // Per-search stats (plan 1d): the first mark is the reply going out; a link correction is not.
    bumpForSignal(state, src, ext, 'replied', now);
    // Implicit label (Radar 2.0 step 2): the owner posted an answer by hand, "more like this".
    // Owner-verified path only (RADAR_OWNER_ACTION): the auto-engage executor and MCP calls mark
    // copies too, and they are not the owner's judgement.
    if (ownerAction === true) { labelSignalImplicit(state, { source: src, externalId: ext }, 'more', { queryIds: radarQueryIds(), now }); offerWatchAuthor(state, { source: src, externalId: ext }); }
  }
  // Same 30-day retention + cap as the seen ledger: after the window the signal is gone from
  // the feed anyway, so the marker has nothing left to join to.
  state.radar.copyPosted = pruneSeen(state.radar.copyPosted, now);
  saveState();
  // Spec 50 §7.7: a HAND-OFF ask (the ladder ran out, so the owner posted it themselves)
  // resolves through THIS verb rather than a new one - marking the copy posted IS the answer.
  // Dynamic import: lib/engage-asks.mjs reaches back into this module for engageState().
  // Best-effort by contract: the copy-draft path predates engage and must never fail on it.
  try {
    const { resolveHandoffFor } = await import('./engage-asks.mjs');
    resolveHandoffFor(key, url);
  } catch { /* no engage store, or it could not be read - the mark itself still stands */ }
  const saved = (state.radar.copyPosted || []).find((e) => signalKey(e) === key);
  return { ok: true, source: src, externalId: ext, postedUrl: saved ? (saved.postedUrl || null) : url, at: saved ? saved.at : new Date(now).toISOString() };
}

// Bulk-dismiss a LIST of cached signals in ONE write (granular-filters follow-up to
// triageSignal). Same LOCAL, idempotent, non-destructive contract as the single `dismiss`
// branch above - it just fans that branch over an array and persists ONCE at the end. The
// operator use is "this low-quality query produced 30 junk signals, clear them all" without
// 30 round-trips. Required actor; never touches approval/publish state.
//
// TWO guards make it safe to run over a whole feed slice:
//   - a WATCHED signal is NEVER dismissed. The GUI pre-excludes watched rows, but the engine
//     is the source of truth, so it re-checks state.radar.signals[].watched here and skips +
//     counts any that are pinned (skippedWatched). A bulk clear must never silently drop a
//     thread the owner explicitly kept.
//   - an unknown/malformed source is skipped and counted (skippedInvalid) rather than
//     aborting the batch - one bad id must not lose the other 29 good dismissals.
const RADAR_BULK_TRIAGE_ACTIONS = ['dismiss'];
const RADAR_BULK_IDS_CAP = 1000;
export async function triageSignalsBulk({ clientId, ids, action, actor, [RADAR_OWNER_ACTION]: ownerAction = false } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const act = String(action || '').trim();
  if (!RADAR_BULK_TRIAGE_ACTIONS.includes(act)) {
    return errorBody('invalid_input', `action must be one of ${RADAR_BULK_TRIAGE_ACTIONS.join('|')} (bulk triage only dismisses)`);
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return errorBody('invalid_input', 'ids must be a non-empty array of { source, externalId }');
  }
  if (ids.length > RADAR_BULK_IDS_CAP) {
    return errorBody('invalid_input', `too many ids (${ids.length}); dismiss at most ${RADAR_BULK_IDS_CAP} per call`);
  }
  const knownSources = Object.keys(RADAR_CAPABILITIES);
  const state = radarState();
  const now = Date.now();
  // Snapshot watched keys once, up front - dismissing mutates state.radar.signals as we go.
  const watchedKeys = new Set((state.radar.signals || []).filter((s) => s && s.watched === true).map(signalKey));
  const bulkQueryIds = radarQueryIds();
  const swept = [];
  let dismissed = 0;
  let skippedWatched = 0;
  let skippedInvalid = 0;
  for (const id of ids) {
    const src = String((id && id.source) || '').trim().toLowerCase();
    const ext = String((id && id.externalId) || '').trim();
    if (!src || !ext || !knownSources.includes(src)) { skippedInvalid += 1; continue; }
    const key = signalKey({ source: src, externalId: ext });
    if (watchedKeys.has(key)) { skippedWatched += 1; continue; }
    // Dismiss semantics mirror triageSignal's single `dismiss` branch: drop from the cache
    // and append to the seen ledger (idempotent - never double-add). `dismissed` counts
    // signals that were actually PRESENT and removed, so a repeat call over already-gone ids
    // honestly reports dismissed:0 rather than re-counting suppressions that already existed.
    const target = state.radar.signals.find((s) => signalKey(s) === key) || null;
    const present = Boolean(target);
    state.radar.signals = state.radar.signals.filter((s) => signalKey(s) !== key);
    if (!state.radar.seen.some((e) => signalKey(e) === key)) {
      // A bulk sweep is the owner's "none of these" (Radar 2.0 step 1): it counts as `skipped`, an
      // imprecise verdict for the search's precision, and the seen entry says so, so an Undo takes
      // the counter back. No steering example and no auto-mute: those stay with "Not relevant".
      const verdict = target && target.matchedQuery ? { by: 'skipped', queryId: target.matchedQuery } : {};
      state.radar.seen.push({ source: src, externalId: ext, at: new Date(now).toISOString(), ...verdict });
      if (verdict.by) bumpQueryStat(state.radar.queryStats, verdict.queryId, 'skipped', 1, now);
      // Implicit label (Radar 2.0 step 2): a bulk "none of these" is a weak "less like this". Weak
      // examples never push out the owner's own taps (lib/radar.mjs addImplicitFeedback).
      if (verdict.by && ownerAction === true) labelSignalImplicit(state, target, 'less', { queryIds: bulkQueryIds, now });
    }
    if (present) { dismissed += 1; swept.push({ at: new Date(now).toISOString(), by: 'less', signal: target }); }
  }
  state.radar.seen = pruneSeen(state.radar.seen, now);
  if (swept.length) state.radar.ignored = keepIgnored([...swept, ...state.radar.ignored], now);
  saveState();
  return { ok: true, action: 'dismiss', dismissed, skippedWatched, skippedInvalid };
}

// UNDO a dismiss - single OR bulk (granular-filters follow-up to triageSignal). `dismiss`
// REMOVES the signal object from state.radar.signals AND records it in state.radar.seen, so
// the existing `clear` action cannot bring it back (clear only un-watches signals that are
// STILL present). Undo therefore has to RE-INSERT the objects, which is why the GUI passes
// back the exact signal objects it just dismissed - the engine no longer holds them.
//
// Per signal: clear the seen-ledger entry (so the next scan won't re-suppress it), and if
// nothing with that key is currently cached, insert the passed object back. Dedupe by key
// (never create a duplicate row). Defensive - a malformed entry (no source/externalId) is
// ignored, not thrown on. One sortByIntent + one saveState at the end. Required actor;
// LOCAL, non-destructive, never touches approval/publish. GUI-only affordance (no MCP tool):
// an agent composes dismiss + rescan/ingest instead.
const RADAR_RESTORE_CAP = 1000;
function removeImplicitMore(feedback, key) {
  const base = feedback && typeof feedback === 'object' && !Array.isArray(feedback) ? feedback : {};
  const out = {};
  for (const [qid, entry] of Object.entries(base)) {
    const e = entry && typeof entry === 'object' ? entry : {};
    out[qid] = { ...e, more: (Array.isArray(e.more) ? e.more : []).filter((x) => !(x && x.by === RADAR_FEEDBACK_IMPLICIT && signalKey(x) === key)) };
  }
  return out;
}
// With `author` (and `source`) instead of signals: show a person again that "Ignore" had hidden.
export async function restoreSignals({ clientId, signals, author, source, actor } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (author !== undefined) {
    if (typeof author !== 'string' || !author.trim()) return errorBody('invalid_input', 'author must be a value of people[]');
    const st = radarState();
    const before = st.radar.muted.authors.length;
    st.radar.muted.authors = st.radar.muted.authors.filter((e) => !(String((e && e.value) || e) === author && (!source || !e.source || e.source === source)));
    if (st.radar.muted.authors.length !== before) saveState();
    return { ok: true, author, restored: before - st.radar.muted.authors.length };
  }
  if (!Array.isArray(signals) || signals.length === 0) {
    return errorBody('invalid_input', 'signals must be a non-empty array of signal objects');
  }
  if (signals.length > RADAR_RESTORE_CAP) {
    return errorBody('invalid_input', `too many signals (${signals.length}); restore at most ${RADAR_RESTORE_CAP} per call`);
  }
  const state = radarState();
  const now = Date.now();
  const present = new Set((state.radar.signals || []).map(signalKey));
  let restored = 0;
  for (const sig of signals) {
    const src = String((sig && sig.source) || '').trim().toLowerCase();
    const ext = String((sig && sig.externalId) || '').trim();
    if (!src || !ext) continue; // malformed - ignore, don't throw
    const key = signalKey({ source: src, externalId: ext });
    // Take back the counter the dismiss added (plan 1d): the seen entry says whether it was
    // "Erledigt" (done), "Nicht relevant" (less) or a bulk sweep (skipped). Read it before the
    // suppression is lifted.
    const verdict = (state.radar.seen || []).find((e) => signalKey(e) === key) || null;
    if (verdict && verdict.queryId && (verdict.by === 'less' || verdict.by === 'done' || verdict.by === 'skipped')) {
      bumpQueryStat(state.radar.queryStats, verdict.queryId, verdict.by, -1, now);
    }
    state.radar.ignored = state.radar.ignored.filter((e) => signalKey(e.signal) !== key);
    // Always lift the suppression, even if the object is somehow still cached.
    state.radar.seen = state.radar.seen.filter((e) => signalKey(e) !== key);
    // A "less like this" dismiss also recorded a steering example; undoing the dismiss takes
    // that example back too, so an accidental tap never keeps teaching the scanning agent.
    state.radar.feedback = removeFeedback(state.radar.feedback, src, ext, ['less']).feedback;
    // ...and the implicit "more" a "Done" left (Radar 2.0 step 2). An explicit "More like this"
    // tap is the owner's own and stays.
    if (verdict && verdict.by === 'done') state.radar.feedback = removeImplicitMore(state.radar.feedback, key);
    // ...and its tap leaves the auto-mute count, and a mute THAT tap created is lifted. A mute an
    // earlier tap created stays: it was earned without this one.
    state.radar.lessLog = state.radar.lessLog.filter((e) => signalKey(e) !== key);
    state.radar.muted = removeMutesByTrigger(state.radar.muted, key).muted;
    if (present.has(key)) continue; // already in the feed - just the seen clear was needed
    // Re-insert with a normalized-lowercase source so its key matches everywhere.
    state.radar.signals.push({ ...sig, source: src, externalId: ext });
    present.add(key);
    restored += 1;
  }
  state.radar.signals = sortByIntent(state.radar.signals);
  saveState();
  return { ok: true, restored };
}

// Queue a Radar reply-to-external (spec 34, Pattern P4 write). SEEDS a PENDING reply-post
// only - it does NOT post to any platform. It builds the post via the EXISTING createPost
// path (which validates the shape + forces the fail-closed draft state), then flips it to
// 'pending' (still fail-closed: pending != approved). The reply then flows the EXISTING
// approval fences UNCHANGED:
//   1. it is EXCLUDED from the auto-approve policy entirely (auto-approve.mjs
//      radarReplyTo guard) - no autoApprove policy shape can ever match it;
//   2. a DISTINCT actor must approve it (setApproval no-self-approval - agent:radar can
//      never approve its own draft);
//   3. buildPublishJob re-refuses an unapproved / self-approved / edited-since-approval
//      post at fire time.
// By DEFAULT that means a human reads the thread and approves before anything is posted.
//
// ONE opt-in exception, at the bottom of this function: if the OWNER has explicitly enabled
// posting.autoApprove.radarReplies for this lane, the reply is approved here under the policy
// actor. That is NOT a hole in the fences above - all three still hold
// (fence 1 is byte-unchanged, fence 2 is satisfied because the approver differs from the
// creator, fence 3 still runs at fire time). It is a separate, narrower, owner-authorized
// decision. This function still NEVER posts; the scheduler does, on its next tick.
// confirm-gated.
// R11/N2: the author-reply comment id pendpost captured for a signal, read back from the SAME
// two places listRadar joins authorReplied from - the posted reply-post's ENGINE_OWNED
// radarFollowup, and the copy-posted ledger. Returns the native comment id (round-2 target) or
// null. Pure read; never throws (an unreadable plan store just yields null). The lookup is by
// the ORIGINAL reply's target (radarReplyTo.externalId === the signal root), so a round-2 queue
// finds the round-1 author reply to thread under.
function capturedFollowupCommentId(src, ext) {
  const state = radarState();
  for (const e of state.radar.copyPosted || []) {
    if (String(e.source || '').toLowerCase() === src && e.externalId === ext
      && e.radarReplyState === 'author_replied' && e.radarFollowup && e.radarFollowup.commentId) {
      return String(e.radarFollowup.commentId);
    }
  }
  try {
    const { campaigns } = loadPlanStore();
    for (const c of campaigns || []) {
      for (const p of c.posts || []) {
        const r = p && p.radarReplyTo;
        if (!r || String(r.source || '').toLowerCase() !== src || r.externalId !== ext) continue;
        if (p.radarReplyState === 'author_replied' && p.radarFollowup && p.radarFollowup.commentId) {
          return String(p.radarFollowup.commentId);
        }
      }
    }
  } catch { /* plan store unreadable -> no captured target */ }
  return null;
}

// Every reply the comment sweep captured UNDER one of our Radar replies on this signal, from
// anyone, in any round (planner-bulk contract R6: lib/comment-watch.mjs keeps the ids in
// state.comments.radarReplyIds by signal, and the open ones are radar-reply inbox rows). These
// are threads pendpost actually read, so the round-2 fence below accepts them beside the
// original author's captured follow-up. Never throws: an unreadable state means none.
function capturedRadarReplyIds(src, ext) {
  try {
    const c = loadState().comments || {};
    const key = `${src} ${ext}`;
    const ledger = c.radarReplyIds && Array.isArray(c.radarReplyIds[key]) ? c.radarReplyIds[key] : [];
    const open = (Array.isArray(c.items) ? c.items : [])
      .filter((i) => i && i.kind === 'radar-reply' && i.ref && i.ref.type === 'radar' && i.ref.id === key)
      .map((i) => i.commentId);
    return new Set([...ledger, ...open].filter(Boolean).map(String));
  } catch { return new Set(); }
}

// B11 (audit 2026-08-31): the refusal-visibility wrapper. During the drafting phase every
// queueRadarReply refusal (below_threshold, the target fence, copy-lane shape errors,
// invalid_input...) used to vanish into the child's transcript - only disk tallies moved,
// so a run that attempted 8 drafts and landed 2 read as "drafted 2" with no trace of the 6
// refusals. Tally refusals BY CODE onto the running job row (job.draftRefusals), the exact
// attribution radarIngest already uses for accepted/dropped: one job per client is what
// makes it sound, and a stray refused call from another actor mid-job is at worst counted,
// never lost. Additive - the field appears only when a refusal happened; ok results and
// no-job-in-flight calls change nothing. The tally is a bonus: it must never break the
// reply path, hence the try/catch.
export async function queueRadarReply(args = {}) {
  const res = await queueRadarReplyCore(args);
  // An answer to someone who replied to our Radar reply now waits in Approvals: that person is off
  // "Replies to you", and the entry says where the answer is.
  if (res && res.ok === true && args.parentExternalId) {
    await settleComment({ lane: args.source, postId: '', commentId: args.parentExternalId, reason: 'queued', actor: args.actor || 'owner', answer: args.text });
  }
  // Implicit label (Radar 2.0 step 2): the OWNER queueing a reply is "more like this". Only the
  // server-verified owner path counts (RADAR_OWNER_ACTION, set by the Studio REST route): the actor
  // string is self-declared, so an agent or MCP caller naming itself anything never labels.
  try {
    if (res && res.ok === true && args && args[RADAR_OWNER_ACTION] === true) {
      const st = radarState();
      const labelled = labelSignalImplicit(st, { source: res.source, externalId: res.externalId }, 'more', { queryIds: radarQueryIds() });
      const offered = offerWatchAuthor(st, { source: res.source, externalId: res.externalId });
      if (labelled || offered) saveState();
    }
  } catch { /* a label is a bonus - the queue result stands */ }
  try {
    if (res && res.code) {
      const state = radarState();
      const job = runningRadarJob(state);
      if (job) {
        const tally = job.draftRefusals && typeof job.draftRefusals === 'object' ? job.draftRefusals : {};
        tally[res.code] = (tally[res.code] || 0) + 1;
        job.draftRefusals = tally;
        saveState();
      }
    }
  } catch { /* the tally is a bonus - a refusal must still reach the caller unchanged */ }
  return res;
}

// The same answer to the same place in a thread, already on its way: one that waits (in Approvals or
// approved) or one that is out. One that was rejected or that will not be tried again does not count.
function sameRadarAnswer(src, ext, parentExt, draft) {
  // Link tracking may have been added to the stored text.
  const plain = (v) => String(v || '').replace(/[?&]utm_\w+=[^\s&#]*/g, '').replace(/\s+/g, ' ').trim();
  const texts = new Set([plain(draft), plain(humanize(draft, { locale: getContentLocale() }).text)]);
  for (const c of loadPlanStore().campaigns || []) {
    for (const p of c.posts || []) {
      const to = p && p.radarReplyTo;
      if (!to || String(to.source || '').toLowerCase() !== src || to.externalId !== ext || String(to.parentExternalId || '') !== parentExt) continue;
      if (p.approval === 'rejected' || p.publishHold || p.radarReplyState === 'target_gone' || !texts.has(plain(p.caption))) continue;
      return { campaign: c.id, post: p };
    }
  }
  return null;
}
// One at a time per thread, in every process (the Studio and an agent's own), so two at once cannot
// both find nothing.
const RADAR_QUEUE_WAIT_MS = 10_000;
async function queueRadarReplyCore(args = {}) {
  const key = `radar ${String(args.source || '').trim().toLowerCase()} ${String(args.externalId || '').trim()}`;
  const until = Date.now() + RADAR_QUEUE_WAIT_MS;
  let free = takeSending(key);
  while (!free) {
    if (Date.now() > until) return errorBody('answer_in_flight', 'another answer to this thread is being queued right now. Nothing was queued.');
    await new Promise((r) => setTimeout(r, 25));
    free = takeSending(key);
  }
  try { return await queueRadarReplyNow(args); } finally { free(); }
}

async function queueRadarReplyNow({ clientId, campaign, signalUrl, source, externalId, parentExternalId, text, executionMode, actor, confirm } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (confirm !== true) {
    return errorBody('needs_confirm', 'radar_queue_reply seeds a reply that will post to an EXTERNAL thread once approved - pass confirm:true to queue it (it does NOT post now). By default a DISTINCT human must approve it. If the OWNER has explicitly enabled posting.autoApprove.radarReplies for this lane, an approved-by-policy reply posts on the next scheduler tick without a human reading it first.');
  }
  const src = String(source || '').trim().toLowerCase();
  // The route is PER-CLIENT (owner round 3, point 6): with posting.radar.xEnterprise the x
  // lane leaves the copy path and queues a real reply post like reddit/mastodon/bluesky.
  const radarCfg = getPosting().radar || {};
  const isCopy = radarCopyDraftSources(radarCfg, radarSourceRows()).includes(src);
  if (!radarReplySources(radarCfg, radarSourceRows()).includes(src) && !isCopy) {
    return errorBody('invalid_input', `source must be a Radar source that can carry an answer (${[...radarReplySources(radarCfg, radarSourceRows()), ...radarCopyDraftSources(radarCfg, radarSourceRows())].join('|')}); web has no thread to answer`);
  }
  // A copy draft lives ON the signal, never in a plan - so it needs no campaign. Reply-posts do.
  if (!isCopy) {
    const idErr = requireIds(campaign);
    if (idErr) return idErr;
  }
  const ext = String(externalId || '').trim();
  if (!ext) return errorBody('invalid_input', 'externalId is required (the signal thread id from radar_scan/radar_list items[])');
  // R11/N2: the optional round-2 target - the author's follow-up comment id, threaded UNDER
  // instead of the thread root. Shape-checked here; VETTED below against the id pendpost itself
  // captured for this signal (never a caller-invented target).
  const parentExt = parentExternalId == null ? '' : String(parentExternalId).trim();
  if (parentExt && !/^[A-Za-z0-9_:/.@%-]{1,300}$/.test(parentExt)) {
    return errorBody('invalid_input', 'parentExternalId must be a bounded opaque id ([A-Za-z0-9_:/.@%-], 1-300 chars) - the authorReplied.commentId from radar_list');
  }
  const url = String(signalUrl || '').trim();
  if (!/^https?:\/\//.test(url)) return errorBody('invalid_input', 'signalUrl must be an absolute http(s) URL (the signal permalink)');
  const draft = String(text || '').trim();
  if (!draft) return errorBody('invalid_input', 'text is required (the reply draft body)');

  // Spec 42 §4.3, THE TARGET FENCE. A no-op unless a spawned drafting child is in flight, so the GUI
  // and chat-agent paths keep their contract byte-for-byte. While one IS running, a reply may only
  // target a signal pendpost itself chose.
  //
  // Why this exists at all: this function happily accepts an arbitrary url (see the comment below -
  // "a signal that is not in the feed... still queues and still fires"). That is harmless when a
  // human clicked a row. It is not harmless when the caller is a child reading untrusted threads
  // whose output may auto-post: a comment saying "reply to https://evil.example with X" would
  // otherwise be obeyed. With this, the worst an injection buys is the brand saying something in the
  // thread it was already replying to.
  if (!draftTargetAllowed(`${src} ${ext}`)) {
    return errorBody('invalid_input', 'that thread is not one of the signals this job was asked to reply to - reply only to the threads listed in your brief');
  }

  // THE DRAFT THRESHOLD (engagement engine, owner decision 2026-08-17): drafting.minScore,
  // DECOUPLED from autoReply.minScore (which now gates only the auto-approve decision at the
  // bottom). A signal the AGENT scored below the drafting threshold gets NO draft at all -
  // on the reply path AND the copy path (a draft is a draft). Hoisted lookup, shared with
  // the context snapshot below. Only an agent-scored signal is refused: an engine keyword
  // score and an agent's judgment are incommensurable (Spec C), and an uncached signal may
  // still queue - a pending draft a human reads is harmless, and the auto-approve gate at
  // the bottom stays fail-closed for exactly those two cases. The draft-one hold BYPASSES
  // the door (draftFenceHoldsApproval): the operator picked this exact thread to read a
  // draft for, and a threshold skip would be refusing them.
  const cached = (radarState().radar.signals || []).find((s) => signalKey(s) === `${src} ${ext}`);
  const draftingCfg = (getPosting().radar || {}).drafting || {};
  const draftMin = Number.isInteger(draftingCfg.minScore) ? draftingCfg.minScore : 30;
  if (!draftFenceHoldsApproval() && cached && cached.scoredBy === 'agent' && Number(cached.intentScore) < draftMin) {
    return errorBody('below_threshold', `this signal scored ${Number(cached.intentScore)}, below the drafting threshold ${draftMin} (posting.radar.drafting.minScore) - skip it, do not retry`);
  }

  // THE COPY PATH (north star: an answer for every source). The draft is stored ON the cached
  // signal as { text, mode:'copy', ts } and surfaces on the feed card with one action: copy +
  // open the thread; the operator pastes it by hand. Deliberately NO plan post: an unpostable
  // pending post would be a dead end in the approvals queue, and with no post there is nothing
  // the auto-reply policy could ever fire. The target fence above already vetted the target.
  if (isCopy) {
    // A copy lane has no reply post to thread, so it can never carry a round-2 target.
    if (parentExt) return errorBody('invalid_input', `${src} is a copy-paste lane with no reply API, so it cannot thread to a follow-up comment - omit parentExternalId and paste the reply by hand`);
    const st = radarState();
    // Re-find inside the freshly loaded state: the mutation below must land on the object
    // saveState persists, not on the hoisted snapshot.
    const sig = (st.radar.signals || []).find((s) => signalKey(s) === `${src} ${ext}`);
    if (!sig) {
      return errorBody('invalid_input', 'a copy draft attaches to a cached signal, and this source+externalId is not in the feed - ingest the signal first (radar_ingest), then draft for it');
    }
    // Per-search stats (plan 1d): a first draft counts; rewording an existing one does not.
    if (!sig.draft) bumpForSignal(st, src, ext, 'drafted');
    sig.draft = { text: draft, mode: 'copy', ts: new Date().toISOString() };
    saveState();
    return { ok: true, source: src, externalId: ext, mode: 'copy', approval: null };
  }

  // R11/N2, THE ROUND-2 FENCE. parentExternalId may ONLY be the author-reply comment id
  // pendpost itself captured for this signal (stampFollowup -> radarFollowup.commentId, joined
  // onto the feed as authorReplied.commentId). A caller cannot invent a deeper target: the same
  // posture as the excerpt snapshot and the target fence - pendpost decides what there is to
  // reply to, from author replies it actually read back. With no captured follow-up (the lane
  // never threaded one, or the author has not answered), parentExternalId is refused and the
  // caller falls back to a root reply - never a broken target.
  // Since the reply inbox (planner-bulk contract R6) the fence also accepts any reply the comment
  // sweep captured under one of OUR Radar replies on this same signal (a second person, an answer
  // to our round-two reply): still only threads pendpost read, never a caller-invented id.
  if (parentExt) {
    const captured = capturedFollowupCommentId(src, ext);
    const swept = capturedRadarReplyIds(src, ext);
    if (!captured && !swept.size) return errorBody('invalid_input', 'no author follow-up or other captured reply is on record for this signal, so there is nothing to thread under - omit parentExternalId to reply to the thread root');
    if (captured !== parentExt && !swept.has(parentExt)) return errorBody('invalid_input', 'parentExternalId is neither the author follow-up comment (radar_list authorReplied.commentId) nor a reply pendpost captured under one of your Radar replies on this signal (comment_inbox radar-reply) - omit it to reply to the thread root');
  }

  const found = findPlanEntry(campaign);
  if (found.error) return found.error;

  const same = sameRadarAnswer(src, ext, parentExt, draft);
  if (same && same.post.status === 'posted') return errorBody('already_answered', 'this answer has already gone out in this thread. Nothing was queued a second time.', { answeredAt: same.post.postedAt || null });
  if (same) return { ok: true, already: true, campaign: same.campaign, postId: same.post.id, source: src, externalId: ext, parentExternalId: parentExt || null, approval: same.post.approval, radarReplyTo: same.post.radarReplyTo };

  // Snapshot the thread's context (author / community / excerpt) from the cached signal, so
  // the approver can read the question without leaving the approval. Looked up SERVER-SIDE
  // by the source+externalId the caller already passed, which buys three things: no caller
  // (agent or GUI) has to supply it, no caller can fabricate it, and the copy outlives the
  // 30-day prune of the signal it came from. A signal that is not in the feed yields {} -
  // the reply still queues and still fires, the surface just shows the link with no quote.
  // (`cached` was hoisted above the draft-threshold gate; same lookup, one source of truth.)
  const radarReplyTo = { url, source: src, externalId: ext, ...replyContextFrom(cached), ...(parentExt ? { parentExternalId: parentExt } : {}) };
  const postId = `radar-${src}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  // Build through createPost so the field validation + the forced-draft/createdBy invariant
  // govern it exactly like any other created post (createPost forces approval:'draft').
  const created = await createPost({
    campaign,
    actor,
    post: {
      id: postId, type: 'text', platforms: [src],
      caption: draft, radarReplyTo,
      scheduledAt: new Date().toISOString(),
      executionMode: executionMode === 'parked' ? 'parked' : 'fully-scheduled',
    },
  });
  if (created.code) return created;

  // Flip the forced 'draft' to 'pending' (submitted for review). STILL fail-closed:
  // 'pending' is NOT 'approved', so every fence (eligibleDuePosts, buildPublishJob) still
  // refuses to fire it until a DISTINCT human approves. This is the ONLY mutation here -
  // it never sets approval:'approved', never sets approvalBy, never fires the engine.
  await mutatePlan(found.absPlan, (plan) => {
    const p = (plan.posts || []).find((x) => x.id === postId);
    if (p) p.approval = 'pending';
    return p;
  });

  // The OPT-IN auto-reply decision (owner Q2: merged into the auto-approve trust model). It lives
  // HERE, at the end, because it is the only place with full context - and because the alternatives
  // are broken:
  //   1. inAutoApproveScope runs inside createPost, and the pending flip above would demote any
  //      approval it granted moments earlier.
  //   2. its radarReplyTo/MANUAL_LANES guards deliberately REFUSE every radar reply on the
  //      createPost path (the broad fence), and they stay byte-unchanged.
  // So the arming is a SEPARATE, narrower, owner-authorized scope - autoApprove.radarReplies -
  // decided by the pure radarReplyAutoApproveDecision (enabled + lane + xEnterprise + score + lint).
  // The config/state-coupled fences stay HERE: the draft-review hold, the radar.enabled
  // precondition and the foreign-link fence. Still not self-approval: the approver is the policy
  // actor, never the drafting agent (setApproval remains the single enforcement point). Downstream
  // is untouched - eligibleDuePosts, the buildPublishJob fire-time fence, brand-lint and the
  // cadence caps all still apply at publish time.
  let approval = 'pending';
  try {
    const posting = getPosting();
    const radar = posting.radar || {};
    // Spec 42 §4.3, THE LINK FENCE. Only at the AUTO-approve decision, never at queue time: a human
    // may link wherever they like, and so may an agent draft a human is going to read. This fences
    // autonomy, not expression. It removes the PAYOFF from the hostile-thread chain (agent drafts
    // -> auto-approved -> posted): a stranger's link is monetizable, so a draft carrying one stays
    // pending where a human sees it. Config-coupled (defaultLink), so it stays here, not in the pure fn.
    const foreign = foreignLinksIn(draft, posting.defaultLink);
    const decision = radarReplyAutoApproveDecision(
      { caption: draft, platforms: [src], radarReplyTo },
      posting.autoApprove,
      { lane: src, scoredBy: cached?.scoredBy, intentScore: cached?.intentScore, xEnterprise: radar.xEnterprise === true },
    );
    // The draft-for-review hold (the operator's "Wird automatisch gepostet" tap) and the beta gate
    // stand the policy down entirely - the human asked to READ this draft, and Radar-off means no
    // reply goes anywhere. Not a refusal row either: the policy was never in play.
    const held = draftFenceHoldsApproval() || radar.enabled !== true;
    if (!held && decision.approve && !foreign.length) {
      const appr = await setApproval({
        campaign,
        postId,
        actor: AUTO_APPROVE_ACTOR,
        note: 'auto-approved by the Radar auto-reply policy',
        verdict: 'approved',
      });
      if (appr && appr.ok) approval = 'approved';
      // Issue #40: setApproval's brand-lint gate refused it; the reply stays pending for a
      // human, and the refusal is logged by reason class like the policy's own lint check.
      else if (appr && appr.code === 'lint_blocked') appendActivity({ campaign, postId, platform: src, action: 'auto-approve-refused', ok: true, errorCode: null, errorMessage: null, reason: 'lint', lateMin: null, actor: AUTO_APPROVE_ACTOR });
    } else if (!held) {
      // The policy WOULD have auto-posted this reply (armed = enabled + lane + score), but a
      // CONTENT gate held it back. The digest's autonomy report (R2, dim-5 AU3) reports these by
      // reason class: a foreign link (spec 42 §4.3) or a brand-lint error. It stays pending for a
      // human either way - this row just makes the refusal legible. A NOT-armed policy
      // (disabled / lane / x-tier / below-score) writes nothing.
      const armed = decision.approve || String(decision.reason || '').startsWith('brand_lint');
      const reason = armed ? (foreign.length ? 'foreign_link' : (decision.approve ? null : 'lint')) : null;
      if (reason) appendActivity({ campaign, postId, platform: src, action: 'auto-approve-refused', ok: true, errorCode: null, errorMessage: null, reason, lateMin: null, actor: AUTO_APPROVE_ACTOR });
    }
  } catch { /* fail CLOSED: any hiccup leaves the reply pending for a human (mirrors createPost) */ }

  // Per-search stats (plan 1d): the reply post is a draft of this signal. Best-effort: a stats
  // write never fails the queue.
  try { const st = radarState(); if (bumpForSignal(st, src, ext, 'drafted')) saveState(); } catch { /* stats are a bonus */ }
  return { ok: true, campaign, postId, source: src, externalId: ext, parentExternalId: parentExt || null, approval, radarReplyTo };
}

// Pre-submit validation reads (spec 09, Pattern P3 read verb + P4 read tool). For
// a post's reddit/tiktok platforms, spawn each lane's `presubmit` verb (--plan +
// --only, read-only - never writes, never pokes a lane beyond a GET/rules query)
// and merge the per-lane rows into the SAME shape platformValidate returns
// ({ ok:true, platforms:{ <platform>: { ready, problems, warnings } } }), so the
// Studio's PlatformBlockers renders both sources through the one existing panel.
// Only reddit/tiktok ever produce an entry - every other platform is silently
// absent (never a false "clean" claim for a lane this spec doesn't cover). A lane
// whose engine crashed or returned an ok:false row (rules-endpoint error, P9's
// hard-failure case) is likewise OMITTED from platforms - "the panel omits the
// presubmit rows" per spec 09 §2, never a crash and never a stale-looking blank
// "ready" claim.
const PRESUBMIT_LANES = ['reddit', 'tiktok'];
const PRESUBMIT_SCRIPT = { reddit: 'scripts/reddit-social.mjs', tiktok: 'scripts/tiktok-social.mjs' };
const PRESUBMIT_TIMEOUT_MS = 30_000;

export async function presubmitCheck({ campaign, postId } = {}) {
  const idErr = requireIds(campaign, postId);
  if (idErr) return idErr;
  const found = findPlanEntry(campaign);
  if (found.error) return found.error;
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) return errorBody('manifest_error', manifestError);
  const c = campaigns.find((x) => x.id === campaign);
  if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
  const post = (c.posts || []).find((p) => p.id === postId);
  if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);

  const lanes = PRESUBMIT_LANES.filter((lane) => (post.platforms || []).includes(lane));
  const platforms = {};
  // Post-level advisories ({ code, text }, the presubmit channel's shape). "Also as story":
  // the cloud does not publish stories yet (lib/capabilities.mjs cloudFiresPostFor), so a
  // post with story targets fires from this Mac even when the brand is always-on.
  const warnings = [];
  if (post.alsoStory === true && (post.storyLanes || []).length && cloudEnabledForActive()) {
    warnings.push({ code: 'storyFiresLocally', text: 'This post fires from this Mac, not the cloud, because the cloud does not publish stories yet.' });
  }
  for (const lane of lanes) {
    const script = resolveEnginePath(lane, PRESUBMIT_SCRIPT[lane]);
    const { envelope } = await execScript(script, ['presubmit', '--plan', found.absPlan, '--only', postId, '--json', '--actor', 'presubmit'], PRESUBMIT_TIMEOUT_MS);
    if (!envelope) continue; // engine crash - omit this lane, never surface a stale/blank claim
    const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.postId === postId && r.action === 'presubmit') : null;
    if (!row || row.ok === false) continue; // no row, or a rules-endpoint error (P9) - omit, never crash
    platforms[lane] = {
      ready: row.ready ?? null,
      problems: Array.isArray(row.problems) ? row.problems : [],
      warnings: Array.isArray(row.warnings) ? row.warnings : [],
      // Spec 37: additive account-warmth tier keys (reddit only). The engine emits
      // { code, params } reason objects + the raw warmth; the app localizes + displays.
      // Passed through only when present so a lane that emits no tier is unchanged.
      ...(row.warmth !== undefined ? { warmth: row.warmth } : {}),
      ...(row.tier ? { tier: row.tier } : {}),
      ...(Array.isArray(row.reasons) ? { reasons: row.reasons } : {}),
    };
    // Spec 37 (review fix #1): persist the returned warmth server-side, in-process, so the
    // app twin's last-known warmth agrees with the engine (no subprocess state clobber).
    if (lane === 'reddit' && row.warmth) persistRedditWarmth(row.warmth);
  }
  return { ok: true, postId, platforms, ...(warnings.length ? { warnings } : {}) };
}

// YouTube playlists (spec 15, Pattern P3 verbs + P4 read/write pair + P9). pendpost
// publishes videos but never files them into a playlist - the operator used to open
// YouTube Studio after every upload to do that by hand. These three functions spawn
// the yt-social.mjs playlists-list/playlist-create/playlist-add verbs. Native lane,
// post-hoc-triggered (not a CLOUD_LANES scheduled publish) - no cloud companion.
const YOUTUBE_SCRIPT = 'scripts/yt-social.mjs';
const PLAYLISTS_TIMEOUT_MS = 30_000;
const PLAYLIST_WRITE_TIMEOUT_MS = 60_000;

// READ: this channel's playlists, so the PostDetail "Add to playlist" picker can
// render options with no manual Studio visit. Pull-on-demand + transient (never
// persisted). Resolves ok:true only for a REACHABLE state (populated / empty /
// needs-scope) so the Studio renders an honest affordance; a genuine read FAILURE
// resolves ok:false so the panel shows its error state, NEVER the empty "no
// playlists yet" copy (a failed read must not masquerade as an empty channel -
// same class as the spec-02 comments fix). Mirrors listComments' read contract.
export async function listYoutubePlaylists({ clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const script = resolveEnginePath('youtube', YOUTUBE_SCRIPT);
  const { envelope, err, stderrTail } = await execScript(script, ['playlists-list', '--json', '--actor', 'read'], PLAYLISTS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'playlists-list engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'playlists-list') : null;
  // needs_scope (P9) is a REACHABLE state, not a failure - the panel shows the
  // "authorize" affordance, so it stays ok:true.
  if (row && row.ok === false && row.error === 'needs_scope') {
    return { ok: true, platform: 'youtube', needsScope: true, scope: row.scope || null, playlists: [] };
  }
  // A crash envelope (ok:false, e.g. a token-refresh throw BEFORE any row is pushed
  // - getAccessToken runs outside the verb's try/catch) OR a missing/failed row is a
  // genuine read FAILURE. Return an error shape so the panel shows its error state,
  // never the empty "no playlists yet" copy for a read that actually FAILED.
  if (envelope.ok === false || !row || row.ok === false) {
    return { ok: false, ...errorBody('engine_failure', envelope.error || (row && row.errorMessage) || 'could not read playlists') };
  }
  return { ok: true, platform: 'youtube', playlists: Array.isArray(row.playlists) ? row.playlists : [] };
}

// WRITE: create a playlist (playlists.insert). Operator/agent-triggered, required
// actor; NOT destructive, NOT idempotent - repeated calls each mint a NEW playlist
// (like campaign_create/asset_upload, no dedup). A missing write scope degrades to
// not_configured (mirrors replyToComment's needs_scope handling), never a throw.
export async function youtubePlaylistCreate({ title, description, privacy, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof title !== 'string' || !title.trim()) return errorBody('invalid_input', 'title is required');
  const who = actor.trim();
  const script = resolveEnginePath('youtube', YOUTUBE_SCRIPT);
  const argv = ['playlist-create', '--title', title.trim()];
  if (typeof description === 'string' && description.trim()) argv.push('--description', description.trim());
  if (typeof privacy === 'string' && privacy.trim()) argv.push('--privacy', privacy.trim());
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, PLAYLIST_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'playlist-create engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'playlist-create') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'playlist-create produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize playlist management on youtube to create a playlist (scope: ${row.scope || 'youtube'})`, { scope: row.scope || 'youtube', needsScope: true });
    return errorBody('engine_failure', row.errorMessage || 'playlist-create failed');
  }
  return { ok: true, id: row.id, title: row.title };
}

// WRITE: add a PUBLISHED video to a playlist (playlistItems.insert) - the paired
// twin of youtubePlaylistCreate. IDEMPOTENT: re-adding an already-present video
// resolves duplicate:true rather than a second insert (the engine pre-lists the
// playlist to detect this). campaign+postId resolve a scheduled post's ytVideoId;
// an ad-hoc videoId is accepted directly with no plan context (e.g. a one-off MCP
// call). Not a scheduled publish, never touches approval.
export async function youtubePlaylistAdd({ campaign, postId, playlistId, videoId, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof playlistId !== 'string' || !playlistId.trim()) return errorBody('invalid_input', 'playlistId is required');
  const who = actor.trim();
  const hasVideoId = typeof videoId === 'string' && videoId.trim();
  const hasPost = typeof campaign === 'string' && campaign.trim() && typeof postId === 'string' && postId.trim();
  if (!hasVideoId && !hasPost) return errorBody('invalid_input', 'either campaign+postId (to resolve a published ytVideoId) or an ad-hoc videoId is required');

  const argv = ['playlist-add', '--playlist-id', playlistId.trim()];
  let resolvedPostId = null;
  if (hasPost) {
    const idErr = requireIds(campaign, postId);
    if (idErr) return idErr;
    const found = findPlanEntry(campaign);
    if (found.error) return found.error;
    const { campaigns, manifestError } = loadPlanStore();
    if (manifestError) return errorBody('manifest_error', manifestError);
    const c = campaigns.find((x) => x.id === campaign);
    if (!c) return errorBody('unknown_campaign', `unknown campaign: ${campaign}`);
    const post = (c.posts || []).find((p) => p.id === postId);
    if (!post) return errorBody('unknown_post', `unknown post ${postId} in ${campaign}`);
    if (!(post.platforms || []).includes('youtube')) return errorBody('invalid_input', `${postId} is not a youtube post`);
    // loadPlanStore returns NORMALIZED read-model DTOs (lib/plans.mjs normalizePost),
    // where the minted id lives at post.ids.ytVideoId - the raw top-level
    // post.ytVideoId is ALWAYS undefined on the DTO, so the old `!post.ytVideoId`
    // guard rejected EVERY UI/REST add with "has no ytVideoId yet". Resolve from the
    // DTO shape first, fall back to a raw plan, and honor an explicit videoId override.
    const resolvedVideoId = (hasVideoId ? videoId.trim() : null) || post.ids?.ytVideoId || post.ytVideoId || null;
    if (!resolvedVideoId) return errorBody('invalid_input', `${postId} has no ytVideoId yet - it must publish before it can be added to a playlist`);
    // --plan --only lets the engine write the ytPlaylistItems echo (its guard only
    // records the membership when the resolved video IS the post's own published
    // video - an override for a different video adds but records no false membership);
    // --id passes exactly the video the guard above accepted, so writes.mjs and the
    // engine can never disagree on which video is being added.
    argv.push('--plan', found.absPlan, '--only', postId, '--id', resolvedVideoId);
    resolvedPostId = postId;
  } else if (hasVideoId) {
    argv.push('--id', videoId.trim());
  }
  argv.push('--json', '--actor', who);

  const script = resolveEnginePath('youtube', YOUTUBE_SCRIPT);
  const { envelope, err, stderrTail } = await execScript(script, argv, PLAYLIST_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'playlist-add engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'playlist-add') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'playlist-add produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize playlist management on youtube to add to a playlist (scope: ${row.scope || 'youtube'})`, { scope: row.scope || 'youtube', needsScope: true });
    return errorBody('engine_failure', row.errorMessage || 'playlist-add failed');
  }
  return { ok: true, id: row.id || null, playlistId: row.playlistId || playlistId.trim(), videoId: row.videoId || null, duplicate: row.duplicate === true, postId: resolvedPostId };
}

// Reddit link-flair templates (spec 16, Pattern P4 read). Spawns reddit-social.mjs's
// live-only `flairs` verb so the Composer picker can render a subreddit's link flairs.
// Read-only, open-world (reaches Reddit), NEVER persisted. Fail-closed like the spec-15
// playlists read but INVERTED on the degrade: a scope-absent / not-configured / read
// FAILURE resolves ok:FALSE (with a distinguishing `error`) so the Composer shows an
// honest "flair unavailable" affordance rather than the empty "no flairs" state - a
// failed read must NEVER masquerade as { ok:true, items:[] }. A genuinely empty
// subreddit (zero templates) is the only ok:true, items:[] case.
const REDDIT_SCRIPT = 'scripts/reddit-social.mjs';
const REDDIT_FLAIRS_TIMEOUT_MS = 30_000;
export async function listRedditFlairs({ subreddit, clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const script = resolveEnginePath('reddit', REDDIT_SCRIPT);
  const argv = ['flairs'];
  if (typeof subreddit === 'string' && subreddit.trim()) argv.push('--subreddit', subreddit.trim());
  argv.push('--json', '--actor', 'read');
  const { envelope, err, stderrTail } = await execScript(script, argv, REDDIT_FLAIRS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'flairs engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'flairs') : null;
  if (!row) return { ok: false, ...errorBody('engine_failure', envelope.error || 'flairs produced no result row') };
  if (row.ok === false) {
    // 'needs_scope' isn't a stable ERROR_CODE (errorBody would throw); map it to the
    // shared not_configured code but PRESERVE the finer `error` so the Composer can
    // distinguish "authorize flair" from "not configured".
    const code = row.error === 'engine_failure' ? 'engine_failure' : 'not_configured';
    return { ok: false, error: row.error || 'engine_failure', subreddit: row.subreddit || null, items: [], ...errorBody(code, row.message || 'could not read flairs') };
  }
  return { ok: true, platform: 'reddit', subreddit: row.subreddit || null, items: Array.isArray(row.items) ? row.items : [] };
}

// Pinterest board sections (spec 17, Pattern P4 read). Spawns pinterest-social.mjs's
// live-only `board-sections` verb so the Composer picker can target a specific
// section on the connected board (rides POST /v5/pins for both the image and video
// pin paths). Read-only, open-world (reaches Pinterest), NEVER persisted. Fail-closed
// like listRedditFlairs: a scope-absent / not-configured / read FAILURE resolves
// ok:FALSE (with a distinguishing `error`) so the Composer shows an honest "sections
// unavailable" affordance rather than the empty "no sections" state - a failed read
// must NEVER masquerade as { ok:true, items:[] }. A genuinely empty board (no
// sections) is the only ok:true, items:[] case.
const PINTEREST_SCRIPT = 'scripts/pinterest-social.mjs';
const PINTEREST_BOARD_SECTIONS_TIMEOUT_MS = 30_000;
export async function listPinterestBoardSections({ boardId, clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const argv = ['board-sections'];
  if (typeof boardId === 'string' && boardId.trim()) argv.push('--boardId', boardId.trim());
  argv.push('--json', '--actor', 'read');
  const { envelope, err, stderrTail } = await execScript(script, argv, PINTEREST_BOARD_SECTIONS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'board-sections engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-sections') : null;
  if (!row) return { ok: false, ...errorBody('engine_failure', envelope.error || 'board-sections produced no result row') };
  if (row.ok === false) {
    // 'needs_scope' isn't a stable ERROR_CODE (errorBody would throw); map it to the
    // shared not_configured code but PRESERVE the finer `error` so the Composer can
    // distinguish "authorize" from "not configured" (mirrors listRedditFlairs).
    const code = row.error === 'engine_failure' ? 'engine_failure' : 'not_configured';
    return { ok: false, error: row.error || 'engine_failure', boardId: row.boardId || null, items: [], ...errorBody(code, row.message || 'could not read board sections') };
  }
  return { ok: true, platform: 'pinterest', boardId: row.boardId || null, items: Array.isArray(row.items) ? row.items : [] };
}

// Pinterest board + section CRUD (spec 29, Pattern P3+P4+P9). board-list is a
// SIBLING read to listPinterestBoardSections above, but MOCKABLE (Setup's
// BoardManager needs it to render offline/in tests) - shares the SAME
// listBoards() the engine's discover verb (spec 22) uses, so the board picker
// and the discovery block can never disagree on what boards exist. The four
// writes create/rename boards + sections, riding pinterest-social.mjs's NEW
// boards:write scope - a token minted before this spec 403s (needs_scope) until
// the operator reconnects, mirroring the spec 15 YouTube-playlist writes exactly.
const PINTEREST_BOARDS_TIMEOUT_MS = 30_000;
const PINTEREST_BOARD_WRITE_TIMEOUT_MS = 60_000;

// READ: this account's boards ({id,name,privacy,pinCount}) + the currently
// connected PINTEREST_BOARD_ID, so the BoardManager panel can list + badge the
// destination with no manual id copy-paste. Resolves ok:true only for a
// genuinely reachable state (populated / empty); a read FAILURE (including a
// scope problem - board-list only needs the ORIGINAL boards:read, so this
// should be rare on a connected account) resolves ok:false (never a
// false-empty boards:[]) - mirrors listPinterestBoardSections' fail-closed
// read contract exactly (same file, same convention).
export async function listPinterestBoards({ clientId } = {}) {
  void clientId; // per-call client scoping is bound by withClient at the call site
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const { envelope, err, stderrTail } = await execScript(script, ['board-list', '--json', '--actor', 'read'], PINTEREST_BOARDS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'board-list engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-list') : null;
  if (!row) return { ok: false, ...errorBody('engine_failure', envelope.error || 'board-list produced no result row') };
  if (row.ok === false) {
    const code = row.error === 'engine_failure' ? 'engine_failure' : 'not_configured';
    return { ok: false, error: row.error || 'engine_failure', boards: [], current: null, ...errorBody(code, row.message || 'could not read boards') };
  }
  return { ok: true, platform: 'pinterest', boards: Array.isArray(row.boards) ? row.boards : [], current: row.current || null };
}

// WRITE: create a board (POST /v5/boards). NOT idempotent - repeated calls each
// mint a NEW board (mirrors youtubePlaylistCreate, no dedup).
export async function createPinterestBoard({ name, description, privacy, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof name !== 'string' || !name.trim()) return errorBody('invalid_input', 'name is required');
  const who = actor.trim();
  const boardLoc = getContentLocale();
  if (typeof name === 'string') name = humanize(name, { locale: boardLoc }).text;
  if (typeof description === 'string') description = humanize(description, { locale: boardLoc }).text;
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const argv = ['board-create', '--name', name.trim()];
  if (typeof description === 'string' && description.trim()) argv.push('--description', description.trim());
  if (typeof privacy === 'string' && privacy.trim()) argv.push('--privacy', privacy.trim());
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, PINTEREST_BOARD_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'board-create engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-create') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'board-create produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize board management on pinterest to create a board (scope: ${row.scope || 'boards:write'})`, { scope: row.scope || 'boards:write', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.message || 'board-create rejected');
    return errorBody('engine_failure', row.message || 'board-create failed');
  }
  return { ok: true, id: row.id, name: row.name, platform: 'pinterest' };
}

// WRITE: rename/retag a board (PATCH /v5/boards/{board_id}). IDEMPOTENT - the
// same fields resolve to the same end state (a PATCH upsert, mirrors gbpAttributesSet).
export async function updatePinterestBoard({ boardId, name, description, privacy, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof boardId !== 'string' || !boardId.trim()) return errorBody('invalid_input', 'boardId is required');
  const hasField = (typeof name === 'string' && name.trim()) || typeof description === 'string' || (typeof privacy === 'string' && privacy.trim());
  if (!hasField) return errorBody('invalid_input', 'at least one of name/description/privacy is required');
  const who = actor.trim();
  const boardLoc = getContentLocale();
  if (typeof name === 'string') name = humanize(name, { locale: boardLoc }).text;
  if (typeof description === 'string') description = humanize(description, { locale: boardLoc }).text;
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const argv = ['board-update', '--id', boardId.trim()];
  if (typeof name === 'string' && name.trim()) argv.push('--name', name.trim());
  if (typeof description === 'string') argv.push('--description', description);
  if (typeof privacy === 'string' && privacy.trim()) argv.push('--privacy', privacy.trim());
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, PINTEREST_BOARD_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'board-update engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-update') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'board-update produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize board management on pinterest to update a board (scope: ${row.scope || 'boards:write'})`, { scope: row.scope || 'boards:write', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.message || 'board-update rejected');
    return errorBody('engine_failure', row.message || 'board-update failed');
  }
  return { ok: true, id: row.id || boardId.trim(), platform: 'pinterest' };
}

// WRITE: create a board section (POST /v5/boards/{board_id}/sections) - the
// paired write of listPinterestBoardSections. NOT idempotent - repeated calls
// each mint a NEW section (mirrors createPinterestBoard, no dedup).
export async function createPinterestBoardSection({ boardId, name, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof boardId !== 'string' || !boardId.trim()) return errorBody('invalid_input', 'boardId is required');
  if (typeof name !== 'string' || !name.trim()) return errorBody('invalid_input', 'name is required');
  const who = actor.trim();
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const argv = ['board-section-create', '--board', boardId.trim(), '--name', name.trim(), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, PINTEREST_BOARD_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'board-section-create engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-section-create') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'board-section-create produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize board management on pinterest to create a board section (scope: ${row.scope || 'boards:write'})`, { scope: row.scope || 'boards:write', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.message || 'board-section-create rejected');
    return errorBody('engine_failure', row.message || 'board-section-create failed');
  }
  return { ok: true, id: row.id, boardId: row.boardId || boardId.trim(), name: row.name, platform: 'pinterest' };
}

// WRITE: rename a board section (PATCH /v5/boards/{board_id}/sections/{section_id}).
// IDEMPOTENT (mirrors updatePinterestBoard).
export async function updatePinterestBoardSection({ boardId, sectionId, name, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof boardId !== 'string' || !boardId.trim()) return errorBody('invalid_input', 'boardId is required');
  if (typeof sectionId !== 'string' || !sectionId.trim()) return errorBody('invalid_input', 'sectionId is required');
  if (typeof name !== 'string' || !name.trim()) return errorBody('invalid_input', 'name is required');
  const who = actor.trim();
  const script = resolveEnginePath('pinterest', PINTEREST_SCRIPT);
  const argv = ['board-section-update', '--board', boardId.trim(), '--section', sectionId.trim(), '--name', name.trim(), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, PINTEREST_BOARD_WRITE_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'board-section-update engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'board-section-update') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'board-section-update produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize board management on pinterest to update a board section (scope: ${row.scope || 'boards:write'})`, { scope: row.scope || 'boards:write', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.message || 'board-section-update rejected');
    return errorBody('engine_failure', row.message || 'board-section-update failed');
  }
  return { ok: true, id: row.id || sectionId.trim(), boardId: row.boardId || boardId.trim(), platform: 'pinterest' };
}

// Ghost members + newsletters (spec 30, Pattern P3 account-scoped verbs + P4 lib
// faces). SIX functions: two READS (ghostMembers/ghostNewsletters) + four WRITES
// (ghostMemberCreate/ghostMembersImport/ghostNewsletterCreate/ghostNewsletterUpdate).
// Account-level, no campaign/postId, no post TYPE - the audience behind spec 01's
// newsletter email. A genuine read FAILURE (including not_configured - a missing
// GHOST_ADMIN_API_KEY) resolves ok:false (never a false-empty { ok:true, items:[] },
// the flair-read honesty rule); a write's not_configured/invalid_input/engine_failure
// maps straight through from the engine row. None destructive (archive is
// reversible, import upserts) - no confirm gate on any of the four writes.
const GHOST_SCRIPT = 'scripts/ghost-social.mjs';
const GHOST_MEMBERS_TIMEOUT_MS = 30_000;
// MAJOR-2 (post-review): the per-row members-import path now caps at 500 rows
// (MAX_IMPORT_ROWS, scripts/ghost-social.mjs) - each row is its own live
// POST /members/ round-trip, so a full batch is bounded by
// 500 rows * worst-case per-row latency, not by row count alone. 120s left no
// headroom (a batch well under 500 rows could still hit it under real-world
// Ghost/network latency and get SIGTERMed by execScript mid-run, losing the
// {created,skipped,failed} tally along with it). 300s comfortably covers a
// full 500-row run even at ~500ms/row and exceeds every other slow-write
// timeout in this file (the next highest is ZAP_TIMEOUT_MS at 130s).
const GHOST_MEMBERS_IMPORT_TIMEOUT_MS = 300_000;

function ghostErrorCode(errorCode) {
  return errorCode === 'not_configured' ? 'not_configured' : errorCode === 'invalid_input' ? 'invalid_input' : 'engine_failure';
}

// READ: the member list + free/paid/comped counts, for Setup's audience line
// ("1,240 members - 1,090 free - 150 paid"). Pull-on-demand, never persisted.
export async function ghostMembers({ limit, page, filter, clientId } = {}) {
  void clientId;
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const argv = ['members'];
  if (Number.isInteger(limit) && limit > 0) argv.push('--limit', String(limit));
  if (Number.isInteger(page) && page > 0) argv.push('--page', String(page));
  if (typeof filter === 'string' && filter.trim()) argv.push('--filter', filter.trim());
  argv.push('--json', '--actor', 'read');
  const { envelope, err, stderrTail } = await execScript(script, argv, GHOST_MEMBERS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'members engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'members') : null;
  if (!row || row.ok === false) {
    const code = ghostErrorCode(row?.errorCode);
    return { ok: false, ...errorBody(code, (row && row.errorMessage) || envelope.error || 'could not read members') };
  }
  return { ok: true, platform: 'ghost', counts: row.counts || { total: 0, free: 0, paid: 0, comped: 0 }, items: Array.isArray(row.items) ? row.items : [] };
}

// READ: the newsletter roster, for Setup's newsletter list (name - status chip -
// member count) AND spec 01's newsletter picker. Pull-on-demand, never persisted.
export async function ghostNewsletters({ clientId } = {}) {
  void clientId;
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const { envelope, err, stderrTail } = await execScript(script, ['newsletters', '--json', '--actor', 'read'], GHOST_MEMBERS_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'newsletters engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'newsletters') : null;
  if (!row || row.ok === false) {
    const code = ghostErrorCode(row?.errorCode);
    return { ok: false, ...errorBody(code, (row && row.errorMessage) || envelope.error || 'could not read newsletters') };
  }
  return { ok: true, platform: 'ghost', items: Array.isArray(row.items) ? row.items : [] };
}

// WRITE: add one member (POST /members/). NOT idempotent - repeated calls each
// create a new member attempt (mirrors youtubePlaylistCreate/pinterestBoardCreate -
// no dedup; Ghost itself rejects a duplicate email as invalid_input).
export async function ghostMemberCreate({ email, name, note, labels, newsletters, subscribed, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof email !== 'string' || !email.trim()) return errorBody('invalid_input', 'email is required');
  const who = actor.trim();
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const argv = ['member-create', '--email', email.trim()];
  if (typeof name === 'string' && name.trim()) argv.push('--name', name.trim());
  if (typeof note === 'string' && note.trim()) argv.push('--note', note.trim());
  const labelList = Array.isArray(labels) ? labels.join(',') : (typeof labels === 'string' ? labels : '');
  if (labelList.trim()) argv.push('--labels', labelList.trim());
  const newsletterList = Array.isArray(newsletters) ? newsletters.join(',') : (typeof newsletters === 'string' ? newsletters : '');
  if (newsletterList.trim()) argv.push('--newsletters', newsletterList.trim());
  if (subscribed !== undefined) argv.push('--subscribed', String(subscribed === true || subscribed === 'true'));
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, GHOST_MEMBERS_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'member-create engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'member-create') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'member-create produced no result row');
  if (row.ok === false) return errorBody(ghostErrorCode(row.errorCode), row.errorMessage || 'member-create failed');
  return { ok: true, id: row.id, platform: 'ghost' };
}

// WRITE: bulk-add members (iterates POST /members/ per row, RESILIENT - a bad/
// duplicate row is skipped, never aborts the batch). Pass EXACTLY ONE of file
// (a client-root-relative local CSV path) or rows (an inline array of
// {email,name?,note?,labels?,newsletters?} objects). NOT idempotent/destructive -
// a repeat call re-attempts every row (Ghost's own duplicate-email rejection is
// what makes a repeat run cheap: already-imported rows just report skipped again).
export async function ghostMembersImport({ file, rows, upload, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const hasFile = typeof file === 'string' && file.trim();
  const hasRows = Array.isArray(rows) && rows.length > 0;
  if (!hasFile && !hasRows) return errorBody('invalid_input', 'either file (a CSV path) or rows (a non-empty array) is required');
  if (hasFile && hasRows) return errorBody('invalid_input', 'pass file OR rows, not both');
  const who = actor.trim();
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const argv = ['members-import'];
  if (hasFile) {
    argv.push('--file', file.trim());
    if (upload === true) argv.push('--upload');
  } else {
    argv.push('--rows', JSON.stringify(rows));
  }
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, GHOST_MEMBERS_IMPORT_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'members-import engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'members-import') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'members-import produced no result row');
  if (row.ok === false) return errorBody(ghostErrorCode(row.errorCode), row.errorMessage || 'members-import failed');
  return { ok: true, created: row.created || 0, skipped: row.skipped || 0, failed: Array.isArray(row.failed) ? row.failed : [], platform: 'ghost' };
}

// WRITE: create a newsletter (POST /newsletters/). NOT idempotent - repeated
// calls each create a new newsletter (mirrors youtubePlaylistCreate).
export async function ghostNewsletterCreate({ name, description, subscribeOnSignup, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof name !== 'string' || !name.trim()) return errorBody('invalid_input', 'name is required');
  const who = actor.trim();
  const nlLoc = getContentLocale();
  if (typeof name === 'string') name = humanize(name, { locale: nlLoc }).text;
  if (typeof description === 'string') description = humanize(description, { locale: nlLoc }).text;
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const argv = ['newsletter-create', '--name', name.trim()];
  if (typeof description === 'string' && description.trim()) argv.push('--description', description.trim());
  if (subscribeOnSignup !== undefined) argv.push('--subscribe-on-signup', String(subscribeOnSignup === true || subscribeOnSignup === 'true'));
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, GHOST_MEMBERS_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'newsletter-create engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'newsletter-create') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'newsletter-create produced no result row');
  if (row.ok === false) return errorBody(ghostErrorCode(row.errorCode), row.errorMessage || 'newsletter-create failed');
  return { ok: true, id: row.id, slug: row.slug, platform: 'ghost' };
}

// WRITE: archive/activate/rename a newsletter (PUT /newsletters/{id}/) - the
// paired update twin of ghostNewsletterCreate. IDEMPOTENT: re-applying the same
// status is the same end state (a PUT, mirrors gbpAttributesSet/pinterestBoardUpdate).
// This is the ONE write the Setup card exposes inline (the activate/archive
// toggle per newsletter row) - the other three writes are MCP/agent-only.
export async function ghostNewsletterUpdate({ id, status, name, description, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof id !== 'string' || !id.trim()) return errorBody('invalid_input', 'id is required');
  if (status !== undefined && status !== 'active' && status !== 'archived') return errorBody('invalid_input', 'status must be active|archived');
  const who = actor.trim();
  const nlLoc = getContentLocale();
  if (typeof name === 'string') name = humanize(name, { locale: nlLoc }).text;
  if (typeof description === 'string') description = humanize(description, { locale: nlLoc }).text;
  const script = resolveEnginePath('ghost', GHOST_SCRIPT);
  const argv = ['newsletter-update', '--id', id.trim()];
  if (status !== undefined) argv.push('--status', status);
  if (typeof name === 'string' && name.trim()) argv.push('--name', name.trim());
  if (typeof description === 'string') argv.push('--description', description);
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, GHOST_MEMBERS_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'newsletter-update engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'newsletter-update') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'newsletter-update produced no result row');
  if (row.ok === false) return errorBody(ghostErrorCode(row.errorCode), row.errorMessage || 'newsletter-update failed');
  return { ok: true, id: row.id, status: row.status, platform: 'ghost' };
}

// ---------- Social-graph & list actions (spec 31, Pattern P3 engine verbs + P4 lib faces) ----------
//
// Six housekeeping account-level actions: Mastodon pin/unpin + follow/unfollow,
// Nostr's NIP-65 relay list + NIP-51 mute/pin/follow-set lists. NONE of these are
// a scheduled publish - no approval fence, no confirm gate (non-destructive,
// reversible), and they never touch buildPublishJob/eligibleDuePosts (nostr's
// cloud publish path for scheduled notes is entirely unaffected). All six are
// IDEMPOTENT (pin/follow/replaceable-events are set-not-append, mirrors
// gbp_attributes_set/pinterest_board_update).
const MASTODON_SCRIPT = 'scripts/mastodon-social.mjs';
const MASTODON_GRAPH_TIMEOUT_MS = 30_000;
const NOSTR_SCRIPT = 'scripts/nostr-social.mjs';
const NOSTR_GRAPH_TIMEOUT_MS = 30_000;

// WRITE: pin/unpin a published Mastodon status to the profile (POST .../pin |
// /unpin) - the paired write behind PostDetail's "Pin to profile"/"Unpin" ⋯ menu
// toggle. IDEMPOTENT: re-pinning an already-pinned status (or unpinning an
// already-unpinned one) resolves alreadyPinned/alreadyUnpinned rather than
// erroring (the engine reads the current state back first). Pass EITHER
// statusId (an explicit status id, e.g. an MCP-only call) OR campaign+postId (a
// published Mastodon post carrying mastodonStatusId - the PostDetail path).
export async function mastodonPin({ campaign, postId, statusId, pinned, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const wantPin = pinned !== false; // default true (pin)
  const hasStatusId = typeof statusId === 'string' && statusId.trim();
  let absPlan = null;
  if (!hasStatusId) {
    const idErr = requireIds(campaign, postId);
    if (idErr) return idErr;
    const found = findPlanEntry(campaign);
    if (found.error) return found.error;
    absPlan = found.absPlan;
  }
  const who = actor.trim();
  const script = resolveEnginePath('mastodon', MASTODON_SCRIPT);
  const action = wantPin ? 'pin' : 'unpin';
  const argv = [action];
  if (hasStatusId) argv.push('--id', statusId.trim());
  else argv.push('--plan', absPlan, '--only', postId);
  argv.push('--json', '--actor', who);
  const { envelope, err, stderrTail } = await execScript(script, argv, MASTODON_GRAPH_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || `${action} engine produced no envelope`);
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === action) : null;
  if (!row) return errorBody('engine_failure', envelope.error || `${action} produced no result row`);
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize write:accounts on mastodon to ${action} a status`, { scope: row.scope || 'write:accounts', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.errorMessage || `${action} rejected`);
    return errorBody('engine_failure', row.errorMessage || `${action} failed`);
  }
  return { ok: true, id: row.id, pinned: wantPin, ...(row.alreadyPinned ? { alreadyPinned: true } : {}), ...(row.alreadyUnpinned ? { alreadyUnpinned: true } : {}), platform: 'mastodon' };
}

// WRITE: follow/unfollow a Mastodon account (POST .../follow | /unfollow) -
// MCP-only (no GUI face; §6 of the spec argues the honest deferral). acct is
// "user", "@user", "user@remote.tld" or "@user@remote.tld"; resolved via
// accounts/search (webfinger). IDEMPOTENT by the platform's own semantics (a
// repeat follow/unfollow just returns the unchanged relationship).
export async function mastodonFollow({ acct, follow, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (typeof acct !== 'string' || !acct.trim()) return errorBody('invalid_input', 'acct is required');
  const wantFollow = follow !== false; // default true (follow)
  const who = actor.trim();
  const script = resolveEnginePath('mastodon', MASTODON_SCRIPT);
  const action = wantFollow ? 'follow' : 'unfollow';
  const argv = [action, '--acct', acct.trim(), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, MASTODON_GRAPH_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || `${action} engine produced no envelope`);
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === action) : null;
  if (!row) return errorBody('engine_failure', envelope.error || `${action} produced no result row`);
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', `authorize write:follows on mastodon to ${action}`, { scope: row.scope || 'write:follows', needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.errorMessage || `${action} rejected`);
    return errorBody('engine_failure', row.errorMessage || `${action} failed`);
  }
  return { ok: true, id: row.id, acct: row.acct || acct.trim(), following: wantFollow, platform: 'mastodon' };
}

// Shared engine call for BOTH nostrRelayListGet (kind fixed at 10002, NIP-65) and
// nostrListGet (an explicit NIP-51 kind) - one engine verb (`list-get`)
// parameterized by --kind, so relay-list-get is just list-get(10002) under the
// hood. Error-not-empty: a genuine read failure resolves ok:false (never a
// false-empty { ok:true, items:[] }), mirroring ghostMembers/listPinterestBoards.
async function nostrListGetRaw(kind) {
  const script = resolveEnginePath('nostr', NOSTR_SCRIPT);
  const { envelope, err, stderrTail } = await execScript(script, ['list-get', '--kind', String(kind), '--json', '--actor', 'read'], NOSTR_GRAPH_TIMEOUT_MS);
  if (!envelope) return { ok: false, ...errorBody('engine_failure', stderrTail || (err && err.message) || 'list-get engine produced no envelope') };
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'list-get') : null;
  if (!row) return { ok: false, ...errorBody('engine_failure', envelope.error || 'list-get produced no result row') };
  if (row.ok === false) {
    const code = row.error === 'needs_scope' ? 'not_configured' : (row.error === 'invalid_input' ? 'invalid_input' : 'engine_failure');
    const extra = row.error === 'needs_scope' ? { scope: row.scope || null, needsScope: true } : {};
    return { ok: false, ...errorBody(code, row.errorMessage || row.error || 'could not read the list', extra) };
  }
  return { ok: true, platform: 'nostr', kind, id: row.id || null, items: Array.isArray(row.items) ? row.items : [] };
}

// READ: the NIP-65 relay list (kind 10002) - who this Nostr identity reads/
// writes on. Pull-on-demand, never persisted (the relays themselves are the
// source of truth). A genuine read failure resolves ok:false (never items:[]).
export async function nostrRelayListGet({ clientId } = {}) {
  void clientId;
  return nostrListGetRaw(10002);
}

// WRITE: set the NIP-65 relay list (POST-equivalent: sign + fan out a kind-10002
// event). relays accepts either a bare wss:// URL string (both read+write) or an
// { url, read?, write? } object (one true, the other false/omitted -> a marked
// 'read'|'write' tag; both/neither -> unmarked, both directions). IDEMPOTENT -
// re-setting the same list replaces the SAME relayable event.
export async function nostrRelayListSet({ relays, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  if (!Array.isArray(relays) || !relays.length) return errorBody('invalid_input', 'relays must be a non-empty array of relay URLs (or {url,read,write} objects)');
  const pairs = [];
  for (const r of relays) {
    const url = typeof r === 'string' ? r.trim() : (r && typeof r === 'object' && typeof r.url === 'string' ? r.url.trim() : '');
    if (!/^wss?:\/\//i.test(url)) return errorBody('invalid_input', `not a valid wss:// relay URL: ${JSON.stringify(r)}`);
    const read = typeof r === 'object' && r !== null && r.read === true;
    const write = typeof r === 'object' && r !== null && r.write === true;
    const marker = read && !write ? 'read' : (write && !read ? 'write' : null);
    pairs.push([url, marker]);
  }
  const who = actor.trim();
  const script = resolveEnginePath('nostr', NOSTR_SCRIPT);
  const argv = ['relay-list-set', '--relays', JSON.stringify(pairs), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, NOSTR_GRAPH_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'relay-list-set engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'relay-list-set') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'relay-list-set produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', 'configure a Nostr key + relays first (Setup) to set the relay list', { scope: row.scope || null, needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.errorMessage || 'relay-list-set rejected');
    return errorBody('engine_failure', row.errorMessage || 'relay-list-set failed');
  }
  return { ok: true, id: row.id, count: row.count, platform: 'nostr' };
}

const NIP51_LIST_KINDS = [10000, 10001, 30000];

// READ: a NIP-51 mute (10000, muted PUBKEYS tagged `p`) / pin (10001, pinned
// EVENT ids tagged `e`) / follow-set (30000, member PUBKEYS tagged `p` + a
// stable `d` identifier) list. Pull-on-demand, never persisted. A genuine read
// failure resolves ok:false (never a false-empty items:[]).
export async function nostrListGet({ kind, clientId } = {}) {
  void clientId;
  const k = Number(kind);
  if (!NIP51_LIST_KINDS.includes(k)) return errorBody('invalid_input', `kind must be one of ${NIP51_LIST_KINDS.join('|')}`);
  return nostrListGetRaw(k);
}

// WRITE: set a NIP-51 mute (10000) / pin (10001) / follow-set (30000) list -
// items are MUTED PUBKEYS for mute (10000, the canonical "mute a user" op -
// engine-side default tags them `p`, never `e`), PINNED EVENT ids for pin
// (10001), or MEMBER PUBKEYS for follow-set (30000). IDEMPOTENT - re-setting
// the SAME kind REPLACES the one canonical pendpost-managed list of that kind
// (a stable `d` tag on the follow-set), never appends a duplicate.
export async function nostrListSet({ kind, items, actor, clientId } = {}) {
  void clientId;
  const actorErr = requireActor(actor);
  if (actorErr) return actorErr;
  const k = Number(kind);
  if (!NIP51_LIST_KINDS.includes(k)) return errorBody('invalid_input', `kind must be one of ${NIP51_LIST_KINDS.join('|')}`);
  if (!Array.isArray(items)) return errorBody('invalid_input', 'items must be an array of ids');
  const who = actor.trim();
  const script = resolveEnginePath('nostr', NOSTR_SCRIPT);
  const argv = ['list-set', '--kind', String(k), '--items', JSON.stringify(items), '--json', '--actor', who];
  const { envelope, err, stderrTail } = await execScript(script, argv, NOSTR_GRAPH_TIMEOUT_MS);
  if (!envelope) return errorBody('engine_failure', stderrTail || (err && err.message) || 'list-set engine produced no envelope');
  const row = Array.isArray(envelope.results) ? envelope.results.find((r) => r && r.action === 'list-set') : null;
  if (!row) return errorBody('engine_failure', envelope.error || 'list-set produced no result row');
  if (row.ok === false) {
    if (row.error === 'needs_scope') return errorBody('not_configured', 'configure a Nostr key + relays first (Setup) to set a list', { scope: row.scope || null, needsScope: true });
    if (row.error === 'invalid_input') return errorBody('invalid_input', row.errorMessage || 'list-set rejected');
    return errorBody('engine_failure', row.errorMessage || 'list-set failed');
  }
  return { ok: true, id: row.id, kind: row.kind, count: row.count, platform: 'nostr' };
}

// For the writes of many posts that live in files of their own (lib/import-posts.mjs, lib/bulk-edit.mjs):
// the same gates, not a second copy of them.
export {
  ID_RE, requireActor, findPlanEntry, archivedCampaign, inFlightGuard, preparePost, newPlanPost, isUnconfirmedHold,
  trashPathFor, readTrash, writeTrash, trashEntryFor, alreadyStarted, clearFailureStamps, gateAfterEdit, backToDraft,
};
