// caller.mjs - who is calling, decided once at the door of /mcp and /api.
//
// Everything behind the door still reads a plain `actor` string, and "owner" in it means the owner:
// he approves, he changes his settings, he manages projects. That is only true because this file lets
// the word through from nobody else. Before, the word was typed by the caller and believed.
//
//   owner    a request with the Studio token (lib/studio-token.mjs)
//   agent    everything else: /mcp with a key (lib/agent-keys.mjs) goes by the name of the key,
//            without a key by the name it typed, and all of those together count as ONE connection
//   none     pendpost itself (scheduler, automatic approval, a tap in Telegram, the review link,
//            the command line): never came through the door, so nothing here applies
//
// Zero-dep: AsyncLocalStorage carries the caller through the call, like the project in context.mjs.
import { AsyncLocalStorage } from 'node:async_hooks';
import { AGENT_KEY_HEADER, AGENT_KEY_PREFIX, findAgentKey, isKeyedActor } from './agent-keys.mjs';
import { isStudioOwner } from './studio-token.mjs';

const als = new AsyncLocalStorage();
export const UNNAMED_AGENT = 'agent:unnamed';
export const NO_KEY = 'none'; // what the connection without a key is called on a post

export const OWNER_CALLER = Object.freeze({ kind: 'owner' });
export const KEYLESS_CALLER = Object.freeze({ kind: 'agent', connection: NO_KEY, name: null });
const UNKNOWN_KEY = Object.freeze({ kind: 'unknown_key' });

export const KEY_UNKNOWN_MESSAGE = 'this agent key is not known to pendpost: it was removed, or the line was copied incompletely. The owner makes a new one in pendpost, Setup, "Your agent".';
export const OWNER_WORD_MESSAGE = 'An agent never counts as the owner, so the typed actor "owner" was not used.';

// The caller of a key given in-process (`--stdio` without a running pendpost).
export function callerOfKey(key) {
  const value = typeof key === 'string' ? key.trim() : '';
  if (!value) return KEYLESS_CALLER;
  const row = findAgentKey(value);
  return row ? { kind: 'agent', connection: row.id, name: row.actor } : UNKNOWN_KEY;
}

// The key an HTTP request carries. Its own header, because Authorization may already hold
// PENDPOST_AUTH_TOKEN; a client that can only send a bearer token may use that instead.
function keyOf(req) {
  const headers = (req && req.headers) || {};
  const own = headers[AGENT_KEY_HEADER];
  if (own !== undefined) return Array.isArray(own) ? own.join(',') : String(own);
  const m = /^Bearer\s+(\S+)$/i.exec(String(headers.authorization || '').trim());
  return m && m[1].startsWith(AGENT_KEY_PREFIX) ? m[1] : '';
}

// /mcp is always an agent, whatever else the request carries. /api is the owner with the Studio token.
export const mcpCaller = (req) => callerOfKey(keyOf(req));
export const apiCaller = (req) => (isStudioOwner(req) ? OWNER_CALLER : mcpCaller(req));

const word = (typed) => String(typed).normalize('NFKC').replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ').trim().toLowerCase();
export const isOwnerWord = (typed) => typeof typed === 'string' && word(typed) === 'owner';

// The name an agent's call goes by. undefined stays undefined without a key, so "actor is required"
// still says so. "reviewer:" is left as it is: every verb refuses it with its own words.
export function agentActor(caller, typed) {
  if (caller.name) return caller.name;
  if (typeof typed !== 'string' || !typed.trim()) return typed;
  const w = word(typed);
  if (w === 'owner') return UNNAMED_AGENT;
  if (/^(policy|scheduler|pendpost|migration)\b/.test(w)) return `agent:${w.replace(/[^a-z0-9]+/g, '-')}`;
  return isKeyedActor(w) ? `${typed.trim()} (no key)` : typed;
}

// Run fn as this caller. The typed name follows with claimActor, once the call has been read.
export const withCaller = (caller, fn) => als.run({ ...caller, actor: caller.kind === 'agent' ? caller.name || UNNAMED_AGENT : null, saidOwner: false }, fn);
export const currentCaller = () => als.getStore() || null;

// What a typed actor counts as in this call. The answer is kept on the call, so a check further in can
// tell the caller's own decision from one pendpost takes meanwhile (automatic approval while an agent
// creates a post).
export function claimActor(typed) {
  const c = als.getStore();
  if (!c || c.kind !== 'agent') return typed;
  if (isOwnerWord(typed)) c.saidOwner = true;
  const actor = agentActor(c, typed);
  if (typeof actor === 'string' && actor.trim()) c.actor = actor.trim();
  return actor;
}

// The name to write down when a call names nobody: the owner, unless an agent is calling.
export function callerName() {
  const c = als.getStore();
  return c && c.kind === 'agent' ? c.actor : 'owner';
}

// --- who wrote the text of a post ---------------------------------------------------------------
// post.agentWriters holds the connections that wrote or changed it (a key's id, or "none"), added by
// planWrite.mjs. A post from before has no list: what an agent created then has an unknown writer.
const writtenByAgent = (post) => typeof post.createdBy === 'string' && post.createdBy.trim() !== ''
  && post.createdBy !== 'owner' && !/^policy:/.test(post.createdBy);
export function writersOf(post) {
  if (Array.isArray(post.agentWriters) && post.agentWriters.length) return post.agentWriters;
  return writtenByAgent(post) ? [NO_KEY] : [];
}
export function noteWriter(post, isNew) {
  const c = als.getStore();
  if (!c || c.kind !== 'agent') return;
  post.agentWriters = [...new Set([...(isNew ? [] : writersOf(post)), c.connection])];
}

// No self-approval, by connection: an agent approves only a text that it cannot have written itself.
// Without a key it could be any of the agents without a key, or one that left its key out.
export function mayNotApprove(post, actor) {
  const c = als.getStore();
  if (!c || c.kind !== 'agent' || String(actor).trim() !== c.actor) return null;
  const writers = writersOf(post);
  if (!writers.length) return null;
  if (c.connection !== NO_KEY && !writers.includes(c.connection) && !writers.includes(NO_KEY)) return null;
  return c.connection === NO_KEY
    ? 'an agent wrote this post, and this connection has no key of its own, so it cannot approve it (no self-approval, whatever name is typed). The owner approves it in pendpost.'
    : 'this agent wrote this post, or it is not known which agent did, so it cannot approve it (no self-approval). The owner approves it in pendpost, or another agent with its own key.';
}
