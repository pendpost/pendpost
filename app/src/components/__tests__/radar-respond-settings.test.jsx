import { render, screen, waitFor, within } from '@testing-library/react';
import { chooseOption } from '../../test-utils/select.js';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RespondSettings from '../radar/RespondSettings.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import en from '../../locales/en.json';

// "Respond for me", the detail in the window of the Radar gear: the networks and the drafting limits.
const CONFIG_REV = 'rev-1';
const saveConfigMock = vi.fn(() => Promise.resolve({ ok: true }));
const setSchedulerRunningMock = vi.fn(() => Promise.resolve({ ok: true }));
const revokeAutonomyMock = vi.fn(() => Promise.resolve({ ok: true, reverted: 2 }));
const engageProbeMock = vi.fn(() => Promise.resolve({ ok: true }));
// The out-of-band config re-read the stale-rev retry uses. It answers with a NEWER rev, which is
// the whole point: a platform verb wrote config, so the rev the card is holding is one behind.
const FRESH_REV = 'rev-2';
const fetchConfigMock = vi.fn(() => Promise.resolve({ ok: true, rev: FRESH_REV, posting }));
const engageConfirmHandleMock = vi.fn(() => Promise.resolve({ ok: true }));
const resumeLaneMock = vi.fn(() => Promise.resolve({ ok: true }));
let posting;
let engageRuntime;
let accountsData;
let autonomyData;
let healthData;

vi.mock('../../lib/api.js', async (importOriginal) => { const real = await importOriginal(); return {
  useConfig: () => ({ data: { ok: true, rev: CONFIG_REV, posting }, isLoading: false }),
  useAccounts: () => ({ data: accountsData }),
  usePendpostHealth: () => ({ data: healthData }),
  useAutonomy: () => ({ data: autonomyData }),
  useEngage: () => ({ data: engageRuntime }),
  useActiveClient: () => ({ activeClient: { id: 'acme', displayName: 'Acme' }, activeClientId: 'acme' }),
  saveConfig: (...a) => saveConfigMock(...a),
  fetchConfig: (...a) => fetchConfigMock(...a),
  setSchedulerRunning: (...a) => setSchedulerRunningMock(...a),
  revokeAutonomy: (...a) => revokeAutonomyMock(...a),
  engageProbe: (...a) => engageProbeMock(...a),
  engageConfirmHandle: (...a) => engageConfirmHandleMock(...a),
  resumeLane: (...a) => resumeLaneMock(...a),
  // The REAL error helpers (the one plain path), never a stub that could drift from it.
  errText: real.errText,
  errAlert: real.errAlert,
}; });

function renderRespond(props = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Which reads the card pulled, recorded rather than mocked away: the platform verbs' whole
  // defect was that they invalidated nothing, so "which query key did it invalidate" IS the
  // assertion. The real method still runs underneath.
  const invalidated = [];
  const realInvalidate = qc.invalidateQueries.bind(qc);
  qc.invalidateQueries = (arg) => { invalidated.push(arg?.queryKey?.[0]); return realInvalidate(arg); };
  const utils = render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <ConfirmProvider>
          <TooltipProvider>
            <RespondSettings {...props} />
          </TooltipProvider>
        </ConfirmProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { ...utils, qc, invalidated };
}


const rawBehindTip = (raw) => screen.queryAllByRole('button', { name: /more about this/i })
  .some((b) => document.getElementById(b.getAttribute('aria-describedby'))?.textContent === raw);

