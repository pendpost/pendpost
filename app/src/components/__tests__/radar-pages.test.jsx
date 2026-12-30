import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Radar from '../Radar.jsx';
import AppToast from '../AppToast.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { resetPendingActs, sendAllNow } from '../../lib/pendingActs.js';
import { resetReplyDrafts } from '../../lib/replyDrafts.js';
import { askRows, findRows } from '../../lib/radarList.js';
import { axeClean } from '../../test-utils/axe.js';
import { comment, fakeReplies } from '../../test-utils/fakeReplies.js';

// Radar's two pages (docs/ux/radar-frame.md, "Two tidy pages"). Synthetic people and words only.
let s;
const store = {};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  vi.stubGlobal('localStorage', { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } });
  resetPendingActs();
  resetReplyDrafts();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const iso = (min) => new Date(Date.now() - min * 60_000).toISOString();
const find = (source, externalId, author, text, x = {}) => ({ source, externalId, url: `https://${source}.example/${externalId}`, author, text, ts: iso(200), foundAt: iso(100), matchedQuery: 'q1', intentScore: 70, inboxRank: 1, ...x });
const ANNA = (x) => find('mastodon', 'm1', 'anna@social.example', 'Who knows a bike workshop in Bern?', x);
const GOAT = (x) => find('hackernews', 'h1', 'goat', 'Which wax lasts in winter?', { inboxRank: 2, ...x });
const LEA = () => comment('Lea Brunner', 'Do you still have a place?', 900, { commentId: 'lea' });
const SPAM = () => comment('Coin Club', 'Exclusive bonus for early members', 800, { commentId: 'spam', held: { by: 'spam', why: 'offer' } });
const ASK = (x = {}) => ({ id: 'a1', kind: 'confirm', status: 'open', lane: 'mastodon', signalKey: 'mastodon m9', reasonLine: 'It is about your own product.', finalText: 'It lasts about 300 kilometres.', signal: { author: 'timo@social.example', text: 'Does the wax last?' }, createdAt: iso(20), ...x });
const HEALTH = { ok: true, setup: { agent: { validation: { state: 'live' } } } };
const CAMPAIGNS = [{ id: 'winter', name: 'Winter', posts: [] }];
const engine = ({ items = [LEA()], finds = [ANNA(), GOAT()], asks = [], feed = {}, radar = {}, health = HEALTH, posting = {}, ...x } = {}) => Object.assign(fakeReplies({
  items, posting: { radar: { enabled: true, queries: [{ id: 'q1', label: 'bike workshop Bern' }], engage: { mode: 'live' }, ...radar }, ...posting },
  gets: { '/api/radar': (now) => ({ ok: true, enabled: true, items: now.finds, inbox: { target: 5 }, capabilities: { mastodon: { reply: true }, hackernews: { reply: false, copyDraft: true } }, sources: {}, jobs: [], lastScan: iso(300), ...feed }), '/api/engage/asks': { ok: true, asks }, '/api/pendpost-health': health },
  ...x,
}), { finds });
function mount(e, props = {}, locale = 'en') {
  s = e;
  vi.stubGlobal('fetch', (...a) => s.fetch(...a));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(
    <QueryClientProvider client={qc}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>
      <Radar campaigns={CAMPAIGNS} onNavigate={vi.fn()} onPlace={vi.fn()} {...props} /><AppToast />
    </ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>,
  ) };
}
const rows = () => [...document.querySelectorAll('[data-radar-list] [data-reply]')].map((e) => e.dataset.reply);
const cards = () => [...document.querySelectorAll('[data-reply-open]')].map((e) => e.dataset.replyOpen);
const card = (id) => within([...document.querySelectorAll('[data-reply-open]')].find((e) => e.dataset.replyOpen === id));
const open = () => cards()[0];
const talk = () => card(open());
const field = () => talk().getByRole('textbox');
const tab = (name) => screen.getByRole('button', { name });
const pageNow = () => document.querySelector('[data-radar-page]').dataset.radarPage;
const feed = (...ids) => waitFor(() => expect(cards()).toEqual(ids));
const toReplies = async (user) => { await user.click(await screen.findByRole('button', { name: /^Replies to you/ })); await waitFor(() => expect(rows().length).toBeGreaterThan(0)); };

