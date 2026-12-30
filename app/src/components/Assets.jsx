import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Upload, Search, Play, FileVideo, Zap, Loader2, CheckCircle2, AlertTriangle, Clapperboard, Captions, X, Plus, Trash2, Pencil, LayoutGrid, List, Image as ImageIcon, Film, FileText, ArrowDownUp } from 'lucide-react';
import { useAssets, deleteAsset, renameAsset } from '../lib/api.js';
import { useAssetUpload } from '../lib/useAssetUpload.js';
import { useT } from '../lib/i18n.js';
import PdfPages from './PdfPages.jsx';
import { isPdfAsset, pdfSize } from './LinkedInFile.jsx';
import { useBetas } from '../lib/betas.js';
import { fmtBytes, prettyCampaign, fmtFull, RES_ASPECT } from '../lib/format.js';
import { Skeleton, INNER_SURFACE, FIELD_SURFACE, CoverThumb, FilterChip, SelectAllControl, Modal, CloseButton } from './ui.jsx';
import { Select } from './ui/Select.jsx';
import { TAP_TARGET } from './ui/recipes.js';
import { Checkbox } from './ui/Checkbox.jsx';
import { IconBadge } from './ui/IconBadge.jsx';
import { HdBadge } from './ui/HdBadge.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { useConfirm, usePrompt } from './ui/confirm.jsx';

const RES_LABEL = { 'story-9x16': '9:16', 'feed-4x5': '4:5', 'square-1x1': '1:1' };

// RES_ASPECT (resolution -> cover box aspect) is the shared map in format.js, reused
// here and by the Planner's mediaAspect so the asset grid and the calendar can never
// drift. 'other'/unknown is absent on purpose - the caller falls back to portrait.

// B9: pick a sensible default composer post type for an asset's resolution so the
// pre-seeded draft starts on the format the media actually fits. A 9:16 portrait
// defaults to a reel; everything else to a plain feed video. The operator can
// still change it in the composer - this only sets the starting selection.
function seedTypeForAsset(asset) {
  // U: a still image used to seed as a reel or video, which is its own defect - the
  // composer opened on a format the file cannot be. isImageAsset is the single
  // image predicate the badges and the no-<video> path already share.
  if (isImageAsset(asset)) return 'image';
  return asset.checks?.resolution === 'story-9x16' ? 'reel' : 'video';
}

// A4: an asset is an image when the backend says so (kind) or, defensively, when
// its filename carries a still extension - so the UI degrades correctly even if a
// legacy cached probe predates the kind field. Single source of truth for every
// image branch (the type badge, the card's no-<video> path, the type filter).
function isImageAsset(asset) {
  return asset?.kind === 'image' || /\.(jpe?g|png|webp|gif)$/i.test(asset?.file || '');
}
const RES_TIP_KEY = {
  'story-9x16': 'assets.spec.res.story',
  'feed-4x5': 'assets.spec.res.feed',
  'square-1x1': 'assets.spec.res.square',
};

// Technical specs follow the secondary-label rule: short + meaningful resolution
// stays as text; the jargon flags (codec, faststart) become icon + color + tooltip.
// The image/video type indicator: an icon-only badge (Image/Film, aria-hidden) with
// a tooltip + accessible name, so a screen reader hears the kind and a sighted user
// reads it on hover. Shared by the card SpecRow and the list row meta cluster.
function TypeBadge({ isImage }) {
  const t = useT();
  return (
    <IconBadge
      icon={isImage ? ImageIcon : Film}
      tone="neutral"
      label={isImage ? t('assets.spec.type.image') : t('assets.spec.type.video')}
    />
  );
}

