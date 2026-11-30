import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// (harness copied from post-detail.test.jsx)
// B3: PostDetail full useT migration. Every user-facing literal flows through
// the translator under postDetail.* (reusing approvals.* where it fits). The
// locale guard only catches statically-resolvable translator keys absent from
// en.json - it CANNOT see an un-migrated hardcoded English literal. This render
// test is the completeness backstop: locale='en' => no raw key id is visible
// (no leftover 'postDetail.' text) AND the prior English copy still renders
// verbatim; locale='de-CH' => a backfilled string renders in German and a
// deliberately-omitted key silently falls back to English.
const accountsState = { data: { meta: { paused: false } } };

vi.mock('../../lib/api.js', () => ({
  useInsights: () => ({ data: undefined }),
  useActiveClient: () => ({ activeClient: { id: 'acme', displayName: 'Acme Retail', accent: '#22566d' }, activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: { setup: { platforms: [] } } }),
  useConfig: () => ({ data: null }),
  useAccounts: () => accountsState,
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
}));

const basePost = {
  id: 'p1',
  campaign: 'spring',
  title: 'Spring promo',
  caption: 'A caption',
  firstComment: 'First comment text',
  approvalNote: 'Tighten the hook',
  platforms: ['instagram', 'facebook'],
  approval: 'pending',
  derivedState: 'scheduled',
  scheduledAt: '2026-07-01T10:00:00Z',
  type: 'reel',
  rev: 1,
  executionMode: 'fully-scheduled',
  image: null,
  ids: {},
  cover: null,
  publishedVia: null,
  externalUrl: null,
  verify: null,
  media: { file: 'reel.mp4', exists: true, bytes: 1000, url: '/media?p=reel.mp4', cover: '/media?p=reel.jpg', path: 'reel.mp4' },
};

