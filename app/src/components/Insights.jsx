// Insights: how the posts did in a period, against the one before (docs/ux/numbers-frame.md). All
// numbers and all reasons come from the engine in one answer (lib/numbers.mjs), the same an agent gets.
// "What you published" is the page as it opens. What came in and the one table are further sections;
// every section can be switched on or off in the gear, and put away where it stands.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChartColumn, Plug, RefreshCw, TriangleAlert } from 'lucide-react';
import { fetchInsights, useConfig, useDigest, useFollowers, useInsights, useClients, useNumbers, usePendpostHealth, usePlans, useProjectConfigs } from '../lib/api.js';
import { humanizeAction, laneLabel } from '../lib/failureCopy.js';
import { setupIdOf, X_PORTAL_URL } from '../lib/format.js';
import { revealNumbersTable, saveNumbersTable, useSaveSetting, useSaveView, useStore, useViewSettings } from '../lib/ownerData.js';
import { useIsPhone } from '../lib/useIsPhone.js';
import { showToast } from './AppToast.jsx';
import { CameIn } from './insights/CameIn.jsx';
import { FollowersOf, followersOf } from './insights/Followers.jsx';
import { Folds } from './insights/Folds.jsx';
import { Failed, ReadNotes, Stopped, stopped } from './insights/Notes.jsx';
import { OneTable } from './insights/OneTable.jsx';
import { Overview } from './insights/Overview.jsx';
import { Gear, Metric, Period, Reading, TableFile } from './insights/PageHead.jsx';
import { Posts } from './insights/Posts.jsx';
import { Report, WhoseReport } from './insights/Report.jsx';
import { SECTIONS, useWords } from './insights/words.js';
import { Card, MUTED } from './insights/parts.jsx';
import { ACCOUNT_BLOCKS } from './insights/AccountBlocks.jsx';
import { Segmented, Skeleton } from './ui.jsx';
import { Button } from './ui/Button.jsx';
import { useConfirm } from './ui/confirm.jsx';
import InfoTip from './ui/InfoTip.jsx';

// X bills every read, so a free refresh leaves it out and "everything" says the cost first.
const METERED_LANE = 'x';
// What one reading of X takes: the newest 30 posts of the last 14 days (scripts/x-social.mjs).
const X_READ_WINDOW = 30;
const X_READ_DAYS = 14;
// The page as it opens, while the answer of the settings is not there or cannot be read.
const FIRST = { sections: { answer: true, networks: true, best: true, posts: true, tiles: false, chart: false, brought: false, table: false, audience: true, digest: true }, period: '30', first: 'views' };
const OF_ONE_PROJECT = new Set(['audience', 'digest']);

// Read an X row out of a fetch response into the muted state it should render. The X
// insights verb emits engine_failure with the raw HTTP text (scripts/x-social.mjs
// cmdInsights), so 402 (credits) and 401/403 (scope) are classified off the message.
function classifyXFetch(results) {
  const row = (results || []).find((r) => (r.platform === METERED_LANE || r.lane === METERED_LANE) && r.ok === false);
  if (!row) return null;
  const msg = `${row.error || ''} ${row.errorMessage || ''}`;
  if (/\b402\b|credit|depleted|guthaben/i.test(msg)) return 'credits';
  if (/needs_scope|\b401\b|\b403\b|scope|unauthor|not authenticated|token|expired/i.test(msg)) return 'needs_scope';
  return 'error';
}

// The lanes a refresh could not update (the server's failedLanes), as display names. X has
// its own status line and a disabled Google API has its own "turn on" line, so
// both are left out here: one line per issue, never the same lane twice.
function partialLaneNames(res) {
  const failed = Array.isArray(res?.failedLanes) ? res.failedLanes : [];
  return [...new Set(failed
    .filter((f) => f && f.lane !== METERED_LANE && f.reason !== 'api_disabled')
    .map((f) => laneLabel(f.lane)))];
}

// A YouTube analytics read fails when the API is DISABLED in the GCP project (the live
// 60s-news case: the YouTube Analytics API not enabled). The engine labels that row
// error:'api_disabled' and carries the Cloud-console activation URL. Unlike an expired
// scope, a reconnect fixes nothing here - the fix is to ENABLE the API - so this is
// classified apart and surfaced with an "enable" link, never the reconnect copy. Returns
// the activation URL (or '' when the row carried none) so the caller can render, or null.
function apiDisabledHelp(results) {
  const row = (results || []).find((r) => r && r.ok === false && r.error === 'api_disabled');
  if (!row) return null;
  return typeof row.helpUrl === 'string' ? row.helpUrl : '';
}

