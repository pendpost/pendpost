import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeT } from '../i18n.js';
import {
  lineReason, lineClass, agentAction, deterministicFix, lineFingerprint, snoozeUntil, failureWindow, ACTION_KEYS,
} from '../needsYouLine.js';
import { diagnosisFor, diagnosisState, failureFingerprint } from '../agentDiagnose.js';
import { systemRows, withoutSnoozed } from '../needsYou.js';
import {
  getTrayView, setTrayView, TRAY_VIEW_DEFAULT, getTraySnoozes, snoozeTrayLine, unsnoozeTrayLine, fmtWindow, fmtDayMonth as fmtDayMonthOf,
} from '../format.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

// The Needs you failure line (owner's pick 12.12.2026, docs/ux/failure-explain-pick.html): the
// reason first and in plain words, the agent's first look, one button. Pure layer only; the
// component has its own suite (components/__tests__/needs-you-line.test.jsx).

const t = makeT('en');
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

const enotfound = (ts) => ({ ts, platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: 'getaddrinfo ENOTFOUND api.twitter.com' });
// The held-network case: 9 tries between 23:29 and 02:54 with no network.
const offlineTimes = ['2026-11-28T22:29:00Z', '2026-11-28T22:59:00Z', '2026-11-28T23:29:00Z', '2026-11-28T23:59:00Z', '2026-11-29T00:29:00Z', '2026-11-29T00:59:00Z', '2026-11-29T01:29:00Z', '2026-11-29T01:44:00Z', '2026-11-29T01:54:00Z'];
const heldNetwork = {
  id: 'x-tip', campaign: 'demo', platforms: ['x'], approval: 'approved', derivedState: 'publish-failed', scheduledAt: '2026-11-28T22:29:00Z',
  attempts: offlineTimes.map(enotfound),
  publishHold: { at: '2026-11-29T01:54:00Z', lane: 'x', code: 'engine_failure', message: 'getaddrinfo ENOTFOUND api.twitter.com' },
  lastFailure: { lane: 'x', at: '2026-11-29T01:54:00Z', code: 'engine_failure', message: 'getaddrinfo ENOTFOUND api.twitter.com', terminal: true, recovery: null },
};
const nextAt = new Date(Date.now() + 6 * 3_600_000).toISOString();
const ytLimit = {
  id: 'yt-short', campaign: 'demo', platforms: ['youtube'], approval: 'approved', derivedState: 'waiting-due', scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
  publishRetry: { lane: 'youtube', action: 'publish', kind: 'uploadLimit', firstAt: '2026-12-11T09:00:00Z', attempts: 1, nextAt },
  lastFailure: { lane: 'youtube', at: '2026-12-11T09:00:00Z', code: 'engine_failure', message: 'YouTube upload: HTTP 400 uploadLimitExceeded: The user has exceeded the number of videos they may upload.', terminal: false, recovery: null },
};
const row = (post, extra = {}) => ({ key: `post:${post.campaign}/${post.id}`, type: 'post', campaign: post.campaign, postId: post.id, post, lane: post.platforms[0], ...extra });

describe('lineReason: the bold reason, from the real failure', () => {
  it('an offline failure names the device and the window of failed tries', () => {
    const text = lineReason(t, row(heldNetwork), { ua: MAC });
    expect(text).toBe(`X: not sent, this Mac was offline ${fmtWindow(offlineTimes[0], offlineTimes[8])}`);
    expect(text).toMatch(/^X: not sent, this Mac was offline \d\d[./]\d\d \d\d:\d\d( [AP]M)? to \d\d:\d\d( [AP]M)?$/);
    expect(lineReason(t, row(heldNetwork), { ua: WIN })).toMatch(/this computer was offline/);
    // The machine pendpost runs on wins over the viewing browser (a phone on the Mac's Studio).
    expect(lineReason(t, row(heldNetwork), { ua: WIN, hostOs: 'darwin 25.6.0' })).toMatch(/this Mac was offline/);
    expect(lineReason(t, row(heldNetwork), { ua: MAC, hostOs: 'linux 6.8.0' })).toMatch(/this computer was offline/);
  });

  it('the upload limit says when it tries again', () => {
    expect(lineReason(t, row(ytLimit))).toMatch(/^YouTube: daily upload limit used up, tries again (tomorrow )?\d\d:\d\d( [AP]M)?$/);
  });

  it('an at-risk row without the post reads the clean reason from params.reason', () => {
    const r = { key: 'risk:x', type: 'atRisk', lane: 'x', campaign: 'launch', postId: 'd00-x', post: null, count: 2, reason: 'X media upload: HTTP 400', code: 'engine_failure' };
    expect(lineReason(t, r)).toBe('X refused it: HTTP 400 with no reason given');
  });

  it('never prints raw JSON and never just "Open post"', () => {
    const r = { key: 'risk:x', type: 'atRisk', lane: 'x', post: null, reason: '{"errors":[{"code":"x"}]}' };
    const text = lineReason(t, r);
    expect(text).not.toMatch(/[{}]/);
    expect(text).not.toBe(t('tray.system.open'));
    expect(text).toBe('X: not sent');
  });

  it('speaks de-CH with real umlauts', () => {
    expect(lineReason(makeT('de-CH'), row(ytLimit))).toMatch(/^YouTube: Tageslimit für Uploads erreicht, neuer Versuch/);
  });
});

