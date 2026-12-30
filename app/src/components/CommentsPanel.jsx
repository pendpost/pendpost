import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  MessageSquare, ExternalLink, ShieldAlert, CornerDownRight, AlertCircle,
  Shield, EyeOff, Eye, Trash2, Check, Clock, Ban, CircleSlash,
  ThumbsUp, Award, HeartHandshake, Sparkles, Lightbulb, PartyPopper, Heart, Repeat2, Smile, X,
} from 'lucide-react';
import { fmtRelative } from '../lib/format.js';
import { useActiveClient, useCommentInbox, useComments, moderateComment, reactToPost } from '../lib/api.js';
import { PLATFORM_META, INNER_SURFACE, EYEBROW, DISABLED_PRIMARY } from './ui.jsx';
import { useLint, LintPanel } from './Composer.jsx';
import HistoryChip from './HistoryChip.jsx';
import { useT, tCount } from '../lib/i18n.js';
import { humanizeAction } from '../lib/failureCopy.js';
import InfoTip from './ui/InfoTip.jsx';
import { CHIP } from './ui/recipes.js';
import { threadOneLevel } from '../lib/replies.js';
import { idOf, inboxItems, replyQueue, settledOf, sinceOf } from '../lib/replyQueue.js';
import { whoWrote } from '../lib/replyText.js';
import { useDraft } from '../lib/replyDrafts.js';
import { useHiddenIds } from '../lib/pendingActs.js';
import ReplyField from './radar/ReplyField.jsx';
import { endedBy } from './radar/ReplyParts.jsx';
import { useReplyActs } from './radar/useReplyActs.js';

// The inbound-engagement (inbox) thread panel (spec 02, Pattern P6; moderation is
// spec 06). Rendered as a <Section> inside PostDetail's bodyLeft when the operator
// opens Comments on a POSTED post that reached a comment-capable lane. It reads the
// normalized comments (pull-on-demand, never persisted), lets the operator reply
// inline AND moderate each row (hide/delete/hold/approve/spam/remove) - both run
// through the same mutation -> invalidateQueries(['plans']) path as every other
// write, plus a panel refetch. Every state is icon+text (never color-only); the
// moderation overflow lists ONLY the lane's supported actions (from the read's
// moderateActions - GUI honesty), and Delete routes through an inline confirm step.

// Action -> its i18n label key + glyph (icon+text, never color-only). The keys are
// the SAME the overflow renders; `done` reuses the action label for the applied badge.
const MODERATE_LABEL = {
  hide: 'postDetail.comments.moderate.hide',
  unhide: 'postDetail.comments.moderate.unhide',
  delete: 'postDetail.comments.moderate.delete',
  approve: 'postDetail.comments.moderate.approve',
  hold: 'postDetail.comments.moderate.hold',
  spam: 'postDetail.comments.moderate.spam',
  remove: 'postDetail.comments.moderate.remove',
};
const MODERATE_ICON = {
  hide: EyeOff, unhide: Eye, delete: Trash2, approve: Check, hold: Clock, spam: Ban, remove: CircleSlash,
};
// The content-SUPPRESSING actions (mirror of lib/comments.mjs DESTRUCTIVE_MODERATE_ACTIONS):
// each goes out 10 seconds after the click and can be undone until then (useReplyActs.moderate,
// the same as in Radar). Restorative approve/unhide/hold go out at once with confirm:false.
const DESTRUCTIVE_MODERATE_ACTIONS = new Set(['delete', 'hide', 'remove', 'spam']);
// Action -> the resulting STATE badge key (spec 06 §6): the applied row shows what the
// comment now IS (hidden/held/approved/removed/…), not the imperative verb it took.
const MODERATE_STATE = {
  hide: 'postDetail.comments.state.hidden',
  unhide: 'postDetail.comments.state.shown',
  delete: 'postDetail.comments.state.removed',
  approve: 'postDetail.comments.state.approved',
  hold: 'postDetail.comments.state.held',
  spam: 'postDetail.comments.state.spam',
  remove: 'postDetail.comments.state.removed',
};

