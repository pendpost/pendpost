// api.mjs - JSON API for the dashboard.
//
// ROUTES is deliberately declarative: test/parity-check.mjs
// parses this table and asserts that every non-GET route names an existing
// MCP tool (mcpTool) - the UI face and the MCP face must ship together.
import { sendJson, readBody, readBodyRaw, errorBody, VERSION, readEnv, writeEnvVars } from './util.mjs';
import { buildId, isBuilding, REPO_ROOT } from './dashboard.mjs';
import { selfUpdate } from './self-update.mjs';
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadPlanStore, findCampaign } from './plans.mjs';
import { scanAssets } from './assets.mjs';
import { accountStatus, recordMetaBlock, schedulerRunning } from './accounts.mjs';
import { getActivity, runDueExclusive, setScheduler } from './scheduler.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { verifyPost } from './verify.mjs';
import { setCover, clearCover } from './covers.mjs';
import {
  createPost, updatePost, deletePost, restorePost, RESTORE_OWNER_ACTION, approvePost, rejectPost,
  unschedulePost, reschedulePost, markPosted, createCampaign, setCampaignActive, setCampaignInternal,
  tokenRefresh, xUpdateProfile, validateMedia, platformValidate, pendpostHealth, publishPreview, uploadAsset, deleteAsset, renameAsset, setMediaAfterPost, getMediaAfterPost, setMetaLane, resumeLane,
  clientsOverview, listComments, replyToComment, moderateComment, reactToPost, replyToInboundEvent, connectDiscover, presubmitCheck,
  listReviews, replyToReview, sendZap, editPublished, discordScheduleEvent,
  listYoutubePlaylists, youtubePlaylistCreate, youtubePlaylistAdd, listRedditFlairs,
  listPinterestBoardSections, listGbpMedia, getGbpAttributes, gbpMediaAdd, gbpAttributesSet,
  listPinterestBoards, createPinterestBoard, updatePinterestBoard, createPinterestBoardSection, updatePinterestBoardSection,
  mastodonUpdateProfile, nostrUpdateProfile, telegramUpdateProfile, youtubeUpdateProfile,
  ghostMembers, ghostNewsletters, ghostMemberCreate, ghostMembersImport, ghostNewsletterCreate, ghostNewsletterUpdate,
  mastodonPin, mastodonFollow, nostrRelayListSet, nostrRelayListGet, nostrListSet, nostrListGet,
  runRadarScan, listRadar, triageSignal, triageSignalsBulk, restoreSignals, markCopyPosted, queueRadarReply, logRadarFootprint, radarIngest, radarFollowupCheck,
  radarAgentScan, radarAgentStop, radarGeoReset, radarTune, radarDraftComparison, radarAgentComparison,
  archiveClientSweep, autonomyStatus, revokeAutoApprovals, resealAfterReconnect, releaseCredentialHolds,
} from './writes.mjs';
import { bulkEdit, planBulkWrite, undoEdit } from './bulk-edit.mjs';
import { importPosts, importTemplate, undoImport } from './import-posts.mjs';
// Spec 50 P1: the auto-engage triage report (the hard-rule gate lives in that module, not here).
import { radarEngageReport } from './engage-triage.mjs';
import { commentInbox, commentSweep, reopenComment, resolveComment } from './comment-watch.mjs';
import { brandLint } from './lint.mjs';
import { generateDigest, includeMeteredForScope } from './insights.mjs';
import { fetchNow, followersFor } from './followers.mjs';
import { probeAll, probeAgent } from './health.mjs';
import { AGENT_PROVIDERS, isSupportedProvider } from './agent-runner.mjs';
import { startAgentLogin, readAgentLogin, typeAgentLoginCode, cancelAgentLogin } from './agent-login.mjs';
import { openLaneLogin } from './engage-browser.mjs';
import { startAgentFix, listAgentFixes } from './agent-fix.mjs';
import { startAgentDiagnose, listAgentDiagnoses } from './agent-diagnose.mjs';
import { getConfig, setConfig, disconnectPlatform, CONFIG_OWNER_ACTION, betaOn } from './config.mjs';
import { betaOffMessage } from './network-betas.mjs';
import { resolveMode } from './mode.mjs';
import { clientList } from './mcp.mjs';
import { listClients, setActiveClient, createClient, updateClient } from './clients.mjs';
import { listSavedTexts, saveText, deleteText } from './saved-texts.mjs';
import { createReviewer, listReviewers, revokeReviewer } from './reviewers.mjs';
// The process-private owner marker (Radar 2.0 step 2 implicit labels): only these Studio routes
// set it, so an MCP or agent call can never write an owner label.
import { RADAR_OWNER_ACTION } from './radar-tuner.mjs';
// Spec 56: the per-process Studio token is the owner proof those markers are derived from. A
// request without it is agent-level (markers unset); one with a WRONG token is refused.
import { isStudioOwner, studioToken, studioTokenState, sessionRequestAllowed, STUDIO_TOKEN_HEADER } from './studio-token.mjs';
import { readEngagers, forgetEngagerVerb, unforgetEngagerVerb, linkEngagersVerb, unlinkEngagersVerb, dismissLinkVerb } from './engager-verbs.mjs';
// Spec 50 P2 ("Respond for me"): the auto-engage verbs, shared with the MCP face.
import { engageStatus, engageQueueList, engageCancel, engageUndo, engagePause, engageProbe, engageConfirmHandle, engageCommunityRecheck, engageAsksList, engageAnswer, engageConfirmAsk, engageDismiss } from './engage-verbs.mjs';
import { withClient, activeRoot, boundClientId } from './context.mjs';
import { agentMay, ownerMay } from './agent-permission.mjs';
import { answerRequest, permissionForAgent, permissionStatus, setPermission } from './agent-permission-api.mjs';
import { closedKind, giveOnce, askOwner } from './agent-requests.mjs';
import { KEY_UNKNOWN_MESSAGE, OWNER_WORD_MESSAGE, apiCaller, callerName, claimActor, currentCaller, withCaller } from './caller.mjs';
import { noteOwnerWord } from './owner-word.mjs';
import { createAgentKey, listAgentKeys, removeAgentKey } from './agent-keys.mjs';
import { clientRoot, activeClientId } from './multi-client.mjs';
import { getCloudStatus, setCloudEnabled, connectWorkspace, healConnection, pushApprovedJobs, reconcileAlwaysOnBrands, disconnectWorkspace, signOutWorkspace, consolidateCloudKey, handLocalTokens, sealAllBrands, migrateToCloud, beginEnableConnect, completeEnableConnect, cloudClients, assertMayPublish, setClientAlwaysOn, getSubscription, startCheckout, startBillingPortal, setSpendCap, redeemClaim, cloudSyncStatus, recheckCloud, reconcileInboundEvents } from './cloud-client.mjs';
import { laneCapabilities } from './capabilities.mjs';
import { mediaCleanup } from './media-cleanup.mjs';
import { authGateEnabled } from './flags.mjs';
import { nextSlot, moveTargets, keepBoth, planCalendar, calendarText, calendarAddressOn } from './planner-faces.mjs';
import { readInsights } from './numbers-read.mjs';
import { revealNumbersTable, saveNumbersTable } from './numbers-table.mjs';
import { makeReport, readReportFor, reportHtml, revealReport, stopReport } from './report-file.mjs';
import { getViewSettings, setViewSettings } from './view-settings.mjs';
import { postingTimes, setPostingTimes } from './posting-times.mjs';
import { whatsNew, markSeen, compareVersions } from './whats-new.mjs';
import { confirmTelegramChat, findTelegramChats, messagesOverview, muteCause, resendTelegram, sendTestMessage, setMessageSettings } from './messages.mjs';
import { backupStatus, deleteRestored, folderSuggestions, listCopies, restoreProject, runBackup, setBackup, startRestored } from './backup.mjs';
import { cancelExport, exportInfo, exportStatus, revealExport, startExport } from './export.mjs';
import { installPingStatus, setInstallPing } from './install-ping.mjs';

// Parses the body and guarantees a plain object - `null`, arrays and scalars
// are valid JSON but would blow up downstream destructuring with a 500.
async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SyntaxError('body must be a JSON object');
  }
  // Without the Studio token the typed actor goes by the connection (lib/caller.mjs), as on /mcp.
  const actor = claimActor(parsed.actor);
  if (actor !== undefined) parsed.actor = actor;
  return parsed;
}

// /api/plans/<campaign>/posts/<postId>/cover - the per-post cover override.
const COVER_PATH_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)\/cover$/;
// /api/plans/<campaign>/posts - post creation.
const POSTS_PATH_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts$/;
// /api/plans/<campaign>/bulk - many posts in one write (agents).
const BULK_PATH_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/bulk$/;
// /api/plans/<campaign>/posts/<postId> - one post (update/delete).
const POST_PATH_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)$/;
// /api/plans/<campaign>/posts/<postId>/<action> - post actions.
const POST_ACTION_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)\/(approve|reject|unschedule|reschedule|mark-posted|verify|validate-media|platform-validate|presubmit|edit-published|discord-event|restore)$/;
// Nostr zaps (spec 20): /api/plans/<campaign>/posts/<postId>/zap - the send_zap twin.
// A dedicated regex (not folded into POST_ACTION_RE) because the zap body carries
// amount/comment/confirm, distinct from the argument-less post actions above.
const ZAP_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)\/zap$/;
// Studio fix flow (2026-11-01): /api/plans/<campaign>/posts/<postId>/agent-fix - the agent_fix_post
// twin. Its own regex (not folded into POST_ACTION_RE) because its refusals carry their own
// statuses (agentFixRoute below).
const AGENT_FIX_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)\/agent-fix$/;
// agent_busy is the route's 409 (contract: a job already runs for this client). The rest map
// like every other write: unknown ids 404, the other refusals 400 via ERROR_STATUS's default.
const AGENT_FIX_STATUS = { agent_busy: 409 };
// The agent's first look at a failure (lib/agent-diagnose.mjs): /api/plans/<c>/posts/<id>/agent-diagnose,
// the agent_diagnose_post twin ("Ask agent again"). Same statuses as the fix route.
const AGENT_DIAGNOSE_RE = /^\/api\/plans\/([a-zA-Z0-9_-]+)\/posts\/([a-zA-Z0-9_-]+)\/agent-diagnose$/;
// /api/campaigns/<id>/active - manifest toggling.
const CAMPAIGN_ACTIVE_RE = /^\/api\/campaigns\/([a-zA-Z0-9_-]+)\/active$/;
// /api/campaigns/<id>/internal - operator-only "hide from views" manifest flag.
const CAMPAIGN_INTERNAL_RE = /^\/api\/campaigns\/([a-zA-Z0-9_-]+)\/internal$/;
// /api/assets/<name> - one asset (DELETE). The basename charset mirrors
// sanitizeAssetName (a-z 0-9 . _ -, no path segments); sanitizeAssetName is the
// real guard server-side and re-validates the decoded name. Excludes /upload and
// the /rename action so those routes are matched by their own entries first.
const ASSET_NAME_RE = /^\/api\/assets\/([a-zA-Z0-9._-]+)$/;
// /api/assets/<name>/rename - rename one asset (POST, new name in the body).
const ASSET_RENAME_RE = /^\/api\/assets\/([a-zA-Z0-9._-]+)\/rename$/;
// /api/clients/<id> - update one client (PATCH). The slug rule matches
// multi-client.mjs (lowercase alnum, hyphens not leading).
const CLIENT_ID_RE = /^\/api\/clients\/([a-z0-9][a-z0-9-]*)$/;
// /api/clients/<id>/archive - toggle a client's active/archived status.
const CLIENT_ARCHIVE_RE = /^\/api\/clients\/([a-z0-9][a-z0-9-]*)\/archive$/;
// /api/clients/<id>/reviewers - the client review link reviewer identities (spec 48
// R10): GET lists them (tail-only), POST mints one (owner-gated, returns the link
// once). The bare /api/clients + /api/clients/<id> routes never match (they lack the
// trailing /reviewers segment). Matched under the isClientAdmin prefix, so the handler
// runs UNSCOPED and takes the client from the path, never from a scoping override.
const REVIEWERS_RE = /^\/api\/clients\/([a-z0-9][a-z0-9-]*)\/reviewers$/;
// /api/clients/<id>/reviewers/<reviewerId>/revoke - revoke one reviewer (owner-gated).
const REVIEWER_REVOKE_RE = /^\/api\/clients\/([a-z0-9][a-z0-9-]*)\/reviewers\/([a-z0-9][a-z0-9-]*)\/revoke$/;
// /api/accounts/<platform>/discover - connected-account discovery (spec 22). GET-only
// read twin of the connect_discover MCP tool; platform is one of the eight lanes.
const ACCOUNT_DISCOVER_RE = /^\/api\/accounts\/([a-z]+)\/discover$/;
// /api/youtube/playlists/<id>/items - add a published video to a playlist (spec 15).
// The bare /api/youtube/playlists (GET list, POST create) is an exact `path` match
// below and never collides (it has no trailing slash to satisfy this prefix).
const YOUTUBE_PLAYLIST_ITEMS_RE = /^\/api\/youtube\/playlists\/([a-zA-Z0-9_-]+)\/items$/;
// Pinterest board + section CRUD (spec 29). The bare /api/pinterest/boards (GET
// list, POST create) is an exact `path` match below and never collides (no
// trailing slash to satisfy these prefixes).
const PINTEREST_BOARD_RE = /^\/api\/pinterest\/boards\/([a-zA-Z0-9_-]+)$/;
const PINTEREST_BOARD_SECTIONS_CREATE_RE = /^\/api\/pinterest\/boards\/([a-zA-Z0-9_-]+)\/sections$/;
const PINTEREST_BOARD_SECTION_RE = /^\/api\/pinterest\/boards\/([a-zA-Z0-9_-]+)\/sections\/([a-zA-Z0-9_-]+)$/;
// Nostr NIP-51 list READ (spec 31): /api/nostr/list/<kind> - the bare
// /api/nostr/list (POST-only, the nostr_list_set write) is an exact `path`
// match below and never collides (no trailing segment to satisfy this prefix).
const NOSTR_LIST_KIND_RE = /^\/api\/nostr\/list\/([0-9]+)$/;

const ERROR_STATUS = {
  unknown_campaign: 404, unknown_post: 404, media_missing: 404,
  manifest_error: 503, in_flight: 423, stale_write: 409, config_unreadable: 503,
  needs_confirm: 428, not_approved: 409, engine_failure: 500,
  // Enforced pre-flight gate: the post carries a content blocker on a targeted lane.
  // 409 (conflict with the not-yet-fit state), same family as not_approved.
  not_ready: 409,
  // Issue #40: the brand-lint approval gate, same family and status as not_ready.
  lint_blocked: 409,
  // The approve-time dead public-media-URL gate (also the guarded retry): a conflict with
  // the URL's current state, same family as not_ready.
  media_url_dead: 409,
  // P1: approving a post whose slot has passed needs an answer (late: now | next-slot).
  late_choice: 409,
  campaign_archived: 409, campaign_exists: 409, name_taken: 409, store_unreadable: 500,
  // Spec 20: a zap whose pay request was published but never confirmed (the wallet may
  // have settled it) - a distinct upstream-ambiguous status, not a plain 500.
  payment_status_unknown: 502,
  // An answer the platform did not confirm in time: it may be public, so not a plain 500.
  reply_unconfirmed: 502,
  already_answered: 409, answer_in_flight: 423,
  // Inbound-reply round-trip (spec 23): a reaction/follow event has no thread to answer
  // (422 unprocessable), an unknown eventId is a 404, a missing write scope is a 403,
  // depleted X API credits are a 402 (surfacing the top-up path), and a gone tweet/DM
  // conversation is a 410.
  not_repliable: 422, not_found: 404, needs_scope: 403, credits: 402, target_gone: 410,
  // Spec 50 P3: an undo the platform cannot perform (409 - a conflict with reality, not a bad
  // request), a rate limit (429, with the lane already cooling down), and a capability this
  // build does not have (501 - not implemented HERE, which is what the code means).
  no_recall: 409, platform_limit: 429, not_available: 501,
  // Spec 56: the Studio token is missing on an owner-only route, or present but wrong.
  owner_token_required: 403, studio_token_invalid: 403, agent_key_unknown: 403,
  // Post trash (planner bulk 2026-11-01): nothing restorable under that id (404), or the id
  // exists in the plan again (409, a conflict with the current state; nothing changed).
  not_in_trash: 404, conflict: 409,
  disabled: 409, owner_only: 403,
};

// Two workspace roots name the same directory (symlinks resolved when both exist).
function sameRoot(a, b) {
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  return real(a) === real(b);
}

function sendResult(res, result) {
  // An agent on the plain route: the same request to the owner as on /mcp (lib/agent-requests.mjs).
  const c = currentCaller();
  const asked = c?.tool ? askOwner(c.tool, c.toolArgs, result.ok === true) : null;
  if (result.ok) return sendJson(res, 200, result);
  const said = c?.saidOwner;
  if (said) noteOwnerWord(String(res.req?.url || '/api').split('?')[0]);
  const message = [result.message, said && OWNER_WORD_MESSAGE, asked].filter(Boolean).join(' ');
  return sendJson(res, ERROR_STATUS[result.code] || 400, { ...result, message, ...(asked ? { askedOwner: true } : {}) });
}

// The OPTIONAL managed-cloud (pendpost-cloud) routes. A thrown CloudError maps to a
// stable HTTP status; everything else is a 500. The cloud api key and platform
// tokens NEVER reach a response (CloudError messages never carry them). These are
// operator-only ceremonies (they bear the cloud api key), so they are parity-exempt
// in API-CONTRACT.md rather than agent MCP tools.
const CLOUD_ERROR_STATUS = {
  invalid_input: 400, no_api_key: 400, not_configured: 409, disabled: 409,
  manifest_error: 503, config_unreadable: 503, http_error: 502, network_error: 502,
  presign_failed: 502, upload_failed: 502, needs_confirm: 409, restored_hold: 409,
};
// The cloud hands back a checkout / billing-portal url that the daemon opens with the
// macOS `open` launcher. Only a plain https URL may reach it: never file:, smb:, a custom
// scheme, a local path or an argv-looking '-' value (security audit 2026-11).
export function isOpenableHttpsUrl(url) {
  if (typeof url !== 'string' || url.startsWith('-')) return false;
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

function cloudRoute(impl) {
  return async (req, res) => {
    let body = {};
    if ((req.method || 'GET') !== 'GET') {
      try { body = await readJsonBody(req); } catch { body = {}; }
    }
    try {
      return sendJson(res, 200, { ok: true, ...(await impl(body)) });
    } catch (err) {
      if (err && err.name === 'CloudError') {
        return sendJson(res, CLOUD_ERROR_STATUS[err.code] || 500, errorBody(err.code, err.message));
      }
      return sendJson(res, 500, errorBody('engine_failure', String((err && err.message) || err)));
    }
  };
}

// Projects are made, switched, changed and put away by the owner only. /mcp always said so; without
// this an agent could take the plain route around it.
function ownerOnlyProject(what, project) {
  if (agentMay('p', { project }) !== false) return null;
  return errorBody('owner_token_required', `${what} is for the owner only: the owner does this in pendpost.`);
}

// Body-taking write routes share this shape: parse JSON, merge the path ids,
// call the writes.mjs implementation, map the error code to an HTTP status.
// `req` is handed through so an owner-marker route can derive the marker from the
// Studio token (isStudioOwner(req), spec 56), never from the route alone.
function jsonRoute(re, impl) {
  return async (req, res, url) => {
    const match = url.pathname.replace(/\/+$/, '').match(re);
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object'));
    }
    return sendResult(res, await impl(body, match, req));
  };
}

