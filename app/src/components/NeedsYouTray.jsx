// NeedsYouTray - the "Needs you" strip at the top of the planner (studio fix flow 2026-11-01,
// package C). It replaces the Readiness panel there: one line per thing the owner must do,
// each with its ONE fix, and nothing at all when there is nothing to do (no celebratory
// empty state; the calm planner IS the all-clear).
//
// Lines, in order:
//   1. the system rows (lib/needsYou.js systemRows), first because each one holds up every
//      post at once: the cloud needs a look -> Check again (POST /api/cloud/recheck), the
//      scheduler is off -> Start, a halted lane -> Resume, a Meta action block -> Setup, the
//      manifest or the settings file cannot be read, an approved post past due that no fix
//      covers -> Open;
//   2. one per root cause (lib/postIssue.js groupIssues, needs-you before blocked, most posts
//      first): "Bluesky not connected · 4 replies [Connect]". A lane-wide fix (connect,
//      reconnect, resume, cloud) runs ONCE for the whole group through IssueFixButton: one
//      connect ceremony releases every post held on that cause. A per-post fix (edit, manual)
//      runs inline for a single post and reviews the posts one by one otherwise. A discard
//      (the Radar reply's thread is gone) stays quiet here (UX round 10): Open is the line's
//      action, beside a neutral trash glyph that asks once, in the line, before it deletes;
//   3. "Agent fixed N posts, ready to approve -> Review" (lib/agentFix.js doneFixes, only the
//      posts still waiting for a fresh approval).
// At scale the tray shows the first three lines and folds the rest into one "n more" row
// that expands in place (polish 2026-11-01), so a long list never pushes the planner away.
// The whole tray folds away too (UX round 10), the same way on a phone and on a desktop: the
// Hide button in its title row puts it away, and the planner header then wears ONE needs-you
// icon (NeedsYouToggle below) with the count that opens it again. A cause that arrives while
// it is folded puts a dot on that icon; the tray itself stays put away until the owner opens
// it. useTrayFold holds the choice per viewer (format.js getTrayCollapsed); with no choice yet
// a phone starts folded, so the first post starts in the first half of the screen.
// Every line has ONE shape (NeedsYouLine.jsx TrayLine): the whole line opens its post or its page
// and ends in the same quiet arrow; a button before it does something else.
// Another project's causes do not mix into the list (P9, 19.11.2026): the project in view
// leads, and every other project folds into ONE line, "pendpost · 2 posts", that opens its own
// lines in place (lib/needsYou.js splitByProject). In All-projects mode every project is in view
// and each line wears its project chip instead.
// The title count is the folded icon's count: the LINES of the project in view (lib/needsYou.js
// needsYouCount), also those behind "n more"; how many posts wait is said in each line. It is worn
// in the SAME needs-you mark in both places (format.js
// NEEDS_YOU_MARK: the halted rose stop + TriangleAlert). The groups and rows arrive as props
// from App, which computes them once for both, so the badge and the tray can never disagree.
import { useCallback, useState } from 'react';
import { useIsPhone } from '../lib/useIsPhone.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Bot, ChevronDown, ChevronUp, CloudAlert, Cloud as CloudIcon, FileWarning, HardDrive, Loader2, PauseCircle, Play, RotateCw, ShieldAlert, Trash2, TriangleAlert } from 'lucide-react';
import { Tip } from './ui/Tooltip.jsx';
import { setSchedulerRunning, deletePost } from '../lib/api.js';
import { tCount, useT } from '../lib/i18n.js';
import { laneLabel, humanizeAction } from '../lib/failureCopy.js';
import { postDisplayTitle, NEEDS_YOU_MARK, getTrayCollapsed, setTrayCollapsed } from '../lib/format.js';
import { needsYouCount, splitByProject, systemLines, withoutTwice } from '../lib/needsYou.js';
import { problemCodeText } from '../lib/blockerText.js';
import { useFixesToApprove } from '../lib/useFixesToApprove.js';
import IssueFixButton from './IssueFixButton.jsx';
import NeedsYouLine, { TrayGear, TrayLine, RunButton } from './NeedsYouLine.jsx';
import { releasePosts } from '../lib/retryPost.js';
import { useAgentDiagnoses, diagnosisFor, diagnosisState } from '../lib/agentDiagnose.js';
import { lineFailure, lineLane, lineReason, groupFailure, groupReason } from '../lib/needsYouLine.js';
import { causeOfFailure } from '../lib/ownerCauses.js';
import { useMessages, useSay } from '../lib/ownerData.js';
import ToldLine from './ToldLine.jsx';
import { FixButton, reasonGone } from './CloudIssues.jsx';
import { PLATFORM_META } from './ui.jsx';
import { Button } from './ui/Button.jsx';
import { TAP_TARGET, PROJECT_CHIP } from './ui/recipes.js';
import { ClientAvatar } from './ClientSwitcher.jsx';
import { showToast } from './AppToast.jsx';

