import { render, screen, within, act } from '@testing-library/react';
import { chooseOption } from '../../test-utils/select.js';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import NeedsYouTray from '../NeedsYouTray.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { retryPost, retryToast } from '../../lib/retryPost.js';
import { systemRows } from '../../lib/needsYou.js';
import { groupIssues } from '../../lib/postIssue.js';
import { failureFingerprint } from '../../lib/agentDiagnose.js';
import { setTrayView, getTraySnoozes, unsnoozeTrayLine } from '../../lib/format.js';

// The Needs you failure line, V2 (owner's pick 12.12.2026, docs/ux/failure-explain-pick.html):
// the reason first in bold, the agent's sentence in the grey slot (or "Agent is looking", or the
// post name), one button, the copy glyph and the open chevron; on a phone the sentence goes under
// the reason and the row itself opens the post.

let diagnoseData;
let healthData = null;
let phone = false;
const reschedulePost = vi.fn(() => Promise.resolve({ ok: true }));
const runPublishDue = vi.fn(() => Promise.resolve({ ran: [] }));

vi.mock('../../lib/agentFix.js', async (importOriginal) => ({ ...(await importOriginal()), useAgentFixes: () => ({ data: undefined }) }));
vi.mock('../../lib/agentDiagnose.js', async (importOriginal) => ({ ...(await importOriginal()), useAgentDiagnoses: () => ({ data: diagnoseData }) }));
vi.mock('../../lib/useIsPhone.js', () => ({ useIsPhone: () => phone }));
vi.mock('../../lib/api.js', () => ({
  useActiveClient: () => ({ activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: healthData }),
  setSchedulerRunning: vi.fn(),
  resumeLane: vi.fn(),
  connectPlatform: vi.fn(),
  connectStatus: vi.fn(),
  recheckHealth: vi.fn(),
  agentFixPost: vi.fn(),
  markPosted: vi.fn(),
  deletePost: vi.fn(),
  reschedulePost: (...a) => reschedulePost(...a),
  runPublishDue: (...a) => runPublishDue(...a),
}));

const enotfound = (ts) => ({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: 'getaddrinfo ENOTFOUND api.twitter.com' });
const lastFailure = { lane: 'x', at: '2026-11-29T01:54:00Z', code: 'engine_failure', message: 'getaddrinfo ENOTFOUND api.twitter.com', terminal: true, recovery: null };
const heldX = {
  id: 'x-tip', campaign: 'demo', clientId: 'acme', title: 'Tip of the week', caption: 'Hi', platforms: ['x'], approval: 'approved',
  derivedState: 'publish-failed', scheduledAt: '2026-11-28T22:29:00Z',
  attempts: ['2026-11-28T22:29:00Z', '2026-11-29T01:54:00Z'].map(enotfound),
  publishHold: { at: lastFailure.at, lane: 'x', code: 'engine_failure', message: lastFailure.message },
  lastFailure,
};
const nextAt = new Date(Date.now() + 5 * 3_600_000).toISOString();
const ytFailure = { lane: 'youtube', at: '2026-12-11T09:00:00Z', code: 'engine_failure', message: 'YouTube upload: HTTP 400 uploadLimitExceeded', terminal: false, recovery: null };
const ytFailed = {
  id: 'yt-short', campaign: 'demo', clientId: 'acme', title: 'Short one', caption: 'Hi', platforms: ['youtube'], approval: 'approved',
  derivedState: 'waiting-due', scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
  publishRetry: { lane: 'youtube', action: 'publish', kind: 'uploadLimit', firstAt: ytFailure.at, attempts: 1, nextAt },
  lastFailure: ytFailure,
};

