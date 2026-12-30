// People on Instagram in the Studio (docs/ux/s3-networks-frame.md, T rows): the form, the picture, the
// setting, the approval and the saved post.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Composer from '../Composer.jsx';
import WritingSettings from '../WritingSettings.jsx';
import { BetaOffLine, PostSigns } from '../NetPost.jsx';
import { InstagramLine, PeopleSign } from '../InstagramPeople.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

let beta;
const saveConfig = vi.fn(() => Promise.resolve({ ok: true }));
const updatePost = vi.fn(() => Promise.resolve({ ok: true, rev: 'r2' }));
const assets = ['one.jpg', 'two.jpg', 'clip.mp4'].map((file) => ({ file, kind: /mp4/.test(file) ? 'video' : 'image', bytes: 5, url: `/media?p=${file}`, usedBy: [] }));
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: 'data/media', assets } }),
  useConfig: () => ({ data: { rev: 'c1', posting: { hashtagPresets: [], beta: { instagramPeople: beta } } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  saveConfig: (...a) => saveConfig(...a),
  fetchConfig: () => Promise.resolve({ rev: 'c1' }),
  createPost: vi.fn(),
  updatePost: (...a) => updatePost(...a),
  lintText: () => Promise.resolve({ ok: true, clean: true, findings: [] }),
}));

