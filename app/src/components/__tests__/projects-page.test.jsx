// Projects, where it happens: the language and link tracking of a project (rows S1, S2), its download
// (E1), the backup of all projects (B1, B2) and a project that came back from a copy (B3).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { chooseOption, openSelect } from '../../test-utils/select.js';
import { axeClean } from '../../test-utils/axe.js';
import BackupCard from '../projects/BackupCard.jsx';
import DownloadProject from '../projects/DownloadProject.jsx';
import ProjectPosts from '../projects/ProjectPosts.jsx';
import RestoredCard from '../projects/RestoredCard.jsx';
import LoginEnd from '../LoginEnd.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { trackingFrom, trackingLink, trackingShown } from '../../lib/linkTracking.js';
import { unconfirmedBody } from '../../lib/confirmBody.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

const saveConfig = vi.fn();
const setActive = vi.fn();
const post = vi.fn(); // (path, body) of every owner-only write
let posting, reads;

vi.mock('../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useProjectConfig: () => ({ data: { rev: 'r1', posting } }),
  fetchConfig: () => Promise.resolve({ rev: 'r1', posting }),
  saveConfig: (...a) => saveConfig(...a),
  useSetActiveClient: () => setActive,
  getOwnerJson: (path) => { const r = Object.entries(reads).find(([k]) => path.startsWith(k)); return r ? Promise.resolve(r[1]) : Promise.reject(new Error('HTTP 502')); },
  postJson: (...a) => post(...a),
}));

const ALP = { id: 'alp', displayName: 'Alpenrad' };
const refusal = (code, more = {}) => Object.assign(new Error('English server line'), { code, ...more });
const stored = () => saveConfig.mock.calls.map((c) => [c[1].posting, c[2]]);
const sentTo = (path) => post.mock.calls.filter((c) => c[0] === path).map((c) => c[1]);

