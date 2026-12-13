// The agent's first look at every publish failure (owner decision 12.12.2026,
// lib/agent-diagnose.mjs): one react-query read over GET /api/agent-diagnose, the twin of
// lib/agentFix.js useAgentFixes. The scheduler starts a look on its own for each NEW failure;
// "Ask agent again" (api.js agentDiagnosePost) starts one by hand. The Needs you tray and the
// post detail's failure banner read the verdict from here.
//
// Keyed per client with the id IN the key (['agentDiagnose', clientId]); ['agentDiagnose', 'all']
// is the All-projects read. Invalidate the ['agentDiagnose'] prefix after an ask so the line
// reads "Agent is looking" at once. It polls fast while a look runs and calmly otherwise.
import { useQuery } from '@tanstack/react-query';
import { useActiveClientId } from './setupByClient.js';

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export const AGENT_DIAGNOSE_RUNNING_POLL_MS = 3_000;
export const AGENT_DIAGNOSE_IDLE_POLL_MS = 30_000;

// Fast while any look runs, calm otherwise. Pure, so the cadence is tested without timers.
export function agentDiagnosePollInterval(data) {
  return data && data.running === true ? AGENT_DIAGNOSE_RUNNING_POLL_MS : AGENT_DIAGNOSE_IDLE_POLL_MS;
}

/**
 * The recent first looks. Default: the active client; `clientId` scopes to one project; `all`
 * reads every active project (data.diagnoses[] flat, each entry carrying its clientId).
 * data: { ok, clientId, autoDiagnose, running, diagnoses: [{ campaign, postId, lane, fingerprint,
 *   state: running|done|failed|unavailable, verdict, cause, action: { type, label?, downgradedFrom? },
 *   startedAt, finishedAt }] }
 */
export function useAgentDiagnoses({ clientId = null, all = false, enabled = true } = {}) {
  const activeClientId = useActiveClientId();
  const id = clientId || activeClientId || null;
  const path = all
    ? '/api/agent-diagnose?all=1'
    : id ? `/api/agent-diagnose?clientId=${encodeURIComponent(id)}` : '/api/agent-diagnose';
  return useQuery({
    queryKey: all ? ['agentDiagnose', 'all'] : ['agentDiagnose', id || 'active'],
    queryFn: () => getJson(path),
    enabled,
    refetchInterval: (query) => agentDiagnosePollInterval(query.state.data),
  });
}

// The failure fingerprint the engine keys a look by (lib/agent-diagnose.mjs failureFingerprint):
// lane + code + the failure's time. A look at an older failure does not speak for a new one.
export function failureFingerprint(f) {
  if (!f) return null;
  return `${f.lane || ''}|${f.code != null ? String(f.code) : ''}|${f.at || ''}`;
}

/**
 * The look that speaks for one post's live failure, or null. Sources, newest first: the GET
 * route's records (`data`), then the compact one a health blocker carries (`fallback`, { state,
 * verdict, action }). A record whose fingerprint names another failure than `failure` is history
 * and returns null (the scheduler looks at the new one within minutes).
 */
export function diagnosisFor(data, { campaign, postId, clientId = null, failure = null, fallback = null } = {}) {
  const list = Array.isArray(data?.diagnoses) ? data.diagnoses : [];
  const rec = list.find((d) => d && d.campaign === campaign && d.postId === postId && (!clientId || !d.clientId || d.clientId === clientId)) || null;
  const pick = rec || (fallback && typeof fallback === 'object' ? fallback : null);
  if (!pick) return null;
  const want = failureFingerprint(failure);
  if (rec && want && rec.fingerprint && rec.fingerprint !== want) return null;
  return pick;
}

// 'done' | 'running' | 'none': what the line shows. A failed or unavailable look, or none at all,
// reads exactly like no agent: the engine's reason and its deterministic fix.
export function diagnosisState(d) {
  if (d?.state === 'done' && d.verdict) return 'done';
  if (d?.state === 'running') return 'running';
  return 'none';
}
