// AgentDiagnosis - the agent's first look at a publish failure, inside the post detail's failure
// banner (owner's pick 12.12.2026, docs/ux/failure-explain-pick.html). It sits UNDER the
// deterministic what / why / attempts block, which stays as it is:
//   answered: "Agent, 05:28", the verdict, the cause, the agent's ONE action and "Ask agent again"
//             (an icon button: POST .../agent-diagnose runs a fresh look);
//   looking:  "Agent is looking" with a spinner;
//   no agent, a failed look, or none yet: nothing here (the banner's own fix and copy glyph).
// The pick's look: a soft brand tint with the teal robot; the words stay ink and zinc for contrast,
// and the buttons are neutral secondary buttons (white on the tint), so teal never reads as a
// primary action. The action button is the caller's (renderAction): only the post detail knows
// how to retry, open the editor or reconnect from inside the dialog. `extra` sits beside it (the
// ride-out's Try now).

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Loader2, RotateCw } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { agentDiagnosePost } from '../lib/api.js';
import { diagnosisState } from '../lib/agentDiagnose.js';
import { fmtTime } from '../lib/format.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { GlyphButton } from './ApprovalBlockerLine.jsx';
import ActionError from './ui/ActionError.jsx';

// Neutral secondary buttons on the tint: white with a hairline, whatever primitive renders them.
const SECONDARY = '[&_button]:bg-white [&_button]:text-zinc-800 [&_button]:shadow-sm [&_button]:ring-1 [&_button]:ring-zinc-900/10 [&_button:hover]:bg-zinc-50 dark:[&_button]:bg-zinc-800 dark:[&_button]:text-zinc-100 dark:[&_button]:ring-white/10 dark:[&_button:hover]:bg-zinc-700';
const TINT = 'rounded-xl bg-brand/10 dark:bg-brand-light/10';
// The tint sits on an opaque card, so it reads the same soft teal inside a red held banner as
// inside the neutral ride-out banner (a bare 10% tint over red/10 turns grey).
const BASE = 'rounded-xl bg-white dark:bg-zinc-900';
const ROBOT = 'shrink-0 text-brand dark:text-brand-light';

export default function AgentDiagnosis({ post, diagnosis, renderAction = null, extra = null }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState(null);
  const state = diagnosisState(diagnosis);
  if (state === 'none') return null;

  const askAgain = async () => {
    if (asking) return;
    setAsking(true);
    setError(null);
    try {
      const res = await agentDiagnosePost(post.campaign, post.id, ...(post.clientId ? [post.clientId] : []));
      if (res?.state === 'unavailable') setError({ text: t('agentDiagnose.unavailable'), raw: null });
      queryClient.invalidateQueries({ queryKey: ['agentDiagnose'] });
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    } catch (err) {
      const busy = err?.code === 'agent_busy' || /HTTP 409\b/.test(String(err?.message || ''));
      setError(busy ? { text: t('agentDiagnose.busy'), raw: err?.message || null } : humanizeAction(err, t, { fallbackKey: 'issue.error.generic' }));
    } finally {
      setAsking(false);
    }
  };

  if (state === 'running') {
    return (
      <div className={BASE}>
        <div data-agent-block="running" role="status" className={`flex items-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300 ${TINT}`}>
          <Loader2 size={13} className={`motion-safe:animate-spin ${ROBOT}`} aria-hidden="true" />
          {t('tray.agent.looking')}
        </div>
      </div>
    );
  }
  const at = diagnosis.finishedAt || diagnosis.at || null;
  const action = renderAction ? renderAction(diagnosis) : null;
  const hasActions = Boolean(action || extra);
  const askAgainButton = <GlyphButton icon={RotateCw} label={t('agentDiagnose.askAgain')} onClick={askAgain} busy={asking} data-action="ask-agent-again" />;
  return (
    <div className={BASE}>
    <div data-agent-block="done" className={`space-y-1.5 px-2.5 py-2 text-xs ${TINT}`}>
      <div className="flex items-center gap-1.5 font-semibold text-zinc-700 dark:text-zinc-200">
        <Bot size={13} className={ROBOT} aria-hidden="true" />
        {at ? t('agentDiagnose.answered', { time: fmtTime(at) }) : t('tray.agent.why')}
        {/* No button of its own (the footer holds the one door): the re-ask glyph rides the
            header instead of standing alone on an empty row. */}
        {hasActions ? null : <span className="-my-3 ml-auto">{askAgainButton}</span>}
      </div>
      <p data-agent-verdict="" className="select-text text-sm text-zinc-800 dark:text-zinc-100">{diagnosis.verdict}</p>
      {diagnosis.cause && diagnosis.cause !== diagnosis.verdict ? (
        <p data-agent-cause="" className="select-text text-zinc-600 dark:text-zinc-300">{diagnosis.cause}</p>
      ) : null}
      {hasActions ? (
        <div className="flex flex-wrap items-center gap-2">
          <span data-agent-actions="" className={`flex flex-wrap items-center gap-2 empty:hidden ${SECONDARY}`}>
            {action}
            {extra}
          </span>
          {askAgainButton}
        </div>
      ) : null}
      <ActionError error={error} />
    </div>
    </div>
  );
}