function SpecRow({ asset }) {
  const t = useT();
  if (isPdfAsset(asset)) return <IconBadge icon={FileText} tone="neutral" text={t('net.pdf.badge')} label={pdfSize({ pages: asset.probe?.pages }, t) || t('net.pdf.badge')} />;
  const c = asset.checks;
  if (!c) return null;
  const isImage = isImageAsset(asset);
  const resKnown = c.resolution !== 'other';
  // Pills are uniform NEUTRAL for descriptive facts (type, known resolution, codec/
  // faststart OK) so a healthy asset reads as one calm row; only a real problem (unknown
  // resolution, bad codec/faststart) turns amber, so colour means "needs attention", never
  // "active vs inactive". (item 12)
  return (
    <div className="flex flex-wrap items-center gap-1">
      <TypeBadge isImage={isImage} />
      <IconBadge
        tone={resKnown ? 'neutral' : 'warn'}
        text={RES_LABEL[c.resolution] || `${asset.probe?.width}x${asset.probe?.height}`}
        label={RES_TIP_KEY[c.resolution] ? t(RES_TIP_KEY[c.resolution]) : t('assets.spec.res.other')}
      />
      {/* A4: codec + faststart are H.264/MP4-atom verdicts - meaningless for a still
          image (the backend nulls them), so an image shows resolution + type only. */}
      {isImage ? null : (
        <>
          <IconBadge
            icon={FileVideo}
            tone={c.codecOk ? 'neutral' : 'warn'}
            label={c.codecOk ? t('assets.spec.codecOk') : t('assets.spec.codecBad')}
          />
          <IconBadge
            icon={Zap}
            tone={c.faststart ? 'neutral' : 'warn'}
            label={c.faststart ? t('assets.spec.faststartOk') : t('assets.spec.faststartBad')}
          />
          {/* The quality Instagram will serve this at: green HD when the master clears
              the 8 Mbps floor, amber 720p (bitrate in the tooltip) when it is too thin.
              Self-hides on unprobed videos. */}
          <HdBadge hdReady={c.hdReady} bitrate={asset.probe?.bitrate} />
        </>
      )}
    </div>
  );
}

export function AssetCard({ asset, onAttach, onDelete, onRename, selectedIndex = 0, onToggleSelect }) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  const used = asset.usedBy && asset.usedBy.length;
  const isImage = isImageAsset(asset);
  const isPdf = isPdfAsset(asset);
  const aspectClass = RES_ASPECT[asset.checks?.resolution] || 'aspect-[9/16]';
  return (
    <div className={`flex flex-col overflow-hidden rounded-xl ${INNER_SURFACE}`}>
      <div className="relative bg-black/5 dark:bg-black/20">
        {isPdf ? (
          <button type="button" onClick={() => setPlaying(true)} className="block w-full" aria-label={t('assets.card.openPdf', { file: asset.file })}>
            <CoverThumb media={asset} className="aspect-[4/5] w-full" />
          </button>
        ) : isImage ? (
          // A4: a still image has no playback - show the picture itself (CoverThumb's
          // image branch), never a play button or a <video>.
          <CoverThumb media={asset} className={`${aspectClass} w-full`} />
        ) : playing && asset.url ? (
          <>
            <video
              src={asset.url}
              poster={asset.cover || undefined}
              controls
              autoPlay
              onEnded={() => setPlaying(false)}
              className={`${aspectClass} w-full bg-black object-contain`}
            />
            <Tip label={t('assets.card.closePlayback')}>
              <button
                type="button"
                onClick={() => setPlaying(false)}
                aria-label={t('assets.card.closePlayback')}
                className="absolute right-1.5 top-1.5 z-10 grid h-6 w-6 place-items-center rounded-full bg-black/55 text-white backdrop-blur transition hover:bg-black/70"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </Tip>
          </>
        ) : (
          <button type="button" onClick={() => setPlaying(true)} className="group relative block w-full" aria-label={t('assets.card.play', { file: asset.file })}>
            {/* US-ASSET-13: cover JPEG when present, else the video's own first
                frame - never a bare icon (CoverThumb owns that fallback). */}
            <CoverThumb media={asset} className={`${aspectClass} w-full`} />
            <span className="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-black/55 text-white backdrop-blur">
                <Play size={18} aria-hidden="true" />
              </span>
            </span>
          </button>
        )}
      </div>
      {isPdf && playing && asset.url ? (
        <Modal onClose={() => setPlaying(false)} label={asset.file} width="max-w-lg">
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0 truncate text-sm font-bold">{asset.file}</h2>
            <CloseButton onClick={() => setPlaying(false)} />
          </div>
          <PdfPages url={asset.url} pages={asset.probe?.pages} />
        </Modal>
      ) : null}
      <div className="space-y-1.5 p-2.5">
        <Tip label={asset.file} align="start">
          <button type="button" className="block w-full truncate text-left text-xs font-bold">{asset.file}</button>
        </Tip>
        <div className="flex flex-wrap items-center gap-1">
          <SpecRow asset={asset} />
          {asset.captions?.length ? (
            <IconBadge
              icon={Captions}
              tone="info"
              text={String(asset.captions.length)}
              label={t('assets.card.captions', { count: asset.captions.length })}
            />
          ) : null}
        </div>
        <p className="text-[10px] text-zinc-600 dark:text-zinc-400">
          {asset.probe?.durationSec ? `${asset.probe.durationSec}s · ` : ''}
          {isPdf ? pdfSize({ pages: asset.probe?.pages, bytes: asset.bytes }, t) : fmtBytes(asset.bytes)}
        </p>
        {used ? (
          <Tip label={asset.usedBy.map((u) => `${u.postId} · ${prettyCampaign(u.campaign)}${u.scheduledAt ? ` · ${fmtFull(u.scheduledAt)}` : ''}`).join(' / ')}>
            <button type="button" className="text-[10px] font-bold text-zinc-600 dark:text-zinc-300">
              {t('assets.card.usedIn', { count: asset.usedBy.length })}
            </button>
          </Tip>
        ) : (
          <p className="text-[10px] text-zinc-600 dark:text-zinc-400">{t('assets.card.unused')}</p>
        )}
        {/* "Posten" is the dominant action (item 12): a brand-filled, full-width primary.
            Rename + delete drop to quiet icon-only buttons beside it (mirroring the list row). */}
        <div className="flex items-center gap-1.5 pt-0.5">
          {onAttach && !isPdf ? (
            /* U: the per-card attach CTA is replaced by a selection checkbox, so the
               per-card control count is flat and one asset or twenty go the same way.
               The position number is the second, non-colour signal AND the order
               affordance: selection order is what publishes. */
            <label className="flex flex-1 cursor-pointer items-center gap-2 rounded-lg bg-zinc-200/60 px-2.5 py-2 text-xs font-bold transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:hover:bg-zinc-700/60">
              <Checkbox checked={selectedIndex > 0} onChange={onToggleSelect} aria-label={t('assets.select.toggleAria', { file: asset.file })} />
              <span className="truncate">{t('assets.select.pick')}</span>
              {selectedIndex > 0 ? (
                <span className="ml-auto grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand px-1 text-[11px] font-bold text-white dark:bg-brand-light dark:text-zinc-900">{selectedIndex}</span>
              ) : null}
            </label>
          ) : null}
          <Tip label={t('assets.card.renameAria', { file: asset.file })}>
            <button
              type="button"
              onClick={() => onRename(asset)}
              aria-label={t('assets.card.renameAria', { file: asset.file })}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-zinc-200/60 text-zinc-600 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60"
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          </Tip>
          <Tip label={t('assets.card.deleteAria', { file: asset.file })}>
            <button
              type="button"
              onClick={() => onDelete(asset)}
              aria-label={t('assets.card.deleteAria', { file: asset.file })}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-red-500/10 text-red-600 transition hover:bg-red-500/15 dark:text-red-300"
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </Tip>
        </div>
      </div>
    </div>
  );
}

