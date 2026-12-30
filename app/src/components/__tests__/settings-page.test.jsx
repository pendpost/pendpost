// Settings: what pendpost may do without the owner, how the app itself reads, and where the rest
// stands. Every change is stored at once with one undo; a refused one goes back (row X1).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { chooseOption, openSelect, optionValues } from '../../test-utils/select.js';
import Settings from '../Settings.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

const saveConfig = vi.fn();
const setInstallPing = vi.fn();
const setSchedulerRunning = vi.fn();
const revokeAutonomy = vi.fn();
let posting, ping, accounts, autonomy;

vi.mock('../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useConfig: () => ({ data: { ok: true, rev: 'rev-1', posting } }),
  fetchConfig: () => Promise.resolve({ ok: true, rev: 'rev-1', posting }),
  saveConfig: (...a) => saveConfig(...a),
  useAccounts: () => ({ data: accounts }),
  usePendpostHealth: () => ({ data: { ready: true } }),
  useAutonomy: () => ({ data: autonomy }),
  useActiveClient: () => ({ activeClient: { id: 'alpenrad', displayName: 'Alpenrad' } }),
  useInstallPing: () => ({ data: ping }),
  setInstallPing: (...a) => setInstallPing(...a),
  setSchedulerRunning: (...a) => setSchedulerRunning(...a),
  revokeAutonomy: (...a) => revokeAutonomy(...a),
}));

const say = (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), en.strings[key]);
const sw = (key) => screen.getByRole('switch', { name: say(key) });
const field = (key) => screen.getByRole('combobox', { name: say(key) });
const stored = () => saveConfig.mock.calls.map((c) => c[1].posting);

function show(props = {}, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <ConfirmProvider><TooltipProvider><Settings {...props} /><AppToast /></TooltipProvider></ConfirmProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  for (const m of [saveConfig, setInstallPing, setSchedulerRunning, revokeAutonomy]) { m.mockReset(); m.mockResolvedValue({ ok: true }); }
  posting = { locale: 'en', defaultTimezone: 'Europe/Zurich', radar: {} };
  ping = { ok: true, enabled: false };
  accounts = { scheduler: { running: true }, meta: { configured: true }, x: { authenticated: true }, reddit: { authenticated: true } };
  autonomy = { dryRun: { matched: 12, total: 14 }, revocable: 0 };
});

