import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import RadarMachine from '../radar/RadarMachine.jsx';
import AppToast from '../AppToast.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { TAP_TARGET } from '../ui/recipes.js';
import { recheckTiming, MIN_BUSY_MS } from '../../lib/useRecheck.js';

// The Radar (beta) Studio panel (spec 32, Pattern P4-read + P9): renders the opt-in
// beta gate, the ranked scored signal feed, and the compact query editor. Covers every
// state (disabled / loading / empty / needs-scope / success), asserts the Beta badge,
// ranked order, the priority chip (icon+text), and that the query editor + enable CTA
// write through config_set (saveConfig).

let configData;
// Replies to you (package U): the comment inbox body; undefined = the old no-inbox default.
let inboxData;
let feedData;
let accountsData;
let feedLoading = false;
let feedIsError = false;
const feedRefetchMock = vi.fn();
const saveConfigMock = vi.fn(() => Promise.resolve({}));
// Spec 41: Scan now spawns the operator's agent (radar_agent_scan). The engine keyword scan
// is no longer reachable from the Studio at all, so there is no radarScan mock any more.
const radarAgentScanMock = vi.fn(() => Promise.resolve({ ok: true, enabled: true, job: null }));
const radarAgentStopMock = vi.fn(() => Promise.resolve({ ok: true, stopped: true }));
// S7.3: the owner-only GEO reset (POST /api/radar/geo-reset), armed from the panel overflow.
const radarGeoResetMock = vi.fn(() => Promise.resolve({ ok: true, cleared: { footprint: 2, comparisonBacklog: 1, dismissedBacklog: 1 } }));
const radarDraftComparisonMock = vi.fn(() => Promise.resolve({ ok: true, drafted: true }));
let healthData;
let engageRuntime;
const engagePauseMock = vi.fn(() => Promise.resolve({ ok: true }));
// Turn on auto-reply kicks a probe per armed lane; a named mock so the arm test can assert it.
const engageProbeMock = vi.fn(() => Promise.resolve({ ok: true, usable: true }));
const engageCancelMock = vi.fn(() => Promise.resolve({ ok: true }));
const engageUndoMock = vi.fn(() => Promise.resolve({ ok: true }));
const engageCommunityRecheckMock = vi.fn(() => Promise.resolve({ ok: true }));
const radarTriageMock = vi.fn(() => Promise.resolve({ ok: true }));
// Steering (2026-09-25): "Not relevant" rides the Undo toast (radarRestore); deleting a search
// from a signal's query chip bulk-dismisses that search's rows (radarTriageBulk).
const radarRestoreMock = vi.fn(() => Promise.resolve({ ok: true, restored: 1 }));
const radarTriageBulkMock = vi.fn(() => Promise.resolve({ ok: true, dismissed: 1 }));
// Relevance plan 1e: the By-search view's tuner lines (apply / dismiss a proposal, undo a change).
const radarTuneMock = vi.fn(() => Promise.resolve({ ok: true }));
const radarBacklogTriageMock = vi.fn(() => Promise.resolve({ ok: true }));
// R5 piece 2: record a copy-draft posted by hand.
const radarMarkCopyPostedMock = vi.fn(() => Promise.resolve({ ok: true, source: 'hackernews', externalId: 'h2', postedUrl: null }));
const radarFollowupCheckMock = vi.fn(() => Promise.resolve({ checked: 2, replied: 0, sources: [] }));
let queueApproval = 'pending'; // what the SERVER says the reply landed on
const radarQueueReplyMock = vi.fn(() => Promise.resolve({ ok: true, campaign: 'c1', postId: 'radar-reddit-1', approval: queueApproval }));
const markPostedMock = vi.fn(() => Promise.resolve({ ok: true }));
// S4: the reply drawer reuses the Composer brand-lint (useLint -> lintText). Return a
// canned finding so the LintPanel renders on the reply surface.
const lintMock = vi.fn(() => Promise.resolve({ ok: true, clean: false, warnings: 1, truncated: false, findings: [{ rule: 'ai-tell', match: 'game-changer', hint: 'avoid AI hype', severity: 'warning', index: 0 }] }));

