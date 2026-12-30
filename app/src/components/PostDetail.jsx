import { unconfirmedBody } from '../lib/confirmBody.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, AlertTriangle, CheckCircle2, XCircle, Pencil, Trash2, ImagePlus, ImageOff, Camera, CalendarClock, CalendarPlus, PauseCircle, CheckCheck, Send, ExternalLink, FileX2, ShieldCheck, ShieldAlert, ShieldX, Power, CornerUpLeft, MoreHorizontal, MessageSquare, ListPlus, ChevronLeft, ChevronRight, Cloud as CloudIcon, Zap, RefreshCw, Pin, PlugZap, ClipboardCopy, Copy, Wrench, Crop, FolderOpen, ChevronDown, Link2, Download } from 'lucide-react';
import { blueskyOn, isRadarReply, fmtFull, fmtRelative, approvalExpiresAt, campaignBaseLabel, effectiveDelivery, unconnectedLanes, MANUAL_LANES, postStatusWord, handOffTarget, handOffText, mastodonThreadUrl, fieldsForPost, deriveThread, OVERRIDE_FIELD, PLATFORMS, TYPES, formatsForPlatform, typeOptionLabel, isImageMedia, visiblePlatforms, pollDurationKey, postNeedsMedia, publishRunOutcome, gridCropInfo, postDisplayTitle, failedDisplayKey, liveFailure, storyState, setupIdOf, resolveLivePermalink, splitLinks, fmtSoon, snoozeTrayLine, unsnoozeTrayLine, fmtTime, fmtDayMonth, fmtDayMonthTime } from '../lib/format.js';
import {
  useAccounts, usePendpostHealth, usePlatformValidate, usePresubmitCheck, useValidateMedia, useActiveClient, useRedditFlairs, useInsights, useConfig, useAssets,
  approvePost, rejectPost, deletePost, unschedulePost, reschedulePost, markPosted, verifyPost,
  runPublishDue, setCoverFrame, uploadCover, clearCover, updatePost, editPublished, discordScheduleEvent, mastodonPin,
} from '../lib/api.js';
import { VideoPicker } from './Composer.jsx';
import { MetricChips } from './insights/MetricChips.jsx';
import { makeMetricLabel } from './insights/metricLabel.js';
import { useCloudDelivery } from '../lib/cloud.js';
import { PostStatusPill, PlatformIcons, PLATFORM_META, INNER_SURFACE, Modal, CloseButton, PostPreview, showsLinkCard, PlatformBlockers, setupLinkOffered, EYEBROW, FIELD, FIELD_MULTILINE } from './ui.jsx';
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from './ui/Popover.jsx';
import ClientBand from './ClientBand.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { IconBadge } from './ui/IconBadge.jsx';
import { PinTip } from './ui/PinTip.jsx';
import { ServedBadge } from './ui/ServedBadge.jsx';
import BrandLintBadge from './ui/BrandLintBadge.jsx';
import ActionButton, { DWELL_MS as ACTION_DWELL_MS } from './ui/ActionButton.jsx';
import { TextConflict } from './KeptLines.jsx';
import { mergeKept } from '../lib/keptText.js';
import { TAP_TARGET, STATUS_INK, MODAL_SCROLL } from './ui/recipes.js';
import { destinationFor, shortId } from './ui/DestinationStrip.jsx';
import { usePostSetup } from '../lib/setupByClient.js';
import { ReviewStatusChip } from './ReviewLink.jsx';
import ClashLine, { NextSlotButton } from './ClashLine.jsx';
import { PostSuggestion } from './TimeHints.jsx';
import { PlannedTime } from './SlotSchedule.jsx';
import { useConfirm, usePrompt } from './ui/confirm.jsx';
import CommentsPanel from './CommentsPanel.jsx';
import { PostWaiting } from './radar/ReplyNumbers.jsx';
import PlaylistPanel from './PlaylistPanel.jsx';
import ZapModal from './ZapModal.jsx';
import MediaFileRow from './MediaFileRow.jsx';
import { showToast } from './AppToast.jsx';
import { BetaOffLine, LinkedInLine, PostPdf, hasNetFiles } from './NetPost.jsx';
import { MaybeOut } from './BlueskyPost.jsx';
import { InstagramLine } from './InstagramPeople.jsx';
import { hasIgPeople } from '../lib/ig-people.js';
import { patchPlanRemove } from '../lib/useReschedule.js';
import { useT, tCount } from '../lib/i18n.js';
import { humanizeAction, humanizeFailure, plainError, failureKey } from '../lib/failureCopy.js';
import ActionError from './ui/ActionError.jsx';
import { showApproveNotice } from '../lib/approveNotice.js';
import { approvalNoteText, isLateChoice, lateAskOf } from '../lib/lateChoice.js';
import LateApproveChoice from './LateApproveChoice.jsx';
import { AtRiskLine } from './AtRiskMark.jsx';
import { canPublishNowPost, isHeldRetry } from '../lib/postActions.js';
import { withMinBusy } from '../lib/useRecheck.js';
import { postIssue } from '../lib/postIssue.js';
import IssueCard from './IssueCard.jsx';
import IssueFixButton from './IssueFixButton.jsx';
import { CopyPromptButton, FailureDetails, RetryLine } from './FailureTools.jsx';
import AgentDiagnosis from './AgentDiagnosis.jsx';
import { useAgentDiagnoses, diagnosisFor, diagnosisState } from '../lib/agentDiagnose.js';
import { agentAction, retryAtOf, lineReason, reasonSaysMore } from '../lib/needsYouLine.js';
import { retryPost, retryToast } from '../lib/retryPost.js';

import { Button } from './ui/Button.jsx';
import { Select } from './ui/Select.jsx';
import { agentPrompt, failureAttempts, failedAttemptCount, failureClass, genericFailure, latestRetry, validatorFindings } from '../lib/failurePrompt.js';
import { describeActionError, actionErrorPrompt } from '../lib/actionError.js';

// The comment-capable platforms (spec 02, Pattern P6): the Comments thread panel is
// offered only when a POSTED post reached at least one of these. Mirrors
// lib/comments.mjs COMMENT_PLATFORMS (kept as a small local copy so the browser
// bundle never imports the server-only lib module). x/pinterest/gbp are excluded.
const COMMENT_CAPABLE_PLATFORMS = new Set(['instagram', 'facebook', 'youtube', 'linkedin', 'wordpress', 'reddit', 'tiktok', 'telegram', 'mastodon', 'nostr', 'discord']);

// Edit-after-publish (spec 12): the platform -> post.ids field carrying the
// minted id, restricted to the three lanes that expose a first-class edit-in-
// place API (videos.update / editMessageText|Caption / PATCH .../messages/{id}).
// Mirrors lib/comments.mjs LANE_OBJECT_FIELD (kept as a small local copy so the
// browser bundle never imports the server-only lib module).
const EDIT_LANE_ID = { youtube: 'ytVideoId', telegram: 'tgMessageId', discord: 'dcMessageId' };

// Publish-evidence id fields, mirroring the engine's ALL_PLATFORM_ID_FIELDS
// (lib/plans.mjs PLATFORM_ID_FIELDS, kept as a small local copy so the browser
// bundle never imports the server-only lib module). Drives the ONE delete
// confirm: a post carrying any of these (or status 'posted') gets the stronger
// force wording and sends force:true - the server would refuse without it.
const EVIDENCE_ID_FIELDS = [
  'fbPostId', 'fbReelId', 'igMediaId', 'liPostId', 'ytVideoId', 'xPostId',
  'tgMessageId', 'dcMessageId', 'redditPostId', 'pinId', 'tiktokVideoId',
  'mastodonStatusId', 'mastodonScheduledId', 'wordpressPostId', 'ghostPostId',
  'nostrEventId', 'gbpPostId', 'blueskyPostId',
];

function Section({ title, children }) {
  return (
    <section className="space-y-1.5">
      <h3 className={EYEBROW}>{title}</h3>
      {children}
    </section>
  );
}

// US-MEDIA-UP: swap an open post's media in place - upload, drop, or pick a library
// file - via the SAME VideoPicker the editor uses. The asset fetch lives here (not
// in PostDetail) so it runs ONLY when a single-media editable post actually renders
// this control; `onChange` receives the picked `${dir}/${file}` ref (or '' to clear).
function ChangeMediaField({ post, onChange }) {
  const t = useT();
  const { data: assetsData } = useAssets(true);
  const dir = assetsData?.dir || '';
  return (
    <Section title={t('postDetail.section.media')}>
      <div className={`space-y-1.5 rounded-xl p-2.5 ${INNER_SURFACE}`}>
        <VideoPicker
          assets={assetsData?.assets || []}
          assetsDir={dir}
          value={post.media.file ? `${dir}/${post.media.file}` : ''}
          onChange={onChange}
        />
        <p className="text-[10px] text-zinc-600 dark:text-zinc-400">{t('postDetail.media.hint')}</p>
      </div>
    </Section>
  );
}

// ONE editable content field in the detail dialog, driven by the shared
// field-relevance model. `label` names it; the optional platform-icon row shows
// which targeted networks the field feeds (only where it diverges from "all of
// them"), and the optional hint carries the override note (X/Mastodon/Nostr).
// Read-only (a posted post) collapses to a plain paragraph. Long content wraps
// (break-words) so a URL-heavy field never forces the dialog to scroll sideways.
// P8: one link in a post text, as a compact chip: its domain and path, the full URL on hover or
// a tap (PinTip). Never focusable on its own: the field around it is the keyboard stop, and a
// keyboard user who lands there gets the raw text (the whole URL) to edit.
function LinkChip({ url, label }) {
  return (
    <PinTip label={url}>
      <button
        type="button"
        tabIndex={-1}
        data-link-chip={url}
        onClick={(e) => e.stopPropagation()}
        className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md bg-brand/10 px-1.5 py-px align-baseline text-[13px] font-semibold text-brand ring-1 ring-brand/20 transition hover:bg-brand/15 dark:bg-brand-light/10 dark:text-brand-light dark:ring-brand-light/25"
      >
        <Link2 size={11} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </button>
    </PinTip>
  );
}

function withLinkChips(text) {
  return splitLinks(text).map((part, i) => (part.type === 'link'
    ? <LinkChip key={i} url={part.url} label={part.label} />
    : part.value));
}

function ContentField({ label, platforms, showIcons, hint, kind, mono, value, onChange, editable, placeholder }) {
  // Size from content, not just newlines: a long single-paragraph caption wraps,
  // so estimate wrapped lines (~52 chars/row, matching the ~55-char left column)
  // and take the max with the newline count - min 3 rows, capped so a whole
  // article body cannot swallow the dialog.
  const text = String(value || '');
  const rows = kind === 'textarea'
    ? Math.min(mono ? 18 : 14, Math.max(3, text.split('\n').length + 1, Math.ceil(text.length / 52)))
    : undefined;
  // P8: a text with links reads with chips until the owner clicks (or tabs) in; then the raw
  // text is edited as ever, and leaving the field shows the chips again.
  const [editing, setEditing] = useState(false);
  const chips = kind === 'textarea' && !mono && splitLinks(text).some((p) => p.type === 'link');
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={EYEBROW}>{label}</span>
        {showIcons && platforms.length ? <PlatformIcons platforms={platforms} size={12} /> : null}
        {hint ? <span className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">{hint}</span> : null}
      </div>
      {editable ? (
        kind === 'textarea' ? (
          chips && !editing ? (
            <div
              role="textbox"
              aria-multiline="true"
              aria-label={label}
              tabIndex={0}
              data-link-chips=""
              onFocus={(e) => { if (e.target === e.currentTarget) setEditing(true); }}
              onClick={() => setEditing(true)}
              className={`w-full cursor-text whitespace-pre-wrap break-words leading-relaxed ${FIELD_MULTILINE}`}
              style={{ minHeight: `${rows * 1.625 + 1}rem` }}
            >
              {withLinkChips(text)}
            </div>
          ) : (
            <textarea
              value={value}
              onChange={(e) => onChange(e.target.value)}
              aria-label={label}
              placeholder={placeholder}
              rows={rows}
              // Opened from the chip view: take the focus, caret at the end.
              autoFocus={chips && editing}
              onFocus={(e) => { if (chips) { const n = e.target.value.length; e.target.setSelectionRange(n, n); } }}
              onBlur={() => setEditing(false)}
              className={`w-full resize-y break-words leading-relaxed scrollbar-soft ${mono ? 'font-mono ' : ''}${FIELD_MULTILINE}`}
            />
          )
        ) : (
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-label={label}
            placeholder={placeholder}
            className={`${FIELD} w-full`}
          />
        )
      ) : (
        <p className={`whitespace-pre-wrap break-words rounded-xl p-3 text-sm leading-relaxed ${INNER_SURFACE} ${value ? '' : 'text-zinc-600 dark:text-zinc-400'}`}>
          {value ? (kind === 'textarea' && !mono ? withLinkChips(value) : value) : placeholder}
        </p>
      )}
    </div>
  );
}

// A one-line human summary of the GBP local-post intent for the read-only Details
// row (topic + optional CTA), reusing the Composer's gbp label keys.
function gbpSummary(gbp, t) {
  if (!gbp) return '';
  const parts = [t(`composer.gbp.topic.${gbp.topic || 'standard'}`)];
  const ctaKey = { BOOK: 'book', ORDER: 'order', SHOP: 'shop', LEARN_MORE: 'learnMore', SIGN_UP: 'signUp', CALL: 'call' }[gbp.ctaType];
  if (ctaKey) parts.push(t(`composer.gbp.cta.${ctaKey}`));
  return parts.join(' · ');
}

// Spec 01: a known preset (all/free/paid) reuses the SAME labels the Composer's
// Select shows, so authoring and review never say two different things for one
// value; an advanced raw NQL filter (e.g. "label:vip") is shown verbatim.
function emailSegmentSummary(segment, t) {
  return ['all', 'free', 'paid'].includes(segment) ? t(`composer.field.emailSegment.${segment}`) : segment;
}

// Spec 14: a one-line human summary of the Telegram CTA (button count + any
// non-default preview/format flag) for the read-only Details row.
function tgCtaSummary(cta, t) {
  const parts = [];
  if (cta.buttons?.length) parts.push(t('postDetail.field.tgCtaButtons', { count: cta.buttons.length }));
  // Only the non-default state is worth a review chip: preview OFF (the default
  // is on), and HTML format (the default is plain). The label must state the
  // ACTUAL state - "Link preview off", never the composer's "Show link preview".
  if (cta.linkPreview === false) parts.push(t('postDetail.field.tgCtaPreviewOff'));
  if (cta.format === 'html') parts.push(t('composer.tgcta.format.html'));
  return parts.join(' · ');
}

// Spec 14: a one-line human summary of the Discord embed (title, else the
// description, else the url - whichever is authored) for the read-only Details row.
function dcEmbedSummary(embed) {
  return embed.title || embed.description || embed.url || '';
}

// Spec 25: a one-line human summary of the TikTok interaction/disclosure flags
// (which toggles are ON + the cover timestamp, if set) for the read-only Details row.
const TT_INTERACTION_SUMMARY_KEYS = ['disableComment', 'disableDuet', 'disableStitch', 'aiGenerated', 'brandedContent', 'brandOrganic'];
function ttInteractionSummary(interaction, t) {
  const parts = TT_INTERACTION_SUMMARY_KEYS.filter((k) => interaction[k] === true).map((k) => t(`composer.tiktok.${k}`));
  if (Number.isInteger(interaction.coverTimestampMs)) parts.push(t('postDetail.field.ttCoverTimestamp', { ms: interaction.coverTimestampMs }));
  return parts.join(' · ');
}

// Spec 25: the read-only label for X's reply_settings enum, reusing the SAME
// option labels the Composer's select shows (mirrors emailSegmentSummary).
function xReplySettingsSummary(value, t) {
  return t(`composer.field.xReplySettings.${value}`);
}

// Spec 10: a one-line human recap of the native poll (the options joined + the
// duration) for the read-only Details row. A preset duration reuses the Composer's
// own duration label; any other value falls back to "<n> min".
function pollSummary(poll, t) {
  const options = Array.isArray(poll.options) ? poll.options.filter((o) => String(o || '').trim()) : [];
  const key = pollDurationKey(poll.durationMinutes);
  const duration = key ? t(`composer.poll.duration.${key}`) : t('postDetail.poll.minutes', { count: poll.durationMinutes });
  const parts = [];
  if (options.length) parts.push(options.join(' · '));
  parts.push(`${t('postDetail.poll.duration')}: ${duration}`);
  if (poll.multiple) parts.push(t('composer.poll.multiple'));
  return parts.join(' — ');
}

// One human-readable line per authored story sticker ("Poll: which one? - A / B").
// Reuses the Composer's per-kind labels; feeds the posted-state add-by-hand
// checklist below (the engine publishes no sticker parameters, so once the story
// is live these are the operator's manual to-do list in the Instagram app).
function stickerSummary(s, t) {
  const label = t(`composer.sticker.${s.kind}.label`);
  const detail = s.kind === 'poll' ? [s.question, (s.options || []).filter(Boolean).join(' / ')].filter(Boolean).join(' · ')
    : s.kind === 'question' ? s.prompt
    : s.kind === 'link' ? (s.label ? `${s.label} (${s.url || ''})` : s.url)
    : s.kind === 'mention' ? (s.handle ? `@${String(s.handle).replace(/^@/, '')}` : '')
    : s.kind === 'location' ? s.name
    : s.kind === 'hashtag' ? (s.tag ? `#${String(s.tag).replace(/^#/, '')}` : '')
    : s.kind === 'music' ? [s.title, s.artist].filter(Boolean).join(' · ')
    : '';
  return detail ? `${label}: ${detail}` : label;
}

// YouTube's assignable standard video categories (issue #39), named via youtube.category.<id>.
const YOUTUBE_CATEGORY_IDS = new Set(['1', '2', '10', '15', '17', '19', '20', '22', '23', '24', '25', '26', '27', '28', '29']);

