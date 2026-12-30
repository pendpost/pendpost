// A picture and a PDF on LinkedIn in the Studio (docs/ux/s3-networks-frame.md, L rows): the form, the
// saved post and the lists. pdf.js itself is replaced; that the pages draw is checked in the browser.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Composer from '../Composer.jsx';
import WritingSettings from '../WritingSettings.jsx';
import { BetaOffLine, LinkedInLine, PdfSign, PostPdf, PostSigns } from '../NetPost.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

let beta;
let assets;
const saveConfig = vi.fn((rev, patch) => { beta = patch.posting.beta.linkedinFiles; return Promise.resolve({ ok: true }); });
const updatePost = vi.fn(() => Promise.resolve({ ok: true, rev: 'r2' }));
const createPost = vi.fn(() => Promise.resolve({ ok: true, post: { id: 'n' } }));
vi.mock('../../lib/pdf.js', () => ({ openPdf: vi.fn(() => Promise.resolve({ pages: 12, draw: () => Promise.resolve(), close: () => {} })) }));
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClient: null, activeClientId: null }),
  useAssets: () => ({ data: { dir: 'data/media', assets } }),
  useConfig: () => ({ data: { rev: 'c1', posting: { hashtagPresets: [], beta: { linkedinFiles: beta } } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePinterestBoardSections: () => ({ data: undefined, isLoading: false }),
  saveConfig: (...a) => saveConfig(...a),
  fetchConfig: () => Promise.resolve({ rev: 'c1' }),
  createPost: (...a) => createPost(...a),
  updatePost: (...a) => updatePost(...a),
  lintText: () => Promise.resolve({ ok: true, clean: true, findings: [] }),
}));