vi.mock('../../lib/api.js', async (importOriginal) => { const real = await importOriginal(); return {
  fetchConfig: () => Promise.resolve(configData),
  // The "Needs you" strip names the active client in its wrong-account line, the same words the
  // autonomy ledger uses. One client is enough here; the strip's own suite covers the copy.
  useActiveClient: () => ({ activeClient: { id: 'acme', displayName: 'Acme' }, activeClientId: 'acme' }),
  // A new dependency of the approval card: fail OPEN in tests (no content blockers) so
  // the approve button keeps its pre-gate behaviour here; blocking is covered in its own test.
  usePlatformValidate: () => ({ data: null }),
  // R12: SignalRow now renders a HistoryChip, which reads useEngager. No record -> no chip.
  useEngager: () => ({ data: undefined }),
  unforgetEngager: vi.fn(() => Promise.resolve({ ok: true })),
  forgetEngager: vi.fn(() => Promise.resolve({ ok: true })),
  linkEngagers: vi.fn(() => Promise.resolve({ ok: true })),
  unlinkEngagers: vi.fn(() => Promise.resolve({ ok: true })),
  dismissLinkGuess: vi.fn(() => Promise.resolve({ ok: true })),
  useConfig: () => ({ data: configData, isLoading: false }),
  useSignals: () => ({ data: feedData, isLoading: feedLoading, isError: feedIsError, refetch: feedRefetchMock }),
  // Direction C: the "On your posts" segment shows an unanswered count from the comment inbox.
  useCommentInbox: () => ({ data: inboxData }),
  useSavedTexts: () => ({ data: { blocks: [], templates: [] } }),
  saveSavedText: vi.fn(() => Promise.resolve({ ok: true })),
  deleteSavedText: vi.fn(() => Promise.resolve({ ok: true })),
  resolveInboxComment: vi.fn(() => Promise.resolve({ ok: true })),
  reopenInboxComment: vi.fn(() => Promise.resolve({ ok: true })),
  refreshCommentInbox: vi.fn(() => Promise.resolve({ ok: true })),
  // The per-source coverage rows still read accountStatus: those credentials stay real for
  // REPLIES, even though they no longer gate the scan control.
  useAccounts: () => ({ data: accountsData }),
  // Spec 41 S5: the scan control is gated on setup.agent.validation.state === 'live'.
  usePendpostHealth: () => ({ data: healthData }),
  // Spec 50: the "Respond for me" runtime (GET /api/engage). Undefined = the route is not
  // reachable, which is exactly the state where neither the glyph nor the feed line renders.
  useEngage: () => ({ data: engageRuntime }),
  // Spec 50 P5a: the "Needs you" strip mounts above the feed and reads its own query. No asks
  // by default, so the ordinary panel this suite covers renders no strip at all.
  useEngageAsks: () => ({ data: { ok: true, asks: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
  engageAnswer: vi.fn(() => Promise.resolve({ ok: true })),
  engageConfirmAsk: vi.fn(() => Promise.resolve({ ok: true })),
  engageDismiss: vi.fn(() => Promise.resolve({ ok: true })),
  engageProbe: (...a) => engageProbeMock(...a),
  engagePause: (...a) => engagePauseMock(...a),
  engageCancel: (...a) => engageCancelMock(...a),
  engageUndo: (...a) => engageUndoMock(...a),
  engageCommunityRecheck: (...a) => engageCommunityRecheckMock(...a),
  saveConfig: (...a) => saveConfigMock(...a),
  radarAgentScan: (...a) => radarAgentScanMock(...a),
  radarAgentStop: (...a) => radarAgentStopMock(...a),
  radarGeoReset: (...a) => radarGeoResetMock(...a),
  radarDraftComparison: (...a) => radarDraftComparisonMock(...a),
  radarTriage: (...a) => radarTriageMock(...a),
  radarRestore: (...a) => radarRestoreMock(...a),
  radarTriageBulk: (...a) => radarTriageBulkMock(...a),
  radarTune: (...a) => radarTuneMock(...a),
  radarBacklogTriage: (...a) => radarBacklogTriageMock(...a),
  radarMarkCopyPosted: (...a) => radarMarkCopyPostedMock(...a),
  radarQueueReply: (...a) => radarQueueReplyMock(...a),
  radarFollowupCheck: (...a) => radarFollowupCheckMock(...a),
  markPosted: (...a) => markPostedMock(...a),
  lintText: (...a) => lintMock(...a),
  // The REAL error helpers (the one plain path), never a stub that could drift from it.
  errText: real.errText,
  errAlert: real.errAlert,
  errReason: real.errReason,
}; });

// setup.agent, as pendpost_health reports it. Default: an agent PROVEN live, because that is
// the state the panel is designed around; the not-live states get their own cases (S5).
const agentLive = () => ({ setup: { agent: { validation: { state: 'live' }, connected: true, provider: 'claude-code' } } });
const agentNotLive = (state = 'unproven') => ({ setup: { agent: { validation: { state }, connected: false, provider: '' } } });

// What the gear shows, and under it the card of every find (as "Radar knows more" opens it).
function Radar(props) {
  return (
    <>
      <RadarMachine {...props} />
      {(feedData?.items || []).map((s) => <RadarMachine key={`${s.source} ${s.externalId}`} {...props} cardKey={`${s.source} ${s.externalId}`} />)}
    </>
  );
}
const CAMPAIGNS = [{ id: 'c1', displayName: 'Campaign One' }];
function renderPanel({ locale = 'en' } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale={locale}>
          <TooltipProvider>
            <ConfirmProvider>
              <Radar active campaigns={CAMPAIGNS} onNavigate={onNavigateMock} onPlace={onPlaceMock} onNewPost={onNewPostMock} onOpenPost={onOpenPostMock} />
              {/* Spec 50 row 12: the Pause toast is the app-shell toast, so the panel's own
                  suite mounts it to prove the Resume affordance really arrives. */}
              <AppToast />
            </ConfirmProvider>
          </TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>,
    ),
  };
}
const onNavigateMock = vi.fn();
const onPlaceMock = vi.fn();
const onNewPostMock = vi.fn();
const onOpenPostMock = vi.fn();

const radarOn = (queries = []) => ({ rev: 'r1', posting: { radar: { enabled: true, competitorsDefault: ['Buffer'], replyVoiceDefault: '', queries } } });
const radarOff = () => ({ rev: 'r1', posting: { radar: { enabled: false, competitorsDefault: [], replyVoiceDefault: '', queries: [] } } });

beforeEach(() => {
  inboxData = undefined;
  saveConfigMock.mockClear();
  radarAgentScanMock.mockClear();
  radarAgentStopMock.mockClear();
  radarGeoResetMock.mockClear();
  radarDraftComparisonMock.mockClear();
  healthData = agentLive();
  // Spec 50: no engage runtime by default - the ordinary panel is unchanged by the feature.
  engageRuntime = undefined;
  engagePauseMock.mockClear();
  engageProbeMock.mockClear();
  engageCancelMock.mockClear();
  engageUndoMock.mockClear();
  engageCommunityRecheckMock.mockClear();
  radarTriageMock.mockClear();
  radarRestoreMock.mockClear();
  radarTriageBulkMock.mockClear();
  radarTuneMock.mockReset();
  radarTuneMock.mockImplementation(() => Promise.resolve({ ok: true }));
  radarBacklogTriageMock.mockClear();
  radarMarkCopyPostedMock.mockClear();
  radarQueueReplyMock.mockClear();
  queueApproval = 'pending';
  onNavigateMock.mockClear();
  onOpenPostMock.mockClear();
  markPostedMock.mockClear();
  onNewPostMock.mockClear();
  feedLoading = false;
  feedIsError = false;
  feedRefetchMock.mockClear();
  // The DEFAULT project is the norm spec 40 designs for: no Radar source credentialed,
  // so the engine scan is absent and the agent scan is the whole story. Tests that need
  // the engine secondary connect a source explicitly.
  accountsData = { reddit: { authenticated: false, configured: false }, mastodon: { authenticated: false } };
  configData = radarOn([{ id: 'q1', label: 'scheduling', enabled: true, sources: ['reddit', 'hackernews'], keywords: ['schedule'], competitors: ['Buffer'], minScore: 30, cadence: 'manual' }]);
  feedData = {
    ok: true,
    enabled: true,
    lastScan: new Date().toISOString(),
    // The per-source reply capability the seam returns (spec 33): HN is reply-incapable.
    // `search: true` mirrors lib/radar.mjs RADAR_CAPABILITIES for the four engine lanes: it is
    // what puts an unconnected lane in the EFFECTIVE scan set (effectiveRadarSourcesClient), and
    // since H2 only lanes in that set can carry a feed notice.
    capabilities: { reddit: { reply: true, search: true }, hackernews: { reply: false, search: true }, bluesky: { reply: true, search: true }, mastodon: { reply: true, search: true } },
    // Spec 35 GEO: the comparison-page backlog + LLM-footprint trend ride every list response.
    geo: {
      comparisonBacklog: [{ title: 'Buffer alternative', buyerPhrases: ['alternative to Buffer'], examples: ['https://reddit.com/r/x/2'] }],
      footprint: [{ question: 'best scheduler?', mentioned: true, ts: new Date().toISOString() }, { question: 'x', mentioned: false, ts: new Date().toISOString() }],
      footprintRate: { checks: 2, mentioned: 1, rate: 0.5 },
      buyingQuestions: ['best scheduler?'],
    },
    // Delivered highest-intent first (the server sorts): a buying-question reply above chatter.
    items: [
      { source: 'reddit', externalId: 'r1', url: 'https://mock.reddit/1', author: 'high_intent', community: 'r/socialmedia', text: 'What tool should I use to schedule posts?', ts: new Date().toISOString(), intentScore: 82, intentTags: ['buying-question'], suggestedAction: 'reply' },
      { source: 'hackernews', externalId: 'h1', url: 'https://mock.hn/1', author: 'low_intent', community: 'news.ycombinator.com', text: 'Just shipped a feature today.', ts: new Date(Date.now() - 3_600_000).toISOString(), intentScore: 8, intentTags: [], suggestedAction: 'ignore' },
    ],
  };
});

describe('Radar panel - US-RAD-30 duplicate grouping', () => {
  it('signals with different authors never group', () => {
    const now = new Date().toISOString();
    feedData.items = [
      { source: 'reddit', externalId: 'u1', url: 'https://mock.reddit/u1', author: 'author_a', community: 'r/x', text: 'Same question text repeated here for the length gate.', ts: now, intentScore: 82, intentTags: [], suggestedAction: 'reply' },
      { source: 'mastodon', externalId: 'u2', url: 'https://mock.masto/u2', author: 'author_b', community: 'm', text: 'Same question text repeated here for the length gate.', ts: now, intentScore: 78, intentTags: [], suggestedAction: 'reply' },
    ];
    renderPanel();
    expect(screen.getByText('author_a')).toBeInTheDocument();
    expect(screen.getByText('author_b')).toBeInTheDocument();
    expect(screen.queryByText(/Also on \d+ more/)).not.toBeInTheDocument();
  });
});

describe('Radar panel (spec 32 listening seam)', () => {
  it('shows only the way to switch it on when Radar is off; enabling writes config_set', async () => {
    const user = userEvent.setup();
    configData = radarOff();
    renderPanel();
    await user.click(screen.getByRole('button', { name: /enable for this project/i }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    // Writes the whole radar subtree with enabled:true, echoing the config rev.
    expect(saveConfigMock).toHaveBeenCalledWith('r1', { posting: { radar: expect.objectContaining({ enabled: true }) } });
  });

  it('renders the scored feed ranked highest-intent first, with a score chip', async () => {
    const { container } = renderPanel();
    expect(screen.getByText('high_intent')).toBeInTheDocument();
    // The low-intent HN row is DEMOTED into the collapsed "older / weak signals" group, so it is
    // not a peer of the fresh high-intent row until that group is expanded.
    expect(screen.getByText('low_intent')).toBeInTheDocument();
    // Ranked: the high-intent reply row renders ABOVE the low-intent chatter row.
    const rows = [...container.querySelectorAll('ol > li')].map((li) => li.textContent).join('|');
    expect(rows.indexOf('high_intent')).toBeLessThan(rows.indexOf('low_intent'));
    // R3 (round 10): no tier chip either. Priority is carried by the order asserted above; the
    // exact score lives in the expanded card's fact row. The row still carries glyphs.
    const replyRow = screen.getByText('high_intent').closest('li');
    expect(within(replyRow).queryByText('High')).not.toBeInTheDocument();
    expect(replyRow.querySelectorAll('svg').length).toBeGreaterThan(0);
  });

  // Spec 45: X + YouTube are agent-ingested, reply-capable sources (search:false). A signal from
  // either must render as a first-class row - a glyph plus the Draft-reply affordance, driven by
  // the server capability table exactly like reddit/mastodon/bluesky - even though they never
  // appear in the SEARCH-coverage strip (they are reply-only, never searched).
  it('renders an X and a YouTube signal as first-class reply-capable rows (spec 45)', () => {
    feedData = {
      ...feedData,
      capabilities: { ...feedData.capabilities, x: { reply: true }, youtube: { reply: true } },
      items: [
        { source: 'x', externalId: '1750000000000000000', url: 'https://x.com/u/status/1750000000000000000', author: 'x_asker', community: 'x.com', text: 'anyone know a good social scheduler?', ts: new Date().toISOString(), intentScore: 74, intentTags: ['buying-question'], suggestedAction: 'reply' },
        { source: 'youtube', externalId: 'yt_vid_123', url: 'https://youtube.com/watch?v=yt_vid_123', author: 'yt_creator', community: 'youtube.com', text: 'what tool do you use to schedule shorts?', ts: new Date().toISOString(), intentScore: 61, intentTags: ['buying-question'], suggestedAction: 'reply' },
      ],
    };
    renderPanel();
    for (const [author, label] of [['x_asker', 'X'], ['yt_creator', 'YouTube']]) {
      const row = screen.getByText(author).closest('li');
      // A glyph renders (the source is first-class in SOURCE_META, not a bare Radio fallback).
      expect(row.querySelectorAll('svg').length).toBeGreaterThan(0);
      // The humanized source label renders (not a raw 'x'/'youtube') - locale coverage for the
      // agent-ingested lanes, the same as the search lanes.
      expect(within(row).getByText(label)).toBeInTheDocument();
      // Reply-capable -> the Draft-reply affordance is offered, the SAME control reddit/mastodon/
      // bluesky get (the row honors the server capability table, not a hardcoded source list).
      expect(within(row).getByRole('button', { name: /draft reply/i })).toBeInTheDocument();
    }
  });

  // The score chip carries a signal's PROVENANCE. The feed-first redesign moved the per-source
  // coverage strip ("where do these rows come from, and why is a source quiet?") off this page and
  // into Settings/RadarSearches (SourceCoverage), so those cases are covered by the searches suite
  // now; what remains here is how a single row shows a model verdict vs a keyword match.
  describe('signal provenance', () => {
    it('an agent-SCORED signal names the model rating in its fact row, distinct from a keyword match', async () => {
      const user = userEvent.setup();
      feedData.items = [{ ...feedData.items[0], scoredBy: 'agent', intentScore: 82 }];
      renderPanel();
      // R3 (round 10) retired the tier chip and its tooltip: provenance - whether an agent READ
      // the thread vs a keyword match - and the exact figure live in the expanded card's fact row
      // (canon: priority by order, not loud badges).
      const row = screen.getByText('high_intent').closest('li');
      await user.click(within(row).getByRole('button', { name: /show everything/i }));
      expect(within(row).getByText(/score 82, rated by your agent/i)).toBeInTheDocument();
    });

    it('leaves a pendpost-scanned signal unmarked (the norm is quiet, colour is for attention)', () => {
      renderPanel();
      expect(screen.queryByText(/from your agent/i)).not.toBeInTheDocument();
    });
  });

  // Spec 41 S4/S5. "Scan now" spawns the OPERATOR'S OWN agent. It is gated on the agent
  // being PROVEN live - not on which sources are credentialed, because the agent researches
  // with its own web tools. And there is NO fallback: the whole point is that pressing Scan
  // can no longer run a regex and call it research.
  describe('scan availability (agent-only)', () => {
    it('offers Scan now once the agent is proven live', () => {
      renderPanel();
      expect(screen.getByRole('button', { name: /scan now/i })).toBeInTheDocument();
    });

    it('runs the job on the operator\'s AGENT, never the keyword engine', async () => {
      const user = userEvent.setup();
      renderPanel();
      await user.click(screen.getByRole('button', { name: /scan now/i }));
      await waitFor(() => expect(radarAgentScanMock).toHaveBeenCalledTimes(1));
    });

    it('does not care which sources are credentialed: the agent brings its own web search', () => {
      accountsData = {};
      feedData.sources = {};
      renderPanel();
      expect(screen.getByRole('button', { name: /scan now/i })).toBeEnabled();
    });

    it('S5: with no agent proven live the control becomes Connect your agent', () => {
      healthData = agentNotLive();
      renderPanel();
      expect(screen.queryByRole('button', { name: /scan now/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /connect your agent/i })).toBeInTheDocument();
    });

    it('S5: a FAILED agent probe also refuses to offer a scan (a broken agent is not a scan)', () => {
      healthData = agentNotLive('failed');
      renderPanel();
      expect(screen.queryByRole('button', { name: /scan now/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /connect your agent/i })).toBeInTheDocument();
    });

    it('S5: NEVER offers a fallback scan - not connected means not scanning, never a regex', async () => {
      const user = userEvent.setup();
      healthData = agentNotLive();
      renderPanel();
      await user.click(screen.getByRole('button', { name: /connect your agent/i }));
      // It leads to the fix instead of quietly doing something lesser.
      expect(onNavigateMock).toHaveBeenCalledWith('setup', 'agent');
      expect(radarAgentScanMock).not.toHaveBeenCalled();
    });

    it('the no-queries guard still holds: there is nothing to research without a search', () => {
      configData = radarOn([]);
      renderPanel();
      expect(screen.getByRole('button', { name: /scan now/i })).toBeDisabled();
    });

    // L3: the false-"Scan failed" class. A start refusal carries a machine code, and the
    // panel must render THAT code's line - never the generic failure next to a running job.
    it('an in_flight (423) start refusal says an agent run is already going, not "Scan failed"', async () => {
      const user = userEvent.setup();
      radarAgentScanMock.mockRejectedValueOnce(Object.assign(new Error('HTTP 423'), { code: 'in_flight' }));
      renderPanel();
      await user.click(screen.getByRole('button', { name: /scan now/i }));
      expect(await screen.findByText(/an agent run is already going/i)).toBeInTheDocument();
      expect(screen.queryByText(/scan failed/i)).not.toBeInTheDocument();
    });

    it('a disabled (budget spent) start refusal names the budget, with the auto-rerun reassurance', async () => {
      const user = userEvent.setup();
      radarAgentScanMock.mockRejectedValueOnce(Object.assign(new Error('radar disabled'), { code: 'disabled' }));
      renderPanel();
      await user.click(screen.getByRole('button', { name: /scan now/i }));
      expect(await screen.findByText(/daily budget spent/i)).toBeInTheDocument();
      expect(screen.queryByText(/scan failed/i)).not.toBeInTheDocument();
    });

    it('a not_configured start refusal points at connecting the agent in Setup', async () => {
      const user = userEvent.setup();
      radarAgentScanMock.mockRejectedValueOnce(Object.assign(new Error('no agent'), { code: 'not_configured' }));
      renderPanel();
      await user.click(screen.getByRole('button', { name: /scan now/i }));
      expect(await screen.findByText(/no agent connected/i)).toBeInTheDocument();
      expect(screen.queryByText(/scan failed/i)).not.toBeInTheDocument();
    });
  });

  // THE JOB ROW: the element whose absence was the entire complaint ("WHAT HAPPENS WHEN I
  // CLICK SCAN NOW?"). One row, three states.
  describe('the job row', () => {
    const job = (over = {}) => ({ id: 'job-1', queryId: null, providerId: 'claude-code', startedAt: new Date().toISOString(), finishedAt: null, state: 'running', accepted: 0, dropped: 0, deduped: 0, exitCode: null, reason: null, tail: null, ...over });

    it('is ABSENT before anything has run (an empty card would be furniture)', () => {
      renderPanel();
      expect(screen.queryByRole('region', { name: /research job/i })).not.toBeInTheDocument();
    });

    it('running: shows a live elapsed count, so the operator can see it is actually working', () => {
      feedData.jobs = [job()];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/running for/i);
    });

    // WP4 (2026-07-17): live counts while running. radar_ingest tallies onto the running job,
    // so research says what it has found SO FAR; drafting names how many threads were picked.
    it('running: research shows the live found-count, drafting shows the picked-count', () => {
      feedData.jobs = [job({ accepted: 3 })];
      const { unmount } = renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/3 found so far/i);
      unmount();
      feedData.jobs = [job({ phase: 'drafting', accepted: 3, draftTargets: 2 })];
      renderPanel();
      const row = screen.getByRole('region', { name: /research job/i });
      expect(row.textContent).toMatch(/2 discussions picked/i);
      expect(row.textContent).not.toMatch(/found so far/i);
    });

    // The phase line names the REAL sources the server stamped on the job - "Researching
    // threads" read as Meta's Threads to the one operator it was written for.
    it('running: the research phase names the actual sources being searched, never "threads"', () => {
      feedData.jobs = [job({ sources: ['reddit', 'hackernews', 'mastodon'] })];
      renderPanel();
      const row = screen.getByRole('region', { name: /research job/i });
      expect(row.textContent).toMatch(/Searching Reddit, Hacker News, Mastodon/i);
      expect(row.textContent).not.toMatch(/threads/i);
    });

    it('running: a job from before the sources field falls back to a generic phrase, not a blank', () => {
      feedData.jobs = [job()];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/Searching your sources/i);
    });

    // THE TRANSCRIPT: the live line says what the child does RIGHT NOW; the full log sits
    // behind one disclosure and survives the job settling (read a run back afterwards).
    it('running: shows the latest activity line live, and the full transcript behind a disclosure', async () => {
      feedData.jobs = [job({
        activity: [
          { ts: new Date().toISOString(), kind: 'search', text: 'best social planner' },
          { ts: new Date().toISOString(), kind: 'fetch', text: 'reddit.com' },
        ],
      })];
      renderPanel();
      const row = screen.getByRole('region', { name: /research job/i });
      // Latest entry is the live line; the older one hides until the log is opened.
      expect(row.textContent).toMatch(/Reading reddit\.com/i);
      expect(row.textContent).not.toMatch(/best social planner/i);
      await userEvent.click(screen.getByRole('button', { name: /log \(2\)/i }));
      expect(row.textContent).toMatch(/best social planner/i);
    });

    it('done: the transcript is KEPT - a finished run can be read back', async () => {
      feedData.jobs = [job({
        state: 'done', finishedAt: new Date().toISOString(), accepted: 1,
        activity: [{ ts: new Date().toISOString(), kind: 'found', n: 1 }],
      })];
      renderPanel();
      await userEvent.click(screen.getByRole('button', { name: /log \(1\)/i }));
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/1 finding reported/i);
    });

    it('running: the scope names the saved search when one is scanned', () => {
      feedData.jobs = [job({ queryId: 'q1' })];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/Research: “scheduling”/);
    });

    it('running: offers Stop, because a job is spending the operator\'s subscription', async () => {
      const user = userEvent.setup();
      feedData.jobs = [job()];
      renderPanel();
      await user.click(screen.getByRole('button', { name: /^stop$/i }));
      await waitFor(() => expect(radarAgentStopMock).toHaveBeenCalled());
    });

    it('running: Scan now is disabled - one job per client, never a second spend', () => {
      feedData.jobs = [job()];
      renderPanel();
      expect(screen.getByRole('button', { name: /scanning|scan now/i })).toBeDisabled();
    });

    it('done: says what it found', () => {
      feedData.jobs = [job({ state: 'done', accepted: 4, dropped: 1, deduped: 2, finishedAt: new Date().toISOString() })];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/Reported 4/);
    });

    it('failed: gives the reason AND the agent\'s own words, never a shrug', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'agent_error', tail: 'Not logged in · Please run /login', finishedAt: new Date().toISOString() })];
      renderPanel();
      const row = screen.getByRole('region', { name: /research job/i });
      expect(row.textContent).toMatch(/could not finish/i);
      expect(row.textContent).toMatch(/Not logged in/);
    });

    // H4 (lane honesty): the agent's own words are READABLE - a native disclosure whose summary
    // carries the byline + the first ~120 characters, and whose open state shows all of it with
    // nothing clipped. A one-line truncate + tooltip hid the sentence that explained the run.
    // K2 helper: the row's text with the disclosure BODY removed - jsdom's textContent
    // includes a closed <details> body, so "on screen while closed" is asserted structurally:
    // the quote lives ONLY in the body paragraph, nowhere else in the row.
    const textOutsideNoteBody = (region) => {
      const details = region.querySelector('details');
      const bodyP = details ? [...details.children].find((el) => el.tagName === 'P') : null;
      return [...region.querySelectorAll('*')]
        .filter((n) => !bodyP || (n !== bodyP && !bodyP.contains(n) && !n.contains(bodyP)))
        .map((n) => n.textContent).join(' ');
    };
    const LONG_TAIL = "Three research agents are now running in the background covering German-speaking (CH/DACH), English-global, and French/Italian coach signals, plus a brand-mention check baked into each. I'll wait for their results before ingesting anything into Radar - I'll report back once they complete.";
    it('failed with a long note: the note is a disclosure, the full text readable once opened, the reason above it', async () => {
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'failed', reason: 'timeout', tail: LONG_TAIL, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      const details = region.querySelector('details');
      expect(details).not.toBeNull();
      expect(details.open).toBe(false);
      const summary = details.querySelector('summary');
      // K2: a cut-off run's closed note is ONE summary line - no excerpt, no quote on screen.
      expect(summary.textContent).toMatch(/agent's note, written before the run stopped/i);
      expect(summary.textContent).not.toMatch(/Three research agents/);
      expect(textOutsideNoteBody(region)).not.toMatch(/report back once they complete/);
      // Nothing in the row is truncated any more.
      expect(region.querySelector('.truncate')).toBeNull();
      await user.click(summary);
      expect(details.open).toBe(true);
      const full = [...details.querySelectorAll('p')].find((p) => /report back once they complete/.test(p.textContent));
      expect(full).toBeTruthy();
      expect(full.className).not.toMatch(/truncate|line-clamp/);
      // The reason line sits ABOVE the note in reading order.
      const reason = within(region).getByText(/ran too long/i);
      expect(reason.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a short note renders whole - no disclosure to open', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'exit', tail: 'segfault', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.querySelector('details')).toBeNull();
      expect(region.textContent).toMatch(/your agent's note: segfault/i);
    });

    // Raw-error sweep G2: t() returns the KEY itself for a missing string, so `t(...) || reason`
    // never fell back and an unknown reason printed "radar.agent.job.reason.<x>" on the row.
    it('an unknown failed reason reads as a plain sentence, never the raw key or code', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'brand_new_code', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).not.toMatch(/radar\.agent\.job\.reason|brand_new_code/);
      expect(within(region).getByText('It did not finish.')).toBeInTheDocument();
    });

    it('an unknown partial reason reads as the partial sentence, never the raw key', () => {
      feedData.jobs = [job({ state: 'done', partial: true, reason: 'brand_new_code', accepted: 2, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).not.toMatch(/radar\.agent\.job\.reason|brand_new_code/);
      expect(within(region).getByText('Some sources did not finish. Here is what landed.')).toBeInTheDocument();
    });

    it('an unknown reason on a plain done run says nothing rather than a raw key', () => {
      feedData.jobs = [job({ state: 'done', reason: 'brand_new_code', accepted: 2, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).not.toMatch(/radar\.agent\.job\.reason|brand_new_code/);
    });

    // J2 + K2 (fresh-eyes rounds 1 and 2, 2026-09-04): the agent's "now running ... I'll report
    // back" under a red failure read as a live promise - and with the excerpt on the closed row it
    // stayed on screen under a caption. On a CUT-OFF run (timeout / sleep / stopped) the closed
    // note is ONE muted summary line, "Agent's note, written before the run stopped", with the
    // toggle; the quote appears only when opened. That line is the whole attribution - no second
    // "Your agent's note:" byline. One disclosure control, closed by default.
    it('K2: a cut-off row shows one summary line and NO quote while closed; the quote appears on open', async () => {
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'failed', reason: 'timeout', tail: LONG_TAIL, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      const details = region.querySelector('details');
      expect(details.open).toBe(false);
      const summary = details.querySelector('summary');
      expect(summary.textContent).toMatch(/^Agent's note, written before the run stopped\s*Show all/);
      // Closed: none of the quote is in the rendered text - not the head, not the tail.
      const outside = textOutsideNoteBody(region);
      expect(outside).not.toMatch(/Three research agents/);
      expect(outside).not.toMatch(/report back once they complete/);
      expect([...details.children].find((el) => el.tagName === 'P').textContent).toMatch(/report back once they complete/);
      // ONE attribution line, never two: no "Your agent's note:" beside the summary.
      expect(region.textContent.match(/agent's note/gi)).toHaveLength(1);
      expect(region.textContent).not.toMatch(/your agent's note:/i);
      // The reason line before the note; ONE control - the summary, no chevron, no button.
      const reason = within(region).getByText(/ran too long/i);
      expect(reason.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(details.querySelector('summary svg')).toBeNull();
      expect(details.querySelectorAll('button, [role="button"]')).toHaveLength(0);
      await user.click(summary);
      expect(details.open).toBe(true);
      expect(summary.textContent).toMatch(/show less/i);
    });

    it('K2: a short note is still behind the disclosure on a cut-off row; a failure-detail tail keeps the byline', () => {
      // stopped: the tail predates the stop - closed, one line.
      feedData.jobs = [job({ state: 'failed', reason: 'stopped', tail: 'Starting the LinkedIn pass now.', finishedAt: new Date().toISOString() })];
      const first = renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.querySelector('details').open).toBe(false);
      expect(screen.getByText(/agent's note, written before the run stopped/i)).toBeInTheDocument();
      first.unmount();
      // exit: the tail IS the failure detail - it stays readable under the byline, no prefix.
      feedData.jobs = [job({ state: 'failed', reason: 'exit', tail: 'segfault', finishedAt: new Date().toISOString() })];
      const second = renderPanel();
      expect(screen.queryByText(/before the run stopped/i)).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/your agent's note: segfault/i);
      second.unmount();
      // done: the bare byline.
      feedData.jobs = [job({ state: 'done', accepted: 1, tail: 'All quiet this week.', finishedAt: new Date().toISOString() })];
      renderPanel();
      expect(screen.queryByText(/before the run stopped/i)).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/your agent's note: All quiet this week\./i);
    });

    it('K2: German summary line, Du-form surface, real umlauts, sentence case', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'timeout', tail: 'Alles läuft, ich melde mich gleich zurück.', finishedAt: new Date().toISOString() })];
      renderPanel({ locale: 'de-CH' });
      const region = screen.getByRole('region', { name: /Recherche/i });
      const summary = region.querySelector('details > summary');
      expect(summary.textContent).toMatch(/^Notiz des Agenten, geschrieben bevor der Lauf gestoppt wurde\s*Alles anzeigen/);
      expect(textOutsideNoteBody(region)).not.toMatch(/Alles läuft/);
    });

    // J5: the transcript disclosure is labelled by what it opens.
    it('J5: the transcript disclosure reads "Log (n)"', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'exit', finishedAt: new Date().toISOString(), activity: [{ ts: new Date().toISOString(), kind: 'phase', text: 'research' }] })];
      renderPanel();
      expect(screen.getByRole('button', { name: /^Log \(1\)$/ })).toBeInTheDocument();
    });

    it('on a German surface an English note is bylined as such - quoted, never pendpost\'s voice', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'timeout', tail: LONG_TAIL, finishedAt: new Date().toISOString() })];
      const { unmount } = renderPanel({ locale: 'de-CH' });
      // K2: on a cut-off row the ONE summary line carries the foreign tell.
      expect(screen.getByRole('region', { name: /Recherche/i }).textContent).toMatch(/Notiz des Agenten \(auf Englisch\), geschrieben bevor der Lauf gestoppt wurde/);
      unmount();
      feedData.jobs = [job({ state: 'failed', reason: 'limit', tail: "You've hit your weekly limit - resets 5am", finishedAt: new Date().toISOString() })];
      renderPanel({ locale: 'de-CH' });
      expect(screen.getByRole('region', { name: /Recherche/i }).textContent).toMatch(/Notiz deines Agenten \(auf Englisch\): You've hit/);
    });

    it('a done run\'s long verdict gets the same disclosure', async () => {
      const user = userEvent.setup();
      feedData.items = [];
      feedData.jobs = [job({ state: 'done', accepted: 0, tail: LONG_TAIL, finishedAt: new Date().toISOString() })];
      renderPanel();
      const last = document.querySelector('details');
      expect(last.querySelector('summary').textContent).toMatch(/your agent's note/i);
      await user.click(last.querySelector('summary'));
      expect(last.textContent).toMatch(/report back once they complete/);
      expect(screen.queryByText(/your agent researches/i)).not.toBeInTheDocument();
    });

    // C9 + J1 (lane honesty): the newest job row OWNS its failed run. The agent-only lanes whose
    // degrade rows carry this job's own reason ride the row's reason line (lanes + what
    // survived) and its ONE retry, labelled with the lane count and scoped to exactly those
    // lanes (radarAgentScan { sources }). The degrade card says nothing about them - one failed
    // run, narrated once, one retry. A job with no owned lane keeps "Scan again" over the whole set.
    describe('C9/J1: the job row owns its failed run - lanes on the reason line, one scoped retry', () => {
      // ONE clock per fixture. Ownership compares a lane's `at` against the job's `startedAt`
      // (Radar.jsx ownedByJob: at >= startedAt). Taking separate `new Date()` readings for the
      // lane stamps and for job()'s default startedAt let the clock tick 1 ms between them, so
      // the row intermittently disowned its own lanes. The job starts a minute before its lanes
      // are stamped - the real order (writes.mjs stamps rows as the job ends) - which also keeps
      // later `new Date()` overrides inside a test on the owned side of the boundary.
      const runStamps = () => {
        const end = Date.now();
        return { startedAt: new Date(end - 60_000).toISOString(), at: new Date(end).toISOString() };
      };
      const runFailure = (reason, over = {}) => {
        const { startedAt, at } = runStamps();
        configData.posting.radar.sources = { x: { scan: true }, youtube: { scan: true } };
        feedData.capabilities = { ...feedData.capabilities, x: { search: false, reply: false }, youtube: { search: false, reply: true } };
        feedData.sources = {
          x: { ok: false, error: reason, at },
          youtube: { ok: false, error: reason, at },
          hackernews: { ok: true, at },
        };
        feedData.jobs = [job({ state: 'failed', reason, sources: ['x', 'youtube', 'hackernews'], startedAt, finishedAt: at, ...over })];
      };
      // K1: the retry NAMES the lanes it will rescan, never a count.
      const retryOf = (region) => within(region).getByRole('button', { name: /^retry X, YouTube$/i });

      for (const reason of ['timeout', 'sleep', 'partial_timeout', 'exit', 'limit', 'agent_error', 'stopped', 'spawn_failed']) {
        it(`${reason}: the row names the lanes, the card is silent, the one retry passes exactly those lanes`, async () => {
          const user = userEvent.setup();
          runFailure(reason);
          renderPanel();
          const region = screen.getByRole('region', { name: /research job/i });
          // The reason line names the lanes and what survived - never the raw key.
          expect(region.textContent).toMatch(/on X, YouTube\.|for X, YouTube\./);
          expect(region.textContent).toMatch(/Nothing was kept from this run\./);
          expect(region.textContent).not.toMatch(/radar\.agent\.job/);
          // The degrade card carries NO line for these lanes (the row owns them).
          expect(screen.queryByText(/Agent research on/)).not.toBeInTheDocument();
          expect(screen.queryByRole('button', { name: /rescan only these sources/i })).not.toBeInTheDocument();
          // Exactly one retry control on the surface, labelled with the lane count.
          expect(screen.getAllByRole('button', { name: /^retry |scan again|rescan/i })).toHaveLength(1);
          await user.click(retryOf(region));
          expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: ['x', 'youtube'] });
        });
      }

      it('what survived is counted: accepted > 0 reads "{n} results from other sources were kept"', () => {
        runFailure('timeout', { accepted: 3 });
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        // K5: the reason line says WHOSE limit - the job's 15-minute cap.
        expect(region.textContent).toMatch(/Stopped at the 15-minute limit on X, YouTube\. 3 results from other sources were kept\./);
      });

      it('a promoted partial (done + partial_timeout) owns its lanes the same way, in the amber caveat', async () => {
        const user = userEvent.setup();
        runFailure('partial_timeout', { state: 'done', partial: true, accepted: 2 });
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(within(region).getByRole('status').textContent).toMatch(/Ran out of time on X, YouTube\. 2 results from other sources were kept\./);
        expect(screen.queryByText(/Agent research on/)).not.toBeInTheDocument();
        await user.click(retryOf(region));
        expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: ['x', 'youtube'] });
      });

      it('one owned lane: the retry names that one lane', async () => {
        const user = userEvent.setup();
        runFailure('timeout');
        feedData.sources = { x: { ok: false, error: 'timeout', at: new Date().toISOString() }, hackernews: { ok: true } };
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        await user.click(within(region).getByRole('button', { name: /^retry X$/i }));
        expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: ['x'] });
      });

      // K1: at five or more lanes the label names the first three and counts the rest.
      const fiveLanes = ['x', 'youtube', 'linkedin', 'instagram', 'quora'];
      const runFiveLaneTimeout = () => {
        const { startedAt, at } = runStamps();
        configData.posting.radar.sources = Object.fromEntries(fiveLanes.map((id) => [id, { scan: true }]));
        feedData.capabilities = { ...feedData.capabilities, ...Object.fromEntries(fiveLanes.map((id) => [id, { search: false, reply: false }])) };
        feedData.sources = Object.fromEntries(fiveLanes.map((id) => [id, { ok: false, error: 'timeout', at }]));
        feedData.jobs = [job({ state: 'failed', reason: 'timeout', sources: fiveLanes, startedAt, finishedAt: at })];
      };
      it('K1: five owned lanes read "Retry X, YouTube, LinkedIn and 2 more" and pass all five', async () => {
        const user = userEvent.setup();
        runFiveLaneTimeout();
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        await user.click(within(region).getByRole('button', { name: /^retry X, YouTube, LinkedIn and 2 more$/i }));
        expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: fiveLanes });
      });

      it('K1: German five-lane label - "X, YouTube, LinkedIn und 2 weitere erneut scannen"', () => {
        runFiveLaneTimeout();
        renderPanel({ locale: 'de-CH' });
        const region = screen.getByRole('region', { name: /Recherche/i });
        expect(within(region).getByRole('button', { name: /^X, YouTube, LinkedIn und 2 weitere erneut scannen$/ })).toBeInTheDocument();
      });

      // K1: the retry is the house SECONDARY BUTTON (BTN_QUIET ring, 44px tall), right-aligned
      // in the header line's action slot beside the quiet "Log (n)" link - not an inline text
      // link at the foot of the row.
      it('K1: the retry is the secondary button primitive in the action slot, with Log as the quiet link to its left', () => {
        runFailure('timeout', { activity: [{ ts: new Date().toISOString(), kind: 'phase', text: 'research' }] });
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        const retry = retryOf(region);
        expect(retry.tagName).toBe('BUTTON');
        expect(retry.className).toMatch(/ring-1/);
        expect(retry.className).toMatch(/min-h-11/);
        expect(retry.className).not.toMatch(/underline/);
        const log = within(region).getByRole('button', { name: /^Log \(1\)$/ });
        expect(log.parentElement).toBe(retry.parentElement);
        expect(log.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(retry.parentElement.className).toMatch(/ml-auto/);
        // The slot sits in the header line, not under the note.
        expect(retry.closest('div')).toBe(region.firstElementChild);
      });

      // K4 + oneNoun: the whole-set title is "Scan" beside its timestamp; the row uses ONE noun
      // for the lanes ("sources"), never "searches" or "lanes".
      it('K4: the row reads "Scan · failed ..." and carries one noun for the lanes', () => {
        runFailure('timeout', { tail: LONG_TAIL, activity: [{ ts: new Date().toISOString(), kind: 'phase', text: 'research' }] });
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(region.textContent).toMatch(/^Scan·failed/);
        expect(region.textContent).not.toMatch(/Research: all/);
        expect(region.textContent).not.toMatch(/searches|lanes/i);
      });

      it('rows with no stamp at all (writes.mjs before R5) still belong to the newest job', () => {
        runFailure('timeout');
        feedData.sources = { x: { ok: false, error: 'timeout' }, youtube: { ok: false, error: 'timeout' } };
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(region.textContent).toMatch(/Stopped at the 15-minute limit on X, YouTube\./);
        expect(screen.queryByText(/Agent research on/)).not.toBeInTheDocument();
        expect(retryOf(region)).toBeInTheDocument();
      });

      it('a group from an OLDER run (stamped before this job started) stays on the card, muted - the row does not claim it', () => {
        runFailure('timeout');
        const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
        feedData.sources = { x: { ok: false, error: 'timeout', at: old }, youtube: { ok: false, error: 'timeout', at: old }, hackernews: { ok: true } };
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(region.textContent).toMatch(/It ran too long and was stopped\./);
        expect(within(region).getByRole('button', { name: /scan again/i })).toBeInTheDocument();
        const card = screen.getByRole('status', { name: '' });
        expect(card.textContent).toMatch(/Agent research on X, YouTube: last tried 3 days ago/);
        expect(within(card).getByRole('button', { name: /rescan only these sources/i })).toBeInTheDocument();
      });

      it('a group with a DIFFERENT reason than the job stays on the card; the row keeps the whole-set retry', () => {
        runFailure('exit');
        feedData.sources = { x: { ok: false, error: 'timeout', at: new Date().toISOString() }, hackernews: { ok: true } };
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(region.textContent).toMatch(/Your agent quit unexpectedly\./);
        expect(within(region).getByRole('button', { name: /scan again/i })).toBeInTheDocument();
        expect(screen.getByText(/Agent research on X: time limit reached/)).toBeInTheDocument();
      });

      it('a timeout with no failed agent-only row left retries the whole set as "Scan again"', async () => {
        const user = userEvent.setup();
        runFailure('timeout');
        feedData.sources = { hackernews: { ok: true, at: new Date().toISOString() } };
        renderPanel();
        const region = screen.getByRole('region', { name: /research job/i });
        expect(region.textContent).toMatch(/It ran too long and was stopped\./);
        await user.click(within(region).getByRole('button', { name: /scan again/i }));
        expect(radarAgentScanMock).toHaveBeenCalledWith({});
      });

      it('German: the lanes line, the kept line and the retry label all read in Du-form with real umlauts', () => {
        runFailure('timeout');
        renderPanel({ locale: 'de-CH' });
        const region = screen.getByRole('region', { name: /Recherche/i });
        expect(region.textContent).toMatch(/Beim 15-Minuten-Limit gestoppt auf X, YouTube\. Aus diesem Lauf blieb nichts erhalten\./);
        expect(within(region).getByRole('button', { name: /^X, YouTube erneut scannen$/ })).toBeInTheDocument();
      });
    });

    it('failed on a missing credential: links to the card that fixes it', async () => {
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'failed', reason: 'no_credential', tail: 'no credential stored', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      await user.click(within(region).getByRole('button', { name: /connect your agent/i }));
      expect(onNavigateMock).toHaveBeenCalledWith('setup', 'agent');
      // A retry cannot mint a token - setup failures get the Setup link INSTEAD of retry.
      expect(within(region).queryByRole('button', { name: /scan again/i })).not.toBeInTheDocument();
    });

    it('failed on a usage limit: names the real cause, quotes the CLI labeled, offers retry', async () => {
      // The 9-days-on-screen bug: a weekly-limit refusal read "your agent quit unexpectedly"
      // over bare English CLI text with nothing clickable. reason:limit now has its own
      // message, the tail is labeled as the agent's own words, and retry is on the strip.
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'failed', reason: 'limit', tail: "You've hit your weekly limit - resets 5am (Europe/Zurich)", finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/hit its usage limit/i);
      expect(region.textContent).toMatch(/your agent's note/i);
      expect(region.textContent).toMatch(/resets 5am/);
      await user.click(within(region).getByRole('button', { name: /scan again/i }));
      expect(radarAgentScanMock).toHaveBeenCalled();
    });

    it('failed on a crash: the generic exit also offers retry on the strip itself', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'exit', tail: 'segfault', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(within(region).getByRole('button', { name: /scan again/i })).toBeEnabled();
      // The failed tail carries the agent-note label too - quoted, never pendpost's voice.
      expect(region.textContent).toMatch(/your agent's note/i);
    });

    it('failed on declined (agent rejected every candidate): humanized line + retry, never the raw key', async () => {
      // B10: reason:declined had no locale key, so the row rendered "radar.agent.job.reason.declined".
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'failed', reason: 'declined', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/declined every candidate/i);
      expect(region.textContent).not.toMatch(/radar\.agent\.job\.reason/);
      await user.click(within(region).getByRole('button', { name: /scan again/i }));
      expect(radarAgentScanMock).toHaveBeenCalled();
    });

    it('failed on stale (app restarted mid-run): a rescan is the recovery, so retry is offered', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'stale', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/restarted mid-run/i);
      expect(within(region).getByRole('button', { name: /scan again/i })).toBeEnabled();
    });

    it('done with draftSkipped no_campaign: quiet note + Create-campaign action to the planner', async () => {
      // B9: research succeeded, drafting skipped because no active campaign exists. The row
      // says so in the amber caveat voice and offers the one move that fixes it - the same
      // planner seam the inline reply editor's no-campaign link uses (no dead ends).
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'done', accepted: 2, draftSkipped: 'no_campaign', finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/no active campaign, drafts skipped/i);
      await user.click(within(region).getByRole('button', { name: /create campaign/i }));
      expect(onNavigateMock).toHaveBeenCalledWith('planner');
    });

    it('done with reason no_results: the zero-ingest run is labelled amber (never red) and retries', async () => {
      // A8/B6: a clean run whose child never ingested anything used to read as a plain
      // "done, 0" shrug. It now carries reason:no_results - the quiet caveat + Scan again.
      const user = userEvent.setup();
      feedData.jobs = [job({ state: 'done', reason: 'no_results', ingestCalls: 0, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/nothing came back/i);
      expect(region.textContent).not.toMatch(/radar\.agent\.job\.reason/);
      // Amber caveat, not the red failure slot: nothing failed on this row.
      expect(within(region).getByRole('status').textContent).toMatch(/nothing came back/i);
      await user.click(within(region).getByRole('button', { name: /scan again/i }));
      expect(radarAgentScanMock).toHaveBeenCalled();
    });

    it('done with draftRefusals: the tally carries a humanized refusal suffix, codes only in the tooltip', () => {
      // B11: per-reply refusals fold into the done line as one number; the machine codes
      // never render bare on the row.
      feedData.jobs = [job({ state: 'done', accepted: 3, draftRefusals: { below_threshold: 2, fence: 1 }, finishedAt: new Date().toISOString() })];
      renderPanel();
      const region = screen.getByRole('region', { name: /research job/i });
      expect(region.textContent).toMatch(/3 replies declined/i);
      expect(region.textContent).not.toMatch(/below_threshold/);
    });

    it('done with a malformed draftRefusals shape renders no refusal suffix (defensive)', () => {
      feedData.jobs = [job({ state: 'done', accepted: 1, draftRefusals: { below_threshold: 'lots', fence: null }, finishedAt: new Date().toISOString() })];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).not.toMatch(/declined/i);
    });

    it('stopped: the job is failed/stopped and the feed KEEPS what was already ingested', () => {
      feedData.jobs = [job({ state: 'failed', reason: 'stopped', accepted: 3, finishedAt: new Date().toISOString() })];
      renderPanel();
      expect(screen.getByRole('region', { name: /research job/i }).textContent).toMatch(/you stopped it/i);
      // The signals it already found are still on screen - they were real findings.
      expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
    });
  });

  // Spec 40 §4: lastScan is stamped by BOTH the engine scan and radar_ingest
  // (writes.mjs), so it cannot tell the two apart. "Last scan" implied the engine
  // ran; "last result" is what we can actually back.
  describe('header honesty', () => {
    it('labels the timestamp as a RESULT, never as a scan we cannot attribute', () => {
      renderPanel();
      expect(screen.getByText(/last result/i)).toBeInTheDocument();
      expect(screen.queryByText(/last scan/i)).not.toBeInTheDocument();
    });

    // DELIBERATE OVERTURN (radar engagement engine, 2026-08-17): this block used to
    // assert the ABSENCE of any next-run copy. The spec 40 §4 rationale - "pendpost
    // cannot see the operator's LaunchAgents, so it never asserts a schedule exists" -
    // is obsolete: the scheduler owns the tick itself (lib/scheduler.mjs dailyRadarScan/
    // dailyAgentScan) and dailyAt is pendpost's own config, so the server CAN say when
    // the next scan fires and ships it as feed.nextScan. The surviving honesty rule is
    // conditional: a server that cannot say ships no nextScan, and no next-scan copy
    // renders.
    it('claims the next scan exactly when the server says so (feed.nextScan), never otherwise', () => {
      feedData.nextScan = {
        timezone: 'Europe/Zurich',
        dailyAt: '07:00',
        agent: { armed: true, at: '2026-08-18T05:00:00.000Z' },
        keyword: { armed: false, at: null },
      };
      renderPanel();
      expect(screen.getByText(/next scan/i)).toBeInTheDocument();
    });

    it('renders NO next-scan copy when the server ships no nextScan (older server honesty)', () => {
      delete feedData.nextScan;
      renderPanel();
      expect(screen.queryByText(/next (scheduled )?run|next scan/i)).not.toBeInTheDocument();
    });

    // A12/F2 budget honesty: with the agent's paid budget spent, the fragment SAYS so
    // instead of a bare clock - the payload (agent.budget/spent) already stated it, and
    // the surface must not be quieter than the data. The scan itself is never hidden.
    it('says the agent budget is spent when spent >= budget on the agent clock', () => {
      feedData.nextScan = {
        timezone: 'Europe/Zurich',
        dailyAt: '07:00',
        agent: { armed: true, at: '2026-08-19T05:00:00.000Z', budget: 1, spent: 2 },
        keyword: { armed: false, at: null },
      };
      renderPanel();
      expect(screen.getByText(/budget spent, next scan/i)).toBeInTheDocument();
    });

    // L7 (UI half, a): the run the budget just counted may still be RUNNING - the spent
    // phrase beside its own live job row is a contradiction, so it yields to the plain clock.
    it('suppresses the budget-spent phrasing while a radar job is running', () => {
      feedData.nextScan = {
        timezone: 'Europe/Zurich',
        dailyAt: '07:00',
        agent: { armed: true, at: '2026-08-19T05:00:00.000Z', budget: 1, spent: 1 },
        keyword: { armed: false, at: null },
      };
      feedData.jobs = [{ id: 'job-run', queryId: null, providerId: 'claude-code', startedAt: new Date().toISOString(), finishedAt: null, state: 'running', accepted: 0, dropped: 0, deduped: 0, exitCode: null, reason: null, tail: null }];
      renderPanel();
      expect(screen.queryByText(/budget spent/i)).not.toBeInTheDocument();
      expect(screen.getByText(/next scan/i)).toBeInTheDocument();
    });

    // L7 (UI half, b): when the spent phrase DOES show, it is the one quiet link to the
    // budget setting - the single move that changes the number.
    it('the budget-spent phrase deep-links to Radar settings', async () => {
      const user = userEvent.setup();
      feedData.nextScan = {
        timezone: 'Europe/Zurich',
        dailyAt: '07:00',
        agent: { armed: true, at: '2026-08-19T05:00:00.000Z', budget: 1, spent: 2 },
        keyword: { armed: false, at: null },
      };
      renderPanel();
      await user.click(screen.getByRole('button', { name: /budget spent, next scan/i }));
      expect(onPlaceMock).toHaveBeenCalledWith('gear');
    });

    it('keeps the plain next-scan copy while budget remains', () => {
      feedData.nextScan = {
        timezone: 'Europe/Zurich',
        dailyAt: '07:00',
        agent: { armed: true, at: '2026-08-19T05:00:00.000Z', budget: 1, spent: 0 },
        keyword: { armed: false, at: null },
      };
      renderPanel();
      expect(screen.getByText(/next scan/i)).toBeInTheDocument();
      expect(screen.queryByText(/budget spent/i)).not.toBeInTheDocument();
    });

    it('shows what the last scan produced from feed.lastProduced, and nothing without it', () => {
      feedData.lastProduced = { jobId: 'j1', finishedAt: '2026-08-17T05:04:00.000Z', state: 'done', drafted: 5, accepted: 8, autoPosted: 0 };
      const { unmount } = renderPanel();
      expect(screen.getByText(/5 drafts created/i)).toBeInTheDocument();
      unmount();
      delete feedData.lastProduced;
      renderPanel();
      expect(screen.queryByText(/drafts created/i)).not.toBeInTheDocument();
    });

    // Spec 40 §4: pendpost cannot see the operator's LaunchAgents, so it never asserts a
    // schedule exists. But once the operator SAYS they installed one (autoScan.enabled),
    // silence becomes information: a daily schedule with no result for days means it is
    // not running, and staying quiet about that is the failure mode this avoids.

  });

  // Spec 38 (UX): the empty state is agent-forward. Whatever the reason the feed is empty
  // (no source connected, OR the agent searched and found nothing), the honest next step is
  // the agent scan - never the engine-only "widen a query".
  // Spec 40 6.1: the empty state no longer carries its OWN copy of the handoff. The one
  // merged scan block above owns it, so the affordance appears exactly once on the page.

  // Finding 3 (correctness): the agent-only operator can run a scan that finds nothing, so no
  // source shows needs_scope - the empty state must STILL offer the agent handoff, not strand them.

  // Finding 2 (net-simplify): the scan handoff must not render twice on the zero-signal screen.
  // The always-on top-up handoff is gated on a non-empty feed; the empty state owns the zero case.

  // Dismiss is the first-class "Done" button. Owner ask (granular-filters round): Done is now a
  // SINGLE tap - no confirm guard - with forgiveness coming from an Undo toast instead. This
  // pins the one-tap flow: Done dismisses durably and invalidates on the first click.
  it('marking a signal Done dismisses it in one tap (durable) and invalidates the feed', async () => {
    const user = userEvent.setup();
    const { qc } = renderPanel();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const row = screen.getByText('high_intent').closest('li');
    // One tap, no confirm step in the way.
    await user.click(within(row).getByRole('button', { name: /done/i }));
    await waitFor(() => expect(radarTriageMock).toHaveBeenCalledTimes(1));
    // The trailing clientId scopes the write to a signal's own project in the all-projects
    // overview; single-client mode (this test) passes undefined and the write binds the active client.
    expect(radarTriageMock).toHaveBeenCalledWith('reddit', 'r1', 'dismiss', undefined);
    expect(spy).toHaveBeenCalledWith({ queryKey: ['radar'] });
  });

  // Relevance plan 1d: "Not relevant" left the overflow for a visible one-tap glyph next to Done
  // (hide + teach the scan, same one tap + Undo as Done); "More like this" records the example while
  // the row stays.
  it('"Not relevant" is a visible one-tap glyph: it dismisses with feedback and its Undo restores the row', async () => {
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    const less = within(row).getByRole('button', { name: /^not relevant$/i });
    // Glyph-only (the name is the aria-label, no visible text), the neutral tone (undoable feedback,
    // never the red of a loss), and the 44px hit area (TAP_TARGET's ::after box).
    expect(less.textContent).toBe('');
    expect(less.className).not.toMatch(/text-red/);
    for (const cls of TAP_TARGET.split(' ')) expect(less.className).toContain(cls);
    await user.click(less);
    await waitFor(() => expect(radarTriageMock).toHaveBeenCalledWith('reddit', 'r1', null, undefined, 'less'));
    const undo = await screen.findByRole('button', { name: /^undo$/i });
    expect(screen.getByText(/radar will skip threads like this/i)).toBeInTheDocument();
    await user.click(undo);
    await waitFor(() => expect(radarRestoreMock).toHaveBeenCalledTimes(1));
    expect(radarRestoreMock.mock.calls[0][0][0]).toMatchObject({ source: 'reddit', externalId: 'r1' });
  });

  it('"More like this" records the example without dismissing and confirms briefly', async () => {
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /more actions/i }));
    const items = within(row).getAllByRole('menuitem').map((el) => el.textContent);
    // Watch and More like this: "Not relevant" moved out to the row, so the menu has no dismiss
    // slot at all (net-simplify: one place per verb, no duplicate).
    expect(items).toEqual(['Keep for later', 'More like this']);
    await user.click(within(row).getByRole('menuitem', { name: /more like this/i }));
    await waitFor(() => expect(radarTriageMock).toHaveBeenCalledWith('reddit', 'r1', null, undefined, 'more'));
    expect(await screen.findByText(/radar will look for more threads like this/i)).toBeInTheDocument();
    expect(screen.getByText('high_intent')).toBeInTheDocument();
  });

  it('the query chip opens the search: keywords, Edit deep-links to its editor', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'q1' }, feedData.items[1]];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /found by your search: scheduling/i }));
    const pop = await screen.findByRole('dialog', { name: /found by your search: scheduling/i });
    expect(within(pop).getByText('schedule')).toBeInTheDocument();
    await user.click(within(pop).getByRole('button', { name: /^edit$/i }));
    expect(onNavigateMock).toHaveBeenCalledWith('settings', 'radar:q1');
  });

  it('the query chip deletes the search after a confirm and clears its signals', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'q1' }, { ...feedData.items[1], matchedQuery: 'q1', watched: true }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /found by your search: scheduling/i }));
    const pop = await screen.findByRole('dialog', { name: /found by your search: scheduling/i });
    await user.click(within(pop).getByRole('button', { name: /^remove$/i }));
    const dialog = await screen.findByRole('dialog', { name: /remove this search/i });
    expect(saveConfigMock).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: /^remove$/i }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(saveConfigMock.mock.calls[0][1].posting.radar.queries).toEqual([]);
    // The watched row is pinned on purpose and stays; the other q1 row leaves with its search.
    await waitFor(() => expect(radarTriageBulkMock).toHaveBeenCalledWith([{ source: 'reddit', externalId: 'r1' }], 'dismiss'));
  });

  it('a signal of a deleted search shows the raw id with no actions', () => {
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'gone_query' }, feedData.items[1]];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText('gone_query')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /found by your search/i })).not.toBeInTheDocument();
  });

  // R4 (round 10): a card carries exactly ONE text button, its primary. "Erledigt"/"Done",
  // "Bearbeiten", "Auf {platform} öffnen" and the other secondaries are glyphs in the ONE
  // icon-button recipe (BTN_ICON: a filled 28px square, never a bare ghost glyph), each named by
  // its aria-label and the same words in its Tip, with the 44px hit box.
  it('"Done", "Not relevant" and the overflow share the icon-button recipe and keep their names', () => {
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    for (const name of [/^done$/i, /^not relevant$/i, /more actions/i]) {
      const btn = within(row).getByRole('button', { name });
      expect(btn.className).toMatch(/\bh-7\b/);
      expect(btn.className).toMatch(/rounded-xl/);
      for (const c of TAP_TARGET.split(/\s+/)) expect(btn).toHaveClass(c);
    }
  });

  it('exactly one text button per card: the primary; Open on {platform} beside it is a named glyph', () => {
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    // The reply-capable, undrafted row: "Draft reply" is the one primary with words.
    expect(within(row).getByRole('button', { name: /^draft reply$/i })).toHaveTextContent(/draft reply/i);
    const open = within(row).getByRole('link', { name: /^open on reddit$/i });
    expect(open).toHaveTextContent('');
    expect(open.className).toMatch(/\bh-7\b/);
    expect(within(row).getByRole('button', { name: /^done$/i })).toHaveTextContent('');
  });

  it('a reply-incapable source (Hacker News) leads with Open, never a reply control (spec 33)', async () => {
    renderPanel();
    // The low-intent HN row is demoted into the collapsed older group; expand it to reach the row.
    // HN (reply:false) offers no draft/queue; its primary is the Open pill. Reddit (reply:true) drafts.
    const hnRow = screen.getByText('low_intent').closest('li');
    expect(within(hnRow).queryByRole('button', { name: /draft reply/i })).not.toBeInTheDocument();
    expect(within(hnRow).getByRole('link', { name: /open on hacker news/i })).toBeInTheDocument();
    const redditRow = screen.getByText('high_intent').closest('li');
    expect(within(redditRow).getByRole('button', { name: /draft reply/i })).toBeInTheDocument();
  });

  // The copy path (north star): an HN signal carrying a scan-drafted copy suggestion renders the
  // suggested-reply block and ONE primary that copies the text and opens the thread. No approve,
  // no reply editor, no second Open pill.
  it('an HN signal with a copy draft leads with "Copy reply & open thread" (copies + opens)', async () => {
    feedData.items = [{
      source: 'hackernews', externalId: 'h2', url: 'https://mock.hn/2', author: 'pain_point',
      community: 'news.ycombinator.com', text: 'every scheduler I tried is overpriced or unusable',
      ts: new Date().toISOString(), intentScore: 70, scoredBy: 'agent', reason: 'open pain point',
      draft: { text: 'We hit the same wall; happy to share what worked.', mode: 'copy', ts: new Date().toISOString() },
    }];
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const user = userEvent.setup();
    // AFTER userEvent.setup(): it installs its own clipboard stub; ours must win the seat.
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel();
    const row = screen.getByText('pain_point').closest('li');
    // The suggested-reply block renders the copy draft like any other draft.
    expect(within(row).getByText(/suggested reply/i)).toBeInTheDocument();
    // One primary: copy + open. No approve, no draft editor, no separate Open pill.
    const primary = within(row).getByRole('button', { name: /copy reply & open thread/i });
    expect(within(row).queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /draft reply/i })).not.toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: /open on hacker news/i })).not.toBeInTheDocument();
    await user.click(primary);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('We hit the same wall; happy to share what worked.'));
    expect(openSpy).toHaveBeenCalledWith('https://mock.hn/2', '_blank', 'noopener');
    // The transient copied state is announced in words, not colour.
    expect(within(row).getByRole('button', { name: /copied/i })).toBeInTheDocument();
    openSpy.mockRestore();
  });

  // R5 piece 2: after Copy & open, the row reveals a "Posted" control (with an optional link
  // paste) that records the durable copy-posted marker - the copy loop's close.
  it('after Copy & open, marking Posted records the copy-posted marker', async () => {
    feedData.items = [{
      source: 'hackernews', externalId: 'h2', url: 'https://mock.hn/2', author: 'pain_point',
      community: 'news.ycombinator.com', text: 'every scheduler I tried is overpriced or unusable',
      ts: new Date().toISOString(), intentScore: 70, scoredBy: 'agent', reason: 'open pain point',
      draft: { text: 'We hit the same wall; happy to share what worked.', mode: 'copy', ts: new Date().toISOString() },
    }];
    vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('pain_point').closest('li');
    // No "Posted" control before the operator has taken the text to the thread.
    expect(within(row).queryByRole('button', { name: /^posted$/i })).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /copy reply & open thread/i }));
    const postedBtn = await within(row).findByRole('button', { name: /^posted$/i });
    await user.type(within(row).getByLabelText(/link to the published post/i), 'https://news.ycombinator.com/item?id=42');
    await user.click(postedBtn);
    await waitFor(() => expect(radarMarkCopyPostedMock).toHaveBeenCalledWith('hackernews', 'h2', 'https://news.ycombinator.com/item?id=42', undefined));
  });

  // F3: an invalid pasted link is refused CLIENT-side with the localized message - the
  // raw English engine string ("postedUrl must be an absolute http(s) URL") never
  // renders - and the typed value survives, resubmittable.
  it('an invalid pasted link on the copy path shows the localized error and never calls the server', async () => {
    feedData.items = [{
      source: 'hackernews', externalId: 'h2', url: 'https://mock.hn/2', author: 'pain_point',
      community: 'news.ycombinator.com', text: 'every scheduler I tried is overpriced or unusable',
      ts: new Date().toISOString(), intentScore: 70, scoredBy: 'agent', reason: 'open pain point',
      draft: { text: 'We hit the same wall; happy to share what worked.', mode: 'copy', ts: new Date().toISOString() },
    }];
    vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('pain_point').closest('li');
    await user.click(within(row).getByRole('button', { name: /copy reply & open thread/i }));
    const input = await within(row).findByLabelText(/link to the published post/i);
    await user.type(input, 'news.ycombinator.com/item?id=42');
    await user.click(within(row).getByRole('button', { name: /^posted$/i }));
    expect(within(row).getByText('Invalid link. Please paste the address of the published post.')).toBeInTheDocument();
    expect(radarMarkCopyPostedMock).not.toHaveBeenCalled();
    expect(input).toHaveValue('news.ycombinator.com/item?id=42');
  });

  // R5 piece 2: a signal already carrying the copyPosted marker collapses to the confirmation
  // pill and counts as done (the isAnswered fix - a copy draft is answered only when posted). Direction
  // C: a thread WE answered (not one where the author replied back) folds into the "done" facet.
  it('a copy-posted signal shows the Posted pill and counts as done', async () => {
    feedData.items = [{
      source: 'hackernews', externalId: 'h2', url: 'https://mock.hn/2', author: 'pain_point',
      community: 'news.ycombinator.com', text: 'every scheduler I tried is overpriced or unusable',
      ts: new Date().toISOString(), intentScore: 70, scoredBy: 'agent', reason: 'open pain point',
      draft: { text: 'We hit the same wall; happy to share what worked.', mode: 'copy', ts: new Date().toISOString() },
      copyPosted: { postedUrl: 'https://news.ycombinator.com/item?id=42', at: new Date().toISOString() },
    }];
    renderPanel();
    const row = screen.getByText('pain_point').closest('li');
    // The confirmation pill (a link, since we have a url) replaces the copy button.
    expect(within(row).getByRole('link', { name: /^posted$/i })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /copy reply & open thread/i })).not.toBeInTheDocument();
  });

  // Spec 50 P5a coherence fix: once "Respond for me" holds a live row for a signal, the copy
  // path is not the owner's job any more. The hint that tells them to go and paste the answer
  // by hand would be flatly untrue, and "Draft reply" would be a second hand on the same
  // thread - so both stand down and opening the thread is the row's one primary again.
  it('hides the copy-by-hand hint while the engage policy handles the row', async () => {
    const base = {
      source: 'hackernews', externalId: 'h3', url: 'https://mock.hn/3', author: 'waiting_person',
      community: 'news.ycombinator.com', text: 'is there anything that posts for me?',
      ts: new Date().toISOString(), intentScore: 72, scoredBy: 'agent',
    };
    // Hacker News is a COPY lane: no reply API, so the answer is pasted by hand.
    feedData.capabilities = { ...feedData.capabilities, hackernews: { reply: false, search: true, copyDraft: true } };
    // Without an engage row: the copy lane says, correctly, that this one is on the owner.
    feedData.items = [base];
    const { unmount } = renderPanel();
    expect(screen.getByText(/Reply by hand on/)).toBeInTheDocument();
    unmount();

    // With one: the policy owns it, so the hint is gone.
    feedData.items = [{ ...base, engage: { actionId: 'a3', status: 'queued', waitingOn: null, kinds: ['reply'], releaseAt: new Date(Date.now() + 3_600_000).toISOString(), result: {}, dryRun: false, rung: null, askId: null } }];
    renderPanel();
    expect(screen.queryByText(/Reply by hand on/)).not.toBeInTheDocument();
  });

  // And the row it GAVE UP on hands the work back: a failed row is exactly the case where a
  // human move is the right offer again, so the hint returns rather than leaving a dead end.
  it('gives the copy-by-hand hint back when the policy failed on the row', () => {
    feedData.capabilities = { ...feedData.capabilities, hackernews: { reply: false, search: true, copyDraft: true } };
    feedData.items = [{
      source: 'hackernews', externalId: 'h4', url: 'https://mock.hn/4', author: 'handed_back',
      community: 'news.ycombinator.com', text: 'anything that posts for me?',
      ts: new Date().toISOString(), intentScore: 72, scoredBy: 'agent',
      engage: { actionId: 'a4', status: 'failed', waitingOn: null, kinds: ['reply'], releaseAt: null, result: {}, dryRun: false, rung: 'L4', askId: 'ask-4' },
    }];
    renderPanel();
    expect(screen.getByText(/Reply by hand on/)).toBeInTheDocument();
  });

  // WP3 (2026-07-17): the card overview. The agent's WHY is folded behind the Bot glyph
  // (tooltip), the quote clamps until expanded, and the expanded card offers "Answer as a
  // post" - a composer pre-fill, never an auto-created post.
  it('the agent reason is behind the Bot glyph, not inline; expanding reveals "Answer as a post"', async () => {
    feedData.items = [{
      source: 'reddit', externalId: 'r9', url: 'https://mock.reddit/9', author: 'asker',
      community: 'r/tools', text: 'first line of the question\nsecond line\nthird line\nfourth line',
      ts: new Date().toISOString(), intentScore: 75, scoredBy: 'agent', reason: 'asking for exactly this',
    }];
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('asker').closest('li');
    // The WHY is not body text any more; it survives as the glyph's accessible (sr-only) name.
    expect(within(row).queryByText('asking for exactly this')).toBeNull();
    expect(within(row).getByText(/why the agent picked this: asking for exactly this/i)).toBeInTheDocument();
    // Collapsed: no "Answer as a post" yet (the collapsed card keeps its one primary).
    expect(within(row).queryByRole('button', { name: /answer as a post/i })).not.toBeInTheDocument();
    // Expand via the chevron (the keyboard-reachable control).
    await user.click(within(row).getByRole('button', { name: /show everything/i }));
    expect(within(row).getByRole('button', { name: /collapse/i })).toBeInTheDocument();
    const asPost = within(row).getByRole('button', { name: /answer as a post/i });
    await user.click(asPost);
    expect(onNewPostMock).toHaveBeenCalledTimes(1);
    const seed = onNewPostMock.mock.calls[0][0];
    expect(seed.type).toBe('text');
    expect(seed.caption).toContain('"first line of the question"');
    expect(seed.caption).toContain('https://mock.reddit/9');
  });

  // The whole-feature kill-switch ("Turn off Radar") lives in the panel-level overflow menu
  // (PanelMenu) at feature altitude. The per-query Off segment moved to Settings/RadarSearches
  // (ScanScheduleControl) along with the rest of the query editor, so only the global toggle is
  // tested here. It writes the FEATURE flag (radar.enabled:false), never a query's own enabled.
  it('the global "Turn off Radar" lives in the panel overflow and writes radar.enabled:false', async () => {
    const user = userEvent.setup();
    renderPanel();
    // Open the panel-level overflow (the header's MoreHorizontal), then the kill-switch item.
    const headerCluster = screen.getByRole('button', { name: /scan now/i }).parentElement;
    await user.click(within(headerCluster).getByRole('button', { name: /more actions/i }));
    const globalOff = screen.getByRole('menuitem', { name: /turn off radar/i });
    await user.click(globalOff);
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    // Writes the FEATURE flag (radar.enabled:false), leaving the query's own enabled untouched.
    expect(saveConfigMock.mock.calls[0][1].posting.radar.enabled).toBe(false);
    expect(saveConfigMock.mock.calls[0][1].posting.radar.queries.find((q) => q.id === 'q1').enabled).not.toBe(false);
  });

  // S7.3 (radar-reliability 2026-08-31): a polluted GEO state (footprint seeded with another
  // brand's rows) is STATE, not config - the only recovery is the owner-gated reset, and it
  // must be reachable from the Studio. It rides the SAME panel overflow as the kill-switch and
  // asks first through the shared confirm dialog (a question + explicit yes/cancel), never a
  // bare destructive click and never window.confirm.
  it('Reset GEO lives in the panel overflow, asks first, then calls the reset helper and says what it did', async () => {
    const user = userEvent.setup();
    renderPanel();
    const headerCluster = screen.getByRole('button', { name: /scan now/i }).parentElement;
    await user.click(within(headerCluster).getByRole('button', { name: /more actions/i }));
    // First press ASKS - nothing is reset yet.
    await user.click(screen.getByRole('menuitem', { name: /reset ai visibility/i }));
    expect(radarGeoResetMock).not.toHaveBeenCalled();
    expect(await screen.findByText(/really clear the ai-visibility history\?/i)).toBeInTheDocument();
    // The explicit yes commits, exactly once...
    await user.click(screen.getByRole('button', { name: /^reset$/i }));
    await waitFor(() => expect(radarGeoResetMock).toHaveBeenCalledTimes(1));
    // ...and the quiet receipt line reports the counts dropped (2 footprint + 1 backlog + 1 dismissed).
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/ai visibility reset, 4 entries removed/i));
  });

  it('cancelling the GEO reset confirm resets nothing', async () => {
    const user = userEvent.setup();
    renderPanel();
    const headerCluster = screen.getByRole('button', { name: /scan now/i }).parentElement;
    await user.click(within(headerCluster).getByRole('button', { name: /more actions/i }));
    await user.click(screen.getByRole('menuitem', { name: /reset ai visibility/i }));
    await user.click(await screen.findByRole('button', { name: /cancel/i }));
    expect(radarGeoResetMock).not.toHaveBeenCalled();
    // The dialog is gone and nothing lingers armed: the entry asks again from scratch.
    await waitFor(() => expect(screen.queryByText(/really clear the ai-visibility history\?/i)).not.toBeInTheDocument());
  });

  it('with NO GEO state the overflow carries no reset entry - a menu item that resets nothing never renders', async () => {
    const user = userEvent.setup();
    feedData.geo = { comparisonBacklog: [], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: [] };
    renderPanel();
    const headerCluster = screen.getByRole('button', { name: /scan now/i }).parentElement;
    await user.click(within(headerCluster).getByRole('button', { name: /more actions/i }));
    expect(screen.queryByRole('menuitem', { name: /reset ai visibility/i })).not.toBeInTheDocument();
    // The kill-switch still renders: the menu itself is alive, only the dead entry is gone.
    expect(screen.getByRole('menuitem', { name: /turn off radar/i })).toBeInTheDocument();
  });

  it('W3b: the no-queries guard still disables Scan now for a CREDENTIALED project', () => {
    // The engine control is credential-gated now, but where it DOES render the
    // original query guard must still hold - scanning nothing is not a scan.
    configData = radarOn([]);
    accountsData = { reddit: { authenticated: true }, mastodon: { authenticated: false } };
    feedData = { ok: true, enabled: true, lastScan: null, items: [] };
    renderPanel();
    expect(screen.getByRole('button', { name: /scan now/i })).toBeDisabled();
  });

  // The campaign picker used to be a bare dropdown with only an sr-only label: on screen it was
  // a box showing a campaign name and nothing saying what it selected. The label is visible now.
  it('the reply drawer campaign picker carries a VISIBLE label, not just an sr-only one', async () => {
    const user = userEvent.setup();
    renderPanel();
    const redditRow = screen.getByText('high_intent').closest('li');
    await user.click(within(redditRow).getByRole('button', { name: /draft reply/i }));
    const select = within(redditRow).getByRole('combobox', { name: /campaign/i });
    const label = within(redditRow).getByText('Campaign');
    // A real label element, on screen (not the sr-only visually-hidden treatment).
    expect(label).toBeInTheDocument();
    expect(label.className).not.toMatch(/sr-only/);
    expect(select).toBeInTheDocument();
  });

  // No campaign yet is routine first-run setup, not a failure. The drawer must (a) not raise an
  // amber alarm over it and (b) not dead-end: it offers the fix as an actionable link to the
  // planner (where the empty workspace shows the create-a-campaign form), mirroring the GEO
  // backlog's "connect a blog" affordance rather than only describing what to do.
  it('with no campaign the reply drawer offers a muted link to create one, not an amber dead end', async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="en">
          <TooltipProvider>
            <ConfirmProvider>
              <Radar active campaigns={[]} onNavigate={onNavigateMock} />
            </ConfirmProvider>
          </TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    const redditRow = screen.getByText('high_intent').closest('li');
    await user.click(within(redditRow).getByRole('button', { name: /draft reply/i }));
    // The affordance is an actionable BUTTON, not inert amber text, and it is muted (no amber).
    const createLink = within(redditRow).getByRole('button', { name: /create a campaign/i });
    expect(createLink.className).not.toMatch(/amber/);
    await user.click(createLink);
    expect(onNavigateMock).toHaveBeenCalledWith('planner');
  });

  it('queues an approval-gated reply on a reply-capable row -> pending pill (spec 34)', async () => {
    const user = userEvent.setup();
    const { qc } = renderPanel();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const redditRow = screen.getByText('high_intent').closest('li');
    // Open the draft, type a reply, queue it.
    await user.click(within(redditRow).getByRole('button', { name: /draft reply/i }));
    expect(within(redditRow).getByText(/never posts on its own/i)).toBeInTheDocument(); // the human-only explainer
    await user.type(within(redditRow).getByRole('textbox'), 'happy to help - here is how we handle that');
    await user.click(within(redditRow).getByRole('button', { name: /^queue reply$/i }));
    await waitFor(() => expect(radarQueueReplyMock).toHaveBeenCalledTimes(1));
    expect(radarQueueReplyMock).toHaveBeenCalledWith(expect.objectContaining({ campaign: 'c1', source: 'reddit', externalId: 'r1', text: 'happy to help - here is how we handle that' }));
    // The queued reply refreshes the planner + feed, and the row now offers Approve & post
    // (the draft is pending a distinct approver - the merged status, not a separate pill).
    expect(spy).toHaveBeenCalledWith({ queryKey: ['plans'] });
    await waitFor(() => expect(within(redditRow).getByRole('button', { name: /approve & post/i })).toBeInTheDocument());
  });

  // F3: the below_threshold refusal maps by its stable CODE to a localized template
  // carrying both numbers (the signal's own agent score + the owner's drafting
  // threshold) - the raw English engine prose never leads, and the typed text survives.
  it('a below_threshold refusal renders localized with both numbers and keeps the typed text', async () => {
    const user = userEvent.setup();
    configData.posting.radar.drafting = { minScore: 40, maxPerRun: 20 };
    feedData.items = [{ ...feedData.items[0], intentScore: 35, scoredBy: 'agent' }];
    radarQueueReplyMock.mockRejectedValueOnce(Object.assign(
      new Error('this signal scored 35, below the drafting threshold 40 (posting.radar.drafting.minScore) - skip it, do not retry'),
      { code: 'below_threshold' },
    ));
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /draft reply/i }));
    await user.type(within(row).getByRole('textbox'), 'my typed reply');
    await user.click(within(row).getByRole('button', { name: /^queue reply$/i }));
    const alert = await within(row).findByRole('alert');
    expect(alert).toHaveTextContent('Score 35 is below the drafting threshold 40, so no reply is queued.');
    expect(alert.textContent).not.toMatch(/skip it, do not retry/);
    expect(within(row).getByRole('textbox')).toHaveValue('my typed reply');
  });

  // Spec 42: the pill renders the approval the SERVER returned, never an assumption. Since spec 40
  // §6.7 an owner with auto-reply on for this lane gets `approved` back from this very call, and the
  // row used to hard-code amber "pending approval" over it - telling the operator a human would read
  // something that was already cleared to fire on the next tick. The one surface whose job is honesty
  // about autonomy must not be the one that guesses.
  it('a reply the owner\'s policy AUTO-APPROVED says so - it does not claim someone will read it', async () => {
    const user = userEvent.setup();
    queueApproval = 'approved';
    renderPanel();
    const redditRow = screen.getByText('high_intent').closest('li');
    await user.click(within(redditRow).getByRole('button', { name: /draft reply/i }));
    await user.type(within(redditRow).getByRole('textbox'), 'happy to help');
    await user.click(within(redditRow).getByRole('button', { name: /^queue reply$/i }));
    await waitFor(() => expect(within(redditRow).getByText(/approved, going out/i)).toBeInTheDocument());
    expect(within(redditRow).queryByText(/pending approval/i)).not.toBeInTheDocument();
  });

  // S3(a): the reply drawer offers an agent-draft-with-humanizer affordance (a per-thread
  // prompt) alongside the human textarea - drafting is the agent's job, humanized.

  // S3(b): once a queued reply is approved + posted, the signal shows a "Replied" link and no
  // longer offers a draft (finishes the previously-unused radar.reply.posted state).
  it('S3: a replied signal shows a Replied link and no Draft reply button', async () => {
    feedData.items = [{ ...feedData.items[0], replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1' }, repliedUrl: 'https://mock.reddit/1/reply' }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    const replied = within(row).getByRole('link', { name: /replied/i });
    expect(replied).toHaveAttribute('href', 'https://mock.reddit/1/reply');
    expect(within(row).queryByRole('button', { name: /draft reply/i })).not.toBeInTheDocument();
  });

  // The evidence-first contract (the "Beantwortet linked the question" fix): a reply marked
  // posted by hand with NO link renders a visibly different muted claim - never a link, never
  // the signal's own thread url - plus the add-a-link repair that upgrades it.
  it('a no-evidence manual mark renders the distinct claim, no link, and the add-a-link repair', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], replied: { url: null, via: 'manual', postId: 'radar-x-1', campaign: 'c1' }, repliedUrl: null }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/marked answered by hand/i)).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: /^replied$/i })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /draft reply/i })).not.toBeInTheDocument();
    // The repair: paste the live answer's URL -> the one legal mark-posted re-entry.
    await user.click(within(row).getByRole('button', { name: /add link/i }));
    await user.type(within(row).getByRole('textbox', { name: /link to the published post/i }), 'https://x.com/op/status/9');
    await user.click(within(row).getByRole('button', { name: /posted/i }));
    await waitFor(() => expect(markPostedMock).toHaveBeenCalledWith('c1', 'radar-x-1', 'https://x.com/op/status/9'));
  });

  // A published reply whose lane has no derivable public link stays an honest "Replied"
  // WITHOUT an href, and "Open answer" opens the reply post itself in the planner.
  it('a published reply without a derivable link offers Open answer -> onOpenPost({campaign,id})', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], replied: { url: null, via: 'published', postId: 'radar-mastodon-7', campaign: 'c1' }, repliedUrl: null }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/^replied$/i)).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: /^replied$/i })).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /open answer/i }));
    expect(onOpenPostMock).toHaveBeenCalledWith({ campaign: 'c1', id: 'radar-mastodon-7' });
  });

  // UX issue 10: the pre-fire heads-up is now split - a non-interactive STATUS pill ("Auto-
  // reply armed", round-full, never a button) plus a SEPARATE named action, "Draft now"
  // (BTN_QUIET, round-xl), in the card's action bar. Tapping the action asks the server to
  // draft THIS signal now (scope:'draft-one'), held pending for review.
  it('willAutoPost renders as a non-interactive status pill plus a separate "Draft now" action', async () => {
    const user = userEvent.setup();
    configData.posting.autoApprove = { ...(configData.posting.autoApprove || {}), radarReplies: { enabled: true, lanes: ['reddit'], minScore: 60 } };
    feedData.items = [{ ...feedData.items[0], scoredBy: 'agent' }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    // The status pill carries the word, but it is not a button - round-full = state, never an
    // action a tap can trigger.
    expect(within(row).getByText(/auto-reply armed/i)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /auto-reply armed/i })).not.toBeInTheDocument();
    // The action lives separately, enabled, and drives the same draft-one spawn the old
    // combined pill-button used to.
    const draftNowBtn = within(row).getByRole('button', { name: /draft now/i });
    expect(draftNowBtn).toBeEnabled();
    await user.click(draftNowBtn);
    await waitFor(() => expect(radarAgentScanMock).toHaveBeenCalledWith({ scope: 'draft-one', target: { source: 'reddit', externalId: 'r1' } }));
  });

  it('a running draft-one job renders the busy state on its target card (no badge button)', () => {
    configData.posting.autoApprove = { ...(configData.posting.autoApprove || {}), radarReplies: { enabled: true, lanes: ['reddit'], minScore: 60 } };
    feedData.items = [{ ...feedData.items[0], scoredBy: 'agent' }];
    feedData.jobs = [{ id: 'j1', state: 'running', scope: 'draft-one', target: 'reddit r1', phase: 'drafting', providerId: 'claude-code', sources: ['reddit'], startedAt: new Date().toISOString(), activity: [] }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/drafting the reply/i)).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /auto-reply armed/i })).not.toBeInTheDocument();
  });

  // Honesty: once the agent examined the thread and declined to reply, the badge stops
  // predicting an auto-post the agent already refused.
  it('an agent-declined signal shows no auto-reply badge', () => {
    configData.posting.autoApprove = { ...(configData.posting.autoApprove || {}), radarReplies: { enabled: true, lanes: ['reddit'], minScore: 60 } };
    feedData.items = [{ ...feedData.items[0], scoredBy: 'agent', agentDeclined: { ts: new Date().toISOString(), reason: 'not a buying question' } }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).queryByText(/auto-reply armed/i)).not.toBeInTheDocument();
  });

  it('without a live agent the "Draft now" action falls back to the inline editor instead of a dead spawn', async () => {
    const user = userEvent.setup();
    healthData = agentNotLive();
    configData.posting.autoApprove = { ...(configData.posting.autoApprove || {}), radarReplies: { enabled: true, lanes: ['reddit'], minScore: 60 } };
    feedData.items = [{ ...feedData.items[0], scoredBy: 'agent' }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /draft now/i }));
    expect(within(row).getByRole('textbox')).toBeInTheDocument();
    expect(radarAgentScanMock).not.toHaveBeenCalled();
  });

  // Issue 7 step 3: the card's own outcome. Before this, a failed draft-one job left the badge
  // silently gone with no trace beyond the JobRow line, reading as hung. The newest settled
  // draft-one job for THIS signal's key, when failed and the signal still carries no draft,
  // renders a quiet line + a retry that re-spawns the exact same draft-one target.
  it('a failed draft-one job with no draft shows "Draft failed" + Try again, which re-spawns onDraftNow', async () => {
    const user = userEvent.setup();
    feedData.jobs = [{ id: 'j1', state: 'failed', reason: 'exit', scope: 'draft-one', target: 'reddit r1', providerId: 'claude-code', sources: ['reddit'], finishedAt: new Date().toISOString(), activity: [] }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/draft failed/i)).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(radarAgentScanMock).toHaveBeenCalledWith({ scope: 'draft-one', target: { source: 'reddit', externalId: 'r1' } }));
  });

  // The failed outcome must never linger once a draft actually exists (e.g. a later run
  // succeeded) - "no draft" is part of the derivation, not just "job failed once".
  it('a failed draft-one job does NOT show the outcome once the signal has a draft', () => {
    feedData.jobs = [{ id: 'j1', state: 'failed', reason: 'exit', scope: 'draft-one', target: 'reddit r1', providerId: 'claude-code', sources: ['reddit'], finishedAt: new Date().toISOString(), activity: [] }];
    feedData.items = [{ ...feedData.items[0], draft: { text: 'a draft that landed anyway', approval: 'pending' } }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).queryByText(/draft failed/i)).not.toBeInTheDocument();
  });

  // Issue 7 step 1: the Scan button already disables while an agent job is running; the same
  // rule now applies to the remaining agent trigger on a card (issue 10: the "Draft now"
  // action, split out of the willAutoPost badge) - it renders disabled with the busy Tip,
  // regardless of which signal the running job actually targets (only one job runs per
  // client at a time). The status pill itself is unaffected (it was never interactive).
  it('while ANY agent job is running, the "Draft now" action renders disabled (the status pill stays)', () => {
    configData.posting.autoApprove = { ...(configData.posting.autoApprove || {}), radarReplies: { enabled: true, lanes: ['reddit'], minScore: 60 } };
    feedData.items = [{ ...feedData.items[0], scoredBy: 'agent' }];
    feedData.jobs = [{ id: 'j2', state: 'running', scope: 'scan', providerId: 'claude-code', sources: ['reddit'], startedAt: new Date().toISOString(), activity: [] }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/auto-reply armed/i)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /draft now/i })).toBeDisabled();
  });

  // An auto-approved draft's badge and Edit open THE draft (PostDetail), not the whole
  // approvals queue - the address {campaign, postId} was already on the signal.
  it('the auto-approved badge opens the draft itself via onOpenPost, not the Freigaben page', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], draft: { text: 'agent draft', approval: 'approved', postId: 'radar-reddit-9', campaign: 'c1' } }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /approved, going out/i }));
    expect(onOpenPostMock).toHaveBeenCalledWith({ campaign: 'c1', id: 'radar-reddit-9' });
    expect(onNavigateMock).not.toHaveBeenCalledWith('freigaben');
  });

  // R11 (dim-2 N2): once the thread's author answers, the payoff badge becomes actionable -
  // "Reply to their reply" opens the SAME drafter pre-targeted at the author's follow-up
  // comment, and the queued turn carries parentExternalId so the engine threads under it.
  it('R11: an author_replied signal offers "Reply to their reply", queued with parentExternalId', async () => {
    const user = userEvent.setup();
    feedData.items = [{
      ...feedData.items[0],
      replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1' }, repliedUrl: 'https://mock.reddit/1/reply',
      authorReplied: { author: 'high_intent', text: 'that helped, one more thing', permalink: 'https://mock.reddit/1/authorreply', ts: new Date().toISOString(), commentId: 't1_authorreply' },
    }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    // The payoff badge is present AND the new quiet action.
    expect(within(row).getByRole('link', { name: /author replied/i })).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /reply to their reply/i }));
    // The threaded editor names whose reply this continues, then queues with parentExternalId.
    expect(within(row).getByText(/continues the thread/i)).toBeInTheDocument();
    await user.type(within(row).getByRole('textbox'), 'glad it helped - here is the short version');
    await user.click(within(row).getByRole('button', { name: /^queue reply$/i }));
    await waitFor(() => expect(radarQueueReplyMock).toHaveBeenCalledTimes(1));
    expect(radarQueueReplyMock).toHaveBeenCalledWith(expect.objectContaining({ source: 'reddit', externalId: 'r1', parentExternalId: 't1_authorreply', text: 'glad it helped - here is the short version' }));
  });

  // Honesty: with no captured comment id (the lane never threaded one back) the badge still
  // links out, but there is no "Reply to their reply" action - never a broken target.
  it('R11: an author reply with no captured commentId shows no threaded action (falls back to link-out)', () => {
    feedData.items = [{
      ...feedData.items[0],
      replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1' }, repliedUrl: 'https://mock.reddit/1/reply',
      authorReplied: { author: 'high_intent', text: 'thanks', permalink: 'https://mock.reddit/1/authorreply', ts: new Date().toISOString(), commentId: null },
    }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByRole('link', { name: /author replied/i })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /reply to their reply/i })).not.toBeInTheDocument();
  });

  // A8 (owner decision 4): an author-replied signal is a LIVE conversation - it leads the
  // priority feed (stable partition, server rank preserved within regions), is never demoted
  // for age/score, and continuing the conversation (R11) is the row's PRIMARY.
  describe('author-replied leads the feed', () => {
    const answered = (over = {}) => ({
      source: 'reddit', externalId: 'r9', url: 'https://mock.reddit/9', author: 'answered_author',
      community: 'r/socialmedia', text: 'Asked about tooling a while back.',
      ts: new Date(Date.now() - 3 * 864e5).toISOString(), intentScore: 35, intentTags: [], suggestedAction: 'reply',
      replied: { url: 'https://mock.reddit/9/reply', via: 'published', postId: 'radar-reddit-9', campaign: 'c1' },
      repliedUrl: 'https://mock.reddit/9/reply',
      authorReplied: { author: 'answered_author', text: 'any update?', permalink: 'https://mock.reddit/9/authorreply', ts: new Date().toISOString(), commentId: 't1_follow' },
      ...over,
    });

    it('the default posted sort stays pure recency - no author-replied pinning', () => {
      // Default sort is now "posted" (post-time recency); the answered signal's thread is 3 days
      // old, so the fresh high-intent signal stays first (author-replied leads only in priority).
      feedData.items = [feedData.items[0], answered()];
      renderPanel();
      const a = screen.getByText('high_intent').closest('li');
      const b = screen.getByText('answered_author').closest('li');
      expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('an aged, low-scored author-replied signal is NEVER demoted into the older group', () => {
      // 200 days old, low score - without authorReplied this is exactly the demotion
      // profile. The person just answered us, so it stays inline.
      feedData.items = [
        feedData.items[0],
        answered({ ts: new Date(Date.now() - 200 * 864e5).toISOString(), intentScore: 5, suggestedAction: 'ignore', intentTags: [] }),
      ];
      renderPanel();
      expect(screen.getByText('answered_author')).toBeInTheDocument();
    });

    it('R11 is the row PRIMARY there; the open-thread pill demotes to quiet (one primary per row)', () => {
      feedData.items = [answered()];
      renderPanel();
      const row = screen.getByText('answered_author').closest('li');
      const r11 = within(row).getByRole('button', { name: /reply to their reply/i });
      expect(r11.className).toMatch(/bg-brand/);
      const open = within(row).getByRole('link', { name: /open on/i });
      expect(open.className).not.toMatch(/bg-brand/);
    });
  });

  // D13 (phase 3, LOAD cut): the card shows ONE clock, the post's own age. The "found {time}"
  // second clock is gone (the "Found when" filter still sorts and slices by it). The whole
  // card is clickable and expanding reveals facts (matched search, exact score, humanized tags).
  it('the card shows the post age only, never a second "found" clock', () => {
    const now = Date.now();
    feedData.items = [{ ...feedData.items[0], ts: new Date(now - 19 * 864e5).toISOString(), foundAt: new Date(now - 2 * 36e5).toISOString() }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    expect(within(row).getByText(/19 days ago/i)).toBeInTheDocument();
    expect(within(row).queryByText(/found .*2 hours ago/i)).toBeNull();
    expect(within(row).queryByText(/2 hours ago/i)).toBeNull();
  });

  it('clicking anywhere on the card expands it to the fact row: matched search, exact score, humanized tags', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'pendpost buyer intent', scoredBy: 'agent' }];
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    // The FACT ROW (exact score, humanized tags) stays hidden until expand. The quiet query CHIP
    // already surfaces the matched search on the collapsed row (owner ask), so assert on the score.
    expect(within(row).queryByText(/Score 82/)).not.toBeInTheDocument();
    expect(within(row).getByText('pendpost buyer intent')).toBeInTheDocument();
    // Click the card body (the author line), not the chevron.
    await user.click(within(row).getByText('high_intent'));
    expect(within(row).getByText(/Search .*pendpost buyer intent/)).toBeInTheDocument();
    expect(within(row).getByText(/Score 82, rated by your agent/)).toBeInTheDocument();
    expect(within(row).getByText('buying question')).toBeInTheDocument();
    // Clicking a control inside the card must NOT toggle it (the guard).
    await user.click(within(row).getByRole('link', { name: /open on/i }).closest('a') || within(row).getByRole('link', { name: /open/i }));
    expect(within(row).getByText(/Score 82/)).toBeInTheDocument();
  });

  // Owner round 3, point 4: the check-replies click SAYS what it found. The common outcome
  // is "nothing new", and a silent refetch made that indistinguishable from a dead button.
  it('check-replies reports its result inline - no new answers reads back honestly', async () => {
    const user = userEvent.setup();
    radarFollowupCheckMock.mockResolvedValueOnce({ checked: 2, replied: 0, sources: [] });
    feedData.items = [{ ...feedData.items[0], replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1' }, repliedUrl: 'https://mock.reddit/1/reply' }];
    renderPanel();
    await user.click(screen.getByRole('button', { name: /check for author replies/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(/no new answers yet/i);
  });

  it('check-replies names the count when authors DID answer back', async () => {
    const user = userEvent.setup();
    radarFollowupCheckMock.mockResolvedValueOnce({ checked: 3, replied: 2, sources: ['reddit'] });
    feedData.items = [{ ...feedData.items[0], replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1' }, repliedUrl: 'https://mock.reddit/1/reply' }];
    renderPanel();
    await user.click(screen.getByRole('button', { name: /check for author replies/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(/new answers: 2/i);
  });

  // S1 glyph state 3 (canon finding 17): once a follow-up check has run, the glyph's
  // tooltip states WHEN - "Last checked {time}" from the joined replied.lastCheckedTs -
  // so a forced check that found nothing still has a visible outcome. Never checked
  // keeps the idle explainer (no fabricated clock).
  it('the check-replies glyph states "Last checked ..." from the joined lastCheckedTs', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1', lastCheckedTs: new Date(Date.now() - 2 * 36e5).toISOString() } }];
    renderPanel();
    await user.hover(screen.getByRole('button', { name: /check for author replies/i }));
    await waitFor(() => {
      expect(screen.getAllByText(/last checked 2 hours ago/i).length).toBeGreaterThan(0);
    });
  });

  it('the check-replies glyph keeps its idle explainer when no check has ever run', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], replied: { url: 'https://mock.reddit/1/reply', via: 'published', postId: 'radar-reddit-1', campaign: 'c1', lastCheckedTs: null } }];
    renderPanel();
    await user.hover(screen.getByRole('button', { name: /check for author replies/i }));
    await waitFor(() => {
      expect(screen.getAllByText(/checks whether anyone has answered/i).length).toBeGreaterThan(0);
    });
  });

  // S4: the highest-stakes external text (a cold reply into someone else's community) gets
  // the same anti-slop brand-lint as the Composer, before it is queued.
  it('S4: the reply drawer lints the draft and surfaces an anti-slop finding', async () => {
    const user = userEvent.setup();
    renderPanel();
    const redditRow = screen.getByText('high_intent').closest('li');
    await user.click(within(redditRow).getByRole('button', { name: /draft reply/i }));
    await user.type(within(redditRow).getByRole('textbox'), 'this is a total game-changer');
    await waitFor(() => expect(within(redditRow).getByText(/game-changer/i)).toBeInTheDocument(), { timeout: 2000 });
  });

  it('reply-capable rows offer Draft reply; the HN (reply-incapable) row does NOT (spec 34)', async () => {
    renderPanel();
    const redditRow = screen.getByText('high_intent').closest('li');
    expect(within(redditRow).getByRole('button', { name: /draft reply/i })).toBeInTheDocument();
    // The low-intent HN row is demoted into the collapsed older group; expand it to reach the row.
    const hnRow = screen.getByText('low_intent').closest('li');
    expect(within(hnRow).queryByRole('button', { name: /draft reply/i })).not.toBeInTheDocument();
    // Surface-only HN leads with the Open pill instead (its only way to act), never a dead reply.
    expect(within(hnRow).getByRole('link', { name: /open on hacker news/i })).toBeInTheDocument();
  });

  // Non-happy path: a per-source scan degrade (rate limit / expired access) is otherwise invisible
  // - the glyphs only show connect status. Surface it as a quiet notice; needs_scope gets a
  // Reconnect deep-link, the transient ones just state the reason.
  it('a per-source scan degrade surfaces a quiet notice, with Reconnect only where it recovers', async () => {
    const user = userEvent.setup();
    feedData.sources = {
      reddit: { ok: false, error: 'needs_scope', scope: 'read' },
      mastodon: { ok: false, error: 'rate_limited', retryAfter: 60 },
    };
    renderPanel();
    expect(screen.getByText(/access expired, reconnect/i)).toBeInTheDocument();
    expect(screen.getByText(/rate limit hit/i)).toBeInTheDocument();
    // needs_scope is recoverable in Setup; rate_limited gets a lane-scoped rescan (H1).
    const reconnect = screen.getByRole('button', { name: /reconnect/i });
    await user.click(reconnect);
    expect(onNavigateMock).toHaveBeenCalledWith('setup', 'reddit');
  });

  // L4: a source that never had credentials is NOT "expired". not_connected says so plainly
  // and offers the SAME Setup deep-link, labelled Connect (not Reconnect).
  it('a never-connected source says "not connected" with a Connect deep-link, never "expired"', async () => {
    const user = userEvent.setup();
    feedData.sources = {
      reddit: { ok: false, error: 'not_connected' },
    };
    renderPanel();
    // Scope to the scan-coverage notice (role=status): the auto-reply strip also names
    // not-connected reply lanes now, so the assertions target the notice under test.
    const notice = screen.getByRole('status', { name: '' });
    expect(within(notice).getByText(/not connected/i)).toBeInTheDocument();
    expect(within(notice).queryByText(/access expired/i)).not.toBeInTheDocument();
    const connect = within(notice).getByRole('button', { name: /^connect$/i });
    await user.click(connect);
    expect(onNavigateMock).toHaveBeenCalledWith('setup', 'reddit');
  });

  // H1 (lane honesty): the agent-only lanes (capabilities search:false) that one job did not
  // finish collapse into ONE line naming them all, with the job's reason and a rescan scoped to
  // exactly those lanes (radarAgentScan { sources }). Five identical "unreachable" lines was the
  // 2026-09-04 screenshot.
  describe('H1 lane honesty: one control per notice line', () => {
    const agentLanes = () => {
      configData.posting.radar.sources = { x: { scan: true }, youtube: { scan: true }, linkedin: { scan: true } };
      feedData.capabilities = { ...feedData.capabilities, x: { search: false, reply: false }, youtube: { search: false, reply: true }, linkedin: { search: false, reply: false } };
    };

    it('agent-only lanes that timed out collapse into ONE line with a rescan scoped to those lanes', async () => {
      const user = userEvent.setup();
      agentLanes();
      const at = new Date().toISOString();
      feedData.sources = {
        x: { ok: false, error: 'timeout', at },
        youtube: { ok: false, error: 'timeout', at },
        linkedin: { ok: false, error: 'timeout', at },
      };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const lines = [...card.querySelectorAll('p')];
      expect(lines).toHaveLength(1);
      expect(lines[0].textContent).toMatch(/Agent research on X, YouTube, LinkedIn: time limit reached/);
      // Never one line per lane.
      expect(card.textContent.match(/time limit reached/g)).toHaveLength(1);
      await user.click(within(card).getByRole('button', { name: /rescan only these sources/i }));
      expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: ['x', 'youtube', 'linkedin'] });
    });

    it('every reason the agent runner stamps has its own words on the group line, never the raw key', () => {
      agentLanes();
      for (const reason of ['sleep', 'partial_timeout', 'limit', 'agent_error', 'exit', 'stopped', 'spawn_failed']) {
        feedData.sources = { x: { ok: false, error: reason, at: new Date().toISOString() } };
        const { unmount } = renderPanel();
        const card = screen.getByRole('status', { name: '' });
        expect(card.textContent).toMatch(/Agent research on X: /);
        expect(card.textContent).not.toMatch(/radar\.source/);
        unmount();
      }
    });

    it('a mixed card: the agent group, an engine failure and a setup gap each carry exactly one control', async () => {
      const user = userEvent.setup();
      agentLanes();
      feedData.sources = {
        x: { ok: false, error: 'timeout', at: new Date().toISOString() },
        youtube: { ok: false, error: 'timeout', at: new Date().toISOString() },
        hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() },
        reddit: { ok: false, error: 'not_connected', at: new Date().toISOString() },
        mastodon: { ok: false, error: 'rate_limited', at: new Date().toISOString() },
      };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const lines = [...card.querySelectorAll('p')];
      expect(lines).toHaveLength(4);
      for (const line of lines) expect(line.querySelectorAll('button, a[href]')).toHaveLength(1);
      // The engine lane's rescan is scoped to exactly that lane.
      const hn = lines.find((l) => /Hacker News/.test(l.textContent));
      await user.click(within(hn).getByRole('button', { name: /rescan this source/i }));
      expect(radarAgentScanMock).toHaveBeenLastCalledWith({ sources: ['hackernews'] });
      // rate_limited offers the same rescan (a line with no move is a dead end).
      const md = lines.find((l) => /Mastodon/.test(l.textContent));
      expect(within(md).getByRole('button', { name: /rescan this source/i })).toBeInTheDocument();
      // The setup gap keeps its Connect deep-link, never a rescan that cannot mint a token.
      const rd = lines.find((l) => /Reddit/.test(l.textContent));
      expect(within(rd).getByRole('button', { name: /^connect$/i })).toBeInTheDocument();
      expect(within(rd).queryByRole('button', { name: /rescan/i })).not.toBeInTheDocument();
    });

    it('the rescan controls are disabled while a job runs - never a second spend', () => {
      agentLanes();
      feedData.sources = { x: { ok: false, error: 'timeout', at: new Date().toISOString() }, hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() } };
      feedData.jobs = [{ id: 'job-1', queryId: null, providerId: 'claude-code', startedAt: new Date().toISOString(), finishedAt: null, state: 'running', accepted: 0, dropped: 0, deduped: 0, exitCode: null, reason: null, tail: null }];
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      expect(within(card).getByRole('button', { name: /rescan only these sources/i })).toBeDisabled();
      expect(within(card).getByRole('button', { name: /rescan this source/i })).toBeDisabled();
    });

    // H6: a row older than 48h (or with no stamp at all) is old news - muted zinc, "last tried",
    // History glyph - never the rose halted stop, and still one rescan control.
    it('a stale row reads muted with "last tried", never as a live failure', async () => {
      const user = userEvent.setup();
      agentLanes();
      const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
      feedData.sources = {
        x: { ok: false, error: 'timeout', at: old },
        youtube: { ok: false, error: 'timeout', at: old },
        hackernews: { ok: false, error: 'engine_failure', at: old },
      };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const lines = [...card.querySelectorAll('p')];
      expect(lines).toHaveLength(2);
      expect(lines[0].textContent).toMatch(/Agent research on X, YouTube: last tried 3 days ago/);
      expect(lines[1].textContent).toMatch(/Hacker News: last tried 3 days ago/);
      for (const line of lines) {
        expect(line.className).toMatch(/text-zinc-500/);
        expect(line.className).not.toMatch(/rose/);
      }
      expect(card.textContent).not.toMatch(/time limit reached|unreachable/);
      await user.click(within(lines[0]).getByRole('button', { name: /rescan only these sources/i }));
      expect(radarAgentScanMock).toHaveBeenCalledWith({ sources: ['x', 'youtube'] });
    });

    // D1 (phase 3): a lane the next scan retries on its own (engine_failure, rate_limited, an
    // agent-lane run reason) needs nothing from the owner, so it reads neutral: zinc ink, zinc
    // glyph, never the rose stop. Only a lane the owner must fix (needs_scope / not_connected)
    // keeps its warm glyph.
    it('a fresh self-healing row reads neutral; only the owner-fix lane keeps a warm glyph', () => {
      agentLanes();
      const at = new Date().toISOString();
      feedData.sources = {
        x: { ok: false, error: 'timeout', at },
        hackernews: { ok: false, error: 'engine_failure', at },
        mastodon: { ok: false, error: 'rate_limited', at },
        reddit: { ok: false, error: 'needs_scope', at },
      };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const lines = [...card.querySelectorAll('p')];
      const byName = (re) => lines.find((l) => re.test(l.textContent));
      for (const line of [byName(/Agent research on X/), byName(/Hacker News/), byName(/Mastodon/)]) {
        expect(line.className).toMatch(/text-zinc-500/);
        expect(line.className).not.toMatch(/rose/);
        expect(line.innerHTML).not.toMatch(/rose/);
        expect(line.querySelector('svg').getAttribute('class')).toMatch(/text-zinc-500/);
      }
      expect(card.innerHTML).not.toMatch(/rose/);
      expect(byName(/Reddit/).querySelector('svg').getAttribute('class')).toMatch(/amber/);
    });

    it('a fresh failure and a stale one for the same reason never share a line', () => {
      agentLanes();
      feedData.sources = {
        x: { ok: false, error: 'timeout', at: new Date().toISOString() },
        youtube: { ok: false, error: 'timeout', at: new Date(Date.now() - 3 * 86_400_000).toISOString() },
      };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const lines = [...card.querySelectorAll('p')].map((l) => l.textContent);
      expect(lines).toHaveLength(2);
      expect(lines.some((l) => /Agent research on X: time limit reached/.test(l))).toBe(true);
      expect(lines.some((l) => /Agent research on YouTube: last tried 3 days ago/.test(l))).toBe(true);
    });

    it('a row with no `at` at all is stale but keeps its reason (no time to name), muted', () => {
      agentLanes();
      feedData.sources = { x: { ok: false, error: 'timeout' } };
      renderPanel();
      const card = screen.getByRole('status', { name: '' });
      const line = card.querySelector('p');
      expect(line.textContent).toMatch(/Agent research on X: time limit reached/);
      expect(line.className).toMatch(/text-zinc-500/);
      expect(line.className).not.toMatch(/rose/);
    });

    // H3: bluesky has no Setup card, so its two values are asked for in a window on this page.
    it('a not_connected bluesky line connects right here, with no file, variable or command to handle', async () => {
      const user = userEvent.setup();
      feedData.sources = { bluesky: { ok: false, error: 'not_connected', scope: 'app-password', at: new Date().toISOString() } };
      renderPanel();
      const line = screen.getByRole('status', { name: '' }).querySelector('p');
      expect(within(line).getByText('Bluesky: not connected.')).toBeInTheDocument();
      expect(line.textContent).not.toMatch(/\.env|BLUESKY_/);
      expect(line.querySelectorAll('button, a[href]')).toHaveLength(1);
      await user.click(within(line).getByRole('button', { name: 'Connect' }));
      const dialog = await screen.findByRole('dialog', { name: /connect bluesky/i });
      expect(within(dialog).getByLabelText('Handle or email')).toBeInTheDocument();
      expect(within(dialog).getByLabelText('App password')).toHaveAttribute('type', 'password');
    });

    it('the notice card is axe-clean', async () => {
      agentLanes();
      feedData.sources = { x: { ok: false, error: 'timeout', at: new Date().toISOString() }, reddit: { ok: false, error: 'not_connected', at: new Date().toISOString() } };
      const { container } = renderPanel();
      expect(await axeClean(container)).toHaveNoViolations();
    });
  });

  // H2 (lane honesty): a standing degrade row for a lane OUTSIDE the effective scan set is a
  // lane no scan was asked to reach - the feed says nothing about it. The in-scan-set case
  // above (search:true, no scan:false flag) keeps its notice.
  it('a not_connected lane outside the scan set renders no feed notice', () => {
    configData.posting.radar.sources = { reddit: { scan: false } };
    feedData.sources = {
      reddit: { ok: false, error: 'not_connected', at: new Date().toISOString() },
    };
    renderPanel();
    // No SCAN-coverage notice for an out-of-scan lane (the notice is the role=status card).
    // The auto-reply strip may still name reply lanes; this test is about the scan notice only.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  // D6/D1: a lane that half delivered says so ("Partial:"), and the engine's raw error text
  // survives as a tooltip on the notice - one line, no widening.
  it('a partial source degrade reads "Partial:" and keeps the raw detail behind a tooltip', async () => {
    const user = userEvent.setup();
    feedData.sources = {
      reddit: { ok: false, error: 'engine_failure', partial: true, detail: 'HTTP 500 from oauth.reddit.com' },
    };
    renderPanel();
    const notice = screen.getByText(/partial: .*unreachable right now/i);
    // The raw engine words never render bare on the row.
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
    await user.hover(notice);
    expect((await screen.findAllByText(/HTTP 500 from oauth\.reddit\.com/)).length).toBeGreaterThan(0);
  });

  it('a degrade without partial/detail renders exactly as before (no prefix, no tooltip)', () => {
    feedData.sources = { reddit: { ok: false, error: 'rate_limited' } };
    renderPanel();
    expect(screen.getByText(/rate limit hit/i)).toBeInTheDocument();
    expect(screen.queryByText(/partial:/i)).not.toBeInTheDocument();
  });

  it('an all-demoted feed renders inline - no lonely strip above an empty list', () => {
    // Demotion separates weak rows from fresh peers; with no fresh rows there is no peer
    // problem. "8 Signale" above an empty region with only a dashed strip read as broken.
    feedData.items = [
      { source: 'reddit', externalId: 'o1', url: 'https://mock.reddit/o1', author: 'old_one', community: 'r/x', text: 'Ancient low-intent thread.', ts: new Date(Date.now() - 100 * 24 * 3600 * 1000).toISOString(), intentScore: 5, intentTags: [], suggestedAction: 'ignore' },
      { source: 'reddit', externalId: 'o2', url: 'https://mock.reddit/o2', author: 'old_two', community: 'r/x', text: 'More ancient chatter.', ts: new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString(), intentScore: 3, intentTags: [], suggestedAction: 'ignore' },
    ];
    renderPanel();
    expect(screen.getByText('old_one')).toBeInTheDocument();
    expect(screen.getByText('old_two')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /older and weak signals/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no signals in this view/i)).not.toBeInTheDocument();
  });

  it('S5: no filter bar when the feed is empty', () => {
    feedData = { ok: true, enabled: true, lastScan: null, items: [] };
    renderPanel();
    expect(screen.queryByRole('group', { name: /filter signals/i })).not.toBeInTheDocument();
  });

  // R9 brand-mention radar: the mentions filter chip is HIDE-AT-ZERO. It appears only when a
  // mention query has surfaced a signal, so it never becomes permanent chrome; the matching
  // signal carries a "Mention" pill, and clicking the chip narrows the feed to mentions.
  describe('R9 brand mentions', () => {
    it('a mention query with a matching signal shows the pill', async () => {
      configData = radarOn([
        { id: 'q1', label: 'scheduling', enabled: true, sources: ['reddit'], keywords: ['schedule'], cadence: 'manual' },
        { id: 'bm', label: 'Brand mentions', enabled: true, sources: ['reddit'], mention: true, cadence: 'manual' },
      ]);
      feedData.items = [
        { source: 'reddit', externalId: 'r1', url: 'https://mock.reddit/1', author: 'high_intent', community: 'r/x', text: 'What scheduler should I use?', ts: new Date().toISOString(), matchedQuery: 'q1', intentScore: 82, intentTags: ['buying-question'], suggestedAction: 'reply' },
        { source: 'reddit', externalId: 'm1', url: 'https://mock.reddit/m1', author: 'fan_person', community: 'r/x', text: 'pendpost has been solid for us', ts: new Date().toISOString(), matchedQuery: 'bm', intentScore: 12, intentTags: [], suggestedAction: 'ignore' },
      ];
      renderPanel();
      // The pill rides the mention row.
      const mentionRow = screen.getByText('fan_person').closest('li');
      expect(within(mentionRow).getByText('Mention')).toBeInTheDocument();
    });
  });

  // The redesign moves the thread URL to a single prominent Open pill (the owner: "make it a pill");
  // the author is plain text so one URL is never two controls.
  it('the thread link is a prominent Open pill, and the author is plain text', () => {
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    const link = within(row).getByRole('link', { name: /open on reddit/i });
    expect(link).toHaveAttribute('href', 'https://mock.reddit/1');
    expect(within(row).queryByRole('link', { name: /high_intent/i })).not.toBeInTheDocument();
  });

  it('renders the GEO section as two outcome cards: pages to write + a mention-rate KPI (spec 35)', async () => {
    const user = userEvent.setup();
    renderPanel();
    // GEO is now a collapsed one-line strip at the foot of the feed; expand it for the full section.
    await user.click(screen.getByRole('button', { name: /named in ai answers/i }));
    expect(screen.getByText('Get found in AI answers')).toBeInTheDocument();
    // (a) Pages worth writing - the comparison backlog as a to-write list.
    expect(screen.getByText('Pages worth writing')).toBeInTheDocument();
    expect(screen.getByText('Buffer alternative')).toBeInTheDocument();
    expect(screen.getByText(/alternative to Buffer/)).toBeInTheDocument();
    // (b) Are AI answers naming you? - KPI first (1/2 mentioned => 50%) + the caption.
    expect(screen.getByText('Are AI answers naming you?')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText(/mentioned in 50% of 2 checks/i)).toBeInTheDocument();
  });

  it('every configured question gets its own row: rate when checked, an honest pending state when not (owner round 3)', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      ...feedData.geo,
      buyingQuestions: ['best scheduler?', 'top social media tools?'],
    };
    renderPanel();
    // Expand the collapsed GEO strip; the per-question rows are visible directly - the old
    // show/hide checks drill is gone (the rows ARE the drill).
    await user.click(screen.getByRole('button', { name: /named in ai answers/i }));
    expect(screen.queryByRole('button', { name: /show checks/i })).not.toBeInTheDocument();
    // "best scheduler?" has 1 logged check, mentioned -> 100% of 1.
    expect(screen.getByText(/best scheduler\?/i)).toBeInTheDocument();
    expect(screen.getByText(/100% of 1/i)).toBeInTheDocument();
    // The never-checked question still shows, honestly pending - typed input never vanishes.
    expect(screen.getByText(/top social media tools\?/i)).toBeInTheDocument();
    expect(screen.getByText(/not checked yet/i)).toBeInTheDocument();
  });

  // Dim-7 gap (ux-audit 2026-08-04): the agent files an EXCERPT of what the AI assistant
  // actually said (radar_footprint_log, capped 500 chars) and radar_list returns it, but the
  // GUI never rendered it - the human saw a percentage, never the evidence. Progressive
  // disclosure: the per-question row expands (one interaction) to the LATEST check's excerpt
  // plus its verdict and when - never the whole history.
  it('a question row expands to the latest check evidence: excerpt, verdict, and when', async () => {
    const user = userEvent.setup();
    const old = new Date(Date.now() - 7 * 86_400_000).toISOString();
    feedData.geo = {
      comparisonBacklog: [],
      footprint: [
        { question: 'best scheduler?', mentioned: false, ts: old, excerpt: 'An older answer naming only Buffer.' },
        { question: 'best scheduler?', mentioned: true, ts: new Date().toISOString(), excerpt: 'The answer recommended pendpost for local-first scheduling.' },
      ],
      footprintRate: { checks: 2, mentioned: 1, rate: 0.5 },
      buyingQuestions: ['best scheduler?'],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
    // Hidden until asked for (progressive disclosure): the row shows rate only.
    expect(screen.queryByText(/recommended pendpost/i)).not.toBeInTheDocument();
    const row = screen.getByRole('button', { name: /best scheduler\?/i });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await user.click(row);
    // One interaction away: the latest excerpt, its verdict (word, not colour alone), and when.
    expect(screen.getByText(/recommended pendpost/i)).toBeInTheDocument();
    expect(screen.getByText(/named you/i)).toBeInTheDocument();
    // Only the LATEST check's excerpt - never the whole history at scale.
    expect(screen.queryByText(/older answer naming only Buffer/i)).not.toBeInTheDocument();
    // ...and it folds back.
    await user.click(row);
    expect(screen.queryByText(/recommended pendpost/i)).not.toBeInTheDocument();
  });

  it('a checked question with NO stored excerpt still discloses verdict + when (honest partial evidence)', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      comparisonBacklog: [],
      footprint: [{ question: 'best scheduler?', mentioned: false, ts: new Date().toISOString() }],
      footprintRate: { checks: 1, mentioned: 0, rate: 0 },
      buyingQuestions: ['best scheduler?'],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /watching 1 ai answer question|named in AI answers/i }));
    await user.click(screen.getByRole('button', { name: /best scheduler\?/i }));
    expect(screen.getByText(/did not name you/i)).toBeInTheDocument();
  });

  // R4/P2 (ux-audit 2026-08-04): the rivals caption is the SERVER's share-of-voice tally
  // now (geo.shareOfVoice from listRadar, most-frequent-first with counts) - the old
  // client-side aggregation over footprint[].competitorsMentioned is deleted, so the two
  // displays are ONE and the panel can never disagree with MCP or the digest.
  it('the rivals caption renders the server shareOfVoice tally with counts (top 4)', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      ...feedData.geo,
      shareOfVoice: [
        { key: 'buffer', name: 'Buffer', count: 4 },
        { key: 'hootsuite', name: 'Hootsuite', count: 2 },
        { key: 'later', name: 'Later', count: 2 },
        { key: 'sprout', name: 'Sprout', count: 1 },
        { key: 'planable', name: 'Planable', count: 1 },
      ],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
    // Counts ride the names, server order preserved, capped at 4 (one quiet line).
    expect(screen.getByText(/who else gets named: Buffer \(4\), Hootsuite \(2\), Later \(2\), Sprout \(1\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/Planable/)).not.toBeInTheDocument();
  });

  it('no client-side rivals aggregation remains: competitorsMentioned alone renders no caption', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      comparisonBacklog: [],
      // The raw footprint names rivals, but the server sent no shareOfVoice - the panel
      // must NOT re-derive its own tally (the deleted aggregation stays deleted).
      footprint: [{ question: 'best scheduler?', mentioned: false, ts: new Date().toISOString(), competitorsMentioned: ['Buffer'] }],
      footprintRate: { checks: 1, mentioned: 0, rate: 0 },
      buyingQuestions: ['best scheduler?'],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
    expect(screen.queryByText(/who else gets named/i)).not.toBeInTheDocument();
  });

  // R4/P4: the assistant label the agent filed rides the per-question disclosure, so the
  // owner can tell what surface the verdict came from (a model's knowledge vs live retrieval).
  it('the question disclosure names the assistant surface when the check carries one', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      comparisonBacklog: [],
      footprint: [
        { question: 'best scheduler?', mentioned: true, ts: new Date().toISOString(), excerpt: 'The answer recommended pendpost.', assistant: 'Claude web search' },
      ],
      footprintRate: { checks: 1, mentioned: 1, rate: 1 },
      buyingQuestions: ['best scheduler?'],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
    // Hidden until disclosed, like the excerpt.
    expect(screen.queryByText(/checked via/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /best scheduler\?/i }));
    expect(screen.getByText(/checked via Claude web search/i)).toBeInTheDocument();
  });

  it('a check without an assistant label discloses cleanly - the label is optional, never a blank slot', async () => {
    const user = userEvent.setup();
    feedData.geo = {
      comparisonBacklog: [],
      footprint: [{ question: 'best scheduler?', mentioned: false, ts: new Date().toISOString(), assistant: null }],
      footprintRate: { checks: 1, mentioned: 0, rate: 0 },
      buyingQuestions: ['best scheduler?'],
    };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
    await user.click(screen.getByRole('button', { name: /best scheduler\?/i }));
    expect(screen.getByText(/did not name you/i)).toBeInTheDocument();
    expect(screen.queryByText(/checked via/i)).not.toBeInTheDocument();
  });

  it('an unchecked question row stays a plain row - nothing to expand, no dead control', async () => {
    const user = userEvent.setup();
    feedData.geo = { comparisonBacklog: [], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: ['top social media tools?'] };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /watching 1 ai answer question/i }));
    expect(screen.getByText(/top social media tools\?/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /top social media tools\?/i })).not.toBeInTheDocument();
  });

  it('questions alone (zero checks) still render the footprint card - entered input is never a dead end', async () => {
    const user = userEvent.setup();
    feedData.geo = { comparisonBacklog: [], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: ['best scheduler?'] };
    renderPanel();
    // With zero checks the strip summary is the watching-questions line, not a rate.
    await user.click(screen.getByRole('button', { name: /watching 1 ai answer question/i }));
    expect(screen.getByText('Are AI answers naming you?')).toBeInTheDocument();
    expect(screen.getByText(/best scheduler\?/i)).toBeInTheDocument();
    // Exact case: the ROW's pending state (the strip summary carries the phrase lowercase).
    expect(screen.getByText('Not checked yet')).toBeInTheDocument();
    // No fake 0% KPI while nothing was checked (data honesty).
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  // The card's own "Check now": a refused start used to land in the page banner at the TOP of
  // the Radar page, far above this card at the foot of the feed, and a fast answer barely showed
  // the spinner. Now it spins for the minimum, and the reason sits under the card's header, with
  // a dated line when the same refusal comes back.
  describe('AI answers Check now', () => {
    const openCard = async (user) => {
      feedData.geo = { comparisonBacklog: [], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: ['best scheduler?'] };
      renderPanel();
      await user.click(screen.getByRole('button', { name: /watching 1 ai answer question/i }));
      return screen.getByText('Are AI answers naming you?').closest('.space-y-2');
    };

    it('holds "Checking…" for the minimum on a fast start', async () => {
      recheckTiming.minBusyMs = MIN_BUSY_MS;
      const user = userEvent.setup();
      const card = await openCard(user);
      await user.click(within(card).getByRole('button', { name: /^check now$/i }));
      await new Promise((r) => { setTimeout(r, MIN_BUSY_MS / 2); });
      expect(within(card).getByRole('button', { name: /checking/i })).toBeDisabled();
      await waitFor(() => expect(within(card).getByRole('button', { name: /^check now$/i })).not.toBeDisabled(), { timeout: 2000 });
    });

    it('a refused start is said on the card, and a repeat is dated', async () => {
      radarAgentScanMock.mockRejectedValue(Object.assign(new Error('HTTP 423'), { code: 'in_flight' }));
      const user = userEvent.setup();
      const card = await openCard(user);
      await user.click(within(card).getByRole('button', { name: /^check now$/i }));
      const alert = await within(card).findByRole('alert');
      expect(alert.textContent.trim().length).toBeGreaterThan(10);
      expect(alert).not.toHaveTextContent(/checked again/i);
      await user.click(await within(card).findByRole('button', { name: /^check now$/i }));
      await waitFor(() => expect(within(card).getByRole('alert')).toHaveTextContent(/checked again at .+, no change/i));
      radarAgentScanMock.mockImplementation(() => Promise.resolve({ ok: true, enabled: true, job: null }));
    });
  });

  // REVERSAL, recorded: this asserted that an EMPTY GEO section renders "honest empty states".
  // Spec 35 meant that as data honesty (never a fake 0%), and the honesty holds - but the
  // rendering did not. Each card was ~240px whose entire content was one line saying there is
  // nothing yet, with no action to change it: a dead end by the canon's most-raised rule, and
  // at 23 signals the pair helped push the first signal row to y=733 of a 900px viewport, on a
  // screen that is about signals. Both halves are DERIVED, so absence means "not yet", and the
  // honest render of "not yet" on a derived section is nothing at all.
  it('renders NO GEO section when both halves are empty (an empty derived section is not a state, it is absence)', () => {
    feedData.geo = { comparisonBacklog: [], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: [] };
    renderPanel();
    expect(screen.queryByText(/Get found in AI answers/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pages worth writing/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Are AI answers naming you/i)).not.toBeInTheDocument();
    // ...and the feed itself is untouched: the signals are what the screen is about.
    expect(screen.getByText('high_intent')).toBeInTheDocument();
  });

  it('renders ONLY the half that has data, and never a lonely card beside an empty grid track', () => {
    feedData.geo = { comparisonBacklog: [{ title: 'Buffer alternative', buyerPhrases: ['alternative to Buffer'], examples: [] }], footprint: [], footprintRate: { checks: 0, mentioned: 0, rate: 0 }, buyingQuestions: [] };
    renderPanel();
    // The collapsed strip is the backlog half here - and one item reads "1 page", never "1 pages".
    expect(screen.getByText('1 page worth writing for AI answers')).toBeInTheDocument();
    expect(screen.queryByText(/Are AI answers naming you/i)).not.toBeInTheDocument();
  });

  it('is accessible (axe clean) in the populated state', async () => {
    const { container } = renderPanel();
    expect(await axeClean(container)).toHaveNoViolations();
  });

  // ---- spec 38: agent-driven scanning (radar_ingest round-trip + web coverage) ----

  it('an ingested web signal renders in the SAME ranked feed, fully scored (round-trip end state)', () => {
    // What the operator sees after the agent calls radar_ingest: a web signal (source not one
    // of the four lanes) ranks and renders like any engine signal, with its relevance chip.
    feedData.capabilities = { ...feedData.capabilities, web: { search: false, reply: false } };
    feedData.items = [
      { source: 'web', externalId: 'w1', url: 'https://example.com/thread', author: 'web_seeker', community: 'news.example', text: 'What tool should I use to schedule posts across platforms?', ts: new Date().toISOString(), intentScore: 74, intentTags: ['buying-question'], suggestedAction: 'reply' },
    ];
    renderPanel();
    const row = screen.getByText('web_seeker').closest('li');
    // No tier chip (R3): the order carries priority, the fact row carries the score.
    expect(within(row).queryByText('High')).not.toBeInTheDocument();
    expect(within(row).getByText('What tool should I use to schedule posts across platforms?')).toBeInTheDocument();
  });

  it('a web signal shows NO reply form (web is reply-incapable) and leads with Open', () => {
    feedData.capabilities = { ...feedData.capabilities, web: { search: false, reply: false } };
    feedData.items = [
      { source: 'web', externalId: 'w1', url: 'https://example.com/thread', author: 'web_seeker', text: 'Any alternatives to Buffer for scheduling?', ts: new Date().toISOString(), intentScore: 60, intentTags: ['alternative-seeking'], suggestedAction: 'comparison-page' },
    ];
    renderPanel();
    const row = screen.getByText('web_seeker').closest('li');
    expect(within(row).queryByRole('button', { name: /draft reply/i })).toBeNull();
    expect(within(row).getByRole('link', { name: /open on web/i })).toBeInTheDocument();
  });

  it('a web signal shows its domain as the "where from" (derived from the url when no community)', () => {
    feedData.capabilities = { ...feedData.capabilities, web: { search: false, reply: false } };
    feedData.items = [
      { source: 'web', externalId: 'w2', url: 'https://www.indiehackers.com/post/abc', author: 'founder', text: 'Which scheduler do people use?', ts: new Date().toISOString(), intentScore: 40, intentTags: [], suggestedAction: 'watch' },
    ];
    renderPanel();
    const row = screen.getByText('founder').closest('li');
    // www. stripped, host shown so the operator sees where the open-web thread came from.
    expect(within(row).getByText('indiehackers.com')).toBeInTheDocument();
  });

  it('an unmapped-capability signal is treated as reply-incapable (no dead-end reply form)', () => {
    // replyIncapable must be `capabilities?.[source]?.reply !== true`: a signal whose source is
    // missing from the capability table shows no reply form (defensive, spec 38).
    feedData.capabilities = { reddit: { reply: true } }; // no `web` entry at all
    feedData.items = [
      { source: 'web', externalId: 'w9', url: 'https://example.com/x', author: 'unmapped_src', text: 'looking for a tool', ts: new Date().toISOString(), intentScore: 30, intentTags: [], suggestedAction: 'watch' },
    ];
    renderPanel();
    const row = screen.getByText('unmapped_src').closest('li');
    expect(within(row).queryByRole('button', { name: /draft reply/i })).toBeNull();
  });



  // Spec 42 S7. "Pages worth writing" was the one Radar result you could not act on: a title, some
  // phrases, and homework, while the digest mailed the same title to your inbox with no mechanism.
  describe('the comparison backlog', () => {
    const withBacklog = () => { feedData.geo = { comparisonBacklog: [{ key: 'buffer', title: 'pendpost vs Buffer', buyerPhrases: ['alternative to buffer'], examples: ['https://x.test/1'] }], footprint: [] }; };

    it('drafts the page on one press once a blog and an agent are both connected', async () => {
      const user = userEvent.setup();
      withBacklog();
      accountsData = { wordpress: { authenticated: true } };
      renderPanel();
      // GEO is a collapsed strip; expand it to reach the backlog rows.
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      await user.click(screen.getByRole('button', { name: /draft it/i }));
      await waitFor(() => expect(radarDraftComparisonMock).toHaveBeenCalledWith('buffer'));
      // The row says what happened rather than snapping back to looking untouched.
      await waitFor(() => expect(screen.getByText(/drafted/i)).toBeInTheDocument());
    });

    it('with NO blog connected it names the fix instead of offering a button that could only fail', async () => {
      const user = userEvent.setup();
      withBacklog();
      accountsData = {}; // the owner's real state today: no wordpress, no ghost
      renderPanel();
      // GEO is a collapsed strip; expand it to reach the backlog card.
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      expect(screen.queryByRole('button', { name: /draft it/i })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /connect a blog/i }));
      // Not a dead end: it names the fix AND goes there (canon: every state offers a next action).
      expect(onNavigateMock).toHaveBeenCalledWith('setup', 'wordpress');
      expect(radarDraftComparisonMock).not.toHaveBeenCalled();
    });

    it('with MANY pages and no blog, the connect CTA renders ONCE per card, never once per row (DRY)', async () => {
      const user = userEvent.setup();
      // The row-level "connect a blog" prompt was identical on every backlog row - at scale that
      // is the same control repeated N times. The capability is the card's, so the CTA is too.
      feedData.geo = { comparisonBacklog: [
        { key: 'a', title: 'pendpost vs Buffer', buyerPhrases: ['alt to buffer'], examples: [] },
        { key: 'b', title: 'pendpost vs Hootsuite', buyerPhrases: ['alt to hootsuite'], examples: [] },
        { key: 'c', title: 'pendpost vs Later', buyerPhrases: ['alt to later'], examples: [] },
      ], footprint: [] };
      accountsData = {}; // no blog
      renderPanel();
      // GEO is a collapsed strip; expand it to reach the backlog card.
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      // All three titles render...
      expect(screen.getByText('pendpost vs Buffer')).toBeInTheDocument();
      expect(screen.getByText('pendpost vs Later')).toBeInTheDocument();
      // ...but exactly ONE connect-a-blog CTA, not three.
      expect(screen.getAllByRole('button', { name: /connect a blog/i })).toHaveLength(1);
    });

    it('with a blog but no live agent it does not offer to draft - nobody would write it', async () => {
      const user = userEvent.setup();
      withBacklog();
      accountsData = { wordpress: { authenticated: true } };
      healthData = agentNotLive();
      renderPanel();
      // Expand the collapsed GEO strip so the absence of "Draft it" is genuine, not just collapsed.
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      expect(screen.queryByRole('button', { name: /draft it/i })).not.toBeInTheDocument();
    });

    // The strip copy pluralizes in code (no plural engine in the i18n seam): one backlog
    // item must never read "1 pages worth writing".
    it('the collapsed strip says "1 page" for a single backlog item and "{n} pages" beyond', () => {
      withBacklog(); // exactly one item
      const { unmount } = renderPanel();
      expect(screen.getByText('1 page worth writing for AI answers')).toBeInTheDocument();
      unmount();
      feedData.geo = { comparisonBacklog: [
        { key: 'a', title: 'pendpost vs Buffer', buyerPhrases: [], examples: [] },
        { key: 'b', title: 'pendpost vs Hootsuite', buyerPhrases: [], examples: [] },
      ], footprint: [] };
      renderPanel();
      expect(screen.getByText('2 pages worth writing for AI answers')).toBeInTheDocument();
    });

    // G8 (ux-audit 2026-08-04): a backlog row had exactly two outcomes - draft it, or stare
    // at it forever. The quiet overflow (the signal row's own pattern) adds the third:
    // decline it, durably, via the SAME triage write signals use.
    it('a backlog row can be declined: overflow > Dismiss writes durable backlog triage', async () => {
      const user = userEvent.setup();
      withBacklog();
      renderPanel();
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      const row = screen.getByText('pendpost vs Buffer').closest('li');
      await user.click(within(row).getByRole('button', { name: /more actions/i }));
      await user.click(within(row).getByRole('menuitem', { name: /dismiss/i }));
      await waitFor(() => expect(radarBacklogTriageMock).toHaveBeenCalledWith('buffer', 'dismiss'));
      // The overflow carries NO watch item - a backlog entry has no thread to pin.
      expect(radarTriageMock).not.toHaveBeenCalled();
    });

    it('the backlog overflow offers Dismiss only, never a dead Watch item', async () => {
      const user = userEvent.setup();
      withBacklog();
      renderPanel();
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      const row = screen.getByText('pendpost vs Buffer').closest('li');
      await user.click(within(row).getByRole('button', { name: /more actions/i }));
      expect(within(row).getAllByRole('menuitem')).toHaveLength(1);
      expect(within(row).queryByRole('menuitem', { name: /watch/i })).not.toBeInTheDocument();
    });

    // The Radar-local overflow is a second implementation of the same affordance, so it drifted
    // apart from ui/RowMenu: its items rendered ~32px while the trigger already carried a 44px
    // hit box. Both now take MENU_ITEM from recipes.js, and this is the lock on that.
    it('its menu items are real 44px rows, from the shared MENU_ITEM recipe', async () => {
      const user = userEvent.setup();
      withBacklog();
      renderPanel();
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      const row = screen.getByText('pendpost vs Buffer').closest('li');
      await user.click(within(row).getByRole('button', { name: /more actions/i }));
      for (const item of within(row).getAllByRole('menuitem')) {
        expect(item).toHaveClass('min-h-11');
        expect(item.className).toMatch(/\btext-sm\b/); // the text size is unchanged
      }
    });

    // US-RAD-32: the VISIBLE label is the source domain (never a bare "#1" the
    // reader has to gamble on); an unparseable url falls back to the number.
    it('a backlog example link shows its thread domain as the visible label', async () => {
      const user = userEvent.setup();
      withBacklog(); // examples: ['https://x.test/1']
      renderPanel();
      await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
      const link = screen.getByRole('link', { name: 'x.test' });
      expect(link).toHaveAttribute('href', 'https://x.test/1');
      expect(link).toHaveTextContent('x.test');
    });
  });

  // The scan-legibility work: an empty result that explains itself and offers a way out (WS2),
  // the KI-Sichtbarkeit recheck (WS3), and the ungated Reddit standing gauge (WS4).
  describe('scan legibility (WS2/WS3/WS4)', () => {
    const doneJob = (over = {}) => ({ id: 'job-x', queryId: null, providerId: 'claude-code', startedAt: new Date(Date.now() - 60000).toISOString(), finishedAt: new Date().toISOString(), state: 'done', accepted: 0, dropped: 0, deduped: 0, exitCode: 0, reason: null, tail: null, suggestions: [], activity: [], ...over });

    it('WS2: an empty result promotes the agent verdict and offers one-click add-search chips', async () => {
      const user = userEvent.setup();
      feedData.items = [];
      feedData.jobs = [doneJob({
        tail: 'These threads were all about hiring coaches, not scheduling tools.',
        suggestions: [{ label: 'Coaching software comparison', keywords: ['coaching software', 'coaching platform'], reason: 'closer to your niche' }],
      })];
      renderPanel();
      expect(screen.getAllByText(/all about hiring coaches/i).length).toBeGreaterThan(0);
      // The suggestion is an actionable chip; clicking it adds the query via the existing saveConfig.
      const chip = screen.getByRole('button', { name: /Coaching software comparison/i });
      await user.click(chip);
      await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
      const patch = saveConfigMock.mock.calls[0][1];
      expect(patch.posting.radar.queries.some((q) => q.label === 'Coaching software comparison' && q.enabled === true)).toBe(true);
    });

    it('WS2: a suggestion already saved as a query does not reappear as a chip', () => {
      feedData.items = [];
      configData = radarOn([{ id: 'q1', label: 'Coaching software comparison', enabled: true, sources: ['reddit'], keywords: ['x'] }]);
      feedData.jobs = [doneJob({ tail: 'nothing on topic', suggestions: [{ label: 'Coaching software comparison', keywords: ['x'] }] })];
      renderPanel();
      expect(screen.queryByRole('button', { name: /Coaching software comparison/i })).not.toBeInTheDocument();
    });

    it('WS3: the KI-Sichtbarkeit card offers a recheck that runs a geo-scoped scan', async () => {
      const user = userEvent.setup();
      // Default feedData.geo carries a buyingQuestion + footprint; default health is agent-live.
      renderPanel();
      // The GEO strip is a collapsed one-liner; open it to reach the footprint card.
      await user.click(screen.getByRole('button', { name: /named in AI answers/i }));
      const recheck = screen.getByRole('button', { name: /check now/i });
      await user.click(recheck);
      await waitFor(() => expect(radarAgentScanMock).toHaveBeenCalledWith({ scope: 'geo' }));
    });

    it('WS4: with Reddit scanned but warmth unmeasured, the gauge stays hidden (no fabricated number, no redundant connect nudge)', () => {
      // Reddit is a searchable lane, no warm-up query, warmth never measured. The gauge used to
      // render a "connect Reddit" chip here, a second nudge for a connect path that already
      // exists. The gauge now shows nothing until there is real warmth.
      feedData.capabilities = { reddit: { reply: true, search: true }, hackernews: { reply: false, search: true } };
      renderPanel();
      expect(screen.queryByText(/connect reddit to track karma/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/reddit karma/i)).not.toBeInTheDocument();
    });
  });
});

