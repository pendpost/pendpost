// needsYouLine - what ONE failure line of the Needs you tray says and offers (owner's pick
// 12.12.2026, docs/ux/failure-explain-frame.md, placement V2). Pure: no React; `t` is passed in.
//
// A failure line (a post that did not go out, a post held before its slot, a lane whose last post
// failed) leads with the REASON in bold, never cut: "X: not sent, this Mac was offline 28.11 23:29
// to 02:54". Where the post name used to sit, the agent's verdict joins it once the agent answered
// (lib/agentDiagnose.js); the post name then moves to the hover title. Its one button is the
// agent's proposed action when it answered, otherwise the deterministic fix of the failure's class:
//   retry     Try again (the same-time reschedule retry the post detail banner uses)
//   wait      "retries 05:30" + Try now (YouTube's daily upload limit, any ride-out with a time)
//   content   Open in editor
//   reconnect Reconnect
//   setup     Open Setup
//   stopped   Copy and post yourself (opens the post, whose banner holds the mark-posted path)
//   unknown   Copy prompt (the platform gave no reason: the owner's agent is the way in)
import { failureKey, failureStatus, laneLabel } from './failureCopy.js';
import { failureClass } from './failurePrompt.js';
import { fmtSoon, fmtWindow, fmtDayMonth } from './format.js';
import { tCount } from './i18n.js';

// The failure a line is about: the post's own lastFailure when the post is loaded (code, lane,
// time), else the engine's clean reason from the blocker (params.reason) on the row's lane.
export function lineFailure(row) {
  const post = row?.post || null;
  if (post?.lastFailure) return post.lastFailure;
  const lane = row?.lane || post?.platforms?.[0] || null;
  if (!row?.reason && !lane) return null;
  return { lane, code: row?.code ?? null, message: row?.reason || null, at: row?.at || null, terminal: true };
}

// The lane a line names: the failure's, else the row's, else the post's first platform.
export function lineLane(row, failure = lineFailure(row)) {
  return failure?.lane || row?.lane || row?.post?.platforms?.[0] || null;
}

// When pendpost tries again on its own (lib/publish-hold.mjs publishRetry.nextAt), or null. A held
// post has no time: nothing retries it.
export function retryAtOf(post) {
  if (!post || post.publishHold) return null;
  const at = post.publishRetry?.nextAt;
  return at && Number.isFinite(Date.parse(at)) ? at : null;
}

// The newest run of failed attempts on the lane, oldest to newest: { from, to, count } or null.
// It is the offline window of the ENOTFOUND case ("23:29 to 02:54, 9 tries").
export function failureWindow(post, lane) {
  const rows = (Array.isArray(post?.attempts) ? post.attempts : []).filter((a) => a && (!lane || !a.platform || a.platform === lane));
  const run = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].ok !== false) break;
    run.unshift(rows[i]);
  }
  const stamps = run.map((a) => a.ts).filter((ts) => Number.isFinite(Date.parse(ts || '')));
  if (!stamps.length) return null;
  return { from: stamps[0], to: stamps[stamps.length - 1], count: run.length };
}

// No name lookup at all: the request never left the machine (the 28.11 X case).
const OFFLINE_RE = /\bENOTFOUND\b|\bEAI_AGAIN\b|getaddrinfo|\bENETUNREACH\b|\bENETDOWN\b/i;
export const isOfflineFailure = (f) => OFFLINE_RE.test(`${f?.code ?? ''} ${f?.message ?? ''}`);

// The line's class (see the header). The engine's recovery wins (it classified the failure), then
// a ride-out with a retry time, then lib/failurePrompt.js failureClass.
export function lineClass(post, failure) {
  if (!failure) return 'unknown';
  if (retryAtOf(post)) return 'wait';
  // Nobody confirmed it: he looks first, in the post (components/BlueskyPost.jsx MaybeOut).
  if (failure.code === 'publish_unconfirmed' && ['linkedin', 'bluesky'].includes(failure.lane)) return 'look';
  const recovery = failure.recovery || null;
  if (recovery === 'reconnect') return 'reconnect';
  if (recovery === 'edit') return 'content';
  if (recovery === 'manual') return 'stopped';
  if (recovery === 'cloud') return 'setup';
  const cls = failureClass({ ...failure, terminal: true }, { held: Boolean(post?.publishHold) || failure.terminal !== false });
  return cls === 'retrying' ? 'retry' : cls;
}

// The cause a held post folds on (lib/needsYou.js foldHeldRows): only one whose fix is Try again,
// since that button can act for all of them at once. An edit or a reconnect keeps its own line.
export function retryCause(row) {
  const failure = lineFailure(row);
  if (lineClass(row.post, failure) !== 'retry') return null;
  return failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode }) || null;
}