// The fixes that act on a whole cause at once; every other fix acts on one post.
const GROUP_FIXES = new Set(['connect', 'reconnect', 'resume', 'cloud']);
// The causes whose button already says the verb ("Connect", "Reconnect"): on a phone their
// line shortens to "LinkedIn · 4 posts" so the button keeps its place on the same line.
const SHORT_ON_PHONE = new Set(['connect', 'reconnect']);
// The system rows that are a post's failure: each is one NeedsYouLine (reason first, the agent's
// sentence, the one fix).
const FAILURE_ROWS = new Set(['post', 'atRisk']);
// How many lines show before the rest fold into "n more".
export const TRAY_CAP = 3;

const SYSTEM_GLYPH = 'shrink-0 text-zinc-500 dark:text-zinc-400';

function LaneGlyph({ lane, fallback: Fallback = AlertCircle }) {
  const meta = PLATFORM_META[lane];
  if (meta) return <meta.Icon size={15} className={`shrink-0 ${meta.color}`} aria-hidden="true" />;
  return <Fallback size={15} className={SYSTEM_GLYPH} aria-hidden="true" />;
}

// "4 replies" when every post is a Radar reply, "4 posts" otherwise.
function countLabel(posts, t) {
  const n = posts.length;
  const replies = n > 0 && posts.every((p) => p.radarReplyTo);
  const base = replies ? 'tray.count.replies' : 'tray.count.posts';
  return n === 1 ? t(`${base}.one`) : t(base, { count: n });
}

function causeLabel(group, t) {
  const lane = laneLabel(group.lane);
  return t(`tray.cause.${group.fix?.type || 'connect'}`, { lane });
}

// A discard in the tray: the line opens the post, and the trash glyph before the arrow stays neutral
// zinc (the List row and the post keep the red "Discard draft"). One tap asks in the line
// itself, Cancel or Discard draft, never a window.confirm; a failure says so in a toast.
function DiscardAction({ post }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = t('issue.fix.discard');
  const discard = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await deletePost(post.campaign, post.id, false, ...(post.clientId ? [post.clientId] : []));
      queryClient.invalidateQueries({ queryKey: ['plans'] });
      queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
    } catch (err) {
      showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'issue.error.generic' }) });
      setAsking(false);
    } finally {
      setBusy(false);
    }
  };
  if (asking) {
    return (
      <div className="flex items-center gap-1.5" data-tray-discard-confirm="">
        {/* Focus follows the question and lands on the safe answer. */}
        <Button size="sm" variant="ghost" className={TAP_TARGET} onClick={() => setAsking(false)} autoFocus>
          {t('ui.confirm.cancel')}
        </Button>
        <Button size="sm" variant="danger" className={TAP_TARGET} onClick={discard} disabled={busy} aria-busy={busy || undefined}>
          {busy ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}
          {label}
        </Button>
      </div>
    );
  }
  return (
    <Tip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={() => setAsking(true)}
        className={`${TAP_TARGET} grid h-7 w-7 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`}
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </Tip>
  );
}

// One stable key per tray line (the same keys the lines render with), so the folded icon can
// tell a new cause from one the owner already put away.
const groupKey = (group) => `${group.clientId ?? ''}|${group.cause}`;
function trayKeys(groups, system, fixed) {
  return [...system.map((r) => r.key), ...groups.map(groupKey), ...(fixed.length ? ['agent-done'] : [])];
}

// The fold, per viewer. `seen` is the list of keys in view when the owner folded the tray
// (null when it folded by default on a phone: nothing counts as new then).
export function useTrayFold() {
  const phone = useIsPhone();
  const [stored, setStored] = useState(getTrayCollapsed);
  const collapse = useCallback((keys) => { setTrayCollapsed(true, keys); setStored(keys); }, []);
  const open = useCallback(() => { setTrayCollapsed(false); setStored(false); }, []);
  return {
    collapsed: stored === null ? phone : stored !== false,
    seen: Array.isArray(stored) ? stored : null,
    collapse,
    open,
  };
}