// A4 list-row layout: the same asset rendered as a compact <li> for the list view -
// a small static thumbnail (CoverThumb; an image shows its picture, a video its
// cover/first-frame, never a play affordance here), the truncated name, a meta
// cluster (type badge + resolution via SpecRow, used/unused, size, modified date),
// and the SAME attach/rename/delete handlers + aria-label keys as the card. Wrapped
// by a <ul role="list"> in the parent.
export function AssetRow({ asset, onAttach, onDelete, onRename, selectedIndex = 0, onToggleSelect }) {
  const t = useT();
  const used = asset.usedBy && asset.usedBy.length;
  return (
    <li className={`flex items-center gap-3 rounded-xl p-2 ${INNER_SURFACE}`}>
      <CoverThumb media={asset} className="h-12 w-12 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-1">
        <Tip label={asset.file} align="start">
          <button type="button" className="block max-w-full truncate text-left text-xs font-bold">{asset.file}</button>
        </Tip>
        <div className="flex flex-wrap items-center gap-1">
          <SpecRow asset={asset} />
          {asset.captions?.length ? (
            <IconBadge icon={Captions} tone="info" text={String(asset.captions.length)} label={t('assets.card.captions', { count: asset.captions.length })} />
          ) : null}
          {used ? (
            <Tip label={asset.usedBy.map((u) => `${u.postId} · ${prettyCampaign(u.campaign)}${u.scheduledAt ? ` · ${fmtFull(u.scheduledAt)}` : ''}`).join(' / ')}>
              <button type="button" className="text-[10px] font-bold text-zinc-600 dark:text-zinc-300">
                {t('assets.card.usedIn', { count: asset.usedBy.length })}
              </button>
            </Tip>
          ) : (
            <span className="text-[10px] text-zinc-600 dark:text-zinc-400">{t('assets.card.unused')}</span>
          )}
        </div>
        <p className="text-[10px] text-zinc-600 dark:text-zinc-400">
          {asset.probe?.durationSec ? `${asset.probe.durationSec}s · ` : ''}
          {isPdfAsset(asset) ? pdfSize({ pages: asset.probe?.pages, bytes: asset.bytes }, t) : fmtBytes(asset.bytes)}
          {asset.modifiedAt ? ` · ${t('assets.row.modified', { when: fmtFull(asset.modifiedAt) })}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onAttach && !isPdfAsset(asset) ? (
          <span className="flex items-center gap-1.5">
            {selectedIndex > 0 ? (
              <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1 text-[11px] font-bold text-white dark:bg-brand-light dark:text-zinc-900">{selectedIndex}</span>
            ) : null}
            <Checkbox checked={selectedIndex > 0} onChange={onToggleSelect} aria-label={t('assets.select.toggleAria', { file: asset.file })} />
          </span>
        ) : null}
        <Tip label={t('assets.card.renameAria', { file: asset.file })}>
          <button
            type="button"
            onClick={() => onRename(asset)}
            aria-label={t('assets.card.renameAria', { file: asset.file })}
            className="grid h-8 w-8 place-items-center rounded-lg bg-zinc-200/60 text-zinc-600 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60"
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
        </Tip>
        <Tip label={t('assets.card.deleteAria', { file: asset.file })}>
          <button
            type="button"
            onClick={() => onDelete(asset)}
            aria-label={t('assets.card.deleteAria', { file: asset.file })}
            className="grid h-8 w-8 place-items-center rounded-lg bg-red-500/10 text-red-600 transition hover:bg-red-500/15 dark:text-red-300"
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </Tip>
      </div>
    </li>
  );
}

export default function Assets({ onAttach }) {
  const t = useT();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const { data, isLoading, isError } = useAssets(true);
  const betas = useBetas();
  const loadError = isError || Boolean(data?.error);
  // B9: the canonical media directory the server reports for the active client.
  // The Attach CTA builds `${dir}/${file}` from this so the seeded path matches
  // VideoPicker's `${assetsData.dir}/${file}` exactly (not a hardcoded prefix).
  const dir = data?.dir || '';
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState('all');
  const [mediaType, setMediaType] = useState('all'); // 'all' | 'image' | 'video' | 'pdf'
  const [sort, setSort] = useState('newest'); // newest | oldest | largest | smallest
  // A4: persisted grid<->list view, mirroring the studio-theme / pendpost-locale
  // idiom (read once from localStorage, persisted in an effect below). Guarded like
  // i18n.resolveLocale(): localStorage may be unavailable (private mode, or a test
  // env that ships no Storage), so a failed read just falls back to the grid default.
  const [view, setView] = useState(() => {
    try { return localStorage.getItem('pendpost-assets-view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
  });
  // A9: drag/drop + upload is the shared useAssetUpload engine (lib/useAssetUpload)
  // - the same one the Composer picker and the post detail reuse, so all upload
  // surfaces behave identically. The dashed overlay is dragover-only (dragging),
  // handlers live on the persistent panel root, and errors come back localized.
  const { dragging, uploads, dragHandlers, handleFiles, openPicker, inputRef, dismissUpload } = useAssetUpload();

  useEffect(() => {
    try { localStorage.setItem('pendpost-assets-view', view); } catch { /* private mode - ignore */ }
  }, [view]);


  const assets = useMemo(() => data?.assets || [], [data]);
  const shown = useMemo(
    () => {
      const filtered = assets.filter((a) => {
        if (q && !a.file.toLowerCase().includes(q.toLowerCase())) return false;
        // Media-type filter (A4): narrow to images or videos by kind.
        if (mediaType === 'image' && !isImageAsset(a)) return false;
        if (mediaType === 'video' && (isImageAsset(a) || isPdfAsset(a))) return false;
        if (mediaType === 'pdf' && !isPdfAsset(a)) return false;
        if (folder === 'unused') return !(a.usedBy && a.usedBy.length);
        if (folder === 'used') return Boolean(a.usedBy && a.usedBy.length);
        if (['story-9x16', 'feed-4x5', 'square-1x1'].includes(folder)) return a.checks?.resolution === folder;
        return true;
      });
      // Sort (A4): newest/oldest by modifiedAt, largest/smallest by bytes. A copy so
      // the source assets array (and readdir order) is never mutated in place.
      const sorted = [...filtered];
      sorted.sort((a, b) => {
        switch (sort) {
          case 'oldest': return new Date(a.modifiedAt || 0) - new Date(b.modifiedAt || 0);
          case 'largest': return (b.bytes || 0) - (a.bytes || 0);
          case 'smallest': return (a.bytes || 0) - (b.bytes || 0);
          case 'newest':
          default: return new Date(b.modifiedAt || 0) - new Date(a.modifiedAt || 0);
        }
      });
      return sorted;
    },
    [assets, q, folder, mediaType, sort],
  );

  // U: multi-select attach, reusing the idiom Freigaben already proved rather than
  // growing a second one. Order is SELECTION order (an array, not a Set) because the
  // click sequence IS the intent and it is visible live; reordering afterwards stays
  // exclusively in the Composer's existing move up/down, never duplicated here.
  const [selected, setSelected] = useState([]);
  // Freigaben's hard-won rule: a bulk action never trusts the raw selection. Intersect
  // with what is actually VISIBLE on every read, so changing a filter can never attach
  // an asset the operator can no longer see.
  const visibleSelected = useMemo(
    () => selected.filter((f) => shown.some((a) => a.file === f)),
    [selected, shown],
  );
  const selectedIndexOf = (file) => visibleSelected.indexOf(file) + 1;
  const toggleSelect = (file) => setSelected((prev) => (prev.includes(file) ? prev.filter((f) => f !== file) : [...prev, file]));
  const clearSelection = () => setSelected([]);
  const toggleSelectAllVisible = () => setSelected((prev) => (
    visibleSelected.length === shown.length ? prev.filter((f) => !shown.some((a) => a.file === f)) : [...prev.filter((f) => !shown.some((a) => a.file === f)), ...shown.map((a) => a.file)]
  ));
  // The Assets page does not know which lanes the post will target, so it caps only at
  // the STRUCTURAL bound the server enforces. Per-lane caps stay in Pruefen, where the
  // platforms are known. The recovering action is named, never a dead end.
  const CAROUSEL_STRUCTURAL_MAX = 20;
  const overCap = visibleSelected.length > CAROUSEL_STRUCTURAL_MAX;
  const attachSelected = () => {
    if (!onAttach || !visibleSelected.length || overCap) return;
    const assetOf = (f) => shown.find((a) => a.file === f);
    if (visibleSelected.length === 1) {
      const a = assetOf(visibleSelected[0]);
      onAttach({ mediaPath: `${dir}/${a.file}`, type: seedTypeForAsset(a) });
    } else {
      onAttach({ mediaItems: visibleSelected.map((f) => `${dir}/${f}`), type: 'carousel' });
    }
    clearSelection();
  };

  // A readable list of the posts that reference an asset, for the destructive
  // confirm body (C2): "r07 · Launch 2026 / r08 · Other". usedBy is the same
  // join scanAssets surfaces (campaign/postId).
  const usedByLabel = (asset) => (asset.usedBy || [])
    .map((u) => `${u.postId} · ${prettyCampaign(u.campaign)}`)
    .join(' / ');

  // Delete one asset. SURFACES the using post(s) in the confirm body before the
  // destructive action; the human click is the confirmation, so an in-use delete
  // passes confirm:true to satisfy the server's needs_confirm gate. Invalidates
  // ['assets'] on success.
  const handleDelete = async (asset) => {
    const inUse = Boolean(asset.usedBy && asset.usedBy.length);
    const okToGo = await confirm({
      title: t('assets.delete.title', { file: asset.file }),
      body: inUse
        ? t('assets.delete.bodyInUse', { file: asset.file, count: asset.usedBy.length, posts: usedByLabel(asset) })
        : t('assets.delete.body'),
      confirmLabel: t('assets.delete.confirm'),
      danger: true,
      // Suppressible for a plain delete; never when the asset is in use (that warning
      // names the posts that would break and must always be seen).
      rememberKey: inUse ? undefined : 'assets.delete',
    });
    if (!okToGo) return;
    try {
      await deleteAsset(asset.file, inUse);
      queryClient.invalidateQueries({ queryKey: ['assets'] });
    } catch (err) {
      await confirm({
        title: t('assets.delete.title', { file: asset.file }),
        body: t('assets.mutate.errorGeneric'),
        confirmLabel: t('assets.delete.confirm'),
      });
    }
  };

  // Rename one asset. Prompts for the new name (defaulting to the current one),
  // surfaces the using post(s) when in-use so the owner sees the breakage before
  // committing, then calls renameAsset (confirm:true when in-use). Invalidates
  // ['assets'] on success.
  const handleRename = async (asset) => {
    const inUse = Boolean(asset.usedBy && asset.usedBy.length);
    const toName = await prompt({
      title: t('assets.rename.title', { file: asset.file }),
      body: inUse
        ? t('assets.rename.bodyInUse', { file: asset.file, count: asset.usedBy.length, posts: usedByLabel(asset) })
        : t('assets.rename.body'),
      placeholder: t('assets.rename.placeholder'),
      defaultValue: asset.file,
      confirmLabel: t('assets.rename.confirm'),
    });
    if (!toName || toName.trim() === '' || toName.trim() === asset.file) return;
    try {
      await renameAsset(asset.file, toName.trim(), inUse);
      queryClient.invalidateQueries({ queryKey: ['assets'] });
    } catch (err) {
      await confirm({
        title: t('assets.rename.title', { file: asset.file }),
        body: err?.code === 'invalid_input' && /exists/i.test(err?.message || '')
          ? t('assets.mutate.errorExists')
          : t('assets.mutate.errorGeneric'),
        confirmLabel: t('assets.rename.confirm'),
      });
    }
  };

  const folders = [
    ['all', t('assets.filter.all')],
    ['unused', t('assets.filter.unused')],
    ['used', t('assets.filter.used')],
    ['story-9x16', '9:16'],
    ['feed-4x5', '4:5'],
    ['square-1x1', '1:1'],
  ];

  return (
    <div
      className="relative flex h-full flex-col gap-3"
      {...dragHandlers}
    >
      <header className="flex flex-wrap items-center gap-2">
        <div>
          {/* The app-shell page title already names this screen; the in-panel h2 was
              a second, stacked copy of the same word (Insights, its sibling, shows no
              in-panel h2). Keep only the file-count caption here - the raw media-dir
              path was operator noise, so the subline is just the count. */}
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('assets.header.fileCount', { count: assets.length })}</p>
        </div>
        <span className="flex-1" />
        <div className="relative">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('assets.search.placeholder')} aria-label={t('assets.search.placeholder')} className={`w-44 rounded-xl border-0 py-2 pl-8 pr-3 text-sm ${INNER_SURFACE}`} />
        </div>
        {/* A4: grid<->list segmented control. aria-pressed marks the active view
            (not color-only) and each button carries an explicit switch-to label. */}
        <div className={`flex items-center gap-0.5 rounded-xl p-0.5 ${INNER_SURFACE}`} role="group" aria-label={t('assets.sort.label')}>
          <Tip label={t('assets.view.toGrid')}>
            <button
              type="button"
              onClick={() => setView('grid')}
              aria-pressed={view === 'grid'}
              aria-label={t('assets.view.toGrid')}
              className={`grid h-7 w-7 place-items-center rounded-lg transition ${view === 'grid' ? 'bg-brand text-white dark:bg-brand-light dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60'}`}
            >
              <LayoutGrid size={14} aria-hidden="true" />
            </button>
          </Tip>
          <Tip label={t('assets.view.toList')}>
            <button
              type="button"
              onClick={() => setView('list')}
              aria-pressed={view === 'list'}
              aria-label={t('assets.view.toList')}
              className={`grid h-7 w-7 place-items-center rounded-lg transition ${view === 'list' ? 'bg-brand text-white dark:bg-brand-light dark:text-zinc-900' : 'text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60'}`}
            >
              <List size={14} aria-hidden="true" />
            </button>
          </Tip>
        </div>
        <button type="button" onClick={openPicker} className="flex items-center gap-1.5 rounded-xl bg-brand px-3 py-2 text-sm font-bold text-white shadow-lg shadow-brand/20 transition hover:bg-brand/90 dark:bg-brand-light dark:text-zinc-900">
          <Upload size={14} aria-hidden="true" />
          {t('assets.upload.button')}
        </button>
        <input ref={inputRef} type="file" accept={`video/*,image/png,image/jpeg,image/webp,image/gif${betas.on('linkedinFiles') ? ',application/pdf' : ''}`} multiple className="hidden" aria-label={t('assets.upload.button')} onChange={(e) => { handleFiles(e.target.files); e.target.value = ''; }} />
      </header>

      {/* A9: the dashed drop target appears ONLY while a drag is in flight, so it
          never competes with the grid at rest. It's a click-through overlay
          (pointer-events-none) covering the whole panel; the panel root owns the
          drag handlers. Keyboard/click upload stays on the header Upload button. */}
      {dragging ? (
        <div
          role="region"
          aria-label={t('assets.drop.region')}
          className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-brand bg-brand/5 text-center text-sm font-bold text-brand backdrop-blur-sm dark:text-brand-light"
        >
          {t('assets.drop.prompt')}
        </div>
      ) : null}

      {uploads.length ? (
        <ul role="status" aria-live="polite" className="space-y-1">
          {uploads.map((u) => (
            <li key={u.name} className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-[11px] ${INNER_SURFACE}`}>
              {u.state === 'uploading' ? <Loader2 size={12} className="animate-spin text-zinc-600" aria-hidden="true" /> : u.state === 'done' ? <CheckCircle2 size={12} className="text-emerald-500" aria-hidden="true" /> : <AlertTriangle size={12} className="text-red-500" aria-hidden="true" />}
              <span className="flex-1 truncate font-bold">{u.name}</span>
              <span className={u.state === 'error' ? 'text-red-600 dark:text-red-300' : 'text-zinc-600 dark:text-zinc-400'}>{u.state === 'uploading' ? t('assets.upload.statusUploading') : u.state === 'done' ? t('assets.upload.statusDone') : u.error}</span>
              {u.state === 'error' ? (
                <Tip label={t('assets.upload.dismissTip')}>
                  <button
                    type="button"
                    onClick={() => dismissUpload(u.name)}
                    aria-label={t('assets.upload.dismissAria', { name: u.name })}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-zinc-600 dark:text-zinc-400 transition hover:bg-zinc-300/60 hover:text-zinc-600 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-200"
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </Tip>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('assets.filter.usage')}>
          {folders.map(([k, label]) => (
            <FilterChip key={k} active={folder === k} onClick={() => setFolder(k)} label={label} />
          ))}
        </div>
        <span className="mx-0.5 hidden h-4 w-px self-center bg-zinc-300/70 dark:bg-zinc-700/70 sm:block" aria-hidden="true" />
        {/* A4: media-type filter (all / images / videos) via kind. The group carries
            an accessible name so its "All" is distinct from the usage-filter "All"; a
            small visible "Type" caption mirrors that name for sighted users, so the two
            identical "All" chips no longer read the same. */}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('assets.filter.type')}>
          <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400" aria-hidden="true">{t('assets.filter.type')}</span>
          <FilterChip active={mediaType === 'all'} onClick={() => setMediaType('all')} label={t('assets.filter.all')} />
          <FilterChip active={mediaType === 'image'} onClick={() => setMediaType('image')} icon={ImageIcon} label={t('assets.filter.image')} />
          <FilterChip active={mediaType === 'video'} onClick={() => setMediaType('video')} icon={Film} label={t('assets.filter.video')} />
          {assets.some(isPdfAsset) ? <FilterChip active={mediaType === 'pdf'} onClick={() => setMediaType('pdf')} icon={FileText} label={t('net.pdf.badge')} /> : null}
        </div>
        <span className="flex-1" />
        {/* A4: sort control. */}
        <label className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
          <ArrowDownUp size={12} aria-hidden="true" />
          <span className="sr-only">{t('assets.sort.label')}</span>
          <Select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            aria-label={t('assets.sort.label')}
            wrapClassName="w-auto"
            className={`${TAP_TARGET} rounded-lg px-2 py-1 text-[11px] font-bold ${FIELD_SURFACE}`}
          >
            <option value="newest">{t('assets.sort.newest')}</option>
            <option value="oldest">{t('assets.sort.oldest')}</option>
            <option value="largest">{t('assets.sort.largest')}</option>
            <option value="smallest">{t('assets.sort.smallest')}</option>
          </Select>
        </label>
      </div>

      {loadError ? (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300">
          <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
          <span>{t('assets.error.loadFailed')}</span>
        </div>
      ) : null}

      {/* U: a TRANSIENT action bar, present only while a selection exists - exactly like
          the existing drag overlay. At rest the page is quieter than before, because the
          N per-card attach CTAs are gone. */}
      {onAttach && visibleSelected.length ? (
        <div className={`mb-2 flex flex-wrap items-center gap-2 rounded-xl p-2 ${INNER_SURFACE}`}>
          <SelectAllControl
            total={shown.length}
            selectedCount={visibleSelected.length}
            onToggle={toggleSelectAllVisible}
            allKey="assets.select.all"
            clearKey="assets.select.clear"
          />
          <span className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
            {t('assets.select.count', { n: visibleSelected.length })}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {overCap ? (
              <span className="text-[11px] text-amber-700 dark:text-amber-300">
                {t('assets.select.overCap', { max: CAROUSEL_STRUCTURAL_MAX, over: visibleSelected.length - CAROUSEL_STRUCTURAL_MAX })}
              </span>
            ) : null}
            <button
              type="button"
              onClick={clearSelection}
              className="rounded-lg px-2 py-1 text-[11px] font-bold text-zinc-600 transition hover:bg-zinc-300/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60"
            >
              {t('assets.select.clear')}
            </button>
            <button
              type="button"
              onClick={attachSelected}
              aria-disabled={overCap ? true : undefined}
              className={`flex items-center gap-1.5 rounded-lg bg-brand px-2.5 py-1.5 text-xs font-bold text-white shadow-sm transition dark:bg-brand-light dark:text-zinc-900 ${overCap ? 'cursor-not-allowed opacity-40' : 'hover:bg-brand/90 dark:hover:bg-brand-light/90'}`}
            >
              <Plus size={14} aria-hidden="true" />
              {visibleSelected.length === 1 ? t('assets.select.attachOne') : t('assets.select.attachAlbum', { n: visibleSelected.length })}
            </button>
          </div>
        </div>
      ) : null}

      {/* Grows with the library; the app's one scroller (<main>) moves it (shell rule). */}
      <div className="flex-1">
        {isLoading ? (
          view === 'list' ? (
            <ul role="list" className="space-y-2">
              {Array.from({ length: 8 }, (_, i) => <li key={i}><Skeleton className="h-16 w-full" /></li>)}
            </ul>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
              {Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="aspect-[9/16] w-full" />)}
            </div>
          )
        ) : shown.length ? (
          view === 'list' ? (
            <ul role="list" aria-label={t('assets.row.list')} className="space-y-2">
              {shown.map((a) => <AssetRow key={a.file} asset={a} onAttach={onAttach} onDelete={handleDelete} onRename={handleRename} selectedIndex={selectedIndexOf(a.file)} onToggleSelect={() => toggleSelect(a.file)} />)}
            </ul>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
              {shown.map((a) => <AssetCard key={a.file} asset={a} onAttach={onAttach} onDelete={handleDelete} onRename={handleRename} selectedIndex={selectedIndexOf(a.file)} onToggleSelect={() => toggleSelect(a.file)} />)}
            </div>
          )
        ) : assets.length === 0 && !q && folder === 'all' && mediaType === 'all' ? (
          // First-run (US-ONB-03): the library is TRULY empty (no asset at all)
          // and no search/filter is narrowing it. A welcome that points to upload -
          // distinct from the no-match state below which only shows when a filter
          // hides existing assets.
          <div className="grid h-full place-items-center py-16">
            <div className="max-w-sm space-y-2 text-center">
              <Clapperboard size={26} className="mx-auto text-zinc-500" aria-hidden="true" />
              <p className="text-sm font-bold">{t('assets.firstRun.title')}</p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('assets.firstRun.body')}</p>
            </div>
          </div>
        ) : (
          <div className="grid h-full place-items-center py-16">
            <div className="max-w-xs space-y-2 text-center">
              <Clapperboard size={26} className="mx-auto text-zinc-500" aria-hidden="true" />
              <p className="text-sm font-bold">{t('assets.empty.title')}</p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('assets.empty.hint')}</p>
              <button
                type="button"
                onClick={() => { setQ(''); setFolder('all'); setMediaType('all'); }}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold text-brand transition hover:bg-brand/5 dark:text-brand-light"
              >
                <X size={12} aria-hidden="true" />
                {t('assets.clearFilters')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
