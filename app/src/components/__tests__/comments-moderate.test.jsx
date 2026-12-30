import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import CommentsPanel from '../CommentsPanel.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { resetReplyDrafts } from '../../lib/replyDrafts.js';
import { resetPendingActs, UNDO_MS } from '../../lib/pendingActs.js';
import AppToast from '../AppToast.jsx';

// The per-row moderation overflow (spec 06) inside the spec-02 Comments panel: it
// renders ONLY the lane's supported actions (from the read's moderateActions - GUI
// honesty), invokes moderateComment (mocked) on the shared invalidateQueries(['plans'])
// path, holds Hide and Delete back for 10 seconds with Undo, and stays accessible.

let commentsData;
const refetchMock = vi.fn();
const replyMock = vi.fn(() => Promise.resolve({ ok: true, id: 'r-1', platform: 'meta' }));
const moderateMock = vi.fn(() => Promise.resolve({ ok: true, id: 'm-1', platform: 'meta', action: 'hide' }));
const reactMock = vi.fn(() => Promise.resolve({ ok: true, id: 'react-1', platform: 'meta', reaction: 'like' }));

vi.mock('../../lib/api.js', () => ({
  // R12: CommentRow now renders a HistoryChip, which reads useEngager. No record -> no chip.
  useActiveClient: () => ({ activeClient: { id: 'alp', displayName: 'Alpenrad' }, activeClientId: 'alp' }),
  useCommentInbox: () => ({ data: undefined }),
  useSavedTexts: () => ({ data: { blocks: [], templates: [] } }),
  saveSavedText: vi.fn(() => Promise.resolve({ ok: true })),
  deleteSavedText: vi.fn(() => Promise.resolve({ ok: true })),
  radarQueueReply: vi.fn(), replyToReview: vi.fn(), replyToInboundEvent: vi.fn(),
  resolveInboxComment: vi.fn(() => Promise.resolve({ ok: true })), reopenInboxComment: vi.fn(() => Promise.resolve({ ok: true })),
  useEngager: () => ({ data: undefined }),
  unforgetEngager: vi.fn(() => Promise.resolve({ ok: true })),
  forgetEngager: vi.fn(() => Promise.resolve({ ok: true })),
  linkEngagers: vi.fn(() => Promise.resolve({ ok: true })),
  unlinkEngagers: vi.fn(() => Promise.resolve({ ok: true })),
  dismissLinkGuess: vi.fn(() => Promise.resolve({ ok: true })),
  useComments: () => ({ data: commentsData, isLoading: false, isError: false, refetch: refetchMock }),
  replyToComment: (...a) => replyMock(...a),
  moderateComment: (...a) => moderateMock(...a),
  reactToPost: (...a) => reactMock(...a),
  lintText: () => Promise.resolve({ ok: true, clean: true, warnings: 0, findings: [] }),
}));

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="en">
          <TooltipProvider><CommentsPanel campaign="c1" postId="p1" enabled /><AppToast /></TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  resetReplyDrafts();
  resetPendingActs();
  refetchMock.mockClear();
  replyMock.mockClear();
  moderateMock.mockClear();
  // A meta (instagram) post: the lane supports hide/unhide/delete ONLY - so approve/
  // hold/spam/remove must NEVER render (the server hands the panel moderateActions).
  commentsData = {
    ok: true,
    platform: 'meta',
    targetPlatform: 'instagram',
    postId: 'p1',
    moderateActions: ['hide', 'unhide', 'delete'],
    items: [
      { kind: 'comment', commentId: 'c-1', author: 'mock_reader', text: 'Great post!', ts: new Date().toISOString() },
    ],
  };
});

describe('CommentsPanel moderation overflow (spec 06)', () => {
  it('renders ONLY the lane\'s supported actions', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: /^moderate$/i }));
    // Supported for meta:
    expect(screen.getByRole('button', { name: /^hide$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^unhide$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
    // NOT supported for meta - must not be offered:
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^hold$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark as spam/i })).not.toBeInTheDocument();
  });

  it('does NOT render the moderate menu when the lane supports no actions', () => {
    commentsData = { ...commentsData, moderateActions: [] };
    renderPanel();
    expect(screen.queryByRole('button', { name: /^moderate$/i })).not.toBeInTheDocument();
  });

  it('invokes moderateComment for a RESTORATIVE action in one click (confirm:false) + invalidates [plans] + refetches', async () => {
    const user = userEvent.setup();
    const { qc } = renderPanel();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    await user.click(screen.getByRole('button', { name: /^moderate$/i }));
    // unhide restores visibility - it is NOT content-suppressing, so it fires on a
    // single click with confirm:false (no inline confirm step).
    await user.click(screen.getByRole('button', { name: /^unhide$/i }));
    await waitFor(() => expect(moderateMock).toHaveBeenCalledTimes(1));
    // (campaign, postId, commentId, action, platform, confirm)
    expect(moderateMock).toHaveBeenCalledWith('c1', 'p1', 'c-1', 'unhide', 'instagram', false, 'alp');
    expect(spy).toHaveBeenCalledWith({ queryKey: ['plans'] });
    expect(refetchMock).toHaveBeenCalled();
  });

  it.each(['delete', 'hide'])('%s goes out with confirm:true, but only after 10 seconds, and Undo stops it', async (action) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel();
    const go = async () => {
      await user.click(screen.getByRole('button', { name: /^moderate$/i }));
      await user.click(screen.getByRole('button', { name: new RegExp(`^${action}$`, 'i') }));
    };
    await go();
    // Out of sight at once, not sent yet.
    expect(screen.queryByText('Great post!')).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(UNDO_MS - 3000); });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    act(() => { vi.advanceTimersByTime(UNDO_MS * 2); });
    expect(moderateMock).not.toHaveBeenCalled();
    expect(screen.getByText('Great post!')).toBeInTheDocument();
    await go();
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50); });
    expect(moderateMock).toHaveBeenCalledTimes(1);
    expect(moderateMock.mock.calls[0].slice(0, 7)).toEqual(['c1', 'p1', 'c-1', action, 'instagram', true, 'alp']);
    vi.useRealTimers();
  });

  it('a failed moderation says the plain sentence; the raw server line rides the "?" only', async () => {
    moderateMock.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: /^moderate$/i }));
    await user.click(screen.getByRole('button', { name: /^unhide$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Moderation failed.');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(screen.getByRole('button', { name: /more about this/i })).toHaveAccessibleDescription('HTTP 500 internal');
  });

  it('is accessible (axe clean) with the overflow open', async () => {
    const user = userEvent.setup();
    const { container } = renderPanel();
    await user.click(screen.getByRole('button', { name: /^moderate$/i }));
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