// The folded tray: one icon in the planner header, in the needs-you mark with the tray's
// count, that opens the tray again. A rose dot (and "new" in its name) when a cause turned up
// after the owner folded it. Nothing at all when nothing needs the owner.
export function NeedsYouToggle({ groups = [], system = [], posts = [], allClients = false, activeClientId = null, seen = null, onOpen }) {
  const t = useT();
  const fixed = useFixesToApprove(posts, allClients);
  const keys = trayKeys(groups, system, fixed);
  if (!keys.length) return null;
  // The project in view only: another project's causes wait on their own line in the tray.
  const count = needsYouCount(splitByProject(groups, { activeClientId, allClients }).own, system, fixed.length);
  const fresh = Array.isArray(seen) && keys.some((k) => !seen.includes(k));
  const base = count ? t('tray.open', { count }) : t('tray.title');
  const label = fresh ? t('tray.openNew', { label: base }) : base;
  return (
    <Tip label={label}>
      <button
        type="button"
        data-spot="fix-tray"
        data-needs-you-mark=""
        aria-label={label}
        aria-expanded={false}
        aria-controls="planner-tray"
        onClick={onOpen}
        className={`${NEEDS_YOU_MARK} ${TAP_TARGET} h-8 justify-center rounded-xl px-2 transition hover:brightness-95 dark:hover:brightness-110`}
      >
        <TriangleAlert size={14} aria-hidden="true" />
        {count ? <span className="text-xs font-bold tabular-nums">{count}</span> : null}
        {fresh ? <span data-tray-new="" className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white dark:ring-zinc-900" aria-hidden="true" /> : null}
      </button>
    </Tip>
  );
}

export default function NeedsYouTray({
  groups = [], system = [], posts = [], setupReady, allClients = false, activeClientId = null,
  otherCauses = [], onNavigate, onOpenPost, onEdit, onReview, onCollapse,
}) {
  const t = useT();
  const say = useSay();
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Which other projects' lines are open (by client id), each folded by default.
  const [openProjects, setOpenProjects] = useState(() => new Set());
  const fixed = useFixesToApprove(posts, allClients);
  const phone = useIsPhone();
  // The agent's first look at each failure line (lib/agentDiagnose.js): read only while a line
  // could show one.
  const failureRows = system.filter((r) => FAILURE_ROWS.has(r.type));
  // A cause group whose posts already failed reads as a failure line too (rows 3 to 5 of the pick).
  const failingGroups = groups.some((g) => groupFailure(g));
  const hasFailureLines = failureRows.length > 0 || failingGroups;
  const { data: diagnoseData } = useAgentDiagnoses({ all: allClients, enabled: hasFailureLines });
  const { data: hostHealth } = useQuery({ queryKey: ['health'], enabled: false });
  // When the owner was told about a line's cause (ToldLine). Each cause says it once, and while
  // messages are off only the first line does.
  const { data: messages } = useMessages();
  const saidOf = new Set();
  const told = (cause) => {
    const id = messages?.settings?.failures ? cause?.key : cause && 'off';
    if (!id || saidOf.has(id)) return null;
    saidOf.add(id);
    return <ToldLine cause={cause} messages={messages} />;
  };
  const toldOf = (failure, lane, project) => told(causeOfFailure(messages?.causes, { project: project ?? activeClientId, lane, failure }));
  const { own: ownGroups, others } = splitByProject(groups, { activeClientId, allClients });
  const own = withoutTwice(ownGroups, system);
  const count = needsYouCount(own, system, fixed.length);
  if (!groups.length && !system.length && !fixed.length && !otherCauses.length) return null;

  const startScheduler = async () => {
    if (starting) return;
    setStarting(true);
    try {
      await setSchedulerRunning(true);
    } finally {
      setStarting(false);
      queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    }
  };

  // The project is named when it is not obvious: in All-projects mode, or for a cause that
  // belongs to a project other than the one in view.
  const projectChip = (post) => (post?.clientName && (allClients || (post.clientId && post.clientId !== activeClientId)) ? (
    <span className={`${PROJECT_CHIP} ml-2 max-w-[8rem] align-middle`}>
      <ClientAvatar client={{ displayName: post.clientName, accent: post.accent, logo: null }} size={14} />
      <span className="truncate">{post.clientName}</span>
    </span>
  ) : null);

  // The same fix component and variant as the List row's status line (IssueFixButton, its
  // default subtle look, size sm), so a fix looks the same wherever it sits. A per-post fix over
  // several posts has no button: opening the line walks them one by one.
  const groupAction = (group) => {
    const issue = { ...group, lanes: group.lanes || [group.lane], code: null };
    if (group.fix?.type === 'discard' && group.posts.length === 1) {
      return <DiscardAction post={group.posts[0]} />;
    }
    if (GROUP_FIXES.has(group.fix?.type) || group.posts.length === 1) {
      // The group's project rides along, so App re-scopes before Setup opens for it.
      const nav = group.clientId ? (p, platform, opts) => onNavigate?.(p, platform, opts, group.clientId) : onNavigate;
      return <IssueFixButton issue={issue} post={group.posts[0]} onNavigate={nav} onEdit={onEdit} size="sm" />;
    }
    return null;
  };
  // What a cause's line opens: its post, or all of them one after the other.
  const openGroup = ({ posts: list }) => (list.length > 1 ? onOpenPost?.(list[0], list) : onOpenPost?.(list[0]));
  const openGroupLabel = ({ posts: list }) => (list.length > 1 ? t('tray.reviewAria', { count: list.length }) : t('tray.system.open'));

  // A cause no post shows: a login that ends, one that could not be renewed, the backup.
  const causeLine = (cause, named = false) => {
    const lane = cause.lane ? laneLabel(cause.lane) : null;
    let head;
    let more = null;
    if (cause.kind === 'login') {
      head = t(Date.parse(cause.ends) <= Date.now() ? 'msgs.cause.login.over' : 'msgs.cause.login.ends', { lane, day: say.longDay(cause.ends) });
      more = [
        cause.count ? tCount(t, 'msgs.cause.login.posts', cause.count) : '',
        cause.also?.length ? tCount(t, 'msgs.cause.login.also', cause.also.length, { names: cause.also.join(', ') }) : '',
      ].filter(Boolean).join(' ');
    } else if (cause.cause === 'renew') head = t('msgs.cause.renew', { lane });
    else head = t(`msgs.cause.${cause.cause}`);
    const goTo = cause.lane
      ? () => onNavigate?.('setup', cause.lane, null, cause.project && cause.project !== activeClientId ? cause.project : null)
      : () => onNavigate?.('clients', 'backup');
    return (
      <TrayLine
        key={`cause:${cause.key}`}
        data-tray-cause={cause.cause}
        glyph={cause.lane ? <LaneGlyph lane={cause.lane} /> : <HardDrive size={15} className={SYSTEM_GLYPH} aria-hidden="true" />}
        onOpen={goTo}
        openLabel={t(cause.lane ? 'tray.system.openSetup' : 'msgs.cause.backup.open')}
        action={(
          <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={goTo}>
            {t(cause.lane ? 'issue.fix.reconnect' : 'msgs.cause.backup.open')}
          </Button>
        )}
        under={told(cause)}
      >
        <span className="font-semibold">{head}</span>
        {more ? <span className="text-zinc-500 dark:text-zinc-400"> · {more}</span> : null}
        {(named || allClients) && cause.projectName ? <span className={`${PROJECT_CHIP} ml-2 max-w-[10rem] align-middle`}><span className="truncate">{cause.projectName}</span></span> : null}
      </TrayLine>
    );
  };

  const systemRow = (row) => {
    switch (row.type) {
      case 'cloud': {
        // The cloud holds up every always-on project at once: its short reason, the projects
        // it affects, and the one fix a probe can give (Check again, POST /api/cloud/recheck).
        const reasonKey = `delivery.reason.${row.reason}`;
        const reasonText = t(reasonKey) !== reasonKey ? t(reasonKey) : t(row.health === 'red' ? 'delivery.reason.red' : 'delivery.reason.amber');
        return (
          <TrayLine
            key={row.key}
            glyph={<CloudAlert size={15} className={SYSTEM_GLYPH} aria-hidden="true" />}
            action={<FixButton action="recheck" gone={reasonGone(row.reason)} />}
          >
            <span className="block truncate">
              <span className="font-medium">{reasonText}</span>
              {row.names.length ? (
                <span className="text-zinc-500 dark:text-zinc-400"> · {t('tray.cloud.affects', { names: row.names.join(', ') })}</span>
              ) : null}
            </span>
          </TrayLine>
        );
      }
      case 'scheduler': {
        // The same gate as the sidebar toggle (US-ONB-10): with Setup unfinished the scheduler
        // waits, so the row's one step is Setup, said in words, never a greyed-out Start.
        if (setupReady === false) {
          return (
            <TrayLine
              key={row.key}
              glyph={<PauseCircle size={15} className={SYSTEM_GLYPH} aria-hidden="true" />}
              onOpen={() => onNavigate?.('setup')}
              openLabel={t('tray.system.openSetup')}
            >
              {t('tray.system.schedulerWaiting')}
            </TrayLine>
          );
        }
        return (
          <TrayLine
            key={row.key}
            glyph={<PauseCircle size={15} className={SYSTEM_GLYPH} aria-hidden="true" />}
            action={(
              <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={startScheduler} disabled={starting} aria-busy={starting || undefined}>
                {starting ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                {t('tray.system.start')}
              </Button>
            )}
          >
            {t('tray.system.scheduler')}
          </TrayLine>
        );
      }
      case 'resume': {
        const issue = { kind: 'needs-you', lane: row.lane, lanes: [row.lane], clientId: null, cause: `resume:${row.lane}`, code: null, fix: { type: 'resume', lane: row.lane, agent: false } };
        return (
          <TrayLine key={row.key} glyph={<LaneGlyph lane={row.lane} />} action={<IssueFixButton issue={issue} post={null} onNavigate={onNavigate} size="sm" />}>
            {t('tray.cause.resume', { lane: laneLabel(row.lane) })}
          </TrayLine>
        );
      }
      case 'actionBlock':
        return (
          <TrayLine
            key={row.key}
            glyph={<ShieldAlert size={15} className={SYSTEM_GLYPH} aria-hidden="true" />}
            onOpen={() => onNavigate?.('setup', 'meta')}
            openLabel={t('tray.system.openSetup')}
          >
            {t('tray.system.actionBlock', { label: row.label })}
          </TrayLine>
        );
      case 'manifest':
      case 'config':
        return (
          <TrayLine key={row.key} glyph={<FileWarning size={15} className="shrink-0 text-red-700 dark:text-red-300" aria-hidden="true" />}>
            {t(`tray.system.${row.type}`)}
          </TrayLine>
        );
      case 'preflight': {
        // P10: due soon and likely to fail: the post, the first reason in plain words (the
        // engine's line only when the Studio has no sentence for it), and Open post.
        const post = row.post || { campaign: row.campaign, id: row.postId };
        const reason = problemCodeText(t, row.problem) || t('tray.preflight.generic');
        return (
          <TrayLine
            key={row.key}
            glyph={<LaneGlyph lane={row.lane} fallback={ShieldAlert} />}
            onOpen={() => onOpenPost?.(post)}
            openLabel={t('tray.system.open')}
            title={reason}
          >
            <span className="block truncate">
              <span className="font-medium">{postDisplayTitle(row.post, row.postId)}</span>
              <span className="text-zinc-500 dark:text-zinc-400"> · {reason}</span>
            </span>
          </TrayLine>
        );
      }
      case 'atRisk':
      case 'post': {
        // A post that did not go out, one held before its slot, or a lane whose last post failed
        // (P11): the reason first, the agent's first look, the one fix (NeedsYouLine).
        const failure = lineFailure(row);
        const diagnosis = row.postId ? diagnosisFor(diagnoseData, { campaign: row.campaign, postId: row.postId, clientId: row.post?.clientId || null, failure: row.post?.lastFailure ? failure : null, fallback: row.diagnosis }) : null;
        return (
          <NeedsYouLine
            key={row.key}
            row={row}
            diagnosis={diagnosis}
            phone={phone}
            glyph={<LaneGlyph lane={lineLane(row, failure)} fallback={ShieldAlert} />}
            onOpenPost={onOpenPost}
            onEdit={onEdit}
            onNavigate={onNavigate}
            told={toldOf(failure, lineLane(row, failure), row.post?.clientId)}
          />
        );
      }
      case 'heldGroup': {
        // Several posts held before their slots on one cause: one sentence with the count, one
        // Try again for all of them. The line opens them one by one.
        const heldPosts = row.rows.map((r) => r.post);
        const lead = row.rows[0];
        const hostOs = hostHealth?.os || null;
        const releaseAll = async () => {
          try {
            const res = await releasePosts(heldPosts);
            showToast(res.left
              ? { kind: 'error', ...humanizeAction(res.error, t, { fallbackKey: 'issue.error.generic' }), text: t('tray.retry.releasedSome', { count: res.released, left: res.left }) }
              : { kind: 'success', text: t('tray.retry.released', { count: res.released }), duration: 8000 });
          } finally {
            queryClient.invalidateQueries({ queryKey: ['plans'] });
            queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
          }
        };
        return (
          <NeedsYouLine
            key={row.key}
            row={{ ...lead, key: row.key }}
            phone={phone}
            glyph={<LaneGlyph lane={row.lane} fallback={ShieldAlert} />}
            reasonText={lineReason(t, lead, { hostOs, count: heldPosts.length })}
            reasonShort={lineReason(t, lead, { hostOs, short: true })}
            countText={countLabel(heldPosts, t)}
            openLabel={t('tray.reviewAria', { count: heldPosts.length })}
            defaultAction={<RunButton label={t('tray.action.tryAllAgain')} busyLabel={t('tray.retry.busy')} icon={RotateCw} onRun={releaseAll} />}
            onOpen={() => onOpenPost?.(heldPosts[0], heldPosts)}
            told={toldOf(lineFailure(lead), lineLane(lead), lead.post?.clientId)}
            onEdit={onEdit}
            onNavigate={onNavigate}
          />
        );
      }
      case 'cause':
        return causeLine(row.cause);
      default:
        return null;
    }
  };

  // The agent's look that speaks for a group: the newest failing post's answer, else the newest
  // look still running, else none.
  const groupDiagnosis = (group) => {
    const failing = (group.posts || []).filter((p) => p?.lastFailure)
      .sort((a, b) => String(b.lastFailure.at || '').localeCompare(String(a.lastFailure.at || '')));
    const looks = failing.map((p) => diagnosisFor(diagnoseData, { campaign: p.campaign, postId: p.id, clientId: p.clientId || null, failure: p.lastFailure, fallback: p.agentDiagnosis || null }));
    return looks.find((d) => diagnosisState(d) === 'done') || looks.find((d) => diagnosisState(d) === 'running') || null;
  };

  // `nested`: the line sits under its project's line, which already names the project.
  const groupRow = (group, nested = false) => {
    const short = SHORT_ON_PHONE.has(group.fix?.type);
    const gf = groupFailure(group);
    if (gf) {
      // The pick's V2 line for a cause: the newest failure's reason with the count, the agent's
      // sentence (or the newest failing post's title: the count is in the reason already), the
      // group's own fix until the agent answers.
      return (
        <NeedsYouLine
          key={groupKey(group)}
          row={{ key: groupKey(group), type: 'group', campaign: gf.post.campaign, postId: gf.post.id, post: gf.post, lane: gf.failure.lane || group.lane }}
          diagnosis={groupDiagnosis(group)}
          phone={phone}
          glyph={group.fix?.type === 'cloud' ? <CloudIcon size={15} className={SYSTEM_GLYPH} aria-hidden="true" /> : <LaneGlyph lane={group.lane} />}
          reasonText={groupReason(t, group, { hostOs: hostHealth?.os || null })}
          reasonShort={groupReason(t, group, { hostOs: hostHealth?.os || null, short: true })}
          countText={group.posts.length > 1 ? countLabel(group.posts, t) : null}
          defaultAction={groupAction(group)}
          extra={nested ? null : projectChip(group.posts[0])}
          indent={nested}
          onOpen={() => openGroup(group)}
          openLabel={openGroupLabel(group)}
          told={toldOf(gf.failure, gf.failure.lane || group.lane, group.clientId)}
          onEdit={onEdit}
          onNavigate={group.clientId ? (p, platform, opts) => onNavigate?.(p, platform, opts, group.clientId) : onNavigate}
        />
      );
    }
    return (
      <TrayLine
        key={groupKey(group)}
        indent={nested}
        glyph={group.fix?.type === 'cloud' ? <CloudIcon size={15} className={SYSTEM_GLYPH} aria-hidden="true" /> : <LaneGlyph lane={group.lane} />}
        action={groupAction(group)}
        onOpen={() => openGroup(group)}
        openLabel={openGroupLabel(group)}
      >
        <span className="block truncate">
          {/* On a phone a connect cause reads "LinkedIn · 4 posts": the button beside it says
              the verb. From sm up the full cause. */}
          {short ? <span className="font-medium sm:hidden">{laneLabel(group.lane)}</span> : null}
          <span className={`font-medium ${short ? 'hidden sm:inline' : ''}`}>{causeLabel(group, t)}</span>
          <span className="text-zinc-500 dark:text-zinc-400"> · {countLabel(group.posts, t)}</span>
          {nested ? null : projectChip(group.posts[0])}
        </span>
      </TrayLine>
    );
  };

  // One line per other project: its avatar and name, how many of its posts need the owner,
  // and a chevron that opens its own lines right under it.
  const projectLines = (project) => {
    const open = openProjects.has(project.clientId);
    const projectPosts = project.groups.flatMap((g) => g.posts || []);
    const toggle = () => setOpenProjects((prev) => {
      const next = new Set(prev);
      if (next.has(project.clientId)) next.delete(project.clientId); else next.add(project.clientId);
      return next;
    });
    const label = t(open ? 'tray.project.hide' : 'tray.project.show', { name: project.clientName });
    return [
      <TrayLine
        key={`project:${project.clientId}`}
        glyph={<ClientAvatar client={{ displayName: project.clientName, accent: project.accent, logo: null }} size={16} />}
        onOpen={toggle}
        openLabel={label}
        expanded={open}
        openProps={{ 'data-tray-project': project.clientId }}
      >
        <span className="block truncate">
          <span className="font-medium">{project.clientName}</span>
          <span className="text-zinc-500 dark:text-zinc-400"> · {countLabel(projectPosts, t)}</span>
        </span>
      </TrayLine>,
      ...(open ? project.groups.map((g) => groupRow(g, true)) : []),
    ];
  };

  const lines = [
    ...systemLines(system).map(systemRow).filter(Boolean),
    ...own.map((g) => groupRow(g)),
    fixed.length ? (
      <TrayLine
        key="agent-done"
        glyph={<Bot size={15} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />}
        onOpen={() => onReview?.()}
        openLabel={t('tray.review')}
      >
        {fixed.length === 1 ? t('tray.agent.done.one') : t('tray.agent.done', { count: fixed.length })}
      </TrayLine>
    ) : null,
  ].filter(Boolean);
  const foldable = lines.length > TRAY_CAP;
  const hidden = foldable && !expanded ? lines.length - TRAY_CAP : 0;
  const shown = hidden ? lines.slice(0, TRAY_CAP) : lines;

  return (
    <section id="planner-tray" data-spot="fix-tray" data-spot-inset="" aria-labelledby="planner-tray-title" className="glass-panel scroll-mt-4 rounded-2xl px-4 py-2.5">
      <div className="flex items-center gap-2">
        <h2 id="planner-tray-title" className="flex items-center gap-2 pt-0.5 text-sm font-bold tracking-tight">
          {t('tray.title')}
          {count ? (
            <span data-needs-you-mark="" className={`${NEEDS_YOU_MARK} rounded-full px-2 py-0.5`}>
              <TriangleAlert size={12} aria-hidden="true" />
              <span className="text-xs font-bold tabular-nums">{count}</span>
            </span>
          ) : null}
        </h2>
        {hasFailureLines ? <TrayGear onNavigate={onNavigate} /> : null}
        {onCollapse ? (
          <Tip label={t('tray.hide')}>
            <button
              type="button"
              aria-label={t('tray.hide')}
              aria-expanded
              aria-controls="planner-tray"
              data-tray-hide=""
              onClick={() => onCollapse(trayKeys(groups, system, fixed))}
              className={`${TAP_TARGET} ${hasFailureLines ? '' : 'ml-auto'} grid h-7 w-7 shrink-0 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`}
            >
              <ChevronUp size={15} aria-hidden="true" />
            </button>
          </Tip>
        ) : null}
      </div>
      <ul id="planner-tray-list" className="divide-y divide-zinc-900/[0.06] dark:divide-white/10">
        {shown}
        {foldable ? (
          <li className="py-1">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls="planner-tray-list"
              onClick={() => setExpanded((v) => !v)}
              className={`${TAP_TARGET} flex items-center gap-1.5 rounded-lg px-1 py-1 text-xs font-semibold text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white`}
            >
              {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
              {expanded ? t('tray.less') : t('tray.more', { count: lines.length - TRAY_CAP })}
            </button>
          </li>
        ) : null}
        {others.flatMap(projectLines)}
        {otherCauses.map((r) => causeLine(r.cause, true))}
      </ul>
    </section>
  );
}
