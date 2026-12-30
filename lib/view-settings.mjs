// view-settings.mjs - what each user wants to see on a page of the Studio (docs/ux/numbers-frame.md,
// "His pick"): stored by pendpost on this computer and not in the browser, so it is the same in every
// browser and after an update. It holds for all projects and is part of the backup of the
// installation (lib/backup.mjs), never of the copy of a project.
//
//   data/view-settings.json   { v: 1, users: { owner: { numbers: { sections: { tiles: true }, period, first } } } }
//
// Only what was changed is stored, so a section that comes with an update takes its own default. Two
// windows: every write changes the keys it names and nothing else. A key this version does not know
// is not used and not thrown away, a newer pendpost may have written it.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, atomicWriteJson, errorBody, logLine } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';

const VERSION = 1;
const USER = 'owner'; // one person per installation today
const FILE = () => path.join(DATA_ROOT, 'view-settings.json');
const isObj = (o) => Boolean(o) && typeof o === 'object' && !Array.isArray(o);

// The sections of the numbers page in their fixed order, with what is on at first.
export const NUMBERS_SECTIONS = Object.freeze({ answer: true, networks: true, best: true, posts: true, tiles: false, chart: false, brought: false, table: false, audience: true, digest: true });
// The periods of the numbers page, by name (lib/numbers.mjs periodOf).
export const NUMBERS_PERIODS = Object.freeze(['7', '30', '90', 'this_month', 'last_month', 'this_year']);
const PAGES = { numbers: { sections: NUMBERS_SECTIONS, fields: { period: { choices: NUMBERS_PERIODS, first: '30' }, first: { choices: ['views', 'reactions'], first: 'views' } } } };

// null = there is a file that must not be replaced: it cannot be opened, or a newer pendpost wrote it.
function readFile() {
  let raw;
  try { raw = fs.readFileSync(FILE(), 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { v: VERSION, users: {} } : null; }
  try {
    const doc = JSON.parse(raw);
    if (isObj(doc) && isObj(doc.users)) return doc.v > VERSION ? null : doc;
  } catch { /* put aside below */ }
  try { fs.renameSync(FILE(), `${FILE()}.corrupt-${Date.now()}`); } catch { return null; }
  logLine('err', 'view-settings.json was broken and has been put aside, the pages open as at first');
  return { v: VERSION, users: {} };
}

function view(doc, page) {
  const p = PAGES[page]; const mine = doc?.users?.[USER]?.[page]; const own = isObj(mine) ? mine : {};
  const on = isObj(own.sections) ? own.sections : {};
  return {
    ok: true, page,
    sections: Object.fromEntries(Object.entries(p.sections).map(([k, first]) => [k, typeof on[k] === 'boolean' ? on[k] : first])),
    ...Object.fromEntries(Object.entries(p.fields).map(([k, f]) => [k, f.choices.includes(own[k]) ? own[k] : f.first])),
    defaults: { sections: p.sections, ...Object.fromEntries(Object.entries(p.fields).map(([k, f]) => [k, f.first])) },
  };
}

export function getViewSettings({ page = 'numbers' } = {}) {
  if (!Object.hasOwn(PAGES, page)) return errorBody('invalid_input', `page must be one of ${Object.keys(PAGES).join(', ')}`);
  return view(readFile(), page);
}

// { page, sections: { tiles: true }, period, first } changes only these; { reset: true } puts the
// sections back to how they are at first.
export function setViewSettings({ page = 'numbers', sections, reset = false, ...fields } = {}) {
  if (!Object.hasOwn(PAGES, page)) return errorBody('invalid_input', `page must be one of ${Object.keys(PAGES).join(', ')}`);
  const p = PAGES[page];
  if (sections !== undefined && !(isObj(sections) && Object.entries(sections).every(([k, v]) => Object.hasOwn(p.sections, k) && typeof v === 'boolean'))) return errorBody('invalid_input', `sections must be true or false for: ${Object.keys(p.sections).join(', ')}`);
  for (const [k, v] of Object.entries(fields)) {
    if (!Object.hasOwn(p.fields, k)) return errorBody('invalid_input', `unknown setting ${k}`);
    if (!p.fields[k].choices.includes(v)) return errorBody('invalid_input', `${k} must be one of ${p.fields[k].choices.join(', ')}`);
  }
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance does not change what you see');
  const doc = readFile();
  if (!doc) return errorBody('engine_failure', 'the settings of this page cannot be stored', { error: 'not_stored' });
  const user = isObj(doc.users[USER]) ? doc.users[USER] : (doc.users[USER] = {});
  const own = isObj(user[page]) ? user[page] : (user[page] = {});
  const stored = isObj(own.sections) ? own.sections : {};
  const kept = reset ? Object.fromEntries(Object.entries(stored).filter(([k]) => !Object.hasOwn(p.sections, k))) : stored;
  own.sections = { ...kept, ...sections };
  Object.assign(own, fields);
  try { fs.mkdirSync(DATA_ROOT, { recursive: true }); atomicWriteJson(FILE(), doc); } catch (err) {
    logLine('warn', `view-settings.json: ${err.code || err.message}`);
    return errorBody('engine_failure', 'the settings of this page cannot be stored', { error: 'not_stored' });
  }
  return view(doc, page);
}

// For the backup of the installation, and the way back: only onto a pendpost that has none yet.
export const snapshotViewSettings = () => { const d = readFile(); return d && Object.keys(d.users).length ? d : null; };
export function bringBackViewSettings(doc) {
  if (!isObj(doc) || doc.v !== VERSION || !isObj(doc.users) || fs.existsSync(FILE())) return false;
  try { atomicWriteJson(FILE(), { v: VERSION, users: doc.users }); return true; } catch { return false; }
}
