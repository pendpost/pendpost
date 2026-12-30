// config.mjs - the pendpost "Settings / Connections" surface.
//
// Splits configuration into three trust tiers:
//  - SECRETS (all *_TOKEN / *_SECRET): display-only HERE (presence + 4-char tail
//    + expiry). setConfig NEVER writes them - they are not in ENV_KEY, so config_set
//    can never reach writeEnvVars with a secret (an agent can only ever set non-secret
//    identifiers). They are written ONLY by the owner-driven connect ceremony, which
//    delegates to the engine's own auth/setup command (the per-engine CLI, or POST
//    /api/connect from the dashboard Setup page) - the engine writes .env, never this.
//  - non-secret IDENTIFIERS (page id, org urn, ...): editable, written to
//    .env via the hardened writeEnvVars (the ENV_KEY map IS the
//    whitelist of writable keys).
//  - non-secret POSTING VARIABLES (default link, utm, hashtags, timezone):
//    editable, stored in a gitignored config.json (no .env churn).
import { RADAR_DAILY_TARGET_DEFAULT, RADAR_DAILY_TARGET_MAX } from './radar-verdict.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ENV_PATH, readEnv, tokenTail, writeEnvVars, removeEnvVars, atomicWriteJson, errorBody } from './util.mjs';
import { activeRoot } from './context.mjs';
// The frozen agent-provider registry (spec 41). isRadarAgent validates `provider` against it
// the same way isRadarQuery validates `sources` against RADAR_SOURCES: refuse the typo (and
// the unverified provider) at the door rather than store a config that cannot run.
import { isSupportedProvider, extraToolProblem, EXTRA_TOOLS_MAX } from './agent-runner.mjs';
import { AUTO_APPROVE_DEFAULTS, AUTO_APPROVE_RADAR_REPLY_DEFAULTS } from './auto-approve.mjs';
import { RADAR_SOURCES, RADAR_CAPABILITIES, ENGAGE_KINDS } from './radar.mjs';
import { isRadarXConfig, isRadarWatchlist, isFeedAllowPrivate, isRadarFeedList, isGithubRepoList } from './radar-sources-config.mjs';
import { COMMENT_LANES } from './comments.mjs';
import { YT_CATEGORY_IDS, YT_DEFAULT_CATEGORY_ID, ytCategoryLabel } from './capabilities.mjs';
import { YT_DAILY_UPLOAD_CAP_DEFAULT, YT_DAILY_UPLOAD_CAP_MAX } from './youtube-pacing.mjs';
import { utmQuery } from './utm.mjs';
import { REPORT_CONFIG_ERROR, isReportConfig, mergeReport, readReport } from './report-settings.mjs';
import { agentMay, mayRadar, mayTop, noteSettings, ownerMay } from './agent-permission.mjs';
import { BULK_CONFIG_ERROR, BULK_DEFAULTS, isBulkConfig } from './bulk-settings.mjs';
import { DAYS, FIRST_TIME_DEFAULT, POSTING_TIMES_VALUES, TIME_OF_DAY_RE } from './slots.mjs';

// config.json lives in the ACTIVE client subtree (activeRoot()), not at a fixed
// workspace root - resolved at call time so withClient()/the active client are
// honored, with the legacy WORKSPACE_ROOT fallback when un-migrated.
function configPath() {
  return path.join(activeRoot(), 'config.json');
}
const DEFAULT_ORG_URN = '';

// Editable identifier field -> .env key. This map is the writable-key whitelist:
// no secret key appears here, so setConfig can never write a secret to .env.
export const IDENTIFIER_ENV_KEYS = {
  metaPageId: 'META_PAGE_ID',
  metaIgUserId: 'META_IG_USER_ID',
  metaAppId: 'META_APP_ID',
  linkedinOrgUrn: 'LINKEDIN_ORG_URN',
  linkedinPersonUrn: 'LINKEDIN_PERSON_URN',
  linkedinApiVersion: 'LINKEDIN_API_VERSION',
  ytRedirectUri: 'YT_REDIRECT_URI',
  xHandle: 'X_HANDLE',
  xRedirectUri: 'X_REDIRECT_URI',
  // Public profile handles used only to build the "open account" links (accounts.publicUrls).
  igHandle: 'IG_HANDLE',
  ytChannelId: 'YT_CHANNEL_ID',
  ytHandle: 'YT_HANDLE',
  // Reddit target subreddit + Pinterest target board are operator-set identifiers.
  redditSubreddit: 'REDDIT_SUBREDDIT',
  pinterestBoardId: 'PINTEREST_BOARD_ID',
  // GBP account + location are operator-set identifiers (numeric ids from the
  // Business Profile manager; the engine's `auth` prints candidates).
  gbpAccountId: 'GBP_ACCOUNT_ID',
  gbpLocationId: 'GBP_LOCATION_ID',
};

// locale: the per-client UI + digest language (BCP-47; en is the safe baseline
// and every key falls back to it). contentLanguage: the language the brand's own
// outbound COPY is written in - which is NOT always locale. A brand may run a de-CH
// dashboard (locale de-CH) while it posts English content; the pendpost brand does
// exactly that. Optional, defaults to '' (= follow locale). The humanizer routes its
// locale-specific behaviour (the de-CH eszett fix, the /humanizer-{en|de} skill
// choice) off this via getContentLocale(), so a de-CH UI never forces /humanizer-de
// onto English copy. platforms: the per-client platform policy map
// consumed by lib/mode.mjs platformEnabled (empty -> defaults: facebook off, rest on).
// skippedPlatforms: setup-platform ids (meta|linkedin|x|youtube) the operator
// explicitly chose NOT to onboard. Surfaced by setup.mjs so the UI shows them as
// "skipped" (not "incomplete") and stops nagging - an onboarding-UX flag only.
// autoApprove: the opt-in, owner-authorized progressive-autonomy policy
// (lib/auto-approve.mjs). enabled defaults false (fail-closed); only the owner
// can change it (setConfig gate below), so an agent can never grant itself
// autonomy.
// radar: the opt-in, default-OFF Radar (beta) listening config (spec 32,
// lib/radar.mjs). enabled defaults false (fail-closed = the beta gate: nothing scans
// until the operator turns it on); competitorsDefault is the project-wide competitor
// name list every query inherits; replyVoiceDefault is the default tone spec 34's
// reply drafting reads; queries is the per-project saved-query list (the "tweak per
// project" surface). Unlike autoApprove, MOST of it is not owner-gated: agents may tune
// queries, competitors and the beta gate itself. The exception is the autonomy key below.
// The radar keys that are OWNER-ONLY, even though posting.radar itself is agent-writable.
// Autonomy is owner-authorized everywhere else in the app (posting.autoApprove); a
// subtree an agent may edit must not become the back door around that. Declared here,
// beside the defaults it indexes, because readPosting reads it.
export const RADAR_OWNER_ONLY_KEYS = ['agent', 'xEnterprise', 'drafting', 'engage', 'x', 'watchlist', 'feedAllowPrivate'];
// x, watchlist, feedAllowPrivate (Radar 2.0 step 3, spec 54): x turns on a source billed per post
// read and sets its monthly cap; the watchlist drives those paid X `from:` reads and is seeded by
// hand; feedAllowPrivate lets a feed reach a private or loopback host (the SSRF opt-in).
// autoReply (6.7) is owner-only: it is autonomy, and autonomy is owner-authorized. It is the
// highest-risk switch in the app - it posts into other people's threads - so it ships off, with
// no lanes and lint-clean required. (autoScan (6.4) was the other member here until the cron
// recipe it parameterized was deleted; readPosting now strips it from any config still holding
// it, so nothing seeds, validates or presents a key with no reader. agent.daily joined it in
// owner round 3: daily arming is now the global posting.radar.dailyEnabled switch (was: a
// per-query cadence:'daily'), so the toggle whose off-state contradicted a query's own
// "Täglich" is gone.)
// agent (spec 41) is owner-only because `provider` chooses which binary pendpost spawns and
// `dailyBudget` caps unattended spend. dailyEnabled itself is agent-writable (like the
// per-query flag it replaced) - the owner-only dailyBudget (default 1) is the standing spend
// fence that keeps unattended autonomy owner-authorized. There is deliberately NO `mode` field: scanning is
// agent-only (owner decision 2026-07-15), so there is no engine fallback to toggle and no
// two-flag state whose middle combination means nothing.
// xEnterprise (owner round 3, point 6) is owner-only for the same reason as autoReply: it
// widens autonomy (flips x from copy-draft into the real reply lane), and X gives us no API
// to verify the claim - so only the owner may declare it, and a wrong declaration surfaces
// as the fire-time 403 -> needs_scope error, never as silent behavior.
// drafting (engagement engine, owner decision 2026-08-17) is owner-only because its two knobs
// decide how much unattended agent WORK a scan's phase 2 performs (every draft below the
// threshold is skipped; maxPerRun caps the pick) - volume policy the owner sets, exactly like
// dailyBudget. It is the DRAFT threshold, decoupled from autoReply.minScore (which stays the
// auto-POST threshold): a pending draft is harmless by construction, so its default is
// generous (minScore 30 = medium-and-up), while auto-posting stays strict and opt-in.
// engage (spec 50, "Respond for me") is owner-only for the sharpest version of the autoReply
// reason: it is the widest autonomy in the app. autoReply could post a REPLY on four lanes;
// engage can reply, like, upvote, follow, repost, message and post ORIGINAL content on every
// lane, including through the operator's own logged-in Chrome. Caps, gaps, waking hours and
// the warm-up ramp are the whole safety story, so an agent must never be able to raise a cap
// or flip the mode to live. It replaces autoReply, which stays valid for one release and is
// migrated on read (migrateAutoReplyToEngage below).
//
// Every default here is closed or conservative: mode off, nothing paused, medium-and-up
// signals only (30 = TIER_MED), no lane enabled, caps that a human could plausibly hit by
// hand, 2-15 minute gaps, waking hours only, a 14-day half-cap warm-up and a 15-minute grace
// window on the high-reach kinds. A kind with cap 0 is disabled (that is how "replies only"
// is expressed - there is no separate mode for it).
const ENGAGE_DEFAULTS = {
  mode: 'off',                          // 'off' | 'dry_run' | 'live'
  paused: false,                        // D18: a resumable pause, independent of mode
  minScore: 30,                         // act threshold; 30 = medium and up
  model: 'claude-opus-4-8',             // D9: triage, drafting and execution alike
  maxDecisionsPerRun: 40,               // the rest stay undecided for the next run
  lanes: {},                            // lane -> { enabled, handle, warmupStartedAt }
  caps: { reply: 10, like: 20, upvote: 20, follow: 5, repost: 3, dm: 2, post: 1 }, // per lane per day
  gapMinutes: { min: 2, max: 15 },
  wakingHours: { start: '08:00', end: '22:00' },   // client timezone
  warmup: { days: 14, factor: 0.5 },
  grace: { minutes: 15, followerThreshold: 10000 },
  ask: { sensitiveConfirm: true },      // D11: the agent may escalate an answered ask to confirm
  disclosure: { respectCommunityRules: true, line: 'Written with AI help, reviewed by a human at {brand}.' },
  originalPosts: { enabled: true, minSignals: 3, windowDays: 7 },
  chrome: { probeTtlHours: 24 },
};
// The engage keys whose VALUE is an object. Both the read-side re-merge and the setConfig
// write-side merge recurse into exactly these, so a partial { caps:{ dm:0 } } write never
// wipes the sibling caps and a partially persisted subtree never presents a missing key.
const ENGAGE_OBJECT_KEYS = Object.freeze(Object.keys(ENGAGE_DEFAULTS).filter((k) => ENGAGE_DEFAULTS[k] && typeof ENGAGE_DEFAULTS[k] === 'object'));
// The full-shape view of a stored (possibly partial, possibly absent) engage subtree.
function mergeEngage(stored) {
  const sub = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const out = { ...ENGAGE_DEFAULTS, ...sub };
  for (const k of ENGAGE_OBJECT_KEYS) {
    const v = sub[k];
    out[k] = { ...ENGAGE_DEFAULTS[k], ...(v && typeof v === 'object' && !Array.isArray(v) ? v : {}) };
  }
  return out;
}
// MIGRATION ON READ (spec 50 §7.1). autoReply (spec 40 6.7) is the narrow ancestor of engage:
// one kind (reply), four lanes, one threshold. It stays valid for one release, and a client
// that had it ON must not silently lose its autonomy the day engage lands - nor gain any.
// So: an UNTOUCHED engage subtree plus an ENABLED autoReply with lanes reads as engage in
// live mode, on exactly those lanes, with every non-reply kind capped at 0. That is the same
// behaviour the owner already authorized, expressed in the new shape - never wider.
//
// Pure (no I/O, no state): readPosting applies it (on the STORED subtree, not the
// default-merged one), and it is exported so a test and any future one-shot rewrite can call
// it on a plain object. It stops the moment the owner has CHOSEN A MODE: a stored `mode` is
// the policy, whatever it says, and autoReply no longer speaks for it. That is the one
// reading that cannot fight the owner - "engage still equals the defaults" would flip an
// explicit `mode:'off'` back to live for as long as the old autoReply switch sat there.
export function migrateAutoReplyToEngage(radar) {
  const storedEngage = radar && typeof radar.engage === 'object' && !Array.isArray(radar.engage) ? radar.engage : null;
  const merged = mergeEngage(storedEngage);
  if (storedEngage && 'mode' in storedEngage) return merged;
  const ar = radar && radar.autoReply;
  const lanes = ar && ar.enabled === true && Array.isArray(ar.lanes) ? ar.lanes.filter((l) => l in RADAR_CAPABILITIES) : [];
  if (!lanes.length) return merged;
  const caps = {};
  for (const k of ENGAGE_KINDS) caps[k] = k === 'reply' ? ENGAGE_DEFAULTS.caps.reply : 0;
  return {
    ...merged,
    mode: 'live',
    lanes: Object.fromEntries(lanes.map((l) => [l, { enabled: true, handle: '', warmupStartedAt: null }])),
    caps,
  };
}

