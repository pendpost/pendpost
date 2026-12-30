import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Composer from '../Composer.jsx';
import { createPost, updatePost } from '../../lib/api.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// write-dup: the composer opens with everything of the original in it, as a new post with its own
// name and no time. The server copies what has no field here (copyOf), so an emptied field is sent
// as null.
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: '/tmp/assets', assets: [] } }),
  useConfig: () => ({ data: { posting: {} } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  createPost: vi.fn(() => Promise.resolve({ ok: true })),
  updatePost: vi.fn(() => Promise.resolve({ ok: true })),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));
vi.mock('../ui/DateTimePicker.jsx', () => ({
  DateTimePicker: ({ value, onChange }) => <button type="button" onClick={() => onChange('2099-01-01T10:00:00.000Z')}>{value || 'no time'}</button>,
}));

const original = {
  id: 'v1', campaign: 'spring', rev: 'r1', type: 'video', platforms: ['x', 'mastodon'], approval: 'approved', derivedState: 'posted',
  scheduledAt: '2026-01-01T10:00:00Z', caption: 'Hello', xCaption: 'For X', mastodonCaption: 'For Mastodon', altText: 'A picture',
  ids: { xPostId: '1' }, media: { path: '/tmp/assets/a.mp4', file: 'a.mp4', exists: true },
};
const campaigns = [{ id: 'launch', active: true, posts: [] }, { id: 'spring', active: true, posts: [original] }];

function open(over = {}, props = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <Composer mode="create" seed={{ copyOf: { ...original, ...over } }} campaigns={campaigns} accounts={{ meta: { configured: true } }} onClose={vi.fn()} onSaved={vi.fn()} {...props} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => { createPost.mockClear(); updatePost.mockClear(); });

describe('Composer: duplicate a post', () => {
  it('opens as a copy with the texts in it, in the same campaign, and takes the next free slot', async () => {
    const { container } = open();
    expect(screen.getByRole('heading', { name: 'Duplicate post' })).toBeInTheDocument();
    expect(container.querySelector('#composer-caption')).toHaveValue('Hello');
    expect(screen.getByText('no time')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    expect(createPost.mock.calls[0][1].scheduledAt).toBe('next');
  });

  it('saves a new post that names the original, never an update of it', async () => {
    const { container } = open();
    fireEvent.change(container.querySelector('#composer-caption'), { target: { value: 'Hello again' } });
    await userEvent.click(screen.getByRole('button', { name: /^Text for Mastodon/ }));
    fireEvent.change(container.querySelector('#composer-caption'), { target: { value: '' } });
    await userEvent.click(screen.getByText('no time'));
    await userEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    const [campaign, post] = createPost.mock.calls[0];
    expect(campaign).toBe('spring');
    expect(post).toMatchObject({
      copyOf: { campaign: 'spring', id: 'v1' }, type: 'video', platforms: ['x', 'mastodon'], scheduledAt: '2099-01-01T10:00:00.000Z',
      caption: 'Hello again', xCaption: 'For X', mastodonCaption: null, path: '/tmp/assets/a.mp4', altText: 'A picture',
    });
    expect(post.id).not.toBe('v1');
    expect(updatePost).not.toHaveBeenCalled();
  });

  it('write-yt: asks for made for kids on a YouTube video only, and sends the answer', async () => {
    const { unmount } = open();
    expect(screen.queryByLabelText('Made for kids (YouTube)')).toBeNull();
    unmount();
    open({ type: 'youtube-short', platforms: ['youtube'], title: 'T', description: 'D' });
    const box = screen.getByLabelText('Made for kids (YouTube)');
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await userEvent.click(screen.getByText('no time'));
    await userEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    expect(createPost.mock.calls[0][1].madeForKids).toBe(true);
  });

  it('takes every slide along, also one whose file is not there yet', async () => {
    open({ type: 'carousel', platforms: ['instagram'], media: {}, mediaItems: [{ path: '/tmp/assets/1.jpg', url: 'https://a.example/1.jpg' }, { file: '2.jpg' }] });
    await userEvent.click(screen.getByText('no time'));
    await userEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    expect(createPost.mock.calls[0][1].mediaItems).toEqual([{ path: '/tmp/assets/1.jpg', url: 'https://a.example/1.jpg' }, { file: '2.jpg' }]);
  });

  it('offers an active campaign when the original\'s is archived', async () => {
    open({}, { campaigns: [campaigns[0], { ...campaigns[1], active: false }] });
    await userEvent.click(screen.getByText('no time'));
    await userEvent.click(screen.getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    expect(createPost.mock.calls[0][0]).toBe('launch');
  });
});