// failureKey -> the short reason key (tray.reason.*), for the keys the tray can say in a few words.
const SHORT = {
  'failure.server': 'tray.reason.server',
  'failure.rateLimit': 'tray.reason.rateLimit',
  'failure.expired': 'tray.reason.expired',
  'failure.scope': 'tray.reason.scope',
  'failure.credits': 'tray.reason.credits',
  'failure.tooLarge': 'tray.reason.tooLarge',
  'failure.media': 'tray.reason.media',
  'failure.mediaUrlDead': 'tray.reason.mediaUrlDead',
  'failure.processing': 'tray.reason.processing',
  'failure.lateHeld': 'tray.reason.lateHeld',
  'failure.apiDisabled': 'tray.reason.apiDisabled',
  'failure.notConfigured': 'tray.reason.notConnected',
  'issue.notConnected': 'tray.reason.notConnected',
};
// The keys that only restate a status: the platform named no cause.
const REFUSED = new Set(['failure.rejected', 'failure.forbidden', 'failure.notFound']);

// The device word for "this Mac was offline": the machine pendpost RUNS on (GET /api/health os,
// "darwin 25.6.0"), the Mac by name, any other machine "this computer". Without that fact the
// browser's own machine stands in (the usual case: the Studio on the same Mac); a phone viewing
// the Studio never names itself.
export function deviceKey(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '', hostOs = null) {
  if (typeof hostOs === 'string' && hostOs.trim()) return /^darwin\b/i.test(hostOs.trim()) ? 'tray.device.mac' : 'tray.device.computer';
  return /Mac OS X|Macintosh/.test(String(ua || '')) && !/iPhone|iPad/.test(String(ua || '')) ? 'tray.device.mac' : 'tray.device.computer';
}

/**
 * The bold reason of a failure line, one plain sentence that leads with the lane. Never a raw
 * JSON fragment and never "Open post": it reads the post's attempts and retry time where they say
 * more than the code (the offline window, the upload-limit retry).
 * `count`: how many posts wait behind it (an at-risk lane, a cause group), said in the sentence.
 * `short`: the phone form (owner's pick, phone): every reason key carries a `.short` twin, without
 * the dates and the count; the full sentence stays in the line's title.
 */
export function lineReason(t, row, { ua, hostOs, count = 0, short = false } = {}) {
  const post = row?.post || null;
  const failure = lineFailure(row);
  const lane = laneLabel(lineLane(row, failure)) || t('failure.platform');
  const say = (key, vars = {}) => {
    if (short) return t(`${key}.short`, { lane, ...vars });
    const text = t(key, { lane, ...vars });
    return count > 0 ? tCount(t, 'tray.reason.withCount', count, { reason: text, count }) : text;
  };
  if (!failure) return say('tray.reason.generic');
  const key = failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode });
  const retryAt = retryAtOf(post);
  if (key === 'failure.uploadLimit') {
    // The count sits between the limit and the retry time: "used up, 12 posts wait, tries again 05:30".
    if (retryAt && count > 0 && !short) return tCount(t, 'tray.reason.uploadLimitRetryCount', count, { lane, count, when: fmtSoon(retryAt) });
    return retryAt ? say('tray.reason.uploadLimitRetry', { when: fmtSoon(retryAt) }) : say('tray.reason.uploadLimit');
  }
  if (key === 'failure.network') {
    if (isOfflineFailure(failure)) {
      const w = failureWindow(post, failure.lane || null);
      const device = t(deviceKey(ua, hostOs));
      return w ? say('tray.reason.offlineWindow', { device, window: fmtWindow(w.from, w.to) }) : say('tray.reason.offline', { device });
    }
    return say('tray.reason.network');
  }
  // A post longer than the account takes ("tweet is 311 chars ... X caps posts at 280", or the
  // validator's "caption 311 > 280"): the two numbers say it all.
  const over = charLimitOf(failure.message);
  if (over) return say('tray.reason.tooLong', { count: over.count, limit: over.limit });
  if (key === 'failure.expired' && failure.at) {
    const date = fmtDayMonth(failure.at);
    if (date) return say('tray.reason.expiredOn', { date });
  }
  if (key === 'failure.unconfirmed') return say('tray.reason.unconfirmed');
  if (SHORT[key]) return say(SHORT[key]);
  if (!key || REFUSED.has(key)) {
    const status = failureStatus(failure.message);
    if (status) return say('tray.reason.refusedStatus', { status });
    if (key) return say('tray.reason.refused');
  }
  return say('tray.reason.generic');
}

