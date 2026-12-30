// "Saved texts" under the post text (docs/ux/writing-frame.md, B): blocks go in where the cursor
// stands, templates start a whole post. Searching, saving, changing and deleting all happen here.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bookmark, BookmarkPlus, Pencil, Search, Settings, Trash2, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { useConfig, saveConfig, useSavedTexts, saveSavedText, deleteSavedText } from '../lib/api.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { PLATFORM_META, FIELD, FIELD_MULTILINE, EYEBROW, Segmented } from './ui.jsx';
import { Switch } from './ui/Switch.jsx';
import { BTN_ICON, BTN_PRIMARY } from './ui/recipes.js';
import { Popover, PopoverTrigger, PopoverContent } from './ui/Popover.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { LINE_BUTTON, LINE_ROSE } from './ClashLine.jsx';
import { showToast } from './AppToast.jsx';

const SEARCH_FROM = 7;
const ROW = 'flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-zinc-200/60 dark:hover:bg-zinc-800';
const textOf = (x) => (x.kind === 'template' ? x.post?.caption || Object.values(x.post || {}).find((v) => typeof v === 'string') : x.text) || '';
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// The name offered for a new one: its first words.
export const suggestName = (s) => {
  const x = flat(String(s || '').replace(/[[\]]/g, ''));
  if (x.length <= 26) return x;
  const c = x.slice(0, 26);
  return (c.includes(' ') ? c.slice(0, c.lastIndexOf(' ')) : c).replace(/[,;:.]$/, '');
};

function Problem({ text, action, onAction }) {
  return (
    <div className={LINE_ROSE} role="alert">
      <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_9rem]">{text}</span>
      {action ? <button type="button" onClick={onAction} className={LINE_BUTTON}>{action}</button> : null}
    </div>
  );
}

// Change one in place. It saves as he types; leaving saves what is still open.
export function EditOne({ item, onBack, onSaved, clientId = null }) {
  const t = useT();
  const isTemplate = item.kind === 'template';
  const [name, setName] = useState(item.name);
  const [text, setText] = useState(isTemplate ? item.post.caption || '' : item.text);
  const [problem, setProblem] = useState(null);
  const sent = useRef({ name, text });
  const now = useRef({ name, text });
  now.current = { name, text };
  const send = async () => {
    const v = now.current;
    if ((v.name === sent.current.name && v.text === sent.current.text) || !v.name.trim() || (!isTemplate && !v.text.trim())) return;
    const before = sent.current;
    sent.current = v;
    try {
      await saveSavedText({ ...(clientId ? { clientId } : {}), id: item.id, name: v.name, ...(isTemplate ? { post: { ...item.post, caption: v.text } } : { text: v.text }) });
      setProblem(null);
      onSaved();
    } catch (err) {
      sent.current = before;
      setProblem(err?.code === 'name_taken' ? t('saved.nameTaken') : humanizeAction(err, t, { fallbackKey: 'saved.failed' }).text);
    }
  };
  const latest = useRef(send);
  latest.current = send;
  useEffect(() => {
    const id = setTimeout(() => latest.current(), 600);
    return () => clearTimeout(id);
  }, [name, text]);
  useEffect(() => () => { latest.current(); }, []);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Tip label={t('saved.toList')}><button type="button" aria-label={t('saved.toList')} onClick={onBack} className={BTN_ICON}><ArrowLeft size={14} aria-hidden="true" /></button></Tip>
        <h3 className="text-sm font-bold">{t(isTemplate ? 'saved.changeTemplate' : 'saved.changeBlock')}</h3>
      </div>
      <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label={t('saved.name')} className={`${FIELD} w-full`} />
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} aria-label={t('saved.text')} className={`${FIELD_MULTILINE} w-full resize-y leading-relaxed`} />
      {problem ? <Problem text={problem} action={t('approvals.blocker.retry')} onAction={() => latest.current()} /> : null}
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('saved.asYouType')}</p>
    </div>
  );
}