// ---- Spec 50 S5: what "Respond for me" did or will do, in the row's status slot ----------
// Every state is VISIBLE text with an icon (never colour alone, never hover-only), the facts
// behind it are focus-reachable, and the two destructive-ish moves (Cancel before it goes out,
// Undo after) live in the row overflow with an inline confirm in front of the irreversible one.
describe('Radar panel - spec 50 S5 engage states', () => {
  // One reddit signal, whose engage row the case under test shapes.
  const withEngage = (engage, extra = {}) => {
    feedData.items = [{
      source: 'reddit', externalId: 'r1', url: 'https://mock.reddit/1', author: 'high_intent',
      community: 'r/socialmedia', text: 'What tool should I use to schedule posts?',
      ts: new Date().toISOString(), intentScore: 82, intentTags: ['buying-question'],
      suggestedAction: 'reply', engage, ...extra,
    }];
  };
  const AT = '2026-09-10T08:00:00.000Z';
  // The page header carries its OWN "More actions" overflow, so a row's menu is always
  // reached through that row, never through a global query.
  const rowOverflow = () => within(document.getElementById(`radar-sig-${encodeURIComponent('reddit r1')}`)).getByRole('button', { name: /more actions/i });

  it('queued: names the kinds and the time it goes out', () => {
    withEngage({ actionId: 'a1', status: 'queued', waitingOn: null, kinds: ['reply', 'like'], releaseAt: AT });
    renderPanel();
    expect(screen.getByText(/^reply, like · /)).toBeInTheDocument();
  });

  it('every waiting reason has its own words, never a raw enum', () => {
    const cases = [
      ['cap', /tomorrow .* · daily limit/i],
      ['hours', /tonight .* · outside hours/i],
      ['catchup', /catching up · /i],
      ['chrome', /^waiting for chrome$/i],
      ['lane', /^platform off$/i],
      ['lanePaused', /cooling down · resumes /i],
      ['paused', /^paused$/i],
    ];
    for (const [waitingOn, re] of cases) {
      withEngage({ actionId: 'a1', status: 'queued', waitingOn, kinds: ['reply'], releaseAt: AT });
      const { unmount } = renderPanel();
      expect(screen.getByText(re), waitingOn).toBeInTheDocument();
      unmount();
    }
  });

  it('posting soon counts the grace window down; posting now says so', () => {
    withEngage({ actionId: 'a1', status: 'posting_soon', waitingOn: null, kinds: ['repost'], graceUntil: new Date(Date.now() + 12 * 60_000).toISOString() });
    const { unmount } = renderPanel();
    expect(screen.getByText(/posting in 12 min/i)).toBeInTheDocument();
    unmount();
    withEngage({ actionId: 'a1', status: 'releasing', waitingOn: null, kinds: ['reply'] });
    renderPanel();
    expect(screen.getByText(/posting now/i)).toBeInTheDocument();
  });

  it('done: links the answer and names what else it did', () => {
    withEngage({ actionId: 'a1', status: 'done', waitingOn: null, kinds: ['reply', 'like', 'follow'], doneAt: AT, result: { permalink: 'https://mock.reddit/1/answer' } });
    renderPanel();
    const link = screen.getByRole('link', { name: /replied /i });
    expect(link).toHaveAttribute('href', 'https://mock.reddit/1/answer');
    expect(screen.getByText(/\+ like, follow/i)).toBeInTheDocument();
  });

  it('dry run: "would have replied" only when the post box was actually reached (D19)', () => {
    withEngage({ actionId: 'a1', status: 'dry_run', waitingOn: null, kinds: ['reply'], dryRun: true, result: { composerFound: true } });
    const { unmount } = renderPanel();
    expect(screen.getByText(/would have replied/i)).toBeInTheDocument();
    unmount();
    withEngage({ actionId: 'a1', status: 'dry_run', waitingOn: null, kinds: ['reply'], dryRun: true, result: { composerFound: false } });
    renderPanel();
    expect(screen.getByText(/could not reach the post box on Reddit/i)).toBeInTheDocument();
    expect(screen.queryByText(/would have replied/i)).not.toBeInTheDocument();
  });

  it('skipped: the reason is humanized, and a community rule can be re-checked (row 7e5)', async () => {
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'skipped', waitingOn: null, kinds: ['reply'], reason: 'community_rule' });
    renderPanel();
    expect(screen.getByText(/skipped · this community bans automated posts/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /check rules again/i }));
    await waitFor(() => expect(engageCommunityRecheckMock).toHaveBeenCalledWith('reddit', 'r/socialmedia'));
  });

  // "Check rules again" clears the cached rule; the skipped row stays as it is until the next
  // scan, so before this the click left the row identical. It now spins for the minimum, says
  // what it did, and dates a repeat (also a repeated identical failure).
  it('Check rules again spins, then says what it did; a repeat is dated', async () => {
    recheckTiming.minBusyMs = MIN_BUSY_MS;
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'skipped', waitingOn: null, kinds: ['reply'], reason: 'community_rule' });
    renderPanel();
    const btn = () => screen.getByRole('button', { name: /check rules again/i });
    await user.click(btn());
    await new Promise((r) => { setTimeout(r, MIN_BUSY_MS / 2); });
    expect(btn()).toHaveAttribute('aria-busy', 'true');
    expect(btn()).toBeDisabled();
    expect(await screen.findByText(/^Checked at .+\. The next scan reads this community's rules again\.$/, {}, { timeout: 2000 })).toBeInTheDocument();
    recheckTiming.minBusyMs = 0;
    await waitFor(() => expect(btn()).not.toBeDisabled());
    await user.click(btn());
    expect(await screen.findByText(/checked again at .+, no change/i)).toBeInTheDocument();
  });

  it('Check rules again: a repeated identical failure is dated', async () => {
    engageCommunityRecheckMock.mockImplementation(() => Promise.reject(new TypeError('Load failed')));
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'skipped', waitingOn: null, kinds: ['reply'], reason: 'community_rule' });
    renderPanel();
    const btn = () => screen.getByRole('button', { name: /check rules again/i });
    await user.click(btn());
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Could not check the rules again\. Could not reach your local pendpost\. Is it running\?$/);
    await waitFor(() => expect(btn()).not.toBeDisabled());
    await user.click(btn());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/checked again at .+, no change/i));
    engageCommunityRecheckMock.mockImplementation(() => Promise.resolve({ ok: true }));
  });

  it('a skip decision with no action row still says so, in your words', () => {
    feedData.items = [{
      source: 'reddit', externalId: 'r1', url: 'https://mock.reddit/1', author: 'high_intent',
      community: 'r/socialmedia', text: 'chatter', ts: new Date().toISOString(), intentScore: 20,
      decision: { kind: 'skip', reason: 'owner' },
    }];
    renderPanel();
    expect(screen.getByText(/skipped by you/i)).toBeInTheDocument();
  });

  it('handed to you / undone / cancelled each have their own sentence', () => {
    withEngage({ actionId: 'a1', status: 'failed', waitingOn: null, kinds: ['reply'], rung: 4 });
    const { unmount } = renderPanel();
    expect(screen.getByText(/could not post on Reddit · handed to you/i)).toBeInTheDocument();
    unmount();
    withEngage({ actionId: 'a1', status: 'undone', waitingOn: null, kinds: ['reply'], undoneAt: AT });
    const second = renderPanel();
    expect(screen.getByText(/undone /i)).toBeInTheDocument();
    second.unmount();
    withEngage({ actionId: 'a1', status: 'cancelled', waitingOn: null, kinds: ['reply'] });
    renderPanel();
    expect(screen.getByText(/cancelled by you/i)).toBeInTheDocument();
  });

  it('the detail is focus-reachable, not a hover-only reveal', () => {
    withEngage({ actionId: 'a1', status: 'queued', waitingOn: 'cap', kinds: ['reply', 'like'], releaseAt: AT, rung: 2 });
    renderPanel();
    const status = screen.getByText(/tomorrow .* · daily limit/i);
    expect(status).toHaveAttribute('tabindex', '0');
    const describedBy = status.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const detail = document.getElementById(describedBy);
    expect(detail).toHaveTextContent(/planned: reply, like/i);
    expect(detail).toHaveTextContent(/tried 2 times, then handed to you/i);
  });

  it('Cancel sits in the row overflow while a row has not gone out (row 5)', async () => {
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'posting_soon', waitingOn: null, kinds: ['repost'], graceUntil: new Date(Date.now() + 10 * 60_000).toISOString() });
    renderPanel();
    await user.click(rowOverflow());
    await user.click(await screen.findByRole('menuitem', { name: /^cancel$/i }));
    await waitFor(() => expect(engageCancelMock).toHaveBeenCalledWith('a1'));
  });

  it('Undo asks inline before it deletes anything public (row 11)', async () => {
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'done', waitingOn: null, kinds: ['reply'], doneAt: AT, result: { permalink: 'https://mock.reddit/1/answer' } });
    renderPanel();
    await user.click(rowOverflow());
    await user.click(await screen.findByRole('menuitem', { name: /^undo$/i }));
    // The confirm is INLINE in the row, and nothing has run yet.
    expect(screen.getByText(/delete this reply on Reddit\?/i)).toBeInTheDocument();
    expect(engageUndoMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /^keep$/i }));
    expect(screen.queryByText(/delete this reply on Reddit\?/i)).not.toBeInTheDocument();
    // Asking again and confirming runs the reverse action.
    await user.click(rowOverflow());
    await user.click(await screen.findByRole('menuitem', { name: /^undo$/i }));
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(engageUndoMock).toHaveBeenCalledWith('a1'));
  });

  it('where the platform cannot recall the action, the row says so and offers no Delete', async () => {
    const user = userEvent.setup();
    withEngage({ actionId: 'a1', status: 'done', waitingOn: null, kinds: ['dm'], doneAt: AT, result: { permalink: null, recallable: false } });
    renderPanel();
    await user.click(rowOverflow());
    await user.click(await screen.findByRole('menuitem', { name: /^undo$/i }));
    expect(screen.getByText(/cannot be recalled on Reddit/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
  });

  it('an ordinary signal with no engage row is untouched by the feature', () => {
    renderPanel();
    expect(screen.queryByText(/waiting for chrome/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/posting now/i)).not.toBeInTheDocument();
  });
});