describe('the page is short', () => {
  it('two groups and the way to the rest; nothing of Planner, Radar or Setup', async () => {
    const onNavigate = vi.fn();
    show({ onNavigate });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([say('agentMay.title'), say('autonomy.ledger.title'), say('settings.app.title'), say('settings.elsewhere.title')]);
    expect(screen.queryByRole('button', { name: /^help: /i })).toBeNull();
    for (const [key, page, place] of [['messages', 'planner', 'messages'], ['planner', 'planner', 'planner'], ['radar', 'radar', 'gear'], ['language', 'clients', 'posts'], ['data', 'clients', 'backup']]) {
      await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${say(`settings.elsewhere.${key}`)}`) }));
      expect(onNavigate).toHaveBeenLastCalledWith(page, place);
    }
  });

  it('every text it uses exists in both languages, plain', () => {
    for (const key of Object.keys(en.strings).filter((k) => /^settings\.(elsewhere|app|scheduler|dialogs|installPing|mediaCleanup|mediaBase)\./.test(k))) {
      for (const loc of [en, de]) { expect(loc.strings[key], key).toBeTruthy(); expect(loc.strings[key], key).not.toMatch(/[—–ß]/); }
    }
  });
});

describe('stored at once, one undo, and back when it was refused', () => {
  it('a select writes its value, says it, and takes it back', async () => {
    const user = userEvent.setup();
    show();
    await chooseOption(user, field('settings.lateApproval.label'), 'now');
    expect(stored()).toEqual([{ lateApproval: 'now' }]);
    expect(await screen.findByText('Late posts: Send now')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(stored()).toEqual([{ lateApproval: 'now' }, { lateApproval: 'ask' }]));
  });

  it('refused: the control goes back and one plain line says so, the raw line stands behind the "?"', async () => {
    saveConfig.mockRejectedValueOnce(Object.assign(new Error('only the owner can change Radar autonomy (agent)'), { code: 'invalid_input' }));
    show();
    await userEvent.click(sw('agentFix.setting.label'));
    await waitFor(() => expect(sw('agentFix.setting.label')).toHaveAttribute('aria-checked', 'false'));
    expect(await screen.findByRole('alert')).not.toHaveTextContent(/only the owner/);
  });

  it('pendpost does not answer: Try again sends exactly that change', async () => {
    saveConfig.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    show();
    await userEvent.click(sw('agentFix.setting.label'));
    expect(await screen.findByRole('alert')).toHaveTextContent(say('place.notSaved'));
    expect(sw('agentFix.setting.label')).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(screen.getByRole('button', { name: say('place.tryAgain') }));
    await waitFor(() => expect(stored()).toHaveLength(2));
    expect(stored()[1]).toEqual(stored()[0]);
  });
});

describe('what pendpost may do without you', () => {
  it('the scheduler switch is the one of the sidebar', async () => {
    show();
    expect(sw('settings.scheduler.label')).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(sw('settings.scheduler.label'));
    expect(setSchedulerRunning).toHaveBeenCalledWith(false);
  });

  it('posts the rule has approved can go back to review, also after it was switched off', async () => {
    autonomy.revocable = 2;
    show();
    await userEvent.click(screen.getByRole('button', { name: /return to review/i }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /return 2 to review/i }));
    await waitFor(() => expect(revokeAutonomy).toHaveBeenCalledTimes(1));
  });

  it('the agent\'s looks: off keeps the number, a number switches on, 20 a day at first', async () => {
    const user = userEvent.setup();
    show({ focus: 'agent' });
    const looks = field('agentDiagnose.setting.label');
    expect(looks).toHaveAttribute('data-value', '20');
    expect(optionValues(looks)).toEqual(['0', '5', '10', '20', '50']);
    await chooseOption(user, looks, '0');
    await waitFor(() => expect(stored().at(-1)).toEqual({ agent: { autoDiagnose: false } }));
    await chooseOption(user, field('agentDiagnose.setting.label'), '5');
    await waitFor(() => expect(stored().at(-1)).toEqual({ agent: { autoDiagnose: true, diagnosePerDay: 5 } }));
  });

  it('the check before each post: 2 hours at first, Off is 0', async () => {
    show();
    expect(field('settings.preflight.label')).toHaveAttribute('data-value', '120');
    await chooseOption(userEvent.setup(), field('settings.preflight.label'), '0');
    await waitFor(() => expect(stored()).toEqual([{ preflightLeadMinutes: 0 }]));
  });

  it('an address that is none is said at the field, and what was typed stays', async () => {
    saveConfig.mockRejectedValueOnce(Object.assign(new Error('publicMediaBaseUrl must be an absolute http(s) URL or empty'), { code: 'invalid_input' }));
    const user = userEvent.setup();
    show();
    const host = screen.getByLabelText(say('settings.mediaBase.label'));
    await user.type(host, 'notaurl');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('Please enter a full http(s) address.');
    expect(host).toHaveValue('notaurl');
    await user.clear(host);
    await user.type(host, 'https://media.example.com');
    await user.tab();
    await waitFor(() => expect(stored().at(-1)).toEqual({ publicMediaBaseUrl: 'https://media.example.com' }));
    await waitFor(() => expect(screen.queryByText('Please enter a full http(s) address.')).toBeNull());
  });
});

describe('delete local videos once posted', () => {
  const chip = (name) => screen.getByRole('button', { name });
  const COVERS = say('settings.mediaCleanup.covers');

  it('off by default, names the days, shows no networks; on writes only the switch', async () => {
    show();
    expect(sw('settings.mediaCleanup.label')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(say('settings.mediaCleanup.hint', { days: 7 }))).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: COVERS })).toBeNull();
    await userEvent.click(sw('settings.mediaCleanup.label'));
    await waitFor(() => expect(stored()).toEqual([{ mediaCleanup: { enabled: true } }]));
    expect(screen.getByRole('group', { name: say('settings.mediaCleanup.channels') })).toBeInTheDocument();
  });

  it('an empty rule means every network; one off writes the others, all on writes the empty rule', async () => {
    posting.mediaCleanup = { enabled: true, graceDays: 3, platforms: [] };
    const { unmount } = show();
    expect(screen.getByText(say('settings.mediaCleanup.hint', { days: 3 }))).toBeInTheDocument();
    expect(chip('X')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(chip('X'));
    await waitFor(() => expect(stored().at(-1).mediaCleanup.platforms).toEqual(expect.not.arrayContaining(['x'])));
    unmount();
    posting.mediaCleanup.platforms = stored().at(-1).mediaCleanup.platforms;
    show();
    await userEvent.click(chip('X'));
    await waitFor(() => expect(stored().at(-1)).toEqual({ mediaCleanup: { platforms: [] } }));
  });

  it('the last network stays on, and the covers have their own switch', async () => {
    posting.mediaCleanup = { enabled: true, platforms: ['instagram'], covers: false };
    show();
    await userEvent.click(chip('Instagram'));
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('switch', { name: COVERS }));
    await waitFor(() => expect(stored()).toEqual([{ mediaCleanup: { covers: true } }]));
  });
});

describe('this app', () => {
  it('language and time zone are written; the zone is picked, never typed', async () => {
    const user = userEvent.setup();
    show();
    await chooseOption(user, field('settings.language.label'), 'de-CH');
    await waitFor(() => expect(stored()).toEqual([{ locale: 'de-CH' }]));
    expect(field('settings.tz.label')).toHaveAttribute('data-value', 'Europe/Zurich');
    expect(within(openSelect(field('settings.tz.label'))).getByRole('option', { name: /this device/i })).toBeInTheDocument();
    await chooseOption(user, field('settings.tz.label'), 'America/New_York');
    await waitFor(() => expect(stored().at(-1)).toEqual({ defaultTimezone: 'America/New_York' }));
  });

  it('a refused language goes back', async () => {
    saveConfig.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    show();
    await chooseOption(userEvent.setup(), field('settings.language.label'), 'de-CH');
    await waitFor(() => expect(field('settings.language.label')).toHaveAttribute('data-value', 'en'));
    expect(await screen.findByRole('alert')).not.toHaveTextContent(/HTTP 500/);
  });

  it('the install ping: off at first, says what it sends, waits for its state, goes back when refused', async () => {
    const { unmount } = show();
    expect(screen.getByText(say('settings.installPing.hint'))).toBeInTheDocument();
    await userEvent.click(sw('settings.installPing.label'));
    expect(setInstallPing).toHaveBeenCalledWith(true);
    expect(sw('settings.installPing.label')).toHaveAttribute('aria-checked', 'true');
    unmount();
    setInstallPing.mockRejectedValueOnce(Object.assign(new Error('needs the Studio token'), { code: 'owner_token_required' }));
    const again = show();
    await userEvent.click(sw('settings.installPing.label'));
    await waitFor(() => expect(sw('settings.installPing.label')).toHaveAttribute('aria-checked', 'false'));
    again.unmount();
    ping = undefined;
    show();
    expect(sw('settings.installPing.label')).toBeDisabled();
  });

  it('silenced dialogs come back with one click', async () => {
    show();
    expect(screen.getByText(say('settings.dialogs.none'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: say('settings.dialogs.reset') })).toBeNull();
  });
});
