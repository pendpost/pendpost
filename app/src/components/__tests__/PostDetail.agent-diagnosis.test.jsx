import { render, screen, within, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { failureFingerprint } from '../../lib/agentDiagnose.js';
import { getTraySnoozes, unsnoozeTrayLine } from '../../lib/format.js';

// The agent's first look inside the post detail's failure banner (owner's pick 12.12.2026,
// docs/ux/failure-explain-pick.html). The deterministic block stays; under it: answered ->
// "Agent, <time>", the verdict and cause, the agent's action and "Ask agent again"; looking ->
// "Agent is looking"; none -> nothing extra. A post riding out YouTube's daily upload limit gets
// a neutral wait banner with Try now.

let diagnoseData;
const agentDiagnosePost = vi.fn(() => Promise.resolve({ ok: true, state: 'running' }));
const reschedulePost = vi.fn(() => Promise.resolve({ ok: true }));
const runPublishDue = vi.fn(() => Promise.resolve({ ran: [] }));

vi.mock('../../lib/agentDiagnose.js', async (importOriginal) => ({ ...(await importOriginal()), useAgentDiagnoses: () => ({ data: diagnoseData }) }));
vi.mock('../../lib/api.js', () => ({
  useInsights: () => ({ data: undefined }),
  useActiveClient: () => ({ activeClient: { id: 'acme', displayName: 'Acme' }, activeClientId: 'acme' }),
  usePendpostHealth: () => ({ data: { setup: { platforms: [] } } }),
  useConfig: () => ({ data: null }),
  useAccounts: () => ({ data: { meta: { paused: false } } }),
  usePlatformValidate: () => ({ data: undefined }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePresubmitCheck: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useAssets: () => ({ data: { dir: 'data/media', assets: [] } }),
  approvePost: vi.fn(),
  rejectPost: vi.fn(),
  runPublishDue: (...a) => runPublishDue(...a),
  deletePost: vi.fn(),
  unschedulePost: vi.fn(),
  reschedulePost: (...a) => reschedulePost(...a),
  markPosted: vi.fn(() => Promise.resolve({ ok: true })),
  verifyPost: vi.fn(),
  setCoverFrame: vi.fn(),
  uploadCover: vi.fn(),
  clearCover: vi.fn(),
  updatePost: vi.fn(),
  editPublished: vi.fn(),
  discordScheduleEvent: vi.fn(),
  mastodonPin: vi.fn(),
  resumeLane: vi.fn(),
  recheckHealth: vi.fn(() => Promise.resolve({ ok: true })),
  agentFixPost: vi.fn(),
  agentDiagnosePost: (...a) => agentDiagnosePost(...a),
}));

const NET = 'getaddrinfo ENOTFOUND api.twitter.com';
const xFailure = { lane: 'x', at: '2026-11-29T01:54:00Z', code: 'engine_failure', message: NET, terminal: true, recovery: null, halted: false, haltCode: null };
const base = {
  campaign: 'demo', clientId: 'acme', caption: 'Hi', approval: 'approved', status: 'planned', type: 'text', rev: 2,
  executionMode: 'fully-scheduled', image: null, ids: {}, cover: null, publishedVia: null, externalUrl: null, verify: null,
  media: { file: null, exists: false, bytes: 0, url: null, cover: null, path: null },
};
const heldX = {
  ...base, id: 'x-tip', platforms: ['x'], derivedState: 'publish-failed', scheduledAt: '2026-11-28T22:29:00Z',
  publishHold: { at: xFailure.at, lane: 'x', code: 'engine_failure', message: NET },
  attempts: [{ ts: xFailure.at, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: NET }],
  lastFailure: xFailure,
};
const rec = (post, extra) => ({ diagnoses: [{ campaign: post.campaign, postId: post.id, clientId: 'acme', fingerprint: failureFingerprint(post.lastFailure), ...extra }] });

function renderDetail(post) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <PostDetail post={post} onClose={() => {}} onEdit={vi.fn()} onNavigate={vi.fn()} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const banner = () => document.querySelector('[data-failure-banner]');

beforeEach(() => {
  diagnoseData = undefined;
  agentDiagnosePost.mockClear();
  reschedulePost.mockClear();
  runPublishDue.mockClear();
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, running: false, fixes: [] }) })));
});

