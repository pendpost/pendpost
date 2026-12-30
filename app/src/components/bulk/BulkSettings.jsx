// The two switches for many posts at once in the Planner's gear, each with its own choices under it
// while it is on (posting.beta.bulkImport / bulkEdit and posting.bulk, one per project).
import { useEffect, useState } from 'react';
import { useT } from '../../lib/i18n.js';
import { SelectRow } from '../ui/SettingRow.jsx';
import { SettingGroup } from '../ui/SettingsPanel.jsx';

const DEFAULTS = { noTime: 'next', dayMax: 3, approved: 'take', tracking: 'keep' };

export default function BulkSettings({ on, bulk, busy, feature, onSave }) {
  const t = useT();
  const saved = JSON.stringify({ ...DEFAULTS, ...bulk });
  const [state, setState] = useState(JSON.parse(saved));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setState(JSON.parse(saved)); }, [saved]);
  const pick = (key, options, read = (v) => v) => {
    const label = t(`bulk.set.${key}`);
    return (
      <SelectRow
        id={`set-bulk-${key}`}
        label={label}
        value={String(state[key])}
        disabled={busy || saving}
        options={options}
        onChange={async (v) => {
          const prior = state;
          setState({ ...state, [key]: read(v) });
          setSaving(true);
          if (!(await onSave({ [key]: read(v) }, `${label}: ${options.find(([o]) => o === v)[1]}`, { [key]: prior[key] }))) setState(prior);
          setSaving(false);
        }}
      />
    );
  };
  const words = (key, values) => values.map((v) => [v, t(`bulk.set.${key}.${v}`)]);
  return (
    <SettingGroup title={t('bulk.set.title')}>
      {feature('bulkImport', t('bulk.set.import'), t('bulk.set.importHint'), undefined, null, (next) => t(next ? 'bulk.set.importOn' : 'bulk.set.importOff'))}
      {on.bulkImport ? (
        <>
          {pick('noTime', words('noTime', ['next', 'out']))}
          {pick('dayMax', ['2', '3', '5', '10'].map((n) => [n, t('bulk.set.dayMax.n', { n })]), Number)}
        </>
      ) : null}
      {feature('bulkEdit', t('bulk.set.edit'), t('bulk.set.editHint'), undefined, null, (next) => t(next ? 'bulk.set.editOn' : 'bulk.set.editOff'))}
      {on.bulkEdit ? (
        <>
          {pick('approved', words('approved', ['take', 'out']))}
          {pick('tracking', words('tracking', ['keep', 'drop']))}
        </>
      ) : null}
    </SettingGroup>
  );
}
