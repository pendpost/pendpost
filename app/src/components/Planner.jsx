import { unconfirmedBody } from '../lib/confirmBody.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, CalendarClock, ClockAlert, Copy, Minus, CalendarDays, Check, CheckCircle, CheckCircle2, ChevronUp, ChevronDown, Plus, CornerUpLeft, ExternalLink, PauseCircle, PencilLine, PlayCircle, RefreshCw, Send, Trash2, TriangleAlert } from 'lucide-react';
import { isRadarReply, dayKey, localDayKey, comparePostDate, fmtTime, fmtWhenIn, fmtDayShort, fmtDayNum, fmtDayAria, fmtMonthYear, addDays, TIME_CHIP_META, timeChipTone, gridDisplayAspect, hasVisual, needsAttention, postIsDimmed, getCardAccent, STATUS_PILL_META, postDisplayStatusKey, postDisplayTitle, postPublishedTitle, postCaptionRun, deriveThread, collectThread, postStatusWord, approvalWord, ROW_STATUS_META, failedDisplayKey, liveFailure, blockedLanes as blockedLanesOf, resolveLivePermalink, STAIR, timeColumn, PLATFORMS, unconnectedLanes, rowTypeLabel, sentAt, minutesLate } from '../lib/format.js';
import { useReschedule } from '../lib/useReschedule.js';
import { usePostActions } from '../lib/usePostActions.js';
import { tCount, useT } from '../lib/i18n.js';
import { humanizeAction, humanizeFailure, laneLabel } from '../lib/failureCopy.js';
import AtRiskMark, { atRiskText } from './AtRiskMark.jsx';
import { PlatformIcons, PostStatusPill, CoverThumb, Skeleton, useCachedSetup, PLATFORM_META } from './ui.jsx';
import { PostSigns } from './NetPost.jsx';
import { HdBadge } from './ui/HdBadge.jsx';
import { RowMenu } from './ui/RowMenu.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { PinTip } from './ui/PinTip.jsx';
import { DateTimePicker } from './ui/DateTimePicker.jsx';
import { ClientAvatar } from './ClientSwitcher.jsx';
import { BTN_ICON, BTN_PRIMARY, PROJECT_CHIP, SELECTED_TINT, TAP_TARGET, TAP_TARGET_Y } from './ui/recipes.js';
import { DISABLED_PRIMARY, FIELD_SURFACE } from './ui/tokens.js';
import IssueFixButton, { fixLabel, agentAvailable } from './IssueFixButton.jsx';
import { postIssue } from '../lib/postIssue.js';
import { Popover, PopoverAnchor, PopoverContent } from './ui/Popover.jsx';
import { useConfirm } from './ui/confirm.jsx';
import { showToast } from './AppToast.jsx';
import { PostReplies } from './radar/ReplyNumbers.jsx';
import { UNDO_MS, canUndoTo } from '../lib/useMoves.js';
import ClashLine, { LINE_BUTTON } from './ClashLine.jsx';
import { ListBar, BarAction, SelectBox } from './BulkBar.jsx';
import { ShortcutList } from './ui/ShortcutList.jsx';
import { useIsPhone } from '../lib/useIsPhone.js';
import { useStuck } from '../lib/useStuck.js';
import { useSelection, selectionKey, SKIP } from '../lib/useSelection.js';
import { useSetupByClient } from '../lib/setupByClient.js';
import { bulkPlan, nameList, shortName, deleteToastText, doneToastText, willNotLine, notDoneLine, retimedOnApprove, restoreAll, restoreToast, runAgentFixQueued, localDateValue } from '../lib/bulkPlan.js';
import { approvePost, deletePost, restorePost, reschedulePost, unschedulePost, updatePost, agentFixPost, getAgentFixes } from '../lib/api.js';
import { getMoveTargets, useNextSlot } from '../lib/slots.js';
import { fixFor } from '../lib/agentFix.js';
import { approveNoticeText, showApproveNotice } from '../lib/approveNotice.js';
import { isLateChoice, lateAskOf } from '../lib/lateChoice.js';
import { askLateInToast } from './LateApproveChoice.jsx';

// Single source for the "no time set" placeholder, defined once so the three List
// readouts (published readout, picker placeholder, picker trigger fallback) and
// any later tweak stay in lockstep instead of three hand-typed literals.
const EMPTY_TIME = '--:--';

// A status glyph inside a small ring (the Week/Month chip, the List row's time chip). The ring
// is a fixed square box (grid + place-items-center), so the icon centres geometrically; with
// padding the paper plane and the checks sat visibly off-centre (UX round 10). Inside a ring a
// CheckCircle reads as a double ring, so the ring draws the bare Check. Lucide's Send plane is
// optically heavy top-right, so it moves half a pixel down-left. Only here: the pills keep
// the meta's own icons (lib/format.js ROW_STATUS_META, TIME_CHIP_META).
const RING_GLYPH = new Map([[CheckCircle, Check]]);
function RingGlyph({ Icon, size }) {
  const Glyph = RING_GLYPH.get(Icon) || Icon;
  return <Glyph size={size} aria-hidden="true" className={Icon === Send ? '-translate-x-[0.5px] translate-y-[0.5px]' : undefined} />;
}

// FR1: the scheduled-time chip, color-coded to the post's approval/breaker state
// and paired with an icon + accessible name so meaning is never color-only
// (WCAG 1.4.1). Three variants:
//  - overlay: the absolutely-positioned pill over a Week card cover image;
//  - inline: the time in the dense Week/Month chip (lives inside the chip button, so it
//    is a labeled non-interactive span, not a nested button): plain text for the calm
//    tone, a pill with its icon only for an attention tone (ATTENTION_TONES below);
//  - standalone: a compact icon chip for the List row. It is a non-interactive
//    labeled span (role=img + aria-label, like the other two variants), a sibling
//    of the row's open-detail button - so it never nests an interactive control
//    and the tone meaning is read by SR/AT directly, not gated behind a
//    pointer-only hover tooltip.
// The Tip reveals the same accessible name on pointer hover; the aria-label
// carries it for screen readers regardless of hover or focus.
// The TIME_CHIP_META tones that ask for attention (amber needs-approval, red halted); the
// inline chip keeps its pill only for these.
const ATTENTION_TONES = new Set(['needs-approval', 'halted']);

// The clock a card or chip shows: when a published post went out (P4: its postedAt, not the
// slot it missed), otherwise its slot.
const isPublished = (post) => post.derivedState === 'posted' || post.derivedState === 'fired-assumed';
const shownTime = (post) => fmtTime(isPublished(post) ? sentAt(post) : post.scheduledAt);

export function TimeChip({ post, lane, variant = 'overlay', tip = true }) {
  const t = useT();
  if (!post.scheduledAt) return null;
  const tone = timeChipTone(post, lane);
  const meta = TIME_CHIP_META[tone];
  const clash = Boolean(post.clash?.length);
  // Two posts share this minute on one network: the time itself wears it, in amber with its own
  // glyph. A halted lane (red) is the worse news and keeps its colour.
  const amber = clash && tone !== 'halted';
  const { Icon } = amber ? { Icon: Copy } : meta;
  const cls = amber ? TIME_CHIP_META['needs-approval'].cls : meta.cls;
  const time = shownTime(post);
  const accessibleName = [t(`timeChip.${tone}`), time, clash ? t('cal.clashWord') : null].filter(Boolean).join(', ');

  if (variant === 'standalone') {
    return (
      <Tip label={accessibleName}>
        <span
          role="img"
          aria-label={accessibleName}
          data-ring-glyph=""
          className={`grid size-[19px] shrink-0 place-items-center rounded-full ring-1 ${meta.cls}`}
        >
          {/* List rows already render the editable time beside this chip; the chip
              is the color/approval signal only, so it drops the redundant clock
              read-out and stays a compact icon (name still carries the time for SR).
              19px = the old p-1 box around the 11px icon, so the row keeps its height. */}
          <RingGlyph Icon={Icon} size={11} />
        </span>
      </Tip>
    );
  }

  // Inline (the dense chip): the chip already leads with the post's status glyph, so a calm
  // time is just the time, plain tabular text in zinc ink with no pill and no check (a
  // second check beside the glyph read as "approved" even on a published post, and a grey
  // pill on every chip was noise; UX round 10). TIME_CHIP_META has three tones and only
  // the calm 'approved' one is neutral: 'needs-approval' (amber) and 'halted' (red) mean
  // the post waits on the owner or a Meta lane holds it, which only this chip says, so
  // those keep the pill and their icon.
  const plain = variant === 'inline' && !clash && !ATTENTION_TONES.has(tone);
  const className = plain
    ? 'shrink-0 text-[10px] font-bold tabular-nums text-zinc-700 dark:text-zinc-200'
    : variant === 'inline'
      ? `inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ring-1 ${cls}`
      : `absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ring-1 backdrop-blur ${cls}`;
  const showIcon = !plain;
  const chip = (
    <span role="img" aria-label={accessibleName} className={className}>
      {showIcon ? <Icon size={11} aria-hidden="true" /> : null}
      {time}
      {/* An unapproved time is amber too, so a clash also counts the posts on this minute. */}
      {amber ? <span data-clash-count="">{`×${post.clash.length + 1}`}</span> : null}
    </span>
  );
  // `tip={false}`: the chip sits inside a trigger that already carries the post's one
  // status-word tooltip (CompactPostCard), so a second bubble would stack on it.
  return tip ? <Tip label={accessibleName}>{chip}</Tip> : chip;
}

// The plain "why" for a Blockiert post, shared by the Week card and the List row: the
// lanes that make the pill read Blockiert (format.js blockedLanes, unconnected and not a
// manual paste lane), named in one neutral sentence.
function blockedReason(lanes, t) {
  return t(lanes.length > 1 ? 'freigaben.blocked.reasonMany' : 'freigaben.blocked.reason', {
    platforms: lanes.map((p) => PLATFORM_META[p]?.label || p).join(', '),
  });
}

// The plain "why" for a live failure, shared by the Week card and the List row so both
// read ONE predicate: any live failure, with or without a message. humanizeFailure names
// a code-only failure from its code (failureCopy.js CODE_KEYS) and falls back to the
// generic sentence, never the raw platform line.
function failureReason(post, t) {
  return liveFailure(post) ? humanizeFailure(post.lastFailure, t).text : null;
}