// The radar-reply TRUST migration (owner Q2): the retired posting.radar.autoReply door moves into
// the auto-approve object the owner already knows, as autoApprove.radarReplies. Precedence:
//   1. An explicit stored radarReplies WINS (idempotent - once the owner has saved it here, a
//      lingering legacy autoReply never re-speaks for it).
//   2. Else the legacy posting.radar.autoReply seeds it (same shape, lanes clamped).
//   3. Else an engage-live client's reply-capable lanes seed it: that client WAS auto-posting
//      replies through the engage force-approve door (now removed), so carry the exact grant
//      across, clamped to RADAR_AUTO_REPLY_LANES - nobody silently loses auto-reply on ship day.
//   4. Else fail-closed to off.
// Pure (no I/O): readPosting applies it on the STORED subtrees. Exported for a test.
export function deriveRadarReplies(rrStored, legacyAutoReply, engage) {
  const hasStored = rrStored && typeof rrStored === 'object' && !Array.isArray(rrStored);
  // An OWNER-ARMED radarReplies (enabled, or carrying lanes) is the source of truth and wins - once
  // set here, a lingering legacy autoReply never re-speaks for it. A default-off radarReplies (what
  // setConfig persists before anyone arms it) must NOT block the one-time legacy/engage migration.
  const armed = hasStored && (rrStored.enabled === true || (Array.isArray(rrStored.lanes) && rrStored.lanes.length > 0));
  if (armed) {
    return { ...AUTO_APPROVE_RADAR_REPLY_DEFAULTS, ...rrStored };
  }
  if (legacyAutoReply && typeof legacyAutoReply === 'object' && !Array.isArray(legacyAutoReply)) {
    return {
      ...AUTO_APPROVE_RADAR_REPLY_DEFAULTS,
      enabled: legacyAutoReply.enabled === true,
      lanes: Array.isArray(legacyAutoReply.lanes) ? legacyAutoReply.lanes.filter((l) => RADAR_AUTO_REPLY_LANES.includes(l)) : [],
      requireLintClean: legacyAutoReply.requireLintClean !== false,
      ...(Number.isFinite(legacyAutoReply.minScore) ? { minScore: legacyAutoReply.minScore } : {}),
    };
  }
  // ONLY a LIVE engage client was actually auto-posting replies (dry_run posts nothing, so it never
  // authorized unread replies - it must not seed a trust grant).
  if (engage && engage.mode === 'live' && engage.lanes && typeof engage.lanes === 'object'
      && Number(engage.caps?.reply) > 0) {
    const lanes = Object.entries(engage.lanes)
      .filter(([lane, cfg]) => cfg && cfg.enabled === true && RADAR_AUTO_REPLY_LANES.includes(lane))
      .map(([lane]) => lane);
    if (lanes.length) return { ...AUTO_APPROVE_RADAR_REPLY_DEFAULTS, enabled: true, lanes };
  }
  // No legacy/engage source: keep a stored-but-disarmed radarReplies (its requireLintClean/minScore
  // choices round-trip), else fail-closed to the defaults.
  return { ...AUTO_APPROVE_RADAR_REPLY_DEFAULTS, ...(hasStored ? rrStored : {}) };
}
// The default scan LOOKBACK in days (Radar 2.0 step 1, 2026-10-29: was 90). Radar's job is the
// conversations a reply can still join, and a thread older than a week rarely is one: 90 days filled
// feeds with April threads in October. A client that saved its own lookbackDays keeps it (an explicit
// value always wins over this default); evergreen threads are the GEO step's job, not a wider window.
export const RADAR_LOOKBACK_DAYS_DEFAULT = 7;
export const RADAR_DEFAULTS = { enabled: false, competitorsDefault: [], replyVoiceDefault: '', blockedDomains: [], ownHandles: [], ambiguousTerms: [], queries: [], sources: {}, dailyEnabled: false, dailyAt: '09:00', dailyTarget: RADAR_DAILY_TARGET_DEFAULT, lookbackDays: RADAR_LOOKBACK_DAYS_DEFAULT, xEnterprise: false, geo: { buyingQuestions: [], provider: '' }, brand: { facts: '', isSupplyOnly: false, audience: '', notForClaims: '' }, agent: { provider: '', dailyBudget: 1, maxPerRun: 20, extraTools: [], autoFix: false }, drafting: { enabled: true, minScore: 30, maxPerRun: 20 }, engage: { ...ENGAGE_DEFAULTS } };
// brand (per-tenant product identity): the fact sheet the Radar agent judges threads against, in
// BOTH phases. Empty => pendpost's own project keeps its hardcoded PRODUCT_FACTS, every other project
// gets answers that say nothing about it until it sets facts here (radarBrandFacts, lib/radar-prompt.mjs). AGENT-writable (not in RADAR_OWNER_ONLY_KEYS): agents
// tune Radar, exactly like queries/competitorsDefault. isSupplyOnly + audience encode the
// supply-vs-demand posture so a supply thread routes to reply and a demand thread to watch.
// R6a (ux-audit 2026-08-04, dim-1 L5+L3): the two opt-in publish-gate refinements.
// Both are OWNER-ONLY (POSTING_OWNER_ONLY_KEYS below) and DEFAULT OFF (null): they
// change when the human gate re-asks (approvalExpiryHours ages an approval back to
// review) or when a slot moves (slotSlipMinutes), so like autoApprove they are
// policy an agent must never grant itself. Fail-closed by construction - each can
// only ever revoke eligibility or move time, never publish anything.
//
// digest: delivery of the daily digest (ux-audit 2026-08-04 R2, dim-3 gap 8). The
// digest used to be pull-only - renderable on every face, pushed on none. notify
// defaults ON (the scheduler pushes one macOS notification after the daily insights
// sweep, lib/notify.mjs notifyDailyDigest); notify:false is the owner's opt-out. A
// notification preference, but OWNER-ONLY in setConfig: no agent may silence what the owner reads.
const DIGEST_DEFAULTS = { notify: true };
// notify: WHERE a push goes, as opposed to whether one is sent (digest.notify above).
// telegramChatId is the owner's own chat with the brand's existing Telegram bot, stored by
// the `owner-chat` ceremony (spec 50 S7) - the bot token already exists from the Telegram
// lane, so no secret is typed and nothing here is a credential. Empty ('') = no Telegram
// push; the macOS notification still fires and the digest carries the setup line, so a
// missing chat id degrades, never throws. OWNER-ONLY since messages about failed posts go there too
// (lib/messages.mjs): an agent that could change the chat could silence them or read them elsewhere.
const NOTIFY_DEFAULTS = { telegramChatId: '' };
// review (spec 48 R10, client review link): the per-client sign-off policy.
//   - required: two-step client sign-off. When ON, an operator "approve" is only a
//     "send for sign-off" - a post is publish-eligible ONLY once a reviewer signs it
//     (the W4 fence: eligibleDuePosts skip + buildPublishJob throw + reviewPending).
//     OWNER-ONLY (autoApprove precedent): it is publish policy, never an agent's to grant.
//   - hosted: the always-on cloud-served review link. OWNER-ONLY, and it REFUSES to
//     enable for now (the pendpost-cloud receiver is flagged not built, spec 48 §9.4):
//     enabling always fails-closed with an honest reason. The LOCAL review link carries
//     the full capability without it.
//   - contact: an OPTIONAL per-client mailto/contact the neutral inactive-link page (V3)
//     offers a dead-link bearer (owner decision O4). NOT owner-only - an operator sets it.
// All three default CLOSED / unset: no sign-off gate, no hosted link, no contact.
const REVIEW_DEFAULTS = { required: false, hosted: false, contact: null };
// relationshipMemory (spec 49 R12): the per-brand relationship-memory (engagers) policy.
//   - agentRead: whether the drafting agent may read the operator's relationship graph
//     over MCP (`list_engagers`). DEFAULT false (fail-closed): the person-graph is the
//     operator's private local memory, and sharing it with the agent is an explicit
//     owner opt-in matching the progressive-autonomy posture (auto-approve is opt-in,
//     owner-gated). The operator's own GUI popover and REST reads are NEVER gated by it;
//     only the MCP read verb is. The owner-driven write verbs (forget/unforget/link/
//     unlink) are unaffected by this flag - they are owner-driven regardless.
const RELATIONSHIP_MEMORY_DEFAULTS = { agentRead: false };
// commentWatch (own-post comment monitoring): the opt-in sweep that watches the
// operator's OWN published posts for new comments to reply to. A top-level posting
// SIBLING (like digest/review/relationshipMemory), NOT a radar rider: the code keeps
// own-post comments distinct from radar's external signals (lib/comments.mjs boundary),
// so this is a sibling subtree, not nested under radar. enabled defaults OFF
// (fail-closed, the radar-beta precedent): nothing sweeps until the owner turns it on,
// and every other sweep this program runs is opt-in the same way. intervalHours is the
// cadence (own-post replies are time-sensitive, so this runs a few times a day, NOT the
// once-daily radar clock); windowDays bounds which recently-published posts are watched
// (a rolling window, so an old post's thread is not re-read forever). lanes is the
// per-lane opt-out map { [lane]: { watch:boolean } }, mirroring radar.sources' shape.
// NOT owner-only: it is a read sweep + a manual reply surface, not autonomy (no
// auto-posting), so an agent may enable it (the base-radar precedent, not the autoReply one).
// likeAnswers: a like on a comment takes it off the list. Off: it waits until an answer or Done.
// spam: where suspected spam stands ('fold' one closed line at the end, 'hide' only in the settings,
// 'mark' in the list with its reason); it never counts and never alerts, in all three.
// ignoreHides: what "Ignore" does to the person ('once' nothing, 'two' hidden after the second, 'all' at once).
const COMMENT_WATCH_DEFAULTS = { enabled: false, intervalHours: 4, windowDays: 14, lanes: {}, likeAnswers: false, spam: 'fold', ignoreHides: 'two' };
const COMMENT_WATCH_CHOICES = { spam: ['fold', 'hide', 'mark'], ignoreHides: ['once', 'two', 'all'] };
// insights (cost-aware metrics refresh): metered-read lanes (X, which bills per API read)
// are NEVER pulled by the daily background sweep unless the owner opts them in here.
// meteredAuto is the list of metered lane ids included in the AUTOMATIC 24h sweep; default
// [] (fail-closed / no spend). Free lanes always auto-refresh and carry no entry. OWNER-ONLY
// (POSTING_OWNER_ONLY_KEYS): turning on a recurring paid read is cost policy, not an agent's
// to grant - the autoApprove precedent. A manual "everything" refresh and the agent's
// fetch_insights{scope:'all'} spend per-call and are gated at their own call site, not here.
// countAfterDays (3 or 7): the age at which a post counts on the Insights page, so that a young post
// is never compared with an old one (lib/numbers.mjs).
const INSIGHTS_DEFAULTS = { meteredAuto: [], countAfterDays: 7 };
// youtube (issue #39): brand-level YouTube upload defaults. defaultCategoryId is the
// category a video is filed under when the post sets no youtubeCategoryId (one of
// YouTube's assignable ids, lib/capabilities.mjs YT_CATEGORIES); '27' (Education) is what
// every upload used before it was configurable, so nothing changes until someone sets it.
// NOT owner-only: it is filing metadata, not autonomy or cost policy.
// dailyUploadCap (lib/youtube-pacing.mjs): how many native uploads may START per channel in
// any rolling 24h; the scheduler holds the rest, nearest slot first. Default 6 sits under the
// limit YouTube enforced on 12.12.2026 (13 approved at once, refused after a few). A pacing
// setting like preflightLeadMinutes, not autonomy, so an agent may set it too.
const YOUTUBE_DEFAULTS = { defaultCategoryId: YT_DEFAULT_CATEGORY_ID, dailyUploadCap: YT_DAILY_UPLOAD_CAP_DEFAULT };
// mediaCleanup (docs/specs/media-cleanup.md): delete a brand's local VIDEO renders once every
// post that uses them is done (posted / rejected / deleted / natively handed off) and graceDays
// have passed, so verify, insights and a re-publish still find the file. enabled defaults OFF.
// NOT owner-only: it is local disk housekeeping behind strict reference rules, not autonomy.
// platforms: the channels the project rule covers ([] = every channel); covers: also delete the
// cover images of deleted videos (spec sections 5 and 6, 2026-12-12).
const MEDIA_CLEANUP_DEFAULTS = { enabled: false, graceDays: 7, platforms: [], covers: false };
// planner (owner pick 28.12.2026, docs/ux/calendar-frame.md): how the calendar finds times and
// what it says. firstTime: the time of the first post of a project that has none yet (HH:MM, the
// project's clock). postingTimes: 'repeated' counts a time once two posts used it, 'all' every
// time. warnClash: say so when two posts share a minute and a network. calendarDrafts and
// calendarEntry: what the calendar address shows (lib/ics.mjs). NOT owner-only: nothing here
// approves, publishes or costs. Except PLANNER_OWNER_KEYS (docs/ux/s3-times-frame.md, betas slots and
// bestTime): times = the fixed posting times { <network>: { "HH:MM": ["mon", ...] } }, a network that
// is missing goes by its posts; campaignTimes = a campaign may keep other times; agentTimes = an agent
// may change the times, through posting_times_set only; bestPosts = posts a time needs before it can
// be suggested.
const PLANNER_DEFAULTS = { firstTime: FIRST_TIME_DEFAULT, postingTimes: 'repeated', warnClash: true, calendarDrafts: true, calendarEntry: 'short', times: {}, campaignTimes: false, agentTimes: false, bestPosts: 10 };
const PLANNER_OWNER_KEYS = ['times', 'campaignTimes', 'agentTimes', 'bestPosts'];
export const BEST_POSTS_VALUES = Object.freeze([10, 20, 30]);
export const POSTING_TIMES_MAX = 1440; // per network: every minute, so times read from many posts can be changed too
export const CALENDAR_ENTRY_VALUES = Object.freeze(['short', 'full']);
// agent (owner decision 12.12.2026): the workspace's agent jobs that are not Radar's.
// autoDiagnose = the agent takes the first look at every NEW publish failure on its own
// (lib/agent-diagnose.mjs autoDiagnoseSweep). Default ON (the owner's pick). OWNER-ONLY
// (POSTING_OWNER_ONLY_KEYS): it spends the operator's subscription, so it is cost policy.
// diagnosePerDay = how many of those first looks may start per project per UTC day (one of
// AGENT_DIAGNOSE_PER_DAY; default 20, the owner's pick). A manual "Ask agent again" ignores it.
export const AGENT_DIAGNOSE_PER_DAY = Object.freeze([5, 10, 20, 50]);
const AGENT_DEFAULTS = { autoDiagnose: true, diagnosePerDay: 20 };
// savedTexts (docs/ux/writing-frame.md, B): share = this project's blocks and templates can be used
// in every project of this workspace (default: they stay here). agentSave = an agent may save texts
// of its own. OWNER-ONLY: an agent must neither open one client's texts to another nor allow itself.
const SAVED_TEXTS_DEFAULTS = { share: false, agentSave: true };
// beta: one switch per feature that is still being tried out, { <feature>: true }, everything off
// until the owner says so. One generic subtree for all of them: a save of one switch leaves the
// others alone, and a switch this version does not know stays as it is. betaOn() is the one reader.
const BETA_NAME_RE = /^[a-z][a-zA-Z0-9]{0,39}$/;
const POSTING_DEFAULTS = { defaultLink: '', utm: '', hashtagPresets: [], defaultTimezone: 'UTC', locale: 'en', contentLanguage: '', platforms: {}, skippedPlatforms: [], publicMediaBaseUrl: '', approvalExpiryHours: null, slotSlipMinutes: null, overdueGraceSeconds: 90, demoLiveGuard: true, waitForConnect: true, carouselViaCloud: false, reelsAlsoStory: false, lateApproval: 'ask', igNameRefused: 'hold', preflightLeadMinutes: 120, autoApprove: { ...AUTO_APPROVE_DEFAULTS }, radar: { ...RADAR_DEFAULTS }, digest: { ...DIGEST_DEFAULTS }, notify: { ...NOTIFY_DEFAULTS }, review: { ...REVIEW_DEFAULTS }, relationshipMemory: { ...RELATIONSHIP_MEMORY_DEFAULTS }, commentWatch: { ...COMMENT_WATCH_DEFAULTS }, insights: { ...INSIGHTS_DEFAULTS }, youtube: { ...YOUTUBE_DEFAULTS }, mediaCleanup: { ...MEDIA_CLEANUP_DEFAULTS }, agent: { ...AGENT_DEFAULTS }, planner: { ...PLANNER_DEFAULTS }, savedTexts: { ...SAVED_TEXTS_DEFAULTS }, bulk: { ...BULK_DEFAULTS }, report: readReport(null), beta: {} };

// Top-level posting keys only the OWNER may write (the autoApprove precedent,
// spec 40: autonomy/policy is owner-authorized). Exported so tests pin the set.
// relationshipMemory is whole-object owner-only (its one key, agentRead, widens what the
// agent may read - so an agent must never grant itself agent-read, the autoApprove rule).
export const POSTING_OWNER_ONLY_KEYS = ['autoApprove', 'approvalExpiryHours', 'slotSlipMinutes', 'lateApproval', 'igNameRefused', 'overdueGraceSeconds', 'demoLiveGuard', 'carouselViaCloud', 'relationshipMemory', 'insights', 'agent', 'savedTexts', 'notify', 'digest'];

// The review-subtree keys only the OWNER may write (nested owner-gate, the
// RADAR_OWNER_ONLY_KEYS precedent). `required` and `hosted` are sign-off / publish
// policy; `review.contact` is deliberately absent so an operator can set it.
export const REVIEW_OWNER_ONLY_KEYS = ['required', 'hosted'];

// The merged posting config, memoized per config.json by its stat (ino + size + mtime): getPosting
// sits on nearly every read path (several times per plan-store walk and per validation), and
// re-reading + re-parsing + re-merging a 12-19 KB file each time was a measurable share of the
// event-loop time a burst of GETs costs. Every caller gets its OWN deep copy, so a caller that
// edits what it read (a read-modify-write) can never leak into the next read. A missing file is
// never cached (the defaults path below is cheap and must follow the file appearing).
const postingCache = new Map(); // abs config path -> { sig, value }
// The last config.json that read AND parsed, per path. A config that EXISTS but will not read
// right now (EMFILE under a request burst: stat needs no fd, open does; EACCES; a half-written
// or invalid file) serves this instead of the defaults: the defaults would flip every per-client
// setting, review.required (the client sign-off fence) first, to its fail-OPEN default.
const lastGoodPosting = new Map(); // abs config path -> value

