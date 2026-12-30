// agent-requests.mjs - an agent was refused, and the owner can allow it with one press.
//
// The refusal of a check (lib/agent-permission.mjs agentMay) is kept as a request. The Studio shows it
// on every page: "Once" lets exactly this call through one time, "From now on" switches the kind on.
// The tool's answer says so, so the agent can tell its owner in one sentence.
//
//   data/agent-requests.json  { v: 1, requests: [{ id, at, project, connection, agent, kind, fullOnly,
//                               about, tool, print, campaign, postId, n, once: <time> | null }] }
//
// `print` is the fingerprint of the call: tool, project, arguments, and the text of the post it names.
// So "Once" for a post is worth nothing any more when somebody changes the post in between.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, atomicWriteJson } from './util.mjs';
import { activeClientId, clientRoot } from './multi-client.mjs';
import { withClient } from './context.mjs';
import { NO_KEY, currentCaller } from './caller.mjs';
import { KINDS, agentMay, permissionOf } from './agent-permission.mjs';
import { findCampaign, postContentHash } from './plans.mjs';
import { isDevReadonly } from './dev-mode.mjs';

const FILE = () => path.join(DATA_ROOT, 'agent-requests.json');
const KEEP = 7 * 86_400_000; // an unanswered request
const ONCE = 86_400_000; // how long "Once" waits for the agent to try again
const MOST = 60;

const nowRows = (rows, now) => rows.filter((r) => r && (r.once ? Date.parse(r.once) + ONCE > now : Date.parse(r.at) + KEEP > now));
export function readRequests(now = Date.now()) {
  try {
    const f = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return Array.isArray(f?.requests) ? nowRows(f.requests, now) : [];
  } catch { return []; } // nothing asked yet, or a broken file: nobody was allowed anything
}
export function writeRequests(requests) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  atomicWriteJson(FILE(), { v: 1, requests: requests.slice(-MOST) });
  try { fs.chmodSync(FILE(), 0o600); } catch { /* a volume without modes */ }
}

const projectOf = (args) => (typeof args.clientId === 'string' && args.clientId.trim() ? args.clientId.trim() : activeClientId());
// Object keys in one order, so the same call has the same fingerprint however it was written down.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
function print(tool, args) {
  const project = projectOf(args);
  const { actor, clientId, confirm, ifRev, ...rest } = args; // eslint-disable-line no-unused-vars
  let text = null;
  if (typeof args.campaign === 'string' && typeof args.postId === 'string') {
    try {
      text = withClient(clientRoot(project), () => {
        const post = (findCampaign(args.campaign).campaign?.posts || []).find((p) => p.id === args.postId);
        return post ? [postContentHash(post), post.scheduledAt, post.cover || null] : null;
      });
    } catch { /* no such project or post: the tool says so */ }
  }
  return crypto.createHash('sha256').update(JSON.stringify([tool, project, sorted(rest), sorted(text)])).digest('hex');
}

// The tools of the two kinds that are on from the start. Off in the Studio = refused for every agent.
const WRITE = /^(plan_(create_post|bulk_write|import|update_post|delete_post|keep_both)|restore_post|reject_post|unschedule|reschedule|mark_posted|edit_published|set_cover|clear_cover|asset_upload|delete_asset|rename_asset|media_cleanup|media_after_post|saved_text_(save|delete)|campaign_(create|set_active|set_internal|update|delete|rename)|discord_schedule_event|radar_queue_reply)$/;
const ANSWER = /^(reply_to_(inbound_event|comment|review)|moderate_comment|react_to_post|send_zap|comment_(resolve|reopen))$/;
export const toolKind = (tool) => (WRITE.test(tool || '') ? 'w' : ANSWER.test(tool || '') ? 'c' : null);
export function closedKind(tool, clientId) {
  const kind = toolKind(tool);
  if (!kind || agentMay(kind, { project: projectOf({ clientId }) }) !== false) return null;
  return { code: 'owner_only', message: `The owner does not let agents ${kind === 'w' ? 'write or change posts' : 'answer comments and messages'} in this project.` };
}

// Before a call: does the owner's "Once" cover exactly this one?
export function giveOnce(tool, args) {
  const c = currentCaller();
  if (!c || c.kind !== 'agent') return false;
  const open = readRequests().filter((r) => r.once && r.connection === c.connection && r.tool === tool);
  if (!open.length) return false;
  const mine = print(tool, args);
  const row = open.find((r) => r.print === mine);
  if (!row) return false;
  c.once = row.kind;
  c.onceId = row.id;
  return true;
}

// After a call: use up a "Once" that worked, or keep the refusal as a request. Returns the sentence for
// the agent, or null.
export function askOwner(tool, args, ok) {
  const c = currentCaller();
  if (!c || c.kind !== 'agent') return null;
  if (ok) {
    if (c.onceId) writeRequests(readRequests().filter((r) => r.id !== c.onceId));
    return null;
  }
  if (!c.wants || isDevReadonly()) return null;
  const { kind, project, fullOnly, about } = c.wants;
  const mine = print(tool, args);
  const now = new Date().toISOString();
  const rows = readRequests();
  const same = rows.find((r) => r.connection === c.connection && r.print === mine);
  if (same) Object.assign(same, { at: now, n: (same.n || 1) + 1, once: null });
  else {
    rows.push({ id: crypto.randomBytes(6).toString('hex'), at: now, project, connection: c.connection, agent: c.actor, kind, fullOnly, about, tool, print: mine,
      campaign: typeof args.campaign === 'string' ? args.campaign : null, postId: typeof args.postId === 'string' ? args.postId : null, n: 1, once: null });
  }
  try { writeRequests(rows); } catch { return null; }
  return c.connection === NO_KEY
    ? 'pendpost now shows the owner this request at the top of every page, and they can allow this one call there. To let you do it from now on they connect you with your own key (Setup, "Your agent"). Tell the owner in one sentence, and send the same call again when they said yes.'
    : 'pendpost now shows the owner this request at the top of every page. They can allow it once or from now on. Tell the owner in one sentence, and send the same call again when they said yes.';
}

// What the Studio shows: one row per agent and kind, the calls behind it in `calls`.
export function openRequests() {
  const groups = new Map();
  for (const r of readRequests()) {
    if (r.once || !KINDS.includes(r.kind)) continue;
    const key = `${r.project}|${r.connection}|${r.agent}|${r.kind}|${r.fullOnly}`;
    if (!groups.has(key)) groups.set(key, { id: r.id, project: r.project, agent: r.agent, keyed: r.connection !== NO_KEY, kind: r.kind, fullOnly: r.fullOnly === true, asksCost: r.kind === 'm' && permissionOf(r.project).cost === 'ask', at: r.at, calls: [] });
    const g = groups.get(key);
    if (r.at > g.at) g.at = r.at;
    g.calls.push({ id: r.id, tool: r.tool, about: r.about || null, campaign: r.campaign, postId: r.postId, at: r.at });
  }
  return [...groups.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}