// Two choices of the project (posting.savedTexts): who else may use these texts, and the agent.
function ListSettings({ onBack, onSaved }) {
  const t = useT();
  const { data, refetch } = useConfig(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const set = async (patch) => {
    setBusy(true);
    try {
      await saveConfig(data.rev, { posting: { savedTexts: patch } });
      setProblem(null);
      onSaved();
    } catch (err) {
      setProblem(humanizeAction(err, t, { fallbackKey: 'saved.settings.failed' }).text);
    }
    await refetch?.();
    setBusy(false);
  };
  const now = { share: false, agentSave: true, ...data?.posting?.savedTexts };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Tip label={t('saved.toList')}><button type="button" aria-label={t('saved.toList')} onClick={onBack} className={BTN_ICON}><ArrowLeft size={14} aria-hidden="true" /></button></Tip>
        <h3 className="text-sm font-bold">{t('saved.settings')}</h3>
      </div>
      {['share', 'agentSave'].map((k) => (
        <div key={k} className="flex items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-sm">{t(`saved.settings.${k}`)}</p>
          <Switch checked={now[k]} disabled={busy || !data?.rev} onChange={(v) => set({ [k]: v })} ariaLabel={t(`saved.settings.${k}`)} />
        </div>
      ))}
      {problem ? <Problem text={problem} /> : null}
    </div>
  );
}

