// report-settings.mjs - posting.report: what the report for the client of a project holds
// (docs/ux/s3-reports-frame.md). One choice per project, so the next month looks like the last. The
// switch is posting.beta.reports. NOT owner-only: nothing here approves, publishes or costs.
//   parts     what is in it
//   language  'app' = like pendpost, or 'en' / 'de'
//   best      how many best posts
//   colour    'client' = the project's colour, or 'black'
//   logo      'every' page, or only the 'first'
//   words     the owner's own words, by period: { "2026-11": "...", "2026-Q4": "..." }
export const REPORT_PARTS = Object.freeze({ words: true, sum: true, networks: true, followers: true, best: true, worked: false, came: false, posts: false });
export const REPORT_CHOICES = Object.freeze({ language: Object.freeze(['app', 'en', 'de']), best: Object.freeze([3, 5, 10]), colour: Object.freeze(['client', 'black']), logo: Object.freeze(['every', 'first']) });
export const REPORT_DEFAULTS = Object.freeze({ language: 'app', best: 5, colour: 'client', logo: 'every' });
export const WORDS_MAX = 2000;
const WORDS_KEPT = 60; // periods, the newest, and what is being written now
const KEY_RE = /^(\d{4}(-(\d\d|Q[1-4]|\d\d-\d\d_\d{4}-\d\d-\d\d))?|last-\d{1,3})$/;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const goodWords = ([k, x]) => KEY_RE.test(k) && typeof x === 'string' && x.length <= WORDS_MAX;
const goodPart = ([k, x]) => Object.hasOwn(REPORT_PARTS, k) && typeof x === 'boolean';
const goodChoice = ([k, x]) => Object.hasOwn(REPORT_CHOICES, k) && REPORT_CHOICES[k].includes(x);

// Accepts a PARTIAL subtree.
export const isReportConfig = (v) => isObj(v) && Object.entries(v).every(([k, x]) => (k === 'parts' ? isObj(x) && Object.entries(x).every(goodPart) : k === 'words' ? isObj(x) && Object.entries(x).every(goodWords) : goodChoice([k, x])));
export const REPORT_CONFIG_ERROR = `report must be an object { parts?: { ${Object.keys(REPORT_PARTS).join(', ')}: boolean }, language?: 'app'|'en'|'de', best?: 3|5|10, colour?: 'client'|'black', logo?: 'every'|'first', words?: { "2026-11": text of at most ${WORDS_MAX} characters, "" removes it } }`;

// What is stored, with a default for whatever is missing or broken.
export function readReport(stored) {
  const s = isObj(stored) ? stored : {}; const of = (o, good) => Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(good));
  return { ...REPORT_DEFAULTS, ...of(s, goodChoice), parts: { ...REPORT_PARTS, ...of(s.parts, goodPart) }, words: of(s.words, goodWords) };
}
// A save changes only what it names, so two windows never undo each other.
export function mergeReport(stored, v) {
  const now = readReport(stored); const words = { ...now.words, ...v.words }; const fresh = (k) => Number(Object.hasOwn(v.words || {}, k));
  const kept = Object.entries(words).filter(([, x]) => x.trim()).sort(([a], [b]) => fresh(b) - fresh(a) || (a < b ? 1 : -1)).slice(0, WORDS_KEPT);
  return { ...now, ...v, parts: { ...now.parts, ...v.parts }, words: Object.fromEntries(kept) };
}
