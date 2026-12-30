import { describe, it, expect, beforeEach } from 'vitest';
import { getWritingPrefs, setWritingPrefs, WRITING_CHOICES, WRITING_DEFAULTS } from '../writingPrefs.js';
import { writeKept, listKept } from '../keptText.js';

const DAY = 86_400_000;
beforeEach(() => localStorage.clear());

describe('writing settings', () => {
  it('starts with the proposed defaults', () => {
    expect(WRITING_DEFAULTS).toEqual({ bring: 'now', keepDays: 30, ownStart: 'copy', altReminder: 'on' });
    expect(getWritingPrefs()).toEqual(WRITING_DEFAULTS);
  });
  it.each(Object.entries(WRITING_CHOICES).flatMap(([k, v]) => v.map((x) => [k, x])))('%s = %s is kept, the others stay', (k, x) => {
    setWritingPrefs({ [k]: x });
    expect(getWritingPrefs()).toEqual({ ...WRITING_DEFAULTS, [k]: x });
  });
  it('an unknown or broken value falls back to the default', () => {
    localStorage.setItem('pendpost.writing', '{"keepDays":3,"bring":"list"}');
    expect(getWritingPrefs()).toEqual({ ...WRITING_DEFAULTS, bring: 'list' });
    localStorage.setItem('pendpost.writing', '{');
    expect(getWritingPrefs()).toEqual(WRITING_DEFAULTS);
  });
  it.each([[7, 6, 8], [30, 29, 31], [90, 89, 91]])('%i days: kept after %i, gone after %i', (days, yes, no) => {
    setWritingPrefs({ keepDays: days });
    const row = (id, age) => ({ id, client: 'a', kind: 'post', at: Date.now() - age * DAY, values: { caption: 'x' } });
    writeKept(row('in', yes)); writeKept(row('out', no));
    expect(listKept('a').map((r) => r.id)).toEqual(['in']);
  });
  it('until he deletes them: never too old', () => {
    setWritingPrefs({ keepDays: 0 });
    writeKept({ id: 'old', client: 'a', kind: 'post', at: Date.now() - 900 * DAY, values: { caption: 'x' } });
    expect(listKept('a')).toHaveLength(1);
  });
});
