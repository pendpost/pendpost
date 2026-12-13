import { describe, it, expect } from 'vitest';
import {
  agentPrompt, failureAttempts, failedAttemptCount, failureClass, redactSecrets, retryPlausible, validatorFindings,
} from '../failurePrompt.js';

// Every fake credential below carries EXAMPLE, the ops/gitleaks.toml allowlist marker for
// placeholder values, so the secret scan stays meaningful.
// lib/failurePrompt.js: the ONE next action for a publish failure the engine gave no recovery,
// and the agent prompt the owner copies. The owner's case (19.11.2026): X refused a media
// upload with a bare 400, pendpost held the post, and the only offer was a "Try again" that
// repeats the same refusal.

const X_400 = 'X media upload: HTTP 400 - One or more parameters to your request was invalid.';
const f = (over = {}) => ({ lane: 'x', at: '2026-11-18T08:00:12Z', code: 'engine_failure', message: X_400, terminal: true, recovery: null, halted: false, ...over });

describe('failureClass: one action per failure kind', () => {
  const cases = [
    // [what, failure, opts, class]
    ['a bare 400 on a held post (the owner\'s X case)', f(), { held: true }, 'unknown'],
    ['a 403 with no recognised cause', f({ message: 'x: POST /2/tweets: HTTP 403 - Forbidden' }), { held: true }, 'unknown'],
    ['a message nothing is known about', f({ message: 'engine exited 1' }), { held: true }, 'unknown'],
    ['still retrying on its own', f({ terminal: false }), { held: false }, 'retrying'],
    ['a network failure that outlasted the ride-out', f({ message: 'fetch failed: ECONNRESET' }), { held: true }, 'retry'],
    ['a 503 from the platform', f({ message: 'Instagram POST /media: HTTP 503 - Service Unavailable' }), { held: true }, 'retry'],
    ['Instagram processing timeout', f({ lane: 'instagram', message: 'HTTP 400 ProcessingFailedError' }), { held: true }, 'retry'],
    ['YouTube upload limit, held after 3 days', f({ lane: 'youtube', message: 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload."' }), { held: true }, 'retry'],
    ['YouTube upload limit, riding it out', f({ lane: 'youtube', terminal: false, message: 'videos.insert (start session): HTTP 400 {"error":{"code":400,"message":"The user has exceeded the number of videos they may upload."' }), { held: false }, 'retrying'],
    ['an unconfirmed publish (Try again checks the Page first)', f({ lane: 'facebook', code: 'publish_unconfirmed', message: 'Facebook did not confirm' }), { held: true }, 'retry'],
    ['a dead media link (a re-mirror fixes it)', f({ lane: 'instagram', code: 9004, message: 'URL 404 - re-mirror the render or set imageUrl' }), { held: true }, 'retry'],
    ['an expired token the engine did not classify', f({ code: null, message: 'unauthorized: token has expired' }), { held: true }, 'reconnect'],
    ['a disabled Google API', f({ lane: 'youtube', code: 'api_disabled', message: 'accessNotConfigured' }), { held: true }, 'setup'],
    ['a missing key', f({ lane: 'reddit', code: null, message: 'reddit credentials missing' }), { held: true }, 'setup'],
    ['media missing', f({ code: 'media_missing', message: 'render not found' }), { held: true }, 'content'],
    ['a file too large', f({ message: 'HTTP 413 - payload too large' }), { held: true }, 'content'],
    ['a cloud re-fire cap spent, no local hold', f(), { held: false }, 'stopped'],
  ];
  for (const [what, failure, opts, cls] of cases) {
    it(`${what} -> ${cls}`, () => expect(failureClass(failure, opts)).toBe(cls));
  }

  it('an edit-fixable validator finding makes any refused post a content problem', () => {
    const validate = { ok: true, platforms: { x: { problems: ['caption is 312 characters, X allows 280'], problemCodes: [{ code: 'validate.xTooLong', fix: 'edit' }] } } };
    expect(failureClass(f(), { held: true, validate })).toBe('content');
  });

  it('a setup finding is not an edit (it never turns a refusal into "content")', () => {
    const validate = { ok: true, platforms: { x: { problems: ['X is not connected'], problemCodes: [{ code: 'validate.notConnected', fix: 'setup' }] } } };
    expect(failureClass(f(), { held: true, validate })).toBe('unknown');
  });

  it('no failure, no class', () => expect(failureClass(null)).toBeNull());
});

describe('retryPlausible', () => {
  it('is false for the bare 400 and true for a hiccup', () => {
    expect(retryPlausible(f())).toBe(false);
    expect(retryPlausible(f({ message: 'HTTP 429 - Too Many Requests' }))).toBe(true);
    expect(retryPlausible(null)).toBe(false);
  });
});

describe('redactSecrets: no credential ever reaches the clipboard', () => {
  const secrets = [
    ['a bearer header', 'Authorization: Bearer AAAAAAAAAAAAAAAAAAAAAMLheAAAAAAA0%2BuSeid', 'AAAAAAAAAAAAAAAAAAAAAMLheAAAAAAA0%2BuSeid'],
    ['a query token', 'GET /me?fields=id&access_token=EAAGm0PX4ZCpsBAKZB2xyz123&x=1', 'EAAGm0PX4ZCpsBAKZB2xyz123'],
    ['a json secret', '{"client_secret":"EXAMPLEs3cr3tvalue123","ok":false}', 'EXAMPLEs3cr3tvalue123'],
    ['a key=value token', 'refresh_token=1//0gEXAMPLEfGhIjKlMn rejected', '1//0gEXAMPLEfGhIjKlMn'],
    ['a nostr key', 'bad key nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'],
    ['an api key', 'used sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'],
    ['a jwt', 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.EXAMPLEsignature5N', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.EXAMPLEsignature5N'],
    ['a github token', 'push with ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abcdefghijklmnopqrstuvwxyz0123'],
  ];
  for (const [what, input, secret] of secrets) {
    it(`scrubs ${what}`, () => {
      const out = redactSecrets(input);
      expect(out).not.toContain(secret);
      expect(out).not.toContain(secret.slice(-6));
      expect(out).toContain('[redacted]');
    });
  }
  it('leaves an ordinary platform message alone', () => expect(redactSecrets(X_400)).toBe(X_400));
});

describe('agentPrompt', () => {
  const post = {
    id: 'd00-x-en', campaign: 'launch-2026-11', clientId: 'till', platforms: ['x'], type: 'image', scheduledAt: '2026-11-18T08:00:00Z',
    publishHold: { at: '2026-11-18T08:00:12Z', lane: 'x', code: 'engine_failure', message: X_400 },
    attempts: [
      { ts: '2026-11-18T07:58:00Z', platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: X_400 },
      { ts: '2026-11-18T07:59:00Z', platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: `${X_400} access_token=abc123secretvalue` },
      { ts: '2026-11-18T08:00:12Z', platform: 'x', action: 'publish', ok: false, errorCode: 'engine_failure', errorMessage: X_400 },
      { ts: '2026-11-18T08:00:13Z', platform: 'linkedin', action: 'publish', ok: true },
    ],
  };
  const findings = [{ platform: 'x', text: 'alt text is missing', code: 'advise.altText', fix: 'edit' }];
  const prompt = agentPrompt({
    post, failure: f(), cls: 'unknown', findings,
    attempts: failureAttempts(post, 'x'), failedCount: failedAttemptCount(post, 'x'), clientName: 'TILL', laneName: 'X',
  });

  it('names the client, campaign, post, lane and platforms', () => {
    expect(prompt).toContain('Client: TILL (till)');
    expect(prompt).toContain('Campaign: launch-2026-11');
    expect(prompt).toContain('Post id: d00-x-en');
    expect(prompt).toContain('Lane: x (X)');
    expect(prompt).toContain('Platforms: x');
  });

  it('carries the failure code, the RAW engine message, the time and the attempt count', () => {
    expect(prompt).toContain('pendpost code: engine_failure');
    expect(prompt).toContain(`Engine message: ${X_400}`);
    expect(prompt).toContain('When: 2026-11-18T08:00:12Z');
    expect(prompt).toContain('Failed attempts: 3');
    expect(prompt).toContain('pendpost stopped retrying (publish hold)');
  });

  it('lists the lane\'s attempts newest first, and only that lane', () => {
    const block = prompt.split('ATTEMPTS (newest first)')[1].split('VALIDATOR')[0];
    expect(block.indexOf('08:00:12Z')).toBeLessThan(block.indexOf('07:58:00Z'));
    expect(block).not.toContain('linkedin');
  });

  it('carries the validator findings and one sentence on what to investigate', () => {
    expect(prompt).toContain('[x] alt text is missing (advise.altText)');
    expect(prompt).toMatch(/WHAT TO INVESTIGATE\n.*platform's current API docs/);
  });

  it('never carries a credential, and never an em or en dash', () => {
    expect(prompt).not.toContain('abc123secretvalue');
    expect(prompt).not.toMatch(/[\u2013\u2014]/);
  });

  it('says so when the validator found nothing', () => {
    const p = agentPrompt({ post, failure: f(), findings: [] });
    expect(p).toContain('none: the validator finds nothing wrong');
  });
});

describe('validatorFindings', () => {
  it('flattens problems with their codes, the failing lane first', () => {
    const validate = { platforms: {
      linkedin: { problems: ['too long'], problemCodes: [{ code: 'validate.liTooLong', fix: 'edit' }] },
      x: { problems: ['no media'], problemCodes: [{ code: 'validate.mediaMissing', fix: 'edit' }] },
    } };
    expect(validatorFindings(validate, 'x').map((v) => v.platform)).toEqual(['x', 'linkedin']);
    expect(validatorFindings(undefined)).toEqual([]);
  });
});
