import { useState } from 'react';
import { engageProbe, engageConfirmHandle, resumeLane, errReason } from '../../lib/api.js';
import { fmtTime, replyLaneState } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import useRecheck from '../../lib/useRecheck.js';
import { Loader2 } from 'lucide-react';
import { BTN_QUIET, TAP_TARGET } from '../ui/recipes.js';
import InfoTip from '../ui/InfoTip.jsx';
import LaneSignIn from './LaneSignIn.jsx';
import { ConnectModal } from '../ConnectPanel.jsx';

// The lane's Setup card for the "Not connected · Connect" state line. API lanes with a real
// Setup ceremony live here; browser-login / env-only lanes (bluesky, hackernews, quora)
// deliberately do NOT - a Connect deep-link to a card that does not exist is a dead end, so
// Bluesky connects in a window right here, and the Chrome-login lanes get a "Sign in" button.
export const SETUP_LANE = { x: 'x', youtube: 'youtube', linkedin: 'linkedin', instagram: 'meta', mastodon: 'mastodon', nostr: 'nostr', reddit: 'reddit' };

// ONE presentational unit for "what is this reply lane's state and the single action that
// moves it" - for the network list in Radar's settings (radar/RespondSettings.jsx) and the notices on the
// Radar page, so both tell the SAME truth in the SAME words. It owns its own probe/confirm/resume in-flight state; the
// caller supplies the runtime and an onRefresh to re-pull the reads a verb changes.
export default function LaneReadinessLine({ lane, label, runtime = {}, clientName = '', onNavigate, onRefresh }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  // TRUE only while a probe request is genuinely in flight. "Checking…" is never the resting
  // state of a lane nobody probed - that state is "Not checked yet" with a control that ends it.
  const [probing, setProbing] = useState(false);
  const [err, setErr] = useState(null);
  // The probe's own receipt. A not-logged-in / wrong-account line keeps its word while the probe
  // runs, so without this a check that found the same thing left the line exactly as it was.
  // useRecheck holds the spinner for the minimum and dates a repeated identical answer.
  const check = useRecheck();
  const [probed, setProbed] = useState(null); // null | { at, failed }

  // The word comes from the ONE judge (lib/format.js replyLaneState), the same call the Radar
  // lane list makes, so a lane never reads "Not connected" on one surface and "Not checked yet"
  // on the other.
  const state = replyLaneState(runtime, { probing });
  const handle = runtime.handle || '';
  // Each verb fails in its own words (check / confirm / resume). errReason appends the reason
  // only when it is a known sentence (timeout, offline), so an unknown error reads as the plain
  // verb sentence alone instead of doubling up on a generic "That did not work".
  const run = (fn, { errorKey } = {}) => {
    setBusy(true);
    setErr(null);
    setProbed(null);
    fn()
      .then(() => onRefresh?.())
      .catch((e) => setErr(errReason(e, t, errorKey, { platform: label })))
      .finally(() => { setBusy(false); });
  };
  // The same verb under two words: "Check again" after a probe has answered, "Check now" on a
  // lane never looked at. One control either way.
  const probe = async () => {
    setBusy(true);
    setProbing(true);
    setErr(null);
    setProbed(null);
    const out = await check.run(async () => {
      try {
        const res = await engageProbe(lane);
        onRefresh?.();
        return res?.usable ? null : { key: `still:${res?.reason || ''}` };
      } catch (e) {
        return { error: errReason(e, t, 'autonomy.engage.lane.error.check', { platform: label }), key: `error:${e?.message || ''}` };
      }
    });
    if (out?.error) setErr(out.error);
    setProbed(out ? { at: new Date().toISOString(), failed: Boolean(out.error) } : null);
    setBusy(false);
    setProbing(false);
  };
  const probeButton = (labelKey) => (
    <button type="button" disabled={busy} aria-busy={check.busy || undefined} onClick={probe} className={`${BTN_QUIET} ${TAP_TARGET} inline-flex items-center gap-1`}>
      {check.busy ? <Loader2 size={11} className="motion-safe:animate-spin" aria-hidden="true" /> : null}
      {t(labelKey)}
    </button>
  );
  const checkAgain = probeButton('autonomy.engage.lane.checkAgain');
  const signInButton = <LaneSignIn lane={lane} label={label} disabled={busy} checked={Boolean(probed)} />;

  let line = null;
  if (state === 'ready') {
    line = <span>{t('autonomy.engage.lane.ready')}</span>;
  } else if (state === 'cooling_down') {
    line = (
      <>
        <span>{t('autonomy.engage.lane.coolingDown', {
          time: runtime.pausedUntil ? fmtTime(runtime.pausedUntil) : '',
          reason: t(`autonomy.engage.lane.reason.${runtime.pauseReason === 'repeated_failure' ? 'repeated_failure' : 'platform_limit'}`),
        })}</span>
        <button type="button" disabled={busy} onClick={() => run(() => resumeLane(lane), { errorKey: 'autonomy.engage.lane.error.resume' })} className={`${BTN_QUIET} ${TAP_TARGET}`}>
          {t('autonomy.engage.lane.resumeNow')}
        </button>
      </>
    );
  } else if (state === 'not_logged_in') {
    line = <><span>{t('autonomy.engage.lane.notLoggedIn')}</span>{signInButton}{checkAgain}</>;
  } else if (state === 'wrong_account') {
    line = <><span>{t('autonomy.engage.lane.wrongAccount', { other: runtime.handleSeen || '', client: clientName })}</span>{signInButton}{checkAgain}</>;
  } else if (state === 'no_credential') {
    // A lane with a Setup card opens it; Bluesky has none and connects in a window right here;
    // any other credential-less lane says so without a control that would fail.
    if (SETUP_LANE[lane] || lane === 'bluesky') {
      line = (
        <>
          <span>{t('autonomy.engage.lane.noCredential')}</span>
          <button type="button" onClick={() => (SETUP_LANE[lane] ? onNavigate?.('setup', SETUP_LANE[lane]) : setConnectOpen(true))} className={`${BTN_QUIET} ${TAP_TARGET}`}>
            {t('autonomy.engage.lane.connect')}
          </button>
        </>
      );
    } else {
      line = <span>{t('autonomy.engage.lane.noCredential')}</span>;
    }
  } else if (state === 'confirm_handle') {
    line = (
      <>
        <span>{t('autonomy.engage.lane.confirmHandle', { handle: runtime.handleSeen || handle, client: clientName })}</span>
        <button type="button" disabled={busy} onClick={() => run(() => engageConfirmHandle(lane, true), { errorKey: 'autonomy.engage.lane.error.confirm' })} className={`${BTN_QUIET} ${TAP_TARGET}`}>
          {t('autonomy.engage.lane.yes')}
        </button>
        <button type="button" disabled={busy} onClick={() => run(() => engageConfirmHandle(lane, false), { errorKey: 'autonomy.engage.lane.error.confirm' })} className={`${BTN_QUIET} ${TAP_TARGET}`}>
          {t('autonomy.engage.lane.no')}
        </button>
      </>
    );
  } else if (state === 'checking') {
    line = <span>{t('autonomy.engage.lane.checking')}</span>;
  } else {
    // Never probed, with a credential to probe (or a browser lane): "nobody has looked yet" is a
    // thing the owner ends in one tap, not a status to sit and watch.
    line = <><span>{t('autonomy.engage.lane.notChecked')}</span>{probeButton('autonomy.engage.lane.checkNow')}</>;
  }

  return (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{line}</span>
      {connectOpen ? (
        <ConnectModal lane={lane} onClose={() => setConnectOpen(false)} onConnected={() => { setConnectOpen(false); probe(); }} />
      ) : null}
      {/* One plain sentence; the server's raw line rides the shared "?" only, never inline. A
          repeated identical probe failure carries the dated "checked again" line. */}
      {err ? (
        <span className="mt-0.5 flex items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-300">
          <span role="alert">{[err.text, probed?.failed ? check.again : ''].filter(Boolean).join(' ')}</span>
          <InfoTip label={err.raw} />
        </span>
      ) : probed && !probed.failed && state !== 'ready' ? (
        <span role="status" className="mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400">
          {check.again || t('recheck.checkedAt', { time: fmtTime(probed.at) })}
        </span>
      ) : null}
    </>
  );
}