// The list itself. It lives only while it is open: a closed button asks the server nothing.
function SavedList({ kind, setKind, picked, whole, template, onUse, onTemplate, onDone }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [making, setMaking] = useState(null);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, isError, refetch } = useSavedTexts(true);
  const isTemplate = kind === 'template';
  const list = (isTemplate ? data?.templates : data?.blocks) || [];
  const needle = q.trim().toLowerCase();
  const shown = needle ? list.filter((x) => `${x.name} ${textOf(x)}`.toLowerCase().includes(needle)) : list;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['saved-texts'] });
  const failed = (err) => showToast({ text: humanizeAction(err, t, { fallbackKey: 'saved.failed' }).text });

  const use = (x) => {
    if (isTemplate) onTemplate(x); else onUse(x);
    // Only the order of the list hangs on this: a failure here is not worth a word.
    if (!x.project) Promise.resolve(saveSavedText({ id: x.id, used: true })).then(refresh, () => {});
    onDone();
  };
  const remove = async (x) => {
    try {
      await deleteSavedText(x.id);
      refresh();
      showToast({ text: t('saved.deleted', { name: x.name }), duration: 10_000, action: { label: t('kept.undo'), onClick: () => saveSavedText({ id: x.id, restore: true }).then(refresh, failed) } });
    } catch (err) { failed(err); }
  };
  const source = isTemplate ? template() : picked || whole;
  const start = () => setMaking({ name: suggestName(isTemplate ? source.caption || Object.values(source).find((v) => typeof v === 'string') : source), source, problem: null });
  const make = async (replace = false) => {
    if (busy || !making.name.trim()) return;
    setBusy(true);
    try {
      await saveSavedText({ kind, name: making.name.trim(), ...(isTemplate ? { post: making.source } : { text: making.source }), ...(replace ? { replace: true } : {}) });
      setMaking(null);
      setQ('');
      refresh();
      showToast({ text: t('saved.done', { name: making.name.trim() }) });
    } catch (err) {
      setMaking((m) => ({ ...m, taken: err?.code === 'name_taken', problem: err?.code === 'name_taken' ? t('saved.nameTaken') : humanizeAction(err, t, { fallbackKey: 'saved.failed' }).text }));
    } finally { setBusy(false); }
  };
  const canMake = isTemplate ? Boolean(source) : Boolean(String(source || '').trim());

  return (
    <>
        {editing ? <EditOne key={editing.id} item={editing} onBack={() => setEditing(null)} onSaved={refresh} /> : settings ? <ListSettings onBack={() => setSettings(false)} onSaved={() => { refresh(); queryClient.invalidateQueries({ queryKey: ['config'] }); }} /> : (
          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
            <Segmented
              label={t('saved.kind')}
              value={kind}
              onChange={(k) => { setKind(k); setMaking(null); setQ(''); }}
              options={[{ key: 'block', label: `${t('saved.blocks')} ${data?.blocks?.length ?? ''}`.trim() }, { key: 'template', label: `${t('saved.templates')} ${data?.templates?.length ?? ''}`.trim() }]}
            />
              <Tip label={t('saved.settings')}><button type="button" aria-label={t('saved.settings')} onClick={() => setSettings(true)} className={BTN_ICON}><Settings size={13} aria-hidden="true" /></button></Tip>
            </div>
            {list.length >= SEARCH_FROM ? (
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('saved.search')} aria-label={t('saved.searchLabel')} className={`${FIELD} w-full pl-8`} />
              </div>
            ) : null}
            {isError ? <Problem text={t('saved.unread')} action={t('approvals.blocker.retry')} onAction={() => refetch()} /> : null}
            {shown.length ? (
              <ul className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 scrollbar-soft">
                {shown.map((x) => (
                  <li key={x.id} className="flex items-center gap-1">
                    <button type="button" onClick={() => use(x)} className={ROW}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{x.name}{x.project ? <span className="ml-1.5 font-normal text-zinc-600 dark:text-zinc-400">{x.project.name}</span> : null}</span>
                        <span className="block truncate text-xs text-zinc-600 dark:text-zinc-400">{x.by && x.by !== 'owner' ? `${t('saved.by', { name: x.by })} ` : ''}{flat(textOf(x))}</span>
                      </span>
                      {isTemplate && x.post?.platforms?.length ? (
                        <span className="flex shrink-0 gap-1 text-zinc-500 dark:text-zinc-400" aria-label={x.post.platforms.map((p) => PLATFORM_META[p]?.label || p).join(', ')} role="img">
                          {x.post.platforms.slice(0, 4).map((p) => { const { Icon } = PLATFORM_META[p] || {}; return Icon ? <Icon key={p} size={12} aria-hidden="true" /> : null; })}
                          {x.post.platforms.length > 4 ? <span className="text-[11px]">+{x.post.platforms.length - 4}</span> : null}
                        </span>
                      ) : null}
                    </button>
                    {x.project ? null : <>
                    <Tip label={t('saved.change', { name: x.name })}><button type="button" aria-label={t('saved.change', { name: x.name })} onClick={() => { setMaking(null); setEditing(x); }} className={BTN_ICON}><Pencil size={13} aria-hidden="true" /></button></Tip>
                    <Tip label={t('saved.delete', { name: x.name })}><button type="button" aria-label={t('saved.delete', { name: x.name })} onClick={() => remove(x)} className={BTN_ICON}><Trash2 size={13} aria-hidden="true" /></button></Tip>
                    </>}
                  </li>
                ))}
              </ul>
            ) : data ? (
              <p className="py-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                {list.length ? t('saved.noHit') : <><b className="block text-sm text-zinc-900 dark:text-zinc-100">{t(isTemplate ? 'saved.noTemplates' : 'saved.noBlocks')}</b>{t(isTemplate ? 'saved.whatTemplate' : 'saved.whatBlock')}</>}
              </p>
            ) : null}
            {making ? (
              <form className="space-y-2 border-t border-zinc-900/10 pt-2 dark:border-white/10" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); make(); }}>
                <label className={EYEBROW} htmlFor="saved-text-name">{t(isTemplate ? 'saved.nameTemplate' : 'saved.nameBlock')}</label>
                <div className="flex gap-2">
                  <input id="saved-text-name" autoFocus maxLength={80} value={making.name} onChange={(e) => setMaking((m) => ({ ...m, name: e.target.value, problem: null, taken: false }))} className={`${FIELD} min-w-0 flex-1`} />
                  <button type="submit" disabled={busy || !making.name.trim()} className={BTN_PRIMARY}>{t('saved.save')}</button>
                </div>
                {making.problem ? <Problem text={making.problem} action={t(making.taken ? 'saved.replace' : 'approvals.blocker.retry')} onAction={() => make(making.taken)} /> : null}
              </form>
            ) : canMake && data ? (
              <div className="border-t border-zinc-900/10 pt-1 dark:border-white/10">
                <button type="button" onClick={start} className={`${ROW} w-full text-sm font-semibold`}><BookmarkPlus size={15} className="shrink-0" aria-hidden="true" /> {t(isTemplate ? 'saved.makeTemplate' : picked ? 'saved.makePicked' : 'saved.makeWhole')}</button>
              </div>
            ) : null}
          </div>
        )}
    </>
  );
}

// picked: the text he marked, or ''. whole: all of the box. template(): the post as a template
// would hold it, or null. onUse(block) puts it in, onTemplate(item) fills the form, restoreFocus()
// goes back to the text after either.
export default function SavedTexts({ restoreFocus, ...list }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('block');
  const used = useRef(false);
  return (
    <Popover open={open} onOpenChange={(o) => { if (o) used.current = false; setOpen(o); }}>
      <PopoverTrigger asChild>
        <button type="button" className={LINE_BUTTON}><Bookmark size={13} aria-hidden="true" /> {t('saved.title')}</button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={t('saved.title')}
        className="flex max-h-[min(30rem,max(min(22rem,60dvh),var(--radix-popover-content-available-height)))] w-[min(22rem,calc(100vw-1.5rem))] flex-col p-3"
        onCloseAutoFocus={(e) => { if (used.current) { e.preventDefault(); restoreFocus?.(); } }}
      >
        <SavedList {...list} kind={kind} setKind={setKind} onDone={() => { used.current = true; setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}
