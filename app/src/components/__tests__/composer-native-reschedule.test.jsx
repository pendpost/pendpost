import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import Composer from '../Composer.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// A post a platform already holds as scheduled: a new time goes through reschedule (the save
// refuses it), everything else through the save. Any other post keeps its time in the save.
const updatePost = vi.fn();
const reschedulePost = vi.fn();

// The calendar itself is not under test: one button that picks the new time.
const LATER = '2099-02-01T10:00:00.000Z';
vi.mock('../ui/DateTimePicker.jsx', () => ({
  DateTimePicker: ({ onChange }) => <button type="button" onClick={() => onChange(LATER)}>pick time</button>,
}));

vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: '/tmp/assets', assets: [] } }),
  useConfig: () => ({ data: { posting: { hashtagPresets: [] } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  createPost: vi.fn(() => Promise.resolve({ ok: true })),
  updatePost: (...a) => updatePost(...a),
  reschedulePost: (...a) => reschedulePost(...a),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));

const post = {
  id: 'p1',
  campaign: 'launch',
  type: 'video',
  platforms: ['facebook'],
  approval: 'approved',
  status: 'scheduled',
  ids: { fbPostId: 'fb1' },
  derivedState: 'scheduled',
  scheduledAt: '2099-01-01T10:00:00Z',
  caption: 'a caption',
  rev: 1,
  media: { file: null, exists: false, url: null, cover: null, path: null },
};

function renderEdit(over = {}) {
  const p = { ...post, ...over };
  const onClose = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <Composer mode="edit" post={p} campaigns={[{ id: 'launch', active: true, posts: [p] }]} onClose={onClose} onSaved={vi.fn()} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { onClose, user: userEvent.setup() };
}
const pickAndSave = async (user) => {
  await user.click(screen.getByRole('button', { name: 'pick time' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
};
const needsConfirm = () => Object.assign(new Error('native'), { code: 'needs_confirm' });

beforeEach(() => {
  updatePost.mockReset().mockResolvedValue({ ok: true, rev: 2 });
  reschedulePost.mockReset().mockResolvedValue({ ok: true });
});

describe('Composer: a new time on a natively scheduled post', () => {
  it('saves the content without the time, then reschedules after the confirm', async () => {
    reschedulePost.mockRejectedValueOnce(needsConfirm());
    const { user, onClose } = renderEdit();
    await pickAndSave(user);
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3]).not.toHaveProperty('scheduledAt');
    expect(reschedulePost.mock.calls).toEqual([['launch', 'p1', LATER, false], ['launch', 'p1', LATER, true]]);
  });

  it('declined: says the time did not change, stays open, and saves again on the new rev', async () => {
    reschedulePost.mockRejectedValueOnce(needsConfirm());
    const { user, onClose } = renderEdit();
    await pickAndSave(user);
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The post keeps its old time.');
    expect(onClose).not.toHaveBeenCalled();
    expect(reschedulePost).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updatePost.mock.calls.map((c) => c[2])).toEqual([1, 2]);
  });

  it('an unchanged time never reschedules', async () => {
    const { user, onClose } = renderEdit();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3].scheduledAt).toBe(post.scheduledAt);
    expect(reschedulePost).not.toHaveBeenCalled();
  });

  it('a post no platform holds keeps the time in the save', async () => {
    const { user, onClose } = renderEdit({ status: 'planned', ids: {} });
    await pickAndSave(user);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3].scheduledAt).toBe(LATER);
    expect(reschedulePost).not.toHaveBeenCalled();
  });
});