const en = makeT('en');
// A video YouTube refused on its daily limit, parked before its slot (n days ahead).
const heldYt = (n) => ({
  ...ytFailed, id: `yt${n}`, title: `Video ${n}`, derivedState: 'publish-failed', publishRetry: null,
  scheduledAt: new Date(Date.now() + n * 86_400_000).toISOString(),
  publishHold: { at: ytFailure.at, lane: 'youtube', code: ytFailure.code, message: ytFailure.message },
  lastFailure: { ...ytFailure, terminal: true },
});
const overdue = (post) => ({ code: 'blocker.overdueUnpublished', params: { campaign: post.campaign, postId: post.id, reason: post.lastFailure.message } });
const atRisk = (post, count = 12) => ({ code: 'blocker.laneAtRisk', params: { platform: post.platforms[0], campaign: post.campaign, postId: post.id, count, reason: post.lastFailure.message, code: post.lastFailure.code, at: post.lastFailure.at } });
const done = (post, action, extra = {}) => ({ diagnoses: [{ campaign: post.campaign, postId: post.id, clientId: 'acme', fingerprint: failureFingerprint(post.lastFailure), state: 'done', verdict: 'The Mac had no network all night; try again now.', action, finishedAt: '2026-11-29T05:28:00Z', ...extra }] });
const running = (post) => ({ running: true, diagnoses: [{ campaign: post.campaign, postId: post.id, clientId: 'acme', fingerprint: failureFingerprint(post.lastFailure), state: 'running' }] });

