// IssueCard - what happened, why, and the ONE fix, for a post that is Blocked or Waiting on
// you (lib/postIssue.js). Promoted from the PostDetail failure banner (the same sentences, the
// same one-verb rule), so a blocked post gets the card it never had: before, it showed only a
// "Blocked: connect X" link deep in the Delivery section.
//
// Three answers in one block: what happened (the title), why (the existing plain sentence from
// lib/failureCopy.js; the platform's raw words stay a tooltip), and the one action that gets
// out of it (IssueFixButton). The engine's own facts (code, lane, last attempt, attempts) sit
// behind a "Details" disclosure for whoever wants them, never in the owner's way: the
// platform's raw message and the attempts list included, selectable (FailureTools.jsx). A
// card with a failure also carries "Copy prompt for your agent" (lib/failurePrompt.js), so a
// cause the owner cannot fix alone goes to their coding agent with every fact attached.
//
// One red per card (D2): a needs-you card wears the red alert frame and title, its sentences
// are neutral ink. A blocked card is amber, the blocked pill's tone: nothing has failed yet,
// the owner just has a connection to make.
import { ExternalLink, PlugZap, ShieldX } from 'lucide-react';
import { usePendpostHealth } from '../lib/api.js';
import { useT } from '../lib/i18n.js';
import { fmtRelative, liveFailure, X_PORTAL_URL } from '../lib/format.js';
import { humanizeFailure, laneLabel } from '../lib/failureCopy.js';
import { agentPrompt, failedAttemptCount, failureAttempts, genericFailure, latestRetry, validatorFindings } from '../lib/failurePrompt.js';
import IssueFixButton from './IssueFixButton.jsx';
import { CopyPromptButton, FailureDetails, RetryLine } from './FailureTools.jsx';

// The agent prompt's "what to investigate" sentence for each fix type.
const PROMPT_CLASS = {
  connect: 'reconnectRecovery', reconnect: 'reconnectRecovery', edit: 'editRecovery', manual: 'manualRecovery',
  cloud: 'cloudRecovery', resume: 'resumeRecovery', discard: 'discardRecovery',
};

// The title for an issue: the gone thread, the cloud wait, a lane that is not connected, or
// the lane that refused the post.
function titleFor(issue, failure, t) {
  const type = issue.fix.type;
  if (type === 'discard') return t('postDetail.failure.targetGoneTitle');
  if (type === 'cloud') return t('postDetail.failure.cloudWaitTitle');
  if (type === 'connect') return t('issue.title.connect', { lanes: (issue.lanes || [issue.lane]).map(laneLabel).join(', ') });
  return t('postDetail.failure.title', { lane: laneLabel(failure?.lane || issue.lane) || t('postDetail.failure.laneUnknown') });
}

// The line beside the fix button: what waiting on you means for this state.
function needsFor(issue, failure, t) {
  const type = issue.fix.type;
  if (type === 'discard') return t('postDetail.failure.targetGone');
  if (type === 'resume') return t('postDetail.failure.creditsHalted');
  if (type === 'connect') return null;
  return t(`postDetail.failure.needs.${type}`, { lane: laneLabel(failure?.lane || issue.lane) || t('postDetail.failure.laneUnknown') });
}

