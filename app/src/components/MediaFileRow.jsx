// The post detail "File" row, with the media-after-posting choice on video posts
// (docs/specs/media-cleanup.md 5.6, owner pick 12.12.2026: option B "Three glyphs on the row").
//
// The row reads as it always did: the file name, its size, and the present / missing badge.
// For a post with a local VIDEO it also asks GET /api/media/after-post for the post's choice and
// the file's fate, and ends in the outcome as short text ("Deletes 18 Dec", "Kept", "Kept by
// the X post") plus three glyph buttons: project default, delete after posting, keep on this
// computer. One click saves (optimistic, reverted on a refusal) and a toast offers Undo.
//
// A file the cleanup already deleted reads "Deleted 18 Dec" in the calm tone: no buttons, no
// size, and never the orange "missing" warning (that warning means a planned post lost its file).
//
// Fail soft: when the read fails (an engine without the route yet answers 404) or says `none`,
// the row is exactly today's row. The read never retries, so a 404 costs one request.
import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDashed, FileImage, FileVideo, FileX2, Pin, Trash2 } from 'lucide-react';
import { getMediaAfterPost, setMediaAfterPost } from '../lib/api.js';
import { fmtBytes, fmtDayMonthName, isImageMedia } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { showToast } from './AppToast.jsx';
import { EYEBROW, PLATFORM_META } from './ui.jsx';
import { INNER_SURFACE } from './ui/tokens.js';
import { IconBadge } from './ui/IconBadge.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { PinTip } from './ui/PinTip.jsx';
import { TAP_TARGET_Y } from './ui/recipes.js';
import { cn } from './ui/cn.js';

const UNDO_MS = 8000;
const P = 'postDetail.mediaAfter';

export const mediaAfterPostKey = (post) => ['mediaAfterPost', post.campaign, post.id, post.clientId || null];

// The channel of the first post the fate names (the twin that keeps or that is still due).
function channelOf(fate) {
  const p = fate?.by?.[0]?.platforms?.[0];
  return p ? PLATFORM_META[p]?.label || p : '';
}

// The outcome beside the buttons: `short` is the visible text, `sentence` its full words
// (the tooltip). null when nothing shows (none, unknown).
export function mediaOutcome(fate, t) {
  if (!fate) return null;
  const date = fate.at ? fmtDayMonthName(fate.at) : '';
  const channel = channelOf(fate);
  switch (fate.state) {
    case 'deletes':
      return {
        short: date ? t(`${P}.deletes`, { date }) : t(`${P}.mode.delete`),
        sentence: date
          ? t(fate.viaProject ? `${P}.sentence.deletesProject` : `${P}.sentence.deletes`, { date })
          : t(`${P}.mode.delete`),
      };
    case 'keeps':
      return { short: t(`${P}.kept`), sentence: t(`${P}.sentence.keeps`) };
    case 'held':
      return channel
        ? { short: t(`${P}.heldBy`, { channel }), sentence: t(`${P}.sentence.heldBy`, { channel }) }
        : { short: t(`${P}.heldOther`), sentence: t(`${P}.sentence.heldOther`) };
    case 'waits':
      if (date) {
        return {
          short: t(`${P}.deletes`, { date }),
          sentence: channel ? t(`${P}.sentence.waitsAt`, { date, channel }) : t(`${P}.sentence.waitsAtOther`, { date }),
        };
      }
      return channel
        ? { short: t(`${P}.waitsFor`, { channel }), sentence: t(`${P}.sentence.waitsFor`, { channel }) }
        : { short: t(`${P}.waitsOther`), sentence: t(`${P}.sentence.waitsOther`) };
    case 'stays':
      return { short: t(`${P}.stays`), sentence: t(`${P}.defaultStays`) };
    case 'gone':
      return {
        short: date ? t(`${P}.deleted`, { date }) : t(`${P}.deletedNoDate`),
        sentence: date ? t(`${P}.sentence.gone`, { date }) : t(`${P}.sentence.goneNoDate`),
      };
    default:
      return null;
  }
}

// What the project default does for THIS post, when the post follows it (mode null).
function defaultTip(mode, fate, t) {
  if (mode != null || !fate) return t(`${P}.mode.default`);
  if (fate.state === 'stays') return t(`${P}.defaultStays`);
  if ((fate.state === 'deletes' || fate.state === 'waits') && fate.viaProject) return t(`${P}.defaultDeletes`);
  return t(`${P}.mode.default`);
}

const GLYPH_BTN = cn(
  'grid h-[26px] w-[30px] place-items-center rounded-[7px] transition',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-wait',
  TAP_TARGET_Y,
);
const GLYPH_IDLE = 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-700/70 dark:hover:text-zinc-50';
const GLYPH_ON = 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900';
const GLYPH_KEEP_ON = 'bg-brand text-white dark:bg-brand-light dark:text-zinc-900';