describe('Discovered', () => {
  it('opens on the people found, what to check first, each a card with both buttons in sight', async () => {
    const { container } = mount(engine({ asks: [ASK()] }));
    await feed('ask a1', 'mastodon m1', 'hackernews h1');
    expect(tab('Discovered · 3')).toHaveAttribute('aria-pressed', 'true');
    expect(tab('Replies to you · 1')).toBeInTheDocument();
    for (const id of cards()) { expect(card(id).getByRole('button', { name: 'Ignore' })).toBeInTheDocument(); expect(card(id).getByRole('textbox')).toBeInTheDocument(); }
    await axeClean(container);
  });

  it('asks once what the project offers, above the cards, and not when it is known', async () => {
    const user = userEvent.setup();
    const onPlace = vi.fn();
    mount(engine({ feed: { factsMissing: true } }), { onPlace });
    await feed('mastodon m1', 'hackernews h1');
    expect(document.querySelectorAll('[data-radar-facts]')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Write it down' }));
    expect(onPlace).toHaveBeenCalledWith('brand');
    cleanup();
    mount(engine({ feed: { factsMissing: false } }));
    await feed('mastodon m1', 'hackernews h1');
    expect(document.querySelector('[data-radar-facts]')).toBeNull();
  });

  it('weak finds and what was answered are folded away; a weak one opens as a card in its place', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [ANNA(), GOAT({ inboxRank: null }), find('mastodon', 'm7', 'rolf@social.example', 'Anything for rust?', { replied: { url: null } })] }));
    await feed('mastodon m1');
    await user.click(screen.getByRole('button', { name: 'More found 1' }));
    await user.click(screen.getByRole('button', { name: /goat.*Which wax/ }));
    await feed('mastodon m1', 'hackernews h1');
    await user.click(screen.getByRole('button', { name: 'Answered or ignored 1' }));
    expect(screen.getByText('rolf@social.example')).toBeInTheDocument();
  });

  it('who was ignored lately stands there with the way back', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [ANNA()], feed: { ignored: [{ at: iso(10), by: 'less', signal: GOAT() }] } }));
    await feed('mastodon m1');
    await user.click(screen.getByRole('button', { name: 'Answered or ignored 1' }));
    await user.click(screen.getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(s.sent('/api/radar/restore')[0].body.signals[0].externalId).toBe('h1'));
  });

  it('the same words of one person on two networks are one card, and go together', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [ANNA(), find('bluesky', 'b1', 'Anna@social.example', 'Who knows a bike workshop  in Bern?', { inboxRank: 2 })] }));
    await feed('mastodon m1');
    expect(talk().getByText('Same words on').textContent).toBe('Same words on Bluesky');
    await user.click(talk().getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(s.sent('/api/radar/triage-bulk')[0].body.ids).toEqual([{ source: 'bluesky', externalId: 'b1' }]));
  });

  it('the same words are not asked for again once one of them was answered', () => {
    const twin = find('bluesky', 'b1', 'anna@social.example', 'Who knows a bike workshop in Bern?');
    const out = findRows([ANNA({ replied: { url: null } }), twin]);
    expect([out.today.length, out.more.length, out.done.length]).toEqual([0, 1, 1]);
  });

  it('whoever the agent asked about and was ignored goes to the ignored ones, not back among the finds', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [ANNA(), GOAT()], asks: [ASK({ signalKey: 'mastodon m1' })] }));
    await feed('ask a1', 'hackernews h1');
    await user.click(card('ask a1').getByRole('button', { name: 'Ignore' }));
    await feed('hackernews h1');
    expect(s.sent('/api/engage/dismiss')).toHaveLength(0);
    act(() => sendAllNow());
    await waitFor(() => expect(s.sent('/api/radar/triage')[0].body).toMatchObject({ source: 'mastodon', externalId: 'm1', feedback: 'less' }));
    expect(s.sent('/api/engage/dismiss')[0].body.askId).toBe('a1');
    const skipped = findRows([ANNA({ decision: { kind: 'skip', reason: 'owner' } })]);
    expect([skipped.today.length, skipped.more.length]).toEqual([0, 1]);
  });

  it('nobody found: one sentence with the time of the next search', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [], feed: { nextScan: { agent: { armed: true, at: iso(-600) } } } }));
    await user.click(await screen.findByRole('button', { name: 'Discovered' }));
    expect(await screen.findByText('Nobody asked today')).toBeInTheDocument();
    expect(cards()).toEqual([]);
  });

  it('a check that takes somebody off does not take his half-written answer with them', async () => {
    const user = userEvent.setup();
    const e = engine({ items: [], finds: [ANNA(), GOAT()] });
    const { qc } = mount(e);
    await feed('mastodon m1', 'hackernews h1');
    await user.type(field(), 'At the station');
    e.finds = [GOAT()];
    await qc.invalidateQueries({ queryKey: ['radar'] });
    await waitFor(() => expect(card('mastodon m1').queryByRole('textbox')).toBeNull());
    expect(card('mastodon m1').getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await user.click(card('mastodon m1').getByRole('button', { name: 'Close' }));
    await feed('hackernews h1');
  });

  it('a line of the agent\'s log leads to the person, also when they are folded away', async () => {
    const onPlace = vi.fn();
    mount(engine({ finds: [ANNA(), GOAT({ inboxRank: null })] }), { place: 'find:hackernews h1', onPlace });
    await feed('mastodon m1', 'hackernews h1');
    expect(onPlace).toHaveBeenCalledWith(null);
  });
});

