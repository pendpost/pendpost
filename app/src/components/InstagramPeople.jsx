// People on an Instagram post (beta), docs/ux/s3-networks-frame.md T: their names on Instagram's own page
// of the form, the picture he clicks to say where somebody is, and what a saved post says about them.
import { useId, useState } from 'react';
import { Info, Plus, TriangleAlert, X } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { IG_COAUTHORS_MAX, IG_TAGS_MAX, cleanIgName, coauthorsOf, hasIgPeople, igNameProblem, igPeople, isVideoFile, placed, sentTags, tagsOf } from '../lib/ig-people.js';
import { useBetas } from '../lib/betas.js';
import { EYEBROW, FIELD, FIELD_ERR } from './ui.jsx';
import { BTN_ICON, TAP_TARGET } from './ui/recipes.js';
import { Tip } from './ui/Tooltip.jsx';
import { BetaChip } from './LinkedInFile.jsx';
import { LINE_BUTTON, LINE_ROSE } from './ClashLine.jsx';

const base = (p) => String(p || '').split('/').pop();
const HINT = 'flex items-start gap-1.5 text-xs text-zinc-600 dark:text-zinc-400';
const NAME = 'inline-flex max-w-full items-center gap-1.5 rounded-lg bg-zinc-100 py-1 pl-2.5 pr-1 text-xs font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100';

const Note = ({ children }) => <p className={HINT}><Info size={13} className="mt-px shrink-0" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{children}</span></p>;

function Person({ name, note = null, bad = false, onRemove = null }) {
  const t = useT();
  return (
    <span className={bad ? NAME.replace('bg-zinc-100', 'bg-rose-500/15').replace('text-zinc-800', 'text-rose-700').replace('dark:bg-zinc-800', 'dark:bg-rose-500/25').replace('dark:text-zinc-100', 'dark:text-rose-200') : onRemove ? NAME : NAME.replace('bg-zinc-100', 'bg-white').replace('dark:bg-zinc-800', 'dark:bg-zinc-700')} data-ig-person={name}>
      <span className="min-w-0 [overflow-wrap:anywhere]">@{name}{note ? <span className="font-normal opacity-80">{`, ${note}`}</span> : null}</span>
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={t('net.ig.remove', { name })} className={`${BTN_ICON} ${TAP_TARGET} !h-6 !w-6`}><X size={12} aria-hidden="true" /></button>
      ) : <span className="w-1" />}
    </span>
  );
}

// One name at a time: Enter adds it, and what cannot be a name says why, right there.
// keep: a name he typed and left stays, as if he had pressed Enter.
function NameField({ label, taken, full, onAdd, autoFocus = false, start = '', action = null, keep = false }) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState(start);
  const [why, setWhy] = useState(null);
  if (full) return <Note>{full}</Note>;
  const add = (e) => {
    e?.preventDefault();
    e?.stopPropagation();
    const name = cleanIgName(text);
    const problem = igNameProblem(name) || (taken.includes(name) ? 'twice' : null);
    setWhy(problem);
    if (problem) return;
    setText('');
    onAdd(name);
  };
  return (
    <div className="space-y-1">
      <div className={`flex items-center gap-2 ${action ? 'flex-wrap' : ''}`} onBlur={(e) => { if (keep && text.trim() && !e.currentTarget.contains(e.relatedTarget) && !e.relatedTarget?.hasAttribute?.('data-ig-cancel')) add(); }}>
        <span className={`relative min-w-0 ${action ? 'flex-[1_1_11rem]' : 'flex-1'}`}>
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-zinc-500 dark:text-zinc-400">@</span>
          <input
            value={text}
            onChange={(e) => { setText(e.target.value); setWhy(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) add(e); }}
            aria-label={label}
            aria-invalid={why ? 'true' : undefined}
            aria-describedby={why ? id : undefined}
            placeholder={t('net.ig.name')}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={autoFocus}
            className={`${why ? `${FIELD_ERR} !ring-2 !ring-red-500` : FIELD} w-full !pl-7`}
          />
        </span>
        {action ? <button type="button" onClick={add} className={LINE_BUTTON}>{action}</button> : (
          <Tip label={t('net.ig.add')}><button type="button" onClick={add} aria-label={`${label}: ${t('net.ig.add')}`} className={`${BTN_ICON} ${TAP_TARGET}`}><Plus size={16} aria-hidden="true" /></button></Tip>
        )}
      </div>
      {why ? <p id={id} role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-200">{t(`net.ig.why.${why}`)}</p> : null}
    </div>
  );
}

