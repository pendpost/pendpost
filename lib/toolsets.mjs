// toolsets.mjs - PENDPOST_TOOLSET: which tools `tools/list` advertises.
//
// The full surface is well over a hundred tools, and every MCP client loads every listed
// description and schema into its agent's context. A toolset trims that listing to what the
// agent at hand needs. It is a CONTEXT-COST knob, never a permission boundary: tools/call
// still accepts every tool (lib/mcp.mjs), the approval gate, the no-self-approval rule and
// the agent-job fences are untouched, and PENDPOST_DISABLED_PLATFORMS (the ops publish
// hard-lock in lib/mode.mjs) keeps working exactly as before because it never filtered the
// listing in the first place. The two compose independently: a lane locked off still has
// its tools listed by whichever toolset is active, and still refuses to publish.
//
// Spec grammar (PENDPOST_TOOLSET, or `?toolset=` on POST /mcp):
//   unset | "" | "full"  -> every tool (the unchanged default)
//   "core"               -> the posting loop (CORE_TOOLS below)
//   "a,b,c"              -> the UNION of group names (TOOLSET_GROUPS keys) and/or exact tool
//                           names, e.g. "core,comments,radar" or "core,approve_post".
//                           "full" anywhere in the list means every tool.
// Unknown tokens are ignored with ONE stderr warning per distinct spec. A spec that resolves
// to no tool at all falls back to the full list (with a warning): an agent is never handed
// zero tools. The result keeps the order of the input array (TOOLS order).
//
// This module holds static NAME lists only (no import of lib/mcp.mjs, which imports this).
// test/toolsets.test.mjs asserts every tool in lib/mcp.mjs TOOLS sits in at least one group
// and every name here is a real tool, so a new tool can never be silently orphaned.

// The posting loop an agent needs, and nothing more: readiness + lane validation, the
// non-secret config it is allowed to write, campaigns and posts (create / edit / delete),
// the pre-flight checks the approval gate runs (platform_validate, publish_preview), moving
// a post in time, media in and out, and the audit feed. account_status is left out because
// pendpost_health already rolls up every lane's readiness, credential and Meta-block state
// (and health_recheck re-probes one); "core,account_status" or "core,admin" adds it back.
//
// approve_post is deliberately NOT here. Its own description says agents call it "only on
// the owner's explicit instruction - approval always comes from the owner", and the creating
// actor can never approve its own post. The design wants an agent to draft, validate and
// hand over; the owner approves in the dashboard or on the client review link. Leaving the
// approval tools out of the default listing keeps an agent from being steered toward
// self-approval. reject_post is a reviewer verb with the same actor rules, so it stays out
// too. Both remain callable, and "core,publishing" (or "core,approve_post") lists them for an
// operator who wants an agent to approve on their word.
export const CORE_TOOLS = Object.freeze([
  'pendpost_health', // first call: readiness roll-up + the per-platform setup playbooks
  'health_recheck', // validate a lane after the owner connects it
  'config_get', // read the non-secret config
  'config_set', // write identifiers, locale, skipped platforms (never a secret)
  'plan_list', // campaigns + per-state counts + next due post
  'plan_get', // one campaign's posts
  'campaign_create', // a home for new posts
  'plan_create_post', // draft a post (always a draft)
  'plan_update_post', // edit a draft or fix a validation problem
  'plan_delete_post', // remove a post (restorable from trash)
  'platform_validate', // per-platform readiness of one post (media, caps, auth)
  'publish_preview', // read-only dry run of what would fire
  'reschedule', // move a post to a new time
  'unschedule', // park a post off the schedule
  'assets_list', // the media library
  'asset_upload', // ingest a new media file
  'activity_log', // what happened (publish attempts, scheduler events)
]);

