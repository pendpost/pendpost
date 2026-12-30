import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// A network that refused a name or a PDF says "Not published" at its row, never "Pending".

vi.mock('../../lib/api.js', () => ({
  useSetConfig: () => ({ mutateAsync: vi.fn() }),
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
  runPublishDue: vi.fn(),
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

const HOUR = 3600 * 1000;
const approvedPost = {
  id: 'p1',
  campaign: 'launch',
  caption: 'Hello world',
  platforms: ['telegram'],
  approval: 'approved',
  approvalAt: new Date(Date.now() - HOUR).toISOString(),
  derivedState: 'waiting-due',
  status: 'planned',
  scheduledAt: new Date(Date.now() + 48 * HOUR).toISOString(),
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

function renderDetail(post, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <TooltipProvider>
          <ConfirmProvider>
            <PostDetail post={post} onClose={() => {}} onEdit={() => {}} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const refused = (code) => ({ ...approvedPost, platforms: ['instagram', 'telegram'], type: 'image', derivedState: 'publish-failed', igPeople: { tags: [{ name: 'luka' }], coauthors: [] }, lastFailure: { lane: 'instagram', code, error: 'no', at: new Date().toISOString() } });

describe('a refused platform', () => {
  it('says "Not published" at its row only', () => {
    renderDetail(refused('ig_name_refused'));
    expect(screen.getAllByText('Not published')).toHaveLength(1);
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });
  it('any other failure keeps the word of the row', () => {
    renderDetail(refused('network'));
    expect(screen.queryByText('Not published')).toBeNull();
  });
});