// Reaction (spec 24) -> its i18n label key + glyph (icon+text, never color-only). The
// panel renders ONLY the lane's supported reactions (from the read's reactActions - GUI
// honesty), so it can never offer a reaction the react verb cannot perform.
const REACT_LABEL = {
  like: 'postDetail.comments.react.like',
  praise: 'postDetail.comments.react.praise',
  empathy: 'postDetail.comments.react.empathy',
  appreciation: 'postDetail.comments.react.appreciation',
  interest: 'postDetail.comments.react.interest',
  entertainment: 'postDetail.comments.react.entertainment',
  favourite: 'postDetail.comments.react.favourite',
  boost: 'postDetail.comments.react.boost',
  emoji: 'postDetail.comments.react.emoji',
};
const REACT_ICON = {
  like: ThumbsUp, praise: Award, empathy: HeartHandshake, appreciation: Sparkles,
  interest: Lightbulb, entertainment: PartyPopper, favourite: Heart, boost: Repeat2, emoji: Smile,
};
// The default emoji the Studio sends for an emoji-type reaction (telegram/discord/nostr).
// The CLI/MCP accept any --emoji; the panel stays minimal with one widely-supported glyph
// rather than a full picker (the owner's less-is-more bar - a single quick-react control).
const DEFAULT_REACT_EMOJI = '👍';

// One comment row: author + relative time + the lane glyph, the body, a permalink,
// a per-row inline reply box, and (spec 06) a per-row moderation overflow listing
// only the lane's supported actions. Optimistically-appended local replies render
// with the same row (parentId set) so the operator sees their reply immediately.
// An action or read failure is { text, raw }: one plain sentence (the caller's fallback,
// or a connection sentence when the lane's answer says something specific), with the raw
// engine or platform line behind the "?" only, never inline.
const laneAlert = (err, t, fallbackKey, lane) => humanizeAction(err, t, { fallbackKey, lane: lane || null });
function ActionError({ error, as: Tag = 'p' }) {
  if (!error) return null;
  return (
    <span className="inline-flex items-start gap-1">
      <Tag role="alert" className="flex items-center gap-1.5 text-[11px] text-red-600 dark:text-red-300">
        <AlertCircle size={11} aria-hidden="true" /> {error.text}
      </Tag>
      <InfoTip label={error.raw && error.raw !== error.text ? error.raw : null} />
    </span>
  );
}

// The answer field with the brand lint under it, the same field as in Radar.
function Answer({ item, project, onSent, ...props }) {
  const draft = useDraft(idOf(item, project));
  const lint = useLint(draft, item.platform);
  return <ReplyField item={item} project={project} focus={1} extra={<LintPanel lint={lint} />} onSent={() => onSent(draft)} {...props} />;
}

