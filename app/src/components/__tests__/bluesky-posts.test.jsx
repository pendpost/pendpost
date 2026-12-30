// Posts on Bluesky in the Studio (docs/ux/s3-networks-frame.md, B rows): the form and the saved post.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Composer from '../Composer.jsx';
import { BetaOffLine } from '../NetPost.jsx';
import { MaybeOut } from '../BlueskyPost.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

let beta;
let assets;
const saveConfig = vi.fn((rev, patch) => { beta = patch.posting.beta.blueskyPosts; return Promise.resolve({ ok: true }); });
const updatePost = vi.fn(() => Promise.resolve({ ok: true, rev: 'r2' }));
const createPost = vi.fn(() => Promise.resolve({ ok: true, post: { id: 'n' } }));
const fetchLinkCard = vi.fn(() => Promise.resolve({ title: 'Winter service at Alpenrad', description: 'Two hours', read: true }));
const connectPlatform = vi.fn(() => Promise.resolve({ ok: true }));
const markPosted = vi.fn(() => Promise.resolve({ ok: true }));
const reschedulePost = vi.fn();
const runPublishDue = vi.fn(() => Promise.resolve({ ok: true, results: [] }));
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: 'data/media', assets } }),
  useConfig: () => ({ data: { rev: 'c1', posting: { hashtagPresets: [], beta: { blueskyPosts: beta } } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  usePendpostHealth: () => ({ data: undefined }),
  fetchLinkCard: (...a) => fetchLinkCard(...a),
  connectPlatform: (...a) => connectPlatform(...a),
  connectStatus: () => Promise.resolve({ state: 'connected' }),
  recheckHealth: () => Promise.resolve({}),
  markPosted: (...a) => markPosted(...a),
  reschedulePost: (...a) => reschedulePost(...a),
  runPublishDue: (...a) => runPublishDue(...a),
  saveConfig: (...a) => saveConfig(...a),
  fetchConfig: () => Promise.resolve({ rev: 'c1' }),
  createPost: (...a) => createPost(...a),
  updatePost: (...a) => updatePost(...a),
  lintText: () => Promise.resolve({ ok: true, clean: true, findings: [] }),
}));

