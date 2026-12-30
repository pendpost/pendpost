// A half-written answer stays (docs/ux/replies-frame.md A-1.1): the text is kept per message in this
// browser, so closing the field, the page or the Studio loses nothing. What is being sent, and what
// went wrong with it, lives beside it in memory, so the list, the post's own panel and a field that
// was closed and opened again all show the same.
import { useSyncExternalStore } from 'react';

const KEY = 'pendpost.replies.drafts';
const KEEP_MS = 30 * 86400_000;
const MAX = 200;
const listeners = new Set();
let drafts = null;
let broken = false;
const states = new Map();

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return Object.fromEntries(Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}).filter(([, d]) => d && typeof d.text === 'string' && Date.now() - (d.at || 0) < KEEP_MS));
  } catch { return {}; }
}
const all = () => { if (!drafts) drafts = read(); return drafts; };
const tell = () => { for (const fn of listeners) fn(); };

export const draftOf = (id) => all()[id]?.text || '';
export function setDraft(id, text) {
  // Another window may have written since: take its drafts along.
  const { [id]: old, ...rest } = broken ? all() : read();
  void old;
  drafts = text ? Object.fromEntries([...Object.entries(rest), [id, { text, at: Date.now() }]].slice(-MAX)) : rest;
  try { localStorage.setItem(KEY, JSON.stringify(drafts)); } catch { broken = true; /* storage is off or full: the texts stay for as long as this window is open */ }
  tell();
}

// { busy, problem }: one at a time per message, whichever field it is sent from.
const CALM = Object.freeze({});
export const sendState = (id) => states.get(id) || CALM;
export function setSendState(id, next) {
  if (next) states.set(id, next); else states.delete(id);
  tell();
}

function subscribe(fn) {
  listeners.add(fn);
  const onStorage = (e) => { if (e.key === KEY) { drafts = null; fn(); } };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(fn); window.removeEventListener('storage', onStorage); };
}
export const useDraft = (id) => useSyncExternalStore(subscribe, () => draftOf(id));
export const useSendState = (id) => useSyncExternalStore(subscribe, () => sendState(id));
export function resetReplyDrafts() { drafts = null; broken = false; states.clear(); tell(); }
