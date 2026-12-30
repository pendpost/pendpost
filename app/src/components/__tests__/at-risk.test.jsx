import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import NeedsYouTray from '../NeedsYouTray.jsx';
import AtRiskMark, { AtRiskLine, atRiskText } from '../AtRiskMark.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { systemRows, needsYouCount, withoutTwice } from '../../lib/needsYou.js';

// P11 (owner decision 19.11.2026): a lane whose most recent publish failed marks its upcoming
// posts at risk (post.atRisk from the engine, lib/lane-risk.mjs): a glyph on the planner card
// and row, a line in the post detail with the failed post's link, and ONE Needs you row per
// lane. The mark clears on the lane's next success (the engine stops sending it).

vi.mock('../../lib/agentFix.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, useAgentFixes: () => ({ data: undefined }) };
});
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: null }),
  setSchedulerRunning: vi.fn(),
  resumeLane: vi.fn(),
  connectPlatform: vi.fn(),
  connectStatus: vi.fn(),
  recheckHealth: vi.fn(),
  agentFixPost: vi.fn(),
  markPosted: vi.fn(),
  deletePost: vi.fn(),
  reschedulePost: vi.fn(),
  runPublishDue: vi.fn(),
}));

const risk = { platform: 'x', campaign: 'launch', postId: 'd00-x', at: '2026-11-19T08:00:00Z', code: 'engine_failure', message: 'X media upload failed (HTTP 400)' };
const failed = { id: 'd00-x', campaign: 'launch', clientId: 'acme', title: 'Launch day on X', caption: 'Hi', platforms: ['x'], approval: 'approved', derivedState: 'publish-failed' };
const upcoming = { id: 'd01-x', campaign: 'launch', clientId: 'acme', title: 'Day one on X', caption: 'Hi', platforms: ['x'], approval: 'approved', derivedState: 'waiting-due', scheduledAt: '2099-01-01T10:00:00Z', atRisk: [risk] };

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

const health = { ready: false, setup: { ready: true, platforms: [] }, blockerCodes: [{ code: 'blocker.laneAtRisk', params: { platform: 'x', campaign: 'launch', postId: 'd00-x', count: 2, reason: risk.message, code: risk.code } }] };

describe('systemRows: blocker.laneAtRisk', () => {
  it('one failed post is one line and counts once; two failed posts keep their own', () => {
    const rows = systemRows(health, { posts: [failed, upcoming], activeClientId: 'acme' });
    const group = (posts) => ({ lane: 'x', cause: 'failure.media', posts });
    expect(withoutTwice([group([failed])], rows)).toEqual([]);
    expect(needsYouCount([group([failed])], rows)).toBe(1);
    expect(needsYouCount([group([failed, { ...failed, id: 'other' }])], rows)).toBe(2);
    expect(withoutTwice([{ ...group([failed]), lane: 'linkedin' }], rows)).toHaveLength(1);
  });

  it('becomes ONE at-risk row per lane with the count and the failed post', () => {
    const rows = systemRows(health, { posts: [failed, upcoming], activeClientId: 'acme' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'risk:x', type: 'atRisk', lane: 'x', postId: 'd00-x', count: 2 });
    expect(rows[0].post).toBe(failed);
    expect(needsYouCount([], rows)).toBe(1);
  });
});

describe('NeedsYouTray at-risk row', () => {
  it('names the lane and how many are at risk, and opens the failed post', async () => {
    const user = userEvent.setup();
    const onOpenPost = vi.fn();
    const system = systemRows(health, { posts: [failed, upcoming], activeClientId: 'acme' });
    wrap(<NeedsYouTray groups={[]} system={system} posts={[failed, upcoming]} setupReady onOpenPost={onOpenPost} onNavigate={vi.fn()} onEdit={vi.fn()} onReview={vi.fn()} />);
    // The real reason leads (owner's pick 12.12.2026), never only "the last post did not go out".
    // The count sits inside the reason (owner's side-by-side, round 2), no separate segment.
    expect(document.querySelector('[data-line-reason]').textContent).toBe('X refused it: HTTP 400 with no reason given, 2 posts wait');
    expect(screen.queryByText(/upcoming at risk/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Open failed post/ }));
    expect(onOpenPost).toHaveBeenCalledWith(failed);
  });

  it('still opens the failed post when it is not in the loaded list (no dead end)', async () => {
    const user = userEvent.setup();
    const onOpenPost = vi.fn();
    const system = systemRows(health, { posts: [upcoming], activeClientId: 'acme' });
    wrap(<NeedsYouTray groups={[]} system={system} posts={[upcoming]} setupReady onOpenPost={onOpenPost} onNavigate={vi.fn()} onEdit={vi.fn()} onReview={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Open failed post/ }));
    expect(onOpenPost).toHaveBeenCalledWith({ campaign: 'launch', id: 'd00-x' });
  });
});

describe('AtRiskMark and AtRiskLine', () => {
  it('the mark is a named glyph with its words; nothing for a post not at risk', () => {
    const t = makeT('en');
    expect(atRiskText(upcoming, t)).toBe('At risk: the last X post did not go out');
    expect(atRiskText({ ...upcoming, atRisk: null }, t)).toBe('');
    const { rerender } = wrap(<AtRiskMark post={upcoming} />);
    expect(screen.getByRole('img', { name: 'At risk: the last X post did not go out' })).toBeInTheDocument();
    rerender(<I18nProvider locale="en"><TooltipProvider><AtRiskMark post={{ ...upcoming, atRisk: null }} /></TooltipProvider></I18nProvider>);
    expect(screen.queryByRole('img', { name: /At risk/ })).not.toBeInTheDocument();
  });

  it('inside a button the glyph is decorative (no nested focusable)', () => {
    const { container } = wrap(<button type="button"><AtRiskMark post={upcoming} inButton /></button>);
    const mark = container.querySelector('[data-at-risk]');
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(mark.hasAttribute('tabindex')).toBe(false);
  });

  it('the post detail line says it plainly, keeps the engine reason behind the "?", and links the failed post', async () => {
    const user = userEvent.setup();
    const onOpenPost = vi.fn();
    wrap(<AtRiskLine post={upcoming} posts={[failed, upcoming]} onOpenPost={onOpenPost} />);
    expect(screen.getByText('At risk: the last X post did not go out, so this one may fail the same way.')).toBeInTheDocument();
    // The engine line rides the shared InfoTip "?" (its sr-only description), never the sentence.
    expect(screen.getByText('At risk: the last X post did not go out, so this one may fail the same way.').textContent).not.toMatch(/HTTP 400/);
    await user.click(screen.getByRole('button', { name: 'Open failed post' }));
    expect(onOpenPost).toHaveBeenCalledWith(failed);
  });

  it('de-CH copy', () => {
    const t = makeT('de-CH');
    expect(atRiskText(upcoming, t)).toBe('Gefährdet: der letzte Beitrag auf X ging nicht raus');
  });
});