// Connect ceremony: platform -> the engine connect command. youtube/linkedin/x and
// pinterest/tiktok mint via an interactive browser OAuth (auth); meta exchanges a
// long-lived System User token (setup-system-user, no browser). idEnv is the
// persisted public client-id key that lets a re-auth (expired token) run with no
// re-entry. The interactive auth lanes that take their app id/secret on FLAGS carry
// `appIdFlag`/`appSecretFlag` (pinterest uses --app-id/--app-secret, tiktok uses
// --client-key/--client-secret); youtube/linkedin/x default to --client-id/--client-secret.
const CONNECT_LANES = {
  youtube: { script: 'yt-social.mjs', cmd: 'auth', interactive: true, idEnv: 'YT_CLIENT_ID' },
  linkedin: { script: 'linkedin-social.mjs', cmd: 'auth', interactive: true, idEnv: 'LINKEDIN_CLIENT_ID' },
  x: { script: 'x-social.mjs', cmd: 'auth', interactive: true, idEnv: 'X_CLIENT_ID' },
  meta: { script: 'meta-social.mjs', cmd: 'setup-system-user', interactive: false },
  pinterest: { script: 'pinterest-social.mjs', cmd: 'auth', interactive: true, idEnv: 'PINTEREST_APP_ID', appIdFlag: '--app-id', appSecretFlag: '--app-secret' },
  tiktok: { script: 'tiktok-social.mjs', cmd: 'auth', interactive: true, idEnv: 'TIKTOK_CLIENT_KEY', appIdFlag: '--client-key', appSecretFlag: '--client-secret' },
  // GBP (beta): Google loopback OAuth, default --client-id/--client-secret flags.
  gbp: { script: 'gbp-social.mjs', cmd: 'auth', interactive: true, idEnv: 'GBP_CLIENT_ID' },
};

// STATIC-credential lanes: NO browser OAuth. The operator types the static secrets,
// the handler persists them to the active client's .env (the exact contract env keys
// only, writeEnvVars is whitelist-bounded by THIS caller), then spawns `<script> auth`
// (no flags - it reads the freshly written .env) and the connect-run registry tracks
// the exit code. Each entry maps a request body field -> the .env key it lands in.
// Secret VALUES never reach a log or a response.
const STATIC_LANES = {
  telegram: { script: 'telegram-social.mjs', fields: { botToken: 'TELEGRAM_BOT_TOKEN', channelId: 'TELEGRAM_CHANNEL_ID' } },
  // Spec 26 review (MINOR-6): an OPTIONAL botToken (DISCORD_BOT_TOKEN) enables
  // guild scheduled events - mirrors nostr's optional nwcUri exactly. It is
  // NOT part of `fields` (all required to connect), so the webhook alone still
  // connects the lane; a blank botToken on an update is simply never written
  // (the optional-fields loop below skips it), so it can never wipe an
  // already-persisted token.
  discord: { script: 'discord-social.mjs', fields: { webhookUrl: 'DISCORD_WEBHOOK_URL' }, optional: { botToken: 'DISCORD_BOT_TOKEN' } },
  reddit: { script: 'reddit-social.mjs', fields: { redditClientId: 'REDDIT_CLIENT_ID', redditClientSecret: 'REDDIT_CLIENT_SECRET', redditUsername: 'REDDIT_USERNAME', redditPassword: 'REDDIT_PASSWORD' } },
  mastodon: { script: 'mastodon-social.mjs', fields: { instanceUrl: 'MASTODON_INSTANCE_URL', accessToken: 'MASTODON_ACCESS_TOKEN' } },
  wordpress: { script: 'wordpress-social.mjs', fields: { siteUrl: 'WORDPRESS_SITE_URL', username: 'WORDPRESS_USERNAME', appPassword: 'WORDPRESS_APP_PASSWORD' } },
  ghost: { script: 'ghost-social.mjs', fields: { siteUrl: 'GHOST_SITE_URL', adminApiKey: 'GHOST_ADMIN_API_KEY' } },
  // Spec 20: an OPTIONAL nwcUri (NOSTR_NWC_URI) enables sending zaps - it is NOT part
  // of `fields` (which are all required to connect), so an operator connects with just
  // the key + relays and adds the wallet URI later without it blocking the connect.
  // preserveIfBlank (spec 20 review): on an UPDATE (adding/changing the wallet URI), a
  // BLANK privateKey/relays must NOT overwrite the persisted value - re-typing the nsec
  // just to add a wallet risks a mistype that SILENTLY rotates the brand identity. When
  // the key is already set, a blank field is left untouched (only a non-empty value writes).
  nostr: { script: 'nostr-social.mjs', fields: { privateKey: 'NOSTR_PRIVATE_KEY', relays: 'NOSTR_RELAYS' }, optional: { nwcUri: 'NOSTR_NWC_URI' }, preserveIfBlank: ['privateKey', 'relays'] },
  // Bluesky is a Radar REPLY lane, not a publish target (it is deliberately absent from
  // lib/setup.mjs PLATFORMS, so the Composer never offers it). Its credential is the owner's
  // handle (or email) + an app password; `auth` proves the pair with one createSession and
  // writes the session handle as BLUESKY_HANDLE. Bluesky has no health probe (lib/health.mjs
  // ENGINES), so a successful auth IS the proof: releaseHoldsOnConnect releases the replies
  // a missing or refused credential parked (noteConnectExit), the job a passing recheck does
  // for the probed lanes.
  bluesky: { script: 'bluesky-social.mjs', fields: { identifier: 'BLUESKY_IDENTIFIER', appPassword: 'BLUESKY_APP_PASSWORD' }, releaseHoldsOnConnect: true },
};
const cleanArg = (v) => (typeof v === 'string' ? v.trim() : '');
// A credential value must never carry a newline/NUL (it would corrupt the .env line)
// and must be sanely bounded. Returns an error string or null.
const badArg = (v) => (/[\r\n\0]/.test(v) ? 'value contains a newline' : v.length > 4096 ? 'value too long' : null);

// ---- Connect-run registry (feedback channel for the interactive ceremony) ----
// The interactive OAuth child (startConnect) used to spawn with stdio:'ignore' and
// swallow errors, so a failed connect (browser didn't open, loopback port held by a
// stale child -> EADDRINUSE, Google rejected the client) left the GUI blind and
// spinning. We now capture the child's stdout/stderr tails into a per-(client,
// platform) record and expose it via GET /api/connect/status so the panel can show
// the consent URL (printed on stdout when the browser fails to open) or the failure.
// In-memory only - a fresh process starts idle. The child handle is stashed on the
// record so a retry can SIGTERM a stale child (freeing the loopback port), but it is
// NEVER returned by readConnectStatus.
const connectRuns = new Map();
// Keyed by the client this request is bound to (handleApi binds ?clientId= / body.clientId,
// else the active client), so a connect started for another project from the all-projects
// view writes, polls and reseals THAT project, never silently the active one.
const runKey = (platform) => `${boundClientId()}:${platform}`;
const CONNECT_TAIL_CAP = 1024; // ~1KB of stdout/stderr kept per stream
const CONNECT_DETAIL_CAP = 200; // failure detail line is bounded
// Connect-output URLs we trust as the consent URL, most-specific host first. The
// engine prints the consent URL on its own line when it cannot open the browser.
const CONNECT_AUTH_HOSTS = ['accounts.google.com', 'www.linkedin.com', 'api.x.com', 'twitter.com', 'x.com'];

