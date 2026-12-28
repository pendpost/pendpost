# API contract

pendpost ships every capability with two faces that stay in lockstep:

- the JSON API (`/api/*`, consumed by the dashboard), and
- the MCP face (`/mcp`, consumed by agents).

The parity rule: **every write capability that exists on one face must exist on
the other.** `test/parity-check.mjs` enforces this statically by reading the
`ROUTES` table in `lib/api.mjs` (each entry carries an `mcpTool` key, which may be
`null` for read-only GET routes) and the `TOOLS` array in `lib/mcp.mjs`, then
checking that:

1. every non-GET route names an `mcpTool` that exists in `lib/mcp.mjs`, and
2. every MCP tool is reachable from the API face (it is some route's `mcpTool`),

unless the route or tool is listed in the exemptions below.

## How to read the mapping

The single source of truth is the code itself. Run the check any time:

```bash
node test/parity-check.mjs
```

It prints `OK - <N> routes, <M> tools, <K> documented UI-only capabilities` when
the two faces are in sync, and a `FAIL` with the specific drift otherwise.

`POST /api/agent/connect` is the OPERATOR-ONLY agent-credential ceremony (spec 41), and
carries the same rule as `/api/connect` for the same reason: entering a credential is a
human dashboard action, never an agent action. It is the ONE way the Claude Code
subscription token (or Anthropic API key) enters pendpost, and it is write-only by
construction - there is no GET twin, the key is absent from `config.mjs`'s `secrets()`
display map (so not even a `...abcd` tail is readable), it is not in `IDENTIFIER_ENV_KEYS`
(so `config_set` can never reach it), and its only consumer is the env of the child
pendpost spawns for the owner. An agent CAN walk the owner through minting it
(`setup.agent.playbook` is on `pendpost_health`) and CAN prove the result with
`agent_recheck`; it can never read, write or paste the token itself.

`POST /api/agent/adopt` (WP9) carries the same operator-only rule: it copies the agent
credential from ANOTHER client's `.env` into the active client's, entirely server-side
("use the same agent as {client}" on the Setup card). The value never appears in a
request, response or log - the dashboard sends only `{ fromClient, provider }`, and
`setup.agent.adoptFrom` on `pendpost_health` lists candidates presence-only. It is the
one deliberate crossing of per-client credential isolation, owner-initiated and
agent-unreachable.

`POST /api/radar/draft-comparison` (`radar_draft_comparison`) is the SPAWNED CHILD's tool, not an
operator surface (spec 42 S7). The operator presses "Draft it" on a Radar backlog row, which calls
`POST /api/radar/comparison-draft` (`radar_agent_comparison`, GUI-reachable); that spawns their agent,
and the agent calls THIS to file the page it wrote. An operator never calls it directly, because its
required argument is the page body - and if a human has already written the page, they do not need
Radar to file it, they need the composer. It carries its own tool rather than reusing
`plan_create_post` for a security reason worth stating: a comparison post has no `radarReplyTo`, so
`lib/auto-approve.mjs` has nothing to refuse it BY, and the broad auto-approve policy could match and
PUBLISH content that was seeded by untrusted threads. This one forces `approval:'draft'`.

`POST /api/plans/<campaign>/posts/<postId>/agent-fix` (`agent_fix_post`, studio fix flow
2026-11-01) has the operator's own agent fix ONE post's content problems. Body `{ clientId }`,
answer `{ ok, state: 'running', job }` at once (the MCP twin waits by default); `409 agent_busy`
while any agent job runs for that client (or a fix runs in another project); `agent_unavailable`
when no agent is connected (nothing spawned); `not_fixable` when the post has no content problem
(a missing connection is the owner's, never the agent's). The child holds `plan_get`,
`platform_validate`, `plan_update_post` and `brand_lint` (plus `reschedule` for an overdue-only
post), behind a server-side fence that refuses any write to another post and fails the job; every
edit sends an approved post back for approval (`editedSinceApproval`). `GET /api/agent-fix` (no MCP
twin, UI-facing) lists the recent fixes per client, newest first:
`{ ok, clientId, autoFix, running, fixes: [{ campaign, postId, state: running|done|failed|nothing, summary, at, ... }] }`,
or with `?all=1` `{ ok, all, running, clients: [{ clientId, displayName, autoFix, running, fixes }], fixes }`.
Job state lives in the client's `state.json` (`agentFix`), never on the post (a new post field would
move the approval content hash). Auto mode is `posting.radar.agent.autoFix` (owner-only, default
false): the scheduler tick queues at most one fix per client, never twice for the same content hash.

