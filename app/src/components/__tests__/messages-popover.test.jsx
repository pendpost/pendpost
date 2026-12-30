import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import AppToast from '../AppToast.jsx';
import MessagesPopover from '../MessagesPopover.jsx';
import NeedsYouTray from '../NeedsYouTray.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { causeRows } from '../../lib/ownerCauses.js';
import { I18nProvider } from '../../lib/i18n.js';

const posts = vi.hoisted(() => []);
const state = vi.hoisted(() => ({ messages: null, answer: {}, fail: null }));
vi.mock('../../lib/api.js', async (orig) => ({
  ...(await orig()),
  getOwnerJson: async () => { if (state.fail) throw state.fail; return structuredClone(state.messages); },
  postJson: async (path, body) => {
    posts.push([path, body]);
    if (state.fail) throw state.fail;
    if (path === '/api/messages') Object.assign(state.messages.settings, body);
    return state.answer[path] || { ok: true };
  },
}));

const base = () => ({
  settings: { failures: false, approvals: true, daily: true, mac: true, telegram: false },
  mac: { available: true, last: null },
  telegram: { connected: false, project: null, projectName: null, name: null, bots: [{ id: 'alp', name: 'Alpenrad' }], last: null, unsent: false },
  causes: [],
});
const T0 = new Date(); T0.setHours(9, 31, 0, 0);
const cause = (over = {}) => ({ key: 'alp|instagram|failure.media', kind: 'failure', project: 'alp', projectName: 'Alpenrad', lane: 'instagram', cause: 'failure.media', count: 1, toldAt: null, places: [], nextAt: null, muted: false, ...over });
const failed = { id: 'p1', campaign: 'c', platforms: ['instagram'], derivedState: 'publish-failed', approval: 'approved', scheduledAt: '2026-12-01T10:00:00Z', lastFailure: { lane: 'instagram', code: 'invalid_media', message: 'bad ratio', at: '2026-12-01T10:00:00Z', terminal: true } };
const riskRow = { key: 'risk:instagram', type: 'atRisk', lane: 'instagram', campaign: 'c', postId: 'p1', post: failed, count: 0 };

const show = (ui, locale) => render(
  <I18nProvider locale={locale}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider><ConfirmProvider>{ui}<AppToast /></ConfirmProvider></TooltipProvider>
    </QueryClientProvider>
  </I18nProvider>,
);
const bell = (props = {}) => show(<MessagesPopover open onOpenChange={vi.fn()} activeClientId="alp" {...props} />);
beforeEach(() => { posts.length = 0; state.messages = base(); state.answer = {}; state.fail = null; });

