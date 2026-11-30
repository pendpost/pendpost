import { render, screen, within, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import PostDetail from '../PostDetail.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// The owner's dead end (19.11.2026, post d00-x-en): X refused the media upload with a bare
// 400, pendpost held the post, and the banner said only "rejected as invalid ... Try again
// clears the block", over a Try again that repeats the same refusal. Now every failure the
// engine gave no recovery gets one action that can work (lib/failurePrompt.js failureClass),
// the platform's raw words and attempts sit behind Details, and "Copy prompt for your agent"
// hands the case to the owner's coding agent with every fact and no secret.

let validateData;
let healthData;
const agentFixPostMock = vi.fn(() => Promise.resolve({ ok: true }));
const runPublishDueMock = vi.fn(() => Promise.resolve({ ran: [] }));

vi.mock('../../lib/api.js', () => ({
  useInsights: () => ({ data: undefined }),
  useActiveClient: () => ({ activeClient: { id: 'till', displayName: 'TILL', accent: '#22566d' }, activeClientId: 'till' }),
  usePendpostHealth: () => ({ data: healthData }),
  useConfig: () => ({ data: null }),
  useAccounts: () => ({ data: { meta: { paused: false } } }),
  usePlatformValidate: () => ({ data: validateData }),
  useRedditFlairs: () => ({ data: undefined, isLoading: false }),
  usePresubmitCheck: () => ({ data: undefined }),
  useValidateMedia: () => ({ data: undefined }),
  useAssets: () => ({ data: { dir: 'data/media', assets: [] } }),
  approvePost: vi.fn(),
  rejectPost: vi.fn(),
  runPublishDue: (...a) => runPublishDueMock(...a),
  deletePost: vi.fn(),
  unschedulePost: vi.fn(),
  reschedulePost: vi.fn(() => Promise.resolve({ ok: true })),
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
  agentFixPost: (...a) => agentFixPostMock(...a),
}));

const X_400 = 'X media upload: HTTP 400 - One or more parameters to your request was invalid.';
const attempt = (ts, msg = X_400) => ({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: msg });

// The owner's post, as the engine hands it to the Studio (lib/plans.mjs lastFailureFor).
const xPost = {
  id: 'd00-x-en', campaign: 'launch-2026-11', clientId: 'till', caption: 'TILL is live.', platforms: ['x'],
  approval: 'approved', derivedState: 'publish-failed', status: 'planned', scheduledAt: '2026-11-18T08:00:00Z',
  type: 'image', rev: 3, executionMode: 'fully-scheduled', image: null, ids: {}, cover: null, publishedVia: null,
  externalUrl: null, verify: null,
  media: { file: 'till.png', exists: true, bytes: 10, url: null, cover: null, path: 'data/media/till.png' },
  publishHold: { at: '2026-11-18T08:02:00Z', lane: 'x', code: 'engine_failure', message: X_400 },
  attempts: [attempt('2026-11-18T08:00:00Z'), attempt('2026-11-18T08:01:00Z', `${X_400} access_token=EXAMPLEtokenabcdef123456`), attempt('2026-11-18T08:02:00Z')],
  lastFailure: { lane: 'x', at: '2026-11-18T08:02:00Z', code: 'engine_failure', message: X_400, terminal: true, recovery: null, halted: false, haltCode: null },
};
const withFailure = (over, post = xPost) => ({ ...post, lastFailure: { ...post.lastFailure, ...over }, publishHold: post.publishHold && { ...post.publishHold, ...over } });

let onNavigate;
let onEdit;
function renderDetail(post) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <TooltipProvider>
          <ConfirmProvider>
            <PostDetail post={post} onClose={() => {}} onEdit={onEdit} onNavigate={onNavigate} />
          </ConfirmProvider>
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function banner() {
  const el = [...screen.getAllByRole('alert'), ...screen.queryAllByRole('status')].find((n) => /did not accept this post/i.test(n.textContent));
  expect(el).toBeTruthy();
  return el;
}

let writeText;
beforeEach(() => {
  validateData = undefined;
  healthData = { setup: { platforms: [] } };
  onNavigate = vi.fn();
  onEdit = vi.fn();
  agentFixPostMock.mockClear();
  runPublishDueMock.mockReset().mockResolvedValue({ ran: [] });
  writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, running: false, fixes: [] }) })));
});
afterEach(() => vi.unstubAllGlobals());

