import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// A declined or changed post that a network still holds says so in plain words, on the row
// that already says where the post is. No control is added.

vi.mock('../../lib/api.js', () => ({
  useInsights: () => ({ data: undefined }),
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  usePendpostHealth: () => ({ data: { setup: { platforms: [] } } }),
  useConfig: () => ({ data: null }),
  useAccounts: () => ({ data: { meta: { paused: false } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePresubmitCheck: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useAssets: () => ({ data: { dir: 'data/media', assets: [] } }),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, errors: 0, warnings: 0, findings: [] })),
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
  runPublishDue: vi.fn(),
  updatePost: vi.fn(() => Promise.resolve({ ok: true })),
}));

const cloudState = { cloudOn: false, cloudLanes: ['linkedin', 'meta', 'x'], localOnlyTypes: ['carousel', 'nostr-longform'], resolved: true };
vi.mock('../../lib/cloud.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useCloudDelivery: () => cloudState,
}));

const slide = (n) => ({ file: `s${n}.png`, path: `/abs/s${n}.png`, exists: true, url: `/media?p=s${n}.png`, bytes: 2048, resolution: 'feed-4x5' });

const post = (type, extra = {}) => ({
  id: 'li04-niche-carousel',
  campaign: 'social-growth',
  caption: 'Swipe through',
  platforms: ['linkedin'],
  approval: 'approved',
  derivedState: 'scheduled',
  scheduledAt: '2099-07-30T09:00:00Z',
  type,
  rev: 'r1',
  executionMode: 'fully-scheduled',
  image: null,
  ids: {},
  cover: null,
  mediaItems: type === 'carousel' ? [{ path: '/abs/s1.png' }, { path: '/abs/s2.png' }] : undefined,
  media: type === 'carousel'
    ? { file: null, exists: true, bytes: null, url: null, cover: null, path: null, resolution: null, items: [slide(1), slide(2)] }
    : { file: 'v.mp4', exists: true, bytes: 10, url: '/media?p=v.mp4', cover: null, path: '/abs/v.mp4', resolution: 'feed-4x5', items: [] },
  ...extra,
});

const renderDetail = (p, locale = 'en') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <TooltipProvider>
          <ConfirmProvider>
            <PostDetail post={p} onClose={() => {}} onEdit={() => {}} onNavigate={() => {}} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
};

beforeEach(() => vi.clearAllMocks());

const held = (nativeOpen, extra = {}) => post('reel', { platforms: ['youtube'], approval: 'rejected', ids: { ytVideoId: 'v1' }, nativeOpen, ...extra });
const row = (over) => [{ platform: 'youtube', id: 'v1', work: 'withdraw', state: 'held', error: null, message: null, ...over }];

describe('what a network holds against the decision', () => {
  it('says that the network can still publish it', () => {
    renderDetail(held(row({ error: 'no_answer' })));
    expect(screen.getByText('YouTube still holds a version that is no longer approved and can publish it. pendpost keeps trying to take it back.')).toBeInTheDocument();
    expect(screen.queryByText(/Scheduled natively ·/)).not.toBeInTheDocument();
  });

  it('says that a parked video does not go out, and when the approved version is not on it yet', () => {
    const { unmount } = renderDetail(held(row({ state: 'parked', work: null })));
    expect(screen.getByText(/has no publish time, so it will not go out/)).toBeInTheDocument();
    unmount();
    renderDetail(held(row({ state: 'parked', work: 'send', error: 'update_failed' }), { approval: 'approved' }));
    expect(screen.getByText(/could not schedule the approved version yet/)).toBeInTheDocument();
  });

  it('never calls a post declined and gone that is already out', () => {
    renderDetail(held(row({ state: 'published', work: null })));
    expect(screen.getByText(/published this before pendpost could stop it/)).toBeInTheDocument();
  });

  it('keeps the row of a network that was taken off the post, in Swiss German too', () => {
    renderDetail(held([{ platform: 'mastodon', id: 'q1', work: 'withdraw', state: 'held', error: null }], { platforms: ['linkedin'], ids: {} }), 'de-CH');
    expect(screen.getByText(/^Auf Mastodon liegt noch eine Fassung/)).toBeInTheDocument();
  });

  it('leaves a post the network holds as approved unchanged', () => {
    renderDetail(held(null, { approval: 'approved' }));
    expect(screen.getByText('Scheduled natively · v1')).toBeInTheDocument();
  });
});
