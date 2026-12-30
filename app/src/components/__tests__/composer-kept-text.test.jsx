import { render, screen, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { setWritingPrefs } from '../../lib/writingPrefs.js';
import Composer from '../Composer.jsx';
import ThreadComposer from '../ThreadComposer.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { listKept, writeKept } from '../../lib/keptText.js';

// docs/ux/writing-frame.md D: what is typed stays until it is saved.
const createPost = vi.fn();
const updatePost = vi.fn();
let client = { id: 'acme', displayName: 'Acme' };
vi.mock('../../lib/api.js', async () => ({
  ...(await vi.importActual('../../lib/api.js')),
  useActiveClient: () => ({ activeClient: client, activeClientId: client.id }),
  useAssets: () => ({ data: { dir: '/a', assets: [] } }),
  useConfig: () => ({ data: { posting: { hashtagPresets: [] } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  createPost: (...a) => createPost(...a),
  updatePost: (...a) => updatePost(...a),
  lintText: vi.fn(() => Promise.resolve({ ok: true, clean: true, findings: [] })),
}));
vi.mock('../../lib/slots.js', async () => ({ ...(await vi.importActual('../../lib/slots.js')), useNextSlot: () => ({ data: { at: '2030-01-07T09:00:00Z', source: 'project' }, isError: false }) }));

const saved = {
  id: 'p1', campaign: 'launch', type: 'text', platforms: ['telegram'], approval: 'draft', scheduledAt: '2030-07-01T10:00:00Z',
  caption: 'saved text', altText: '', rev: 'r1', media: { file: null, exists: false, url: null, cover: null, path: null },
};
const camps = (post = saved) => [{ id: 'launch', active: true, posts: post ? [post] : [] }];
const accounts = { telegram: { authenticated: true }, mastodon: { authenticated: true } };
const ui = (el) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider locale="en"><TooltipProvider><ConfirmProvider>{el}<AppToast /></ConfirmProvider></TooltipProvider></I18nProvider>
  </QueryClientProvider>
);
const make = (props) => <Composer mode="create" post={null} campaigns={camps()} accounts={accounts} onClose={vi.fn()} onSaved={vi.fn()} {...props} />;
const edit = (post = saved, props) => <Composer mode="edit" post={saved} campaigns={camps(post)} accounts={accounts} onClose={vi.fn()} onSaved={vi.fn()} {...props} />;
const text = () => screen.getByRole('textbox', { name: /^post text/i });

beforeEach(() => { client = { id: 'acme', displayName: 'Acme' }; createPost.mockReset(); updatePost.mockReset(); });

describe('a new post', () => {
  it('comes back after the page is left, says from when, and can start empty with Undo', async () => {
    const user = userEvent.setup();
    const first = render(ui(make()));
    await user.type(text(), 'Hello');
    first.unmount();
    render(ui(make()));
    await screen.findByText(/^Your text from .* is back\.$/);
    expect(text()).toHaveValue('Hello');
    await user.click(screen.getByRole('button', { name: 'Start empty' }));
    expect(text()).toHaveValue('');
    expect(listKept('acme')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(text()).toHaveValue('Hello');
  });

  it('keeps nothing when only a network was ticked', async () => {
    const user = userEvent.setup();
    render(ui(make()));
    await user.click(screen.getByRole('button', { name: /mastodon/i }));
    expect(listKept('acme')).toEqual([]);
  });

  it('is there in its own project only', async () => {
    const user = userEvent.setup();
    const first = render(ui(make()));
    await user.type(text(), 'For Acme');
    first.unmount();
    client = { id: 'globex', displayName: 'Globex' };
    render(ui(make()));
    await act(async () => {});
    expect(text()).toHaveValue('');
    expect(listKept('acme')).toHaveLength(1);
  });

  it('goes only after the save worked', async () => {
    const user = userEvent.setup();
    createPost.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: true, post: { scheduledAt: '2030-01-07T09:00:00Z' } });
    render(ui(make()));
    await user.type(text(), 'Hello');
    await user.click(screen.getByRole('button', { name: /create draft/i }));
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1));
    expect(listKept('acme')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /create draft/i }));
    await waitFor(() => expect(listKept('acme')).toEqual([]));
  });

  it('says when this browser does not keep texts, and then asks before leaving', async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const onDirtyChange = vi.fn();
    render(ui(make({ onDirtyChange })));
    await user.type(text(), 'H');
    await screen.findByText(/does not keep texts/);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    spy.mockRestore();
  });

  it('names the campaign, the network, the file and the time that are gone', async () => {
    const first = render(ui(make()));
    await userEvent.type(text(), 'x');
    const [row] = listKept('acme');
    first.unmount();
    writeKept({ ...row, values: { ...row.values, caption: 'Back', campaign: 'old-one', platforms: ['telegram', 'x'], mediaPath: '/a/gone.jpg', scheduledIso: '2020-01-01T09:00:00Z' } });
    render(ui(make()));
    await waitFor(() => expect(text()).toHaveValue('Back'));
    expect(screen.getByText(/The campaign .* is no longer open/)).toBeInTheDocument();
    expect(screen.getByText(/No longer connected.*X/)).toBeInTheDocument();
    expect(screen.getByText(/gone\.jpg is no longer there/)).toBeInTheDocument();
    expect(screen.getByText(/time you picked has passed/)).toBeInTheDocument();
  });

  it('setting "waits above the form": the form starts empty and offers the text', async () => {
    const user = userEvent.setup();
    const first = render(ui(make()));
    await user.type(text(), 'Half');
    first.unmount();
    setWritingPrefs({ bring: 'list' });
    render(ui(make()));
    await user.click(await screen.findByRole('button', { name: 'Open this one' }));
    expect(text()).toHaveValue('Half');
    setWritingPrefs({ bring: 'now' });
  });

  it('two kept texts: the newest opens, the other one is named and can be opened', async () => {
    const user = userEvent.setup();
    const first = render(ui(make()));
    await user.type(text(), 'x');
    const [row] = listKept('acme');
    first.unmount();
    writeKept({ ...row, values: { ...row.values, caption: 'Newest' } });
    writeKept({ ...row, id: 'second', at: row.at - 5000, values: { ...row.values, caption: 'Older one' } });
    render(ui(make()));
    await waitFor(() => expect(text()).toHaveValue('Newest'));
    await user.click(await screen.findByRole('button', { name: 'Open this one' }));
    expect(text()).toHaveValue('Older one');
    expect(await screen.findByText(/Also kept.*Newest/)).toBeInTheDocument();
  });
});