export default function MediaFileRow({ post }) {
  const t = useT();
  const queryClient = useQueryClient();
  const media = post.media || {};
  const isVideo = Boolean(media.file) && !isImageMedia(media);
  const key = mediaAfterPostKey(post);
  const q = useQuery({
    queryKey: key,
    queryFn: () => getMediaAfterPost({ campaign: post.campaign, postId: post.id, clientId: post.clientId }),
    enabled: isVideo,
    retry: false,
    staleTime: 30_000,
  });
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);

  const fate = isVideo && !q.isError && q.data && q.data.ok !== false ? q.data.fate || null : null;
  const live = Boolean(fate && fate.state && fate.state !== 'none');
  const gone = live && fate.state === 'gone';
  const mode = live ? q.data.mode ?? null : null;
  const out = live ? mediaOutcome(fate, t) : null;

  // `next`: null (project default) | 'delete' | 'keep'. `undo` sends the previous choice back
  // with no second toast.
  const choose = async (next, { undo = false } = {}) => {
    if (busyRef.current) return;
    const prevData = queryClient.getQueryData(key);
    const prevMode = prevData?.mode ?? null;
    if (!undo && next === prevMode) return;
    busyRef.current = true;
    setBusy(true);
    queryClient.setQueryData(key, (old) => (old ? { ...old, mode: next } : old));
    try {
      const res = await setMediaAfterPost({ posts: [{ campaign: post.campaign, postId: post.id }], mode: next ?? 'default', clientId: post.clientId });
      const r = Array.isArray(res?.results) ? res.results[0] : null;
      if (!r || r.ok === false) {
        const e = r?.error;
        const err = new Error(typeof e === 'string' ? e : e?.message || 'media_after_post refused');
        err.code = (e && typeof e === 'object' && e.code) || r?.code;
        throw err;
      }
      const savedMode = r.mode === 'delete' || r.mode === 'keep' ? r.mode : r.mode === undefined ? next : null;
      queryClient.setQueryData(key, (old) => ({ ...(old || {}), ok: true, mode: savedMode, fate: r.fate || old?.fate || null }));
      if (!undo) {
        const toastKey = next === 'delete' ? 'toast.delete' : next === 'keep' ? 'toast.keep' : 'toast.default';
        showToast({
          text: t(`${P}.${toastKey}`),
          action: { label: t(`${P}.undo`), onClick: () => choose(prevMode, { undo: true }) },
          duration: UNDO_MS,
        });
      }
    } catch (err) {
      queryClient.setQueryData(key, prevData);
      showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: `${P}.error` }) });
    } finally {
      busyRef.current = false;
      setBusy(false);
      // Other posts of the same file may change fate too (held / waits), and the post's own
      // field changed in its plan.
      queryClient.invalidateQueries({ queryKey: ['mediaAfterPost'] });
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    }
  };

  const buttons = [
    { v: null, Icon: CircleDashed, label: t(`${P}.mode.default`), tip: defaultTip(mode, fate, t) },
    { v: 'delete', Icon: Trash2, label: t(`${P}.mode.delete`), tip: t(`${P}.mode.delete`) },
    { v: 'keep', Icon: Pin, label: t(`${P}.mode.keep`), tip: t(`${P}.mode.keep`), keep: true },
  ];

  return (
    <div className="space-y-1">
      <p className={EYEBROW}>{t('postDetail.section.file')}</p>
      <div className={`flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs ${INNER_SURFACE}`}>
        <span className="break-all font-bold">{media.file}</span>
        {media.bytes && !gone ? <span className="text-zinc-600 dark:text-zinc-400">{fmtBytes(media.bytes)}</span> : null}
        {/* The glyph follows the actual file, not the post type: a JPEG on a
            media-backed post used to read FileVideo regardless. A file the cleanup
            deleted is not "missing": the outcome text says so instead. */}
        {gone ? null : (
          <IconBadge
            icon={media.exists ? (isImageMedia(media) ? FileImage : FileVideo) : FileX2}
            tone={media.exists ? 'ok' : 'warn'}
            label={media.exists ? t('postDetail.file.present') : t('postDetail.file.missing')}
          />
        )}
        {live ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-2">
            {out ? <Outcome short={out.short} sentence={out.sentence} gone={gone} /> : null}
            {gone ? null : (
              <span
                role="group"
                aria-label={t(`${P}.group`)}
                className="inline-flex gap-0.5 rounded-[9px] bg-white p-0.5 ring-1 ring-inset ring-zinc-300 dark:bg-zinc-900 dark:ring-zinc-600"
              >
                {buttons.map(({ v, Icon, label, tip, keep }) => {
                  const on = mode === v;
                  return (
                    <Tip key={v || 'default'} label={tip}>
                      <button
                        type="button"
                        aria-pressed={on}
                        aria-label={label}
                        disabled={busy}
                        onClick={() => choose(v)}
                        className={cn(GLYPH_BTN, on ? (keep ? GLYPH_KEEP_ON : GLYPH_ON) : GLYPH_IDLE)}
                      >
                        <Icon size={14} aria-hidden="true" />
                      </button>
                    </Tip>
                  );
                })}
              </span>
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}

// The short outcome, with its full sentence on hover, tap or Enter/Space (PinTip, the house
// bubble a touch user can reach too). The sentence is also the button's description.
function Outcome({ short, sentence, gone }) {
  const descId = useId();
  return (
    <>
      <PinTip label={sentence}>
        <button
          type="button"
          aria-describedby={descId}
          className={cn(
            'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1 text-xs text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-zinc-300',
            TAP_TARGET_Y,
          )}
        >
          {gone ? <Trash2 size={12} aria-hidden="true" /> : null}
          {short}
        </button>
      </PinTip>
      <span id={descId} className="sr-only">{sentence}</span>
    </>
  );
}
