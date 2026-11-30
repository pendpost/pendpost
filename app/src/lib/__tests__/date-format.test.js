import { describe, it, expect, afterEach } from 'vitest';
import { setActiveLocale } from '../i18n.js';
import { fmtTime, fmtFull, fmtRelative, getDateFormat, setDateFormat, setProjectDateFormat, projectDateLocale, dateLocale, fmtFullAs } from '../format.js';

// P6 (owner, 19.11.2026): a Swiss project read "Thu, 11/19/26 · 08:47 PM" because its UI
// language was English. Dates and times now follow the PROJECT's locale and time zone,
// with a per-device override in Settings; the UI language keeps the words.
const ISO = new Date(2026, 10, 19, 20, 47).toISOString(); // Thu 19.11.2026 20:47 local

describe('date and time format', () => {
  afterEach(() => { setDateFormat('auto'); setProjectDateFormat(null, null); setActiveLocale('en'); });

  it('a de-CH project reads the Swiss way, 24-hour, with a four-digit year', () => {
    setProjectDateFormat('de-CH', 'Europe/Zurich');
    expect(dateLocale()).toBe('de-CH');
    expect(fmtFull(ISO)).toMatch(/^Do\.?, 19\.11\.2026 · 20:47$/);
  });

  it('an English project in Zurich gets Swiss dates in English: en-CH', () => {
    setProjectDateFormat('en', 'Europe/Zurich');
    expect(fmtFull(ISO)).toBe('Thu, 19.11.2026 · 20:47');
  });

  it('an English project with no known region keeps the established en-US format', () => {
    setProjectDateFormat('en', 'UTC');
    expect(fmtTime(ISO)).toMatch(/08:47\sPM/);
  });

  it('before the project config loads, the UI language decides (unchanged)', () => {
    setActiveLocale('de-CH');
    expect(dateLocale()).toBe('de-CH');
    setActiveLocale('en');
    expect(dateLocale()).toBe('en-US');
  });

  it('the Settings override beats the project, and only en-US is 12-hour', () => {
    setProjectDateFormat('en', 'Europe/Zurich');
    setDateFormat('en-US');
    expect(getDateFormat()).toBe('en-US');
    expect(fmtTime(ISO)).toMatch(/PM/);
    setDateFormat('en-GB');
    expect(fmtFull(ISO)).toBe('Thu, 19/11/2026 · 20:47');
  });

  it('rejects an unknown override, falling back to auto', () => {
    setDateFormat('bogus');
    expect(getDateFormat()).toBe('auto');
  });

  it('relative times stay in the UI language, whatever the date format', () => {
    setProjectDateFormat('de-CH', 'Europe/Zurich');
    setActiveLocale('en');
    expect(fmtRelative(new Date(Date.now() - 2 * 3600 * 1000).toISOString())).toBe('2 hours ago');
  });

  it('projectDateLocale and fmtFullAs (the Settings samples) are pure', () => {
    expect(projectDateLocale('de-CH', 'UTC')).toBe('de-CH');
    expect(projectDateLocale('de', 'Europe/Berlin')).toBe('de-DE');
    expect(projectDateLocale('', '')).toBe('en-US');
    expect(fmtFullAs('de-CH', ISO)).toMatch(/19\.11\.2026 · 20:47$/);
    expect(getDateFormat()).toBe('auto');
  });
});
