// LaneSignIn - "Sign in" for a network pendpost answers on through its own Chrome window. After a
// question that says what happens, that window opens with the network's sign-in page. The owner
// signs in there by hand and closes it (Chrome keeps the profile locked while it is open); the
// "Check again" beside this button is what proves it. Used by the reply network list and by the
// "Needs you" row, so both offer the same way out.
import { useState } from 'react';
import { engageLogin, errReason } from '../../lib/api.js';
import { useT } from '../../lib/i18n.js';
import { BTN_QUIET, TAP_TARGET } from '../ui/recipes.js';
import InfoTip from '../ui/InfoTip.jsx';
import { useConfirm } from '../ui/confirm.jsx';

/** `checked`: a check has answered since, so the "window is opening" line has served its purpose. */
export default function LaneSignIn({ lane, label, disabled = false, checked = false }) {
  const t = useT();
  const confirm = useConfirm();
  const [state, setState] = useState('idle'); // idle | busy | opened
  const [err, setErr] = useState(null); // { text, raw }
  const run = async () => {
    const go = await confirm({
      title: t('autonomy.engage.lane.signIn.title', { platform: label }),
      body: t('autonomy.engage.lane.signIn.body', { platform: label }),
      confirmLabel: t('autonomy.engage.lane.signIn.go'),
    });
    if (!go) return;
    setState('busy');
    setErr(null);
    try {
      await engageLogin(lane);
      setState('opened');
    } catch (e) {
      setState('idle');
      setErr(e?.reason === 'no_chrome'
        ? { text: t('autonomy.engage.lane.signIn.noChrome'), raw: null }
        : errReason(e, t, 'autonomy.engage.lane.error.signIn', { platform: label }));
    }
  };
  return (
    <>
      <button type="button" disabled={disabled || state === 'busy'} onClick={run} className={`${BTN_QUIET} ${TAP_TARGET}`}>
        {t('autonomy.engage.lane.signIn')}
      </button>
      {err ? (
        <span className="order-last flex basis-full items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-300">
          <span role="alert">{err.text}</span>
          <InfoTip label={err.raw} />
        </span>
      ) : state === 'opened' && !checked ? (
        <span role="status" className="order-last basis-full text-[11px] text-zinc-500 dark:text-zinc-400">{t('autonomy.engage.lane.signIn.open')}</span>
      ) : null}
    </>
  );
}
