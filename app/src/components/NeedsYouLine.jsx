// The lines of the Needs you tray. TrayLine is the shape every line shares, NeedsYouLine the failure
// line built on it (owner's pick 12.12.2026, placement V2, docs/ux/failure-explain-pick.html). The
// words come from lib/needsYouLine.js:
//   [lane glyph] **reason, never cut** · <grey: the agent's sentence | Agent is looking | post name>
//                                                          [button] [copy-prompt glyph]  >
// The WHOLE line opens its post (owner, 28.12.2026) and ends in the same quiet arrow; a button
// stands before the arrow only when it does something other than open the line.
// The grey part yields first. Once the agent answered, its sentence takes the post name's place
// (the name moves to the hover title) and its ONE proposed action takes the button; before that
// the button is the deterministic fix of the failure's class, and Copy prompt when the platform
// gave no reason. The viewer's tray gear (TrayGear below) moves the sentence onto a second line or
// behind a neutral "Why" chip, and hides the copy glyph.
// Phone: the reason and the button on line 1, the agent's sentence (or "Agent is looking") on a
// line under it; no copy glyph.
import { useId, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ChevronDown, ChevronRight, ChevronUp, Clock, Loader2, RotateCw, Settings as Cog } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { Tip } from './ui/Tooltip.jsx';
import { Popover, PopoverTrigger, PopoverContent } from './ui/Popover.jsx';
import { Button } from './ui/Button.jsx';
import { Select } from './ui/Select.jsx';
import { FIELD } from './ui/tokens.js';
import { TAP_TARGET } from './ui/recipes.js';
import { useConfirm } from './ui/confirm.jsx';
import { showToast } from './AppToast.jsx';
import IssueFixButton from './IssueFixButton.jsx';
import { CopyPromptButton } from './FailureTools.jsx';
import { humanizeAction, humanizeFailure, laneLabel } from '../lib/failureCopy.js';
import { agentPrompt, failureAttempts, failedAttemptCount } from '../lib/failurePrompt.js';
import { diagnosisState } from '../lib/agentDiagnose.js';
import { retryPost, retryToast } from '../lib/retryPost.js';
import {
  lineFailure, lineLane, lineClass, lineReason, retryAtOf, agentAction, deterministicFix, lineFingerprint, snoozeUntil,
} from '../lib/needsYouLine.js';
import {
  postDisplayTitle, setupIdOf, fmtSoon, getTrayView, setTrayView, subscribeTrayView, TRAY_PLACEMENTS,
  getTraySnoozes, subscribeTraySnoozes, snoozeTrayLine, unsnoozeTrayLine,
} from '../lib/format.js';

// The viewer's tray view and snoozes, live across every reader (format.js keeps them in-module).
export function useTrayView() {
  return useSyncExternalStore(subscribeTrayView, getTrayView, getTrayView);
}
export function useTraySnoozes() {
  return useSyncExternalStore(subscribeTraySnoozes, getTraySnoozes, getTraySnoozes);
}

const ICON_BTN = `${TAP_TARGET} grid h-7 w-7 shrink-0 place-items-center rounded-xl text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-white`;

// One tray line: glyph, the words, then the actions, on ONE line at every width (the words take
// what is left and wrap or truncate inside their own column).
// `onOpen` makes the whole line one button: it lies over the line as a SIBLING of the content, so no
// button ever sits inside another, and the inner actions sit above it with their own clicks. Tab
// stops on the line first, then on its actions. A line with nothing to open keeps the arrow's room,
// so every action ends on the same edge. `expanded` (a line that unfolds) turns the arrow down or up.
export function TrayLine({ glyph, children, action = null, under = null, indent = false, onOpen = null, openLabel, title, expanded, openProps = {}, ...li }) {
  const wordsId = useId();
  const Arrow = expanded === undefined ? ChevronRight : expanded ? ChevronUp : ChevronDown;
  const pad = indent ? 'pl-7' : '';
  return (
    <li {...li} className="group relative">
      {onOpen ? (
        <button
          type="button"
          aria-label={openLabel}
          aria-describedby={wordsId}
          aria-expanded={expanded}
          title={title}
          onClick={onOpen}
          data-open-post=""
          {...openProps}
          className="absolute -inset-x-2 inset-y-0 rounded-lg transition-colors hover:bg-zinc-900/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand dark:hover:bg-white/[0.04]"
        />
      ) : null}
      <div className={`flex min-h-12 items-center gap-3 py-1 ${pad}`}>
        <span className="grid w-5 shrink-0 place-items-center">{glyph}</span>
        <div id={wordsId} className="min-w-0 flex-1 text-sm" title={onOpen ? undefined : title}>{children}</div>
        {/* Only the controls take the pointer here: the gaps between them still open the line. */}
        <div data-line-actions="" className="pointer-events-none relative z-[1] flex shrink-0 items-center gap-1.5 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
          {action}
          <span data-line-arrow="" className="grid w-4 shrink-0 place-items-center text-zinc-500 transition-colors group-hover:text-zinc-900 dark:text-zinc-400 dark:group-hover:text-white">
            {onOpen ? <Arrow size={14} aria-hidden="true" /> : null}
          </span>
        </div>
      </div>
      {under ? <div className={pad}>{under}</div> : null}
    </li>
  );
}

