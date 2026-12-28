import { render, screen } from '@testing-library/react';
import { chooseOption } from '../../test-utils/select.js';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import NeedsYouTray from '../NeedsYouTray.jsx';
import Settings from '../Settings.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { systemRows, needsYouCount } from '../../lib/needsYou.js';
import { problemCodeText } from '../../lib/blockerText.js';

// P10 (owner decision 19.11.2026): the pre-flight check before each slot files what will
// likely fail as ONE "Needs you" row per post, with its reason, before the slot. Settings has
// the lead time (default 2 h, Off turns it off). Every reason has an en + de-CH sentence.

const saveConfig = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock('../../lib/agentFix.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useAgentFixes: () => ({ data: undefined }) };
});
vi.mock('../AutonomyLedger.jsx', () => ({ default: () => null }));
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: null }),
  useConfig: () => ({ data: { rev: 'rev-1', identifiers: {}, posting: { locale: 'en', defaultTimezone: 'Europe/Zurich', preflightLeadMinutes: 120 }, secrets: {} }, isLoading: false }),
  useAccounts: () => ({ data: [] }),
  useSignals: () => ({ data: undefined }),
  saveConfig: (...a) => saveConfig(...a),
  useInstallPing: () => ({ data: { ok: true, enabled: false, lastPingAt: null } }),
  setInstallPing: vi.fn(),
  setSchedulerRunning: vi.fn(),
  resumeLane: vi.fn(),
  connectPlatform: vi.fn(),
  connectStatus: vi.fn(),
  recheckHealth: vi.fn(),
  agentFixPost: vi.fn(),
  markPosted: vi.fn(),
  deletePost: vi.fn(),
}));

const soon = { id: 'd02-x', campaign: 'launch', clientId: 'acme', title: 'Day two on X', caption: 'Hi', platforms: ['x'], approval: 'approved', derivedState: 'waiting-due', scheduledAt: '2099-01-01T10:00:00Z' };
const health = { ready: false, setup: { ready: true, platforms: [] }, blockerCodes: [{ code: 'blocker.preflight', params: { campaign: 'launch', postId: 'd02-x', platform: 'x', dueAt: soon.scheduledAt, problem: { code: 'preflight.fileTooBig', params: { platform: 'X', file: 'teaser.jpg', size: '6 MB', max: '5 MB' } }, reason: 'X: teaser.jpg is 6 MB, the limit is 5 MB', count: 1 } }] };

function wrap(ui) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>{ui}</ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => saveConfig.mockClear());

describe('pre-flight Needs you row', () => {
  it('systemRows: one row per flagged post', () => {
    const rows = systemRows(health, { posts: [soon], activeClientId: 'acme' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'preflight:launch/d02-x', type: 'preflight', lane: 'x', postId: 'd02-x' });
    expect(rows[0].post).toBe(soon);
    expect(needsYouCount([], rows)).toBe(1);
  });

  it('is not asked twice for a post that already shows in its own group', () => {
    const failing = { ...soon, derivedState: 'publish-failed', lastFailure: { lane: 'x', code: 'needs_scope', recovery: 'reconnect', terminal: true, at: '2026-11-01T08:00:00Z' } };
    const rows = systemRows(health, { posts: [failing], activeClientId: 'acme', setupFor: () => ({ ready: true, platforms: [] }) });
    expect(rows).toHaveLength(0);
  });

  it('names the post and the reason in plain words, and opens the post', async () => {
    const user = userEvent.setup();
    const onOpenPost = vi.fn();
    const system = systemRows(health, { posts: [soon], activeClientId: 'acme' });
    wrap(<NeedsYouTray groups={[]} system={system} posts={[soon]} setupReady onOpenPost={onOpenPost} onNavigate={vi.fn()} onEdit={vi.fn()} onReview={vi.fn()} />);
    expect(screen.getByText('Day two on X')).toBeInTheDocument();
    expect(screen.getByText(/X: teaser\.jpg is 6 MB, the limit is 5 MB\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Open post/ }));
    expect(onOpenPost).toHaveBeenCalledWith(soon);
  });

  it('every pre-flight reason code has a sentence in en and de-CH, without a dash', () => {
    const codes = ['tokenInvalid', 'mediaMissing', 'tooManyItems', 'totalTooBig', 'fileType', 'fileTooBig', 'fileTooSmall', 'tooManyPixels', 'tooSmallImage', 'aspect', 'sides', 'tooShort', 'tooLong', 'validate', 'error'];
    for (const loc of ['en', 'de-CH']) {
      const t = makeT(loc);
      for (const c of codes) {
        const s = problemCodeText(t, { code: `preflight.${c}`, params: { platform: 'X', file: 'a.jpg', size: '6 MB', max: '5', min: '1', count: 5, sec: 2, ext: 'png', allowed: 'jpg' } });
        expect(s, `${loc} ${c}`).toBeTruthy();
        expect(s).not.toMatch(/[—–ß]| - /);
      }
    }
  });
});

describe('Settings: the pre-flight lead time', () => {
  it('shows 2 h by default and saves Off as 0', async () => {
    const user = userEvent.setup();
    wrap(<Settings />);
    const select = screen.getByRole('combobox', { name: 'Check before each post' });
    expect(select).toHaveAttribute('data-value', '120');
    await chooseOption(user, select, '0');
    expect(saveConfig).toHaveBeenCalledWith('rev-1', { posting: { preflightLeadMinutes: 0 } });
  });
});
