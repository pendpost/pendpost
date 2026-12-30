// answer-ledger.mjs - what went out to whom, so nobody gets two answers (docs/ux/replies-frame.md,
// engine rules 2 and 4). Used by lib/comment-watch.mjs only.
//
// A file of its own, answers.json in the project's folder, and not a part of state.json: every
// process keeps state.json in memory and writes back all of it, so an agent's own pendpost process
// (`pendpost --stdio`) would neither see nor keep what the Studio's process noted. This file is
// read from disk each time. { key: { at, text, actor, maybe?, sending? } }.
//   maybe    the platform did not confirm it; it may be public.
//   sending  written BEFORE the text leaves. If the process dies on the way, it stays and reads as
//            maybe, because then nobody knows.
// It is in no export and no backup (lib/project-copy.mjs copies named files only).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import { atomicWriteJson, logLine } from './util.mjs';

const ANSWERS_MAX = 5000;
// Longer than any answer engine may run (120 s, lib/writes.mjs INBOUND_REPLY_TIMEOUT_MS).
const SENDING_STALE_MS = 5 * 60 * 1000;
const file = () => path.join(activeRoot(), 'answers.json');
const lockFor = (key) => path.join(activeRoot(), `answers.${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}.lock`);

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
// Held by a living process that took it a short while ago.
function held(lock, staleMs) {
  let st;
  try { st = fs.statSync(lock); } catch { return false; }
  if (Math.abs(Date.now() - st.mtimeMs) > staleMs) return false;
  let pid = 0;
  try { pid = Number(fs.readFileSync(lock, 'utf8')); } catch { return false; }
  // Empty: the other process has just made the file and is about to write its number.
  return pid ? alive(pid) : true;
}
function take(lock, staleMs) {
  for (let i = 0; i < 2; i += 1) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); return true; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (held(lock, staleMs)) return false;
      fs.rmSync(lock, { force: true });
    }
  }
  return false;
}
const drop = (lock) => { try { fs.rmSync(lock, { force: true }); } catch { /* it goes stale by itself */ } };

// One answer at a time per message, across every process. null = one is on its way.
export function takeSending(key) {
  const lock = lockFor(key);
  return take(lock, SENDING_STALE_MS) ? () => drop(lock) : null;
}
export const isSending = (key) => held(lockFor(key), SENDING_STALE_MS);

// A file that cannot be opened throws: "cannot tell" must not read as "nothing was sent". One that
// was broken by hand is put aside, as state.json is, or nobody could ever be answered again.
function readAll() {
  let raw;
  try { raw = fs.readFileSync(file(), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return {}; throw err; }
  try {
    const all = JSON.parse(raw);
    if (all && typeof all === 'object' && !Array.isArray(all)) return all;
  } catch { /* put aside below */ }
  fs.renameSync(file(), `${file()}.corrupt-${Date.now()}`);
  logLine('err', 'answers.json was broken and has been put aside; earlier answers are not known any more');
  return {};
}
// An answer nobody confirmed stays until somebody says whether it is there. How long a message can
// still be answered depends on the settings (posts of up to 90 days are read), so no clock ends it.
const isOpen = (a) => Boolean(a.maybe || a.sending);
const fresh = (all, since) => Object.fromEntries(Object.entries(all).filter(([, a]) => a && typeof a === 'object' && (isOpen(a) || (Date.parse(a.at || '') || 0) > since)));
// Past the cap the oldest confirmed answers go first.
function capped(rows) {
  let over = rows.length - ANSWERS_MAX;
  if (over <= 0) return rows;
  const kept = rows.filter(([, a]) => isOpen(a) || (over -= 1) < 0);
  return kept.slice(-ANSWERS_MAX);
}

// What is known since `since` (ms), and every open question. For the lists a file that
// cannot be opened reads as empty; sending asks with strict.
export function readAnswers(since, { strict = false } = {}) {
  try { return fresh(readAll(), since); } catch (err) {
    if (strict) throw err;
    logLine('warn', `answers.json cannot be read: ${(err && err.message) || err}`);
    return {};
  }
}

// Read, change, write in one go, while no other process does the same. Synchronous and short.
function change(edit) {
  const lock = `${file()}.lock`;
  const until = Date.now() + 2000;
  while (!take(lock, 5000)) {
    if (Date.now() > until) throw new Error('answers.json is in use by another process');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  try {
    const all = readAll();
    const next = edit(all);
    if (next) atomicWriteJson(file(), next);
  } finally { drop(lock); }
}
// entry null = forget this key.
export function noteAnswer(key, entry) {
  change((all) => {
    const { [key]: before, ...rest } = all;
    void before;
    return Object.fromEntries(capped([...Object.entries(rest), ...(entry ? [[key, entry]] : [])]));
  });
}
export function pruneAnswers(since) {
  let gone = 0;
  try {
    const all = readAll();
    if (Object.keys(fresh(all, since)).length === Object.keys(all).length) return 0;
    change((now) => { const kept = fresh(now, since); gone = Object.keys(now).length - Object.keys(kept).length; return kept; });
  } catch (err) { logLine('warn', `old answers could not be removed: ${(err && err.message) || err}`); }
  return gone;
}
