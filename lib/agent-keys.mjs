// agent-keys.mjs - one key per agent connection (docs/planning/briefs/s3-agent-key.md).
//
// An agent used to say who it is by typing it, so it could type a second name, or "owner". Now "Connect
// an agent" makes a key, and lib/caller.mjs knows the connection by that key.
//
//   data/agent-keys.json   { v: 1, keys: [{ id, name, actor, fingerprint, createdAt, usedAt }] }   (0600)
//
// Only the SHA-256 fingerprint is stored: the key itself is 32 random bytes, shown once and never
// again. The file belongs to the installation, like data/backup.json: it is in no config_get, no
// backup, no project copy and no log. Making and removing a key needs the Studio token
// (lib/api.mjs, ownerOnly), and there is no MCP tool for either.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, atomicWriteJson, errorBody, logLine } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';

export const AGENT_KEY_HEADER = 'x-pendpost-agent-key';
export const AGENT_KEY_ENV = 'PENDPOST_AGENT_KEY';
export const AGENT_KEY_PREFIX = 'pp_';
export const AGENT_NAME_MAX = 40;
const KEYS_MAX = 50;
const VERSION = 1;
const USED_EVERY = 60 * 60 * 1000; // "last used" is written at most once an hour
const FILE = () => path.join(DATA_ROOT, 'agent-keys.json');
// Names pendpost uses for itself: a connection called "fix" would look like its own repair job.
const TAKEN = /^(owner|you|unnamed|unknown|agent|mcp|ui|policy|reviewer|client|scheduler|pendpost|fix|diagnose|reconciler|migration|radar(-.*)?|engage(-.*)?)$/;

const fingerprint = (key) => crypto.createHash('sha256').update(key, 'utf8').digest('hex');

// null = there is a file that must not be replaced: it cannot be read, or a newer pendpost wrote it.
function readFile() {
  let raw;
  try { raw = fs.readFileSync(FILE(), 'utf8'); } catch (err) { return err.code === 'ENOENT' ? { v: VERSION, keys: [] } : null; }
  try {
    const f = JSON.parse(raw);
    return f && typeof f === 'object' && !(f.v > VERSION) && Array.isArray(f.keys) ? f : null;
  } catch { return null; }
}

function writeFile(f) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  atomicWriteJson(FILE(), f);
  try { fs.chmodSync(FILE(), 0o600); } catch { /* a volume without modes */ }
}

const unreadable = () => errorBody('config_unreadable', 'data/agent-keys.json cannot be read, so no key was changed. Repair or remove the file.');
const shown = ({ id, name, actor, createdAt, usedAt }) => ({ id, name, actor, createdAt, usedAt: usedAt || null });

// "Claude Code" -> "agent:claude-code": the name every post and log line carries.
export function actorOfName(name) {
  const slug = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `agent:${slug}` : null;
}

export function listAgentKeys() {
  const f = readFile();
  return f ? { ok: true, keys: f.keys.map(shown) } : unreadable();
}

export function createAgentKey({ name } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'this pendpost is read only');
  const label = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  const actor = actorOfName(label);
  if (!actor || label.length > AGENT_NAME_MAX) return errorBody('invalid_input', `name must hold a letter or a digit and at most ${AGENT_NAME_MAX} characters`);
  if (TAKEN.test(actor.slice('agent:'.length))) return errorBody('conflict', `pendpost uses the name "${label}" itself. Choose another one.`, { field: 'name', reason: 'reserved' });
  const f = readFile();
  if (!f) return unreadable();
  if (f.keys.some((k) => k.actor === actor)) return errorBody('conflict', `there is already an agent called "${label}". Choose another name, or remove the old key first.`, { field: 'name', reason: 'taken' });
  if (f.keys.length >= KEYS_MAX) return errorBody('invalid_input', `at most ${KEYS_MAX} keys. Remove one you no longer use.`);
  const key = AGENT_KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  const row = { id: crypto.randomBytes(6).toString('hex'), name: label, actor, fingerprint: fingerprint(key), createdAt: new Date().toISOString(), usedAt: null };
  try { writeFile({ ...f, keys: [...f.keys, row] }); } catch (err) { return errorBody('engine_failure', `the key could not be stored: ${err.code || 'write failed'}`); }
  logLine('api', `agent key made for "${label}"`);
  return { ok: true, agent: shown(row), key };
}

export function removeAgentKey({ id } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'this pendpost is read only');
  const f = readFile();
  if (!f) return unreadable();
  const row = f.keys.find((k) => k.id === id);
  if (!row) return errorBody('not_found', 'there is no such key');
  try { writeFile({ ...f, keys: f.keys.filter((k) => k !== row) }); } catch (err) { return errorBody('engine_failure', `the key could not be removed: ${err.code || 'write failed'}`); }
  logLine('api', `agent key removed for "${row.name}"`);
  return { ok: true, agent: shown(row) };
}

// The connection behind a key, or null. Both sides are hashes, compared in constant time.
export function findAgentKey(key) {
  if (typeof key !== 'string' || !key.startsWith(AGENT_KEY_PREFIX) || key.length > 200) return null;
  const f = readFile();
  if (!f) return null;
  const mine = Buffer.from(fingerprint(key), 'hex');
  const row = f.keys.find((k) => {
    const theirs = Buffer.from(String(k.fingerprint || ''), 'hex');
    return theirs.length === mine.length && crypto.timingSafeEqual(theirs, mine);
  });
  if (!row) return null;
  if (!isDevReadonly() && !(Date.now() - Date.parse(row.usedAt || 0) < USED_EVERY)) {
    try { row.usedAt = new Date().toISOString(); writeFile(f); } catch { /* only a date */ }
  }
  return shown(row);
}

// True when a typed name belongs to a key, so a connection without that key cannot wear it.
export function isKeyedActor(actor) {
  const f = readFile();
  const want = actorOfName(String(actor).replace(/^\s*agent\s*:/i, ''));
  return Boolean(f && want && f.keys.some((k) => k.actor === want));
}