describe('a failure the platform answer does not explain (the owner\'s X 400)', () => {
  it('shows the raw message, says a retry repeats it, and leads with Copy prompt (no Try again in front)', () => {
    renderDetail(xPost);
    const b = banner();
    expect(within(b).getByText(X_400)).toHaveAttribute('data-failure-why');
    expect(within(b).getByText(/answer does not say what to change/i)).toBeInTheDocument();
    expect(within(b).queryByText(/try again clears the block/i)).not.toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Copy prompt for your agent' })).toHaveTextContent('Copy prompt for your agent');
    expect(screen.queryByRole('button', { name: /clear the block and publish/i })).not.toBeInTheDocument();
  });

  it('keeps Try again one click away in the More menu, for after the cause is fixed', async () => {
    renderDetail(xPost);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'More actions' })); });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('copies a complete prompt with no secret and shows Copied', async () => {
    renderDetail(xPost);
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: 'Copy prompt for your agent' })); });
    expect(writeText).toHaveBeenCalledTimes(1);
    const prompt = writeText.mock.calls[0][0];
    for (const part of ['Client: TILL (till)', 'Campaign: launch-2026-11', 'Post id: d00-x-en', 'Lane: x (X)', 'Platforms: x',
      'pendpost code: engine_failure', `Engine message: ${X_400}`, 'When: 2026-11-18T08:02:00Z', 'Failed attempts: 3',
      'VALIDATOR FINDINGS (platform_validate)', 'WHAT TO INVESTIGATE']) {
      expect(prompt).toContain(part);
    }
    expect(prompt).not.toContain('EXAMPLEtokenabcdef123456');
    expect(prompt).not.toMatch(/[\u2013\u2014]/);
    expect(within(banner()).getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('includes the validator findings in the prompt', async () => {
    validateData = { ok: true, platforms: { x: { ready: true, problems: [], problemCodes: [], warnings: [] }, linkedin: { problems: ['LinkedIn is not connected'], problemCodes: [{ code: 'validate.notConnected', fix: 'setup' }] } } };
    renderDetail(xPost);
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: 'Copy prompt for your agent' })); });
    expect(writeText.mock.calls[0][0]).toContain('[linkedin] LinkedIn is not connected (validate.notConnected)');
  });

  it('says so when the clipboard refuses, instead of a silent no-op', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    renderDetail(xPost);
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: 'Copy prompt for your agent' })); });
    expect(within(banner()).getByText('Copying did not work.')).toBeInTheDocument();
  });

  it('Details lists the attempts (time, result, error) as selectable text', () => {
    renderDetail(xPost);
    const details = banner().querySelector('[data-failure-details]');
    expect(details).not.toBeNull();
    expect(within(details).getByText('Details')).toBeInTheDocument();
    const rows = details.querySelectorAll('[data-attempts] li');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toMatch(/Failed/);
    expect(rows[0].textContent).toContain('engine_failure: X media upload: HTTP 400');
    expect(within(details).getByText('Failed attempts').nextSibling).toHaveTextContent('3');
  });
});

