// What can be done to somebody Radar found and to a question of the agent, in the words and with the
// Undo of the replies (useReplyActs), so that Radar behaves the same whoever is open.
import { useQueryClient } from '@tanstack/react-query';
import {
  approvePost, engageAnswer, engageConfirmAsk, engageDismiss, radarAgentScan, radarMarkCopyPosted, radarQueueReply, radarRestore, radarTriage, radarTriageBulk, updatePost,
} from '../../lib/api.js';
import { humanizeAction, laneLabel } from '../../lib/failureCopy.js';
import { mastodonThreadUrl } from '../../lib/format.js';
import { useT } from '../../lib/i18n.js';
import { hideIds, later, showIds, UNDO_MS } from '../../lib/pendingActs.js';
import { sendState, setDraft, setSendState } from '../../lib/replyDrafts.js';
import { idOf } from '../../lib/replyQueue.js';
import { whoWrote } from '../../lib/replyText.js';
import { showToast } from '../AppToast.jsx';
import { sendProblem } from './useReplyActs.js';

const copy = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } };

// `campaign` is where an answer to a stranger is kept as a post, `postOf(draft)` finds that post.
// `native(find)`: pendpost can send there itself.
// `engage` and `stopped` say whether an answer really goes out now, so that no toast claims it does.
export function useFindActs({ project, campaign, postOf, native, accounts, engage = {}, stopped = false }) {
  const t = useT();
  const qc = useQueryClient();
  const refresh = () => Promise.all([['radar'], ['engage-asks'], ['engage'], ['plans']].map((queryKey) => qc.invalidateQueries({ queryKey })));
  const failed = (err, lane) => showToast({ kind: 'error', text: humanizeAction(err, t, { fallbackKey: 'replies.err.act', lane }) });
  const clientOf = (item) => item.clientId || project || undefined;
  const urlFor = (item) => (item.find && item.group !== 'back' ? mastodonThreadUrl(item.find, accounts) : item.permalink) || item.permalink;

  // The owner presses Send, so it goes out: the answer is queued and released in one step.
  const sendOut = async (item, text) => {
    const client = clientOf(item);
    const s = item.find;
    const draft = item.group === 'back' ? null : s.draft;
    if (draft?.postId && draft.approval === 'pending') {
      if (text !== String(draft.text || '').trim()) {
        const post = postOf?.(draft, client);
        await updatePost(draft.campaign, draft.postId, post?.rev, { caption: text }, client);
      }
      await approvePost(draft.campaign, draft.postId, undefined, client);
      return;
    }
    const res = await radarQueueReply({ campaign: item.campaignFor || campaign, signalUrl: s.url, source: s.source, externalId: s.externalId, ...(item.parentId ? { parentExternalId: item.parentId } : {}), text, clientId: client });
    if (res?.approval !== 'approved' && res?.postId) await approvePost(res.campaign, res.postId, undefined, client);
  };

  const goes = (byAgent) => t(!byAgent ? (stopped ? 'radar.one.goes.later' : 'radar.one.goes') : engage.mode === 'dry_run' ? 'radar.one.goes.trial' : engage.paused === true ? 'radar.one.goes.paused' : 'radar.one.goes');

  const send = async (item, text) => {
    const id = idOf(item, project);
    if (sendState(id).busy) return false;
    setSendState(id, { busy: true });
    const lane = item.platform || item.lane;
    const name = laneLabel(lane);
    let said;
    try {
      const { ask } = item;
      if (ask?.kind === 'question') {
        // The agent makes the public answer out of this line; a delicate one comes back as a check.
        const res = await engageAnswer(ask.id, text);
        said = res?.confirm ? t('radar.one.told.check') : engage.mode === 'live' && engage.paused !== true ? t('radar.one.told') : goes(true);
      } else if (ask?.kind === 'confirm') {
        await engageConfirmAsk(ask.id, text === String(ask.finalText || '').trim() ? null : text);
        said = goes(true);
      } else if (item.find && native(item)) {
        await sendOut(item, text);
        said = goes(false);
      } else {
        // No way to send from here: the words go into the clipboard and the place opens.
        if (!await copy(text)) { setSendState(id, { problem: { kind: 'fail', text: t('radar.one.copyFailed') } }); return false; }
        const url = urlFor(item);
        if (url) window.open(url, '_blank', 'noopener');
        const s = item.find || item.ask?.signal;
        if (s) await radarMarkCopyPosted(s.source, s.externalId, undefined, clientOf(item));
        said = t('radar.one.copied', { lane: name });
      }
    } catch (err) {
      setSendState(id, { problem: sendProblem(err, t, lane) });
      refresh();
      return false;
    }
    setDraft(id, '');
    setSendState(id, null);
    hideIds([id]);
    showToast({ text: said });
    refresh().then(() => showIds([id]));
    return true;
  };

  // Off the list at once, back with Undo.
  const triage = async (item, { feedback, action, hidePerson, text }) => {
    const id = idOf(item, project);
    const s = item.find;
    hideIds([id]);
    // The same words on another network go with them, or the person would be back at once.
    const twins = item.twins || [];
    const written = radarTriage(s.source, s.externalId, action, clientOf(item), feedback, hidePerson)
      .then(async (res) => { if (twins.length) await radarTriageBulk(twins.map((x) => ({ source: x.source, externalId: x.externalId })), 'dismiss', clientOf(item)); return res; });
    const undo = { label: t('kept.undo'), onClick: async () => {
      try { await written; await radarRestore([s, ...twins], clientOf(item)); } catch (err) { failed(err, item.lane); }
      await refresh(); showIds([id]);
    } };
    try {
      const res = await written;
      const who = res?.muted?.find((m) => m.kind === 'author');
      showToast({ text: who ? t(hidePerson ? 'radar.one.hidden' : 'radar.one.hidden.twice', { author: whoWrote(item, t) }) : text, duration: UNDO_MS, action: undo });
      await refresh();
    } catch (err) { failed(err, item.lane); }
    showIds([id]);
  };

  return {
    refresh,
    send,
    urlFor,
    ignore: (item) => {
      // Somebody who answered us is only taken off the list; that says nothing about the search.
      if (item.group === 'back') return triage(item, { action: 'dismiss', text: t('replies.ignored') });
      if (item.find) return triage(item, { feedback: 'less', text: t('replies.ignored') });
      // A question to the owner cannot be asked again, so it is only taken off after the Undo.
      // The person goes with it and stands under "Answered or ignored", or they would be back as a find.
      const id = idOf(item, project);
      hideIds([id]);
      const undo = later(async () => { try { await engageDismiss(item.ask.id); if (item.about) await radarTriage(item.about.source, item.about.externalId, undefined, clientOf(item), 'less'); await refresh(); } catch (err) { failed(err, item.lane); } showIds([id]); });
      showToast({ keep: true, text: t('replies.ignored'), duration: UNDO_MS, action: { label: t('kept.undo'), onClick: () => { if (undo()) showIds([id]); } } });
      return undefined;
    },
    never: (item) => triage(item, { feedback: 'less', hidePerson: true, text: t('replies.ignored') }),
    elsewhere: (item) => triage(item, { action: 'dismiss', text: t('replies.countsAsAnswered') }),
    back: async (item) => { try { await radarRestore([item.find], clientOf(item)); await refresh(); } catch (err) { failed(err, item.lane); } },
    copyText: async (text) => { showToast({ text: t(await copy(text) ? 'replies.err.copied' : 'radar.one.copyFailed') }); },
    // The agent writes a first draft for this one person.
    draft: async (item) => { try { await radarAgentScan({ scope: 'draft-one', target: { source: item.find.source, externalId: item.find.externalId }, clientId: clientOf(item) }); await qc.invalidateQueries({ queryKey: ['radar'] }); } catch (err) { failed(err, item.lane); } },
    there: async () => true,
    drop: async (item) => { const id = idOf(item, project); setDraft(id, ''); setSendState(id, null); if (item.ask) await engageDismiss(item.ask.id).catch(() => {}); hideIds([id]); refresh(); return true; },
  };
}