// The read-only "Details" block: relevant-but-not-primary fields (supporting URLs,
// the newsletter flag, and the structured GBP / story-sticker / hashtag intent),
// each shown ONLY when it carries content - so an operator sees the full picture of
// what will publish without the field ever standing empty. Deep edits happen in the
// Composer (the Edit button); this is review signage, not a second author form.
function PostExtras({ post, extras, t }) {
  const rows = [];
  for (const { key } of extras) {
    if (key === 'link' && post.link) rows.push({ key, label: t('postDetail.field.link'), value: post.link, url: true });
    else if (key === 'image' && post.image) rows.push({ key, label: t('postDetail.field.image'), value: post.image, url: true });
    // Specs 17+39: the public media URL the URL-only lanes (pinterest, instagram
    // feed image) fetch at publish time. Review-only here; authored in the Composer.
    else if (key === 'imageUrl' && post.imageUrl) rows.push({ key, label: t('postDetail.field.imageUrl'), value: post.imageUrl, url: true });
    else if (key === 'redditUrl' && post.redditUrl) rows.push({ key, label: t('postDetail.field.redditUrl'), value: post.redditUrl, url: true });
    // Spec 16: one flair chip - the human-readable text where set, else the template id.
    else if (key === 'redditFlairId' && post.redditFlairId) rows.push({ key, label: t('postDetail.field.redditFlair'), value: post.redditFlairText || post.redditFlairId });
    // Spec 36: the per-post subreddit target, shown as r/<sub> only when set (reuses the
    // Composer label - no new i18n key). A no-subreddit post shows no row (byte-identical).
    else if (key === 'redditSubreddit' && post.redditSubreddit) rows.push({ key, label: t('composer.field.redditSubreddit'), value: `r/${String(post.redditSubreddit).replace(/^\/?r\//, '')}` });
    // Spec 37: mark ORGANIC only when explicitly set (isPromo === false). A promo/unset
    // post shows no row - byte-identical to before (absence = promo, the default).
    else if (key === 'isPromo' && post.isPromo === false) rows.push({ key, label: t('postDetail.field.isPromo'), check: true });
    // Spec 17: the Pinterest board-section target, shown only when set (a no-section
    // post shows no row - byte-identical to before this spec).
    else if (key === 'pinBoardSection' && post.pinBoardSection) rows.push({ key, label: t('postDetail.field.pinBoardSection'), value: post.pinBoardSection });
    else if (key === 'canonicalUrl' && post.canonicalUrl) rows.push({ key, label: t('postDetail.field.canonicalUrl'), value: post.canonicalUrl, url: true });
    else if (key === 'blogSlug' && post.blogSlug) rows.push({ key, label: t('postDetail.field.blogSlug'), value: post.blogSlug });
    else if (key === 'hashtags' && Array.isArray(post.hashtags) && post.hashtags.length) rows.push({ key, label: t('postDetail.field.hashtags'), value: post.hashtags.join(' ') });
    else if (key === 'gbp' && post.gbp) rows.push({ key, label: t('postDetail.field.gbp'), value: gbpSummary(post.gbp, t) });
    // Story stickers: before publish, the compact count summary. Once POSTED, the
    // row becomes the add-by-hand checklist (sticker honesty): the engine sends no
    // sticker parameters, so the live story has none of these until the operator
    // adds them in the Instagram app - list exactly what to add.
    else if (key === 'interactiveStory' && post.interactiveStory?.stickers?.length) {
      const stickers = post.interactiveStory.stickers.filter(Boolean);
      if (post.status === 'posted' || post.derivedState === 'posted') {
        rows.push({ key, label: t('postDetail.field.interactiveStory'), lines: stickers.map((s) => stickerSummary(s, t)), hint: t('postDetail.stickers.addByHand') });
      } else {
        rows.push({ key, label: t('postDetail.field.interactiveStory'), value: t('postDetail.field.stickerCount', { count: stickers.length }) });
      }
    }
    else if (key === 'ghostEmail' && post.ghostEmail === true) rows.push({ key, label: t('postDetail.field.ghostEmail'), check: true });
    else if (key === 'newsletter' && post.newsletter) rows.push({ key, label: t('postDetail.field.newsletter'), value: post.newsletter });
    else if (key === 'emailSegment' && post.emailSegment) rows.push({ key, label: t('postDetail.field.emailSegment'), value: emailSegmentSummary(post.emailSegment, t) });
    else if (key === 'emailOnly' && post.emailOnly === true) rows.push({ key, label: t('postDetail.field.emailOnly'), check: true });
    else if (key === 'publishAsDraft' && post.publishAsDraft === true) rows.push({ key, label: t('postDetail.field.publishAsDraft'), check: true });
    // Issue #39: YouTube's category by its human name (an id outside the assignable
    // set shows as-is), and the altered/synthetic-content disclosure, each only when set.
    else if (key === 'youtubeCategoryId' && post.youtubeCategoryId) rows.push({ key, label: t('postDetail.field.youtubeCategory'), value: YOUTUBE_CATEGORY_IDS.has(String(post.youtubeCategoryId)) ? t(`youtube.category.${post.youtubeCategoryId}`) : String(post.youtubeCategoryId) });
    else if (key === 'madeForKids' && post.madeForKids === true) rows.push({ key, label: t('postDetail.field.madeForKids'), check: true });
    else if (key === 'containsSyntheticMedia' && post.containsSyntheticMedia === true) rows.push({ key, label: t('postDetail.field.containsSyntheticMedia'), check: true });
    // The post's own language, only when set (unset = the brand's content language, no row).
    else if (key === 'language' && post.language) rows.push({ key, label: t('postDetail.field.language'), value: String(post.language) });
    // LinkedIn author target: show a review row only for the non-default 'member' (personal
    // profile). An organization/unset post shows no row - byte-identical to before.
    else if (key === 'liAuthor' && post.liAuthor === 'member') rows.push({ key, label: t('postDetail.field.liAuthor'), value: t('postDetail.field.liAuthorMember') });
    else if (key === 'tgCta' && post.tgCta) rows.push({ key, label: t('postDetail.field.tgCta'), value: tgCtaSummary(post.tgCta, t) });
    else if (key === 'dcEmbed' && post.dcEmbed) rows.push({ key, label: t('postDetail.field.dcEmbed'), value: dcEmbedSummary(post.dcEmbed) });
    else if (key === 'ttInteraction' && post.ttInteraction) rows.push({ key, label: t('postDetail.field.ttInteraction'), value: ttInteractionSummary(post.ttInteraction, t) });
    else if (key === 'xReplySettings' && post.xReplySettings) rows.push({ key, label: t('postDetail.field.xReplySettings'), value: xReplySettingsSummary(post.xReplySettings, t) });
    else if (key === 'poll' && post.poll) rows.push({ key, label: t('postDetail.field.poll'), value: pollSummary(post.poll, t) });
  }
  if (!rows.length) return null;
  return (
    <Section title={t('postDetail.section.details')}>
      <dl className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.key} className={`flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-xl px-3 py-2 ${INNER_SURFACE}`}>
            <dt className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">{r.label}</dt>
            <dd className="min-w-0 flex-1 text-xs text-zinc-600 dark:text-zinc-300">
              {r.check ? (
                <CheckCircle2 size={13} className={STATUS_INK.ok} aria-hidden="true" />
              ) : r.lines ? (
                <div className="space-y-0.5">
                  <ul className="list-disc space-y-0.5 pl-4">
                    {r.lines.map((line, i) => <li key={i} className="break-words">{line}</li>)}
                  </ul>
                  {r.hint ? <p className="text-[11px] text-zinc-600 dark:text-zinc-400">{r.hint}</p> : null}
                </div>
              ) : (
                <span className="break-all">{r.value}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

// Tier semantics (finding #44): `done` (emerald) is reserved for an artifact
// that is permanently published on the platform (fbReelId / igMediaId /
// liPostId). A natively-scheduled future object (FB scheduled post fbPostId,
// YouTube private+publishAt video ytVideoId) is `warn` (amber): it lives on the
// platform but is not yet live. A cancel DELETES it, and so does a reschedule except
// on YouTube, where a new time moves the same video.
function platformState(post, platform, t) {
  const { ids } = post;
  // What the network holds is not what is approved (lib/native-held.mjs).
  const held = post.nativeOpen?.find((o) => o.platform === platform);
  if (held) {
    const key = held.state === 'parked' && held.error ? 'parkedOpen' : held.state;
    const say = (part) => t(`postDetail.platform.${part}.${key}`, { platform: PLATFORM_META[platform]?.label || platform });
    return { text: say('heldState'), tier: held.state === 'published' ? 'done' : 'warn', note: say('heldNote') };
  }
  // The answer got lost (components/BlueskyPost.jsx MaybeOut says what to do).
  if (['linkedin', 'bluesky'].includes(platform) && post.publishHold?.lane === platform && post.publishHold.code === 'publish_unconfirmed') return { text: t('net.maybe.state'), tier: 'warn' };
  const nativeWarn = t('postDetail.platform.nativeWarn');
  if (platform === 'facebook') {
    if (ids.fbReelId) return { text: t('postDetail.platform.publishedReel', { id: ids.fbReelId }), tier: 'done' };
    if (ids.fbPostId) return { text: t('postDetail.platform.scheduledNatively', { id: ids.fbPostId }), tier: 'warn', warn: nativeWarn };
  }
  if (platform === 'instagram' && ids.igMediaId) return { text: t('postDetail.platform.published', { id: ids.igMediaId }), tier: 'done' };
  if (platform === 'linkedin' && ids.liPostId) return { text: t('postDetail.platform.published', { id: ids.liPostId }), tier: 'done' };
  if (platform === 'x' && ids.xPostId) return { text: t('postDetail.platform.published', { id: ids.xPostId }), tier: 'done' };
  if (platform === 'youtube' && ids.ytVideoId) return { text: t('postDetail.platform.scheduledNatively', { id: ids.ytVideoId }), tier: 'warn', warn: t('postDetail.platform.nativeWarnYoutube') };
  if (platform === 'telegram' && ids.tgMessageId) return { text: t('postDetail.platform.published', { id: ids.tgMessageId }), tier: 'done' };
  if (platform === 'discord' && ids.dcMessageId) return { text: t('postDetail.platform.published', { id: ids.dcMessageId }), tier: 'done' };
  if (platform === 'reddit' && ids.redditPostId) return { text: t('postDetail.platform.published', { id: ids.redditPostId }), tier: 'done' };
  if (platform === 'pinterest' && ids.pinId) return { text: t('postDetail.platform.published', { id: ids.pinId }), tier: 'done' };
  if (platform === 'tiktok' && ids.tiktokVideoId) return { text: t('postDetail.platform.published', { id: ids.tiktokVideoId }), tier: 'done' };
  if (platform === 'mastodon' && ids.mastodonStatusId) return { text: t('postDetail.platform.published', { id: ids.mastodonStatusId }), tier: 'done' };
  if (platform === 'wordpress' && ids.wordpressPostId) return { text: t('postDetail.platform.published', { id: ids.wordpressPostId }), tier: 'done' };
  if (platform === 'ghost' && ids.ghostPostId) return { text: t('postDetail.platform.published', { id: ids.ghostPostId }), tier: 'done' };
  if (platform === 'nostr' && ids.nostrEventId) return { text: t('postDetail.platform.published', { id: ids.nostrEventId }), tier: 'done' };
  if (platform === 'bluesky' && ids.blueskyPostId) return { text: t('postDetail.platform.publishedSr'), tier: 'done' };
  if (platform === 'gbp' && ids.gbpPostId) return { text: t('postDetail.platform.published', { id: ids.gbpPostId }), tier: 'done' };
  return { text: t('postDetail.platform.pending'), tier: 'pending' };
}

// The verify read-back result for one platform (post.verify, written by
// lib/verify.mjs): { tone, label, permalink } or null when this platform was
// never read back. Maps the per-platform engine `state` to an honest label.
function platformVerify(post, platform, t) {
  const v = post.verify?.platforms?.[platform];
  if (!v) return null;
  if (v.live) return { tone: 'ok', label: t('postDetail.verify.live'), permalink: v.permalink || null };
  if (v.state === 'scheduled') return { tone: 'warn', label: t('postDetail.verify.scheduled'), permalink: v.permalink || null };
  if (v.state === 'private-overdue') return { tone: 'err', label: t('postDetail.verify.privateOverdue'), permalink: null };
  if (v.state === 'missing') return { tone: 'err', label: t('postDetail.verify.missing'), permalink: null };
  return { tone: 'warn', label: t('postDetail.verify.notConfirmed'), permalink: v.permalink || null };
}

// Spec 51 (D2): the per-platform signed-receipt glyph. STATIC - it renders purely
// from post.receipt[platform] (from plan_get, no extra call) and, when a verify_post
// result is already on screen, overlays that platform's provenance. No standing
// chip, no "Check receipt" action. Icon + text tooltip, never colour-only.
export function ReceiptGlyph({ receipt, provenance }) {
  const t = useT();
  if (!receipt) return null;
  const prov = provenance?.provenance || null; // overlay from a verify_post result, if run
  if (prov === 'none') return null;
  let tone = 'ok';
  let label = t('postDetail.receipt.tooltip', { kid: receipt.kid || '' });
  if (prov === 'verified') { tone = 'ok'; label = t('postDetail.receipt.verified'); }
  else if (prov === 'content-changed') { tone = 'warn'; label = t('postDetail.receipt.contentChanged'); }
  else if (prov === 'invalid') { tone = 'err'; label = t('postDetail.receipt.invalid'); }
  const Icon = tone === 'err' ? ShieldX : tone === 'warn' ? ShieldAlert : ShieldCheck;
  // Same inline-Tailwind tone idiom as the verify row two lines below (and
  // Activity.jsx) - never a bespoke class with no CSS backing it.
  const toneCls = STATUS_INK[tone] || STATUS_INK.ok;
  return (
    <span title={label} aria-label={label}>
      <Icon size={13} className={toneCls} aria-hidden="true" />
    </span>
  );
}

const ACTION_BTN = 'flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-bold transition disabled:opacity-50';

// The Composer's form-field surface, mirrored for the quick-edit controls so the
// modal's format select + schedule trigger read as the same field family.

// Honest per-platform cover reality (mirrors covers.mjs applicability /
// PLATFORM-MATRIX.md) - never imply a cover reaches a platform it cannot.
function coverChips(post, t) {
  const chips = [];
  const source = post.cover?.source;
  for (const p of post.platforms) {
    if (p === 'facebook') chips.push({ p, ok: true, text: t('postDetail.cover.chip.fb') });
    else if (p === 'instagram') {
      if (post.type === 'story') chips.push({ p, ok: false, text: t('postDetail.cover.chip.igStory') });
      else if (source === 'url') chips.push({ p, ok: true, text: t('postDetail.cover.chip.igUrl') });
      else if (source === 'file') chips.push({ p, ok: false, text: t('postDetail.cover.chip.igFile') });
      else if (source === 'frame') chips.push({ p, ok: true, text: t('postDetail.cover.chip.igFrame') });
      // No explicit cover: the engine publishes frame 0, where the render
      // pipeline bakes the title card (meta-social container default).
      else chips.push({ p, ok: true, text: t('postDetail.cover.chip.igFrame0') });
    } else if (p === 'youtube') chips.push({ p, ok: true, text: t('postDetail.cover.chip.yt') });
    else if (p === 'linkedin') chips.push({ p, ok: true, text: t('postDetail.cover.chip.li') });
    else if (p === 'x') chips.push({ p, ok: false, text: t('postDetail.cover.chip.x') });
  }
  return chips;
}

// The missing-post guard lives in this thin wrapper, NOT inside the body. It used to
// sit mid-body as `if (!post) return null`, which meant every hook after it (useConfig
// for the review config, ~370 lines down) was skipped on a null post: a conditional
// hook call, so React's hook order was not stable across renders (react-hooks/
// rules-of-hooks). Guarding here keeps the body's hooks unconditional and in one fixed
// order, and it makes the null case actually reach its `return null` instead of
// throwing on the first `post.` read.
// A failed action's alert, the Setup anatomy: the plain sentence ({ text, raw } from
// humanizeAction) is the alert, and the raw server or engine line rides the house "?"
// beside it, never inline and never inside the alert.
export default function PostDetail(props) {
  if (!props.post) return null;
  return <PostDetailBody {...props} />;
}

function PostDetailBody({ post, posts = [], triage = null, triageIndex = -1, posting, onClose, onEdit, onDuplicate, onNavigate, onOpenPost }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: accounts } = useAccounts();
  // Which of this post's lanes pendpost cannot publish to. Free: the ['pendpost-health']
  // query is already in flight app-wide (App.jsx, Freigaben.jsx, Setup.jsx all hold it) and
  // react-query dedupes by key, so this is a read of a cache the modal simply never looked at.
  const { data: health } = usePendpostHealth(true);
  // The setup THIS post is judged by: its own project's (lib/setupByClient.js). A post opened
  // from All-projects mode carries its clientId, so its lanes are checked against that
  // project's connections from the first frame, never against whichever project the cache
  // held a moment ago (App re-scopes the active project on open, and the bare health cache
  // still holds the previous project's setup until its refetch lands).
  const postSetup = usePostSetup(post, { fetch: true, activeSetup: health?.setup });
  const offlineLanes = unconnectedLanes(post, postSetup);
  // The failure this post is failing with NOW (format.js liveFailure): a stale
  // post.lastFailure on a rescheduled, healthy post drives no banner, verb or halt link.
  const failure = liveFailure(post);
  // A failure pendpost rides out with a retry time (YouTube's daily upload limit: one try a day,
  // lib/publish-hold.mjs publishRetry) is not 'publish-failed', so liveFailure is null; the detail
  // still says what happened and when it tries again (the wait banner).
  const waitAt = !failure && post.lastFailure ? retryAtOf(post) : null;
  const waitFailure = waitAt ? post.lastFailure : null;
  // The agent's first look at the failure in view (lib/agentDiagnose.js, owner's pick 12.12.2026).
  const { data: diagnoseData } = useAgentDiagnoses({ clientId: post.clientId || null, enabled: Boolean(failure || waitFailure) });
  const diagnosis = (failure || waitFailure)
    ? diagnosisFor(diagnoseData, { campaign: post.campaign, postId: post.id, clientId: post.clientId || null, failure: failure || waitFailure, fallback: post.agentDiagnosis || null })
    : null;
  const agentAnswered = diagnosisState(diagnosis) === 'done';
  // The machine pendpost runs on, for "this Mac was offline" (the build-status cache, no fetch).
  const { data: hostHealth } = useQuery({ queryKey: ['health'], enabled: false });
  // Riding out YouTube's daily upload limit: approved, not uploaded yet (the pill and the banner
  // say so, owner's pick 12.12.2026).
  const waitUpload = Boolean(waitFailure) && failureKey({ message: waitFailure.message, code: waitFailure.code }) === 'failure.uploadLimit';
  // A HELD post the upload limit stopped: nothing retries it, so the banner says it once and
  // names the reset time (24 hours after the refusal, lib/publish-hold.mjs UPLOAD_LIMIT_RETRY_MS).
  const heldUploadLimit = Boolean(failure && post.publishHold) && failureKey({ message: failure.message, code: failure.code }) === 'failure.uploadLimit';
  const heldResetAt = heldUploadLimit && failure.at ? new Date(Date.parse(failure.at) + 86_400_000).toISOString() : null;
  // A slot still ahead: a retry uploads now and the platform publishes at the slot. The engine
  // also releases such an upload-limit hold itself once the limit resets (uploadLimitHoldExpired).
  const slotMs = Date.parse(post.scheduledAt || '');
  const heldSlotAhead = Boolean(post.publishHold) && slotMs > Date.now();
  const heldReleases = heldSlotAhead && heldResetAt !== null && slotMs > Date.parse(heldResetAt);
  // dim-3 M5: the after-publish home shows THIS post's stored metric chips beside
  // its verify chips (the ['insights'] query is already held by the Insights panel,
  // react-query dedupes by key - no extra fetch). A per-platform map of the stored
  // rows for this exact post; the metric label resolver is the SAME one the panel
  // uses (makeMetricLabel), so the chips read identically.
  const { data: insightsData } = useInsights(true);
  const metricLabel = makeMetricLabel(t, insightsData?.metricLabels || {});
  const metricsByPlatform = useMemo(() => {
    const map = {};
    for (const it of insightsData?.items || []) {
      if (it.campaign === post.campaign && it.postId === post.id) map[it.platform] = it;
    }
    return map;
  }, [insightsData, post.campaign, post.id]);
  // The account a lane publishes to, as a short label for the delivery rows. The
  // platform-confirmed account from the verify read-back beats the configured one:
  // after a publish, where the media ACTUALLY lives is the fact worth showing. Returns
  // null when nothing is known, so the row stays silent rather than guessing.
  const laneAccount = (platform) => {
    const confirmed = post.verify?.platforms?.[platform]?.account;
    if (confirmed) return `@${String(confirmed).replace(/^@/, '')}`;
    const dest = destinationFor(platform, accounts);
    if (!dest) return null;
    return dest.handle || (dest.id ? shortId(dest.id) : null);
  };

  // The inline flair picker's read (spec 16's tool, the Composer's states). Keyed to the
  // EFFECTIVE subreddit - the per-post target (spec 36) with the connection default
  // behind it - and enabled only while an editable reddit post is actually on screen.
  const redditTargeted = (post?.platforms || []).includes('reddit');
  const flairSubreddit = String(post?.redditSubreddit || accounts?.reddit?.subreddit || '').replace(/^\/?r\//, '').trim();
  const flairEnabled = Boolean(post) && redditTargeted && post?.derivedState !== 'posted' && Boolean(flairSubreddit);
  const { data: redditFlairsData, isLoading: redditFlairsLoading } = useRedditFlairs(flairSubreddit, flairEnabled);
  const redditFlairs = redditFlairsData?.ok ? redditFlairsData.items || [] : [];
  // ok:false AND a keyless mock both mean "couldn't read flairs" - the unavailable
  // affordance, never the empty state (which would claim a flair-less sub).
  const redditFlairsUnavailable = Boolean(redditFlairsData) && redditFlairsData.ok !== true;
  const flairSelectRef = useRef(null);
  // B2: read-only publish-readiness probes for the open post. enabled-gated and
  // keyed per campaign+postId; they surface advisory blocker rows below the
  // Platforms list. Never write, never auto-retry, never poke a lane.
  const { data: platformValidate } = usePlatformValidate(post?.campaign, post?.id, Boolean(post), post?.rev);
  // Spec 09: reddit/tiktok pre-submit rules (subreddit flair/title/type; TikTok
  // creator privacy/caption caps) - merged into the SAME PlatformBlockers panel.
  const { data: presubmitCheck } = usePresubmitCheck(post?.campaign, post?.id, Boolean(post), post?.rev);
  // CI-2: skip the probe entirely for a media-less type (text/poll/nostr-longform) -
  // there is no local media to spec-check, and the server 404s (media_missing) on
  // the happy path otherwise, which is just console noise, never a real advisory.
  const { data: validateMedia } = useValidateMedia(post?.campaign, post?.id, Boolean(post) && postNeedsMedia(post), post?.rev);
  const confirm = useConfirm();
  const prompt = usePrompt();
  const { activeClient } = useActiveClient();
  // Cloud-aware delivery: whether the always-on runtime fires this brand and which
  // lanes it covers, so the one delivery statement below tells the truth (and stays
  // silent until `resolved` rather than flashing a wrong "needs your Mac").
  const { cloudOn, cloudLanes, localOnlyTypes, resolved: cloudResolved } = useCloudDelivery();
  // B4: append a client-naming line to an irreversible/native-mutation confirm so
  // the owner always knows whose post/platform they are about to act on. Returns
  // the body unchanged when no client is active (never implies a wrong client).
  const withClientLine = (body) =>
    activeClient?.displayName ? `${body}\n\n${t('confirm.forClient', { client: activeClient.displayName })}` : body;
  const videoRef = useRef(null);
  const fileInputRef = useRef(null);
  const [error, setError] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  // Spec 51 (D2): the last verify_post response, held only long enough to overlay its
  // per-platform { signed, provenance } onto the static ReceiptGlyph row below - it is
  // result-shape only (never persisted to post.verify), so nothing else can source it.
  const [verifyResult, setVerifyResult] = useState(null);
  // The inbound-engagement (inbox) thread panel is opened from the ⋯ menu on a
  // posted, comment-capable post (spec 02, Pattern P6) - no new screen.
  const [showComments, setShowComments] = useState(false);
  // The "Add to playlist" picker is opened from the ⋯ menu on a published YouTube
  // post (spec 15, Pattern P3+P4+P9) - no new screen.
  const [showPlaylist, setShowPlaylist] = useState(false);
  // P7: the rare, empty fields wait behind one "More" control until asked for (per post).
  const [moreFields, setMoreFields] = useState(false);
  // The "Send zap" modal is opened from the ⋯ menu on a published nostr note (spec 20,
  // the MONEY path) - a lightweight amount+comment dialog, no new screen.
  const [showZap, setShowZap] = useState(false);
  // Mastodon "Pin to profile"/"Unpin" (spec 31): local-only busy/scope-blocked/
  // announce state for the ⋯ menu toggle (no confirm gate - non-destructive,
  // reversible). Reset alongside the other per-post state below whenever the
  // post identity/rev changes.
  const [mastodonPinBusy, setMastodonPinBusy] = useState(false);
  const [mastodonPinBlocked, setMastodonPinBlocked] = useState(false);
  const [mastodonPinAnnounce, setMastodonPinAnnounce] = useState('');
  // Hand-off two-step latch (copy -> "mark as posted"); see onHandOff below. Declared here,
  // with the other hooks, so it stays above the `if (!post) return null` early return - a
  // hook after a conditional return violates the rules of hooks.
  const [handedOff, setHandedOff] = useState(false);
  // A run the owner cannot see yet: after a publish click that failed, timed out or met a run
  // already in flight, the post is re-read every few seconds until a new attempt (or any write)
  // lands, so the banner never keeps showing the previous failure as if nothing happened.
  // (The plans query alone refetches every 30 s.)
  const attemptsLen = Array.isArray(post?.attempts) ? post.attempts.length : 0;
  const postMark = `${post?.rev ?? ''}|${attemptsLen}`;
  const [settleUntil, setSettleUntil] = useState(0);
  const settleBase = useRef(null);
  const watchSettle = (sec = 90) => {
    settleBase.current = postMark;
    setSettleUntil(Date.now() + sec * 1000);
  };
  useEffect(() => {
    if (!settleUntil) return undefined;
    if (postMark !== settleBase.current) { setSettleUntil(0); return undefined; }
    const id = setInterval(() => {
      if (Date.now() > settleUntil) setSettleUntil(0);
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    }, 4000);
    return () => clearInterval(id);
  }, [settleUntil, postMark, queryClient]);
  // in_flight: a publish run is already under way. Count down from its retryAfter, hold the
  // publish controls meanwhile, and end early once the run left a new attempt on this post.
  const [nowTick, setNowTick] = useState(() => Date.now());
  const inFlightUntil = error?.code === 'in_flight' ? error.until || 0 : 0;
  useEffect(() => {
    if (!inFlightUntil) return undefined;
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [inFlightUntil]);
  useEffect(() => {
    if (!inFlightUntil) return;
    if (nowTick >= inFlightUntil || (error?.mark && error.mark !== postMark)) {
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    }
  }, [nowTick, inFlightUntil, postMark, error, queryClient]);
  const inFlightLeft = inFlightUntil ? Math.max(0, Math.ceil((inFlightUntil - nowTick) / 1000)) : 0;
  // Platform-aware content model (lib/format.js): the ordered editable text fields
  // this post's platforms actually use + the read-only extras. The SAME model the
  // Composer gates its fields on, so authoring and review never drift.
  const { fields: contentFields, extras: contentExtras } = useMemo(() => fieldsForPost(post || {}), [post]);
  // Inline editing across EVERY relevant field (not just the caption): one draft
  // per field, re-seeded whenever the post identity or rev changes (triage nav, or
  // our own save bumping rev), so the dirty check is honest and Save only lights up
  // once a field actually differs. Keyed by field key, so a YouTube post edits its
  // title/description and an X post its tweet text - each the platform's primary.
  // Seeded from the post on mount (no first-render flash), then re-seeded whenever
  // the post identity or rev changes.
  const [drafts, setDrafts] = useState(() => {
    const seed = {};
    for (const f of contentFields) seed[f.key] = post?.[f.key] || '';
    return seed;
  });
  // Quick-edit drafts (single edit surface): format + platforms + schedule live
  // inline in the modal now, staged like the text drafts and written by the same
  // Save. The schedule half goes through the reschedule mutation (native-object
  // guards), the rest through the one rev-guarded PATCH.
  const [typeDraft, setTypeDraft] = useState(post?.type || 'reel');
  const [platformsDraft, setPlatformsDraft] = useState(post?.platforms || []);
  const [scheduleDraft, setScheduleDraft] = useState(post?.scheduledAt || null);
  // The reddit flair, staged like every other quick-edit field. { id, text } move
  // together because flair_text only rides an EDITABLE template (the Composer's rule).
  const [flairDraft, setFlairDraft] = useState({ id: post?.redditFlairId || '', text: post?.redditFlairText || '' });
  // Save shows only while something changed. A successful save clears dirty at once (rev
  // bump -> draft re-sync), so the button is held through its own saving + "Saved" dwell;
  // otherwise it would vanish mid-click and the owner would never see the confirmation.
  const [saveHeld, setSaveHeld] = useState(false);
  const saveHoldTimer = useRef(null);
  useEffect(() => () => clearTimeout(saveHoldTimer.current), []);
  // The same post in a new version (an agent, another tab, a publish): what he is typing stays,
  // other fields take the new value, and a field both changed waits for his choice below.
  const seeded = useRef(null); // { post, now } the drafts were last filled from
  const ownSave = useRef(null); // { post, sent, keys, rev } his own save, until its new version is here
  const [conflicts, setConflicts] = useState([]);
  useEffect(() => {
    const now = { type: post?.type || 'reel', platforms: post?.platforms || [], scheduledIso: post?.scheduledAt || null, flair: { id: post?.redditFlairId || '', text: post?.redditFlairText || '' } };
    for (const f of contentFields) now[f.key] = post?.[f.key] || '';
    const key = `${post?.campaign}:${post?.id}`;
    const before = seeded.current;
    // After his own save the answer is compared with what he sent: it may differ from it (prose
    // check, link tracking), and what he typed while the save ran is newer than both.
    const own = ownSave.current?.post === key ? ownSave.current : null;
    // The new version can be here before the save has answered: a field that holds what he sent is his.
    const mine = own && (own.rev === null || own.rev === post?.rev);
    const base = before && mine ? Object.fromEntries(Object.keys(now).map((k) => [k, own.rev || JSON.stringify(now[k]) === JSON.stringify(own.sent[k]) ? own.sent[k] : before.now[k]])) : before?.now;
    const merge = before?.post === key;
    const m = merge
      ? mergeKept(base, { ...drafts, type: typeDraft, platforms: platformsDraft, scheduledIso: scheduleDraft, flair: flairDraft }, now)
      : { values: now, conflicts: [] };
    // The version his own save made is no other person's change: what he typed since goes on from it.
    if (own?.rev && own.rev === post?.rev) m.conflicts = [];
    seeded.current = { post: key, now, rev: post?.rev };
    if (!own || own.rev) ownSave.current = null;
    const { type, platforms, scheduledIso, flair, ...texts } = m.values;
    setDrafts(texts);
    setTypeDraft(type);
    setPlatformsDraft(platforms);
    setScheduleDraft(scheduledIso);
    setFlairDraft(flair);
    // Only a text shows both versions; for the rest his choice stands in the field, as he set it.
    setConflicts((prev) => [...(merge ? prev.filter((c) => !m.conflicts.some((x) => x.key === c.key)) : []), ...m.conflicts.filter((c) => typeof texts[c.key] === 'string')]);
    if (!merge || own) setMoreFields(false);
    setMastodonPinBlocked(false);
    setMastodonPinAnnounce('');
    // PostDetail is never remounted between posts (goPrev/goNext swap the `post`
    // prop on the same instance, no `key` in App.jsx) - so a verify_post overlay
    // from the PRIOR post must be cleared here too, or it leaks onto the next
    // post's ReceiptGlyph row for a shared platform name.
    setVerifyResult(null);
    // Re-seed on identity/rev change only (rev bumps on every server write); the
    // field list is derived from the same post, so it is intentionally not a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post?.campaign, post?.id, post?.rev]);
  // Keyboard triage reads the live action bundle from a ref so the single global
  // listener never goes stale and is not re-bound on every post change.
  const kbRef = useRef(null);
  // Mirror the video playhead (rounded to the 0.1s the backend stores) so the
  // cover-frame button can show a live "X.Xs als Titelbild" counter. Listeners
  // attach to the shared videoRef so PostPreview stays generic.
  const [coverSec, setCoverSec] = useState(0);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return; // null on text posts / before the video mounts
    const sync = () => {
      const next = Math.round((v.currentTime || 0) * 10) / 10;
      setCoverSec((prev) => (prev === next ? prev : next));
    };
    sync(); // seed initial value (handles the 0.1s nudge)
    v.addEventListener('timeupdate', sync);
    v.addEventListener('seeked', sync);
    v.addEventListener('loadedmetadata', sync);
    return () => {
      v.removeEventListener('timeupdate', sync);
      v.removeEventListener('seeked', sync);
      v.removeEventListener('loadedmetadata', sync);
    };
  }, [post?.id, post?.media?.url]);

  // Keyboard triage (A=approve, R=reject, ←/→=prev/next). Esc stays owned by the
  // Modal's useSlideOver. Ignored while typing (reschedule picker, reject prompt,
  // any input) or while a Radix menu/picker owns the keys ([data-state="open"]).
  useEffect(() => {
    const onKey = (e) => {
      const b = kbRef.current;
      if (!b) return;
      const el = document.activeElement;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      if (document.querySelector('[data-state="open"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft') { if (b.prevPost) { e.preventDefault(); b.goPrev(); } }
      else if (e.key === 'ArrowRight') { if (b.nextPost) { e.preventDefault(); b.goNext(); } }
      else if (e.key === 'a' || e.key === 'A') { if (b.canApprove) { e.preventDefault(); b.act(b.onApprove); } }
      else if (e.key === 'r' || e.key === 'R') { if (b.canReject) { e.preventDefault(); b.act(b.onReject); } }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);


  const refresh = () => queryClient.invalidateQueries({ queryKey: ['plans'] });

  // Inline save across every dirty content field: reuses the same rev-guarded
  // updatePost the Composer uses (a stale edit is refused, never silently
  // clobbered) and sends only the changed fields in one PATCH. On success the
  // plans refetch bumps rev, re-syncing the drafts and clearing dirty (hiding
  // Save). caption sends its raw string (empty is valid); every other field
  // mirrors the Composer's `value || null` clear-semantics.
  const setDraft = (key, val) => setDrafts((d) => ({ ...d, [key]: val }));
  const dirtyFields = contentFields.filter((f) => (drafts[f.key] ?? '') !== (post[f.key] || ''));
  const ts = (v) => (v ? Date.parse(v) : null);
  const typeDirty = typeDraft !== post.type;
  const platformsDirty = platformsDraft.join(',') !== (post.platforms || []).join(',');
  const scheduleDirty = ts(scheduleDraft) !== ts(post.scheduledAt);
  const flairDirty = (flairDraft.id || '') !== (post.redditFlairId || '');
  const anyDirty = dirtyFields.length > 0 || typeDirty || platformsDirty || scheduleDirty || flairDirty;
  const saveFields = async () => {
    // The Composer's own guards, mirrored: never save a post with no platform,
    // and a reply-to must be another post's id (the X lane fail-closes on junk).
    if (platformsDirty && !platformsDraft.length) throw plainError(t('composer.error.noPlatform'));
    const xr = String(drafts.xReplyTo ?? '').trim();
    if (dirtyFields.some((f) => f.key === 'xReplyTo') && xr && (!/^[a-zA-Z0-9_-]+$/.test(xr) || xr === post.id)) {
      throw plainError(t('composer.error.xReplyToFormat'));
    }
    if (conflicts.length) throw plainError(t('kept.chooseFirst'));
    const patch = {};
    for (const f of dirtyFields) {
      const v = drafts[f.key] ?? '';
      patch[f.key] = f.key === 'caption' ? v : (v || null);
    }
    if (typeDirty) patch.type = typeDraft;
    if (platformsDirty) patch.platforms = platformsDraft;
    if (flairDirty) {
      patch.redditFlairId = flairDraft.id || null;
      patch.redditFlairText = flairDraft.text || null;
    }
    if (Object.keys(patch).length) {
      const own = { post: `${post.campaign}:${post.id}`, rev: null, sent: { ...drafts, type: typeDraft, platforms: platformsDraft, scheduledIso: post.scheduledAt || null, flair: flairDraft } }; // the time is saved on its own, below
      ownSave.current = own;
      try {
        const res = await updatePost(post.campaign, post.id, post.rev, patch);
        own.rev = res?.rev || null;
        if (!own.rev && ownSave.current === own) ownSave.current = null;
        if (own.rev && seeded.current?.post === own.post && seeded.current.rev === own.rev) {
          setConflicts((prev) => prev.filter((c) => !(c.key in patch)));
          if (ownSave.current === own) ownSave.current = null;
        }
      } catch (err) {
        if (ownSave.current === own) ownSave.current = null;
        if (err?.code !== 'stale_write') throw err;
        refresh(); // the new version comes in beside what he typed, so his next Save counts
        throw plainError(t('composer.error.staleWrite'));
      }
    }
    // Schedule goes through the reschedule mutation (NOT the PATCH) so the
    // native-object safety net applies (a natively-scheduled FB/YT post asks
    // for confirmation before its platform object is recreated).
    if (scheduleDirty) {
      const d = new Date(scheduleDraft);
      if (Number.isNaN(d.getTime())) throw plainError(t('postDetail.reschedule.invalidDate'));
      if (d.getTime() <= Date.now()) throw plainError(t('postDetail.reschedule.pastDate'));
      await withConfirm((confirm2) => reschedulePost(post.campaign, post.id, d.toISOString(), confirm2), 'reschedule.confirm.body');
    }
    await queryClient.invalidateQueries({ queryKey: ['plans'] });
  };
  const onSave = async () => {
    clearTimeout(saveHoldTimer.current);
    setSaveHeld(true);
    try {
      await saveFields();
    } finally {
      saveHoldTimer.current = setTimeout(() => setSaveHeld(false), ACTION_DWELL_MS);
    }
  };

  // X reply-chain context (xReplyTo): the sibling post this one threads under,
  // and any posts that thread under THIS one. Same-campaign only - the engine
  // resolves the reference within one plan and fail-closes when the parent is
  // gone (scripts/x-social.mjs), so a dangling reference means "held forever".
  const { parent: threadParent, replies: threadReplies } = deriveThread(post, posts);

  // Meta lane pause notice (finding #2): the owner-controlled kill switch
  // (accounts.meta.paused) stops every Meta write, so a FB/IG post will not
  // publish until the lane is resumed.
  const metaPaused = Boolean(accounts?.meta?.paused);
  const metaPauseReason = accounts?.meta?.pauseReason || null;
  const targetsMeta = (post.platforms || []).some((p) => p === 'facebook' || p === 'instagram');
  const showMetaPaused = targetsMeta && metaPaused;

  // needs_confirm (native platform mutation) escalates to an in-app confirm and
  // retries with confirm: true. Declining throws the user-cancel sentinel so the
  // ActionButton snaps back to idle without an error flash. Each onAction below
  // owns its own loading/success/error state via its ActionButton.
  // Every failure here becomes ONE alert shape, { text, raw }: a plain sentence, with the raw
  // server or engine line behind the "?" (ActionError). `guard` wraps each ActionButton's
  // action so the alert is built from the thrown error itself (ActionButton's onError only
  // hands over its message, or null when it had none, which used to leave no alert at all)
  // and rethrows so the button still flashes. `say` is for a sentence written here.
  const say = (text) => setError({ text, raw: null });
  // describeActionError (lib/actionError.js): the reason in the sentence itself, never a bare
  // "please try again". `action` names the click (publishNow, tryAgain, approve, ...) for the
  // sentence and the agent prompt. A publish click that did not land watches the post settle.
  const PUBLISH_ACTIONS = new Set(['publishNow', 'tryAgain']);
  const fail = (err, action = null, label = null) => {
    const d = describeActionError(err, t, { action, label });
    if (!d) return;
    if (d.code === 'in_flight') {
      d.until = Date.now() + d.retryAfter * 1000;
      d.mark = postMark;
      setNowTick(Date.now());
    }
    setError(d);
    if (d.code === 'in_flight' || d.code === 'timeout' || PUBLISH_ACTIONS.has(action)) watchSettle(d.retryAfter || 90);
  };
  const guard = (fn, action = null) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      fail(err, action);
      // A run in flight is not this button's failure: the countdown on it is the state, so it
      // snaps back to idle instead of flashing a generic "Error".
      if (err?.code === 'in_flight') throw { canceled: true };
      throw err;
    }
  };
  // `bodyKey` is the Studio's own sentence for the confirm: the engine's needs_confirm
  // message is an English line for agents ("pass confirm: true"), never dialog copy.
  const withConfirm = async (fn, bodyKey) => {
    setError(null);
    try {
      await fn(false);
    } catch (err) {
      if (err?.code === 'needs_confirm') {
        const ok = await confirm({ title: t('postDetail.confirm.title'), body: withClientLine(t(bodyKey)), confirmLabel: t('postDetail.confirm.continue'), danger: true });
        if (!ok) throw { canceled: true };
        await fn(true);
      } else {
        throw err;
      }
    }
    refresh();
  };

  // Approve and reject are DECISIONS: once taken, the dialog's job is done, so
  // both close it (mirroring onDelete) - the refreshed list carries the outcome.
  // Leaving the modal open once showed a stale snapshot that still offered
  // "publish now" on a post the scheduler had already fired.
  // P1: a post whose slot has passed asks first (late_choice): the Approve button gives way
  // to the inline choice (send now / next free slot); nothing is approved until one is picked.
  const [lateAsk, setLateAsk] = useState(null);
  useEffect(() => { setLateAsk(null); }, [post?.campaign, post?.id]);
  const onApprove = async (late) => {
    setError(null);
    let res;
    try {
      res = await (late ? approvePost(post.campaign, post.id, undefined, undefined, late) : approvePost(post.campaign, post.id));
    } catch (err) {
      if (!late && isLateChoice(err)) {
        setLateAsk(lateAskOf(err));
        throw { canceled: true };
      }
      throw err;
    }
    setLateAsk(null);
    showApproveNotice(res, t, { posts: [post] });
    refresh();
    onClose();
  };
  const onReject = async () => {
    setError(null);
    const note = await prompt({
      title: t('postDetail.reject.title'),
      body: t('postDetail.reject.body'),
      placeholder: t('postDetail.reject.placeholder'),
      multiline: true,
      rememberKey: 'approvals.reject',
    });
    if (note === null) throw { canceled: true };
    await rejectPost(post.campaign, post.id, note.trim() || undefined);
    refresh();
    onClose();
  };
  // "Delete always works": ONE confirm, then instant. The force question is
  // folded INTO the primary confirm (client-side evidence detection mirrors the
  // engine's gate), so the old confirm -> server refusal -> second confirm ->
  // retry dance is gone. After the confirm the post leaves the ['plans'] cache
  // optimistically and the dialog closes at once; the server answer lands as a
  // bottom-right toast - success quietly, failure with the message AND the post
  // rolled back into place. The engine cancels natively scheduled platform
  // objects itself now (lib/writes.mjs deletePost), so no unschedule ceremony.
  const onDelete = async () => {
    setError(null);
    const hasEvidence = post.status === 'posted' || EVIDENCE_ID_FIELDS.some((k) => post.ids?.[k]);
    // F7: dcEventId is NOT publish evidence (the guild event is a separate calendar
    // object), but deleting the row cancels that live event platform-side (the
    // engine's deleteSideHandoffs). The plain confirm must say so - one sentence,
    // same dialog. The force wording already carries its own cancel sentence.
    const cancelsEvent = !hasEvidence && Boolean(post.ids?.dcEventId);
    const baseBody = hasEvidence
      ? t('postDetail.delete.forceBody', { id: post.id })
      : cancelsEvent
        ? `${t('postDetail.delete.body', { id: post.id })}\n\n${t('postDetail.delete.eventWarn')}`
        : t('postDetail.delete.body', { id: post.id });
    // Thread guard: deleting a post other posts reply to (xReplyTo) strands
    // them - the X lane holds a child forever once its parent is gone.
    const deleteBody = threadReplies.length
      ? `${baseBody}\n\n${t('postDetail.delete.threadWarn', { count: threadReplies.length, ids: threadReplies.map((r) => r.id).join(', ') })}`
      : baseBody;
    const ok = await confirm({
      title: t('postDetail.delete.title'),
      body: withClientLine(deleteBody),
      confirmLabel: hasEvidence ? t('postDetail.delete.forceLabel') : t('postDetail.delete.confirmLabel'),
      danger: true,
      // Suppressible for a plain delete only: the evidence (force) wording, the
      // thread-strand warning and the event-cancel sentence must always be seen -
      // each names a real consequence.
      rememberKey: threadReplies.length || hasEvidence || cancelsEvent ? undefined : 'postDetail.delete',
    });
    if (!ok) throw { canceled: true };
    // Optimistic: the post leaves the plan NOW (useReschedule's snapshot/rollback
    // pattern) and the dialog closes with it - one motion, no waiting on the wire.
    const prev = queryClient.getQueryData(['plans']);
    queryClient.setQueryData(['plans'], (old) => patchPlanRemove(old, post.campaign, post.id));
    onClose();
    try {
      if (hasEvidence) await deletePost(post.campaign, post.id, true);
      else await deletePost(post.campaign, post.id);
      showToast({ kind: 'success', text: t('postDetail.delete.toastSuccess') });
    } catch (err) {
      // Rollback: the post reappears where it was, and the toast says so in one plain
      // sentence. F3: the KNOWN refusal maps by its stable code - engine_failure here
      // means the platform-side cancel failed. The engine's own words ride the "?" only.
      queryClient.setQueryData(['plans'], prev);
      const alert = err?.code === 'engine_failure'
        ? { text: t('postDetail.delete.toastError.cancelFailed'), raw: err?.message || null }
        : humanizeAction(err, t, { fallbackKey: 'postDetail.delete.toastError' });
      // The { text, raw } shape: AppToast announces the sentence and puts the "?" outside the alert.
      showToast({ kind: 'error', text: alert });
    } finally {
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    }
  };
  const onPark = () => withConfirm((confirm2) => unschedulePost(post.campaign, post.id, confirm2), 'postDetail.park.confirmBody');
  // One dialog (not two): the link prompt IS the confirmation - its body explains
  // the post leaves the queue and nothing is published. null = cancel (snaps the
  // button back to idle), empty string = mark with no link.
  const onMarkPosted = async (lane) => {
    setError(null);
    // R5/G4/L4: on a MIXED multi-lane post, mark ONLY the named lane so the post
    // keeps owing its still-open siblings (whole-post mark below closes all lanes,
    // which is wrong when pendpost still owes one). A string lane = scoped; any
    // non-string (e.g. an ActionButton event) falls back to the whole-post mark.
    const scoped = typeof lane === 'string' && lane ? lane : null;
    const laneLabel = scoped ? (PLATFORM_META[scoped]?.label || scoped) : null;
    const url = await prompt({
      title: scoped ? t('postDetail.markPosted.laneTitle', { lane: laneLabel }) : t('postDetail.markPosted.title'),
      body: scoped ? t('postDetail.markPosted.laneBody', { id: post.id, lane: laneLabel }) : t('postDetail.markPosted.body', { id: post.id }),
      placeholder: t('postDetail.markPosted.placeholder'),
    });
    if (url === null) throw { canceled: true };
    await markPosted(post.campaign, post.id, url.trim() || undefined, scoped || undefined);
    refresh();
  };
  // Read the post back from its platforms to confirm it is actually live
  // (read-only; writes a non-destructive verify block, never publishes).
  const onVerify = async () => {
    setError(null);
    // withMinBusy: a fast read-back still shows its spinner (and the cleared sentence) long
    // enough to see, so a repeated "not live yet" visibly ran again.
    const res = await withMinBusy(() => verifyPost(post.campaign, post.id));
    setVerifyResult(res); // Spec 51 (D2): overlay the returned per-platform provenance on the row
    refresh();
    // Only a real live read-back is a success. verify_post returns ok:true even
    // when the post reads back NOT live (liveCount 0) - throw so the ActionButton
    // shows the honest "Still not live" state instead of flashing a false green
    // "Verified" that the refetched verify-failed state then overwrites.
    if (!res?.liveCount) throw plainError(t('postDetail.verify.notLive'));
  };
  // Force-publish an overdue, approved post NOW instead of waiting for the next
  // scheduler sweep. Reuses the per-post publish-due path (confirm:true = a REAL
  // publish), so the same lint/cadence/Meta-block guards apply. Surfaces a real
  // per-lane failure instead of flashing a false success.
  const onPublishNow = async () => {
    setError(null);
    const ok = await confirm({
      title: t(retryHeld ? 'postDetail.tryAgain.title' : 'postDetail.publishNow.title'),
      body: withClientLine(t(retryHeld ? (heldSlotAhead ? 'postDetail.tryAgain.bodyAhead' : 'postDetail.tryAgain.body') : 'postDetail.publishNow.body', { id: post.id })),
      confirmLabel: t(retryHeld ? 'postDetail.tryAgain.confirmLabel' : 'postDetail.publishNow.confirmLabel'),
      danger: !(retryHeld && heldSlotAhead),
    });
    if (!ok) throw { canceled: true };
    if (retryHeld) {
      // Fix B7: clear the hold FIRST, or the run below fires zero lanes (lanesOwed
      // skips a held post). A reschedule to the post's OWN unchanged scheduledAt is
      // the engine's documented "retry now" verb (lib/publish-hold.mjs) - server-legal
      // (reschedulePost validates ISO-8601 only, never future-ness) and otherwise
      // GUI-inexpressible (the picker's disablePast). needs_confirm escalates like
      // every other native-object mutation (a natively scheduled sibling lane).
      try {
        await reschedulePost(post.campaign, post.id, post.scheduledAt, false);
      } catch (err) {
        if (err?.code !== 'needs_confirm') throw err;
        // An unconfirmed Facebook publish (err.error publish_unconfirmed): the owner's confirm
        // clears the pending Page check and publishes again without it, so say exactly that.
        const bodyKey = unconfirmedBody(err);
        const ok2 = await confirm({ title: t('postDetail.confirm.title'), body: withClientLine(t(bodyKey)), confirmLabel: t('postDetail.confirm.continue'), danger: true });
        if (!ok2) throw { canceled: true };
        await reschedulePost(post.campaign, post.id, post.scheduledAt, true);
      }
    }
    const res = await runPublishDue({ campaign: post.campaign, postId: post.id });
    const { rows: mine, fired, held, halted, cloudWait, paced, failure } = publishRunOutcome(res, post.id);
    if (!fired && cloudWait && !failure) {
      // The fail-closed cloud hold: the cloud already has this post and cannot answer the
      // publish claim, so pendpost will not publish it from here until it answers.
      refresh();
      say(t('postDetail.publishNow.cloudClaimWait'));
      throw { canceled: true };
    }
    if (!fired && paced && !failure) {
      // Today's YouTube uploads are used: say when this one goes, never "failed".
      refresh();
      showToast(retryToast({ kind: 'paced', lane: 'youtube', slot: post.scheduledAt, retryAt: paced.retryAt }, t));
      throw { canceled: true };
    }
    if (!fired && held) {
      // The cloud owns this lane inside its handoff grace: nothing failed, the
      // click just cannot fire locally yet. Say so instead of flashing success.
      refresh();
      say(t('postDetail.publishNow.cloudHeld'));
      throw { canceled: true };
    }
    if (!fired && halted && !failure) {
      // The lane is paused by an account-level breaker (X 402 credits) and dropped
      // before dispatch, and NOTHING else genuinely failed (reason excludes the
      // informational markers). Change 1 hides the button on a post carrying its OWN
      // halt, so this fires only for the residual case (an overdue post on ANOTHER
      // post's block). Tell the truth and point at the resume control. When a real
      // lane DID fail alongside the halt, `failure` is set and the failure branch below
      // wins - the actionable failure must not be masked by the halt marker.
      refresh();
      say(t('postDetail.publishNow.laneHalted'));
      throw { canceled: true };
    }
    if (!fired && mine.length) {
      refresh();
      // The lane's own words are English engine text: the sentence says it plainly
      // (humanizeFailure) and the raw line rides the "?".
      const plain = failure ? humanizeFailure(failure, t) : null;
      setError(plain
        ? { text: t('postDetail.publishNow.failedReason', { reason: plain.text }), raw: plain.raw }
        : { text: t('postDetail.publishNow.laneFailed', { lane: mine[0].lane }), raw: null });
      throw { canceled: true };
    }
    if (!mine.length) {
      // An empty run usually means the background scheduler beat this click and
      // the post is already live - decide from FRESH truth, not the snapshot.
      // If it really is posted, this click succeeded in spirit: report success
      // (the refetched state hides the button and shows the publish time).
      await queryClient.refetchQueries({ queryKey: ['plans'] });
      const fresh = (queryClient.getQueryData(['plans'])?.campaigns || [])
        .find((c) => c.id === post.campaign)?.posts?.find((p) => p.id === post.id);
      if (fresh?.derivedState === 'posted' || fresh?.status === 'posted') return;
      // For a held-post retry the "scheduler beat the click" story is impossible
      // (the scheduler skips a held post), so never blame it - say plainly that
      // the block was cleared but no lane fired, and point at Activity.
      say(t(retryHeld ? 'postDetail.publishNow.nothingRanHeld' : 'postDetail.publishNow.nothingRan'));
      throw { canceled: true };
    }
    refresh();
  };
  // Attach the live URL to a post that was hand-published without one (the
  // copy-draft flow often records the permalink later). Server-side this is
  // markPosted's one legal re-entry for manual posts.
  const onAddExternalUrl = async () => {
    setError(null);
    const url = await prompt({
      title: t('postDetail.addExternalUrl.title'),
      body: t('postDetail.addExternalUrl.body'),
      placeholder: 'https://',
    });
    if (url === null) return;
    const clean = url.trim();
    if (!/^https?:\/\//.test(clean)) {
      say(t('postDetail.addExternalUrl.invalid'));
      return;
    }
    try {
      await markPosted(post.campaign, post.id, clean);
    } catch (err) {
      fail(err);
      return;
    }
    refresh();
  };
  const onCoverFrame = async () => {
    const sec = videoRef.current?.currentTime;
    if (typeof sec !== 'number') throw { canceled: true };
    setError(null);
    await setCoverFrame(post.campaign, post.id, Math.round(sec * 10) / 10);
    refresh();
  };
  // Driven by the drop-zone + hidden file input (not an ActionButton), so it
  // owns its own error handling rather than throwing into a button machine.
  const onCoverFile = async (file) => {
    if (!file || !/^image\//.test(file.type)) {
      say(t('postDetail.coverError.notImage'));
      return;
    }
    setError(null);
    try {
      await uploadCover(post.campaign, post.id, file);
    } catch (err) {
      fail(err);
    } finally {
      refresh();
    }
  };
  const onCoverClear = async () => {
    setError(null);
    try {
      await clearCover(post.campaign, post.id);
    } catch (err) {
      fail(err);
    } finally {
      refresh();
    }
  };
  // US-MEDIA-UP: swap the post's media file in place. VideoPicker emits the same
  // `${dir}/${file}` ref the Composer stores, so we write it as `path` and null
  // `file` to keep the reference single-valued (both are on the server's
  // owner-editable allow-list). An empty value clears the media. A stale rev is the
  // same ifRev conflict every detail write surfaces, not a new failure mode.
  const onChangeMedia = async (value) => {
    setError(null);
    try {
      await updatePost(post.campaign, post.id, post.rev, { path: value || null, file: null });
    } catch (err) {
      if (err?.code === 'stale_write') say(t('composer.error.staleWrite'));
      else fail(err);
    } finally {
      refresh();
    }
  };

  // The PDF taken out from here is saved at once, like a changed file.
  const onNetChange = async (patch) => {
    setError(null);
    const again = post.approval === 'approved';
    try {
      await updatePost(post.campaign, post.id, post.rev, patch);
      showToast({ kind: 'success', text: t(`net.post.${patch.platforms ? 'bskyOut' : 'igPeople' in patch ? 'peopleChanged' : 'pdfOut'}${again ? '' : 'Draft'}`) });
    } catch (err) {
      if (err?.code === 'stale_write') say(t('composer.error.staleWrite'));
      else fail(err);
    } finally {
      refresh();
    }
  };

  // An edited-since-approval post is approval:'approved' but needs a FRESH decision:
  // offer Approve (re-approve) again. Reject stays available so the owner can pull it.
  const canApprove = (post.approval !== 'approved' || post.editedSinceApproval) && post.derivedState !== 'posted';
  // Spec 48 R10 (V6): whether this project requires client sign-off, and the status
  // pill clamp so a post awaiting sign-off never reads as overdue-red (the clock rule,
  // section 4.6); the ReviewStatusChip carries the awaiting/signed state. (Spec 12
  // finding #4 still holds: a POSTED post never wears the amber "Re-approve" pill,
  // because postStatusWord keeps 'posted' ahead of the edited refinement.)
  const { data: reviewConfig } = useConfig(true);
  const reviewRequired = Boolean(reviewConfig?.posting?.review?.required);
  // #43: an approved post shows when its approval ages out, only while an expiry is set.
  const approvalExpiry = approvalExpiresAt(post, reviewConfig?.posting?.approvalExpiryHours);
  // When the approval lapses BEFORE the slot, the sweep returns the post to review before it
  // can publish: say so in the warning tint, with the two ways out.
  const expiresBeforeSlot = Boolean(approvalExpiry) && Number.isFinite(Date.parse(post.scheduledAt || '')) && Date.parse(approvalExpiry) < Date.parse(post.scheduledAt);
  const reviewClamp = Boolean(post.reviewPending) && (post.derivedState === 'overdue' || post.derivedState === 'publish-failed');
  const canReject = post.approval !== 'rejected' && post.derivedState !== 'posted';
  const editable = post.derivedState !== 'posted';
  // Verify is meaningful once a post is handed off and past due (fired-assumed),
  // or anytime it already carries a verify block (so it can be re-checked).
  const canVerify = post.derivedState === 'fired-assumed' || Boolean(post.verify);
  // Force-publish is offered only for an approved post that has slipped past its
  // scheduled time. A healthy scheduler publishes it within a minute; this is the
  // manual "do it now" lever for the owner.
  // 'publish-failed' is 'overdue' plus a recorded reason (lib/plans.mjs), so it must keep
  // the publish-now control - retrying by hand is a recovery, and hiding the button on the
  // exact posts that failed would remove the way out.
  // Fix B7 (ux-audit dim-1 G1): a publish-HELD post (publishHold stamped after
  // MAX_PUBLISH_ATTEMPTS trailing failures, lib/publish-hold.mjs) owes NO lanes
  // (lib/scheduler.mjs lanesOwed), so a bare "Publish now" would fire nothing and
  // then blame the scheduler. The engine's documented recovery is a reschedule -
  // even to the SAME time (lib/writes.mjs reschedulePost deletes the hold) - so
  // for a held post the same primary slot becomes "Try again": clear the hold via
  // a same-time reschedule, then refire. When the failing lane is OFFLINE the
  // retry would only refail: drop the publish CTA entirely and let the failure
  // banner's mark-as-posted own the recovery (post it yourself is then true).
  // ux-audit dim-1 row 35 / R1a: a Radar reply whose external target 404'd is
  // TERMINAL (the engine stamped radarReplyState='target_gone' and lanesOwed
  // skips the lane forever - lib/scheduler.mjs). A "Publish now" here would fire
  // zero lanes and then read like a scheduler bug (the exact B7 class), so the
  // state's one recovery verb is the failure banner's "Discard draft" instead.
  // The ONE publish-now gate (postActions.canPublishNowPost, shared with the planner's
  // row menu): no offline held lane, no gone target, no halted lane (X 402 credits: the
  // banner's "Lane fortsetzen" is the recovery), and no failure the engine classified
  // with a recovery (lastFailure.recovery: a credential refusal, X's reply restriction,
  // a content block) - a retry there is refused again, so the banner offers the action
  // that does recover it instead.
  const canPublishNow = canPublishNowPost(post, { offlineLanes });
  const retryHeld = isHeldRetry(post, canPublishNow);
  // Blocked or Waiting on you: the ONE judge (lib/postIssue.js) the planner row and the tray
  // read too. Non-null means the IssueCard leads the dialog with its one fix.
  const issue = postIssue(post, postSetup);
  // The ONE next action for a failure the engine gave no recovery (lib/failurePrompt.js
  // failureClass): retry, edit, reconnect, finish setup, post it by hand, or hand the case to
  // the owner's agent. A failure WITH a recovery is the IssueCard's.
  const failureCls = failure && !issue ? failureClass(failure, { validate: platformValidate, held: retryHeld }) : null;
  // "Try again" leads only when a retry can plausibly land the post (a network or platform
  // hiccup, an unconfirmed publish). A held post the platform refuses the same way every time
  // keeps it in the ⋯ menu (for after the cause is fixed) and the banner leads with the fix.
  // Nobody confirmed it: the line above has the three ways on, so "Try again" leaves the footer.
  const maybeOut = !issue && failure?.code === 'publish_unconfirmed' && ['linkedin', 'bluesky'].includes(failure?.lane);
  const demoteRetry = retryHeld && failureCls !== null && (maybeOut || failureCls !== 'retry');
  // The lanes whose (re)connect the IssueCard owns. Their "Set up" link leaves the
  // Before-publishing card and the Delivery row stops being a button, so the dialog offers
  // ONE connect control per lane (D8): the card's fix.
  const connectLanes = issue && (issue.fix.type === 'connect' || issue.fix.type === 'reconnect')
    ? new Set([...(issue.lanes || []), issue.fix.lane])
    : null;
  const blockersValidate = connectLanes && platformValidate?.ok
    ? { ...platformValidate, platforms: Object.fromEntries(Object.entries(platformValidate.platforms || {}).filter(([k, v]) => !(connectLanes.has(k) && v?.needsSetup))) }
    : platformValidate;
  // The Comments thread panel (spec 02, Pattern P6) is offered on a POSTED post that
  // reached a comment-capable lane. Opening it pulls the comments on demand; the
  // reply loop is operator-in-the-loop (no auto-reply surface exists anywhere).
  const isPosted = post.status === 'posted' || post.derivedState === 'posted';
  const commentCapable = (post.platforms || []).some((p) => COMMENT_CAPABLE_PLATFORMS.has(p));
  const canComment = isPosted && commentCapable;
  // "Add to playlist" (spec 15, Pattern P3+P4+P9) is offered only once the video has
  // actually published (ytVideoId set) - hidden before that, like the other
  // publish-dependent actions (you cannot playlist a video that does not exist yet).
  const canPlaylist = (post.platforms || []).includes('youtube') && Boolean(post.ids?.ytVideoId);
  // "Send zap" (spec 20) is offered only once the nostr note has actually published
  // (nostrEventId set) - you cannot zap a note that does not exist yet.
  const canZap = (post.platforms || []).includes('nostr') && Boolean(post.ids?.nostrEventId);
  // Mastodon "Pin to profile"/"Unpin" (spec 31) is offered only once the status
  // has actually published (mastodonStatusId set) - hidden before that, mirrors
  // canZap/canPlaylist. follow/relay/lists are MCP-only, no GUI face (§6 of the
  // spec: not per-post, not connection config, not worth a new screen).
  const canMastodonPin = (post.platforms || []).includes('mastodon') && Boolean(post.ids?.mastodonStatusId);
  const mastodonPinned = post.ids?.mastodonPinned === true;
  // Edit-after-publish (spec 12): the lanes this post targeted that are BOTH
  // edit-capable (youtube/telegram/discord) AND already carry a minted id - the
  // owed set editPublished pushes to. Drives both the "Open in editor" reachability
  // for a posted post and the new "Edit published" push action.
  // Spec 12 review (finding #5): a poll's question/options are immutable once sent
  // on every edit-capable lane (Telegram/Discord 400 - no editable poll content) -
  // exclude it here so neither "Open in editor" nor "Edit published" dangles a
  // dead-end action; scripts/telegram-social.mjs and discord-social.mjs cmdEdit
  // structured-skip a poll too, so the UI and engine agree either way.
  const editableLanes = post.type === 'poll' ? [] : (post.platforms || []).filter((p) => EDIT_LANE_ID[p] && Boolean(post.ids?.[EDIT_LANE_ID[p]]));
  // Push the post's ALREADY-SAVED content (edited via "Open in editor" + Save, the
  // normal Composer/inline path) out to the already-minted object(s). Distinct
  // from re-publish: the object id/permalink never change. One upfront confirm
  // (danger:false - a metadata push, not a destructive action) names the lanes;
  // the server fails closed without confirm:true regardless.
  const onEditPublished = async () => {
    setError(null);
    const ok = await confirm({
      title: t('postDetail.editPublished.confirmTitle'),
      body: withClientLine(t('postDetail.editPublished.confirmBody', { lanes: editableLanes.join(', ') })),
      confirmLabel: t('postDetail.editPublished.confirmLabel'),
      danger: false,
    });
    if (!ok) throw { canceled: true };
    await editPublished(post.campaign, post.id);
    refresh();
  };
  // Discord guild scheduled events (spec 26): create a REAL guild event from the
  // post's dcEvent intent (authored in the Composer). Offered only when discord
  // is targeted AND a dcEvent intent exists; once dcEventId is set, the action
  // reads "Event created" and re-running it is a safe no-op (the engine GETs
  // the existing event rather than minting a second one).
  const discord = (post.platforms || []).includes('discord');
  const onDiscordEvent = async () => {
    setError(null);
    if (post.ids?.dcEventId) return; // idempotent no-op - the event already exists
    const ok = await confirm({
      title: t('postDetail.discordEvent.confirmTitle'),
      body: withClientLine(t('postDetail.discordEvent.confirmBody')),
      confirmLabel: t('postDetail.discordEvent.confirmLabel'),
      danger: false,
    });
    if (!ok) throw { canceled: true };
    await discordScheduleEvent(post.campaign, post.id);
    refresh();
  };
  // Toggle pin/unpin on the Mastodon profile (spec 31). IDEMPOTENT + reversible -
  // no confirm gate. A missing write:accounts scope flips the label to
  // "Authorize" (P9) rather than a transient error banner (mirrors ZapModal's
  // not_configured -> notConfigured pattern); any other failure surfaces via the
  // shared act() error banner like every other ⋯ menu action.
  const onMastodonPin = async () => {
    setError(null);
    setMastodonPinBusy(true);
    try {
      await mastodonPin(post.campaign, post.id, !mastodonPinned);
      setMastodonPinBlocked(false);
      setMastodonPinAnnounce(t('postDetail.pin.done'));
      refresh();
    } catch (err) {
      if (err?.code === 'not_configured') {
        setMastodonPinBlocked(true);
      } else {
        setMastodonPinBlocked(false);
        throw err;
      }
    } finally {
      setMastodonPinBusy(false);
    }
  };
  // Screen-reader summary of the read-back (finding: verify outcome was never
  // announced). The visible per-platform rows below carry the detail; this single
  // polite line lets a SR user who just ran Verify learn the live/total result
  // without hunting. Derived from the persisted verify block.
  const verifyChecked = post.verify ? Object.keys(post.verify.platforms || {}) : [];
  const verifyLive = verifyChecked.filter((p) => post.verify.platforms[p]?.live).length;

  // Triage: prev/next re-thread the SAME ordered list through the one openPost
  // entry point, so the "n of m" counter stays alive without a dedicated callback.
  const hasTriage = Array.isArray(triage) && triage.length > 1 && triageIndex >= 0;
  const prevPost = hasTriage && triageIndex > 0 ? triage[triageIndex - 1] : null;
  const nextPost = hasTriage && triageIndex < triage.length - 1 ? triage[triageIndex + 1] : null;
  const goPrev = () => prevPost && onOpenPost?.(prevPost, triage);
  const goNext = () => nextPost && onOpenPost?.(nextPost, triage);
  // Shared runner for keyboard + ⋯-menu actions: one in-flight guard so a mashed
  // key can't double-fire, and the reject/delete cancel sentinel stays silent.
  const actingRef = { current: false }; // fresh each render is fine: guards one synchronous burst
  const act = async (fn, label = null) => {
    if (actingRef.current) return;
    actingRef.current = true;
    try { await fn(); }
    catch (err) { fail(err, null, label); }
    finally { actingRef.current = false; }
  };

  // One dominant state CTA (approval flows keep precedence); Save is the
  // permanent primary next to it. Everything destructive/less-common lives in
  // the ⋯ overflow.
  //
  // A post whose lane is not connected takes the HAND-OFF instead of Approve. Approving it
  // would do nothing: setApproval never checks connectivity, so the post would flip to
  // approved and then fail at publish forever. Offering the real action - take the text,
  // post it yourself - is the honest swap, and it is a swap, not an addition: the same slot,
  // one button, in the same place the eye already looks.
  const handOff = canApprove && offlineLanes.length > 0;
  const primary =
    canPublishNow && !demoteRetry ? 'publishNow'
    : handOff ? 'handOff'
    : canApprove ? 'approve'
    : canVerify ? 'verify'
    : null;

  // Step one of the hand-off: put the text on the clipboard and open the destination. Two
  // steps, ONE control - after the copy the same button becomes "mark as posted", because a
  // copy that leaves the operator hunting the ⋯ menu for the way to close the loop is the
  // dead end this is meant to remove. Copy first, so a clipboard refusal never opens a tab
  // and claims success it did not have. (The handedOff latch is declared with the hooks above,
  // so it stays above the early return.)
  // Where the text is supposed to GO. Built for every offline lane, not just the first:
  // auto-opening one of two destinations would silently pick a network for the operator,
  // so two openable targets means the panel shows both links and the button opens neither.
  // A lane with no honest URL still rides along ({ url: null }) so the Destination section
  // can NAME it instead of staying silent; only url-carrying targets are auto-openable.
  const handOffTargets = offlineLanes.map((p) => handOffTarget(post, p, accounts)).filter(Boolean);
  const openableTargets = handOffTargets.filter((tgt) => tgt.url);
  // The Destination section is the MANUAL lane's path, so it shows only when the post's one
  // word (postStatusWord, the header pill) is "Du postest selbst". On "Blockiert", "Wird
  // wiederholt" or a reconnect, a "paste it yourself" route contradicted the pill and the
  // banner's one action and repeated the Platforms section.
  const destinationTargets = postStatusWord(post, postSetup) === 'postYourself'
    ? handOffTargets.filter((tgt) => MANUAL_LANES.has(tgt.platform))
    : [];
  // `lanes` defaults to the offline lanes; the failure banner passes the refusing lane when
  // the platform will never take this post through its API (X's reply restriction), which
  // is the same hand-off: copy, post it yourself, mark it.
  const onHandOff = async (lanes = offlineLanes) => {
    // Copy the lane's EFFECTIVE text (the same override precedence the engines
    // publish: xCaption/redditText/tgCaption/... else caption), not the bare caption -
    // otherwise the clipboard can differ from what the approval gate approved (gap G5).
    // Lanes whose texts differ come one under the other, each under its name (handOffText).
    const text = handOffText(post, lanes, (p) => PLATFORM_META[p]?.label || p);
    if (text) await navigator.clipboard.writeText(text);
    const target = post.radarReplyTo?.url
      || post.externalUrl
      || (openableTargets.length === 1 ? openableTargets[0].url : null);
    if (target) window.open(target, '_blank', 'noopener,noreferrer');
    setHandedOff(true);
  };

  // ⋯ overflow items (data, not markup) - filtered to what's valid for the state.
  // The full Composer stays reachable for heavy media work via "Open in editor".
  // R5/G4/L4: mark-as-posted becomes lane-scoped on a MIXED multi-lane post - one
  // "Mark <lane> posted" entry per still-owed lane, so recording one lane by hand
  // never closes the siblings pendpost still owes. A single-lane post keeps the one
  // whole-post entry. `pending` tier = the lane has no publish evidence yet (mirrors
  // pendingPlatforms below), and lanes that already carry a manual marker drop out.
  const isMixed = (post.platforms?.length || 0) > 1;
  const owedForMark = post.derivedState === 'posted'
    ? []
    : (post.platforms || []).filter((p) => PLATFORM_META[p]
        && platformState(post, p, t).tier === 'pending'
        && !(post.manualCompletions && post.manualCompletions[p]));
  const markEntries = post.derivedState === 'posted'
    ? []
    : isMixed
      ? owedForMark.map((lane) => ({ key: `mark-${lane}`, icon: CheckCheck, label: t('postDetail.action.markLaneIdle', { lane: PLATFORM_META[lane]?.label || lane }), run: () => onMarkPosted(lane) }))
      : [{ key: 'mark', icon: CheckCheck, label: t('postDetail.action.markIdle'), run: () => onMarkPosted() }];
  // P12 (owner, 19.11.2026): beside "Mark as posted", what posting by hand needs: the post's
  // text on the clipboard (the lane's EFFECTIVE text, the hand-off's own rule) and its media
  // file(s) saved. "Mark as posted" then asks for the live link (onMarkPosted).
  const handText = handOffText(post, post.platforms || [], (p) => PLATFORM_META[p]?.label || p);
  const mediaFiles = [...(post.type === 'carousel' && Array.isArray(post.media?.items) ? post.media.items : [post.media]), hasNetFiles(post) ? post.liDocument : null]
    .filter((m) => m?.url && m.exists !== false);
  const onCopyText = async () => {
    await navigator.clipboard.writeText(handText);
    showToast({ kind: 'success', text: t('postDetail.handOff.copySuccess') });
  };
  const onDownloadMedia = () => {
    for (const m of mediaFiles) {
      const a = document.createElement('a');
      a.href = m.url;
      a.download = m.file ? String(m.file).split('/').pop() : '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  };
  const handEntries = markEntries.length ? [
    handText && { key: 'copyText', icon: ClipboardCopy, label: t('postDetail.action.copyText'), run: onCopyText },
    mediaFiles.length && { key: 'downloadMedia', icon: Download, label: tCount(t, 'postDetail.action.downloadMedia', mediaFiles.length), run: onDownloadMedia },
  ] : [];
  const menuItems = [
    // A demoted "Try again" (see demoteRetry): still one click away once the cause is fixed.
    demoteRetry && inFlightLeft === 0 && { key: 'tryAgain', icon: RefreshCw, label: t('postDetail.action.tryAgainIdle'), run: async () => { try { await onPublishNow(); } catch (err) { fail(err, 'tryAgain'); } } },
    // Reachable for a normal draft/scheduled post (editable) AND for a posted post
    // that reached at least one edit-capable lane (spec 12) - opens the
    // state-agnostic Composer either way.
    (editable || (post.derivedState === 'posted' && editableLanes.length)) && { key: 'edit', icon: Pencil, label: t('postDetail.action.openEditor'), run: () => onEdit(post) },
    // Any post, posted or not. A post of another project is copied from inside that project.
    onDuplicate && !(post.clientId && post.clientId !== activeClient?.id) && { key: 'duplicate', icon: Copy, label: t('post.duplicate'), run: () => onDuplicate(post) },
    canReject && { key: 'reject', icon: XCircle, label: t('approvals.action.reject'), danger: true, run: onReject },
    editable && post.executionMode === 'fully-scheduled' && { key: 'park', icon: PauseCircle, label: t('postDetail.action.parkIdle'), run: onPark },
    ...handEntries,
    ...markEntries,
    canVerify && primary !== 'verify' && { key: 'verify', icon: ShieldCheck, label: t('postDetail.action.verifyIdle'), run: onVerify },
    // US-CMT-10: the Comments entry moved OUT of the overflow into a visible
    // control beside the panel below - a headline capability was hiding behind an
    // unlabeled menu whose other entry is Delete.
    canPlaylist && !showPlaylist && { key: 'playlist', icon: ListPlus, label: t('postDetail.action.addToPlaylist'), run: () => setShowPlaylist(true) },
    // Edit-after-publish (spec 12): push the content already saved via "Open in
    // editor" + Save to the already-minted object - never a re-publish.
    editableLanes.length > 0 && { key: 'editPublished', icon: RefreshCw, label: t('postDetail.action.editPublished'), run: onEditPublished },
    // Discord guild scheduled events (spec 26): offered once a dcEvent intent
    // exists; the label + run become an idempotent no-op once dcEventId is set.
    discord && post.dcEvent && { key: 'discordEvent', icon: CalendarPlus, label: post.ids?.dcEventId ? t('postDetail.discordEvent.created') : t('postDetail.action.discordEvent'), run: onDiscordEvent },
    // Mastodon pin toggle (spec 31): the ONE shipped GUI touch-point for the
    // social-graph & list actions - a genuinely post-scoped action on the object
    // the operator is already viewing (mirrors spec 15's playlist action).
    canMastodonPin && {
      key: 'mastodonPin',
      icon: Pin,
      label: mastodonPinBusy
        ? t('postDetail.action.pinning')
        : mastodonPinBlocked
          ? t('postDetail.pin.needsScope')
          : mastodonPinned
            ? t('postDetail.action.unpin')
            : t('postDetail.action.pin'),
      run: onMastodonPin,
    },
    canZap && !showZap && { key: 'zap', icon: Zap, label: t('postDetail.action.sendZap'), run: () => setShowZap(true) },
    { key: 'delete', icon: Trash2, label: t('postDetail.action.deleteMenu'), danger: true, run: onDelete },
  ].filter(Boolean);

  // A text post has a real card to preview when it targets a blog lane (article
  // card) or is a LinkedIn post with a link (the one shape LinkedIn builds a card for,
  // the SAME question PostPreview asks); any other text post previews nothing, so it
  // must not reserve an empty right column (a Telegram post with a link did).
  const isText = post.type === 'text';
  const pdf = hasNetFiles(post);
  const textHasCard = isText && (post.platforms?.includes('wordpress') || post.platforms?.includes('ghost') || showsLinkCard(post));

  // ONE post-level delivery statement (replaces the per-platform "needs pendpost"
  // line). Summarize the effective mechanism across the still-pending platforms:
  // 'cloud'/'native' fire without the user, 'local' needs pendpost running. Amber
  // caveat names ONLY the local lanes (the actionable subset); otherwise a calm
  // "publishes automatically". Silent until the cloud answer resolves (no wrong
  // flash) and silent when nothing is pending (every lane already handed off).
  const pendingPlatforms = post.platforms.filter(
    (p) => PLATFORM_META[p] && platformState(post, p, t).tier === 'pending',
  );
  // H6: the post's TYPE rides the delivery question, because the cloud cannot fire some
  // formats at all (an album, a nostr longform) whatever the lane's capability says.
  // Issue #7: plus the server's own per-post verdict (post.cloudFires), which knows the
  // carouselViaCloud flag and the Facebook-only album exemption the type list cannot.
  const deliveryOpts = { cloudOn, cloudLanes, type: post.type, localOnlyTypes, cloudFires: post.cloudFires };
  const localPending = pendingPlatforms.filter(
    (p) => effectiveDelivery(p, deliveryOpts) === 'local',
  );
  const cloudPending = pendingPlatforms.some(
    (p) => effectiveDelivery(p, deliveryOpts) === 'cloud',
  );
  // Whether the local answer is caused by the FORMAT rather than by the lane. It decides
  // WHICH sentence the existing line renders, never whether a line appears: the operator
  // otherwise reads "needs pendpost running: LinkedIn" and goes looking at the LinkedIn
  // connection, which is fine, and learns nothing about the real cause.
  const localBecauseFormat = (post.cloudFires === false || (post.cloudFires === undefined && Boolean(post.type) && (localOnlyTypes || []).includes(post.type)))
    && localPending.some((p) => effectiveDelivery(p, { cloudOn, cloudLanes }) !== 'local');
  // An UNCONNECTED lane outranks both: "needs pendpost running" is true about the delivery
  // MECHANISM and silent about connectivity (effectiveDelivery never consults setup), so it
  // read identically whether the lane was live or had never been authorized - and it implies
  // that running pendpost is enough, which is exactly wrong. Same line, same place: the
  // section already speaks to delivery, so this relabels it rather than adding a badge.
  // US-PRE-10/11: an UNCONNECTED lane is a per-row "Blocked: connect <lane>"
  // fact (the broken-lanes error model: what, why, one recovering action) rather
  // than a summary sentence stacked over rows still reading "Pending" - the old
  // offline-tone sentence + the warning-list row said the same thing twice. The
  // summary hint now covers only the still-connected pending lanes.
  const connectedPending = pendingPlatforms.filter((p) => !offlineLanes.includes(p));
  const deliveryHint = !cloudResolved || connectedPending.length === 0
    ? null
    : localPending.filter((p) => !offlineLanes.includes(p)).length > 0
      ? { tone: 'local', platforms: localPending.filter((p) => !offlineLanes.includes(p)), becauseFormat: localBecauseFormat }
      : { tone: 'auto', viaCloud: cloudPending };

  // Live action bundle for the keyboard listener (read via ref, never stale).
  kbRef.current = { canApprove, canReject, prevPost, nextPost, onApprove, onReject, goPrev, goNext, act };

  // Per-field platform-icon rule: show icons only where a field diverges from
  // "every targeted platform" (redundant on a single-platform post, or on a field
  // all networks share), so a multi-platform post reads exactly what each network
  // posts without noise. Caption-override fields carry a text hint - the set is
  // the shared OVERRIDE_FIELD map (lib/format.js, derived from
  // LANE_TEXT_PRECEDENCE), so B1's tgCaption/dcCaption/ttCaption/redditText/
  // pinDescription hint exactly like xCaption. pinTitle is deliberately absent:
  // it shadows the title, not the caption, so the caption hint would lie.
  const targetCount = post.platforms.length;
  const OVERRIDE_KEYS = new Set(Object.values(OVERRIDE_FIELD));
  // Editable post: show every relevant field (empty ones are there to fill in).
  // Read-only (posted) post: hide the empty ones - a review of what actually
  // published should not carry blank "Not set" rows for fields left unused.
  // US-PRE-12: on a plain LinkedIn text post the article-card decorations
  // (Title / Link description) are relevant only once the post IS an article
  // (a link exists) - until then an empty "Title: Not set" row is an irrelevant
  // field on a post that has neither (canon: no irrelevant fields). Authoring an
  // article from scratch stays in the Composer (Open in editor), the house rule.
  // Lanes that genuinely require a title (youtube/blog/nostr-longform) keep it.
  const liArticleOnlyKeys = new Set(['title', 'liDescription']);
  const titleRequiredLane = post.platforms.some((p) => ['youtube', 'wordpress', 'ghost', 'pinterest'].includes(p)) || post.type === 'nostr-longform';
  const plainLiText = post.type === 'text' && post.platforms.includes('linkedin') && !String(post.link || '').trim() && !titleRequiredLane;
  const visibleContentFields = (editable
    ? contentFields
    : contentFields.filter((f) => String(drafts[f.key] ?? '').trim()))
    .filter((f) => !(plainLiText && liArticleOnlyKeys.has(f.key) && !String(drafts[f.key] ?? '').trim()));
  // P7 (owner, 19.11.2026): "Replies to (X thread): Not set" and its kind took space on every
  // post. The post's own words (caption, title, description, body) and the alt text of a media
  // post always show (alt text is accessibility, never tucked away); every other field shows
  // only when it holds something, and the empty ones wait behind ONE "More" control.
  const CORE_FIELDS = new Set(['caption', 'title', 'description', 'body']);
  const hasMediaFile = Boolean(post.media?.url || post.media?.exists || post.image);
  const fieldHasValue = (f) => String(post[f.key] ?? '').trim() || String(drafts[f.key] ?? '').trim();
  const alwaysShown = (f) => CORE_FIELDS.has(f.key) || (f.key === 'altText' && hasMediaFile);
  const shownContentFields = editable && !moreFields
    ? visibleContentFields.filter((f) => alwaysShown(f) || fieldHasValue(f))
    : visibleContentFields;
  const tuckedFields = visibleContentFields.length - shownContentFields.length;

  // The platform chips offer connected + enabled + not-skipped lanes plus any
  // lane the post already targets (a real target is never silently dropped) -
  // the Composer's pickerPlatforms rule. The union is built from the post's ORIGINAL
  // targets, never the live draft: derived from the draft, deselecting a targeted but
  // unconnected lane (the hand-off case) removed it from both sets, so the chip
  // unrendered on the first click with no way to re-select it. Stable set = deselect
  // un-highlights, the chip stays, the toggle stays reversible.
  const pickerPlatforms = !accounts
    ? PLATFORMS.filter((p) => p !== 'bluesky' || blueskyOn(posting) || (post.platforms || []).includes(p))
    : PLATFORMS.filter((p) => new Set([...visiblePlatforms(accounts, posting), ...(post.platforms || [])]).has(p));
  // The picker is for a post on the composer's own platforms (a Bluesky Radar reply has none).
  const showPlatformPicker = (post.platforms || []).some((p) => PLATFORMS.includes(p) && !(p === 'bluesky' && isRadarReply(post))) && pickerPlatforms.some((p) => PLATFORM_META[p]);

  // The destination pill: a button-shaped, brand-tinted, content-width control that
  // collapses the destination NAME and its open action into one element. Shared by the
  // hand-off targets and the Radar reply's open-thread link (one design language). The
  // muted variant carries a url-less destination; the amber variant carries the fix.
  const DEST_PILL = 'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold ring-1 transition';
  const DEST_PILL_BRAND = `${DEST_PILL} bg-brand/10 text-brand ring-brand/30 hover:bg-brand/20 dark:bg-brand-light/10 dark:text-brand-light dark:ring-brand-light/30 dark:hover:bg-brand-light/20`;

  // The scrollable body content shared by the two-column and single-column layouts.
  const failureCopy = failure ? humanizeFailure(failure, t) : null;
  // D1: a failure pendpost is still retrying on its own heals without the owner, so its
  // banner is neutral ink (red means act now). failedDisplayKey is the one judge, the same
  // one the status pill uses; a target_gone reply is never "retrying" (nothing will retry).
  const failureRetrying = failedDisplayKey(failure) === 'publish-retrying';
  const failureLane = failure?.lane || post.platforms?.[0] || null;
  const failureLaneName = PLATFORM_META[failureLane]?.label || failureLane || t('postDetail.failure.laneUnknown');
  const failureRows = failure ? failureAttempts(post, failure.lane || null) : [];
  const failureFailed = failure ? failedAttemptCount(post, failure.lane || null) : 0;
  // The newest attempt, so a retry the owner just ran shows up as one ("Tried again at 21:01,
  // failed with the same error (attempt 4)") instead of the banner still reading 12 hours ago.
  const failureRetry = failure ? latestRetry(post, failure.lane || null) : null;
  const failureAt = [failure?.at, failureRetry?.at].filter(Boolean).sort().pop() || null;
  // The prompt is built on click, so it carries the newest validator answer.
  const failurePrompt = (cls) => () => agentPrompt({
    post,
    failure,
    cls,
    findings: validatorFindings(platformValidate, failure?.lane || null),
    attempts: failureRows,
    failedCount: failureFailed,
    clientName: activeClient?.displayName || null,
    laneName: failureLaneName,
  });
  // A generic answer (a bare 400, a 403) is shown as the platform's own words, which name the
  // stage that failed ("X media upload: HTTP 400 ..."), never a paraphrase that guesses a cause.
  const rawWhy = failureCls === 'unknown' && Boolean(failureCopy?.raw) && genericFailure(failure);
  // The tray's reason where it says more than the generic sentence (the offline window, the
  // character count, the sign-in's expiry date): the same builder, so the line and the banner
  // never tell two stories (side-by-side round 3).
  // The title already names the lane, so the banner drops the line's "X: " lead and reads as a
  // sentence.
  const trayLine = failure && reasonSaysMore(failure) ? lineReason(t, { post, lane: failure.lane || null }, { hostOs: hostHealth?.os || null }) : null;
  const trayBody = trayLine && failureLaneName && trayLine.startsWith(`${failureLaneName}: `) ? trayLine.slice(failureLaneName.length + 2) : trayLine;
  const trayReason = trayBody ? `${trayBody.charAt(0).toUpperCase()}${trayBody.slice(1)}${/[.!?]$/.test(trayBody) ? '' : '.'}` : null;
  const failureWhy = heldUploadLimit
    ? t(heldReleases ? 'postDetail.failure.uploadLimitHeldAuto' : 'postDetail.failure.uploadLimitHeld', { lane: failureLaneName, time: heldResetAt ? fmtTime(heldResetAt) : '' })
    : trayReason || (rawWhy ? failureCopy.raw : failureCopy?.known ? failureCopy.text : null);
  // The held upload-limit sentence already says what happens next: no second line for it.
  const failureLine = heldUploadLimit ? null : {
    retrying: 'postDetail.failure.retrying',
    retry: 'postDetail.failure.heldRetry',
    stopped: 'postDetail.failure.stopped',
    content: 'postDetail.failure.content',
    reconnect: 'postDetail.failure.reconnect',
    setup: 'postDetail.failure.setup',
    unknown: 'postDetail.failure.unknown',
  }[failureCls];
  // The synthesized issue an IssueFixButton runs for the edit and reconnect classes (the same
  // flows the IssueCard runs: the agent fix job, the editor, the in-place or Setup reconnect).
  const classIssue = (type) => {
    const lane = type === 'reconnect' ? setupIdOf(failureLane) : failureLane;
    const agent = type === 'edit' && validatorFindings(platformValidate).some((v) => v.fix === 'edit');
    return { kind: 'needs-you', lane, lanes: [failureLane], clientId: post.clientId ?? null, cause: `${type}:${lane}`, code: failure?.code ?? null, fix: { type, lane, agent } };
  };
  // "Keep the plan" (the agent said wait): put this post's Needs you line away until the retry
  // time, per viewer, with an Undo (format.js snoozeTrayLine; a new failure brings it back).
  const onKeepPlan = () => {
    const f = failure || waitFailure;
    const lane = f?.lane || post.platforms?.[0] || '';
    const until = waitAt || new Date(Date.now() + 86_400_000).toISOString();
    const fingerprint = `${lane}|${f?.code != null ? String(f.code) : ''}|${f?.at || ''}`;
    const keys = [`post:${post.campaign}/${post.id}`, `risk:${lane}`];
    keys.forEach((key) => snoozeTrayLine(key, { until, fingerprint }));
    showToast({ text: t('tray.keepPlan.done', { when: fmtSoon(until) }), action: { label: t('tray.undo'), onClick: () => keys.forEach(unsnoozeTrayLine) }, duration: 10000 });
  };
  // The ride-out's "Try now": the same-time reschedule clears the schedule (lib/retryPost.js).
  const onRetryWait = async () => {
    const res = await retryPost(post, { confirm, t });
    refresh();
    queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
    showToast(retryToast(res, t));
    // The button's own "Published" is for a post that went out; every other outcome is the toast's.
    if (res.kind !== 'published') throw { canceled: true };
  };
  // The agent's ONE proposed action as a button (lib/needsYouLine.js agentAction maps the type and
  // the label). Discard and none open nothing here: the owner is already in the post.
  const renderAgentAction = (d) => {
    const a = agentAction(d, t);
    const lane = (failure || waitFailure)?.lane || post.platforms?.[0] || null;
    const issueOf = (type, agent = false) => ({ kind: 'needs-you', lane: type === 'reconnect' ? setupIdOf(lane) : lane, lanes: [lane], clientId: post.clientId ?? null, cause: `${type}:${lane}`, code: (failure || waitFailure)?.code ?? null, fix: { type, lane: type === 'reconnect' ? setupIdOf(lane) : lane, agent } });
    switch (a.type) {
      case 'try_again':
        // The footer already offers Try again on a failed post: one door, so the agent block
        // keeps only its sentence and the re-ask glyph (side-by-side round 3).
        if (failure && primary === 'publishNow') return null;
        return <ActionButton variant="subtle" size="sm" icon={RefreshCw} labels={{ idle: a.label, loading: t('postDetail.action.publishNowLoading'), success: t('postDetail.action.publishNowSuccess'), error: t('postDetail.error.generic') }} onAction={failure ? guard(onPublishNow, 'tryAgain') : guard(onRetryWait)} />;
      case 'wait':
        return <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={onKeepPlan} data-action="keep-plan">{a.label}</Button>;
      case 'reconnect':
        return <IssueFixButton issue={issueOf('reconnect')} post={post} onNavigate={onNavigate} size="sm" />;
      case 'edit':
        return editable && typeof onEdit === 'function' ? <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => onEdit(post)}><Pencil size={13} aria-hidden="true" />{a.label}</Button> : null;
      case 'fix_with_agent':
        return <IssueFixButton issue={issueOf('edit', true)} post={post} onNavigate={onNavigate} onEdit={editable ? onEdit : undefined} size="sm" />;
      case 'open_setup':
        return typeof onNavigate === 'function' ? <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => onNavigate('setup', setupIdOf(lane))}><Wrench size={13} aria-hidden="true" />{a.label}</Button> : null;
      case 'post_manually':
        return <ActionButton variant="subtle" size="sm" icon={CheckCheck} labels={{ idle: a.label, loading: t('postDetail.action.markLoading'), success: t('postDetail.action.markSuccess'), error: t('postDetail.error.generic') }} onAction={guard(() => onMarkPosted(isMixed && lane ? lane : undefined))} />;
      default:
        return null;
    }
  };
  const waitLaneName = waitFailure ? (PLATFORM_META[waitFailure.lane || post.platforms?.[0]]?.label || waitFailure.lane || t('postDetail.failure.laneUnknown')) : null;
  const waitTryNow = waitFailure ? <ActionButton variant="subtle" size="sm" icon={RefreshCw} labels={{ idle: t('tray.action.tryNow'), loading: t('postDetail.action.publishNowLoading'), success: t('postDetail.action.publishNowSuccess'), error: t('postDetail.error.generic') }} onAction={guard(onRetryWait)} /> : null;
  // "3 tries, 12.12 05:25 to 05:27": how many failed and over which span, in the project's format.
  const waitTries = (() => {
    if (!waitFailure) return null;
    const failed = failureAttempts(post, waitFailure.lane || null).filter((a) => !a.ok && a.at).map((a) => a.at).sort();
    if (!failed.length) return null;
    const from = failed[0];
    const to = failed[failed.length - 1];
    const sameDay = fmtDayMonth(from) === fmtDayMonth(to);
    return tCount(t, 'postDetail.wait.tries', failed.length, { count: failed.length, from: fmtDayMonthTime(from), to: sameDay ? fmtTime(to) : fmtDayMonthTime(to) });
  })();
  const bodyLeft = (
    <>
      {/* WHY IT DID NOT PUBLISH, above everything. The reason has always existed - the
          platform's own words, cached in state.cloudFailures or the post's attempt log -
          and until now no surface read either one: a stuck post showed a red "Overdue"
          pill, which tells the owner pendpost was not running and sends them to start a
          scheduler that is already running. Three answers in one block: what happened
          (the lane refused it), why (the platform's own sentence, quoted rather than
          paraphrased into something less true), and the one action that gets out of it. */}
      {issue ? (
        /* A post that is Blocked or Waiting on you: what happened, why, and its ONE fix
           (IssueCard, lib/postIssue.js). The detail hands the card its own flows for the
           three verbs that need this dialog's context (the delete confirms, the hand-off
           that knows the open targets, the lane-scoped mark-as-posted). */
        <IssueCard
          post={post}
          issue={issue}
          onNavigate={onNavigate}
          onEdit={editable ? onEdit : undefined}
          onDiscard={guard(onDelete)}
          onHandOff={guard(() => onHandOff([failure?.lane].filter(Boolean)))}
          onMarkPosted={guard(() => onMarkPosted(isMixed && failure?.lane ? failure.lane : undefined))}
          handedOff={handedOff}
          validate={platformValidate}
          clientName={activeClient?.displayName || null}
        />
      ) : null}
      {issue && (failure || waitFailure) ? <AgentDiagnosis post={post} diagnosis={diagnosis} renderAction={renderAgentAction} /> : null}
      {maybeOut ? <MaybeOut post={post} lane={failure.lane} name={PLATFORM_META[failure.lane].label} page={failure.lane === 'linkedin' && /\d+$/.test(accounts?.linkedin?.orgUrn || '') ? `https://www.linkedin.com/company/${accounts.linkedin.orgUrn.match(/\d+$/)[0]}/posts/` : null} onDone={refresh} /> : issue ? null : failure ? (
        /* A failure that asks nothing of the owner yet: pendpost is still retrying, the held
           post's footer "Try again" is the recovery, or the re-fire budget is spent and the
           way out is posting it by hand. */
        <div
          role={failureRetrying ? 'status' : 'alert'}
          data-failure-banner=""
          className={`space-y-2 rounded-xl px-3 py-2.5 ring-1 ${failureRetrying ? 'bg-zinc-500/10 ring-zinc-500/20' : 'bg-red-500/10 ring-red-500/25'}`}
        >
          <p className={`flex items-start gap-1.5 text-xs font-bold ${failureRetrying ? STATUS_INK.ok : 'text-red-700 dark:text-red-300'}`} title={failureCopy && !failureCopy.known ? failureCopy.raw || undefined : undefined}>
            {failureRetrying
              ? <RefreshCw size={13} aria-hidden="true" className="mt-px shrink-0" />
              : <ShieldX size={13} aria-hidden="true" className="mt-px shrink-0" />}
            {t('postDetail.failure.title', { lane: PLATFORM_META[failure.lane]?.label || failure.lane || t('postDetail.failure.laneUnknown') })}
            {failureAt ? (
              <span className="mt-px shrink-0 font-normal opacity-70">{fmtRelative(failureAt)}</span>
            ) : null}
          </p>
          {failureWhy ? (
            <p
              data-failure-why=""
              className="select-text break-words text-[11px] text-zinc-600 dark:text-zinc-300"
              title={rawWhy ? undefined : failureCopy?.raw || undefined}
            >
              {failureWhy}
            </p>
          ) : null}
          <RetryLine retry={failureRetry} />
          {/* empty:hidden: with nothing to say and no button (the held upload-limit sentence
              above already said it), the row takes no room. */}
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {/* A 14rem basis: on a phone the action wraps under the sentence instead of
                squeezing it into a one-word column. */}
            {failureLine ? (
              <p className="min-w-0 flex-[1_1_14rem] text-[11px] text-zinc-600 dark:text-zinc-300">
                {t(failureLine, { lane: failureLaneName })}
              </p>
            ) : null}
            {/* The ONE recommended next action for the class (lib/failurePrompt.js). */}
            {failureCls === 'stopped' ? (
              <ActionButton
                variant="subtle"
                icon={CheckCheck}
                labels={{ idle: (isMixed && failure.lane) ? t('postDetail.action.markLaneIdle', { lane: PLATFORM_META[failure.lane]?.label || failure.lane }) : t('postDetail.action.markIdle'), loading: t('postDetail.action.markLoading'), success: t('postDetail.action.markSuccess'), error: t('postDetail.error.generic') }}
                onAction={guard(() => onMarkPosted((isMixed && failure.lane) ? failure.lane : undefined))}
              />
            ) : failureCls === 'content' || failureCls === 'reconnect' ? (
              <IssueFixButton issue={classIssue(failureCls === 'content' ? 'edit' : 'reconnect')} post={post} onNavigate={onNavigate} onEdit={editable ? onEdit : undefined} size="sm" />
            ) : failureCls === 'setup' && typeof onNavigate === 'function' ? (
              <Button size="sm" variant="subtle" className={TAP_TARGET} onClick={() => onNavigate('setup', setupIdOf(failureLane))}>
                <Wrench size={13} aria-hidden="true" />
                {t('postDetail.failure.openSetup')}
              </Button>
            ) : null}
            {/* Copy prompt for your agent: the recommended action itself when the platform's
                answer does not say what to change, a glyph beside the action otherwise. */}
            {agentAnswered && failureCls !== 'unknown' ? null : <CopyPromptButton prompt={failurePrompt(failureCls)} labeled={failureCls === 'unknown'} />}
          </div>
          {/* Reason, attempts, the held line, THEN the agent's look (side-by-side round 3). */}
          <AgentDiagnosis post={post} diagnosis={diagnosis} renderAction={renderAgentAction} />
          <FailureDetails failure={rawWhy ? { ...failure, message: null } : failure} attempts={failureRows} failedCount={failureFailed} />
        </div>
      ) : waitFailure ? (
        /* A failure pendpost rides out on its own (YouTube's daily upload limit): neutral ink,
           what happened, when it tries again, the agent's look, and Try now. */
        <div role="status" data-wait-banner="" className="space-y-2 rounded-xl bg-zinc-500/10 px-3 py-2.5 ring-1 ring-zinc-500/20">
          <p className={`flex items-start gap-1.5 text-xs font-bold ${STATUS_INK.ok}`}>
            <Clock size={13} aria-hidden="true" className="mt-px shrink-0" />
            {t(waitUpload ? 'postDetail.wait.uploadLimit' : 'postDetail.wait.retry', { lane: waitLaneName })}
          </p>
          {/* Each thing once: what happened and when pendpost tries again, then the tries. */}
          <p data-wait-body="" className="select-text break-words text-xs text-zinc-600 dark:text-zinc-300">
            {waitUpload
              ? t('postDetail.wait.uploadLimitBody', { lane: waitLaneName, when: fmtSoon(waitAt) })
              : `${humanizeFailure(waitFailure, t).text} ${t('postDetail.wait.next', { when: fmtSoon(waitAt) })}`}
            {waitTries ? ` ${waitTries}` : ''}
          </p>
          <AgentDiagnosis post={post} diagnosis={diagnosis} renderAction={renderAgentAction} extra={agentAnswered && agentAction(diagnosis, t).type !== 'try_again' ? waitTryNow : null} />
          {agentAnswered ? null : (
            <div className="flex flex-wrap items-center gap-2">
              {waitTryNow}
              <CopyPromptButton prompt={() => agentPrompt({ post, failure: waitFailure, cls: 'wait', findings: validatorFindings(platformValidate, waitFailure.lane || null), attempts: failureAttempts(post, waitFailure.lane || null), failedCount: failedAttemptCount(post, waitFailure.lane || null), clientName: activeClient?.displayName || null, laneName: waitLaneName })} />
            </div>
          )}
          <FailureDetails failure={waitFailure} attempts={failureAttempts(post, waitFailure.lane || null)} failedCount={failedAttemptCount(post, waitFailure.lane || null)} />
        </div>
      ) : null}
      {/* WHERE THIS POST GOES, first. The one post type whose whole meaning lives
          somewhere else (a Radar reply) and the one the operator must publish by hand
          (a hand-off lane) share a failure mode: the destination was invisible or
          buried, so the screen asked for a decision about a place it never named.
          The affordance is ONE content-width pill button per destination (icon +
          "Post it on r/mcp" + external glyph) - name and link collapsed into one
          control, never a full-width row with a small link exiled to the far edge.
          The reply quote box keeps its width (the excerpt earns it) but its open
          link wears the same pill: one visual answer to "open this elsewhere". */}
      {post.radarReplyTo ? (
        <Section title={t('postDetail.replyTo.title')}>
          <div className={`rounded-xl px-3 py-2 ${INNER_SURFACE}`}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {PLATFORM_META[post.radarReplyTo.source] ? (
                (() => { const M = PLATFORM_META[post.radarReplyTo.source]; return <M.Icon size={13} className={M.color} aria-hidden="true" />; })()
              ) : null}
              {post.radarReplyTo.author ? <span className="font-bold">{post.radarReplyTo.author}</span> : null}
              {post.radarReplyTo.community ? <span className="text-zinc-600 dark:text-zinc-400">{post.radarReplyTo.community}</span> : null}
              {/* A reply queued before the context snapshot existed knows only its URL. Show
                  it: the row would otherwise be a lone glyph and a link floating apart, and
                  the address is the one true thing we have. Never a stand-in for the quote. */}
              {!post.radarReplyTo.author && !post.radarReplyTo.community ? (
                <span className="truncate text-zinc-600 dark:text-zinc-400">{post.radarReplyTo.url.replace(/^https?:\/\//, '')}</span>
              ) : null}
              {/* No dead end: the thread opens where it lives. Always rendered, because a
                  reply queued before the context snapshot existed has the link and nothing
                  else - and a link is honest where an invented quote would not be. */}
              <a href={mastodonThreadUrl(post.radarReplyTo, accounts)} target="_blank" rel="noreferrer" className={`ml-auto ${DEST_PILL_BRAND}`}>
                {t('postDetail.replyTo.open')}
                <ExternalLink size={11} aria-hidden="true" />
              </a>
            </div>
            {post.radarReplyTo.excerpt ? (
              <p className="mt-1.5 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-300">{post.radarReplyTo.excerpt}</p>
            ) : null}
          </div>
        </Section>
      ) : destinationTargets.length > 0 && post.derivedState !== 'posted' ? (
        <div className="space-y-1.5">
          <span className={EYEBROW}>{t('postDetail.handOff.destinationTitle')}</span>
          <div className="flex flex-wrap items-center gap-2">
            {destinationTargets.map((tgt) => {
              const M = PLATFORM_META[tgt.platform];
              const name = tgt.label || M?.label || tgt.platform;
              if (tgt.url) {
                return (
                  <a key={tgt.platform} href={tgt.url} target="_blank" rel="noreferrer" className={DEST_PILL_BRAND}>
                    {M ? <M.Icon size={13} aria-hidden="true" /> : null}
                    {t(tgt.truncated ? 'postDetail.handOff.targetPaste' : 'postDetail.handOff.target', { target: name })}
                    <ExternalLink size={11} aria-hidden="true" />
                  </a>
                );
              }
              if (tgt.reason === 'noSubreddit') {
                /* The three answers in one control: no subreddit is set (what), so no
                   submit link can be built (why), choose one in the editor (way out). */
                return (
                  <button
                    key={tgt.platform}
                    type="button"
                    onClick={() => onEdit(post)}
                    className={`${DEST_PILL} bg-amber-500/10 text-amber-700 ring-amber-500/30 hover:bg-amber-500/20 dark:text-amber-300`}
                  >
                    {M ? <M.Icon size={13} aria-hidden="true" /> : null}
                    {t('postDetail.handOff.noSubreddit')}
                  </button>
                );
              }
              return null;
            })}
          </div>
        </div>
      ) : null}
      {editable && (post.heldBetas || []).length ? <BetaOffLine post={post} change={onNetChange} /> : null}
      {/* Quick edit (single edit surface): platforms + format + schedule live
          inline, staged into the same dirty->Save model as the text fields, so
          routine changes never need the full Composer. */}
      {editable ? (
        <section className="space-y-4">
          {/* Only a post on the composer's own platforms gets the picker: a Bluesky Radar reply
              has none, and its heading stood over an empty row (planner judge round 2). */}
          {showPlatformPicker ? (
          <fieldset className="space-y-1.5">
            <legend className={EYEBROW}>{t('composer.field.platforms')}</legend>
            <div className="flex flex-wrap gap-1.5">
              {pickerPlatforms.map((p) => {
                const meta = PLATFORM_META[p];
                if (!meta) return null;
                const active = platformsDraft.includes(p);
                const { Icon } = meta;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPlatformsDraft((prev) => (prev.includes(p) ? prev.filter((q) => q !== p) : PLATFORMS.filter((q) => prev.includes(q) || q === p)))}
                    aria-pressed={active}
                    className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-bold ring-1 transition ${
                      active
                        ? 'bg-brand/10 text-brand ring-brand/30 dark:bg-brand-light/10 dark:text-brand-light dark:ring-brand-light/30'
                        : 'text-zinc-500 ring-zinc-900/10 hover:bg-zinc-200/40 dark:text-zinc-400 dark:ring-white/10 dark:hover:bg-zinc-800/40'
                    }`}
                  >
                    <Icon size={13} className={active ? meta.color : ''} aria-hidden="true" />
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
          ) : null}
          <div className="grid grid-cols-1 gap-3 min-[440px]:grid-cols-2">
            <div className="space-y-1.5">
              <label className={EYEBROW} htmlFor="detail-type">{t('composer.field.format')}</label>
              {/* A12: offer only the formats the chosen lane(s) can publish (union
                  across platforms; full list when none) - a text lane never lists
                  Reel/Story. The current value stays listed even if now invalid, so
                  a platform change never silently rewrites the format. */}
              <Select id="detail-type" value={typeDraft} onChange={(e) => setTypeDraft(e.target.value)} className={`${FIELD} w-full h-10`}>
                {TYPES.filter((ty) => ty === typeDraft || (platformsDraft.length ? platformsDraft.some((p) => formatsForPlatform(p).includes(ty)) : true)).map((ty) => (
                  <option key={ty} value={ty}>{typeOptionLabel(t, platformsDraft, ty)}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className={EYEBROW}>{t('composer.field.schedule')}</label>
              <PlannedTime value={scheduleDraft} onChange={setScheduleDraft} disablePast slots={{ campaign: post.campaign, postId: post.id, platforms: platformsDraft, clientId: post.clientId }} triggerClassName={`${FIELD} w-full h-10`} />
            </div>
          </div>
          {/* A clash with its two ways out, or the one-press move to the next free slot. Both act at
              once with Undo, like the list row. With other edits open they only fill the time field,
              because a move would reload the post and drop them. */}
          {post.clash?.length
            ? <ClashLine post={post} onSlot={anyDirty ? setScheduleDraft : null} />
            : <NextSlotButton post={post} platforms={platformsDraft} onSlot={anyDirty ? setScheduleDraft : null} />}
          <PostSuggestion post={post} platforms={platformsDraft} onSlot={anyDirty ? setScheduleDraft : null} />
        </section>
      ) : null}

      {/* Platform-relevant content, primary text first: only the fields a targeted
          platform actually posts appear (YouTube leads with title + description, X
          with its tweet text, meta with the caption) - never an empty "Bildtext" on
          a lane that has none. Each is inline-editable with the shared dirty->Save. */}
      {visibleContentFields.length ? (
        <section className="space-y-4">
          {shownContentFields.map((f) => {
            const val = drafts[f.key] ?? '';
            const isOverride = OVERRIDE_KEYS.has(f.key);
            const clash = conflicts.find((c) => c.key === f.key);
            if (clash) {
              const settle = () => setConflicts((l) => l.filter((c) => c.key !== f.key));
              return <TextConflict key={f.key} label={t(`postDetail.field.${f.key}`)} mine={val} theirs={clash.theirs} onMine={settle} onTheirs={() => { setDraft(f.key, clash.theirs); settle(); }} />;
            }
            return (
              <ContentField
                key={f.key}
                label={t(`postDetail.field.${f.key}`)}
                platforms={f.platforms}
                showIcons={f.platforms.length > 0 && f.platforms.length !== targetCount}
                hint={isOverride ? (val.trim() ? t('postDetail.field.overrideSet') : t('postDetail.field.overrideEmpty')) : null}
                kind={f.kind}
                mono={f.mono}
                value={val}
                onChange={(v) => setDraft(f.key, v)}
                editable={editable}
                placeholder={f.key === 'caption' ? t('postDetail.caption.empty') : t('postDetail.field.empty')}
              />
            );
          })}
          {tuckedFields ? (
            <button
              type="button"
              data-more-fields={tuckedFields}
              aria-expanded={false}
              onClick={() => setMoreFields(true)}
              className={`${TAP_TARGET} -my-1 inline-flex items-center gap-1 rounded-lg px-1 py-1 text-xs font-semibold text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white`}
            >
              <ChevronDown size={13} aria-hidden="true" />
              {tCount(t, 'postDetail.moreFields', tuckedFields)}
            </button>
          ) : null}
        </section>
      ) : null}

      {/* The flair picker, IN the detail (canon: edit in place; prevent at the control).
          The Composer's picker verbatim - same hook, same four states, same locale keys -
          staged into the shared dirty->Save model like every other quick-edit field. The
          blockers panel's "Choose a flair" action focuses this select, so the advisory,
          the control, and the save are one loop that never leaves the modal. */}
      {/* US-PRE-11: without a subreddit there are no flairs to pick, and the old
          placeholder only told the operator to go set one "in the editor" while
          they stood in the editor - so the whole section stays hidden until a
          subreddit exists. */}
      {editable && redditTargeted && flairSubreddit ? (
        <div className="space-y-1.5">
          <span className={EYEBROW}>{t('composer.field.redditFlair')}</span>
          {redditFlairsLoading ? (
            <Select aria-label={t('composer.field.redditFlair')} disabled className={`${FIELD} w-full`}>
              <option>{t('composer.reddit.flairLoading')}</option>
            </Select>
          ) : redditFlairsUnavailable ? (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('composer.reddit.flairUnavailable', { sub: flairSubreddit })}</p>
          ) : redditFlairs.length ? (
            <Select
              ref={flairSelectRef}
              aria-label={t('composer.field.redditFlair')}
              value={flairDraft.id}
              onChange={(e) => {
                const picked = redditFlairs.find((f) => f.id === e.target.value);
                // flair_text only rides an EDITABLE template (Reddit ignores it otherwise).
                setFlairDraft({ id: e.target.value, text: picked && picked.editable ? (picked.text || '') : '' });
              }}
              className={`${FIELD} w-full`}
            >
              <option value="">{t('composer.reddit.flairNone')}</option>
              {redditFlairs.map((f) => (
                <option key={f.id} value={f.id}>{f.text || f.id}</option>
              ))}
            </Select>
          ) : (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('composer.reddit.flairEmpty', { sub: flairSubreddit })}</p>
          )}
        </div>
      ) : null}

      {/* The read-only flair chip yields to the picker above - one answer per job. */}
      {contentExtras.length ? <PostExtras post={post} extras={editable && redditTargeted ? contentExtras.filter((e) => e.key !== 'redditFlairId') : contentExtras} t={t} /> : null}


      <Section title={t('postDetail.section.delivery')}>
        {/* P11: a lane this post publishes on failed its last publish. */}
        <AtRiskLine post={post} posts={posts} onOpenPost={onOpenPost} />
        {/* US-PRE-10: the summary line covers only the still-CONNECTED pending
            lanes (their delivery mechanism). A disconnected lane speaks for itself
            in its own row below - blocked label + the one recovering action -
            instead of a second sentence up here saying the same thing. */}
        {deliveryHint ? (
          <p className={`mb-1.5 flex items-center gap-1.5 text-[11px] ${deliveryHint.tone === 'local' ? 'text-amber-700 dark:text-amber-300' : 'text-zinc-500 dark:text-zinc-400'}`}>
            {deliveryHint.tone === 'local'
              ? <Power size={11} aria-hidden="true" className="shrink-0" />
              : deliveryHint.viaCloud
                ? <CloudIcon size={11} aria-hidden="true" className="shrink-0" />
                : <CalendarClock size={11} aria-hidden="true" className="shrink-0" />}
            {deliveryHint.tone === 'local'
              ? (pdf || (post.platforms.includes('bluesky') && !isRadarReply(post))) && post.cloudFires === false ? t('net.post.thisMac') : t(deliveryHint.becauseFormat ? 'postDetail.delivery.needsLocalFormat' : 'postDetail.delivery.needsLocal', {
                platforms: deliveryHint.platforms.map((p) => PLATFORM_META[p].label).join(', '),
                format: t(`type.${post.type}`),
              })
              : t('postDetail.delivery.autoAll')}
          </p>
        ) : null}
        <ul className="space-y-1.5">
          {[...new Set([...post.platforms, ...(post.nativeOpen || []).map((o) => o.platform)])].map((p) => {
            const meta = PLATFORM_META[p];
            const raw = platformState(post, p, t);
            if (!meta) return null;
            // The network refused the PDF or a name: nothing is on its way there until he acts.
            const refused = raw.tier === 'pending' && failure?.lane === p && ['li_file_refused', 'ig_name_refused'].includes(failure?.code);
            const state = refused ? { ...raw, text: t('net.post.notOut') } : raw;
            // US-PRE-10: a lane that cannot publish never says "Pending". An
            // unconnected lane's row reads the blocked-class label with the one
            // recovering action (the broken-lanes error model), so the row and
            // the truth agree. The manual paste lane (MANUAL_LANES) reads the hand-off word
            // instead, the same word as the header pill (postStatusWord): posting it by
            // hand is its path, not a block.
            const offline = state.tier === 'pending' && offlineLanes.includes(p);
            const paste = offline && MANUAL_LANES.has(p);
            const blocked = offline && !paste;
            // D8: ONE "{platform} verbinden" control per blocked lane. When the
            // Before-publishing card offers its setup link, that link is the control and
            // this row says only "Blockiert"; otherwise the row's own words are the control.
            const canNavigate = typeof onNavigate === 'function';
            // The IssueCard above carries this lane's connect: the row then says only
            // "Blockiert" (one control per job, D8), whatever the card below offers.
            const issueCovers = blocked && Boolean(connectLanes?.has(p));
            const cardLink = canNavigate && setupLinkOffered(platformValidate, p, onNavigate);
            const { Icon } = meta;
            const verify = platformVerify(post, p, t);
            // "Also as story": the lane's story rides this same row as one more line
            // (posted, failed, or still to come). null when the lane carries no story.
            const story = storyState(post, p);
            const stateCls = state.tier === 'done'
              ? STATUS_INK.ok
              : state.tier === 'warn' || blocked
                ? 'text-amber-700 dark:text-amber-300'
                : paste
                  ? 'text-sky-700 dark:text-sky-300'
                  // zinc-600: the row is INNER_SURFACE (zinc-100), where zinc-500 is 4.40:1.
                  : 'text-zinc-600 dark:text-zinc-400';
            const verifyCls = STATUS_INK[verify?.tone] || STATUS_INK.warn;
            const VerifyIcon = verify?.tone === 'ok' ? ShieldCheck : verify?.tone === 'err' ? ShieldX : ShieldAlert;
            const verifySr = verify?.tone === 'ok'
              ? t('postDetail.verify.toneOk')
              : verify?.tone === 'err'
                ? t('postDetail.verify.toneErr')
                : t('postDetail.verify.toneWarn');
            return (
              <li key={p} className={`rounded-xl px-3 py-2 ${INNER_SURFACE}`}>
                <div className="flex items-center gap-2.5">
                  <Icon size={15} className={meta.color} aria-hidden="true" />
                  <span className="flex-1 text-sm font-bold">
                    {meta.label}
                    {/* WHICH account this lane publishes to, at the moment of the
                        decision. Always rendered when it is known, never folded into
                        deliveryHint above: that hint is null for every already-approved,
                        fully-handed-off post, which is exactly when it matters. For a
                        published post the platform's OWN word wins (the verify read-back
                        reports the account that actually holds the media), because that
                        is evidence rather than intent. */}
                    {laneAccount(p) ? (
                      <span className="ml-1.5 font-normal text-[11px] text-zinc-600 dark:text-zinc-400">{laneAccount(p)}</span>
                    ) : null}
                  </span>
                  <span className={`flex items-center gap-1 text-[11px] ${refused ? `font-bold ${STATUS_INK.err}` : stateCls}`}>
                    {state.tier === 'done' ? <CheckCircle2 size={11} aria-hidden="true" /> : null}
                    {offline ? <PlugZap size={11} aria-hidden="true" /> : null}
                    {state.tier === 'done' ? <span className="sr-only">{t('postDetail.platform.publishedSr')}: </span> : null}
                    {state.tier === 'warn' ? <span className="sr-only">{t('postDetail.platform.warnSr')}: </span> : null}
                    {blocked ? (
                      issueCovers || cardLink ? t('status.blocked')
                      : canNavigate ? (
                        <button
                          type="button"
                          onClick={() => onNavigate('setup', p)}
                          className={`${TAP_TARGET} rounded font-bold hover:underline`}
                        >
                          {t('postDetail.delivery.blocked', { platform: meta.label })}
                        </button>
                      )
                      : t('postDetail.delivery.blocked', { platform: meta.label })
                    ) : paste ? t('approval.postYourself') : state.text}
                  </span>
                  {/* Spec 51 (D2): the static signed-receipt glyph, sourced from
                      post.receipt[p] (plan_get, no new call). Once the operator runs
                      the existing Verify action, the SAME response overlays its
                      provenance onto this same row - no new tool, chip, or call. */}
                  {post.receipt?.[p] ? (
                    <ReceiptGlyph
                      receipt={post.receipt[p]}
                      provenance={verifyResult?.verify?.platforms?.[p]}
                    />
                  ) : null}
                  {/* One control per job: a blocked lane's control is its own row words
                      (above) or the card's link, never this wrench. The wrench stays only
                      on a manual paste lane, where connecting is an optional upgrade, and
                      yields when the Before-publishing card already offers the link. */}
                  {paste && canNavigate && !cardLink ? (
                    <Tip label={t('approvals.card.connectTip', { platforms: meta.label })}>
                      <button
                        type="button"
                        onClick={() => onNavigate('setup', p)}
                        aria-label={t('approvals.card.connectTip', { platforms: meta.label })}
                        className="shrink-0 rounded-lg p-1 text-zinc-600 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60"
                      >
                        <Wrench size={12} aria-hidden="true" />
                      </button>
                    </Tip>
                  ) : null}
                  {state.tier === 'warn' && state.warn ? (
                    <IconBadge icon={CalendarClock} tone="warn" label={state.warn} />
                  ) : null}
                </div>
                {p === 'linkedin' && hasNetFiles(post) ? (
                  <LinkedInLine post={post} refused={failure?.lane === 'linkedin' && failure?.code === 'li_file_refused'} change={state.tier === 'done' ? null : onNetChange} onEdit={editable ? () => onEdit(post) : null} />
                ) : null}
                {p === 'instagram' && hasIgPeople(post) ? (
                  <InstagramLine post={post} out={state.tier === 'done'} refused={failure?.lane === 'instagram' && failure?.code === 'ig_name_refused'} change={state.tier === 'done' ? null : onNetChange} />
                ) : null}
                {state.note ? <p className={`mt-1 pl-[25px] text-[11px] ${stateCls}`}>{state.note}</p> : null}
                {verify ? (
                  <div className="mt-1 flex items-center gap-2 pl-[25px] text-[11px]">
                    <span className={`flex items-center gap-1 ${verifyCls}`}>
                      <VerifyIcon size={11} aria-hidden="true" />
                      <span className="sr-only">{verifySr}: </span>
                      {verify.label}
                    </span>
                    {verify.permalink ? (
                      <a href={verify.permalink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-brand hover:underline dark:text-brand-light">
                        <ExternalLink size={11} aria-hidden="true" /> {t('postDetail.verify.viewLink')}
                      </a>
                    ) : null}
                    {/* Measured post-publish: the rendition Instagram actually serves
                        (media_url ffprobe). Self-hides for non-IG lanes and unmeasured posts. */}
                    {p === 'instagram' ? <ServedBadge served={post.verify?.platforms?.instagram?.served} /> : null}
                  </div>
                ) : null}
                {story ? (
                  <div className="mt-1 flex items-center gap-2 pl-[25px] text-[11px]">
                    <span
                      className={`flex items-center gap-1 ${story.state === 'posted' ? STATUS_INK.ok : story.state === 'failed' ? STATUS_INK.err : 'text-zinc-600 dark:text-zinc-400'}`}
                      title={story.state === 'failed' && story.message ? story.message : undefined}
                    >
                      {story.state === 'posted' ? <CheckCircle2 size={11} aria-hidden="true" /> : null}
                      {story.state === 'failed' ? <AlertTriangle size={11} aria-hidden="true" /> : null}
                      {t(`postDetail.story.${story.state}`)}
                    </span>
                  </div>
                ) : null}
                {/* dim-3 M5: this post's stored metric chips, beside its verify
                    chips - measuring happens where approving/verifying already do.
                    Reuses the Insights MetricChips (primary + "+N", delta badges),
                    so the two panels never fork a renderer. A mock-lane row carries
                    a tiny badge (consuming the orphaned per-item `mode` field) so
                    fabricated mock numbers stop looking identical to live ones. */}
                {metricsByPlatform[p] ? (
                  <div className="mt-1.5 flex items-center gap-1.5 pl-[25px]">
                    {metricsByPlatform[p].mode === 'mock' ? (
                      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300" title={t('postDetail.metrics.mockTip')}>
                        {t('postDetail.metrics.mock')}
                      </span>
                    ) : null}
                    <MetricChips entry={metricsByPlatform[p]} metricLabel={metricLabel} t={t} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {post.verify?.at ? (
          <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">{t('postDetail.verify.lastChecked', { when: fmtFull(post.verify.at) })}</p>
        ) : null}
        <p role="status" aria-live="polite" className="sr-only">
          {post.verify ? t('postDetail.verify.announce', { live: verifyLive, total: verifyChecked.length }) : ''}
        </p>
        {/* CI-1: a posted post is already live - the pre-publish "Before publishing"
            advisory (platform_validate/presubmit/media-spec problems) is noise once
            there is nothing left to fix before a publish that already happened.
            Suppressed for posted only; every non-posted state keeps the full panel. */}
        {!isPosted ? (
          <PlatformBlockers platformValidate={blockersValidate} presubmit={presubmitCheck} validateMedia={validateMedia} approval={post.approval} editedSinceApproval={post.editedSinceApproval} showApproval={false} onNavigate={onNavigate} onFix={editable && redditTargeted ? () => { const el = flairSelectRef.current; if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } else { onEdit(post); } } : undefined} onEdit={editable ? () => onEdit(post) : undefined} className="mt-1.5" />
        ) : null}
      </Section>

      {/* The inbound-engagement (inbox) thread panel (spec 02, Pattern P6).
          US-CMT-10: the entry point is a VISIBLE quiet control here in the body
          (a headline capability, not an overflow secret); pull-on-demand stays -
          the panel and its comment read only load once opened. The
          number is who still waits for an answer here, the same as in the Planner. */}
      {canComment && !showComments ? (
        <button
          type="button"
          onClick={() => setShowComments(true)}
          className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-bold ${INNER_SURFACE} transition hover:ring-brand/40`}
        >
          <MessageSquare size={14} aria-hidden="true" className="text-zinc-600 dark:text-zinc-400" />
          {t('postDetail.menu.comments')}<PostWaiting post={post} />
          <ChevronRight size={13} aria-hidden="true" className="ml-auto text-zinc-600 dark:text-zinc-400" />
        </button>
      ) : null}
      {canComment && showComments ? (
        <CommentsPanel campaign={post.campaign} postId={post.id} enabled={showComments} xLimit={accounts?.x?.postLimit} onNavigate={onNavigate} />
      ) : null}

      {/* "Add to playlist" picker (spec 15, Pattern P3+P4+P9): opened from the ⋯ menu
          on a published YouTube post. Pull-on-demand; create+add reuses the SAME
          mutation -> invalidateQueries(['plans']) path as every other write. */}
      {canPlaylist && showPlaylist ? (
        <PlaylistPanel campaign={post.campaign} postId={post.id} enabled={showPlaylist} />
      ) : null}

      {/* Low-frequency detail, shown inline (each row self-labels; no chevron).
          The first comment is now an editable content field above when relevant
          (IG feed); the approval note + media file stay read-only here. */}
      {post.approvalNote ? (
        <div className="space-y-1">
          <p className={EYEBROW}>{t('postDetail.section.approvalNote')}</p>
          <p className={`whitespace-pre-wrap rounded-xl p-3 text-sm ${INNER_SURFACE}`}>{approvalNoteText(post.approvalNote, t)}</p>
        </div>
      ) : null}
      {/* The file row: name, size, present/missing, and on a video post the
          media-after-posting choice (docs/specs/media-cleanup.md 5.6). */}
      {post.media.file ? <MediaFileRow post={post} /> : null}
      {/* Spec 05: the album's slide strip used to live HERE, as a read-only grid that
          was blind to the 0-slide and 1-slide cases and sat in the left column while the
          media pane showed a red "no media" error. Both are now the ONE album render in
          the media pane (ui/CarouselPreview), where the strip is the viewer's navigation
          rather than a second, disconnected picture of the same slides. */}
    </>
  );

  // The media column (two-column) or inline block (single-column): the preview
  // plus, for a VIDEO-backed editable post, the cover override editor.
  //
  // The cover editor is video-only, and gating it on the media (isImageMedia) rather
  // than on post.type is what keeps it honest: PostPreview one line up branches on
  // exactly the same helper, so the editor can never appear over an <img>. On a still
  // image the whole Section was not just mislabeled, it was dead: no <video> mounts,
  // so coverSec stayed at its initial 0 (hence the "0.0s als Titelbild" label) and
  // onCoverFrame threw the canceled sentinel that ActionButton swallows silently. Its
  // hint ("scrub the video...") named a video that was not there, and no lane can take
  // a cover for a feed image anyway (lib/covers.mjs coverApplicability).
  const mediaBlock = (
    <>
      {/* onEdit is what turns the album's empty/under-count/missing-slide states from
          dead ends into recoverable ones: the same "open in the editor" action the ⋯ menu
          offers, present as a control inside the state that needs it. */}
      <PostPreview key={`${post.campaign}-${post.id}`} post={post} videoRef={videoRef} onEdit={editable ? () => onEdit(post) : undefined} />
      {pdf ? <PostPdf post={post} named={(post.platforms || []).length > 1} /> : null}
      {/* US-MEDIA-UP: swap the underlying media right here - upload, drop, or pick a
          library file - the same VideoPicker the editor uses, so a fresh clip no
          longer needs an "open in editor" detour. Single-media only (a carousel edits
          its slides in the Composer); the cover editor below stays a separate box. */}
      {editable && postNeedsMedia(post) && post.type !== 'carousel' ? (
        <ChangeMediaField post={post} onChange={onChangeMedia} />
      ) : null}
      {post.media.url && editable && !isImageMedia(post.media) ? (
        <Section title={t('postDetail.section.cover')}>
          <div
            className={`space-y-2 rounded-xl p-2.5 ${INNER_SURFACE} ${dragOver ? 'ring-2 ring-brand' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              onCoverFile(e.dataTransfer.files?.[0]);
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Tip label={t('postDetail.cover.frameTip')}>
                <ActionButton
                  icon={Camera}
                  ariaLabel={t('postDetail.cover.frameTip')}
                  labels={{ idle: t('postDetail.cover.frameIdle', { seconds: coverSec.toFixed(1) }), loading: t('postDetail.cover.frameLoading'), success: t('postDetail.cover.frameSuccess'), error: t('postDetail.error.generic') }}
                  onAction={guard(onCoverFrame)}
                />
              </Tip>
              <Tip label={t('postDetail.cover.uploadTip')}>
                <button type="button" onClick={() => fileInputRef.current?.click()} aria-label={t('postDetail.cover.uploadAria')} className={`${ACTION_BTN} bg-zinc-200/60 hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:hover:bg-zinc-700/60`}>
                  <ImagePlus size={13} aria-hidden="true" />
                  {t('postDetail.cover.uploadIdle')}
                </button>
              </Tip>
              {post.cover ? (
                <Tip label={t('postDetail.cover.removeTip')}>
                  <button type="button" onClick={onCoverClear} aria-label={t('postDetail.cover.removeAria')} className={`${ACTION_BTN} text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60`}>
                    <ImageOff size={13} aria-hidden="true" />
                    {t('postDetail.cover.removeIdle')}
                  </button>
                </Tip>
              ) : null}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label={t('postDetail.cover.fileInputAria')}
                className="hidden"
                onChange={(e) => {
                  onCoverFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
            <p className="text-[10px] text-zinc-600 dark:text-zinc-400">
              {t('postDetail.cover.hint')}
            </p>
            {gridCropInfo(post).cropped ? (
              <p className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-700 dark:text-amber-300">
                <Crop size={12} className="mt-px shrink-0" aria-hidden="true" />
                <span>{t('postDetail.cover.gridHint', { platforms: gridCropInfo(post).platforms.map((x) => PLATFORM_META[x.platform]?.label || x.platform).join(', ') })}</span>
              </p>
            ) : null}
            <div className="flex flex-wrap gap-1">
              {coverChips(post, t).map(({ p, ok, text }) => (
                <IconBadge key={p} tone={ok ? 'ok' : 'neutral'} text={PLATFORM_META[p]?.label || p} label={text} />
              ))}
            </div>
            {post.cover ? (
              <p className="flex items-center gap-1.5 text-[10px] text-zinc-600 dark:text-zinc-400">
                {post.cover.source === 'frame' ? t('postDetail.cover.activeFrame', { seconds: (post.cover.offsetMs / 1000).toFixed(1) }) : t('postDetail.cover.activeImage')}
                {post.cover.exists === false ? (
                  <IconBadge icon={FileX2} tone="warn" label={t('postDetail.cover.missing')} />
                ) : null}
              </p>
            ) : null}
          </div>
        </Section>
      ) : null}
    </>
  );

  // A post with a preview (media, link card, or article card) keeps the two-column
  // shape; a pure-text post has nothing to preview, so its body goes single-column
  // full-width instead of reserving ~38% for an empty tile.
  const hasPreview = !isText || textHasCard || pdf;
  // P3: the live post per lane, where one is provable.
  const liveLinks = Object.fromEntries((post.platforms || []).map((p) => [p, resolveLivePermalink(post, p)]).filter(([, href]) => href));

  return (
    <>
    {/* Send-zap modal (spec 20): a portal Modal layered above the PostDetail dialog,
        opened from the ⋯ menu on a published nostr note. */}
    {canZap && showZap ? (
      <ZapModal campaign={post.campaign} postId={post.id} onClose={() => setShowZap(false)} />
    ) : null}
    <Modal onClose={onClose} label={t('postDetail.dialogLabel', { id: postDisplayTitle(post) })} width="max-w-4xl">
      {/* Header (never scrolls): ONE dense identity row - client signage + status +
          approval + platform glyphs + schedule + campaign meta, all side by side to
          use the width - then only the rare thread/manual sublines. Triage + close
          sit on the right. */}
      <div>
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <ClientBand client={activeClient} />
              {/* The SAME one-word pill as the planner card and list row (postStatusWord),
                  so a post never reads "Freigegeben" there and "Geplant" here. The delivery
                  mechanism stays with the one delivery statement in the Platforms section.
                  V6: a post awaiting client sign-off never reads as overdue-red (spec 48
                  section 4.6); the awaiting chip carries the honest state. */}
              {reviewClamp ? null : <PostStatusPill post={post} setup={postSetup} word={waitUpload ? 'waitingUpload' : null} />}
              <ReviewStatusChip post={post} />
              {/* P3: a lane the post is live on is a link to the live post (its glyph plus the
                  external-link mark, "View on X" on hover); a lane still waiting is its plain
                  glyph. resolveLivePermalink only answers with a provable link, never a guess. */}
              <span className="flex items-center gap-1">
                {post.platforms.map((p) => {
                  const meta = PLATFORM_META[p];
                  if (!meta) return null;
                  const href = liveLinks[p];
                  if (!href) return <meta.Icon key={p} size={14} className={meta.color} aria-hidden="true" />;
                  const label = t('published.viewOn', { platform: meta.label });
                  return (
                    <Tip key={p} label={label}>
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={label}
                        data-live-link={p}
                        className={`${TAP_TARGET} inline-flex items-center gap-0.5 rounded-lg px-1 py-0.5 ring-1 ring-zinc-900/10 transition hover:bg-zinc-200/60 dark:ring-white/10 dark:hover:bg-zinc-700/60`}
                      >
                        <meta.Icon size={13} className={meta.color} aria-hidden="true" />
                        <ExternalLink size={11} className="text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
                      </a>
                    </Tip>
                  );
                })}
              </span>
              {/* P5: ONE timestamp. Live: when it went out. Editable: none here, the Schedule
                  field below already says when (the banner says when a failure happened). A
                  read-only post that never went out: its slot. */}
              {post.postedAt ? (
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('postDetail.postedAt', { ts: fmtFull(post.postedAt) })}</span>
              ) : !editable ? (
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{post.scheduledAt ? fmtFull(post.scheduledAt) : t('approvals.card.noSchedule')}</span>
              ) : null}
              {/* P5: the campaign as a chip; the post's own text is right below, so it is not
                  echoed here. The raw campaign / post ids stay on the tooltip. */}
              <Tip label={t('postDetail.campaignChip', { ids: `${post.campaign} / ${post.id}` })}>
                <span data-campaign-chip="" className="inline-flex min-w-0 max-w-[12rem] items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">
                  <FolderOpen size={11} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{campaignBaseLabel(post.campaign)}</span>
                </span>
              </Tip>
              {/* Advisory brand-lint badge (read-only): silent unless a target
                  platform would trip an error; never alters approve/reject. */}
              <BrandLintBadge caption={post.caption} platforms={post.platforms} />
              {post.publishedVia === 'manual' && post.externalUrl && !Object.keys(liveLinks).length ? (
                <a href={post.externalUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 rounded text-[11px] text-brand hover:underline dark:text-brand-light">
                  <ExternalLink size={11} aria-hidden="true" /> {t('postDetail.viewLink')}
                </a>
              ) : null}
            </div>
            {/* #43: the approval expiry, ONE place for the fact whether it is neutral or a
                warning: its own line under the identity row. The warning (the approval lapses
                before the slot) carries the house warning glyph, the neutral fact a clock, so
                the status is never colour alone. */}
            {approvalExpiry ? (
              <p
                data-approval-expiry={expiresBeforeSlot ? 'before-slot' : 'ok'}
                className={`flex items-start gap-1 text-[11px] ${expiresBeforeSlot ? 'text-amber-700 dark:text-amber-300' : 'text-zinc-500 dark:text-zinc-400'}`}
              >
                {expiresBeforeSlot
                  ? <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
                  : <CalendarClock size={12} className="mt-0.5 shrink-0" aria-hidden="true" />}
                <span>{expiresBeforeSlot
                  ? t('postDetail.approvalExpiresBeforeSlot', { when: fmtRelative(approvalExpiry) })
                  : t('postDetail.approvalExpires', { when: fmtRelative(approvalExpiry) })}</span>
              </p>
            ) : null}
            {/* X thread line (xReplyTo): link to the parent post, or an explicit
                missing note - a dangling reference never publishes on X. */}
            {post.xReplyTo ? (
              <p className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <CornerUpLeft size={11} className="shrink-0" aria-hidden="true" />
                {threadParent ? (
                  <button
                    type="button"
                    onClick={() => onOpenPost?.(threadParent)}
                    className="rounded text-brand hover:underline dark:text-brand-light"
                  >
                    {t('postDetail.thread.repliesTo', { id: post.xReplyTo })}
                  </button>
                ) : (
                  <span className="text-amber-700 dark:text-amber-300">{t('postDetail.thread.parentMissing', { id: post.xReplyTo })}</span>
                )}
              </p>
            ) : null}
            {post.publishedVia === 'manual' ? (
              <p className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                {t('postDetail.postedExternally')}
                {/* A hand-published post without a recorded permalink can get one
                    after the fact - without this, the detail stays linkless forever. */}
                {/* P3: a lane already linked to its live post needs no "add the link". */}
                {!post.externalUrl && !Object.keys(liveLinks).length ? (
                  <button
                    type="button"
                    onClick={onAddExternalUrl}
                    className="rounded text-brand underline-offset-2 hover:underline dark:text-brand-light"
                  >
                    {t('postDetail.addExternalUrl')}
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {hasTriage ? (
              <>
                <Tip label={t('postDetail.triage.prev')}>
                  <button type="button" onClick={goPrev} disabled={!prevPost} aria-label={t('postDetail.triage.prev')} className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/60 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                </Tip>
                <span role="status" aria-live="polite" className="whitespace-nowrap text-[11px] font-bold tabular-nums text-zinc-500 dark:text-zinc-400">
                  {t('postDetail.triage.counter', { n: triageIndex + 1, m: triage.length })}
                </span>
                <Tip label={t('postDetail.triage.next')}>
                  <button type="button" onClick={goNext} disabled={!nextPost} aria-label={t('postDetail.triage.next')} className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/60 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-700/60">
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </Tip>
              </>
            ) : null}
            <CloseButton onClose={onClose} label={t('postDetail.close')} />
          </div>
        </header>
      </div>

      {/* Meta lane paused notice (finding #2): a FB/IG post will not publish
          while the owner-controlled Meta kill switch is active. */}
      {showMetaPaused ? (
        <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
          <PauseCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {t('postDetail.metaPaused.notice')}
            {metaPauseReason ? <span className="mt-0.5 block opacity-80">{metaPauseReason}</span> : null}
          </span>
        </p>
      ) : null}

      {/* Every action failure names its reason (lib/actionError.js) and carries the same
          Copy prompt for your agent as the failure banner; a run in flight counts down. */}
      <ActionError
        error={error && error.code === 'in_flight' ? { ...error, text: t('postDetail.error.inFlight', { s: inFlightLeft }) } : error}
        boxed
        details
        onEdit={editable ? () => onEdit(post) : null}
        onNavigate={onNavigate}
        trailing={error ? (
          <CopyPromptButton
            prompt={() => actionErrorPrompt({ post, error, actionName: error.action || null, clientName: activeClient?.displayName || null })}
            className="ml-auto"
          />
        ) : null}
      />
      {/* Mastodon pin toggle (spec 31): a non-visual confirmation for screen-reader
          users, mirroring the verify announce region above (post.verify.at). */}
      {mastodonPinAnnounce ? (
        <p role="status" aria-live="polite" className="sr-only">{mastodonPinAnnounce}</p>
      ) : null}

      {/* Scrolling body: the ONLY overflow-y-auto child (min-h-0 or the footer
          collapses). A post WITH a preview uses the two-column 62/38 golden grid at
          lg - caption + platforms left, the preview (media / link-card / article-
          card) sticky on the right, stacking below lg. A pure-text post has no
          preview, so it drops to a single full-width column. MODAL_SCROLL (p-1/-m-1 on
          ALL four sides) keeps 4px of slack inside the clip box so the failure
          banner's 1px top edge and the 1px borders render fully instead of being
          cut by the scroller (overflow-x-hidden used to leave top/bottom unpadded). */}
      <div className={MODAL_SCROLL}>
        {hasPreview ? (
          <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)] lg:gap-6">
            <div className="min-w-0 space-y-5">{bodyLeft}</div>
            <div className="min-w-0 space-y-4 lg:sticky lg:top-1 lg:self-start">{mediaBlock}</div>
          </div>
        ) : (
          <div className="min-w-0 space-y-5">{bodyLeft}</div>
        )}
      </div>

      {/* Pinned footer (flex sibling, not sticky): muted secondary actions + ⋯
          overflow, primary CTA bottom-right (Z-pattern). Triage nav lives in the
          header now, next to the "n von m" counter. */}
      <div className="flex items-center gap-2 border-t border-zinc-900/5 pt-4 dark:border-white/10">
        <div className="ml-auto flex items-center gap-1.5">
          {/* ⋯ overflow FIRST - sits to the LEFT of Edit: destructive (Reject/Delete)
              + less-common actions. */}
          {menuItems.length ? (
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" aria-label={t('postDetail.more')} className={`${ACTION_BTN} text-zinc-500 hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60 ${TAP_TARGET}`}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" side="top" className="w-56">
                <div className="flex flex-col">
                  {menuItems.map((it) => (
                    <PopoverClose asChild key={it.key}>
                      <button
                        type="button"
                        onClick={() => act(it.run, it.label)}
                        className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-bold transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 ${it.danger ? 'text-red-600 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-200'}`}
                      >
                        <it.icon size={14} aria-hidden="true" />
                        {it.label}
                      </button>
                    </PopoverClose>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          ) : null}

          {/* Approval-flow CTAs keep precedence as the state primary ... */}
          {primary === 'approve' && lateAsk ? (
            <LateApproveChoice
              nextSlot={lateAsk.nextSlot}
              canMove={lateAsk.canMove}
              onCancel={() => setLateAsk(null)}
              onChoose={async (choice) => { try { await guard(onApprove, 'approve')(choice); } catch { /* the alert is set by guard */ } }}
            />
          ) : primary === 'approve' ? (
            <ActionButton
              variant="success"
              size="md"
              icon={reviewRequired ? Send : CheckCircle2}
              labels={reviewRequired
                // O2: with review.required on, the operator's approve relabels to send
                // for sign-off; the write is unchanged (onApprove -> approvePost).
                ? { idle: t('review.action.sendForSignoff'), loading: t('review.action.sending'), success: t('review.action.sent'), error: t('approvals.action.error') }
                : { idle: t('approvals.action.approve'), loading: t('approvals.action.approving'), success: t('approvals.action.approved'), error: t('approvals.action.error') }}
              onAction={guard(() => onApprove(), 'approve')}
              disabled={Boolean(error?.blocking)}
              quietError
            />
          ) : null}
          {/* The lane is not connected, so pendpost cannot post this - the operator can.
              Sky (never emerald): this is not a green "done", it is work handed back. */}
          {/* Distinct keys, deliberately: without them React reconciles the two steps as ONE
              ActionButton instance and the copy's lingering success state paints itself onto
              step two, so the button reads "posted" before the operator has posted anything.
              A remount resets the status with the label. */}
          {primary === 'handOff' ? (
            handedOff ? (
              <ActionButton key="handoff-done" variant="manual" size="md" icon={CheckCheck} labels={{ idle: t('postDetail.handOff.markIdle'), loading: t('postDetail.action.markLoading'), success: t('postDetail.action.markSuccess'), error: t('postDetail.error.generic') }} onAction={guard(onMarkPosted, 'markPosted')} />
            ) : (
              <ActionButton key="handoff-copy" variant="manual" size="md" icon={ClipboardCopy} labels={{ idle: t('postDetail.handOff.copyIdle'), loading: t('postDetail.handOff.copyLoading'), success: t('postDetail.handOff.copySuccess'), error: t('postDetail.error.generic') }} onAction={guard(onHandOff)} />
            )
          ) : null}
          {/* Fix B7: the SAME slot, relabeled per failure class - a held post's click
              must clear the hold first (onPublishNow does both), so calling it
              "Publish now" would promise a plain publish it cannot deliver. */}
          {primary === 'publishNow' ? (
            retryHeld ? (
              <Tip label={t('postDetail.action.tryAgainTip')}>
                <ActionButton key="publish-retry" variant="success" size="md" icon={RefreshCw} ariaLabel={t('postDetail.action.tryAgainTip')} disabled={inFlightLeft > 0} labels={{ idle: inFlightLeft > 0 ? t('postDetail.action.countdown', { label: t('postDetail.action.tryAgainIdle'), s: inFlightLeft }) : t('postDetail.action.tryAgainIdle'), loading: t('postDetail.action.publishNowLoading'), success: t('postDetail.action.publishNowSuccess'), error: t('postDetail.error.generic') }} onAction={guard(onPublishNow, 'tryAgain')} />
              </Tip>
            ) : (
              <Tip label={t('postDetail.action.publishNowTip')}>
                <ActionButton key="publish-now" variant="success" size="md" icon={Send} ariaLabel={t('postDetail.action.publishNowTip')} disabled={inFlightLeft > 0} labels={{ idle: inFlightLeft > 0 ? t('postDetail.action.countdown', { label: t('postDetail.action.publishNowIdle'), s: inFlightLeft }) : t('postDetail.action.publishNowIdle'), loading: t('postDetail.action.publishNowLoading'), success: t('postDetail.action.publishNowSuccess'), error: t('postDetail.error.generic') }} onAction={guard(onPublishNow, 'publishNow')} />
              </Tip>
            )
          ) : null}
          {primary === 'verify' ? (
            <Tip label={t('postDetail.action.verifyTip')}>
              {/* ux-audit dim-1 G3/R1a: on a verify-FAILED post the same primary slot
                  reads "Re-check" - the state-correct recovery verb (the read-back
                  said not-live; the fix is to read again), mirroring how a held post's
                  slot becomes "Try again". Same action, honest label. */}
              <ActionButton variant="success" size="md" icon={ShieldCheck} ariaLabel={t(post.derivedState === 'verify-failed' ? 'postDetail.action.recheckTip' : 'postDetail.action.verifyTip')} labels={{ idle: t(post.derivedState === 'verify-failed' ? 'postDetail.action.recheckIdle' : 'postDetail.action.verifyIdle'), loading: t('postDetail.action.verifyLoading'), success: t('postDetail.action.verifySuccess'), error: t('postDetail.action.verifyNotLive') }} onAction={guard(onVerify, 'verify')} />
            </Tip>
          ) : null}

          {/* ... and Save appears only once a field is dirty (minimal chrome: no
              disabled button on a clean post). One rev-guarded PATCH + the reschedule
              mutation when the schedule moved; success clears dirty (rev bump -> draft
              re-sync) and the button leaves after its "Saved" dwell (saveHeld). */}
          {editable && (anyDirty || saveHeld) ? (
            <ActionButton variant="success" size="md" icon={CheckCircle2} labels={{ idle: t('postDetail.action.saveIdle'), loading: t('postDetail.action.saveLoading'), success: t('postDetail.action.saveSuccess'), error: t('postDetail.error.generic') }} onAction={guard(onSave, 'save')} />
          ) : null}
        </div>
      </div>
    </Modal>
    </>
  );
}
