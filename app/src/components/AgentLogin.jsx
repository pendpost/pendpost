// AgentLogin - the button that signs the owner's agent in, on the "Your agent" card in Setup.
//
// After a question that says what happens, pendpost runs the agent's own sign-in in the background
// (lib/agent-login.mjs): the sign-in page opens in the browser, the owner allows access there, and
// the key goes straight into the project's own file. No terminal, nothing to copy, and the key never
// reaches this page. Where that cannot work, the card says why and offers a text for an agent.
import { useEffect, useState } from 'react';
import { Check, ClipboardCopy, ExternalLink, Loader2 } from 'lucide-react';
import { startAgentLogin, readAgentLogin, sendAgentLoginCode, cancelAgentLogin, recheckAgent } from '../lib/api.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { useT } from '../lib/i18n.js';
import Field from './ui/Field.jsx';
import ActionError from './ui/ActionError.jsx';
import { TAP_TARGET } from './ui/recipes.js';
import { useConfirm, usePrompt } from './ui/confirm.jsx';

const BTN = `${TAP_TARGET} rounded-xl px-3 py-2 text-sm font-bold transition disabled:opacity-50`;
const BTN_BRAND = `${BTN} bg-brand text-white dark:bg-brand-light dark:text-zinc-900`;
const BTN_GHOST = `${BTN} text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60`;
const NOTE = 'text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400';
const POLL_MS = 2000;

export const AGENT_INSTALL_URL = 'https://code.claude.com/docs/en/setup';

// The texts for the person's own agent. English by design, like every prompt Setup hands out.
const NO_TOKEN = 'Do not sign in for me, and never create, read, copy or store a token.';
export const AGENT_HELP = {
  not_installed: [
    'Please install Claude Code on this computer for me.',
    `Follow Anthropic's official instructions: ${AGENT_INSTALL_URL}`,
    'Tell me in plain words what you are about to do before you do it.',
    'When it is installed, tell me to go back to pendpost, open Setup, "Your agent", and press "Check again".',
    NO_TOKEN,
  ].join('\n'),
  no_terminal: [
    'Please open a terminal window on this computer for me and start this command in it: claude setup-token',
    'I do the sign-in in the browser myself. At the end the window shows a token. Do not read it.',
    'Tell me to copy it and paste it in pendpost under Setup, "Your agent", "For developers".',
    NO_TOKEN,
  ].join('\n'),
};

// Every way a run can end without a key has its own sentence; anything else reads as "try again".
const FAILED = { ended: 'ended', timeout: 'timeout', refused: 'refused', not_saved: 'notSaved' };

function CopyForAgent({ text }) {
  const t = useT();
  const prompt = usePrompt();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      await prompt({ title: t('setup.agent.login.copyText'), defaultValue: text, multiline: true });
    }
  };
  return (
    <button type="button" onClick={copy} className={`${BTN_BRAND} inline-flex items-center gap-1.5`}>
      {copied ? <Check size={14} aria-hidden="true" /> : <ClipboardCopy size={14} aria-hidden="true" />}
      {copied ? t('setup.aiPrompt.copied') : t('setup.agent.login.copyText')}
    </button>
  );
}

