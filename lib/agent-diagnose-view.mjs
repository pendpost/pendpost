// agent-diagnose-view.mjs - the READ side of the agent's first look at a publish failure
// (lib/agent-diagnose.mjs). Pure and import-free on purpose: lib/writes.mjs (pendpost_health's
// Needs-you blockers) and lib/mcp.mjs (plan_get's agentDiagnosis) read the stored verdicts
// through it, and neither may import lib/agent-diagnose.mjs, which imports lib/writes.mjs.
//
// The store is the client's state.json: state.agentDiagnose, keyed by `${campaign}/${postId}`,
// one record per post (the newest look). Never on the post object, so it can never move the
// approval content hash (lib/plans.mjs POST_CONTENT_FIELDS).

// The ONE proposed action a verdict may carry. pendpost validates the agent's pick against what
// the post can actually do (lib/agent-diagnose.mjs allowedActions) before it is stored.
export const DIAGNOSE_ACTIONS = Object.freeze([
  'try_again', 'wait', 'reconnect', 'edit', 'fix_with_agent', 'open_setup', 'post_manually', 'discard', 'none',
]);
export const DIAGNOSE_STATES = Object.freeze(['running', 'done', 'failed', 'unavailable']);

export const diagnoseKey = (campaign, postId) => `${campaign}/${postId}`;

// The store object, or {} (never throws on a malformed state).
export function diagnoseStore(state) {
  const s = state && state.agentDiagnose;
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

// The stored record for one post, or null.
export function diagnosisFor(state, campaign, postId) {
  const rec = diagnoseStore(state)[diagnoseKey(campaign, postId)];
  return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : null;
}

// The public shape of one record (what plan_get, GET /api/agent-diagnose and the tray read).
export function publicDiagnosis(rec) {
  if (!rec) return null;
  return {
    id: rec.id || null,
    clientId: rec.clientId || null,
    campaign: rec.campaign,
    postId: rec.postId,
    lane: rec.lane || null,
    fingerprint: rec.fingerprint || null,
    state: rec.state,
    verdict: rec.verdict || null,
    cause: rec.cause || null,
    action: rec.action && typeof rec.action === 'object' ? { ...rec.action } : null,
    trigger: rec.trigger || 'manual',
    startedAt: rec.startedAt || null,
    finishedAt: rec.finishedAt || null,
    reason: rec.reason || null,
    at: rec.finishedAt || rec.startedAt || null,
  };
}

// The compact form a Needs-you blocker carries: { state, verdict, action } or null.
export function diagnosisSummaryFor(state, campaign, postId) {
  const rec = diagnosisFor(state, campaign, postId);
  if (!rec) return null;
  return {
    state: rec.state,
    verdict: rec.verdict || null,
    action: rec.action && typeof rec.action === 'object' ? { ...rec.action } : null,
  };
}
