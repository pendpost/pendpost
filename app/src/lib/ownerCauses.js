// The causes the engine tells the owner about (lib/messages.mjs messagesOverview), beside the lines
// of the Needs you tray. Pure: no React, no words. A cause is project, network and the failure key
// both sides work out with the same rule (lib/failureKey.js), so a line and a message never disagree.
import { failureKey } from './failureKey.js';

// The causes that no failed post shows: a login that ends, one that could not be renewed, the backup.
const OWN_LINE = (c) => c.kind === 'login' || c.cause === 'renew' || String(c.cause).startsWith('backup.');
const same = (a, b) => a == null || b == null || a === b;

// The engine's cause behind one failure line, or null.
export function causeOfFailure(causes = [], { project = null, lane = null, failure = null } = {}) {
  if (!failure) return null;
  const key = failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode }) || 'failure.generic';
  return causes.find((c) => c.lane === lane && c.cause === key && same(c.project, project)) || null;
}

// Lines of their own for the tray, shaped like its system rows. `own`: the project in view and what
// belongs to no project; `others`: the rest, each line then names its project. One login that several
// projects use is one line, like the one message about it: the project in view's, with all its posts.
export function causeRows(causes = [], { activeClientId = null, allClients = false } = {}) {
  const lines = new Map();
  for (const c of causes.filter(OWN_LINE)) {
    const id = c.also?.length ? [c.lane, c.cause, ...[c.projectName, ...c.also].sort()].join('|') : c.key;
    const first = lines.get(id);
    if (!first) { lines.set(id, c); continue; }
    const kept = c.project === activeClientId ? c : first;
    lines.set(id, { ...kept, count: (first.count || 0) + (c.count || 0) });
  }
  const rows = [...lines.values()].map((c) => ({ key: `cause:${c.key}`, type: 'cause', cause: c }));
  const mine = (r) => allClients || same(r.cause.project, activeClientId);
  return { own: rows.filter(mine), others: rows.filter((r) => !mine(r)) };
}
