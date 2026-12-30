// What was decided on a message and can still be undone. Hiding and deleting go out 10 seconds
// later (the owner's rule: do it, then Undo, no dialog before it); until then the message is
// already off the list. The clock belongs to the window, not to the page: going to another page
// keeps both the clock and the Undo, and closing the window sends what was decided at once.
import { useSyncExternalStore } from 'react';

export const UNDO_MS = 10_000;
let hidden = new Set();
const jobs = new Set();
const listeners = new Set();
const tell = () => { for (const fn of listeners) fn(); };
export function hideIds(ids) { hidden = new Set([...hidden, ...ids]); tell(); }
export function showIds(ids) { hidden = new Set([...hidden].filter((id) => !ids.includes(id))); tell(); }
export const useHiddenIds = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => hidden);

// run({ closing }) does it for real. Returns the undo, true when it was in time.
export function later(run) {
  const job = { run };
  const go = (closing) => { clearTimeout(job.timer); if (jobs.delete(job)) run({ closing }); };
  job.go = go;
  job.timer = setTimeout(() => go(false), UNDO_MS);
  jobs.add(job);
  return () => { clearTimeout(job.timer); return jobs.delete(job); };
}
export function sendAllNow() { for (const job of [...jobs]) job.go(true); }
if (typeof window !== 'undefined') window.addEventListener('pagehide', sendAllNow);
export function resetPendingActs() { for (const j of jobs) clearTimeout(j.timer); jobs.clear(); hidden = new Set(); tell(); }
