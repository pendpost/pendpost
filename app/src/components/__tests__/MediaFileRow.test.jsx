import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import MediaFileRow from '../MediaFileRow.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { fmtDayMonthName } from '../../lib/format.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

// Media after posting on the post detail file row (docs/specs/media-cleanup.md 5.6, option B):
// three glyph buttons on a video post, the outcome text from the fate, one click saves with an
// Undo toast, a refusal reverts, a cleaned file reads "Deleted" (never the missing warning), and
// a failed read leaves today's row untouched.
const getMock = vi.fn();
const setMock = vi.fn();
vi.mock('../../lib/api.js', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    getMediaAfterPost: (...a) => getMock(...a),
    setMediaAfterPost: (...a) => setMock(...a),
  };
});

const S = en.strings;
const AT = '2026-12-18T10:00:00Z';
const video = {
  id: 'p1', campaign: 'launch', platforms: ['instagram'], type: 'reel',
  media: { file: 'data/media/launch/reel-03.mp4', exists: true, bytes: 48_600_000, url: '/media/reel-03.mp4', kind: 'video' },
};
const image = { ...video, id: 'p2', type: 'image', media: { file: 'data/media/launch/hero.jpg', exists: true, bytes: 1000, url: '/media/hero.jpg', kind: 'image' } };