// The agent's words in a line of their own (phone, "second line", an open chip).
function AgentSentence({ state, verdict }) {
  const t = useT();
  return (
    <div data-agent-sentence="" className="flex items-start gap-1.5 pb-2 pl-8 text-sm text-zinc-600 dark:text-zinc-300">
      {/* The robot wears the brand teal (owner's pick): the one mark of the agent's own words. */}
      <span className={`mt-0.5 inline-flex shrink-0 ${state === 'running' ? 'text-zinc-500 dark:text-zinc-400' : 'text-brand dark:text-brand-light'}`}>
        {state === 'running'
          ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" />
          : <Bot size={13} aria-hidden="true" />}
      </span>
      <span className="min-w-0">{state === 'running' ? t('tray.agent.looking') : verdict}</span>
    </div>
  );
}

// A button that runs an async action, spins while it runs and says a failure in a toast.
export function RunButton({ label, busyLabel = null, icon: Icon = null, onRun, ariaLabel }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onRun();
    } catch (err) {
      if (err?.canceled !== true) showToast({ kind: 'error', ...humanizeAction(err, t, { fallbackKey: 'issue.error.generic' }) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={run} disabled={busy} aria-busy={busy || undefined} aria-label={ariaLabel}>
      {busy ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : Icon ? <Icon size={13} aria-hidden="true" /> : null}
      {busy && busyLabel ? busyLabel : label}
    </Button>
  );
}

// A cause group (lib/postIssue.js groupIssues) uses the same line (owner's pick, rows 3 to 5):
// `reasonText` is its reason with the post count (`reasonShort` its phone form, `countText` the
// count beside it there), `fallbackSlot` the grey slot without an agent (else the post's title),
// `defaultAction` the group's own fix (Reconnect, Fix with agent, Discard, Resume) until the agent
// answers, null when opening the line IS the fix, `extra` the project chip, `indent` the nested
// other-project lines, `onOpen` what the line opens.
export default function NeedsYouLine({
  row, diagnosis = null, glyph = null, phone = false, onOpenPost, onEdit, onNavigate,
  reasonText = null, reasonShort = null, countText = null, fallbackSlot = null, defaultAction, extra = null, indent = false, onOpen = null, openLabel = null,
}) {
  const t = useT();
  const view = useTrayView();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [chipOpen, setChipOpen] = useState(false);
  const post = row.post || null;
  const target = post || { campaign: row.campaign, id: row.postId };
  const failure = lineFailure(row);
  const lane = lineLane(row, failure);
  const cls = lineClass(post, failure);
  const state = diagnosisState(diagnosis);
  // The machine pendpost runs on names the device in "this Mac was offline": read from the
  // build-status cache (api.js useBuildStatus, GET /api/health) without a fetch of its own.
  const { data: hostHealth } = useQuery({ queryKey: ['health'], enabled: false });
  // An at-risk lane says how many posts wait inside the reason ("12 posts wait"), so the agent's
  // sentence keeps its room; a phone reads the short form, the full one stays in the title.
  const hostOs = hostHealth?.os || null;
  const fullReason = reasonText || lineReason(t, row, { hostOs, count: row.count || 0 });
  const reason = phone ? (reasonShort || (reasonText ? reasonText : lineReason(t, row, { hostOs, short: true }))) : fullReason;
  const name = fallbackSlot || postDisplayTitle(post, row.postId);
  const retryAt = retryAtOf(post);
  const open = onOpen || (() => onOpenPost?.(target));

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
    queryClient.invalidateQueries({ queryKey: ['agentDiagnose'] });
  };
  const retry = async () => {
    const res = await retryPost(post, { confirm, t });
    refresh();
    showToast(retryToast(res, t));
  };
  const keepPlan = () => {
    const until = snoozeUntil(row);
    snoozeTrayLine(row.key, { until, fingerprint: lineFingerprint(row) });
    showToast({ text: t('tray.keepPlan.done', { when: fmtSoon(until) }), action: { label: t('tray.undo'), onClick: () => unsnoozeTrayLine(row.key) }, duration: 10000 });
  };
  const issueFor = (type, agent = false) => ({
    kind: 'needs-you', lane: type === 'reconnect' ? setupIdOf(lane) : lane, lanes: [lane], clientId: post?.clientId ?? null,
    cause: `${type}:${lane}`, code: failure?.code ?? null, fix: { type, lane: type === 'reconnect' ? setupIdOf(lane) : lane, agent },
  });
  const openButton = (label) => <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={open}>{label}</Button>;

  // The one button, by kind; none where it would only open the line.
  const button = (kind, label) => {
    if (!post && (kind === 'retry' || kind === 'edit')) return null;
    switch (kind) {
      case 'retry': return <RunButton label={label} busyLabel={t('tray.retry.busy')} icon={RotateCw} onRun={retry} />;
      case 'wait': return <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={keepPlan} data-action="keep-plan">{label}</Button>;
      case 'edit': return <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => onEdit?.(post)}>{label}</Button>;
      case 'reconnect': return <IssueFixButton issue={issueFor('reconnect')} post={post} onNavigate={onNavigate} onEdit={onEdit} size="sm" />;
      case 'agentFix': return <IssueFixButton issue={issueFor('edit', true)} post={post} onNavigate={onNavigate} onEdit={onEdit} size="sm" />;
      case 'setup': return <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => onNavigate?.('setup', setupIdOf(lane))}>{label}</Button>;
      default: return label === t('tray.system.open') ? null : openButton(label);
    }
  };

  const prompt = () => agentPrompt({
    post: post || { campaign: row.campaign, id: row.postId, platforms: lane ? [lane] : [] },
    failure, cls, findings: null, laneName: laneLabel(lane),
    attempts: failureAttempts(post, lane), failedCount: failedAttemptCount(post, lane),
  });

  // A group hands over its own fix (null: opening the line is the fix).
  const ownFix = defaultAction !== undefined;
  let action;
  // A group keeps its own fix for a wait (a snooze puts away one line, not a cause) and for
  // discard and none (its own fix is the better door than Open post).
  const agentKind = state === 'done'
    ? ({ try_again: 'retry', wait: 'wait', reconnect: 'reconnect', edit: 'edit', fix_with_agent: 'agentFix', open_setup: 'setup' }[agentAction(diagnosis, t).type] || 'open')
    : null;
  const agentLeads = agentKind && !(ownFix && ['wait', 'open'].includes(agentKind));
  if (agentLeads) {
    action = button(agentKind, agentAction(diagnosis, t).label);
  } else if (ownFix) {
    action = defaultAction;
  } else if (cls === 'unknown') {
    action = <CopyPromptButton prompt={prompt} labeled />;
  } else {
    const fix = deterministicFix(cls);
    action = (
      <>
        {/* The retry clock, unless the reason already names the time (it says it once). */}
        {cls === 'wait' && retryAt && !phone && !fullReason.includes(fmtSoon(retryAt)) ? (
          <span data-retries="" className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-zinc-500 dark:text-zinc-400">
            <Clock size={12} aria-hidden="true" />
            {t('tray.retries', { when: fmtSoon(retryAt) })}
          </span>
        ) : null}
        {button(fix.kind, t(fix.labelKey))}
      </>
    );
  }
  // The glyph steps back only where Copy prompt already IS the button.
  const showGlyph = !phone && view.glyph && !(cls === 'unknown' && !agentLeads && !ownFix);
  const placement = phone ? 'line' : view.placement;
  const agentInPlace = placement === 'name' && state !== 'none';
  const verdict = diagnosis?.verdict || '';
  const lineLabel = openLabel || (row.type === 'atRisk' ? t('atRisk.openFailed') : t('tray.system.open'));

  const chip = placement === 'chip' && state !== 'none' ? (
    state === 'running' ? (
      <span data-agent-chip="" className="inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-full bg-zinc-500/10 px-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
        <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden="true" />
        {t('tray.agent.lookingShort')}
      </span>
    ) : (
      <button
        type="button"
        data-agent-chip=""
        aria-expanded={chipOpen}
        onClick={() => setChipOpen((v) => !v)}
        className={`${TAP_TARGET} inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-full bg-zinc-500/10 px-2 text-xs font-semibold text-zinc-600 transition hover:bg-zinc-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-300`}
      >
        <Bot size={12} aria-hidden="true" />
        {t('tray.agent.why')}
        {chipOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
      </button>
    )
  ) : null;
  const under = state !== 'none' && (placement === 'line' || (placement === 'chip' && chipOpen && state === 'done'))
    ? <AgentSentence state={state} verdict={verdict} />
    : null;
  const hover = state === 'done' ? name : humanizeFailure(failure, t).text;

  const words = phone ? (
    <div className="font-semibold leading-snug">
      <span data-line-reason="">{reason}</span>
      {countText ? <span className="font-normal text-zinc-500 dark:text-zinc-400"> · {countText}</span> : null}
      {extra}
    </div>
  ) : (
    <div className="flex items-baseline gap-1.5 overflow-hidden whitespace-nowrap">
      <span data-line-reason="" className="max-w-full shrink-0 truncate font-semibold">{reason}</span>
      <span className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true">·</span>
      <span data-line-slot={agentInPlace ? state : 'name'} className={`min-w-0 flex-1 truncate ${agentInPlace ? 'text-zinc-600 dark:text-zinc-300' : 'text-zinc-500 dark:text-zinc-400'}`}>
        {agentInPlace && state === 'running' ? (
          <span className="inline-flex items-center gap-1">
            <Loader2 size={12} className="motion-safe:animate-spin text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
            {t('tray.agent.looking')}
          </span>
        ) : agentInPlace ? verdict : name}
      </span>
      {extra}
    </div>
  );

  return (
    <TrayLine
      data-tray-line={row.key}
      data-line-class={cls}
      data-agent={state}
      glyph={glyph}
      indent={indent}
      onOpen={open}
      openLabel={lineLabel}
      title={phone ? (fullReason !== reason ? fullReason : undefined) : hover}
      under={under}
      action={(
        <>
          {chip}
          {action}
          {showGlyph ? <CopyPromptButton prompt={prompt} /> : null}
        </>
      )}
    >
      {words}
    </TrayLine>
  );
}

