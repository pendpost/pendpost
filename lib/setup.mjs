// setup.mjs - the single machine-readable SETUP-COMPLETENESS signal, read by BOTH
// the agent (folded into pendpost_health) and the dashboard Setup page, so the agent
// knows exactly what to gather/ask and the UI reflects every gap or skip.
//
// Per platform it derives a status - connected | skipped | incomplete - plus the
// MISSING inputs and the next action, on top of accountStatus + the per-client
// config (no duplicate credential logic). SECRETS stay the CLI ceremony: we never
// expose or write a token here; a missing secret's action is the exact command to
// run (the user does the OAuth/portal step; the agent never handles the raw token).
import { accountStatus, replyLaneAccounts } from './accounts.mjs';
import { getPosting } from './config.mjs';
import { isMetaBlocked, loadState } from './state.mjs';
import { PLAYBOOKS, AGENT_PLAYBOOK } from './playbooks.mjs';
import { agentLoginAvailable } from './agent-login.mjs';
import { AGENT_PROVIDERS, availableProviders, resolveAgentBin, agentCredentialPresent, isSupportedProvider } from './agent-runner.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { connectFor, boundClientId } from './context.mjs';
import { cliCommand, playbookForDisplay } from './cli-command.mjs';
import { readEnv } from './util.mjs';
import path from 'node:path';

const PLATFORMS = ['meta', 'linkedin', 'x', 'youtube', 'telegram', 'discord', 'reddit', 'pinterest', 'tiktok', 'mastodon', 'wordpress', 'ghost', 'nostr', 'gbp'];

// Per-platform: label, the non-secret IDENTIFIERS an operator sets (config_set,
// agent-fillable - keyed by the config_set key + the accountStatus field that
// reflects presence), the secret summary, and the CLI ceremony that mints it.
const PLATFORM_SETUP = {
  meta: {
    label: 'Meta (Instagram)',
    identifiers: [
      { key: 'metaPageId', acctField: 'pageId', label: 'Meta Page ID', required: true },
      { key: 'metaIgUserId', acctField: 'igUserId', label: 'Instagram User ID', required: false },
    ],
    secret: 'a Page token or System User token',
    connect: 'node scripts/meta-social.mjs setup-system-user --system-user-token <SYSTEM_USER_TOKEN>',
  },
  linkedin: {
    label: 'LinkedIn',
    identifiers: [{ key: 'linkedinOrgUrn', acctField: 'orgUrn', label: 'LinkedIn Org URN', required: true }],
    secret: 'an OAuth access + refresh token',
    connect: 'node scripts/linkedin-social.mjs auth',
  },
  x: {
    label: 'X',
    identifiers: [{ key: 'xHandle', acctField: 'handle', label: 'X handle', required: false }],
    secret: 'OAuth 1.0a or OAuth 2.0 tokens',
    connect: 'node scripts/x-social.mjs auth',
  },
  youtube: {
    label: 'YouTube',
    identifiers: [],
    secret: 'a Google refresh token',
    connect: 'node scripts/yt-social.mjs auth',
  },
  telegram: {
    label: 'Telegram',
    identifiers: [],
    secret: 'a Bot token + channel id',
    connect: 'node scripts/telegram-social.mjs auth',
  },
  discord: {
    label: 'Discord',
    identifiers: [],
    secret: 'a channel webhook URL',
    connect: 'node scripts/discord-social.mjs auth',
  },
  reddit: {
    label: 'Reddit',
    beta: true,
    identifiers: [{ key: 'redditSubreddit', acctField: 'subreddit', label: 'Subreddit', required: true }],
    secret: 'Reddit app + account credentials',
    connect: 'node scripts/reddit-social.mjs auth',
  },
  pinterest: {
    label: 'Pinterest',
    beta: true,
    identifiers: [{ key: 'pinterestBoardId', acctField: 'boardId', label: 'Pinterest Board ID', required: true }],
    secret: 'a Pinterest OAuth token',
    connect: 'node scripts/pinterest-social.mjs auth',
  },
  tiktok: {
    label: 'TikTok',
    beta: true,
    identifiers: [],
    secret: 'a TikTok OAuth token',
    connect: 'node scripts/tiktok-social.mjs auth',
  },
  // The wave-2 static lanes are LIVE-VERIFIED against real local platform
  // instances (test/integration/ sandboxes: a real publish + a real read-back,
  // media included where supported), so they ship beta:false - the same
  // honesty bar the telegram/discord wave met with real test accounts.
  mastodon: {
    label: 'Mastodon',
    identifiers: [],
    secret: 'an instance URL + app access token',
    connect: 'node scripts/mastodon-social.mjs auth',
  },
  wordpress: {
    label: 'WordPress',
    identifiers: [],
    secret: 'a site URL + username + application password',
    connect: 'node scripts/wordpress-social.mjs auth',
  },
  ghost: {
    label: 'Ghost',
    identifiers: [],
    secret: 'a site URL + Admin API key',
    connect: 'node scripts/ghost-social.mjs auth',
  },
  nostr: {
    label: 'Nostr',
    identifiers: [],
    secret: 'an nsec signing key + relay list',
    connect: 'node scripts/nostr-social.mjs auth',
  },
  gbp: {
    label: 'Google Business Profile',
    beta: true,
    identifiers: [
      { key: 'gbpAccountId', acctField: 'accountId', label: 'GBP Account ID', required: true },
      { key: 'gbpLocationId', acctField: 'locationId', label: 'GBP Location ID', required: true },
    ],
    secret: 'a Google OAuth token (business.manage)',
    connect: 'node scripts/gbp-social.mjs auth',
  },
};

