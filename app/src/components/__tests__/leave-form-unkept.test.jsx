import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import App from '../../App.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';

// Text the browser cannot keep (storage full or off) used to go without a word when he clicked in
// the menu or on "New post": only the project switch and the back arrow asked first.

const CLIENTS = [
  { id: 'acme', displayName: 'Acme', status: 'active' },
  { id: 'globex', displayName: 'Globex', status: 'active' },
];
const spies = vi.hoisted(() => ({ setActiveClient: () => Promise.resolve() }));

vi.mock('../../lib/api.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    usePlans: () => ({ data: { campaigns: [{ id: 'spring', active: true, posts: [] }] }, isLoading: false, isError: false }),
    usePlansAll: () => [],
    useActivity: () => ({ data: { activity: [] }, isLoading: false, isError: false }),
    useActivityAll: () => [],
    useInsights: () => ({ data: { items: [] }, isLoading: false, isError: false }),
    useCommentInboxAll: () => [],
    useSetActiveClient: () => ((...args) => spies.setActiveClient(...args)),
    useAccounts: () => ({ data: {} }),
    useActiveClient: () => ({ activeClient: CLIENTS[0], data: { clients: CLIENTS, activeClientId: 'acme' }, activeClientId: 'acme', isLoading: false, isError: false }),
    useClients: () => ({ data: { clients: CLIENTS, activeClientId: 'acme' }, isLoading: false, isError: false, error: null }),
    usePendpostHealth: () => ({ data: null, isLoading: false, isError: false }),
    useConfig: () => ({ data: null }),
  };
});

const issue = { clientId: 'globex', clientName: 'Globex', campaign: 'bakery', postId: 'g1', title: 'Sourdough Saturday', lane: 'linkedin', message: 'linkedin: HTTP 500', code: null, at: new Date().toISOString(), terminal: true, kind: 'post' };
vi.mock('../../lib/cloud.js', async (importOriginal) => {
  const actual = await importOriginal();
  // Built lazily: the factory is hoisted above `issue` and CLIENTS.
  const cloud = () => ({ workspaceId: 'ws_1', enabled: true, apiKey: { present: true }, sync: { state: 'red', reason: 'cloud_failures', pendingCount: 0, overdueCount: 0, failedCount: 1, issues: [issue] } });
  const cloudClients = { clients: [{ clientId: 'acme', active: true, alwaysOn: true }, { clientId: 'globex', active: false, alwaysOn: true }] };
  return {
    ...actual,
    useCloud: () => ({ data: cloud(), isLoading: false, refetch: vi.fn() }),
    useCloudClients: () => ({ data: cloudClients }),
    useCloudSubscription: () => ({ data: undefined }),
    // The real derivation over the same mocked reads (the real hook would call the module's
    // own, unmocked fetch hooks).
    useDeliveryState: ({ allClients = false } = {}) => actual.deriveDeliveryState({
      allClients, cloud: cloud(), cloudClients, registry: { clients: CLIENTS, activeClientId: 'acme' },
    }),
  };
});

beforeEach(() => {
  window.location.hash = '#planner';
  // Node's experimental localStorage has no methods under vitest; shim it like the sibling
  // App-level tests (all-clients-mode.test.jsx).
  if (typeof window.localStorage === 'undefined' || typeof window.localStorage.getItem !== 'function') {
    const store = new Map();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
      },
    });
  }
  window.localStorage.clear();
  spies.setActiveClient = vi.fn(() => Promise.resolve());
});


describe('leaving the form when this browser keeps no texts', () => {
  const open = async (user) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ConfirmProvider><App /></ConfirmProvider></QueryClientProvider>);
    await user.click(screen.getAllByRole('button', { name: /^New post/ })[0]);
    return screen.findByRole('textbox', { name: /post text/i });
  };
  const nav = () => screen.getAllByRole('button', { name: /^Assets|^Library|^Media/ })[0];
  const full = () => vi.spyOn(window.localStorage.__proto__ === Object.prototype ? window.localStorage : Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });

  it('a click in the menu asks, and "Cancel" leaves the text where it is', async () => {
    const user = userEvent.setup();
    // He silenced this question before texts were kept: it must come back all the same.
    window.localStorage.setItem('pendpost-dialog-skip.composer.discard', '1');
    const box = await open(user);
    const spy = full();
    await user.type(box, 'half a sen');
    await user.click(nav());
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('textbox', { name: /post text/i })).toHaveValue('half a sen');
    await user.click(nav());
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('textbox', { name: /post text/i })).toBeNull();
    spy.mockRestore();
  });

  it('text that is kept needs no question', async () => {
    const user = userEvent.setup();
    const box = await open(user);
    await user.type(box, 'half a sen');
    await user.click(nav());
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /post text/i })).toBeNull();
  });
});
