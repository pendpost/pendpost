// What the owner's agents may do: the card, the window before full permission, the sign, the question
// on top and the daily list (docs/ux/s3-agent-frame.md).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentBar, AgentPermissionCard, AgentsToday, FullPermissionSign } from '../AgentPermission.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { KINDS, WHOLE_LIST } from '../../lib/agentPermission.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

const post = vi.fn();
const approvePost = vi.fn();
let status; let accounts; let activity; let plans;
vi.mock('../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getOwnerJson: () => Promise.resolve(status),
  postJson: (...a) => post(...a),
  approvePost: (...a) => approvePost(...a),
  useConfig: () => ({ data: { ok: true, rev: 'r', posting: {} } }),
  useAccounts: () => ({ data: accounts }),
  useAutonomy: () => ({ data: { dryRun: { matched: 2, total: 3 }, revocable: 0 } }),
  useActiveClient: () => ({ activeClient: { id: 'alp', displayName: 'Alpenrad' }, data: { clients: [{ id: 'alp', displayName: 'Alpenrad' }, { id: 'berg', displayName: 'Berg' }] } }),
  useActivity: () => ({ data: { activity } }),
  usePlans: () => ({ data: { campaigns: plans } }),
}));

const say = (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), en.strings[key]);
const kinds = (on) => Object.fromEntries(KINDS.map((k) => [k, on.includes(k)]));
const base = () => ({ ok: true, project: 'alp', kinds: kinds('wc'), networks: [], full: null, ended: false, broken: false, cost: 'inc', back: 'wait', showIntro: false, askNetworks: false, asked: [], requests: [], hasAgent: true, names: { 'agent:claude-code': 'Claude Code' }, approved: [] });
const sent = () => post.mock.calls.map(([path, body]) => [path.replace('/api/agent-permission', ''), body]);
const sw = (key) => screen.getByRole('switch', { name: say(key) });
const btn = (key, vars) => screen.getByRole('button', { name: say(key, vars) });

function show(ui) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><I18nProvider locale="en"><TooltipProvider>{ui}<AppToast /></TooltipProvider></I18nProvider></QueryClientProvider>);
}
const card = async () => { show(<AgentPermissionCard onNavigate={vi.fn()} />); await screen.findByRole('switch', { name: say('agentMay.all') }); };

beforeEach(() => {
  post.mockReset(); post.mockImplementation(() => Promise.resolve({ ...status, posts: 0 }));
  approvePost.mockReset(); approvePost.mockResolvedValue({ ok: true });
  status = base(); activity = []; plans = [];
  accounts = { meta: { configured: true }, x: { authenticated: true }, reddit: { authenticated: true } };
});

