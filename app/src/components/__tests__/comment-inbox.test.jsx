import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Radar from '../Radar.jsx';
import AppToast from '../AppToast.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { resetPendingActs, sendAllNow, UNDO_MS } from '../../lib/pendingActs.js';
import { resetReplyDrafts } from '../../lib/replyDrafts.js';
import { axeClean } from '../../test-utils/axe.js';
import { comment, elsewhere, fakeReplies } from '../../test-utils/fakeReplies.js';

// "Replies to you" on Radar's page (docs/ux/replies-frame.md, docs/ux/radar-frame.md). The row of the matrix a test
// covers stands in its name. The real calls of lib/api.js run against a small stand-in engine.
let s;
let qc;
const store = {};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  vi.stubGlobal('localStorage', { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } });
  resetPendingActs();
  resetReplyDrafts();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function mount(engine, props = {}, locale = 'en') {
  s = engine;
  vi.stubGlobal('fetch', (...a) => s.fetch(...a));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}><I18nProvider locale={locale}><TooltipProvider>
      <ConfirmProvider><Radar onNavigate={vi.fn()} {...props} /><AppToast /></ConfirmProvider>
    </TooltipProvider></I18nProvider></QueryClientProvider>,
  );
}
const LEA = () => comment('Lea Brunner', 'Do you still have a place before New Year?', 900, { commentId: 'lea' });
const MARCO = () => comment('Marco Steiner', 'And can I pick up my bike then too?', 120, { commentId: 'marco', postId: 'p2' });
const REVIEW = () => elsewhere('review', 'Thomas Meier', 'Quick repair.', 800, { commentId: 'rev', reviewId: 'rev', lane: 'gbp', platform: 'gbp', rating: 4 });
const REPOST = () => comment('courier@social.example', '', 1500, { commentId: 'rep', kind: 'repost', lane: 'mastodon', platform: 'mastodon' });
const three = (over = {}) => fakeReplies({ items: [MARCO(), REPOST(), LEA(), REVIEW()], ...over });
const withRadar = (items, finds = []) => fakeReplies({ items, posting: { radar: { enabled: true, queries: [{ id: 'q1', label: 'x' }] } }, gets: { '/api/radar': { ok: true, enabled: true, items: finds, capabilities: {}, sources: {}, jobs: [] } } });
const open = () => document.querySelector('[data-reply-open]')?.dataset.replyOpen;
const order = () => [...document.querySelectorAll('[data-reply]')].map((e) => e.dataset.reply);
const field = () => screen.getByRole('textbox', { name: /^Your answer to/ });
const send = () => screen.getByRole('button', { name: 'Send' });
const TEXTS = [
  { id: 't1', name: 'Opening hours', text: 'We are open from 9.', by: 'owner' },
  { id: 't2', name: 'Thank you', text: 'Thank you, [name]!', by: 'owner' },
  { id: 't3', name: 'Book a date', text: 'Choose a date here: [link]', by: 'owner' },
  { id: 't4', name: 'Winter price', text: 'It is 89 francs: https://alpenrad.example/winter?utm_source=x', by: 'agent' },
];

