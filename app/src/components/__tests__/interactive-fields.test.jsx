import { render, screen } from '@testing-library/react';
import { chooseOption } from '../../test-utils/select.js';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import Composer, { InteractiveFields } from '../Composer.jsx';
import { PostPreview } from '../ui.jsx';
import { StoryStickerLayer } from '../ui/StoryStickerLayer.jsx';
import { updatePost } from '../../lib/api.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';

vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { assets: [], dir: '/tmp/assets' } }),
  useConfig: () => ({ data: { posting: { hashtagPresets: ['#brand', '#launch'] } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  createPost: vi.fn(() => Promise.resolve({ ok: true })),
  updatePost: vi.fn(() => Promise.resolve({ ok: true })),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));

// FR4: interactive-story authoring (Composer InteractiveFields) + the preview
// overlay (StoryStickerLayer in PostPreview). Honest per-platform applicability:
// mention is API-supported on IG; every other sticker is preview-only.

function renderPanel(props = {}) {
  const onStickersChange = vi.fn();
  const utils = render(
    <TooltipProvider>
      <InteractiveFields
        stickers={[]}
        onStickersChange={onStickersChange}
        {...props}
      />
    </TooltipProvider>,
  );
  return { ...utils, onStickersChange };
}

describe('InteractiveFields (FR4 authoring)', () => {
  it('renders the Add sticker menu and adds a poll with its fields', async () => {
    const user = userEvent.setup();
    const { onStickersChange } = renderPanel();
    await user.click(screen.getByRole('button', { name: /add sticker/i }));
    await user.click(screen.getByRole('button', { name: 'Poll' }));
    expect(onStickersChange).toHaveBeenCalledWith([
      { kind: 'poll', question: '', options: ['', ''] },
    ]);
  });

  it('shows the poll fields (question + two options) for an existing poll sticker', () => {
    renderPanel({ stickers: [{ kind: 'poll', question: 'Yes/No?', options: ['Yes', 'No'] }] });
    expect(screen.getByLabelText('Poll question')).toHaveValue('Yes/No?');
    expect(screen.getByLabelText('Poll option 1')).toHaveValue('Yes');
    expect(screen.getByLabelText('Poll option 2')).toHaveValue('No');
  });

  it('labels mention as API-supported and a poll as preview-only (honest applicability)', () => {
    renderPanel({ stickers: [{ kind: 'mention', handle: '@acme' }] });
    expect(screen.getByText('Instagram: supported')).toBeInTheDocument();
    expect(screen.queryByText(/preview only/i)).not.toBeInTheDocument();

    renderPanel({ stickers: [{ kind: 'link', url: '', label: '' }] });
    // The chip word names it; the hint (which also says "preview-only") is its description.
    expect(screen.getByRole('button', { name: /Instagram: preview only/i })).toHaveAccessibleDescription(/add this sticker by hand/i);
  });

  it('promises no hashtags: they were shown here and never posted', () => {
    renderPanel();
    expect(screen.queryByText(/hashtag/i)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('has no axe violations', async () => {
    const { container } = renderPanel({ stickers: [{ kind: 'poll', question: 'Q', options: ['Y', 'N'] }] });
    expect(await axeClean(container)).toHaveNoViolations();
  });
});

describe('Composer: the Instagram story form', () => {
  function renderComposer(props = {}) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ConfirmProvider>
            <Composer
              mode="create"
              post={null}
              campaigns={[{ id: 'launch', active: true, posts: [] }]}
              onClose={vi.fn()}
              accounts={{ meta: { configured: true } }}
              onSaved={vi.fn()}
              {...props}
            />
          </ConfirmProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
  }

  it('shows no hashtag presets, also when the project has some', async () => {
    const user = userEvent.setup();
    renderComposer();
    await chooseOption(user, screen.getByLabelText('Format'), 'story');
    expect(await screen.findByRole('button', { name: /add sticker/i })).toBeInTheDocument();
    expect(screen.queryByText('#brand #launch')).toBeNull();
    expect(screen.queryByText(/hashtag presets/i)).toBeNull();
  });

  it('an edit leaves a stored hashtag list alone', async () => {
    const user = userEvent.setup();
    const { container } = renderComposer({ mode: 'edit', post: { id: 'n1', campaign: 'launch', rev: 'r1', type: 'text', platforms: ['nostr'], caption: 'Hello', hashtags: ['nostr'], scheduledAt: '2099-01-01T10:00:00.000Z', approval: 'draft' } });
    await user.type(container.querySelector('#composer-caption'), ' you');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updatePost).toHaveBeenCalledTimes(1);
    expect(updatePost.mock.calls[0][3]).not.toHaveProperty('hashtags');
  });
});

describe('StoryStickerLayer + PostPreview overlay (FR4 preview)', () => {
  it('renders an aria-hidden overlay with the honest manual-add caption', () => {
    const { container } = render(
      <StoryStickerLayer interactiveStory={{ stickers: [{ kind: 'poll', question: 'Q', options: ['Y', 'N'] }] }} />,
    );
    expect(screen.getByText(/add stickers manually in instagram/i)).toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
  });

  it('renders nothing without stickers', () => {
    const { container } = render(<StoryStickerLayer interactiveStory={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('overlays stickers on the story preview video', () => {
    render(
      <TooltipProvider>
        <PostPreview
          post={{
            type: 'story',
            platforms: ['instagram'],
            media: { url: 'blob:abc', cover: null, file: 'st1.mp4' },
            interactiveStory: { stickers: [{ kind: 'link', url: 'https://x.com', label: 'Shop' }] },
          }}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText('Shop')).toBeInTheDocument();
  });

  it('does not overlay stickers on a non-story type', () => {
    render(
      <TooltipProvider>
        <PostPreview
          post={{
            type: 'reel',
            platforms: ['instagram'],
            media: { url: 'blob:abc', cover: null, file: 'r1.mp4' },
            interactiveStory: { stickers: [{ kind: 'link', url: 'https://x.com', label: 'Shop' }] },
          }}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByText('Shop')).not.toBeInTheDocument();
  });
});
