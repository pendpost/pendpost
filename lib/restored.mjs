// restored.mjs - a project that came back from a copy (lib/backup.mjs) sends nothing until the owner
// starts it. The mark is a file in the project itself, so it survives a restart, and every path that
// could publish asks here: the scheduler, a publish run, the push to the cloud.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot, withClient } from './context.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { brandAlwaysOn, getConnection } from './cloud-config.mjs';
import { loadState } from './state.mjs';
import { atomicWriteJson, errorBody } from './util.mjs';

export const RESTORED_FILE = 'restored.json';
// A post that may have gone out after the copy was made. The owner looks first (lib/writes.mjs
// treats it like a publish nobody confirmed: only the owner releases it, or marks it posted).
export const RESTORED_CHECK = 'restored_check';
export const RESTORED_CHECK_MESSAGE = 'This project came back from a copy, and this post may have gone out after the copy was made. Look on the network first: if it is there, mark it posted. If not, Try again with confirm: true (owner only) publishes it.';

// { from, copyAt, restoredAt, lanes, startedAt } or null. A mark that cannot be read still holds.
export function restoredInfo(root = activeRoot()) {
  let raw;
  try { raw = fs.readFileSync(path.join(root, RESTORED_FILE), 'utf8'); } catch (err) { return err.code === 'ENOENT' ? null : { startedAt: null }; }
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : { startedAt: null }; } catch { return { startedAt: null }; }
}
export const restoredHeld = (root = activeRoot()) => { const r = restoredInfo(root); return Boolean(r && !r.startedAt); };
export const restoredHoldError = () => errorBody('restored_hold', 'this project came back from a copy and publishes nothing until the owner starts it on the Projects page');
// The project a restored one goes back to, through any number of copies of copies. Two projects with
// the same root have the same posts, so only one of them may publish.
export function rootProject(id) {
  const r = restoredInfo(clientRoot(id));
  return r ? r.root || r.from || id : id;
}
export function relatives(id) {
  const root = rootProject(id);
  return (readRegistry()?.clients || []).filter((c) => c && c.id !== id && rootProject(c.id) === root);
}
// The cloud goes on with what it was given, also when its key is gone from this computer.
export const cloudMaySend = (id) => getConnection().connected && brandAlwaysOn(id);
// Whether a project sends its posts, from this computer or from the cloud. Archived ones count too:
// brought back they would go on.
export function publishes(id) {
  const root = clientRoot(id);
  return !restoredHeld(root) && (cloudMaySend(id) || withClient(root, () => loadState().scheduler?.enabled !== false));
}
export const publishingRelatives = (id) => relatives(id).filter((c) => publishes(c.id));
// The projects this one has to leave the posts to. Normally only one of them is switched on. When a
// state file was lost both look switched on ("no answer" means on): then the one somebody really
// switched on goes first, then the one that was started last.
export function yieldsTo(root = activeRoot()) {
  const me = (readRegistry()?.clients || []).find((c) => c && path.resolve(clientRoot(c.id)) === path.resolve(root));
  const others = me ? publishingRelatives(me.id) : [];
  if (!others.length || !publishes(me.id)) return others;
  const rank = (id) => [cloudMaySend(id) || withClient(clientRoot(id), () => loadState().scheduler?.enabled === true) ? '1' : '0', restoredInfo(clientRoot(id))?.startedAt || '', id].join(' ');
  return others.filter((c) => rank(c.id) > rank(me.id));
}
export const relativeError = (list) => errorBody('needs_confirm', `${list.map((c) => c.displayName || c.id).join(', ')} publishes the same posts. Stop that project first.`, { error: 'original_running', original: list.map((c) => c.displayName || c.id).join(', ') });
export const writeRestored = (root, info) => atomicWriteJson(path.join(root, RESTORED_FILE), info);