function show(ui, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <ConfirmProvider><TooltipProvider>{ui}<AppToast /></TooltipProvider></ConfirmProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const INFO = { ok: true, project: 'alp', posts: 148, files: 309, missing: 3, mediaBytes: 1.8e9, textBytes: 2e6, history: 500, historyFull: true, job: null };
const OFF = { on: false, folder: null, keep: 7, last: null, problem: null, nextAt: null, running: null, sameDisk: false, restored: [] };
const hours = (n) => new Date(Date.now() + n * 3600e3).toISOString();
const ON = { ...OFF, on: true, folder: '/Volumes/T7', last: { at: hours(-1), bytes: 2.1e9 }, nextAt: hours(23) };
const FOLDERS = { ok: true, folders: [{ path: '/Volumes/T7', name: 'T7', kind: 'disk' }, { path: '/Users/n/Documents', name: 'Documents', kind: 'computer' }] };
const COPIES = { ok: true, folder: '/Volumes/T7', copies: [{ name: '2026-12-29T031000-aabbccdd', at: hours(-1), bytes: 5, projects: [{ id: 'alp', name: 'Alpenrad', posts: 148 }, { id: 'berg', name: 'Bergbäckerei', posts: 1 }] }] };

beforeEach(() => {
  for (const m of [saveConfig, setActive, post]) { m.mockReset(); m.mockResolvedValue({ ok: true }); }
  posting = { contentLanguage: '', utm: '', defaultLink: 'https://alpenrad.example/winter' };
  reads = { '/api/export?': INFO, '/api/export': { ok: true, job: null }, '/api/backup/folders': FOLDERS, '/api/backup': OFF };
});

describe('language and link tracking', () => {
  it('stores the language in THIS project, with one undo', async () => {
    show(<ProjectPosts project={ALP} />);
    await chooseOption(userEvent, screen.getByRole('combobox', { name: 'Language of the posts' }), 'German (Switzerland)');
    await waitFor(() => expect(stored()).toEqual([[{ contentLanguage: 'de-CH' }, 'alp']]));
    expect(screen.getByText(/Posts you already have stay as they are/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(stored()[1]).toEqual([{ contentLanguage: '' }, 'alp']));
  });

  it('a language an agent has set is shown and kept', async () => {
    posting.contentLanguage = 'rm';
    show(<ProjectPosts project={ALP} />);
    const field = screen.getByRole('combobox', { name: 'Language of the posts' });
    expect(field).toHaveTextContent('Romansh');
    openSelect(field);
    expect(screen.getByRole('option', { name: 'Romansh' })).toBeInTheDocument();
  });

  it('one word becomes tracking, and the finished link stands under it', async () => {
    const { unmount } = show(<ProjectPosts project={ALP} />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Link tracking' }), 'social{Enter}');
    await waitFor(() => expect(stored()).toEqual([[{ utm: 'utm_source=social' }, 'alp']]));
    unmount();
    posting.utm = 'utm_source=social';
    show(<ProjectPosts project={ALP} />);
    expect(screen.getByRole('textbox', { name: 'Link tracking' })).toHaveValue('social');
    expect(screen.getByText('https://alpenrad.example/winter?utm_source=social')).toBeInTheDocument();
  });

  it('what is no tracking is said at the field; nothing is stored, the text stays', async () => {
    posting.utm = 'utm_source=social';
    show(<ProjectPosts project={ALP} />);
    const field = screen.getByRole('textbox', { name: 'Link tracking' });
    await userEvent.clear(field);
    await userEvent.type(field, 'my posts');
    await userEvent.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Until then the old value stays.');
    expect(field).toHaveValue('my posts');
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.tab();
    await waitFor(() => expect(stored()).toEqual([[{ utm: '' }, 'alp']]));
  });

  it('the words of the field', () => {
    expect(trackingFrom(' social ')).toBe('utm_source=social');
    expect(trackingFrom('')).toBe('');
    expect(trackingFrom('utm_source=a&utm_medium=b')).toBe('utm_source=a&utm_medium=b');
    for (const bad of ['two words', 'source=a', 'utm_source=', 'utm_source=a&b=c', 'https://x.example/?a', 'a/b']) expect(trackingFrom(bad), bad).toBeNull();
    expect(trackingShown('utm_source=a&utm_medium=b')).toBe('utm_source=a&utm_medium=b');
    expect(trackingLink('utm_source=a', 'https://instagram.com/x')).toBe('https://www.example.com?utm_source=a');
  });
});

describe('download one project', () => {
  it('says the size before, starts with what was chosen, and has the history in one line', async () => {
    show(<DownloadProject project={ALP} />);
    expect(await screen.findByRole('button', { name: 'Download (1.8 GB)' })).toBeInTheDocument();
    expect(screen.getByText(/No logins in it\. The history goes back 500 entries\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Texts only' }));
    await userEvent.click(screen.getByRole('button', { name: 'Download (2 MB)' }));
    await waitFor(() => expect(sentTo('/api/export')).toEqual([{ project: 'alp', media: false }]));
  });

  it('shows the progress with a way out', async () => {
    reads['/api/export'] = { ok: true, job: { project: 'alp', media: true, state: 'running', doneBytes: 9e8, totalBytes: 1.8e9, posts: 148, files: 309, missing: 0 } };
    show(<DownloadProject project={ALP} />);
    expect(await screen.findByRole('progressbar', { name: 'Packing Alpenrad' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText(/You can go on working, posts still go out\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(sentTo('/api/export/cancel')).toHaveLength(1));
  });

  it('done: where the file is, and how many pictures were missing', async () => {
    reads['/api/export'] = { ok: true, job: { project: 'alp', media: true, state: 'done', doneBytes: 1, totalBytes: 1, posts: 148, files: 309, missing: 3, file: '/Users/n/Downloads/alpenrad-2026-12-29.zip' } };
    const { container } = show(<DownloadProject project={ALP} />);
    expect(await screen.findByText('alpenrad-2026-12-29.zip')).toBeInTheDocument();
    expect(screen.getByText(/148 posts and the history as tables, 309 pictures and videos/)).toBeInTheDocument();
    expect(screen.getByText(/3 pictures were no longer on the disk/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show in Finder' }));
    await waitFor(() => expect(sentTo('/api/export/reveal')).toHaveLength(1));
    await axeClean(container);
  });

  it('a full disk says how much is missing and offers the texts', async () => {
    reads['/api/export'] = { ok: true, job: { project: 'alp', media: true, state: 'failed', code: 'full', needBytes: 4e8, doneBytes: 0, totalBytes: 1, posts: 1, files: 1, missing: 0 } };
    show(<DownloadProject project={ALP} />);
    const said = await screen.findByRole('alert');
    expect(said).toHaveTextContent('The disk is full, 400 MB are missing.');
    await userEvent.click(within(said).getByRole('button', { name: 'Texts only' }));
    await waitFor(() => expect(sentTo('/api/export')).toEqual([{ project: 'alp', media: false }]));
  });

  it('while another project is packed, this one waits', async () => {
    reads['/api/export'] = { ok: true, job: { project: 'berg', media: true, state: 'running', doneBytes: 0, totalBytes: 1, posts: 1, files: 1, missing: 0 } };
    show(<DownloadProject project={ALP} />);
    expect(await screen.findByText(/Another project is being downloaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Download/ })).toBeDisabled();
  });
});

describe('backup of all projects', () => {
  it('off: says what is at stake; a chosen folder switches it on', async () => {
    show(<BackupCard />);
    expect(await screen.findByText(/There is no copy yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Choose a folder' }));
    await userEvent.click(await screen.findByRole('button', { name: /T7/ }));
    await waitFor(() => expect(sentTo('/api/backup')).toEqual([{ folder: '/Volumes/T7' }]));
    expect(await screen.findByText(/The copies go to T7 from now on/)).toBeInTheDocument();
  });

  it.each([['folder_own', 'A copy next to the original is lost with it.'], ['folder_missing', 'There is no such folder.'], ['folder_denied', 'pendpost may not write there.'], ['folder_relative', 'The full path is needed']])('%s is said in the window, which stays open', async (error, text) => {
    post.mockImplementation(() => Promise.reject(refusal('invalid_input', { error })));
    show(<BackupCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
    await userEvent.type(await screen.findByRole('textbox', { name: /another folder/ }), '/x{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.queryByText(/English server line/)).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Where should the copies go?' })).toBeInTheDocument();
  });

  it('on: folder, last and next copy, copies to keep, copy now, switch off with undo', async () => {
    reads['/api/backup'] = ON;
    const { container } = show(<BackupCard />);
    expect(await screen.findByRole('button', { name: 'Folder: T7' })).toBeInTheDocument();
    expect(screen.getByText(/^Last copy .*, 2\.1 GB\. The next one comes /)).toBeInTheDocument();
    await axeClean(container);
    await chooseOption(userEvent, screen.getByRole('combobox', { name: 'Copies to keep' }), 'The last 30');
    await waitFor(() => expect(sentTo('/api/backup')).toEqual([{ keep: 30 }]));
    await userEvent.click(screen.getByRole('button', { name: 'Copy now' }));
    await waitFor(() => expect(sentTo('/api/backup/run')).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(sentTo('/api/backup').at(-1)).toEqual({ on: false }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sentTo('/api/backup').at(-1)).toEqual({ on: true }));
  });

  it('a folder on the same disk is allowed and said', async () => {
    reads['/api/backup'] = { ...ON, folder: '/Users/n/Documents', sameDisk: true };
    show(<BackupCard />);
    expect(await screen.findByText(/If the disk breaks, the copy is gone too\./)).toBeInTheDocument();
  });

  it('a missing disk: since when, which copy is the last, and two ways on', async () => {
    reads['/api/backup'] = { ...ON, last: { at: '2026-12-26T02:10:00.000Z', bytes: 1 }, problem: { code: 'missing', since: '2026-12-27T02:10:00.000Z' } };
    post.mockImplementation((path) => (path === '/api/backup/run' ? Promise.reject(refusal('engine_failure', { error: 'missing' })) : Promise.resolve({ ok: true })));
    show(<BackupCard />);
    const said = await screen.findByRole('alert');
    expect(said).toHaveTextContent('"T7" has not been there since 27 December. If it is a disk, plug it in.');
    expect(said).toHaveTextContent(/The last copy is from .*26 December/);
    expect(screen.queryByRole('button', { name: 'Copy now' })).toBeNull();
    await userEvent.click(within(said).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sentTo('/api/backup/run')).toHaveLength(1));
    expect(screen.queryByText(/English server line/)).toBeNull();
    expect(within(said).getByRole('button', { name: 'Another folder' })).toBeInTheDocument();
  });

  it('get data back: copy, project, and what happens; nothing before that', async () => {
    reads['/api/backup'] = ON;
    post.mockImplementation((path) => Promise.resolve(path === '/api/backup/copies' ? COPIES : { ok: true, id: 'alp-back', displayName: 'Alpenrad, 29 December' }));
    show(<BackupCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Get data back' }));
    await userEvent.click(await screen.findByRole('button', { name: /2 projects/ }));
    expect(screen.getByText(/Nothing is overwritten and nothing goes out\./)).toBeInTheDocument();
    expect(sentTo('/api/backup/restore')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /Bergbäckerei/ }));
    await waitFor(() => expect(sentTo('/api/backup/restore')).toEqual([{ folder: '/Volumes/T7', copy: '2026-12-29T031000-aabbccdd', project: 'berg' }]));
    expect(await screen.findByText('"Alpenrad, 29 December" is back beside the old one. Nothing goes out yet.')).toBeInTheDocument();
  });

  it('on a new Mac the way back asks for the folder first', async () => {
    post.mockResolvedValue({ ...COPIES, copies: [] });
    show(<BackupCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Get data back' }));
    expect(screen.getByRole('dialog', { name: 'Where is the copy?' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /T7/ }));
    expect(await screen.findByText('There is no copy in "T7".')).toBeInTheDocument();
  });
});

describe('a project that came back', () => {
  const BACK = { id: 'alp-back', displayName: 'Alpenrad, 29 December' };
  const info = { id: 'alp-back', from: 'alp', copyAt: '2026-12-29T02:10:00.000Z', lanes: ['instagram', 'linkedin'], check: 2, missing: 0 };
  const card = (more = {}) => show(<RestoredCard project={BACK} restored={info} {...more} />);

  it('says that nothing goes out, what is marked, and which logins are needed', async () => {
    const onNavigate = vi.fn();
    const { container } = card({ onNavigate });
    expect(screen.getByText('stopped')).toBeInTheDocument();
    expect(screen.getByText(/Nothing goes out until you start it\./)).toBeInTheDocument();
    expect(screen.getByText(/2 posts may have gone out after this copy was made/)).toBeInTheDocument();
    expect(screen.getByText('Logins are not in a copy. Connect again: Instagram and LinkedIn.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start publishing' })).toBeDisabled();
    await axeClean(container);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('setup', 'instagram'));
    expect(setActive).toHaveBeenCalledWith('alp-back');
  });

  it('when the old one still publishes, starting asks and stops that one; No changes nothing', async () => {
    post.mockImplementation((path, body) => (body.stopOriginal ? Promise.resolve({ ok: true }) : Promise.reject(refusal('needs_confirm', { error: 'original_running', original: 'Alpenrad' }))));
    card({ restored: { ...info, lanes: [] } });
    await userEvent.click(screen.getByRole('button', { name: 'Start publishing' }));
    let ask = await screen.findByRole('dialog');
    expect(ask).toHaveTextContent('Stop "Alpenrad"?');
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await act(async () => {});
    expect(sentTo('/api/backup/restore/start')).toEqual([{ id: 'alp-back', stopOriginal: false }]);
    await userEvent.click(screen.getByRole('button', { name: 'Start publishing' }));
    ask = await screen.findByRole('dialog');
    await userEvent.click(within(ask).getByRole('button', { name: 'Stop it and start this one' }));
    await waitFor(() => expect(sentTo('/api/backup/restore/start').at(-1)).toEqual({ id: 'alp-back', stopOriginal: true }));
  });

  it('the cloud that cannot be told to stop the old one is named; nothing was started', async () => {
    post.mockImplementation((path, body) => Promise.reject(body.stopOriginal ? refusal('engine_failure', { error: 'cloud_unreachable' }) : refusal('needs_confirm', { error: 'original_running', original: 'Alpenrad' })));
    card({ restored: { ...info, lanes: [] } });
    await userEvent.click(screen.getByRole('button', { name: 'Start publishing' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop it and start this one' }));
    expect(await screen.findByText(/could not stop "Alpenrad". Nothing was started/)).toBeInTheDocument();
  });
  it('deleting asks first', async () => {
    card();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(sentTo('/api/backup/restore/delete')).toHaveLength(0);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(sentTo('/api/backup/restore/delete')).toEqual([{ id: 'alp-back' }]));
  });

  it('a marked post asks with its own words, not with those of Facebook', () => {
    expect(en.strings[unconfirmedBody({ error: 'restored_check' })]).toMatch(/came back from a copy/);
    expect(unconfirmedBody({ error: 'publish_unconfirmed' })).toBe('reschedule.confirm.unconfirmedBody');
    expect(unconfirmedBody({})).toBe('reschedule.confirm.body');
  });
});

describe('the end of a login, on Setup', () => {
  const messages = (settings) => ({ settings: { failures: true, mac: true, telegram: false, ...settings }, causes: [] });
  it('names the day and whether the owner is told, with the way to the messages', async () => {
    reads['/api/messages'] = messages();
    const onNavigate = vi.fn();
    const { unmount } = show(<LoginEnd platform="linkedin" account={{ canAutoRenew: false, tokenExpiresAt: '2099-02-27T10:00:00.000Z' }} onNavigate={onNavigate} />);
    expect(screen.getByText('The login runs until Friday, 27 February 2099.')).toBeInTheDocument();
    expect(await screen.findByText(/You are told 14, 5 and 1 days before/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Messages' }));
    expect(onNavigate).toHaveBeenCalledWith('planner', 'messages');
    unmount();
    reads['/api/messages'] = messages({ failures: false });
    show(<LoginEnd platform="linkedin" account={{ canAutoRenew: false, tokenExpiresAt: '2099-02-27T10:00:00.000Z' }} />);
    expect(await screen.findByText('You are not told when a login runs out.')).toBeInTheDocument();
  });

  it('a login without an end date never reads as for good; one that renews itself says nothing', () => {
    const { container, unmount } = show(<LoginEnd platform="telegram" />);
    expect(container).toHaveTextContent('This login has no end date. It can still be withdrawn.');
    expect(screen.getByRole('button', { name: 'Messages to your phone' })).toBeInTheDocument();
    unmount();
    const { container: other } = show(<LoginEnd platform="youtube" account={{ canAutoRenew: true, tokenExpiresAt: '2099-02-27T10:00:00.000Z' }} />);
    expect(other).not.toHaveTextContent(/login/i);
  });
});

it('every text of this page exists in both languages, plain', () => {
  for (const key of Object.keys(en.strings).filter((k) => /^(projects|backup|restored|setup\.login)\./.test(k))) {
    for (const loc of [en, de]) { expect(loc.strings[key], key).toBeTruthy(); expect(loc.strings[key], key).not.toMatch(/[—–ß]/); }
  }
});