describe('the card', () => {
  it('shows seven kinds with "Everything" on top, as they are stored', async () => {
    await card();
    expect(screen.getAllByRole('switch')).toHaveLength(8);
    for (const k of KINDS) expect(sw(`agentMay.kind.${k}`)).toHaveAttribute('aria-checked', String('wc'.includes(k)));
    expect(sw('agentMay.all')).toHaveAttribute('aria-checked', 'false');
  });

  it('approving starts with the connected networks, never Reddit, and says so', async () => {
    await card();
    await userEvent.click(sw('agentMay.kind.a'));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[0][1].networks).toEqual(expect.arrayContaining(['instagram', 'x']));
    expect(sent()[0][1].networks).not.toContain('reddit');
    expect(sent()[1]).toEqual(['', { kind: 'a', on: true }]);
  });

  it('a network goes off by itself', async () => {
    status = { ...base(), kinds: kinds('wca'), networks: ['instagram', 'x'] };
    await card();
    expect(screen.queryByRole('button', { name: 'Reddit' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'X' }));
    expect(sent()).toEqual([['', { networks: ['instagram'] }]]);
  });

  it('"Everything" and the last switch ask first; nothing is sent before the answer', async () => {
    status = { ...base(), kinds: kinds('wcatpd') };
    await card();
    await userEvent.click(sw('agentMay.kind.m'));
    const window = await screen.findByRole('dialog', { name: say('agentMay.give') });
    expect(within(window).getByText(say('agentMay.risk.text'))).toBeInTheDocument();
    await userEvent.click(within(window).getByRole('button', { name: say('ui.confirm.cancel') }));
    expect(post).not.toHaveBeenCalled();
    await userEvent.click(sw('agentMay.all'));
    await userEvent.click(btn('agentMay.lasts.night'));
    await userEvent.click(btn('agentMay.counts.all'));
    await userEvent.click(btn('agentMay.give'));
    expect(sent()).toEqual([['', { full: true, lasts: 'night', reach: 'all' }]]);
  });

  it('take back: its posts wait again, and he can let them go out as his own', async () => {
    status = { ...base(), kinds: kinds('wcatpdm'), full: { since: new Date().toISOString(), until: null, reach: 'one' } };
    post.mockResolvedValue({ ...base(), posts: 2, held: true, returned: [{ project: 'alp', campaign: 'c', id: 'a' }, { project: 'berg', campaign: 'd', id: 'b' }] });
    await card();
    await userEvent.click(btn('agentMay.takeBack'));
    expect(sent()).toEqual([['', { full: false }]]);
    expect(await screen.findByText(`${say('agentMay.taken')} ${say('agentMay.waitAgain', { n: 2 })}`)).toBeInTheDocument();
    await userEvent.click(btn('agentMay.letGo'));
    await waitFor(() => expect(approvePost.mock.calls.map((c) => [c[0], c[1], c[3]])).toEqual([['c', 'a', 'alp'], ['d', 'b', 'berg']]));
  });

  it('not stored: the old permission still counts and "Try again" sends the same', async () => {
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await card();
    await userEvent.click(sw('agentMay.kind.p'));
    expect(await screen.findByRole('alert')).toHaveTextContent(say('place.notSaved'));
    expect(sw('agentMay.kind.p')).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(btn('place.tryAgain'));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('says when the time was over, and that an agent without a key gets no more', async () => {
    status = { ...base(), ended: true, names: {}, kinds: kinds('wcp') };
    await card();
    expect(screen.getByText(say('agentMay.ended'))).toBeInTheDocument();
    expect(screen.getByText(say('agentMay.keyless'))).toBeInTheDocument();
  });

  it('the whole list has every kind and says what does not work yet', async () => {
    await card();
    await userEvent.click(btn('agentMay.list'));
    const list = await screen.findByRole('dialog', { name: say('agentMay.list') });
    expect(within(list).getAllByRole('listitem')).toHaveLength(WHOLE_LIST.length);
    expect(within(list).getAllByText(say('agentMay.worth.later')).length).toBeGreaterThan(3);
  });
});

describe('the sign', () => {
  it('stands only while full permission is on', async () => {
    const { unmount } = show(<FullPermissionSign />);
    await waitFor(() => expect(screen.queryByText(say('agentMay.full'))).toBeNull());
    unmount();
    status = { ...base(), full: { since: new Date().toISOString(), until: null, reach: 'all' } };
    const onDid = vi.fn();
    show(<FullPermissionSign onDid={onDid} />);
    await userEvent.click(await screen.findByRole('button', { name: say('agentMay.full') }));
    expect(screen.getByText(/in every project/)).toBeInTheDocument();
    await userEvent.click(btn('agentMay.did'));
    expect(onDid).toHaveBeenCalled();
  });
});

describe('on top of every page', () => {
  const ask = (over = {}) => ({ id: 'r1', project: 'alp', agent: 'agent:claude-code', name: 'Claude Code', keyed: true, kind: 'a', fullOnly: false, asksCost: false, networks: ['x'], calls: [{ id: 'r1', tool: 'approve_post', campaign: 'c', postId: 'p', title: 'Snow ride' }], ...over });

  it('a refused call: once, from now on, no; and what "from now on" switches on', async () => {
    status.requests = [ask()];
    show(<AgentBar onNavigate={vi.fn()} />);
    expect(await screen.findByText(/Claude Code wants to approve "Snow ride"\./)).toBeInTheDocument();
    expect(screen.getByText('"From now on" switches on: Approve posts and send them, on X')).toBeInTheDocument();
    for (const [key, answer] of [['agentMay.once', 'once'], ['agentMay.always', 'always'], ['agentMay.no', 'no']]) {
      await userEvent.click(btn(key)); // eslint-disable-line no-await-in-loop
      expect(sent().at(-1)).toEqual(['/answer', { id: 'r1', answer }]);
    }
  });

  it('without a key only once, and the way to a key', async () => {
    status.requests = [ask({ keyed: false })];
    const onNavigate = vi.fn();
    show(<AgentBar onNavigate={onNavigate} />);
    await screen.findByText(say('agentMay.noKey'));
    expect(screen.queryByRole('button', { name: say('agentMay.always') })).toBeNull();
    await userEvent.click(btn('agentMay.withKey'));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'agent');
  });

  it('what needs full permission asks for it in its own project, then lets the call through', async () => {
    status.requests = [ask({ project: 'berg', kind: 'p', fullOnly: true, networks: [], calls: [{ id: 'r1', tool: 'config_set', about: 'savedTexts' }] })];
    show(<AgentBar onNavigate={vi.fn()} />);
    expect(await screen.findByText('In Berg')).toBeInTheDocument();
    await userEvent.click(btn('agentMay.full'));
    await userEvent.click(btn('agentMay.give'));
    await waitFor(() => expect(sent()).toEqual([['', { full: true, lasts: 'ever', reach: 'one', clientId: 'berg' }], ['/answer', { id: 'r1', answer: 'once' }]]));
  });

  it('an existing project is asked once, and keeping it is recommended; without an agent never', async () => {
    status = { ...base(), showIntro: true };
    const { unmount } = show(<AgentBar onNavigate={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: say('agentMay.intro.keep') }));
    expect(sent()).toEqual([['', { told: true }]]);
    unmount();
    status = { ...base(), showIntro: true, hasAgent: false };
    const { container } = show(<AgentBar onNavigate={vi.fn()} />);
    await new Promise((r) => { setTimeout(r, 30); });
    expect(container.querySelector('[data-agent-intro]')).toBeNull();
  });

  it('a new project is asked network by network, never about Reddit', async () => {
    status = { ...base(), askNetworks: true, asked: ['instagram', 'facebook'] };
    const { container, unmount } = show(<AgentBar onNavigate={vi.fn()} />);
    await waitFor(() => expect(container.querySelector('[data-agent-network="x"]')).toBeTruthy());
    await userEvent.click(btn('agentMay.network.deny'));
    expect(sent()).toEqual([['', { network: 'x', allow: false }]]);
    unmount();
    status = { ...status, asked: ['instagram', 'facebook', 'x'] };
    const again = show(<AgentBar onNavigate={vi.fn()} />);
    await new Promise((r) => { setTimeout(r, 30); });
    expect(again.container.querySelector('[data-agent-network]')).toBeNull();
  });
});

