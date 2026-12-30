// Two settings of a project's posts, on its card: the language new texts are written in
// (posting.contentLanguage) and the tracking on their links (posting.utm). Posts that exist stay as
// they are.
import { useEffect, useId, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useProjectConfig } from '../../lib/api.js';
import { useLocale, useT } from '../../lib/i18n.js';
import { trackingFrom, trackingLink, trackingShown } from '../../lib/linkTracking.js';
import { useSaveSetting } from '../../lib/ownerData.js';
import { FIELD, FIELD_ERR, Skeleton } from '../ui.jsx';
import { HINT, NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { Select } from '../ui/Select.jsx';

const LANGUAGES = ['de-CH', 'de', 'en', 'fr', 'it'];
const LABEL = 'block text-xs font-bold text-zinc-600 dark:text-zinc-400';

export default function ProjectPosts({ project, focus = false }) {
  const t = useT();
  const id = useId();
  const locale = useLocale();
  const save = useSaveSetting();
  const { data: config } = useProjectConfig(project.id);
  const [sent, setSent] = useState(null); // the language that is on its way
  const [typed, setTyped] = useState(null); // the tracking field while it is edited
  const [wrong, setWrong] = useState(false);
  const posting = config?.posting;
  const stored = posting?.utm || '';
  useEffect(() => { setSent(null); }, [posting?.contentLanguage]);
  useEffect(() => { if (focus && posting) document.getElementById(`${id}-lang`)?.focus?.(); }, [focus, Boolean(posting)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!posting) return <Skeleton className="h-16 w-full" />;

  const name = (tag) => {
    try { const n = new Intl.DisplayNames([locale === 'de-CH' ? 'de-CH' : 'en-GB'], { type: 'language', languageDisplay: 'standard' }).of(tag); return n.charAt(0).toUpperCase() + n.slice(1); } catch { return tag; }
  };
  const word = (tag) => (tag ? name(tag) : t('projects.language.app'));
  const language = sent ?? (posting.contentLanguage || '');
  // A language an agent has set that is not among these stays, and can be seen.
  const languages = [...new Set(['', ...LANGUAGES, language])];
  const chooseLanguage = async (next) => {
    setSent(next);
    const ok = await save({ contentLanguage: next }, { clientId: project.id, done: `${t('projects.language')}: ${word(next)}`, undo: { contentLanguage: posting.contentLanguage || '' } });
    if (!ok) setSent(null);
  };

  const storeTracking = async () => {
    if (typed === null) return;
    const next = trackingFrom(typed);
    if (next === null) { setWrong(true); return; }
    setWrong(false);
    if (next === stored || typed.trim() === trackingShown(stored)) { setTyped(null); return; }
    await save({ utm: next }, { clientId: project.id, done: `${t('projects.tracking')}: ${trackingShown(next) || t('place.off')}`, undo: { utm: stored }, refused: (err) => { const bad = err?.code === 'invalid_input'; setWrong(bad); return bad; } }).then((ok) => { if (ok) setTyped(null); });
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
      <div className="space-y-1.5">
        <label htmlFor={`${id}-lang`} className={LABEL}>{t('projects.language')}</label>
        <Select id={`${id}-lang`} value={language} onChange={(e) => chooseLanguage(e.target.value)} aria-describedby={`${id}-lang-hint`} className={`${FIELD} w-full`}>
          {languages.map((tag) => <option key={tag || 'app'} value={tag}>{word(tag)}</option>)}
        </Select>
        <p id={`${id}-lang-hint`} className={HINT}>{t('projects.language.hint')}</p>
      </div>
      <div className="min-w-0 space-y-1.5">
        <label htmlFor={`${id}-utm`} className={LABEL}>{t('projects.tracking')}</label>
        <input
          id={`${id}-utm`}
          value={typed ?? trackingShown(stored)}
          onChange={(e) => { setTyped(e.target.value); setWrong(false); }}
          onBlur={storeTracking}
          onKeyDown={(e) => { if (e.key === 'Enter') storeTracking(); }}
          placeholder={t('projects.tracking.example')}
          aria-invalid={wrong ? 'true' : undefined}
          aria-describedby={`${id}-utm-hint`}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          className={`${wrong ? FIELD_ERR : FIELD} w-full`}
        />
        {wrong ? (
          <div id={`${id}-utm-hint`} role="alert" className={`${NOTICE} ${NOTICE_TONES.error} flex-nowrap`}><TriangleAlert size={14} aria-hidden="true" className="shrink-0" /><span className="min-w-0">{t('projects.tracking.wrong')}</span></div>
        ) : stored ? (
          <p id={`${id}-utm-hint`} className={HINT}>{t('projects.tracking.link')} <b className="block font-medium [overflow-wrap:anywhere] text-zinc-800 dark:text-zinc-100">{trackingLink(stored, posting.defaultLink)}</b></p>
        ) : <p id={`${id}-utm-hint`} className={HINT}>{t('projects.tracking.hint')}</p>}
      </div>
    </div>
  );
}