describe('lineClass and the deterministic fix', () => {
  it('retry, wait, reconnect, content, unknown', () => {
    const f = (over) => ({ lane: 'x', at: 'a', code: 'engine_failure', message: 'x', terminal: true, recovery: null, ...over });
    expect(lineClass({ publishHold: {} }, f({ message: 'getaddrinfo ENOTFOUND api.twitter.com' }))).toBe('retry');
    expect(lineClass(ytLimit, ytLimit.lastFailure)).toBe('wait');
    expect(lineClass({}, f({ recovery: 'reconnect' }))).toBe('reconnect');
    expect(lineClass({}, f({ recovery: 'edit' }))).toBe('content');
    expect(lineClass({ publishHold: {} }, f({ message: 'X media upload: HTTP 400' }))).toBe('unknown');
    expect(deterministicFix('retry')).toEqual({ kind: 'retry', labelKey: 'tray.action.tryAgain' });
    expect(deterministicFix('wait')).toEqual({ kind: 'retry', labelKey: 'tray.action.tryNow' });
    expect(deterministicFix('reconnect').labelKey).toBe('issue.fix.reconnect');
    expect(deterministicFix('content').labelKey).toBe('issue.fix.edit');
    expect(deterministicFix('unknown')).toBeNull();
  });

  it('a held post has no retry time even with a stale ride-out schedule', () => {
    expect(lineClass({ ...ytLimit, publishHold: { at: 'x' } }, ytLimit.lastFailure)).not.toBe('wait');
  });

  it('failureWindow is the trailing run of failed tries', () => {
    expect(failureWindow(heldNetwork, 'x')).toEqual({ from: offlineTimes[0], to: offlineTimes[8], count: 9 });
    const healed = { attempts: [...heldNetwork.attempts, { ts: '2026-11-29T03:00:00Z', platform: 'x', ok: true }] };
    expect(failureWindow(healed, 'x')).toBeNull();
  });
});

describe('agentAction: the agent\'s one action', () => {
  const d = (type, label) => ({ state: 'done', verdict: 'v', action: { type, ...(label ? { label } : {}) } });
  it('maps every type to the Studio word', () => {
    expect(agentAction(d('try_again'), t)).toEqual({ type: 'try_again', label: 'Try again' });
    expect(agentAction(d('wait'), t).label).toBe('Keep the plan');
    expect(agentAction(d('reconnect'), t).label).toBe(t('issue.fix.reconnect'));
    expect(agentAction(d('edit'), t).label).toBe(t('issue.fix.edit'));
    expect(agentAction(d('fix_with_agent'), t).label).toBe(t('issue.fix.agent'));
    expect(agentAction(d('open_setup'), t).label).toBe(t('postDetail.failure.openSetup'));
    expect(agentAction(d('post_manually'), t).label).toBe('Post it yourself');
  });

  it('discard never deletes: it opens the post, like none and an unknown type', () => {
    expect(agentAction(d('discard'), t)).toEqual({ type: 'discard', label: t('tray.system.open') });
    expect(agentAction(d('none'), t).label).toBe(t('tray.system.open'));
    expect(agentAction(d('delete_everything'), t)).toEqual({ type: 'none', label: t('tray.system.open') });
  });

  it('a downgraded action keeps the type the engine allowed', () => {
    const down = { state: 'done', verdict: 'v', action: { type: 'reconnect', downgradedFrom: 'try_again' } };
    expect(agentAction(down, t)).toEqual({ type: 'reconnect', label: t('issue.fix.reconnect') });
  });

  it('never uses the agent\'s own label: the button says the Studio word for the validated type', () => {
    // The label is model output shaped by platform error text a third party can write.
    expect(agentAction(d('discard', 'Try again'), t)).toEqual({ type: 'discard', label: t('tray.system.open') });
    expect(agentAction(d('try_again', 'Retry now'), t).label).toBe('Try again');
    expect(agentAction(d('none', 'Reconnect'), t).label).toBe(t('tray.system.open'));
    expect(agentAction(d('try_again', 'Retry now'), makeT('de-CH')).label).toBe('Erneut versuchen');
  });

  it('every action key exists in en and de-CH', () => {
    for (const key of Object.values(ACTION_KEYS)) {
      expect(en.strings[key], key).toBeTruthy();
      expect(de.strings[key], key).toBeTruthy();
    }
  });
});