describe('one recommended action per failure class', () => {
  it('a retry can land it (a platform hiccup): Try again leads, the prompt is a glyph', () => {
    renderDetail(withFailure({ message: 'X POST /2/tweets: HTTP 503 - Service Unavailable' }));
    const b = banner();
    expect(within(b).getByText(/try again clears the block/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear the block and publish/i })).toBeInTheDocument();
    const copy = within(b).getByRole('button', { name: 'Copy prompt for your agent' });
    expect(copy.textContent.trim()).toBe('');
  });

  it('still retrying on its own: no action asked, details and the prompt glyph stay', () => {
    renderDetail({ ...xPost, publishHold: null, lastFailure: { ...xPost.lastFailure, terminal: false, message: 'fetch failed' } });
    const b = banner();
    expect(within(b).getByText(/tries again on its own/i)).toBeInTheDocument();
    expect(within(b).queryByRole('button', { name: /mark as posted|reconnect|open in editor|open setup/i })).not.toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Copy prompt for your agent' })).toBeInTheDocument();
  });

  it('a content problem the validator found: Fix with agent when an agent is connected', async () => {
    healthData = { setup: { platforms: [], agent: { connected: true, validation: { state: 'ok' } } } };
    validateData = { ok: true, platforms: { x: { problems: ['caption is 312 characters, X allows 280'], problemCodes: [{ code: 'validate.xTooLong', fix: 'edit' }] } } };
    renderDetail(xPost);
    const b = banner();
    expect(within(b).getByText(/check found a problem in the post/i)).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(b).getByRole('button', { name: 'Fix with agent' })); });
    expect(agentFixPostMock).toHaveBeenCalledWith('launch-2026-11', 'd00-x-en', 'till');
    expect(within(b).getByRole('button', { name: 'Open in editor' })).toBeInTheDocument();
  });

  it('a content problem without an agent: Open in editor', () => {
    validateData = { ok: true, platforms: { x: { problems: ['caption is 312 characters, X allows 280'], problemCodes: [{ code: 'validate.xTooLong', fix: 'edit' }] } } };
    renderDetail(xPost);
    const b = banner();
    expect(within(b).queryByRole('button', { name: 'Fix with agent' })).not.toBeInTheDocument();
    fireEvent.click(within(b).getByRole('button', { name: 'Open in editor' }));
    expect(onEdit).toHaveBeenCalled();
  });

  it('the platform names the media: Open in editor, never Try again in front', () => {
    renderDetail(withFailure({ code: 'media_missing', message: 'render not found on disk' }));
    expect(within(banner()).getByRole('button', { name: 'Open in editor' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /clear the block and publish/i })).not.toBeInTheDocument();
  });

  it('a refused login the engine did not classify: Reconnect goes to that lane', () => {
    renderDetail(withFailure({ code: null, message: 'unauthorized: token has expired' }));
    const b = banner();
    expect(within(b).getByText(/refused the login/i)).toBeInTheDocument();
    fireEvent.click(within(b).getByRole('button', { name: 'Reconnect X' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'x', { action: 'reconnect' });
  });

  it('an incomplete setup (an API turned off): Open Setup on that lane', () => {
    renderDetail(withFailure({ code: 'api_disabled', message: 'YouTube Data API accessNotConfigured', lane: 'youtube' }, { ...xPost, platforms: ['youtube'], type: 'reel' }));
    fireEvent.click(within(banner()).getByRole('button', { name: 'Open Setup' }));
    expect(onNavigate).toHaveBeenCalledWith('setup', 'youtube');
  });

  it('nothing will retry it anywhere (cloud cap spent, no hold): Mark as posted', () => {
    renderDetail({ ...xPost, publishHold: null });
    const b = banner();
    expect(within(b).getByText(/post it yourself/i)).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: /mark as posted/i })).toBeInTheDocument();
  });
});

describe('a failure the engine gave a recovery (the IssueCard) gets the same tools', () => {
  it('a content block: Copy prompt glyph, and X\'s own words lead (never the generic "lacks permission" 403 sentence)', async () => {
    const raw = 'X POST /2/tweets: HTTP 403 - You are not allowed to create a Tweet with duplicate content.';
    renderDetail({ ...xPost, lastFailure: { ...xPost.lastFailure, code: 'invalid_content', message: raw, recovery: 'edit' } });
    const card = screen.getAllByRole('alert').find((n) => /did not accept this post/i.test(n.textContent));
    expect(card.querySelector('[data-failure-why]')).toHaveTextContent(raw);
    expect(card).not.toHaveTextContent(/lacks permission/);
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Copy prompt for your agent' })); });
    const prompt = writeText.mock.calls[0][0];
    expect(prompt).toContain(`Engine message: ${raw}`);
    expect(prompt).toContain('pendpost classified this as a content problem');
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Copied' })).toBeInTheDocument());
  });
});

describe('de-CH', () => {
  it('speaks du, with the copy label and the class line in German', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <I18nProvider locale="de-CH">
          <TooltipProvider>
            <ConfirmProvider>
              <PostDetail post={xPost} onClose={() => {}} onEdit={onEdit} onNavigate={onNavigate} />
            </ConfirmProvider>
          </TooltipProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Prompt für deinen Agenten kopieren' })).toBeInTheDocument();
    expect(screen.getByText(/Die Antwort sagt nicht, was zu ändern ist/)).toBeInTheDocument();
  });
});

describe('a retry the owner just ran shows up (owner, 19.11.2026 21:02)', () => {
  it('names the newest attempt and its number when it failed the same way', () => {
    renderDetail({ ...xPost, attempts: [attempt('2026-11-18T08:00:00Z'), attempt('2026-11-18T08:01:00Z'), attempt('2026-11-18T08:02:00Z')] });
    expect(within(banner()).getByText(/Tried again at .+, failed with the same error \(attempt 3\)\./)).toBeInTheDocument();
  });

  it('says so when the newest attempt failed differently', () => {
    renderDetail({ ...xPost, attempts: [...xPost.attempts, attempt('2026-11-18T09:00:00Z', 'X media upload: HTTP 413 - too large')] });
    expect(within(banner()).getByText(/failed with a new error \(attempt 4\)/)).toBeInTheDocument();
  });

  it('a single attempt shows no retry line', () => {
    renderDetail({ ...xPost, attempts: [attempt('2026-11-18T08:00:00Z')] });
    expect(banner().querySelector('[data-retry-line]')).toBeNull();
  });
});

