// The Planner's settings, opened from its own gear: how free slots are found and what a calendar app
// sees (posting.planner, one per project), then two choices of this computer.
import { useEffect, useState } from 'react';
import { useConfig } from '../lib/api.js';
import { useT } from '../lib/i18n.js';
import { useSaveSetting } from '../lib/ownerData.js';
import { Loader2, Settings as SettingsIcon } from 'lucide-react';
import { HEADER_ICON } from './MessagesPopover.jsx';
import PlannerSettings from './PlannerSettings.jsx';
import PostingTimes from './PostingTimes.jsx';
import { GROUP_CARD, SettingsPanel } from './ui/SettingsPanel.jsx';

export default function PlannerGear({ open, onOpenChange, project = null, onLook = null }) {
  const t = useT();
  const { data: config } = useConfig(open);
  const save = useSaveSetting();
  // "Set times" puts the timetable in the place of the settings.
  const [times, setTimes] = useState(false);
  useEffect(() => { if (!open) setTimes(false); }, [open]);
  const label = t('planner.gear');
  return (
    <SettingsPanel
      open={open}
      onOpenChange={onOpenChange}
      title={times ? t('times.title') : label}
      scope={project ? t('place.onlyProject', { project }) : null}
      onBack={times ? () => setTimes(false) : null}
      tip={label}
      trigger={<button type="button" aria-label={label} data-spot="planner-gear" className={HEADER_ICON}><SettingsIcon size={16} aria-hidden="true" /></button>}
    >
      {times ? <div className={`grid grid-cols-1 gap-3 p-4 ${GROUP_CARD}`}><PostingTimes bare /></div> : config ? (
        <PlannerSettings planner={config.posting?.planner} beta={config.posting?.beta} bulk={config.posting?.bulk} onBulk={(patch, done, undo) => save({ bulk: patch }, { done, undo: { bulk: undo } })} onBeta={(patch, done, undo) => save({ beta: patch }, { done, undo: { beta: undo } })} onTimes={() => setTimes(true)} onSave={(patch, done, undo) => save({ planner: patch }, { done, undo: undo && { planner: undo } })} onLook={onLook} />
      ) : <Loader2 size={16} className="mx-auto my-6 text-zinc-500 motion-safe:animate-spin dark:text-zinc-400" aria-label={t('place.loading')} />}
    </SettingsPanel>
  );
}