// Append `chunk` to `prev` and keep only the last CONNECT_TAIL_CAP chars.
const appendTail = (prev, chunk) => (prev + String(chunk)).slice(-CONNECT_TAIL_CAP);
// The last non-empty line of a captured tail, capped - used as the failure detail.
function lastNonEmptyLine(tail) {
  const lines = String(tail || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, CONNECT_DETAIL_CAP) : '';
}
// Scan accumulated stdout for the consent URL, preferring a known OAuth host.
function scanAuthUrl(text) {
  const urls = String(text || '').match(/https?:\/\/[^\s'"<>)]+/g) || [];
  if (!urls.length) return null;
  for (const host of CONNECT_AUTH_HOSTS) {
    const hit = urls.find((u) => { try { return new URL(u).host === host; } catch { return false; } });
    if (hit) return hit;
  }
  return urls[0];
}

// Begin (or restart) a connect run for the active client + platform. Replaces any
// prior record (a retry starts clean); the child handle is attached later by the
// caller via connectRuns.get(key).child = child.
export function noteConnectStart(platform) {
  connectRuns.set(runKey(platform), {
    state: 'running', detail: null, authUrl: null, at: new Date().toISOString(),
    stdout: '', stderr: '', child: null,
    // The brand this run connects, captured now: the exit can land after a brand switch.
    clientId: boundClientId(),
  });
}
// Capture a stdout chunk; once we have not found the consent URL yet, scan the
// accumulated stdout for it (the engine prints it on its own line).
export function noteConnectStdout(platform, chunk) {
  const rec = connectRuns.get(runKey(platform));
  if (!rec) return;
  rec.stdout = appendTail(rec.stdout, chunk);
  if (!rec.authUrl) {
    const url = scanAuthUrl(rec.stdout);
    if (url) rec.authUrl = url;
  }
}
// Capture a stderr chunk (kept for the failure detail line).
export function noteConnectStderr(platform, chunk) {
  const rec = connectRuns.get(runKey(platform));
  if (!rec) return;
  rec.stderr = appendTail(rec.stderr, chunk);
}
// The child exited: code 0 => connected; otherwise failed (unless already connected),
// with detail = the last non-empty stderr line (fallback stdout).
export function noteConnectExit(platform, code) {
  const rec = connectRuns.get(runKey(platform));
  if (!rec) return;
  rec.child = null;
  if (code === 0) {
    rec.state = 'connected';
    // Hand the freshly minted token to the cloud vault for a cloud-managed brand, so the
    // cloud stops publishing with the old one. Returned (not awaited by the exit handler)
    // so a test can await it; neither step ever rejects.
    return releaseHoldsAfterConnect(platform, rec.clientId).then(() => resealAfterReconnect(platform, rec.clientId));
  }
  if (rec.state === 'connected') return;
  rec.state = 'failed';
  rec.detail = lastNonEmptyLine(rec.stderr) || lastNonEmptyLine(rec.stdout) || null;
}
// A lane with no health probe (STATIC_LANES releaseHoldsOnConnect, today bluesky) proves its
// credential in the ceremony itself, so a clean exit releases the posts a credential failure
// parked on it, inside the connected brand's binding. Best effort, never rejects: a post that
// stays held still recovers on a reschedule.
async function releaseHoldsAfterConnect(platform, clientId) {
  if (!STATIC_LANES[platform]?.releaseHoldsOnConnect) return 0;
  try {
    const run = () => releaseCredentialHolds(platform);
    return await (clientId && clientId !== boundClientId() ? withClient(clientRoot(clientId), run) : run());
  } catch {
    return 0;
  }
}
// The child failed to spawn (ENOENT etc.): failed, detail = the (capped) message.
export function noteConnectError(platform, message) {
  const rec = connectRuns.get(runKey(platform));
  if (!rec) return;
  rec.child = null;
  rec.state = 'failed';
  rec.detail = String(message || '').slice(0, CONNECT_DETAIL_CAP) || null;
}
// Public status for the active client + platform. NEVER returns the child handle or
// the raw stdout/stderr tails - only { state, detail, authUrl, at }. The authUrl
// carries only the public client_id (the engine never prints client_secret).
export function readConnectStatus(platform) {
  const rec = connectRuns.get(runKey(platform));
  if (!rec) return { state: 'idle', detail: null, authUrl: null, at: null };
  return { state: rec.state, detail: rec.detail, authUrl: rec.authUrl, at: rec.at };
}

// Kick off the SAME engine connect command the `pendpost connect` CLI runs, against
// the active client (PENDPOST_ROOT=activeRoot()). Fire-and-forget like /api/dashboard-update:
// the engine writes the .env (the server NEVER persists the secret), opens the browser for
// OAuth lanes, and the GUI polls /api/health/recheck for the outcome. Returns { error } or
// { interactive }. Operator-only (no mcpTool) - minting a credential is never an agent action.
// Spawn the engine connect command for `platform` with `args` against the active
// client (PENDPOST_ROOT=activeRoot()), wiring stdout/stderr into the connect-run
// registry. Shared by the interactive and static paths. `interactive` flags whether
// the lane opens a browser (the GUI shows the consent URL) vs runs to completion.
function spawnConnect(platform, script, args, interactive) {
  // A stale child from a prior attempt still holds the loopback OAuth port; SIGTERM
  // it so a retry can rebind (otherwise the engine fails with EADDRINUSE).
  const key = runKey(platform);
  const prior = connectRuns.get(key);
  if (prior && prior.child && prior.child.exitCode === null && prior.child.signalCode === null) {
    try { prior.child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  // spawn (not execFile): an interactive auth runs for minutes and prints freely;
  // execFile's output-buffer cap would kill the child. We pipe stdout/stderr into the
  // connect-run registry so the GUI (GET /api/connect/status) can surface the consent
  // URL or a failure - the old stdio:'ignore' left it blind. The engine still
  // auto-opens the browser, so the user needs no terminal.
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', script), ...args], {
    // PENDPOST_CONNECT_RUN: this run's exit reseals (noteConnectExit), so the engine skips
    // the hand-run handoff (lib/cli-cloud-handoff.mjs) that would probe and reseal again.
    cwd: REPO_ROOT, env: { ...process.env, PENDPOST_ROOT: activeRoot(), PENDPOST_CONNECT_RUN: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  noteConnectStart(platform);
  connectRuns.get(key).child = child; // stashed so a retry can SIGTERM it; NEVER returned by readConnectStatus
  child.stdout.on('data', (d) => noteConnectStdout(platform, d.toString()));
  child.stderr.on('data', (d) => noteConnectStderr(platform, d.toString()));
  child.on('error', (e) => noteConnectError(platform, e.message)); // ENOENT etc. now reach the GUI
  child.on('exit', (code) => noteConnectExit(platform, code));
  // No kill-timeout: the OAuth legitimately runs for minutes while the user consents.
  child.unref();
  return { interactive };
}

function startConnect(body) {
  const platform = cleanArg(body && body.platform).toLowerCase();
  const lane = CONNECT_LANES[platform];
  const staticLane = STATIC_LANES[platform];
  if (!lane && !staticLane) {
    return { error: errorBody('invalid_input', `unknown platform "${platform}" (expected youtube | meta | linkedin | x | pinterest | tiktok | gbp | telegram | discord | reddit | mastodon | wordpress | ghost | nostr | bluesky)`) };
  }

  // --- STATIC-credential lanes (telegram | discord | reddit): no browser OAuth. ---
  // Validate every provided field, PERSIST the contract's env keys to the active
  // client's .env (writeEnvVars is whitelist-bounded by the keys we pass here), then
  // spawn `auth` (no flags - it reads the freshly written .env). Secrets never logged.
  if (staticLane) {
    const env = {};
    // "Create a new key": the engine's own keygen writes it to .env and refuses to replace one.
    // Its output IS the key, so it is thrown away, and the form's rest is checked first.
    if (platform === 'nostr' && body.createKey === true) {
      const relays = cleanArg(body.relays);
      if (!relays || badArg(relays)) return { error: errorBody('invalid_input', relays ? `relays ${badArg(relays)}` : 'nostr needs relays') };
      if (readEnv('NOSTR_PRIVATE_KEY')) return { error: errorBody('conflict', 'this project already has a Nostr key') };
      const made = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', staticLane.script), 'keygen', '--save'], {
        cwd: REPO_ROOT, env: { ...process.env, PENDPOST_ROOT: activeRoot() }, stdio: 'ignore', timeout: 15_000,
      });
      if (made.status !== 0 || !readEnv('NOSTR_PRIVATE_KEY')) return { error: errorBody('invalid_input', 'could not create the key') };
    }
    const preserveIfBlank = new Set(staticLane.preserveIfBlank || []);
    for (const [field, envKey] of Object.entries(staticLane.fields)) {
      const v = cleanArg(body[field]);
      if (!v) {
        // Spec 20 review: a blank PRESERVABLE field (nostr's nsec/relays) on an UPDATE
        // leaves the persisted value untouched instead of overwriting/rotating it - so
        // the operator can add the optional wallet URI without re-entering the nsec. On a
        // FIRST connect (nothing persisted yet) it still fails closed with an honest hint.
        if (preserveIfBlank.has(field) && readEnv(envKey)) continue;
        return { error: errorBody('invalid_input', `${platform} needs ${field}`) };
      }
      const e = badArg(v); if (e) return { error: errorBody('invalid_input', `${field} ${e}`) };
      env[envKey] = v;
    }
    // Spec 20: optional lane fields (e.g. nostr's nwcUri) persist ONLY when supplied -
    // they never block the connect. A provided value is still bounds-checked.
    for (const [field, envKey] of Object.entries(staticLane.optional || {})) {
      const v = cleanArg(body[field]);
      if (!v) continue;
      const e = badArg(v); if (e) return { error: errorBody('invalid_input', `${field} ${e}`) };
      env[envKey] = v;
    }
    try { writeEnvVars(env); } catch { return { error: errorBody('invalid_input', 'could not persist credentials') }; }
    return spawnConnect(platform, staticLane.script, ['auth'], false);
  }

  // --- INTERACTIVE OAuth lanes (youtube | linkedin | x | meta | pinterest | tiktok) ---
  const args = [lane.cmd];
  const push = (flag, raw) => { const v = cleanArg(raw); if (!v) return null; const e = badArg(v); if (e) return `${flag.replace('--', '')} ${e}`; args.push(flag, v); return null; };
  if (platform === 'meta') {
    const token = cleanArg(body.systemUserToken);
    if (!token) return { error: errorBody('invalid_input', 'meta needs a System User token (systemUserToken)') };
    for (const [field, flag] of [['systemUserToken', '--system-user-token'], ['appId', '--app-id'], ['appSecret', '--app-secret'], ['pageId', '--page-id']]) {
      const e = push(flag, body[field]); if (e) return { error: errorBody('invalid_input', e) };
    }
  } else {
    // pinterest/tiktok read their app id/secret under different flag names than the
    // youtube/linkedin/x default (--client-id/--client-secret); the lane declares them.
    const idFlag = lane.appIdFlag || '--client-id';
    const secretFlag = lane.appSecretFlag || '--client-secret';
    const e1 = push(idFlag, body.oauthClientId); if (e1) return { error: errorBody('invalid_input', e1) };
    const e2 = push(secretFlag, body.clientSecret); if (e2) return { error: errorBody('invalid_input', e2) };
    // First connect needs creds in the body; a re-auth can rely on the persisted client id.
    if (!cleanArg(body.oauthClientId) && !cleanArg(body.clientSecret) && !readEnv(lane.idEnv)) {
      return { error: errorBody('invalid_input', `${platform} needs a Client ID and Client Secret to connect`) };
    }
  }
  return spawnConnect(platform, lane.script, args, lane.interactive);
}

// A stored credential with no provider chosen leaves the agent card incomplete for a reason the
// owner cannot guess, so connecting an agent (paste, button or adopt) also chooses it. Best effort:
// the credential is the action that matters, and the probe names what is still missing.
function chooseAgentProvider(provider) {
  try {
    const cfg = getConfig();
    const agentCfg = (cfg.posting?.radar || {}).agent || {};
    if (agentCfg.provider === provider) return true;
    return setConfig({ ifRev: cfg.rev, actor: 'owner', set: { posting: { radar: { agent: { ...agentCfg, provider } } } } })?.ok === true;
  } catch { return false; }
}

const ROUTES = [
  // Cover routes precede the bare /api/plans/<id> prefix route: Express-style
  // declaration order - /:param/literal before bare /:param, or the campaign
  // lookup absorbs the cover path.
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'set_cover',
    test: (route) => COVER_PATH_RE.test(route),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(COVER_PATH_RE);
      const contentType = String(req.headers['content-type'] || '');
      let args;
      if (/^image\//i.test(contentType)) {
        // Raw binary upload (UPLOAD-1): bytes go through readBodyRaw - the
        // utf8 readBody would corrupt them. Format is sniffed server-side.
        let buf;
        try {
          buf = await readBodyRaw(req);
        } catch (err) {
          return sendJson(res, 413, errorBody('invalid_input', err.message));
        }
        args = { campaign, postId, base64: buf.toString('base64') };
      } else {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object (frameSec | filePath | base64) or a raw image/* upload'));
        }
        args = { campaign, postId, frameSec: body.frameSec, filePath: body.filePath, base64: body.base64, coverUrl: body.coverUrl };
      }
      return sendResult(res, await setCover(args));
    },
  },
  {
    method: 'DELETE', prefix: '/api/plans/', mcpTool: 'clear_cover',
    test: (route) => COVER_PATH_RE.test(route),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(COVER_PATH_RE);
      return sendResult(res, await clearCover({ campaign, postId }));
    },
  },
  // --- Phase D write matrix (every route's MCP twin ships in mcp.mjs) ---
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'plan_create_post',
    test: (route) => POSTS_PATH_RE.test(route),
    handler: jsonRoute(POSTS_PATH_RE, (body, m) => createPost({ campaign: m[1], post: body.post, actor: body.actor })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'plan_bulk_write',
    test: (route) => BULK_PATH_RE.test(route),
    handler: jsonRoute(BULK_PATH_RE, (body, m) => planBulkWrite({ ...body, campaign: m[1] })),
  },
  // Posts from a table and one change in many posts (docs/ux/s3-bulk-frame.md). Both are beta switches;
  // off answers 'disabled'. The undo routes work while they are off.
  { method: 'POST', path: '/api/import', mcpTool: 'plan_import', handler: jsonRoute(/^.*$/, (body) => importPosts(body)) },
  { method: 'POST', path: '/api/import/undo', mcpTool: 'plan_import', handler: jsonRoute(/^.*$/, (body) => undoImport(body)) },
  {
    method: 'GET', path: '/api/import/template', mcpTool: null,
    handler: async (req, res, url) => {
      const { name, bytes } = importTemplate(url.searchParams.get('lang') || 'en');
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${name}"` });
      res.end(bytes);
    },
  },
  { method: 'POST', path: '/api/bulk-edit', mcpTool: 'plan_bulk_write', handler: jsonRoute(/^.*$/, ({ strict, ...body }) => bulkEdit(body)) },
  { method: 'POST', path: '/api/bulk-edit/undo', mcpTool: 'plan_bulk_write', handler: jsonRoute(/^.*$/, (body) => undoEdit(body)) },
  {
    method: 'PATCH', prefix: '/api/plans/', mcpTool: 'plan_update_post',
    test: (route) => POST_PATH_RE.test(route),
    handler: jsonRoute(POST_PATH_RE, (body, m) => updatePost({ campaign: m[1], postId: m[2], ifRev: body.ifRev, fields: body.fields, actor: body.actor })),
  },
  {
    method: 'DELETE', prefix: '/api/plans/', mcpTool: 'plan_delete_post',
    test: (route) => POST_PATH_RE.test(route),
    handler: jsonRoute(POST_PATH_RE, (body, m) => deletePost({ campaign: m[1], postId: m[2], force: body.force, abandonUnreachable: body.abandonUnreachable, actor: body.actor })),
  },
  {
    // Post trash (planner bulk contract 2026-11-01): undo a delete. The deleted post sat in
    // the campaign's trash (30 days); this puts it back where it was. 404 not_in_trash, 409
    // conflict (the id exists again). The client is bound exactly like the DELETE above:
    // handleApi reads clientId from the JSON body (?clientId= on a non-JSON request). The
    // Studio is the owner, so a missing actor means 'owner' (the engage undo routes do the
    // same); the MCP twin requires one. Keeping an approval needs the owner marker, which only
    // the Studio token sets (spec 56): a typed actor "owner" is not enough.
    method: 'POST', prefix: '/api/plans/', mcpTool: 'restore_post',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/restore'),
    handler: jsonRoute(POST_ACTION_RE, (body, m, req) => restorePost({ campaign: m[1], postId: m[2], actor: body.actor || callerName(), [RESTORE_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'approve_post',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/approve'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => approvePost({ campaign: m[1], postId: m[2], actor: body.actor, note: body.note, force: body.force === true, late: body.late ?? null, ifRev: body.ifRev ?? null })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'reject_post',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/reject'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => rejectPost({ campaign: m[1], postId: m[2], actor: body.actor, note: body.note })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'unschedule',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/unschedule'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => unschedulePost({ campaign: m[1], postId: m[2], confirm: body.confirm, actor: body.actor })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'reschedule',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/reschedule'),
    handler: jsonRoute(POST_ACTION_RE, (body, m, req) => reschedulePost({ campaign: m[1], postId: m[2], scheduledAt: body.scheduledAt, confirm: body.confirm, actor: body.actor, [RESTORE_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'mark_posted',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/mark-posted'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => markPosted({ campaign: m[1], postId: m[2], actor: body.actor, externalUrl: body.externalUrl, platform: body.platform })),
  },
  {
    method: 'POST', prefix: '/api/plans/', mcpTool: 'verify_post',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/verify'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => verifyPost({ campaign: m[1], postId: m[2], actor: body.actor })),
  },
  {
    // Edit-after-publish (spec 12, Pattern P4). POST twin of edit_published: push the
    // post's current content to the already-published object on youtube/telegram/
    // discord. confirm rides the body (the Studio confirm dialog is the confirmation);
    // editPublished fails closed without confirm:true (checked INSIDE the fn, so this
    // route and the MCP tool share one gate).
    method: 'POST', prefix: '/api/plans/', mcpTool: 'edit_published',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/edit-published'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => editPublished({ campaign: m[1], postId: m[2], actor: body.actor, confirm: body.confirm })),
  },
  {
    // Discord guild scheduled events (spec 26, Pattern P4). POST twin of
    // discord_schedule_event: create a REAL guild scheduled event from the post's
    // dcEvent intent. confirm rides the body (the PostDetail confirm dialog is the
    // confirmation); discordScheduleEvent fails closed without confirm:true
    // (checked INSIDE the fn, so this route and the MCP tool share one gate).
    method: 'POST', prefix: '/api/plans/', mcpTool: 'discord_schedule_event',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/discord-event'),
    handler: jsonRoute(POST_ACTION_RE, (body, m) => discordScheduleEvent({ campaign: m[1], postId: m[2], actor: body.actor, confirm: body.confirm })),
  },
  {
    // Nostr zaps (spec 20, Pattern P4 write - the MONEY path). POST twin of send_zap:
    // send REAL sats to a published nostr note. confirm rides the body (the Studio
    // modal submit is the confirmation); sendZap fails closed without confirm:true.
    method: 'POST', prefix: '/api/plans/', mcpTool: 'send_zap',
    test: (route) => ZAP_RE.test(route),
    handler: jsonRoute(ZAP_RE, (body, m) => sendZap({ campaign: m[1], postId: m[2], amount: body.amount, comment: body.comment, confirm: body.confirm, actor: body.actor })),
  },
  {
    // Studio fix flow (2026-11-01, lib/agent-fix.mjs): the "Fix with agent" button. Starts the job
    // DETACHED and answers { ok, state:'running', job } at once (the MCP twin waits): a 15-minute
    // child must never hold a browser POST open. Body { clientId } (handleApi binds it).
    method: 'POST', prefix: '/api/plans/', mcpTool: 'agent_fix_post',
    test: (route) => AGENT_FIX_RE.test(route),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(AGENT_FIX_RE);
      try { await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object')); }
      const result = await startAgentFix({ campaign, postId, trigger: 'manual', actor: callerName(), wait: false });
      if (!result.ok && AGENT_FIX_STATUS[result.code]) return sendJson(res, AGENT_FIX_STATUS[result.code], result);
      return sendResult(res, result);
    },
  },
  {
    // The agent's first look at a failure (lib/agent-diagnose.mjs): "Ask agent again". Starts the
    // look DETACHED and answers { ok, state:'running', diagnosis } at once (the MCP twin waits). No
    // agent connected: { ok, state:'unavailable' }, nothing spawned. Body { clientId }.
    method: 'POST', prefix: '/api/plans/', mcpTool: 'agent_diagnose_post',
    test: (route) => AGENT_DIAGNOSE_RE.test(route),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(AGENT_DIAGNOSE_RE);
      try { await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object')); }
      const result = await startAgentDiagnose({ campaign, postId, trigger: 'manual', actor: callerName(), wait: false });
      if (!result.ok && AGENT_FIX_STATUS[result.code]) return sendJson(res, AGENT_FIX_STATUS[result.code], result);
      return sendResult(res, result);
    },
  },
  {
    method: 'GET', prefix: '/api/plans/', mcpTool: 'validate_media',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/validate-media'),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(POST_ACTION_RE);
      return sendResult(res, await validateMedia({ campaign, postId }));
    },
  },
  {
    method: 'GET', prefix: '/api/plans/', mcpTool: 'platform_validate',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/platform-validate'),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(POST_ACTION_RE);
      return sendResult(res, await platformValidate({ campaign, postId }));
    },
  },
  {
    // Pre-submit validation reads (spec 09, Pattern P4 read). GET twin of the
    // presubmit_check MCP tool - names it directly (like platform_validate above)
    // so no API-CONTRACT.md exemption is needed.
    method: 'GET', prefix: '/api/plans/', mcpTool: 'presubmit_check',
    test: (route) => POST_ACTION_RE.test(route) && route.endsWith('/presubmit'),
    handler: async (req, res, url) => {
      const [, campaign, postId] = url.pathname.replace(/\/+$/, '').match(POST_ACTION_RE);
      return sendResult(res, await presubmitCheck({ campaign, postId }));
    },
  },
  // Saved blocks and templates (lib/saved-texts.mjs).
  {
    method: 'GET', path: '/api/saved-texts', mcpTool: 'saved_texts_list',
    handler: (req, res, url) => sendResult(res, listSavedTexts({ kind: url.searchParams.get('kind') || null, q: url.searchParams.get('q') || '' })),
  },
  {
    method: 'POST', path: '/api/saved-texts', mcpTool: 'saved_text_save',
    handler: jsonRoute(/^.*$/, (body) => saveText(body)),
  },
  {
    method: 'POST', path: '/api/saved-texts/delete', mcpTool: 'saved_text_delete',
    handler: jsonRoute(/^.*$/, (body) => deleteText(body)),
  },
  // The calendar's times (lib/planner-faces.mjs).
  {
    method: 'GET', path: '/api/slots', mcpTool: 'plan_next_slot',
    handler: (req, res, url) => {
      const q = (k) => url.searchParams.get(k) || null;
      sendResult(res, nextSlot({
        campaign: q('campaign'), postId: q('postId'), after: q('after'), date: q('date'), days: Number(q('days') || 1), strict: q('strict') === '1',
        platforms: url.searchParams.has('platforms') ? url.searchParams.get('platforms').split(',').filter(Boolean) : null,
      }));
    },
  },
  {
    // Read-only: a POST because the list of posts can be long.
    method: 'POST', path: '/api/slots/moves', mcpTool: 'plan_next_slot',
    handler: jsonRoute(/^.*$/, (body) => moveTargets(body)),
  },
  // The weekly posting times per network (lib/posting-times.mjs). The Studio token makes the change
  // the owner's own; without it the rule for agents applies.
  {
    method: 'GET', path: '/api/slots/times', mcpTool: 'posting_times',
    handler: (req, res, url) => sendResult(res, postingTimes({ networks: url.searchParams.has('networks') ? url.searchParams.get('networks').split(',').filter(Boolean) : null })),
  },
  {
    method: 'POST', path: '/api/slots/times', mcpTool: 'posting_times_set',
    handler: jsonRoute(/^.*$/, (body, m, req) => setPostingTimes({ ...body, [CONFIG_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    method: 'POST', path: '/api/slots/keep', mcpTool: 'plan_keep_both',
    handler: jsonRoute(/^.*$/, (body) => keepBoth(body)),
  },
  {
    method: 'GET', path: '/api/calendar', mcpTool: 'plan_calendar',
    handler: (req, res, url) => {
      const drafts = url.searchParams.get('drafts');
      sendResult(res, planCalendar({ drafts: drafts === null ? null : drafts === '1' }));
    },
  },
  {
    // The address a calendar app reads. It carries no token, so it answers on this Mac only; behind
    // the sign-in (server.mjs checkAuth) the Studio still fetches the file here.
    method: 'GET', path: '/api/calendar.ics', mcpTool: 'plan_calendar',
    handler: (req, res, url) => {
      if (!calendarAddressOn() && !authGateEnabled()) return sendJson(res, 403, errorBody('not_available', 'the calendar address answers only on the computer pendpost runs on'));
      const drafts = url.searchParams.get('drafts');
      const lang = url.searchParams.get('lang');
      const body = calendarText({ drafts: drafts === null ? null : drafts === '1', lang });
      res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Content-Disposition': 'inline; filename="pendpost.ics"' });
      return res.end(body);
    },
  },
  {
    method: 'POST', path: '/api/campaigns', mcpTool: 'campaign_create',
    handler: jsonRoute(/^.*$/, (body) => createCampaign({ id: body.id, name: body.name, note: body.note, timezone: body.timezone, folder: body.folder, actor: body.actor })),
  },
  {
    method: 'POST', prefix: '/api/campaigns/', mcpTool: 'campaign_set_active',
    test: (route) => CAMPAIGN_ACTIVE_RE.test(route),
    handler: jsonRoute(CAMPAIGN_ACTIVE_RE, (body, m) => setCampaignActive({ id: m[1], active: body.active, check: body.check, stopScheduled: body.stopScheduled, actor: body.actor })),
  },
  {
    method: 'POST', prefix: '/api/campaigns/', mcpTool: 'campaign_set_internal',
    test: (route) => CAMPAIGN_INTERNAL_RE.test(route),
    handler: jsonRoute(CAMPAIGN_INTERNAL_RE, (body, m) => setCampaignInternal({ id: m[1], internal: body.internal, actor: body.actor })),
  },
  {
    method: 'POST', path: '/api/lint', mcpTool: 'brand_lint',
    handler: jsonRoute(/^.*$/, (body) => Promise.resolve(brandLint({ text: body.text, platform: body.platform }))),
  },
  {
    method: 'POST', path: '/api/accounts/linkedin/refresh', mcpTool: 'token_refresh',
    handler: jsonRoute(/^.*$/, () => tokenRefresh({ platform: 'linkedin' })),
  },
  {
    // X (Twitter) has the same programmatic refresh as LinkedIn (the engine's
    // REFRESH_ENGINES carries both); both faces map to the one token_refresh tool,
    // which already dispatches by platform. No new tool needed (parity stays 1 tool,
    // 2 routes - the tool is reachable from the API face, the rule parity enforces).
    method: 'POST', path: '/api/accounts/x/refresh', mcpTool: 'token_refresh',
    handler: jsonRoute(/^.*$/, () => tokenRefresh({ platform: 'x' })),
  },
  {
    // Edit the connected X profile (name/bio/url/location/image/banner) via the
    // v1.1 account/* path. Fail-closed in lockstep with the MCP twin
    // (lib/mcp.mjs x_update_profile): a REAL account change, so a missing/false
    // confirm short-circuits BEFORE the engine; probe:true is the read-only
    // access-tier check and needs no confirm. image/banner are local file paths.
    method: 'POST', path: '/api/accounts/x/profile', mcpTool: 'x_update_profile',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      if (body.probe !== true && body.confirm !== true) {
        return sendJson(res, 428, errorBody('needs_confirm', 'x_update_profile makes a REAL change to the live X profile - pass confirm: true (use probe: true for a read-only access-tier check).'));
      }
      return sendResult(res, await xUpdateProfile({
        name: typeof body.name === 'string' ? body.name : undefined,
        bio: typeof body.bio === 'string' ? body.bio : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
        location: typeof body.location === 'string' ? body.location : undefined,
        image: typeof body.image === 'string' ? body.image : undefined,
        banner: typeof body.banner === 'string' ? body.banner : undefined,
        probe: body.probe === true,
        actor: typeof body.actor === 'string' ? body.actor : 'ui',
      }));
    },
  },
  {
    // Cross-lane profile edit (spec 28): the confirm gate lives INSIDE
    // mastodonUpdateProfile/nostrUpdateProfile/telegramUpdateProfile/
    // youtubeUpdateProfile (the shared profileUpdate() helper in writes.mjs), so
    // this route and the MCP tools share ONE gate (unlike x_update_profile above,
    // whose gate is duplicated on both faces) - probe:true bypasses it (read-only).
    method: 'POST', path: '/api/accounts/mastodon/profile', mcpTool: 'mastodon_update_profile',
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON')); }
      return sendResult(res, await mastodonUpdateProfile({
        name: typeof body.name === 'string' ? body.name : undefined,
        bio: typeof body.bio === 'string' ? body.bio : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
        image: typeof body.image === 'string' ? body.image : undefined,
        banner: typeof body.banner === 'string' ? body.banner : undefined,
        probe: body.probe === true,
        confirm: body.confirm === true,
        actor: typeof body.actor === 'string' ? body.actor : 'ui',
      }));
    },
  },
  {
    method: 'POST', path: '/api/accounts/nostr/profile', mcpTool: 'nostr_update_profile',
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON')); }
      return sendResult(res, await nostrUpdateProfile({
        name: typeof body.name === 'string' ? body.name : undefined,
        about: typeof body.about === 'string' ? body.about : undefined,
        picture: typeof body.picture === 'string' ? body.picture : undefined,
        nip05: typeof body.nip05 === 'string' ? body.nip05 : undefined,
        website: typeof body.website === 'string' ? body.website : undefined,
        probe: body.probe === true,
        confirm: body.confirm === true,
        actor: typeof body.actor === 'string' ? body.actor : 'ui',
      }));
    },
  },
  {
    method: 'POST', path: '/api/accounts/telegram/profile', mcpTool: 'telegram_update_profile',
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON')); }
      return sendResult(res, await telegramUpdateProfile({
        title: typeof body.title === 'string' ? body.title : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        image: typeof body.image === 'string' ? body.image : undefined,
        probe: body.probe === true,
        confirm: body.confirm === true,
        actor: typeof body.actor === 'string' ? body.actor : 'ui',
      }));
    },
  },
  {
    method: 'POST', path: '/api/accounts/youtube/profile', mcpTool: 'youtube_update_profile',
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON')); }
      return sendResult(res, await youtubeUpdateProfile({
        description: typeof body.description === 'string' ? body.description : undefined,
        keywords: typeof body.keywords === 'string' ? body.keywords : undefined,
        country: typeof body.country === 'string' ? body.country : undefined,
        defaultLanguage: typeof body.defaultLanguage === 'string' ? body.defaultLanguage : undefined,
        localizations: (body.localizations && typeof body.localizations === 'object') ? body.localizations : undefined,
        probe: body.probe === true,
        confirm: body.confirm === true,
        actor: typeof body.actor === 'string' ? body.actor : 'ui',
      }));
    },
  },
  {
    // Optional body.platform scopes the recheck to one lane (the other three are
    // not spawned); absent, every lane is re-probed. force:true always bypasses
    // the 1h auto-floor for a manual recheck. No new route - the same twin as the
    // health_recheck MCP tool.
    // Optional body.root: the workspace root whose .env a hand-run CLI ceremony just wrote
    // (lib/cli-cloud-handoff.mjs). Refused when this pendpost serves a different root, so a
    // ceremony against another workspace never probes or reseals this one's lanes.
    method: 'POST', path: '/api/health/recheck', mcpTool: 'health_recheck',
    handler: jsonRoute(/^.*$/, (body) => {
      if (typeof body.root === 'string' && !sameRoot(body.root, activeRoot())) {
        return errorBody('invalid_input', 'this pendpost serves a different workspace than the one the ceremony wrote', { reason: 'wrong_workspace' });
      }
      return probeAll({ force: true, platform: typeof body.platform === 'string' ? body.platform : null });
    }),
  },
  {
    // Spec 41 S2: the masked paste ceremony for the agent CLI credential. OPERATOR-ONLY,
    // no mcpTool - exactly like POST /api/connect, and for the same reason: entering a
    // credential is a human dashboard action, never an agent tool. config_set can never
    // reach this (the key is not in IDENTIFIER_ENV_KEYS), and nothing reads the value back:
    // there is no GET twin, the token is absent from config.mjs's secrets() display map, and
    // the only consumer is the env of the child pendpost spawns for the owner.
    // Declared agent-only in docs/plans/platform/API-CONTRACT.md.
    method: 'POST', path: '/api/agent/connect', mcpTool: null, ownerOnly: true,
    handler: jsonRoute(/^.*$/, (body) => {
      const provider = cleanArg(body.provider) || 'claude-code';
      const def = AGENT_PROVIDERS[provider];
      if (!def || !isSupportedProvider(provider)) return errorBody('invalid_input', `unknown or unsupported agent provider "${provider}"`);
      const token = cleanArg(body.token);
      if (!token) return errorBody('invalid_input', 'a token is required - run the provider\'s auth command and paste the result');
      const e = badArg(token);
      if (e) return errorBody('invalid_input', `token ${e}`);
      // An API key and a subscription token are told apart by SHAPE, not by asking the
      // owner to classify their own paste: sk-ant-api... is a key, anything else is the
      // setup-token output. Getting this wrong would store the value under a var the
      // provider does not read, and the probe would then fail for a reason the operator
      // could not possibly guess from the error.
      const key = /^sk-ant-api/.test(token) ? 'ANTHROPIC_API_KEY' : def.credentialVars[0];
      // Whitelist-bounded: the ONLY keys that can reach writeEnvVars here are the ones this
      // provider declares. The value is never logged, echoed or returned.
      if (!def.credentialVars.includes(key)) return errorBody('invalid_input', 'not a credential this provider reads');
      try { writeEnvVars({ [key]: token }); } catch { return errorBody('invalid_input', 'could not persist the token'); }
      chooseAgentProvider(provider);
      return { ok: true, provider, stored: key };
    }),
  },
  {
    // The same credential without a terminal: pendpost runs `claude setup-token` for the owner
    // (lib/agent-login.mjs) and stores what it prints. OPERATOR-ONLY like the paste above. An
    // empty body starts it, { code } types the code the sign-in page showed, { cancel: true }
    // ends it. The answer is only ever { state, code, authUrl, at }, or a `reason`.
    method: 'POST', path: '/api/agent/login', mcpTool: null, ownerOnly: true,
    handler: jsonRoute(/^.*$/, (body) => {
      const root = activeRoot();
      const out = body.cancel === true ? cancelAgentLogin()
        : body.code !== undefined ? typeAgentLoginCode(body.code)
          : startAgentLogin({ onToken: (token) => withClient(root, () => {
            writeEnvVars({ [AGENT_PROVIDERS['claude-code'].credentialVars[0]]: token });
            chooseAgentProvider('claude-code');
          }) });
      return out.error ? { ...errorBody('invalid_input', `the sign-in cannot run: ${out.error}`), reason: out.error } : { ok: true, ...out };
    }),
  },
  { method: 'GET', path: '/api/agent/login', mcpTool: null, handler: (req, res) => sendResult(res, { ok: true, ...readAgentLogin() }) },
  {
    // WP9: adopt the agent credential ANOTHER client already holds - "use the same agent as
    // {client}". OPERATOR-ONLY, no mcpTool, exactly like /api/agent/connect and for the same
    // reason: moving a credential is a human dashboard action, never an agent tool. The copy
    // happens entirely server-side between the two per-client .env files; the value is never
    // parsed into a response, logged, or echoed. This is the ONE deliberate crossing of the
    // per-client credential isolation, scoped to this route, owner-initiated, agent-unreachable.
    // Declared agent-only in docs/plans/platform/API-CONTRACT.md.
    method: 'POST', path: '/api/agent/adopt', mcpTool: null, ownerOnly: true,
    handler: jsonRoute(/^.*$/, (body) => {
      const from = cleanArg(body.fromClient);
      if (!from) return errorBody('invalid_input', 'fromClient is required (the client id to copy the agent credential from)');
      const activeId = activeClientId();
      if (from === activeId) return errorBody('invalid_input', 'fromClient is already the active client - nothing to adopt');
      const { clients } = listClients();
      const entry = (clients || []).find((c) => c && c.id === from);
      if (!entry) return errorBody('unknown_campaign', `unknown client: ${from}`);
      if ((entry.status || 'active') !== 'active') return errorBody('invalid_input', `client ${from} is archived - unarchive it before adopting its agent`);
      const provider = cleanArg(body.provider) || 'claude-code';
      const def = AGENT_PROVIDERS[provider];
      if (!def || !isSupportedProvider(provider)) return errorBody('invalid_input', `unknown or unsupported agent provider "${provider}"`);
      const srcEnv = path.join(clientRoot(from), '.env');
      const updates = {};
      for (const k of def.credentialVars) {
        const v = readEnv(k, srcEnv);
        if (v) updates[k] = v;
      }
      if (!Object.keys(updates).length) return errorBody('invalid_input', `client ${from} holds no ${def.label} credential to adopt`);
      try { writeEnvVars(updates); } catch { return errorBody('invalid_input', 'could not persist the token'); }
      const providerSet = chooseAgentProvider(provider);
      return { ok: true, provider, providerSet, stored: Object.keys(updates), from };
    }),
  },
  {
    // Spec 41 S3: prove the operator's agent can actually run Radar research. Spawns the
    // configured provider ONCE and requires it to call pendpost_health back over MCP; `live`
    // only if that call actually landed here. Takes no body - there is one agent per client,
    // and which provider to spawn is config (owner-only), never a request parameter.
    method: 'POST', path: '/api/agent/recheck', mcpTool: 'agent_recheck',
    handler: jsonRoute(/^.*$/, async () => ({ ok: true, agent: await probeAgent() })),
  },
  {
    method: 'GET', path: '/api/config', mcpTool: 'config_get',
    handler: (req, res) => sendResult(res, getConfig()),
  },
  {
    method: 'POST', path: '/api/config', mcpTool: 'config_set',
    // CONFIG_OWNER_ACTION: the Studio's own route is the server-verified owner path for the one
    // value an actor string cannot unlock (posting.radar.agent.extraTools, spec 55). The MCP
    // config_set twin calls setConfig without it. Spec 56: the marker is set ONLY when the
    // request carries this process's Studio token; without it the write runs agent-level.
    handler: jsonRoute(/^.*$/, (body, m, req) => setConfig({ ifRev: body.ifRev, actor: body.actor, set: body.set, [CONFIG_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // The autonomy ledger read (ux-audit R7): the ONE derived read the ledger needs
    // beyond config_get + pendpost_health - the auto-approve dry-run (AU5, "this scope
    // would match N of your last M drafts") and the count of live policy-approvals a
    // revoke would unwind (AU4). Pure derivation over plans, no new engine state.
    // UI-facing read (mcpTool: null): a preview computed for the operator's own toggle.
    method: 'GET', path: '/api/autonomy', mcpTool: null,
    handler: (req, res, url) => {
      const raw = Number(url.searchParams.get('limit'));
      const limit = Number.isInteger(raw) && raw > 0 ? raw : 20;
      sendResult(res, autonomyStatus({ limit }));
    },
  },
  {
    // AU4 revoke-that-unwinds: the write twin of the read above. Owner-only sweep that
    // returns not-yet-published policy approvals to review. Its MCP face is autonomy_revoke.
    method: 'POST', path: '/api/autonomy/revoke', mcpTool: 'autonomy_revoke',
    handler: jsonRoute(/^.*$/, (body) => revokeAutoApprovals({ actor: body.actor })),
  },
  {
    // OPERATOR-ONLY platform disconnect (mcpTool: null, parity-exempt in API-CONTRACT.md):
    // clears EVERY stored credential for the platform from the active client's .env - the
    // inverse of the connect ceremony. Bearing/clearing a credential is a human dashboard
    // action, deliberately NOT an agent tool (same stance as /api/connect). Fail-closed:
    // needs confirm:true (-> 428 via the STATUS map).
    method: 'POST', path: '/api/disconnect', mcpTool: null, ownerOnly: true,
    handler: jsonRoute(/^.*$/, (body) => disconnectPlatform({ platform: body.platform, confirm: body.confirm, actor: body.actor })),
  },
  {
    // OPERATOR-ONLY connect ceremony (mcpTool: null, parity-exempt in API-CONTRACT.md):
    // minting a platform credential is a human dashboard action that bears the user's
    // client secret - deliberately NOT an agent tool. It just kicks off the engine's
    // existing connect command (engine writes the active client's .env); the GUI then
    // polls /api/health/recheck until the lane flips Connected.
    method: 'POST', path: '/api/connect', mcpTool: null, ownerOnly: true,
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object')); }
      const result = startConnect(body);
      if (result.error) return sendJson(res, 400, result.error);
      return sendJson(res, 200, { ok: true, started: true, interactive: result.interactive });
    },
  },
  {
    // Feedback channel for the interactive connect ceremony (operator-only, like
    // POST /api/connect - reading a connect run is not an agent action, mcpTool:null).
    // The GUI polls this while the OAuth child runs: it surfaces the consent URL
    // (when the browser failed to open) or the failure (EADDRINUSE, rejected client)
    // instead of spinning blind. Per active client + ?platform; never exposes the
    // child handle or any secret.
    method: 'GET', path: '/api/connect/status', mcpTool: null,
    handler: (req, res, url) => {
      const platform = cleanArg(url.searchParams.get('platform')).toLowerCase();
      if (!CONNECT_LANES[platform] && !STATIC_LANES[platform]) {
        return sendJson(res, 400, errorBody('invalid_input', `unknown platform "${platform}" (expected youtube | meta | linkedin | x | pinterest | tiktok | telegram | discord | reddit)`));
      }
      return sendJson(res, 200, { ok: true, ...readConnectStatus(platform) });
    },
  },
  {
    method: 'GET', path: '/api/pendpost-health', mcpTool: 'pendpost_health',
    handler: (req, res, url) => {
      const horizon = Number(url.searchParams.get('horizon')) || 5;
      return sendResult(res, pendpostHealth({ horizon }));
    },
  },
  {
    // Read-only publish preview / dry-run (C3). Modeled on pendpost-health: clamp
    // horizon 1..20 (default 5) - publishPreview re-clamps too. The dispatcher
    // already binds this request to the active (or ?clientId) client root, so the
    // preview is per-client scoped without a body. Describes; never publishes.
    method: 'GET', path: '/api/preview', mcpTool: 'publish_preview',
    handler: async (req, res, url) => {
      const horizon = Number(url.searchParams.get('horizon')) || 5;
      const campaign = url.searchParams.get('campaign') || null;
      return sendResult(res, await publishPreview({ horizon, campaign }));
    },
  },
  // --- multi-client ---
  // Reads are safe for agents (client_list / clients_overview have MCP twins). The
  // four non-GET client-admin routes below now ALSO ship MCP twins as GUARDED tools
  // (client_set_active / client_create / client_update / client_archive): each is
  // owner-gated (actor:"owner") and fail-closed (confirm:true), closing the former
  // operator-only carve-out without weakening the "wrong client" anti-goal. They
  // never read or write a credential VALUE (the registry holds non-secret profile
  // data only).
  {
    method: 'GET', path: '/api/clients', mcpTool: 'client_list',
    handler: (req, res) => sendJson(res, 200, clientList()),
  },
  {
    // C4: read-only cross-client roll-up (GET, so parity needs no exemption - it
    // names its mcpTool clients_overview, the new READ tool). This route is
    // matched by the isClientAdmin prefix in handleApi and therefore runs
    // UNSCOPED - intentional: clientsOverview() iterates the registry and binds
    // EACH client's read inside its own withClient(clientRoot(id), ...) scope, so
    // the dispatcher must NOT pre-bind one client. Clamp horizon 1..20 (default
    // 20); clientsOverview re-clamps via pendpostHealth. Describes; never writes.
    method: 'GET', path: '/api/clients/overview', mcpTool: 'clients_overview',
    handler: (req, res, url) => {
      const horizon = Number(url.searchParams.get('horizon')) || 20;
      return sendJson(res, 200, clientsOverview({ horizon }));
    },
  },
  {
    method: 'POST', path: '/api/clients/active', mcpTool: 'client_set_active',
    handler: jsonRoute(/^.*$/, (body) => ownerOnlyProject('switching to another project') || setActiveClient({ id: body.id, actor: body.actor })),
  },
  {
    method: 'POST', path: '/api/clients', mcpTool: 'client_create',
    handler: jsonRoute(/^.*$/, (body) => ownerOnlyProject('creating a project') || createClient({ id: body.id, displayName: body.displayName, logo: body.logo, accent: body.accent, timezone: body.timezone, actor: body.actor })),
  },
  {
    method: 'PATCH', prefix: '/api/clients/', mcpTool: 'client_update',
    test: (route) => CLIENT_ID_RE.test(route),
    handler: jsonRoute(CLIENT_ID_RE, (body, m) => ownerOnlyProject('changing a project', m[1]) || updateClient({ id: m[1], ifRev: body.ifRev, displayName: body.displayName, logo: body.logo, accent: body.accent, timezone: body.timezone, actor: body.actor })),
  },
  {
    method: 'POST', prefix: '/api/clients/', mcpTool: 'client_archive',
    test: (route) => CLIENT_ARCHIVE_RE.test(route),
    // A4 archive safety sweep: archiveClientSweep (lib/writes.mjs) computes the
    // client's in-flight work first, refuses a blind archive over native-scheduled
    // platform objects (needs_confirm + counts), and fans the optional
    // unscheduleInFlight sweep over the existing unschedule verb before archiving.
    handler: jsonRoute(CLIENT_ARCHIVE_RE, (body, m) => ownerOnlyProject('archiving a project', m[1]) || archiveClientSweep({ id: m[1], actor: body.actor, acknowledgeInFlight: body.acknowledgeInFlight === true, unscheduleInFlight: body.unscheduleInFlight === true })),
  },
  // --- client review link reviewers (spec 48 R10) ---
  // The reviewer identities live per-brand in clients/<id>/reviewers.json (a 128-bit
  // token IS the whole identity). These three routes are the operator-face twins of
  // reviewer_list / reviewer_create / reviewer_revoke; the reviewer's own decision
  // face is the FOURTH face (POST /review/<token>/decision on the separate review
  // listener), NOT an /api route, so it has no twin here (its identity is the token,
  // which a loopback caller cannot carry). Matched by the isClientAdmin prefix in
  // handleApi and therefore run UNSCOPED: the clientId comes from the PATH, never a
  // scoping override. reviewer_list is a plain read (any operator actor); create and
  // revoke are OWNER-gated (actor must be "owner") right here, mirroring the MCP twin,
  // so both faces reject a non-owner identically. No credential VALUE is ever touched.
  {
    method: 'GET', prefix: '/api/clients/', mcpTool: 'reviewer_list',
    test: (route) => REVIEWERS_RE.test(route),
    handler: (req, res, url) => {
      const m = url.pathname.replace(/\/+$/, '').match(REVIEWERS_RE);
      return sendResult(res, listReviewers({ clientId: m[1] }));
    },
  },
  {
    method: 'POST', prefix: '/api/clients/', mcpTool: 'reviewer_create',
    test: (route) => REVIEWERS_RE.test(route),
    // Body { name, expiresAt? (nullable, default null) } -> { ok, reviewer, token,
    // actorString }. The token (the whole link) is returned EXACTLY ONCE and is never
    // retrievable again. Owner-gated identically to the MCP reviewer_create twin.
    handler: jsonRoute(REVIEWERS_RE, (body, m) => {
      if (!ownerMay('p', body.actor, { project: m[1] })) {
        return errorBody('invalid_input', 'inviting a reviewer is owner-only: the owner does this in pendpost, or allows agents to.');
      }
      return createReviewer({ clientId: m[1], name: body.name, expiresAt: body.expiresAt ?? null, actor: body.actor });
    }),
  },
  {
    method: 'POST', prefix: '/api/clients/', mcpTool: 'reviewer_revoke',
    test: (route) => REVIEWER_REVOKE_RE.test(route),
    // -> { ok, reviewer } with revoked:true. Idempotent (revoking twice is a no-op
    // success). Owner-gated identically to the MCP reviewer_revoke twin.
    handler: jsonRoute(REVIEWER_REVOKE_RE, (body, m) => {
      if (!ownerMay('p', body.actor, { project: m[1] })) {
        return errorBody('invalid_input', 'revoking a reviewer is owner-only: the owner does this in pendpost. An agent never revokes a client review link.');
      }
      return revokeReviewer({ clientId: m[1], reviewerId: m[2], actor: body.actor });
    }),
  },
  // --- Phase E insights ---
  {
    method: 'GET', path: '/api/insights', mcpTool: 'read_insights',
    // Without arguments the stored metrics of every post. With a period, how it went (lib/numbers.mjs);
    // with course=<campaign>/<post>/<platform>, how one post grew. The agent asks the same function.
    handler: (req, res, url) => sendResult(res, readInsights(Object.fromEntries(url.searchParams), { rows: true })),
  },
  // The followers of a period, from the daily readings (beta, posting.beta.followers).
  { method: 'GET', path: '/api/followers', mcpTool: 'read_followers', handler: (req, res, url) => { const q = Object.fromEntries(url.searchParams); sendResult(res, followersFor({ period: q.period ?? null, from: q.from ?? null, to: q.to ?? null })); } },
  // The report for a client (beta, posting.beta.reports): what it says, its paper, and the PDF.
  { method: 'GET', path: '/api/report', mcpTool: 'read_report', handler: (req, res, url) => sendResult(res, readReportFor(Object.fromEntries(url.searchParams), { rows: true })) },
  {
    method: 'GET', path: '/api/report/page', mcpTool: null,
    handler: (req, res, url) => {
      const q = Object.fromEntries(url.searchParams); const r = reportHtml({ ...q, dark: q.dark === '1' });
      if (!r.ok) return sendResult(res, r);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; img-src 'self' data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'" });
      return res.end(r.html);
    },
  },
  { method: 'POST', path: '/api/report/pdf', mcpTool: 'make_report', handler: jsonRoute(/^.*$/, ({ period, from, to, language, actor }, m, req) => makeReport({ period, from, to, language, actor, owner: isStudioOwner(req) })) },
  { method: 'POST', path: '/api/report/stop', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => stopReport()) },
  { method: 'POST', path: '/api/report/reveal', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ made }) => revealReport({ made: typeof made === 'string' ? made : null })) },
  { method: 'POST', path: '/api/insights/table', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ period, from, to, all }) => saveNumbersTable({ period, from, to, all })) },
  { method: 'POST', path: '/api/insights/table/reveal', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => revealNumbersTable()) },
  // What this user wants to see on a page: a display preference with no effect on posts (API-CONTRACT.md).
  { method: 'GET', path: '/api/view-settings', mcpTool: null, handler: (req, res, url) => sendResult(res, getViewSettings({ page: url.searchParams.get('page') || undefined })) },
  { method: 'POST', path: '/api/view-settings', mcpTool: null, handler: jsonRoute(/^.*$/, (body) => setViewSettings(body)) },
  {
    method: 'POST', path: '/api/insights/fetch', mcpTool: 'fetch_insights',
    handler: jsonRoute(/^.*$/, (body) => fetchNow({ campaign: typeof body.campaign === 'string' ? body.campaign : null, includeMetered: includeMeteredForScope(body.scope) })),
  },
  {
    method: 'GET', path: '/api/digest', mcpTool: 'generate_digest',
    handler: (req, res) => sendResult(res, generateDigest()),
  },
  {
    // Spec 56: hands this process's Studio token to the Studio SPA. Answers ONLY same-origin
    // fetch metadata or one of pendpost's own Origins (sessionRequestAllowed), so a cross-site
    // page, a typed URL and a bare curl are all refused; a CLI reads ~/.pendpost/studio-token instead.
    // no-store so no cache ever holds the token. UI-only read (mcpTool: null): an agent has no
    // business holding owner proof.
    method: 'GET', path: '/api/session', mcpTool: null,
    handler: (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!sessionRequestAllowed(req)) {
        return sendJson(res, 403, errorBody('invalid_input', 'the Studio session is only handed to the Studio itself (same-origin request)'));
      }
      return sendJson(res, 200, { ok: true, header: STUDIO_TOKEN_HEADER, token: studioToken() });
    },
  },
  {
    method: 'GET', path: '/api/health', mcpTool: null,
    handler: (req, res) => {
      const { campaigns, manifestError } = loadPlanStore({ includePosts: false });
      // Overall mock/live for the bug-report prefill in the Help & feedback dialog:
      // a forced PENDPOST_MODE wins, else live if any core lane resolves live.
      const forcedMode = String(process.env.PENDPOST_MODE || '').trim().toLowerCase();
      const overallMode = (forcedMode === 'live' || forcedMode === 'mock')
        ? forcedMode
        : (['meta', 'linkedin', 'youtube', 'x'].some((p) => resolveMode(p) === 'live') ? 'live' : 'mock');
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        // Host facts the browser cannot read, surfaced so the feedback dialog can
        // prefill a bug report (localhost single-user app; never any credential).
        node: process.version,
        os: `${process.platform} ${os.release()}`,
        mode: overallMode,
        now: new Date().toISOString(),
        pid: process.pid,
        uptimeSec: Math.round(process.uptime()),
        campaigns: campaigns.length,
        manifestError,
        schedulerRunning: schedulerRunning(),
        // dev:live READ/COMPOSE-ONLY marker (lib/dev-mode.mjs): true when this is the dev
        // instance pointed at live data - the Studio shows one unobtrusive marker so the
        // operator always knows publishing/approving is disabled here (the daemon owns it).
        devReadonly: isDevReadonly(),
        // Dashboard build status the SPA polls: buildId changes when a background
        // rebuild swaps in a new bundle (-> "update available"); building is true
        // while a rebuild runs (-> "preparing update" indicator). Both read-only.
        buildId: buildId(),
        building: isBuilding(),
        // One-click update status (lib/self-update.mjs): available when upstream is
        // ahead OR commits landed on disk since this process booted; state/waitingFor
        // track an apply in progress and the idle wait before the restart; lastRun
        // says which step failed. Never offered by the read-only dev or mock instance.
        update: selfUpdate.health(),
      });
    },
  },
  {
    // The one-click update's own status, light enough for the Studio to poll every
    // couple of seconds while an update runs (GET /api/health also walks the plan
    // store): the `update` block (running vs target version, the step in progress,
    // the last run) plus the pid and buildId that tell the tab the server restarted
    // and whether a new bundle is served. A read, so no token and no MCP twin.
    method: 'GET', path: '/api/dashboard-update', mcpTool: null,
    handler: (req, res) => {
      sendJson(res, 200, { ok: true, pid: process.pid, buildId: buildId(), building: isBuilding(), update: selfUpdate.health() });
    },
  },
  {
    // One-click update: pull (when upstream is ahead) + rebuild, then a restart
    // into the new code once publishing and agent jobs are idle, all kicked off in
    // the background (the SPA watches /api/health). UI/OPS-ONLY by design (exempted
    // in API-CONTRACT.md): an agent must never pull, rebuild or restart the
    // operator's install. SAFE: lib/self-update.mjs offers it only on a clean,
    // fast-forwardable tree, and scripts/dashboard-build.mjs re-guards live (clean
    // tree, `git pull --ff-only`, which can never clobber local commits).
    method: 'POST', path: '/api/dashboard-update', mcpTool: null,
    handler: (req, res) => {
      // Spec 56: owner-only by nature, so a request without the Studio token is refused
      // outright (not downgraded to agent-level like the owner-marker routes).
      if (!isStudioOwner(req)) return sendJson(res, 403, errorBody('owner_token_required', `the dashboard update needs the Studio token (${STUDIO_TOKEN_HEADER} header)`));
      const { status, body } = selfUpdate.request();
      return sendJson(res, status, body);
    },
  },
  {
    // What's new after an update (docs/specs/whats-new.md): the running version,
    // the release notes newer than the version this install last saw, and the
    // recent ones for the Help dialog. Read from lib/whats-new.json, never fetched.
    method: 'GET', path: '/api/whats-new', mcpTool: null,
    handler: (req, res) => sendJson(res, 200, whatsNew()),
  },
  {
    // The owner read or dismissed the notes: remember the version for this install
    // (data/.whats-new.json). UI-only by design: a Studio display preference with no
    // effect on posts, so it needs no token and no MCP twin (API-CONTRACT.md).
    method: 'POST', path: '/api/whats-new/seen', mcpTool: null,
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object')); }
      const version = body.version || VERSION;
      if (!/^\d+\.\d+\.\d+$/.test(version) || compareVersions(version, VERSION) > 0) {
        return sendJson(res, 400, errorBody('invalid_input', `version must be x.y.z and not newer than the running ${VERSION}`));
      }
      // `npm run dev:live` reads the live workspace: it never writes the owner's marker.
      if (isDevReadonly()) return sendJson(res, 200, whatsNew());
      try { markSeen(version); } catch (err) { return sendJson(res, 500, errorBody('engine_failure', `could not remember the seen version: ${err.message}`)); }
      return sendJson(res, 200, whatsNew());
    },
  },
  {
    // The opt-in anonymous install ping (lib/install-ping.mjs): on or off, and when the last
    // weekly ping went out. Never the install id. Read by the one switch in Settings.
    method: 'GET', path: '/api/install-ping', mcpTool: null,
    handler: (req, res) => sendJson(res, 200, { ok: true, ...installPingStatus() }),
  },
  {
    // Turn the install ping on or off (off deletes the stored id). OWNER-ONLY and deliberately
    // without an MCP twin: sending anything off the machine is the owner's consent to give,
    // never an agent's (API-CONTRACT.md parity exemptions). The read-only dev instance refuses,
    // so `npm run dev:live` never writes the live workspace's opt-in.
    method: 'POST', path: '/api/install-ping', mcpTool: null, ownerOnly: true,
    handler: async (req, res) => {
      let body;
      try { body = await readJsonBody(req); } catch { return sendJson(res, 400, errorBody('invalid_input', 'body must be a JSON object')); }
      if (typeof body.enabled !== 'boolean') return sendJson(res, 400, errorBody('invalid_input', 'enabled must be true or false'));
      if (isDevReadonly()) return sendJson(res, 403, errorBody('dev_readonly', 'the read-only dev instance does not change the install ping'));
      try { return sendJson(res, 200, { ok: true, ...setInstallPing(body.enabled) }); } catch (err) {
        return sendJson(res, 500, errorBody('engine_failure', `could not change the install ping: ${err.message}`));
      }
    },
  },
  // Messages to the owner, the backup and the download (lib/messages.mjs, lib/backup.mjs,
  // lib/export.mjs). All OWNER-ONLY and without an MCP twin, reads included: they name the owner's
  // Telegram and folders on this computer. Agents read what was told and when the last copy was made
  // in pendpost_health.
  // The keys of the agents (lib/agent-keys.mjs). Owner-only and without a tool: an agent that could
  // make itself a second key could approve its own posts with it.
  { method: 'GET', path: '/api/agent-permission', mcpTool: 'agent_permission', handler: (req, res) => sendResult(res, isStudioOwner(req) ? permissionStatus() : permissionForAgent()) },
  { method: 'POST', path: '/api/agent-permission', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, setPermission) },
  { method: 'POST', path: '/api/agent-permission/answer', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, answerRequest) },
  { method: 'GET', path: '/api/agent-keys', mcpTool: null, ownerOnly: true, handler: (req, res) => sendResult(res, listAgentKeys()) },
  { method: 'POST', path: '/api/agent-keys', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ name }) => createAgentKey({ name })) },
  { method: 'POST', path: '/api/agent-keys/remove', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ id }) => removeAgentKey({ id })) },
  { method: 'GET', path: '/api/messages', mcpTool: null, ownerOnly: true, handler: async (req, res) => sendResult(res, await messagesOverview()) },
  { method: 'POST', path: '/api/messages', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, setMessageSettings) },
  { method: 'POST', path: '/api/messages/test', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => sendTestMessage()) },
  { method: 'POST', path: '/api/messages/resend', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => resendTelegram()) },
  { method: 'POST', path: '/api/messages/mute', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, muteCause) },
  { method: 'POST', path: '/api/messages/telegram/find', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ project }) => findTelegramChats({ project })) },
  { method: 'POST', path: '/api/messages/telegram/confirm', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ ref }) => confirmTelegramChat({ ref })) },
  { method: 'GET', path: '/api/backup', mcpTool: null, ownerOnly: true, handler: (req, res) => sendResult(res, { ok: true, ...backupStatus() }) },
  { method: 'POST', path: '/api/backup', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ on, folder, keep }) => setBackup({ on, folder, keep })) },
  { method: 'POST', path: '/api/backup/run', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => { runBackup(); return { ok: true, ...backupStatus() }; }) },
  { method: 'GET', path: '/api/backup/folders', mcpTool: null, ownerOnly: true, handler: (req, res) => sendResult(res, folderSuggestions()) },
  { method: 'POST', path: '/api/backup/copies', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ folder }) => listCopies({ folder })) },
  { method: 'POST', path: '/api/backup/restore', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ folder, copy, project }) => restoreProject({ folder, copy, project })) },
  { method: 'POST', path: '/api/backup/restore/start', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ id, stopOriginal }) => startRestored({ id, stopOriginal })) },
  { method: 'POST', path: '/api/backup/restore/delete', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ id }) => deleteRestored({ id })) },
  { method: 'GET', path: '/api/export', mcpTool: null, ownerOnly: true, handler: (req, res, url) => sendResult(res, url.searchParams.get('project') ? exportInfo({ project: url.searchParams.get('project') }) : exportStatus()) },
  { method: 'POST', path: '/api/export', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, ({ project, media }) => startExport({ project, media })) },
  { method: 'POST', path: '/api/export/cancel', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => cancelExport()) },
  { method: 'POST', path: '/api/export/reveal', mcpTool: null, ownerOnly: true, handler: jsonRoute(/^.*$/, () => revealExport()) },
  {
    method: 'GET', path: '/api/plans', mcpTool: 'plan_list',
    handler: (req, res) => {
      const { campaigns, manifestError } = loadPlanStore();
      sendJson(res, 200, { campaigns, manifestError, schedulerRunning: schedulerRunning() });
    },
  },
  {
    method: 'GET', prefix: '/api/plans/', mcpTool: 'plan_get',
    handler: (req, res, url, route) => {
      let id;
      try {
        id = decodeURIComponent(url.pathname.replace(/\/+$/, '').slice(route.prefix.length));
      } catch {
        return sendJson(res, 404, errorBody('unknown_campaign', 'campaign id is not valid percent-encoding'));
      }
      const { campaign, manifestError } = findCampaign(id);
      if (campaign) return sendJson(res, 200, campaign);
      if (manifestError) return sendJson(res, 503, errorBody('manifest_error', manifestError));
      return sendJson(res, 404, errorBody('unknown_campaign', `unknown campaign: ${id}`));
    },
  },
  {
    method: 'POST', path: '/api/assets/upload', mcpTool: 'asset_upload',
    handler: async (req, res, url) => {
      // Raw binary body (video/* or image/*); filename + actor ride the query
      // string (the CORS header allowlist is fixed, so no custom upload headers).
      const filename = url.searchParams.get('filename');
      const actor = claimActor(url.searchParams.get('actor') || undefined) || callerName();
      let buf;
      try {
        buf = await readBodyRaw(req, 200 * 1024 * 1024);
      } catch (err) {
        return sendJson(res, 413, errorBody('invalid_input', err.message));
      }
      // Pass the raw readBodyRaw Buffer straight through - no base64 encode/decode
      // round-trip (C8). The MCP face keeps its base64/filePath branches.
      return sendResult(res, await uploadAsset({ filename, bytes: buf, actor }));
    },
  },
  {
    // UI-facing read (mcpTool: null): the card a link gets on Bluesky, for the preview in the post
    // form. Reads one public page (lib/link-card.mjs). The demo asks nobody.
    method: 'GET', path: '/api/link-card', mcpTool: null,
    handler: async (req, res, url) => {
      const link = String(url.searchParams.get('url') || '');
      if (!betaOn('blueskyPosts')) return sendResult(res, errorBody('disabled', betaOffMessage('blueskyPosts'), { feature: 'blueskyPosts' }));
      if (!/^https?:\/\/\S+$/i.test(link) || link.length > 2000) return sendJson(res, 400, errorBody('invalid_input', 'url must be a web address'));
      const { readLinkCard, cardHost } = await import('./link-card.mjs');
      const { title, description, host, read } = resolveMode('bluesky') === 'mock' ? { title: cardHost(link), description: '', host: cardHost(link), read: false } : await readLinkCard(link);
      return sendJson(res, 200, { ok: true, url: link, title, description, host, read });
    },
  },
  {
    method: 'GET', path: '/api/assets', mcpTool: 'assets_list',
    handler: async (req, res) => sendJson(res, 200, await scanAssets()),
  },
  // C2: rename one asset (POST, new name in the body). Declared BEFORE the bare
  // DELETE /api/assets/<name> so the /rename action is matched first (the bare
  // name regex ends at the name and never absorbs /rename anyway, but keeping the
  // more-specific route first mirrors the cover-before-bare-plan declaration).
  {
    method: 'POST', prefix: '/api/assets/', mcpTool: 'rename_asset',
    test: (route) => ASSET_RENAME_RE.test(route),
    handler: jsonRoute(ASSET_RENAME_RE, (body, m) => renameAsset({ file: decodeURIComponent(m[1]), toName: body.toName, confirm: body.confirm, actor: body.actor })),
  },
  // C2: delete one asset (DELETE; actor + confirm ride the JSON body, modeled on
  // the clear_cover DELETE handler). In-use-protected + confirm-gated in
  // writes.mjs#deleteAsset; needs_confirm -> 428 via the STATUS map.
  {
    method: 'DELETE', prefix: '/api/assets/', mcpTool: 'delete_asset',
    test: (route) => ASSET_NAME_RE.test(route),
    handler: jsonRoute(ASSET_NAME_RE, (body, m) => deleteAsset({ file: decodeURIComponent(m[1]), confirm: body.confirm, actor: body.actor })),
  },
  // Free disk space after posting (docs/specs/media-cleanup.md): dryRun defaults to true, so a
  // body-less POST only reports. The Studio face is the Settings switch (the daily run); this
  // on-demand twin is the agent's (agentOnly in API-CONTRACT.md).
  {
    method: 'POST', path: '/api/media/cleanup', mcpTool: 'media_cleanup',
    handler: jsonRoute(/^.*$/, (body) => mediaCleanup({ dryRun: body.dryRun === undefined ? true : body.dryRun, allDone: body.allDone === undefined ? false : body.allDone, actor: body.actor })),
  },
  // Media after posting (docs/specs/media-cleanup.md section 5.5): set the choice for many posts
  // (the Studio file row sends one) and read one post's mode + fate for the row.
  {
    method: 'POST', path: '/api/media/after-post', mcpTool: 'media_after_post',
    handler: jsonRoute(/^.*$/, (body) => setMediaAfterPost({ posts: body.posts, mode: body.mode, graceDays: body.graceDays, actor: body.actor })),
  },
  {
    // UI-facing read (mcpTool: null): the agent reads the same fate in media_after_post's
    // results and plan_get's mediaAfterPost field.
    method: 'GET', path: '/api/media/after-post', mcpTool: null,
    handler: (req, res, url) => sendResult(res, getMediaAfterPost({ campaign: url.searchParams.get('campaign'), postId: url.searchParams.get('postId') })),
  },
  {
    method: 'GET', path: '/api/accounts', mcpTool: 'account_status',
    handler: (req, res) => sendJson(res, 200, accountStatus()),
  },
  {
    // Connected-account discovery (spec 22, Pattern P4-read): who a lane authenticates
    // as + which assets it can manage. GET twin of the connect_discover MCP tool; a READ
    // needs no mcpTool (parity §E) - connect_discover is exempted in API-CONTRACT.md.
    // Always 200 with a structured body (populated / empty / needsScope / auth-error) so
    // the Studio DiscoveryBlock renders an honest state. Client-scoped by handleApi.
    method: 'GET', prefix: '/api/accounts/', mcpTool: null,
    test: (route) => ACCOUNT_DISCOVER_RE.test(route),
    handler: async (req, res, url) => {
      const [, platform] = url.pathname.replace(/\/+$/, '').match(ACCOUNT_DISCOVER_RE);
      return sendJson(res, 200, await connectDiscover({ platform }));
    },
  },
  {
    method: 'GET', path: '/api/activity', mcpTool: 'activity_log',
    handler: (req, res, url) => {
      const limit = Number(url.searchParams.get('limit')) || 100;
      sendJson(res, 200, { activity: getActivity(limit), schedulerRunning: schedulerRunning() });
    },
  },
  {
    // The inbound-engagement (inbox) seam READ (spec 02, Pattern P6): the normalized
    // comments on one POSTED post. GET twin of the list_comments MCP tool. Always
    // 200 with a structured body (populated / empty / needsScope) so the Studio panel
    // renders an honest state rather than a thrown error; a lookup error is ok:false.
    // Client-scoped by the handleApi binding. Pull-on-demand; never persisted.
    method: 'GET', path: '/api/comments', mcpTool: 'list_comments',
    handler: async (req, res, url) => {
      const campaign = url.searchParams.get('campaign');
      const postId = url.searchParams.get('postId');
      const platform = url.searchParams.get('platform');
      const objectId = url.searchParams.get('objectId');
      return sendJson(res, 200, await listComments({ campaign, postId, platform: platform || null, objectId: objectId || null }));
    },
  },
  {
    // Inbox seam WRITE: reply to one comment (paired twin of reply_to_comment). A
    // real platform write, but NOT a scheduled publish - operator-triggered, required
    // actor, logged as a 'comment-reply' Activity entry; never touches approval.
    // B2 confirm gate lives inside replyToComment, so this twin inherits it: a bare
    // non-owner call (curl, an agent hitting REST directly) returns needs_confirm ->
    // 428 here (via ERROR_STATUS); the Studio panel posts actor:'owner' and is untouched.
    method: 'POST', path: '/api/comments/reply', mcpTool: 'reply_to_comment',
    handler: jsonRoute(/^.*$/, (body) => replyToComment({ campaign: body.campaign, postId: body.postId, commentId: body.commentId, text: body.text, platform: body.platform, actor: body.actor, confirm: body.confirm, author: body.author, again: body.again })),
  },
  {
    // Inbound-reply round-trip WRITE (spec 23): answer one inbound X Activity event
    // (paired twin of reply_to_inbound_event, twin of GET /api/cloud/events). Routes by
    // the stored event's type - mention/comment -> a tweet reply, message -> a DM,
    // reaction/follow -> not_repliable. A real platform write, but NOT a scheduled
    // publish - operator-triggered, required actor, logged as an 'inbound-reply'/
    // 'inbound-dm' Activity entry; never touches approval. The B2 confirm gate lives
    // inside replyToInboundEvent, so this twin inherits it - a bare non-owner call
    // returns needs_confirm -> 428 here (via ERROR_STATUS); the Studio inbox posts
    // actor:'owner' and is untouched.
    method: 'POST', path: '/api/inbound/reply', mcpTool: 'reply_to_inbound_event',
    handler: jsonRoute(/^.*$/, (body) => replyToInboundEvent({ actor: body.actor, eventId: body.eventId, text: body.text, confirm: body.confirm, clientId: body.clientId, again: body.again })),
  },
  {
    // Inbox seam DESTRUCTIVE WRITE (spec 06): moderate one comment (paired twin of
    // moderate_comment). Hide/delete/hold/approve/spam/remove via the lane's moderation
    // REST - operator-triggered, required actor, logged as a 'comment-moderate' Activity
    // entry; never touches approval. The CONTENT-SUPPRESSING actions (delete/hide/remove/
    // spam) are confirm-gated inside moderateComment, so a bare curl without confirm:true
    // returns needs_confirm -> 428 here (via ERROR_STATUS, matching publish_due_run); the
    // GUI posts confirm:true after its inline confirm. An unsupported lane/action returns
    // unsupported_action rather than a false success.
    method: 'POST', path: '/api/comments/moderate', mcpTool: 'moderate_comment',
    handler: jsonRoute(/^.*$/, (body) => moderateComment({ campaign: body.campaign, postId: body.postId, commentId: body.commentId, platform: body.platform, action: body.action, actor: body.actor, confirm: body.confirm })),
  },
  {
    // Inbox seam WRITE (spec 24): react to one comment/mention (paired twin of
    // react_to_post). Like/favourite/boost/emoji via the lane's reaction REST -
    // operator-triggered, required actor, logged as a 'comment-react' Activity entry;
    // never touches approval. NOT destructive and NOT confirm-gated (react is idempotent;
    // remove:true un-reacts). An unsupported lane/reaction returns unsupported_reaction
    // rather than a false success; a missing tier returns not_configured with the scope.
    method: 'POST', path: '/api/comments/react', mcpTool: 'react_to_post',
    handler: jsonRoute(/^.*$/, (body) => reactToPost({ campaign: body.campaign, postId: body.postId, commentId: body.commentId, platform: body.platform, reaction: body.reaction, emoji: body.emoji, remove: body.remove, actor: body.actor, authorPubkey: body.authorPubkey })),
  },
  {
    // Own-post comment monitor READ (own-post comment inbox): the aggregated unanswered
    // comments across THIS client's recently-published posts, grouped by post, newest
    // comment first. GET twin of the comment_inbox MCP tool - the third face the sweep
    // (state.comments) feeds, so the Studio + an agent see the SAME unanswered set without
    // opening every post. Distinct from GET /api/comments (one post's live thread): this is
    // the cross-post inbox the sweep maintains. Client-scoped by the handleApi binding.
    method: 'GET', path: '/api/comments/inbox', mcpTool: 'comment_inbox',
    handler: async (req, res) => sendJson(res, 200, commentInbox()),
  },
  {
    // Own-post comment monitor REFRESH (check now): force one sweep of this client's
    // recently-published posts, then return the fresh inbox. Twin of comment_inbox_refresh.
    // The on-demand path the "Check now" control drives, bypassing the interval cadence
    // clock (not the enabled gate - OFF stays inert). READ-only against the platforms.
    method: 'POST', path: '/api/comments/inbox/refresh', mcpTool: 'comment_inbox_refresh',
    handler: jsonRoute(/^.*$/, async () => { await commentSweep({ force: true }); return commentInbox(); }),
  },
  {
    // Own-post comment monitor RESOLVE: mark one comment handled (the owner replied or
    // dismissed it) so it leaves the unanswered set and the next sweep never re-surfaces it.
    // Twin of comment_resolve. Not a platform write - it only stamps the local seen-ledger;
    // the actual reply goes through POST /api/comments/reply (unchanged). Idempotent.
    method: 'POST', path: '/api/comments/inbox/resolve', mcpTool: 'comment_resolve',
    handler: jsonRoute(/^.*$/, (body) => resolveComment({ key: body.key, keys: body.keys, reason: body.reason, actor: body.actor, hidePerson: body.hidePerson })),
  },
  {
    // Bring back what was marked done in the last 14 days. Twin of comment_reopen; local only.
    method: 'POST', path: '/api/comments/inbox/reopen', mcpTool: 'comment_reopen',
    handler: jsonRoute(/^.*$/, (body) => reopenComment({ key: body.key, keys: body.keys, person: body.person, actor: body.actor })),
  },
  {
    // GBP reviews READ (spec 03, Pattern P6 engagement). GET twin of the list_reviews
    // MCP tool - named directly (like presubmit_check) so no API-CONTRACT.md exemption
    // is needed. Location-scoped (no campaign/postId). Always 200 with a structured body
    // (populated / empty / needsScope) so the Studio inbox renders an honest state; an
    // ok:false read surfaces as the inbox error state, never the empty copy. New reviews
    // are logged as review-received Activity entries. Client-scoped by handleApi.
    method: 'GET', path: '/api/reviews', mcpTool: 'list_reviews',
    handler: async (req, res, url) => {
      const limit = Number(url.searchParams.get('limit'));
      return sendJson(res, 200, await listReviews({ limit: Number.isInteger(limit) ? limit : undefined }));
    },
  },
  {
    // GBP review reply WRITE (spec 03): upsert/remove the owner reply on one review
    // (paired twin of reply_to_review). A real platform write, but NOT a scheduled
    // publish - operator-triggered, required actor, logged as a 'review-reply' Activity
    // entry; never touches approval. Reversible, but still public text posted
    // immediately: the B2 confirm gate lives inside replyToReview, so this twin
    // inherits it - a bare non-owner call returns needs_confirm -> 428 here; the
    // Studio panel posts actor:'owner' and is untouched.
    method: 'POST', path: '/api/reviews/reply', mcpTool: 'reply_to_review',
    handler: jsonRoute(/^.*$/, (body) => replyToReview({ reviewId: body.reviewId, text: body.text, actor: body.actor, confirm: body.confirm, again: body.again })),
  },
  {
    // Relationship memory READ (spec 49 R12, Pattern P4-read). GET twin of the list_engagers
    // MCP tool - named directly (like list_reviews) so no API-CONTRACT.md exemption is needed.
    // With lane+handle, one person's accreted history (the popover's source of truth); without,
    // the full brand list. NEVER gated: the operator's own popover always reads (the agentRead
    // opt-in gates ONLY the MCP tool, not this REST read). Local-only, never a network call.
    // Client-scoped by handleApi. Always ok:true (a corrupt store degrades to empty).
    method: 'GET', path: '/api/engagers', mcpTool: 'list_engagers',
    handler: (req, res, url) => {
      const lane = url.searchParams.get('lane');
      const handle = url.searchParams.get('handle');
      const limitRaw = Number(url.searchParams.get('limit'));
      return sendJson(res, 200, readEngagers({ lane: lane || undefined, handle: handle || undefined, limit: Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : undefined }));
    },
  },
  {
    // Relationship memory WRITE (spec 49 S6): forget a person (paired twin of forget_engager).
    // DESTRUCTIVE + confirm-gated INSIDE forgetEngagerVerb, so a bare curl without confirm:true
    // returns needs_confirm -> 428 here (via ERROR_STATUS); the GUI posts confirm:true after its
    // inline ForgetConfirm. Local-only; never touches the two records of any linked pair.
    method: 'POST', path: '/api/engagers/forget', mcpTool: 'forget_engager',
    handler: jsonRoute(/^.*$/, (body) => forgetEngagerVerb({ lane: body.lane, handle: body.handle, confirm: body.confirm })),
  },
  {
    // Relationship memory WRITE (spec 49 S6u): un-forget a person (paired twin of
    // unforget_engager). Restorative, NOT confirm-gated - it only clears the tombstone so
    // accretion resumes; it never resurrects the erased history. Local-only.
    method: 'POST', path: '/api/engagers/unforget', mcpTool: 'unforget_engager',
    handler: jsonRoute(/^.*$/, (body) => unforgetEngagerVerb({ lane: body.lane, handle: body.handle })),
  },
  {
    // Relationship memory WRITE (spec 49 S4c): link two people (paired twin of link_engagers).
    // A stored ASSOCIATION, NOT a merge - both records stay separate; additive, NOT confirm-
    // gated, idempotent. Body shape { a:{lane,handle}, b:{lane,handle} }. Local-only.
    method: 'POST', path: '/api/engagers/link', mcpTool: 'link_engagers',
    handler: jsonRoute(/^.*$/, (body) => linkEngagersVerb({ a: body.a, b: body.b })),
  },
  {
    // Relationship memory WRITE (spec 49 S4u): un-link two people (paired twin of
    // unlink_engagers). CONFIRM-gated inside unlinkEngagersVerb (removes an operator decision;
    // still lossless since nothing was merged) - a bare call returns needs_confirm -> 428 here.
    // Body shape { a:{lane,handle}, b:{lane,handle}, confirm }. Local-only.
    method: 'POST', path: '/api/engagers/unlink', mcpTool: 'unlink_engagers',
    handler: jsonRoute(/^.*$/, (body) => unlinkEngagersVerb({ a: body.a, b: body.b, confirm: body.confirm })),
  },
  {
    // Relationship memory WRITE (spec 49 S4): dismiss a cross-lane GUESS (record it so the
    // suggestion stops re-surfacing). GUI/REST-ONLY by design - there is deliberately NO MCP
    // twin (the dismissible hint is an operator affordance on the popover, not an agent verb),
    // so this route carries mcpTool:null and is a documented uiOnly parity exemption in
    // API-CONTRACT.md. Idempotent, no confirm. Body shape { a:{lane,handle}, b:{lane,handle} }.
    method: 'POST', path: '/api/engagers/dismiss-link', mcpTool: null,
    handler: jsonRoute(/^.*$/, (body) => dismissLinkVerb({ a: body.a, b: body.b })),
  },
  {
    // Radar (beta) scan READ (spec 32, Pattern P4-read). GET twin of the radar_scan MCP
    // tool - named directly (like list_reviews) so no API-CONTRACT.md exemption is
    // needed. Runs the project's saved queries + returns the ranked signal feed. Always
    // 200 with a structured body (enabled+scanned / disabled / per-source degrade) so the
    // Radar Studio panel renders an honest state; the seam never throws. queryId narrows
    // to one saved query. Client-scoped by handleApi. Never a publish.
    method: 'GET', path: '/api/radar/scan', mcpTool: 'radar_scan',
    handler: async (req, res, url) => {
      const queryId = url.searchParams.get('queryId');
      return sendJson(res, 200, await runRadarScan({ queryId: queryId || null }));
    },
  },
  {
    // Radar (beta) author-reply check (spec 44). POST twin of radar_followup_check - the
    // on-demand "check now" the panel's refresh control fires. Forces a reconcile past the
    // 24h clock: re-reads our posted replies' threads to surface an author reply. READ-only
    // (reaches the platforms to read, never to write). Always 200 with a structured body.
    method: 'POST', path: '/api/radar/followup', mcpTool: 'radar_followup_check',
    handler: jsonRoute(/^.*$/, () => radarFollowupCheck({})),
  },
  {
    // Radar (beta) list READ (spec 32, Pattern P4-read). GET twin of the radar_list MCP
    // tool. A PURE cache read of state.radar (never scans, never reaches a platform),
    // with client-side filters (source/action/minScore/queryId). Always 200 with a
    // structured body so the panel renders an honest state. Client-scoped by handleApi.
    method: 'GET', path: '/api/radar', mcpTool: 'radar_list',
    handler: async (req, res, url) => {
      const source = url.searchParams.get('source');
      const action = url.searchParams.get('action');
      const minScoreRaw = url.searchParams.get('minScore');
      const queryId = url.searchParams.get('queryId');
      const view = url.searchParams.get('view');
      return sendJson(res, 200, await listRadar({
        source: source || null,
        action: action || null,
        minScore: minScoreRaw != null && minScoreRaw !== '' ? Number(minScoreRaw) : undefined,
        queryId: queryId || null,
        view: view || null,
      }));
    },
  },
  {
    // Radar (beta) triage WRITE (spec 32, Pattern P4): dismiss/watch/clear one cached
    // signal (paired twin of radar_triage). A LOCAL state write - no platform reach,
    // idempotent, never touches approval. Makes US6/US7 durable across page/client changes.
    method: 'POST', path: '/api/radar/triage', mcpTool: 'radar_triage',
    // feedback:'less'|'more' (2026-09-25) steers the scanning agent: less = dismiss + remember
    // as a not-relevant example, more = remember as a more-like-this example (row stays).
    handler: jsonRoute(/^.*$/, (body, m, req) => triageSignal({ source: body.source, externalId: body.externalId, backlogKey: body.backlogKey, action: body.action, feedback: body.feedback, hidePerson: body.hidePerson, actor: body.actor, [RADAR_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // Radar (beta) BULK triage WRITE (granular filters): dismiss a LIST of cached signals in
    // one call (paired twin of radar_triage_bulk). Same LOCAL, idempotent, non-destructive
    // contract as /api/radar/triage - it just fans the single dismiss over an array. A WATCHED
    // signal is NEVER dismissed (engine-side guard); unknown sources are skipped, not fatal.
    method: 'POST', path: '/api/radar/triage-bulk', mcpTool: 'radar_triage_bulk',
    handler: jsonRoute(/^.*$/, (body, m, req) => triageSignalsBulk({ ids: body.ids, action: body.action, actor: body.actor, [RADAR_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // Radar (beta) UNDO WRITE (granular filters): restore signals a dismiss removed - single or
    // bulk. A LOCAL state write, no MCP twin BY DESIGN (GUI-only undo; an agent composes
    // dismiss + rescan/ingest instead, so it is listed in the `routes` parity exemption). It
    // re-inserts the passed signal objects the GUI held and clears their seen-ledger entries so
    // a re-scan does not re-suppress them. Idempotent, never touches approval/publish.
    method: 'POST', path: '/api/radar/restore', mcpTool: null,
    handler: jsonRoute(/^.*$/, (body) => restoreSignals({ signals: body.signals, author: body.author, source: body.source, actor: body.actor })),
  },
  {
    // R5 piece 2 (Pattern P4): record a copy-draft signal posted by hand (paired twin of
    // radar_mark_copy_posted). A LOCAL state write - no platform reach, idempotent, never
    // touches approval. The durable proof a copy draft went out (there is no repliedUrl).
    method: 'POST', path: '/api/radar/mark-copy-posted', mcpTool: 'radar_mark_copy_posted',
    handler: jsonRoute(/^.*$/, (body, m, req) => markCopyPosted({ source: body.source, externalId: body.externalId, postedUrl: body.postedUrl, actor: body.actor, [RADAR_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // Radar (beta) close-the-loop WRITE (spec 34): queue an approval-gated reply to a
    // signal's external thread (paired twin of radar_queue_reply). It creates a PENDING
    // reply-post only - it does NOT post; the platform write happens through the normal
    // approve->publish path. confirm-gated (needs_confirm -> 428). A Radar reply can NEVER
    // auto-approve and needs a DISTINCT approver.
    method: 'POST', path: '/api/radar/reply', mcpTool: 'radar_queue_reply',
    handler: jsonRoute(/^.*$/, (body, m, req) => queueRadarReply({ campaign: body.campaign, signalUrl: body.signalUrl, source: body.source, externalId: body.externalId, parentExternalId: body.parentExternalId, text: body.text, executionMode: body.executionMode, actor: body.actor, confirm: body.confirm, [RADAR_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // Auto-engage TRIAGE report WRITE (spec 50 P1, §7.4): the paired twin of
    // radar_engage_report. A LOCAL state write - it records one decision per signal and queues
    // Action rows; it never posts, likes, follows, messages or approves anything, so it is
    // neither confirm-gated nor destructive. Every hard rule lives INSIDE the verb, so this
    // route is exactly as safe as the MCP face and cannot be the softer of the two. Inert while
    // "Respond for me" is off. Client-scoped by handleApi.
    method: 'POST', path: '/api/radar/engage-report', mcpTool: 'radar_engage_report',
    // P4: the SAME verb also carries a browser batch's results ({ code, results, handleSeen,
    // community }). Which branch runs is decided by the engage fence inside the verb, never by
    // this route, so the two faces cannot diverge on it.
    handler: jsonRoute(/^.*$/, (body) => radarEngageReport({
      clientId: body.clientId, actor: body.actor, decisions: body.decisions, themes: body.themes,
      batchId: body.batchId, lane: body.lane, code: body.code, handleSeen: body.handleSeen,
      community: body.community, results: body.results, runToken: body.runToken,
    })),
  },
  {
    // Radar (beta) GEO LLM-footprint WRITE (spec 35): append one agent-reported mention
    // result (paired twin of radar_footprint_log). A LOCAL state write - no platform reach,
    // no model call (the engine STORES only; the agent runs the model). Not confirm-gated
    // (a benign append), not destructive.
    method: 'POST', path: '/api/radar/footprint', mcpTool: 'radar_footprint_log',
    handler: jsonRoute(/^.*$/, (body) => logRadarFootprint({ question: body.question, mentioned: body.mentioned, competitorsMentioned: body.competitorsMentioned, excerpt: body.excerpt, assistant: body.assistant, citedUrls: body.citedUrls, actor: body.actor })),
  },
  {
    // Radar (beta) agent-driven scan WRITE (spec 38): the connected agent submits found
    // conversations as scored signals (paired twin of radar_ingest) - the credential-free
    // scan path. A LOCAL state write - pendpost makes NO new outbound request and calls NO
    // model; it only scores/dedupes/persists. Not confirm-gated (it never posts), not
    // destructive. Gates on posting.radar.enabled (OFF => inert). Client-scoped by handleApi.
    method: 'POST', path: '/api/radar/ingest', mcpTool: 'radar_ingest',
    handler: jsonRoute(/^.*$/, (body) => radarIngest({ queryId: body.queryId, signals: body.signals, actor: body.actor, suggestions: body.suggestions })),
  },
  {
    // Studio fix flow (2026-11-01): the agent fix results, per client (newest first). The
    // bound client by default (?clientId=); ?all=1 groups every active client's for the
    // All-projects view. UI-facing read (mcpTool: null): an agent reads the result of its own
    // agent_fix_post from that tool's return and the post itself from plan_get.
    method: 'GET', path: '/api/agent-fix', mcpTool: null,
    handler: (req, res, url) => sendResult(res, listAgentFixes({ all: url.searchParams.get('all') === '1' })),
  },
  {
    // The agent's first looks at publish failures (lib/agent-diagnose.mjs), per client, newest
    // first; ?all=1 groups every active client's. The GET /api/agent-fix envelope with
    // diagnoses[] for fixes[]. UI-facing read (mcpTool: null): an agent reads a post's verdict
    // from plan_get (agentDiagnosis) and the blockers' from pendpost_health.
    method: 'GET', path: '/api/agent-diagnose', mcpTool: null,
    handler: (req, res, url) => sendResult(res, listAgentDiagnoses({ all: url.searchParams.get('all') === '1' })),
  },
  {
    // Spec 41: "Scan now". Spawns the OPERATOR'S OWN agent to do the research; it calls
    // radar_ingest back over MCP and pendpost tallies what lands. There is deliberately no
    // fallback to the keyword engine (owner decision 2026-07-15) - a scan that cannot use an
    // agent does not run. wait:false (Stage 1): the request resolves the instant the running job
    // row is saved, and the panel renders + polls that row from GET /api/radar - so the browser
    // never holds the multi-minute POST open (which died at the network layer as a raw "Load
    // failed"). The MCP twin calls radarAgentScan directly (wait defaults true) and still awaits.
    method: 'POST', path: '/api/radar/agent-scan', mcpTool: 'radar_agent_scan',
    handler: jsonRoute(/^.*$/, (body) => radarAgentScan({ clientId: body.clientId, queryId: body.queryId, actor: body.actor, scope: body.scope, target: body.target, sources: body.sources, wait: false })),
  },
  {
    // Spec 42 S7, the GUI half: one button on a backlog row spawns the agent to write the page.
    method: 'POST', path: '/api/radar/comparison-draft', mcpTool: 'radar_agent_comparison',
    handler: jsonRoute(/^.*$/, (body) => radarAgentComparison({ clientId: body.clientId, backlogKey: body.backlogKey, campaign: body.campaign, platform: body.platform, actor: body.actor })),
  },
  {
    // Spec 42 S7: turn one backlog row into a drafted comparison page.
    method: 'POST', path: '/api/radar/draft-comparison', mcpTool: 'radar_draft_comparison',
    handler: jsonRoute(/^.*$/, (body) => radarDraftComparison({ clientId: body.clientId, campaign: body.campaign, backlogKey: body.backlogKey, platform: body.platform, title: body.title, body: body.body, actor: body.actor })),
  },
  {
    // Spec 41 S8: kill the running child. Acknowledges immediately - a job spends the
    // operator's subscription, so the way out must not itself make them wait.
    method: 'POST', path: '/api/radar/agent-stop', mcpTool: 'radar_agent_stop',
    handler: jsonRoute(/^.*$/, (body) => radarAgentStop({ jobId: body.jobId })),
  },
  {
    // Radar (beta) GEO reset WRITE (S7.3, radar-reliability 2026-08-31): drop the bound
    // client's AI-visibility STATE (footprint log + derived comparison backlog + dismissed
    // ledger) in one shot - the recovery for a tenant seeded with another brand's rows,
    // which no config edit can clear because it is state, not config. Paired twin of
    // radar_geo_reset. A LOCAL state write - no platform reach, no model call. Destructive
    // to agent-logged history, so radarGeoReset itself refuses any non-owner actor
    // (invalid_input -> 400); the Studio passes actor:'owner' like its other owner writes.
    // Client-scoped by handleApi (radarGeoReset is withClient-bound at the call site).
    method: 'POST', path: '/api/radar/geo-reset', mcpTool: 'radar_geo_reset',
    handler: jsonRoute(/^.*$/, (body) => radarGeoReset({ clientId: body.clientId, actor: body.actor })),
  },
  {
    // Relevance plan 1e: the query tuner (paired twin of radar_tune). apply / dismiss / undo are
    // LOCAL writes (config queries + state); run spawns the operator's agent DETACHED (wait:false,
    // like /api/radar/agent-scan) so the browser POST never waits on a model.
    method: 'POST', path: '/api/radar/tune', mcpTool: 'radar_tune',
    handler: jsonRoute(/^.*$/, (body) => radarTune({ clientId: body.clientId, action: body.action, proposalId: body.proposalId, logId: body.logId, actor: body.actor, wait: false })),
  },
  // ---------------------------------------------------------------------------
  // "Respond for me" (auto-engage, spec 50 7.8). Six routes, each the twin of an MCP verb
  // of the same name, plus one summary read the ledger row and the platform list render from.
  // The POLICY (mode, platforms, caps, gaps, waking hours) is written through the EXISTING
  // owner-only config save on posting.radar.engage - there is no bespoke policy route, exactly
  // as Radar itself has none.
  // ---------------------------------------------------------------------------
  {
    // The summary the ledger row S1 and the platform list S2 read: mode, the pause flag, one
    // row PER LANE in ENGAGE_CAPABILITIES (the owner's intent and the platform's reality side
    // by side), today's tallies and the "Waiting for Chrome" count. A pure local read that
    // always answers - including with the mode off, because the ledger has to be able to say
    // "Off" as truthfully as it says "Live". No MCP twin: an agent reads the same facts
    // through config_get (the policy) and engage_queue_list (the work), and inventing a
    // seventh verb to restate them would be the parity rule obeyed to the letter and broken
    // in spirit. Client-scoped by handleApi.
    method: 'GET', path: '/api/engage', mcpTool: null,
    handler: async (req, res) => sendJson(res, 200, engageStatus({})),
  },
  {
    // The action list READ (Pattern P4-read). GET twin of engage_queue_list, with the same
    // status / lane filters. Pure read of state.engage.queue - it never posts, never probes
    // and never moves a row.
    method: 'GET', path: '/api/engage/queue', mcpTool: 'engage_queue_list',
    handler: async (req, res, url) => sendJson(res, 200, engageQueueList({
      status: url.searchParams.get('status') || null,
      lane: url.searchParams.get('lane') || null,
    })),
  },
  {
    // Pause / resume everything (row 12). OWNER-ONLY and mode-gated inside the verb, so this
    // route and its MCP twin inherit the identical gates. A resumable hold, never Off.
    method: 'POST', path: '/api/engage/pause', mcpTool: 'engage_pause',
    handler: jsonRoute(/^.*$/, (body, m, req) => engagePause({ paused: body.paused, actor: body.actor || callerName(), [CONFIG_OWNER_ACTION]: isStudioOwner(req) })),
  },
  {
    // "Check again" on one platform (rows 2e / 2e2). Reaches the platform READ-only for an
    // API lane (the same liveness probe health_recheck runs); a browser lane records the
    // honest not_logged_in until the engage child (P4) can look at Chrome for itself.
    method: 'POST', path: '/api/engage/probe', mcpTool: 'engage_probe',
    handler: jsonRoute(/^.*$/, (body) => engageProbe({ lane: body.lane, actor: body.actor || callerName() })),
  },
  {
    // Open the platform's sign-in page in pendpost's own Chrome profile, for the owner to sign in
    // by hand. OPERATOR-ONLY: it puts a window on their screen. The lane picks a fixed address.
    method: 'POST', path: '/api/engage/login', mcpTool: null, ownerOnly: true,
    handler: jsonRoute(/^.*$/, (body) => openLaneLogin({ lane: cleanArg(body.lane).toLowerCase() })),
  },
  {
    // The inline [Yes] / [No] on the platform row (row 2e2). OWNER-ONLY: it writes the
    // owner-only handle into config. There is no free-text handle field anywhere - the handle
    // is recognised from what the probe reported, never typed.
    method: 'POST', path: '/api/engage/confirm-handle', mcpTool: 'engage_confirm_handle',
    handler: jsonRoute(/^.*$/, (body) => engageConfirmHandle({ lane: body.lane, ok: body.ok, actor: body.actor || callerName() })),
  },
  {
    // Cancel one queued or posting-soon action (row 5, from the row overflow). OWNER-ONLY.
    // A row already handed to an executor is refused - that would be an undo, not a cancel.
    method: 'POST', path: '/api/engage/cancel', mcpTool: 'engage_cancel',
    handler: jsonRoute(/^.*$/, (body) => engageCancel({ actionId: body.actionId, actor: body.actor || callerName() })),
  },
  {
    // P3 (spec 50 §7.9): take ONE performed action back. The Studio's row-11 inline
    // "Delete / Keep" confirm calls this. OWNER-ONLY, and reachable while the mode is off -
    // the owner who just switched the feature off is the likeliest person to want this.
    method: 'POST', path: '/api/engage/undo', mcpTool: 'engage_undo',
    handler: jsonRoute(/^.*$/, (body) => engageUndo({ actionId: body.actionId, actor: body.actor || callerName() })),
  },
  {
    // "[Check rules again]" on a signal skipped by a community rule (row 7e5): clears the
    // cached rule and re-opens the signals it skipped, so a changed sidebar is not a dead end.
    method: 'POST', path: '/api/engage/community-recheck', mcpTool: 'engage_community_recheck',
    handler: jsonRoute(/^.*$/, (body) => engageCommunityRecheck({ lane: body.lane, community: body.community, actor: body.actor || callerName() })),
  },
  // ---------------------------------------------------------------------------
  // "Needs you" (spec 50 P5a, §7.7). The strip above the Radar feed reads the first route
  // and writes the other three; each is the twin of the MCP verb of the same name, and both
  // faces inherit the owner-only + mode-off gates that live inside lib/engage-verbs.mjs.
  // ---------------------------------------------------------------------------
  {
    // Everything that genuinely needs a human, joined onto the signal it is about (S3/S4
    // render exactly these fields). A pure local read that answers in every mode, including
    // off: a backlog filed while the feature was live must not vanish when it is switched off.
    method: 'GET', path: '/api/engage/asks', mcpTool: 'engage_asks_list',
    handler: async (req, res, url) => sendJson(res, 200, engageAsksList({ status: url.searchParams.get('status') || 'open' })),
  },
  {
    // Row 8: the owner's one-line answer. SPAWNS the operator's own agent to write the reply
    // from it, so this route is slower than its neighbours by design - the Studio shows the
    // sending state on the row's own primary while it runs. OWNER-ONLY.
    method: 'POST', path: '/api/engage/answer', mcpTool: 'engage_answer',
    handler: jsonRoute(/^.*$/, (body) => engageAnswer({ askId: body.askId, text: body.text, actor: body.actor || callerName() })),
  },
  {
    // Row 8e: post the held reply, optionally edited. Skips the grace window - the owner just
    // read it, and charging them a second wait for that would be the opposite of forgiveness.
    method: 'POST', path: '/api/engage/confirm', mcpTool: 'engage_confirm',
    handler: jsonRoute(/^.*$/, (body) => engageConfirmAsk({ askId: body.askId, text: body.text ?? null, actor: body.actor || callerName() })),
  },
  {
    // Row 8e2: skip it. The signal records `skip / owner`, so the feed says "Skipped by you"
    // rather than attributing a human decision to the machine.
    method: 'POST', path: '/api/engage/dismiss', mcpTool: 'engage_dismiss',
    handler: jsonRoute(/^.*$/, (body) => engageDismiss({ askId: body.askId, actor: body.actor || callerName() })),
  },
  {
    // GBP location media gallery READ (spec 19, account management, Pattern P4 read).
    // GET twin of gbp_media_list. Always 200 with a structured body (populated / empty
    // / needsScope) so the Setup gallery panel renders an honest state; an ok:false
    // read surfaces as the panel's error state, never the empty copy. Client-scoped
    // by handleApi.
    method: 'GET', path: '/api/gbp/media', mcpTool: 'gbp_media_list',
    handler: async (req, res) => sendJson(res, 200, await listGbpMedia({})),
  },
  {
    // GBP location media gallery WRITE (spec 19): add one photo/video (paired twin of
    // gbp_media_add). A real platform write, but NOT a scheduled publish - operator-
    // triggered, required actor, logged as a 'gbp-media-add' Activity entry; never
    // touches approval. Low-risk + additive, so NO confirm gate.
    method: 'POST', path: '/api/gbp/media', mcpTool: 'gbp_media_add',
    handler: jsonRoute(/^.*$/, (body) => gbpMediaAdd({ sourceUrl: body.sourceUrl, filePath: body.filePath, category: body.category, format: body.format, actor: body.actor })),
  },
  {
    // GBP location attributes READ (spec 19). GET twin of gbp_attributes_get. Always
    // 200 with a structured body (populated / empty / needsScope) so the Setup
    // attributes panel renders an honest state; an ok:false read surfaces as the
    // panel's error state, never the empty copy. Client-scoped by handleApi.
    method: 'GET', path: '/api/gbp/attributes', mcpTool: 'gbp_attributes_get',
    handler: async (req, res) => sendJson(res, 200, await getGbpAttributes()),
  },
  {
    // GBP location attributes WRITE (spec 19): upsert one attribute (paired twin of
    // gbp_attributes_set). A real platform write, but NOT a scheduled publish -
    // operator-triggered, required actor, logged as a 'gbp-attributes-set' Activity
    // entry; never touches approval. PATCH is idempotent, so NO confirm gate.
    method: 'POST', path: '/api/gbp/attributes', mcpTool: 'gbp_attributes_set',
    handler: jsonRoute(/^.*$/, (body) => gbpAttributesSet({ attribute: body.attribute, value: body.value, actor: body.actor })),
  },
  {
    // YouTube playlists READ (spec 15, Pattern P4-read). GET twin of the
    // youtube_playlists_list MCP tool - named directly (like presubmit_check above)
    // so no API-CONTRACT.md exemption is needed. Client-scoped by handleApi. Always
    // 200 with a structured body (populated / empty / needsScope / error) so the
    // Studio picker renders an honest state in-band (mirrors GET /api/comments), and
    // an ok:false read surfaces as the panel's error state, never the empty copy.
    method: 'GET', path: '/api/youtube/playlists', mcpTool: 'youtube_playlists_list',
    handler: async (req, res) => sendJson(res, 200, await listYoutubePlaylists({})),
  },
  {
    // YouTube playlists WRITE: create a playlist (paired twin of youtube_playlist_create).
    method: 'POST', path: '/api/youtube/playlists', mcpTool: 'youtube_playlist_create',
    handler: jsonRoute(/^.*$/, (body) => youtubePlaylistCreate({ title: body.title, description: body.description, privacy: body.privacy, actor: body.actor })),
  },
  {
    // YouTube playlists WRITE: add a published video to a playlist (paired twin of
    // youtube_playlist_add). Not a scheduled publish, never touches approval.
    method: 'POST', prefix: '/api/youtube/playlists/', mcpTool: 'youtube_playlist_add',
    test: (route) => YOUTUBE_PLAYLIST_ITEMS_RE.test(route),
    handler: jsonRoute(YOUTUBE_PLAYLIST_ITEMS_RE, (body, m) => youtubePlaylistAdd({ campaign: body.campaign, postId: body.postId, playlistId: m[1], videoId: body.videoId, actor: body.actor })),
  },
  {
    // Reddit flairs READ (spec 16, Pattern P4-read). GET twin of the reddit_list_flairs
    // MCP tool - named directly (like youtube_playlists_list above) so no API-CONTRACT.md
    // exemption is needed. Client-scoped by handleApi. Always 200 with a structured body
    // (populated / empty / ok:false-with-error) so the Composer flair picker renders an
    // honest state in-band; a scope-absent/failed read surfaces as ok:false (never a
    // false-empty items:[]) so the picker shows "flair unavailable", not the empty state.
    method: 'GET', path: '/api/reddit/flairs', mcpTool: 'reddit_list_flairs',
    handler: async (req, res, url) => sendJson(res, 200, await listRedditFlairs({ subreddit: url.searchParams.get('subreddit') || null })),
  },
  {
    // Pinterest board sections READ (spec 17, Pattern P4-read). GET twin of the
    // pinterest_list_board_sections MCP tool - named directly (like reddit_list_flairs
    // above) so no API-CONTRACT.md exemption is needed. Client-scoped by handleApi.
    // Always 200 with a structured body (populated / empty / ok:false-with-error) so
    // the Composer section picker renders an honest state in-band; a scope-absent/
    // failed read surfaces as ok:false (never a false-empty items:[]).
    method: 'GET', path: '/api/pinterest/board-sections', mcpTool: 'pinterest_list_board_sections',
    handler: async (req, res, url) => sendJson(res, 200, await listPinterestBoardSections({ boardId: url.searchParams.get('boardId') || null })),
  },
  {
    // Pinterest boards READ (spec 29, Pattern P4-read). GET twin of the
    // pinterest_boards_list MCP tool - named directly (like pinterest_list_board_
    // sections above) so no API-CONTRACT.md exemption is needed. Client-scoped by
    // handleApi. Always 200 with a structured body (populated / empty / ok:false-
    // with-error) so Setup's BoardManager panel renders an honest state in-band; a
    // failed read surfaces as ok:false (never a false-empty boards:[]).
    method: 'GET', path: '/api/pinterest/boards', mcpTool: 'pinterest_boards_list',
    handler: async (req, res) => sendJson(res, 200, await listPinterestBoards({})),
  },
  {
    // Pinterest boards WRITE: create a board (paired twin of pinterest_board_create).
    method: 'POST', path: '/api/pinterest/boards', mcpTool: 'pinterest_board_create',
    handler: jsonRoute(/^.*$/, (body) => createPinterestBoard({ name: body.name, description: body.description, privacy: body.privacy, actor: body.actor })),
  },
  {
    // Pinterest boards WRITE: rename/retag a board (paired twin of pinterest_board_update).
    method: 'PATCH', prefix: '/api/pinterest/boards/', mcpTool: 'pinterest_board_update',
    test: (route) => PINTEREST_BOARD_RE.test(route),
    handler: jsonRoute(PINTEREST_BOARD_RE, (body, m) => updatePinterestBoard({ boardId: m[1], name: body.name, description: body.description, privacy: body.privacy, actor: body.actor })),
  },
  {
    // Pinterest board sections WRITE: create a section (paired twin of
    // pinterest_board_section_create).
    method: 'POST', prefix: '/api/pinterest/boards/', mcpTool: 'pinterest_board_section_create',
    test: (route) => PINTEREST_BOARD_SECTIONS_CREATE_RE.test(route),
    handler: jsonRoute(PINTEREST_BOARD_SECTIONS_CREATE_RE, (body, m) => createPinterestBoardSection({ boardId: m[1], name: body.name, actor: body.actor })),
  },
  {
    // Pinterest board sections WRITE: rename a section (paired twin of
    // pinterest_board_section_update).
    method: 'PATCH', prefix: '/api/pinterest/boards/', mcpTool: 'pinterest_board_section_update',
    test: (route) => PINTEREST_BOARD_SECTION_RE.test(route),
    handler: jsonRoute(PINTEREST_BOARD_SECTION_RE, (body, m) => updatePinterestBoardSection({ boardId: m[1], sectionId: m[2], name: body.name, actor: body.actor })),
  },
  {
    // Ghost members READ (spec 30, account management, Pattern P4 read). GET twin
    // of the ghost_members MCP tool - named directly (like pinterest_boards_list
    // above) so no API-CONTRACT.md exemption is needed. Client-scoped by handleApi.
    // Always 200 with a structured body (populated / empty / ok:false-with-error)
    // so the Setup audience block renders an honest state; a failed read surfaces
    // as ok:false (never a false-empty items:[]).
    method: 'GET', path: '/api/ghost/members', mcpTool: 'ghost_members',
    handler: async (req, res, url) => {
      const limit = Number(url.searchParams.get('limit'));
      const page = Number(url.searchParams.get('page'));
      return sendJson(res, 200, await ghostMembers({ limit: Number.isInteger(limit) ? limit : undefined, page: Number.isInteger(page) ? page : undefined, filter: url.searchParams.get('filter') || undefined }));
    },
  },
  {
    // Ghost members WRITE: add one member (paired twin of ghost_member_create).
    method: 'POST', path: '/api/ghost/members', mcpTool: 'ghost_member_create',
    handler: jsonRoute(/^.*$/, (body) => ghostMemberCreate({ email: body.email, name: body.name, note: body.note, labels: body.labels, newsletters: body.newsletters, subscribed: body.subscribed, actor: body.actor })),
  },
  {
    // Ghost members WRITE: bulk-add members (paired twin of ghost_members_import).
    method: 'POST', path: '/api/ghost/members/import', mcpTool: 'ghost_members_import',
    handler: jsonRoute(/^.*$/, (body) => ghostMembersImport({ file: body.file, rows: body.rows, upload: body.upload, actor: body.actor })),
  },
  {
    // Ghost newsletters READ (spec 30, Pattern P4 read). GET twin of the
    // ghost_newsletters MCP tool - named directly, so no API-CONTRACT.md exemption
    // is needed. Client-scoped by handleApi. Always 200 with a structured body
    // (populated / empty / ok:false-with-error) so the Setup newsletter roster
    // renders an honest state; a failed read surfaces as ok:false (never a
    // false-empty items:[]).
    method: 'GET', path: '/api/ghost/newsletters', mcpTool: 'ghost_newsletters',
    handler: async (req, res) => sendJson(res, 200, await ghostNewsletters({})),
  },
  {
    // Ghost newsletters WRITE: create a newsletter (paired twin of ghost_newsletter_create).
    method: 'POST', path: '/api/ghost/newsletters', mcpTool: 'ghost_newsletter_create',
    handler: jsonRoute(/^.*$/, (body) => ghostNewsletterCreate({ name: body.name, description: body.description, subscribeOnSignup: body.subscribeOnSignup, actor: body.actor })),
  },
  {
    // Ghost newsletters WRITE: archive/activate/rename a newsletter (paired twin of
    // ghost_newsletter_update) - the ONE Ghost write Setup exposes inline (the
    // per-newsletter activate/archive toggle).
    method: 'POST', path: '/api/ghost/newsletters/update', mcpTool: 'ghost_newsletter_update',
    handler: jsonRoute(/^.*$/, (body) => ghostNewsletterUpdate({ id: body.id, status: body.status, name: body.name, description: body.description, actor: body.actor })),
  },
  {
    // Mastodon pin/unpin WRITE (spec 31, paired twin of mastodon_pin). The
    // PostDetail "Pin to profile"/"Unpin" ⋯ menu action drives this via
    // campaign+postId; MCP callers may also pass statusId directly.
    method: 'POST', path: '/api/mastodon/pin', mcpTool: 'mastodon_pin',
    handler: jsonRoute(/^.*$/, (body) => mastodonPin({ campaign: body.campaign, postId: body.postId, statusId: body.statusId, pinned: body.pinned, actor: body.actor })),
  },
  {
    // Mastodon follow/unfollow WRITE (spec 31, paired twin of mastodon_follow).
    // MCP-only - no GUI face drives this route today.
    method: 'POST', path: '/api/mastodon/follow', mcpTool: 'mastodon_follow',
    handler: jsonRoute(/^.*$/, (body) => mastodonFollow({ acct: body.acct, follow: body.follow, actor: body.actor })),
  },
  {
    // Nostr NIP-65 relay list READ (spec 31, Pattern P4 read). GET twin of the
    // nostr_relay_list_get MCP tool - named directly (like pinterest_boards_list
    // above) so no API-CONTRACT.md exemption is needed. Always 200 with a
    // structured body (populated / ok:false-with-error) - a failed read is NEVER
    // a false-empty { ok:true, items:[] }.
    method: 'GET', path: '/api/nostr/relay-list', mcpTool: 'nostr_relay_list_get',
    handler: async (req, res) => sendJson(res, 200, await nostrRelayListGet({})),
  },
  {
    // Nostr NIP-65 relay list WRITE (paired twin of nostr_relay_list_set).
    method: 'POST', path: '/api/nostr/relay-list', mcpTool: 'nostr_relay_list_set',
    handler: jsonRoute(/^.*$/, (body) => nostrRelayListSet({ relays: body.relays, actor: body.actor })),
  },
  {
    // Nostr NIP-51 list READ (spec 31, Pattern P4 read). GET twin of the
    // nostr_list_get MCP tool; :kind is one of 10000|10001|30000. Always 200 with
    // a structured body (populated / ok:false-with-error) - a failed read is
    // NEVER a false-empty { ok:true, items:[] }.
    method: 'GET', prefix: '/api/nostr/list/', mcpTool: 'nostr_list_get',
    test: (route) => NOSTR_LIST_KIND_RE.test(route),
    handler: async (req, res, url) => {
      const [, kind] = url.pathname.replace(/\/+$/, '').match(NOSTR_LIST_KIND_RE);
      return sendJson(res, 200, await nostrListGet({ kind: Number(kind) }));
    },
  },
  {
    // Nostr NIP-51 list WRITE (paired twin of nostr_list_set).
    method: 'POST', path: '/api/nostr/list', mcpTool: 'nostr_list_set',
    handler: jsonRoute(/^.*$/, (body) => nostrListSet({ kind: body.kind, items: body.items, actor: body.actor })),
  },
  {
    method: 'POST', path: '/api/run/publish-due', mcpTool: 'publish_due_run',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      // Fail-closed, in lockstep with the MCP twin (lib/mcp.mjs publish_due_run):
      // this route performs REAL publishes, so a missing/false confirm must
      // short-circuit BEFORE runDueExclusive. The dashboard's human "Check now"
      // click is the confirmation (app/src/lib/api.js posts confirm:true).
      if (body.confirm !== true) {
        return sendJson(res, 428, errorBody('needs_confirm', 'publish_due_run performs REAL publishes - pass confirm: true (and only on the owner\'s explicit instruction).'));
      }
      const result = await runDueExclusive(typeof body.actor === 'string' ? body.actor : 'ui', {
        campaign: typeof body.campaign === 'string' ? body.campaign : null,
        postId: typeof body.postId === 'string' ? body.postId : null,
      });
      if (!result.ok) {
        const status = result.code === 'in_flight' ? 423 : ['needs_confirm', 'restored_hold'].includes(result.code) ? 409 : 503;
        return sendJson(res, status, errorBody(result.code, result.message, result.retryAfter ? { retryAfter: result.retryAfter } : {}));
      }
      return sendJson(res, 200, result);
    },
  },
  {
    method: 'POST', path: '/api/scheduler', mcpTool: 'scheduler_set',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      if (typeof body.running !== 'boolean') {
        return sendJson(res, 400, errorBody('invalid_input', 'running must be a boolean'));
      }
      return sendJson(res, 200, setScheduler(body.running));
    },
  },
  {
    method: 'POST', path: '/api/state/meta-block', mcpTool: 'pendpost_record_block',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      const result = recordMetaBlock(body);
      if (!result.ok) return sendJson(res, 400, result);
      return sendJson(res, 200, result);
    },
  },
  {
    // C1: set the Meta publishing lane's cadence cap and/or pause/resume the
    // lane. The whole-file read-merge-write lives in writes.mjs#setMetaLane; the
    // handler runs inside the per-request client root (handleApi binds it).
    method: 'POST', path: '/api/state/meta-lane', mcpTool: 'meta_lane_set',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      return sendResult(res, await setMetaLane(body));
    },
  },
  {
    // Resume a lane the generic lane-block breaker halted (lib/state.mjs
    // recordLaneBlock - first case: X HTTP 402, API credits depleted). Clears the
    // block, releases the publishHolds its failure streak parked, then re-fires the
    // released posts NOW as the credit recheck (writes.mjs#resumeLane). Agent-operable
    // (mcpTool: resume_lane) so the owner can resolve a halted lane from chat/CLI, not
    // only the dashboard: it re-enables publishing the owner already approved (like
    // meta_lane_set paused:false), so actor is required but no confirm gate. Meta's 368
    // breaker keeps its own clear (POST /api/state/meta-block; resumeLane refuses meta).
    method: 'POST', path: '/api/state/lane-resume', mcpTool: 'resume_lane',
    handler: async (req, res) => {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, errorBody('invalid_input', 'body must be valid JSON'));
      }
      return sendResult(res, await resumeLane(body));
    },
  },
  {
    // GET /api/cloud - the managed-cloud status (enabled + baseUrl + workspaceId +
    // api-key PRESENCE only) plus `sync`, the guarantee roll-up driving the header
    // dot. sync.state is FOUR-valued (green: all confirmed; yellow: a self-healing
    // wait inside the 10 min grace, push_pending or a flag_divergence being re-asserted;
    // amber: degraded, the local backstop covers it, incl. push_stuck and a flag
    // re-assert still failing after the grace; red: broken, a post is at risk now) -
    // see cloudSyncStatus for the reason ladder. Pure local read - never returns
    // a key or token, never blocks on the network; sync is null when not cloud-managed.
    method: 'GET', path: '/api/cloud', mcpTool: 'cloud_status',
    handler: async (req, res) => {
      let sync = null;
      try { sync = cloudSyncStatus(); } catch { /* the dot degrades to null, never a 500 */ }
      return sendJson(res, 200, { ok: true, ...getCloudStatus(), sync });
    },
  },
  {
    // GET /api/cloud/capabilities - the lane-capability map the UI badges lanes
    // with (cloud 24/7 / native / local-only), proxied from the cloud's PUBLIC
    // unauthenticated /v1/capabilities. Needs NO workspace and NO api key (it is
    // pre-purchase honesty), is cached in lib/capabilities.mjs, and degrades to
    // the conservative baked-in fallback offline - it never fails.
    method: 'GET', path: '/api/cloud/capabilities', mcpTool: 'cloud_capabilities',
    handler: async (req, res) => sendJson(res, 200, await laneCapabilities()),
  },
  {
    // POST /api/cloud/connect - verify + persist { enabled, baseUrl, workspaceId } to
    // cloud.json. The api key stays in .env; it is never accepted here.
    method: 'POST', path: '/api/cloud/connect', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => connectWorkspace({ baseUrl: body.baseUrl, workspaceId: body.workspaceId })),
  },
  {
    // POST /api/cloud/heal - re-link a half-written connection (api key present,
    // workspaceId lost from cloud.json): one authenticated subscription read echoes the
    // workspaceId the key resolves to and connectWorkspace persists it. Never mints a
    // key, never touches brand flags. No-ops when already connected or keyless.
    method: 'POST', path: '/api/cloud/heal', mcpTool: null,
    handler: cloudRoute(() => healConnection()),
  },
  {
    // POST /api/cloud/recheck - the Cloud page's "re-check" button: ACTIVELY re-probe the
    // cloud now (one /v1/health read for reach + worker liveness, one subscription read),
    // each best-effort, then return the same `sync` roll-up GET /api/cloud returns:
    // { ok, checkedAt, reached, sync }. reached = the health read got an answer. Never a
    // 5xx for an unreachable cloud (reached:false). Writes only local contact bookkeeping.
    method: 'POST', path: '/api/cloud/recheck', mcpTool: 'cloud_recheck',
    handler: cloudRoute(() => recheckCloud()),
  },
  {
    // POST /api/cloud/enabled - pause/resume pushing without losing the connection.
    method: 'POST', path: '/api/cloud/enabled', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => {
      if (typeof body.enabled !== 'boolean') throw Object.assign(new Error('enabled must be a boolean'), { name: 'CloudError', code: 'invalid_input' });
      if (body.enabled) assertMayPublish(activeClientId());
      return setCloudEnabled(body.enabled);
    }),
  },
  {
    // POST /api/cloud/push - push the already-approved, due jobs to the cloud runtime.
    method: 'POST', path: '/api/cloud/push', mcpTool: null,
    handler: cloudRoute(() => pushApprovedJobs()),
  },
  {
    // POST /api/cloud/reconcile - the PULL inverse of push: poll the cloud's terminal
    // results and reconcile every always-on brand's plan (write minted ids, clear
    // "overdue"). The "Sync now" button. Idempotent; a refusal never mutates the plan.
    method: 'POST', path: '/api/cloud/reconcile', mcpTool: null,
    handler: cloudRoute(() => reconcileAlwaysOnBrands()),
  },
  {
    // GET /api/cloud/clients - every local client with its per-brand always-on + the
    // install-global connection summary (the "cloud clients" view). Read-only.
    method: 'GET', path: '/api/cloud/clients', mcpTool: 'cloud_clients',
    handler: async (req, res) => sendJson(res, 200, cloudClients()),
  },
  {
    // GET /api/cloud/events - the webhook/realtime ingestion seam READ (spec 23,
    // Pattern P8 -> feeds P6). GET twin of the list_inbound_events MCP tool: the
    // normalized inbound-event feed (comment/mention/message/reaction) pulled from the
    // cloud's stored, workspace-scoped webhook store (the receiver is a REQUIRED
    // pendpost-cloud companion change, NOT this repo - cloud-integration-contract.md
    // §10). reconcileInboundEvents FAILS OPEN internally (a cloud-down/not-connected/
    // transport error resolves to { events: [] }, never a thrown error), so - unlike
    // the other cloud routes - this is a plain handler, not cloudRoute: there is no
    // CloudError to map to an HTTP status because this seam never throws one. Always
    // 200 with a structured body so the Studio Inbox renders the honest empty state
    // rather than a new error surface. Client-scoped by the handleApi binding.
    method: 'GET', path: '/api/cloud/events', mcpTool: 'list_inbound_events',
    handler: async (req, res, url) => {
      const since = url.searchParams.get('since');
      const type = url.searchParams.get('type');
      const postId = url.searchParams.get('postId');
      return sendJson(res, 200, await reconcileInboundEvents({ since: since || null, type: type || null, postId: postId || null }));
    },
  },
  {
    // POST /api/cloud/clients/always-on - toggle one client's always-on (body:
    // {clientId, alwaysOn}). Sets the local brand flag + tells the cloud which brand the
    // worker fires; turning ON first seals that client's tokens into the vault
    // (fail-closed: a failed seal aborts the toggle) and pushes its approved jobs.
    // Operator-only.
    method: 'POST', path: '/api/cloud/clients/always-on', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => {
      if (typeof body.alwaysOn !== 'boolean') throw Object.assign(new Error('alwaysOn must be a boolean'), { name: 'CloudError', code: 'invalid_input' });
      return setClientAlwaysOn(body.clientId, body.alwaysOn);
    }),
  },
  {
    // GET /api/cloud/subscription - the metered subscription view (status + usage + the
    // entitlement action) proxied from the cloud. Read-only; drives the in-app meter.
    method: 'GET', path: '/api/cloud/subscription', mcpTool: 'cloud_subscription',
    handler: cloudRoute(() => getSubscription()),
  },
  {
    // POST /api/cloud/checkout - open a Stripe Checkout to subscribe to a tier (body:
    // {plan, interval}). Returns the url AND opens the operator's browser. Operator-only.
    method: 'POST', path: '/api/cloud/checkout', mcpTool: null, ownerOnly: true,
    handler: cloudRoute(async (body) => {
      const { url } = await startCheckout({ plan: body.plan, interval: body.interval });
      if (isOpenableHttpsUrl(url)) execFile('open', [url], () => {});
      return { url };
    }),
  },
  {
    // POST /api/cloud/claim - redeem a claim code from a plan bought on pendpost.com (body:
    // {code}). Attaches that subscription to this workspace. Operator-only.
    method: 'POST', path: '/api/cloud/claim', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => redeemClaim(body.code)),
  },
  {
    // POST /api/cloud/spend-cap - set (or clear, with null) the overage spend cap (body:
    // {cents}). The cap governs overage only; once reached, extra posts pause. Operator-only.
    method: 'POST', path: '/api/cloud/spend-cap', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => setSpendCap(body.cents)),
  },
  {
    // POST /api/cloud/billing-portal - open the Stripe billing portal (manage plan,
    // payment method, invoices, cancel). Returns the url AND opens the browser. Operator-only.
    method: 'POST', path: '/api/cloud/billing-portal', mcpTool: null, ownerOnly: true,
    handler: cloudRoute(async () => {
      const { url } = await startBillingPortal();
      if (isOpenableHttpsUrl(url)) execFile('open', [url], () => {});
      return { url };
    }),
  },
  {
    // POST /api/cloud/eject - disconnect from the cloud and return to self-host: fetch the
    // re-auth checklist, THEN clear the local connection + remove the api key, returning the
    // bundle so the UI can show what to re-mint locally before it routes back to the off view.
    method: 'POST', path: '/api/cloud/eject', mcpTool: null, ownerOnly: true,
    handler: cloudRoute(() => disconnectWorkspace()),
  },
  {
    // POST /api/cloud/sign-out - the LIGHTWEIGHT "sign out / switch account": clear the
    // local connection + remove the install-global api key, WITHOUT the heavy eject
    // ceremony (no re-auth checklist, platform tokens left intact). Reversible: sign back
    // in via the loopback handshake. Operator-only.
    method: 'POST', path: '/api/cloud/sign-out', mcpTool: null, ownerOnly: true,
    handler: cloudRoute(() => signOutWorkspace()),
  },
  {
    // POST /api/cloud/hand-tokens - seal the local .env platform tokens into the
    // cloud vault (the frictionless migration; no manual re-entry). Operator-only.
    // Seals EVERY brand by default: the vault is per-brand since migration 0035, so
    // sealing only the active client would leave the other brands' lanes unresolvable
    // (and, with the cloud failing closed, refusing). Pass a clientId to scope it.
    method: 'POST', path: '/api/cloud/hand-tokens', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => (body && body.clientId ? handLocalTokens(body.clientId) : sealAllBrands())),
  },
  {
    // POST /api/cloud/migrate - one command: connect (if baseUrl+workspaceId) + seal
    // the local tokens into the vault + push the approved jobs. Operator-only.
    method: 'POST', path: '/api/cloud/migrate', mcpTool: null, ownerOnly: true,
    handler: cloudRoute((body) => migrateToCloud({ baseUrl: body.baseUrl, workspaceId: body.workspaceId })),
  },
  {
    // POST /api/cloud/enable/start - the one-click "enable always-on": mint a CSRF
    // state, open the OS browser to the cloud sign-in page, and return the auth url
    // (also shown in the UI as a fallback link). No key is ever typed. Operator-only.
    method: 'POST', path: '/api/cloud/enable/start', mcpTool: null, ownerOnly: true,
    handler: cloudRoute(() => {
      const { authUrl } = beginEnableConnect();
      // Best-effort: open the operator's default browser. The UI also shows the url.
      execFile('open', [authUrl], () => {});
      return { authUrl };
    }),
  },
  {
    // GET /api/cloud/enable/callback - the loopback redirect target. Verifies the CSRF
    // state, claims the api key over TLS, writes .env + cloud.json, seals tokens, pushes
    // approved jobs, and renders a plain "connected, close this tab" page (NOT JSON; it
    // needs the query params and an HTML response). The api key is never rendered.
    method: 'GET', path: '/api/cloud/enable/callback', mcpTool: null,
    handler: async (req, res, url) => {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      try {
        await completeEnableConnect({ code, state });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(connectResultHtml(true));
      } catch {
        // A generic page only - never echo an error detail (defense-in-depth: no value
        // can leak through the page even though CloudError messages carry no secret).
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
        res.end(connectResultHtml(false));
      }
    },
  },
];

