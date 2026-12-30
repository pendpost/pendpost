// Everything that can be done to a message that waits for an answer. The queue in Radar and the
// comments of a post use the same acts, so both leave the same state behind. Each act names its
// project itself: the open project can change while an Undo is still running.
import { useQueryClient } from '@tanstack/react-query';
import {
  moderateComment, radarQueueReply, reactToPost, reopenInboxComment, replyToComment, replyToInboundEvent, replyToReview, resolveInboxComment,
} from '../../lib/api.js';
import { humanizeAction, laneLabel } from '../../lib/failureCopy.js';
import { useT, tCount } from '../../lib/i18n.js';
import { hideIds, later, showIds, UNDO_MS } from '../../lib/pendingActs.js';
import { idOf, keyOf } from '../../lib/replyQueue.js';
import { replyRoute } from '../../lib/replies.js';
import { whoWrote } from '../../lib/replyText.js';
import { sendState, setDraft, setSendState } from '../../lib/replyDrafts.js';
import { showToast } from '../AppToast.jsx';

const LIMIT = /\b429\b|too many requests|rate.?limit|request limit reached|\(#(4|17|32|613)\)/i;
// What a failed send means for the person at the field (docs/ux/replies-frame.md A-2).
export function sendProblem(err, t, lane) {
  if (err?.code === 'reply_unconfirmed') return { kind: 'half' };
  if (err?.code === 'target_gone') return { kind: 'gone' };
  if (err?.code === 'answer_in_flight') return { kind: 'off', text: t('replies.err.inFlight') };
  if (err?.code === 'timeout' || err instanceof TypeError) return { kind: 'off', text: t('replies.err.offline') };
  // The network's brake: too many answers in a short time. It passes by itself.
  if (LIMIT.test(String(err?.message || ''))) return { kind: 'fail', text: `${t('replies.err.limit', { lane: laneLabel(lane) })} ${t('replies.err.kept')}`, raw: err.message };
  const said = humanizeAction(err, t, { fallbackKey: 'replies.err.refused', lane });
  const reconnect = err?.code === 'needs_scope' || err?.error === 'needs_scope' || err?.code === 'not_configured';
  return { kind: 'fail', text: reconnect ? t('replies.err.scope', { lane: laneLabel(lane) }) : `${t('replies.err.notSent', { lane: laneLabel(lane) })} ${said.known ? said.text : t('replies.err.kept')}`, raw: said.raw, reconnect };
}

const byProject = (items, project) => {
  const out = new Map();
  for (const i of items) { const c = i.clientId || project || undefined; out.set(c, [...(out.get(c) || []), i]); }
  return [...out];
};

export function useReplyActs(project, radar = null) {
  const t = useT();
  const qc = useQueryClient();
  const refresh = () => Promise.all([['commentInbox'], ['clients-overview']].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const failed = (err, lane = null) => showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'replies.err.act', lane }) });
  const clientOf = (item) => item.clientId || project || undefined;

  // Off the list at once and written at once; Undo brings them back.
  // `hidePerson`: true = never show this person again; the answer names whom it hid.
  const settle = async (items, reason, text, hidePerson) => {
    const ids = items.map((i) => idOf(i, project));
    hideIds(ids);
    const written = Promise.all(byProject(items, project).map(([c, list]) => resolveInboxComment(list.map(keyOf), reason, c, ...(hidePerson === undefined ? [] : [hidePerson]))));
    const say = (words) => showToast({
      text: words, duration: UNDO_MS, action: { label: t('kept.undo'), onClick: async () => {
        try { await written; await Promise.all(byProject(items, project).map(([c, list]) => reopenInboxComment(list.map(keyOf), c))); } catch (err) { failed(err); }
        await refresh();
        showIds(ids);
      } },
    });
    say(text);
    try {
      const [res] = await written;
      if (items.length === 1 && res?.hidden) say(t(hidePerson ? 'radar.one.hidden' : 'radar.one.hidden.twice', { author: whoWrote(items[0], t) }));
      await refresh();
    } catch (err) { failed(err); }
    showIds(ids);
  };

  return {
    refresh,
    done: (item) => settle([item], 'dismissed', t('replies.ignored')),
    never: (item) => settle([item], 'dismissed', t('replies.ignored'), true),
    spam: (item) => settle([item], 'spam', t('radar.one.spam.marked')),
    doneMany: (items) => settle(items, 'dismissed', tCount(t, 'replies.doneMany', items.length)),
    seen: (items) => settle(items, 'dismissed', t('replies.allSeen')),
    back: async (item) => {
      try { await reopenInboxComment(keyOf(item), clientOf(item)); await refresh(); showIds([idOf(item, project)]); showToast({ text: t('replies.broughtBack') }); } catch (err) { failed(err); }
    },
    // The answer was sent earlier and is there after all, or the message is gone for good.
    there: async (item) => {
      const id = idOf(item, project);
      try { await resolveInboxComment(keyOf(item), 'replied', clientOf(item)); setDraft(id, ''); setSendState(id, null); hideIds([id]); refresh(); showToast({ text: t('replies.countsAsAnswered') }); return true; } catch (err) { failed(err); return false; }
    },
    drop: async (item) => {
      const id = idOf(item, project);
      try { await resolveInboxComment(keyOf(item), 'dismissed', clientOf(item)); setDraft(id, ''); setSendState(id, null); hideIds([id]); refresh(); showToast({ text: t('replies.dropped') }); return true; } catch (err) { failed(err); return false; }
    },
    like: async (item, verb, on) => {
      const lane = item.platform || item.lane;
      try {
        await reactToPost(item.campaign, item.postId, item.commentId, verb, lane, verb === 'emoji' ? '\u{1F44D}' : undefined, !on, item.author, clientOf(item));
        showToast({ text: t(on ? 'replies.liked' : 'replies.unliked', { lane: laneLabel(lane) }) });
        await refresh();
        return true;
      } catch (err) { failed(err, lane); return false; }
    },
    // Restoring something goes out at once; hiding and deleting wait 10 seconds for an Undo.
    moderate: (item, action) => {
      const id = idOf(item, project);
      const lane = item.platform || item.lane;
      const client = clientOf(item);
      const write = (opts) => moderateComment(item.campaign, item.postId, item.commentId, action, lane, true, client, opts);
      // `gone:` takes it off the post's own panel too, where a message that is only done stays.
      const marks = [id, `gone:${id}`];
      hideIds(marks);
      const undo = later(async ({ closing }) => {
        try { await write(closing ? { keepalive: true } : undefined); if (!closing) { qc.invalidateQueries({ queryKey: ['comments', item.campaign, item.postId] }); await refresh(); } } catch (err) { failed(err, lane); }
        showIds(marks);
      });
      showToast({ keep: true, text: t(`replies.soon.${action}`, { lane: laneLabel(lane) }), duration: UNDO_MS, action: { label: t('kept.undo'), onClick: () => { if (undo()) showIds(marks); } } });
    },
    // The one way out of the field. Resolves true when the answer counts as sent.
    send: async (item, text, { again = false } = {}) => {
      const id = idOf(item, project);
      const lane = item.platform || item.lane;
      const client = clientOf(item);
      if (sendState(id).busy) return false;
      setSendState(id, { busy: true });
      const route = replyRoute(item);
      try {
        if (item.campaign && item.postId) await replyToComment(item.campaign, item.postId, item.commentId, text, lane, item.author, client, again);
        else if (route === 'review') await replyToReview(item.reviewId || item.commentId, text, client, again);
        else if (route === 'event') await replyToInboundEvent({ eventId: item.eventId || item.commentId, text, confirm: true, clientId: client, again });
        else await radarQueueReply({ ...radar(item), parentExternalId: item.commentId, text, clientId: client });
      } catch (err) {
        // It went out on an earlier press whose answer never reached this window: that is "sent".
        if (err?.code !== 'already_answered') { setSendState(id, { problem: sendProblem(err, t, lane) }); await refresh(); return false; }
      }
      setDraft(id, '');
      setSendState(id, null);
      hideIds([id]);
      showToast({ text: route === 'radar' ? t('replies.radar.queued') : t('replies.sentTo', { lane: laneLabel(lane) }) });
      if (route === 'radar') qc.invalidateQueries({ queryKey: ['plans'] });
      if (item.campaign) qc.invalidateQueries({ queryKey: ['comments', item.campaign, item.postId] });
      qc.invalidateQueries({ queryKey: ['engager'] });
      // It stays off the list of this window even if the list cannot be read again right now.
      refresh();
      return true;
    },
  };
}