let handlers;
function renderTray(blockers, posts) {
  const system = systemRows({ blockerCodes: blockers }, { posts, activeClientId: 'acme' });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <NeedsYouTray groups={[]} system={system} posts={posts} setupReady {...handlers} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const line = () => document.querySelector('[data-tray-line]');

beforeEach(() => {
  diagnoseData = undefined;
  healthData = null;
  phone = false;
  reschedulePost.mockClear();
  runPublishDue.mockClear();
  handlers = { onOpenPost: vi.fn(), onEdit: vi.fn(), onNavigate: vi.fn(), onReview: vi.fn() };
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
});
afterEach(() => {
  act(() => setTrayView(null));
  Object.keys(getTraySnoozes()).forEach(unsnoozeTrayLine);
});

describe('agent states', () => {
  it('none: bold reason, the post name in the grey slot, the class fix, the copy glyph, and the whole line opens the post', async () => {
    const user = userEvent.setup();
    renderTray([overdue(heldX)], [heldX]);
    const l = line();
    expect(l).toHaveAttribute('data-agent', 'none');
    expect(l.querySelector('[data-line-reason]').textContent).toMatch(/^X: not sent, this (Mac|computer) was offline /);
    expect(l.querySelector('[data-line-slot]').textContent).toBe('Tip of the week');
    expect(within(l).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(l).getByRole('button', { name: /copy prompt/i })).toBeInTheDocument();
    await user.click(l.querySelector('[data-open-post]'));
    expect(handlers.onOpenPost).toHaveBeenCalledWith(heldX);
  });

  it('running: "Agent is looking" in the grey slot, the class fix stays', () => {
    diagnoseData = running(heldX);
    renderTray([overdue(heldX)], [heldX]);
    expect(line()).toHaveAttribute('data-agent', 'running');
    expect(line().querySelector('[data-line-slot]').textContent).toBe('Agent is looking');
    expect(within(line()).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('done: the verdict takes the post name\'s place (name to the hover title), the agent\'s action is the button', () => {
    diagnoseData = done(heldX, { type: 'reconnect' });
    renderTray([overdue(heldX)], [heldX]);
    const l = line();
    expect(l).toHaveAttribute('data-agent', 'done');
    expect(l.querySelector('[data-line-slot]').textContent).toBe('The Mac had no network all night; try again now.');
    expect(l.querySelector('[title]').getAttribute('title')).toBe('Tip of the week');
    expect(within(l).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(l).getByRole('button', { name: /reconnect/i })).toBeInTheDocument();
  });

  it('an agent record for an older failure is ignored', () => {
    diagnoseData = done(heldX, { type: 'reconnect' }, { fingerprint: 'x|engine_failure|2020-01-01T00:00:00Z' });
    renderTray([overdue(heldX)], [heldX]);
    expect(line()).toHaveAttribute('data-agent', 'none');
  });
});

describe('the button never wears the agent\'s own label', () => {
  it('discard labelled "Try again" by the agent leaves only the line, which opens the post; it never retries or deletes', async () => {
    const user = userEvent.setup();
    diagnoseData = done(heldX, { type: 'discard', label: 'Try again' });
    renderTray([overdue(heldX)], [heldX]);
    const l = line();
    expect(within(l).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.click(within(l).getByRole('button', { name: 'Open post' }));
    expect(handlers.onOpenPost).toHaveBeenCalledWith(heldX);
    expect(reschedulePost).not.toHaveBeenCalled();
  });
});

describe('classes', () => {
  it('retry: Try again reschedules to the same slot and fires a past slot at once', async () => {
    const user = userEvent.setup();
    renderTray([overdue(heldX)], [heldX]);
    await user.click(within(line()).getByRole('button', { name: 'Try again' }));
    expect(reschedulePost).toHaveBeenCalledWith('demo', 'x-tip', heldX.scheduledAt, false, 'acme');
    expect(runPublishDue).toHaveBeenCalledWith({ campaign: 'demo', postId: 'x-tip', clientId: 'acme' });
  });

  it('Try again says what happened, never that pendpost tries on its own', async () => {
    const day = 86_400_000;
    const slot = new Date(Date.now() + 9 * day).toISOString();
    const post = { ...heldYt(1), scheduledAt: slot };
    const ran = (row) => runPublishDue.mockResolvedValueOnce({ ran: row ? [{ postId: post.id, lane: 'youtube', ...row }] : [] });
    ran({ ok: true });
    expect(await retryPost(post)).toMatchObject({ kind: 'uploaded', lane: 'youtube' });
    ran({ ok: false, errorCode: 'upload_paced', cap: 6, retryAt: new Date(Date.now() + day).toISOString() });
    const paced = await retryPost(post);
    expect(paced.kind).toBe('paced');
    expect(retryToast(paced, en).text).toMatch(/^Today's YouTube uploads are used up\. This one uploads tomorrow .* and still goes live /);
    expect(retryToast({ ...paced, retryAt: new Date(Date.now() + 10 * day).toISOString() }, en).text).not.toMatch(/still goes live/);
    ran({ ok: false, errorCode: 'engine_failure', errorMessage: 'HTTP 503' });
    expect(retryToast(await retryPost(post), en).kind).toBe('error');
    ran(null);
    expect((await retryPost(post)).kind).toBe('planned');
    runPublishDue.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'in_flight' }));
    expect((await retryPost(post)).kind).toBe('queued');
  });

  it('posts held on one cause fold into one line; Try all again releases each, one failure stops none', async () => {
    const user = userEvent.setup();
    const posts = [heldYt(3), heldYt(1), heldYt(2)];
    const held = (p) => ({ code: 'blocker.publishHeld', params: { campaign: p.campaign, postId: p.id, platform: 'youtube', reason: p.lastFailure.message } });
    renderTray(posts.map(held), posts);
    expect(document.querySelectorAll('[data-tray-line]')).toHaveLength(1);
    expect(line().querySelector('[data-line-reason]').textContent).toBe('YouTube: daily upload limit used up, 3 posts wait');
    expect(document.querySelector('[data-needs-you-mark]').textContent).toBe('1');
    await user.click(line().querySelector('[data-open-post]'));
    expect(handlers.onOpenPost.mock.calls[0][1].map((p) => p.id)).toEqual(['yt1', 'yt2', 'yt3']);
    reschedulePost.mockRejectedValueOnce(new Error('nope'));
    await user.click(within(line()).getByRole('button', { name: 'Try all again' }));
    expect(reschedulePost.mock.calls.map((c) => c[1])).toEqual(['yt1', 'yt2', 'yt3']);
  });

  it('a lone held post keeps its own line', () => {
    const p = heldYt(1);
    renderTray([{ code: 'blocker.publishHeld', params: { campaign: 'demo', postId: 'yt1', platform: 'youtube', reason: '' } }], [p]);
    expect(within(line()).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('wait: the at-risk row says when it retries and offers Try now, with the at-risk count in the reason', () => {
    renderTray([atRisk(ytFailed)], [ytFailed]);
    const l = line();
    expect(l).toHaveAttribute('data-line-class', 'wait');
    expect(l.querySelector('[data-line-reason]').textContent).toMatch(/^YouTube: daily upload limit used up, 12 posts wait, tries again /);
    expect(l.textContent).not.toMatch(/upcoming at risk/);
    // The reason names the retry time, so the clock does not repeat it (round 3).
    expect(l.querySelector('[data-retries]')).toBeNull();
    expect(within(l).getByRole('button', { name: 'Try now' })).toBeInTheDocument();
  });

  it('wait answered: Keep the plan puts the line away until the retry time, with an Undo', async () => {
    const user = userEvent.setup();
    diagnoseData = done(ytFailed, { type: 'wait' });
    renderTray([atRisk(ytFailed)], [ytFailed]);
    await user.click(within(line()).getByRole('button', { name: 'Keep the plan' }));
    expect(getTraySnoozes()['risk:youtube']).toMatchObject({ until: nextAt, fingerprint: failureFingerprint(ytFailure) });
  });

  it('reconnect: the engine\'s recovery shows Reconnect', () => {
    // A post with its own fix sits in its group; the lane's at-risk line still names it.
    const post = { ...heldX, lastFailure: { ...lastFailure, message: 'token expired', recovery: 'reconnect' } };
    renderTray([atRisk(post, 2)], [post]);
    expect(line()).toHaveAttribute('data-line-class', 'reconnect');
    expect(within(line()).getByRole('button', { name: /reconnect/i })).toBeInTheDocument();
  });

  it('content: Open in editor calls onEdit with the post', async () => {
    const user = userEvent.setup();
    const post = { ...heldX, lastFailure: { ...lastFailure, message: 'caption too long', recovery: 'edit' } };
    renderTray([atRisk(post, 2)], [post]);
    expect(line()).toHaveAttribute('data-line-class', 'content');
    await user.click(within(line()).getByRole('button', { name: /editor/i }));
    expect(handlers.onEdit).toHaveBeenCalledWith(post);
  });

  it('unknown: Copy prompt is the button and the glyph is hidden until the agent answers', () => {
    const post = { ...heldX, lastFailure: { ...lastFailure, message: 'X media upload: HTTP 400' } };
    renderTray([overdue(post)], [post]);
    const l = line();
    expect(l).toHaveAttribute('data-line-class', 'unknown');
    expect(l.querySelector('[data-line-reason]').textContent).toBe('X refused it: HTTP 400 with no reason given');
    const copies = within(l).getAllByRole('button', { name: /copy prompt/i });
    expect(copies).toHaveLength(1);
    expect(copies[0].textContent).toMatch(/copy prompt/i);
  });

  it('a post held before its slot gets a line', () => {
    const post = { ...heldX, scheduledAt: '2099-01-01T10:00:00Z' };
    renderTray([{ code: 'blocker.publishHeld', params: { campaign: 'demo', postId: 'x-tip', platform: 'x', reason: lastFailure.message } }], [post]);
    expect(line()).toHaveAttribute('data-tray-line', 'post:demo/x-tip');
    expect(line().querySelector('[data-line-reason]').textContent).toMatch(/^X: not sent/);
  });
});

describe('phone layout', () => {
  it('reason and button on line 1, the agent\'s sentence under it, no copy glyph, the line opens the post', async () => {
    const user = userEvent.setup();
    phone = true;
    diagnoseData = done(heldX, { type: 'try_again' });
    renderTray([overdue(heldX)], [heldX]);
    const l = line();
    expect(l.querySelector('[data-agent-sentence]').textContent).toMatch(/no network all night/);
    expect(within(l).queryByRole('button', { name: /copy prompt/i })).toBeNull();
    expect(within(l).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    await user.click(l.querySelector('[data-open-post]'));
    expect(handlers.onOpenPost).toHaveBeenCalledWith(heldX);
  });

  it('reads the short reason, keeps the full one in the title, and the robot is brand teal', () => {
    phone = true;
    diagnoseData = done(ytFailed, { type: 'wait' });
    renderTray([atRisk(ytFailed)], [ytFailed]);
    const l = line();
    expect(l.querySelector('[data-line-reason]').textContent).toBe('YouTube daily upload limit used up');
    expect(l.querySelector('[data-open-post]').getAttribute('title')).toMatch(/^YouTube: daily upload limit used up, 12 posts wait, tries again /);
    expect(l.querySelector('[data-agent-sentence] span').className).toContain('text-brand');
  });
});

describe('round 3 of the side-by-side', () => {
  it('a ride-out whose reason does not name the time keeps the retries clock', () => {
    const net = { ...ytFailed, id: 'x-net', platforms: ['x'], publishRetry: { lane: 'x', action: 'publish', kind: 'transient', firstAt: ytFailure.at, attempts: 1, nextAt }, lastFailure: { lane: 'x', at: ytFailure.at, code: 'engine_failure', message: 'X publish: HTTP 503 Service Unavailable', terminal: false, recovery: null } };
    renderTray([atRisk(net)], [net]);
    expect(line().querySelector('[data-retries]').textContent).toMatch(/^retries /);
  });

  it('every line stands equally tall, with or without the copy glyph', () => {
    const post = { ...heldX, lastFailure: { ...lastFailure, message: 'X media upload: HTTP 400' } };
    renderTray([overdue(post)], [post]);
    expect(line().querySelector('[data-line-actions]').parentElement.className).toContain('min-h-12');
  });
});

describe('round 2 of the side-by-side', () => {
  it('while the agent looks, the retries clock steps back when the reason names the time', () => {
    diagnoseData = running(ytFailed);
    renderTray([atRisk(ytFailed)], [ytFailed]);
    expect(line().querySelector('[data-retries]')).toBeNull();
  });

  it('an unexplained refusal: the button says "Copy prompt", the whole sentence is its name', () => {
    const post = { ...heldX, lastFailure: { ...lastFailure, message: 'X media upload: HTTP 400' } };
    renderTray([overdue(post)], [post]);
    const b = within(line()).getByRole('button', { name: 'Copy prompt for your agent' });
    expect(b.textContent).toBe('Copy prompt');
    expect(b.getAttribute('title')).toBe('Copy prompt for your agent');
  });

  it('the gear keeps its labels on one line and "All settings" wears the brand teal', async () => {
    const user = userEvent.setup();
    diagnoseData = done(heldX, { type: 'try_again' });
    renderTray([overdue(heldX)], [heldX]);
    await user.click(screen.getByRole('button', { name: 'Your view of this list' }));
    const menu = document.querySelector('[data-tray-gear-menu]');
    expect(within(menu).getByText("Agent's sentence").className).toContain('whitespace-nowrap');
    expect(within(menu).getByRole('button', { name: 'All settings' }).className).toContain('text-brand');
  });
});

describe('the tray gear', () => {
  it('opens below the cog and switches placement and the glyph live', async () => {
    const user = userEvent.setup();
    diagnoseData = done(heldX, { type: 'try_again' });
    renderTray([overdue(heldX)], [heldX]);
    await user.click(screen.getByRole('button', { name: 'Your view of this list' }));
    const menu = document.querySelector('[data-tray-gear-menu]');
    expect(menu.getAttribute('data-side')).toBe('bottom');
    await chooseOption(user, menu.querySelector('[data-gear-placement]'), 'line');
    expect(line().querySelector('[data-line-slot]').textContent).toBe('Tip of the week');
    expect(line().querySelector('[data-agent-sentence]')).not.toBeNull();
    await chooseOption(user, menu.querySelector('[data-gear-placement]'), 'chip');
    expect(line().querySelector('[data-agent-sentence]')).toBeNull();
    // A click outside closes the menu (the chip here); the choice stays.
    await user.click(line().querySelector('[data-agent-chip]'));
    expect(line().querySelector('[data-agent-sentence]')).not.toBeNull();
    expect(document.querySelector('[data-tray-gear-menu]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Your view of this list' }));
    const again = document.querySelector('[data-tray-gear-menu]');
    await chooseOption(user, again.querySelector('[data-gear-glyph]'), 'hidden');
    expect(within(line()).queryByRole('button', { name: /copy prompt/i })).toBeNull();
    await user.click(within(again).getByRole('button', { name: 'Back to default' }));
    expect(line().querySelector('[data-line-slot]').textContent).toMatch(/no network all night/);
    expect(within(line()).getByRole('button', { name: /copy prompt/i })).toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: 'All settings' }));
    expect(handlers.onNavigate).toHaveBeenCalledWith('settings', 'agent');
  });
});

// Rows 3 to 5 of the pick: a cause group whose posts failed reads as the same V2 line, the
// newest failure's reason with the count, the agent's sentence, the group's own fix.
describe('cause groups as V2 lines', () => {
  const setup = { ready: true, platforms: [{ platform: 'linkedin', status: 'connected', validation: { state: 'live' } }, { platform: 'x', status: 'connected', validation: { state: 'live' } }, { platform: 'telegram', status: 'incomplete' }] };
  const liPost = (id, at) => ({
    id, campaign: 'demo', clientId: 'acme', title: `Year-end ${id}`, caption: 'Hi', platforms: ['linkedin'], approval: 'approved', derivedState: 'publish-failed', scheduledAt: at,
    lastFailure: { lane: 'linkedin', at, code: 'engine_failure', message: 'POST /rest/posts: HTTP 401 - REVOKED_ACCESS_TOKEN', terminal: true, recovery: 'reconnect' },
  });
  const xLong = {
    id: 'x-thread-3', campaign: 'demo', clientId: 'acme', title: 'VAT 2027, part 3 of 5', caption: 'Hi', platforms: ['x'], approval: 'approved', derivedState: 'publish-failed', scheduledAt: '2026-12-11T09:00:00Z',
    lastFailure: { lane: 'x', at: '2026-12-11T09:00:00Z', code: 'invalid_input', message: 'tweet is 311 chars as X counts them (URLs 23, emoji 2) - X caps posts at 280 without a subscription that includes long posts. Shorten the caption or split it into a thread.', terminal: true, recovery: 'edit' },
  };
  const tgBlocked = { id: 'tg1', campaign: 'demo', clientId: 'acme', title: 'Telegram teaser', caption: 'Soon', platforms: ['telegram'], approval: 'approved', derivedState: 'waiting-due', scheduledAt: '2099-01-01T10:00:00Z' };
  function renderGroups(posts, extra = {}) {
    const groups = groupIssues(posts, setup);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="en">
          <TooltipProvider>
            <ConfirmProvider>
              <NeedsYouTray groups={groups} system={[]} posts={posts} setupReady activeClientId="acme" {...handlers} {...extra} />
            </ConfirmProvider>
          </TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
  }
  const lis = [liPost('li-1', '2026-12-09T07:00:00Z'), liPost('li-2', '2026-12-09T07:30:00Z'), liPost('li-3', '2026-12-09T08:00:00Z')];

  it('a reconnect group of 3: the reason with the date and count, the agent\'s verdict, Reconnect', () => {
    diagnoseData = { diagnoses: [{ campaign: 'demo', postId: 'li-3', clientId: 'acme', fingerprint: failureFingerprint(lis[2].lastFailure), state: 'done', verdict: 'The LinkedIn token ran out on 09.12; only you can sign in.', action: { type: 'reconnect', label: 'Delete all' } }] };
    renderGroups(lis);
    const l = line();
    expect(l.querySelector('[data-line-reason]').textContent).toMatch(/^LinkedIn: the sign-in expired \S+, 3 posts wait$/);
    expect(l.querySelector('[data-line-slot]').textContent).toBe('The LinkedIn token ran out on 09.12; only you can sign in.');
    expect(within(l).getByRole('button', { name: /reconnect/i })).toBeInTheDocument();
    expect(within(l).queryByRole('button', { name: /Delete all/ })).toBeNull();
  });

  it('without an agent: the newest failing post\'s title in the grey slot and the group\'s own fix', () => {
    renderGroups(lis);
    const l = line();
    expect(l).toHaveAttribute('data-agent', 'none');
    expect(l.querySelector('[data-line-slot]').textContent).toBe('Year-end li-3');
    expect(within(l).getByRole('button', { name: /reconnect/i })).toBeInTheDocument();
  });

  it('an edit group: the character count reason and the agent\'s Fix with agent', () => {
    healthData = { setup: { agent: { connected: true, validation: { state: 'live' } } } };
    diagnoseData = { diagnoses: [{ campaign: 'demo', postId: 'x-thread-3', clientId: 'acme', fingerprint: failureFingerprint(xLong.lastFailure), state: 'done', verdict: 'Shortened to 274 characters by moving the link to the reply.', action: { type: 'fix_with_agent' } }] };
    renderGroups([xLong]);
    const l = line();
    expect(l.querySelector('[data-line-reason]').textContent).toBe('X: 311 characters, X takes 280 on this account');
    expect(l.querySelector('[data-line-slot]').textContent).toMatch(/^Shortened to 274/);
    expect(within(l).getByRole('button', { name: /fix with agent/i })).toBeInTheDocument();
  });

  it('a running look shows "Agent is looking" for the group', () => {
    diagnoseData = { running: true, diagnoses: [{ campaign: 'demo', postId: 'li-2', clientId: 'acme', fingerprint: failureFingerprint(lis[1].lastFailure), state: 'running' }] };
    renderGroups(lis);
    expect(line().querySelector('[data-line-slot]').textContent).toBe('Agent is looking');
  });

  it('a blocked group before any failure stays as it is', () => {
    renderGroups([tgBlocked]);
    expect(document.querySelector('[data-tray-line]')).toBeNull();
    expect(screen.getByText('Telegram not connected')).toBeInTheDocument();
  });

  it('another project\'s failing group still nests under its project line, without the chip', async () => {
    const user = userEvent.setup();
    const other = lis.map((p) => ({ ...p, clientId: 'beta', clientName: 'Beta' }));
    renderGroups([xLong, ...other]);
    expect(screen.queryByText(/sign-in expired/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show Beta' }));
    const nested = [...document.querySelectorAll('[data-tray-line]')].find((n) => /sign-in expired/.test(n.textContent));
    expect(nested.querySelector('[data-line-actions]').parentElement.className).toContain('pl-7');
    expect(nested.textContent).not.toMatch(/Beta/);
  });

  it('all projects in view: the failing group keeps its project chip', () => {
    const other = lis.map((p) => ({ ...p, clientId: 'beta', clientName: 'Beta' }));
    renderGroups(other, { allClients: true });
    expect(line().textContent).toMatch(/Beta/);
  });
});

describe('the glyph of a post line', () => {
  it('shows the network the sentence names, not the first network of the post', () => {
    const glyphOf = (post) => {
      const { unmount } = renderTray([overdue(post)], [post]);
      const svg = line().querySelector('svg').outerHTML;
      unmount();
      return svg;
    };
    const failure = { ...lastFailure, lane: 'linkedin', code: 'late_held', message: 'late' };
    const both = { ...heldX, platforms: ['x', 'linkedin'], lastFailure: failure, publishHold: { ...heldX.publishHold, lane: 'linkedin' } };
    expect(glyphOf(both)).toBe(glyphOf({ ...both, platforms: ['linkedin'] }));
    expect(glyphOf(both)).not.toBe(glyphOf(heldX));
  });
});