describe('diagnosisFor / diagnosisState', () => {
  const failure = heldNetwork.lastFailure;
  const rec = { campaign: 'demo', postId: 'x-tip', fingerprint: failureFingerprint(failure), state: 'done', verdict: 'The Mac was offline.', action: { type: 'try_again' } };
  it('reads the route record for this failure, else the blocker fallback', () => {
    expect(diagnosisFor({ diagnoses: [rec] }, { campaign: 'demo', postId: 'x-tip', failure })).toBe(rec);
    const fb = { state: 'running', verdict: null, action: null };
    expect(diagnosisFor(undefined, { campaign: 'demo', postId: 'x-tip', failure, fallback: fb })).toBe(fb);
  });
  it('a record for an older failure does not speak for the new one', () => {
    expect(diagnosisFor({ diagnoses: [{ ...rec, fingerprint: 'x|engine_failure|2026-01-01T00:00:00Z' }] }, { campaign: 'demo', postId: 'x-tip', failure })).toBeNull();
  });
  it('done needs a verdict; failed and unavailable read as none', () => {
    expect(diagnosisState(rec)).toBe('done');
    expect(diagnosisState({ state: 'done', verdict: '' })).toBe('none');
    expect(diagnosisState({ state: 'running' })).toBe('running');
    expect(diagnosisState({ state: 'failed' })).toBe('none');
    expect(diagnosisState({ state: 'unavailable' })).toBe('none');
    expect(diagnosisState(null)).toBe('none');
  });
});

describe('systemRows: a post held before its slot gets a line', () => {
  it('blocker.publishHeld becomes a held post row carrying the diagnosis', () => {
    const post = { ...heldNetwork, scheduledAt: '2099-01-01T10:00:00Z', clientId: 'acme' };
    const health = { blockerCodes: [{ code: 'blocker.publishHeld', params: { campaign: 'demo', postId: 'x-tip', platform: 'x', reason: 'getaddrinfo ENOTFOUND api.twitter.com', diagnosis: { state: 'done', verdict: 'v', action: { type: 'try_again' } } } }] };
    const rows = systemRows(health, { posts: [post], activeClientId: 'acme' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'post:demo/x-tip', type: 'post', held: true, lane: 'x', diagnosis: { state: 'done' } });
  });
});

describe('Keep the plan: per-viewer snooze', () => {
  afterEach(() => { unsnoozeTrayLine('post:demo/yt-short'); vi.unstubAllGlobals(); });
  it('hides the line until its retry time and brings it back on a new failure', () => {
    const r = row(ytLimit);
    expect(snoozeUntil(r)).toBe(nextAt);
    snoozeTrayLine(r.key, { until: snoozeUntil(r), fingerprint: lineFingerprint(r) });
    expect(withoutSnoozed([r], getTraySnoozes(), lineFingerprint)).toEqual([]);
    const fresh = row({ ...ytLimit, lastFailure: { ...ytLimit.lastFailure, at: '2026-12-12T09:00:00Z' } });
    expect(withoutSnoozed([fresh], getTraySnoozes(), lineFingerprint)).toEqual([fresh]);
    expect(withoutSnoozed([r], getTraySnoozes(), lineFingerprint, Date.parse(nextAt) + 1)).toEqual([r]);
    unsnoozeTrayLine(r.key);
    expect(withoutSnoozed([r], getTraySnoozes(), lineFingerprint)).toEqual([r]);
  });
});

