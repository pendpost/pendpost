import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { axeClean } from '../../test-utils/axe.js';
import Composer from '../Composer.jsx';
import AppToast from '../AppToast.jsx';
import { suggestName } from '../SavedTexts.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// docs/ux/writing-frame.md B: saved blocks and templates, under the text.
let store;
const saveSavedText = vi.fn();
const deleteSavedText = vi.fn();
const saveConfig = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock('../../lib/api.js', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...(await vi.importActual('../../lib/api.js')),
    useActiveClient: () => ({ activeClient: { id: 'acme' }, activeClientId: 'acme' }),
    useAssets: () => ({ data: { dir: '/a', assets: [] } }),
    useConfig: () => ({ data: { rev: 'c1', posting: {} } }),
    saveConfig: (...a) => saveConfig(...a),
    usePlatformValidate: () => ({ data: undefined }),
    useValidateMedia: () => ({ data: undefined }),
    useSavedTexts: (enabled) => useQuery({ queryKey: ['saved-texts'], queryFn: () => Promise.resolve(structuredClone({ ok: true, ...store })), enabled }),
    saveSavedText: (...a) => saveSavedText(...a),
    deleteSavedText: (...a) => deleteSavedText(...a),
    lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
  };
});

const base = { id: 'p1', campaign: 'launch', type: 'image', platforms: ['instagram', 'x'], approval: 'draft', scheduledAt: '2030-07-01T10:00:00Z', caption: 'Hello world', rev: 'r1', media: { path: null, exists: false } };
const block = (i, over = {}) => ({ id: `b${i}`, kind: 'block', name: `Block ${i}`, text: `Text ${i}`, by: 'owner', at: '2026-01-01T00:00:00Z', usedAt: null, ...over });
const open = async (over = {}) => {
  const user = userEvent.setup();
  const post = { ...base, ...over };
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider locale="en"><TooltipProvider><ConfirmProvider>
        <Composer mode="edit" post={post} campaigns={[{ id: 'launch', active: true, posts: [post] }]} onClose={vi.fn()} onSaved={vi.fn()} />
        <AppToast />
      </ConfirmProvider></TooltipProvider></I18nProvider>
    </QueryClientProvider>,
  );
  return { user, view };
};
const box = () => document.getElementById('composer-caption');
const list = async (user) => { await user.click(screen.getByRole('button', { name: 'Saved texts' })); return within(await screen.findByRole('dialog', { name: 'Saved texts' })); };
beforeEach(() => {
  store = { blocks: [block(1, { name: 'Opening hours', text: 'Tue to Fri 9 to 6' }), block(2, { name: 'Hashtags', text: '#alpenrad', by: 'claude' })], templates: [] };
  saveSavedText.mockReset().mockResolvedValue({ ok: true });
  deleteSavedText.mockReset().mockResolvedValue({ ok: true });
});

