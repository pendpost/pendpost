// The "Needs you" tray model (studio fix flow 2026-11-01, package C). Pure: no React, no t.
//
// The tray at the top of the planner, the header badge and the needs-you status filter all
// read ONE set, so the number on the badge is the number of lines the tray draws:
//   - every post that needs the owner, grouped by root cause (lib/postIssue.js groupIssues);
//   - the system rows the old Readiness panel carried, from the pendpost-health blocker codes
//     (lib/writes.mjs pendpostHealth): the scheduler is off, a lane is halted, the manifest or
//     the settings file cannot be read, a Meta action block, an approved post that is past
//     due and not out, and one held before its slot, when no post fix already covers it;
//   - the cloud, when a project in view runs on it and it needs a look that a recheck can
//     clear (unreachable, not publishing, plan unreadable, a paused flag).
// Lanes that are simply not connected yet (blocker.lane.notConnected / unproven / failed) are
// NOT tray rows: with no post waiting on them they are setup homework and stay on Setup. A
// lane that blocks a post shows through that post's group ("Telegram not connected · 2 posts").
import { postIssue } from './postIssue.js';
import { postDisplayState } from './format.js';
import { retryCause } from './needsYouLine.js';

// The cloud reasons a fresh probe can clear (POST /api/cloud/recheck, MCP twin cloud_recheck):
// the same set components/CloudIssues.jsx REASON_ACTION maps to 'recheck'.
export const CLOUD_RECHECK_REASONS = new Set(['cloud_unreachable', 'worker_stale', 'subscription_failed', 'flag_divergence']);

// The cloud system row (polish 2026-11-01): a cloud that needs a look while a project in view
// runs on it (amber or red health, lib/deliveryState.js) with a reason a recheck can clear.
// `cloud` is useDeliveryState().cloud: { count, names, health, reason }.
export function cloudRow(cloud) {
  if (!cloud || !(cloud.count > 0)) return null;
  if (cloud.health !== 'amber' && cloud.health !== 'red') return null;
  if (!CLOUD_RECHECK_REASONS.has(cloud.reason)) return null;
  return { key: 'cloud', type: 'cloud', health: cloud.health, reason: cloud.reason, names: Array.isArray(cloud.names) ? cloud.names : [] };
}