describe('the list and the one conversation', () => {
  it('U-1, F-1: who waits longest is first and open; a repost is folded below and not counted', async () => {
    const user = userEvent.setup();
    mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    expect(order()).toEqual(['lea', 'rev', 'marco']);
    expect(open()).toBe('lea');
    expect(screen.getByRole('button', { name: 'Replies to you · 3' })).toBeInTheDocument();
    expect(screen.queryByText('courier@social.example')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Needs no answer 1' }));
    expect(screen.getByText('courier@social.example')).toBeInTheDocument();
  });

  it('U-1: the other order is kept in this browser', async () => {
    const user = userEvent.setup();
    mount(three());
    await user.click(await screen.findByRole('button', { name: /^Oldest first/ }));
    expect(order()).toEqual(['marco', 'rev', 'lea']);
    expect(open()).toBe('lea'); // who is on show stays on show
    expect(store['pendpost.replies.order']).toBe('new');
  });

  it('A-1: an answer goes out once, leaves the list and the next one opens with the cursor in its field', async () => {
    const user = userEvent.setup();
    mount(three());
    await user.type(await screen.findByRole('textbox', { name: /Lea Brunner/ }), 'Yes, tomorrow.');
    expect(screen.getByText('Public below the comment')).toBeInTheDocument();
    await user.dblClick(send());
    await waitFor(() => expect(open()).toBe('rev'));
    expect(s.sent('/api/comments/reply')).toHaveLength(1);
    expect(s.sent('/api/comments/reply')[0].body).toMatchObject({ campaign: 'winter', postId: 'p1', commentId: 'lea', text: 'Yes, tomorrow.', platform: 'facebook', clientId: 'alp' });
    expect(order()).toEqual(['rev', 'marco']);
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('');
    expect(screen.getByText('Sent to Facebook')).toBeInTheDocument();
  });

  it('safety: two clicks and Cmd+Enter while it is being sent are still one answer', async () => {
    const user = userEvent.setup();
    let go;
    mount(three());
    s.wait = { '/api/comments/reply': new Promise((r) => { go = r; }) };
    await user.type(await screen.findByRole('textbox', { name: /Lea/ }), 'Yes');
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await user.click(send());
    await act(async () => { go(); });
    await waitFor(() => expect(open()).toBe('rev'));
    expect(s.sent('/api/comments/reply')).toHaveLength(1);
  });

  it('A-4: a review shows its stars and goes to the review route', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ items: [REVIEW()] }));
    expect(await screen.findByRole('img', { name: '4 of 5 stars' })).toBeInTheDocument();
    expect(screen.getByText('Public below the review')).toBeInTheDocument();
    await user.type(field(), 'Thank you, Thomas.');
    await user.click(send());
    await waitFor(() => expect(s.sent('/api/reviews/reply')).toHaveLength(1));
    expect(s.sent('/api/reviews/reply')[0].body).toMatchObject({ reviewId: 'rev', text: 'Thank you, Thomas.' });
  });

  it('A-3: a mention opens on the network and is then done here; no field, no like', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ items: [elsewhere('mention', 'courier@social.example', 'Thanks!', 60, { commentId: 'm1', lane: 'mastodon', platform: 'mastodon' })] }));
    expect(await screen.findByRole('link', { name: 'Open on Mastodon' })).toHaveAttribute('href', 'https://example.test/m1');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Like' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ignore' }));
    expect((await screen.findAllByText('Nobody waits for you')).length).toBeGreaterThan(0);
  });

  it('A-5: an answer to a Radar reply says it waits for approval and is queued, never sent', async () => {
    const user = userEvent.setup();
    const item = elsewhere('radar-reply', 'commuter.example', 'Do I have to book?', 60, { commentId: 'rr1', lane: 'bluesky', platform: 'bluesky', ref: { type: 'radar', id: 'bluesky at9' }, parent: { author: 'Alpenrad', own: true, text: 'We keep two places free.' }, parentId: 'x' });
    mount(withRadar([item], [{ url: 'https://example.test/at9', source: 'bluesky', externalId: 'at9', author: 'x', text: 'Any place free?', replied: { url: null } }]), { campaigns: [{ id: 'c1', posts: [] }] });
    await screen.findByText('Waits in Approvals before it goes out');
    expect(screen.getByText('We keep two places free.').closest('li')).toHaveAttribute('data-own');
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    await user.type(field(), 'No, just come by.');
    await user.click(screen.getByRole('button', { name: 'Send to Approvals' }));
    await waitFor(() => expect(s.sent('/api/radar/reply')).toHaveLength(1));
    expect(s.sent('/api/radar/reply')[0].body).toMatchObject({ campaign: 'c1', signalUrl: 'https://example.test/at9', source: 'bluesky', externalId: 'at9', parentExternalId: 'rr1', text: 'No, just come by.' });
  });

  it('a Radar reply whose signal is gone is filed under the thread its key names', async () => {
    const user = userEvent.setup();
    mount(withRadar([elsewhere('radar-reply', 'u/tobi', 'Hm?', 60, { commentId: 't1_x', lane: 'reddit', platform: 'reddit', ref: { type: 'radar', id: 'reddit gone42' } })]), { campaigns: [{ id: 'c1', posts: [] }] });
    await user.type(await screen.findByRole('textbox'), 'Thanks');
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Open in Radar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send to Approvals' }));
    await waitFor(() => expect(s.sent('/api/radar/reply')[0].body).toMatchObject({ signalUrl: 'https://example.test/t1_x', source: 'reddit', externalId: 'gone42' }));
  });

  it('U-3: the talk before a reply is shown with our own answers marked; the whole of it on demand', async () => {
    const user = userEvent.setup();
    const engine = fakeReplies({
      items: [comment('Marco Steiner', 'And my bike?', 60, { commentId: 'm', kind: 'reply', parentId: 'a' })],
      settled: [{ key: 'facebook:p1:a', at: new Date().toISOString(), reason: 'replied', actor: 'owner', answer: 'Yes, from 9 to 12.', item: comment('Anna Frei', 'Are you open on 2 January?', 300, { commentId: 'a' }) }],
    });
    engine.thread = { ok: true, items: [{ commentId: 'a', author: 'Anna Frei', text: 'Are you open on 2 January?' }, { commentId: 'o', parentId: 'a', own: true, author: 'Alpenrad', text: 'Yes, from 9 to 12.' }, { commentId: 'z', parentId: 'a', author: 'Beat Graf', text: 'Good to know' }, { commentId: 'm', parentId: 'a', author: 'Marco Steiner', text: 'And my bike?' }] };
    mount(engine);
    const talk = await screen.findByRole('list', { name: 'What was said before' });
    expect(within(talk).getAllByRole('listitem').map((l) => [l.dataset.own, l.querySelector('p').textContent])).toEqual([[undefined, 'Are you open on 2 January?'], ['true', 'Yes, from 9 to 12.']]);
    await user.click(screen.getByRole('button', { name: 'Show the whole conversation' }));
    expect(await screen.findByText('Good to know')).toBeInTheDocument();
    expect(screen.getAllByText('And my bike?').filter((e) => e.closest('[data-reply-open]'))).toHaveLength(1);
  });

  it('U-7: a hidden writer is "Someone on Instagram", never "unknown"', async () => {
    mount(fakeReplies({ items: [comment('unknown', 'Do you repair cargo bikes?', 60, { lane: 'instagram', platform: 'instagram', authorPlaceholder: true })] }));
    expect((await screen.findAllByText('Someone on Instagram')).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/unknown/i);
  });

  it('safety: the text of others is text, never markup', async () => {
    mount(fakeReplies({ items: [comment('<b>x</b>', '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">y</a>', 60)] }));
    expect((await screen.findAllByText('<b>x</b>')).length).toBeGreaterThan(0);
    expect(document.querySelector('[data-replies-root] img[src="x"], [data-replies-root] a[href^="javascript"]')).toBeNull();
  });

  it('safety: a javascript link from a network is never offered', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ items: [comment('Eve', 'hi', 60, { permalink: 'javascript:alert(1)' })] }));
    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /Open on/ })).not.toBeInTheDocument();
  });

  it('U-6: each text keeps its own direction', async () => {
    mount(fakeReplies({ items: [comment('dariush', 'سلام، دوچرخه دارید؟', 60)] }));
    expect((await screen.findAllByText('سلام، دوچرخه دارید؟')).every((e) => e.getAttribute('dir') === 'auto')).toBe(true);
  });

  it('is accessible', async () => {
    const { container } = mount(three({ texts: TEXTS }));
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    expect(await axeClean(container)).toHaveNoViolations();
  });
});