describe('a specific sentence beats the raw words (the X session\'s media_upload_rejected class)', () => {
  it('an unknown-class failure with its own sentence shows the sentence, the raw words in Details', () => {
    const msg = 'Meta POST /feed: (#368) The action attempted has been deemed abusive';
    renderDetail(withFailure({ code: 'blocked_368', message: msg }));
    const b = banner();
    expect(b.querySelector('[data-failure-why]').textContent).not.toContain(msg);
    expect(within(b.querySelector('[data-failure-details]')).getByText(msg)).toBeInTheDocument();
  });
});

describe('the X upload refusal in the engine\'s new format (media_upload_rejected, PR #261)', () => {
  it('leads with "refused the upload of the image", keeps X\'s words under Details and Copy prompt as the action', () => {
    const msg = 'X media upload failed at initialize for image 1 of 1: HTTP 400 - One or more parameters to your request was invalid.';
    renderDetail(withFailure({ code: 'media_upload_rejected', message: msg }));
    const b = banner();
    expect(b.querySelector('[data-failure-why]')).toHaveTextContent('X refused the upload of the image.');
    expect(within(b.querySelector('[data-failure-details]')).getByText(msg)).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Copy prompt for your agent' })).toHaveTextContent('Copy prompt for your agent');
    expect(screen.queryByRole('button', { name: /clear the block and publish/i })).not.toBeInTheDocument();
  });
});

describe('action errors say the real reason (owner, 19.11.2026 21:02)', () => {
  const retryable = () => withFailure({ message: 'X POST /2/tweets: HTTP 503 - Service Unavailable' });

  it('in_flight: names the busy run, counts down on a disabled Try again, then clears and refreshes', async () => {
    runPublishDueMock.mockRejectedValueOnce(Object.assign(new Error('a publish run is already in progress'), { code: 'in_flight', retryAfter: 2 }));
    renderDetail(retryable());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear the block and publish/i })); });
    const dialog = await screen.findByRole('dialog', { name: /try again\?/i });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /try again/i })); });
    const alert = await screen.findByText(/A publish run is already under way\. You can try again in \d s\./);
    expect(alert).toBeInTheDocument();
    expect(alert.textContent).not.toMatch(/please try again/i);
    const btn = screen.getByRole('button', { name: /clear the block and publish/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/Try again · \d s/);
    await waitFor(() => expect(screen.queryByText(/A publish run is already under way/)).not.toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByRole('button', { name: /clear the block and publish/i })).not.toBeDisabled();
  });

  it('the error bar carries Copy prompt for your agent with the code, the raw message, the post and the action', async () => {
    runPublishDueMock.mockRejectedValueOnce(Object.assign(new Error('a publish run is already in progress'), { code: 'in_flight', retryAfter: 60 }));
    renderDetail(retryable());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear the block and publish/i })); });
    const dialog = await screen.findByRole('dialog', { name: /try again\?/i });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /try again/i })); });
    const bar = (await screen.findByText(/already under way/)).closest('div.rounded-xl');
    await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: 'Copy prompt for your agent' })); });
    const prompt = writeText.mock.calls.at(-1)[0];
    for (const part of ['Post id: d00-x-en', 'Action: tryAgain', 'Error code: in_flight', 'Server message: a publish run is already in progress', 'Retry after: 60 s']) expect(prompt).toContain(part);
  });

  it('any other refusal names the click, with the exact answer one tap away, never only "please try again"', async () => {
    runPublishDueMock.mockRejectedValueOnce(new Error('publish-due refused: manifest locked'));
    renderDetail(retryable());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /clear the block and publish/i })); });
    const dialog = await screen.findByRole('dialog', { name: /try again\?/i });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /try again/i })); });
    expect(await screen.findByText("Try again did not work. The server's exact answer is under Details.")).toBeInTheDocument();
    expect(document.querySelector('[data-error-details]')).toHaveTextContent('publish-due refused: manifest locked');
  });
});