const post = (extra = {}) => ({ id: 'p1', campaign: 'c', type: 'text', platforms: ['facebook', 'bluesky'], approval: 'pending', status: 'planned', derivedState: 'waiting-due', scheduledAt: '2030-07-01T10:00:00Z', caption: 'Hello', rev: 'r1', media: { file: null, exists: false, url: null, cover: null, path: null, items: [] }, ...extra });
const wrap = (el, locale = 'en') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>{el}<AppToast /></ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>);
let accounts;
const form = (p, locale) => wrap(<Composer mode={p ? 'edit' : 'create'} post={p || undefined} accounts={accounts} posting={{ platforms: { facebook: true }, beta: { blueskyPosts: beta } }} campaigns={[{ id: 'c', active: true, posts: p ? [p] : [] }]} onClose={() => {}} onSaved={() => {}} />, locale);
const chip = () => screen.queryByRole('button', { name: /^Bluesky/ });
const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save( changes)?$/ }));
const page = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Text for ${name}`) }));

beforeEach(() => {
  beta = true;
  assets = [];
  accounts = { meta: { configured: true }, bluesky: { authenticated: true } };
  vi.clearAllMocks();
  localStorage.clear();
});

describe('the form', () => {
  it('has no Bluesky while the beta is off', () => {
    beta = false;
    form(null);
    expect(screen.getByRole('button', { name: 'Facebook' })).toBeInTheDocument();
    expect(chip()).toBeNull();
  });

  it('offers it with its Beta sign and never ticks it by itself', () => {
    accounts = { bluesky: { authenticated: true } };
    form(null);
    expect(chip()).toHaveAccessibleName('Bluesky Beta');
    expect(chip()).toHaveAttribute('aria-pressed', 'false');
  });

  it('counts like Bluesky and gives it a text of its own in one click', async () => {
    form(post({ caption: `${'a'.repeat(300)}👨‍👩‍👧‍👦` }));
    fireEvent.click(screen.getByRole('button', { name: 'Shorten only for Bluesky' }));
    const box = document.querySelector('#composer-caption');
    fireEvent.change(box, { target: { value: 'Short' } });
    save();
    await waitFor(() => expect(updatePost).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3]).toMatchObject({ bskyCaption: 'Short', bskyCard: null });
  });

  it('shows the card of a link and takes it out', async () => {
    form(post({ caption: 'Read https://alpenrad.example/winter.' }));
    page('Bluesky');
    expect((await screen.findAllByText('Winter service at Alpenrad'))[0]).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Show a card for the link' }));
    expect(screen.queryByText('Winter service at Alpenrad')).toBeNull();
    save();
    await waitFor(() => expect(updatePost).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3].bskyCard).toBe(false);
  });

  it('connects in place, and wants a dot in the name', async () => {
    accounts = { meta: { configured: true }, bluesky: { authenticated: false } };
    form(post());
    expect(screen.getByText('Bluesky is not connected yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    fireEvent.change(screen.getByLabelText('Handle or email'), { target: { value: 'alpenrad' } });
    fireEvent.change(screen.getByLabelText('App password'), { target: { value: 'xxxx' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect((await screen.findAllByText(/A handle has a dot in it/))[0]).toBeInTheDocument();
    expect(connectPlatform).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Handle or email'), { target: { value: 'alpenrad.bsky.social' } });
    fireEvent.click(screen.getByRole('button', { name: /again|Retry/i }));
    await waitFor(() => expect(connectPlatform).toHaveBeenCalledWith('bluesky', { identifier: 'alpenrad.bsky.social', appPassword: 'xxxx' }));
    expect(await screen.findByText('Bluesky is connected')).toBeInTheDocument();
  });

  it('says what it leaves out: the videos, everything after four pictures, a format it does not take', () => {
    const items = (l) => ({ type: 'carousel', mediaItems: l.map((f) => ({ path: `data/media/${f}` })) });
    const one = form(post(items(['a.png', 'b.mp4', 'c.png'])));
    expect(screen.getByText('Bluesky does not mix pictures and videos. It gets 2 pictures.')).toBeInTheDocument();
    one.unmount();
    const two = form(post(items(['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png'])));
    expect(screen.getByText('Bluesky takes 4 pictures. It gets the first 4 of 6.')).toBeInTheDocument();
    two.unmount();
    form(post({ type: 'reel' }));
    expect(screen.getByText('Bluesky gets text and pictures from here, not this format.')).toBeInTheDocument();
  });

  it('has no axe problem', async () => {
    const { container } = form(post({ caption: 'Read https://alpenrad.example/winter.' }));
    page('Bluesky');
    await axeClean(container);
  });
});

describe('a saved post', () => {
  const maybe = post({ lookUrl: 'https://bsky.app/profile/did:plc:x/post/3k', publishHold: { lane: 'bluesky', code: 'publish_unconfirmed' } });
  it('lets him look, and "It is there" closes only Bluesky', async () => {
    wrap(<MaybeOut post={maybe} lane="bluesky" name="Bluesky" />);
    expect(screen.getByRole('link', { name: 'Look on Bluesky' })).toHaveAttribute('href', maybe.lookUrl);
    fireEvent.click(screen.getByRole('button', { name: 'It is there' }));
    await waitFor(() => expect(markPosted).toHaveBeenCalledWith('c', 'p1', maybe.lookUrl, 'bluesky'));
    expect(reschedulePost).not.toHaveBeenCalled();
  });

  it('sends again only after he said that it is not there', async () => {
    reschedulePost.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'needs_confirm', error: 'publish_unconfirmed' })).mockResolvedValue({ ok: true });
    wrap(<MaybeOut post={maybe} lane="bluesky" name="Bluesky" />);
    expect(reschedulePost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Not there, send again' }));
    await waitFor(() => expect(runPublishDue).toHaveBeenCalledTimes(1));
    expect(reschedulePost).toHaveBeenLastCalledWith('c', 'p1', maybe.scheduledAt, true);
  });

  it('approved before the beta went off: it goes out, or he takes Bluesky off', async () => {
    beta = false;
    const change = vi.fn(() => Promise.resolve());
    wrap(<BetaOffLine post={post({ approval: 'approved', heldBetas: ['blueskyPosts'] })} change={change} />);
    expect(screen.getByText(/^Posts on Bluesky: .*goes out as you approved it/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave Bluesky out' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ platforms: ['facebook'] }));
  });
});