describe('Radar panel - spec 50 feed line + Pause glyph', () => {
  it('one line for the whole feed says how many actions wait for Chrome (row 7e)', () => {
    engageRuntime = { mode: 'live', paused: false, lanes: {}, today: {}, waitingForChrome: 6 };
    renderPanel();
    const lines = screen.getAllByText(/waiting for chrome · 6 actions/i);
    expect(lines).toHaveLength(1);
  });

  it('the Pause glyph appears only while the policy is armed', () => {
    engageRuntime = { mode: 'off', paused: false, lanes: {}, today: {}, waitingForChrome: 0 };
    configData.posting.radar.engage = { mode: 'off', paused: false, lanes: {} };
    const { unmount } = renderPanel();
    expect(screen.queryByRole('button', { name: /^pause$/i })).not.toBeInTheDocument();
    unmount();
    configData.posting.radar.engage = { mode: 'live', paused: false, lanes: {} };
    engageRuntime = { mode: 'live', paused: false, lanes: {}, today: {}, waitingForChrome: 0 };
    renderPanel();
    expect(screen.getByRole('button', { name: /^pause$/i })).toBeInTheDocument();
  });

  it('pausing is immediate and the toast carries Resume back (row 12)', async () => {
    const user = userEvent.setup();
    configData.posting.radar.engage = { mode: 'live', paused: false, lanes: {} };
    engageRuntime = { mode: 'live', paused: false, lanes: {}, today: {}, waitingForChrome: 0 };
    renderPanel();
    await user.click(screen.getByRole('button', { name: /^pause$/i }));
    await waitFor(() => expect(engagePauseMock).toHaveBeenCalledWith(true));
    // No confirmation popover anywhere on the way.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const toast = await screen.findByRole('status');
    expect(toast).toHaveTextContent(/paused/i);
    await user.click(within(toast).getByRole('button', { name: /^resume$/i }));
    await waitFor(() => expect(engagePauseMock).toHaveBeenCalledWith(false));
  });

  it('a paused policy flips the header glyph to Resume', () => {
    configData.posting.radar.engage = { mode: 'live', paused: true, lanes: {} };
    engageRuntime = { mode: 'live', paused: true, lanes: {}, today: {}, waitingForChrome: 0 };
    renderPanel();
    expect(screen.getByRole('button', { name: /^resume$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^pause$/i })).not.toBeInTheDocument();
  });
});