// Week cards are draggable onto another day column = reschedule, keeping the
// post's time of day (Phase D drag-drop; the owner's machine runs in the
// plan timezone, so local wall-clock == the viewer's timezone here).
export function PostCard({ post, onSelect, onEdit, draggable, onDragStart, lane }) {
  const t = useT();
  const { items } = usePostActions(post, { onEdit });
  // Triage-first: ONE collapsed status drives the card. The only cards that recede
  // (dimmed) are the "set aside" ones - parked + rejected (postIsDimmed); every other
  // card renders at full, regular strength. An active card that needs action (draft /
  // pending / overdue) carries a thin left accent bar ('bar', default) or a tinted
  // status band ('strip', a display preference) - the dimmed set-aside cards get no
  // accent, they simply fade back.
  const accent = getCardAccent();
  const meta = STATUS_PILL_META[postDisplayStatusKey(post)] || STATUS_PILL_META.scheduled;
  const dim = postIsDimmed(post);
  const flag = needsAttention(post) && !dim; // active attention -> show the accent
  const showBar = flag && accent === 'bar' && meta.bar;
  const showStrip = flag && accent === 'strip' && meta.strip;
  // A "Blockiert" card says WHY in the caption slot, the way a "Wartet auf dich" card
  // shows its failure reason: the lanes that make the pill read Blockiert (postStatusWord's
  // own predicate: unconnected and not a manual paste lane).
  const setup = useCachedSetup(undefined, post);
  const blockedLanes = postStatusWord(post, setup) === 'blocked' ? blockedLanesOf(post, setup) : [];
  // Why a live failure did not go out, as the one plain sentence (never the raw line).
  const failureLine = failureReason(post, t);
  // The words follow the title rule (format.js): a bold title only where a lane publishes one,
  // and the caption as ONE run (line breaks joined), never just its first line. A text post has
  // no picture, so its card is all text (no fake image of its own words) and the time rides
  // inline beside the status pill.
  const visual = hasVisual(post);
  const shownTitle = postPublishedTitle(post);
  const captionRun = postCaptionRun(post);
  return (
    // Wrapper (relative, NO overflow-hidden) so the ⋯ menu can escape the card's rounded
    // clip; the card button keeps overflow-hidden for the cover. The ⋯ is a SIBLING of the
    // open-detail button, never nested (interactive-nesting contract).
    // container-type: the status pill measures this card (PostStatusPill fit) and folds to its
    // glyph in a narrow week column.
    <div className="group relative [container-type:inline-size]">
    <button
      type="button"
      onClick={() => onSelect(post)}
      draggable={draggable}
      onDragStart={onDragStart}
      // The card's visual content (cover, pill, meta, caption snippet) reads as a
      // stuttering pile of fragments to a SR; carry ONE clean accessible name
      // (post + type + time, like the Month/List views - the column header already
      // reads the day) so the control announces itself once.
      aria-label={[`${postDisplayTitle(post, t('planner.list.untitled'))}, ${t(`type.${post.type}`)}, ${shownTime(post)}`, post.clash?.length ? t('cal.clashWord') : null, atRiskText(post, t)].filter(Boolean).join('. ')}
      className={`relative w-full overflow-hidden rounded-xl text-left bg-white/80 dark:bg-zinc-900/70 ring-1 ring-zinc-900/[0.06] dark:ring-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.05)] transition hover:-translate-y-1 motion-reduce:hover:translate-y-0 hover:shadow-xl hover:bg-white/90 dark:hover:bg-zinc-800/80 ${dim ? 'opacity-60 hover:opacity-100' : ''}`}
    >
      {showBar ? <span aria-hidden="true" className={`pointer-events-none absolute left-0 top-0 bottom-0 z-10 w-1 ${meta.bar}`} /> : null}
      {visual ? (
        <div className="relative">
          <CoverThumb media={post.media} image={post.image} className={`${gridDisplayAspect(post)} w-full`} />
          <TimeChip post={post} lane={lane} variant="overlay" />
        </div>
      ) : null}
      <div className="space-y-1.5 p-2">
        <div className={showStrip ? `-mx-2 -mt-2 mb-1.5 px-2 pb-1.5 pt-2 ${meta.strip}` : ''}>
          {visual ? (
            <div className="flex min-w-0 items-center gap-1">
              <PostStatusPill post={post} fit />
              <AtRiskMark post={post} inButton />
            </div>
          ) : (
            // The text card: the time (inline chip) on the top line after the ⋯ in the card's
            // top-left corner (h-5 holds that line clear of the ⋯ when there is no time), then
            // the status pill on its own line at the card's full width, the way a media card
            // shows it under its cover. Beside the time a 7-column week cut it off.
            <div data-text-card="" className="space-y-1.5">
              <div data-text-card-time="" className="flex h-5 min-w-0 items-center pl-7">
                <TimeChip post={post} lane={lane} variant="inline" />
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <PostStatusPill post={post} fit />
                <AtRiskMark post={post} inButton />
              </div>
            </div>
          )}
        </div>
        {/* Type + platforms collapse into one quiet meta line (was a separate type
            overlay badge + a standalone platform row competing at the same weight). */}
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] font-bold tracking-tight text-zinc-500 dark:text-zinc-400">
          <span className="truncate">{rowTypeLabel(t, post.type)}</span>
          <span aria-hidden="true" className="h-1 w-1 shrink-0 rounded-full bg-current opacity-50" />
          <PlatformIcons platforms={post.platforms} size={12} />
          <PostSigns post={post} />
          <HdBadge hdReady={post.media?.hdReady} bitrate={post.media?.bitrate} static warnOnly />
          {/* Issue 6: the same client chip, so a Week card is legible even without
              opening it. */}
          {post.clientName ? (
            <span className={`${PROJECT_CHIP} max-w-[7rem]`}>
              <ClientAvatar client={{ displayName: post.clientName, accent: post.accent, logo: null }} size={14} />
              <span className="truncate">{post.clientName}</span>
            </span>
          ) : null}
        </div>
        {blockedLanes.length ? (
          // Neutral ink: a blocked post waits on setup, nothing is failing.
          <p className="line-clamp-2 text-[11px] font-medium leading-snug text-zinc-600 dark:text-zinc-300">
            {blockedReason(blockedLanes, t)}
          </p>
        ) : failureLine ? (
          // A failed/skipped post shows WHY right on the card. The reason was previously
          // only a hover title on the pill and a banner in the drawer - invisible on the
          // overview and on touch. It reuses the caption-snippet slot (no extra height):
          // for a post that did not go out, knowing why matters more than the caption.
          // D1: red only when the owner must act; a failure pendpost is still retrying
          // (failedDisplayKey, the one judge) reads in neutral ink. The card is a button,
          // so it holds no "?": the raw platform line lives behind the post detail's "?",
          // and the hover title repeats the sentence (line-clamp may cut it), never the raw.
          <p className={`line-clamp-2 text-[11px] font-medium leading-snug ${failedDisplayKey(post.lastFailure) === 'publish-retrying' ? 'text-zinc-600 dark:text-zinc-300' : 'text-red-700 dark:text-red-300'}`} title={failureLine}>
            {failureLine}
          </p>
        ) : (
          <>
            {shownTitle ? (
              <p data-row-title="" className="truncate text-[11px] font-bold leading-snug">{shownTitle}</p>
            ) : null}
            {captionRun ? (
              <p data-row-caption="" className={`${visual ? 'line-clamp-2' : 'line-clamp-6'} text-[11px] leading-snug ${shownTitle ? 'text-zinc-600 dark:text-zinc-300' : ''}`}>
                {captionRun}
              </p>
            ) : null}
          </>
        )}
      </div>
    </button>
      {/* ⋯ overlay: a light glyph on a dark scrim so it reads over any cover; top-left so it
          never collides with the top-right time chip. Its menu escapes the card's clip via
          the non-overflow wrapper. */}
      <div className="absolute left-1.5 top-1.5 z-30">
        <RowMenu
          items={items}
          align="left"
          label={t('postDetail.more')}
          // Over a cover: a light glyph on a dark scrim. On a text card: a quiet glyph.
          triggerClassName={visual
            ? 'inline-flex items-center rounded-lg bg-black/45 p-1 text-white backdrop-blur transition hover:bg-black/60'
            : 'inline-flex items-center rounded-lg p-1 text-zinc-600 transition hover:bg-zinc-500/10 dark:text-zinc-300'}
        />
      </div>
      {/* Who waits for an answer at this post: under the time chip of a cover, top right on a text card. */}
      <PostReplies post={post} className={`absolute right-1.5 z-20 ${visual ? 'top-9' : 'top-1.5'}`} />
    </div>
  );
}

// The drag payload every planner card writes: campaign + id + current time and approval (what Undo
// needs), read back by the day-column drop handler to reschedule. Defined once so the Week card,
// the compact card, and (via them) both boards serialize an identical shape.
function postDragStart(post) {
  return (e) => {
    e.dataTransfer.setData(
      'application/json',
      // clientId rides along (issue 6): a drag-drop reschedule in all-clients mode
      // must reach the card's own client, not whatever is active. Undefined in
      // single-client mode, so JSON.stringify simply omits the key there.
      JSON.stringify({ campaign: post.campaign, id: post.id, scheduledAt: post.scheduledAt, approval: post.approval, clientId: post.clientId }),
    );
    e.dataTransfer.effectAllowed = 'move';
  };
}

// Shared day-column drop target (Week columns + Month cells). Returns the current
// drag-over key (for the highlight ring) and a props factory to spread onto each
// day surface, so the drop-to-reschedule wiring lives in one place for both boards.
function useDayDropTarget(onMoveToDay) {
  const [dragOverKey, setDragOverKey] = useState(null);
  const dropProps = (day, key) => ({
    onDragOver: (e) => { e.preventDefault(); setDragOverKey(key); },
    onDragLeave: () => setDragOverKey((prev) => (prev === key ? null : prev)),
    onDrop: (e) => {
      e.preventDefault();
      setDragOverKey(null);
      try {
        onMoveToDay?.(JSON.parse(e.dataTransfer.getData('application/json')), day);
      } catch { /* not one of our cards */ }
    },
  });
  return { dragOverKey, dropProps };
}

// A dense, clickable, draggable post chip. Shared by the Month cells and the
// compact Week view, so there is ONE small-card markup + drag source. `dayLabel`
// (Month) prepends the day to the accessible name; the compact Week column header
// already reads the day, so it omits it. `showTitle` gives the roomier Week column
// a truncated title; Month stays title-less to fit the narrow cell.
export function CompactPostCard({ post, onSelect, lane, draggable, dayLabel, showTitle = false }) {
  const t = useT();
  // The chip wears the SAME word as the Week/List/detail pill (postStatusWord over the
  // cached setup): the pill's own glyph in the pill's tone, and the word in the name.
  const setup = useCachedSetup(undefined, post);
  const word = postStatusWord(post, setup);
  const status = ROW_STATUS_META[word] || STATUS_PILL_META.scheduled;
  // A published post wears the SOLID glyph (filled disk = done, the approved ring = waiting)
  // and its chip settles back, so the eye lands on what is still ahead and on any failure.
  const glyph = status.solid || status;
  const settled = Boolean(status.solid);
  const StatusGlyph = glyph.Icon;
  // A published chip's tip also carries the way to the live post (owner pick 2026-11-04):
  // one "Live ansehen" link, or one link per lane named by platform when several went out.
  // Only provable links (resolveLivePermalink), never a guessed one; the post detail keeps
  // the same links for keyboard and touch, so the hover shortcut hides nothing.
  const liveLinks = settled
    ? (post.platforms || []).map((p) => ({ p, href: resolveLivePermalink(post, p) })).filter((l) => l.href)
    : [];
  const statusLabel = t(`status.${word}`);
  const tipLabel = liveLinks.length ? (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span>{statusLabel}</span>
      {liveLinks.map(({ p, href }) => (
        <a
          key={p}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          data-live-link={p}
          className="inline-flex items-center gap-0.5 font-bold text-brand-light hover:underline dark:text-brand"
        >
          {liveLinks.length > 1 ? (PLATFORM_META[p]?.label || p) : t('planner.chip.viewLive')}
          <ExternalLink size={10} aria-hidden="true" />
        </a>
      ))}
    </span>
  ) : post.clash?.length ? `${statusLabel}, ${t('cal.clashWord')}` : statusLabel;
  const title = postDisplayTitle(post, t('planner.list.untitled'));
  // ONE clean accessible name (day? + post + status + type + time), matching the Week/List
  // cards; the inner glyph/chip/type/platforms stay aria-hidden so a SR hears the
  // name once instead of a stuttering fragment pile.
  const name = `${dayLabel ? `${dayLabel}, ` : ''}${title}, ${t(`status.${word}`)}, ${t(`type.${post.type}`)}, ${shownTime(post)}${post.clash?.length ? `, ${t('cal.clashWord')}` : ''}${post.clientName ? `, ${post.clientName}` : ''}`;
  // D4: the chip shows only a glyph, so its status word appears on hover and keyboard
  // focus through the shared Tip. Not PinTip: that one preventDefaults the click to pin
  // its bubble, and a click here must open the post. Touch loses nothing: a tap opens the
  // post, which shows the same word.
  return (
    <div className="flex w-full items-center gap-1">
    <Tip label={tipLabel}>
    <button
      type="button"
      onClick={() => onSelect(post)}
      draggable={draggable}
      onDragStart={draggable ? postDragStart(post) : undefined}
      aria-label={name}
      // Tap target: at least 24px tall on a fine pointer (WCAG 2.5.8 AA; it measured 23px) and
      // the house 44px on a coarse one (touch). Tailwind 3.4 has no pointer-coarse variant,
      // hence the arbitrary media variant. The Month cell has only a min-height and shows at
      // most three chips plus "+n more", so taller chips grow the row, never clip it.
      className={`flex min-h-6 w-full min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[10px] ring-1 ring-zinc-900/10 transition hover:bg-white dark:ring-white/10 dark:hover:bg-zinc-700 [@media(pointer:coarse)]:min-h-11 ${settled ? 'bg-transparent' : 'bg-white/70 dark:bg-zinc-800/70'}`}
    >
      {/* The status word's glyph in the pill's tone (never colour alone: the shape is the
          pill's icon, and the button's name speaks the word). */}
      {/* size-3.5 = the old p-0.5 box around the 10px icon, so the chip keeps its height. */}
      <span aria-hidden="true" data-status-glyph={word} className={`grid size-3.5 shrink-0 place-items-center rounded-full ring-1 ${glyph.cls}`}>
        <RingGlyph Icon={StatusGlyph} size={10} />
      </span>
      {/* FR1: color-coded time chip (visual only inside the labeled button) */}
      <span aria-hidden="true" className="contents">
        <TimeChip post={post} lane={lane} variant="inline" tip={false} />
      </span>
      {/* Roomy Week column: the title carries identity, so it takes the free space. The
          type word is dropped everywhere (redundant next to the platform icon): in the
          narrow Month cell it only ever showed as a truncated sliver ("T."). The button's
          name keeps the type for a screen reader. */}
      {showTitle ? (
        <span aria-hidden="true" className={`min-w-0 flex-1 truncate font-bold ${settled ? 'text-zinc-500 dark:text-zinc-400' : 'text-zinc-700 dark:text-zinc-200'}`}>{title}</span>
      ) : null}
      <span aria-hidden="true" className="contents">
        <PlatformIcons platforms={post.platforms} size={10} />
        <PostSigns post={post} />
      </span>
      {/* Issue 6: in all-clients mode even the dense Month/compact cell carries the
          project - a small monogram (accent + initials, never colour-only; the
          button's aria-label names the project too). */}
      {post.clientName ? (
        <span aria-hidden="true" className="ml-auto shrink-0">
          <ClientAvatar client={{ displayName: post.clientName, accent: post.accent, logo: null }} size={12} />
        </span>
      ) : null}
    </button>
    </Tip>
    <PostReplies post={post} small />
    </div>
  );
}