function renderDetail({ post = basePost, locale = 'en' } = {}) {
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

beforeEach(() => {
  accountsState.data = { meta: { paused: false } };
});

// Studio polish group B (owner-approved 19.11.2026).
describe('P3: a published post links to its live post', () => {
  it('a lane with a permalink is a "View on <lane>" link; a lane without stays a plain glyph', () => {
    const post = { ...basePost, approval: 'approved', derivedState: 'posted', status: 'posted', postedAt: '2026-07-01T10:02:00Z', permalinks: { instagram: 'https://www.instagram.com/p/abc/' } };
    renderDetail({ post });
    const link = screen.getByRole('link', { name: 'View on Instagram' });
    expect(link).toHaveAttribute('href', 'https://www.instagram.com/p/abc/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('link', { name: 'View on Facebook' })).toBeNull();
  });

  it('a hand-posted lane with its link recorded does not ask to add the link again', () => {
    const post = { ...basePost, platforms: ['mastodon'], approval: 'approved', derivedState: 'posted', status: 'posted', publishedVia: 'manual', externalUrl: null, postedAt: '2026-07-01T10:02:00Z', manualCompletions: { mastodon: { at: '2026-07-01T10:02:00Z', externalUrl: 'https://mastodon.example/@a/1' } } };
    renderDetail({ post });
    expect(screen.getByRole('link', { name: 'View on Mastodon' })).toHaveAttribute('href', 'https://mastodon.example/@a/1');
    expect(screen.queryByRole('button', { name: /add the post link/i })).toBeNull();
  });
});

describe('P5: a calmer header', () => {
  it('an editable post has no header timestamp (the Schedule field says when)', () => {
    renderDetail();
    const header = document.querySelector('[role="dialog"] header');
    expect(header.textContent).not.toMatch(/ago|in \d+ (hours?|days?)/);
  });

  it('a published post reads ONE stamp, when it went out', () => {
    renderDetail({ post: { ...basePost, approval: 'approved', derivedState: 'posted', status: 'posted', postedAt: '2026-07-01T10:02:00Z' } });
    const header = document.querySelector('[role="dialog"] header');
    expect(header.textContent).toMatch(/Published /);
    expect(header.textContent).not.toMatch(/ago/);
  });
});

describe('P7: rare fields wait behind "More"', () => {
  const xPost = { ...basePost, platforms: ['x'], type: 'text', title: null, caption: 'Hello', firstComment: '', xCaption: '', media: { file: null, exists: false, bytes: null, url: null, cover: null, path: null } };

  it('an empty rare field is tucked away; one "More" control brings them back', async () => {
    const user = userEvent.setup();
    renderDetail({ post: xPost });
    expect(screen.queryByLabelText(/Replies to/)).toBeNull();
    const more = screen.getByRole('button', { name: /more fields?$/ });
    await user.click(more);
    expect(screen.getByLabelText(/Replies to/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /more fields?$/ })).toBeNull();
  });

  it('a rare field that holds something always shows', () => {
    renderDetail({ post: { ...xPost, xReplyTo: 'p0' } });
    expect(screen.getByLabelText(/Replies to/)).toHaveValue('p0');
  });

  it('a text post without media tucks an empty alt text away too', () => {
    renderDetail({ post: xPost });
    expect(screen.queryByLabelText(/Alt text/i)).toBeNull();
  });

  it('a media post keeps its alt text field in view, empty or not', () => {
    renderDetail({ post: { ...basePost, platforms: ['instagram'], type: 'image', altText: '', media: { ...basePost.media, file: 'a.png', url: '/media?p=a.png', path: 'a.png' } } });
    expect(screen.getByLabelText(/Alt text/i)).toBeInTheDocument();
  });
});

describe('P8: links in the post text read as chips until you click in', () => {
  const url = 'https://www.till.ch/launch/?utm_source=linkedin&utm_medium=social&utm_campaign=launch-2026';
  const post = { ...basePost, caption: `We are live. Read more: ${url}. See you there.` };

  it('shows a domain/path chip with the full URL on it, and the raw text once you click in', async () => {
    const user = userEvent.setup();
    renderDetail({ post });
    const field = screen.getByRole('textbox', { name: 'Post text' });
    expect(field).toHaveAttribute('data-link-chips');
    const chip = document.querySelector('[data-link-chip]');
    expect(chip).toHaveTextContent('till.ch/launch');
    expect(chip).toHaveAttribute('data-link-chip', url);
    expect(field).toHaveTextContent('We are live. Read more:');
    expect(field).toHaveTextContent('. See you there.');
    expect(field.textContent).not.toContain('utm_source');
    await user.click(field);
    const textarea = screen.getByRole('textbox', { name: 'Post text' });
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveValue(post.caption);
  });

  it('the chip view is axe-clean (a textbox with a non-tabbable chip inside)', async () => {
    renderDetail({ post });
    expect(await axeClean(document.querySelector('[data-link-chips]').parentElement)).toHaveNoViolations();
  });

  it('tapping the chip shows the full URL and does not open the editor', async () => {
    const user = userEvent.setup();
    renderDetail({ post });
    await user.click(document.querySelector('[data-link-chip]'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(url);
    expect(screen.getByRole('textbox', { name: 'Post text' }).tagName).toBe('DIV');
  });
});

describe('P12: post by hand from the "..." menu', () => {
  it('Copy text and Download media sit beside Mark as posted; Copy puts the lane text on the clipboard', async () => {
    const user = userEvent.setup();
    renderDetail({ post: { ...basePost, platforms: ['instagram'], caption: 'Hand me over' } });
    await user.click(screen.getByRole('button', { name: /more actions/i }));
    const labels = screen.getAllByRole('button').map((b) => b.textContent.trim());
    const copy = labels.indexOf('Copy text');
    const download = labels.indexOf('Download media');
    const mark = labels.indexOf('Mark as posted');
    expect(copy).toBeGreaterThan(-1);
    expect(download).toBe(copy + 1);
    expect(mark).toBe(download + 1);
    await user.click(screen.getByRole('button', { name: 'Copy text' }));
    expect(await navigator.clipboard.readText()).toBe('Hand me over');
  });

  it('Mark as posted asks for the live link (empty allowed)', async () => {
    const user = userEvent.setup();
    renderDetail({ post: { ...basePost, platforms: ['instagram'] } });
    await user.click(screen.getByRole('button', { name: /more actions/i }));
    await user.click(screen.getByRole('button', { name: 'Mark as posted' }));
    const dialog = await screen.findByRole('dialog', { name: /posted/i });
    expect(dialog.querySelector('input, textarea')).not.toBeNull();
  });

  it('a published post offers none of them', async () => {
    const user = userEvent.setup();
    renderDetail({ post: { ...basePost, approval: 'approved', derivedState: 'posted', status: 'posted', postedAt: '2026-07-01T10:02:00Z' } });
    const more = screen.queryByRole('button', { name: /more actions/i });
    if (more) await user.click(more);
    expect(screen.queryByRole('button', { name: 'Copy text' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Download/ })).toBeNull();
  });
});