describe('the bell', () => {
  it('one switch for failures, off at first; the change can be undone (N1)', async () => {
    const { container } = bell();
    const sw = await screen.findByRole('switch', { name: 'A post fails or a login runs out' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('For all projects')).toBeInTheDocument();
    await axeClean(container);
    await userEvent.click(sw);
    expect(posts).toEqual([['/api/messages', { failures: true }]]);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(posts[1]).toEqual(['/api/messages', { failures: false }]);
  });
  it('pendpost does not answer: the switch goes back and Try again sends exactly that change (X1)', async () => {
    bell();
    const sw = await screen.findByRole('switch', { name: 'Daily summary' });
    state.fail = new TypeError('Failed to fetch');
    await userEvent.click(sw);
    expect(await screen.findByText('Not saved, pendpost does not answer.')).toBeInTheDocument();
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    state.fail = null;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(posts).toEqual([['/api/messages', { daily: false }], ['/api/messages', { daily: false }]]);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'false'));
  });
  it('without a Mac the place is not offered, and a test needs a place (N1.4, N1.1)', async () => {
    state.messages.mac.available = false;
    bell();
    expect(await screen.findByRole('switch', { name: 'Daily summary' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'This Mac' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send a test message' })).toBeDisabled();
    expect(screen.getByText('Switch on a place first.')).toBeInTheDocument();
  });
  it('a test says where it arrived and where it did not (N1.1, N1.3)', async () => {
    Object.assign(state.messages.settings, { telegram: true }); Object.assign(state.messages.telegram, { connected: true, projectName: 'Alpenrad', name: 'Nora Keller' });
    state.answer['/api/messages/test'] = { ok: true, places: { mac: { ok: true }, telegram: { ok: false, code: 'blocked' } } };
    bell();
    expect(await screen.findByText('The bot of Alpenrad writes to Nora Keller.')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Send a test message' }));
    expect(await screen.findByText(/Test message sent on this Mac\. It did not arrive in Telegram\. Nothing on the Mac\?/)).toBeInTheDocument();
  });
  it('no bot leads to Telegram in Setup (N2.1)', async () => {
    state.messages.telegram.bots = [];
    const onNavigate = vi.fn(); bell({ onNavigate });
    await userEvent.click(await screen.findByRole('button', { name: 'Connect a bot' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'telegram');
  });
  it('the chat is stored only after Yes; No asks about the next person (N2, N2.2)', async () => {
    state.answer['/api/messages/telegram/find'] = { ok: true, bot: 'alpenrad_bot', chats: [{ ref: 'r1', name: 'Somebody Else', at: T0.toISOString() }, { ref: 'r2', name: 'Nora Keller', at: T0.toISOString() }] };
    bell();
    await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Open @alpenrad_bot in Telegram and press Start.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'I pressed Start' }));
    expect(await screen.findByText('Somebody Else wrote to the bot today at 09:31. Is this you?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(posts.some(([p]) => p.endsWith('/confirm'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, that is me' }));
    expect(posts.at(-1)).toEqual(['/api/messages/telegram/confirm', { ref: 'r2' }]);
    expect(await screen.findByText(/Messages about failed posts are still off/)).toBeInTheDocument();
  });
  it('a refused Telegram message says why and can be sent again (N2.3)', async () => {
    Object.assign(state.messages.settings, { telegram: true });
    Object.assign(state.messages.telegram, { connected: true, projectName: 'Alpenrad', name: 'Nora Keller', unsent: true, last: { ok: false, code: 'blocked', at: T0.toISOString() } });
    state.answer['/api/messages/resend'] = { ok: true, places: { telegram: { ok: true } } };
    bell();
    expect(await screen.findByText(/You stopped the bot in Telegram/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(await screen.findByText('The message arrived in Telegram')).toBeInTheDocument();
  });
  it('in German, without a sharp s', async () => {
    const { baseElement } = show(<MessagesPopover open onOpenChange={vi.fn()} activeClientId="alp" />, 'de-CH');
    await screen.findByRole('switch', { name: 'Tagesübersicht' });
    expect(baseElement.textContent).not.toMatch(/ß/);
  });
});

describe('told or not, under the lines of the tray', () => {
  const tray = (props = {}) => show(<NeedsYouTray system={[riskRow]} activeClientId="alp" {...props} />);
  it('off: says so once and offers the switch', async () => {
    state.messages.causes = [cause()];
    tray();
    expect(await screen.findByText('You were not told, these messages are off.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch on' }));
    expect(posts[0]).toEqual(['/api/messages', { failures: true }]);
  });
  it('told: when, where, when next; the reminders can be stopped for this cause (N4.1)', async () => {
    Object.assign(state.messages.settings, { failures: true });
    const next = new Date(T0); next.setDate(next.getDate() + 1);
    state.messages.causes = [cause({ toldAt: T0.toISOString(), places: ['mac', 'telegram'], nextAt: next.toISOString() })];
    tray();
    expect(await screen.findByText('You were told today at 09:31 on this Mac and in Telegram. Next reminder tomorrow at 09:31.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'No more reminders' }));
    expect(posts[0]).toEqual(['/api/messages/mute', { key: 'alp|instagram|failure.media', muted: true }]);
  });
  it('a login that ends has a line of its own, with the day, the posts after it and who shares it (N6, N7)', async () => {
    const ends = new Date(Date.now() + 5 * 864e5).toISOString();
    const login = cause({ key: `alp|linkedin|login|1`, kind: 'login', cause: 'login', lane: 'linkedin', count: 4, ends, also: ['Bergbäckerei'] });
    state.messages.causes = [login];
    const onNavigate = vi.fn();
    tray({ system: causeRows([login], { activeClientId: 'alp' }).own, onNavigate });
    expect(await screen.findByText(/The LinkedIn login runs out on /)).toBeInTheDocument();
    expect(screen.getByText(/4 planned posts come after that day\. Bergbäckerei uses the same login\./)).toBeInTheDocument();
    await userEvent.click(within(document.querySelector('[data-line-actions]')).getByRole('button', { name: 'Reconnect' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'linkedin', null, null);
  });
  it('one login in two projects is one line, the project in view with all the posts (N7)', () => {
    const l = (project, projectName, count, also) => cause({ key: `${project}|linkedin|login|1`, kind: 'login', cause: 'login', lane: 'linkedin', project, projectName, count, also });
    const list = [l('berg', 'Bergbäckerei', 1, ['Alpenrad']), l('alp', 'Alpenrad', 4, ['Bergbäckerei'])];
    for (const allClients of [false, true]) {
      const { own, others } = causeRows(list, { activeClientId: 'alp', allClients });
      expect(own.map((r) => [r.cause.project, r.cause.count])).toEqual([['alp', 5]]);
      expect(others).toHaveLength(0);
    }
    expect(causeRows([l('alp', 'Alpenrad', 4, []), l('berg', 'Bergbäckerei', 1, [])], { activeClientId: 'alp' }).others).toHaveLength(1);
  });
  it('another project keeps its cause out of the count and names itself; the backup leads to Projects (B2)', () => {
    const list = [cause({ kind: 'login', cause: 'login', project: 'berg', key: 'b' }), cause({ key: '|backup|missing', project: null, lane: null, cause: 'backup.missing' }), cause()];
    const { own, others } = causeRows(list, { activeClientId: 'alp' });
    expect(own.map((r) => r.cause.cause)).toEqual(['backup.missing']);
    expect(others).toHaveLength(1);
    expect(causeRows(list, { allClients: true }).others).toHaveLength(0);
    const onNavigate = vi.fn();
    show(<NeedsYouTray system={own} activeClientId="alp" onNavigate={onNavigate} />);
    screen.getAllByRole('button', { name: 'Look at the backup' })[0].click();
    expect(onNavigate).toHaveBeenCalledWith('clients', 'backup');
  });
});