describe('done, undo, hide and bring back', () => {
  it('U-4.3: Done takes one, at once; Undo brings it back', async () => {
    const user = userEvent.setup();
    mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    await user.click(screen.getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(open()).toBe('rev'));
    expect(s.sent('/api/comments/inbox/resolve')[0].body).toMatchObject({ keys: ['facebook:p1:lea'], reason: 'dismissed', clientId: 'alp' });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(order()).toEqual(['lea', 'rev', 'marco']));
    expect(s.sent('/api/comments/inbox/reopen')[0].body.keys).toEqual(['facebook:p1:lea']);
  });

  it('U-4.3: what was done can be brought back from the last 14 days, an answer cannot be unsent', async () => {
    const user = userEvent.setup();
    const done = (id, reason, actor, answer) => ({ key: `facebook:p1:${id}`, at: new Date().toISOString(), reason, actor, ...(answer ? { answer } : {}), item: comment(`Person ${id}`, 'Text', 300, { commentId: id }) });
    mount(fakeReplies({ settled: [done('a', 'dismissed', 'owner'), done('b', 'replied', 'helper-bot', 'The small service is 89 francs.')] }));
    await user.click(await screen.findByRole('button', { name: 'Answered or ignored 2' }));
    expect(screen.getByText(/^Answered by helper-bot, today · /)).toBeInTheDocument();
    expect(screen.getByText('The small service is 89 francs.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Bring back' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(open()).toBe('a'));
  });

  it('U-2, U-2.1: at most three of one post, the rest on demand with its number; all of a post is its own act', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => comment(`Rider ${i}`, 'Count me in!', 1000 - i, { commentId: `r${i}` }));
    mount(fakeReplies({ items: [...many, MARCO()] }));
    await screen.findByRole('button', { name: 'Replies to you · 31' });
    expect(order()).toEqual(['r0', 'r1', 'r2', 'marco']);
    await user.click(screen.getByRole('button', { name: '27 more on "New Year opening hours"' }));
    expect(order()).toHaveLength(24);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Ignore all 30 on this post' }));
    await waitFor(() => expect(order()).toEqual(['marco']));
    expect(s.sent('/api/comments/inbox/resolve')[0].body.keys).toHaveLength(30);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('button', { name: 'Replies to you · 31' });
  });

  it('ignoring says its name, and works from the list without opening the message', async () => {
    const user = userEvent.setup();
    mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    const [shown, , last] = order();
    const row = document.querySelector(`[data-reply="${last}"]`).parentElement;
    await user.click(within(row).getByRole('button', { name: /^Ignore / }));
    await waitFor(() => expect(order()).toHaveLength(2));
    expect(open()).toBe(shown);
    expect(s.sent('/api/comments/inbox/resolve')[0].body).toMatchObject({ reason: 'dismissed' });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(order()).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(open()).not.toBe(shown));
  });

  it('A-6: hide goes out after 10 seconds, not before, and Undo stops it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    const hide = async () => { await user.click(screen.getByRole('button', { name: 'More' })); await user.click(screen.getByRole('menuitem', { name: 'Hide on Facebook' })); };
    await hide();
    await waitFor(() => expect(open()).toBe('rev'));
    act(() => { vi.advanceTimersByTime(UNDO_MS - 3000); });
    expect(s.sent('/api/comments/moderate')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    act(() => { vi.advanceTimersByTime(UNDO_MS * 2); });
    expect(s.sent('/api/comments/moderate')).toHaveLength(0);
    await waitFor(() => expect(order()[0]).toBe('lea'));
    await user.click(document.querySelector('[data-reply="lea"]'));
    await hide();
    await act(async () => { vi.advanceTimersByTime(UNDO_MS + 50); });
    await waitFor(() => expect(s.sent('/api/comments/moderate')).toHaveLength(1));
    expect(s.sent('/api/comments/moderate')[0].body).toMatchObject({ commentId: 'lea', action: 'hide', confirm: true, clientId: 'alp' });
  });

  it('A-6: leaving the page keeps the clock; closing the window sends what was decided', async () => {
    const user = userEvent.setup();
    const { unmount } = mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete on Facebook' }));
    unmount();
    expect(s.sent('/api/comments/moderate')).toHaveLength(0);
    await act(async () => { sendAllNow(); });
    await waitFor(() => expect(s.sent('/api/comments/moderate')).toHaveLength(1));
    expect(s.sent('/api/comments/moderate')[0]).toMatchObject({ keepalive: true, body: { action: 'delete' } });
  });

  it('A-6: only what the network allows is offered', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ items: [comment('Ida', 'Which wax?', 60, { lane: 'mastodon', platform: 'mastodon' })] }));
    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Open on Mastodon', 'I answered elsewhere', 'This is spam', 'Never show this person again', 'Like']);
  });

  it('U-4.2: a like leaves the comment waiting; with the setting it counts as an answer', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ items: [comment('Ida', 'Which wax?', 60, { commentId: 'ida', lane: 'mastodon', platform: 'mastodon' })] }));
    const like = async () => { await user.click(await screen.findByRole('button', { name: 'More' })); await user.click(screen.getByRole('menuitem', { name: 'Like' })); };
    await like();
    await screen.findByText('Liked on Mastodon');
    expect(open()).toBe('ida');
    cleanup();
    const engine = fakeReplies({ items: [comment('Ida', 'Which wax?', 60, { commentId: 'ida', lane: 'mastodon', platform: 'mastodon' })] });
    engine.cw.likeAnswers = true;
    mount(engine);
    await like();
    await waitFor(() => expect(order()).toEqual([]));
  });
});