// { value, error }: error is null when config.json read and parsed, or is simply ABSENT (a
// fresh client runs on the defaults by design); otherwise it names why the file that exists
// could not be used, and value is the last good copy (the defaults only if there never was one).
function readPostingTracked() {
  const p = configPath();
  let sig = null;
  try {
    const st = fs.statSync(p);
    sig = `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch { /* missing or unreadable: no memo; the strict read below says which */ }
  const hit = sig ? postingCache.get(p) : null;
  if (hit && hit.sig === sig) return { value: structuredClone(hit.value), error: null, code: null };
  let value;
  try {
    value = readPostingUncached({ strict: true });
  } catch (err) {
    // ONLY a successful parse is memoized, so a failed read is retried on the next call.
    postingCache.delete(p);
    // ABSENT means "run on the defaults" (a fresh client, or an owner who deleted the file to
    // reset it: the owner's rule holds only a file that EXISTS but will not read). lstat too, so
    // a dangling symlink reads as a broken config, not an absent one.
    if (err && err.code === 'ENOENT') {
      let present = false;
      try { fs.lstatSync(p); present = true; } catch { /* truly absent */ }
      if (!present) return { value: readPostingUncached(), error: null, code: null };
    }
    const good = lastGoodPosting.get(p);
    const reason = (err && (err.code || err.message)) || String(err);
    return {
      value: good ? autonomyClosed(structuredClone(good)) : readPostingUncached(),
      error: `config.json exists but cannot be read (${reason})`,
      code: 'config_unreadable',
    };
  }
  try {
    if (sig) postingCache.set(p, { sig, value: structuredClone(value) });
    lastGoodPosting.set(p, structuredClone(value));
  } catch { postingCache.delete(p); }
  return { value, error: null, code: null };
}

// While config.json cannot be read, the last good copy keeps the dashboard and the publish
// fences honest (review.required stays what it was: ON is its safe direction), but it must not
// keep AUTONOMY running on settings the owner may be changing right now (critic round 4: a
// hand-edit turning the engage autopilot off, saved with a typo, kept liking/replying/following
// live). Every switch that lets pendpost act or spend on its own reads its fail-closed default.
function autonomyClosed(posting) {
  posting.autoApprove = { ...structuredClone(AUTO_APPROVE_DEFAULTS), radarReplies: { ...AUTO_APPROVE_RADAR_REPLY_DEFAULTS } };
  if (posting.radar && typeof posting.radar === 'object') {
    posting.radar.dailyEnabled = false;
    if (posting.radar.engage && typeof posting.radar.engage === 'object') posting.radar.engage.mode = 'off';
    if (posting.radar.autoReply && typeof posting.radar.autoReply === 'object') posting.radar.autoReply.enabled = false;
  }
  if (posting.insights && typeof posting.insights === 'object') posting.insights.meteredAuto = [];
  return posting;
}

function readPosting() {
  return readPostingTracked().value;
}

// Why this client's config.json cannot be trusted right now, or null (read fine, or absent).
// THE publish hold (owner decision 2026-10-14): a publish run never fires on guessed settings,
// so lib/scheduler.mjs runDueExclusive and lib/cloud-client.mjs pushApprovedJobs refuse with
// config_unreadable while this is non-null, and retry on the next tick.
export function postingConfigError() {
  return readPostingTracked().error;
}

// strict: rethrow a read/parse failure instead of serving the defaults (readPosting's memo uses
// it to tell a real config from the fallback; every other caller keeps the defaults behavior).
function readPostingUncached({ strict = false } = {}) {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    // Valid JSON of the wrong shape (null, [], 5) is a broken config, not "all defaults".
    if (strict && (!data || typeof data !== 'object' || Array.isArray(data))) throw new Error('config.json is not a JSON object');
    const merged = { ...POSTING_DEFAULTS, ...(data && typeof data === 'object' ? data : {}) };
    // autoApprove is an object: always present the full shape, even if only a
    // partial policy was persisted, so callers never see missing keys.
    const stored = data && typeof data.autoApprove === 'object' && !Array.isArray(data.autoApprove) ? data.autoApprove : {};
    merged.autoApprove = { ...AUTO_APPROVE_DEFAULTS, ...stored };
    // radar (spec 32) is an object too: always present the full shape (enabled +
    // competitorsDefault + replyVoiceDefault + queries) even if a partial subtree was
    // persisted, so a scan/panel never sees enabled undefined (fail-closed) or a
    // missing queries array. Mirrors the autoApprove re-merge above.
    const radarStored = data && typeof data.radar === 'object' && !Array.isArray(data.radar) ? data.radar : {};
    merged.radar = { ...RADAR_DEFAULTS, ...radarStored };
    // digest (R2) gets the same full-shape re-merge: a caller reading digest.notify
    // must always see a real boolean (default ON), never undefined.
    const digestStored = data && typeof data.digest === 'object' && !Array.isArray(data.digest) ? data.digest : {};
    merged.digest = { ...DIGEST_DEFAULTS, ...digestStored };
    // notify (spec 50 S7) gets the same full-shape re-merge: a caller reading
    // notify.telegramChatId must always see a real string (default '' = not set up),
    // never undefined, so the push path can branch on it without a guard.
    const notifyStored = data && typeof data.notify === 'object' && !Array.isArray(data.notify) ? data.notify : {};
    merged.notify = { ...NOTIFY_DEFAULTS, ...notifyStored };
    // review (spec 48) gets the same full-shape re-merge: a caller reading
    // review.required (the sign-off fence) must always see a real boolean (default
    // OFF / fail-closed), never undefined, even from a partially persisted subtree.
    const reviewStored = data && typeof data.review === 'object' && !Array.isArray(data.review) ? data.review : {};
    merged.review = { ...REVIEW_DEFAULTS, ...reviewStored };
    // relationshipMemory (spec 49 R12) gets the same full-shape re-merge: a caller reading
    // relationshipMemory.agentRead (the agent-read gate) must always see a real boolean
    // (default OFF / fail-closed), never undefined, even from a partially persisted subtree.
    const relMemStored = data && typeof data.relationshipMemory === 'object' && !Array.isArray(data.relationshipMemory) ? data.relationshipMemory : {};
    merged.relationshipMemory = { ...RELATIONSHIP_MEMORY_DEFAULTS, ...relMemStored };
    // commentWatch (own-post comment monitoring) gets the same full-shape re-merge: a
    // caller reading commentWatch.enabled (the sweep gate) must always see a real boolean
    // (default OFF / fail-closed), never undefined, even from a partially persisted subtree.
    const commentWatchStored = data && typeof data.commentWatch === 'object' && !Array.isArray(data.commentWatch) ? data.commentWatch : {};
    merged.commentWatch = { ...COMMENT_WATCH_DEFAULTS, ...commentWatchStored };
    // insights (cost-aware refresh) gets the same full-shape re-merge: a caller reading
    // insights.meteredAuto (the paid-lane opt-in) must always see a real array (default []),
    // never undefined, even from a partially persisted subtree.
    const insightsStored = data && typeof data.insights === 'object' && !Array.isArray(data.insights) ? data.insights : {};
    merged.insights = { ...INSIGHTS_DEFAULTS, ...insightsStored };
    // youtube (issue #39) gets the same full-shape re-merge: the engine and Check read
    // youtube.defaultCategoryId and must always see a real id, never undefined.
    const youtubeStored = data && typeof data.youtube === 'object' && !Array.isArray(data.youtube) ? data.youtube : {};
    merged.youtube = { ...YOUTUBE_DEFAULTS, ...youtubeStored };
    // mediaCleanup gets the same full-shape re-merge: the daily sweep reads enabled/graceDays
    // and must always see a real boolean + number, never undefined.
    const mediaCleanupStored = data && typeof data.mediaCleanup === 'object' && !Array.isArray(data.mediaCleanup) ? data.mediaCleanup : {};
    merged.mediaCleanup = { ...MEDIA_CLEANUP_DEFAULTS, ...mediaCleanupStored };
    // agent gets the same full-shape re-merge: the sweep reads agent.autoDiagnose and must
    // always see a real boolean (default ON), never undefined.
    const agentStored = data && typeof data.agent === 'object' && !Array.isArray(data.agent) ? data.agent : {};
    merged.agent = { ...AGENT_DEFAULTS, ...agentStored };
    const plannerStored = data && typeof data.planner === 'object' && !Array.isArray(data.planner) ? data.planner : {};
    merged.planner = { ...PLANNER_DEFAULTS, ...plannerStored };
    const savedStored = data && typeof data.savedTexts === 'object' && !Array.isArray(data.savedTexts) ? data.savedTexts : {};
    merged.savedTexts = { ...SAVED_TEXTS_DEFAULTS, ...savedStored };
    const bulkStored = data && typeof data.bulk === 'object' && !Array.isArray(data.bulk) ? data.bulk : {};
    merged.bulk = { ...BULK_DEFAULTS, ...bulkStored };
    merged.report = readReport(data?.report);
    merged.beta = data && typeof data.beta === 'object' && data.beta && !Array.isArray(data.beta) ? data.beta : {};
    // STRIP THE RETIRED / INVALID, on the way out. Two values could be sitting in an already
    // persisted config: `autoScan` (written by a build whose cron-recipe generator has since
    // been deleted) and a query `source` that is not a real engine. Both are now refused by the
    // validator, and refusing alone would BRICK those installs: the Studio persists the whole
    // radar subtree as a read-modify-write, so it would read a config it could no longer save.
    // Stripping here means what the caller echoes back is already clean, and no migration,
    // no version stamp and no rewrite-on-boot is needed.
    //
    // This LOSES nothing. Nothing has read autoScan since the generator was deleted, and
    // runRadarScan already filtered unknown sources out of the scan - so the config now simply
    // says what the engine was doing anyway.
    delete merged.radar.autoScan;
    // Cadence collapsed to ONE global flag (owner: "decide the cadence once"). Derive dailyEnabled
    // from any query still carrying the retired per-query daily cadence - UNLESS the global flag was
    // already persisted, in which case storedDaily wins, so once it is saved the derivation stops
    // re-reading stale cadence and stays idempotent for headless installs that never open the
    // Studio. Unlike the autoScan strip this READS the old value before dropping it, so a client
    // with daily queries keeps scanning daily. Derive BEFORE the query map below (it still sees
    // cadence), then strip per-query `cadence` in the same pass that filters unknown sources.
    if (typeof radarStored.dailyEnabled !== 'boolean') {
      merged.radar.dailyEnabled = Array.isArray(merged.radar.queries)
        && merged.radar.queries.some((q) => q && q.enabled !== false && q.cadence === 'daily');
    }
    if (Array.isArray(merged.radar.queries)) {
      merged.radar.queries = merged.radar.queries.map((q) => {
        if (!q || typeof q !== 'object') return q;
        const rest = { ...q };
        delete rest.cadence; // retired: per-query cadence is now the global dailyEnabled flag
        if (Array.isArray(rest.sources)) rest.sources = rest.sources.filter((x) => RADAR_SOURCES.includes(x));
        return rest;
      });
    }
    // geo (spec 35) is a nested object: always present the full shape (buyingQuestions +
    // provider) even if a partial geo was persisted, mirroring the autoApprove re-merge.
    const geoStored = radarStored.geo && typeof radarStored.geo === 'object' && !Array.isArray(radarStored.geo) ? radarStored.geo : {};
    merged.radar.geo = { ...RADAR_DEFAULTS.geo, ...geoStored };
    // brand (per-tenant fact sheet) gets the same full-shape re-merge as geo: a caller reading
    // brand.facts must always see a real string (default ''), never undefined, even from a
    // partially persisted subtree - so the draft/scan prompts can trust the shape.
    const brandStored = radarStored.brand && typeof radarStored.brand === 'object' && !Array.isArray(radarStored.brand) ? radarStored.brand : {};
    merged.radar.brand = { ...RADAR_DEFAULTS.brand, ...brandStored };
    // The owner-only object subtrees (agent, drafting) get the same full-shape re-merge for the
    // same reason: a partially persisted subtree would otherwise present without some keys, and a
    // caller reading them would silently get undefined. Fail-closed shapes throughout. (engage is
    // handled one level deeper just below; xEnterprise is a scalar and rides the base merge.)
    for (const k of RADAR_OWNER_ONLY_KEYS) {
      // Scalar owner-only keys (xEnterprise) ride the base radar merge above; only the
      // OBJECT subtrees need the full-shape re-merge.
      if (typeof RADAR_DEFAULTS[k] !== 'object') continue;
      const sub = radarStored[k] && typeof radarStored[k] === 'object' && !Array.isArray(radarStored[k]) ? radarStored[k] : {};
      merged.radar[k] = { ...RADAR_DEFAULTS[k], ...sub };
    }
    // engage (spec 50) needs the re-merge ONE LEVEL DEEPER than its owner-only siblings: its
    // value keys (caps, gapMinutes, warmup, grace, ...) are themselves objects, so the shallow
    // merge above would present a stored partial `caps` with its sibling kinds missing - and a
    // missing cap reads as "no limit" at exactly the wrong place. migrateAutoReplyToEngage does
    // that full-shape merge and, for a client still on the old autoReply switch, expresses the
    // autonomy the owner already authorized in the new shape.
    merged.radar.engage = migrateAutoReplyToEngage({ ...merged.radar, engage: radarStored.engage });
    // MERGE the radar-reply trust into the auto-approve object (owner Q2). Runs AFTER the engage
    // migration so the engage-live seed sees the folded lanes. Explicit autoApprove.radarReplies
    // wins; else the legacy radar.autoReply; else engage-live reply lanes; else off. Then strip
    // the retired radar.autoReply (reading it first) - the autoScan precedent, so an old install
    // still saves through the Studio's read-modify-write.
    merged.autoApprove.radarReplies = deriveRadarReplies(stored.radarReplies, radarStored.autoReply, merged.radar.engage);
    delete merged.radar.autoReply;
    // agent.daily retired (owner round 3): arming is derived from provider + a daily query.
    // Strip it AFTER the re-merge above so a config persisted by an older build stays
    // saveable (the validator now refuses the key) - the autoScan precedent, same reasoning.
    delete merged.radar.agent.daily;
    return merged;
  } catch (err) {
    if (strict) throw err;
    return { ...POSTING_DEFAULTS, autoApprove: { ...AUTO_APPROVE_DEFAULTS }, radar: { ...RADAR_DEFAULTS, engage: mergeEngage(null) }, digest: { ...DIGEST_DEFAULTS }, notify: { ...NOTIFY_DEFAULTS }, review: { ...REVIEW_DEFAULTS }, relationshipMemory: { ...RELATIONSHIP_MEMORY_DEFAULTS }, commentWatch: { ...COMMENT_WATCH_DEFAULTS }, insights: { ...INSIGHTS_DEFAULTS }, youtube: { ...YOUTUBE_DEFAULTS }, mediaCleanup: { ...MEDIA_CLEANUP_DEFAULTS }, agent: { ...AGENT_DEFAULTS }, planner: { ...PLANNER_DEFAULTS }, savedTexts: { ...SAVED_TEXTS_DEFAULTS }, bulk: { ...BULK_DEFAULTS }, report: readReport(null), beta: {} };
  }
}

function identifiers() {
  return {
    metaPageId: readEnv('META_PAGE_ID') || '',
    metaIgUserId: readEnv('META_IG_USER_ID') || '',
    metaAppId: readEnv('META_APP_ID') || '',
    linkedinOrgUrn: readEnv('LINKEDIN_ORG_URN') || DEFAULT_ORG_URN,
    linkedinPersonUrn: readEnv('LINKEDIN_PERSON_URN') || '',
    linkedinApiVersion: readEnv('LINKEDIN_API_VERSION') || '',
    ytRedirectUri: readEnv('YT_REDIRECT_URI') || '',
    xHandle: readEnv('X_HANDLE') || '',
    xRedirectUri: readEnv('X_REDIRECT_URI') || '',
    igHandle: readEnv('IG_HANDLE') || '',
    ytChannelId: readEnv('YT_CHANNEL_ID') || '',
    ytHandle: readEnv('YT_HANDLE') || '',
    redditSubreddit: readEnv('REDDIT_SUBREDDIT') || '',
    pinterestBoardId: readEnv('PINTEREST_BOARD_ID') || '',
    gbpAccountId: readEnv('GBP_ACCOUNT_ID') || '',
    gbpLocationId: readEnv('GBP_LOCATION_ID') || '',
  };
}

// presence + tail (+ expiry) only - never the value.
function secret(name, expiry) {
  const v = readEnv(name);
  return { present: Boolean(v), tail: tokenTail(v), ...(expiry ? { expiry } : {}) };
}

function secrets() {
  const liExp = Number(readEnv('LINKEDIN_TOKEN_EXPIRES_AT') || 0) || null;
  const xExp = Number(readEnv('X_TOKEN_EXPIRES_AT') || 0) || null;
  const pinExp = Number(readEnv('PINTEREST_TOKEN_EXPIRES_AT') || 0) || null;
  const ttExp = Number(readEnv('TIKTOK_TOKEN_EXPIRES_AT') || 0) || null;
  const gbpExp = Number(readEnv('GBP_TOKEN_EXPIRES_AT') || 0) || null;
  return {
    metaPageToken: secret('META_PAGE_TOKEN', 'non-expiring page token'),
    metaAppSecret: secret('META_APP_SECRET'),
    metaSystemUserToken: secret('META_SYSTEM_USER_TOKEN'),
    linkedinClientSecret: secret('LINKEDIN_CLIENT_SECRET'),
    linkedinAccessToken: { ...secret('LINKEDIN_ACCESS_TOKEN'), expiresAt: liExp ? new Date(liExp).toISOString() : null },
    linkedinRefreshToken: secret('LINKEDIN_REFRESH_TOKEN'),
    ytClientSecret: secret('YT_CLIENT_SECRET'),
    ytRefreshToken: secret('YT_REFRESH_TOKEN', 'durable refresh token, minted on demand'),
    // X OAuth 2.0 PKCE secrets (short-lived access token + rotating refresh token) ...
    xClientSecret: secret('X_CLIENT_SECRET'),
    xAccessToken: { ...secret('X_ACCESS_TOKEN', 'short-lived (2h) access token'), expiresAt: xExp ? new Date(xExp).toISOString() : null },
    xRefreshToken: secret('X_REFRESH_TOKEN', 'rotating refresh token'),
    // ... and the OAuth 1.0a User Context secrets (long-lived portal credentials).
    xApiSecret: secret('X_API_SECRET'),
    xAccessTokenSecret: secret('X_ACCESS_TOKEN_SECRET'),
    // Static-credential lanes: a Telegram bot token, a Discord channel webhook URL.
    telegramBotToken: secret('TELEGRAM_BOT_TOKEN', 'static bot token'),
    discordWebhookUrl: secret('DISCORD_WEBHOOK_URL', 'static webhook URL'),
    // Reddit: a script-app secret + the posting account password (password grant).
    redditClientSecret: secret('REDDIT_CLIENT_SECRET'),
    redditPassword: secret('REDDIT_PASSWORD', 'posting account password'),
    // Pinterest: app secret + the rotating OAuth tokens.
    pinterestAppSecret: secret('PINTEREST_APP_SECRET'),
    pinterestAccessToken: { ...secret('PINTEREST_ACCESS_TOKEN', 'short-lived access token'), expiresAt: pinExp ? new Date(pinExp).toISOString() : null },
    pinterestRefreshToken: secret('PINTEREST_REFRESH_TOKEN', 'rotating refresh token'),
    // TikTok: client secret + the rotating OAuth tokens.
    tiktokClientSecret: secret('TIKTOK_CLIENT_SECRET'),
    tiktokAccessToken: { ...secret('TIKTOK_ACCESS_TOKEN', 'short-lived access token'), expiresAt: ttExp ? new Date(ttExp).toISOString() : null },
    tiktokRefreshToken: secret('TIKTOK_REFRESH_TOKEN', 'rotating refresh token'),
    // Static-credential wave-2 lanes: Mastodon app token, WordPress application
    // password, Ghost custom-integration Admin API key, Nostr signing key.
    mastodonAccessToken: secret('MASTODON_ACCESS_TOKEN', 'static app access token'),
    wordpressAppPassword: secret('WORDPRESS_APP_PASSWORD', 'application password'),
    ghostAdminApiKey: secret('GHOST_ADMIN_API_KEY', 'Admin API key (id:secret)'),
    nostrPrivateKey: secret('NOSTR_PRIVATE_KEY', 'nsec signing key'),
    // GBP (beta): Google OAuth client secret + the rotating tokens.
    gbpClientSecret: secret('GBP_CLIENT_SECRET'),
    gbpAccessToken: { ...secret('GBP_ACCESS_TOKEN', 'short-lived access token'), expiresAt: gbpExp ? new Date(gbpExp).toISOString() : null },
    gbpRefreshToken: secret('GBP_REFRESH_TOKEN', 'durable refresh token'),
  };
}

// The flat list of SECRET env keys config.mjs surfaces (display-only), enumerated once
// so the disconnect coverage guard can prove every one is inside a platform wipe set.
export const SECRET_ENV_KEYS = [
  'META_PAGE_TOKEN', 'META_APP_SECRET', 'META_SYSTEM_USER_TOKEN',
  'LINKEDIN_CLIENT_SECRET', 'LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_REFRESH_TOKEN', 'LINKEDIN_TOKEN_EXPIRES_AT',
  'YT_CLIENT_SECRET', 'YT_REFRESH_TOKEN',
  'X_CLIENT_SECRET', 'X_ACCESS_TOKEN', 'X_TOKEN_EXPIRES_AT', 'X_REFRESH_TOKEN',
  'X_API_SECRET', 'X_ACCESS_TOKEN_SECRET',
  'TELEGRAM_BOT_TOKEN', 'DISCORD_WEBHOOK_URL',
  'REDDIT_CLIENT_SECRET', 'REDDIT_PASSWORD',
  'PINTEREST_APP_SECRET', 'PINTEREST_ACCESS_TOKEN', 'PINTEREST_REFRESH_TOKEN',
  'TIKTOK_CLIENT_SECRET', 'TIKTOK_ACCESS_TOKEN', 'TIKTOK_REFRESH_TOKEN',
  'MASTODON_ACCESS_TOKEN', 'WORDPRESS_APP_PASSWORD', 'GHOST_ADMIN_API_KEY', 'NOSTR_PRIVATE_KEY',
  'GBP_CLIENT_SECRET', 'GBP_ACCESS_TOKEN', 'GBP_REFRESH_TOKEN', 'GBP_TOKEN_EXPIRES_AT',
];

// DISCONNECT (operator-only): every .env key a platform owns - secrets + identifiers +
// public handle + the OAuth client id - cleared as one "full clean slate" so a reconnect
// starts from zero (hand-off safe). NOT operational knobs (META_PUBLISHING_PAUSED,
// cadence, feature flags) - those are policy, not credentials. This map is the SINGLE
// source of truth; test/disconnect.test.mjs proves every IDENTIFIER_ENV_KEYS +
// SECRET_ENV_KEYS member lands here, so a newly added credential key cannot silently
// escape the wipe.
export const PLATFORM_ENV_KEYS = {
  meta: ['META_PAGE_TOKEN', 'META_PAGE_ID', 'META_IG_USER_ID', 'META_APP_ID', 'META_APP_SECRET', 'META_SYSTEM_USER_TOKEN', 'IG_HANDLE'],
  linkedin: ['LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_REFRESH_TOKEN', 'LINKEDIN_TOKEN_EXPIRES_AT', 'LINKEDIN_ORG_URN', 'LINKEDIN_PERSON_URN', 'LINKEDIN_API_VERSION', 'LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET'],
  x: ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET', 'X_CLIENT_ID', 'X_CLIENT_SECRET', 'X_REFRESH_TOKEN', 'X_TOKEN_EXPIRES_AT', 'X_HANDLE', 'X_REDIRECT_URI'],
  youtube: ['YT_REFRESH_TOKEN', 'YT_CLIENT_ID', 'YT_CLIENT_SECRET', 'YT_CHANNEL_ID', 'YT_HANDLE', 'YT_REDIRECT_URI'],
  telegram: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHANNEL_ID'],
  discord: ['DISCORD_WEBHOOK_URL'],
  reddit: ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET', 'REDDIT_USERNAME', 'REDDIT_PASSWORD', 'REDDIT_SUBREDDIT'],
  // PINTEREST_TOKEN_SCOPE (spec 17 review MINOR-3): the last-granted scope
  // string Setup reads to show/hide the video-scope reconnect note - a
  // disconnect that left it behind would inherit the OLD grant claim into a
  // fresh reconnect whose token response omits `scope`.
  pinterest: ['PINTEREST_APP_ID', 'PINTEREST_APP_SECRET', 'PINTEREST_ACCESS_TOKEN', 'PINTEREST_REFRESH_TOKEN', 'PINTEREST_TOKEN_EXPIRES_AT', 'PINTEREST_BOARD_ID', 'PINTEREST_TOKEN_SCOPE'],
  tiktok: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_ACCESS_TOKEN', 'TIKTOK_REFRESH_TOKEN', 'TIKTOK_TOKEN_EXPIRES_AT', 'TIKTOK_REDIRECT_URI'],
  mastodon: ['MASTODON_INSTANCE_URL', 'MASTODON_ACCESS_TOKEN', 'MASTODON_HANDLE'],
  wordpress: ['WORDPRESS_SITE_URL', 'WORDPRESS_USERNAME', 'WORDPRESS_APP_PASSWORD'],
  ghost: ['GHOST_SITE_URL', 'GHOST_ADMIN_API_KEY'],
  nostr: ['NOSTR_PRIVATE_KEY', 'NOSTR_PUBLIC_KEY', 'NOSTR_NPUB', 'NOSTR_RELAYS', 'NOSTR_MEDIA_SERVER'],
  gbp: ['GBP_CLIENT_ID', 'GBP_CLIENT_SECRET', 'GBP_ACCESS_TOKEN', 'GBP_REFRESH_TOKEN', 'GBP_TOKEN_EXPIRES_AT', 'GBP_ACCOUNT_ID', 'GBP_LOCATION_ID'],
};

// Clear every .env key the platform owns from the ACTIVE client's .env (removeEnvVars
// defaults to envPath()). Fail-closed: confirm:true is mandatory (mirrors
// publish_due_run / delete_asset). Never logs or echoes a value - the result carries a
// COUNT only. Operator-only: NO MCP twin (clearing a credential is never an agent
// action), parity-exempt like /api/connect.
export function disconnectPlatform({ platform, confirm, actor } = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.trim().toLowerCase() === 'unknown') {
    return errorBody('invalid_input', 'actor is required (who is doing this)');
  }
  const keys = PLATFORM_ENV_KEYS[platform];
  if (!keys) return errorBody('invalid_input', `unknown platform "${platform}" (expected meta | linkedin | x | youtube | telegram | discord | reddit | pinterest | tiktok | mastodon | wordpress | ghost | nostr | gbp)`);
  if (confirm !== true) {
    return errorBody('needs_confirm', `disconnect clears ALL stored credentials for ${platform} - pass confirm: true (you will need to re-authorize to post again).`);
  }
  try {
    removeEnvVars(keys);
  } catch (err) {
    return errorBody('engine_failure', `disconnect failed: ${err.message}`);
  }
  return { ok: true, platform, cleared: keys.length };
}

// rev = content hash of the EDITABLE state only (identifiers + posting), so a
// secret rotation never invalidates an in-flight config edit. Same idiom as postRev.
function configRev(ids, posting) {
  return crypto.createHash('sha1').update(JSON.stringify({ ids, posting })).digest('hex').slice(0, 12);
}

export function getConfig() {
  const ids = identifiers();
  const posting = readPosting();
  // The owner's private Telegram chat id is nobody's to read, agents included (lib/messages.mjs says
  // whether one is stored). setConfig keeps it when a caller sends the rest back.
  const { telegramChatId, ...notify } = posting.notify || {};
  return { ok: true, rev: configRev(ids, posting), identifiers: ids, posting: { ...posting, ...(posting.notify ? { notify } : {}) }, secrets: secrets() };
}

// The active client's posting config object (defaultLink/utm/.../locale/platforms),
// merged over defaults. Lightweight accessor for callers that only need posting
// (the platform policy + the digest locale) without resolving secrets/identifiers.
export function getPosting() {
  return readPosting();
}

// The language the brand's outbound COPY is written in. NOT posting.locale (the UI +
// digest language): a brand can run a de-CH dashboard yet post English content. Every
// humanizer seam that has locale-specific behaviour (the de-CH eszett auto-fix in
// lib/humanize.mjs, the /humanizer-{en|de} skill the drafting agent runs) routes off
// THIS, so the content language drives the copy and the UI language stays out of it.
// Optional with a fallback chain: contentLanguage -> locale -> 'en'.
export function getContentLocale() {
  const p = readPosting();
  return p.contentLanguage || p.locale || 'en';
}

function isHttpUrl(v) { return typeof v === 'string' && /^https?:\/\//.test(v); }
function isTimezone(v) {
  try { Intl.DateTimeFormat(undefined, { timeZone: v }); return true; } catch { return false; }
}

// Validate one editable field; returns an error string or null.
function validateIdentifier(key, v) {
  if (typeof v !== 'string') return `${key} must be a string`;
  if (key === 'metaPageId' || key === 'metaIgUserId' || key === 'metaAppId') {
    return /^\d+$/.test(v) ? null : `${key} must be numeric`;
  }
  if (key === 'linkedinOrgUrn') return /^urn:li:organization:\d+$/.test(v) ? null : 'linkedinOrgUrn must be urn:li:organization:<digits>';
  if (key === 'linkedinPersonUrn') return (v === '' || /^urn:li:person:[A-Za-z0-9_-]+$/.test(v)) ? null : 'linkedinPersonUrn must be urn:li:person:<id>';
  if (key === 'linkedinApiVersion') return /^\d{6}$/.test(v) ? null : 'linkedinApiVersion must be YYYYMM';
  if (key === 'ytRedirectUri') return isHttpUrl(v) ? null : 'ytRedirectUri must be an absolute http(s) URL';
  if (key === 'xRedirectUri') return isHttpUrl(v) ? null : 'xRedirectUri must be an absolute http(s) URL';
  if (key === 'xHandle') return /^@?\w{1,15}$/.test(v) ? null : 'xHandle must be an X @handle (1-15 letters, digits or underscores)';
  if (key === 'igHandle') return (v === '' || /^@?[A-Za-z0-9._]{1,30}$/.test(v)) ? null : 'igHandle must be an Instagram handle (1-30 letters, digits, dots or underscores)';
  if (key === 'ytChannelId') return (v === '' || /^UC[A-Za-z0-9_-]{22}$/.test(v)) ? null : 'ytChannelId must be a YouTube channel id (UC + 22 chars)';
  if (key === 'ytHandle') return (v === '' || /^@?[A-Za-z0-9._-]{3,30}$/.test(v)) ? null : 'ytHandle must be a YouTube @handle (3-30 chars)';
  if (key === 'gbpAccountId' || key === 'gbpLocationId') return (v === '' || /^\d+$/.test(v)) ? null : `${key} must be numeric`;
  // Reddit target subreddit: [A-Za-z0-9_], 3-21 chars, a leading r/ tolerated (stripped downstream).
  if (key === 'redditSubreddit') return (v === '' || /^(?:\/?r\/)?[A-Za-z0-9_]{3,21}$/.test(v)) ? null : 'redditSubreddit must be a subreddit name (3-21 letters, digits or underscores; a leading r/ is allowed)';
  // Pinterest target board id (alphanumeric id from pinterest_list_board_sections / the boards list).
  if (key === 'pinterestBoardId') return (v === '' || /^[A-Za-z0-9]+$/.test(v)) ? null : 'pinterestBoardId must be a board id (letters and digits)';
  return `unknown identifier ${key}`;
}

// BCP-47 shape the i18n runtime accepts: language, optionally region (de-CH).
function isLocaleTag(v) { return typeof v === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(v); }
// A platform policy map: { <platform>: boolean }. Keys are lowercase platform ids
// (validated leniently - platformEnabled only acts on known platforms); values
// must be booleans (true = opt-in, false = opt-out).
function isPlatformPolicy(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([k, val]) => /^[a-z][a-z0-9]*$/.test(k) && typeof val === 'boolean');
}
function isStringArray(v) { return Array.isArray(v) && v.every((x) => typeof x === 'string'); }
// The auto-approve policy: boolean flags + string-array scopes, no unknown keys.
function isAutoApprovePolicy(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['enabled', 'platforms', 'campaigns', 'types', 'requireLintClean', 'radarReplies'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('requireLintClean' in v && typeof v.requireLintClean !== 'boolean') return false;
  // radarReplies is the relocated radar auto-reply trust scope; same closed shape as the retired
  // posting.radar.autoReply (isRadarAutoReply), still clamped to RADAR_AUTO_REPLY_LANES so a
  // copy-only / non-reply lane can never be armed here.
  if ('radarReplies' in v && !isRadarAutoReply(v.radarReplies)) return false;
  return ['platforms', 'campaigns', 'types'].every((k) => !(k in v) || isStringArray(v[k]));
}

// The digest delivery preference (ux-audit 2026-08-04 R2). A single boolean today
// (notify); rejects any unknown key so a typo surfaces as invalid_input rather than a
// silently ignored field. Mirrors isAutoApprovePolicy's closed-key shape.
function isDigestConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['notify'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('notify' in v && typeof v.notify !== 'boolean') return false;
  return true;
}

// The posting.notify subtree (spec 50 S7): where a push is delivered. telegramChatId is the
// owner's chat id with the brand's own Telegram bot - a routing address, not a credential
// (the bot token lives in .env and is never reachable from here). A bounded string; '' is
// the "not set up" default the digest nags about.
function isNotifyConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['telegramChatId'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('telegramChatId' in v && !(typeof v.telegramChatId === 'string' && v.telegramChatId.length <= 64)) return false;
  return true;
}

// The review (client sign-off) subtree (spec 48 R10): required/hosted booleans plus
// an optional contact string (null = unset). Rejects any unknown key so a typo
// surfaces as invalid_input rather than a silently ignored field. Mirrors
// isDigestConfig's closed-key shape. Shape-validation only: the OWNER-gate on
// required/hosted and the hosted-not-available refusal are enforced in setConfig,
// not here (the same split as the radar autonomy gate).
function isReviewConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['required', 'hosted', 'contact'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('required' in v && typeof v.required !== 'boolean') return false;
  if ('hosted' in v && typeof v.hosted !== 'boolean') return false;
  // contact is an optional mailto/contact for V3's dead-link page: a string, or null
  // to clear it. Lenient on the string content (the operator owns the value); the UI
  // formats it as a mailto when present.
  if ('contact' in v && !(v.contact === null || typeof v.contact === 'string')) return false;
  return true;
}

// The relationshipMemory (engagers) subtree (spec 49 R12): one agentRead boolean.
// Rejects any unknown key so a typo surfaces as invalid_input. Shape-validation only:
// the OWNER-gate on agentRead is enforced in setConfig via POSTING_OWNER_ONLY_KEYS
// (the autoApprove split - shape here, authorization there).
function isRelationshipMemoryConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['agentRead'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('agentRead' in v && typeof v.agentRead !== 'boolean') return false;
  return true;
}

// One saved RadarQuery (spec 32 §4): an id + label plus the arrays that define what
// Radar looks for and where. Every field is optional-with-a-default EXCEPT the shape:
// the arrays must be string arrays, minScore a 0..100 number, cadence a known token.
// intentPatterns may be strings OR { phrase|pattern, weight?, tag? } objects (the
// scorer normalizes both). Lenient-but-typed: rejects a malformed shape (so a bad
// write is caught at config_set), never re-derives the scorer's semantics here.
function isRadarQuery(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['id', 'label', 'brief', 'enabled', 'sources', 'keywords', 'excludeKeywords', 'subreddits', 'instances', 'hashtags', 'competitors', 'intentPatterns', 'minScore', 'actionsWanted', 'replyVoice', 'cadence', 'warmup', 'mention', 'lang', 'feeds', 'githubRepos'];
  // Radar 2.0 step 3: the feed URLs (RSS/Atom/JSON Feed) and GitHub repos this query reads.
  if ('feeds' in v && !isRadarFeedList(v.feeds)) return false;
  if ('githubRepos' in v && !isGithubRepoList(v.githubRepos)) return false;
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('id' in v && typeof v.id !== 'string') return false;
  if ('label' in v && typeof v.label !== 'string') return false;
  // `warmup` marks a Reddit karma-building query (the account is cold; this query looks for
  // threads worth a GENUINE comment and a few non-promo post ideas, not buying intent). It is
  // display + brief steering only - a warmup query flows through the SAME scan/ingest/reply
  // rails; the flag lets the feed pin a karma pill on its signals and offer a karma-only filter.
  if ('warmup' in v && typeof v.warmup !== 'boolean') return false;
  // `mention` marks a brand-mention (reputation) watch: this query looks for people talking ABOUT
  // the brand (praise, complaints, misinformation, support questions), not buying intent. Like
  // `warmup` it is display + brief steering only - a mention query flows through the SAME
  // scan/ingest/reply rails; the flag lets the feed pin a mention pill on its signals and offer a
  // mentions-only filter, and lets the digest count reputation events separately.
  if ('mention' in v && typeof v.mention !== 'boolean') return false;
  // `brief` is the free-text intent the operator types in plain words ("people asking which
  // scheduler handles Mastodon"). It leads the agent's per-query block as prose; the keyword/
  // competitor arrays are the optional structured narrowing beneath it.
  if ('brief' in v && typeof v.brief !== 'string') return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('replyVoice' in v && typeof v.replyVoice !== 'string') return false;
  // `lang` is the query's search language (spec: DE/FR queries must SEARCH in their own language,
  // not return English). A BCP-47 tag validated exactly like posting.locale/contentLanguage. It is
  // an OPTIONAL explicit override: absent, the agent infers the language from the query's own
  // keywords (radar-prompt.mjs WHERE-TO-LOOK). Agent-writable - a per-query field, not a
  // radar-subtree key, so never gated by RADAR_OWNER_ONLY_KEYS.
  if ('lang' in v && !isLocaleTag(v.lang)) return false;
  for (const k of ['sources', 'keywords', 'excludeKeywords', 'subreddits', 'instances', 'hashtags', 'competitors', 'actionsWanted']) {
    if (k in v && !isStringArray(v[k])) return false;
  }
  // `sources` names ENGINES, so it is an enum exactly like `cadence` below - it was the only
  // enum field checked as a bare string array. posting.radar is agent-writable, and
  // sources:['hacker-news'] (a plausible typo for 'hackernews') was accepted, rendered raw on
  // the query row, dropped by the coverage strip and filtered out of the scan: a query that
  // scanned nothing and looked fine. Refuse the typo at the door instead.
  if ('sources' in v && !v.sources.every((x) => RADAR_SOURCES.includes(x))) return false;
  if ('minScore' in v && !(Number.isFinite(v.minScore) && v.minScore >= 0 && v.minScore <= 100)) return false;
  if ('cadence' in v && !(typeof v.cadence === 'string' && ['manual', 'daily'].includes(v.cadence))) return false;
  if ('intentPatterns' in v) {
    if (!Array.isArray(v.intentPatterns)) return false;
    const patOk = v.intentPatterns.every((p) => typeof p === 'string' || (p && typeof p === 'object' && !Array.isArray(p) && (typeof p.phrase === 'string' || typeof p.pattern === 'string')));
    if (!patOk) return false;
  }
  return true;
}
// The posting.radar subtree (spec 32): the beta gate + per-project query schema.
// enabled boolean, competitorsDefault/queries typed, replyVoiceDefault a string, no
// unknown keys. Accepts a PARTIAL subtree: setConfig SHALLOW-MERGES a radar write onto
// the current subtree (review #1), so writing just { enabled } or { queries } preserves
// the sibling fields rather than wiping them.
// The posting.radar.geo subtree (spec 35): the LLM-footprint buying questions + an
// optional provider label the connected agent runs its checks against. buyingQuestions a
// string array, provider a string, no unknown keys. (The footprint RESULTS are STATE, not
// config - logged via radar_footprint_log to state.radar.geo.footprint, never here.)
function isRadarGeoConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['buyingQuestions', 'provider'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('buyingQuestions' in v && !isStringArray(v.buyingQuestions)) return false;
  if ('provider' in v && typeof v.provider !== 'string') return false;
  return true;
}
// The posting.radar.autoReply subtree (spec 40 6.7): opt-in, owner-authorized auto-posting
// of drafted Radar replies. This is the highest-risk feature in the app - it posts into
// OTHER people's threads - so every default here is closed: off, no lanes, lint-clean
// required. The lanes list is an explicit allow-list rather than a boolean, because
// "reply automatically" means something very different on reddit (removal/shadowban
// territory) than on a mastodon thread. The fence in lib/auto-approve.mjs is untouched by
// all of this; see queueRadarReply for why the decision cannot live there.
// x is shape-valid as a lane but only ACTS under the owner-declared xEnterprise flag - the
// auto-approve decision in queueRadarReply fails it closed otherwise (owner round 3, point 6).
const RADAR_AUTO_REPLY_LANES = ['reddit', 'mastodon', 'bluesky', 'x'];
function isRadarAutoReply(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['enabled', 'lanes', 'requireLintClean', 'minScore'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('requireLintClean' in v && typeof v.requireLintClean !== 'boolean') return false;
  if ('lanes' in v && !(isStringArray(v.lanes) && v.lanes.every((l) => RADAR_AUTO_REPLY_LANES.includes(l)))) return false;
  // The auto-reply SCORE THRESHOLD (spec C): a signal must clear it, on the AGENT's own score, to
  // post without a human. 0-100 to match intentScore's range. Set = score-gated (agent-scored only);
  // absent = the pre-threshold behaviour (enabled + lane + fences).
  if ('minScore' in v && !(Number.isFinite(v.minScore) && v.minScore >= 0 && v.minScore <= 100)) return false;
  return true;
}
// The posting.radar.engage subtree (spec 50 §7.1, "Respond for me"): the widest autonomy
// policy in the app, so the validator is the strictest one here. Every key is a closed set
// and every number is range-checked, because these numbers ARE the safety story: caps, gaps,
// waking hours and the warm-up ramp are what keeps a platform from reading the brand as a
// bot. A partial subtree is accepted (setConfig merges it, one level deeper than its
// siblings), an unknown key is refused at the door, and lanes are restricted to the Radar
// capability table so a typo can never enable a platform that does not exist.
const ENGAGE_MODES = ['off', 'dry_run', 'live'];
const ENGAGE_LANE_KEYS = ['enabled', 'handle', 'warmupStartedAt'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
// A closed-key object whose every present key passes `check`.
function isClosedObject(v, allowed, check) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  return Object.entries(v).every(([k, val]) => check(k, val));
}
function isEngageLanes(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([lane, l]) => (
    Object.keys(RADAR_CAPABILITIES).includes(lane)
    && isClosedObject(l, ENGAGE_LANE_KEYS, (k, val) => (
      k === 'enabled' ? typeof val === 'boolean'
        : k === 'handle' ? typeof val === 'string' && val.length <= 100
          : val === null || (typeof val === 'string' && val.length <= 40)
    ))
  ));
}
function isRadarEngage(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['mode', 'paused', 'minScore', 'model', 'maxDecisionsPerRun', 'lanes', 'caps', 'gapMinutes', 'wakingHours', 'warmup', 'grace', 'ask', 'disclosure', 'originalPosts', 'chrome'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('mode' in v && !(typeof v.mode === 'string' && ENGAGE_MODES.includes(v.mode))) return false;
  if ('paused' in v && typeof v.paused !== 'boolean') return false;
  // The act threshold, 0-100 to match intentScore's range (the drafting threshold is separate).
  if ('minScore' in v && !(Number.isFinite(v.minScore) && v.minScore >= 0 && v.minScore <= 100)) return false;
  // A free string: the operator's own CLI validates model ids (the agent.draftModel precedent).
  if ('model' in v && !(typeof v.model === 'string' && v.model.length <= 100)) return false;
  // The per-run triage batch. Bounded by the signal cap - asking to decide more signals than a
  // scan can ever hold would be a knob that lies (the agent.maxPerRun precedent).
  if ('maxDecisionsPerRun' in v && !isInt(v.maxDecisionsPerRun, 1, 200)) return false;
  if ('lanes' in v && !isEngageLanes(v.lanes)) return false;
  // Per lane per day, per kind. 0 disables the kind (that is how "replies only" is expressed).
  if ('caps' in v && !isClosedObject(v.caps, ENGAGE_KINDS, (k, val) => isInt(val, 0, 200))) return false;
  // The random pause between two actions on one lane, in minutes. A zero gap would burst.
  if ('gapMinutes' in v) {
    if (!isClosedObject(v.gapMinutes, ['min', 'max'], (k, val) => isInt(val, 1, 120))) return false;
    if ('min' in v.gapMinutes && 'max' in v.gapMinutes && v.gapMinutes.min > v.gapMinutes.max) return false;
  }
  if ('wakingHours' in v && !isClosedObject(v.wakingHours, ['start', 'end'], (k, val) => typeof val === 'string' && HHMM.test(val))) return false;
  // The ramp: `days` at half (`factor`) of every cap. days 0 = no warm-up; factor is a share
  // of the cap, so above 1 it would RAISE the cap during warm-up, which the word cannot mean.
  if ('warmup' in v && !isClosedObject(v.warmup, ['days', 'factor'], (k, val) => (
    k === 'days' ? isInt(val, 0, 90) : Number.isFinite(val) && val >= 0 && val <= 1
  ))) return false;
  // The "posting soon" undo window on high-reach rows, and what counts as high reach.
  if ('grace' in v && !isClosedObject(v.grace, ['minutes', 'followerThreshold'], (k, val) => (
    k === 'minutes' ? isInt(val, 0, 120) : Number.isInteger(val) && val >= 0
  ))) return false;
  if ('ask' in v && !isClosedObject(v.ask, ['sensitiveConfirm'], (k, val) => typeof val === 'boolean')) return false;
  if ('disclosure' in v && !isClosedObject(v.disclosure, ['respectCommunityRules', 'line'], (k, val) => (
    k === 'respectCommunityRules' ? typeof val === 'boolean' : typeof val === 'string' && val.length <= 200
  ))) return false;
  if ('originalPosts' in v && !isClosedObject(v.originalPosts, ['enabled', 'minSignals', 'windowDays'], (k, val) => (
    k === 'enabled' ? typeof val === 'boolean' : k === 'minSignals' ? isInt(val, 1, 100) : isInt(val, 1, 90)
  ))) return false;
  if ('chrome' in v && !isClosedObject(v.chrome, ['probeTtlHours'], (k, val) => isInt(val, 1, 168))) return false;
  return true;
}

// The agent subtree (spec 41). `provider` is validated against the FROZEN registry the
// spawner maps ids through, exactly as `sources` is validated against RADAR_SOURCES: the
// registry IS the fence, and a config can only ever name a key of it. An UNVERIFIED provider
// (gemini-cli / codex ship as shape, with argv:null) is refused HERE, at the door - storing
// it would seed a provider that cannot be spawned and a Setup card that promises a scan it
// can never run. Guessing a CLI's flags is how a feature ships broken for everyone who is
// not the author.
function isRadarAgent(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  // `daily` is deliberately absent (owner round 3): daily arming is a connected provider + the
  // global posting.radar.dailyEnabled switch, so the validator refuses the retired key at the
  // door (readPosting strips it from configs persisted by older builds - the autoScan precedent).
  const allowed = ['provider', 'dailyBudget', 'maxPerRun', 'draftModel', 'extraTools', 'autoFix'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  // Studio fix flow (2026-11-01): let the agent fix CONTENT issues on its own (lib/agent-fix.mjs
  // autoFixSweep). Boolean, default false, and owner-only for free: `agent` is in
  // RADAR_OWNER_ONLY_KEYS, so a non-owner write of it is refused before this shape check runs.
  if ('autoFix' in v && typeof v.autoFix !== 'boolean') return false;
  // '' is the "none chosen" default and must stay settable (it is how you disconnect).
  if ('provider' in v && !(typeof v.provider === 'string' && (v.provider === '' || isSupportedProvider(v.provider)))) return false;
  if ('dailyBudget' in v && !(Number.isInteger(v.dailyBudget) && v.dailyBudget >= 1 && v.dailyBudget <= 10)) return false;
  // The model the DRAFT spawn runs on (spec C): drafting a reply is light, so it may run on a
  // cheaper tier while research keeps the operator's default. A free string (the operator's own
  // CLI validates model ids); '' means unset. Passed as --model only when non-empty.
  if ('draftModel' in v && typeof v.draftModel !== 'string') return false;
  // Capped at RADAR_INGEST_CAP (50, lib/writes.mjs): asking for more than the ingest will
  // ever accept would be a knob that lies.
  if ('maxPerRun' in v && !(Number.isInteger(v.maxPerRun) && v.maxPerRun >= 1 && v.maxPerRun <= 50)) return false;
  // Spec 55: extra READ-ONLY MCP tools for the scan child, exact names only (agent-runner fences).
  if ('extraTools' in v && !(Array.isArray(v.extraTools) && v.extraTools.length <= EXTRA_TOOLS_MAX && v.extraTools.every((t) => extraToolProblem(t) === null))) return false;
  return true;
}
// The per-source scan flags (WP6): posting.radar.sources = { [sourceId]: { scan: boolean } }.
// Keys are validated against the capability table (minus `web`, which is never a scan
// target), values carry exactly one boolean. Absence keeps the derived default in
// effectiveRadarSources (searchable lanes ON; agent-found reply lanes ON when connected).
function isRadarSourcesConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([id, s]) => (
    id !== 'web' && Object.keys(RADAR_CAPABILITIES).includes(id)
    && s && typeof s === 'object' && !Array.isArray(s)
    && Object.keys(s).every((k) => k === 'scan')
    && (!('scan' in s) || typeof s.scan === 'boolean')
  ));
}
// The posting.radar.brand subtree: the per-tenant product fact sheet. Agent-writable (like
// queries), so it is shape-checked. facts is the fact-sheet text with a length cap (a fact sheet,
// not a brochure); isSupplyOnly is the supply-vs-demand posture flag; audience/notForClaims are
// short free-text the prompts fold in. A partial subtree is accepted (setConfig recurses into it).
const BRAND_FACTS_MAX = 2000;
const BRAND_LINE_MAX = 400;
function isRadarBrand(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['facts', 'isSupplyOnly', 'audience', 'notForClaims'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('facts' in v && !(typeof v.facts === 'string' && v.facts.length <= BRAND_FACTS_MAX)) return false;
  if ('isSupplyOnly' in v && typeof v.isSupplyOnly !== 'boolean') return false;
  if ('audience' in v && !(typeof v.audience === 'string' && v.audience.length <= BRAND_LINE_MAX)) return false;
  if ('notForClaims' in v && !(typeof v.notForClaims === 'string' && v.notForClaims.length <= BRAND_LINE_MAX)) return false;
  return true;
}

// The posting.radar.drafting subtree (engagement engine, owner decision 2026-08-17): the
// DRAFT-volume policy, decoupled from autoReply (which is the auto-POST policy). enabled is the
// on/off switch for the automatic draft phase - off ⇒ a scan still researches, ingests and scores
// (the ranked feed), it just drafts nothing (issue #37: operators who hand-write every reply).
// Defaults true, so behaviour is unchanged. minScore is the draft threshold an agent-scored signal
// must clear to be handed to the draft child (engine-scored/unscored signals draft regardless - a
// pending draft is harmless); maxPerRun caps how many threads one job's phase 2 drafts for (the
// research ingest cap stays agent.maxPerRun). Integers, bounded like their siblings (maxPerRun <=
// the ingest cap 50). Owner-only via RADAR_OWNER_ONLY_KEYS - unattended volume policy, the
// dailyBudget precedent.
function isRadarDrafting(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['enabled', 'minScore', 'maxPerRun'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('minScore' in v && !(Number.isInteger(v.minScore) && v.minScore >= 0 && v.minScore <= 100)) return false;
  if ('maxPerRun' in v && !(Number.isInteger(v.maxPerRun) && v.maxPerRun >= 1 && v.maxPerRun <= 50)) return false;
  return true;
}

function isRadarConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['enabled', 'competitorsDefault', 'replyVoiceDefault', 'blockedDomains', 'ownHandles', 'ambiguousTerms', 'queries', 'sources', 'dailyEnabled', 'dailyAt', 'dailyTarget', 'lookbackDays', 'xEnterprise', 'geo', 'brand', 'agent', 'drafting', 'engage', 'x', 'watchlist', 'feedAllowPrivate'];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  // Radar 2.0 step 3 (lib/radar-sources-config.mjs): the X engine search, the watchlist, the feed SSRF opt-in.
  if ('x' in v && !isRadarXConfig(v.x)) return false;
  if ('watchlist' in v && !isRadarWatchlist(v.watchlist)) return false;
  if ('feedAllowPrivate' in v && !isFeedAllowPrivate(v.feedAllowPrivate)) return false;
  // The ONE global cadence switch (replaces per-query cadence): on ⇒ every enabled query is
  // swept once a day at dailyAt; off ⇒ Radar is on-demand only ("Scan now"). Agent-writable
  // like the per-query flag it replaces (the paid agent budget stays the owner-only spend fence).
  if ('dailyEnabled' in v && typeof v.dailyEnabled !== 'boolean') return false;
  // When the daily research fires, local to posting.defaultTimezone (owner round 3, point 1).
  if ('dailyAt' in v && !(typeof v.dailyAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.dailyAt))) return false;
  // How far back a scan considers posts (2026-08-26). A whole number of days 1-3650, or
  // null/0 = no limit. Bounded so a typo can never yield a zero-day (nothing) or absurd window.
  // Radar 2.0 step 2: how many sharp asks the inbox shows (the top N actionable signals).
  if ('dailyTarget' in v && !(Number.isInteger(v.dailyTarget) && v.dailyTarget >= 1 && v.dailyTarget <= RADAR_DAILY_TARGET_MAX)) return false;
  if ('lookbackDays' in v && !(v.lookbackDays === null || v.lookbackDays === 0 || (Number.isInteger(v.lookbackDays) && v.lookbackDays >= 1 && v.lookbackDays <= 3650))) return false;
  // Owner-declared X Enterprise tier (point 6) - boolean, owner-only via RADAR_OWNER_ONLY_KEYS.
  if ('xEnterprise' in v && typeof v.xEnterprise !== 'boolean') return false;
  if ('replyVoiceDefault' in v && typeof v.replyVoiceDefault !== 'string') return false;
  if ('competitorsDefault' in v && !isStringArray(v.competitorsDefault)) return false;
  // Extra relay/bridge/news domains whose accounts the engine lanes drop before scoring, on top
  // of the built-in list (lib/radar-prefilter.mjs RADAR_RELAY_DOMAINS). Bare hostnames, at most
  // 200. Agent-writable like competitorsDefault: it can only NARROW what reaches the feed.
  if ('blockedDomains' in v && !(isStringArray(v.blockedDomains) && v.blockedDomains.length <= 200 && v.blockedDomains.every((d) => /^[a-z0-9.-]{1,253}$/i.test(String(d).trim()) && String(d).includes('.')))) return false;
  // The brand's own accounts on lanes where pendpost holds no stored identity to compare against
  // (Hacker News, Reddit, a second Mastodon or Bluesky account): "pendpost", "pendpost.bsky.social",
  // "pendpost@mastodon.social". The engine lanes drop posts by these authors, so the brand's own
  // replies never come back as leads. Agent-writable: it only NARROWS the feed.
  if ('ownHandles' in v && !(isStringArray(v.ownHandles) && v.ownHandles.length <= 50 && v.ownHandles.every((h) => /^@?[^\s@]{1,100}(?:@[^\s@]{1,150})?$/.test(String(h).trim())))) return false;
  // Keywords that are also everyday words (Radar 2.0 step 1, lib/radar.mjs isAmbiguousKeyword):
  // a listed term anchors a post only on an exact case match or next to another anchor of the same
  // query. Single words, at most 50. Agent-writable: it can only NARROW what reaches the feed.
  if ('ambiguousTerms' in v && !(isStringArray(v.ambiguousTerms) && v.ambiguousTerms.length <= 50 && v.ambiguousTerms.every((t) => /^[^\s]{1,60}$/u.test(String(t).trim())))) return false;
  if ('queries' in v && !(Array.isArray(v.queries) && v.queries.every(isRadarQuery))) return false;
  if ('sources' in v && !isRadarSourcesConfig(v.sources)) return false;
  if ('geo' in v && !isRadarGeoConfig(v.geo)) return false;
  if ('brand' in v && !isRadarBrand(v.brand)) return false;
  if ('agent' in v && !isRadarAgent(v.agent)) return false;
  if ('drafting' in v && !isRadarDrafting(v.drafting)) return false;
  if ('engage' in v && !isRadarEngage(v.engage)) return false;
  return true;
}


// The posting.commentWatch subtree (own-post comment monitoring). Accepts a PARTIAL
// subtree (setConfig shallow-merges). enabled is the fail-closed sweep gate; intervalHours
// (1-168, i.e. hourly to weekly) is the cadence; windowDays (1-90) bounds the rolling set
// of recently-published posts watched; lanes is the per-lane opt-out { [lane]:{ watch } }
// keyed ONLY by comment-capable lanes (COMMENT_LANES), mirroring isRadarSourcesConfig.
function isCommentWatchLanes(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([lane, s]) => (
    COMMENT_LANES.includes(lane)
    && s && typeof s === 'object' && !Array.isArray(s)
    && Object.keys(s).every((k) => k === 'watch')
    && (!('watch' in s) || typeof s.watch === 'boolean')
  ));
}
function isCommentWatchConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const allowed = ['enabled', 'intervalHours', 'windowDays', 'lanes', 'likeAnswers', ...Object.keys(COMMENT_WATCH_CHOICES)];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('likeAnswers' in v && typeof v.likeAnswers !== 'boolean') return false;
  if ('intervalHours' in v && !(Number.isInteger(v.intervalHours) && v.intervalHours >= 1 && v.intervalHours <= 168)) return false;
  if ('windowDays' in v && !(Number.isInteger(v.windowDays) && v.windowDays >= 1 && v.windowDays <= 90)) return false;
  if (Object.entries(COMMENT_WATCH_CHOICES).some(([k, list]) => k in v && !list.includes(v[k]))) return false;
  if ('lanes' in v && !isCommentWatchLanes(v.lanes)) return false;
  return true;
}

// The posting.mediaCleanup subtree. Accepts a PARTIAL subtree (setConfig shallow-merges).
function isMediaCleanupConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => !['enabled', 'graceDays', 'graceMinutes', 'platforms', 'covers'].includes(k))) return false;
  if ('enabled' in v && typeof v.enabled !== 'boolean') return false;
  if ('graceDays' in v && !(Number.isInteger(v.graceDays) && v.graceDays >= 0 && v.graceDays <= 365)) return false;
  // graceMinutes (optional, null clears it): the same wait in minutes; when set it wins over graceDays.
  if ('graceMinutes' in v && v.graceMinutes !== null && !(Number.isInteger(v.graceMinutes) && v.graceMinutes >= 0 && v.graceMinutes <= 525600)) return false;
  if ('platforms' in v && !(Array.isArray(v.platforms) && v.platforms.length <= 40 && v.platforms.every((p) => typeof p === 'string' && /^[a-z0-9-]{1,32}$/.test(p)))) return false;
  if ('covers' in v && typeof v.covers !== 'boolean') return false;
  return true;
}

// One network's fixed posting times: { "HH:MM": ["mon", ...] }, no time without a day.
export const isNetworkTimes = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= POSTING_TIMES_MAX
  && Object.entries(v).every(([time, days]) => TIME_OF_DAY_RE.test(time) && Array.isArray(days) && days.length > 0 && new Set(days).size === days.length && days.every((d) => DAYS.includes(d)));

// The posting.planner subtree. Accepts a PARTIAL subtree (setConfig shallow-merges).
function isPlannerConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => !Object.hasOwn(PLANNER_DEFAULTS, k))) return false;
  if ('firstTime' in v && !(typeof v.firstTime === 'string' && TIME_OF_DAY_RE.test(v.firstTime))) return false;
  if ('postingTimes' in v && !POSTING_TIMES_VALUES.includes(v.postingTimes)) return false;
  if ('calendarEntry' in v && !CALENDAR_ENTRY_VALUES.includes(v.calendarEntry)) return false;
  if ('times' in v && !(v.times && typeof v.times === 'object' && !Array.isArray(v.times) && Object.entries(v.times).every(([n, t]) => /^[a-z][a-z0-9-]{0,31}$/.test(n) && isNetworkTimes(t)))) return false;
  if ('bestPosts' in v && !BEST_POSTS_VALUES.includes(v.bestPosts)) return false;
  return ['warnClash', 'calendarDrafts', 'campaignTimes', 'agentTimes'].every((k) => !(k in v) || typeof v[k] === 'boolean');
}

// The posting.beta subtree. Accepts a PARTIAL subtree (setConfig shallow-merges).
const isBetaConfig = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(v).every(([k, x]) => BETA_NAME_RE.test(k) && typeof x === 'boolean');

// Whether a feature that is still being tried out is on in the bound project.
export const betaOn = (feature) => getPosting().beta?.[feature] === true;

// The posting.savedTexts subtree. Accepts a PARTIAL subtree (setConfig shallow-merges).
const isSavedTextsConfig = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(v).every(([k, x]) => Object.hasOwn(SAVED_TEXTS_DEFAULTS, k) && typeof x === 'boolean');

// The posting.agent subtree. Accepts a PARTIAL subtree (setConfig shallow-merges).
function isAgentConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => k !== 'autoDiagnose' && k !== 'diagnosePerDay')) return false;
  if ('autoDiagnose' in v && typeof v.autoDiagnose !== 'boolean') return false;
  if ('diagnosePerDay' in v && !AGENT_DIAGNOSE_PER_DAY.includes(v.diagnosePerDay)) return false;
  return true;
}

// insights (cost-aware refresh): only meteredAuto, an array of platform ids opted into the
// automatic sweep. Each id is a lowercase platform token (the skippedPlatforms shape).
function isInsightsConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => k !== 'meteredAuto' && k !== 'countAfterDays')) return false;
  if ('countAfterDays' in v && v.countAfterDays !== 3 && v.countAfterDays !== 7) return false;
  if ('meteredAuto' in v && !(Array.isArray(v.meteredAuto) && v.meteredAuto.every((x) => typeof x === 'string' && /^[a-z][a-z0-9]*$/.test(x)))) return false;
  return true;
}

// youtube (issue #39): defaultCategoryId, one of YouTube's assignable category ids, and
// dailyUploadCap, a whole number of uploads per rolling 24h (1..YT_DAILY_UPLOAD_CAP_MAX).
function isYoutubeConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => k !== 'defaultCategoryId' && k !== 'dailyUploadCap')) return false;
  if ('defaultCategoryId' in v && !(typeof v.defaultCategoryId === 'string' && YT_CATEGORY_IDS.includes(v.defaultCategoryId))) return false;
  if ('dailyUploadCap' in v && !(Number.isInteger(v.dailyUploadCap) && v.dailyUploadCap >= 1 && v.dailyUploadCap <= YT_DAILY_UPLOAD_CAP_MAX)) return false;
  return true;
}

function validatePosting(key, v) {
  if (key === 'defaultLink') return (v === '' || isHttpUrl(v)) ? null : 'defaultLink must be an absolute http(s) URL or empty';
  // Spec 39 §4.0: the public media mirror base - the owner mirrors data/media on
  // any static host and the URL-only lanes (IG feed image, pinterest pins) derive
  // base + relative render path when no manual imageUrl is set (manual wins; see
  // lib/public-media.mjs). An identifier-class value, not a secret, not env -
  // settable via config_set or the Settings row. Empty = mirror off.
  if (key === 'publicMediaBaseUrl') return (v === '' || isHttpUrl(v)) ? null : 'publicMediaBaseUrl must be an absolute http(s) URL or empty (the public host that mirrors data/media)';
  if (key === 'utm') return typeof v === 'string' && (!v.trim() || utmQuery(v)) ? null : 'utm must be link parameters such as "utm_source=pendpost&utm_medium=social", or "" to turn link tracking off';
  if (key === 'defaultTimezone') return isTimezone(v) ? null : 'defaultTimezone must be a valid IANA timezone';
  if (key === 'hashtagPresets') return (Array.isArray(v) && v.every((x) => typeof x === 'string')) ? null : 'hashtagPresets must be an array of strings';
  if (key === 'locale') return isLocaleTag(v) ? null : 'locale must be a BCP-47 tag (e.g. en, de-CH)';
  if (key === 'contentLanguage') return (v === '' || isLocaleTag(v)) ? null : 'contentLanguage must be a BCP-47 tag (e.g. en, de-CH) or empty to follow locale';
  if (key === 'platforms') return isPlatformPolicy(v) ? null : 'platforms must be an object mapping a platform id to a boolean (e.g. { "facebook": true })';
  if (key === 'skippedPlatforms') return (Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[a-z][a-z0-9]*$/.test(x))) ? null : 'skippedPlatforms must be an array of platform ids (e.g. ["x","youtube"])';
  if (key === 'autoApprove') return isAutoApprovePolicy(v) ? null : 'autoApprove must be an object { enabled?, platforms?, campaigns?, types?, requireLintClean? } with boolean flags and string-array scopes (platforms: [] approves nothing - at least one platform must be trusted; campaigns/types: [] = no constraint on that axis)';
  // R6a: null = off (the default). Bounded whole numbers so a typo can never
  // yield a sub-hour approval window or a multi-year slip horizon.
  if (key === 'approvalExpiryHours') return (v === null || (Number.isInteger(v) && v >= 1 && v <= 8760)) ? null : 'approvalExpiryHours must be a whole number of hours between 1 and 8760, or null to turn approval expiry off';
  if (key === 'slotSlipMinutes') return (v === null || (Number.isInteger(v) && v >= 1 && v <= 10080)) ? null : 'slotSlipMinutes must be a whole number of minutes between 1 and 10080, or null to turn slot slip off';
  // The grace, in seconds, before a past-due-but-unpublished post reads the red
  // "overdue" alarm - so a post does NOT flash overdue during the normal
  // publish+confirm window (the scheduler ticks every 60s). Display-only; never
  // gates publishing (the scheduler fires on due<=now, not derivedState). 0 = off
  // (overdue the instant a slot passes, the pre-grace behavior).
  if (key === 'overdueGraceSeconds') return (Number.isInteger(v) && v >= 0 && v <= 3600) ? null : 'overdueGraceSeconds must be a whole number of seconds between 0 and 3600 (0 turns the overdue grace off)';
  // Demo guard (lib/demo.mjs): true (the default) keeps demo-marked posts from publishing
  // in live mode and parks the example teaser older releases shipped. Owner-only: false
  // lets demo content reach a real account.
  // Approve before connect (lib/scheduler.mjs laneWaitsForConnect): true (the default) holds
  // an approved post's lane while it has no stored credential, so it waits for the connection
  // instead of failing. false fires it anyway (it then fails and parks as needs-you).
  if (key === 'waitForConnect') return typeof v === 'boolean' ? null : 'waitForConnect must be a boolean (true lets an approved post wait for its platform to be connected instead of failing)';
  if (key === 'demoLiveGuard') return typeof v === 'boolean' ? null : 'demoLiveGuard must be a boolean (true keeps demo posts from publishing to a real account)';
  // Rollout gate for cloud-served IG carousels / feed images (spec 39 companion). OFF by
  // default so a carousel/IG-image still fires LOCALLY until the owner has DEPLOYED the
  // pendpost-cloud presigned-media companion (presignGet + N-slide staging), then flips this
  // to route those posts through the cloud. Owner-only: it changes where a post publishes from.
  if (key === 'carouselViaCloud') return typeof v === 'boolean' ? null : 'carouselViaCloud must be a boolean (route cloud-served IG carousels/images through pendpost-cloud once its companion is deployed)';
  // "Also as story" brand default: true makes every NEW reel on Instagram or Facebook
  // that does not say otherwise also publish as a story (createPost sets alsoStory:true).
  // Creation only, never retroactive. NOT owner-only: it is a content default the owner
  // still reviews on every post, not autonomy or cost policy.
  // Approving a late post (P1, owner decision 19.11.2026): 'ask' (default) refuses a late
  // approve with late_choice until the caller picks; 'now' sends it at once; 'next-slot'
  // moves it to the campaign's next free slot (lib/late-approval.mjs). Owner-only: it decides
  // whether a post can go out late, which is publish policy, never an agent's to grant.
  if (key === 'lateApproval') return ['ask', 'now', 'next-slot'].includes(v) ? null : 'lateApproval must be one of ask, now, next-slot (what happens to a post whose slot has passed: when it is approved late, or approved in time but not sent)';
  // Pre-flight before each slot (P10, owner decision 19.11.2026): how many minutes before a
  // post is due pendpost checks its token, media and platform rules (lib/preflight.mjs).
  // 0 turns it off. A check, never autonomy: NOT owner-only.
  if (key === 'preflightLeadMinutes') return (Number.isInteger(v) && v >= 0 && v <= 1440) ? null : 'preflightLeadMinutes must be a whole number of minutes between 0 and 1440 (0 turns the pre-flight check off)';
  if (key === 'igNameRefused') return ['hold', 'drop'].includes(v) ? null : 'igNameRefused must be hold or drop (what happens when Instagram refuses a person on a post: it waits for you, or it goes out without that name)';
  if (key === 'reelsAlsoStory') return typeof v === 'boolean' ? null : 'reelsAlsoStory must be a boolean (true makes new reels on Instagram or Facebook also publish as a story)';
  if (key === 'radar') return isRadarConfig(v) ? null : 'radar must be an object { enabled?, competitorsDefault?[], replyVoiceDefault?, blockedDomains?[] (extra relay/bridge domains to drop, e.g. "news.example"), ownHandles?[] (the brand own accounts to drop from the feed, e.g. "pendpost.bsky.social"), ambiguousTerms?[] (single keywords that are also everyday words, e.g. "bLink"; they anchor only on an exact case match or beside another keyword of the query), queries?[], sources?{ [source]:{ scan? } }, dailyEnabled?boolean (global: sweep every enabled query daily at dailyAt; off = on-demand only), dailyAt?"HH:MM", dailyTarget?1-50 (how many sharp asks the Radar inbox shows, the top N actionable signals; default 5; never padded), lookbackDays?1-3650|null (how far back a scan considers posts; null/0 = no limit; default 7), xEnterprise?, x?{ search?boolean (owner-only: the X API recent search, billed per post read), monthlyReadCap?0-1000000 (default 3000 posts a month), lists?[listId] }, watchlist?{ x?[], bluesky?[], mastodon?[], github?[] } (owner-only handles), feedAllowPrivate?[host[:port]] (owner-only: private hosts a feed may reach), geo?{ buyingQuestions?[], provider? }, brand?{ facts?, isSupplyOnly?, audience?, notForClaims? }, agent?{ provider?, dailyBudget?, maxPerRun?, draftModel?, extraTools?[] (exact read-only MCP tool names mcp__<server>__<tool>; owner-only, Studio or config.json) }, drafting?{ enabled?boolean (default true; off = research/score but draft nothing), minScore?0-100, maxPerRun?1-50 }, engage?{ mode?off|dry_run|live, paused?, minScore?0-100, model?, maxDecisionsPerRun?1-200, lanes?{ [lane]:{ enabled?, handle?, warmupStartedAt? } }, caps?{ [kind]:0-200 }, gapMinutes?{ min?1-120, max?1-120 }, wakingHours?{ start?"HH:MM", end?"HH:MM" }, warmup?{ days?0-90, factor?0-1 }, grace?{ minutes?0-120, followerThreshold?>=0 }, ask?{ sensitiveConfirm? }, disclosure?{ respectCommunityRules?, line? }, originalPosts?{ enabled?, minSignals?1-100, windowDays?1-90 }, chrome?{ probeTtlHours?1-168 } } } where each query is { id?, label?, sources?[], feeds?[http(s) url] (RSS/Atom/JSON Feed), githubRepos?["owner/repo"], keywords?[], competitors?[], minScore?0-100, cadence?manual|daily, ... }';
  if (key === 'notify') return isNotifyConfig(v) ? null : 'notify must be an object { telegramChatId?: string } - the owner chat the Telegram push goes to (stored when Telegram is connected under the bell in the Studio); empty means no Telegram push';
  if (key === 'digest') return isDigestConfig(v) ? null : 'digest must be an object { notify?: boolean } (notify defaults ON - set false to silence the daily digest notification)';
  if (key === 'review') return isReviewConfig(v) ? null : 'review must be an object { required?: boolean, hosted?: boolean, contact?: string|null } (required = client sign-off gate, owner-only; hosted = the always-on cloud link, owner-only; contact = an optional mailto for the dead-link page)';
  if (key === 'relationshipMemory') return isRelationshipMemoryConfig(v) ? null : 'relationshipMemory must be an object { agentRead?: boolean } (agentRead defaults OFF, owner-only - it shares the relationship graph with the drafting agent over list_engagers)';
  if (key === 'commentWatch') return isCommentWatchConfig(v) ? null : 'commentWatch must be an object { enabled?: boolean, intervalHours?: 1-168, windowDays?: 1-90, likeAnswers?: boolean, spam?: fold|hide|mark, ignoreHides?: once|two|all, lanes?: { [lane]: { watch?: boolean } } } (own-post comment monitoring; enabled defaults OFF; lanes opt a comment-capable lane out of the sweep)';
  if (key === 'insights') return isInsightsConfig(v) ? null : 'insights must be an object { meteredAuto?: string[], countAfterDays?: 3|7 } - the metered-read lanes (e.g. ["x"]) included in the daily background sweep; default [] (X reads cost credits, so they are off until you opt in) - and the age in days at which a post counts in the comparison; default 7';
  if (key === 'youtube') return isYoutubeConfig(v) ? null : `youtube must be an object { defaultCategoryId?: string, dailyUploadCap?: number } where defaultCategoryId is one of YouTube's assignable category ids: ${YT_CATEGORY_IDS.map(ytCategoryLabel).join(', ')} (the category a video gets when the post sets no youtubeCategoryId; default 27) and dailyUploadCap is a whole number from 1 to ${YT_DAILY_UPLOAD_CAP_MAX} (uploads per channel per rolling 24h; default ${YT_DAILY_UPLOAD_CAP_DEFAULT})`;
  if (key === 'beta') return isBetaConfig(v) ? null : 'beta must be an object { <feature>: boolean } (features that are still being tried out, off by default, owner-only)';
  if (key === 'report') return isReportConfig(v) ? null : REPORT_CONFIG_ERROR;
  if (key === 'bulk') return isBulkConfig(v) ? null : BULK_CONFIG_ERROR;
  if (key === 'savedTexts') return isSavedTextsConfig(v) ? null : 'savedTexts must be an object { share?: boolean, agentSave?: boolean }';
  if (key === 'planner') return isPlannerConfig(v) ? null : "planner must be an object { firstTime?: 'HH:MM', postingTimes?: 'repeated'|'all', warnClash?: boolean, calendarDrafts?: boolean, calendarEntry?: 'short'|'full', times?: { <network>: { 'HH:MM': ['mon', ...] } }, campaignTimes?: boolean, agentTimes?: boolean, bestPosts?: 10|20|30 }";
  if (key === 'mediaCleanup') return isMediaCleanupConfig(v) ? null : 'mediaCleanup must be an object { enabled?: boolean, graceDays?: 0-365, graceMinutes?: 0-525600|null, platforms?: string[], covers?: boolean } (the project rule: delete local videos once every post using them is done and the grace has passed; graceMinutes, when set, wins over graceDays; enabled defaults OFF, graceDays 7, platforms [] = every channel, covers false)';
  if (key === 'agent') return isAgentConfig(v) ? null : `agent must be an object { autoDiagnose?: boolean, diagnosePerDay?: ${AGENT_DIAGNOSE_PER_DAY.join(' | ')} } (autoDiagnose: the agent takes the first look at every new publish failure on its own, default ON; diagnosePerDay: at most that many first looks a day per project, default 20; both owner-only)`;
  return `unknown posting field ${key}`;
}

// The process-private OWNER marker for config writes (spec 55, the RADAR_OWNER_ACTION pattern of
// lib/radar-tuner.mjs, kept separate because radar-tuner imports this module). Only the Studio
// REST route (POST /api/config in lib/api.mjs) adds this Symbol key to its call; a JSON body or an
// MCP tool call cannot carry one. It guards exactly one value today: posting.radar.agent.extraTools,
// the tool list of an unattended child that reads untrusted threads. The actor:"owner" string is
// enough for every other owner-only key, but any MCP caller can type that string.
export const CONFIG_OWNER_ACTION = Symbol('pendpost.configOwnerAction');
const sameToolList = (a, b) => JSON.stringify((Array.isArray(a) ? a : []).map((x) => String(x).trim()))
  === JSON.stringify((Array.isArray(b) ? b : []).map((x) => String(x).trim()));

export function setConfig({ ifRev, actor, set, [CONFIG_OWNER_ACTION]: ownerAction } = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.trim().toLowerCase() === 'unknown') {
    return errorBody('invalid_input', 'actor is required (who is doing this)');
  }
  if (!set || typeof set !== 'object' || Array.isArray(set)) {
    return errorBody('invalid_input', 'set must be an object { identifiers?, posting? }');
  }
  const ids = identifiers();
  const tracked = readPostingTracked();
  // A config.json that exists but will not read is the owner's file mid-edit (or broken): a
  // save now would overwrite it with the last good copy, autonomy forced off (critic round 5,
  // LOW-3). Refuse until it reads again; an absent file is not refused (writing it IS recovery).
  if (tracked.code === 'config_unreadable') {
    return errorBody('config_unreadable', `${tracked.error} - fix or remove the file, then save again`);
  }
  const posting = tracked.value;
  if (typeof ifRev !== 'string' || !ifRev) {
    return errorBody('invalid_input', 'ifRev is required - read GET /api/config and echo its rev');
  }
  if (ifRev !== configRev(ids, posting)) {
    return errorBody('stale_write', 'config changed since you read it - re-read and retry');
  }

  // Reject unknown top-level keys (e.g. an attempt to set "secrets").
  const unknownTop = Object.keys(set).filter((k) => k !== 'identifiers' && k !== 'posting');
  if (unknownTop.length) {
    // A DOTTED key whose prefix is a real container ("posting.radar") is not an
    // attempt to write a secret, it is the nested shape flattened by mistake.
    // Saying "secrets are display-only" here is actively misleading: it reads as
    // "this field is classed with secrets", which is how a 2026-07-15 session
    // concluded posting.radar was unwritable and abandoned a Radar UX walk that
    // { posting: { radar } } would have completed. Name the real mistake instead.
    const dotted = unknownTop.filter((k) => k.startsWith('posting.') || k.startsWith('identifiers.'));
    if (dotted.length) {
      const shown = dotted.map((k) => {
        const [top, ...rest] = k.split('.');
        return `{ ${top}: { ${rest.join('.')}: ... } }`;
      });
      return errorBody('invalid_input', `${dotted.join(', ')}: set is NESTED, not dotted - send ${shown.join(' / ')}`);
    }
    return errorBody('invalid_input', `not settable: ${unknownTop.join(', ')} (secrets are display-only; replace them on the Setup page of the Studio)`);
  }

  const envUpdates = {};
  if (set.identifiers) {
    if (typeof set.identifiers !== 'object' || Array.isArray(set.identifiers)) return errorBody('invalid_input', 'identifiers must be an object');
    for (const [k, v] of Object.entries(set.identifiers)) {
      if (!(k in IDENTIFIER_ENV_KEYS)) return errorBody('invalid_input', `not an editable identifier: ${k}`);
      const err = validateIdentifier(k, v);
      if (err) return errorBody('invalid_input', err);
      envUpdates[IDENTIFIER_ENV_KEYS[k]] = v;
    }
  }
  let nextPosting = posting;
  if (set.posting) {
    if (typeof set.posting !== 'object' || Array.isArray(set.posting)) return errorBody('invalid_input', 'posting must be an object');
    // Autonomy is owner-authorized. Only the owner may change the auto-approve
    // policy: this stops an agent from enabling auto-approve via config_set and
    // thereby self-publishing, which would defeat the no-self-approval guarantee.
    // The R6a gate refinements (approvalExpiryHours, slotSlipMinutes) ride the
    // SAME gate: they decide when an approval ages out and when a slot moves,
    // which is publish policy the owner sets, never an agent.
    // An agent may what the owner's switches allow (lib/agent-permission.mjs), each key by its kind.
    const ownerOnly = ownerAction === true ? [] : POSTING_OWNER_ONLY_KEYS.filter((k) => k in set.posting && !mayTop(k, actor));
    if (ownerOnly.length) {
      return errorBody('invalid_input', `only the owner can change ${ownerOnly.join(', ')} (autonomy and publish policy are owner-authorized)`);
    }
    // Where messages to the owner go, and whether the daily one is sent: any MCP caller can type
    // actor "owner", so a CHANGE needs the server-verified owner path, like radar.agent.extraTools.
    if (ownerAction !== true) {
      const moved = [['notify', 'telegramChatId'], ['digest', 'notify']].find(([k, f]) => {
        const v = set.posting[k];
        return v && typeof v === 'object' && !Array.isArray(v) && f in v && v[f] !== posting[k]?.[f];
      });
      if (moved && !agentMay('p', { about: moved.join('.') })) return errorBody('invalid_input', `posting.${moved.join('.')} can only be changed by the owner in the Studio: it decides whether messages reach them`);
      const beta = set.posting.beta;
      const switched = beta && typeof beta === 'object' && !Array.isArray(beta) ? Object.keys(beta).find((k) => beta[k] !== (posting.beta?.[k] ?? false)) : null;
      const plan = set.posting.planner;
      const own = plan && typeof plan === 'object' ? PLANNER_OWNER_KEYS.find((k) => k in plan && JSON.stringify(plan[k]) !== JSON.stringify(posting.planner?.[k])) : null;
      if (own && !agentMay('p', { fullOnly: own === 'agentTimes', about: `planner.${own}` })) return errorBody('owner_token_required', `posting.planner.${own} can only be changed by the owner in the Studio${own === 'times' ? '; an agent changes posting times with posting_times_set, where the owner allows it' : ''}`);
      if ('igNameRefused' in set.posting && set.posting.igNameRefused !== (posting.igNameRefused || 'hold') && !agentMay('a', { about: 'igNameRefused' })) return errorBody('owner_token_required', 'posting.igNameRefused can only be changed by the owner in the Studio: it decides whether a post goes out without a person the owner approved');
      if (switched && !agentMay('p', { about: `beta.${switched}` })) return errorBody('owner_token_required', `posting.beta.${switched} can only be switched by the owner in the Studio`);
    }
    // A caller from outside (MCP, or HTTP without the Studio token: the marker is false, not missing)
    // may type "owner" too. What answers in the owner's name, and whom Radar follows, needs the Studio.
    if (ownerAction === false) {
      const has = (o, k) => o && typeof o === 'object' && !Array.isArray(o) && k in o;
      const differs = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
      const r = set.posting.radar; const cur = posting.radar || {};
      const touched = has(r, 'watchlist') && differs({ ...cur.watchlist, ...r.watchlist }, cur.watchlist) ? 'radar.watchlist'
        : has(r, 'engage') && r.engage && typeof r.engage === 'object' && Object.keys(r.engage).some((k) => !(k === 'paused' && r.engage.paused === true) && differs(r.engage[k], cur.engage?.[k])) ? 'radar.engage'
          : has(set.posting.autoApprove, 'radarReplies') && differs(set.posting.autoApprove.radarReplies, posting.autoApprove?.radarReplies) ? 'autoApprove.radarReplies' : null;
      if (touched && !(touched.startsWith('auto') ? mayTop('autoApprove', '') : agentMay('t', { about: touched }))) return errorBody('invalid_input', `posting.${touched} can only be changed by the owner in the Studio: it decides what goes out in their name`);
    }
    // The SAME rule, one level down (spec 40 6.4/6.7). posting.radar is deliberately
    // agent-writable so agents can tune queries, but its autonomy keys are not: without
    // this, an agent could grant itself a scan/reply schedule through a subtree it is
    // otherwise trusted to edit, walking around the autoApprove gate above. Surgical on
    // purpose - every other radar key stays agent-writable.
    const radarSet = set.posting.radar;
    if (radarSet && typeof radarSet === 'object' && !Array.isArray(radarSet) && ownerAction !== true) {
      const owned = RADAR_OWNER_ONLY_KEYS.filter((k) => k in radarSet && !mayRadar(k, actor));
      if (owned.length) {
        return errorBody('invalid_input', `only the owner can change Radar autonomy (${owned.join(', ')}) - autonomy is owner-authorized`);
      }
    }
    // Spec 55: the scan child's extra tools. A named, specific refusal before the generic radar
    // shape check, and a CHANGE needs the server-verified owner path (CONFIG_OWNER_ACTION), not
    // the actor string. Echoing the current list unchanged (a caller re-sending the whole agent
    // subtree) is not a change and passes.
    const agentSet = radarSet && typeof radarSet === 'object' && !Array.isArray(radarSet) ? radarSet.agent : null;
    if (agentSet && typeof agentSet === 'object' && !Array.isArray(agentSet) && 'extraTools' in agentSet) {
      const xt = agentSet.extraTools;
      if (!Array.isArray(xt)) return errorBody('invalid_input', 'radar.agent.extraTools must be an array of exact MCP tool names (mcp__<server>__<tool>)');
      if (xt.length > EXTRA_TOOLS_MAX) return errorBody('invalid_input', `radar.agent.extraTools holds at most ${EXTRA_TOOLS_MAX} tools`);
      for (const t of xt) {
        const why = extraToolProblem(t);
        if (why) return errorBody('invalid_input', `radar.agent.extraTools: ${String(t).slice(0, 128)} ${why}`);
      }
      const current = posting.radar && posting.radar.agent ? posting.radar.agent.extraTools : [];
      if (!sameToolList(xt, current) && ownerAction !== true) {
        return errorBody('invalid_input', 'radar.agent.extraTools can only be changed by the owner in the Studio or by editing config.json: the scan child reads untrusted threads, so no agent may widen its tools');
      }
    }
    // The SAME nested owner-gate for review sign-off policy (spec 48 R10). review.required
    // and review.hosted are publish/autonomy policy - only the owner may flip them, exactly
    // like autoApprove - while review.contact (the dead-link mailto) stays operator-settable.
    const reviewSet = set.posting.review;
    if (reviewSet && typeof reviewSet === 'object' && !Array.isArray(reviewSet) && ownerAction !== true) {
      const owned = REVIEW_OWNER_ONLY_KEYS.filter((k) => k in reviewSet && !ownerMay('p', actor, { about: `review.${k}` }));
      if (owned.length) {
        return errorBody('invalid_input', `only the owner can change client review policy (${owned.join(', ')}) - sign-off policy is owner-authorized`);
      }
    }
    // Hosted review REFUSES to enable (spec 48 §9.4): the pendpost-cloud receiver that
    // serves the always-on link is flagged not built. Fail-closed with an honest reason
    // for ANY actor (even the owner) so no config ever persists hosted:true against a
    // receiver that cannot answer. The LOCAL review link carries the full capability.
    if (reviewSet && typeof reviewSet === 'object' && !Array.isArray(reviewSet) && reviewSet.hosted === true) {
      return errorBody('review_hosted_unavailable', 'hosted review requires the cloud receiver, not yet available - use the local review link instead');
    }
    nextPosting = { ...posting };
    for (const [k, v] of Object.entries(set.posting)) {
      // Settings sends the whole posting object back: a utm value from before this check is no
      // reason to refuse the other changes.
      const err = k === 'utm' && v === getPosting().utm ? null : validatePosting(k, v);
      if (err) return errorBody('invalid_input', err);
      // radar (spec 32) SHALLOW-MERGES onto the current subtree (review #1): a partial
      // write - e.g. { enabled:false } to pause Radar, exactly what an agent would send
      // from the radar_scan tool prose - would otherwise REPLACE the whole subtree and
      // (via readPosting's RADAR_DEFAULTS re-merge) silently WIPE queries/competitorsDefault.
      // A { queries:[...] } still replaces the array wholesale, since the new value wins the spread.
      if (k === 'radar') {
        nextPosting.radar = { ...(posting.radar || {}), ...v };
        // RECURSE one level for the nested geo subtree (spec 35 review #1): a partial geo
        // write - e.g. { geo:{ provider:'openai' } } - must NOT wipe buyingQuestions (or
        // vice-versa). Merge geo onto the CURRENT geo, mirroring the radar-level merge above.
        if (v && typeof v.geo === 'object' && !Array.isArray(v.geo)) {
          nextPosting.radar.geo = { ...((posting.radar && posting.radar.geo) || {}), ...v.geo };
        }
        // RECURSE one level for the brand fact sheet too (same reasoning as geo): a partial
        // { brand:{ facts } } write from the Setup card must NOT wipe isSupplyOnly/audience, and
        // an agent's partial { brand:{ isSupplyOnly } } must not drop the owner's facts.
        if (v && typeof v.brand === 'object' && !Array.isArray(v.brand)) {
          nextPosting.radar.brand = { ...((posting.radar && posting.radar.brand) || {}), ...v.brand };
        }
        // Same one-level recursion for the autonomy subtree (spec 40): a partial
        // { autoReply:{ lanes } } must not wipe the owner's `enabled`, and - the sharper
        // case - an AGENT's partial { queries } write must never silently drop autonomy
        // the owner set. The shallow spread above already preserves an absent key; this
        // keeps a PRESENT-but-partial one from replacing its siblings.
        for (const k2 of RADAR_OWNER_ONLY_KEYS) {
          if (v && typeof v[k2] === 'object' && !Array.isArray(v[k2])) {
            nextPosting.radar[k2] = { ...((posting.radar && posting.radar[k2]) || {}), ...v[k2] };
          }
        }
        // engage (spec 50) recurses ONE LEVEL FURTHER than its owner-only siblings, because its
        // value keys are themselves objects. Without this, turning one kind off
        // ({ engage:{ caps:{ dm:0 } } }) would replace the whole caps object and, via the
        // read-side re-merge, silently reset every other kind to its default - a partial write
        // RAISING a cap the owner had lowered. The pattern is the geo/brand recursion, one
        // level down, over the engage keys whose default is an object.
        if (v && typeof v.engage === 'object' && !Array.isArray(v.engage)) {
          const curEngage = (posting.radar && posting.radar.engage) || {};
          for (const k3 of ENGAGE_OBJECT_KEYS) {
            if (typeof v.engage[k3] === 'object' && v.engage[k3] !== null && !Array.isArray(v.engage[k3])) {
              nextPosting.radar.engage[k3] = { ...(curEngage[k3] || {}), ...v.engage[k3] };
            }
          }
        }
      } else if (k === 'notify') {
        // notify SHALLOW-MERGES onto the current subtree, mirroring digest/review: a partial
        // write must not wipe a sibling delivery address.
        nextPosting.notify = { ...(posting.notify || {}), ...v };
      } else if (k === 'review') {
        // review (spec 48) SHALLOW-MERGES onto the current subtree, mirroring radar: a
        // partial write - e.g. { required:true } to turn on sign-off, or { contact:'...' }
        // to set the dead-link mailto - must not wipe its sibling keys.
        nextPosting.review = { ...(posting.review || {}), ...v };
      } else if (k === 'relationshipMemory') {
        // relationshipMemory (spec 49 R12) SHALLOW-MERGES onto the current subtree, mirroring
        // review: a partial write preserves any sibling key. The whole object is owner-only
        // (POSTING_OWNER_ONLY_KEYS), so a non-owner attempt was already refused above.
        nextPosting.relationshipMemory = { ...(posting.relationshipMemory || {}), ...v };
      } else if (k === 'autoApprove') {
        // autoApprove SHALLOW-MERGES onto the current subtree so a partial write - e.g. the Radar
        // automation control sending only { radarReplies:{ enabled, lanes } } - never wipes the
        // normal-post axes (platforms/campaigns/types), and vice-versa. radarReplies then recurses
        // ONE LEVEL: a partial { radarReplies:{ lanes } } must not drop its sibling enabled/minScore.
        // The whole subtree is owner-only (POSTING_OWNER_ONLY_KEYS), so a non-owner write was already
        // refused above - arming radar auto-reply stays owner-authorized, exactly like the retired
        // posting.radar.autoReply door it replaces.
        nextPosting.autoApprove = { ...(posting.autoApprove || {}), ...v };
        if (v && typeof v.radarReplies === 'object' && !Array.isArray(v.radarReplies)) {
          nextPosting.autoApprove.radarReplies = { ...((posting.autoApprove && posting.autoApprove.radarReplies) || {}), ...v.radarReplies };
        }
      } else if (k === 'commentWatch') {
        // commentWatch SHALLOW-MERGES onto the current subtree, mirroring review: a partial
        // write - e.g. { intervalHours } from the Settings input, or { enabled:true } from the
        // enable button - must not wipe its stored siblings (a plain replace would, via
        // readPosting's COMMENT_WATCH_DEFAULTS re-merge, silently reset enabled back to false).
        nextPosting.commentWatch = { ...(posting.commentWatch || {}), ...v };
      } else if (k === 'insights') {
        // insights SHALLOW-MERGES onto the current subtree, mirroring commentWatch: a partial
        // write - e.g. { meteredAuto:['x'] } from the Auswertung X opt-in toggle - must not wipe
        // a future sibling key (and a plain replace would, via readPosting's INSIGHTS_DEFAULTS
        // re-merge, reset it). The whole subtree is owner-only (POSTING_OWNER_ONLY_KEYS): enabling
        // a recurring paid read is cost policy, so a non-owner attempt was already refused above.
        nextPosting.insights = { ...(posting.insights || {}), ...v };
      } else if (k === 'youtube') {
        // youtube (issue #39) SHALLOW-MERGES onto the current subtree, mirroring commentWatch:
        // a partial write must not wipe a stored sibling (a plain replace would, via
        // readPosting's YOUTUBE_DEFAULTS re-merge, quietly reset defaultCategoryId to 27).
        nextPosting.youtube = { ...(posting.youtube || {}), ...v };
      } else if (k === 'mediaCleanup') {
        // mediaCleanup SHALLOW-MERGES like youtube: the Studio switch writes { enabled } and must
        // not reset an agent-set graceDays (and vice-versa).
        nextPosting.mediaCleanup = { ...(posting.mediaCleanup || {}), ...v };
      } else if (k === 'planner') {
        // planner SHALLOW-MERGES like mediaCleanup: each control in Settings writes its own key.
        nextPosting.planner = { ...(posting.planner || {}), ...v };
      } else if (k === 'beta') {
        nextPosting.beta = { ...(posting.beta || {}), ...v };
      } else if (k === 'report') {
        nextPosting.report = mergeReport(posting.report, v);
      } else if (k === 'bulk') {
        nextPosting.bulk = { ...(posting.bulk || {}), ...v };
      } else if (k === 'savedTexts') {
        nextPosting.savedTexts = { ...(posting.savedTexts || {}), ...v };
      } else if (k === 'agent') {
        // agent SHALLOW-MERGES like mediaCleanup: a partial write keeps a future sibling key.
        // Owner-only (POSTING_OWNER_ONLY_KEYS), so a non-owner write was already refused above.
        nextPosting.agent = { ...(posting.agent || {}), ...v };
      } else if (k === 'digest') {
        // A part that is not sent stays: an empty object must not switch the daily summary on again.
        nextPosting[k] = { ...(posting[k] || {}), ...v };
      } else nextPosting[k] = v;
    }
  }

  try {
    if (Object.keys(envUpdates).length) writeEnvVars(envUpdates); // whitelist-bounded; never a secret
    if (set.posting) {
      const cp = configPath();
      fs.mkdirSync(path.dirname(cp), { recursive: true });
      // Before the write: what an agent widens has to be known when its permission ends.
      noteSettings(posting, nextPosting);
      atomicWriteJson(cp, nextPosting);
    }
  } catch (err) {
    return errorBody('engine_failure', `config write failed: ${err.message}`);
  }
  return getConfig();
}

// Put whole parts of the settings back exactly as they were (lib/agent-permission-api.mjs, when the
// owner takes a permission back). setConfig merges, so what an agent added would stay in there.
export function putBackPosting(parts) {
  const tracked = readPostingTracked();
  if (tracked.code === 'config_unreadable') return errorBody('config_unreadable', `${tracked.error} - fix or remove the file`);
  const posting = tracked.value;
  const next = { ...posting, radar: { ...posting.radar }, planner: { ...posting.planner } };
  for (const [k, v] of Object.entries(parts)) {
    const into = k === 'engage' || k === 'watchlist' ? next.radar : k === 'agentTimes' ? next.planner : next;
    if (v === null) delete into[k]; else into[k] = v;
  }
  noteSettings(posting, next);
  atomicWriteJson(configPath(), next);
  return { ok: true };
}

// Back-compat aliases. Both are now FUNCTIONS resolving against activeRoot() at
// call time (configPath()/ENV_PATH()); a frozen value would point at the wrong
// client root. No current importer reads either, but keep the names exported.
export { configPath as CONFIG_PATH, ENV_PATH };
