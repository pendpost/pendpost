// Radar, two tidy pages (docs/ux/radar-frame.md, the owner's pick of 29.12.2026): "Discovered" is a
// short feed of people, each with their words, a ready answer and two buttons; "Replies to you" is a
// list with one conversation beside it. What does not wait is folded away below. Machines, networks
// and searches live in the gear, a dot there says that something needs a hand.
//
// Somebody on show changes only by what the owner does: taken off by a check or an agent meanwhile,
// they stay and it says so, so a half-written answer never ends up under another name.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDownUp, Bot, ChevronLeft, CircleCheck, Clock, Loader2, MessageSquare, Radar as RadarIcon, RefreshCw, RotateCcw, Settings as SettingsIcon, TriangleAlert } from 'lucide-react';
import { refreshCommentInbox, saveConfig, useAccounts, useActiveClient, useCommentInbox, useConfig, useEngageAsks, usePendpostHealth, useSignals } from '../lib/api.js';
import { useDeliveryState } from '../lib/cloud.js';
import { humanizeAction, laneLabel } from '../lib/failureCopy.js';
import { fmtInt, fmtTime, isAbsoluteHttpUrl, openCampaigns } from '../lib/format.js';
import { useT, tCount } from '../lib/i18n.js';
import { useSay } from '../lib/ownerData.js';
import { useHiddenIds } from '../lib/pendingActs.js';
import { askRows, asksOn, findRows, ignoredRows, NATIVE, replyKeys, signalKeyOf } from '../lib/radarList.js';
import { laneLines, radarSignalKeyOf, replyRoute } from '../lib/replies.js';
import { draftOf } from '../lib/replyDrafts.js';
import { idOf, inboxItems, postIdOf, replyQueue, settledOf } from '../lib/replyQueue.js';
import { whoWrote } from '../lib/replyText.js';
import { useIsPhone } from '../lib/useIsPhone.js';
import { useWatchlist } from '../lib/watchlist.js';
import { LINE_AMBER, LINE_INFO, LINE_ROSE } from './ClashLine.jsx';
import CheckReplies from './radar/CheckReplies.jsx';
import OnePerson, { suggestionOf } from './radar/OnePerson.jsx';
import RadarGear from './radar/RadarGear.jsx';
import RadarMachine from './radar/RadarMachine.jsx';
import { Big, LaneLine, PANEL, PostLink, Row, Rows } from './radar/ReplyList.jsx';
import { Fold, ICON_BUTTON, LaneGlyph, LINE_BUTTON, MAIN_BUTTON, QUIET, QuietRow, SettledRow, TEXT_LINK } from './radar/ReplyParts.jsx';
import SeeSettings from './radar/SeeSettings.jsx';
import { SpamRow } from './radar/SpamRow.jsx';
import { useFindActs } from './radar/useFindActs.js';
import { useReplyActs } from './radar/useReplyActs.js';
import { Segmented, Skeleton } from './ui.jsx';
import InfoTip from './ui/InfoTip.jsx';
import { SettingGroup } from './ui/SettingsPanel.jsx';
import { Tip } from './ui/Tooltip.jsx';

const ORDER_KEY = 'pendpost.replies.order';
const MORE_STEP = 20;
const CARDS = 20;
const NO_RADAR = {}; // one object: a new one per render would build the lists anew, without end
const readOrder = () => { try { return localStorage.getItem(ORDER_KEY) === 'new' ? 'new' : 'old'; } catch { return 'old'; } };
const MAIN = `${MAIN_BUTTON} h-9`;

