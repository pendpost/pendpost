import { describe, it, expect } from 'vitest';
import { makeT } from '../i18n.js';
import { approvalNoteText } from '../lateChoice.js';
import { failureKey } from '../failureCopy.js';
import { failureClass } from '../failurePrompt.js';
import { publishRunOutcome } from '../format.js';
import { lineClass, lineReason } from '../needsYouLine.js';
import { LATE_HELD_NOTE } from '../../../../lib/writes.mjs';

const t = makeT('en');
const de = makeT('de-CH');

// fail-late: an approved post that could not go out at its time waits for the owner.
describe('a post that missed its time', () => {
  it('says the engine note in the owner language and leaves any other note alone', () => {
    expect(approvalNoteText(LATE_HELD_NOTE, t)).toMatch(/could not go out at its time/);
    expect(approvalNoteText(LATE_HELD_NOTE, de)).toMatch(/nächsten freien Termin/);
    expect(approvalNoteText('Tighten the hook', de)).toBe('Tighten the hook');
  });

  const failure = { lane: 'facebook', code: 'late_held', message: 'its time passed 90 min ago', terminal: true };
  const post = { id: 'a', platforms: ['instagram', 'facebook'], publishHold: { lane: 'facebook', code: 'late_held' }, lastFailure: failure };

  it('reads as held for Try again, never as a platform refusal', () => {
    expect(failureKey(failure)).toBe('failure.lateHeld');
    expect(failureClass(failure, { held: true })).toBe('retry');
    expect(lineClass(post, failure)).toBe('retry');
    expect(lineReason(t, { post })).toBe('Facebook: missed its time, not sent');
    expect(lineReason(t, { post }, { short: true })).toBe('Facebook: missed its time');
  });

  it('is a marker in a publish run, not a failure', () => {
    const out = publishRunOutcome({ ran: [{ postId: 'a', lane: 'x', ok: false, errorCode: 'late_choice' }] }, 'a');
    expect(out.failure).toBe(null);
    expect(out.fired).toBe(false);
  });
});