// Whether the line's reason says more than the generic failure sentence: the offline window, the
// character count against the limit, the date a sign-in expired. The post detail banner leads
// with lineReason for these, so the tray and the banner tell the same story.
export function reasonSaysMore(failure) {
  if (!failure) return false;
  if (isOfflineFailure(failure)) return true;
  if (charLimitOf(failure.message)) return true;
  return failureKey({ message: failure.message, code: failure.code, haltCode: failure.haltCode }) === 'failure.expired' && Boolean(failure.at);
}

// "311 > 280" out of a too-long refusal: { count, limit } or null.
const CHAR_LIMIT_RES = [
  /\b(\d{2,6}) chars?\b[^.]*?\bat (\d{2,6})\b/i,
  /\bcaption (\d{2,6}) ?> ?(\d{2,6})\b/i,
  /\b(\d{2,6}) characters?\b[^.]*?\b(?:limit|max(?:imum)?|takes|caps?)\D{0,12}(\d{2,6})\b/i,
];
export function charLimitOf(message) {
  const s = String(message || '');
  for (const re of CHAR_LIMIT_RES) {
    const m = s.match(re);
    if (m && Number(m[1]) > Number(m[2])) return { count: Number(m[1]), limit: Number(m[2]) };
  }
  return null;
}

// The failure a cause GROUP leads with: its newest failing post's, or null when no post in it has
// failed yet (a lane never connected, a post blocked before its slot: that line stays as it is).
export function groupFailure(group) {
  if (!group || group.kind === 'blocked') return null;
  let best = null;
  for (const post of group?.posts || []) {
    const f = post?.lastFailure;
    if (!f || (!f.message && f.code == null)) continue;
    if (!best || String(f.at || '') > String(best.failure.at || '')) best = { post, failure: f };
  }
  return best;
}

// A group's bold reason: the newest failure's reason, with how many posts wait behind it.
export function groupReason(t, group, { hostOs, short = false } = {}) {
  const gf = groupFailure(group);
  if (!gf) return null;
  const n = group.posts.length;
  return lineReason(t, { post: gf.post, lane: gf.failure.lane || group.lane }, { hostOs, short, count: n > 1 ? n : 0 });
}

// The agent's proposed action (lib/agent-diagnose-view.mjs DIAGNOSE_ACTIONS) as the line's button.
// The button ALWAYS says the Studio's word for the validated type, never the agent's own label:
// that label is model output written after reading platform error text a third party can shape,
// so "Try again" could sit on another action. The agent's words appear only in its verdict
// sentence, shown as text. An unknown type reads as none (opens the post).
export const ACTION_KEYS = Object.freeze({
  try_again: 'tray.action.tryAgain',
  wait: 'tray.action.keepPlan',
  reconnect: 'issue.fix.reconnect',
  edit: 'issue.fix.edit',
  fix_with_agent: 'issue.fix.agent',
  open_setup: 'postDetail.failure.openSetup',
  post_manually: 'tray.action.postYourself',
  discard: 'tray.system.open',
  none: 'tray.system.open',
});
export function agentAction(diagnosis, t) {
  const raw = diagnosis?.action?.type;
  const type = Object.prototype.hasOwnProperty.call(ACTION_KEYS, raw) ? raw : 'none';
  return { type, label: t(ACTION_KEYS[type]) };
}

// The deterministic button of a class (no agent answer): { kind, labelKey } where kind names the
// handler. null when the line's button is Copy prompt (unknown).
export function deterministicFix(cls) {
  switch (cls) {
    case 'wait': return { kind: 'retry', labelKey: 'tray.action.tryNow' };
    case 'retry': return { kind: 'retry', labelKey: 'tray.action.tryAgain' };
    case 'content': return { kind: 'edit', labelKey: 'issue.fix.edit' };
    case 'reconnect': return { kind: 'reconnect', labelKey: 'issue.fix.reconnect' };
    case 'setup': return { kind: 'setup', labelKey: 'postDetail.failure.openSetup' };
    case 'look': return { kind: 'open', labelKey: 'tray.system.open' };
    case 'stopped': return { kind: 'open', labelKey: 'tray.action.postYourself' };
    default: return null;
  }
}

// The fingerprint a "Keep the plan" snooze remembers: lane + code + failure time, the engine's key.
export function lineFingerprint(row) {
  const f = lineFailure(row);
  if (!f) return null;
  return `${f.lane || ''}|${f.code != null ? String(f.code) : ''}|${f.at || ''}`;
}

// Until when "Keep the plan" puts the line away: the retry time, else a day from now.
export function snoozeUntil(row, now = Date.now()) {
  return retryAtOf(row?.post) || new Date(now + 86_400_000).toISOString();
}