function CannotRun({ reason, agent, onDone }) {
  const t = useT();
  const missing = reason === 'not_installed';
  return (
    <div className="space-y-2">
      <p className={NOTE}>{t(missing ? 'setup.agent.login.notInstalled' : 'setup.agent.login.noTerminal', { agent })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <CopyForAgent text={AGENT_HELP[reason]} />
        {missing ? (
          <>
            <button type="button" onClick={onDone} className={BTN_GHOST}>{t('connect.checkAgain')}</button>
            <a href={AGENT_INSTALL_URL} target="_blank" rel="noopener noreferrer" className={`${BTN_GHOST} inline-flex items-center gap-1`}>
              <ExternalLink size={12} aria-hidden="true" />
              {t('setup.agent.login.installPage')}
            </a>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** `login`: { available, reason } from lib/setup.mjs. `primary`: false when another way leads. */
export default function AgentLogin({ login, agent, primary = true, onDone }) {
  const t = useT();
  const confirm = useConfirm();
  const [state, setState] = useState('idle'); // idle | starting | running | proving
  const [authUrl, setAuthUrl] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null); // { text, raw }
  const available = login?.available === true;

  const say = (key) => setError({ text: t(`setup.agent.login.${key}`, { agent }), raw: null });

  // One status in, one place that decides. The key is stored by the time the run reads
  // "connected"; the one check spawn after it is what the question announced.
  const apply = async (s) => {
    setAuthUrl(s?.authUrl || null);
    if (s?.state === 'running') { setState('running'); return; }
    setCode('');
    if (s?.state === 'connected') {
      setState('proving');
      try { await recheckAgent(); } catch { /* the stored check result carries the reason */ }
      await onDone();
      setState('idle');
      return;
    }
    setState('idle');
    if (s?.state === 'failed' && s.code !== 'canceled') say(`failed.${FAILED[s.code] || 'start'}`);
  };

  // A run outlives this page (a reload in the middle of the sign-in): pick it up again.
  useEffect(() => {
    if (!available) return undefined;
    let alive = true;
    Promise.resolve(readAgentLogin()).then((s) => { if (alive && s?.state === 'running') apply(s); }).catch(() => {});
    return () => { alive = false; };
  }, [available]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (state !== 'running') return undefined;
    let alive = true;
    let reading = false;
    const iv = setInterval(async () => {
      if (reading) return;
      reading = true;
      try {
        const s = await readAgentLogin();
        if (alive) apply(s);
      } catch { /* the next look tries again */ } finally { reading = false; }
    }, POLL_MS);
    return () => { alive = false; clearInterval(iv); };
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!available) {
    return AGENT_HELP[login?.reason] ? <CannotRun reason={login.reason} agent={agent} onDone={onDone} /> : null;
  }

  const start = async () => {
    const go = await confirm({
      title: t('setup.agent.login.confirm.title', { agent }),
      body: t('setup.agent.login.confirm.body', { agent }),
      confirmLabel: t('connect.openSignIn'),
    });
    if (!go) return;
    setError(null);
    setState('starting');
    try {
      await apply(await startAgentLogin());
    } catch (err) {
      setState('idle');
      setError(humanizeAction(err, t, { fallbackKey: 'setup.agent.login.failed.start' }));
    }
  };
  const sendCode = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      await apply(await sendAgentLoginCode(code.trim()));
      setCode('');
    } catch (err) {
      if (err?.reason === 'bad_code') say('failed.badCode');
      else setError(humanizeAction(err, t, { fallbackKey: 'setup.agent.login.failed.start' }));
    }
  };
  const cancel = async () => {
    setError(null);
    setState('idle');
    try { await cancelAgentLogin(); } catch { /* it ends by itself after ten minutes */ }
  };

  if (state === 'running') {
    return (
      <div className="space-y-2.5">
        <p role="status" className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
          <Loader2 size={14} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          {t('setup.agent.login.waiting')}
        </p>
        <form onSubmit={sendCode} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field id="agent-login-code" label={t('setup.agent.login.code')} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} />
          </div>
          <button type="submit" disabled={!code.trim()} className={`${BTN_GHOST} shrink-0`}>{t('setup.agent.login.sendCode')}</button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          {authUrl ? (
            <a href={authUrl} target="_blank" rel="noopener noreferrer" className={`${BTN_GHOST} inline-flex items-center gap-1`}>
              <ExternalLink size={12} aria-hidden="true" />
              {t('connect.openSignIn')}
            </a>
          ) : null}
          <button type="button" onClick={cancel} className={BTN_GHOST}>{t('connect.cancel')}</button>
        </div>
        <ActionError error={error} />
      </div>
    );
  }

  const busy = state !== 'idle';
  return (
    <div className="space-y-1.5">
      <button type="button" onClick={start} disabled={busy} aria-busy={busy} className={`${primary ? BTN_BRAND : BTN_GHOST} inline-flex items-center gap-1.5`}>
        {busy ? <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" /> : null}
        {state === 'proving' ? t('setup.agent.checking') : t('setup.agent.login.button', { agent })}
      </button>
      <ActionError error={error} />
    </div>
  );
}