beforeEach(() => {
  saveConfigMock.mockClear();
  setSchedulerRunningMock.mockClear();
  revokeAutonomyMock.mockClear();
  engageProbeMock.mockClear();
  engageConfirmHandleMock.mockClear();
  resumeLaneMock.mockClear();
  fetchConfigMock.mockClear();
  // Spec 50: the engage RUNTIME (GET /api/engage). Intent lives in config; this is reality.
  engageRuntime = {
    mode: 'dry_run',
    paused: false,
    lanes: {
      reddit: { enabled: true, handle: '', usable: true, reason: 'ready' },
      mastodon: { enabled: true, handle: '', usable: true, reason: 'ready' },
      x: { enabled: true, handle: 'pendpost', usable: true, reason: 'cooling_down', pausedUntil: '2026-09-10T07:00:00.000Z', pauseReason: 'platform_limit' },
      hackernews: { enabled: false, handle: '', usable: true, reason: 'ready' },
      bluesky: { enabled: false, handle: '', usable: false, reason: 'no_credential' },
      youtube: { enabled: false, handle: '', usable: false, reason: 'checking' },
      nostr: { enabled: false, handle: '', usable: false, reason: 'no_credential' },
      linkedin: { enabled: false, handle: '', usable: false, reason: 'not_logged_in' },
      instagram: { enabled: false, handle: '', usable: false, reason: 'confirm_handle', handleSeen: 'pend.post' },
      quora: { enabled: false, handle: '', usable: false, reason: 'wrong_account', handleSeen: 'someone_else' },
    },
    today: { posted: 9, wouldPost: 12, asksOpen: 1 },
    waitingForChrome: 0,
  };
  // Connected lanes: meta (=Instagram, since facebook ships off by policy) + X. Reddit is
  // connected too, to prove the manual lane is never offered for auto-approve (issue 1).
  accountsData = { scheduler: { running: true }, meta: { configured: true }, x: { authenticated: true }, reddit: { authenticated: true } };
  healthData = { ready: true };
  autonomyData = { dryRun: { matched: 0, total: 0, limit: 20 }, revocable: 0 };
  posting = {
    locale: 'en', defaultTimezone: 'UTC', platforms: {},
    approvalExpiryHours: null, slotSlipMinutes: null,
    autoApprove: { enabled: false, platforms: [], campaigns: [], types: [], requireLintClean: true },
    radar: {
      enabled: true, queries: [], autoReply: { enabled: false, lanes: [], requireLintClean: true },
      engage: {
        mode: 'dry_run',
        paused: false,
        lanes: { reddit: { enabled: true }, mastodon: { enabled: true }, x: { enabled: true, handle: 'pendpost' } },
      },
      agent: { provider: 'anthropic', dailyBudget: 1, maxPerRun: 20 }, dailyAt: '09:00',
    },
  };
});

// S7 (radar engagement engine, F1): the drafting policy's GUI face - the DRAFT
// threshold + per-scan cap join the Radar-replies row, with the pinned relationship
// sentence separating the draft threshold from the auto-POST threshold.
describe('S7 drafting rows on the Radar-replies row', () => {
  it('renders both drafting rows prefilled with the shipped defaults (30 / 20)', async () => {
    renderRespond();
    expect(screen.getByRole('combobox', { name: /drafts from score/i })).toHaveAttribute('data-value', '30');
    expect(screen.getByRole('spinbutton', { name: /drafts per scan/i })).toHaveValue(20);
    // No relation line under the knobs: it repeated the tips and pointed at an off-screen
    // heading. Its one unique fact (drafting never posts) lives in the "Drafts from score" tip.
    expect(screen.queryByText(/decided by "respond for me"/i)).toBeNull();
    expect(en.strings['settings.drafting.minScore.tip']).toMatch(/whether one is posted for you is decided by "Respond for me"/);
  });

  it('persists drafting.minScore via read-modify-write of the WHOLE drafting object', async () => {
    const user = userEvent.setup();
    posting.radar.drafting = { minScore: 30, maxPerRun: 20 };
    renderRespond();
    await chooseOption(user, screen.getByRole('combobox', { name: /drafts from score/i }), '40');
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith(CONFIG_REV, { posting: { radar: { drafting: { enabled: true, minScore: 40, maxPerRun: 20 } } } }));
  });

  it('persists drafting.maxPerRun on blur, carrying the sibling minScore untouched', async () => {
    const user = userEvent.setup();
    posting.radar.drafting = { minScore: 40, maxPerRun: 20 };
    renderRespond();
    const field = screen.getByRole('spinbutton', { name: /drafts per scan/i });
    await user.clear(field);
    await user.type(field, '35');
    await user.tab();
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith(CONFIG_REV, { posting: { radar: { drafting: { enabled: true, minScore: 40, maxPerRun: 35 } } } }));
  });

  // #42: a knob write always carries `enabled`. The server re-defaults a missing key to
  // true, so leaving it out silently turned drafting back on.
  it('a knob write carries enabled, so it can never re-default drafting on (#42)', async () => {
    const user = userEvent.setup();
    posting.radar.drafting = { minScore: 30, maxPerRun: 20 };
    renderRespond();
    await chooseOption(user, screen.getByRole('combobox', { name: /drafts from score/i }), '50');
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(saveConfigMock.mock.calls[0][1].posting.radar.drafting).toHaveProperty('enabled', true);
  });

  it('the Draft replies switch is on by default with the knobs shown', async () => {
    renderRespond();
    expect(screen.getByRole('switch', { name: 'Draft replies' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: /drafts from score/i })).toBeInTheDocument();
    expect(screen.queryByText(/they just don't write reply drafts/i)).not.toBeInTheDocument();
  });

  it('turning drafting off writes enabled:false and keeps both knob values (#42)', async () => {
    const user = userEvent.setup();
    posting.radar.drafting = { minScore: 60, maxPerRun: 5 };
    renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Draft replies' }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith(CONFIG_REV, { posting: { radar: { drafting: { enabled: false, minScore: 60, maxPerRun: 5 } } } }));
  });

  it('drafting off: the knobs hide, one line says scans still research, and turning it on keeps the knobs (#42)', async () => {
    const user = userEvent.setup();
    posting.radar.drafting = { enabled: false, minScore: 70, maxPerRun: 8 };
    renderRespond();
    expect(screen.getByRole('switch', { name: 'Draft replies' })).not.toBeChecked();
    expect(screen.queryByRole('combobox', { name: /drafts from score/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: /drafts per scan/i })).not.toBeInTheDocument();
    expect(screen.getByText("Scans still research and score signals, they just don't write reply drafts.")).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Draft replies' }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith(CONFIG_REV, { posting: { radar: { drafting: { enabled: true, minScore: 70, maxPerRun: 8 } } } }));
  });

  it('an out-of-range maxPerRun keeps the typed value and shows the inline error (A4)', async () => {
    const user = userEvent.setup();
    renderRespond();
    const field = screen.getByRole('spinbutton', { name: /drafts per scan/i });
    await user.clear(field);
    await user.type(field, '99');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent(/between 1 and 50/i);
    expect(field).toHaveValue(99);
    expect(saveConfigMock).not.toHaveBeenCalled();
  });
});