// The names on Instagram's page. files: [{ path, url }] of the post; slide: the picture he tags on.
export default function InstagramPeople({ type, value, onChange, on, files, slide, onSlide, folded = false }) {
  const t = useT();
  const post = { type, igPeople: value };
  const tags = tagsOf(post);
  const coauthors = coauthorsOf(post);
  if (!on && !hasIgPeople(post)) return null;
  const names = files.map((f) => base(f.path)).filter(Boolean);
  const { left, tags: sent } = sentTags(post, names);
  const carousel = type === 'carousel';
  const file = carousel ? base(files[slide]?.path) : names[0] || null;
  const noTag = carousel && isVideoFile(file);
  const sends = ['image', 'carousel', 'reel', 'story', 'video'].includes(type);
  const same = (a, b) => a.name === b.name && (a.file || null) === (b.file || null);
  return (
    <div className="space-y-3" data-ig-people="">
      <p className="inline-flex items-center gap-1.5 text-sm font-bold">{t('net.ig.people')} <BetaChip /></p>
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
        <div role="group" aria-label={t('net.ig.tagged')} className="min-w-0 space-y-2">
          <p className={EYEBROW}>{t('net.ig.tagged')}{tags.length ? ` ${tags.length}` : ''}</p>
          {on && carousel && files.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-zinc-600 dark:text-zinc-400">{t('net.ig.tagOn')}</span>
              {files.map((f, i) => {
                const video = isVideoFile(f.path);
                const say = video ? t('net.ig.noTagOnVideo') : t('net.ig.picture', { n: i + 1 });
                return (
                  <Tip key={`${f.path}-${i}`} label={say}>
                    <button type="button" aria-label={say} aria-pressed={slide === i} aria-disabled={video} onClick={() => { if (!video) onSlide(i); }} className={`${TAP_TARGET} grid h-9 w-9 place-items-center overflow-hidden rounded-lg bg-zinc-200 text-xs font-bold ring-2 transition dark:bg-zinc-700 ${slide === i ? 'ring-brand dark:ring-brand-light' : 'ring-transparent'} ${video ? 'opacity-40' : ''}`}>
                      {!video && f.url ? <img src={f.url} alt="" className="h-full w-full object-cover" /> : i + 1}
                    </button>
                  </Tip>
                );
              })}
            </div>
          ) : null}
          {tags.length ? <div className="flex flex-wrap gap-1.5">{tags.map((x) => <Person key={`${x.name}-${x.file || ''}`} name={x.name} note={carousel && x.file ? (names.includes(x.file) ? t('net.ig.picture', { n: names.indexOf(x.file) + 1 }) : x.file) : null} onRemove={() => onChange(igPeople(tags.filter((y) => !same(x, y)), coauthors))} />)}</div> : null}
          {on && !noTag ? (
            <NameField
              keep
              label={t('net.ig.tagSomebody')}
              taken={(names.length ? sent.filter((x) => x.file === file) : tags).map((x) => x.name)}
              full={tags.length >= IG_TAGS_MAX ? t('net.ig.why.twenty', { n: IG_TAGS_MAX }) : null}
              onAdd={(name) => onChange(igPeople([...tags, { name, ...(file ? { file } : {}) }], coauthors))}
            />
          ) : null}
          {on && folded && files[slide]?.url && !noTag && ['image', 'carousel', 'story'].includes(type) ? <p className="text-xs text-zinc-600 lg:hidden dark:text-zinc-400">{t('net.ig.openPreview')}</p> : null}
        </div>
        <div role="group" aria-label={t('net.ig.coauthors')} className="min-w-0 space-y-2">
          <p className={EYEBROW}>{t('net.ig.coauthors')}{coauthors.length ? ` ${coauthors.length}/${IG_COAUTHORS_MAX}` : ''}</p>
          {coauthors.length ? <div className="flex flex-wrap gap-1.5">{coauthors.map((name) => <Person key={name} name={name} onRemove={() => onChange(igPeople(tags, coauthors.filter((n) => n !== name)))} />)}</div> : null}
          {on ? (
            <NameField
              keep
              label={t('net.ig.inviteSomebody')}
              taken={coauthors}
              full={coauthors.length >= IG_COAUTHORS_MAX ? t('net.ig.why.three', { n: IG_COAUTHORS_MAX }) : null}
              onAdd={(name) => onChange(igPeople(tags, [...coauthors, name]))}
            />
          ) : null}
          {on ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('net.ig.coauthorHint')}</p> : null}
        </div>
      </div>
      {!sends && hasIgPeople(post) ? <Note>{t('net.ig.needPicture')}</Note>
        : left.length && names.length ? <Note>{t('net.ig.tagsLeft', { names: left.map((x) => `@${x.name}`).join(', '), file: left[0].file || '' })}</Note> : null}
      {type === 'story' && coauthors.length ? <Note>{t('net.ig.storyCoauthors')}</Note> : null}
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t(on ? 'net.ig.noLookup' : 'net.ig.off')}</p>
    </div>
  );
}

