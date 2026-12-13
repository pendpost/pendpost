// FailureTools - the two pieces every publish-failure card shares (the post detail's plain
// failure banner and the IssueCard):
//   - CopyPromptButton: puts a ready-to-paste brief for the owner's coding agent on the
//     clipboard (lib/failurePrompt.js agentPrompt: the post, the engine's raw words, the
//     attempts, the validator findings, never a credential). A glyph with its words on hover
//     and focus by default; `labeled` when copying IS the card's recommended next step (a
//     failure whose platform answer does not say what to change).
//   - FailureDetails: the "Details" disclosure. The engine's facts (code, lane, last attempt),
//     the platform's raw message and the attempts list, as selectable text, so the owner can
//     read and copy exactly what the platform said instead of a paraphrase.
import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fmtFull, fmtTime } from '../lib/format.js';
import { laneLabel } from '../lib/failureCopy.js';
import { GlyphButton, COPY_CONFIRM_MS } from './ApprovalBlockerLine.jsx';
import { Button } from './ui/Button.jsx';
import ActionError from './ui/ActionError.jsx';
import { TAP_TARGET, TAP_TARGET_Y } from './ui/recipes.js';

export function CopyPromptButton({ prompt, labeled = false, size = 'sm', className = '' }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    setFailed(null);
    try {
      const text = typeof prompt === 'function' ? prompt() : prompt;
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
    } catch (err) {
      setFailed({ text: t('failure.prompt.copyFailed'), raw: err?.message || null });
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPY_CONFIRM_MS);
  };
  const label = copied ? t('failure.prompt.copied') : t('failure.prompt.copy');
  return (
    <span className={`inline-flex flex-col items-end ${className}`}>
      {labeled ? (
        // Short words on the button ("Copy prompt"), the whole sentence as its name and title.
        <Button size={size} variant="subtle" className={TAP_TARGET} onClick={copy} data-action="copy-prompt" aria-label={label} title={copied ? undefined : label}>
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? label : t('failure.prompt.copyShort')}
        </Button>
      ) : (
        <GlyphButton icon={copied ? Check : Copy} label={label} onClick={copy} data-action="copy-prompt" />
      )}
      {/* The state change is announced, not only painted (a glyph swap is silent to a reader). */}
      <span role="status" className="sr-only">{copied ? t('failure.prompt.copied') : ''}</span>
      <ActionError error={failed} />
    </span>
  );
}

// `attempts`: lib/failurePrompt.js failureAttempts rows ({ at, lane, ok, error }), newest first.
export function FailureDetails({ failure, code = null, lanes = null, attempts = [], failedCount: failedTotal = null }) {
  const t = useT();
  const f = failure || {};
  const failedCount = failedTotal ?? attempts.filter((a) => !a.ok).length;
  const shownCode = code ?? (f.code != null && f.code !== '' ? String(f.code) : null);
  const laneText = (lanes && lanes.length ? lanes : [f.lane]).filter(Boolean).map(laneLabel).join(', ');
  const facts = [
    shownCode ? [t('issue.details.code'), shownCode] : null,
    laneText ? [t('issue.details.lane'), laneText] : null,
    f.at ? [t('issue.details.lastAttempt'), fmtFull(f.at)] : null,
    failedCount ? [t('issue.details.attempts'), String(failedCount)] : null,
  ].filter(Boolean);
  const raw = typeof f.message === 'string' && f.message.trim() ? f.message.trim() : null;
  return (
    <details className="group text-[11px] text-zinc-600 dark:text-zinc-300" data-failure-details="">
      {/* The summary is its own line of text with the 44px hit area around it (TAP_TARGET_Y), so
          the banner's padding under "Details" matches the padding over its title. */}
      <summary className={`${TAP_TARGET_Y} inline-flex cursor-pointer list-none items-center gap-1 rounded font-bold text-zinc-500 hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-400 dark:hover:text-zinc-200`}>
        {t('issue.details')}
      </summary>
      <div className="space-y-2 pb-1">
        {raw ? (
          <div className="space-y-0.5">
            <p className="text-zinc-500 dark:text-zinc-400">{t('issue.details.message')}</p>
            <p data-raw-message="" className="select-text whitespace-pre-wrap break-words font-mono">{raw}</p>
          </div>
        ) : null}
        {facts.length ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-zinc-500 dark:text-zinc-400">{k}</dt>
                <dd className="min-w-0 select-text break-words font-mono">{v}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {attempts.length ? (
          <div className="space-y-0.5">
            <p className="text-zinc-500 dark:text-zinc-400">{t('issue.details.attemptList')}</p>
            <ol className="space-y-0.5" data-attempts="">
              {attempts.map((a, i) => (
                <li key={`${a.at || 'untimed'}-${i}`} className="grid grid-cols-[auto_auto_1fr] gap-x-2 select-text">
                  <span className="whitespace-nowrap font-mono">{a.at ? fmtFull(a.at) : t('issue.details.untimed')}</span>
                  <span className={a.ok ? '' : 'font-bold text-red-700 dark:text-red-300'}>{a.ok ? t('issue.details.ok') : t('issue.details.failed')}</span>
                  <span className="min-w-0 break-words font-mono">{a.error || ''}</span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>
    </details>
  );
}

// "Tried again at 21:01, failed with the same error (attempt 4)": the newest attempt, so a
// retry the owner just ran reads as one. `retry` is lib/failurePrompt.js latestRetry.
export function RetryLine({ retry }) {
  const t = useT();
  if (!retry?.at) return null;
  const today = new Date(retry.at).toDateString() === new Date().toDateString();
  const time = today ? fmtTime(retry.at) : fmtFull(retry.at);
  return (
    <p data-retry-line="" className="text-[11px] text-zinc-600 dark:text-zinc-300">
      {t(retry.same ? 'failure.retry.same' : 'failure.retry.new', { time, n: retry.n })}
    </p>
  );
}