`POST /api/plans/<campaign>/posts/<postId>/agent-diagnose` (`agent_diagnose_post`, owner decision
12.12.2026, `lib/agent-diagnose.mjs`) has the operator's own agent take the FIRST LOOK at ONE post's
publish failure ("Ask agent again"). Body `{ clientId }`, answer `{ ok, state: 'running', diagnosis }`
at once (the MCP twin waits by default); `409 agent_busy` while any agent job runs for that client
(the slot is shared with agent-fix) or a diagnosis runs in another project; `not_diagnosable` when
the post has no failure waiting on the owner (a publish hold, a terminal failure, or the failure
behind a lane at risk). No agent connected: `{ ok, state: 'unavailable', diagnosis }` with the
deterministic action stored and nothing spawned. The child is READ-ONLY (`plan_get`, `activity_log`,
`platform_validate`, `account_status`, `pendpost_health`) and answers through
`agent_diagnose_report`, its one write: exempt from the route map above because it has no human
caller, and FAIL-CLOSED (inert outside a running diagnosis, the job's post only, and any write
under the diagnose actor is refused and fails the job). pendpost strips markup and dashes, clips
the verdict (200) and cause (300), and validates the action against
`try_again | wait | reconnect | edit | fix_with_agent | open_setup | post_manually | discard | none`
and what the post can actually do; an impossible pick becomes the deterministic recovery, with
`action.downgradedFrom` naming the agent's pick. `GET /api/agent-diagnose` (no MCP twin, UI-facing)
lists the verdicts per client, newest first:
`{ ok, clientId, autoDiagnose, running, diagnoses: [{ id, campaign, postId, lane, fingerprint, state: running|done|failed|unavailable, verdict, cause, action: { type, label?, downgradedFrom? }, trigger, startedAt, finishedAt, reason, at }] }`,
or with `?all=1` grouped per client like `/api/agent-fix`. Records live in the client's
`state.json` (`agentDiagnose`, keyed `campaign/postId`, newest 30 kept), never on the post; MCP
`plan_get` carries the record as `agentDiagnosis` and the `pendpost_health` blockers
`blocker.overdueUnpublished` / `blocker.laneAtRisk` / `blocker.publishHeld` carry
`diagnosis: { state, verdict, action }`. The top-level `blocker.publishHeld`
(`{ campaign, postId, platform, reason, diagnosis? }`) names every approved post held BEFORE its
slot (a native lane that hands off early), which no overdue count covers. The automatic look runs
at most `posting.agent.diagnosePerDay` times a day per project (5 / 10 / 20 / 50, default 20,
owner-only beside `posting.agent.autoDiagnose`); a manual run ignores the cap.
Auto mode is `posting.agent.autoDiagnose` (owner-only, default true): the scheduler tick looks at
each NEW failure once (fingerprint = lane + code + failure time), at most 20 auto runs per client
per day, one at a time, killed at 3 minutes.

`PATCH /api/plans/<campaign>/posts/<postId>` (`plan_update_post`) refuses with `invalid_input`, writing
nothing, on a natively scheduled post (YouTube, Facebook, Mastodon, WordPress or Ghost already holds
it): a `scheduledAt` that is a different instant (use `reschedule`), and `executionMode: "parked"`
(use `unschedule`). The stored values sent back unchanged pass.
`POST .../approve` (`approve_post`) never moves such a post either: when its slot has passed, anything
but `late: "now"` answers `late_choice` with `nextSlot: null` and `choices: ["now"]`.

`POST /api/plans/<campaign>/posts` (`plan_create_post`) and
`PATCH /api/plans/<campaign>/posts/<postId>` (`plan_update_post`) take the post field `language`
(2026-12-11): the language of THIS post as a BCP-47 tag (`"de"`, `"de-CH"`, `"pt-BR"`), for a brand
that posts in more than one language. The YouTube engine declares the upload in it
(`snippet.defaultLanguage` and `snippet.defaultAudioLanguage`, primary subtag: `de-CH` is sent as
`de`) in place of the brand's content language (`posting.contentLanguage`, else `posting.locale`,
else `en`). Unset, `null` or `""` means the brand language, exactly as before the field existed. A
value that is not a language tag answers `400 invalid_input` naming the field; nothing is written.
It is a content field: setting or changing it on an approved post raises `editedSinceApproval`,
and it stays out of the content hash while unset, so posts approved before the field existed keep
their hash. The read DTO returns `language` (`null` when unset). `platform_validate` adds the
advisory `advise.youtubeLanguage` with `params.language` (the tag that will be sent) when the post
sets one; the brand language stays silent. An edit of an already published video
(`yt-social.mjs edit`) sends the post's language only when the post sets one, else the video keeps
the language it has. No other lane reads the field today.