describe('saved texts in the composer', () => {
  it('puts a block in where the cursor stands, with Undo, and stays in the text', async () => {
    const { user } = await open();
    box().focus();
    box().setSelectionRange(5, 11);
    fireEvent.select(box());
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: /^Opening hours/ }));
    expect(box()).toHaveValue('Hello Tue to Fri 9 to 6');
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box().selectionStart).toBe('Hello Tue to Fri 9 to 6'.length);
    expect(saveSavedText).toHaveBeenCalledWith({ id: 'b1', used: true });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('Hello world');
  });

  it('under a platform the block goes into its text only', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Text for X' }));
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: /^Hashtags/ }));
    expect(box()).toHaveValue('Hello world\n\n#alpenrad');
    await user.click(screen.getByRole('button', { name: 'Text for all' }));
    expect(box()).toHaveValue('Hello world');
  });

  it('names who saved it when it was not him', async () => {
    const { user } = await open();
    const l = await list(user);
    expect(await l.findByText('from claude: #alpenrad')).toBeInTheDocument();
  });

  it('saves the text as a block; a taken name is said there, and can be replaced', async () => {
    const { user } = await open();
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: 'Save the whole text as a block' }));
    expect(l.getByLabelText('Name of the block')).toHaveValue('Hello world');
    saveSavedText.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'name_taken' }));
    await user.click(l.getByRole('button', { name: 'Save' }));
    expect(await l.findByText('This name is taken.')).toBeInTheDocument();
    await user.click(l.getByRole('button', { name: 'Replace the old one' }));
    expect(saveSavedText).toHaveBeenLastCalledWith({ kind: 'block', name: 'Hello world', text: 'Hello world', replace: true });
    expect(await screen.findByText('"Hello world" is saved')).toBeInTheDocument();
  });

  it('nothing saved yet: says what a block is and how to make one', async () => {
    store = { blocks: [], templates: [] };
    const { user } = await open();
    const l = await list(user);
    expect(await l.findByText('No blocks yet')).toBeInTheDocument();
    expect(l.queryByRole('searchbox')).toBeNull();
  });

  it('many: searches names and texts', async () => {
    store.blocks = Array.from({ length: 24 }, (_, i) => block(i));
    const { user } = await open();
    const l = await list(user);
    await user.type(await l.findByRole('searchbox'), 'text 17');
    expect(l.getAllByRole('listitem')).toHaveLength(1);
  });

  it('changes one in place and saves it when he goes back', async () => {
    const { user } = await open();
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: 'Change "Opening hours"' }));
    await user.type(l.getByLabelText('Text'), '!');
    await user.click(l.getByRole('button', { name: 'Back to the list' }));
    expect(saveSavedText).toHaveBeenCalledWith({ id: 'b1', name: 'Opening hours', text: 'Tue to Fri 9 to 6!' });
  });

  it('deletes at once, with Undo', async () => {
    const { user } = await open();
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: 'Delete "Hashtags"' }));
    expect(deleteSavedText).toHaveBeenCalledWith('b2');
    await user.click(await screen.findByText('Undo'));
    expect(saveSavedText).toHaveBeenCalledWith({ id: 'b2', restore: true });
  });

  it('a template fills text, own texts, platforms and format, keeps the time, and Undo brings the old form back', async () => {
    store.templates = [{ id: 't1', kind: 'template', name: 'Service offer', by: 'owner', post: { caption: '[What] until Friday', xCaption: 'Short', platforms: ['instagram', 'x', 'linkedin'], type: 'text' } }];
    const { user } = await open();
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: 'Templates 1' }));
    await user.click(l.getByRole('button', { name: /^Service offer/ }));
    expect(box()).toHaveValue('[What] until Friday');
    await waitFor(() => expect(box()).toHaveFocus());
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, 6]);
    expect(screen.getByRole('button', { name: 'Text for X, own text' })).toBeInTheDocument();
    expect(screen.getByText(/^"Service offer" replaced your text/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('Hello world');
    expect(screen.queryByRole('button', { name: 'Text for LinkedIn' })).toBeNull();
  });

  it('saves the post as a template, without its time', async () => {
    const { user } = await open({ xCaption: 'Short' });
    const l = await list(user);
    await user.click(await l.findByRole('button', { name: 'Templates 0' }));
    await user.click(l.getByRole('button', { name: 'Save this post as a template' }));
    await user.click(l.getByRole('button', { name: 'Save' }));
    expect(saveSavedText).toHaveBeenCalledWith({ kind: 'template', name: 'Hello world', post: { caption: 'Hello world', xCaption: 'Short', platforms: ['instagram', 'x'], type: 'image' } });
  });

  it('the two choices of the project stand behind the gear of the list', async () => {
    const { user } = await open();
    const l = await list(user);
    await user.click(l.getByRole('button', { name: 'Settings for saved texts' }));
    await user.click(l.getByRole('switch', { name: /^All your projects/ }));
    expect(saveConfig).toHaveBeenCalledWith('c1', { posting: { savedTexts: { share: true } } });
    await user.click(l.getByRole('switch', { name: /^Your agent may/ }));
    expect(saveConfig).toHaveBeenLastCalledWith('c1', { posting: { savedTexts: { agentSave: false } } });
  });

  it('a text of another project can be used, not changed, and names its project', async () => {
    store.blocks = [block(9, { name: 'Shared', project: { id: 'b', name: 'Bergbrot' } })];
    const { user } = await open();
    const l = await list(user);
    expect(await l.findByText('Bergbrot')).toBeInTheDocument();
    expect(l.queryByRole('button', { name: 'Delete "Shared"' })).toBeNull();
    await user.click(l.getByRole('button', { name: /^Shared/ }));
    expect(box()).toHaveValue('Hello world Text 9');
    expect(saveSavedText).not.toHaveBeenCalled();
  });

  it('Undo takes the block out and leaves what he wrote after it', async () => {
    const { user } = await open();
    const l = await list(user);
    await user.click(l.getByRole('button', { name: /^Opening hours/ }));
    await user.type(box(), ' and more');
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('Hello world and more');
  });

  it('Undo of a template never writes over what he wrote since', async () => {
    store.templates = [{ id: 't9', kind: 'template', name: 'Offer', by: 'owner', text: 'Sale', post: { caption: 'Sale', platforms: ['telegram'], type: 'text' } }];
    const { user } = await open();
    const l = await list(user);
    await user.click(l.getByRole('button', { name: /^Templates/ }));
    await user.click(l.getByRole('button', { name: /^Offer/ }));
    await user.type(box(), ' today');
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(box()).toHaveValue('Sale today');
    expect(await screen.findByText(/Nothing was undone/)).toBeInTheDocument();
  });

  it('suggests a short name from the first words', () => {
    expect(suggestName('[What] for the winter service, until Friday')).toBe('What for the winter');
    expect(suggestName('  Hi\nthere ')).toBe('Hi there');
  });

  it('has no accessibility violations', async () => {
    const { user } = await open();
    await list(user);
    await screen.findByText('Opening hours');
    expect(await axeClean(screen.getByRole('dialog', { name: 'Saved texts' }))).toHaveNoViolations();
  });
});