describe('the failure banner\'s agent block', () => {
  it('none: the deterministic block alone, with the copy glyph', () => {
    renderDetail(heldX);
    expect(banner()).toBeTruthy();
    expect(banner().querySelector('[data-agent-block]')).toBeNull();
    expect(within(banner()).getByRole('button', { name: 'Copy prompt for your agent' })).toBeInTheDocument();
  });

  it('looking: "Agent is looking" under the deterministic block, the copy glyph stays', () => {
    diagnoseData = rec(heldX, { state: 'running' });
    renderDetail(heldX);
    const block = banner().querySelector('[data-agent-block="running"]');
    expect(block.textContent).toBe('Agent is looking');
    expect(within(banner()).getByRole('button', { name: 'Copy prompt for your agent' })).toBeInTheDocument();
  });

  it('answered: time, verdict, cause, the agent\'s action; Ask agent again calls the POST route', async () => {
    diagnoseData = rec(heldX, { state: 'done', verdict: 'The Mac was offline all night.', cause: 'No name lookup for api.twitter.com between 23:29 and 02:54.', action: { type: 'try_again', label: 'Delete it' }, finishedAt: '2026-11-29T05:28:00Z' });
    renderDetail(heldX);
    const block = banner().querySelector('[data-agent-block="done"]');
    expect(block.textContent).toMatch(/^Agent, /);
    expect(within(block).getByText('The Mac was offline all night.')).toBeInTheDocument();
    expect(within(block).getByText(/No name lookup/)).toBeInTheDocument();
    // try_again is what the footer already offers: one door, no second Try again in the block
    // (round 3), and never the agent's own label.
    expect(within(block).queryByRole('button', { name: /Try again/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Clear the block and publish/ }).length).toBeGreaterThan(0);
    expect(within(block).queryByRole('button', { name: /Delete it/ })).toBeNull();
    // Answered and not unknown: the copy glyph steps back.
    expect(within(banner()).queryByRole('button', { name: 'Copy prompt for your agent' })).toBeNull();
    await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Ask agent again' })); });
    expect(agentDiagnosePost).toHaveBeenCalledWith('demo', 'x-tip', 'acme');
  });

  it('Ask agent again says so when the agent is busy', async () => {
    agentDiagnosePost.mockRejectedValueOnce(Object.assign(new Error('HTTP 409'), { code: 'agent_busy' }));
    diagnoseData = rec(heldX, { state: 'done', verdict: 'v', action: { type: 'none' } });
    renderDetail(heldX);
    const block = banner().querySelector('[data-agent-block="done"]');
    await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Ask agent again' })); });
    expect(within(block).getByText(/busy with another post/)).toBeInTheDocument();
  });

  it('discard opens nothing and deletes nothing: no button for it in the post', () => {
    diagnoseData = rec(heldX, { state: 'done', verdict: 'v', action: { type: 'discard', label: 'Try again' } });
    renderDetail(heldX);
    const block = banner().querySelector('[data-agent-block="done"]');
    expect(within(block).queryByRole('button', { name: /Try again|Delete|Discard/ })).toBeNull();
    expect(within(block).getByRole('button', { name: 'Ask agent again' })).toBeInTheDocument();
  });

  it('a YouTube post held before its slot shows the banner (D2)', () => {
    const yt = { ...heldX, id: 'yt-early', platforms: ['youtube'], scheduledAt: '2099-01-01T10:00:00Z', publishHold: { at: '2026-12-11T09:00:00Z', lane: 'youtube', code: 'engine_failure', message: 'YouTube upload: HTTP 403 forbidden' }, attempts: [], lastFailure: { ...xFailure, lane: 'youtube', at: '2026-12-11T09:00:00Z', message: 'YouTube upload: HTTP 403 forbidden' } };
    renderDetail(yt);
    expect(banner()).toBeTruthy();
    expect(banner().textContent).toMatch(/YouTube/);
  });
});

describe('round 3: the held banner', () => {
  it('leads with the tray\'s reason, then attempts, the held line, then the tinted agent block without a second Try again', () => {
    const tries = ['2026-11-28T22:29:00Z', '2026-11-29T01:54:00Z'];
    const post = { ...heldX, attempts: tries.map((ts) => ({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: NET })) };
    diagnoseData = rec(post, { state: 'done', verdict: 'The Mac was offline all night.', action: { type: 'try_again' } });
    renderDetail(post);
    const b = banner();
    expect(b.querySelector('[data-failure-why]').textContent).toMatch(/^Not sent, this (Mac|computer) was offline .+\.$/);
    const text = b.textContent;
    const held = text.indexOf('stopped trying');
    expect(held).toBeGreaterThan(text.indexOf('not sent'));
    expect(held).toBeLessThan(text.indexOf('The Mac was offline all night.'));
    const block = b.querySelector('[data-agent-block="done"]');
    expect(block.parentElement.className).toContain('bg-white');
    expect(block.className).toContain('bg-brand/10');
    expect(within(block).queryByRole('button', { name: /Try again/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Clear the block and publish/ })).toBeInTheDocument();
    expect(within(block).getByRole('button', { name: 'Ask agent again' })).toBeInTheDocument();
  });
});

