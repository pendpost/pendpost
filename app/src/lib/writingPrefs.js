// How the new post form behaves for the person at this browser (docs/ux/writing-options.html,
// settings table). Never sent anywhere; each value falls back to its default.
import { useSyncExternalStore } from 'react';

const KEY = 'pendpost.writing';
export const WRITING_CHOICES = {
  bring: ['now', 'list'], // an unfinished text: back at once, or it waits in the lines above the form
  keepDays: [30, 7, 90, 0], // 0 = until he deletes it
  ownStart: ['copy', 'empty'], // what a platform's own text starts with
  altReminder: ['on', 'off'], // a word under an empty picture description
};
export const WRITING_DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(WRITING_CHOICES).map(([k, v]) => [k, v[0]])));

let last = { raw: null, value: WRITING_DEFAULTS };
export function getWritingPrefs() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch { /* no storage: the defaults */ }
  if (raw === last.raw) return last.value;
  let stored = {};
  try { stored = JSON.parse(raw) || {}; } catch { /* unreadable: the defaults */ }
  last = { raw, value: Object.fromEntries(Object.entries(WRITING_CHOICES).map(([k, v]) => [k, v.includes(stored[k]) ? stored[k] : v[0]])) };
  return last.value;
}

const listeners = new Set();
export function setWritingPrefs(patch) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...getWritingPrefs(), ...patch })); } catch { /* stays as it was */ }
  listeners.forEach((f) => f());
}
const subscribe = (f) => {
  listeners.add(f);
  window.addEventListener('storage', f);
  return () => { listeners.delete(f); window.removeEventListener('storage', f); };
};
export const useWritingPrefs = () => useSyncExternalStore(subscribe, getWritingPrefs);
