import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App.jsx';
import ReplySettings from '../radar/ReplySettings.jsx';
import AppToast from '../AppToast.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { resetPendingActs } from '../../lib/pendingActs.js';
import { resetReplyDrafts } from '../../lib/replyDrafts.js';
import { comment, elsewhere, fakeReplies } from '../../test-utils/fakeReplies.js';

// The two numbers the owner picked on 29.12.2026 (docs/ux/replies-frame.md, F rows): at Radar in the
// menu and at the post in the Planner, in the whole Studio, from one rule.
let s;
let qc;
beforeEach(() => {
  const store = {};
  vi.stubGlobal('localStorage', { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, clear: () => {} });
  resetPendingActs();
  resetReplyDrafts();
  window.location.hash = '#planner';
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ''; });

const post = (id, title) => ({ id, campaign: 'winter', title, caption: title, type: 'image', approval: 'approved', derivedState: 'posted', scheduledAt: new Date(Date.now() - 60_000).toISOString(), platforms: ['facebook'], media: { file: null, exists: false } });
const PLANS = [{ id: 'winter', active: true, posts: [post('p1', 'New Year opening hours'), post('p2', 'Night ride'), post('p3', 'Bike lights')] }];
const ITEMS = () => [
  comment('Lea Brunner', 'A place before New Year?', 900, { commentId: 'lea' }),
  comment('Marco Steiner', 'My bike?', 120, { commentId: 'marco', postId: 'p2' }),
  comment('Sara Vogt', 'Too fast?', 100, { commentId: 'sara', postId: 'p2' }),
  comment('kurier', '', 90, { commentId: 'rep', postId: 'p3', kind: 'repost', lane: 'mastodon', platform: 'mastodon' }),
  elsewhere('review', 'Thomas Meier', 'Quick repair.', 800, { commentId: 'rev', reviewId: 'rev', lane: 'gbp', platform: 'gbp', rating: 4 }),
];
function mountApp(over = {}, locale = 'en') {
  s = fakeReplies({ items: ITEMS(), plans: { alp: PLANS }, ...over });
  vi.stubGlobal('fetch', (...a) => s.fetch(...a));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><I18nProvider locale={locale}><ConfirmProvider><App /></ConfirmProvider></I18nProvider></QueryClientProvider>);
}
const radarItem = () => within(document.getElementById('app-sidebar')).getByRole('button', { name: /^Radar/ });
const atPosts = () => [...document.querySelectorAll('[data-post-replies]')].map((e) => Number(e.dataset.postReplies));

