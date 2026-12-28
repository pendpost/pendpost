import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import LateApproveChoice, { askLateInToast } from '../LateApproveChoice.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { approveNoticeText } from '../../lib/approveNotice.js';
import { isLateChoice } from '../../lib/lateChoice.js';

// P1 (owner decision 19.11.2026): approving a post whose slot has passed asks first. The
// engine refuses with late_choice; the Studio turns that into a small inline choice (send now
// / next free slot), never an error and never a silent late send.

const approvePostMock = vi.fn();

vi.mock('../../lib/api.js', () => ({
  useInsights: () => ({ data: undefined }),
  useActiveClient: () => ({ activeClient: { id: 'acme', displayName: 'Acme Retail', accent: '#22566d' }, activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: { setup: { platforms: [] } } }),
  useConfig: () => ({ data: null }),
  useAccounts: () => ({ data: { meta: { paused: false } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePresubmitCheck: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useAssets: () => ({ data: { dir: 'data/media', assets: [] } }),
  approvePost: (...a) => approvePostMock(...a),
  rejectPost: vi.fn(),
  runPublishDue: vi.fn(() => Promise.resolve({ ran: [] })),
  deletePost: vi.fn(),
  unschedulePost: vi.fn(),
  reschedulePost: vi.fn(),
  markPosted: vi.fn(),
  verifyPost: vi.fn(),
  setCoverFrame: vi.fn(),
  uploadCover: vi.fn(),
  clearCover: vi.fn(),
  updatePost: vi.fn(),
  editPublished: vi.fn(),
  discordScheduleEvent: vi.fn(),
  mastodonPin: vi.fn(),
}));

const NEXT = '2026-11-20T16:00:00.000Z';
const lateErr = () => Object.assign(new Error('post p1 was due 227 min ago'), { code: 'late_choice', nextSlot: NEXT, lateMinutes: 227 });

const latePost = {
  id: 'p1',
  campaign: 'launch',
  caption: 'Hello world',
  platforms: ['telegram'],
  approval: 'pending',
  derivedState: 'waiting-due',
  status: 'planned',
  scheduledAt: '2026-11-19T08:00:00Z',
  type: 'text',
  rev: 1,
  executionMode: 'fully-scheduled',
  image: null,
  ids: {},
  cover: null,
  publishedVia: null,
  externalUrl: null,
  verify: null,
  media: { file: null, exists: false, bytes: 0, url: null, cover: null, path: null },
};

function wrap(ui) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            {ui}
            <AppToast />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  approvePostMock.mockReset();
});

describe('isLateChoice', () => {
  it('reads the late_choice refusal only', () => {
    expect(isLateChoice(lateErr())).toBe(true);
    expect(isLateChoice({ code: 'not_ready' })).toBe(false);
    expect(isLateChoice(null)).toBe(false);
  });
});

describe('LateApproveChoice', () => {
  it('shows two icon buttons named by their words, the next slot in the hover word', async () => {
    const onChoose = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    wrap(<LateApproveChoice nextSlot={NEXT} onChoose={onChoose} onCancel={() => {}} />);
    const now = screen.getByRole('button', { name: 'Send now' });
    const slot = screen.getByRole('button', { name: /^Next free slot: / });
    expect(now.textContent).toBe('');
    expect(slot.textContent).toBe('');
    await user.click(slot);
    expect(onChoose).toHaveBeenCalledWith('next-slot');
    await user.click(now);
    expect(onChoose).toHaveBeenCalledWith('now');
  });
});

describe('PostDetail asks before approving a late post', () => {
  it('a late_choice refusal swaps Approve for the choice; nothing closes', async () => {
    approvePostMock.mockRejectedValueOnce(lateErr());
    const user = userEvent.setup();
    const onClose = vi.fn();
    wrap(<PostDetail post={latePost} onClose={onClose} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    expect(await screen.findByRole('group', { name: 'Past its slot' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // No error alert: the question is not a failure.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a post a platform already holds offers only approving without a move', async () => {
    approvePostMock.mockRejectedValueOnce(Object.assign(lateErr(), { nextSlot: undefined, choices: ['now'] })).mockResolvedValueOnce({ ok: true });
    const user = userEvent.setup();
    wrap(<PostDetail post={latePost} onClose={() => {}} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    const keep = await screen.findByRole('button', { name: /^Approve without moving/ });
    expect(screen.queryByRole('button', { name: /^Next free slot/ })).not.toBeInTheDocument();
    await user.click(keep);
    await waitFor(() => expect(approvePostMock).toHaveBeenLastCalledWith('launch', 'p1', undefined, undefined, 'now'));
  });

  it('"Next free slot" re-approves with late next-slot and closes', async () => {
    approvePostMock.mockRejectedValueOnce(lateErr()).mockResolvedValueOnce({ ok: true, late: { choice: 'next-slot', scheduledAt: NEXT, lateMinutes: 227 } });
    const user = userEvent.setup();
    const onClose = vi.fn();
    wrap(<PostDetail post={latePost} onClose={onClose} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    await user.click(await screen.findByRole('button', { name: /^Next free slot: / }));
    await waitFor(() => expect(approvePostMock).toHaveBeenLastCalledWith('launch', 'p1', undefined, undefined, 'next-slot'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The move is said out loud: a time never moves silently.
    expect(await screen.findByText(/Moved to /)).toBeInTheDocument();
  });

  it('"Send now" re-approves with late now', async () => {
    approvePostMock.mockRejectedValueOnce(lateErr()).mockResolvedValueOnce({ ok: true, late: { choice: 'now', scheduledAt: latePost.scheduledAt, lateMinutes: 227 } });
    const user = userEvent.setup();
    wrap(<PostDetail post={latePost} onClose={() => {}} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    await waitFor(() => expect(approvePostMock).toHaveBeenLastCalledWith('launch', 'p1', undefined, undefined, 'now'));
  });

  it('Back returns to the plain Approve button without approving', async () => {
    approvePostMock.mockRejectedValueOnce(lateErr());
    const user = userEvent.setup();
    wrap(<PostDetail post={latePost} onClose={() => {}} onEdit={() => {}} />);
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: /^approve$/i })).toBeInTheDocument();
    expect(approvePostMock).toHaveBeenCalledTimes(1);
  });
});

describe('askLateInToast (bulk approve and the row menu)', () => {
  it('asks once for every late post and re-approves each with the answer', async () => {
    const t = makeT('en');
    const approve = vi.fn((p, choice) => Promise.resolve({ ok: true, late: { choice, scheduledAt: NEXT } }));
    const onDone = vi.fn();
    const user = userEvent.setup();
    wrap(<div />);
    const posts = [{ id: 'a', campaign: 'c' }, { id: 'b', campaign: 'c' }];
    act(() => askLateInToast({ late: posts.map((post) => ({ post, nextSlot: NEXT })), approve, onDone, t }));
    expect(await screen.findByText('2 past their slot')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Next free slot: / }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(approve).toHaveBeenCalledTimes(2);
    expect(approve.mock.calls.map((c) => c[1])).toEqual(['next-slot', 'next-slot']);
    expect(onDone.mock.calls[0][0].results).toHaveLength(2);
    await waitFor(() => expect(screen.queryByText('2 past their slot')).not.toBeInTheDocument());
  });

  it('asks about posts a platform holds first, without a next slot, then about the rest', async () => {
    const t = makeT('en');
    const approve = vi.fn((p, choice) => Promise.resolve({ ok: true, late: { choice, scheduledAt: NEXT } }));
    const user = userEvent.setup();
    wrap(<div />);
    act(() => askLateInToast({ late: [{ post: { id: 'a' }, nextSlot: NEXT, canMove: true }, { post: { id: 'h' }, nextSlot: null, canMove: false }], approve, onDone: vi.fn(), t }));
    expect(await screen.findByText('Past its slot, already on the platform')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Next free slot/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Approve without moving/ }));
    await user.click(await screen.findByRole('button', { name: /^Next free slot: / }));
    await waitFor(() => expect(approve.mock.calls.map((c) => [c[0].id, c[1]])).toEqual([['h', 'now'], ['a', 'next-slot']]));
  });

  it('does nothing when no post was late', () => {
    const t = makeT('en');
    wrap(<div />);
    act(() => askLateInToast({ late: [], approve: vi.fn(), onDone: vi.fn(), t }));
    expect(screen.queryByRole('group', { name: 'Past its slot' })).not.toBeInTheDocument();
  });
});

describe('approveNoticeText names a move', () => {
  it('one moved post names its new time; several are counted', () => {
    const t = makeT('en');
    expect(approveNoticeText({ ok: true, late: { choice: 'next-slot', scheduledAt: NEXT } }, t)).toMatch(/^Approved\. Moved to /);
    expect(approveNoticeText([{ late: { choice: 'next-slot', scheduledAt: NEXT } }, { late: { choice: 'next-slot', scheduledAt: NEXT } }], t)).toBe('Approved. 2 moved to their next free slot.');
    expect(approveNoticeText({ ok: true, late: { choice: 'now', scheduledAt: NEXT } }, t)).toBeNull();
  });
});