describe('Replies to you', () => {
  it('with nobody found it opens on the replies, one of them on show', async () => {
    mount(engine({ finds: [] }));
    await waitFor(() => expect(rows()).toEqual(['lea']));
    expect(pageNow()).toBe('replies');
    expect(open()).toBe('lea');
  });

  it('the page he chose stays when a check brings somebody to the other one', async () => {
    const e = engine({ finds: [] });
    const { qc } = mount(e);
    await waitFor(() => expect(rows()).toEqual(['lea']));
    e.finds = [ANNA()];
    await qc.invalidateQueries({ queryKey: ['radar'] });
    expect(await screen.findByRole('button', { name: 'Discovered · 1' })).toBeInTheDocument();
    expect(pageNow()).toBe('replies');
  });

  it('nothing about networks stands on the page; the gear carries a dot for it', async () => {
    const user = userEvent.setup();
    mount(engine({ sources: { x: { ok: false, reason: 'needs_owner' } } }));
    await toReplies(user);
    expect(document.querySelector('[data-lane-line]')).toBeNull();
    expect(document.querySelector('[data-radar-dot]')).toBeInTheDocument();
  });

  it('suspected spam is folded away, never counted, and comes back with one press', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [LEA(), SPAM()], finds: [] }));
    await waitFor(() => expect(rows()).toEqual(['lea']));
    expect(tab('Replies to you · 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Suspected spam 1' }));
    expect(screen.getByText('Advertises a bonus or giveaway')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Not spam' }));
    await waitFor(() => expect(s.sent('/api/comments/inbox/reopen')[0].body.key).toBe('facebook:p1:spam'));
  });

  it('nobody waits: one sentence', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [] }));
    await user.click(await screen.findByRole('button', { name: 'Replies to you' }));
    expect((await screen.findAllByText('Nobody waits for you')).length).toBeGreaterThan(0);
  });

  it('switched off, it says what it would do and switches on with one press; Radar\'s own page stays reachable', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [ANNA()], enabled: false }));
    await feed('mastodon m1');
    await user.click(tab('Replies to you'));
    await user.click(await screen.findByRole('button', { name: 'Switch on' }));
    await waitFor(() => expect(s.sent('/api/config')[0].body.set.posting.commentWatch).toMatchObject({ enabled: true }));
  });

  it('Radar off, replies on: opens on the replies, Discovered offers to switch it on', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [], radar: { enabled: false } }));
    await waitFor(() => expect(rows()).toEqual(['lea']));
    await user.click(tab('Discovered'));
    expect(document.querySelector('[data-radar-start]')).toBeInTheDocument();
    expect(screen.queryByText('Nobody asked today')).toBeNull();
  });

  it('who answered one of our answers waits here, with our words above theirs', async () => {
    mount(engine({ items: [], finds: [ANNA({ authorReplied: { author: 'anna', text: 'Thanks, when?', commentId: 'b1' }, replied: { url: null } })] }));
    await waitFor(() => expect(rows()).toEqual(['mastodon m1']));
    expect(tab('Discovered')).toBeInTheDocument();
    expect(tab('Replies to you · 1')).toBeInTheDocument();
  });
});