describe('the numbers', () => {
  it('F-1, both numbers: the menu counts everybody who waits; the posts add up to less, a repost counts nowhere', async () => {
    mountApp();
    await waitFor(() => expect(radarItem()).toHaveAccessibleName(/4 people wait for you/));
    expect(document.querySelector('[data-menu-replies]')).toHaveTextContent('4');
    await waitFor(() => expect(atPosts().sort()).toEqual([1, 2]));
    expect(atPosts().reduce((a, b) => a + b, 0)).toBeLessThan(4);
  });

  it('F-1: the number at a post opens the one of that post who waits longest', async () => {
    const user = userEvent.setup();
    mountApp();
    await waitFor(() => expect(atPosts()).toHaveLength(2));
    await user.click(document.querySelector('[data-post-replies="2"]'));
    await waitFor(() => expect(document.querySelector('[data-reply-open]')?.dataset.replyOpen).toBe('marco'));
  });

  it('F-1: Radar in the menu opens on the one who waits longest; an answer lowers the number at once', async () => {
    const user = userEvent.setup();
    mountApp();
    await waitFor(() => expect(radarItem()).toHaveAccessibleName(/4 people/));
    await user.click(radarItem());
    await waitFor(() => expect(document.querySelector('[data-reply-open]')?.dataset.replyOpen).toBe('lea'));
    await user.type(screen.getByRole('textbox', { name: /Lea Brunner/ }), 'Yes');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(radarItem()).toHaveAccessibleName(/3 people wait for you/));
  });

  it.each([
    ['F-2 nobody waits', { items: [] }],
    ['F-1.2 checking is off', { enabled: false }],
  ])('%s: no number anywhere, never a zero', async (_, over) => {
    mountApp(over);
    await screen.findAllByText('Night ride');
    await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    expect(document.querySelector('[data-menu-replies], [data-post-replies]')).toBeNull();
    expect(radarItem()).toHaveAccessibleName('Radar');
  });

  it('F-3, F-3.1: over all projects one number and one list; the menu of projects says who has how many', async () => {
    localStorage.setItem('pendpost.allClients', '1');
    const user = userEvent.setup();
    const other = { ok: true, enabled: true, lastSweep: new Date().toISOString(), sources: {}, settled: [], order: ['x'], elsewhere: [{ key: 'gbp::x', lane: 'gbp', platform: 'gbp', kind: 'review', commentId: 'x', author: 'Ueli Frey', text: 'Good.', ts: new Date(Date.now() - 86400_000 * 2).toISOString(), needsAnswer: true }], posts: [] };
    mountApp({ clients: [{ id: 'alp', displayName: 'Alpenrad', status: 'active', repliesWaiting: 4 }, { id: 'ute', displayName: 'Ute Keramik', status: 'active', repliesWaiting: 1 }], inboxes: { ute: other } });
    await waitFor(() => expect(radarItem()).toHaveAccessibleName(/5 people wait for you/));
    await user.click(radarItem());
    await waitFor(() => expect(document.querySelector('[data-reply-open]')?.dataset.replyOpen).toBe('x'));
    expect(document.querySelector('[data-reply="x"]')).toHaveTextContent('Ute Keramik');
  });

  it('F-1 in German', async () => {
    mountApp({}, 'de-CH');
    await waitFor(() => expect(radarItem()).toHaveAccessibleName(/4 Personen warten auf dich/));
  });
});

describe('the settings in Radar\'s gear', () => {
  const mount = (over = {}) => {
    s = fakeReplies({ items: ITEMS(), ...over });
    vi.stubGlobal('fetch', (...a) => s.fetch(...a));
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={qc}><I18nProvider locale="en"><TooltipProvider><ReplySettings /><AppToast /></TooltipProvider></I18nProvider></QueryClientProvider>);
  };
  const last = () => s.sent('/api/config').at(-1).body.set.posting.commentWatch;

  it('X-1: defaults, every 4 hours, 14 days, a like is no answer; each is stored alone', async () => {
    const user = userEvent.setup();
    mount();
    const pick = async (row, option) => {
      await user.click(screen.getByRole('combobox', { name: row }));
      await user.click(await screen.findByRole('option', { name: option }));
      await waitFor(() => expect(screen.getByRole('combobox', { name: row })).toHaveTextContent(option));
      await waitFor(() => expect(screen.getByRole('combobox', { name: row })).toBeEnabled());
    };
    expect(await screen.findByRole('combobox', { name: 'How often' })).toHaveTextContent('Every 4 hours');
    expect(screen.getByRole('combobox', { name: 'Posts of the last' })).toHaveTextContent('14 days');
    const like = screen.getByRole('switch', { name: 'A like counts as an answer' });
    expect(like).not.toBeChecked();
    for (const [option, v] of [['Every hour', 1], ['Every 12 hours', 12], ['Once a day', 24]]) {
      await pick('How often', option);
      expect(last()).toEqual({ intervalHours: v });
    }
    for (const v of [7, 30]) {
      await pick('Posts of the last', `${v} days`);
      expect(last()).toEqual({ windowDays: v });
    }
    await user.click(like);
    expect(last()).toEqual({ likeAnswers: true });
  });

  it('X-1, X-2: switched on, it looks at once; what cannot be stored goes back and says so', async () => {
    const user = userEvent.setup();
    mount({ enabled: false });
    const on = await screen.findByRole('switch');
    await waitFor(() => expect(on).toBeEnabled());
    s.fail['/api/config'] = [500, { message: 'x' }];
    await user.click(on);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    delete s.fail['/api/config'];
    await user.click(screen.getByRole('switch'));
    await waitFor(() => expect(s.sent('/api/comments/inbox/refresh')).toHaveLength(1));
    expect(last()).toEqual({ enabled: true });
  });
});