describe('the tray gear view prefs', () => {
  afterEach(() => { setTrayView(null); vi.unstubAllGlobals(); });
  it('defaults to the sentence in place of the post name and the glyph shown; persists; resets', () => {
    const store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) });
    expect(getTrayView()).toEqual(TRAY_VIEW_DEFAULT);
    setTrayView({ placement: 'chip' });
    expect(getTrayView()).toEqual({ placement: 'chip', glyph: true });
    setTrayView({ glyph: false });
    expect(JSON.parse(store.get('pendpost-tray-view'))).toEqual({ placement: 'chip', glyph: false });
    setTrayView({ placement: 'bogus' });
    expect(getTrayView().placement).toBe('name');
    setTrayView(null);
    expect(getTrayView()).toEqual(TRAY_VIEW_DEFAULT);
    expect(store.has('pendpost-tray-view')).toBe(false);
  });
});

describe('group reasons (rows 3 to 5 of the pick)', () => {
  it('char limits, expired with date, refused 403, count, and no reason before a failure', async () => {
    const { charLimitOf, groupReason, groupFailure } = await import('../needsYouLine.js');
    expect(charLimitOf('tweet is 311 chars as X counts them (URLs 23, emoji 2) - X caps posts at 280 without a subscription')).toEqual({ count: 311, limit: 280 });
    expect(charLimitOf('invalid_input: caption 311 > 280 (x)')).toEqual({ count: 311, limit: 280 });
    expect(charLimitOf('HTTP 400')).toBeNull();
    const post = (id, lane, message, at = '2026-12-09T08:00:00Z') => ({ id, campaign: 'c', platforms: [lane], lastFailure: { lane, at, code: 'engine_failure', message, terminal: true } });
    const li = { kind: 'needs-you', lane: 'linkedin', posts: [post('a', 'linkedin', 'HTTP 401 - REVOKED_ACCESS_TOKEN', '2026-12-08T08:00:00Z'), post('b', 'linkedin', 'HTTP 401 - REVOKED_ACCESS_TOKEN'), post('c', 'linkedin', 'HTTP 401 - REVOKED_ACCESS_TOKEN', '2026-12-07T08:00:00Z')] };
    expect(groupFailure(li).post.id).toBe('b');
    expect(groupReason(t, li)).toBe(`LinkedIn: the sign-in expired ${fmtDayMonthOf('2026-12-09T08:00:00Z')}, 3 posts wait`);
    expect(groupReason(t, { kind: 'needs-you', lane: 'instagram', posts: [post('i', 'instagram', 'POST /{ig-user-id}/media_publish: HTTP 403 (#10) Application does not have permission for this action')] })).toBe('Instagram refused it: HTTP 403 with no reason given');
    expect(groupReason(t, { kind: 'blocked', lane: 'telegram', posts: [{ id: 't', platforms: ['telegram'] }] })).toBeNull();
    expect(groupReason(t, { kind: 'needs-you', lane: 'telegram', posts: [{ id: 't', platforms: ['telegram'] }] })).toBeNull();
  });
});

describe('the phone forms and the count (side-by-side round 2)', () => {
  it('every reason has a short twin without dates or count; a count of one is singular', async () => {
    const { lineReason } = await import('../needsYouLine.js');
    const row = (lane, message, extra = {}) => ({ lane, post: { id: 'p', platforms: [lane], lastFailure: { lane, at: '2026-12-09T08:00:00Z', code: 'engine_failure', message, terminal: true }, ...extra } });
    expect(lineReason(t, row('x', 'tweet is 311 chars as X counts them - X caps posts at 280'), { short: true })).toBe('X refused it: 311 characters, limit 280');
    expect(lineReason(t, row('instagram', 'POST /media_publish: HTTP 403 (#10) Application does not have permission'), { short: true })).toBe('Instagram refused it (403), no reason given');
    expect(lineReason(t, row('linkedin', 'LinkedIn POST /rest/posts: HTTP 401 - REVOKED_ACCESS_TOKEN'), { short: true })).toBe('LinkedIn needs a new sign-in');
    expect(lineReason(t, row('x', 'getaddrinfo ENOTFOUND api.twitter.com'), { short: true, hostOs: 'darwin 25' })).toBe('Not sent: this Mac was offline');
    expect(lineReason(t, row('x', 'HTTP 400'), { count: 1 })).toBe('X refused it: HTTP 400 with no reason given, 1 post waits');
    expect(lineReason(t, row('x', 'HTTP 400'), { count: 2, short: true })).toBe('X refused it (400), no reason given');
  });
});