// Does this platform have a usable PUBLISHING credential? Mirrors accountStatus'
// own derivation: meta needs a page token + page id (configured); the others need
// an auth token (authenticated).
function hasCredential(p, acct) {
  return p === 'meta' ? Boolean(acct.configured) : Boolean(acct.authenticated);
}

// THE AGENT ENTRY (spec 41 §6). Deliberately a SIBLING of platforms[], never a 15th
// PLATFORMS member, for three reasons that are each fatal on their own:
//   - `ready` below is every(platform => live || skipped), and pendpostHealth turns every
//     non-live platform into a global BLOCKER. Radar agent scanning is a default-off beta
//     feature; a 15th entry would paint the whole instance not-ready for a lane nobody
//     asked for.
//   - it has no accountStatus row, no acctField, no PLAYBOOKS key and no mode - every
//     derivation in the loop below would need an `agent` special-case.
//   - test/playbooks.test.mjs pins PLAYBOOKS <-> PLATFORMS key parity.
// It still mirrors the platform entry FIELD-FOR-FIELD, so the Setup card renders it with
// the same component shape and an agent reads it over MCP with no new vocabulary.
function agentSetup(state) {
  const agentCfg = (getPosting().radar || {}).agent || {};
  const providerId = String(agentCfg.provider || '');
  const def = AGENT_PROVIDERS[providerId] || null;
  const providers = availableProviders();

  // The connect ceremony is two steps and pendpost owns neither: the OWNER runs the mint
  // command in their own terminal and pastes the result. We can only observe the outcome.
  const connectAction = def ? def.authCmd : AGENT_PROVIDERS['claude-code'].authCmd;
  const credential = Boolean(def && agentCredentialPresent(providerId));
  const installed = Boolean(def && resolveAgentBin(providerId));
  // "connected" = we hold a credential for a provider we can actually run. Presence only -
  // the token is write-only, so nothing here reads its value or even its tail.
  const connected = credential && installed && isSupportedProvider(providerId);

  const missing = [];
  if (!connected) {
    if (!providerId) missing.push({ key: 'posting.radar.agent.provider', kind: 'identifier', label: 'Agent provider', how: 'config_set' });
    if (def && !installed) missing.push({ kind: 'identifier', label: `${def.label} installed on this machine`, how: 'cli', action: `command -v ${def.bin}` });
    missing.push({ kind: 'secret', label: 'Agent CLI token (subscription token or API key)', how: 'cli', action: connectAction });
  }

  // The SAME first-match-wins order the lanes use (see below), minus the Meta branches.
  // Branch 3 is the one that matters: no credential => `unproven`, NEVER `failed`. The
  // operator has not failed at anything by not having connected it yet, and a red card for
  // an untouched feature is how a Setup page teaches people to ignore it.
  const live = (state.health && state.health.agent) || null;
  let vstate;
  if (!providerId) vstate = 'unproven';                     // 1 nothing chosen yet
  else if (!connected) vstate = 'unproven';                 // 2 chosen, not yet usable
  else if (live && live.ok === true) vstate = 'live';       // 3 a probe actually passed
  else if (live && live.ok === false) vstate = 'failed';    // 4 only reachable WITH creds
  else vstate = 'unproven';                                 // 5 creds present, no probe yet

  let fix;
  // `fix` is for a person and names the place in the Studio; `command` is the same step for an
  // agent that may run it (owner's rule, 29.12.2026: no terminal command in a sentence).
  if (vstate === 'unproven' && !connected) fix = 'Open Setup in the pendpost Studio, choose "Your agent" and press "Connect Claude Code".';
  else if (vstate === 'failed') fix = live?.detail ? `${live.detail} - then check again` : 'The token is invalid or expired. Open Setup in the pendpost Studio, choose "Your agent" and connect it again.';
  else fix = null;

  // WP9: which OTHER clients already hold an agent credential this one could adopt
  // (POST /api/agent/adopt copies it server-side; the value never travels). PRESENCE
  // only, computed only while no credential is stored here - a connected card offers
  // nothing to adopt. Registry read directly (no health rollup) so a health poll
  // stays cheap.
  const adoptFrom = [];
  if (!credential) {
    try {
      const registry = readRegistry();
      const activeId = registry && typeof registry.activeClientId === 'string' && registry.activeClientId ? registry.activeClientId : 'default';
      for (const c of (registry && Array.isArray(registry.clients) ? registry.clients : [])) {
        if (!c || c.id === activeId || (c.status || 'active') !== 'active') continue;
        const envFile = path.join(clientRoot(c.id), '.env');
        for (const [pid, pdef] of Object.entries(AGENT_PROVIDERS)) {
          if (!isSupportedProvider(pid)) continue;
          if ((pdef.credentialVars || []).some((k) => Boolean(readEnv(k, envFile)))) {
            adoptFrom.push({ id: c.id, displayName: c.displayName || c.id, provider: pid });
            break;
          }
        }
      }
    } catch { /* candidates are a convenience - never fail the setup signal over them */ }
  }

  return {
    label: def ? def.label : 'Your agent',
    // Local-only by construction (spec 41 §3): the cloud runtime has no operator CLI and no
    // subscription to spend, so this is never "incomplete" there - it is unavailable.
    status: connected ? 'connected' : 'incomplete',
    connected,
    provider: providerId || null,
    providers,
    missing,
    connectAction,
    validation: {
      state: vstate,
      ok: live ? live.ok : null,
      detail: live ? live.detail : null,
      checkedAt: live ? live.checkedAt : null,
      fix,
      ...(fix && (vstate === 'failed' || !connected) ? { command: connectAction } : {}),
    },
    // Can the Studio's button run the sign-in on this computer, and if not, why.
    login: agentLoginAvailable(),
    playbook: playbookForDisplay(AGENT_PLAYBOOK),
    adoptFrom,
  };
}