// "Respond for me" itself (off, dry run, live, pause) is covered in radar-respond.test.jsx.
describe('Radar panel - the way to "Respond for me"', () => {
  const openMenu = async (user) => {
    const headerCluster = screen.getByRole('button', { name: /scan now/i }).parentElement;
    await user.click(within(headerCluster).getByRole('button', { name: /more actions/i }));
  };
  it('"Watch" beside the author keeps the account; the post itself is kept from the menu', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], source: 'mastodon', externalId: 'm9', author: 'lea_faehrt' }, feedData.items[1]];
    configData.posting.radar.watchlist = { mastodon: ['other'] };
    renderPanel();
    const row = screen.getByText('lea_faehrt').closest('li');
    await user.click(within(row).getByRole('button', { name: 'Watch lea_faehrt' }));
    await waitFor(() => expect(saveConfigMock.mock.calls[0]?.[1]).toEqual({ posting: { radar: { watchlist: { mastodon: ['other', 'lea_faehrt'] } } } }));
    // Hacker News has no list of watched accounts, so its rows carry no such button.
    expect(screen.getAllByRole('button', { name: /^watch /i })).toHaveLength(1);
  });

  it('with a network that can answer, the choice stands on the page and the menu has no second way', async () => {
    const user = userEvent.setup();
    engageRuntime = { mode: 'off', paused: false, today: {}, waitingForChrome: 0, lanes: { mastodon: { usable: false, reason: 'checking', credential: 'live' } } };
    renderPanel();
    expect(document.querySelector('[data-respond-for-me]')).not.toBeNull();
    await openMenu(user);
    expect(screen.queryByRole('menuitem', { name: /set up auto-reply/i })).toBeNull();
  });
});

