// The one open piece of work on many posts (a table, an agent's drafts, a change in many posts).
// App holds it, so another page, another project or an engine that does not answer costs nothing.
// It stands in the Planner in the place of the list, for the project it belongs to.
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { tCount, useT } from '../../lib/i18n.js';
import { humanizeAction } from '../../lib/failureCopy.js';
import { addedText, short, undoImport } from '../../lib/bulkImport.js';
import { changeEdit, newEdit, undoEdit } from '../../lib/bulkEdit.js';
import { agentDrafts } from '../../lib/bulkAgent.js';
import { showToast } from '../AppToast.jsx';
import AgentDrafts from './AgentDrafts.jsx';
import ChangeView from './ChangeView.jsx';
import ImportView from './ImportView.jsx';

export const refreshPlans = (queryClient) => ['plans', 'slots', 'calendar', 'activity', 'assets'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));

// What an undo of a change says: how many are as before, with their approvals, and which stay.
export function backText(back, stay, t) {
  const late = back.filter((b) => b.late).length;
  return [
    [back.length ? tCount(t, 'bulk.c.back', back.length) : t('bulk.c.backNone'), back.some((b) => b.approved) ? t('bulk.c.backApproved') : null].filter(Boolean).join(', '),
    late ? tCount(t, 'bulk.c.backLate', late) : null,
    stay.some((x) => x.why === 'newer') ? t('bulk.c.backNewer') : null,
    stay.length && !stay.every((x) => x.why === 'newer') ? tCount(t, 'bulk.c.backStay', stay.filter((x) => x.why !== 'newer').length, { names: names(stay.filter((x) => x.why !== 'newer'), t) }) : null,
  ].filter(Boolean).join('. ');
}
// The posts by name; a long list says how many more there are.
export const names = (list, t) => list.slice(0, 5).map((x) => t('bulk.quote', { name: short(x.title || x.postId) })).join(', ') + (list.length > 5 ? ` +${list.length - 5}` : '');

