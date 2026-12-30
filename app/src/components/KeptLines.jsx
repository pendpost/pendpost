// The quiet lines above a form that brought a text back (docs/ux/writing-frame.md, D).
import { useState } from 'react';
import { Clock, FileText, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fmtWhenIn } from '../lib/format.js';
import { LINE_AMBER, LINE_BUTTON } from './ClashLine.jsx';

const LINE_INFO = 'flex flex-wrap items-center gap-2 rounded-xl bg-zinc-100 px-2.5 py-2 text-xs font-medium text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200';
const cut = (s) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > 44 ? `${x.slice(0, 43).trim()}…` : x; };

export function KeptLine({ Icon = Clock, warn = false, text, action, onAction, children }) {
  return (
    <div role="status" className={warn ? LINE_AMBER : LINE_INFO} data-kept="">
      <Icon size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_11rem] break-words">{text}</span>
      {children}
      {action ? <button type="button" onClick={onAction} className={LINE_BUTTON}>{action}</button> : null}
    </div>
  );
}

// Names for the fields somebody else changed: the known ones by their label, the rest as one word.
const TAKEN_LABEL = { mediaPath: 'media', mediaItems: 'media', slideUrls: 'media', scheduledIso: 'time', platforms: 'networks', type: 'format', liDocument: 'pdf', igPeople: 'people' };
const FIELD_LABELS = ['caption', 'xCaption', 'xReplyTo', 'mastodonCaption', 'nostrCaption', 'bskyCaption', 'tgCaption', 'dcCaption', 'ttCaption', 'redditText', 'pinTitle', 'pinDescription', 'firstComment', 'altText', 'title', 'description', 'body', 'excerpt', 'metaTitle', 'metaDescription', 'liDescription', 'tags', 'link', 'image', 'imageUrl', 'spoilerText', 'poll', 'gbp'];
export const conflictLabel = (k, t) => (TAKEN_LABEL[k] ? t(`kept.field.${TAKEN_LABEL[k]}`) : FIELD_LABELS.includes(k) ? t(`postDetail.field.${k}`) : t('kept.field.other'));
export const takenNames = (keys, t) => [...new Set(keys.map((k) => conflictLabel(k, t)))].join(', ');

// Two versions of one field: his and the one that came in meanwhile. Neither is lost.
export function TextConflict({ label, mine, theirs, onMine, onTheirs }) {
  const t = useT();
  const side = (title, value, action, onClick) => (
    <div className="flex min-w-0 flex-1 basis-56 flex-col gap-2 rounded-xl bg-white p-2.5 ring-1 ring-zinc-900/10 dark:bg-zinc-900 dark:ring-white/10">
      <b>{title}</b>
      {typeof value === 'string' ? <p className="max-h-40 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-normal">{value || t('postDetail.field.empty')}</p> : null}
      <button type="button" onClick={onClick} className={`${LINE_BUTTON} self-start`}>{action}</button>
    </div>
  );
  return (
    <div role="group" aria-label={label} data-kept-conflict="" className={LINE_AMBER}>
      <span className="basis-full">{t('kept.conflict', { field: label })}</span>
      {side(t('kept.mine'), mine, t('kept.keepMine'), onMine)}
      {side(t('kept.theirs'), theirs, t('kept.takeTheirs'), onTheirs)}
    </div>
  );
}

// textOf(row): the words a kept text is recognised by.
export default function KeptLines({ kept, isEdit = false, textOf }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? kept.others : kept.others.slice(0, kept.others.length > 2 ? 1 : 2);
  const at = (ms) => fmtWhenIn(new Date(ms).toISOString());
  return (
    <>
      {kept.failed ? <KeptLine warn Icon={TriangleAlert} text={t(isEdit ? 'kept.cannotEdit' : 'kept.cannot')} /> : null}
      {kept.moved ? <KeptLine text={t('kept.moved')} /> : null}
      {kept.back ? (
        <KeptLine
          text={t(isEdit ? 'kept.editBack' : 'kept.back', { at: at(kept.back) })}
          action={t(isEdit ? 'kept.toSaved' : 'kept.startEmpty')}
          onAction={kept.startOver}
        />
      ) : null}
      {shown.map((row) => (
        <KeptLine
          key={row.id}
          Icon={FileText}
          text={t(row.elsewhere ? 'kept.elsewhere' : row.gone ? 'kept.gone' : 'kept.also', { at: at(row.at), text: cut(textOf(row)) })}
          action={t(row.elsewhere ? 'kept.here' : row.gone ? 'kept.asNew' : 'kept.openThis')}
          onAction={() => kept.open(row)}
        />
      ))}
      {shown.length < kept.others.length ? (
        <button type="button" onClick={() => setAll(true)} className="text-xs font-bold text-brand hover:underline dark:text-brand-light">
          {t('kept.more', { count: kept.others.length - shown.length })}
        </button>
      ) : null}
    </>
  );
}