// THE OWNER PUSH ENTRY (spec 50 S7, row 9e). A SIBLING of platforms[] for the same reason
// `agent` is one: `ready` below is every(platform => live || skipped) and pendpostHealth turns
// every non-live platform into a global BLOCKER. A phone push is a courtesy on top of the
// Studio strip and the daily digest, so an instance with every lane live is READY whether or
// not the owner ever wants their phone buzzed. Folding it into `ready` would paint a working
// instance red over an opt-in convenience, which is how a Setup page teaches people to ignore
// it. It is a HINT, and it is honest about which of the two halves is missing:
//   - the Telegram LANE carries the bot token, so without it there is nothing to push through;
//   - the owner CHAT id is what the `owner-chat` ceremony stores, and it is a preference, not
//     a credential, which is why it lives in config.json.
// Naming the nearer of the two in `fix` is the difference between an owner who runs one
// command and an owner who reads "Telegram is not working" and opens a portal.
function notifySetup(accounts) {
  const chatId = String(((getPosting() || {}).notify || {}).telegramChatId || '').trim();
  const laneConnected = Boolean(accounts && accounts.telegram && accounts.telegram.authenticated);
  const connected = laneConnected && Boolean(chatId);
  let fix = null;
  let command = null;
  // `auth` follows the platform cards (connectFor scopes it only where there is more than one
  // client). `owner-chat` always names the client, because the command itself refuses to guess
  // which brand's asks should reach this phone - and the digest's row 9e line says it the same
  // way, so the owner never sees two different spellings of one command.
  const ownerChatCmd = cliCommand(`node scripts/telegram-social.mjs owner-chat --client ${boundClientId() || '<id>'}`);
  if (!laneConnected) {
    fix = 'Open Setup in the pendpost Studio, choose Telegram and press Connect. Then open the bell and connect Telegram there.';
    command = connectFor('node scripts/telegram-social.mjs auth');
  } else if (!chatId) {
    fix = 'Open the bell in the pendpost Studio and press Connect beside Telegram.';
    command = ownerChatCmd;
  }
  return {
    telegram: {
      label: 'Urgent push to your phone',
      // connected | incomplete only: there is no "skipped" here, because not wanting a push
      // is the DEFAULT, and an owner who never runs the ceremony has not left anything undone.
      status: connected ? 'connected' : 'incomplete',
      connected,
      // Presence only. The chat id is not a secret, but there is no reason for a health
      // payload to carry a number that identifies the owner's own Telegram account.
      chatConfigured: Boolean(chatId),
      laneConnected,
      fix,
      ...(command ? { command } : {}),
    },
  };
}

