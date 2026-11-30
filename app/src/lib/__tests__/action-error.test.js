import { describe, it, expect } from 'vitest';
import { describeActionError, actionErrorPrompt, IN_FLIGHT_DEFAULT_S } from '../actionError.js';
import { makeT as createT } from '../i18n.js';

// lib/actionError.js: every post-detail action failure names its reason. The owner's case
// (19.11.2026): a second Try again met { code: 'in_flight', retryAfter: 60 } and read
// "That did not work. Please try again." with the reason behind a "?".

const t = createT('en');
const err = (message, extra = {}) => Object.assign(new Error(message), extra);

describe('describeActionError', () => {
  it('in_flight: a run is under way, with its retryAfter', () => {
    const d = describeActionError(err('a publish run is already in progress', { code: 'in_flight', retryAfter: 60 }), t, { action: 'tryAgain' });
    expect(d.text).toMatch(/publish run is already under way/i);
    expect(d.retryAfter).toBe(60);
    expect(d.code).toBe('in_flight');
    expect(d.rawMessage).toBe('a publish run is already in progress');
  });

  it('in_flight without retryAfter falls back to the default wait', () => {
    expect(describeActionError(err('busy', { code: 'in_flight' }), t).retryAfter).toBe(IN_FLIGHT_DEFAULT_S);
  });

  it('an unknown refusal names the click in plain words, the exact answer rides Details', () => {
    const d = describeActionError(err('reschedule refused: post is publishing', { code: 'conflict' }), t, { action: 'tryAgain' });
    expect(d.text).toBe("Try again did not work. The server's exact answer is under Details.");
    expect(d.raw).toBe('reschedule refused: post is publishing');
    expect(d.text).not.toMatch(/please try again/i);
  });

  it('a menu item names itself', () => {
    expect(describeActionError(err('instance unreachable'), t, { label: 'Pin to profile' }).text).toBe("Pin to profile did not work. The server's exact answer is under Details.");
  });

  it('no message: says no reason was given and points at the agent prompt', () => {
    expect(describeActionError(new Error(), t, { action: 'approve' }).text).toMatch(/^Approve did not work, and pendpost gave no reason/);
  });

  it('keeps the Studio\'s own sentence for a known refusal (timeout)', () => {
    expect(describeActionError(err('x: timed out', { code: 'timeout' }), t).text).toBe(t('error.timeout'));
  });

  it('config_unreadable says publishing is on hold', () => {
    expect(describeActionError(err('held', { code: 'config_unreadable' }), t).text).toMatch(/on hold/);
  });

  it('the cancel sentinel is no error', () => {
    expect(describeActionError({ canceled: true }, t)).toBeNull();
  });

  it('de-CH speaks German with du', () => {
    const de = createT('de-CH');
    expect(describeActionError(err('busy', { code: 'in_flight', retryAfter: 30 }), de).text).toMatch(/Du kannst es in/);
  });
});

describe('actionErrorPrompt', () => {
  it('carries the action, the code, the raw message and the post, never a secret', () => {
    const post = { id: 'd00-x-en', campaign: 'launch-2026-11', clientId: 'till', platforms: ['x'], lastFailure: { lane: 'x', code: 'engine_failure', message: 'X media upload: HTTP 400', at: '2026-11-19T20:01:56Z' } };
    const error = describeActionError(err('a publish run is already in progress access_token=EXAMPLEabc123secret', { code: 'in_flight', retryAfter: 60 }), t, { action: 'tryAgain' });
    const p = actionErrorPrompt({ post, error, clientName: 'TILL' });
    for (const part of ['Client: TILL (till)', 'Post id: d00-x-en', 'Action: tryAgain', 'Error code: in_flight', 'Retry after: 60 s', 'Engine message: X media upload: HTTP 400']) expect(p).toContain(part);
    expect(p).toContain('Server message: a publish run is already in progress');
    expect(p).not.toContain('EXAMPLEabc123secret');
    expect(p).not.toMatch(/[–—]/);
  });
});
