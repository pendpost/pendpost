// Text that is not saved yet, kept in this browser (docs/ux/writing-frame.md, D). One entry per
// project, tab and post. Nothing here is ever sent anywhere; an entry goes once a save worked, the
// owner starts empty, or it is older than he wants them kept (30 days unless he says otherwise; 0 = never).
import { getWritingPrefs, WRITING_DEFAULTS } from './writingPrefs.js';

export const KEEP_DAYS = WRITING_DEFAULTS.keepDays;
const PREFIX = 'pendpost.kept.';
const DAY_MS = 86_400_000;

export const newKeptId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// True when the entry is stored. False = this browser does not keep texts (private window, full).
export function writeKept(entry) {
  try {
    localStorage.setItem(PREFIX + entry.id, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

export function dropKept(id) {
  try { localStorage.removeItem(PREFIX + id); } catch { /* nothing stored, nothing to drop */ }
}

// The project's kept texts, newest first. Expired and unreadable ones are removed on the way.
export function listKept(client, { now = Date.now(), days = getWritingPrefs().keepDays } = {}) {
  const rows = [];
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k) => k?.startsWith(PREFIX));
    for (const key of keys) {
      let row = null;
      try { row = JSON.parse(localStorage.getItem(key)); } catch { /* unreadable */ }
      if (!row?.id || !row.values || (days && now - row.at > days * DAY_MS)) localStorage.removeItem(key);
      else if (row.client === client) rows.push(row);
    }
  } catch { /* no storage: nothing kept */ }
  return rows.sort((a, b) => b.at - a.at);
}

// ---- one text, one tab: a browser lock per kept text, freed when its tab closes or crashes ----
const held = new Map(); // id -> { release, timer }
const LOCK = (id) => PREFIX + id;

// Hold a kept text for this tab. `steal` takes it from the tab that has it; onLost tells the tab
// that lost it. A browser without locks always says yes.
export function holdKept(id, { steal = false, onLost } = {}) {
  const mine = held.get(id);
  if (mine) {
    clearTimeout(mine.timer);
    mine.timer = null;
    mine.onLost = onLost;
    return Promise.resolve(true);
  }
  if (!globalThis.navigator?.locks) return Promise.resolve(true);
  return new Promise((answer) => {
    navigator.locks.request(LOCK(id), steal ? { steal: true } : { ifAvailable: true }, (lock) => {
      if (!lock) { answer(false); return undefined; }
      return new Promise((release) => {
        held.set(id, { release, timer: null, onLost });
        answer(true);
      });
    }).catch(() => {
      const row = held.get(id);
      held.delete(id);
      if (row) row.onLost?.();
      else answer(true);
    });
  });
}

// Freed a moment later, so a form that closes and opens again in the same tab keeps its text.
export function releaseKept(id) {
  const row = held.get(id);
  if (!row || row.timer) return;
  row.timer = setTimeout(() => { held.delete(id); row.release(); }, 50);
}

// The ids another tab has open right now.
export async function heldElsewhere() {
  if (!globalThis.navigator?.locks?.query) return new Set();
  const { held: all = [] } = await navigator.locks.query();
  return new Set(all.map((l) => l.name).filter((n) => n.startsWith(PREFIX)).map((n) => n.slice(PREFIX.length)).filter((id) => !held.has(id)));
}

// ---- a post that changed while its text was being written ----
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export const changedKeys = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !same(a?.[k], b?.[k]));

// base: the post when the writing began. mine: what stands in the form. now: the post today.
// Only the owner changed a field: his stays. Only the post changed: the new value goes in and is
// named (`taken`). Both changed it: his stays in the form and the other one is handed back
// (`conflicts`), so neither is lost.
export function mergeKept(base, mine, now) {
  const values = { ...now };
  const taken = [];
  const conflicts = [];
  for (const k of Object.keys(now)) {
    const his = k in mine && !same(mine[k], base[k]);
    const other = k in base && !same(now[k], base[k]);
    if (his) {
      values[k] = mine[k];
      if (other && !same(mine[k], now[k])) conflicts.push({ key: k, theirs: now[k] });
    } else if (other) taken.push(k);
  }
  return { values, taken, conflicts };
}