describe('what the agents did today', () => {
  it('lists it under their names, with Undo for an approval that can be taken back', async () => {
    const ts = new Date().toISOString();
    activity = [{ ts, action: 'approve', actor: 'agent:claude-code', campaign: 'c', postId: 'p', ok: true }, { ts, action: 'approve', actor: 'owner', campaign: 'c', postId: 'q', ok: true }];
    plans = [{ id: 'c', posts: [{ id: 'p', title: 'Snow ride' }, { id: 'q', title: 'Mine' }] }];
    status.approved = [{ campaign: 'c', postId: 'p', agent: 'agent:claude-code' }];
    show(<AgentsToday />);
    expect(await screen.findByText(/Snow ride/)).toBeInTheDocument();
    expect(screen.queryByText(/Mine/)).toBeNull();
    await userEvent.click(btn('tray.undo'));
    expect(sent()).toEqual([['', { undo: { campaign: 'c', postId: 'p' } }]]);
  });
});

it('every text exists in both languages, plain', () => {
  const keys = Object.keys(en.strings).filter((k) => k.startsWith('agentMay.'));
  expect(keys.length).toBeGreaterThan(80);
  for (const k of [...keys, ...WHOLE_LIST.map(([, x]) => `agentMay.list.${x}`)]) {
    for (const loc of [en, de]) { expect(loc.strings[k], k).toBeTruthy(); expect(loc.strings[k], k).not.toMatch(/[—–ß]/); }
  }
});