export const TOOLSET_GROUPS = Object.freeze({
  core: CORE_TOOLS,
  posts: Object.freeze([
    'plan_list', 'plan_get', 'plan_next_slot', 'posting_times', 'posting_times_set', 'plan_keep_both', 'plan_calendar', 'plan_create_post', 'plan_bulk_write', 'plan_import', 'plan_update_post', 'plan_delete_post', 'restore_post',
    'mark_posted', 'verify_post', 'edit_published', 'brand_lint', 'platform_validate', 'presubmit_check',
    'saved_texts_list', 'saved_text_save', 'saved_text_delete',
    'agent_fix_post', 'agent_diagnose_post', 'agent_diagnose_report',
  ]),
  publishing: Object.freeze([
    'agent_permission', 'approve_post', 'reject_post', 'autonomy_revoke', 'unschedule', 'reschedule', 'publish_preview',
    'publish_due_run', 'scheduler_set', 'mark_posted', 'verify_post', 'meta_lane_set', 'resume_lane',
    'pendpost_record_block',
  ]),
  media: Object.freeze([
    'assets_list', 'asset_upload', 'delete_asset', 'rename_asset', 'media_cleanup', 'media_after_post', 'validate_media',
    'set_cover', 'clear_cover',
  ]),
  campaigns: Object.freeze(['plan_list', 'campaign_create', 'campaign_set_active', 'campaign_set_internal']),
  clients: Object.freeze([
    'client_list', 'clients_overview', 'client_create', 'client_update', 'client_archive', 'client_set_active',
    'reviewer_list', 'reviewer_create', 'reviewer_revoke',
  ]),
  cloud: Object.freeze(['cloud_status', 'cloud_recheck', 'cloud_capabilities', 'cloud_clients', 'cloud_subscription']),
  comments: Object.freeze([
    'list_inbound_events', 'reply_to_inbound_event', 'list_comments', 'reply_to_comment', 'moderate_comment',
    'react_to_post', 'comment_inbox', 'comment_inbox_refresh', 'comment_resolve', 'comment_reopen', 'list_reviews', 'reply_to_review',
  ]),
  engagers: Object.freeze(['list_engagers', 'forget_engager', 'unforget_engager', 'link_engagers', 'unlink_engagers']),
  radar: Object.freeze([
    'radar_scan', 'radar_list', 'radar_ingest', 'radar_triage', 'radar_triage_bulk', 'radar_mark_copy_posted',
    'radar_queue_reply', 'radar_engage_report', 'radar_footprint_log', 'radar_followup_check',
    'radar_followup_report', 'radar_agent_scan', 'radar_agent_stop', 'radar_agent_comparison',
    'radar_draft_comparison', 'radar_geo_reset', 'radar_tune', 'agent_recheck',
  ]),
  engage: Object.freeze([
    'engage_queue_list', 'engage_cancel', 'engage_undo', 'engage_pause', 'engage_probe', 'engage_confirm_handle',
    'engage_community_recheck', 'engage_asks_list', 'engage_answer', 'engage_confirm', 'engage_dismiss',
  ]),
  insights: Object.freeze(['read_insights', 'read_followers', 'read_report', 'make_report', 'fetch_insights', 'generate_digest']),
  profiles: Object.freeze([
    'x_update_profile', 'mastodon_update_profile', 'nostr_update_profile', 'telegram_update_profile',
    'youtube_update_profile', 'connect_discover',
  ]),
  'platform-extras': Object.freeze([
    'youtube_playlists_list', 'youtube_playlist_create', 'youtube_playlist_add', 'reddit_list_flairs',
    'pinterest_boards_list', 'pinterest_board_create', 'pinterest_board_update', 'pinterest_list_board_sections',
    'pinterest_board_section_create', 'pinterest_board_section_update', 'ghost_members', 'ghost_newsletters',
    'ghost_member_create', 'ghost_members_import', 'ghost_newsletter_create', 'ghost_newsletter_update',
    'gbp_media_list', 'gbp_media_add', 'gbp_attributes_get', 'gbp_attributes_set', 'send_zap',
    'discord_schedule_event', 'mastodon_pin', 'mastodon_follow', 'nostr_relay_list_get', 'nostr_relay_list_set',
    'nostr_list_get', 'nostr_list_set',
  ]),
  admin: Object.freeze([
    'pendpost_health', 'health_recheck', 'agent_recheck', 'account_status', 'config_get', 'config_set',
    'activity_log', 'token_refresh', 'connect_discover', 'scheduler_set', 'meta_lane_set', 'resume_lane',
    'pendpost_record_block',
  ]),
});

const tokensOf = (spec) =>
  String(spec ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

// The canonical profile label for a spec: "full", or the normalized, de-duplicated token list.
export function toolsetProfile(spec) {
  const toks = [...new Set(tokensOf(spec))];
  if (!toks.length || toks.includes('full')) return 'full';
  return toks.join(',');
}

// Resolve a spec against a tool list: { names: Set | null (null = every tool), unknown, fallback }.
// Pure: no warnings, no caching (applyToolset adds both).
export function resolveToolset(tools, spec) {
  const toks = [...new Set(tokensOf(spec))];
  if (!toks.length || toks.includes('full')) return { names: null, unknown: [], fallback: false };
  const known = new Set(tools.map((t) => t.name));
  const names = new Set();
  const unknown = [];
  for (const tok of toks) {
    const group = Object.hasOwn(TOOLSET_GROUPS, tok) ? TOOLSET_GROUPS[tok] : null;
    if (group) for (const n of group) names.add(n);
    else if (known.has(tok)) names.add(tok);
    else unknown.push(tok);
  }
  const listed = tools.filter((t) => names.has(t.name)).length;
  if (!listed) return { names: null, unknown, fallback: true };
  return { names, unknown, fallback: false };
}

// One result (and at most one warning) per distinct (tool array, spec): tools/list is called on
// every connect, so the warning must not repeat and the filter need not be recomputed.
const cache = new WeakMap();

export function applyToolset(tools, spec = process.env.PENDPOST_TOOLSET) {
  const key = toolsetProfile(spec);
  if (key === 'full') return tools;
  let perTools = cache.get(tools);
  if (!perTools) cache.set(tools, (perTools = new Map()));
  if (perTools.has(key)) return perTools.get(key);
  const { names, unknown, fallback } = resolveToolset(tools, spec);
  const groups = Object.keys(TOOLSET_GROUPS).join(', ');
  if (fallback) {
    console.error(`[pendpost] PENDPOST_TOOLSET="${key}" matches no tool; listing the full toolset. Use full, a group (${groups}) or exact tool names.`);
  } else if (unknown.length) {
    console.error(`[pendpost] PENDPOST_TOOLSET: ignoring unknown token(s) ${unknown.join(', ')}. Valid: full, a group (${groups}) or exact tool names.`);
  }
  const out = names ? tools.filter((t) => names.has(t.name)) : tools;
  perTools.set(key, out);
  return out;
}

// What the active toolset lists, for the pendpost_health result: { profile, listed, total }.
export function describeToolset(tools, spec = process.env.PENDPOST_TOOLSET) {
  const listed = applyToolset(tools, spec);
  return { profile: listed === tools ? 'full' : toolsetProfile(spec), listed: listed.length, total: tools.length };
}