describe('both pages', () => {
  it('a search that hit the agent\'s limit is one line, with the time it goes on', async () => {
    mount(engine({ feed: { jobs: [{ id: 'j', scope: 'feed', state: 'failed', reason: 'limit' }], sources: { x: { ok: false, error: 'limit' }, youtube: { ok: false, error: 'limit' } }, nextScan: { agent: { armed: true, at: iso(-600) } } } }));
    const line = await waitFor(() => { const e = document.querySelector('[data-radar-stuck="limit"]'); expect(e).toBeTruthy(); return e; });
    expect(line.textContent).toMatch(/2 networks were not searched to the end\. Your agent has reached its usage limit\. Radar searches again/);
  });

  it('without an agent it offers the one step, and the replies work all the same', async () => {
    const onNavigate = vi.fn();
    mount(engine({ finds: [], health: { ok: true, setup: { agent: { validation: { state: 'unproven' } } } } }), { onNavigate });
    await waitFor(() => expect(rows()).toEqual(['lea']));
    await userEvent.click(await screen.findByRole('button', { name: 'Connect your agent' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'agent');
    expect(open()).toBe('lea');
  });

  it('an account is marked as answered back only until it was answered', () => {
    const back = ANNA({ authorReplied: { author: 'anna', text: 'Thanks, when?', commentId: 'b1' }, replied: { url: null } });
    expect(findRows([back]).back[0].parentId).toBe('b1');
    expect(findRows([{ ...back, authorReplied: { ...back.authorReplied, answered: true } }]).back).toEqual([]);
    expect(findRows([back], { replies: new Set(['mastodon m1']) }).back).toEqual([]);
  });

  it('a login question is about the machine and never stands among people', () => {
    expect(askRows([ASK(), ASK({ id: 'a2', kind: 'login' }), ASK({ id: 'a3', status: 'done' })])).toMatchObject({ checks: [{ commentId: 'ask a1' }], machine: [{ id: 'a2' }] });
  });
});

describe('ignoring', () => {
  it('a reply goes with the X on its row, and the next one opens', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [], items: [LEA(), comment('Marco', 'And then?', 20, { commentId: 'marco', postId: 'p2' })] }));
    await waitFor(() => expect(rows()).toEqual(['lea', 'marco']));
    await user.click(screen.getByRole('button', { name: 'Ignore Lea Brunner' }));
    await waitFor(() => expect(open()).toBe('marco'));
    expect(s.sent('/api/comments/inbox/resolve')[0].body).toMatchObject({ keys: ['facebook:p1:lea'], reason: 'dismissed' });
  });

  it('a find goes with "Ignore", counts as not wanted, and Undo brings it back', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [] }));
    await waitFor(() => expect(open()).toBe('mastodon m1'));
    await user.click(talk().getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(s.sent('/api/radar/triage')[0].body).toMatchObject({ source: 'mastodon', externalId: 'm1', feedback: 'less' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(s.sent('/api/radar/restore')[0].body.signals[0].externalId).toBe('m1'));
  });

  it('"Never show this person again" hides the person at once', async () => {
    const user = userEvent.setup();
    mount(engine({ finds: [] }));
    await waitFor(() => expect(open()).toBe('lea'));
    await user.click(talk().getByRole('button', { name: 'More' }));
    await user.click(await screen.findByText('Never show this person again'));
    await waitFor(() => expect(s.sent('/api/comments/inbox/resolve')[0].body).toMatchObject({ reason: 'dismissed', hidePerson: true }));
  });

  it('a question of the agent is only taken off for good after the Undo has passed', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [], asks: [ASK()] }));
    await waitFor(() => expect(open()).toBe('ask a1'));
    await user.click(talk().getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(cards()).toEqual([]));
    expect(s.calls).toEqual([]);
    sendAllNow();
    await waitFor(() => expect(s.calls.length).toBe(1));
  });
});

