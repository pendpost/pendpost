import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import en from '../../locales/en.json';

// The post detail mounts the media-after-posting control on the File row of a VIDEO post only
// (docs/specs/media-cleanup.md 5.6). The row's own behaviour lives in MediaFileRow.test.jsx.
const getMock = vi.fn();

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
  approvePost: vi.fn(),
  rejectPost: vi.fn(),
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
  getMediaAfterPost: (...a) => getMock(...a),
  setMediaAfterPost: vi.fn(),
}));

const basePost = {
  id: 'p1',
  campaign: 'launch',
  caption: 'Spring launch, part 3',
  platforms: ['instagram'],
  approval: 'approved',
  derivedState: 'posted',
  status: 'posted',
  scheduledAt: '2026-12-11T16:00:00Z',
  postedAt: '2026-12-11T16:00:05Z',
  type: 'reel',
  rev: 1,
  executionMode: 'fully-scheduled',
  image: null,
  ids: {},
  cover: null,
  publishedVia: null,
  externalUrl: null,
  verify: null,
  media: { file: 'data/media/launch/reel-03.mp4', exists: true, bytes: 48600000, url: '/media/launch/reel-03.mp4', cover: null, path: 'data/media/launch/reel-03.mp4', kind: 'video' },
};
const imagePost = { ...basePost, id: 'p2', type: 'image', media: { file: 'data/media/launch/hero.jpg', exists: true, bytes: 1000, url: '/media/launch/hero.jpg', cover: null, path: 'data/media/launch/hero.jpg', kind: 'image' } };

function renderDetail(post) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <PostDetail post={post} onClose={() => {}} onEdit={() => {}} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const GROUP = en.strings['postDetail.mediaAfter.group'];

beforeEach(() => {
  getMock.mockReset();
  getMock.mockImplementation(() => Promise.resolve({ ok: true, mode: 'keep', fate: { state: 'keeps', by: [] } }));
});

describe('PostDetail: media after posting on the file row', () => {
  it('a video post shows the three glyphs and the outcome', async () => {
    renderDetail(basePost);
    expect(await screen.findByRole('group', { name: GROUP })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.strings['postDetail.mediaAfter.mode.keep'] })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(en.strings['postDetail.mediaAfter.kept'])).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith({ campaign: 'launch', postId: 'p1', clientId: undefined });
  });

  it('an image post keeps today\'s row and never asks', async () => {
    renderDetail(imagePost);
    expect(screen.getByText(imagePost.media.file)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('group', { name: GROUP })).toBeNull());
    expect(getMock).not.toHaveBeenCalled();
  });
});
