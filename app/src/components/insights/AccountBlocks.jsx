// The audience of an account: what a network says about the people, not about a post. One renderer per
// lane; a lane without one is skipped.
import { fmtInt } from '../../lib/format.js';
import { EYEBROW, INNER_SURFACE, PLATFORM_META } from '../ui.jsx';

// The account-scoped GBP performance scalars, in the digest's display order. The
// labels resolve via the shared metric.* locale keys (same map as the per-post
// rows), so this list is the only gbp-specific thing in the generic panel.
const GBP_ACCOUNT_METRICS = ['calls', 'websiteClicks', 'directions', 'bookings', 'conversations', 'impressions'];

// One account-lane block renderer: gbp's local-performance chips + top search
// keywords. `block` is state.insights.account.gbp = { performance, fetchedAt }.
function GbpAccountBlock({ block, t, metricLabel }) {
  const perf = block?.performance;
  if (!perf) return null;
  const meta = PLATFORM_META.gbp;
  const Icon = meta?.Icon;
  return (
    <div className="space-y-2">
      <span className="inline-flex items-center gap-1.5">
        {Icon ? <Icon size={13} className={meta.color} aria-hidden="true" /> : null}
        <span className="text-[11px] font-bold">{meta?.label || 'gbp'}</span>
      </span>
      <div className="flex flex-wrap gap-1">
        {GBP_ACCOUNT_METRICS.map((k) => (
          <span
            key={k}
            className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] ring-1 ring-zinc-500/20"
            aria-label={t('insights.metric.aria', { platform: meta?.label || 'gbp', metric: metricLabel(k), value: fmtInt(perf[k] || 0) })}
          >
            <span className="text-zinc-500 dark:text-zinc-400">{metricLabel(k)}</span>
            <span className="font-bold text-zinc-800 dark:text-zinc-100">{fmtInt(perf[k] || 0)}</span>
          </span>
        ))}
      </div>
      {Array.isArray(perf.searchKeywords) && perf.searchKeywords.length ? (
        <div className="space-y-1">
          <span className={EYEBROW}>{t('insights.local.keywords')}</span>
          <div className="flex flex-wrap gap-1">
            {perf.searchKeywords.map((kw) => (
              <span key={kw.keyword} className={`inline-flex items-center gap-1 rounded-xl px-2 py-0.5 text-[10px] ${INNER_SURFACE}`}>
                <span className="text-zinc-600 dark:text-zinc-300">{kw.keyword}</span>
                <span className="font-bold text-zinc-800 dark:text-zinc-100">{fmtInt(kw.count || 0)}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Demographics sub-map key (spec 07) -> its display label. city/country/region are
// all geographic breakdowns and share one label - the bucket key itself (a city/
// country name or a urn tail) is what varies. Because they share ONE label, the
// render groups them under a single "Top locations" heading (AU-1) instead of
// repeating it; GEO_RANK orders the buckets country -> city -> region within it.
const DEMOGRAPHIC_CATEGORY_KEYS = {
  age: 'demographics.age', gender: 'demographics.gender',
  country: 'demographics.geo', city: 'demographics.geo', region: 'demographics.geo',
  seniority: 'demographics.seniority', function: 'demographics.function', industry: 'demographics.industry',
};
const GEO_RANK = { country: 0, city: 1, region: 2 };

// Display-only humanizer for a demographics bucket key (AU-2): an all-lowercase
// token or hyphen/underscore slug becomes Title Case words (female -> Female,
// north-america -> North America). Tokens carrying a digit or any uppercase (age
// ranges like 25-34, ISO country codes like US) are returned untouched so they are
// never corrupted. Purely cosmetic - the underlying data key is never mutated.
function humanizeBucket(key) {
  if (typeof key !== 'string' || !/^[a-z][a-z_-]*$/.test(key)) return key;
  return key.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// account.meta's demographics come specifically from Instagram's follower_demographics
// call (Facebook has no audience-demographics equivalent), and PLATFORM_META has no
// combined 'meta' entry - only the underlying instagram/facebook/etc. platforms - so
// this maps the ACCOUNT lane to its representative brand icon+label.
const ACCOUNT_LANE_ICON = { meta: 'instagram', youtube: 'youtube', linkedin: 'linkedin', pinterest: 'pinterest' };

// One account-lane block renderer for the structured audience demographics (spec
// 07, Pattern P5): age/gender/geo/seniority/... top buckets, one small labelled
// row per category. `lane` picks the icon+brand label - the SAME component is
// registered for every demographics-carrying lane (meta/youtube/linkedin/
// pinterest), so there is no per-lane branching here. `block` is
// state.insights.account[lane] = { demographics, fetchedAt }. An empty
// demographics:{} (below the platform's follower threshold) renders the honest
// "not enough audience yet" line instead of fabricating bars.
function DemographicsBlock({ lane, block, t }) {
  const demo = block?.demographics;
  if (!demo) return null;
  const meta = PLATFORM_META[ACCOUNT_LANE_ICON[lane] || lane];
  const Icon = meta?.Icon;
  const categories = Object.entries(demo).filter(([, buckets]) => buckets && Object.keys(buckets).length);
  // Group the sub-maps by their resolved display label so the geographic buckets
  // (country/city/region) collapse under ONE "Top locations" heading (AU-1) rather
  // than repeating it. First-seen label order is preserved; within a group the
  // buckets are concatenated country -> city -> region (GEO_RANK).
  const groups = [];
  const byLabel = new Map();
  for (const [category, buckets] of categories) {
    const labelKey = DEMOGRAPHIC_CATEGORY_KEYS[category] || category;
    let group = byLabel.get(labelKey);
    if (!group) { group = { labelKey, cats: [] }; byLabel.set(labelKey, group); groups.push(group); }
    group.cats.push([category, buckets]);
  }
  return (
    <div className="space-y-2">
      <span className="inline-flex items-center gap-1.5">
        {Icon ? <Icon size={13} className={meta.color} aria-hidden="true" /> : null}
        <span className="text-[11px] font-bold">{meta?.label || lane}</span>
      </span>
      {groups.length ? groups.map(({ labelKey, cats }) => {
        const top = [...cats]
          .sort((a, b) => (GEO_RANK[a[0]] ?? 0) - (GEO_RANK[b[0]] ?? 0))
          .flatMap(([category, buckets]) => Object.entries(buckets).sort((a, b) => b[1] - a[1]).slice(0, 5)
            .map(([label, value]) => ({ category, label, value })));
        return (
          <div key={labelKey} className="space-y-1">
            <span className={EYEBROW}>{t(labelKey)}</span>
            <div className="flex flex-wrap gap-1">
              {top.map(({ category, label, value }) => (
                <span key={`${category}:${label}`} className={`inline-flex items-center gap-1 rounded-xl px-2 py-0.5 text-[10px] ${INNER_SURFACE}`}>
                  <span className="text-zinc-600 dark:text-zinc-300">{humanizeBucket(label)}</span>
                  <span className="font-bold text-zinc-800 dark:text-zinc-100">{fmtInt(value)}</span>
                </span>
              ))}
            </div>
          </div>
        );
      }) : (
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('insights.demographics.empty')}</p>
      )}
    </div>
  );
}

// A generic account-lane metrics block (spec 08): renders whatever scalar keys
// are stored at block.metrics as small labelled chips - no per-lane special-
// casing, unlike GbpAccountBlock's fixed field order. Telegram has exactly one
// honest number today (subscribers); a future account-only lane with several
// scalars renders them all the same way, for free.
function MetricsAccountBlock({ lane, block, t, metricLabel }) {
  const metrics = block?.metrics;
  const entries = metrics ? Object.entries(metrics).filter(([, v]) => typeof v === 'number') : [];
  if (!entries.length) return null;
  const meta = PLATFORM_META[lane];
  const Icon = meta?.Icon;
  return (
    <div className="space-y-2">
      <span className="inline-flex items-center gap-1.5">
        {Icon ? <Icon size={13} className={meta.color} aria-hidden="true" /> : null}
        <span className="text-[11px] font-bold">{meta?.label || lane}</span>
      </span>
      <div className="flex flex-wrap gap-1">
        {entries.map(([k, v]) => (
          <span
            key={k}
            className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] ring-1 ring-zinc-500/20"
            aria-label={t('insights.metric.aria', { platform: meta?.label || lane, metric: metricLabel(k), value: fmtInt(v) })}
          >
            <span className="text-zinc-500 dark:text-zinc-400">{metricLabel(k)}</span>
            <span className="font-bold text-zinc-800 dark:text-zinc-100">{fmtInt(v)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

// The "Audience & local" panel dispatch (spec 04 seam): lane -> its block renderer.
// gbp (performance) + meta/youtube/linkedin/pinterest (demographics, spec 07) +
// telegram (subscribers, spec 08) - a future lane adds ONE renderer here - the
// panel gate + the render loop never change. An account lane with no renderer
// is skipped.
export const ACCOUNT_BLOCKS = { gbp: GbpAccountBlock, meta: DemographicsBlock, youtube: DemographicsBlock, linkedin: DemographicsBlock, pinterest: DemographicsBlock, telegram: MetricsAccountBlock };