// The date of the post nearest to an empty period: the first one after it, else the
// latest one before it. First run (2026-11-11): the shipped demo campaign lives in other
// weeks, so the planner opened on an empty week with only "check the filters" as advice.
export function nearestPostDate(posts, from, to) {
  let next = null;
  let prev = null;
  for (const post of posts || []) {
    if (!post?.scheduledAt) continue;
    const d = new Date(post.scheduledAt);
    if (Number.isNaN(d.getTime())) continue;
    if (d > to) { if (!next || d < next) next = d; }
    else if (d < from) { if (!prev || d > prev) prev = d; }
  }
  return next || prev;
}

// The project has no post at all: say so, and when the first one could go out.
export function NothingPlanned({ onNew }) {
  const t = useT();
  const { data } = useNextSlot({});
  return (
    <div className="grid place-items-center py-16">
      <div className="max-w-xs space-y-2 text-center">
        <CalendarDays size={26} className="mx-auto text-zinc-500" aria-hidden="true" />
        <p className="text-sm font-bold">{t('cal.none.title')}</p>
        {data?.at ? <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('cal.none.body', { at: fmtWhenIn(data.at) })}</p> : null}
        <button type="button" onClick={onNew} className={`${BTN_PRIMARY} mx-auto`}>
          <Plus size={14} aria-hidden="true" /> {t('composer.newPost')}
        </button>
      </div>
    </div>
  );
}