// The tray gear: the viewer's own view of the failure lines. Opens BELOW the cog (the Studio's
// Radix popover: portalled, so the tray's clipping never cuts it), applies live, persists per
// viewer (format.js setTrayView). "All settings" opens the workspace's agent switches.
export function TrayGear({ onNavigate }) {
  const t = useT();
  const view = useTrayView();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label={t('tray.gear.label')}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={t('tray.gear.label')} data-tray-gear="" className={`${ICON_BTN} ml-auto`}>
            <Cog size={15} aria-hidden="true" />
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent side="bottom" align="end" aria-label={t('tray.gear.title')} data-tray-gear-menu="" className="grid w-96 max-w-[calc(100vw-2rem)] grid-cols-1 gap-2 p-3 text-sm">
        <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{t('tray.gear.title')}</p>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="tray-gear-placement" className="whitespace-nowrap">{t('tray.gear.placement')}</label>
          <Select id="tray-gear-placement" wrapClassName="w-auto" className={FIELD} value={view.placement} onChange={(e) => setTrayView({ placement: e.target.value })} data-gear-placement="">
            {TRAY_PLACEMENTS.map((p) => <option key={p} value={p}>{t(`tray.gear.placement.${p}`)}</option>)}
          </Select>
        </div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="tray-gear-glyph" className="whitespace-nowrap">{t('tray.gear.glyph')}</label>
          <Select id="tray-gear-glyph" wrapClassName="w-auto" className={FIELD} value={view.glyph ? 'shown' : 'hidden'} onChange={(e) => setTrayView({ glyph: e.target.value === 'shown' })} data-gear-glyph="">
            <option value="shown">{t('tray.gear.glyph.shown')}</option>
            <option value="hidden">{t('tray.gear.glyph.hidden')}</option>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => setTrayView(null)}>{t('tray.gear.reset')}</Button>
          {onNavigate ? (
            <button type="button" onClick={() => { setOpen(false); onNavigate('settings', 'agent'); }} className={`${TAP_TARGET} rounded text-sm font-semibold text-brand underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-brand-light`}>
              {t('tray.gear.all')}
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