// ---- judge round 2 (fresh eyes): honest notice heading, header load, hit areas ----------
describe('Radar panel - judge round 2', () => {
  const noScanYet = () => { delete feedData.lastScan; feedData.jobs = []; feedData.items = []; };

  it('a never-connected lane with no scan run makes NO "last scan" claim', () => {
    noScanYet();
    feedData.sources = { bluesky: { ok: false, error: 'not_connected', scope: 'app-password', at: new Date().toISOString() } };
    renderPanel();
    const card = screen.getByRole('status', { name: '' });
    expect(card.textContent).toMatch(/Bluesky: not connected\./);
    expect(screen.queryByText(/unreachable in the last scan/i)).toBeNull();
  });

  it('a not-connected lane after a scan still makes no "unreachable" claim (a setup gap, not a failure)', () => {
    feedData.sources = { reddit: { ok: false, error: 'not_connected', at: new Date().toISOString() } };
    renderPanel();
    expect(screen.getByRole('status', { name: '' }).textContent).toMatch(/Reddit/);
    expect(screen.queryByText(/unreachable in the last scan/i)).toBeNull();
  });

  it('a lane that a real scan tried and failed DOES carry the heading', () => {
    feedData.sources = { hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() } };
    renderPanel();
    const card = screen.getByRole('status', { name: '' });
    expect(within(card).getByText('Unreachable in the last scan')).toBeInTheDocument();
  });

  it('the German heading shows only for a real failure, and the Bluesky sentence ends with a period', () => {
    feedData.sources = {
      hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() },
      bluesky: { ok: false, error: 'not_connected', at: new Date().toISOString() },
    };
    renderPanel({ locale: 'de-CH' });
    expect(screen.getByText('Im letzten Scan nicht erreichbar')).toBeInTheDocument();
    expect(screen.getByText('Bluesky: Nicht verbunden.')).toBeInTheDocument();
  });

});