The same two routes take the YouTube subtitle fields `captionPath` (a `.srt` or `.vtt` file outside
any dot directory, uploaded as a caption track after the video) and `captionLang` (the language of
that track, `en` when unset; independent of `language`). Until 2026-12-11 create validated both and
then dropped them (they were missing from the create whitelist), so only a PATCH stored them. Create
stores them now, and the read DTO returns both (`null` when unset).

`DELETE /api/plans/<campaign>/posts/<postId>` (`plan_delete_post`) keeps the removed post in the
campaign's trash for 30 days (planner bulk contract 2026-11-01): a file beside the plan,
`post-plan.trash.json`, never a post field, so the content hash, the manifest and every plan reader
are untouched and a trashed post is never published, counted or listed. The answer adds
`{ trashed: true, restorableUntil: <ISO> }` (`trashed: false` without `restorableUntil` when the
trash could not be written; the delete is then final). The publish-evidence gate is unchanged.
`POST /api/plans/<campaign>/posts/<postId>/restore` (`restore_post`) undoes it, client bound like
the DELETE (body `clientId`), body `{ actor? }` (defaults to `owner` on REST; the MCP twin requires
it). Answer `{ ok, restored: { id }, post: { id, approval, status, executionMode, scheduledAt }, rev,
approvalKept: true|false|null, nativeCancelled, rescheduleNeeded, parked, note }`; `404
not_in_trash` (never deleted, already restored, or older than 30 days), `409 conflict` (the id
exists again, nothing changed). An approved post stays approved only when its content hash is
unchanged; a restore never approves. A platform-side schedule the delete cancelled leaves no stale
id, so the scheduler schedules the post again (`rescheduleNeeded: true`); a slot that came due
while the post was in the trash comes back `parked: true`. Expired entries are purged on the
scheduler tick, at most once an hour per client.

## Owner proof: the Studio token (spec 56)

Reaching `/api` is not owner proof. Each server process mints one random token; the REST face
treats a request as the owner only when it carries that token in the
**`X-Pendpost-Studio-Token`** header (timing-safe compare).

- **Owner markers.** `POST /api/config` sets `CONFIG_OWNER_ACTION`, and `POST /api/radar/triage`,
  `/api/radar/triage-bulk`, `/api/radar/mark-copy-posted` and `/api/radar/reply` set
  `RADAR_OWNER_ACTION`, only when the header matches. Without it the write still runs, at agent
  level (exactly what the MCP twin gets).
- **Owner-only routes.** `POST /api/dashboard-update` refuses a request without the token:
  403 `owner_token_required`.
- **Wrong token.** A header that does not match this process is refused on every route:
  403 `studio_token_invalid`. The token changes on every restart; refetch it.