// systemRows(health, { posts, groups, setupFor, activeClientId, cloud }) => [{ key, type, ... }]
//   type: 'cloud' (health, reason, names) | 'scheduler' | 'resume' (lane) | 'manifest' (error)
//       | 'config' (error) | 'actionBlock' (label)
//       | 'post' (campaign, postId, post, lane, reason, diagnosis, held: true for a post held
//         before its slot, blocker.publishHeld)
//       | 'atRisk' (lane, campaign, postId, post, count, reason, code, at, diagnosis)
//       | 'preflight' (lane, campaign, postId, post, problem: { code, params }, reason, count)
// `groups` dedupes a lane-wide halt the post groups already resume; `posts` + `setupFor` decide
// whether a stuck post is already covered by its own fix (or still retrying on its own).
// `cloud` (the delivery state's cloud side) adds the cloud row first: it holds up every
// always-on project at once.
export function systemRows(health, { posts = [], groups = [], setupFor = null, activeClientId = null, cloud = null } = {}) {
  const rows = [];
  const fromCloud = cloudRow(cloud);
  if (fromCloud) rows.push(fromCloud);
  if (!health || !Array.isArray(health.blockerCodes)) return rows;
  const resumed = new Set(groups.filter((g) => g?.fix?.type === 'resume').map((g) => g.lane));
  const setupOf = (p) => (typeof setupFor === 'function' ? setupFor(p) : setupFor);
  const seen = new Set(rows.map((r) => r.key));
  const push = (row) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const b of health.blockerCodes) {
    switch (b?.code) {
      case 'blocker.schedulerOff':
        push({ key: 'scheduler', type: 'scheduler' });
        break;
      case 'blocker.laneBlocked': {
        const lane = b.params?.platform;
        if (lane && !resumed.has(lane)) push({ key: `halt:${lane}`, type: 'resume', lane, reason: b.params?.reason || null });
        break;
      }
      case 'blocker.manifest':
        push({ key: 'manifest', type: 'manifest', error: b.params?.error || null });
        break;
      case 'blocker.config':
        push({ key: 'config', type: 'config', error: b.params?.error || null });
        break;
      case 'blocker.lane.blocked':
        push({ key: `block:${b.params?.label || ''}`, type: 'actionBlock', label: b.params?.label || '' });
        break;
      case 'blocker.overdueUnpublished': {
        const campaign = b.params?.campaign;
        const postId = b.params?.postId;
        if (!campaign || !postId) break;
        // health describes the active project, so match its posts only.
        const post = posts.find((p) => p.campaign === campaign && p.id === postId
          && (!p.clientId || !activeClientId || p.clientId === activeClientId)) || null;
        // A post with its own fix already shows in its group; one pendpost still retries on
        // its own needs nothing from the owner yet.
        if (post && (postIssue(post, setupOf(post)) || postDisplayState(post) === 'publish-retrying')) break;
        push({ key: `post:${campaign}/${postId}`, type: 'post', campaign, postId, post, lane: post?.platforms?.[0] || null, reason: b.params?.reason || null, diagnosis: b.params?.diagnosis || null });
        break;
      }
      case 'blocker.publishHeld': {
        // A post held BEFORE its slot (owner, 12.12.2026): no overdue count names it, so the
        // engine sends it as its own row. The same 'post' line as an overdue one, flagged held.
        const campaign = b.params?.campaign;
        const postId = b.params?.postId;
        if (!campaign || !postId) break;
        const post = posts.find((p) => p.campaign === campaign && p.id === postId
          && (!p.clientId || !activeClientId || p.clientId === activeClientId)) || null;
        if (post && postIssue(post, setupOf(post))) break;
        push({ key: `post:${campaign}/${postId}`, type: 'post', held: true, campaign, postId, post, lane: b.params?.platform || post?.platforms?.[0] || null, reason: b.params?.reason || null, diagnosis: b.params?.diagnosis || null });
        break;
      }
      case 'blocker.preflight': {
        // P10: the pre-flight run before the slot found a problem: ONE row per post, its first
        // reason ({ code, params } for the Studio's sentence), and the post to open.
        const campaign = b.params?.campaign;
        const postId = b.params?.postId;
        if (!campaign || !postId) break;
        const post = posts.find((p) => p.campaign === campaign && p.id === postId
          && (!p.clientId || !activeClientId || p.clientId === activeClientId)) || null;
        // A post that already shows in its own group (its lane not connected or failing) is
        // not asked about twice; that group's fix is the same step.
        if (post && postIssue(post, setupOf(post))) break;
        push({ key: `preflight:${campaign}/${postId}`, type: 'preflight', campaign, postId, post, lane: b.params?.platform || post?.platforms?.[0] || null, problem: b.params?.problem || null, reason: b.params?.reason || null, count: Number(b.params?.count) || 1 });
        break;
      }
      case 'blocker.laneAtRisk': {
        // P11: one row per lane whose last publish failed, with how many upcoming posts share
        // it and the failed post to open (lib/lane-risk.mjs). Clears on the lane's next success.
        const lane = b.params?.platform;
        if (!lane) break;
        const campaign = b.params?.campaign;
        const postId = b.params?.postId;
        const post = posts.find((p) => p.campaign === campaign && p.id === postId
          && (!p.clientId || !activeClientId || p.clientId === activeClientId)) || null;
        push({ key: `risk:${lane}`, type: 'atRisk', lane, campaign, postId, post, count: Number(b.params?.count) || 0, reason: b.params?.reason || null, code: b.params?.code ?? null, at: b.params?.at || null, diagnosis: b.params?.diagnosis || null });
        break;
      }
      default:
        break;
    }
  }
  return rows;
}