// Said once above everything: today's search is not complete, and when it goes on.
function Unsearched({ feed, onOpen, t }) {
  const { when } = useSay(fmtTime);
  const job = (feed?.jobs || []).find((j) => (j.scope || 'feed') === 'feed');
  if (!job || job.state === 'running' || !(job.state === 'failed' || job.partial === true)) return null;
  const limit = job.reason === 'limit';
  const n = Object.values(feed.sources || {}).filter((s) => s && s.ok === false && s.error === job.reason).length;
  const at = feed.nextScan?.agent?.armed ? feed.nextScan.agent.at : null;
  const next = at && Date.parse(at) > Date.now() ? t('radar.one.stuck.next', { at: when(at) }) : null;
  return (
    <div role="status" data-radar-stuck={job.reason || ''} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-[13px] text-zinc-600 dark:text-zinc-400">
      <Clock size={15} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_11rem]">{[n ? tCount(t, 'radar.one.stuck.lanes', n) : t('radar.one.stuck.some'), limit ? t('radar.one.stuck.limit') : null, next].filter(Boolean).join(' ')}</span>
      <button type="button" onClick={onOpen} className={`${TEXT_LINK} max-sm:min-h-11`}>{t('radar.one.stuck.details')}</button>
    </div>
  );
}

function Group({ title, n, action = null, children }) {
  return (
    <section aria-label={title} className="pb-2">
      <div className="flex min-h-8 items-center gap-2 px-2"><h3 className="min-w-0 flex-1 truncate text-xs font-bold text-zinc-600 dark:text-zinc-300">{title}{n ? <span className="ml-1.5 font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">{fmtInt(n)}</span> : null}</h3>{action}</div>
      {children}
    </section>
  );
}