function renderRow(post = video, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <TooltipProvider>
          <MediaFileRow post={post} />
          <AppToast />
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const answer = (mode, fate) => Promise.resolve({ ok: true, mode, fate });
const btn = (name) => screen.getByRole('button', { name });

beforeEach(() => {
  getMock.mockReset();
  setMock.mockReset();
  getMock.mockImplementation(() => answer(null, { state: 'stays', at: null, by: [], viaProject: false, file: video.media.file }));
});

describe('MediaFileRow: the three glyphs', () => {
  it('renders the three buttons on a video post, the default pressed', async () => {
    renderRow();
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    expect(btn(S['postDetail.mediaAfter.mode.delete'])).toHaveAttribute('aria-pressed', 'false');
    expect(btn(S['postDetail.mediaAfter.mode.keep'])).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith({ campaign: 'launch', postId: 'p1', clientId: undefined });
    // stays: the calm outcome the mockup shows ("On this computer").
    expect(screen.getByText(S['postDetail.mediaAfter.stays'])).toBeInTheDocument();
    expect(screen.queryByText(/Deletes|Kept|Deleted/)).toBeNull();
  });

  it('renders nothing new on an image post and never reads the fate', async () => {
    renderRow(image);
    expect(screen.getByText(image.media.file)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeNull();
    expect(getMock).not.toHaveBeenCalled();
  });

  it('a failed read (engine without the route) leaves today\'s row', async () => {
    getMock.mockImplementation(() => Promise.reject(new Error('/api/media/after-post: HTTP 404')));
    renderRow();
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(screen.getByText(video.media.file)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: S['postDetail.file.present'] })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeNull();
  });

  it('state none renders no control', async () => {
    getMock.mockImplementation(() => answer(null, { state: 'none' }));
    renderRow();
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(screen.queryByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeNull();
  });

  it('is axe-clean with the control showing', async () => {
    getMock.mockImplementation(() => answer('delete', { state: 'deletes', at: AT, by: [], viaProject: false }));
    const { container } = renderRow();
    await screen.findByText(S['postDetail.mediaAfter.deletes'].replace('{date}', fmtDayMonthName(AT)));
    expect(await axeClean(container)).toHaveNoViolations();
  });
});

describe('MediaFileRow: saving', () => {
  it('delete saves mode delete, presses it, and the toast offers Undo', async () => {
    setMock.mockImplementation(() => Promise.resolve({ ok: true, results: [{ campaign: 'launch', postId: 'p1', ok: true, mode: 'delete', fate: { state: 'deletes', at: AT, by: [] } }] }));
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    getMock.mockImplementation(() => answer('delete', { state: 'deletes', at: AT, by: [] }));
    await user.click(btn(S['postDetail.mediaAfter.mode.delete']));
    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    expect(setMock).toHaveBeenCalledWith({ posts: [{ campaign: 'launch', postId: 'p1' }], mode: 'delete', clientId: undefined });
    expect(btn(S['postDetail.mediaAfter.mode.delete'])).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText(S['postDetail.mediaAfter.toast.delete'])).toBeInTheDocument();
    expect(screen.getByText(S['postDetail.mediaAfter.deletes'].replace('{date}', fmtDayMonthName(AT)))).toBeInTheDocument();
  });

  it('Undo sends the previous mode back (project default)', async () => {
    setMock.mockImplementation((body) => Promise.resolve({ ok: true, results: [{ campaign: 'launch', postId: 'p1', ok: true, mode: body.mode === 'default' ? null : body.mode, fate: { state: 'stays', by: [] } }] }));
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    await user.click(btn(S['postDetail.mediaAfter.mode.keep']));
    const toast = (await screen.findByText(S['postDetail.mediaAfter.toast.keep'])).closest('[data-app-toast]');
    await user.click(within(toast).getByRole('button', { name: S['postDetail.mediaAfter.undo'] }));
    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(2));
    expect(setMock.mock.calls[1][0]).toEqual({ posts: [{ campaign: 'launch', postId: 'p1' }], mode: 'default', clientId: undefined });
  });

  it('a refused write reverts the pressed button and shows the error toast', async () => {
    setMock.mockImplementation(() => Promise.reject(Object.assign(new Error('read only'), { code: 'read_only' })));
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    await user.click(btn(S['postDetail.mediaAfter.mode.delete']));
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    expect(btn(S['postDetail.mediaAfter.mode.delete'])).toHaveAttribute('aria-pressed', 'false');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('a per-post refusal inside results also reverts', async () => {
    setMock.mockImplementation(() => Promise.resolve({ ok: true, results: [{ campaign: 'launch', postId: 'p1', ok: false, error: { code: 'not_found', message: 'no such post' } }] }));
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(btn(S['postDetail.mediaAfter.mode.default'])).toHaveAttribute('aria-pressed', 'true'));
    await user.click(btn(S['postDetail.mediaAfter.mode.keep']));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(btn(S['postDetail.mediaAfter.mode.keep'])).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('MediaFileRow: the outcome per fate', () => {
  const date = () => fmtDayMonthName(AT);
  it.each([
    ['deletes', 'delete', { state: 'deletes', at: AT, by: [] }, () => S['postDetail.mediaAfter.deletes'].replace('{date}', date())],
    ['keeps', 'keep', { state: 'keeps', by: [] }, () => S['postDetail.mediaAfter.kept']],
    ['held', 'delete', { state: 'held', by: [{ campaign: 'launch', postId: 'p9', platforms: ['x'] }] }, () => S['postDetail.mediaAfter.heldBy'].replace('{channel}', 'X')],
    ['waits with a date', 'delete', { state: 'waits', at: AT, by: [{ campaign: 'launch', postId: 'p9', platforms: ['x'] }] }, () => S['postDetail.mediaAfter.deletes'].replace('{date}', date())],
    ['waits without a date', 'delete', { state: 'waits', at: null, by: [{ campaign: 'launch', postId: 'p9', platforms: ['youtube'] }] }, () => S['postDetail.mediaAfter.waitsFor'].replace('{channel}', 'YouTube')],
  ])('%s', async (_n, mode, fate, text) => {
    getMock.mockImplementation(() => answer(mode, fate));
    renderRow();
    expect(await screen.findByText(text())).toBeInTheDocument();
    expect(screen.getByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeInTheDocument();
  });

  it('the dashed button names what the default does when the post follows it', async () => {
    getMock.mockImplementation(() => answer(null, { state: 'deletes', at: AT, by: [], viaProject: true }));
    renderRow();
    await screen.findByText(S['postDetail.mediaAfter.deletes'].replace('{date}', fmtDayMonthName(AT)));
    // The full sentence is the outcome's description.
    expect(screen.getByText(S['postDetail.mediaAfter.sentence.deletesProject'].replace('{date}', fmtDayMonthName(AT)))).toBeInTheDocument();
  });

  it('gone: "Deleted" with its date, no buttons, no size, no missing warning', async () => {
    getMock.mockImplementation(() => answer('delete', { state: 'gone', at: AT, by: [] }));
    renderRow({ ...video, media: { ...video.media, exists: false } });
    expect(await screen.findByText(S['postDetail.mediaAfter.deleted'].replace('{date}', fmtDayMonthName(AT)))).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: S['postDetail.mediaAfter.group'] })).toBeNull();
    expect(screen.queryByRole('button', { name: S['postDetail.file.missing'] })).toBeNull();
    expect(screen.queryByText('48.6 MB')).toBeNull();
  });

  it('gone with no date reads plain "Deleted"', async () => {
    getMock.mockImplementation(() => answer(null, { state: 'gone', at: null, by: [] }));
    renderRow({ ...video, media: { ...video.media, exists: false } });
    expect(await screen.findByText(S['postDetail.mediaAfter.deletedNoDate'])).toBeInTheDocument();
  });

  it('renders in de-CH', async () => {
    getMock.mockImplementation(() => answer('keep', { state: 'keeps', by: [] }));
    renderRow(video, 'de-CH');
    expect(await screen.findByText(de.strings['postDetail.mediaAfter.kept'])).toBeInTheDocument();
    expect(screen.getByRole('button', { name: de.strings['postDetail.mediaAfter.mode.keep'] })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('MediaFileRow: copy', () => {
  it('every key exists in en and de-CH, dash-free, de without ß', () => {
    const keys = Object.keys(en.strings).filter((k) => k.startsWith('postDetail.mediaAfter.') || k === 'settings.mediaCleanup.covers' || k === 'settings.mediaCleanup.channels');
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      for (const loc of [en, de]) {
        expect(typeof loc.strings[key]).toBe('string');
        expect(loc.strings[key]).not.toMatch(/[—–ß]/);
      }
    }
  });
});