describe('answering', () => {
  it('a find with the agent\'s draft: the words stand in the field and go out as they are', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [ANNA({ draft: { text: 'Try the one at the station.', approval: 'pending', campaign: 'winter', postId: 'r1' } })] }));
    await waitFor(() => expect(field()).toHaveValue('Try the one at the station.'));
    expect(talk().getByText('Suggested by your agent. You can change it.')).toBeInTheDocument();
    await user.click(talk().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(s.calls.map((c) => c.path)).toEqual(['/api/plans/winter/posts/r1/approve']));
  });

  it('a find without a draft: what he writes is queued and released in one press', async () => {
    const user = userEvent.setup();
    const e = engine({ items: [], finds: [ANNA()] });
    e.wait = {};
    mount(e);
    await waitFor(() => expect(open()).toBe('mastodon m1'));
    await user.type(field(), 'At the station.');
    await user.click(talk().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(s.sent('/api/radar/reply')[0].body).toMatchObject({ campaign: 'winter', source: 'mastodon', externalId: 'm1', text: 'At the station.' }));
  });

  it('where pendpost cannot send, the button says that it copies and opens the place', async () => {
    const user = userEvent.setup();
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    mount(engine({ items: [], finds: [GOAT()] }));
    await waitFor(() => expect(open()).toBe('hackernews h1'));
    await user.type(field(), 'Paraffin.');
    await user.click(talk().getByRole('button', { name: /^Copy and open / }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith('https://hackernews.example/h1', '_blank', 'noopener'));
    await waitFor(() => expect(s.calls.length).toBe(1));
  });

  it('a check says why the agent asks, and Send lets the answer go', async () => {
    const user = userEvent.setup();
    mount(engine({ items: [], finds: [], asks: [ASK()] }));
    await waitFor(() => expect(field()).toHaveValue('It lasts about 300 kilometres.'));
    expect(document.querySelector('[data-check="confirm"]').textContent).toBe('Your agent asks you first. It is about your own product.');
    await user.click(talk().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(s.calls.length).toBe(1));
    expect(s.calls[0].path).toMatch(/engage/);
  });

  it('an answer whose post has left Radar cannot be sent, only copied or taken off', async () => {
    mount(engine({ items: [], finds: [], asks: [ASK({ gone: true, signal: null })] }));
    await waitFor(() => expect(open()).toBe('ask a1'));
    expect(talk().queryByRole('textbox')).toBeNull();
    expect(talk().queryByRole('button', { name: 'Send' })).toBeNull();
    expect(talk().getByRole('button', { name: 'Copy the answer' })).toBeInTheDocument();
    expect(talk().getByRole('button', { name: 'Ignore' })).toBeInTheDocument();
  });

  it('a number at a post in the Planner opens that post\'s reply', async () => {
    const onPlace = vi.fn();
    mount(engine({ items: [LEA(), comment('Marco', 'And then?', 20, { commentId: 'marco', postId: 'p2' })] }), { place: 'replies:alp|winter:p2', onPlace });
    await waitFor(() => expect(onPlace).toHaveBeenCalledWith(null));
    await waitFor(() => expect(open()).toBe('marco'));
    expect(pageNow()).toBe('replies');
  });
});
