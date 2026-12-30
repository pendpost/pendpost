// owner-word.mjs - an agent typed actor "owner" for something only the owner does, and was refused: the
// activity log says so once a minute per action, so a loop cannot push everything else out of the log.
import { withClient } from './context.mjs';
import { activeClientId, clientRoot } from './multi-client.mjs';
import { currentCaller } from './caller.mjs';
import { appendActivity } from './scheduler.mjs';

const QUIET_MS = 60 * 1000;
const last = new Map();

export function noteOwnerWord(what, clientId) {
  const actor = currentCaller()?.actor || null;
  const root = clientRootOf(clientId);
  const key = `${root}|${actor}|${what}`;
  if (!root || Date.now() - (last.get(key) || 0) < QUIET_MS) return;
  if (last.size > 500) last.clear();
  last.set(key, Date.now());
  try {
    withClient(root, () => appendActivity({ campaign: null, postId: null, platform: null, action: 'owner-word-refused', ok: true, errorCode: null, errorMessage: null, reason: what, lateMin: null, actor }));
  } catch { /* the refusal stands without the line */ }
}

function clientRootOf(clientId) {
  try { return clientRoot(clientId ?? activeClientId()); } catch { return null; }
}
