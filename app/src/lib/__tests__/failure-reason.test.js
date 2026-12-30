import { describe, it, expect } from 'vitest';
import { makeT } from '../i18n.js';
import { failureKey, humanizeFailure } from '../failureCopy.js';
import { failureClass } from '../failurePrompt.js';
import { lineReason } from '../needsYouLine.js';
import { classifyMediaProbe } from '../../../../lib/public-media.mjs';

const t = makeT('en');
const de = makeT('de-CH');

// fail-reason: the two Instagram causes the tray used to hide behind a status or a shrug.
describe('a dead image link', () => {
  // The engine's own sentence, not a copy of it.
  const message = classifyMediaProbe({ status: 404, contentType: 'text/html' }, 'https://example.com/a.jpg');
  const failure = { lane: 'instagram', code: 9004, message, terminal: true };
  const row = { post: { id: 'a', platforms: ['instagram'], publishHold: { lane: 'instagram', code: 9004 }, lastFailure: failure } };

  it('is named as the link, never as a refusal by the network', () => {
    expect(failureKey(failure)).toBe('failure.mediaUrlDead');
    expect(lineReason(t, row)).toBe('Instagram: not sent, the image link does not load');
    expect(lineReason(t, row, { short: true })).toBe('Not sent: image link does not load');
    expect(lineReason(de, row)).toBe('Instagram: nicht gesendet, der Bildlink lädt nicht');
    expect(humanizeFailure(failure, t).text).toMatch(/image link/i);
    expect(humanizeFailure(failure, t).known).toBe(true);
  });

  it('keeps Try again, which works once the image is online', () => {
    expect(failureClass(failure, { held: true })).toBe('retry');
  });

  it('is also named on Pinterest, and through a wrapped message', () => {
    const f = { lane: 'pinterest', code: 'engine_failure', message: `createPin: HTTP 400 - image could not be read; ${message}` };
    expect(lineReason(t, { post: { platforms: ['pinterest'], lastFailure: f } })).toBe('Pinterest: not sent, the image link does not load');
  });

  it('a Meta 9004 without a confirmed dead link does not claim one', () => {
    expect(failureKey({ code: 9004, message: 'Graph POST /1/media: HTTP 400 OAuthException 9004 - Only photo or video can be accepted' })).not.toBe('failure.mediaUrlDead');
  });
});

describe('Instagram while this computer was offline', () => {
  const at = ['2026-11-28T22:29:00Z', '2026-11-29T01:54:00Z'];
  const message = 'fetch failed (ENOTFOUND: getaddrinfo ENOTFOUND graph.facebook.com)';
  const post = {
    platforms: ['instagram'],
    publishHold: { lane: 'instagram' },
    attempts: at.map((ts) => ({ ts, platform: 'instagram', action: 'publish-image', ok: false, errorMessage: message })),
    lastFailure: { lane: 'instagram', code: 'engine_failure', message, at: at[1], terminal: true },
  };
  it('names the computer and the window', () => {
    expect(lineReason(t, { post }, { hostOs: 'darwin 25.6.0' })).toMatch(/^Instagram: not sent, this Mac was offline \S/);
  });
});
