// A new campaign by its name: the id behind it is pendpost's business. A name that exists is not an
// error to read and retype, it is the campaign he wanted: show it, or bring it back.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus } from 'lucide-react';
import { createCampaign, setCampaignActive } from '../lib/api.js';
import { useT } from '../lib/i18n.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { showToast } from './AppToast.jsx';
import { LINE_AMBER, LINE_BUTTON, LINE_ROSE } from './ClashLine.jsx';
import { BTN_ICON, TAP_TARGET } from './ui/recipes.js';
import { FIELD_SURFACE } from './ui/tokens.js';
import { bringBackText } from '../lib/campaignWords.js';
import InfoTip from './ui/InfoTip.jsx';

// onDone(id): the campaign to use from now on, new, found or brought back. `useLabel` names what
// happens with one that exists ("Show it" in the planner, "Use it" in the composer).
export default function CampaignForm({ onDone, useLabel }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // { twin: { id, active } } | { text, raw }
  const refresh = () => Promise.all(['plans', 'slots', 'pendpost-health'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

  const submit = async (e) => {
    e.preventDefault();
    e.stopPropagation(); // the composer is a form too
    const wanted = name.trim();
    if (!wanted || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await createCampaign({ name: wanted });
      setName('');
      await refresh();
      showToast({ text: t('camp.toast.created', { name: wanted }) });
      onDone?.(r.campaign.id);
    } catch (err) {
      setProblem(err?.code === 'campaign_exists' && err.campaign ? { twin: err.campaign } : humanizeAction(err, t, { fallbackKey: 'camp.createFailed' }));
    } finally {
      setBusy(false);
    }
  };

  const take = async () => {
    const { twin } = problem;
    const wanted = name.trim();
    setBusy(true);
    try {
      if (!twin.active) {
        const r = await setCampaignActive(twin.id, true);
        await refresh();
        showToast({ text: bringBackText(r, wanted, t) });
      }
      setName('');
      setProblem(null);
      onDone?.(twin.id);
    } catch (err) {
      setProblem(humanizeAction(err, t, { fallbackKey: 'camp.failed' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2">
      <form onSubmit={submit} className="flex items-center gap-2">
        <input
          value={name}
          onChange={(e) => { setName(e.target.value); setProblem(null); }}
          placeholder={t('camp.new')}
          aria-label={t('camp.newName')}
          aria-invalid={Boolean(problem)}
          maxLength={80}
          className={`h-10 min-w-0 flex-1 rounded-xl border-0 px-3 text-sm ${FIELD_SURFACE}`}
        />
        <button type="submit" disabled={busy || !name.trim()} aria-label={t('camp.create')} aria-busy={busy || undefined} className={`${BTN_ICON} ${TAP_TARGET} h-10 w-10`}>
          {busy ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
        </button>
      </form>
      {problem?.twin ? (
        <div role="alert" className={LINE_AMBER}>
          <span className="min-w-0 flex-[1_1_9rem]">{t(problem.twin.active ? 'camp.exists' : 'camp.inArchive')}</span>
          <button type="button" disabled={busy} onClick={take} className={LINE_BUTTON}>{problem.twin.active ? useLabel : t('camp.bringItBack')}</button>
        </div>
      ) : problem ? (
        <div role="alert" className={LINE_ROSE}>
          <span className="min-w-0 flex-1">{problem.text}</span>
          <InfoTip label={problem.raw} />
        </div>
      ) : null}
    </div>
  );
}
