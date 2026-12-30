import { render, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import Composer from '../Composer.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// write-utm: the preview and the counters show links with the project's tracking on them, as the
// server saves them. The field itself stays as typed.
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: '/tmp/assets', assets: [] } }),
  useConfig: () => ({ data: { posting: { utm: 'utm_source=pendpost', hashtagPresets: [] } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  createPost: vi.fn(() => Promise.resolve({ ok: true })),
  updatePost: vi.fn(() => Promise.resolve({ ok: true })),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));

function basePost(platforms, extra = {}) {
  return {
    id: 'p1',
    campaign: 'launch',
    type: 'video',
    platforms,
    approval: 'draft',
    derivedState: 'scheduled',
    scheduledAt: '2026-07-01T10:00:00Z',
    caption: 'a caption',
    rev: 1,
    media: { file: null, exists: false, url: null, cover: null, path: null },
    ...extra,
  };
}

function renderEditComposer(post, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <TooltipProvider>
          <ConfirmProvider>
            <Composer
              mode="edit"
              post={post}
              campaigns={[{ id: 'launch', active: true, posts: [post] }]}
              onClose={vi.fn()}
              onSaved={vi.fn()}
            />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Composer: link tracking', () => {
  const type = (value) => {
    const field = document.querySelector('#composer-caption');
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
    return field;
  };

  it('counts and previews the link as it will go out, and leaves the field as typed', () => {
    const { container } = renderEditComposer(basePost(['x', 'mastodon'], { xCaption: 'a' }));
    const field = type('Read https://a.example/x.');
    expect(field.value).toBe('Read https://a.example/x.');
    // Typing on after leaving the field must not land behind a tag.
    expect(type('Read https://a.example/x/shop/42').value).toBe('Read https://a.example/x/shop/42');
    expect(container.textContent).toContain('https://a.example/x/shop/42?utm_source=pendpost');
  });

  it('previews a link without it once the owner took it off a saved text', () => {
    const { container } = renderEditComposer(basePost(['x', 'mastodon'], { caption: 'https://a.example/x?utm_source=old https://b.example' }));
    type('https://a.example/x https://b.example https://c.example');
    expect(container.textContent).toContain('https://c.example?utm_source=pendpost');
    expect(container.textContent).not.toMatch(/a\.example\/x\?utm|b\.example\?utm/);
  });
});