describe('when an answer does not go through', () => {
  const answerLea = async (user) => { await user.type(await screen.findByRole('textbox', { name: /Lea/ }), 'Yes, tomorrow.'); await user.click(send()); };

  it('A-2: a refusal says so at the field, the text stays, Try again sends exactly that', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [500, { code: 'engine_failure', message: 'HTTP 400 Invalid parameter' }];
    await answerLea(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Not sent to Facebook.');
    expect(send()).toBeDisabled(); // one button for it, "Try again"
    expect(field()).toHaveValue('Yes, tomorrow.');
    delete s.fail['/api/comments/reply'];
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(open()).toBe('rev'));
    expect(s.sent('/api/comments/reply').map((c) => c.body.text)).toEqual(['Yes, tomorrow.', 'Yes, tomorrow.']);
  });

  it('A-2: the network takes no more answers for now: says why, and a changed text can be sent', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [500, { code: 'engine_failure', message: 'HTTP 400 (#4) Application request limit reached' }];
    await answerLea(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not sent. Facebook takes no more answers from you for a few minutes, because many went out in a short time. Your text is still here.');
    await user.type(field(), '!');
    expect(send()).toBeEnabled();
  });

  it('A-2.1: no confirmation is "maybe sent": Send is locked, "It is there" settles without sending', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [500, { code: 'reply_unconfirmed', message: 'no envelope' }];
    await answerLea(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Maybe sent. Facebook did not confirm it.');
    expect(send()).toBeDisabled();
    await user.type(field(), '{Meta>}{Enter}{/Meta}');
    expect(s.sent('/api/comments/reply')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Look on Facebook' })).toHaveAttribute('href', 'https://example.test/lea');
    await user.click(screen.getByRole('button', { name: 'It is there' }));
    await waitFor(() => expect(open()).toBe('rev'));
    expect(s.sent('/api/comments/reply')).toHaveLength(1);
    expect(s.sent('/api/comments/inbox/resolve')[0].body).toMatchObject({ key: 'facebook:p1:lea', reason: 'replied' });
  });

  it('A-2.1: "Not there, send again" says so to the engine', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [500, { code: 'reply_unconfirmed' }];
    await answerLea(user);
    await screen.findByRole('alert');
    delete s.fail['/api/comments/reply'];
    await user.click(screen.getByRole('button', { name: 'Not there, send again' }));
    await waitFor(() => expect(s.sent('/api/comments/reply')).toHaveLength(2));
    expect(s.sent('/api/comments/reply')[1].body).toMatchObject({ text: 'Yes, tomorrow.', again: true });
  });

  it('A-2.1: after a reload the engine still knows, and brings the text back', async () => {
    mount(fakeReplies({ items: [{ ...LEA(), unconfirmed: { text: 'Yes, tomorrow.', at: new Date().toISOString() } }] }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Maybe sent.');
    // The text comes back one render after the line: under load the test can look in between.
    await waitFor(() => expect(field()).toHaveValue('Yes, tomorrow.'));
    expect(send()).toBeDisabled();
  });

  it('A-2.2: a deleted comment says so; the text can be copied, the message removed', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [404, { code: 'target_gone', message: 'gone' }];
    await answerLea(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('The comment from Lea Brunner is no longer there, so it cannot be answered.');
    expect(screen.getByRole('button', { name: 'Copy my text' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove from the list' }));
    await waitFor(() => expect(order()).toEqual(['rev', 'marco']));
  });

  it('A-2.3: a missing right names the login and leads there', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    mount(three(), { onNavigate });
    s.fail['/api/comments/reply'] = [400, { code: 'not_configured', message: 'scope' }];
    await answerLea(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('The Facebook login has no right to answer.');
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'facebook');
    expect(field()).toHaveValue('Yes, tomorrow.');
  });

  it('A-2.4: pendpost does not answer: one line, the text stays', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = new TypeError('Failed to fetch');
    await answerLea(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not sent, pendpost does not answer. Your text is still here.');
    expect(field()).toHaveValue('Yes, tomorrow.');
  });

  it('A-2.5: sent, but the list cannot be read again: it stays "sent" and off the list', async () => {
    const user = userEvent.setup();
    mount(three());
    await user.type(await screen.findByRole('textbox', { name: /Lea/ }), 'Yes');
    s.fail.inbox = true;
    await user.click(send());
    await waitFor(() => expect(open()).toBe('rev'));
    expect(order()).toEqual(['rev', 'marco']);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    // Reading the list again is offered, sending again is not.
    expect(await screen.findByText('pendpost does not answer. You see the last known state.')).toBeInTheDocument();
    s.fail.inbox = false;
    await user.click(screen.getByRole('button', { name: 'Load again' }));
    await waitFor(() => expect(screen.queryByText(/last known state/)).not.toBeInTheDocument());
  });

  it('an answer that already went out counts as sent, never as an error', async () => {
    const user = userEvent.setup();
    mount(three());
    s.fail['/api/comments/reply'] = [409, { code: 'already_answered', message: 'answered' }];
    await answerLea(user);
    await waitFor(() => expect(open()).toBe('rev'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('A-1.1: closing the page keeps the text, for this person only', async () => {
    const user = userEvent.setup();
    const { unmount } = mount(three());
    await user.type(await screen.findByRole('textbox', { name: /Lea/ }), 'Half a sent');
    unmount();
    resetReplyDrafts();
    mount(three());
    expect(await screen.findByRole('textbox', { name: /Lea/ })).toHaveValue('Half a sent');
    await user.click(document.querySelector('[data-reply="marco"]'));
    expect(field()).toHaveValue('');
  });

  it('a message that an agent answered meanwhile stays on show, so the text never lands at the next person', async () => {
    const user = userEvent.setup();
    mount(three());
    await user.type(await screen.findByRole('textbox', { name: /Lea/ }), 'Yes, tomor');
    const lea = s.items.find((i) => i.commentId === 'lea');
    s.items = s.items.filter((i) => i !== lea);
    s.settled = [{ key: lea.key, at: new Date().toISOString(), reason: 'replied', actor: 'helper-bot', answer: 'Yes', item: lea }];
    await act(async () => { await qc.invalidateQueries({ queryKey: ['commentInbox'] }); });
    expect(open()).toBe('lea');
    expect(await screen.findByText('helper-bot has taken care of it in the meantime.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy my text' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next one' }));
    expect(open()).toBe('rev');
    expect(field()).toHaveValue('');
  });
});

describe('saved texts in the answer field', () => {
  const withTexts = (over = {}) => fakeReplies({ items: [LEA()], texts: TEXTS.map((x) => ({ ...x })), ...over });

  it('S-1: the last three stand above the field; one goes in at the cursor and nothing is sent', async () => {
    const user = userEvent.setup();
    mount(withTexts());
    await user.type(await screen.findByRole('textbox'), 'Hi! See you.');
    field().setSelectionRange(4, 4);
    fireEvent.select(field());
    await user.click(await screen.findByRole('button', { name: 'Opening hours' }));
    expect(field()).toHaveValue('Hi! We are open from 9. See you.');
    expect(screen.queryByRole('button', { name: 'Winter price' })).not.toBeInTheDocument();
    expect(s.sent('/api/comments/reply')).toHaveLength(0);
    expect(s.sent('/api/saved-texts')[0].body).toMatchObject({ id: 't1', used: true });
  });

  it('S-1.1, S-1.2: [name] becomes the shown name; a hidden name stays open and Send waits', async () => {
    const user = userEvent.setup();
    mount(withTexts());
    await user.click(await screen.findByRole('button', { name: 'Thank you' }));
    expect(field()).toHaveValue('Thank you, Lea!');
    cleanup(); resetReplyDrafts(); delete store['pendpost.replies.drafts'];
    mount(withTexts({ items: [comment('unknown', 'Hi', 60, { lane: 'instagram', platform: 'instagram', authorPlaceholder: true })] }));
    await user.click(await screen.findByRole('button', { name: 'Thank you' }));
    expect(field()).toHaveValue('Thank you, [name]!');
    expect(send()).toBeDisabled();
  });

  it('S-1.3: Send waits for an open [word], says which, and marks it; Cmd+Enter does not get past it', async () => {
    const user = userEvent.setup();
    mount(withTexts());
    await user.click(await screen.findByRole('button', { name: 'Book a date' }));
    expect(field().value.slice(field().selectionStart, field().selectionEnd)).toBe('[link]');
    expect(send()).toBeDisabled();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(s.sent('/api/comments/reply')).toHaveLength(0);
    field().setSelectionRange(0, 0);
    await user.click(screen.getByRole('button', { name: 'Fill in [link] first' }));
    await user.keyboard('alpenrad.example');
    expect(field()).toHaveValue('Choose a date here: alpenrad.example');
    expect(send()).toBeEnabled();
  });

  it('S-1.4, S-1.5: a link goes in as saved; a text that is too long goes in and says by how much', async () => {
    const user = userEvent.setup();
    mount(withTexts({ items: [comment('Ida', 'Price?', 60, { lane: 'bluesky', platform: 'bluesky' })], texts: [{ ...TEXTS[3] }, { id: 'long', name: 'Warranty', text: 'x'.repeat(312), by: 'owner' }] }));
    await user.click(await screen.findByRole('button', { name: 'Winter price' }));
    expect(field()).toHaveValue(TEXTS[3].text);
    await user.clear(field());
    await user.click(screen.getByRole('button', { name: 'Warranty' }));
    expect(screen.getByText('12 characters too long for Bluesky')).toBeInTheDocument();
    expect(send()).toBeDisabled();
  });

  it('S-2, S-3, S-3.1: the first one is saved from the answer; a taken name is said there', async () => {
    const user = userEvent.setup();
    mount(withTexts({ texts: [] }));
    await screen.findByRole('textbox');
    expect(screen.queryByRole('button', { name: /All saved texts/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save my answer here' })).toBeNull();
    await user.type(field(), 'We are closed on Monday.');
    await user.click(await screen.findByRole('button', { name: 'Save my answer here' }));
    const save = async () => { await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Save my answer here' })); await user.click(screen.getByRole('button', { name: /^Save$/ })); };
    await save();
    await waitFor(() => expect(s.texts).toHaveLength(1));
    expect(s.texts[0].text).toBe('We are closed on Monday.');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent(/taken|already/i);
  });

  it('S-2.1: search from seven on', async () => {
    const user = userEvent.setup();
    mount(withTexts({ texts: Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `Text ${i}`, text: i === 6 ? 'needle' : 'hay', by: 'owner' })) }));
    await user.click(await screen.findByRole('button', { name: /All saved texts/ }));
    await user.type(await screen.findByRole('searchbox'), 'needle');
    const box = screen.getByRole('dialog');
    expect(within(box).getByText('Text 6')).toBeInTheDocument();
    expect(within(box).queryByText('Text 1')).not.toBeInTheDocument();
  });

  it('S-4: change one in place, delete one with Undo', async () => {
    const user = userEvent.setup();
    mount(withTexts());
    await user.click(await screen.findByRole('button', { name: /All saved texts/ }));
    await user.click(await screen.findByRole('button', { name: 'Change "Opening hours"' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(s.texts.map((x) => x.id)).not.toContain('t1'));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(s.texts.map((x) => x.id)).toContain('t1'));
  });
});

describe('the other states of the page', () => {
  it('F-1.2: off: says what switching on does; one click switches on and looks at once', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ enabled: false, items: [LEA()] }));
    await user.click(await screen.findByRole('button', { name: 'Replies to you' }));
    expect(await screen.findByText('pendpost does not look for replies yet')).toBeInTheDocument();
    expect(screen.getByText(/it looks every 4 hours .* last 14 days. It only reads./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\b0\b/);
    await user.click(screen.getByRole('button', { name: 'Switch on' }));
    await waitFor(() => expect(open()).toBe('lea'));
    expect(s.sent('/api/config')[0].body).toMatchObject({ ifRev: 'r1', set: { posting: { commentWatch: { enabled: true } } } });
    expect(s.sent('/api/comments/inbox/refresh')).toHaveLength(1);
  });

  it('F-1.2: switching on that cannot be stored says so', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ enabled: false }));
    s.fail.config = [409, { code: 'stale', message: 'stale' }];
    await user.click(await screen.findByRole('button', { name: 'Replies to you' }));
    await user.click(await screen.findByRole('button', { name: 'Switch on' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('F-1.4: the first check has not run: can be started now', async () => {
    const user = userEvent.setup();
    mount(fakeReplies({ lastSweep: null }));
    await user.click(await screen.findByRole('button', { name: 'Replies to you' }));
    await user.click(await screen.findByRole('button', { name: 'Check now' }));
    expect((await screen.findAllByText('Nobody waits for you')).length).toBeGreaterThan(0);
  });

  it('F-2, U-5: nobody waits: says so, and when it looks next', async () => {
    mount(fakeReplies({ settled: [{ key: 'k', at: new Date().toISOString(), reason: 'replied', actor: 'owner', answer: 'Yes', item: LEA() }] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Replies to you' }));
    expect((await screen.findAllByText('Nobody waits for you')).length).toBeGreaterThan(0);
    expect(document.body.textContent).toMatch(/ooks again /);
  });

  it('a key of 64 characters is nobody\'s name: it says where the person wrote instead', async () => {
    const key = '8d46'.repeat(16);
    mount(fakeReplies({ items: [comment(key, 'Nice', 60, { lane: 'nostr', platform: 'nostr' })] }));
    await waitFor(() => expect(screen.getAllByText('Someone on Nostr').length).toBeGreaterThan(1));
    expect(document.body.textContent).not.toContain(key);
  });

  it('F-1.3, A-3.1: a network that cannot be read is one line with its fix; LinkedIn a quiet one without', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    mount(three({ sources: { tiktok: { ok: false, reason: 'needs_scope' }, linkedin: { ok: false, reason: 'needs_owner' }, facebook: { ok: true } } }), { onNavigate, place: 'gear' });
    await screen.findByText('Networks without replies');
    expect(document.querySelectorAll('[data-lane-line]')).toHaveLength(1);
    // It is about TikTok, not about the person on show: never inside a conversation.
    expect(document.querySelector('[data-reply-open] [data-lane-line]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'tiktok');
    expect(screen.getByText(/^LinkedIn is missing here\. It does not let pendpost read comments yet\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Look on LinkedIn' })).toHaveAttribute('href', 'https://www.linkedin.com/notifications/');
  });

  it('F-1.3: a project without LinkedIn does not hear about LinkedIn', async () => {
    mount(three({ sources: { facebook: { ok: true } } }));
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    expect(screen.queryByText(/LinkedIn is missing/)).toBeNull();
  });

  it('the list cannot be read: one line and a way to load it again', async () => {
    const user = userEvent.setup();
    const engine = three();
    engine.fail.inbox = true;
    mount(engine);
    expect(await screen.findByRole('alert')).toHaveTextContent('The replies could not be read just now.');
    engine.fail.inbox = false;
    await user.click(screen.getByRole('button', { name: 'Load again' }));
    await screen.findByRole('button', { name: 'Replies to you · 3' });
  });

  it('a number at a post opens that post\'s message that has waited longest', async () => {
    const onArrived = vi.fn();
    mount(three(), { place: 'replies:alp|winter:p2', onPlace: onArrived });
    await waitFor(() => expect(open()).toBe('marco'));
    expect(onArrived).toHaveBeenCalled();
    // The cursor follows one effect after the message is on show.
    await waitFor(() => expect(field()).toHaveFocus());
  });

  it('the post opens from its card, in its own project', async () => {
    const user = userEvent.setup();
    const onOpenPost = vi.fn();
    mount(three(), { onOpenPost });
    await user.click(await screen.findByRole('button', { name: 'New Year opening hours' }));
    expect(onOpenPost).toHaveBeenCalledWith({ campaign: 'winter', id: 'p1', clientId: 'alp' });
  });

  it('on a phone the list shows first and one conversation fills the page; an answer does not open the keyboard', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    const user = userEvent.setup();
    mount(three());
    await screen.findByRole('button', { name: 'Replies to you · 3' });
    expect(order()).toEqual(['lea', 'rev', 'marco']);
    expect(open()).toBeUndefined();
    await user.click(document.querySelector('[data-reply="marco"]'));
    expect(open()).toBe('marco');
    expect(order()).toEqual([]);
    expect(field()).not.toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(order()).toEqual(['lea', 'rev', 'marco']);
  });

  it('German: the same page in Swiss German', async () => {
    mount(three(), {}, 'de-CH');
    expect(await screen.findByRole('button', { name: 'Antworten an dich · 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Senden' })).toBeInTheDocument();
  });
});