function Empty({ Icon, title, text, raw = null, action }) {
  return (
    <Card label={title}>
      <div className="grid justify-items-center gap-1.5 px-4 py-20 text-center">
        <Icon size={26} className="text-brand dark:text-brand-light" aria-hidden="true" />
        <p className="text-sm font-bold">{title}</p>
        {text ? <p className={`${MUTED} max-w-[52ch] text-[13px]`}>{text}{raw ? <InfoTip label={raw} /> : null}</p> : null}
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </Card>
  );
}

export default function Insights({ active, allClients = false, onOpenPost, onNavigate, lead = null, trail = null, onOneProject = null }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const store = useStore();
  const phone = useIsPhone();
  const settings = useViewSettings('numbers', active);
  const saveView = useSaveView('numbers');
  const saveSetting = useSaveSetting();
  const view = settings.data?.sections ? settings.data : { ...FIRST, defaults: FIRST };
  // Chosen on the page: until then the page stands as the settings say.
  const [ownAsk, setAsk] = useState(null);
  const [ownMetric, setMetric] = useState(null);
  const [net, setNet] = useState(null);
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState({});
  const ask = ownAsk || { period: view.period };
  // Two pages in one: the numbers, and the report for a client (beta, per project).
  const [tab, setTab] = useState('numbers');
  const metric = ownMetric || view.first;
  const { data: config } = useConfig(active && !allClients);
  const { data: clients } = useClients();
  const projects = allClients ? (clients?.clients || []).filter((c) => c.status !== 'archived') : [];
  const configs = useProjectConfigs(projects.map((c) => c.id), active && allClients);
  const withReports = projects.filter((c, i) => configs[i]?.data?.posting?.beta?.reports === true);
  const reportsOn = allClients ? withReports.length > 0 : config?.posting?.beta?.reports === true;
  const onReport = tab === 'report' && reportsOn;
  const { data: got, error, isError, isPending, isPlaceholderData, refetch, isFetching } = useNumbers(ask, { all: allClients, narrow: phone, enabled: active && !settings.isPending && !onReport });
  const numbers = got?.networks ? got : null;
  const w = useWords(numbers || {});
  // What belongs to one project: its audience, its summary, its two settings of reading.
  const one = active && !allClients;
  const { data: stored } = useInsights(one);
  const { data: digest } = useDigest(one && view.sections.digest);
  const { data: health } = usePendpostHealth(active);
  const { data: plans } = usePlans();
  // Beta, per project: followers over time.
  const followersOn = one && config?.posting?.beta?.followers === true;
  const { data: read1 } = useFollowers(ask, followersOn);
  const followers = followersOn && read1?.ok ? read1 : null;

  const xRow = health?.setup?.platforms?.find((r) => r.platform === METERED_LANE) || null;
  const xLive = xRow?.status === 'connected' && !['unproven', 'failed'].includes(xRow?.validation?.state);
  const xOn = Boolean(config?.posting?.insights?.meteredAuto?.includes?.(METERED_LANE));
  const since = Date.now() - X_READ_DAYS * 864e5;
  const xPosts = Math.min((plans?.campaigns || []).reduce((n, c) => n + (c.posts || []).filter((p) => p?.ids?.xPostId && Date.parse(p.postedAt) > since).length, 0), X_READ_WINDOW);

  // Read now. `free` never spends; `all` reads X too, after the question. What could not be read is
  // named in a line of its own and is never passed over with a "done".
  const readNow = async (scope) => {
    if (scope === 'all' && !await confirm({ title: w.t('insights.cost.title'), body: w.count('read.cost', xPosts), confirmLabel: w.say('read.costYes'), danger: true })) return;
    setBusy(true);
    setRead({});
    try {
      const res = await fetchInsights({ scope });
      const notes = { x: scope === 'all' ? classifyXFetch(res?.results) : null, apiUrl: apiDisabledHelp(res?.results), lanes: partialLaneNames(res) };
      setRead(notes);
      if (!notes.x && notes.apiUrl === null && !notes.lanes.length) showToast({ text: w.say('read.done') });
      await Promise.all(['insights', 'digest'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    } catch (err) {
      if (err?.code === 'in_flight') setRead({ x: 'in_flight' });
      else showToast({ kind: 'error', ...humanizeAction(err, w.t, { fallbackKey: 'numbers.read.failed' }) });
    } finally { setBusy(false); }
  };
  const setX = async (on) => {
    if (on && !await confirm({ title: w.say('x.title'), body: w.count('x.body', xPosts), confirmLabel: w.say('switchOn'), cancelLabel: w.say('x.no') })) return;
    const say = (next) => ({ insights: { meteredAuto: next ? [METERED_LANE] : [] } });
    saveSetting(say(on), { done: w.say(on ? 'x.on' : 'x.off'), undo: say(!on) });
  };
  const after = config?.posting?.insights?.countAfterDays === 3 ? 3 : 7;
  const setAfter = (v) => saveSetting({ insights: { countAfterDays: Number(v) } }, { done: w.say(`x.after.${v}`), undo: { insights: { countAfterDays: after } } });

  const setBeta = (key, on) => saveSetting({ beta: { [key]: on } }, { done: w.say(`beta.${key}.${on ? 'on' : 'off'}`), undo: { beta: { [key]: !on } } });

  const onView = (patch) => { if (patch.period) setAsk(null); if (patch.first) setMetric(null); saveView(patch); };
  const hide = (id) => saveView({ sections: { [id]: false } }, { done: w.say('hidden', { section: w.say(`section.${id}`) }), undo: { sections: { [id]: true } } });
  const reset = () => saveView({ reset: true }, { done: w.say('resetDone'), undo: { sections: { ...view.sections } } });
  const saveFile = (what) => store(
    () => saveNumbersTable({ ...(what === 'all' ? { period: 'all' } : ask), all: allClients }),
    {
      done: (res) => w.say('file.saved', { name: res.name, posts: w.count('posts', res.posts) }),
      action: { label: w.t('projects.download.show'), onClick: () => store(() => revealNumbersTable()) },
      refused: (err) => { if (!['empty', 'full', 'denied', 'failed'].includes(err?.error)) return false; showToast({ kind: 'error', text: w.say(`file.${err.error}`), action: err.error === 'empty' ? null : { label: w.t('place.tryAgain'), onClick: () => saveFile(what) }, duration: 30_000 }); return true; },
    },
  );

  const on = Object.fromEntries(SECTIONS.map((k) => [k, view.sections[k] && !(allClients && OF_ONE_PROJECT.has(k))]));
  const nothingOn = SECTIONS.every((k) => !on[k]);
  const picked = numbers?.networks.some((n) => n.platform === net) ? net : null;
  const quiet = numbers ? stopped(numbers, one ? stored?.stale : null) : [];
  const xOnHere = !one ? null : xLive ? { label: w.say('switchOn'), run: () => setX(true) } : onNavigate ? { label: w.t('insights.x.error.connect'), run: () => onNavigate('setup', 'x'), reason: w.say('xNotConnected') } : null;
  const connected = health?.setup?.platforms?.some((r) => r.status === 'connected');
  const account = stored?.account || {};
  const hasAccount = Object.keys(account).some((lane) => ACCOUNT_BLOCKS[lane]);
  const readError = isError && !numbers ? humanizeAction(error, w.t, { fallbackKey: 'numbers.error.text' }) : null;
  const tools = (
    <>
      <Reading busy={busy} lastFetch={numbers?.projects.map((p) => p.lastFetch).filter(Boolean).sort().pop() || null} onRead={readNow} xPosts={xPosts} all={allClients} w={w} disabled={!numbers} />
      <TableFile numbers={numbers} onSave={saveFile} w={w} disabled={!numbers} />
      <Gear view={view} onView={onView} onReset={reset} w={w} disabled={settings.isPending} project={one ? { name: numbers?.projects[0]?.name, xLive, xOn, onX: setX, after, onAfter: setAfter, beta: config?.posting?.beta || {}, onBeta: setBeta, ready: Boolean(config) } : null} />
      <span className="contents max-md:[&_button]:h-11 max-md:[&_button]:w-10">{trail}</span>
    </>
  );

  const tabs = reportsOn ? <span className="max-md:w-full max-md:[&>div]:w-full max-md:[&_button]:h-9 max-md:[&_button]:flex-1 max-md:[&_button]:justify-center"><Segmented label={w.t('report.tab')} value={onReport ? 'report' : 'numbers'} onChange={setTab} options={['numbers', 'report'].map((k) => ({ key: k, label: w.t(`report.tab.${k}`) }))} /></span> : null;
  const head = (tail, middle) => (
    <header className="glass-panel relative z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-4 py-3 max-md:gap-x-1 max-md:px-3">
      {lead}
      <h1 className="min-w-0 truncate font-display text-base font-bold max-md:flex-1">{w.t('nav.insights')}</h1>
      {phone ? <span className="flex items-center gap-1">{tail}</span> : null}
      {tabs}
      {middle ? <span className="flex min-w-0 items-center gap-3 max-md:w-full max-md:gap-2">{middle}</span> : null}
      {phone ? null : <span className="ml-auto flex items-center gap-2">{tail}</span>}
    </header>
  );
  const end = <span className="contents max-md:[&_button]:h-11 max-md:[&_button]:w-10">{trail}</span>;
  if (onReport && allClients) return <div className="flex flex-col gap-4 max-md:gap-3">{head(end)}<WhoseReport clients={withReports} onPick={(id) => onOneProject?.(id)} w={w} /></div>;
  if (onReport) return <Report ask={ownAsk} onAsk={setAsk} onNavigate={onNavigate} head={({ period, gear, save }) => head(<>{gear}{phone ? null : save}{end}</>, <>{period}{phone ? <span className="flex-1">{save}</span> : null}</>)} />;

  let body;
  if (readError) {
    body = <Empty Icon={TriangleAlert} title={w.say('error.title')} text={readError.text} raw={readError.raw} action={<Button variant="primary" size="sm" disabled={isFetching} onClick={() => refetch()}><RefreshCw size={13} aria-hidden="true" />{w.t('place.tryAgain')}</Button>} />;
  } else if (!numbers) {
    body = isPending ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-72 w-full" /><Skeleton className="h-96 w-full" /></div> : null;
  } else if (!numbers.total) {
    body = (
      <>
        <Empty
          Icon={ChartColumn} title={w.say('empty.title')} text={w.say('empty.text', { after: w.after })}
          action={!onNavigate ? null : connected === false ? <Button variant="primary" size="sm" onClick={() => onNavigate('setup')}><Plug size={13} aria-hidden="true" />{w.say('empty.connect')}</Button> : <Button variant="primary" size="sm" onClick={() => onNavigate('planner')}>{w.say('empty.plan')}</Button>}
        />
        {one && hasAccount ? <Folds w={w} on={{ ...on, digest: false }} onHide={hide} account={account} labels={stored?.metricLabels} /> : null}
      </>
    );
  } else {
    const props = { numbers, metric, w, on, onHide: hide, all: allClients, onOpenPost, onXOn: xOnHere };
    const published = on.answer || on.networks || on.best || on.posts || on.table;
    const none = !numbers.posts.length;
    body = (
      <>
        {nothingOn ? (
          <Card label={w.say('off.title')}><p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]"><span>{w.say(SECTIONS.some((k) => view.sections[k]) ? 'off.oneProject' : 'off.text')}</span><Button size="sm" onClick={reset}>{w.say('gear.reset')}</Button></p></Card>
        ) : null}
        {published && none ? (
          <Empty Icon={CalendarDays} title={w.say('noPosts.title')} text={w.span(numbers.from, numbers.to)} action={ask.period === '90' ? null : <Button size="sm" onClick={() => setAsk({ period: '90' })}>{w.say('noPosts.show90')}</Button>} />
        ) : null}
        {none ? null : <Overview {...props} picked={picked} onPick={on.posts || followers ? setNet : null} onPeriod={setAsk} followers={followers} />}
        {!none && picked && on.networks ? <FollowersOf key={picked} f={followersOf(followers, picked)} w={w} onConnect={onNavigate ? (p) => onNavigate('setup', setupIdOf(p)) : null} /> : null}
        {none ? null : <Posts key={`${numbers.from}|${numbers.to}`} {...props} picked={on.posts ? picked : null} onPick={setNet} />}
        <CameIn {...props} />
        {none ? null : <OneTable {...props} />}
        {one ? <Folds w={w} on={on} onHide={hide} account={account} labels={stored?.metricLabels} digest={digest?.digest} digestAt={digest?.generatedAt} /> : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4 max-md:gap-3">
      {head(tools, <><Period numbers={numbers} ask={ask} onAsk={setAsk} w={w} /><Metric value={metric} onChange={setMetric} w={w} /></>)}
      {numbers ? <Failed list={numbers.failed} w={w} onRetry={() => refetch()} /> : null}
      <ReadNotes read={read} portalUrl={xRow?.playbook?.portalUrl || X_PORTAL_URL} w={w} onNavigate={onNavigate} />
      {quiet.length ? <div className="space-y-2"><Stopped list={quiet} others={numbers.networks.some((n) => !n.stale.length && !n.off)} projects={numbers.projects} w={w} onNavigate={onNavigate} /></div> : null}
      <div className={`flex flex-col gap-4 transition-opacity max-md:gap-3 ${isPlaceholderData ? 'opacity-60' : ''}`} aria-busy={isPlaceholderData || undefined}>{body}</div>
    </div>
  );
}