// ---- final judge (release round): tap-target spacing, one empty-state truth, honest heading ----
describe('Radar panel - final judge fixes', () => {
  it('the "unreachable" heading heads only the lanes a scan tried; a never-connected lane sits outside its group', () => {
    feedData.sources = {
      hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() },
      bluesky: { ok: false, error: 'not_connected', at: new Date().toISOString() },
    };
    renderPanel();
    const heading = screen.getByText('Unreachable in the last scan');
    const group = heading.parentElement;
    expect(group.textContent).toMatch(/Hacker News/);
    expect(group.textContent).not.toMatch(/Bluesky/);
    expect(screen.getByRole('status', { name: '' }).textContent).toMatch(/Bluesky: not connected\./);
  });
});

// ---- r5: the never-connected lane leaves the "unreachable" CARD, not just its DOM group ----
describe('Radar panel - r5 honest heading', () => {
  // final2 judge (radar-judge2/11): cb122369 moved the never-connected line into its own DOM
  // group, but that group sat inside the SAME painted card as the heading, only a hairline
  // below it, so a sighted owner still read Bluesky as "unreachable in the last scan". The
  // previous test checked the DOM group, not the card the eye groups by. The gap line now
  // gets its own card, exactly as it looks when it stands alone.
  it('the never-connected line sits in its own card, outside the card that carries the heading', () => {
    feedData.sources = {
      hackernews: { ok: false, error: 'engine_failure', at: new Date().toISOString() },
      bluesky: { ok: false, error: 'not_connected', at: new Date().toISOString() },
    };
    renderPanel({ locale: 'de-CH' });
    const headedCard = screen.getByText('Im letzten Scan nicht erreichbar').closest('.rounded-xl');
    expect(headedCard.textContent).toMatch(/Hacker News/);
    expect(headedCard.textContent).not.toMatch(/Bluesky/);
    const gapCard = screen.getByText(/^Bluesky: Nicht verbunden\./).closest('.rounded-xl');
    expect(gapCard).not.toBe(headedCard);
    expect(gapCard.textContent).not.toMatch(/nicht erreichbar/);
  });

  it('alone, the never-connected line keeps its one card and no heading', () => {
    feedData.sources = { bluesky: { ok: false, error: 'not_connected', at: new Date().toISOString() } };
    renderPanel({ locale: 'de-CH' });
    const status = screen.getByRole('status', { name: '' });
    expect(status.querySelectorAll('.rounded-xl')).toHaveLength(1);
    expect(status.textContent).not.toMatch(/nicht erreichbar/);
  });
});