// Instagram's preview while its page is open: the whole picture with the names on it. A click says where
// the next person is.
export function PeoplePicture({ type, files, url, file, value, onChange, on }) {
  const t = useT();
  const [spot, setSpot] = useState(null);
  const tags = tagsOf({ igPeople: value });
  const here = placed(sentTags({ type, igPeople: value }, files.map((f) => base(f.path)).filter(Boolean)).tags.filter((x) => x.file === file));
  const full = tags.length >= IG_TAGS_MAX;
  const pct = (v) => `${v * 100}%`;
  const add = (name) => {
    onChange(igPeople([...tags, { name, x: spot.x, y: spot.y, ...(file ? { file } : {}) }], coauthorsOf({ igPeople: value })));
    setSpot(null);
  };
  const click = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    // From the keyboard there is no place: the middle.
    const at = (v, from, size) => (e.detail === 0 || !size ? 0.5 : Math.round(Math.min(1, Math.max(0, (v - from) / size)) * 1000) / 1000);
    setSpot({ x: at(e.clientX, r.left, r.width), y: at(e.clientY, r.top, r.height) });
  };
  const picture = <img src={url} alt="" className="block h-auto w-full" />;
  return (
    <div className="max-w-sm space-y-2" data-ig-picture="">
      <div className="relative overflow-hidden rounded-2xl ring-1 ring-zinc-900/10 dark:ring-white/10">
        {on && !full ? <button type="button" onClick={click} aria-label={t('net.ig.clickPerson')} className="block w-full cursor-crosshair">{picture}</button> : picture}
        {here.map((x) => (
          <span key={x.name} data-ig-tag={x.name} style={{ left: pct(Math.min(0.88, Math.max(0.12, x.x))), top: pct(Math.min(0.95, Math.max(0.05, x.y))) }} className="pointer-events-none absolute max-w-[45%] -translate-x-1/2 -translate-y-1/2 truncate rounded-md bg-zinc-900/80 px-1.5 py-0.5 text-[11px] font-semibold text-white">{x.name}</span>
        ))}
        {spot ? <span aria-hidden="true" style={{ left: pct(spot.x), top: pct(spot.y) }} className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-white" /> : null}
      </div>
      {spot ? (
        <div className="space-y-1.5" data-ig-ask="">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold">{t('net.ig.who')}</p>
            <button type="button" data-ig-cancel="" onClick={() => setSpot(null)} className={LINE_BUTTON}>{t('net.bs.cancel')}</button>
          </div>
          <NameField key={`${spot.x}-${spot.y}`} autoFocus keep label={t('net.ig.who')} taken={here.map((x) => x.name)} onAdd={add} />
        </div>
      ) : on && !full ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('net.ig.clickHint')}</p> : null}
    </div>
  );
}

// "@luca, @mia +2" beside the platforms. full: every name, where he decides about the post.
export function PeopleSign({ post, className, full = false }) {
  const t = useT();
  if (!hasIgPeople(post) || !post.platforms?.includes('instagram')) return null;
  const tags = [...new Set(tagsOf(post).map((x) => x.name))];
  const co = coauthorsOf(post);
  if (!full) return <span data-people-sign="" className={className}><span aria-hidden="true">@{tags.length + co.length}</span><span className="sr-only">{t('net.ig.people')}: {tags.length + co.length}</span></span>;
  const list = (names) => names.map((n) => `@${n}`).join(', ');
  return (
    <span data-people-sign="" className="basis-full text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
      {[tags.length ? t('net.ig.signTagged', { names: list(tags) }) : null, co.length ? t('net.ig.signInvited', { names: list(co) }) : null].filter(Boolean).join(' ')}
    </span>
  );
}