function CommentRow({ comment, item, project, lane, laneMeta, moderateActions, reactActions, acts, field, onSent, onModerate, onReact, t, as: Tag = 'li', waiting = false, ended = null, me }) {
  // Closing the field keeps the text: it is kept per message (lib/replyDrafts.js).
  const [open, setOpen] = useState(false);
  const draft = useDraft(idOf(item, project));
  // Moderation local state (spec 06): the overflow menu, the in-flight flag, the applied-state badge, and a
  // failed-moderate message.
  const [menuOpen, setMenuOpen] = useState(false);
  const [moderating, setModerating] = useState(false);
  const [moderatedAs, setModeratedAs] = useState(null);
  const [modError, setModError] = useState(null);
  // Reaction local state (spec 24): the active reaction (null = none), the collapsed
  // picker's open flag (the multi-reaction lanes expand behind ONE control), the in-flight
  // flag, and a failed-react message. A repeat click on the active reaction un-reacts.
  const [reactedAs, setReactedAs] = useState(null);
  const [reactMenuOpen, setReactMenuOpen] = useState(false);
  const [reacting, setReacting] = useState(false);
  const [reactError, setReactError] = useState(null);
  const runModerate = async (action) => {
    if (DESTRUCTIVE_MODERATE_ACTIONS.has(action)) { setMenuOpen(false); acts.moderate(item, action); return; }
    setModError(null);
    setModerating(true);
    try {
      await onModerate(comment.commentId, action, false, comment.platform);
      setModeratedAs(action);
      setMenuOpen(false);
    } catch (err) {
      setModError(err?.error === 'unsupported_action'
        ? { text: t('postDetail.comments.moderate.unsupported'), raw: null }
        : laneAlert(err, t, 'postDetail.comments.moderate.error', lane));
    } finally {
      setModerating(false);
    }
  };
  // React / un-react (spec 24): the SAME onReact mutation path. Clicking the active
  // reaction toggles it off (remove:true); clicking another reacts (remove:false). The
  // GUI only ever shows the lane's supported reactions, so unsupported can't be reached.
  const runReact = async (reaction) => {
    setReactError(null);
    setReacting(true);
    const wasActive = reactedAs === reaction;
    try {
      // comment.author is the reacted-to comment's author - the nostr engine needs it as
      // the NIP-25 'p' tag (it is e.pubkey there); every other lane ignores it.
      await onReact(comment.commentId, reaction, wasActive, comment.author);
      setReactedAs(wasActive ? null : reaction);
    } catch (err) {
      setReactError(laneAlert(err, t, 'postDetail.comments.react.error', lane));
    } finally {
      setReacting(false);
    }
  };
  const LaneIcon = laneMeta?.Icon;
  const canModerate = !comment.local && !comment.own && Array.isArray(moderateActions) && moderateActions.length > 0;
  const canReact = !comment.local && !comment.own && Array.isArray(reactActions) && reactActions.length > 0;
  return (
    <Tag className={`space-y-2 rounded-xl px-3 py-2.5 ${INNER_SURFACE} ${moderatedAs ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {LaneIcon ? <LaneIcon size={13} className={`shrink-0 ${laneMeta.color}`} aria-hidden="true" /> : null}
        <span className="min-w-0 break-words text-sm font-bold" dir="auto">{comment.own || comment.local ? me : whoWrote({ ...comment, lane }, t)}{comment.own || comment.local ? <span className="font-normal text-zinc-600 dark:text-zinc-400"> ({t('postDetail.comments.you')})</span> : null}</span>
        {/* Relationship memory (spec 49 R12): a quiet "Nth exchange" chip beside the author,
            at the reply moment. Covers post comments AND gbp reviews (both ride this row via
            kind:'review'). Never on an optimistic local reply (that author is "you"). */}
        {!comment.local && !comment.own && lane && comment.author ? <HistoryChip lane={lane} handle={comment.author} /> : null}
        {comment.ts ? <span className="text-[11px] text-zinc-600 dark:text-zinc-400">{fmtRelative(comment.ts)}</span> : null}
        {/* The same state as in Radar: who waits is the engine's word. */}
        {waiting ? <span data-open-badge="" className={CHIP}>{t('replies.waits')}</span> : ended ? <span data-ended="" className="text-[11px] text-emerald-700 dark:text-emerald-300">{endedBy(ended, t)}</span> : null}
        {comment.permalink ? (
          <a
            href={comment.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-brand hover:underline dark:text-brand-light"
          >
            <ExternalLink size={11} aria-hidden="true" /> {t('postDetail.comments.viewOriginal')}
          </a>
        ) : null}
      </div>
      {/* A reply to a reply (threaded one level under its root) names who it answers. */}
      {comment.replyTo ? (
        <p className="flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
          <CornerDownRight size={11} aria-hidden="true" /> {t('replies.parent', { author: comment.replyTo })}
        </p>
      ) : null}
      <p dir="auto" className={`whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere] ${comment.own || comment.local ? 'text-emerald-800 dark:text-emerald-300' : ''}`}>{comment.text}</p>
      {comment.local ? (
        <p className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-300">
          <CornerDownRight size={11} aria-hidden="true" /> {t('postDetail.comments.sent')}
        </p>
      ) : comment.own ? null : open ? (
        <div className="space-y-1.5">
          <Answer item={item} project={project} acts={acts} onSent={(text) => { setOpen(false); onSent(comment, text); }} {...field} />
          <button type="button" onClick={() => setOpen(false)} className="rounded-xl px-2.5 py-1.5 text-xs font-bold text-zinc-600 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100">{t('replies.closeField')}</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-brand hover:underline dark:text-brand-light"
          >
            <CornerDownRight size={12} aria-hidden="true" /> {t(draft ? 'replies.goOn' : 'postDetail.comments.reply')}
          </button>
          {waiting ? (
            <button type="button" onClick={() => acts.done(item)} className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-600 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100">
              <X size={12} aria-hidden="true" /> {t('replies.ignore')}
            </button>
          ) : null}
          {/* Moderation overflow (spec 06): only the lane's supported actions render. */}
          {canModerate && !moderatedAs ? (
            <button
              type="button"
              onClick={() => { setMenuOpen((v) => !v); setModError(null); }}
              aria-expanded={menuOpen}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-600 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <Shield size={12} aria-hidden="true" /> {t('postDetail.comments.moderate.menu')}
            </button>
          ) : null}
          {moderatedAs ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-zinc-600 dark:text-zinc-400">
              <Check size={12} aria-hidden="true" /> {t(MODERATE_STATE[moderatedAs] || 'postDetail.comments.moderate.menu')}
            </span>
          ) : null}
          {/* Reaction control (spec 24): a SINGLE react affordance per row (the owner's hard
              net-simplify bar - never six inline buttons). A lane with ONE reaction (the emoji
              lanes) is a direct one-click toggle; a lane with SEVERAL (linkedin's six,
              mastodon/nostr's two) collapses behind ONE "React" disclosure that expands the
              small picker below. aria-pressed marks the active reaction - on the button itself
              for the single case, on the picker items for the collapsed case. */}
          {canReact && reactActions.length === 1 ? (() => {
            const reaction = reactActions[0];
            const RIcon = REACT_ICON[reaction] || Smile;
            const active = reactedAs === reaction;
            return (
              <button
                type="button"
                onClick={() => runReact(reaction)}
                disabled={reacting}
                aria-pressed={active}
                title={active ? t('postDetail.comments.react.remove') : undefined}
                className={`inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-bold transition ${DISABLED_PRIMARY} ${active ? 'bg-brand text-white' : `${INNER_SURFACE} text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100`}`}
              >
                <RIcon size={12} aria-hidden="true" /> {t(REACT_LABEL[reaction] || 'postDetail.comments.react.menu')}
              </button>
            );
          })() : canReact ? (() => {
            const TriggerIcon = reactedAs ? (REACT_ICON[reactedAs] || Smile) : Smile;
            return (
              <button
                type="button"
                onClick={() => { setReactMenuOpen((v) => !v); setReactError(null); }}
                aria-expanded={reactMenuOpen}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-zinc-600 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <TriggerIcon size={12} aria-hidden="true" /> {t('postDetail.comments.react.menu')}
              </button>
            );
          })() : null}
          <ActionError error={reactError} as="span" />
        </div>
      )}
      {/* The overflow action list (spec 06); what takes a message away can be undone for 10 seconds. */}
      {canModerate && menuOpen && !moderatedAs && !open ? (
        <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {moderateActions.map((action) => {
                const Icon = MODERATE_ICON[action] || Shield;
                const isDestructive = DESTRUCTIVE_MODERATE_ACTIONS.has(action);
                return (
                  <button
                    key={action}
                    type="button"
                    onClick={() => runModerate(action)}
                    disabled={moderating}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-50 ${INNER_SURFACE} ${isDestructive ? 'text-red-600 dark:text-red-300' : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100'}`}
                  >
                    <Icon size={12} aria-hidden="true" /> {t(MODERATE_LABEL[action] || 'postDetail.comments.moderate.menu')}
                  </button>
                );
              })}
            </div>
          <ActionError error={modError} />
        </div>
      ) : null}
      {/* The collapsed reaction picker (spec 24): the multi-reaction lanes expand their
          supported reactions here, each an aria-pressed toggle; clicking the active one
          un-reacts. It stays open after a pick so the active state is visible + switchable. */}
      {canReact && reactMenuOpen && reactActions.length > 1 && !open ? (
        <div className="flex flex-wrap gap-1.5">
          {reactActions.map((reaction) => {
            const RIcon = REACT_ICON[reaction] || Smile;
            const active = reactedAs === reaction;
            return (
              <button
                key={reaction}
                type="button"
                onClick={() => runReact(reaction)}
                disabled={reacting}
                aria-pressed={active}
                title={active ? t('postDetail.comments.react.remove') : undefined}
                className={`inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-bold transition ${DISABLED_PRIMARY} ${active ? 'bg-brand text-white' : `${INNER_SURFACE} text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100`}`}
              >
                <RIcon size={12} aria-hidden="true" /> {t(REACT_LABEL[reaction] || 'postDetail.comments.react.emoji')}
              </button>
            );
          })}
        </div>
      ) : null}
    </Tag>
  );
}