describe('an edit', () => {
  const change = async (post) => {
    const first = render(ui(edit()));
    await userEvent.clear(text());
    await userEvent.type(text(), 'my text');
    first.unmount();
    return render(ui(edit(post)));
  };
  it('comes back and can go back to the saved version', async () => {
    await change();
    await screen.findByText(/is not saved yet/);
    expect(text()).toHaveValue('my text');
    await userEvent.click(screen.getByRole('button', { name: 'Back to the saved version' }));
    expect(text()).toHaveValue('saved text');
  });
  it('another field changed meanwhile: both stand, and the save goes against the new version', async () => {
    updatePost.mockResolvedValue({ ok: true, rev: 'r3' });
    await change({ ...saved, rev: 'r2', firstComment: 'by the agent' });
    await screen.findByText(/Changed in the meantime.*First comment/);
    expect(text()).toHaveValue('my text');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updatePost).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][2]).toBe('r2');
    expect(updatePost.mock.calls[0][3]).toMatchObject({ caption: 'my text', firstComment: 'by the agent' });
  });
  it('the same text changed meanwhile, also while the form is open: he chooses, and saving waits for it', async () => {
    const view = render(ui(edit()));
    await userEvent.clear(text());
    await userEvent.type(text(), 'my text');
    view.rerender(ui(edit({ ...saved, rev: 'r2', caption: 'agent text' })));
    await screen.findByText('agent text');
    expect(text()).toHaveValue('my text');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(updatePost).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Take this one' }));
    expect(text()).toHaveValue('agent text');
  });
  it('its post is gone: the text is offered as a new post', async () => {
    const first = render(ui(edit()));
    await userEvent.type(text(), ' and more');
    first.unmount();
    render(ui(make({ campaigns: camps(null) })));
    await userEvent.click(await screen.findByRole('button', { name: 'Make a new post' }));
    expect(text()).toHaveValue('saved text and more');
  });
});

it('a thread comes back too', async () => {
  const el = <ThreadComposer campaigns={camps()} onClose={vi.fn()} onSaved={vi.fn()} />;
  const first = render(ui(el));
  await userEvent.type(screen.getAllByRole('textbox')[0], 'opener');
  first.unmount();
  render(ui(el));
  await screen.findByText(/is back\.$/);
  expect(screen.getAllByRole('textbox')[0]).toHaveValue('opener');
});
