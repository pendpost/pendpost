// actionError - what the post detail says when one of its actions fails, and the prompt the
// owner copies for their agent about it.
//
// The owner's dead end (19.11.2026, d00-x-en): a second "Try again" while the scheduler was
// still running came back { code: 'in_flight', message: 'a publish run is already in progress',
// retryAfter: 60 } and the Studio said only "That did not work. Please try again.", with the
// reason behind a "?". Here every action failure names its reason in the sentence itself:
//   - a refusal the Studio has its own sentence for (lib/failureCopy.js humanizeAction: the
//     approve refusals, a timeout, the network) keeps it;
//   - in_flight says a run is under way and carries retryAfter, so the detail can count down,
//     hold its publish buttons and refresh the post when the run ends;
//   - config_unreadable says publishing is on hold and why;
//   - anything else names the click in plain words and puts the server's exact answer in the
//     bar's Details disclosure (selectable, one tap, never only a hover "?"), and never says a
//     bare "please try again".
import { humanizeAction } from './failureCopy.js';
import { redactSecrets } from './failurePrompt.js';

// The action a failure came from -> its button's own label, so the sentence names the click.
const ACTION_LABEL_KEYS = {
  publishNow: 'postDetail.action.publishNowIdle',
  tryAgain: 'postDetail.action.tryAgainIdle',
  approve: 'approvals.action.approve',
  markPosted: 'postDetail.action.markIdle',
  verify: 'postDetail.action.verifyIdle',
  save: 'postDetail.action.saveIdle',
};

export const IN_FLIGHT_DEFAULT_S = 60;

export function actionLabel(action, t) {
  return action && ACTION_LABEL_KEYS[action] ? t(ACTION_LABEL_KEYS[action]) : t('postDetail.error.thisAction');
}

// The alert for a failed action: { text, raw, code, action, retryAfter?, recovery?, lane?,
// blocking? }, or null for the user-cancel sentinel. `raw` stays the server's untouched line.
// `label`: the clicked control's own words, when it is not one of the named actions above
// (a ⋯ menu item such as "Create Discord event").
export function describeActionError(err, t, { action = null, label: clickLabel = null } = {}) {
  if (!err || err.canceled === true) return null;
  const raw = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : null;
  const base = { code: err.code ?? null, action: action || clickLabel, rawMessage: raw };
  if (err.code === 'in_flight') {
    const s = Number(err.retryAfter);
    return { ...base, text: t('postDetail.error.inFlight'), raw: null, retryAfter: Number.isFinite(s) && s > 0 ? Math.round(s) : IN_FLIGHT_DEFAULT_S };
  }
  if (err.code === 'config_unreadable') return { ...base, text: t('postDetail.error.configUnreadable'), raw };
  const h = humanizeAction(err, t, { fallbackKey: 'error.action' });
  if (h.known) return { ...base, ...h };
  // No sentence of our own for this refusal: say which click failed, in plain words, and put
  // the server's exact answer one tap away (the detail bar's Details disclosure renders `raw`,
  // selectable), never only behind a hover "?" and never spliced into the sentence.
  const label = action ? actionLabel(action, t) : clickLabel || actionLabel(null, t);
  return {
    ...base,
    ...h,
    text: t(raw ? 'postDetail.error.withDetails' : 'postDetail.error.noReason', { action: label }),
    raw,
  };
}

// The brief for the owner's coding agent about a failed action. English, house dash only.
export function actionErrorPrompt({ post, error, actionName = null, clientName = null }) {
  const e = error || {};
  const clientId = post?.clientId || null;
  const client = clientName && clientId ? `${clientName} (${clientId})` : clientName || clientId || 'the active project';
  const f = post?.lastFailure || null;
  const lines = [
    'An action on a post in the pendpost Studio failed. Find out why and tell me what to do.',
    'Do not publish, retry, approve or edit the post yourself; I decide that after reading your answer.',
    '',
    'POST',
    `- Client: ${redactSecrets(client)}`,
    `- Campaign: ${post?.campaign || 'unknown'}`,
    `- Post id: ${post?.id || 'unknown'}`,
    `- Platforms: ${(post?.platforms || []).join(', ') || 'none'}`,
    '',
    'THE ACTION',
    `- Action: ${actionName || e.action || 'unknown'}`,
    `- Error code: ${e.code ? redactSecrets(e.code) : 'none'}`,
    `- Server message: ${e.rawMessage ? redactSecrets(e.rawMessage) : 'none'}`,
    e.retryAfter ? `- Retry after: ${e.retryAfter} s` : null,
    `- What the Studio showed: ${redactSecrets(e.text || '')}`,
  ];
  if (f) {
    lines.push('', 'THE POST\'S LAST PUBLISH FAILURE',
      `- Lane: ${f.lane || 'unknown'}`,
      `- pendpost code: ${f.code != null ? redactSecrets(f.code) : 'none'}`,
      `- Engine message: ${f.message ? redactSecrets(f.message) : 'none recorded'}`,
      `- When: ${f.at || 'unknown'}`);
  }
  const scope = clientId ? `, clientId "${clientId}"` : '';
  lines.push('', 'WHAT TO INVESTIGATE',
    e.code === 'in_flight'
      ? 'A publish run was already in progress; check activity_log for what that run did with this post and whether it is safe to try again.'
      : 'Find out why the server refused or failed this action, from the error code and message, the post\'s state and activity_log.',
    '',
    `Useful pendpost MCP tools (read-only): plan_get, platform_validate and activity_log with campaign "${post?.campaign || ''}", postId "${post?.id || ''}"${scope}.`);
  return lines.filter((l) => l !== null).join('\n');
}