// Spec 50 S1 + S2: the "Respond for me" row REPLACES the auto-reply row. One decision
// (Off / Dry run / Live), an explainer that always describes the SELECTED mode, and one
// column of platform rows whose switch carries intent while the state line carries reality.
describe('S1 "Respond for me": one decision, three modes, one explainer', () => {
  it('replaces the auto-reply row entirely (no score select survives anywhere)', async () => {
    renderRespond();
    expect(screen.queryByRole('button', { name: /radar replies/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /auto-reply from score/i })).not.toBeInTheDocument();
  });

  it('the Off/Dry-run/Live mode Segmented is GONE (on/off folded into the Radar control)', async () => {
    renderRespond();
    expect(screen.queryByRole('group', { name: /how much radar may answer for you/i })).not.toBeInTheDocument();
    // r5: the row says what to do HERE (channels + limits), never "go to the Radar page",
    // which sent the owner in a circle (Radar's overflow points here).
    expect(screen.getByText(/^choose the channels pendpost may reply on for you and set the limits\.$/i)).toBeInTheDocument();
    expect(screen.queryByText(/radar page/i)).not.toBeInTheDocument();
  });

  it('with Radar off it says so and shows no network to switch', () => {
    posting.radar.enabled = false;
    renderRespond();
    expect(screen.getByText(/radar is off\./i)).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Reddit' })).not.toBeInTheDocument();
  });

  it('with no usable platform no switch is enabled (row 1e2)', async () => {
    for (const lane of Object.keys(engageRuntime.lanes)) {
      engageRuntime.lanes[lane] = { enabled: false, handle: '', usable: false, reason: 'not_logged_in' };
    }
    posting.radar.engage.lanes = {};
    renderRespond();
    const platformNames = ['Reddit', 'Mastodon', 'Bluesky', 'Hacker News', 'X', 'YouTube', 'Nostr', 'LinkedIn', 'Instagram', 'Quora'];
    for (const name of platformNames) expect(screen.getByRole('switch', { name })).toBeDisabled();
  });

  it('a failed lane save KEEPS the attempted value and Retry re-sends exactly it', async () => {
    const user = userEvent.setup();
    saveConfigMock.mockImplementationOnce(() => Promise.reject(new TypeError('Load failed')));
    renderRespond();
    // Toggle a usable lane off - that write (saveEngage) is what fails.
    await user.click(screen.getByRole('switch', { name: 'Reddit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach your local pendpost. Is it running?');
    // The attempted value survives the refusal - the switch shows the toggled state, not a revert.
    expect(screen.getByRole('switch', { name: 'Reddit' })).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByRole('button', { name: /^retry$/i }));
    await waitFor(() => {
      const calls = saveConfigMock.mock.calls.filter((c) => c[1]?.posting?.radar?.engage);
      expect(calls).toHaveLength(2);
      // Byte-identical re-send: the retry carries the same engage value, not a fresh one.
      expect(calls[1][1]).toEqual(calls[0][1]);
    });
  });
});

describe('S2 platform rows: one column, intent vs reality, one control per state line', () => {

  // r5 (final2 judge): the old "Not available (n)" fold held rows that were only "Not checked
  // yet", so its title lied about them, and the Radar deep link landed on it collapsed. One
  // list sorted by state, each row with its own word, has no title that can disagree.
  it('one list sorted by state, no "Not available" group, every row carries its own word', async () => {
    renderRespond();
    expect(screen.queryByRole('button', { name: /not available/i })).not.toBeInTheDocument();
    const order = screen.getAllByRole('switch').map((el) => el.getAttribute('aria-label'))
      .filter((n) => ['Reddit', 'Mastodon', 'Bluesky', 'Hacker News', 'X', 'YouTube', 'Nostr', 'LinkedIn', 'Instagram', 'Quora'].includes(n));
    expect(order).toEqual(['Reddit', 'Mastodon', 'Hacker News', 'X', 'Bluesky', 'Nostr', 'LinkedIn', 'Quora', 'Instagram', 'YouTube']);
    const word = (name) => screen.getByRole('switch', { name }).closest('div').textContent;
    expect(word('Reddit')).toMatch(/Ready/);
    expect(word('Nostr')).toMatch(/Not connected/);
    expect(word('YouTube')).toMatch(/Not checked yet/);
  });

  it('Ready: the state line says so and the switch is live', async () => {
    renderRespond();
    expect(screen.getAllByText('Ready').length).toBeGreaterThan(0);
    expect(screen.getByRole('switch', { name: 'Reddit' })).toBeEnabled();
  });

  it('toggling a platform writes lanes[lane].enabled', async () => {
    const user = userEvent.setup();
    renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Hacker News' }));
    await waitFor(() => {
      const call = saveConfigMock.mock.calls.find((c) => c[1]?.posting?.radar?.engage?.lanes?.hackernews);
      expect(call[1].posting.radar.engage.lanes.hackernews.enabled).toBe(true);
    });
  });

  // S2, and the second proof-run defect: a platform nobody has ever probed used to render the
  // word "Checking…", a dead switch and no control at all. It is an unknown, not work in
  // progress, and the owner can end it in one tap.
  it('never probed: "Not checked yet" with the one control that ends it, never a claimed Ready', async () => {
    const user = userEvent.setup();
    renderRespond();
    expect(screen.getByText('Not checked yet')).toBeInTheDocument();
    expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'YouTube' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /^check now$/i }));
    await waitFor(() => expect(engageProbeMock).toHaveBeenCalledWith('youtube'));
  });

  it('"Checking…" appears only while a probe is genuinely in flight', async () => {
    const user = userEvent.setup();
    let release;
    engageProbeMock.mockImplementationOnce(() => new Promise((res) => { release = () => res({ ok: true }); }));
    renderRespond();
    await user.click(screen.getByRole('button', { name: /^check now$/i }));
    expect(await screen.findByText('Checking…')).toBeInTheDocument();
    release();
    // The runtime read is mocked static here, so the row lands back on the unknown it started
    // from - which is the honest end for a probe that changed nothing.
    await waitFor(() => expect(screen.queryByText('Checking…')).not.toBeInTheDocument());
    expect(screen.getByText('Not checked yet')).toBeInTheDocument();
  });

  it('Not logged in: names the fix and carries Check again, which probes that lane (row 2e)', async () => {
    const user = userEvent.setup();
    renderRespond();
    expect(screen.getByText('Not signed in')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'LinkedIn' })).toBeDisabled();
    await user.click(screen.getAllByRole('button', { name: /check again/i })[0]);
    await waitFor(() => expect(engageProbeMock).toHaveBeenCalledWith('linkedin'));
  });

  it('Not connected: a Setup-card lane links to the RIGHT card; bluesky (no card) never a dead Connect', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderRespond({ onNavigate });
    // Fixture no_credential lanes: bluesky (no Setup card) + nostr (has one).
    expect(screen.getAllByText('Not connected')).toHaveLength(2);
    // Nostr connects to its own Setup card - never onNavigate('setup', undefined) (the old bug).
    await user.click(within(screen.getByRole('switch', { name: 'Nostr' }).closest('div')).getByRole('button', { name: /^connect$/i }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'nostr');
    // Bluesky has no Setup card: its two values are asked for in a window right here.
    onNavigate.mockClear();
    await user.click(within(screen.getByRole('switch', { name: 'Bluesky' }).closest('div')).getByRole('button', { name: /^connect$/i }));
    expect(await screen.findByRole('dialog', { name: /connect bluesky/i })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  // final-a6: the reported split. Bluesky with no app password, never probed (reason
  // 'checking'), read "Not checked yet" here while Radar said "Not connected" for it. The
  // engine's credential fact now decides it, through the same judge Radar calls.
  it('a lane with nothing stored reads "Not connected" before any probe, never "Not checked yet"', async () => {
    engageRuntime.lanes.bluesky = { enabled: false, handle: '', usable: false, reason: 'checking', credential: 'none' };
    renderRespond();
    const row = screen.getByRole('switch', { name: 'Bluesky' }).closest('div');
    expect(within(row).getByText('Not connected')).toBeInTheDocument();
    expect(within(row).queryByText('Not checked yet')).toBeNull();
    expect(within(row).getByRole('button', { name: /^connect$/i })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Bluesky' })).toBeDisabled();
  });

  it('a credential the Setup probe proved reads Ready with a live switch, and turning it on probes the lane', async () => {
    const user = userEvent.setup();
    engageRuntime.lanes.youtube = { enabled: false, handle: '', usable: false, reason: 'checking', credential: 'live' };
    renderRespond();
    const sw = screen.getByRole('switch', { name: 'YouTube' });
    expect(within(sw.closest('div')).getByText('Ready')).toBeInTheDocument();
    expect(sw).toBeEnabled();
    await user.click(sw);
    await waitFor(() => expect(engageProbeMock).toHaveBeenCalledWith('youtube'));
  });

  it('Confirm account: the Yes/No confirm lives inline in the row (row 2e2)', async () => {
    const user = userEvent.setup();
    renderRespond();
    expect(screen.getByText(/is @pend\.post the Acme account\?/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(engageConfirmHandleMock).toHaveBeenCalledWith('instagram', true));
  });

  it('Wrong account: says who is signed in and offers Sign in and Check again (row 7e3)', async () => {
    renderRespond();
    expect(screen.getByText('Signed in as @someone_else, not as Acme')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Quora' })).toBeDisabled();
  });

  it('Cooling down: names the reason in words, keeps the switch live, and Resume now ends it (row 2e3)', async () => {
    const user = userEvent.setup();
    renderRespond();
    expect(screen.getByText(/cooling down until .* \(platform limit\)/i)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'X' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /resume now/i }));
    await waitFor(() => expect(resumeLaneMock).toHaveBeenCalledWith('x'));
  });

  // The proof-run defect, in two halves. A verb that writes the engine and tells no query about
  // it leaves the row saying yesterday's sentence until a reload - and it leaves the cached rev
  // one behind, so the owner's NEXT save is refused for a reason they did nothing to cause.
  it('every platform verb refetches BOTH the runtime and the config it read the rev from', async () => {
    const user = userEvent.setup();
    const { invalidated } = renderRespond();
    await user.click(screen.getByRole('button', { name: /resume now/i }));
    await waitFor(() => expect(resumeLaneMock).toHaveBeenCalledWith('x'));
    await waitFor(() => {
      expect(invalidated).toContain('engage');
      expect(invalidated).toContain('config');
    });
  });

  it('Check again and the handle confirm refetch too, not just Resume now', async () => {
    const user = userEvent.setup();
    const { invalidated } = renderRespond();
    await user.click(screen.getAllByRole('button', { name: /check again/i })[0]);
    await waitFor(() => expect(invalidated.filter((k) => k === 'engage')).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(engageConfirmHandleMock).toHaveBeenCalledWith('instagram', true));
    await waitFor(() => expect(invalidated.filter((k) => k === 'engage')).toHaveLength(2));
  });

  it('a stale rev is re-read and the SAME value re-sent once, with nothing said to the owner', async () => {
    const user = userEvent.setup();
    saveConfigMock.mockImplementationOnce(() => Promise.reject(Object.assign(
      new Error('config changed since you read it - re-read and retry'), { code: 'stale_write' },
    )));
    renderRespond();
    // A lane toggle (saveEngage) exercises the same stale-rev retry the mode Segmented used to.
    await user.click(screen.getByRole('switch', { name: 'Reddit' }));
    await waitFor(() => {
      const calls = saveConfigMock.mock.calls.filter((c) => c[1]?.posting?.radar?.engage);
      expect(calls).toHaveLength(2);
      // The first attempt carried the cached rev, the second the one the re-read returned, and
      // the VALUE is byte-identical: a retry that changed the payload would be a different save.
      expect(calls[0][0]).toBe(CONFIG_REV);
      expect(calls[1][0]).toBe(FRESH_REV);
      expect(calls[1][1]).toEqual(calls[0][1]);
    });
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('but a rev conflict that survives the retry is shown, once, with Retry', async () => {
    const user = userEvent.setup();
    const stale = () => Promise.reject(Object.assign(new Error('config changed since you read it'), { code: 'stale_write' }));
    saveConfigMock.mockImplementationOnce(stale).mockImplementationOnce(stale);
    renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Reddit' }));
    // Raw-error sweep G1: the server's English line is the "?" description, never inline.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save. Check that pendpost is running.');
    expect(alert).not.toHaveTextContent(/config changed/i);
    expect(rawBehindTip('config changed since you read it')).toBe(true);
    expect(fetchConfigMock).toHaveBeenCalledTimes(1);
  });

  it('while live, a network switched on here also answers unread, and switched off no longer does', async () => {
    const user = userEvent.setup();
    posting.radar.engage.mode = 'live';
    posting.autoApprove.radarReplies = { enabled: true, lanes: ['reddit', 'mastodon'] };
    const { unmount } = renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Reddit' }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(saveConfigMock.mock.calls[0][1].posting.autoApprove.radarReplies).toMatchObject({ enabled: true, lanes: ['mastodon'] });
    unmount();
    posting.radar.engage.lanes.reddit = { enabled: false };
    posting.autoApprove.radarReplies = { enabled: true, lanes: ['mastodon'] };
    renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Reddit' }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(2));
    expect(saveConfigMock.mock.calls[1][1].posting.autoApprove.radarReplies).toMatchObject({ enabled: true, lanes: ['mastodon', 'reddit'] });
  });

  it('a confirmed handle rides beside the platform name, muted', async () => {
    renderRespond();
    expect(screen.getByText('@pendpost')).toBeInTheDocument();
  });
});

// ---- r5 (final2 judge): the Radar deep link lands on lanes it can act on; subtitles wrap ----
describe('r5 "Für mich antworten" landing and subtitles', () => {
  it('the deep link from Radar (focus=engage) lands with every lane and its one action on screen, no click needed', () => {
    const onNavigate = vi.fn();
    renderRespond({ onNavigate });
    // The connectable lanes read "Not connected" with their action, expanded, not folded away.
    const nostr = screen.getByRole('switch', { name: 'Nostr' }).closest('div');
    expect(within(nostr).getByText('Not connected')).toBeInTheDocument();
    expect(within(nostr).getByRole('button', { name: /^connect$/i })).toBeInTheDocument();
    const bluesky = screen.getByRole('switch', { name: 'Bluesky' }).closest('div');
    expect(within(bluesky).getByRole('button', { name: /^connect$/i })).toBeInTheDocument();
  });

  it('German: the row says what to do here, and no longer sends the owner back to Radar', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="de-CH">
          <ConfirmProvider><TooltipProvider><RespondSettings /></TooltipProvider></ConfirmProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Wähle die Kanäle, auf denen pendpost für dich antworten darf, und setze die Limits.')).toBeInTheDocument();
    expect(screen.queryByText(/Radar-Seite/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nicht verfügbar/)).not.toBeInTheDocument();
  });
});

// Every failure is one plain sentence; the server's raw line rides the shared "?" only.
describe('failures speak a plain sentence, the raw line stands behind the "?"', () => {
  it('a refused drafting change says the save sentence', async () => {
    const user = userEvent.setup();
    saveConfigMock.mockImplementationOnce(() => Promise.reject(new Error('HTTP 500 internal')));
    renderRespond();
    await user.click(screen.getByRole('switch', { name: 'Draft replies' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save, try again');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(rawBehindTip('HTTP 500 internal')).toBe(true);
  });
});