// Under Instagram's row of a saved post: who is on it, what Instagram said, and the ways on when it did
// not accept a name. change(patch) saves on the post at once; null where nothing can change any more.
export function InstagramLine({ post, refused = false, out = false, change = null }) {
  const t = useT();
  const betas = useBetas();
  const [busy, setBusy] = useState(false);
  const { tags, left } = sentTags(post, post.type === 'carousel' ? post.media?.items || [] : [post.media?.path || post.media?.file]);
  const co = coauthorsOf(post);
  const bad = refused ? (post.igPeopleResult?.refused || []).filter((n) => tagsOf(post).some((x) => x.name === n) || co.includes(n)) : [];
  const without = out ? post.igPeopleResult?.without || [] : [];
  const answers = post.igCoauthors?.list || [];
  const save = async (next) => { setBusy(true); try { await change({ igPeople: next }); } finally { setBusy(false); } };
  const swap = (from, to) => igPeople(
    tagsOf(post).map((x) => (x.name === from ? { ...x, name: to } : x)).filter((x, i, l) => l.findIndex((y) => y.name === x.name && y.file === x.file) === i),
    [...new Set(co.map((n) => (n === from ? to : n)))],
  );
  const less = (names) => igPeople(tagsOf(post).filter((x) => !names.includes(x.name)), co.filter((n) => !names.includes(n)));
  const invited = (n) => {
    const a = answers.find((x) => x.name === n);
    return t(!out ? 'net.ig.state.willInvite' : a?.state === 'accepted' ? 'net.ig.state.accepted' : a ? 'net.ig.state.open' : 'net.ig.state.invited');
  };
  const story = post.type === 'story';
  const byAgent = !out && /^agent:/.test(post.createdBy || '');
  return (
    <div className="mt-1.5 space-y-2 pl-[25px]" data-lane-people="">
      <div className="flex flex-wrap gap-1.5">
        {tags.filter((x) => !without.includes(x.name)).map((x) => <Person key={`t-${x.name}-${x.file || ''}`} name={x.name} note={t('net.ig.state.tagged')} bad={bad.includes(x.name)} />)}
        {story ? null : co.filter((n) => !without.includes(n)).map((n) => <Person key={`c-${n}`} name={n} note={invited(n)} bad={bad.includes(n)} />)}
      </div>
      {left.length ? <Note>{t('net.ig.tagsLeft', { names: left.map((x) => `@${x.name}`).join(', '), file: left[0].file || '' })}</Note> : null}
      {story && co.length ? <Note>{t('net.ig.storyCoauthors')}</Note> : null}
      {without.length ? <Note>{t('net.ig.wentWithout', { names: without.map((n) => `@${n}`).join(', ') })}</Note> : null}
      {byAgent ? <Note>{t('net.ig.byAgent')}</Note> : null}
      {out && answers.some((a) => a.state === 'open') ? <Note>{t('net.ig.onlyAccepted')}</Note> : null}
      {refused && change ? (
        <div className={LINE_ROSE} data-ig-refused="">
          <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-[1_1_9rem] [overflow-wrap:anywhere]">{bad.length ? t('net.ig.refused', { names: bad.map((n) => `@${n}`).join(', ') }) : t('net.ig.refusedSome')}</span>
          {bad.length === 1 && betas.on('instagramPeople') ? (
            <div className="basis-full"><NameField label={t('net.ig.correct')} start={bad[0]} taken={bad} onAdd={(to) => save(swap(bad[0], to))} action={t('net.ig.saveName')} /></div>
          ) : null}
          <button type="button" disabled={busy} className={LINE_BUTTON} onClick={() => save(bad.length ? less(bad) : null)}>{t(bad.length ? bad.length > 1 ? 'net.ig.withoutThem' : 'net.ig.withoutName' : 'net.ig.withoutAll')}</button>
          <p className="basis-full">{t('net.post.thenApprove')}</p>
        </div>
      ) : null}
    </div>
  );
}