const media = (file) => ({ file, path: `data/media/${file}`, exists: true, url: `/media?p=${file}`, cover: null, items: [] });
const post = (extra = {}) => ({ id: 'p1', campaign: 'c', type: 'image', platforms: ['instagram', 'facebook'], approval: 'pending', status: 'planned', derivedState: 'waiting-due', scheduledAt: '2030-07-01T10:00:00Z', caption: 'Hello', imageUrl: 'https://img.example/one.jpg', rev: 'r1', media: media('one.jpg'), ...extra });
const slides = ['one.jpg', 'clip.mp4', 'two.jpg'];
const carousel = (extra = {}) => post({ type: 'carousel', media: { ...media('one.jpg'), items: slides.map(media) }, mediaItems: slides.map((f) => ({ path: `data/media/${f}`, url: 'https://img.example/x.jpg' })), ...extra });
const people = (tags, coauthors = []) => ({ tags: tags.map((x) => (typeof x === 'string' ? { name: x } : x)), coauthors });
const wrap = (el, locale = 'en') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>{el}<AppToast /></ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>);
const form = (p) => wrap(<Composer mode="edit" post={p} campaigns={[{ id: 'c', active: true, posts: [p] }]} onClose={() => {}} onSaved={() => {}} />);
const page = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Text for ${name}`) }));
const inForm = () => document.querySelector('[data-ig-people]');
const group = (name) => within(within(inForm()).getByRole('group', { name }));
const type = (where, value) => { const box = group(where).getByRole('textbox'); fireEvent.change(box, { target: { value } }); fireEvent.keyDown(box, { key: 'Enter' }); };
const saved = async () => { fireEvent.click(screen.getByRole('button', { name: /^Save( changes)?$/ })); await waitFor(() => expect(updatePost).toHaveBeenCalled()); return updatePost.mock.calls[0][3].igPeople; };
const shown = () => [...(inForm()?.querySelectorAll('[data-ig-person]') || [])].map((x) => x.dataset.igPerson);

beforeEach(() => { beta = true; vi.clearAllMocks(); localStorage.clear(); });

describe('the form', () => {
  it('shows nothing of it while the beta is off', () => {
    beta = false;
    form(post());
    page('Instagram');
    expect(inForm()).toBeNull();
    expect(document.querySelector('[data-ig-picture]')).toBeNull();
  });

  it('takes names on Instagram\'s own page, in any form he pastes them, and saves them', async () => {
    form(post());
    expect(inForm()).toBeNull();
    page('Instagram');
    expect(within(inForm()).getByText('Beta')).toBeInTheDocument();
    expect(within(inForm()).getByText(/cannot look names up/)).toBeInTheDocument();
    type('Tagged', 'https://instagram.com/Luca/');
    type('Co-authors', '@velo.club');
    expect(shown()).toEqual(['luca', 'velo.club']);
    expect(screen.getByRole('button', { name: /^Text for Instagram/ })).toHaveTextContent('@2');
    expect(await saved()).toEqual({ tags: [{ name: 'luca', file: 'one.jpg' }], coauthors: ['velo.club'] });
  });

  it('says at the name why it cannot be one', () => {
    form(post({ igPeople: people(['luca']) }));
    page('Instagram');
    for (const [value, why] of [['luca moser', /no spaces/], ['müller', /without accents/], ['a'.repeat(31), /30 characters/], ['https://www.instagram.com/p/Cabc/', /not to a person/], ['luca.', /end with a dot/], ['@LUCA', /already there/], ['', /Type a name first/]]) {
      type('Tagged', value);
      expect(group('Tagged').getByRole('alert')).toHaveTextContent(why);
      expect(shown()).toEqual(['luca']);
    }
    type('Co-authors', 'luca');
    expect(shown()).toEqual(['luca', 'luca']);
  });

  it('keeps a name he typed and left', async () => {
    form(post());
    page('Instagram');
    const box = group('Tagged').getByRole('textbox');
    fireEvent.change(box, { target: { value: 'mia' } });
    fireEvent.blur(box);
    expect((await saved()).tags[0].name).toBe('mia');
  });

  it('stops at 3 co-authors and 20 tags', () => {
    form(post({ igPeople: people(Array.from({ length: 20 }, (_, i) => `n${i}`), ['a', 'b', 'c']) }));
    page('Instagram');
    expect(within(inForm()).queryByRole('textbox')).toBeNull();
    expect(inForm()).toHaveTextContent('Instagram takes 3 co-authors at most.');
    expect(inForm()).toHaveTextContent('20 tagged people is the limit.');
  });

  it('takes a name out and brings it back', async () => {
    form(post({ igPeople: people(['luca'], ['mia']) }));
    page('Instagram');
    fireEvent.click(screen.getByRole('button', { name: 'Remove luca' }));
    expect(shown()).toEqual(['mia']);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(shown()).toEqual(['luca', 'mia']);
  });

  it('takes the last name out, and saves that nobody is left', async () => {
    form(post({ igPeople: people(['luca']) }));
    page('Instagram');
    fireEvent.click(screen.getByRole('button', { name: 'Remove luca' }));
    expect(await saved()).toBeNull();
  });

  it('puts a person where he clicks in the picture', async () => {
    form(post());
    page('Instagram');
    const spot = screen.getAllByRole('button', { name: 'Click where the person is' })[0];
    spot.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 400 });
    fireEvent.click(spot, { clientX: 150, clientY: 250, detail: 1 });
    const box = screen.getByRole('textbox', { name: 'Who is this?' });
    fireEvent.change(box, { target: { value: 'Luca' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(document.querySelector('[data-ig-tag="luca"]')).not.toBeNull();
    expect(await saved()).toEqual({ tags: [{ name: 'luca', x: 0.25, y: 0.5, file: 'one.jpg' }], coauthors: [] });
  });

  it('a name typed at a spot is kept when he goes on, and not when he cancels', async () => {
    form(post());
    page('Instagram');
    const spot = () => fireEvent.click(screen.getAllByRole('button', { name: 'Click where the person is' })[0], { detail: 0 });
    spot();
    let box = screen.getByRole('textbox', { name: 'Who is this?' });
    fireEvent.change(box, { target: { value: 'mia' } });
    const cancel = document.querySelector('[data-ig-cancel]');
    fireEvent.blur(box, { relatedTarget: cancel });
    fireEvent.click(cancel);
    expect(document.querySelector('[data-ig-tag]')).toBeNull();
    spot();
    box = screen.getByRole('textbox', { name: 'Who is this?' });
    fireEvent.change(box, { target: { value: 'luca' } });
    fireEvent.blur(box);
    expect((await saved()).tags).toEqual([{ name: 'luca', x: 0.5, y: 0.5, file: 'one.jpg' }]);
  });

  it('carousel: tags belong to a picture, and a video takes none', async () => {
    form(carousel());
    page('Instagram');
    const third = group('Tagged').getByRole('button', { name: 'Picture 3' });
    fireEvent.click(group('Tagged').getByRole('button', { name: /no tags on videos/ }));
    expect(third).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(third);
    type('Tagged', 'mia');
    expect(await saved()).toEqual({ tags: [{ name: 'mia', file: 'two.jpg' }], coauthors: [] });
  });

  it('says what does not go out: a tag on a file that is gone, co-authors on a story', () => {
    form(post({ type: 'story', igPeople: people([{ name: 'luca', file: 'old.jpg' }], ['mia']) }));
    page('Instagram');
    expect(inForm()).toHaveTextContent('@luca: tagged on old.jpg');
    expect(inForm()).toHaveTextContent('A story has no co-authors.');
  });

  it('switched off with names on the post: they can go, none can come', () => {
    beta = false;
    form(post({ igPeople: people(['luca'], ['mia']) }));
    page('Instagram');
    expect(within(inForm()).queryByRole('textbox')).toBeNull();
    expect(inForm()).toHaveTextContent('switched off in this project');
    fireEvent.click(screen.getByRole('button', { name: 'Remove luca' }));
    expect(shown()).toEqual(['mia']);
  });

  it('is accessible', async () => { form(carousel({ igPeople: people(['luca'], ['mia']) })); page('Instagram'); await axeClean(inForm()); });
});

describe('the setting', () => {
  it('stands under the switch only while it is on, and is saved for the project', async () => {
    beta = false;
    const { unmount } = wrap(<WritingSettings />);
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    fireEvent.click(screen.getByRole('switch', { name: 'People on Instagram' }));
    await waitFor(() => expect(saveConfig).toHaveBeenCalledWith('c1', { posting: { beta: { instagramPeople: true } } }));
    expect(screen.queryByLabelText('If Instagram refuses a name')).toBeNull();
    unmount();
    beta = true;
    wrap(<WritingSettings />);
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    const pick = screen.getByLabelText('If Instagram refuses a name');
    expect(pick).toHaveTextContent('Hold the post and ask me');
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole('option', { name: 'Send it without the name' }));
    await waitFor(() => expect(saveConfig).toHaveBeenLastCalledWith('c1', { posting: { igNameRefused: 'drop' } }));
  });
});

describe('the approval and the saved post', () => {
  const line = (p, props = {}) => wrap(<InstagramLine post={p} {...props} />);
  it('names everybody where he decides, and counts them in the lists', () => {
    const p = post({ igPeople: people(['luca', 'mia'], ['velo.club']) });
    wrap(<><PeopleSign post={p} full /><PostSigns post={p} /></>);
    expect(screen.getByText('Tags @luca, @mia. Invites @velo.club as co-author.')).toBeInTheDocument();
    expect(screen.getByText('@3')).toBeInTheDocument();
  });
  it('says when the agent chose them', () => {
    line(post({ createdBy: 'agent:claude', igPeople: people(['luca']) }));
    expect(screen.getByText(/Your agent chose these people/)).toBeInTheDocument();
  });
  it('a refused name: correct it or take it out', async () => {
    const change = vi.fn(() => Promise.resolve());
    line(post({ igPeople: people([{ name: 'luka', x: 0.1, y: 0.2 }, 'mia'], ['luka']), igPeopleResult: { refused: ['luka'] } }), { refused: true, change });
    expect(screen.getByText(/did not accept @luka/)).toBeInTheDocument();
    expect(screen.getByText(/approve the post again and it goes out/)).toBeInTheDocument();
    const box = screen.getByRole('textbox', { name: 'Correct the name' });
    fireEvent.change(box, { target: { value: 'luca' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the name' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ igPeople: { tags: [{ name: 'luca', x: 0.1, y: 0.2 }, { name: 'mia' }], coauthors: ['luca'] } }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Take this name out' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Take this name out' }));
    await waitFor(() => expect(change).toHaveBeenLastCalledWith({ igPeople: { tags: [{ name: 'mia' }], coauthors: [] } }));
  });
  it('published: who accepted, who has not answered, who was left out, and never "declined" as a state', () => {
    line(post({ igPeople: people(['ghost', 'mia'], ['club', 'luca']), igPeopleResult: { without: ['ghost'] }, igCoauthors: { list: [{ name: 'club', state: 'accepted' }, { name: 'luca', state: 'open' }] } }), { out: true });
    expect(screen.getByText('@club').closest('[data-ig-person]')).toHaveTextContent('accepted');
    expect(document.querySelector('[data-ig-person="luca"]')).toHaveTextContent('no answer yet');
    expect(document.querySelector('[data-ig-person="ghost"]')).toBeNull();
    expect(screen.getByText(/did not accept @ghost/)).toBeInTheDocument();
    expect(screen.getByText(/does not tell who declined/)).toBeInTheDocument();
  });
  it('switched off after the approval: says that it goes out, and can take the names out', async () => {
    beta = false;
    const change = vi.fn(() => Promise.resolve());
    wrap(<BetaOffLine post={post({ approval: 'approved', heldBetas: ['instagramPeople'], igPeople: people(['luca']) })} change={change} />);
    fireEvent.click(screen.getByRole('button', { name: 'Take the names out' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ igPeople: null }));
  });
});
