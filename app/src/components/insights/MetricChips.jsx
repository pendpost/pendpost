// A post's stored numbers as chips, in the detail of a post.
import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { fmtInt } from '../../lib/format.js';

// Delta of the latest value vs the previous history snapshot for one metric.
function metricDelta(history, key) {
  if (!Array.isArray(history) || history.length < 2) return null;
  const cur = history[history.length - 1]?.metrics?.[key];
  const prev = history[history.length - 2]?.metrics?.[key];
  if (typeof cur !== 'number' || typeof prev !== 'number') return null;
  const diff = cur - prev;
  return { dir: diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat', diff };
}

// UX round 4 (2026-07-21): the PRIMARY metrics per platform - the three-or-so
// numbers that answer "how did this do" at a glance. Everything else stays one
// "+N" disclosure away per row (nothing is dropped), so a row reads as a
// judgment, not a data dump. One map drives BOTH the per-post chips and the
// per-platform totals strip - never fork a second config.
const PRIMARY_METRICS = {
  instagram: ['views', 'reach', 'total_interactions'],
  facebook: ['views', 'reach', 'total_interactions'],
  linkedin: ['impressions', 'clicks', 'engagement'],
  youtube: ['views', 'likes', 'comments'],
  gbp: ['views', 'ctaClicks', 'calls'],
  pinterest: ['IMPRESSION', 'PIN_CLICK', 'SAVE'],
  telegram: ['views'],
  ghost: ['sent', 'opened', 'clicks'],
  nostr: ['reactions', 'zaps', 'zapSats'],
  // R3 (ux-audit 2026-08-04): the newly-swept lanes.
  x: ['impressions', 'likes', 'shares'],
  reddit: ['score', 'num_comments', 'upvote_ratio'],
  mastodon: ['favourites', 'reblogs', 'replies'],
};
// The primary keys actually PRESENT on this payload; a platform whose primary
// keys are absent falls back to its first three numeric keys, so a row never
// renders empty while data exists.
function primaryKeysFor(platform, metrics) {
  const present = Object.keys(metrics || {}).filter((k) => typeof metrics?.[k] === 'number');
  const wanted = (PRIMARY_METRICS[platform] || []).filter((k) => present.includes(k));
  return wanted.length ? wanted : present.slice(0, 3);
}

// One metric chip (value + optional delta), shared by the rest/primary split.
function MetricChip({ k, v, history, metricLabel }) {
  const delta = metricDelta(history, k);
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] ring-1 ring-zinc-500/20">
      <span className="text-zinc-500 dark:text-zinc-400">{metricLabel(k)}</span>
      <span className="font-bold text-zinc-800 dark:text-zinc-100">{fmtInt(v)}</span>
      {delta && delta.dir !== 'flat' ? (
        <span className={`inline-flex items-center gap-0.5 font-bold ${delta.dir === 'up' ? 'text-emerald-500' : 'text-red-500'}`}>
          {delta.dir === 'up' ? <ArrowUp size={9} aria-hidden="true" /> : <ArrowDown size={9} aria-hidden="true" />}
          {delta.diff > 0 ? `+${fmtInt(delta.diff)}` : `-${fmtInt(Math.abs(delta.diff))}`}
        </span>
      ) : null}
    </span>
  );
}

// The per-row metric block: primary chips at rest, the remaining metrics behind
// one "+N" toggle. Local state per row - expanding one row never moves another.
// Exported so PostDetail (the after-publish home, dim-3 M5) reuses the SAME chip
// component beside its verify chips - one metric renderer, never a second config.
export function MetricChips({ entry, metricLabel, t }) {
  const [expanded, setExpanded] = useState(false);
  const numeric = Object.entries(entry.metrics || {}).filter(([, v]) => typeof v === 'number');
  const primaryKeys = primaryKeysFor(entry.platform, entry.metrics);
  const primary = numeric.filter(([k]) => primaryKeys.includes(k));
  const rest = numeric.filter(([k]) => !primaryKeys.includes(k));
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {primary.map(([k, v]) => <MetricChip key={k} k={k} v={v} history={entry.history} metricLabel={metricLabel} />)}
      {expanded ? rest.map(([k, v]) => <MetricChip key={k} k={k} v={v} history={entry.history} metricLabel={metricLabel} />) : null}
      {rest.length ? (
        <button
          type="button"
          onClick={() => setExpanded((x) => !x)}
          aria-expanded={expanded}
          className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold text-zinc-500 ring-1 ring-zinc-500/20 transition hover:bg-zinc-500/10 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
        >
          {expanded ? t('insights.lessMetrics') : t('insights.moreMetrics', { count: rest.length })}
        </button>
      ) : null}
    </div>
  );
}