// validate / clientName: optional, for the agent prompt (the post detail has both).
export default function IssueCard({ post, issue, onNavigate, onEdit, onDiscard, onHandOff, onMarkPosted, handedOff, validate = null, clientName = null }) {
  const t = useT();
  const { data: health } = usePendpostHealth(true);
  if (!post || !issue) return null;
  const failure = liveFailure(post);
  const blocked = issue.kind === 'blocked';
  const type = issue.fix.type;
  // WHY, in one plain sentence. A connect issue (never connected) has its own sentence: the
  // failure copy for it would only repeat the title. A failure nothing specific is known about
  // adds no line (it would repeat the headline).
  const copy = failure && type !== 'connect' ? humanizeFailure(failure, t) : null;
  // A sentence that only restates the HTTP status ("lacks permission" for any 403) would
  // guess a cause the platform never named (a duplicate-content 403 is not a permission
  // problem), so the platform's own words lead there instead (lib/failurePrompt.js).
  const rawWhy = type !== 'connect' && Boolean(copy?.raw) && genericFailure(failure);
  const why = type === 'connect' ? t('issue.connect.why') : rawWhy ? copy.raw : copy?.known ? copy.text : null;
  const needs = needsFor(issue, failure, t);
  // A halted lane's top-up link, single-sourced from the setup payload the Setup page reads.
  const portalUrl = type === 'resume'
    ? (health?.setup?.platforms?.find((r) => r.platform === issue.lane)?.playbook?.portalUrl || (issue.lane === 'x' ? X_PORTAL_URL : null))
    : null;
  const attempts = failureAttempts(post, failure?.lane || null);
  const failedCount = failedAttemptCount(post, failure?.lane || null);
  const retry = failure ? latestRetry(post, failure.lane || null) : null;
  const failureAt = [failure?.at, retry?.at].filter(Boolean).sort().pop() || null;
  const prompt = failure
    ? () => agentPrompt({
      post,
      failure,
      cls: PROMPT_CLASS[type] || 'unknown',
      findings: validatorFindings(validate, failure.lane),
      attempts,
      failedCount,
      clientName,
      laneName: laneLabel(failure.lane),
    })
    : null;

  return (
    <div
      role={blocked ? 'status' : 'alert'}
      className={`space-y-2 rounded-xl px-3 py-2.5 ring-1 ${blocked ? 'bg-amber-500/10 ring-amber-500/25' : 'bg-red-500/10 ring-red-500/25'}`}
    >
      <p
        className={`flex items-start gap-1.5 text-xs font-bold ${blocked ? 'text-amber-800 dark:text-amber-300' : 'text-red-700 dark:text-red-300'}`}
        title={copy && !copy.known ? copy.raw || undefined : undefined}
      >
        {blocked
          ? <PlugZap size={13} aria-hidden="true" className="mt-px shrink-0" />
          : <ShieldX size={13} aria-hidden="true" className="mt-px shrink-0" />}
        {titleFor(issue, failure, t)}
        {/* WHEN it failed, or a day-old refusal reads as breaking news. */}
        {failureAt ? <span className="mt-px shrink-0 font-normal opacity-70">{fmtRelative(failureAt)}</span> : null}
      </p>
      {why ? (
        <p data-failure-why="" className="select-text break-words text-[11px] text-zinc-600 dark:text-zinc-300" title={rawWhy ? undefined : copy?.raw || undefined}>{why}</p>
      ) : null}
      <RetryLine retry={retry} />
      <div className="flex flex-wrap items-center gap-2">
        {needs ? <p className="min-w-0 flex-[1_1_14rem] text-[11px] text-zinc-600 dark:text-zinc-300">{needs}</p> : <span className="flex-1" />}
        {portalUrl ? (
          <a
            href={portalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 rounded text-[11px] font-bold text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-brand-light"
          >
            <ExternalLink size={11} aria-hidden="true" /> {t('action.topUpCredits')}
          </a>
        ) : null}
        <IssueFixButton
          issue={issue}
          post={post}
          onNavigate={onNavigate}
          onEdit={onEdit}
          size="sm"
          onDiscard={onDiscard}
          onHandOff={onHandOff}
          onMarkPosted={onMarkPosted}
          handedOff={handedOff}
        />
        {prompt ? <CopyPromptButton prompt={prompt} /> : null}
      </div>
      <FailureDetails failure={rawWhy ? { ...failure, message: null } : failure} code={issue.code} lanes={issue.lanes || [issue.lane]} attempts={attempts} failedCount={failedCount} />
    </div>
  );
}