// Raw-error sweep (phase 3): every Radar page failure is ONE plain sentence; the server's or the
// engine's raw line rides the shared "?" only, never inline.
describe('Radar panel - failures speak a plain sentence, raw line behind the "?"', () => {
  const alertWith = async (text) => (await screen.findByText(text)).closest('[role="alert"]');
  const rawBehindTip = (raw) => screen.getAllByRole('button', { name: /more about this/i })
    .some((b) => document.getElementById(b.getAttribute('aria-describedby'))?.textContent === raw);

  it('a failed scan start says "Scan failed"; the raw server line is only the "?" description', async () => {
    const user = userEvent.setup();
    radarAgentScanMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    await user.click(screen.getByRole('button', { name: /scan now/i }));
    const alert = await alertWith('Scan failed, try again');
    expect(alert).not.toBeNull();
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip('HTTP 500 internal')).toBe(true);
  });

  it('a message-less scan failure still leaves the plain sentence as the alert', async () => {
    const user = userEvent.setup();
    radarAgentScanMock.mockRejectedValueOnce(new Error());
    renderPanel();
    await user.click(screen.getByRole('button', { name: /scan now/i }));
    expect(await alertWith('Scan failed, try again')).not.toBeNull();
  });

  it('a failed enable (config write) says the save sentence, raw line behind the "?"', async () => {
    const user = userEvent.setup();
    configData = radarOff();
    saveConfigMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    await user.click(screen.getByRole('button', { name: /enable for this project/i }));
    const alert = await alertWith('Could not save, try again');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip('HTTP 500 internal')).toBe(true);
  });

  it('a failed pause says "Could not pause." and nothing raw inline', async () => {
    const user = userEvent.setup();
    configData.posting.radar.engage = { mode: 'live', paused: false, lanes: {} };
    engageRuntime = { mode: 'live', paused: false, lanes: {}, today: {}, waitingForChrome: 0 };
    engagePauseMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    await user.click(screen.getByRole('button', { name: /^pause$/i }));
    const alert = await alertWith('Could not pause.');
    expect(alert).not.toHaveTextContent(/HTTP 500|Could not save/);
    expect(rawBehindTip('HTTP 500 internal')).toBe(true);
  });
});

// Raw-error sweep (phase 3): a signal row's own failures (queue a reply, record a copy-posted
// marker, repair a manual mark, draft or dismiss a backlog page, cancel a Respond-for-me row)
// are ONE plain sentence; the raw server line rides the shared "?" only, never inline.
describe('Radar feed rows - failures speak a plain sentence, raw line behind the "?"', () => {
  const rawBehindTip = (scope, raw) => within(scope).getAllByRole('button', { name: /more about this/i })
    .some((b) => document.getElementById(b.getAttribute('aria-describedby'))?.textContent === raw);
  const copyItem = () => [{
    source: 'hackernews', externalId: 'h2', url: 'https://mock.hn/2', author: 'pain_point',
    community: 'news.ycombinator.com', text: 'every scheduler I tried is overpriced or unusable',
    ts: new Date().toISOString(), intentScore: 70, scoredBy: 'agent', reason: 'open pain point',
    draft: { text: 'We hit the same wall; happy to share what worked.', mode: 'copy', ts: new Date().toISOString() },
  }];

  it('a failed reply queue says the reply sentence; the raw server line is only the "?"', async () => {
    const user = userEvent.setup();
    radarQueueReplyMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /draft reply/i }));
    await user.type(within(row).getByRole('textbox'), 'my typed reply');
    await user.click(within(row).getByRole('button', { name: /^queue reply$/i }));
    const alert = await within(row).findByRole('alert');
    expect(alert).toHaveTextContent('Could not queue the reply, try again');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip(row, 'HTTP 500 internal')).toBe(true);
  });

  it('a message-less reply queue failure still leaves the plain sentence as the alert', async () => {
    const user = userEvent.setup();
    radarQueueReplyMock.mockRejectedValueOnce(new Error());
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /draft reply/i }));
    await user.type(within(row).getByRole('textbox'), 'my typed reply');
    await user.click(within(row).getByRole('button', { name: /^queue reply$/i }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('Could not queue the reply, try again');
  });

  it('a failed copy-posted mark says the record sentence; the raw server line is only the "?"', async () => {
    feedData.items = copyItem();
    radarMarkCopyPostedMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    vi.spyOn(window, 'open').mockImplementation(() => null);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
    const user = userEvent.setup();
    renderPanel();
    const row = screen.getByText('pain_point').closest('li');
    await user.click(within(row).getByRole('button', { name: /copy reply & open thread/i }));
    await user.click(await within(row).findByRole('button', { name: /^posted$/i }));
    const line = await within(row).findByText('Could not record this. Please try again.');
    expect(line).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip(row, 'HTTP 500 internal')).toBe(true);
  });

  it('a failed manual-mark link repair says the record sentence; the raw server line is only the "?"', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], replied: { url: null, via: 'manual', postId: 'radar-x-1', campaign: 'c1' }, repliedUrl: null }];
    markPostedMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    const row = screen.getByText('high_intent').closest('li');
    await user.click(within(row).getByRole('button', { name: /add link/i }));
    await user.type(within(row).getByRole('textbox', { name: /link to the published post/i }), 'https://x.com/op/status/9');
    await user.click(within(row).getByRole('button', { name: /posted/i }));
    const line = await within(row).findByText('Could not record this. Please try again.');
    expect(line).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip(row, 'HTTP 500 internal')).toBe(true);
  });

  it('a failed backlog draft says the draft sentence; the raw server line is only the "?"', async () => {
    const user = userEvent.setup();
    feedData.geo = { comparisonBacklog: [{ key: 'buffer', title: 'pendpost vs Buffer', buyerPhrases: ['alternative to buffer'], examples: ['https://x.test/1'] }], footprint: [] };
    accountsData = { wordpress: { authenticated: true } };
    radarDraftComparisonMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    await user.click(screen.getByRole('button', { name: /worth writing for AI answers/i }));
    await user.click(screen.getByRole('button', { name: /draft it/i }));
    const row = screen.getByText('pendpost vs Buffer').closest('li');
    const alert = await within(row).findByRole('alert');
    expect(alert).toHaveTextContent('Could not draft this page.');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip(row, 'HTTP 500 internal')).toBe(true);
  });

  it('a failed Respond-for-me cancel says "Could not cancel." and nothing raw inline', async () => {
    const user = userEvent.setup();
    feedData.items = [{
      source: 'reddit', externalId: 'r1', url: 'https://mock.reddit/1', author: 'high_intent',
      community: 'r/socialmedia', text: 'What tool should I use to schedule posts?',
      ts: new Date().toISOString(), intentScore: 82, intentTags: ['buying-question'], suggestedAction: 'reply',
      engage: { actionId: 'a1', status: 'posting_soon', waitingOn: null, kinds: ['repost'], graceUntil: new Date(Date.now() + 10 * 60_000).toISOString() },
    }];
    engageCancelMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderPanel();
    const row = document.getElementById(`radar-sig-${encodeURIComponent('reddit r1')}`);
    await user.click(within(row).getByRole('button', { name: /more actions/i }));
    await user.click(await screen.findByRole('menuitem', { name: /^cancel$/i }));
    const alert = await within(row).findByRole('alert');
    expect(alert).toHaveTextContent(/^Could not cancel\.$/);
    expect(rawBehindTip(row, 'HTTP 500 internal')).toBe(true);
  });
});

describe('Radar panel - By search: precision and the query tuner (relevance plan 1d/1e)', () => {
  const openBySearch = async (user) => {
    renderPanel();
    await user.click(screen.getByRole('button', { name: /how good each search is/i }));
  };
  const withTune = () => {
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'q1' }, feedData.items[1]];
    feedData.queryStats = { q1: { shown: 20, less: 1, done: 7, drafted: 1, replied: 2, since: new Date().toISOString() } };
    feedData.tune = {
      proposals: [{ id: 'tp1', queryId: 'q1', kind: 'keywords', add: ['Buffer alternative', 'Hootsuite too expensive'], why: 'x', status: 'open' }],
      log: [{ id: 'tl1', queryId: 'q1', kind: 'excludeKeywords', added: ['NFL'], before: [], after: ['NFL'], auto: true }],
      lastRunAt: null,
    };
  };

  it('shows each search\'s precision next to its count, with the raw figures a hover away', async () => {
    const user = userEvent.setup();
    withTune();
    await openBySearch(user);
    const row = screen.getAllByText('scheduling')[0].closest('li');
    expect(within(row).getByText('90% relevant')).toBeInTheDocument();
    expect(within(row).queryByText(/suggestion/i)).toBeInTheDocument();
  });

  it('hides the tuner lines and the precision when there is nothing to show', async () => {
    const user = userEvent.setup();
    feedData.items = [{ ...feedData.items[0], matchedQuery: 'q1' }, feedData.items[1]];
    await openBySearch(user);
    const row = screen.getAllByText('scheduling')[0].closest('li');
    expect(within(row).queryByText(/relevant/)).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /^apply$/i })).not.toBeInTheDocument();
    expect(within(row).queryByText(/tuned automatically/i)).not.toBeInTheDocument();
  });

  it('a proposal applies with a spinner while it runs, then asks the server and refreshes', async () => {
    const user = userEvent.setup();
    withTune();
    let release;
    radarTuneMock.mockImplementation(() => new Promise((r) => { release = r; }));
    await openBySearch(user);
    const row = screen.getAllByText('scheduling')[0].closest('li');
    expect(within(row).getByText('add keywords: Buffer alternative, Hootsuite too expensive')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /^apply$/i }));
    expect(radarTuneMock).toHaveBeenCalledWith('apply', { proposalId: 'tp1' });
    // Busy: both of the line's buttons hold until the answer lands.
    expect(within(row).getByRole('button', { name: /^apply$/i })).toBeDisabled();
    expect(within(row).getByRole('button', { name: /^dismiss$/i })).toBeDisabled();
    release({ ok: true });
    await waitFor(() => expect(within(row).getByRole('button', { name: /^apply$/i })).not.toBeDisabled());
  });

  it('a refused apply stays inline under the line, and nothing is applied', async () => {
    const user = userEvent.setup();
    withTune();
    radarTuneMock.mockImplementation(() => Promise.reject(Object.assign(new Error('the search already has these values'), { code: 'invalid_input' })));
    await openBySearch(user);
    const row = screen.getAllByText('scheduling')[0].closest('li');
    await user.click(within(row).getByRole('button', { name: /^apply$/i }));
    expect(await within(row).findByRole('alert')).toHaveTextContent(/not applied/i);
    // The line stays, so the owner can still dismiss it.
    expect(within(row).getByRole('button', { name: /^dismiss$/i })).not.toBeDisabled();
  });

  it('a proposal dismisses, and an auto-applied change undoes', async () => {
    const user = userEvent.setup();
    withTune();
    await openBySearch(user);
    const row = screen.getAllByText('scheduling')[0].closest('li');
    await user.click(within(row).getByRole('button', { name: /^dismiss$/i }));
    await waitFor(() => expect(radarTuneMock).toHaveBeenCalledWith('dismiss', { proposalId: 'tp1' }));
    expect(within(row).getByText(/tuned automatically/i)).toBeInTheDocument();
    expect(within(row).getByText('added exclusions: NFL')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /^undo$/i }));
    await waitFor(() => expect(radarTuneMock).toHaveBeenCalledWith('undo', { logId: 'tl1' }));
  });

  it('a search with a proposal but no signal in the feed still gets its row', async () => {
    const user = userEvent.setup();
    withTune();
    feedData.items = [feedData.items[1]];
    await openBySearch(user);
    expect(screen.getByText('scheduling')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^apply$/i })).toBeInTheDocument();
  });

  it('renders the German copy with real umlauts', async () => {
    const user = userEvent.setup();
    withTune();
    renderPanel({ locale: 'de-CH' });
    await user.click(screen.getByRole('button', { name: /^wie gut/i }));
    expect(screen.getByRole('button', { name: /^übernehmen$/i })).toBeInTheDocument();
    expect(screen.getByText('90 % relevant')).toBeInTheDocument();
    expect(screen.getByText('Ausschlüsse ergänzt: NFL')).toBeInTheDocument();
  });
});