// `clientId` (optional): a thread of a project that is not the active one; the read AND every write
// are then scoped to ITS client (the server reads ?clientId= for the GET and clientId from the body
// for the writes). PostDetail passes none.
export default function CommentsPanel({ campaign, postId, enabled = true, clientId, xLimit = null, onNavigate }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { activeClient, activeClientId } = useActiveClient();
  const project = clientId || activeClientId || null;
  const { data, isLoading, isError, refetch } = useComments(campaign, postId, enabled, clientId);
  // Who waits here, and what was answered or done, comes from the same list as Radar.
  const { data: inbox } = useCommentInbox(enabled && (!clientId || clientId === activeClientId));
  const hidden = useHiddenIds();
  const acts = useReplyActs(project);
  const of = (i) => i.campaign === campaign && String(i.postId) === String(postId);
  const waiting = useMemo(() => new Map((inbox?.enabled === false ? [] : replyQueue(inbox, { hidden, project }).waiting.filter(of)).map((i) => [String(i.commentId), i])), [inbox, hidden, project, campaign, postId]); // eslint-disable-line react-hooks/exhaustive-deps -- `of` reads only campaign and postId
  const ended = useMemo(() => new Map(settledOf(inbox, { project }).filter((s) => of(s.item)).map((s) => [String(s.item.commentId), s])), [inbox, project, campaign, postId]); // eslint-disable-line react-hooks/exhaustive-deps -- as above
  const known = useMemo(() => new Map(inboxItems(inbox).filter(of).map((i) => [String(i.commentId), i])), [inbox, campaign, postId]); // eslint-disable-line react-hooks/exhaustive-deps -- as above
  // Optimistically-rendered local replies (spec 02: the reply appears inline on success), until the
  // network's own list carries them.
  const [sent, setSent] = useState([]);
  const onSent = (comment, text) => {
    if (text.trim()) setSent((prev) => [...prev, { commentId: `local-${Date.now()}`, parentId: comment.commentId, text: text.trim(), ts: new Date().toISOString(), kind: 'comment', local: true }]);
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    refetch();
  };
  // Issue #7: a comment carries its own platform when the read merged several sides (a post
  // on Instagram AND Facebook). Reply and moderation go to THAT side, never the post-level
  // targetPlatform, so a Facebook comment is never answered through the Instagram node.
  const itemOf = (c) => known.get(String(c.commentId)) || { ...c, campaign, postId, platform: c.platform || data?.targetPlatform || undefined, lane: c.lane || c.platform || data?.targetPlatform, clientId };

  // Moderation mutation (spec 06): the SAME invalidateQueries(['plans']) + refetch
  // path. confirm rides through for the suppressing actions (server-gated). Throws on
  // failure so the row can surface the error affordance.
  const onModerate = async (commentId, action, confirm, side) => {
    await moderateComment(campaign, postId, commentId, action, side || data?.targetPlatform || undefined, confirm, project || undefined);
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    refetch();
  };

  // Reaction mutation (spec 24): the SAME invalidateQueries(['plans']) + refetch path.
  // remove rides through to un-react; the emoji lanes get a default glyph (the CLI/MCP
  // accept any emoji); authorPubkey (the comment author) is threaded for the nostr NIP-25
  // p tag and ignored elsewhere. Throws on failure so the row can surface the error affordance.
  const onReact = async (commentId, reaction, remove, authorPubkey) => {
    const emoji = reaction === 'emoji' ? DEFAULT_REACT_EMOJI : undefined;
    await reactToPost(campaign, postId, commentId, reaction, data?.targetPlatform || undefined, emoji, remove, authorPubkey, project || undefined);
    queryClient.invalidateQueries({ queryKey: ['plans'] });
    refetch();
  };

  const laneMeta = data?.targetPlatform ? PLATFORM_META[data.targetPlatform] : (data?.platform ? PLATFORM_META[data.platform] : null);
  const moderateActions = Array.isArray(data?.moderateActions) ? data.moderateActions : [];
  const reactActions = Array.isArray(data?.reactActions) ? data.reactActions : [];
  const read = (data?.items || []).filter((c) => !hidden.has(`gone:${idOf(itemOf(c), project)}`));
  const items = [...read, ...sent.filter((s) => !read.some((c) => c.own && String(c.parentId) === String(s.parentId) && c.text === s.text))];
  // Who waits stands on top, longest first; the rest keeps the network's order.
  const first = (root) => Math.min(...[root, ...root.replies].map((c) => (waiting.has(String(c.commentId)) ? sinceOf(waiting.get(String(c.commentId))) : Infinity)));
  const roots = threadOneLevel(items).map((root) => [first(root), root]).sort((a, b) => (a[0] === b[0] ? 0 : a[0] - b[0])).map(([, root]) => root);
  // A failed lane read: one sentence, the engine's raw line and code behind the "?" only.
  const readFailed = isError || (data && (data.ok === false || data.error));
  const readRaw = readFailed ? [data?.message || data?.error, data?.code].filter((v) => typeof v === 'string' && v.trim()).join(' · ') : '';
  const readAlert = readFailed
    ? humanizeAction({ message: data?.message || data?.error, code: data?.code }, t, { fallbackKey: 'postDetail.comments.error', lane: data?.targetPlatform || data?.platform || null })
    : null;

  return (
    <section className="space-y-1.5" aria-label={t('postDetail.section.comments')}>
      <h3 className={EYEBROW}>{t('postDetail.section.comments')}{waiting.size ? <span className="ml-1.5 normal-case tracking-normal text-amber-700 dark:text-amber-300">({tCount(t, 'replies.waiting', waiting.size)})</span> : null}</h3>

      {isLoading ? (
        <ul className="space-y-1.5" aria-hidden="true">
          {[0, 1].map((i) => (
            <li key={i} className={`h-14 animate-pulse rounded-xl ${INNER_SURFACE}`} />
          ))}
        </ul>
      ) : readFailed ? (
        <div className={`flex items-start gap-1 rounded-xl px-3 py-2.5 ${INNER_SURFACE}`}>
          <p role="alert" className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-300">
            <AlertCircle size={13} aria-hidden="true" />
            {readAlert.text}
          </p>
          <InfoTip label={readRaw && readRaw !== readAlert.text ? readRaw : null} />
        </div>
      ) : data?.needsScope ? (
        <div className={`space-y-1 rounded-xl px-3 py-2.5 text-xs ${INNER_SURFACE}`}>
          <p className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-300">
            <ShieldAlert size={13} aria-hidden="true" /> {t('postDetail.comments.needsScope')}
          </p>
          {data.scope ? <p className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400">{data.scope}</p> : null}
        </div>
      ) : items.length === 0 ? (
        <p className={`flex items-center gap-1.5 rounded-xl px-3 py-2.5 text-xs text-zinc-600 dark:text-zinc-400 ${INNER_SURFACE}`}>
          <MessageSquare size={13} aria-hidden="true" /> {t('postDetail.comments.empty')}
        </p>
      ) : (
        // Threaded one level (lib/replies.js): every reply hangs under its top-level comment,
        // oldest first; an optimistic local reply lands under the comment it answered.
        <ul className="space-y-1.5">
          {roots.map((root) => {
            const rowProps = (c) => ({ comment: c, item: itemOf(c), project, laneMeta, moderateActions, reactActions, acts, field: { limits: inbox?.limits, xMax: xLimit, onNavigate }, onSent, onModerate, onReact, waiting: waiting.has(String(c.commentId)), ended: ended.get(String(c.commentId)) || null, me: activeClient?.displayName || t('replies.me'), t });
            const laneOf = (c) => c.platform || data?.targetPlatform || data?.platform;
            if (!root.replies.length) return <CommentRow key={root.commentId} lane={laneOf(root)} {...rowProps(root)} />;
            return (
              <li key={root.commentId} className="space-y-1.5">
                <CommentRow as="div" lane={laneOf(root)} {...rowProps(root)} />
                <ul aria-label={t('replies.thread.aria', { author: whoWrote({ ...root, lane: laneOf(root) }, t) })} className="ml-3 space-y-1.5 border-l border-zinc-900/10 pl-3 sm:ml-5 dark:border-white/10">
                  {root.replies.map((r) => <CommentRow key={r.commentId} lane={laneOf(r)} {...rowProps(r)} />)}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
