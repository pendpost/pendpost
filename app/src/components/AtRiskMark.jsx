import { ShieldAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { laneLabel } from '../lib/failureCopy.js';
import { Tip } from './ui/Tooltip.jsx';
import InfoTip from './ui/InfoTip.jsx';
import { TAP_TARGET } from './ui/recipes.js';

// P11 (owner decision 19.11.2026): the lane this post publishes on failed its most recent
// publish, so this post may fail the same way (post.atRisk, lib/lane-risk.mjs). One small
// amber glyph on the planner card and row; the words ride the hover and the accessible name.
// The post detail and Needs you carry the reason and the link to the failed post.
export function atRiskLanes(post) {
  return Array.isArray(post?.atRisk) ? post.atRisk : [];
}

export function atRiskText(post, t) {
  const lanes = [...new Set(atRiskLanes(post).map((r) => laneLabel(r.platform)))];
  return lanes.length ? t('atRisk.mark', { lanes: lanes.join(', ') }) : '';
}

// `inButton`: the mark sits inside a control (the planner card's open-detail button), which
// must not nest another focusable; the glyph is then decorative with a native hover title,
// and the card puts the words into its own accessible name (atRiskText).
export default function AtRiskMark({ post, size = 13, inButton = false }) {
  const t = useT();
  const text = atRiskText(post, t);
  if (!text) return null;
  if (inButton) {
    return (
      <span aria-hidden="true" title={text} data-at-risk="" className="inline-flex shrink-0 items-center text-amber-700 dark:text-amber-300">
        <ShieldAlert size={size} />
      </span>
    );
  }
  return (
    <Tip label={text}>
      <span role="img" aria-label={text} data-at-risk="" tabIndex={0} className="inline-flex shrink-0 items-center rounded-full p-0.5 text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand dark:text-amber-300">
        <ShieldAlert size={size} aria-hidden="true" />
      </span>
    </Tip>
  );
}

// The post detail's line (top of Delivery): per lane at risk, the plain sentence, the
// engine's own reason behind the "?" (never the line itself), and the way to the failed
// post. `posts` is the list the detail already holds; the link shows only when the failed
// post is in it, so it never opens nothing.
export function AtRiskLine({ post, posts = [], onOpenPost }) {
  const t = useT();
  const lanes = atRiskLanes(post);
  if (!lanes.length) return null;
  return (
    <div data-at-risk-line="" className="mb-1.5 space-y-1">
      {lanes.map((r) => {
        const failed = posts.find((p) => p.campaign === r.campaign && p.id === r.postId) || null;
        return (
          <p key={r.platform} className="flex flex-wrap items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            <ShieldAlert size={11} aria-hidden="true" className="shrink-0" />
            <span>{t('atRisk.line', { lane: laneLabel(r.platform) })}</span>
            {r.message ? <InfoTip label={r.message} /> : null}
            {failed && onOpenPost ? (
              <button
                type="button"
                onClick={() => onOpenPost(failed)}
                className={`font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded ${TAP_TARGET}`}
              >
                {t('atRisk.openFailed')}
              </button>
            ) : null}
          </p>
        );
      })}
    </div>
  );
}