- **The Studio** reads the token from `GET /api/session` (answers only same-origin fetch metadata
  or one of pendpost's own Origins, `Cache-Control: no-store`; a GET, so it needs no MCP twin) and
  sends it on every mutating request.
- **CLI and curl.** The server writes the token on boot to `~/.pendpost/studio-token` (0600, in a
  0700 dir; a server on another `PENDPOST_PORT` writes `~/.pendpost/studio-token-<port>`;
  `PENDPOST_STUDIO_TOKEN_DIR` overrides the directory). It is outside the workspace on purpose, so
  no `/media` path and no workspace-relative tool argument can reach it.

```bash
curl -X POST http://127.0.0.1:8090/api/dashboard-update \
  -H "X-Pendpost-Studio-Token: $(cat ~/.pendpost/studio-token)"
```

MCP tools never carry owner proof; nothing about the MCP face changes.

## Parity exemptions

Capabilities that are intentionally present on only one face. Add an entry here
(with a one-line justification in this prose, not in the JSON) whenever a
capability is deliberately single-faced.

- `routes`: write routes that legitimately have no MCP tool.
- `tools`: MCP tools that legitimately have no API route.
- `uiOnly`: dashboard-only capabilities that never get an MCP tool.
- `agentOnly`: capabilities with an MCP face and deliberately no GUI face. An
  OBJECT (route -> rationale), because a bare list of paths accretes silently and
  stops meaning anything. The rationale is checked for substance, so a placeholder
  fails; say WHY no Studio surface should reach it.

`agentOnly` closes the third face. `routes` and `uiOnly` above kept the API and MCP
faces honest with each other, and a capability could satisfy both while being
completely unreachable in the Studio - which is the failure `_TEMPLATE.md` has always
forbidden ("Every ACTION must map to an engine verb, an MCP tool + API route pair,
AND a GUI touch-point. No orphan actions.") and which nothing enforced until
parity-check's check 3. Every entry below is a claim that an operator should never
need this; an entry that is really an unclosed gap must say so in its own words.

The four client-admin routes now ship MCP twins as GUARDED tools, closing the
former operator-only carve-outs toward 100% agent-operability without weakening
the "posted to the wrong client" anti-goal. `POST /api/clients/active`,
`POST /api/clients`, `PATCH /api/clients/<id>`, and `POST /api/clients/<id>/archive`
map to `client_set_active`, `client_create`, `client_update`, and `client_archive`.
Each MCP tool requires `actor: "owner"` (the same approval authority as the
no-self-approval rule) AND `confirm: true` (fail-closed `needs_confirm`), carries an
optional `clientId` for schema parity, and never reads or writes a credential VALUE
(the registry holds only non-secret profile data). (`client_list` stays a plain
read twin; reads are safe.)

`POST /api/install-ping` is owner-only and dashboard-only: it turns the opt-in anonymous weekly install ping on or off (`lib/install-ping.mjs`; off deletes the stored random id). Sending anything off the machine is consent only the owner can give, so there is deliberately no MCP twin and the route refuses a request without the Studio token. The read is `GET /api/install-ping` (on or off, and when the last ping went out; never the id). Its one face is the switch in Settings.

`POST /api/whats-new/seen` is dashboard-only too: it remembers which release notes the owner already saw (`data/.whats-new.json`), a Studio display preference with no effect on posts, so an agent has nothing to do with it. The read is `GET /api/whats-new` (docs/specs/whats-new.md).

`POST /api/dashboard-update` remains operator/dashboard-only: it fast-forward-pulls
the operator's git checkout when upstream is ahead (`scripts/dashboard-build.mjs
apply --pull` runs `git pull --ff-only` with `cwd: REPO_ROOT`), rebuilds the
dashboard, then restarts the server once no publish run and no agent job is in
flight (`lib/self-update.mjs`, exit 75 so launchd relaunches it). It is also
offered when commits landed on disk since the server booted. An agent must never
pull, rebuild or restart the operator's install, so no `confirm` gate can make it
safe to expose; it stays deliberately UI-only (triggered from the in-app "update
available" prompt) and is refused by the read-only dev and mock instances. Its
status is the read `GET /api/dashboard-update` (no token, no MCP twin): `update`
names what runs (`running`: package version + boot commit) and what would be
installed (`target`), walks `state` through `downloading`, `installing`,
`waiting` (for publishing or an agent), `restarting` (or `manual`), and keeps the
`lastRun` result with its `target`. It never offers the commit already running.

`POST /api/connect` is the OPERATOR-ONLY platform connect ceremony. It kicks off the
engine's own connect command (`yt/linkedin/x-social.mjs auth`, or `meta-social.mjs
setup-system-user`) against the active client, passing the user's Client ID / Client
Secret / System User token straight to the engine as spawn args. The engine writes the
credential into the active client's `.env`; the server itself never persists a secret.
Because the request body bears the client secret and the action mints a credential, it
is deliberately NOT an agent tool - the same stance as the no-secrets-through-the-agent
guarantee. The dashboard collects the value and the GUI polls `health_recheck` for the
outcome.

`POST /api/disconnect` is the OPERATOR-ONLY inverse of the connect ceremony. It clears
every stored credential for one platform (secrets, identifiers, public handle, OAuth
client id) from the active client's `.env` via `removeEnvVars` (the per-platform key set
is `PLATFORM_ENV_KEYS` in `lib/config.mjs`), returning the lane to `incomplete`. Like
connect it handles a credential surface and so is deliberately NOT an agent tool (no
`mcpTool`); it is fail-closed on `confirm: true` and never echoes a cleared value.

`scripts/attest.mjs pubkey` / `verify` (spec 51) are OPERATOR-ONLY CLI ceremonies with NO
MCP tool and NO API route: exporting the public signing key is a ceremony, like credential
handling (threat-model.md sec 6.3). Verification is NOT a new machine surface to exempt -
it rides the EXISTING `verify_post` result (additive per-platform `{ signed, provenance }`)
and this CLI's `verify`; there is no `verify_receipt` tool or route. There is no `rotate`
verb in v1 (single keypair, D1/D4). Because neither verb is registered in `lib/api.mjs`
`ROUTES` or `lib/mcp.mjs` `TOOLS`, `test/parity-check.mjs` never sees them and no entry in
the `routes` / `tools` JSON lists below is needed; this paragraph is the exemption record.

The `POST /api/cloud/*` routes (`connect`, `heal`, `enabled`, `push`, `eject`, `hand-tokens`,
`migrate`, `enable/start`, `clients/always-on`, `checkout`, `claim`, `billing-portal`, `spend-cap`) are the OPTIONAL managed-cloud (pendpost-cloud) operator
ceremonies. They are operator-only and deliberately NOT agent tools: connecting,
pushing, and handing tokens carry the cloud api key and the platform tokens (both .env
secrets, never exposed) and act on the paid always-on runtime, so an agent must never
connect a workspace, seal tokens into the vault, push to the cloud, or eject on the
operator's behalf. (`hand-tokens` seals the local `.env` platform tokens into the cloud
vault; `migrate` chains connect + hand-tokens + push as the one-command onboarding;
`enable/start` opens the one-click browser sign-in that mints the workspace api key over
a loopback claim, so no key is ever typed - its `GET enable/callback` twin is a plain
loopback redirect target; `heal` re-links a half-written connection (api key present,
`workspaceId` lost from `data/cloud.json`) by reading the authenticated subscription
echo and persisting the id - it authenticates with the same operator-held key the other
ceremonies protect, never mints one, and never touches brand flags, so it stays
operator-only with them; `clients/always-on` toggles one client brand's always-on in
the install-global workspace; `checkout` opens a Stripe Checkout to subscribe to a tier
(`plan` + `interval` in the body); `claim` redeems the claim code pendpost.com shows after a
web checkout (a Stripe Payment Link), attaching that paid subscription to this workspace; `billing-portal` opens the Stripe billing portal to manage
plan, payment method, and invoices; `spend-cap` sets or clears the overage spend cap (the
running overage pauses once it is reached).) The core stays fully standalone when the feature is
unconnected (per-client always-on off by default), consistent with the open-core boundary
in `docs/specs/cloud-integration-contract.md`.

The cloud OBSERVABILITY reads now ship read-only MCP twins so an agent can observe
cloud / always-on state (it previously could not read it at all): `GET /api/cloud` ->
`cloud_status`, `GET /api/cloud/capabilities` -> `cloud_capabilities`, `GET /api/cloud/clients`
-> `cloud_clients`, `GET /api/cloud/subscription` -> `cloud_subscription`. They are strictly
read-only, carry NO secrets (the api key never leaves `.env`, tokens never leave the vault) and
NO confirm gate; `cloud_capabilities` / `cloud_subscription` proxy the cloud over the network and
degrade gracefully. `POST /api/cloud/recheck` -> `cloud_recheck` is the ACTIVE twin of
`cloud_status`: it re-probes the cloud now (`/v1/health` for reach + worker liveness, then the
subscription view, each best-effort) and returns `{ ok, checkedAt, reached, sync }` with the same
`sync` roll-up; it writes only local contact bookkeeping, so it is classified with the reads.
The cloud CONTROL routes (`push`, `reconcile`, `enabled`, `clients/always-on`)
and the connect/billing ceremonies above stay operator-only and are NOT twinned. (`GET /api/cloud/enable/callback`
is a plain loopback redirect and needs no exemption.)

The client review link (spec 48 R10) ships all THREE operator-face verbs with matching
faces, so parity sees them mechanically: `reviewer_list` -> `GET /api/clients/<id>/reviewers`
(a read, tail-only), `reviewer_create` -> `POST /api/clients/<id>/reviewers` (owner-gated,
returns the full link exactly once), `reviewer_revoke` -> `POST /api/clients/<id>/reviewers/<rid>/revoke`
(owner-gated, idempotent). All three carry an optional `clientId` and reach the GUI through the
Clients page reviewers surface (the `/api/clients/` prefix is referenced app-wide). No JSON
exemption is needed for any of them. The reviewer's OWN decision verb is the deliberate FOURTH
FACE: `POST /review/<token>/decision` on the separate review listener (`PENDPOST_REVIEW_PORT`,
default 8091), authenticated by the reviewer token, NOT registered in `lib/api.mjs` ROUTES and
NOT an `/api`/`/mcp` route - so parity-check never parses it and no `routes`/`tools`/`agentOnly`
entry applies. It has no operator-face twin BY DESIGN: the token is the whole identity and the
actor is minted server-side (`reviewer:<clientId>/<id>`); an MCP or REST caller is refused the
`reviewer:` namespace outright (threat-model §3.2), so twinning it would forge the very identity
the feature exists to make real. This paragraph is its fourth-face-exempt rationale (spec 48 §5).

`connect_discover` (spec 22, connected-account discovery) is a READ tool: it enumerates who a
connected lane authenticates as and which assets it manages. Its GET twin
`GET /api/accounts/:platform/discover` carries no `mcpTool` (reads are exempt from the
route→tool parity direction), so the tool has no route that names it and is listed in `tools`
here. It reaches the platform (open-world) but never writes - picking an asset flows through the
existing `config_set` write, which has its own parity pair.

`radar_geo_reset` is an owner-only maintenance verb that clears one tenant's polluted Radar GEO
state (footprint log + derived backlog + dismissed ledger). It began MCP-only, but the
radar-reliability audit (2026-08-31, S7.3) found the pollution unrecoverable from the Studio, so it
now carries the full three faces: `POST /api/radar/geo-reset` and a confirm-gated entry in the
Radar panel's overflow menu (shown only when there is GEO state to drop - no speculative surface).
The verb itself refuses any non-owner actor, on every face.

`POST /api/radar/restore` (granular filters) is the UNDO for a Radar dismiss - single or bulk - and
has NO MCP tool BY DESIGN, so it is listed in `routes`. A `dismiss` REMOVES the signal object from
the cache and records it in the seen ledger, so undo must RE-INSERT the exact objects the GUI just
dismissed and clear their seen entries; the Studio is the only face that holds those objects at the
moment of the undo. An agent has no such transient hand-back state: it composes the same end result
from primitives it already has (re-run the scan/ingest, or never dismiss in the first place), so a
`radar_restore` tool would be a face for a workflow no agent follows. The paired bulk-dismiss it
undoes, `radar_triage_bulk` -> `POST /api/radar/triage-bulk`, DOES ship both faces. This is a design
decision, not a tracked gap.

`radar_followup_report` (engagement engine, owner decision 4 2026-08-17) is the spawned
follow-up child's OWN reporting tool and deliberately has no REST twin: it is inert outside the
follow-up fence a followup-scope agent job arms (fail-closed - a chat agent, the Studio, or an
injected tool call all get a refusal), so a REST route would be a door to a verb that refuses
every caller who could reach it. The operator's equivalent of "the author answered" is the card
badge the stamp produces, and the operator-facing on-demand check is `radar_followup_check` /
POST /api/radar/followup, which spawns the fenced job rather than stamping claims directly.

Relationship memory (spec 49 R12) ships five MCP verbs with matching REST twins:
`list_engagers` -> `GET /api/engagers` (a read; the ONLY tool gated behind the owner opt-in
`posting.relationshipMemory.agentRead`, refused when off, S8d - the REST read is never gated),
`forget_engager` -> `POST /api/engagers/forget` (destructive, confirm-gated),
`unforget_engager` -> `POST /api/engagers/unforget` (restorative), `link_engagers` ->
`POST /api/engagers/link` (a stored association, never a merge), and `unlink_engagers` ->
`POST /api/engagers/unlink` (confirm-gated, lossless). There is deliberately NO `merge_engagers`
on either face - a link is reversible, a merge is not, so only the reversible form exists.
`POST /api/engagers/dismiss-link` (record a dismissed cross-lane GUESS, S4) is GUI/REST-ONLY by
design: the dismissible hint is an operator affordance on the popover, not an agent verb, so it
carries no MCP twin and is listed in `routes` + `uiOnly` below. The five verb routes
(`/api/engagers` read + forget/unforget/link/unlink) are GUI-reachable through the reply-surface
HistoryChip / HistoryPopover (spec 49 §6, `app/src/lib/api.js` `useEngager` + the forget/unforget/
link/unlink twins), so they carry a full GUI face and need no exemption. All five carry an optional
`clientId` (per-brand scoping); the person-graph is local-only and never leaves the disk (that is
the feature - no cloud parity).

"Needs you" (spec 50 P5a, §7.7) ships four verbs with matching REST twins:
`engage_asks_list` -> `GET /api/engage/asks` (the read the strip above the Radar feed renders,
open in every mode including off), `engage_answer` -> `POST /api/engage/answer` (the owner's
one-line answer; it spawns the drafting agent, so it is the one slow route in the set),
`engage_confirm` -> `POST /api/engage/confirm` (post a held reply, grace skipped) and
`engage_dismiss` -> `POST /api/engage/dismiss` (skip it; the signal records `skip / owner`).
All three writes are OWNER-ONLY: an Ask exists precisely because the engine judged that a
machine may not decide this one, so an agent answering its own ask would hand back the autonomy
the owner declined. There is deliberately NO fourth write for the other two ask kinds: a
`handoff` resolves through the EXISTING `radar_mark_copy_posted` with the posted url (marking
the copy posted IS the answer), and `login` / `switchAccount` close themselves when
`engage_probe` next finds the platform usable. Two verbs that would have restated an existing
one, not added.

```json
{
  "routes": [
    "/api/engagers/dismiss-link",
    "/api/dashboard-update",
    "/api/whats-new/seen",
    "/api/install-ping",
    "/api/connect",
    "/api/agent/connect",
    "/api/agent/adopt",
    "/api/disconnect",
    "/api/cloud/connect",
    "/api/cloud/heal",
    "/api/cloud/enabled",
    "/api/cloud/push",
    "/api/cloud/reconcile",
    "/api/cloud/eject",
    "/api/cloud/hand-tokens",
    "/api/cloud/migrate",
    "/api/cloud/enable/start",
    "/api/cloud/clients/always-on",
    "/api/cloud/checkout",
    "/api/cloud/claim",
    "/api/cloud/billing-portal",
    "/api/cloud/spend-cap",
    "/api/cloud/sign-out",
    "/api/radar/restore"
  ],
  "tools": [
    "connect_discover",
    "radar_followup_report",
    "agent_diagnose_report"
  ],
  "uiOnly": [
    "/api/engagers/dismiss-link"
  ],
  "agentOnly": {
    "/api/media/cleanup": "Free disk space after posting (docs/specs/media-cleanup.md). The operator face is ONE switch in Settings (posting.mediaCleanup.enabled via the config route, GUI-reachable): with it on, the scheduler runs this same verb once a day. An on-demand run with its kept-file reasons is a report an agent reads and acts on; a Studio panel listing every kept video and why would be a second surface for a decision the switch already makes, and the net-simplify bar rejects that.",
    "/api/cloud/events": "The raw cloud inbound-event read (X activity: mentions, replies, quotes). Since the replies build of 2026-11-01 the operator sees these events in ONE place, Radar > Antworten an dich: the comment sweep merges the cached events into GET /api/comments/inbox as elsewhere[] items of kind event, and that list is the GUI face (it also replies through POST /api/inbound/reply). The Activity page Inbox that read this route directly was removed as a duplicate surface (net-simplify). Agents keep list_inbound_events for its since/type/postId filters, which a human browsing the unified list does not need.",
    "/api/radar/draft-comparison": "The spawned child's own tool: the operator presses Draft it (which is /api/radar/comparison-draft, GUI-reachable), their agent writes the page, and calls this to file it. Its required argument is the page body, so a human calling it directly would already have written the page and would want the composer instead. It exists as its own tool, rather than plan_create_post, so that auto-approve cannot match a post seeded by untrusted threads.",
    "/api/radar/scan": "Spec 41 made Studio scanning AGENT-ONLY: Scan now spawns the operator's own agent (POST /api/radar/agent-scan), and a scan that cannot use an agent does not run rather than falling back to a keyword match pretending to be research. radar_scan / runLaneRadar stay SHIPPED for agents and headless callers that still want the credentialed keyword scan - deleting that machinery is its own net-simplify diff, not a rider on this feature. Until then it is genuinely agent-only, and a dead GUI helper kept alive to satisfy this check would fake the gate green.",
    "/api/preview": "Read-only publish dry-run (C3): reports which due posts would fire, on which lanes, in which mode, with what blockers. The operator's equivalent is the Planner itself, which shows the same state in situ; a second read-only mirror of it would be a duplicate surface, and the net-simplify bar rejects that. Agents need it because they cannot see the Planner.",
    "/api/radar/engage-report": "Spec 50 P1: the auto-engage TRIAGE report. It is the spawned triage child's own reporting tool - the child decides act/skip/ask for the signals pendpost itself picked, and this is how that judgement comes back. The operator's face for the same decisions is the Radar feed (each signal renders its decision in the existing status slot) and the Needs-you strip for the asks, both of which READ what this writes; there is nothing for a human to type here, because a human deciding a thread simply acts on it in the feed. Unlike radar_followup_report it does get a REST twin: it is NOT fail-closed outside a spawn (a decision on a stored signal is a legitimate thing for an operator's own agent to record over HTTP), and every hard rule (spec 50 §7.4) lives inside the verb, so the route cannot be the softer of the two faces.",
    "/api/radar/footprint": "Radar GEO footprint logging is agent-only BY DESIGN and this is load-bearing: pendpost never calls an LLM and never holds a model key (spec 39 invariant 1, model-free/key-free). The agent runs the buying question against its OWN model access and reports the result; a GUI button here would imply pendpost has model access, which is exactly the property the product promises it does not have. app/src/components/Radar.jsx:564 states the same rule at the surface that renders the trend.",
    "/api/radar/ingest": "Signal ingest is agent-only for the SAME model-free reason as /api/radar/footprint above: searching the open web is judgement work that needs a model, and pendpost has none. What pendpost can do itself it does - Radar's own scan searches each CONNECTED source's API on a button (Scan now) or daily on its own scheduler, and that is the whole GUI story. What it cannot do, an agent does through this tool with its own model access, and the signal lands in the same ranked feed. The GUI face this once had was a prompt to copy into a chat window and a box to paste JSON back into: a clipboard round-trip that made the operator the transport between two programs that can already talk to each other. It is removed, not replaced - an operator whose agent holds pendpost's tools asks the agent, and an operator with no agent uses the sources they connected. This is a DESIGN DECISION, not a tracked gap.",
    "/api/mastodon/follow": "Social-graph follow/unfollow (spec 31) is deliberately MCP-only. app/src/lib/api.js:591 records the decision in prose: 'follow/unfollow and the Nostr relay/list actions are MCP-only - no GUI face, so no helper here.' Following is a relationship action an agent performs while working a lane, not something the operator does from a publishing dashboard.",
    "/api/nostr/relay-list": "NIP-65 relay list (spec 31), MCP-only by the same decision as /api/mastodon/follow - see app/src/lib/api.js:591. Relay plumbing is identity configuration an agent manages; surfacing raw `r` tags in the Studio would add a screen that no operator task needs.",
    "/api/nostr/list": "NIP-51 lists - mute/pin/bookmark sets (spec 31), MCP-only by the same decision as /api/mastodon/follow - see app/src/lib/api.js:591. These are REPLACEABLE events whose whole-list semantics are hostile to a casual GUI edit; an agent composing the full list is the safer face. This is the POST (set) face.",
    "/api/nostr/list/": "NIP-51 list READ (spec 31). Declared separately from the POST because this route is registered with `prefix:` (the kind is a path segment), so its key carries the trailing slash. Same rationale: MCP-only by the decision recorded at app/src/lib/api.js:591.",
    "/api/engage/queue": "The raw auto-engage action list (spec 50) is an AGENT read. The operator never wants a second list of rows: every row is already visible where it belongs, joined onto the Radar signal it answers (listRadar's `engage` badge, rendered inside the existing signal-row status slot as \"Reply, like · 14:05\" or \"Tomorrow 08:00 · daily limit\"), and the ledger row summarises the day. GET /api/engage - the summary the ledger and the platform list DO render - is the operator's face for the same store. An agent has no feed to look at, so it needs the rows themselves. Adding a queue screen would be the exact duplicate surface spec 50's net-simplify bar (D17) forbids.",
    "/api/accounts/x/profile": "GAP, NOT A DESIGN DECISION - do not read this entry as a rule. X profile edit is the ONLY lane whose profile edit has no GUI face: spec 28 generalized 'the shipped X profile-edit pattern' to mastodon/nostr/telegram/youtube and shipped an app/src/lib/api.js helper for each of those four (mastodonUpdateProfile, nostrUpdateProfile, telegramUpdateProfile, youtubeUpdateProfile), while the lane the pattern originated from was left agent-only. Nothing about X argues for that asymmetry. Exempted only to keep the gate green while the gap is tracked; closing it means an xUpdateProfile helper plus the Setup surface that calls it, sized as its own change."
  }
}
```