export function setupStatus() {
  const accounts = accountStatus();
  const posting = getPosting();
  const skipped = Array.isArray(posting.skippedPlatforms) ? posting.skippedPlatforms : [];
  const state = loadState();
  const metaBlocked = isMetaBlocked(state);
  // Spec 37: the reddit account warmth (age + karma) cached on connect (state.reddit.warmth),
  // so the Setup card + the app tier twin have inputs without a live /api/v1/me call.
  const redditWarmth = (state.reddit && typeof state.reddit.warmth === 'object') ? state.reddit.warmth : null;

  const platforms = PLATFORMS.map((p) => {
    const acct = accounts[p] || {};
    const def = PLATFORM_SETUP[p];
    // The ceremony command, scoped to this client on a multi-client workspace (bare
    // otherwise). One resolution per lane, reused by every surface below.
    const connect = connectFor(def.connect);
    const connected = hasCredential(p, acct);
    // An explicit skip only "counts" while the platform is not connected - once
    // connected it is simply connected (a stale skip flag never hides a live lane).
    const isSkipped = !connected && skipped.includes(p);
    const status = connected ? 'connected' : (isSkipped ? 'skipped' : 'incomplete');

    const missing = [];
    if (!connected) {
      for (const id of def.identifiers) {
        if (id.required && !acct[id.acctField]) {
          missing.push({ key: id.key, kind: 'identifier', label: id.label, how: 'config_set' });
        }
      }
      missing.push({ kind: 'secret', label: def.secret, how: 'cli', action: connect });
    }

    // --- VALIDATION (C1): does this lane ACTUALLY authenticate? ----------------
    // Derived from accountStatus().<p>.live (the last liveness probe, lib/health.mjs)
    // + hasCredential + the Meta-368 block. NEVER persisted - the live row stays the
    // single source of truth; .ok/.detail/.checkedAt are by-reference from acct.live.
    // Precedence is first-match-wins, in the locked order:
    const live = acct.live || null;
    let state;
    if (p === 'meta' && metaBlocked) state = 'blocked';                 // 1
    else if (live && live.skipped === 'action-block') state = 'blocked'; // 2
    else if (status === 'skipped') state = 'skipped';                    // 3
    else if (connected === false) state = 'unproven';                    // 4 (no/partial/forced-mock - NEVER failed)
    else if (live && live.ok === true) state = 'live';                   // 5
    else if (live && live.ok === false) state = 'failed';               // 6 (only reachable WITH creds)
    else state = 'unproven';                                            // 7 (creds present, no probe row yet)

    let fix;
    if (state === 'blocked') fix = 'clear the Meta action block';
    else if (state === 'unproven' && !connected) fix = `Open Setup in the pendpost Studio, choose ${def.label} and press Connect.`;
    else if (state === 'failed') fix = `The login is invalid or expired. Open Setup in the pendpost Studio, choose ${def.label} and connect it again.`;
    else fix = null; // skipped | live | unproven-with-creds-but-no-probe-yet

    const validation = {
      state,
      ok: live ? live.ok : null,           // by-ref from the live probe
      detail: live ? live.detail : null,   // by-ref from the live probe
      checkedAt: live ? live.checkedAt : null, // by-ref from the live probe
      fix,
      ...(fix && state !== 'blocked' ? { command: connect } : {}), // the same step for an agent
    };

    return {
      platform: p,
      label: def.label,
      // BETA honesty surface: reddit/pinterest/tiktok are built but not yet
      // live-proven, so the UI can badge them; live-verified lanes stay beta:false.
      beta: Boolean(def.beta),
      status,
      mode: acct.mode || 'mock',
      connected,
      skipped: isSkipped,
      missing,
      connectAction: connect,
      validation,
      // Spec 37: the reddit lane carries its cached account warmth (or null) so the Setup
      // card can render the cold/warm steering line + the app can compute the publish tier.
      ...(p === 'reddit' ? { warmth: redditWarmth } : {}),
      // Spec 18 (P9): the nostr lane carries whether a NIP-96 media server is
      // configured so the connected card can tell the honest media-state line
      // (images publish) from the "set NOSTR_MEDIA_SERVER" hint (text-only).
      ...(p === 'nostr' ? { mediaServer: Boolean(acct.mediaServer) } : {}),
      // PROSE passthrough (C5 / Unit 2b-UI): the vendor onboarding playbook so the
      // dashboard Setup card can render the "how to connect" disclosure without
      // app/ importing lib/. By-reference from PLAYBOOKS (keyed by the SAME platform
      // list); it carries NO identifiers/secret/connect - those stay in PLATFORM_SETUP.
      // Step `cli` strings are rendered in the PENDPOST_CLI_STYLE form at read time; the
      // PLAYBOOKS source keeps the canonical node form.
      playbook: playbookForDisplay(PLAYBOOKS[p] || null),
    };
  });

  const connected = platforms.filter((x) => x.status === 'connected').length;
  const skippedCount = platforms.filter((x) => x.status === 'skipped').length;
  const incomplete = platforms.filter((x) => x.status === 'incomplete').length;
  const validated = platforms.filter((x) => x.validation.state === 'live').length;

  // Non-secret config the agent can fill via config_set (posting). `set` is false
  // when the value is still the shipped default (so the UI/agent can prompt).
  const config = [
    { key: 'locale', value: posting.locale || 'en', set: Boolean(posting.locale && posting.locale !== 'en') },
    { key: 'defaultTimezone', value: posting.defaultTimezone || 'UTC', set: Boolean(posting.defaultTimezone && posting.defaultTimezone !== 'UTC') },
  ];

  return {
    // ready = nothing left dangling AND nothing unproven: every platform is either
    // PROVEN live (a passing probe) or EXPLICITLY skipped. A connected-but-unproven
    // lane (creds present, no/failed probe) keeps the instance not-ready - the
    // live-gated guarantee (C1) so the Setup signal never claims green on a lane
    // that has not actually authenticated. Skipped lanes are surfaced, never hidden.
    ok: true,
    ready: platforms.every((p) => p.validation.state === 'live' || p.status === 'skipped'),
    // The reply-only lanes (Bluesky): no card and no part in `ready`, but a post on one waits
    // for the connection like any other, so the Studio has to know (unconnectedLanes).
    replyLanes: Object.entries(replyLaneAccounts()).map(([platform, a]) => ({ platform, status: a.authenticated ? 'connected' : 'incomplete' })),
    summary: { connected, validated, skipped: skippedCount, incomplete, total: platforms.length },
    platforms,
    // Spec 41: the operator's research agent. A SIBLING of platforms[], and deliberately
    // NOT part of `ready` or `summary` above: agent scanning is an opt-in Radar beta, and a
    // publishing instance with every lane live is READY whether or not it has an agent
    // connected. Folding it in would hold the whole Setup signal hostage to a feature the
    // operator may never turn on.
    agent: agentSetup(state),
    // Spec 50 S7 / row 9e: where an URGENT ask reaches the owner when they are not looking at
    // the screen. A sibling of `agent` for the same reason and with the same posture - a hint
    // the Setup card can render, never a term in `ready` or `summary`.
    notify: notifySetup(accounts),
    config,
  };
}