// P9 (owner, 19.11.2026): with TILL active the badge said 7 while the tray showed three lines,
// two of them the pendpost project's. The tray now leads with the project in view and folds
// every other project into one line with its own count; the badge counts the project in view.
//   own:    the causes of the active project (and any cause with no project);
//   others: [{ clientId, clientName, accent, groups }], one per other project, in the order
//           their first cause ranks (groupIssues order).
// In All-projects mode every project is in view: everything is `own`, each line names its
// project with a chip.
export function splitByProject(groups = [], { activeClientId = null, allClients = false } = {}) {
  if (allClients || !activeClientId) return { own: groups, others: [] };
  const own = [];
  const others = new Map();
  for (const g of groups) {
    const id = g?.clientId;
    if (!id || id === activeClientId) { own.push(g); continue; }
    if (!others.has(id)) {
      const first = g.posts?.[0] || {};
      others.set(id, { clientId: id, clientName: first.clientName || id, accent: first.accent || null, groups: [] });
    }
    others.get(id).groups.push(g);
  }
  return { own, others: [...others.values()] };
}

// Posts held before their slots on ONE cause read as one line (owner, 28.12.2026: 13 videos behind
// the same YouTube limit filled the tray with 13 copies of one sentence). `causeOf(row)` names the
// cause, or null for a row that keeps its own line. A row that is folded with others becomes
// { type: 'heldGroup', key, lane, rows } at the place of its first member, nearest slot first; a
// lone row stays as it is.
export function foldHeldRows(rows = [], causeOf = () => null) {
  const byCause = new Map();
  for (const row of rows) {
    const cause = row?.type === 'post' && row.held && row.post ? causeOf(row) : null;
    if (!cause) continue;
    const key = `${row.post.clientId || ''}|${row.lane || ''}|${cause}`;
    if (!byCause.has(key)) byCause.set(key, []);
    byCause.get(key).push(row);
  }
  const first = new Map();
  const folded = new Set();
  for (const [key, members] of byCause) {
    if (members.length < 2) continue;
    members.forEach((m) => folded.add(m));
    const sorted = [...members].sort((a, b) => Date.parse(a.post.scheduledAt || 0) - Date.parse(b.post.scheduledAt || 0));
    first.set(members[0], { key: `held:${key}`, type: 'heldGroup', lane: members[0].lane, rows: sorted });
  }
  return rows.flatMap((row) => (first.has(row) ? [first.get(row)] : folded.has(row) ? [] : [row]));
}

// The system rows as the tray draws them, one entry per line.
export const systemLines = (rows = []) => foldHeldRows(rows, retryCause);

// One failed post, one line. When more posts wait on the same network, the network's line names the
// failure, opens that post and says how many wait, so the post does not stand there a second time.
export function withoutTwice(groups = [], rows = []) {
  const said = new Set(rows.filter((r) => r?.type === 'atRisk' && r.post).map((r) => `${r.lane}|${r.campaign}/${r.postId}|${r.post.clientId || ''}`));
  if (!said.size) return groups;
  return groups.filter((g) => !(g.posts?.length === 1 && said.has(`${g.lane}|${g.posts[0].campaign}/${g.posts[0].id}|${g.posts[0].clientId || ''}`)));
}

// The one count (owner, 28.12.2026: the badge said 7 over two lines): the tray's LINES, also those
// behind "n more". One per cause, one per system line, one when agent fixes wait for approval
// (`fixes`: how many posts). How many posts wait behind a line is said in that line's words.
// Pass the project in view's groups only (splitByProject `own`): another project keeps its own
// line and its own number.
export function needsYouCount(groups = [], rows = [], fixes = 0) {
  return withoutTwice(groups, rows).length + systemLines(rows).length + (fixes ? 1 : 0);
}

// The rows the viewer put away with "Keep the plan" (format.js snoozeTrayLine) stay out of the
// tray AND the count until their time, or until a NEW failure (another fingerprint) arrives on
// them. `fingerprintOf(row)` is lib/needsYouLine.js lineFingerprint.
export function withoutSnoozed(rows = [], snoozes = {}, fingerprintOf = () => null, now = Date.now()) {
  if (!snoozes || !Object.keys(snoozes).length) return rows;
  return rows.filter((row) => {
    const s = snoozes[row?.key];
    if (!s || !(Date.parse(s.until || '') > now)) return true;
    const fp = fingerprintOf(row);
    return Boolean(s.fingerprint && fp && s.fingerprint !== fp);
  });
}