// One shared empty-period state for both Week and Month. It always ends in one action:
// when posts exist outside this period, go to the nearest one (the real cause of the
// empty view); otherwise New post, the action the copy promises. Sentence-case, single
// solid color, weight <= 700, an icon beside the words so color is never the only signal.
// `line`: the days below can still take posts, so they stay on screen and this is one line above.
function EmptyPeriod({ onNew, jumpTo, onJump, line = false }) {
  const t = useT();
  const jump = jumpTo && onJump;
  if (line) {
    return (
      <p data-empty-line="" className="col-span-7 flex flex-wrap items-center gap-x-2 px-2 text-xs text-zinc-500 dark:text-zinc-400">
        {t('planner.empty.periodTitle')}
        <button type="button" onClick={() => onJump(jumpTo)} className={`${TAP_TARGET_Y} font-bold text-brand hover:underline dark:text-brand-light`}>
          {t('planner.empty.goTo', { date: fmtDayAria(jumpTo) })}
        </button>
      </p>
    );
  }
  return (
    <div className="col-span-7 grid place-items-center py-16">
      <div className="max-w-xs space-y-2 text-center">
        <CalendarDays size={26} className="mx-auto text-zinc-500" aria-hidden="true" />
        <p className="text-sm font-bold">{t('planner.empty.periodTitle')}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {t(jump ? 'planner.empty.periodElsewhere' : 'planner.empty.periodBody')}
        </p>
        {jump || onNew ? (
          <button
            type="button"
            onClick={() => (jump ? onJump(jumpTo) : onNew())}
            className="mx-auto mt-1 inline-flex items-center gap-1.5 rounded-xl bg-brand px-3 py-1.5 text-xs font-bold text-white transition hover:bg-brand/90"
          >
            {jump ? <CalendarClock size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
            {jump ? t('planner.empty.goTo', { date: fmtDayAria(jumpTo) }) : t('composer.newPost')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

// Every dashed place in the week is as tall as the post it stands in for: the chip (min-h-6, 44px
// on touch) in the compact week, one quiet row in the comfortable one. The chip's edge is a ring,
// 1px outside its box, so the dashed edge is drawn 1px outside too and both line up.
const PLACE = "relative flex w-full items-center justify-center gap-1 text-[11px] font-bold tabular-nums text-zinc-500 transition before:pointer-events-none before:absolute before:-inset-px before:border before:border-dashed before:transition before:content-[''] hover:text-brand hover:before:border-brand dark:text-zinc-400 dark:hover:text-brand-light dark:hover:before:border-brand-light [@media(pointer:coarse)]:min-h-11";
// A free posting time is an offer and draws a clearer edge than an empty day.
const EDGE_OFFER = 'before:border-zinc-400/60 dark:before:border-zinc-600';
const EDGE_DAY = 'before:border-zinc-300/80 dark:before:border-zinc-700/80';
const placeSize = (compact) => (compact ? 'min-h-6 rounded-md before:rounded-[7px]' : 'min-h-11 rounded-xl before:rounded-xl');

// What a day shows of its "+": only under the pointer or on keyboard focus, always on touch.
const DAY_PLUS = 'opacity-0 transition-opacity group-hover/day:opacity-100 group-focus-within/day:opacity-100 [@media(hover:none)]:opacity-100';

// New post on a day. An empty day shows its dashed place all the time; under posts (`after`) the
// whole place waits for the pointer, with its room kept so nothing moves.
function DayPlace({ day, compact, after = false, onNewDay }) {
  const t = useT();
  return (
    <button
      type="button"
      data-new-on-day={localDayKey(day)}
      aria-label={t('cal.week.new', { at: fmtDayAria(day) })}
      onClick={() => onNewDay(day)}
      className={`${PLACE} ${placeSize(compact)} ${EDGE_DAY} ${after ? DAY_PLUS : ''}`}
    >
      <Plus size={12} aria-hidden="true" className={after ? undefined : DAY_PLUS} />
    </button>
  );
}

// A posting time nobody holds yet: a dashed place that starts a post there.
// With fixed times on it also shows whose time it is.
function FreeSlot({ at, networks = [], compact, onNewAt }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={`${t('cal.week.new', { at: fmtWhenIn(at) })}${networks.length ? `, ${networks.map(laneLabel).join(', ')}` : ''}`}
      onClick={() => onNewAt?.(at)}
      className={`${PLACE} ${EDGE_OFFER} ${placeSize(compact)}`}
    >
      <Plus size={12} aria-hidden="true" /> {fmtTime(at)}
      {networks.length ? <span className="ml-1 flex items-center gap-1" aria-hidden="true">{networks.slice(0, 4).map((n) => { const Icon = PLATFORM_META[n]?.Icon; return Icon ? <Icon key={n} size={11} /> : null; })}</span> : null}
    </button>
  );
}

export function WeekView({ posts, weekStart, onSelect, onEdit, onMoveToDay, loading, lane, onNew, onJump, density = 'comfortable', freeSlots = [], onNewAt, onNewDay }) {
  const { dragOverKey, dropProps } = useDayDropTarget(onMoveToDay);
  const compact = density === 'compact';
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const byDay = useMemo(() => {
    const map = new Map();
    for (const post of posts) {
      if (!post.scheduledAt) continue;
      const key = dayKey(post.scheduledAt);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(post);
    }
    for (const list of map.values()) list.sort(comparePostDate);
    return map;
  }, [posts]);
  const todayKey = localDayKey(new Date());
  const slotsByDay = useMemo(() => {
    const map = new Map();
    for (const s of freeSlots) map.set(dayKey(s.at), [...(map.get(dayKey(s.at)) || []), s]);
    return map;
  }, [freeSlots]);
  const allEmpty = !loading && !slotsByDay.size && days.every((day) => !(byDay.get(localDayKey(day)) || []).length);

  const jumpTo = allEmpty ? nearestPostDate(posts, days[0], addDays(days[6], 1)) : null;
  const keepDays = Boolean(allEmpty && onNewDay && onJump && jumpTo && localDayKey(days[6]) >= todayKey);

  return (
    <div className="grid min-w-[840px] grid-cols-7 gap-3">
      {allEmpty ? <EmptyPeriod onNew={onNew} onJump={onJump} jumpTo={jumpTo} line={keepDays} /> : null}
      {days.map((day) => {
        const key = localDayKey(day);
        const isToday = key === todayKey;
        // Days before today step back (owner pick 2026-11-04): a grey, lighter label, so the
        // week reads from today forward. localDayKey is YYYY-MM-DD, so strings compare.
        const isPast = key < todayKey;
        const dayPosts = byDay.get(key) || [];
        const daySlots = slotsByDay.get(key) || [];
        // Nothing can be planned on a day that is over, so it offers no place either.
        const canAdd = Boolean(onNewDay) && !isPast && !loading;
        return (
          <section
            key={key}
            aria-label={fmtDayAria(day)}
            className={`group/day min-w-0 rounded-xl transition ${dragOverKey === key ? 'bg-brand/5 ring-1 ring-brand/30' : ''} ${allEmpty && !keepDays ? 'hidden' : ''}`}
            {...dropProps(day, key)}
          >
            <header
              aria-current={isToday ? 'date' : undefined}
              // Every header is equally tall, so the first posts of all days stand on one line:
              // today's underline is laid over the header's foot and takes no height of its own.
              className={`relative mb-2 rounded-xl px-2 pb-2.5 pt-1.5 ${
                isToday ? 'bg-brand/10 dark:bg-brand-light/10' : ''
              }`}
            >
              <div className="flex items-baseline gap-1.5">
                <span data-past-day={isPast ? '' : undefined} className={`text-xs ${isPast ? 'font-medium' : 'font-bold'} ${isToday ? 'text-brand dark:text-brand-light' : 'text-zinc-500 dark:text-zinc-400'}`}>
                  {fmtDayShort(day)}
                </span>
                <span className={`font-display text-sm ${isPast ? 'font-medium text-zinc-500 dark:text-zinc-400' : 'font-bold'} ${isToday ? 'text-brand dark:text-brand-light' : ''}`}>
                  {fmtDayNum(day)}
                </span>
              </div>
              {isToday ? <div aria-hidden="true" className="absolute bottom-1 left-2 h-[3px] w-4 rounded-full bg-brand dark:bg-brand-light" /> : null}
            </header>
            <div className={compact ? 'space-y-1' : 'space-y-2'}>
              {loading ? (
                <>
                  <Skeleton className={compact ? 'h-6 w-full' : 'h-16 w-full'} />
                  <Skeleton className={compact ? 'h-6 w-full' : 'h-16 w-full'} />
                </>
              ) : dayPosts.length || daySlots.length ? (
                // Free slots stand at their own time between the posts (planner "..." menu, off by default).
                [...dayPosts.map((post) => ({ post, at: Date.parse(post.scheduledAt) })), ...daySlots.map((slot) => ({ slot, at: Date.parse(slot.at) }))].sort((x, y) => x.at - y.at).map(({ post, slot }) =>
                  slot ? (
                    <FreeSlot key={slot.at} at={slot.at} networks={slot.networks} compact={compact} onNewAt={onNewAt} />
                  ) : compact ? (
                    <CompactPostCard
                      key={`${post.campaign}-${post.id}-${post.scheduledAt}`}
                      post={post}
                      onSelect={onSelect}
                      lane={lane}
                      showTitle
                      draggable={post.derivedState !== 'posted'}
                    />
                  ) : (
                    <PostCard
                      key={`${post.campaign}-${post.id}-${post.scheduledAt}`}
                      post={post}
                      onSelect={onSelect}
                      onEdit={onEdit}
                      lane={lane}
                      draggable={post.derivedState !== 'posted'}
                      onDragStart={postDragStart(post)}
                    />
                  ),
                )
              ) : null}
              {/* A free slot already is a place to start a post, so such a day needs no second one. */}
              {canAdd && !daySlots.length ? <DayPlace day={day} compact={compact} after={dayPosts.length > 0} onNewDay={onNewDay} /> : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function MonthView({ posts, monthAnchor, onSelect, onMoveToDay, loading, lane, onNew, onJump, onShowDay, onNewDay }) {
  const t = useT();
  const { dragOverKey, dropProps } = useDayDropTarget(onMoveToDay);
  const cells = useMemo(() => {
    const first = new Date(monthAnchor.getFullYear(), monthAnchor.getMonth(), 1);
    const gridStart = addDays(first, -((first.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  }, [monthAnchor]);
  const byDay = useMemo(() => {
    const map = new Map();
    for (const post of posts) {
      if (!post.scheduledAt) continue;
      const key = dayKey(post.scheduledAt);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(post);
    }
    for (const list of map.values()) list.sort(comparePostDate);
    return map;
  }, [posts]);
  const todayKey = localDayKey(new Date());
  const month = monthAnchor.getMonth();
  const allEmpty = !loading && cells.every((day) => !(byDay.get(localDayKey(day)) || []).length);
  const jumpTo = allEmpty ? nearestPostDate(posts, cells[0], addDays(cells[cells.length - 1], 1)) : null;
  const keepDays = Boolean(allEmpty && onNewDay && onJump && jumpTo && localDayKey(cells[cells.length - 1]) >= todayKey);

  if (loading) {
    return (
      <div className="grid min-w-[840px] grid-cols-7 gap-1.5">
        {Array.from({ length: 14 }, (_, i) => (
          <Skeleton key={i} className="min-h-[92px]" />
        ))}
      </div>
    );
  }

  return (
    <div role="grid" aria-label={fmtMonthYear(monthAnchor)} className="grid min-w-[840px] grid-cols-7 gap-1.5">
      {['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => (
        <p key={d} className="px-2 pb-1 text-xs font-bold text-zinc-500 dark:text-zinc-400">
          {t(`planner.weekday.${d}`)}
        </p>
      ))}
      {allEmpty ? <EmptyPeriod onNew={onNew} onJump={onJump} jumpTo={jumpTo} line={keepDays} /> : null}
      {cells.map((day) => {
        const key = localDayKey(day);
        const dayPosts = byDay.get(key) || [];
        const inMonth = day.getMonth() === month;
        const isToday = key === todayKey;
        return (
          <div
            key={key}
            role="group"
            aria-label={fmtDayAria(day)}
            className={`group/day relative min-h-[92px] rounded-xl p-1.5 transition ${
              dragOverKey === key
                ? 'bg-brand/5 ring-1 ring-brand/30'
                : isToday
                ? 'bg-brand/10 ring-1 ring-zinc-900/5 dark:bg-brand-light/10 dark:ring-white/5'
                : 'bg-white/50 ring-1 ring-zinc-900/5 dark:bg-zinc-900/35 dark:ring-white/5'
            } ${inMonth ? '' : 'opacity-40'} ${allEmpty && !keepDays ? 'hidden' : ''}`}
            {...dropProps(day, key)}
          >
            {/* The whole cell starts a post on its day; the posts lie above it (relative). */}
            {onNewDay && key >= todayKey ? (
              <button
                type="button"
                data-new-on-day={key}
                aria-label={t('cal.week.new', { at: fmtDayAria(day) })}
                onClick={() => onNewDay(day)}
                className="absolute inset-0 flex items-start justify-end rounded-xl p-1.5 text-zinc-500 transition hover:text-brand dark:text-zinc-400 dark:hover:text-brand-light"
              >
                <Plus size={14} aria-hidden="true" className={DAY_PLUS} />
              </button>
            ) : null}
            <p aria-current={isToday ? 'date' : undefined} className={`mb-1.5 text-[11px] font-bold ${isToday ? 'text-brand dark:text-brand-light' : 'text-zinc-500 dark:text-zinc-400'}`}>
              {fmtDayNum(day)}
            </p>
            {isToday ? <div aria-hidden="true" className="pointer-events-none absolute left-1.5 top-[23px] h-[3px] w-4 rounded-full bg-brand dark:bg-brand-light" /> : null}
            <div className="relative space-y-1">
              {/* Month cells share the Week's compact card, so a post is one drag
                  source and one markup across both boards. dayLabel carries the day
                  into the accessible name (the month cell has no column header). */}
              {dayPosts.slice(0, 3).map((post) => (
                <CompactPostCard
                  key={`${post.campaign}-${post.id}-${post.scheduledAt}`}
                  post={post}
                  onSelect={onSelect}
                  lane={lane}
                  dayLabel={fmtDayAria(day)}
                  draggable={post.derivedState !== 'posted'}
                />
              ))}
              {dayPosts.length > 3 ? (
                <button
                  type="button"
                  // The label promises "N more posts", so the action must reveal the
                  // whole day, not just the 4th post. When the parent wires
                  // onShowDay we route to it; otherwise we fall back to opening the
                  // first hidden post (index 3) so the control is never inert.
                  onClick={() => (onShowDay ? onShowDay(day) : onSelect(dayPosts[3]))}
                  aria-label={t('planner.month.moreAria', { count: dayPosts.length - 3 })}
                  // Tap target: the Month chips' own decision, at least 24px on a fine pointer
                  // (WCAG 2.5.8 AA; it measured about 16px) and 44px on a coarse one (touch).
                  className="min-h-6 w-full rounded-md px-1 py-0.5 text-left text-[10px] text-zinc-500 dark:text-zinc-400 transition hover:bg-white/70 hover:text-zinc-600 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-200 [@media(pointer:coarse)]:min-h-11"
                >
                  {t('planner.month.more', { count: dayPosts.length - 3 })}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// The selection checkbox's visibility (planner bulk, package P, the owner's pick): it appears on
// hover or keyboard focus of its row (or day heading), and on every row once anything is
// selected. Its slot is ALWAYS reserved, so a title never jumps sideways when it shows. A touch
// screen has no hover, so there it always shows, and so does a phone-width screen (round 3: the
// judge could not start a selection by touch).
const PICK_HIDDEN = 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 max-md:opacity-100';

// The row checkbox, with a 44px hit area (BulkBar.jsx SelectBox). A shift-click selects the range
// from the last toggled row.
function PickBox({ checked, indeterminate = false, onPick, label, shown }) {
  return (
    <span data-pick="" className={`flex h-7 w-4 shrink-0 items-center justify-center ${shown ? '' : PICK_HIDDEN}`}>
      <SelectBox checked={checked} indeterminate={indeterminate} onPick={onPick} label={label} />
    </span>
  );
}

// Chronological list view (the "see everything in order + filter on status" surface):
// day-grouped wide rows. Studio fix flow (2026-11-01, package C, polished the same day after
// a fresh-eyes review), the owner's picks: a text post shows its title plus two caption lines
// and no fake thumbnail, a media post keeps its real thumbnail, and a post that needs the owner
// says so in ONE status line under its title: the halted (rose) alert glyph, the plain reason
// in the same ink, and the post's one fix button on that same line. One status signal per row,
// never pill + reason + button competing.
// Media first (2026-11-05, mockup A): after the time column the post's real thumbnail (40px,
// its real aspect) or a quiet 40px lane tile for a text post, so every row's words start at the
// same x. The words: a meta line (glyph + type + badges), a bold title only where a lane
// publishes one (format.js postPublishedTitle), then the caption as one paragraph.
// Planner bulk (package P): the row spans the panel (no max-width), its words fill the row up
// to the pill and the ⋯ at the trailing edge, and the selection checkbox leads the row.
// Sibling affordances per row (no nested buttons): the checkbox selects, the time opens an
// inline reschedule picker (non-published posts only), the body opens the detail, the fix runs
// the fix, the ⋯ opens the menu (which no longer repeats the fix: the button is right there).
// Round 3 (the judge on the phone): a row that needs the owner keeps its APPROVAL pill beside the
// red line (format.js approvalWord), and below md (`phone`) the row is [checkbox] [media] [meta,
// title, then time + status in words, then caption] [⋯]: the checkbox always shows (touch has no
// hover), the status is never hidden, and the time leaves its own column so the caption keeps
// the width next to the thumbnail. The time changes from the detail there.
function ListRow({ post, posts = [], onSelect, onEdit, onNavigate, selected = false, picking = false, onPick, rowRef, rowKey, onFocusRow, phone = false }) {
  const t = useT();
  const reschedule = useReschedule();
  const setup = useCachedSetup(undefined, post);
  // The row's one fix (lib/postIssue.js): the same judge as the post detail card and the
  // "Needs you" tray, so the three can never disagree on what this post needs.
  const issue = postIssue(post, setup);
  const hasFix = Boolean(issue?.fix?.type);
  // The overview action set (Freigeben / Ablehnen / Parken / Prüfen / Löschen, + Editor
  // when onEdit is threaded), shared with the detail drawer via the same gate predicates.
  // The fix rides along only so the menu drops an item that would repeat it.
  // The editor only for a post the composer can edit (a Bluesky Radar reply would open empty).
  const editIn = canCompose(post) ? onEdit : undefined;
  const { items } = usePostActions(post, {
    onEdit: editIn,
    fix: hasFix ? { type: issue.fix.type, label: fixLabel(issue, t, { agent: agentAvailable(setup) }) } : null,
    setup,
  });
  const published = isPublished(post);
  // X thread folding: a reply whose parent is also visible is indented under it;
  // a parent shows how many replies thread beneath it. Same-campaign only.
  const { parent: threadParent, replies: threadReplies } = deriveThread(post, posts);
  const isReply = Boolean(post.xReplyTo && threadParent);
  const word = postStatusWord(post, setup);
  // Why the post needs something, as one plain sentence (never the raw platform line): the
  // lanes that make it Blocked, why a live failure did not go out, or, for a fix with no
  // failure on record, the tray's own words for that cause.
  const blockedLanes = word === 'blocked' ? blockedLanesOf(post, setup) : [];
  const reason = (blockedLanes.length ? blockedReason(blockedLanes, t) : failureReason(post, t))
    || (hasFix ? t(`tray.cause.${issue.fix.type}`, { lane: laneLabel(issue.lane) }) : null);
  // The status line's stop on the staircase (brand/DESIGN.md section 3): halted (rose) with
  // the alert glyph whenever the owner must act or the post is stuck; a failure pendpost is
  // still retrying on its own reads in the calm pending grey with the retry glyph.
  const retrying = !hasFix && failedDisplayKey(post.lastFailure) === 'publish-retrying';
  const stop = retrying ? STAIR.pending : STAIR.halted;
  const StatusIcon = retrying ? RefreshCw : TriangleAlert;
  // Every row wears a pill: its status word, or, beside a red reason line, its approval word
  // (the red line already says what blocks it).
  const pillWord = hasFix ? approvalWord(post) : word;
  // P4: a published post reads the time it actually went out, and a small clock mark when that
  // was later than the overdue grace past its slot (the minutes and the slot ride the mark's tip).
  const shownAt = published ? sentAt(post) : post.scheduledAt;
  const late = published ? minutesLate(post) : 0;
  const lateLabel = late ? t('planner.list.late', { minutes: late, slot: fmtTime(post.scheduledAt) }) : null;
  const timeText = shownAt ? fmtTime(shownAt) : EMPTY_TIME;
  // The NAME of the post (the checkbox label) stays postDisplayTitle; the VISIBLE words follow
  // the title rule: a bold title only when a lane publishes one, and the caption as one
  // paragraph that never loses its first line without a title (format.js).
  const title = postDisplayTitle(post, t('planner.list.untitled'));
  const shownTitle = postPublishedTitle(post);
  const caption = postCaptionRun(post) || (shownTitle ? '' : t('planner.list.untitled'));
  // The time column fits the clock in use ("01:25 PM" never wraps to two lines).
  const tc = timeColumn();
  const visual = hasVisual(post);
  const clash = Boolean(post.clash?.length);
  return (
    <li
      ref={rowRef}
      data-row-key={rowKey}
      data-selected={selected ? '' : undefined}
      // A roving keyboard target (j/k move here, Enter opens, x selects): focusable by script,
      // never a Tab stop of its own, so Tab still walks the row's real controls.
      tabIndex={-1}
      onFocus={(e) => { if (e.target === e.currentTarget) onFocusRow?.(rowKey); }}
      className={`group flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-xl px-2 py-2.5 ring-1 transition ring-transparent ${selected ? SELECTED_TINT : 'hover:bg-zinc-500/[0.08] dark:hover:bg-white/[0.06]'} ${isReply ? 'ml-5 border-l-2 border-zinc-200 pl-3 dark:border-zinc-700' : ''}`}
    >
      <PickBox checked={selected} onPick={(opts) => onPick?.(post, opts)} label={t('listBulk.selectRow', { title })} shown={phone || picking || selected} />
      {phone ? null : published && late ? (
        <PinTip label={lateLabel}>
          <button
            type="button"
            aria-label={`${timeText}, ${lateLabel}`}
            data-sent-late={late}
            className={`${TAP_TARGET_Y} -my-0.5 ${tc.col} shrink-0 whitespace-nowrap rounded-md py-1 text-center font-display text-sm font-bold tabular-nums`}
          >
            {timeText}
            {/* Into the 12px gap beside the column, so every row's time keeps its x. */}
            <ClockAlert size={10} aria-hidden="true" className="absolute -right-2.5 top-0.5 text-amber-700 dark:text-amber-400" />
          </button>
        </PinTip>
      ) : published ? (
        <span className={`${tc.col} shrink-0 whitespace-nowrap py-0.5 text-center font-display text-sm font-bold tabular-nums`}>
          {timeText}
        </span>
      ) : (
        <DateTimePicker
          value={post.scheduledAt || undefined}
          onChange={(iso) => reschedule(post, iso)}
          placeholder={EMPTY_TIME}
          disablePast
          slots={{ campaign: post.campaign, postId: post.id, platforms: post.platforms || [], clientId: post.clientId }}
          renderTrigger={() => (
            <button
              type="button"
              aria-label={[post.scheduledAt ? t('planner.list.changeTimeAt', { time: fmtTime(post.scheduledAt) }) : t('planner.list.changeTime'), clash ? t('cal.clashWord') : null].filter(Boolean).join(', ')}
              className={`${TAP_TARGET_Y} -my-0.5 ${tc.col} shrink-0 whitespace-nowrap rounded-md py-1 text-center font-display text-sm font-bold tabular-nums transition ${clash ? 'bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/30 hover:bg-amber-500/25 dark:text-amber-200' : 'hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60'}`}
            >
              {post.scheduledAt ? fmtTime(post.scheduledAt) : EMPTY_TIME}
            </button>
          )}
        />
      )}
      {/* Preview + information share the open-detail button: clicking anywhere here opens
          the full post. Media first (mockup A, 2026-11-05): after the time, the post's real
          picture at its real aspect, 40px wide. A post with nothing to look at has no media
          column (UX round 10, the Approvals rule): a grey tile only repeated the platform glyph
          the meta line already shows, so its words take the width. The words fill the row up
          to the pill and the ⋯ at its trailing edge. */}
      <button
        type="button"
        onClick={() => onSelect(post)}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-xl text-left"
      >
        {visual ? (
          <span data-row-media="" className="block w-10 shrink-0">
            <CoverThumb media={post.media} image={post.image} className={`block w-full ${gridDisplayAspect(post)} rounded-md`} />
          </span>
        ) : null}
        <div className="min-w-0 flex-1 space-y-0.5">
          {/* The meta line: what the post IS (reply glyph, platforms, type), then the badges
              (thread, HD, project). On a phone the badges wrap under it when it needs the room;
              from md up the line stays one row. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 md:flex-nowrap">
            <span data-row-lead="" className="flex shrink-0 items-center gap-1 py-[3px]">
              {post.xReplyTo ? (
                <span className="text-zinc-600 dark:text-zinc-400">
                  <CornerUpLeft size={13} aria-hidden="true" />
                  <span className="sr-only">{t('planner.list.replyChain', { id: post.xReplyTo })}</span>
                </span>
              ) : null}
              {/* With no media column this is the one place a row names its lane, so a Radar
                  reply always shows the lane it answers on (the Approvals row's rule). */}
              <PlatformIcons platforms={post.radarReplyTo?.source && !(post.platforms || []).includes(post.radarReplyTo.source) ? [...(post.platforms || []), post.radarReplyTo.source] : (post.platforms || [])} />
              <PostSigns post={post} />
            </span>
            <span className="min-w-0 truncate text-xs text-zinc-600 dark:text-zinc-400">{rowTypeLabel(t, post.type)}</span>
            {/* Thread membership, shown ONCE on the opener only: a reply row carries the reply
                glyph + indent instead, so a 6-post thread reads as one "Thread · 6 posts". */}
            {threadReplies.length && !post.xReplyTo ? (
              <span className="shrink-0 rounded-full bg-zinc-500/10 px-1.5 py-0.5 text-[10px] font-bold text-zinc-600 dark:text-zinc-300">
                {t('planner.list.threadCount', { count: collectThread(post, posts).length })}
              </span>
            ) : null}
            <span className="shrink-0 empty:hidden">
              <HdBadge hdReady={post.media?.hdReady} bitrate={post.media?.bitrate} static warnOnly />
            </span>
            {/* Issue 6: the same client chip Freigaben's cards carry, shown only
                when all-clients mode stamped one. */}
            {post.clientName ? (
              <span className={`${PROJECT_CHIP} max-w-[8rem] shrink-0`}>
                <ClientAvatar client={{ displayName: post.clientName, accent: post.accent, logo: null }} size={14} />
                <span className="truncate">{post.clientName}</span>
              </span>
            ) : null}
          </div>
          {/* A title only where a lane publishes one (YouTube, Reddit, Pinterest, blogs). One line
              on a wide screen; on a phone it may take two, so it is read, not cut. */}
          {shownTitle ? (
            <p data-row-title="" className="min-w-0 break-words text-sm font-bold line-clamp-2 md:line-clamp-1">{shownTitle}</p>
          ) : null}
          {/* The phone's status line, under the words that name the post: the time, then the
              status in words with its glyph (the pill), so nobody ticks a published post blind. */}
          {phone ? (
            <span data-row-meta="" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-0.5">
              <span className="inline-flex items-center gap-1 font-display text-xs font-bold tabular-nums text-zinc-700 dark:text-zinc-300">
                {clash ? <Copy size={11} aria-hidden="true" className="text-amber-700 dark:text-amber-400" /> : null}
                <span className={clash ? 'text-amber-800 dark:text-amber-200' : ''}>{timeText}</span>
                {late ? (
                  <>
                    <ClockAlert size={11} aria-hidden="true" data-sent-late={late} className="text-amber-700 dark:text-amber-400" />
                    <span className="sr-only">{lateLabel}</span>
                  </>
                ) : null}
              </span>
              <PostStatusPill post={post} word={pillWord} />
              <AtRiskMark post={post} inButton />
            </span>
          ) : null}
          {/* The caption as one paragraph, two lines: full text strength when it carries the post,
              quiet under a title (the title carries it there). */}
          {caption ? (
            <p data-row-caption="" className={`line-clamp-2 text-[13px] leading-relaxed ${shownTitle || !postCaptionRun(post) ? 'text-zinc-600 dark:text-zinc-400' : ''}`}>{caption}</p>
          ) : null}
        </div>
      </button>
      <PostReplies post={post} className="flex min-h-6 items-center" />
      {/* The pill, a sibling of the open-detail button: the status word, or beside a red reason
          line the approval word. On a phone it rides the status line under the title instead. */}
      {phone ? null : (
        <div data-row-pill="" className="contents">
          <PostStatusPill post={post} word={pillWord} />
          <AtRiskMark post={post} />
        </div>
      )}
      <RowMenu items={items} label={t('postDetail.more')} />
      {/* The ONE status line, a sibling of the open-detail button (no nested controls): its own
          full-width line under the words (tc.indent = the checkbox + time columns and their
          gaps, so it starts on the media edge), glyph + reason in the staircase ink, and the
          post's fix on the same line, pushed to the row's trailing edge under the ⋯ (on a phone
          too, where the reason may take two lines but is never cut to a few letters). The full
          sentence also rides a real tooltip. */}
      {reason ? (
        <div data-row-status="" data-tone={retrying ? 'pending' : 'halted'} className={`order-last flex min-w-0 basis-full items-center gap-2 ${tc.indent}`}>
          <StatusIcon size={13} className={`shrink-0 ${stop.ink}`} aria-hidden="true" />
          <Tip label={reason}>
            <p className={`min-w-0 flex-1 break-words text-xs font-medium line-clamp-2 md:line-clamp-1 ${stop.ink}`}>{reason}</p>
          </Tip>
          {hasFix ? (
            <div className="-my-1 ml-auto shrink-0">
              {/* An all-projects row names its project to the navigation (App re-scopes
                  first), so Setup opens for THIS post's project. */}
              <IssueFixButton issue={issue} post={post} onNavigate={post.clientId ? (p, platform, opts) => onNavigate?.(p, platform, opts, post.clientId) : onNavigate} onEdit={editIn} size="sm" />
            </div>
          ) : null}
        </div>
      ) : null}
      {/* The clash line, under everything else the row has to say, with both ways out. */}
      {clash ? (
        <div className={`order-last min-w-0 basis-full ${phone ? '' : tc.indent}`}>
          <ClashLine post={post} />
        </div>
      ) : null}
    </li>
  );
}

// How long the bulk delete's and the bulk move's Undo stays up (the owner's pick: no dialog,
// Undo for 10 s).
// The composer edits the planner's own platforms; a Radar reply lane it has no target for
// (Bluesky) would open an empty editor, so such a post opens its detail instead.
function canCompose(post) {
  const lanes = post?.platforms || [];
  return lanes.length > 0 && lanes.every((p) => PLATFORMS.includes(p) && !(p === 'bluesky' && isRadarReply(post)));
}

// The List's bulk header (planner bulk, package P; one slim line since 2026-11-05). The shared
// selection (lib/useSelection.js) with the List's layout (BulkBar.jsx ListBar): a FIXED action
// set as glyphs (an action that applies to none of the selection is disabled with its reason,
// never hidden). Before the press, what it will leave out rides the action's tooltip ("3 werden
// nicht freigegeben: LinkedIn nicht verbunden"); after a run ONE toast says what it did and what
// it left out and why ("4 Beiträge gelöscht. 1 nicht gelöscht: Bluesky-Ankündigung ist
// veröffentlicht"), with Rückgängig for a delete and a move. The rows that went through leave the
// selection. In All projects every call carries the post's own clientId (lib/bulkPlan.js decides
// what each action may touch).
function ListBulkBar({ sel, setupFor, barRef, onEditText = null }) {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { effectiveSelection, count, allSelected, toggleAll, clear, runBulk, bulkProgress } = sel;
  const [active, setActive] = useState(null); // the running action, for its progress
  const [moveOpen, setMoveOpen] = useState(false);
  const nameOf = useCallback((p) => shortName(postDisplayTitle(p, t('planner.list.untitled'))), [t]);
  // The agent fixes content problems only, and only while the post's project has it connected
  // (IssueFixButton's own rule: fix type 'edit' + agentAvailable).
  const canAgentFix = useCallback((p) => {
    const s = setupFor(p);
    const issue = postIssue(p, s);
    return issue?.fix?.type === 'edit' && Boolean(issue.fix.agent) && agentAvailable(s);
  }, [setupFor]);
  const plan = useMemo(() => bulkPlan(effectiveSelection, { setupFor, canAgentFix }), [effectiveSelection, setupFor, canAgentFix]);
  const agentConnected = useMemo(() => effectiveSelection.some((p) => agentAvailable(setupFor(p))), [effectiveSelection, setupFor]);
  const label = {
    delete: t('listBulk.label.deleted'),
    approve: t('approvals.bulk.labelApproved'),
    move: t('listBulk.label.moved'),
    park: t('listBulk.label.parked'),
    resume: t('listBulk.label.resumed'),
    agent: t('listBulk.label.agent'),
  };
  // Everything Freigeben leaves out, so every row it leaves selected is named (round 3, item 5):
  // a lane not connected, already approved, published.
  const approveSkips = [
    ...plan.offline.map((post) => ({ post, reason: 'offline', lanes: unconnectedLanes(post, setupFor(post)) })),
    ...plan.approveSkipped,
  ];
  const parkMode = plan.parkable.length || !plan.resumable.length ? 'park' : 'resume';

  // What a press would leave out, said only for an action that applies (an action that applies to
  // none of the selection is disabled and says why instead).
  const notes = {
    delete: plan.deletable.length ? willNotLine(label.delete, plan.keptPublished.map((post) => ({ post, reason: 'published' })), t) : null,
    approve: plan.approvable.length ? willNotLine(label.approve, approveSkips, t) : null,
    move: plan.movable.length ? willNotLine(label.move, plan.unmovable, t) : null,
    agent: plan.agentFixable.length ? willNotLine(label.agent, plan.agentSkipped.map((post) => ({ post, reason: 'notFixable' })), t) : null,
  };
  const reasons = {
    delete: plan.deletable.length ? null : t('listBulk.disabled.delete'),
    approve: plan.approvable.length ? null : plan.offline.length
      ? t('listBulk.reason.offline', { lanes: plan.offlineLanes.map(laneLabel).join(', ') })
      : t('listBulk.disabled.approve'),
    move: plan.movable.length ? null : t('listBulk.disabled.move'),
    park: plan.parkable.length || plan.resumable.length ? null : t('listBulk.disabled.park'),
    agent: plan.agentFixable.length ? null : agentConnected ? t('listBulk.disabled.agent') : t('listBulk.disabled.noAgent'),
  };
  // A press on a disabled action says why where a finger can read it (touch has no tooltip).
  const onDisabledPress = (id) => {
    if (reasons[id]) showToast({ kind: 'error', text: reasons[id] });
  };

  // One run: progress on its own glyph, then ONE toast: what went through (`head(done)`, with
  // the run's Undo where it has one) and what it left out and why. The rows that went through
  // have left the selection, so the rows still ticked are the ones the toast names.
  const run = async (key, action, list, { skips = [], verb, head = null } = {}) => {
    setActive(key);
    let settled = { done: [], skipped: [], fails: [] };
    try {
      await runBulk(action, verb, list, { onSettled: (r) => { settled = r; } });
    } catch { /* the failures are in `settled`; the toast below names them */ }
    setActive(null);
    const doneKeys = new Set(settled.done.map(selectionKey));
    const items = [
      ...skips.filter((it) => !doneKeys.has(selectionKey(it.post))),
      ...settled.fails.map((f) => ({ post: f.post, reason: 'failed', text: f.text })),
    ];
    const left = notDoneLine(verb, items, nameOf, t);
    const done = settled.done.length && head ? head(settled.done) : null;
    const raw = settled.fails.filter((f) => f.raw).map((f) => `${nameOf(f.post)}: ${f.raw}`).join('\n') || null;
    if (done || left) {
      showToast({
        kind: settled.fails.length || !done ? 'error' : 'success',
        text: [done?.text, left].filter(Boolean).join('. '),
        raw,
        action: done?.action || null,
        duration: done?.action ? UNDO_MS : null,
      });
    }
    return settled;
  };

  const undoDelete = async (posts) => {
    const outcome = await restoreAll(posts, (p) => restorePost(p.campaign, p.id, p.clientId));
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    showToast(restoreToast(outcome, nameOf, t));
  };

  const runDelete = async () => {
    // No dialog: the post goes to its campaign's trash for 30 days, and the toast carries the
    // Undo for 10 s. Never forced, so a published post is never touched here. A delete the
    // engine could not trash (trashed:false) went through for good: no Undo for that post.
    const permanent = [];
    await run('delete', async (p) => {
      const r = await deletePost(p.campaign, p.id, false, p.clientId);
      if (r?.trashed === false) permanent.push(p);
    }, plan.deletable, {
      verb: label.delete,
      skips: plan.keptPublished.map((post) => ({ post, reason: 'published' })),
      head: (done) => {
        const undoable = done.filter((p) => !permanent.includes(p));
        return {
          text: deleteToastText({ deleted: done, permanent }, nameOf, t),
          action: undoable.length ? { label: t('listBulk.toast.undo'), onClick: () => { undoDelete(undoable); } } : null,
        };
      },
    });
  };

  const runApprove = async () => {
    // Approvals' rule: a post whose lane is not connected is left out (approving publishes nothing
    // there). A Radar reply past its draft time goes out 5 minutes after the approval (the
    // engine's contract): the toast says so, a time never moves silently. The engine's own notes
    // (an image not online yet, brand-rule hints) ride the same toast.
    const now = Date.now();
    const retimed = plan.approvable.filter((p) => retimedOnApprove(p, now));
    const results = [];
    // P1: a post past its slot is asked about, not failed (late_choice): collected and asked
    // once in the toast after the run, so nothing goes out late without the owner choosing.
    const late = [];
    await run('approve', async (p) => {
      try {
        results.push(await approvePost(p.campaign, p.id, undefined, p.clientId));
      } catch (err) {
        if (isLateChoice(err)) { late.push({ post: p, ...lateAskOf(err) }); return SKIP; }
        throw err;
      }
      return undefined;
    }, plan.approvable, {
      verb: label.approve,
      skips: approveSkips,
      head: (done) => {
        const moved = retimed.filter((p) => done.includes(p));
        const notice = approveNoticeText(results, t);
        const base = notice || doneToastText(done.length, label.approve, t);
        if (!moved.length) return { text: base };
        const line = t('approve.notice.retimed', { names: nameList(moved, nameOf, t) });
        return { text: notice ? `${base} ${line}` : `${base}. ${line}` };
      },
    });
    askLateInToast({
      late,
      t,
      approve: (p, choice) => approvePost(p.campaign, p.id, undefined, p.clientId, choice),
      onDone: ({ results: answered, posts }) => {
        showApproveNotice(answered, t, { posts });
        queryClient.invalidateQueries({ queryKey: ['plans'] });
      },
    });
  };

  const undoMove = async (moves) => {
    let ok = 0;
    const fails = [];
    for (const { post, from } of moves) {
      try {
        try {
          await reschedulePost(post.campaign, post.id, from, false, post.clientId); // eslint-disable-line no-await-in-loop
        } catch (err) {
          if (err?.code !== 'needs_confirm') throw err;
          // eslint-disable-next-line no-await-in-loop
          const yes = await confirm({ title: t('postDetail.confirm.title'), body: t('reschedule.confirm.body'), confirmLabel: t('postDetail.confirm.continue'), danger: true });
          if (!yes) continue; // eslint-disable-line no-continue
          await reschedulePost(post.campaign, post.id, from, true, post.clientId); // eslint-disable-line no-await-in-loop
        }
        ok += 1;
      } catch (err) {
        fails.push({ post, err });
      }
    }
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    showToast(fails.length
      ? { kind: 'error', text: { text: t('listBulk.toast.moveBackFailed', { names: nameList(fails.map((f) => f.post), nameOf, t) }), raw: fails.map((f) => f.err?.message).filter(Boolean).join('\n') || null } }
      : { kind: 'success', text: doneToastText(ok, t('listBulk.label.movedBack'), t) });
  };

  // Where the picked posts would go. pendpost works it out (free slots, the campaign's clock, the
  // parts of a thread together) and answers per project; the preview and the run ask the same way.
  const moveTargets = async (spec) => {
    const byClient = new Map();
    for (const p of plan.movable) byClient.set(p.clientId, [...(byClient.get(p.clientId) || []), p]);
    const out = { moves: [], skipped: [] };
    for (const [clientId, posts] of byClient) {
      const r = await getMoveTargets({ ...spec, posts: posts.map((p) => ({ campaign: p.campaign, postId: p.id })), clientId }); // eslint-disable-line no-await-in-loop
      const known = new Map(posts.map((p) => [`${p.campaign}/${p.id}`, p]));
      // A part of a thread that was not ticked moves along: it stands in for itself by its id.
      const postOf = (m) => known.get(`${m.campaign}/${m.postId}`) || { id: m.postId, campaign: m.campaign, clientId, title: m.postId, approval: 'approved' };
      out.moves.push(...r.moves.map((m) => ({ ...m, post: postOf(m) })));
      out.skipped.push(...r.skipped.map((m) => ({ ...m, post: postOf(m) })));
    }
    out.moves = out.moves.filter((m) => Date.parse(m.scheduledAt) !== Date.parse(m.from || '')).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    return out;
  };

  const runMove = async (spec) => {
    const skips = [...plan.unmovable];
    let targets;
    try {
      targets = await moveTargets(spec);
    } catch (err) {
      const { text, raw } = humanizeAction(err, t, { fallbackKey: 'cal.move.failed' });
      showToast({ kind: 'error', text, raw });
      return;
    }
    skips.push(...targets.skipped.map(({ post, reason }) => ({ post, reason: { past: 'past', full: 'full', posted: 'published' }[reason] || 'failed' })));
    const byPost = new Map(targets.moves.map((m) => [m.post, m]));
    const moved = [];
    await run('move', async (p) => {
      const m = byPost.get(p);
      try {
        await reschedulePost(p.campaign, p.id, m.scheduledAt, false, p.clientId);
      } catch (err) {
        if (err?.code !== 'needs_confirm') throw err;
        // A native schedule (Facebook, YouTube) or an unconfirmed Facebook publish: the owner
        // confirms per post, with the Studio's own sentence.
        const ok = await confirm({
          title: t('postDetail.confirm.title'),
          body: t(unconfirmedBody(err)),
          confirmLabel: t('postDetail.confirm.continue'),
          danger: true,
        });
        if (!ok) { skips.push({ post: p, reason: 'declined' }); return SKIP; }
        await reschedulePost(p.campaign, p.id, m.scheduledAt, true, p.clientId);
      }
      moved.push(m);
      return undefined;
    }, targets.moves.map((m) => m.post), {
      verb: label.move,
      skips,
      head: (done) => {
        const went = moved.filter((m) => done.includes(m.post));
        const back = went.filter((m) => canUndoTo(m.post, m.from));
        const spread = went.filter((m) => m.spread).length;
        const last = went.length ? fmtWhenIn(went.reduce((a, m) => (m.scheduledAt > a ? m.scheduledAt : a), '')) : '';
        const text = went.length === 1
          ? t('cal.moved', { at: last })
          : spec.mode === 'next' ? t('cal.movedMany', { n: went.length, at: last }) : t('cal.movedN', { n: went.length });
        return {
          text: spread && went.length > 1 ? `${text}, ${t('cal.spread', { n: spread })}` : text,
          action: back.length ? { label: t('listBulk.toast.undo'), onClick: () => { undoMove(back); } } : null,
        };
      },
    });
    for (const key of ['slots', 'calendar']) queryClient.invalidateQueries({ queryKey: [key] });
  };

  const runPark = async () => {
    const skips = [];
    await run('park', async (p) => {
      try {
        await unschedulePost(p.campaign, p.id, false, p.clientId);
      } catch (err) {
        if (err?.code !== 'needs_confirm') throw err;
        const ok = await confirm({ title: t('postDetail.confirm.title'), body: t('postDetail.park.confirmBody'), confirmLabel: t('postDetail.confirm.continue'), danger: true });
        if (!ok) { skips.push({ post: p, reason: 'declined' }); return SKIP; }
        await unschedulePost(p.campaign, p.id, true, p.clientId);
      }
      return undefined;
    }, plan.parkable, { verb: label.park, skips, head: (done) => ({ text: doneToastText(done.length, label.park, t) }) });
  };

  // Resume re-arms the post: unschedule set executionMode 'parked', and the scheduler skips any
  // post that is not 'fully-scheduled'. A reschedule never resets it, so this writes it back.
  const runResume = async () => {
    await run('resume', (p) => updatePost(p.campaign, p.id, p.rev, { executionMode: 'fully-scheduled' }, p.clientId), plan.resumable, {
      verb: label.resume,
      head: (done) => ({ text: doneToastText(done.length, label.resume, t) }),
    });
  };

  // The engine runs one fix at a time, so this is a queue: each post starts once the agent is
  // free and the next waits for its job to settle. Each row says "Agent working" meanwhile.
  const runAgent = async () => {
    await run('agent', async (p) => {
      const job = await runAgentFixQueued(p, {
        start: async (x) => {
          await agentFixPost(x.campaign, x.id, x.clientId);
          queryClient.invalidateQueries({ queryKey: ['agentFix'] });
        },
        list: (x) => getAgentFixes(x.clientId),
        jobFor: (data, x) => fixFor(data, x.campaign, x.id, x.clientId),
      });
      // A job that failed is a failed post in the toast (its row says why).
      if (job?.state === 'failed') throw new Error(job.summary || 'agent fix failed');
    }, plan.agentFixable, {
      verb: label.agent,
      skips: plan.agentSkipped.map((post) => ({ post, reason: 'notFixable' })),
      head: (done) => ({ text: doneToastText(done.length, label.agent, t) }),
    });
    queryClient.invalidateQueries({ queryKey: ['agentFix'] });
  };

  // ---- the glyphs ----------------------------------------------------------------------------
  const busy = active !== null;
  const progressOf = (key, verbKey) => (active === key && bulkProgress ? t('listBulk.progress', { verb: t(verbKey), ...bulkProgress }) : null);
  // Each glyph's name carries how many posts it will act on ("3 freigeben"); a disabled one is
  // named by its verb alone and says why.
  const nameFor = (n, countKey, verbKey) => (n ? t(countKey, { n }) : t(verbKey));
  const names = {
    text: tCount(t, 'bulk.change', count),
    approve: nameFor(plan.approvable.length, 'approvals.bulk.approveN', 'approvals.action.approve'),
    move: nameFor(plan.movable.length, 'listBulk.action.moveN', 'listBulk.action.move'),
    park: nameFor(plan.parkable.length, 'listBulk.action.parkN', 'listBulk.action.park'),
    resume: nameFor(plan.resumable.length, 'listBulk.action.resumeN', 'listBulk.action.resume'),
    agent: nameFor(plan.agentFixable.length, 'listBulk.action.agentN', 'issue.fix.agent'),
    delete: nameFor(plan.deletable.length, 'listBulk.action.deleteN', 'listBulk.action.delete'),
  };
  const common = (id) => ({
    id,
    disabled: Boolean(reasons[id]) || (busy && active !== id),
    reason: reasons[id] || null,
    note: notes[id] || null,
    busy: active === id,
    onDisabledPress,
  });

  const actions = (
    <>
      <BarAction {...common('approve')} icon={CheckCircle2} tone="success" label={names.approve} busyLabel={progressOf('approve', 'approvals.action.approve')} onClick={runApprove} />
      <MoveControl
        preview={() => moveTargets({ mode: 'next' })}
        open={moveOpen}
        onOpenChange={setMoveOpen}
        onMove={(spec) => { runMove(spec); }}
        trigger={(
          <BarAction {...common('move')} icon={CalendarClock} label={names.move} busyLabel={progressOf('move', 'listBulk.action.move')} onClick={() => setMoveOpen(true)} />
        )}
      />
      {onEditText ? (
        <BarAction id="text" disabled={busy} icon={PencilLine} label={names.text} onClick={() => onEditText(effectiveSelection)} />
      ) : null}
      {onEditText && active !== 'park' && active !== 'resume' && active !== 'agent' ? (
        <RowMenu
          label={t('app.more')}
          align="left"
          items={[
            parkMode === 'park' ? { key: 'park', label: names.park, Icon: PauseCircle, run: runPark } : { key: 'resume', label: names.resume, Icon: PlayCircle, run: runResume },
            { key: 'agent', label: names.agent, Icon: Bot, run: runAgent },
          ].map((it) => ({ ...it, disabled: busy || Boolean(reasons[it.key === 'resume' ? 'park' : it.key]), reason: reasons[it.key === 'resume' ? 'park' : it.key] }))}
        />
      ) : (
        <>
          {parkMode === 'park' ? (
            <BarAction {...common('park')} icon={PauseCircle} label={names.park} busyLabel={progressOf('park', 'listBulk.action.park')} onClick={runPark} />
          ) : (
            <BarAction {...common('resume')} icon={PlayCircle} label={names.resume} busyLabel={progressOf('resume', 'listBulk.action.resume')} onClick={runResume} />
          )}
          <BarAction {...common('agent')} icon={Bot} label={names.agent} busyLabel={progressOf('agent', 'issue.fix.agent')} onClick={runAgent} />
        </>
      )}
      {/* The one destructive glyph comes last, a step apart from the rest. */}
      <span className="ml-2 inline-flex">
        <BarAction {...common('delete')} icon={Trash2} tone="danger" label={names.delete} busyLabel={progressOf('delete', 'listBulk.action.delete')} onClick={runDelete} />
      </span>
    </>
  );

  return (
    <ListBar
      barRef={barRef}
      count={count}
      allSelected={allSelected}
      someSelected={count > 0 && !allSelected}
      onToggleAll={toggleAll}
      spot="bulk-select"
      onClear={clear}
      actions={actions}
    />
  );
}

// "Verschieben": to the next free slots (the one main button, with where that ends), by a number of
// days, or onto one date. Both of these keep each post's own time. The run reports in the toast.
function MoveControl({ preview, open, onOpenChange, onMove, trigger }) {
  const t = useT();
  const [days, setDays] = useState(1);
  const [date, setDate] = useState(() => localDateValue(addDays(new Date(), 1)));
  const [plan, setPlan] = useState(null); // { moves, skipped } | { failed }
  const ask = useRef(preview);
  ask.current = preview;
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setPlan(null);
    ask.current().then((r) => { if (live) setPlan(r); }, () => { if (live) setPlan({ failed: true }); });
    return () => { live = false; };
  }, [open]);
  const go = (spec) => { onOpenChange(false); onMove(spec); };
  const moves = plan?.moves || [];
  const full = (plan?.skipped || []).filter((s) => s.reason === 'full').length;
  const line = plan?.failed
    ? t('cal.move.failed')
    : [
      moves.length > 1 ? t('cal.move.range', { from: fmtWhenIn(moves[0].scheduledAt), to: fmtWhenIn(moves[moves.length - 1].scheduledAt) }) : moves.length ? t('cal.move.one', { to: fmtWhenIn(moves[0].scheduledAt) }) : null,
      full ? t('cal.move.left', { n: full }) : null,
    ].filter(Boolean).join('. ');
  const step = `${BTN_ICON} ${TAP_TARGET}`;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <span className="inline-flex">{trigger}</span>
      </PopoverAnchor>
      <PopoverContent align="start" className="grid w-[22rem] max-w-[calc(100vw-1rem)] gap-2.5 p-3" aria-label={t('listBulk.action.move')}>
        <button
          type="button"
          disabled={!moves.length}
          onClick={() => go({ mode: 'next' })}
          className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-brand px-3 text-xs font-bold text-white transition hover:brightness-95 dark:bg-brand-light dark:text-zinc-900 ${DISABLED_PRIMARY}`}
        >
          <CalendarClock size={14} aria-hidden="true" /> {t('cal.move.next')}
        </button>
        <p aria-live="polite" className="min-h-4 text-[11px] text-zinc-500 dark:text-zinc-400">{line}</p>
        <div className="h-px bg-zinc-900/10 dark:bg-white/10" />
        <div className="flex items-center gap-2 text-xs font-medium">
          <span className="flex-1">{t('cal.move.days')}</span>
          <button type="button" aria-label={t('cal.move.less')} onClick={() => setDays((n) => (n - 1 === 0 ? -1 : Math.max(-365, n - 1)))} className={step}><Minus size={14} aria-hidden="true" /></button>
          <output className="w-7 text-center font-display text-sm font-bold tabular-nums">{days}</output>
          <button type="button" aria-label={t('cal.move.more')} onClick={() => setDays((n) => (n + 1 === 0 ? 1 : Math.min(365, n + 1)))} className={step}><Plus size={14} aria-hidden="true" /></button>
          <button type="button" aria-label={t('cal.move.goDays')} onClick={() => go({ mode: 'days', days })} className={LINE_BUTTON}>{t('cal.move.go')}</button>
        </div>
        <div className="flex items-center gap-2 text-xs font-medium">
          <label htmlFor="pp-move-date" className="flex-1 whitespace-nowrap">{t('cal.move.date')}</label>
          <input
            id="pp-move-date"
            type="date"
            value={date}
            min={localDateValue()}
            onChange={(e) => setDate(e.target.value)}
            className={`h-9 w-32 rounded-xl border-0 px-2 text-xs font-medium dark:[color-scheme:dark] ${FIELD_SURFACE}`}
          />
          <button type="button" aria-label={t('cal.move.goDate')} disabled={!date} onClick={() => go({ mode: 'date', date })} className={LINE_BUTTON}>{t('cal.move.go')}</button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// The List's keyboard shortcuts, for the filter bar's "?" popover (App.jsx passes them while the
// Planer shows the List): the keys ListView takes below, no hint line on the page itself.
export function ListKeyboardShortcuts() {
  const t = useT();
  return (
    <ShortcutList
      rows={[
        { keys: ['j', 'k'], label: t('approvals.keys.navigate') },
        { keys: ['x'], label: t('listBulk.keys.select') },
        { keys: ['Enter'], label: t('listBulk.keys.open') },
        { keys: ['e'], label: t('listBulk.keys.edit') },
        { keys: ['Esc'], label: t('approvals.selectAll.clear') },
      ]}
    />
  );
}

// A day heading of the List: sticky under the bulk line (`top`, its height in px while it sticks).
// It wears the panel's opaque surface only while actually pinned (lib/useStuck.js), the same as
// the stuck bulk line, so the stuck pair reads as one strip; in the flow it stays transparent,
// since any opaque fill reads as a band on the translucent glass panel.
function DayHeading({ top, children }) {
  const ref = useRef(null);
  const stuck = useStuck(ref, { top, bounded: true });
  return (
    <div
      ref={ref}
      data-day-heading=""
      data-stuck={stuck ? '' : undefined}
      className="group sticky z-10 mb-1.5 flex items-center gap-3 rounded-xl px-2 py-1 data-[stuck]:bg-[#fdfefe] dark:data-[stuck]:bg-[#121215]"
      style={{ top: 'var(--pp-bulk-h, 0px)' }}
    >
      {children}
    </div>
  );
}

// Keys the List takes for itself, never while the owner types, a menu or picker owns the keys,
// or a dialog (the post detail, a confirm) is open.
function listKeysAllowed(e) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return false;
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  const tag = el?.tagName;
  if ((tag === 'INPUT' && el.type !== 'checkbox') || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return false;
  if (document.querySelector('[aria-modal="true"]')) return false;
  if (document.querySelector('[data-state="open"]')) return false;
  return true;
}

export function ListView({ posts, onSelect, onEdit, onNavigate, loading, showAllDays = false, setupFor: setupForProp = null, threadPool = null, onEditText = null }) {
  const t = useT();
  const dated = useMemo(
    () => posts.filter((p) => p.scheduledAt).sort(comparePostDate),
    [posts],
  );
  const undated = useMemo(() => posts.filter((p) => !p.scheduledAt), [posts]);
  const groups = useMemo(() => {
    const out = [];
    let cur = null;
    for (const p of dated) {
      const k = dayKey(p.scheduledAt);
      if (!cur || cur.key !== k) {
        cur = { key: k, date: new Date(p.scheduledAt), posts: [] };
        out.push(cur);
      }
      cur.posts.push(p);
    }
    return out;
  }, [dated]);

  // Mandate G: default the List to TODAY-onwards so the owner lands where the work
  // is, with past days collapsed behind a "Show earlier" reveal. Exception: when
  // nothing is upcoming (e.g. the sidebar Overdue jump filters to past-dated rows),
  // the past stays visible so the jump is never empty.
  const todayKey = localDayKey(new Date());
  const past = useMemo(() => groups.filter((g) => g.key < todayKey), [groups, todayKey]);
  const upcoming = useMemo(() => groups.filter((g) => g.key >= todayKey), [groups, todayKey]);
  const pastCount = useMemo(() => past.reduce((n, g) => n + g.posts.length, 0), [past]);
  const [showPast, setShowPast] = useState(false);
  // showAllDays: with an active status filter the list is an ANSWER, not an
  // agenda - every match must be visible. Collapsing an overdue post from an
  // earlier day behind "Show earlier" while the chip says 2 is how "the count
  // says two, the list shows one" happened.
  const pastVisible = showAllDays || showPast || upcoming.length === 0;
  const canToggle = !showAllDays && past.length > 0 && upcoming.length > 0;

  // The rows as rendered, in order: the triage order for the detail's prev/next, the keyboard's
  // j/k order, and the only posts a selection counts (intersect-visible: a row collapsed behind
  // "Show earlier" or filtered away is never in a bulk run).
  const ordered = useMemo(
    () => [...(pastVisible ? past.flatMap((g) => g.posts) : []), ...upcoming.flatMap((g) => g.posts), ...undated],
    [pastVisible, past, upcoming, undated],
  );
  const selectInList = (post) => onSelect(post, ordered);

  // Each post is judged by its own project's setup (App hands its setupFor down; a bare render
  // reads the active project's cached setup).
  const { setupFor: cachedSetupFor } = useSetupByClient([], { enabled: false });
  const setupFor = setupForProp || cachedSetupFor;
  // Planner bulk (package P): the SAME selection as Approvals (lib/useSelection.js). Every row
  // is selectable; an X thread is one unit (selecting one tweet selects the chain).
  const nameOf = useCallback((p) => shortName(postDisplayTitle(p, t('planner.list.untitled'))), [t]);
  const sel = useSelection({ items: ordered, threadPool: threadPool || posts, chain: true, nameOf });
  const picking = sel.count > 0;
  // Below md the rows wear the phone layout (checkbox always shown, status under the title).
  const phone = useIsPhone();

  // --pp-bulk-h: the sticky day headings sit EXACTLY under the bulk line while it sticks (it does
  // only while something is selected; idle it scrolls away and the headings stick at 0). Measured
  // rather than guessed. `bulkH` is the same height in px, for the headings' stuck check.
  const rootRef = useRef(null);
  const barRef = useRef(null);
  const [bulkH, setBulkH] = useState(0);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    if (!root) return undefined;
    const set = () => {
      const sticky = bar ? getComputedStyle(bar).position === 'sticky' : false;
      const h = sticky ? bar.offsetHeight : 0;
      root.style.setProperty('--pp-bulk-h', `${h}px`);
      setBulkH(h);
    };
    set();
    window.addEventListener('resize', set);
    const ro = bar && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(set) : null;
    if (ro) ro.observe(bar);
    return () => {
      window.removeEventListener('resize', set);
      if (ro) ro.disconnect();
    };
  }, [picking]);

  // Keyboard (the owner's pick): j / k move between rows, x selects the row, Enter opens it,
  // e opens it in the editor (a post the composer cannot edit opens its detail), Esc clears.
  const rowRefs = useRef(new Map());
  const focusKeyRef = useRef(null);
  const registerRow = useCallback((key) => (el) => {
    if (el) rowRefs.current.set(key, el);
    else rowRefs.current.delete(key);
  }, []);
  const latest = useRef({});
  latest.current = { ordered, sel, onEdit, selectInList };
  useEffect(() => {
    const onKey = (e) => {
      if (!['j', 'k', 'x', 'e', 'Enter', 'Escape'].includes(e.key)) return;
      if (!listKeysAllowed(e)) return;
      const { ordered: rows, sel: s, onEdit: edit, selectInList: open } = latest.current;
      if (!rows.length) return;
      const active = document.activeElement;
      const rowEl = active?.closest?.('li[data-row-key]');
      const currentKey = (rowEl && rowRefs.current.get(rowEl.dataset.rowKey) === rowEl) ? rowEl.dataset.rowKey : focusKeyRef.current;
      const idx = rows.findIndex((p) => selectionKey(p) === currentKey);
      const focusAt = (i) => {
        const post = rows[Math.max(0, Math.min(rows.length - 1, i))];
        const key = selectionKey(post);
        focusKeyRef.current = key;
        const el = rowRefs.current.get(key);
        if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); }
      };
      if (e.key === 'j') { e.preventDefault(); focusAt(idx === -1 ? 0 : idx + 1); return; }
      if (e.key === 'k') { e.preventDefault(); focusAt(idx === -1 ? 0 : idx - 1); return; }
      if (e.key === 'Escape') { if (s.count) { e.preventDefault(); s.clear(); } return; }
      const post = idx === -1 ? null : rows[idx];
      if (!post) return;
      if (e.key === 'x') { e.preventDefault(); s.toggle(post); return; }
      // Enter on the row itself opens it; on a control inside the row, the control keeps it.
      if (e.key === 'Enter') { if (active === rowEl) { e.preventDefault(); open(post); } return; }
      if (e.key === 'e' && post.derivedState !== 'posted' && post.derivedState !== 'fired-assumed') {
        e.preventDefault();
        if (edit && canCompose(post)) edit(post);
        else open(post);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}
      </div>
    );
  }
  if (!dated.length && !undated.length) {
    return (
      <div className="grid h-full place-items-center py-16">
        <div className="max-w-xs space-y-2 text-center">
          <CalendarDays size={26} className="mx-auto text-zinc-500" aria-hidden="true" />
          <p className="text-sm font-bold">{t('planner.empty.title')}</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('planner.empty.body')}</p>
        </div>
      </div>
    );
  }

  const renderRows = (list) => (
    <ul className="space-y-0.5">
      {list.map((post) => {
        const key = selectionKey(post);
        return (
          <ListRow
            key={key}
            rowKey={key}
            rowRef={registerRow(key)}
            onFocusRow={(k) => { focusKeyRef.current = k; }}
            post={post}
            posts={posts}
            onSelect={selectInList}
            onEdit={onEdit}
            onNavigate={onNavigate}
            selected={sel.isSelected(post)}
            picking={picking}
            phone={phone}
            onPick={sel.toggle}
          />
        );
      })}
    </ul>
  );

  // A day: its heading sticks to the top of the page (under the bulk line while that sticks) and
  // carries the day's checkbox, which selects (or clears) every post of the day.
  const renderSection = (key, label, list) => {
    const n = list.filter((p) => sel.isSelected(p)).length;
    return (
      <section key={key}>
        <DayHeading top={bulkH}>
          <PickBox
            checked={n > 0 && n === list.length}
            indeterminate={n > 0 && n < list.length}
            onPick={() => sel.toggleGroup(list)}
            label={t('listBulk.selectDay', { day: label })}
            shown={phone || picking}
          />
          <h3 className="font-display text-sm font-bold text-zinc-600 dark:text-zinc-300">{label}</h3>
        </DayHeading>
        {renderRows(list)}
      </section>
    );
  };

  // w-full: inside the shell's flex-column panel the box must stretch, or it would size to its
  // min-content (the longest nowrap title) and the list would scroll sideways at 375px. No
  // max-width any more (planner bulk, the owner's pick): the rows span the panel like Approvals.
  return (
    <div ref={rootRef} className="w-full min-w-0" style={{ paddingBottom: 'var(--pp-toast-h, 0px)' }}>
      {/* The bulk line is a direct child of the list root so it sticks for the whole list. */}
      <ListBulkBar sel={sel} setupFor={setupFor} barRef={barRef} onEditText={onEditText} />
      <div className="space-y-5">
      {canToggle ? (
        <button
          type="button"
          onClick={() => setShowPast((s) => !s)}
          aria-expanded={pastVisible}
          className="mx-auto flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-white/70 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-zinc-800/50"
        >
          {showPast
            ? <><ChevronDown size={13} aria-hidden="true" />{t('planner.list.hideEarlier')}</>
            : <><ChevronUp size={13} aria-hidden="true" />{t('planner.list.showEarlier', { count: pastCount })}</>}
        </button>
      ) : null}
      {pastVisible ? past.map((g) => renderSection(g.key, fmtDayAria(g.date), g.posts)) : null}
      {upcoming.map((g) => renderSection(g.key, fmtDayAria(g.date), g.posts))}
      {undated.length ? renderSection('undated', t('planner.list.noSchedule'), undated) : null}
      </div>
    </div>
  );
}
