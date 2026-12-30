import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { axeClean } from '../../test-utils/axe.js';
import { setWritingPrefs } from '../../lib/writingPrefs.js';
import Composer from '../Composer.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// docs/ux/writing-frame.md O: own text per platform, one box, the row above it says whose text it is.
const updatePost = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock('../../lib/api.js', async () => ({
  ...(await vi.importActual('../../lib/api.js')),
  useActiveClient: () => ({ activeClient: { id: 'acme' }, activeClientId: 'acme' }),
  useAssets: () => ({ data: { dir: '/a', assets: [] } }),
  useConfig: () => ({ data: { posting: {} } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  updatePost: (...a) => updatePost(...a),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));

const base = { id: 'p1', campaign: 'launch', type: 'image', platforms: ['instagram', 'facebook', 'linkedin'], approval: 'draft', scheduledAt: '2030-07-01T10:00:00Z', caption: 'For all', rev: 'r1', media: { path: null, exists: false } };
const open = (over = {}) => {
  const post = { ...base, ...over };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en"><TooltipProvider><ConfirmProvider>
        <Composer mode="edit" post={post} campaigns={[{ id: 'launch', active: true, posts: [post] }]} onClose={vi.fn()} onSaved={vi.fn()} />
        <AppToast />
      </ConfirmProvider></TooltipProvider></I18nProvider>
    </QueryClientProvider>,
  );
};
const tab = (name) => screen.getByRole('button', { name });
const box = () => screen.getByRole('textbox', { name: /^Post text/ });
beforeEach(() => { updatePost.mockClear(); localStorage.clear(); });

describe('own text per platform', () => {
  it('starts from the shared text, changes only that platform, and is saved for it', async () => {
    const user = userEvent.setup();
    open();
    await user.click(tab('Text for LinkedIn'));
    expect(box()).toHaveValue('For all');
    expect(screen.getByText(/Same as "All"/)).toBeInTheDocument();
    await user.type(box(), ' at work');
    await user.click(tab('Text for all'));
    expect(box()).toHaveValue('For all');
    expect(screen.getByText('LinkedIn keeps its own text')).toBeInTheDocument();
    expect(tab('Text for LinkedIn, own text')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updatePost.mock.calls[0][3]).toMatchObject({ caption: 'For all', liCaption: 'For all at work', igCaption: null, fbCaption: null });
  });

  it('goes back to the text for all, with Undo', async () => {
    const user = userEvent.setup();
    open({ igCaption: 'Only IG' });
    await user.click(tab('Text for Instagram, own text'));
    await user.click(screen.getByRole('button', { name: 'Back to the text for all' }));
    expect(box()).toHaveValue('For all');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('Only IG');
  });

  it('an emptied own text means the shared one, and says so without jumping back while he types', async () => {
    const user = userEvent.setup();
    open({ igCaption: 'x' });
    await user.click(tab('Text for Instagram, own text'));
    await user.clear(box());
    expect(box()).toHaveValue('');
    expect(screen.getByText(/Same as "All"/)).toBeInTheDocument();
    await user.type(box(), 'New');
    expect(box()).toHaveValue('New');
  });

  it('too long for one platform: named with its number, shortened there with one click', async () => {
    const user = userEvent.setup();
    open({ caption: 'a'.repeat(2210) });
    expect(screen.getByText('Too long for Instagram (by 10)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Shorten only for Instagram' }));
    expect(box()).toHaveAccessibleName('Post text (Instagram)');
    await user.type(box(), '{Backspace>10/}');
    expect(document.getElementById('composer-text-counter')).toHaveTextContent('2200/2200');
    await user.click(tab('Text for all'));
    expect(screen.queryByText(/Too long for/)).toBeNull();
  });

  it('every platform has its own text: says that the shared one is not sent', () => {
    open({ igCaption: 'a', fbCaption: 'b', liCaption: 'c' });
    expect(screen.getByText('Every platform has its own text, so this one is not sent.')).toBeInTheDocument();
  });

  it('one platform: one text, no row; an unticked platform keeps its text while the form is open', async () => {
    const user = userEvent.setup();
    open({ platforms: ['instagram', 'linkedin'], liCaption: 'Work' });
    await user.click(screen.getByRole('button', { name: 'LinkedIn' }));
    expect(screen.queryByRole('group', { name: 'Text for' })).toBeNull();
    expect(box()).toHaveValue('For all');
    await user.click(screen.getByRole('button', { name: 'LinkedIn' }));
    await user.click(tab('Text for LinkedIn, own text'));
    expect(box()).toHaveValue('Work');
  });

  it('setting: an own text starts with an empty box, and what he does not type changes nothing', async () => {
    setWritingPrefs({ ownStart: 'empty' });
    const user = userEvent.setup();
    open();
    await user.click(tab('Text for LinkedIn'));
    expect(box()).toHaveValue('');
    await user.click(tab('Text for all'));
    expect(tab('Text for LinkedIn')).toBeInTheDocument();
    await user.click(tab('Text for LinkedIn'));
    await user.type(box(), 'Work');
    expect(tab('Text for LinkedIn, own text')).toBeInTheDocument();
  });

  it('the preview shows the words of the platform he looks at', async () => {
    const user = userEvent.setup();
    open();
    await user.click(tab('Text for LinkedIn'));
    await user.clear(box());
    await user.type(box(), 'Only for work');
    expect(screen.getByTestId('preview-text')).toHaveTextContent('Only for work');
    await user.click(tab('Text for all'));
    expect(screen.getByTestId('preview-text')).not.toHaveTextContent('Only for work');
  });

  it('an own text of blanks only is none: the text for all goes out', async () => {
    const user = userEvent.setup();
    open({ xCaption: 'X only', platforms: ['x', 'linkedin'] });
    await user.click(tab('Text for X, own text'));
    await user.clear(box());
    await user.type(box(), ' ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updatePost.mock.calls[0][3].xCaption).toBeNull();
  });

  it('a split thread comes back whole after the form was left', async () => {
    const user = userEvent.setup();
    const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} about winter bikes and salt.`).join(' ');
    const first = open({ platforms: ['x'], type: 'text', caption: long });
    await user.click(screen.getByRole('button', { name: /^split/i }));
    const title = screen.getByText(/thread/i, { selector: 'p.font-bold' }).textContent;
    first.unmount();
    open({ platforms: ['x'], type: 'text', caption: long });
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { container } = open({ caption: 'a'.repeat(2210), liCaption: 'Work' });
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