// `showDrafts(campaigns)` leads to the Planner's list on its drafts, `toPlanner(then)` to the Planner.
export function useBulk({ clientId, project, campaigns, picked, posting, accounts, allClients, clients, posts, setupFor, onPlanner, toPlanner, showDrafts, showWaiting, drawer }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [session, setSession] = useState(null);
  const update = useCallback((fn) => setSession((s) => (s ? fn(s) : s)), []);
  const beta = posting?.beta || {};
  // The posts as the plan has them now, also for a save that ends after its view has closed.
  const live = useRef(posts);
  live.current = posts;

  const reopen = (s) => toPlanner(() => setSession(s));
  const close = (s, text = t('bulk.t.closed')) => {
    setSession(null);
    showToast({ kind: 'success', text, duration: 10_000, action: { label: t('bulk.t.reopen'), onClick: () => reopen(s) } });
  };
  const open = (next) => toPlanner(() => {
    // What was typed into an earlier table is not lost to a new one.
    if (session?.kind === 'import' && session.rev > 0) close(session);
    setSession(next);
  });

  const undo = async (result, s) => {
    try {
      const { removed, stay } = await undoImport(result.importId, s.clientId);
      refreshPlans(queryClient);
      showToast({
        text: [tCount(t, 'bulk.t.undone', removed.length), stay.length ? tCount(t, 'bulk.t.stay', stay.length, { names: names(stay, t) }) : null].filter(Boolean).join('. '),
        duration: 12_000,
        action: { label: t('bulk.t.reopen'), onClick: () => reopen({ ...s, rev: s.rev + 1 }) },
      });
    } catch (err) {
      showToast(err?.code === 'not_in_trash' ? { kind: 'error', text: t('bulk.t.undoGone') } : { kind: 'error', ...humanizeAction(err, t) });
    }
  };
  const added = (result, s) => {
    const { counts } = result;
    const left = s.answer.rows.filter((r) => (r.state === 'fault' || r.skipped) && !['here', 'published', 'twice'].includes(r.state)).map((r) => r.n);
    setSession(null);
    refreshPlans(queryClient);
    showDrafts([...new Set(result.added.map((a) => a.campaign))]);
    showToast({
      text: addedText(result, t),
      duration: 20_000,
      action: { label: t('bulk.t.undo'), onClick: () => undo(result, s) },
      more: left.length ? { label: t('bulk.t.rest'), onClick: () => reopen({ ...s, rev: s.rev + 1, filter: counts.faults ? 'fault' : 'all', hold: left, cap: 60, open: null }) } : null,
    });
  };

  // The texts and the approvals of a change go back together, in every project it reached.
  const undoChange = async (done, s) => {
    const back = []; const stay = [];
    try {
      for (const d of done) {
        const r = await undoEdit(d.changeId, d.clientId); // eslint-disable-line no-await-in-loop
        back.push(...r.back); stay.push(...r.stay);
      }
    } catch (err) {
      showToast(err?.code === 'not_in_trash' ? { kind: 'error', text: t('bulk.t.undoGone') } : { kind: 'error', ...humanizeAction(err, t) });
      refreshPlans(queryClient);
      return;
    }
    refreshPlans(queryClient);
    showToast({ text: backText(back, stay, t), duration: 12_000, action: s ? { label: t('bulk.t.reopen'), onClick: () => reopen(changeEdit(s, {})) } : null });
  };
  const changed = (done, s, rest = null) => {
    const n = done.reduce((sum, d) => sum + d.changed.length, 0);
    const wait = done.reduce((sum, d) => sum + d.approvals, 0);
    setSession(rest);
    refreshPlans(queryClient);
    showToast({
      text: [tCount(t, 'bulk.c.done', n), wait ? tCount(t, 'bulk.c.again', wait) : null, rest ? t('bulk.c.restOpen') : null].filter(Boolean).join(', '),
      duration: 20_000,
      action: { label: t('bulk.t.undo'), onClick: () => undoChange(done, s) },
      more: wait ? { label: t('bulk.c.show'), onClick: showWaiting } : null,
    });
  };

  // An agent's drafts are posts already: a new look at them starts from the plan.
  const waiting = beta.bulkImport && !allClients ? agentDrafts(posts) : [];
  const openDrafts = () => open({ kind: 'agent', id: `a${Date.now()}`, clientId, skip: [], touched: [], open: null, cap: 60 });

  // A change across all projects stands in the view of all projects, everything else in its own.
  const mine = session && (session.all ? allClients : !allClients && session.clientId === clientId);
  const view = !onPlanner || !mine ? null : session.kind === 'edit' ? (
    <ChangeView key={session.id} session={session} update={update} posts={posts} clients={clients} setupFor={setupFor} tracking={posting?.bulk?.tracking} onClose={() => close(session, t('bulk.c.closed'))} onChanged={changed} drawer={drawer} />
  ) : session.kind === 'agent' ? (
    <AgentDrafts key={session.id} session={session} update={update} posts={posts} live={live} accounts={accounts} posting={posting} setupFor={setupFor} onClose={(n) => (n ? close(session, tCount(t, 'bulk.a.wait', n)) : setSession(null))} onApproved={() => setSession(null)} onShow={(into) => showDrafts(into, 'approved')} drawer={drawer} />
  ) : (
    <ImportView key={session.id} session={session} update={update} campaigns={campaigns} accounts={accounts} posting={posting} onClose={() => close(session)} onAdded={added} drawer={drawer} />
  );
  return {
    view,
    fromTable: beta.bulkImport && !allClients ? { campaigns, campaign: picked, clientId, project, onOpen: open } : null,
    fromAgent: waiting.length ? { count: waiting.length, ids: new Set(waiting.map((p) => p.importId)), onOpen: openDrafts } : null,
    editText: beta.bulkEdit ? (selected) => open(newEdit({ posts: selected, clientId, all: allClients, takeApproved: posting?.bulk?.approved !== 'out' })) : null,
  };
}
