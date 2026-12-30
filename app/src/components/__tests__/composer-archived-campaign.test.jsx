import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Composer from '../Composer.jsx';
import { createPost } from '../../lib/api.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';

// camp-archived: an archived campaign takes no new posts, so the composer does not offer one.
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

const post = { id: 'p1', campaign: 'winter', rev: 'r', type: 'text', platforms: ['x'], approval: 'draft', derivedState: 'planned', scheduledAt: '2099-01-01T10:00:00Z', caption: 'Hello', ids: {}, media: {} };
const C = (id, active) => ({ id, active, posts: [] });
function open(campaigns, props = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en"><TooltipProvider><ConfirmProvider>
        <Composer mode="create" campaigns={campaigns} accounts={{ x: { configured: true } }} onClose={vi.fn()} onSaved={vi.fn()} {...props} />
      </ConfirmProvider></TooltipProvider></I18nProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => createPost.mockClear());

describe('Composer: archived campaigns', () => {
  it('offers the active ones only', async () => {
    open([C('winter', false), C('spring', true), C('summer', true)]);
    await userEvent.click(screen.getByLabelText('Campaign'));
    const names = screen.getAllByRole('radio').map((o) => o.textContent).join('|');
    expect(names).toMatch(/spring/i);
    expect(names).toMatch(/summer/i);
    expect(names).not.toMatch(/winter/i);
  });
  it('stands on the one that is active', () => {
    open([C('winter', false), C('spring', true)]);
    expect(screen.getByLabelText('Campaign')).toHaveAttribute('data-value', 'spring');
  });
  it('offers a new one when every campaign is archived', async () => {
    open([C('winter', false)], { seed: { type: 'text', caption: 'x' } });
    await userEvent.click(screen.getByLabelText('Campaign'));
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Name of the new campaign' })).toBeInTheDocument();
  });
  it('starts a copy of a post from an archived campaign in an active one', () => {
    open([C('winter', false), C('spring', true), C('summer', true)], { seed: { copyOf: post } });
    expect(screen.getByLabelText('Campaign')).toHaveTextContent(/spring/i);
  });
  it('still edits a post that lives in an archived campaign', () => {
    const { container } = open([C('winter', false)], { mode: 'edit', post });
    expect(container.querySelector('#composer-caption')).toHaveValue('Hello');
  });
  it('explains the refusal of the server in both languages', () => {
    expect(humanizeAction({ code: 'campaign_archived' }, makeT('en')).text).toMatch(/archived.*Choose another/);
    expect(humanizeAction({ code: 'campaign_archived' }, makeT('de-CH')).text).toMatch(/archiviert/);
  });
});