// The minimal page rendered at the end of the one-click handshake. Self-contained,
// no script, no secret: it tells the operator to return to pendpost. Success means
// the api key was claimed, written, and the workspace connected + auto-lifted.
function connectResultHtml(ok) {
  const title = ok ? 'connected' : 'could not connect';
  const body = ok
    ? 'always-on is enabled. you can close this tab and return to pendpost.'
    : 'the connection did not complete. close this tab and try again from pendpost.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />`
    + `<meta name="viewport" content="width=device-width, initial-scale=1" />`
    + `<title>pendpost - ${title}</title>`
    + `<style>body{margin:0;font:15px/1.5 -apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;color-scheme:light dark}`
    + `main{width:min(420px,92vw);padding:24px;text-align:center}h1{font-size:18px;font-weight:700;letter-spacing:-.01em;margin:0 0 8px}`
    + `p{color:#71717a;margin:0}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;
}

// Resolve the per-request client id: the query string for GET, the JSON body
// for non-GET (peeked here via the cached body reader so the handler can read it
// again). A missing/blank clientId falls back to the active client. Returns null
// when no clientId was supplied at all (bind the active client implicitly).
// The JSON body of a request that its handler reads again (readBodyRaw keeps it), or {}.
async function jsonBodyOf(req) {
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return {};
  try {
    const body = JSON.parse((await readBodyRaw(req)).toString('utf8') || '{}');
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch { return {}; }
}

export async function resolveClientId(req, url) {
  if (req.method === 'GET') {
    const q = url.searchParams.get('clientId');
    return q && q.trim() ? q.trim() : null;
  }
  // Only JSON bodies can carry clientId; binary uploads (image/*, video/*) pass
  // it on the query string. Peeking a non-JSON body here would consume the
  // binary stream needlessly, so guard on the content-type.
  const contentType = String(req.headers['content-type'] || '');
  if (!/^application\/json\b/i.test(contentType)) {
    const q = url.searchParams.get('clientId');
    return q && q.trim() ? q.trim() : null;
  }
  try {
    const raw = (await readBodyRaw(req)).toString('utf8');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.clientId === 'string' && parsed.clientId.trim()) {
      return parsed.clientId.trim();
    }
  } catch { /* malformed body - let the handler surface the parse error */ }
  return null;
}

export async function handleApi(req, res, url) {
  const route = url.pathname.replace(/\/+$/, '');
  // Two-step dispatch (path first, then method) so one path can carry several
  // methods (POST + DELETE on the cover route) without the first table entry
  // 405-ing the rest.
  const pathMatches = ROUTES.filter((entry) => {
    const pathMatch = entry.path ? route === entry.path : route.startsWith(entry.prefix);
    return pathMatch && (!entry.test || entry.test(route));
  });
  if (!pathMatches.length) {
    return sendJson(res, 404, errorBody('unknown_route', `unknown route: ${route}`, { hint: 'see docs/plans/platform/API-CONTRACT.md for the route list' }));
  }
  const entry = pathMatches.find((e) => e.method === req.method);
  if (!entry) {
    const allowed = [...new Set(pathMatches.map((e) => e.method))].join(', ');
    return sendJson(res, 405, errorBody('invalid_input', `${route} only supports ${allowed}`));
  }
  // Spec 56: a Studio token that is present but WRONG (a tab still holding the token of a
  // previous daemon process, or a guess) is refused on every route, so the SPA refetches
  // GET /api/session and retries instead of silently running agent-level. /api/session itself
  // is exempt so that refetch can never be blocked. A MISSING token is not refused here.
  if (route !== '/api/session' && studioTokenState(req) === 'invalid') {
    return sendJson(res, 403, errorBody('studio_token_invalid', `the ${STUDIO_TOKEN_HEADER} header does not match this pendpost process (it restarts with a new token; refetch GET /api/session or re-read ~/.pendpost/studio-token)`));
  }
  // Owner-only operator ceremonies (credential connect/replace/copy/delete, cloud
  // connect, token hand-off, migrate, eject, sign-out, billing). "No MCP twin" alone did
  // not stop an agent-level caller that can POST to loopback without the Studio token:
  // it could point the cloud base at its own host and receive the cloud key and every
  // brand's platform tokens, or rebind lane credentials (security audit 2026-11). The
  // Studio sends the token on every mutating call, so only the owner passes.
  if (entry.ownerOnly && !isStudioOwner(req)) {
    return sendJson(res, 403, errorBody('owner_token_required', `this operator action needs the Studio token (${STUDIO_TOKEN_HEADER} header); agents cannot run it`));
  }
  // Bind the per-call client root ONCE for the whole handler (activeRoot()
  // resolves under it). An explicit clientId scopes this one request; otherwise
  // the active client. Client-admin routes manage the registry itself and run
  // unscoped (their clientId, when present, is the id being administered, not a
  // scoping override) - they are matched by prefix and skipped here.
  const isClientAdmin = route === '/api/clients' || route.startsWith('/api/clients/');
  let clientId = null;
  if (!isClientAdmin) {
    try {
      clientId = await resolveClientId(req, url);
    } catch { /* body read failure surfaces in the handler */ }
  }
  let root;
  try {
    root = clientRoot(clientId ?? activeClientId());
  } catch (err) {
    return sendJson(res, 400, errorBody(err.code || 'invalid_input', err.message));
  }
  const caller = apiCaller(req);
  if (caller.kind === 'unknown_key') return sendJson(res, 403, errorBody('agent_key_unknown', KEY_UNKNOWN_MESSAGE));
  return withClient(root, () => withCaller(caller, async () => {
    if (caller.kind === 'agent' && req.method !== 'GET' && entry.mcpTool) {
      const c = currentCaller();
      c.tool = entry.mcpTool;
      c.toolArgs = { ...(await jsonBodyOf(req)), route, clientId: isClientAdmin ? undefined : clientId ?? undefined };
      const ids = route.match(/^\/api\/plans\/([a-zA-Z0-9_-]+)(?:\/posts\/([a-zA-Z0-9_-]+))?/);
      if (ids) Object.assign(c.toolArgs, { campaign: ids[1], ...(ids[2] ? { postId: ids[2] } : {}) });
      const closed = giveOnce(c.tool, c.toolArgs) ? null : closedKind(c.tool, clientId);
      if (closed) return sendResult(res, errorBody(closed.code, closed.message));
    }
    return entry.handler(req, res, url, entry);
  }));
}