export default function Radar(props) {
  const { active = true, campaigns: allCampaigns = [], allClients = false, allSignals = null, allFailed = [], allLoading = false, allInbox = null, allInboxFailed = [], allInboxLoading = false, onNavigate, place = null, onPlace, onOpenPost, lead = null, trail = null } = props;
  const t = useT();
  const { when } = useSay(fmtTime);
  const qc = useQueryClient();
  const phone = useIsPhone();
  const { activeClient, activeClientId } = useActiveClient();
  const project = allClients ? null : activeClientId || null;
  const { data: config } = useConfig(true);
  const radar = config?.posting?.radar || NO_RADAR;
  const radarOn = radar.enabled === true;
  const watching = allClients ? allInbox?.enabled !== false : config?.posting?.commentWatch?.enabled === true;
  const feedQ = useSignals(active && radarOn && !allClients);
  const feed = feedQ.data;
  const inboxQ = useCommentInbox(!allClients);
  const data = allClients ? allInbox : inboxQ.data;
  const { data: asks } = useEngageAsks(active && radarOn && !allClients && asksOn(radar));
  const { data: health } = usePendpostHealth();
  const { data: accounts } = useAccounts();
  const delivery = useDeliveryState({ allClients });
  const watchlist = useWatchlist(!allClients);
  const hidden = useHiddenIds();
  const campaigns = useMemo(() => openCampaigns(allCampaigns), [allCampaigns]);

  const [chosen, setChosen] = useState(null); // { tab, project }
  const [order, setOrder] = useState(readOrder);
  const [picked, setCur] = useState(null); // the reply on show: { id, item, project }, as last seen on the list
  const cur = picked && picked.project === project ? picked : null;
  const [opened, setOpened] = useState(false); // on a phone: the conversation, not the list
  const [more, setMore] = useState({});
  const [unfolded, setUnfolded] = useState(null); // a folded find that is open as a card
  const [cards, setCards] = useState(CARDS);
  const [arrived, setArrived] = useState({ key: null, n: 0 });
  const [focus, setFocus] = useState({ id: null, n: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const signals = useMemo(() => (allClients ? allSignals || [] : radarOn ? feed?.items || [] : []), [allClients, allSignals, radarOn, feed]);
  const campaignFor = (s) => (campaigns.find((c) => !s.clientId || !c.clientId || c.clientId === s.clientId) || {}).id || null;
  const native = (item) => NATIVE(feed?.capabilities, item.find) && !item.postIdea && (item.find.draft?.approval === 'pending' || Boolean(campaignFor(item.find)));

  const signalOf = (item) => { const key = item.ask ? item.ask.signalKey : replyRoute(item) === 'radar' ? radarSignalKeyOf(item) : null; return key ? signals.find((s) => signalKeyOf(s) === key) || null : null; };
  // Where an answer to a Radar reply goes: under its thread, which the reply's own link names too.
  const threadOfRadar = (item) => {
    const s = signalOf(item);
    const [source, ...rest] = (radarSignalKeyOf(item) || '').split(' ');
    const signalUrl = [s?.url, item.ref?.url, item.permalink].find(isAbsoluteHttpUrl);
    const campaign = campaigns[0]?.id;
    return !allClients && radarOn && campaign && source && rest.length && signalUrl && item.commentId ? { campaign, signalUrl, source: s?.source || source, externalId: s?.externalId || rest.join(' ') } : null;
  };
  const replyActs = useReplyActs(project, threadOfRadar);
  const postOf = (d) => allCampaigns.find((c) => c.id === d.campaign)?.posts?.find((p) => p.id === d.postId);
  const findActs = useFindActs({ project, campaign: campaigns[0]?.id || null, native, accounts, postOf, engage: radar.engage || {}, stopped: delivery.cloud.count === 0 && delivery.local.running === false });

  const spamRule = allClients ? 'fold' : config?.posting?.commentWatch?.spam || 'fold';
  const { reps, marked, people, folded, done, ignored, spam, quiet, machineAsks } = useMemo(() => {
    const queue = watching ? replyQueue(data, { order, hidden, project }) : { waiting: [], quiet: [] };
    const seen = (i) => !hidden.has(idOf(i, project));
    const finds = findRows(signals, { radar, inbox: allClients ? {} : feed?.inbox, replies: replyKeys(watching ? [...inboxItems(data), ...settledOf(data, { project }).map((x) => x.item)] : []) });
    const { checks, machine } = askRows(asks?.asks, signals);
    // What the agent asks about stands there once, not among the finds too.
    const asked = new Set(checks.map((c) => c.ask.signalKey).filter(Boolean));
    const free = (i) => seen(i) && !asked.has(i.commentId);
    const held = queue.quiet.filter((i) => i.held?.by === 'spam');
    return {
      reps: [...queue.waiting, ...finds.back.filter(free)], marked: spamRule === 'mark' ? held : [],
      people: [...checks.filter(seen), ...finds.today.filter(free)], folded: finds.more.filter(free), done: finds.done.filter(seen), ignored: allClients || !radarOn ? [] : ignoredRows(feed?.ignored),
      spam: held, quiet: queue.quiet.filter((i) => !i.held), machineAsks: machine,
    };
  }, [watching, data, order, hidden, project, signals, radar, radarOn, allClients, feed, asks, spamRule]);
  const settled = useMemo(() => (watching ? settledOf(data, { project }) : []), [watching, data, project]);
  const list = useMemo(() => [...reps, ...marked], [reps, marked]);
  const at = list.findIndex((i) => idOf(i, project) === cur?.id);
  const lastAt = useRef(0);
  if (at >= 0) lastAt.current = at;

  // Discovered while somebody is there, else the replies when somebody waits there. Decided once per
  // visit and project, as soon as it is known, and never moved after it.
  const loading = allClients ? allLoading || allInboxLoading : !config || (watching && inboxQ.isLoading) || (radarOn && feedQ.isLoading);
  const first = !people.length && (list.length || (!allClients && !radarOn && watching)) ? 'replies' : 'discovered';
  const tab = chosen?.project === project ? chosen.tab : first;
  useEffect(() => { if (!loading) setChosen((v) => (v?.project === project ? v : { tab: first, project })); }, [loading, first, project]);

  /* ---- the replies: one of them is on show ---- */
  const show = (item, { write = false } = {}) => {
    const id = item ? idOf(item, project) : null;
    setCur(item ? { id, item, project } : null);
    if (!item) setOpened(false);
    if (write && item && !phone) setFocus((f) => ({ id, n: f.n + 1 }));
  };
  const pick = (item) => { show(item, { write: true }); setOpened(true); };
  // Leaves this conversation for the one that moved up into its place.
  const leave = (item) => {
    acted.current.add(idOf(item, project));
    const id = idOf(item, project);
    if (cur?.id !== id) return;
    const rest = list.filter((i) => idOf(i, project) !== id && !i.held);
    show(rest[Math.min(lastAt.current, rest.length - 1)] || null, { write: true });
  };
  // A number at a post in the Planner was clicked: 'replies' or 'replies:<post>'.
  const toReplies = /^replies(:|$)/.test(place || '');
  const toFind = /^find:/.test(place || '') ? place.slice('find:'.length) : null;
  useEffect(() => {
    if (loading) return;
    if (toReplies) {
      const post = place.slice('replies:'.length);
      const to = (post && reps.find((i) => postIdOf(i, project) === post)) || reps[0];
      setChosen({ tab: 'replies', project });
      if (to) pick(to);
      onPlace?.(null);
      return;
    }
    if (!cur && reps.length) show(reps[0]);
    else if (cur && at >= 0 && list[at] !== cur.item) setCur({ ...cur, item: list[at] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the list and the arrival, nothing else
  }, [list, loading, toReplies, place, project]);

  /* ---- the feed: who had words of his own in the field stays when a check takes them off ---- */
  const acted = useRef(new Set());
  const before = useRef([]);
  const [kept, setKept] = useState([]);
  useEffect(() => {
    const now = new Set([...people, ...folded].map((i) => idOf(i, project)));
    const lost = before.current.filter(({ id, item }) => !now.has(id) && !acted.current.has(id) && !hidden.has(id) && draftOf(id).trim() && draftOf(id).trim() !== suggestionOf(item));
    now.forEach((id) => acted.current.delete(id));
    before.current = [...people, ...folded].map((item) => ({ id: idOf(item, project), item }));
    setKept((old) => { const next = [...old.filter((k) => k.project === project && !now.has(k.id)), ...lost.map((l) => ({ ...l, project }))]; return next.length || old.length ? next : old; });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- compares the feed with the one before it
  }, [people, folded, project]);

  const say = (err, key) => setError(humanizeAction(err, t, { fallbackKey: key }));
  const check = async () => {
    setBusy(true); setError(null);
    try { await refreshCommentInbox(); await replyActs.refresh(); } catch (e) { say(e, 'comments.inbox.error'); } finally { setBusy(false); }
  };
  const turnOn = async (patch) => {
    if (!config?.rev || busy) return;
    setBusy(true); setError(null);
    try {
      await saveConfig(config.rev, { posting: patch });
      if (patch.commentWatch) refreshCommentInbox().then(replyActs.refresh).catch(() => {});
    } catch (e) { say(e, 'settings.saveFailed'); } finally { ['config', 'radar'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); setBusy(false); }
  };
  // From a line of the agent's log to the person it found, also when they are folded away.
  useEffect(() => {
    if (loading || !toFind) return;
    const item = [...people, ...folded, ...done].find((i) => i.commentId === toFind || i.twins?.some((s) => signalKeyOf(s) === toFind));
    setChosen({ tab: 'discovered', project });
    setCards(Math.max(CARDS, people.indexOf(item) + 1));
    if (item && !people.includes(item)) setUnfolded(idOf(item, project));
    setArrived((v) => ({ key: item?.commentId || null, n: v.n + 1 }));
    onPlace?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the arrival, nothing else
  }, [toFind, loading]);
  useEffect(() => {
    if (!arrived.key) return;
    const el = [...document.querySelectorAll('[data-reply-open]')].find((x) => x.dataset.replyOpen === arrived.key);
    el?.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth', block: 'center' });
  }, [arrived]);
  const flip = () => {
    const next = order === 'old' ? 'new' : 'old';
    try { localStorage.setItem(ORDER_KEY, next); } catch { /* storage off: it holds for this visit */ }
    setOrder(next);
  };

  /* ---- the gear ---- */
  const lanes = laneLines(data);
  const agentKnown = Boolean(health?.setup);
  const agentLive = health?.setup?.agent?.validation?.state === 'live';
  const needsHand = machineAsks.length > 0 || lanes.some((l) => l.lane !== 'linkedin') || Object.values(feed?.sources || {}).some((s) => s && s.ok === false && ['needs_scope'].includes(s.error));
  const gear = allClients ? null : (
    <span className="relative">
      <RadarGear place={toReplies || toFind ? null : place} onPlace={onPlace} onNavigate={onNavigate}>
        <RadarMachine {...props} />
        {watching && lanes.length ? (
          <SettingGroup title={t('radar.one.lanes')}>
            <div className="grid gap-1.5">
              {lanes.filter((l) => l.lane !== 'linkedin').map((l) => <LaneLine key={l.lane} line={l} onNavigate={onNavigate} onRefresh={check} busy={busy} t={t} />)}
              {lanes.some((l) => l.lane === 'linkedin') ? <p className={QUIET}>{t('replies.linkedin')} <a href="https://www.linkedin.com/notifications/" target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>{t('replies.err.look', { lane: laneLabel('linkedin') })}</a></p> : null}
            </div>
          </SettingGroup>
        ) : null}
        <SeeSettings />
      </RadarGear>
      {needsHand ? <span data-radar-dot="" role="img" aria-label={t('radar.one.dot')} className="pointer-events-none absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white dark:ring-zinc-950" /> : null}
    </span>
  );
  const menu = typeof trail === 'function' ? trail([]) : null;
  const words = (label, n) => (n ? `${label} · ${fmtInt(n)}` : label);
  const head = (
    <div data-spot="radar" className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-3">
      {lead}
      <RadarIcon size={18} className="text-brand dark:text-brand-light" aria-hidden="true" />
      <h2 className="truncate font-display text-base font-bold">{t('nav.radar')}</h2>
      <div className="max-sm:order-last max-sm:basis-full sm:ml-2" data-radar-tabs="">
        <Segmented
          wide={phone} label={t('radar.segment.aria')} value={tab} onChange={(v) => { setChosen({ tab: v, project }); setOpened(false); }}
          options={[{ key: 'discovered', label: words(t('radar.segment.discovered'), people.length) }, { key: 'replies', label: words(t('replies.segment'), reps.length) }]}
        />
      </div>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {watching && !allClients && tab === 'replies' ? <CheckReplies /> : null}
        {gear}
        {menu ? <span className="ml-2 flex shrink-0 items-center">{menu}</span> : null}
      </span>
    </div>
  );

  /* ---- above both pages ---- */
  const failed = [...new Map([...allFailed, ...allInboxFailed].map((f) => [f.client.id, f])).values()];
  const notes = (
    <>
      {allClients ? failed.map(({ q, client }) => <div key={client.id} role="alert" className={LINE_ROSE}><span className="min-w-0 flex-1">{t('clientSwitcher.loadFailed', { name: client.displayName })}</span><button type="button" onClick={() => q.refetch()} className={LINE_BUTTON}>{t('clientSwitcher.retry')}</button></div>) : null}
      {error ? <div className={LINE_ROSE}><span role="alert" className="min-w-0 flex-1">{error.text}</span>{error.raw ? <InfoTip label={error.raw} /> : null}</div> : null}
      {!allClients && ((watching && (inboxQ.isError || inboxQ.failureCount > 0)) || (radarOn && feedQ.isError)) ? <div role="alert" data-replies-stale="" className={LINE_AMBER}><TriangleAlert size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-[1_1_11rem]">{t(data || feed ? 'replies.stale' : 'replies.unread')}</span><button type="button" onClick={() => { inboxQ.refetch(); if (radarOn) feedQ.refetch(); }} className={LINE_BUTTON}><RefreshCw size={13} aria-hidden="true" />{t('replies.stale.again')}</button></div> : null}
      {radarOn && !allClients && (agentLive || !agentKnown) ? <Unsearched feed={feed} onOpen={() => onPlace?.('gear')} t={t} /> : null}
      {!allClients && (!radarOn || (agentKnown && !agentLive)) ? (
        <div data-radar-start="" className="flex flex-wrap items-center gap-3 rounded-2xl bg-brand/10 p-4 dark:bg-brand-light/10">
          <Bot size={20} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
          <div className="min-w-0 flex-[1_1_16rem]"><p className="text-sm font-bold">{t('radar.one.start')}</p><p className={QUIET}>{t(agentLive ? 'radar.one.start.on' : 'radar.one.start.agent')}</p></div>
          {agentLive || !agentKnown ? <button type="button" onClick={() => turnOn({ radar: { ...radar, enabled: true } })} disabled={!config?.rev || busy} className={MAIN}>{t('radar.disabled.enable')}</button>
            : <button type="button" onClick={() => onNavigate?.('setup', 'agent')} className={MAIN}>{t('radar.scan.connectFirst')}</button>}
        </div>
      ) : null}
    </>
  );
  const page = (children, above = notes) => <div data-radar-page={tab} className="space-y-3 pb-16" style={{ paddingBottom: 'var(--pp-toast-h, 0px)' }}>{head}{above}{children}</div>;
  if (loading) return page(<div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>);

  const scanAt = Date.parse((feed?.nextScan?.agent?.armed && feed.nextScan.agent.at) || '');
  const sweepAt = Date.parse((watching && data?.nextSweep) || '');
  const next = (tab === 'replies' ? [sweepAt] : [scanAt]).find((x) => x > Date.now()) || null;
  const last = tab === 'replies' ? Date.parse(data?.lastSweep || '') : Date.parse(feed?.lastScan || '');
  const clock = tab === 'discovered' && next && last ? t('radar.two.clock', { last: when(last), next: when(next) }) : next ? t('radar.one.next', { at: when(next) }) : last ? t('radar.one.seen', { at: when(last) }) : null;
  const ends = clock ? <p className={`px-2 pb-1 pt-2 ${QUIET}`}>{clock}</p> : null;
  const later = next ? t('radar.one.nobody.next', { at: when(next) }) : t('radar.one.nobody.off');
  const link = (i) => (i.postId ? <PostLink item={i} project={project} onOpenPost={onOpenPost} t={t} /> : null);
  const one = {
    t, project, data, config: radar, allClients, accounts, me: activeClient?.displayName || t('replies.me'), agentLive, native, threadOfRadar, signalOf, postOf, findActs, replyActs, watchlist, replies: reps, leave, onNavigate, onOpenPost, machine: props,
    onAllDone: (same) => show(reps.filter((i) => !same.includes(i))[0] || null, { write: true }),
  };
  const ignore = (i) => { leave(i); if (i.group) findActs.ignore(i); else replyActs.done(i); };

  /* ---- Discovered ---- */
  if (tab === 'discovered') {
    const hasSearch = allClients || !radarOn || (radar.queries || []).length > 0;
    const quietFeed = !allClients && (!radarOn || (agentKnown && !agentLive));
    const isOpen = (i) => unfolded === idOf(i, project);
    const flipOpen = (i) => setUnfolded(isOpen(i) ? null : idOf(i, project));
    const past = done.length + ignored.length;
    const came = (l) => l.some((i) => i.commentId === arrived.key);
    return page(
      <div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-3.5" data-radar-feed="">
        {kept.map((k) => <OnePerson key={k.id} item={k.item} radar={one} gone onNext={() => setKept((l) => l.filter((x) => x !== k))} nextWords={t('replies.gone.close')} />)}
        {radarOn && !allClients && feed?.factsMissing ? <div data-radar-facts="" className={LINE_INFO}><span className="min-w-0 flex-[1_1_11rem]">{t('radar.facts.ask')}</span><button type="button" onClick={() => onPlace?.('brand')} className={LINE_BUTTON}>{t('radar.facts.write')}</button></div> : null}
        {people.slice(0, cards).map((i) => <OnePerson key={idOf(i, project)} item={i} radar={one} />)}
        {people.length > cards ? <button type="button" onClick={() => setCards((n) => n + CARDS)} className={`${LINE_BUTTON} mx-auto`}>{t('radar.two.moreCards', { n: fmtInt(people.length - cards) })}</button> : null}
        {people.length || kept.length || quietFeed ? null : (
          <div className={PANEL}>
            {hasSearch ? <Big Icon={CircleCheck} title={t('radar.two.nobody')}>{later}</Big>
              : <Big Icon={RadarIcon} title={t('radar.noQueries.title')} action={<button type="button" onClick={() => onPlace?.('gear')} className={`${MAIN} mt-2`}><SettingsIcon size={14} aria-hidden="true" />{t('radar.noQueries.cta')}</button>}>{t('radar.two.noSearch')}</Big>}
          </div>
        )}
        {folded.length || past || ends ? (
          <section aria-label={t('radar.two.rest')} className={`${PANEL} p-2.5`}>
            {folded.length ? (
              <Fold key={came(folded) ? `more ${arrived.n}` : 'more'} startOpen={came(folded)} words={t('radar.one.more')} n={folded.length}>
                {folded.slice(0, 50).map((i) => (
                  <div key={idOf(i, project)} className="grid gap-2">
                    <Row item={i} current={isOpen(i)} onPick={() => flipOpen(i)} onIgnore={() => ignore(i)} t={t} />
                    {isOpen(i) ? <OnePerson item={i} radar={one} /> : null}
                  </div>
                ))}
              </Fold>
            ) : null}
            {past ? (
              <Fold key={came(done) ? `done ${arrived.n}` : 'done'} startOpen={came(done)} words={t('radar.one.done')} n={past}>
                {done.slice(0, 50).map((i) => (
                  <div key={idOf(i, project)} className="grid gap-2">
                    <button type="button" onClick={() => flipOpen(i)} aria-expanded={isOpen(i)} className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition hover:bg-zinc-200/60 max-sm:min-h-11 dark:hover:bg-zinc-800/60">
                      <LaneGlyph lane={i.lane} /><span className="min-w-0 flex-1"><b className="block truncate" dir="auto">{whoWrote(i, t)}</b><span className={QUIET}>{t(i.find.replied ? 'radar.one.did.sent' : i.find.copyPosted ? 'radar.one.did.copied' : 'radar.one.did.onItsWay')}</span></span>
                    </button>
                    {isOpen(i) ? <OnePerson item={i} radar={one} isDone /> : null}
                  </div>
                ))}
                {ignored.map((i) => (
                  <div key={`ignored ${i.commentId}`} data-ignored={i.commentId} className="flex min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-[13px]">
                    <span className="mt-0.5"><LaneGlyph lane={i.lane} /></span>
                    <div className="min-w-0 flex-1"><b className="block truncate" dir="auto">{whoWrote(i, t)}</b><p dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{i.text}</p><p className={QUIET}>{t(i.by === 'less' ? 'replies.ignored' : 'radar.two.done')}</p></div>
                    <button type="button" onClick={() => findActs.back(i)} className={LINE_BUTTON}><RotateCcw size={13} aria-hidden="true" />{t('replies.bringBack')}</button>
                  </div>
                ))}
              </Fold>
            ) : null}
            {ends}
          </section>
        ) : null}
      </div>,
    );
  }

  /* ---- Replies to you ---- */
  const tip = t(order === 'old' ? 'replies.order.old' : 'replies.order.new');
  const flipper = reps.length > 1 ? <Tip label={tip}><button type="button" onClick={flip} aria-label={tip} className={ICON_BUTTON}><ArrowDownUp size={14} aria-hidden="true" /></button></Tip> : null;
  const onShow = !phone || opened ? cur?.id : null;
  const off = !watching && !allClients;
  const firstCheck = !off && !allClients && !data?.lastSweep && !reps.length;
  const nobody = off
    ? <Big Icon={MessageSquare} title={t('replies.off.title')} action={<button type="button" onClick={() => turnOn({ commentWatch: { enabled: true } })} disabled={!config?.rev || busy} className={`${MAIN} mt-2`}>{busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}{t('replies.off.on')}</button>}>{t('replies.off.body', { hours: tCount(t, 'replies.everyHours', config?.posting?.commentWatch?.intervalHours || 4), days: config?.posting?.commentWatch?.windowDays || 14 })}</Big>
    : firstCheck
      ? <Big Icon={RefreshCw} spin={busy} title={t('comments.inbox.firstCheck.title')} action={<button type="button" onClick={check} disabled={busy} className={`${MAIN} mt-2`}>{t('comments.inbox.checkNow')}</button>}>{t('comments.inbox.firstCheck.body')}</Big>
      : <Big Icon={CircleCheck} title={t('radar.one.nobody')}>{allClients && !watching ? t('replies.off.all') : later}</Big>;
  if (off && !list.length) return page(<section className={PANEL}>{nobody}</section>);
  const left = (
    <section aria-label={t('radar.one.list')} data-radar-list="" className={`${PANEL} p-2.5 md:sticky md:top-3 md:max-h-[calc(100dvh-7rem)] md:overflow-y-auto md:scrollbar-soft`}>
      {list.length ? (
        <Group title={t('replies.segment')} n={reps.length} action={flipper}>
          <Rows list={reps.filter((i) => !i.group)} project={project} current={onShow} more={more} onMore={(p) => setMore((m) => ({ ...m, [p]: (m[p] || 0) + MORE_STEP }))} onPick={pick} onIgnore={ignore} t={t} />
          {[...reps.filter((i) => i.group), ...marked].map((i) => <Row key={idOf(i, project)} item={i} current={idOf(i, project) === onShow} onPick={() => pick(i)} onIgnore={() => ignore(i)} t={t} />)}
        </Group>
      ) : phone ? nobody : null}
      {spamRule === 'fold' && spam.length ? <Fold words={t('radar.one.spam.n')} n={spam.length}>{spam.slice(0, 50).map((i) => <SpamRow key={idOf(i, project)} item={i} onHam={() => replyActs.back(i)} />)}</Fold> : null}
      {quiet.length ? (
        <Fold words={t('replies.noAnswer')} n={quiet.length}>
          {quiet.slice(0, 50).map((i) => <QuietRow key={idOf(i, project)} item={i} post={link(i)} />)}
          <button type="button" onClick={() => replyActs.seen(quiet)} className={`${LINE_BUTTON} m-1 w-fit`}>{t('replies.seen')}</button>
        </Fold>
      ) : null}
      {settled.length ? <Fold words={t('radar.one.done')} n={settled.length}>{settled.slice(0, 50).map((s) => <SettledRow key={`${idOf(s.item, project)}-${s.at}`} entry={s} post={link(s.item)} onBack={() => replyActs.back(s.item)} />)}</Fold> : null}
      {ends}
    </section>
  );
  const item = at >= 0 ? list[at] : cur?.item || null;
  const back = <button type="button" onClick={() => setOpened(false)} className={`${LINE_BUTTON} -ml-1`}><ChevronLeft size={15} aria-hidden="true" />{t('radar.one.all')}</button>;
  const talk = item ? (
    <OnePerson
      key={cur.id} item={item} radar={one} gone={at < 0} focus={focus.id === cur.id ? focus.n : 0} lead={phone ? back : null}
      onNext={() => show(reps[Math.min(lastAt.current, reps.length - 1)] || null, { write: true })} nextWords={t(reps.length ? 'replies.gone.next' : 'replies.gone.close')}
    />
  ) : <section className={`${PANEL} min-w-0`}>{nobody}</section>;
  // On a phone the conversation is the whole page; what is wrong elsewhere waits at the list.
  if (phone) return opened && item ? page(talk, null) : page(left);
  return page(<div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 md:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[350px_minmax(0,1fr)]">{left}{talk}</div>);
}