const doc = { path: 'data/media/tips.pdf', title: 'Battery tips', pages: 12, bytes: 3_400_000, sha256: 'aa', file: 'tips.pdf', exists: true, changed: false, url: '/media?p=tips.pdf' };
const post = (extra = {}) => ({ id: 'p1', campaign: 'c', type: 'text', platforms: ['linkedin', 'facebook'], approval: 'pending', status: 'planned', derivedState: 'waiting-due', scheduledAt: '2030-07-01T10:00:00Z', caption: 'Hello', rev: 'r1', media: { file: null, exists: false, url: null, cover: null, path: null, items: [] }, ...extra });
const wrap = (el, locale = 'en') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>{el}<AppToast /></ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>);
const form = (p, locale) => wrap(<Composer mode="edit" post={p} campaigns={[{ id: 'c', active: true, posts: [p] }]} onClose={() => {}} onSaved={() => {}} />, locale);
const page = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Text for ${name}`) }));
const inForm = () => document.querySelector('[data-linkedin-file]');

beforeEach(() => {
  beta = true;
  assets = [
    { file: 'tips.pdf', bytes: 3_400_000, url: '/media?p=tips.pdf', probe: { pages: 12 }, usedBy: [] },
    { file: 'locked.pdf', bytes: 900, url: '/media?p=locked.pdf', probe: { error: 'locked' }, usedBy: [] },
    { file: 'chain.png', kind: 'image', bytes: 5, url: '/media?p=chain.png', usedBy: [] },
  ];
  vi.clearAllMocks();
  localStorage.clear();
});

describe('the form', () => {
  it('shows nothing of it while the beta is off', () => {
    beta = false;
    form(post());
    page('LinkedIn');
    expect(inForm()).toBeNull();
    expect(screen.queryByText('Beta')).toBeNull();
  });

  it('keeps it on LinkedIn\'s page, with its Beta sign', () => {
    form(post());
    expect(inForm()).toBeNull();
    page('LinkedIn');
    expect(within(inForm()).getByText('Beta')).toBeInTheDocument();
    page('Facebook');
    expect(inForm()).toBeNull();
  });

  it('takes a PDF, names it, and saves path and name', async () => {
    form(post());
    page('LinkedIn');
    fireEvent.click(within(inForm()).getByRole('button', { name: 'Choose a PDF' }));
    fireEvent.click(await screen.findByRole('button', { name: /tips\.pdf/ }));
    const name = await screen.findByLabelText('Name on LinkedIn');
    fireEvent.change(name, { target: { value: 'Winter guide' } });
    expect(screen.getByText('Facebook gets only the text.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Save( changes)?$/ }));
    await waitFor(() => expect(updatePost).toHaveBeenCalled());
    expect(updatePost.mock.calls[0][3].liDocument).toMatchObject({ path: 'data/media/tips.pdf', title: 'Winter guide' });
  });

  it('refuses a locked PDF with the reason and leaves the post as it was', async () => {
    form(post());
    page('LinkedIn');
    fireEvent.click(within(inForm()).getByRole('button', { name: 'Choose a PDF' }));
    fireEvent.click(await screen.findByRole('button', { name: /locked\.pdf/ }));
    expect(await screen.findByText(/"locked\.pdf" is locked with a password/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Name on LinkedIn')).toBeNull();
  });

  it('does not save a PDF without a name', async () => {
    form(post({ liDocument: doc }));
    page('LinkedIn');
    fireEvent.change(await screen.findByLabelText('Name on LinkedIn'), { target: { value: ' ' } });
    expect(screen.getByText('LinkedIn needs a name.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Save( changes)?$/ }));
    expect(updatePost).not.toHaveBeenCalled();
  });

  it('takes the PDF out and puts it back with Undo', async () => {
    form(post({ liDocument: doc }));
    page('LinkedIn');
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.queryByLabelText('Name on LinkedIn')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByLabelText('Name on LinkedIn')).toHaveValue('Battery tips');
  });

  it('says that Instagram takes no PDF and offers both ways out', () => {
    form(post({ platforms: ['linkedin', 'instagram'], liDocument: doc }));
    const line = screen.getByText('Instagram takes no PDF. It needs a picture or a video.').closest('[data-net-line]');
    expect(within(line).getByRole('button', { name: 'Add a picture' })).toBeInTheDocument();
    fireEvent.click(within(line).getByRole('button', { name: 'Leave Instagram out' }));
    expect(screen.queryByText(/Instagram takes no PDF/)).toBeNull();
  });

  it('offers the switch where a single picture cannot go to LinkedIn yet', async () => {
    beta = false;
    form(post({ type: 'image', media: { file: 'chain.png', exists: true, url: '/media?p=chain.png', path: 'data/media/chain.png', items: [] } }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch it on' }));
    await waitFor(() => expect(saveConfig).toHaveBeenCalledWith('c1', { posting: { beta: { linkedinFiles: true } } }));
  });

  it('says what a change does to the approval, and brings the approved version back', async () => {
    form(post({ approval: 'approved', editedSinceApproval: false, liDocument: doc }));
    expect(screen.getByText(/^Approved\. A new text or file needs your approval again/)).toBeInTheDocument();
    page('LinkedIn');
    fireEvent.change(await screen.findByLabelText('Name on LinkedIn'), { target: { value: 'Another' } });
    expect(screen.getByText(/If you save, it waits for your approval again/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Put the approved version back' }));
    expect(screen.getByLabelText('Name on LinkedIn')).toHaveValue('Battery tips');
    expect(screen.getByText(/^Approved\. A new text or file/)).toBeInTheDocument();
  });

  it('is clean for a screen reader, in German too', async () => {
    const { container } = form(post({ liDocument: doc }), 'de-CH');
    fireEvent.click(screen.getByRole('button', { name: /^Text für LinkedIn/ }));
    expect(await screen.findByLabelText('Name auf LinkedIn')).toBeInTheDocument();
    await axeClean(container);
  });
});

describe('the switch', () => {
  it('stands in the settings of the form and flips only this project\'s beta', async () => {
    beta = false;
    wrap(<WritingSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings for this form' }));
    fireEvent.click(await screen.findByRole('switch', { name: /Picture and PDF on LinkedIn/ }));
    await waitFor(() => expect(saveConfig).toHaveBeenCalledWith('c1', { posting: { beta: { linkedinFiles: true } } }));
  });
});

describe('a saved post', () => {
  it('wears "PDF" in the lists only when LinkedIn gets one', () => {
    wrap(<><PostSigns post={post({ liDocument: doc })} /><PostSigns post={post()} /><PostSigns post={post({ liDocument: doc, platforms: ['facebook'] })} /></>);
    expect(screen.getAllByText('PDF')).toHaveLength(1);
  });

  it('turns the pages', async () => {
    wrap(<PostPdf post={post({ liDocument: doc })} />);
    expect(await screen.findByText('Page 1 of 12')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Page 2 of 12')).toBeInTheDocument();
  });

  it('never shows the pages of another file under the approved name', () => {
    wrap(<PostPdf post={post({ liDocument: { ...doc, changed: true } })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('tips.pdf is another file now');
    expect(document.querySelector('[data-pdf-pages]')).toBeNull();
  });

  it('offers another PDF or the picture after LinkedIn refused the file', async () => {
    const change = vi.fn(() => Promise.resolve());
    const onEdit = vi.fn();
    wrap(<LinkedInLine post={post({ liDocument: doc, media: { url: '/x.png' } })} refused change={change} onEdit={onEdit} />);
    expect(screen.getByText('After that, approve the post again and it goes out.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose another PDF' }));
    expect(onEdit).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send the picture instead' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ liDocument: null }));
  });

  it('names the PDF where he decides about the post', () => {
    const { container } = wrap(<><PdfSign post={post({ liDocument: doc })} /><PdfSign post={post()} /></>);
    expect(container.querySelectorAll('[data-pdf-sign]')).toHaveLength(1);
    expect(container.querySelector('[data-pdf-sign]')).toHaveTextContent(`PDF "${doc.title}"`);
  });

  it('says that an approved post goes out although the beta is off, and is silent while it is on', () => {
    const held = post({ liDocument: doc, approval: 'approved', heldBetas: ['linkedinFiles'] });
    const on = wrap(<BetaOffLine post={held} change={() => {}} />);
    expect(on.container.querySelector('[data-beta-off]')).toBeNull();
    on.unmount();
    beta = false;
    wrap(<BetaOffLine post={held} change={() => {}} />);
    expect(screen.getByText(/goes out as you approved it/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Switch it on again' }));
    expect(saveConfig).toHaveBeenCalled();
  });
});