describe('the wait banner (YouTube upload limit, riding out)', () => {
  const nextAt = new Date(Date.now() + 5 * 3_600_000).toISOString();
  const ytFailure = { lane: 'youtube', at: '2026-12-11T09:00:00Z', code: 'engine_failure', message: 'YouTube upload: HTTP 400 uploadLimitExceeded', terminal: false, recovery: null };
  const yt = {
    ...base, id: 'yt-short', platforms: ['youtube'], derivedState: 'waiting-due', scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
    publishRetry: { lane: 'youtube', action: 'publish', kind: 'uploadLimit', firstAt: ytFailure.at, attempts: 1, nextAt },
    attempts: [{ ts: ytFailure.at, platform: 'youtube', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: ytFailure.message }],
    lastFailure: ytFailure,
  };

  it('says it waits for the upload limit and when it tries again; Try now retries at the same slot', async () => {
    renderDetail(yt);
    const w = document.querySelector('[data-wait-banner]');
    expect(w).toBeTruthy();
    expect(w.textContent).toMatch(/YouTube: waiting for the upload limit/);
    expect(w.textContent).toMatch(/pendpost tries again/);
    await act(async () => { fireEvent.click(within(w).getByRole('button', { name: /Try now/ })); });
    expect(reschedulePost).toHaveBeenCalledWith('demo', 'yt-short', yt.scheduledAt, false, 'acme');
    expect(runPublishDue).toHaveBeenCalled();
  });

  it('the agent said wait: Keep the plan puts the tray lines away until the retry time', async () => {
    diagnoseData = rec(yt, { state: 'done', verdict: 'The limit resets overnight; waiting is enough.', action: { type: 'wait' } });
    renderDetail(yt);
    const w = document.querySelector('[data-wait-banner]');
    await act(async () => { fireEvent.click(within(w).getByRole('button', { name: 'Keep the plan' })); });
    expect(getTraySnoozes()['post:demo/yt-short']).toMatchObject({ until: nextAt });
    expect(getTraySnoozes()['risk:youtube']).toMatchObject({ until: nextAt });
    unsnoozeTrayLine('post:demo/yt-short');
    unsnoozeTrayLine('risk:youtube');
    expect(screen.queryByText('Agent is looking')).toBeNull();
  });

  it('round 2: the pill says "Waiting, not uploaded", the banner says each thing once with the tries', () => {
    const tries = ['2026-12-12T04:25:00Z', '2026-12-12T04:26:00Z', '2026-12-12T04:27:00Z'];
    renderDetail({ ...yt, attempts: tries.map((ts) => ({ ts, platform: 'youtube', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: ytFailure.message })) });
    expect(screen.getByText('Waiting, not uploaded')).toBeInTheDocument();
    expect(screen.queryByText('Approved')).toBeNull();
    const body = document.querySelector('[data-wait-body]').textContent;
    expect(body.match(/tries again/g)).toHaveLength(1);
    expect(body).toMatch(/3 tries, \S+ \S+( [AP]M)? to \S+( [AP]M)?\./);
  });

  it('round 2: the agent block is a soft brand tint with a teal robot, Keep the plan and Try now inside it', () => {
    diagnoseData = rec(yt, { state: 'done', verdict: 'The limit resets overnight; waiting is enough.', action: { type: 'wait' } });
    renderDetail(yt);
    const block = document.querySelector('[data-agent-block="done"]');
    expect(block.className).toContain('bg-brand/10');
    expect(block.querySelector('svg').getAttribute('class')).toContain('text-brand');
    const actions = block.querySelector('[data-agent-actions]');
    expect(within(actions).getByRole('button', { name: 'Keep the plan' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: /Try now/ })).toBeInTheDocument();
    expect(within(document.querySelector('[data-wait-banner]')).getAllByRole('button', { name: /Try now/ })).toHaveLength(1);
  });

  it('held by the upload limit with the slot days ahead: pendpost tries again itself, the post stays on time', () => {
    const at = new Date().toISOString();
    renderDetail({ ...yt, scheduledAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), derivedState: 'publish-failed', publishRetry: null, publishHold: { at, lane: 'youtube', code: 'engine_failure', message: ytFailure.message }, lastFailure: { ...ytFailure, at, terminal: true } });
    expect(banner().textContent).toMatch(/tries again on its own once the limit resets, around .*still goes live at its planned time/);
    expect(banner().textContent).not.toMatch(/stopped trying/);
  });

  it('round 2: held by the upload limit, the banner says it once and names the reset time', () => {
    const held = { ...yt, derivedState: 'publish-failed', publishRetry: null, publishHold: { at: ytFailure.at, lane: 'youtube', code: 'engine_failure', message: ytFailure.message }, lastFailure: { ...ytFailure, terminal: true } };
    renderDetail(held);
    const b = banner();
    expect(b.textContent).toMatch(/daily upload limit stopped this upload\. pendpost has stopped trying; Try again once the limit resets, around /);
    expect(b.textContent.match(/stopped trying/g)).toHaveLength(1);
    expect(b.textContent).not.toMatch(/tries again then/);
  });
});
