import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Languages, Moon, Sun, ServerOff, TriangleAlert, XCircle, CalendarDays, LayoutGrid, List, Folder, Menu, Rows2, Rows3, CalendarClock, CalendarPlus } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useSetupByClient } from './lib/setupByClient.js';
import { usePlans, usePlansAll, useSignalsAll, useActivityAll, useCommentInboxAll, useAccounts, useActiveClient, useSetActiveClient, usePendpostHealth, useConfig, useInsights, recheckHealth } from './lib/api.js';
import { firstFreeOn, useNextSlot } from './lib/slots.js';
import { useT, tCount, useLocale, useSetLocale, useAdoptLocale, hasStoredLocale } from './lib/i18n.js';
import { applyAccent, clientAccent, DEFAULT_ACCENT } from './lib/theme.js';
import { useReschedule } from './lib/useReschedule.js';
import { useDeliveryState, useInvalidateCloud } from './lib/cloud.js';
import { startOfWeek, addDays, fmtRange, fmtRangeShort, fmtMonthYear, setCampaignNames, localDayKey, getWeekSlots, setWeekSlots, presentPlatforms, matchesFilters, statusCounts, isLate, moveToDayTarget, setupIdOf, fmtInt, applySidebarWidth, getSidebarWidth, isActionable, getPlannerDensity, setPlannerDensity, setProjectDateFormat, setOverdueGraceSeconds } from './lib/format.js';
import { mergeInboxAll } from './lib/replies.js';
import { COUNT, ReplyNumbers, useRadarCounts } from './components/radar/ReplyNumbers.jsx';
import { AuroraBackground, NoiseOverlay, FilterChip } from './components/ui.jsx';
import { TooltipProvider } from './components/ui/Tooltip.jsx';
import { useConfirm } from './components/ui/confirm.jsx';
import { makeClientSwitchGuard } from './lib/clientSwitchGuard.js';
import { MultiSelectDropdown } from './components/ui/MultiSelectDropdown.jsx';
import FilterBar from './components/FilterBar.jsx';
import Sidebar from './components/Sidebar.jsx';
import SidebarResizer from './components/SidebarResizer.jsx';
import UpdateToast from './components/UpdateToast.jsx';
import HumanizerReceipt from './components/HumanizerReceipt.jsx';
import AppToast, { showToast } from './components/AppToast.jsx';
import DevReadonlyBadge from './components/DevReadonlyBadge.jsx';
import { WeekView, MonthView, ListView, ListKeyboardShortcuts, NothingPlanned } from './components/Planner.jsx';
import PostDetail from './components/PostDetail.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import Assets from './components/Assets.jsx';
import ActivityView, { ACTION_GROUPS } from './components/Activity.jsx';
import Published from './components/Published.jsx';
import Composer from './components/Composer.jsx';
import ThreadComposer from './components/ThreadComposer.jsx';
import Insights from './components/Insights.jsx';
import Freigaben, { KeyboardShortcuts } from './components/Freigaben.jsx';
import { AgentBar, FullPermissionSign } from './components/AgentPermission.jsx';
import Settings from './components/Settings.jsx';
import Setup, { setupAttentionCount } from './components/Setup.jsx';
import Clients from './components/Clients.jsx';
import Cloud from './components/Cloud.jsx';
import Radar from './components/Radar.jsx';
import FirstRunEmptyState from './components/FirstRunEmptyState.jsx';
import NeedsYouTray, { NeedsYouToggle, useTrayFold } from './components/NeedsYouTray.jsx';
import { useTraySnoozes } from './components/NeedsYouLine.jsx';
import { SPOT_EVENT } from './lib/spotJump.js';
import { groupIssues, postIssue } from './lib/postIssue.js';
import { systemRows, withoutSnoozed } from './lib/needsYou.js';
import { lineFingerprint } from './lib/needsYouLine.js';
import { usePlannerRunNow } from './components/PlannerRunNow.jsx';
import CampaignMenu from './components/CampaignMenu.jsx';
import MessagesPopover from './components/MessagesPopover.jsx';
import { LeftPosts } from './components/PostingTimes.jsx';
import PlannerGear from './components/PlannerGear.jsx';
import { useBulk } from './components/bulk/useBulk.jsx';
import { causeRows } from './lib/ownerCauses.js';
import { useMessages } from './lib/ownerData.js';
import CalendarAppPopover from './components/CalendarAppPopover.jsx';
import { BTN_PRIMARY } from './components/ui/recipes.js';
import { RowMenu } from './components/ui/RowMenu.jsx';
import ActivityCheckNow from './components/ActivityCheckNow.jsx';
import ConnectionStatus from './components/ConnectionStatus.jsx';
import { TAP_TARGET, TAP_TARGET_Y } from './components/ui/recipes.js';

// Routable pages (hash-synced); composer/assets are still contextual overlays.
const PAGES = ['planner', 'freigaben', 'activity', 'published', 'insights', 'radar', 'assets', 'setup', 'settings', 'clients', 'cloud'];
// Page id -> i18n key. The route id 'freigaben' is the internal page key and
// stays as-is; its visible title is localized via nav.approvals. Resolved
// through t() at render so the page chrome and the browser title agree.
const PAGE_TITLE_KEYS = {
  planner: 'nav.planner',
  composer: 'nav.composer',
  activity: 'nav.activity',
  published: 'nav.published',
  freigaben: 'nav.approvals',
  insights: 'nav.insights',
  radar: 'nav.radar',
  assets: 'nav.assets',
  setup: 'nav.setup',
  settings: 'nav.settings',
  clients: 'nav.clients',
  cloud: 'nav.cloud',
};

function useDarkMode() {
  const [dark, setDark] = useState(() => localStorage.getItem('pendpost-theme') !== 'light');
  const toggle = () => {
    setDark((prev) => {
      const next = !prev;
      localStorage.setItem('pendpost-theme', next ? 'dark' : 'light');
      document.documentElement.classList.toggle('dark', next);
      return next;
    });
  };
  return [dark, toggle];
}

const HEADER_BTN = 'flex items-center gap-1.5 rounded-xl bg-zinc-200/60 px-2.5 py-1.5 text-xs font-bold transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:hover:bg-zinc-700/60';

// Which page holds a setting now that used to stand in Settings, or null.
function movedSetting(token) {
  if (token === 'planner' || token === 'messages') return { page: 'planner', place: token };
  if (token === 'engage' || token === 'radar' || String(token).startsWith('radar:')) return { page: 'radar', place: token === 'radar' ? 'gear' : token };
  return null;
}

export default function App() {
  const t = useT();
  const locale = useLocale();
  const setLocale = useSetLocale();
  const pageTitle = (p) => t(PAGE_TITLE_KEYS[p] || p);
  // Issue 6 (cross-client Freigaben/Planner): the "All projects" UI mode, driven
  // from the sidebar ClientSwitcher's own row. Persisted so a reload keeps the
  // operator's chosen scope. It never calls the server by itself - the active
  // client (below) stays whatever it was; every single-client surface (Settings,
  // Setup, Radar, ...) keeps reading it untouched.
  const [allClients, setAllClients] = useState(() => {
    try { return localStorage.getItem('pendpost.allClients') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('pendpost.allClients', allClients ? '1' : '0'); } catch { /* private mode - ignore */ }
  }, [allClients]);
  const { data: plansData, isLoading: plansLoading, isError: plansIsError } = usePlans();
  const { data: accounts, isLoading: accountsLoading } = useAccounts();
  const { activeClient, data: clientsData, activeClientId } = useActiveClient();
  // The offer list for the mode: every ACTIVE (non-archived, non-dormant-default)
  // client, mirroring ClientSwitcher's own "listed" derivation so the trigger's
  // "{n} projects" sublabel and what actually gets fetched here can never disagree.
  const allClientsList = useMemo(
    () => (clientsData?.clients || []).filter((c) => (c.status || 'active') === 'active' && !c.isDormantDefault),
    [clientsData],
  );
  // The fan-out also runs outside the mode whenever there is more than one project:
  // the attention chip and beacon read every project (see crossPosts below). The
  // Clients page runs this same fan-out, and react-query shares the ['plans', id]
  // cache, so it costs nothing extra there.
  const plansAllQueries = usePlansAll(allClientsList, allClients || allClientsList.length > 1);
  // One quiet inline notice per client whose plans read failed - never blocks the
  // rest of the merged list. Each entry keeps its own refetch so "try again" only
  // retries that one client's query.
  const allClientsFailed = useMemo(
    () => (allClients
      ? plansAllQueries
        .map((q, i) => ({ q, client: allClientsList[i] }))
        .filter(({ q, client }) => q.isError && client)
      : []),
    [allClients, plansAllQueries, allClientsList],
  );
  // Skeletons until the FIRST client's read resolves, then stream the rest in as
  // their own queries settle (react-query's normal per-query lifecycle).
  const allClientsLoading = allClients && plansAllQueries.length > 0 && plansAllQueries.every((q) => q.isLoading);
  const isLoading = allClients ? allClientsLoading : plansLoading;
  // A single client's failure never blocks the merged view (the inline notice
  // above carries it); the page-level error state stays reserved for the
  // single-client read failing outright.
  const isError = allClients ? false : plansIsError;
  // C4: Cmd-K "Switch to {client}" actions are PROP-DRIVEN (the palette stays
  // hook-free for testability) - thread the client list + active id + the switch
  // mutation (which invalidates clients + every CLIENT_SCOPED_KEYS) here.
  const setActiveClient = useSetActiveClient();
  // One readiness read shared (react-query dedupes by key) with the embedded
  // checklist; drives the quiet planner readiness panel below (US-ONB-05).
  const { data: pendpostHealth } = usePendpostHealth();
  // Every listed project's OWN setup (lib/setupByClient.js), fetched whenever posts of more
  // than one project can be on screen (the same gate as the plans fan-out above): a post is
  // judged Blocked by its own project's connections, never the active project's. Pills, rows
  // and the post detail read these entries from the cache.
  const { setupFor } = useSetupByClient(allClients || allClientsList.length > 1 ? allClientsList.map((c) => c.id) : [], { activeSetup: pendpostHealth?.setup });
  // Server locale adoption: with NO stored preference, the FIRST health payload's
  // posting.locale (setup.config key 'locale', set:true) drives the session locale,
  // session-only (never persisted), so the header toggle and future server changes
  // stay in charge. One-shot per load: the ref trips on the first payload whether or
  // not it adopts, so a later client switch (new health payload) never flips the UI
  // mid-session.
  const adoptLocale = useAdoptLocale();
  const localeAdoptedRef = useRef(false);
  useEffect(() => {
    if (localeAdoptedRef.current) return;
    const cfg = pendpostHealth?.setup?.config;
    if (!Array.isArray(cfg)) return;
    localeAdoptedRef.current = true;
    const entry = cfg.find((c) => c?.key === 'locale' && c.set && typeof c.value === 'string');
    if (entry && !hasStoredLocale()) adoptLocale(entry.value);
  }, [pendpostHealth, adoptLocale]);
  // Posting policy (config.posting): feeds presentPlatforms so the chips lead with
  // the connected + enabled + not-skipped lanes (plus any lane the loaded posts
  // actually target). Same ['config'] react-query key as Settings, so this dedupes
  // (no extra fetch).
  const { data: configData } = useConfig(true);
  const posting = configData?.posting;
  // P6: every date and time follows the active project's locale and time zone (lib/format.js
  // dateLocale). Set during render, before the children format anything.
  setProjectDateFormat(posting?.locale, posting?.defaultTimezone);
  // P4: the grace a published post's "late" mark measures against (lib/format.js minutesLate).
  setOverdueGraceSeconds(posting?.overdueGraceSeconds);
  // Evergreen recycling (dim-3 M1): the stored-insights read carries the shortlist
  // of aged winners worth re-sharing. Enabled only on Published so the archive
  // knows which rows to flag; React Query dedupes with the Insights page's own read.
  const reschedule = useReschedule();
  const invalidateCloud = useInvalidateCloud();
  // Delivery signalling: where the projects in view publish from (contract B, lib/cloud.js
  // useDeliveryState), the same state the sidebar card and the header read.
  const delivery = useDeliveryState({ allClients });
  const [page, setPage] = useState(() => {
    const h = window.location.hash.replace('#', '');
    return PAGES.includes(h) ? h : 'planner';
  });
  // Evergreen recycling (dim-3 M1): the stored-insights read carries the shortlist
  // of aged winners worth re-sharing, enabled only on Published so the archive
  // knows which rows to flag. React Query dedupes with the Insights page's read.
  const { data: insightsData } = useInsights(page === 'published');
  // Cloud purchase deep-link + Stripe return (the Shared-contract query params, owned by the
  // Cloud page — see Cloud.jsx PLAN_PARAM/INTERVAL_PARAM and ?cloud=checkout). Read ONCE from
  // the launch url: the website links a paid plan to /download?plan=<tier>[&interval=<cadence>]
  // and Stripe redirects success/cancel to /?cloud=checkout. When present we route to the Cloud
  // page, pre-select the tier / show the return banner, then strip the params from the url (so a
  // reload or hash change does not re-trigger them). The hash route is preserved.
  const cloudLaunch = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    const planRaw = sp.get('plan');
    const intervalRaw = sp.get('interval');
    const plan = ['starter', 'studio', 'agency'].includes(planRaw) ? planRaw : null;
    const interval = ['month', 'year'].includes(intervalRaw) ? intervalRaw : null;
    const cloudParam = sp.get('cloud');
    const checkoutReturn = cloudParam === 'checkout';
    // Stripe's billing-portal return lands here too (engine returnUrl = /?cloud=portal). It needs
    // the same route-to-Cloud + url-clean as checkout so fresh subscription/usage shows and the
    // stale param does not linger; no banner is required (the Cloud read refreshes on mount).
    const portalReturn = cloudParam === 'portal';
    // `paramsPresent` = the url carried ANY launch param we own (even an invalid plan value), so we
    // still strip it on mount; `any` = we have a real action to take (route + maybe pre-select).
    // ?claim=<code>: the pendpost.com checkout page's "Open pendpost" link. It only PRE-FILLS the
    // code on the Cloud page; redeeming it still takes the operator's click.
    const claimRaw = sp.get('claim');
    const claim = claimRaw && /^[0-9A-Za-z-]{4,20}$/.test(claimRaw) ? claimRaw.toUpperCase() : null;
    const paramsPresent = Boolean(planRaw || intervalRaw || cloudParam || claimRaw);
    return {
      plan,
      interval,
      claim,
      checkoutReturn,
      portalReturn,
      paramsPresent,
      any: Boolean(plan || claim || checkoutReturn || portalReturn),
    };
  }, []);
  const [cloudReturn, setCloudReturn] = useState(cloudLaunch.checkoutReturn);

  // On launch with any cloud param: jump to the Cloud page and clean the url (keep #cloud). We
  // ALSO stash a deep-linked plan/interval in sessionStorage so it survives the sign-in / connect
  // handshake — a DISCONNECTED (first-run) user has no SubscriptionMeter yet to consume the prop,
  // so without this the website's "the app pre-selects it for you" promise would break for exactly
  // the dominant funnel (website /services -> /download?plan=studio -> first app open). The Cloud
  // page consumes-and-clears the stash once it can seed the CheckoutFlow. We strip the url params
  // whenever any were present, even an unrecognized plan value, so nothing stale lingers.
  useEffect(() => {
    if (cloudLaunch.plan) {
      try {
        sessionStorage.setItem('pendpost.cloudLaunch.plan', cloudLaunch.plan);
        if (cloudLaunch.interval) {
          sessionStorage.setItem('pendpost.cloudLaunch.interval', cloudLaunch.interval);
        } else {
          sessionStorage.removeItem('pendpost.cloudLaunch.interval');
        }
      } catch { /* sessionStorage may be unavailable; deep-link is best-effort */ }
    }
    if (cloudLaunch.claim) {
      try { sessionStorage.setItem('pendpost.cloudLaunch.claim', cloudLaunch.claim); } catch { /* best-effort */ }
    }
    if (cloudLaunch.any) setPage('cloud');
    // Returning from the Stripe billing portal: force a fresh subscription/usage read so any
    // plan/payment change made in the portal shows immediately (the query is otherwise stale for
    // up to 30 s). No banner — the Cloud page just reflects the up-to-date state.
    if (cloudLaunch.portalReturn) invalidateCloud();
    if (cloudLaunch.paramsPresent && window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}#cloud`);
    }
  }, [cloudLaunch.any, cloudLaunch.paramsPresent]); // eslint-disable-line react-hooks/exhaustive-deps

  // D3: a phone opens the planner on the List (seven readable day columns cannot fit
  // 341px); wider screens keep Week. Not persisted, and the switcher is unchanged, so Week
  // and Month stay one tap away. jsdom has no matchMedia, hence the guard.
  const [view, setView] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 639px)').matches ? 'list' : 'week'
  ));
  // Week-view card density (comfortable big cards vs compact chips). A persisted
  // display preference (getPlannerDensity/setPlannerDensity mirror the card-accent
  // idiom); the local state bump re-renders the board, like Settings#cardAccent.
  const [density, setDensity] = useState(getPlannerDensity());
  // Free slots in the week: the planner's "..." menu and Settings share one stored switch.
  const [weekSlots, setWeekSlotsState] = useState(getWeekSlots());
  // The gear changes looks that the board reads while it draws: a bump draws it again.
  const [, setLook] = useState(0);
  const [campaignMenuOpen, setCampaignMenuOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [campaignFilter, setCampaignFilter] = useState('active');
  // Operator debug toggle: reveal internal (validation/test) campaigns that are
  // hidden from Published/Planner/Approvals by default. Off = the clean view.
  const [showInternal, setShowInternal] = useState(false);
  const queryClient = useQueryClient();
  // Cmd-K "Recheck status": one whole-instance probe, then the reads that show its result
  // (the status dot, Setup's chips) refetch, so the check is not only a toast.
  const recheckStatus = async () => {
    try {
      return await recheckHealth();
    } finally {
      queryClient.invalidateQueries({ queryKey: ['pendpost-health'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
    }
  };
  // Selection is a KEY, never an object snapshot (UX-08): the rendered post
  // is re-derived from fresh plan data every render, so an engine publish
  // updates the open detail panel instead of letting it lie.
  const [selectedKey, setSelectedKey] = useState(null);
  // The Setup lane to auto-expand + scroll to on the next Setup visit (deep-link
  // from an error's fix CTA). Cleared on leaving Setup so a later visit is clean.
  const [setupFocus, setSetupFocus] = useState(null);
  // The Settings section to scroll to on the next Settings visit (deep-link from the
  // Radar page's settings link). Cleared on leaving Settings so a later visit is clean.
  const [settingsFocus, setSettingsFocus] = useState(null);
  // Triage context (approvals throughput): the ordered {campaign,id} keys of the
  // list the open post was picked from, so the detail dialog can go prev/next
  // without closing. Keys, not objects, so a plans refetch re-derives fresh posts.
  const [triageKeys, setTriageKeys] = useState(null);
  const [composer, setComposer] = useState(null); // null | {mode:'create'} | {mode:'edit', post}
  // R6b humanizer receipt: the save response's {fixes, findings} when the gate
  // rewrote prose, shown as ONE quiet dismissable line (present-when-telly). Null
  // = nothing to show. No per-post store - it lives only until dismissed/replaced.
  const [humanizerReceipt, setHumanizerReceipt] = useState(null);
  const [dark, toggleDark] = useDarkMode();
  // Narrow-viewport shell: below lg the fixed sidebar rail becomes an off-canvas
  // drawer, hidden by default and opened by the header hamburger. Meaningless on
  // lg+ (the rail is always visible there), so it is closed when crossing to
  // desktop and by Escape / backdrop / nav-select.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = () => setSidebarOpen(false);
  // Clickable multi-select filters (3g), shared across all tabs, in-memory only
  // (transient scoping, not a persisted preference). Empty array = all.
  const [platformFilter, setPlatformFilter] = useState([]);
  const [typeFilter, setTypeFilter] = useState([]);
  const [statusFilter, setStatusFilter] = useState([]);
  // Freigaben's own tab ("To review" vs "All posts"), mirrored up so the shared filter
  // bar can gate the Status filter to the "All posts" tab. On "To review" the tab IS the
  // status axis (undecided work only), so a Status dropdown there is dead and redundant.
  const [freigabenMode, setFreigabenMode] = useState('pending');
  // Activity-page-only filter dimensions (C7): an outcome filter (failures only,
  // derived from entry.ok) and a small set of action groups (derived from
  // entry.action). UI-only, in-memory, applied in ActivityView's useMemo.
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [actionGroups, setActionGroups] = useState([]);
  const toggleFilter = (setter, val) => setter((prev) => (prev.includes(val) ? prev.filter((x) => x !== val) : [...prev, val]));
  const clearFilters = () => {
    setPlatformFilter([]);
    setTypeFilter([]);
    setStatusFilter([]);
    setFailuresOnly(false);
    setActionGroups([]);
  };

  // Keep the URL hash in step with the active page so a reload restores it.
  useEffect(() => {
    if (PAGES.includes(page) && window.location.hash !== `#${page}`) {
      window.history.replaceState(null, '', `#${page}`);
    }
  }, [page]);

  // Narrow-drawer lifecycle: Escape closes it, and crossing up to the lg rail
  // closes it too so its open state never lingers onto the always-visible desktop
  // rail (which would otherwise carry the drawer's dialog semantics).
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setSidebarOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sidebarOpen]);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e) => { if (e.matches) setSidebarOpen(false); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Per-client accent (US-MC-03): set --accent / --accent-light / --accent-contrast
  // on documentElement from the active client's theme, recomputed on every client
  // change AND dark-mode toggle (the light/dark brand-light slot depends on it).
  // No accent -> the shipped pendpost brand via the resolver's default.
  const accent = clientAccent(activeClient);
  useEffect(() => {
    applyAccent(accent, dark);
  }, [accent, dark]);

  // Draggable rail width: push the persisted preference onto documentElement once at
  // boot. SidebarResizer owns every change after this, writing the var directly so a
  // drag never re-renders this tree.
  useEffect(() => {
    applySidebarWidth(getSidebarWidth());
  }, []);

  // Clear the Setup deep-link focus whenever we leave Setup, so re-navigating to
  // the same lane later re-triggers the auto-expand (null -> id is a real change).
  useEffect(() => {
    if (page !== 'setup') setSetupFocus(null);
    if (page !== 'settings') setSettingsFocus(null);
  }, [page]);

  // The browser tab is the third, non-color active-client signal (US-MC-02):
  // "pendpost - <client> - <page>", so the operator always knows the client.
  useEffect(() => {
    const clientName = activeClient?.displayName;
    document.title = ['pendpost', clientName, t(PAGE_TITLE_KEYS[page] || page)].filter(Boolean).join(' · ');
  }, [activeClient?.displayName, page, t]);

  // Issue 6: the ONE campaigns list every downstream derivation reads. Off, it is
  // the untouched single-client read. In all-clients mode it is the MERGE of every
  // per-client read, with clientId/clientName/accent stamped onto each campaign
  // AND each of its posts (issue 6 step 2) - Freigaben/Planner/Sidebar counts all
  // read this one array unchanged, so the mode reuses every existing derivation
  // instead of forking a second code path. The merge itself is computed in both
  // modes: the attention chip reads it even while one project is in view.
  const mergedCampaigns = useMemo(() => {
    const merged = [];
    plansAllQueries.forEach((q, i) => {
      const client = allClientsList[i];
      if (!client || !q.data?.campaigns) return;
      const clientAccentColor = clientAccent(client) || DEFAULT_ACCENT;
      for (const c of q.data.campaigns) {
        merged.push({
          ...c,
          clientId: client.id,
          clientName: client.displayName,
          accent: clientAccentColor,
          posts: (c.posts || []).map((p) => ({ ...p, clientId: client.id, clientName: client.displayName, accent: clientAccentColor })),
        });
      }
    });
    return merged;
  }, [plansAllQueries, allClientsList]);
  const campaigns = useMemo(
    () => (allClients ? mergedCampaigns : plansData?.campaigns || []),
    [allClients, mergedCampaigns, plansData],
  );
  // During render, so the first paint already has the campaigns' own names.
  useMemo(() => setCampaignNames(campaigns), [campaigns]);
  // Radar "all projects" overview (issue 6 for the radar feed): the same fan-out
  // the planner/approvals use, but only the SIGNAL FEED merges - the per-client
  // control/summary strips (scan, jobs, GEO, next/last scan) stay single-client
  // (Radar hides them in this mode). Gated on the radar page so we do not fire N
  // radar reads while the operator is elsewhere. Each signal is stamped with its
  // project (clientId/clientName/accent) so SignalRow can badge it; single-client
  // mode never stamps, so the badge self-hides there.
  const radarAll = allClients && page === 'radar';
  const signalsAllQueries = useSignalsAll(allClientsList, radarAll);
  const radarAllSignals = useMemo(() => {
    if (!radarAll) return null;
    const merged = [];
    signalsAllQueries.forEach((q, i) => {
      const client = allClientsList[i];
      if (!client || !Array.isArray(q.data?.items)) return;
      const accent = clientAccent(client) || DEFAULT_ACCENT;
      for (const s of q.data.items) {
        merged.push({ ...s, clientId: client.id, clientName: client.displayName, accent });
      }
    });
    return merged;
  }, [radarAll, signalsAllQueries, allClientsList]);
  // One quiet inline notice per client whose radar read failed - never blocks the
  // rest of the merged feed (mirrors allClientsFailed for plans).
  const radarAllFailed = useMemo(
    () => (radarAll
      ? signalsAllQueries
        .map((q, i) => ({ q, client: allClientsList[i] }))
        .filter(({ q, client }) => q.isError && client)
      : []),
    [radarAll, signalsAllQueries, allClientsList],
  );
  // Skeletons until the FIRST project's radar read resolves, then stream the rest.
  const radarAllLoading = radarAll && signalsAllQueries.length > 0 && signalsAllQueries.every((q) => q.isLoading);
  // Radar "Replies to you" all-projects inbox: read on every page, for the number in the menu and at the posts.
  // Each per-client read carries posts[] groups and elsewhere[] items; lib/replies.js
  // mergeInboxAll stamps both with their project (so CommentInbox badges each row and threads
  // the clientId through its writes) and sums the unanswered counts for the segment label.
  const commentInboxAllQueries = useCommentInboxAll(allClientsList, allClients);
  const radarInboxAll = useMemo(() => {
    if (!allClients) return null;
    return mergeInboxAll(commentInboxAllQueries.map((q, i) => {
      const client = allClientsList[i];
      return { client: client ? { ...client, accent: clientAccent(client) || DEFAULT_ACCENT } : null, data: q.data };
    }));
  }, [allClients, commentInboxAllQueries, allClientsList]);
  const replyCounts = useRadarCounts(allClients, radarInboxAll, radarAllSignals);
  // One quiet inline notice per client whose inbox read failed - never blocks the rest.
  const radarInboxAllFailed = useMemo(
    () => (radarAll
      ? commentInboxAllQueries
        .map((q, i) => ({ q, client: allClientsList[i] }))
        .filter(({ q, client }) => q.isError && client)
      : []),
    [radarAll, commentInboxAllQueries, allClientsList],
  );
  const radarInboxAllLoading = radarAll && commentInboxAllQueries.length > 0 && commentInboxAllQueries.every((q) => q.isLoading);
  // Activity "all projects" overview (issue 6 for the event log): the same fan-out the
  // planner/approvals/radar use. Gated on the activity page so we do not fire N activity
  // reads while the operator is elsewhere. Each row is stamped with its project
  // (clientId/clientName/accent) so ActivityView can badge it and re-scope the post it
  // opens; single-client mode never stamps, so the badge self-hides there. Each client
  // feed is independently newest-first, so the merge RE-SORTS by ts desc.
  const activityAll = allClients && page === 'activity';
  const activityAllQueries = useActivityAll(allClientsList, activityAll);
  const activityAllRows = useMemo(() => {
    if (!activityAll) return null;
    const merged = [];
    activityAllQueries.forEach((q, i) => {
      const client = allClientsList[i];
      if (!client || !Array.isArray(q.data?.activity)) return;
      const accent = clientAccent(client) || DEFAULT_ACCENT;
      for (const e of q.data.activity) {
        merged.push({ ...e, clientId: client.id, clientName: client.displayName, accent });
      }
    });
    merged.sort((a, b) => (Date.parse(b.ts || 0) || 0) - (Date.parse(a.ts || 0) || 0));
    return merged;
  }, [activityAll, activityAllQueries, allClientsList]);
  // One quiet inline notice per client whose activity read failed - never blocks the
  // rest of the merged feed (mirrors radarAllFailed).
  const activityAllFailed = useMemo(
    () => (activityAll
      ? activityAllQueries
        .map((q, i) => ({ q, client: allClientsList[i] }))
        .filter(({ q, client }) => q.isError && client)
      : []),
    [activityAll, activityAllQueries, allClientsList],
  );
  // Skeletons until the FIRST project's activity read resolves, then stream the rest.
  const activityAllLoading = activityAll && activityAllQueries.length > 0 && activityAllQueries.every((q) => q.isLoading);
  // The campaign scope feeding the visible views: the planner honours the
  // campaign-filter select; the approvals page defaults to active campaigns (its
  // own "Show archive" toggle widens it). presentTypes + posts derive from here.
  const scopedCampaigns = useMemo(() => {
    // Internal campaigns drop out by default; an explicit pick always shows (it is
    // only selectable via the picker, which itself hides internal unless revealed).
    const shown = (c) => showInternal || !c.internal;
    if (page === 'freigaben') return campaigns.filter((c) => c.active && shown(c));
    return campaigns.filter((c) => {
      if (campaignFilter === 'active') return c.active && shown(c);
      if (campaignFilter === 'all') return shown(c);
      return c.id === campaignFilter;
    });
  }, [campaigns, campaignFilter, page, showInternal]);
  const scopedPosts = useMemo(() => scopedCampaigns.flatMap((c) => c.posts || []), [scopedCampaigns]);
  // The campaign the picker is scoped to (a concrete id, not active/all).
  const pickedCampaign = useMemo(() => campaigns.find((c) => c.id === campaignFilter) || null, [campaigns, campaignFilter]);
  // The operator-facing campaign set (internal hidden unless revealed) - shared by
  // every full-campaigns view (Published, Approvals, run-now) so they never leak a
  // validation campaign. The Composer keeps the full list (you may author into one).
  const visibleCampaigns = useMemo(() => campaigns.filter((c) => showInternal || !c.internal), [campaigns, showInternal]);
  // The tray's fold (UX round 10): the tray, or one needs-you icon in the planner header.
  const trayFold = useTrayFold();
  // Run-now / Check-readiness through the in-app confirm gate (B6), as items of the header's
  // overflow menu. A recorded Meta-368 disables Run-now and offers Check-readiness instead.
  const runNow = usePlannerRunNow({
    pendpostHealth,
    campaigns: visibleCampaigns,
    clientName: activeClient?.displayName || activeClient?.id || '',
    // A folded tray opens first, then scrolls into view on the next frame, once it renders.
    onCheckReadiness: () => {
      trayFold.open();
      requestAnimationFrame(() => document.getElementById('planner-tray')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    },
  });

  // Type chips reflect only the types selectable in the current page + platform
  // context (A1): with Instagram selected you see Reel/Story, never a LinkedIn
  // Text chip that would yield zero results and read as "stories are hidden".
  const presentTypes = useMemo(() => {
    const pool = scopedPosts.filter((p) => !platformFilter.length || (p.platforms || []).some((x) => platformFilter.includes(x)));
    return [...new Set(pool.map((p) => p.type))];
  }, [scopedPosts, platformFilter]);
  // Drop any selected type absent from the current context so a stale pick (e.g.
  // Text, then switch to Instagram) never strands an empty view.
  const effectiveTypeFilter = useMemo(() => typeFilter.filter((t) => presentTypes.includes(t)), [typeFilter, presentTypes]);
  // Platform chips: what is CONNECTED plus what the loaded posts actually target, so
  // a lane that holds posts without a Setup card (Radar's bluesky replies) is still
  // filterable instead of being invisible to the bar. Same idiom as presentTypes.
  const chipPlatforms = useMemo(
    () => presentPlatforms(accounts, posting, scopedPosts, platformFilter),
    [accounts, posting, scopedPosts, platformFilter],
  );

  // The setup a post is judged against for Blocked (lib/postIssue.js): the post's OWN
  // project's setup (lib/setupByClient.js, fanned out above), so the filter, the "Needs you"
  // tray, the header badge and the next-post chip judge another project's post by that
  // project's connections, never the active one's (and never "no setup", which hid real
  // blocks in other projects).
  const issueSetup = setupFor;
  const posts = useMemo(
    () => scopedPosts.filter((p) => matchesFilters(p, platformFilter, effectiveTypeFilter, statusFilter, issueSetup)),
    [scopedPosts, platformFilter, effectiveTypeFilter, statusFilter, issueSetup],
  );

  // The status tabs' live counts (FilterBar row 1): what each tab would show under the current
  // platform + type filters, over the posts the page lists (Approvals' "All posts" spans every
  // visible campaign, the planner its campaign scope).
  const statusTabCounts = useMemo(() => {
    if (!(page === 'planner' || page === 'freigaben')) return {};
    const pool = page === 'freigaben' ? visibleCampaigns.flatMap((c) => c.posts || []) : scopedPosts;
    return statusCounts(pool, platformFilter, effectiveTypeFilter, issueSetup);
  }, [page, visibleCampaigns, scopedPosts, platformFilter, effectiveTypeFilter, issueSetup]);

  const allPosts = useMemo(() => campaigns.flatMap((c) => c.posts || []), [campaigns]);
  // The live pipeline = posts of active campaigns only. Sidebar counts / next-up
  // read off this so the chrome never counts dormant archived drafts (G1).
  // allPosts stays the universe for global open-by-key + command-palette search.
  // Internal campaigns are never "live pipeline" work, so they stay out of the
  // sidebar counts / next-up unconditionally (even when the debug view reveals
  // them elsewhere) - otherwise a running validation campaign inflates pending.
  // Archived (active:false) campaigns DO count: the active flag is organizational
  // only and never gates publishing (lib/scheduler.mjs eligibleDuePosts caller),
  // so an archived campaign's draft still needs a decision and its approved post
  // still fires - the owner invariant is "nothing awaiting a decision can hide".
  const activePosts = useMemo(() => campaigns.filter((c) => !c.internal).flatMap((c) => c.posts || []), [campaigns]);
  // The sidebar pending badge counts exactly what the Freigaben "To review" queue holds:
  // the SHARED isActionable (lib/format.js). Reusing the one predicate is why the badge and
  // the queue can never disagree - a rejected post leaves both together.
  const pendingCount = useMemo(
    () => activePosts.filter(isActionable).length,
    [activePosts],
  );
  // The at-risk alarm counts LATE posts - including one still awaiting approval, which
  // is exactly when the operator most needs the signal (spec 39 C1). isLate is the SAME
  // predicate the 'overdue' status filter uses (format.js matchesFilters), so this count
  // and the list the Ueberfaellig chip opens are the same set by construction - the
  // banner can never sit above an empty list again.
  // The chip and the beacon take their WORD from the card's display state (attentionSummary):
  // a post waiting on the operator reads "Wartet auf dich" there too, never "Überfällig".
  // Every project's late posts, not just the viewed one: a failed reel in a project the
  // operator is not viewing must still light the chip (2026-09-29, seen on a client project).
  // Same predicate as Clients.jsx's per-project signal, over the same fan-out. While the
  // fan-out loads (or with one project) crossPosts is empty and the chip falls back to
  // the viewed project's posts, so it never flickers to zero.
  const crossPosts = useMemo(() => mergedCampaigns.filter((c) => !c.internal).flatMap((c) => c.posts || []), [mergedCampaigns]);
  // Studio fix flow (package C): ONE count everywhere. The "Needs you" tray, its folded header
  // icon and the Projects table read the same groups (lib/postIssue.js groupIssues) and system
  // rows (lib/needsYou.js systemRows), computed once here, and count the LINES they make
  // (needsYouCount).
  const trayPosts = crossPosts.length ? crossPosts : activePosts;
  const trayGroups = useMemo(() => groupIssues(trayPosts, issueSetup), [trayPosts, issueSetup]);
  // The planner's tray follows the platform + type filter (planner bulk round 2), so its counts
  // match the rows under it; the header badge keeps the one unfiltered count.
  const trayPostsInView = useMemo(
    () => trayPosts.filter((p) => matchesFilters(p, platformFilter, effectiveTypeFilter, [])),
    [trayPosts, platformFilter, effectiveTypeFilter],
  );
  const trayGroupsInView = useMemo(() => groupIssues(trayPostsInView, issueSetup), [trayPostsInView, issueSetup]);
  // A cloud that needs a look is a system row too (lib/needsYou.js cloudRow), so it counts in
  // the one number. Keyed on its values: the delivery state is a fresh object every render.
  const cloudKey = `${delivery.cloud.count}|${delivery.cloud.health}|${delivery.cloud.reason}|${delivery.cloud.names.join(',')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const trayCloud = useMemo(() => delivery.cloud, [cloudKey]);
  // A failure line the viewer put away with "Keep the plan" stays out of the tray AND the count
  // until its retry time, or until a new failure arrives on it (lib/needsYou.js withoutSnoozed).
  const traySnoozes = useTraySnoozes();
  // Causes of their own (a login that ends, the backup): beside the system rows, so they count in
  // the one number. Another project's stay out of it, each on a line that names the project.
  const { data: messages } = useMessages();
  const ownerCauses = useMemo(() => causeRows(messages?.causes, { activeClientId, allClients }), [messages, activeClientId, allClients]);
  const traySystem = useMemo(
    () => [...withoutSnoozed(systemRows(pendpostHealth, { posts: trayPosts, groups: trayGroups, setupFor: issueSetup, activeClientId, cloud: trayCloud }), traySnoozes, lineFingerprint), ...ownerCauses.own],
    [pendpostHealth, trayPosts, trayGroups, issueSetup, activeClientId, trayCloud, traySnoozes, ownerCauses],
  );
  // Where the tray (or its folded icon) has a place: the planner with campaigns, or another
  // project that needs the owner (the zero-campaign first-run panel keeps its own checklist).
  const trayHasPlace = page === 'planner' && (campaigns.length > 0 || ownerCauses.own.length > 0 || ownerCauses.others.length > 0 || trayGroups.some((g) => g.clientId && g.clientId !== activeClientId));
  const nextPost = useMemo(() => {
    const now = Date.now();
    return activePosts
      .filter((p) => p.scheduledAt && Date.parse(p.scheduledAt) > now && p.derivedState !== 'posted' && p.derivedState !== 'parked')
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0] || null;
  }, [activePosts]);
  // The sidebar's next-post chip must never advertise a post that will not go out: when that
  // post is Blocked or waits on the owner (the same judge as the tray and the row), the chip
  // carries the needs-you alert.
  const nextPostIssue = useMemo(() => (nextPost ? postIssue(nextPost, issueSetup(nextPost)) : null), [nextPost, issueSetup]);

  const selectedPost = useMemo(() => {
    if (!selectedKey) return null;
    return allPosts.find((p) => p.campaign === selectedKey.campaign && p.id === selectedKey.id) || null;
  }, [allPosts, selectedKey]);
  // The ordered triage posts (re-derived from fresh plan data, deleted ones
  // dropped) and the open post's index within them - drives prev/next + "n of m".
  const triagePosts = useMemo(() => {
    if (!triageKeys) return null;
    return triageKeys
      .map((k) => allPosts.find((p) => p.campaign === k.campaign && p.id === k.id))
      .filter(Boolean);
  }, [allPosts, triageKeys]);
  const triageIndex = useMemo(() => {
    if (!triagePosts || !selectedKey) return -1;
    return triagePosts.findIndex((p) => p.campaign === selectedKey.campaign && p.id === selectedKey.id);
  }, [triagePosts, selectedKey]);

  // Every opening is a form of its own (its key): one post's text never lands in the next one.
  const composerCount = useRef(0);
  const [composerReturn, setComposerReturn] = useState('planner');
  // Optional orderedList threads a triage list (prev/next); callers without one
  // open a single post (no triage nav). Both paths keep the {campaign,id} model.
  // Issue 6 step 6 (the explicit first-cut fallback, shipped as-is): a card opened
  // from all-clients mode may belong to a client that is not the active one.
  // PostDetail itself stays untouched (zero new code paths there) - instead we
  // silently re-scope the active client FIRST, then open, exactly like a manual
  // ClientSwitcher pick. One extra beat, no new reads/writes to thread through
  // PostDetail's own client-scoped queries (config/accounts/setup/...).
  const openPost = async (post, orderedList) => {
    if (allClients && post.clientId && post.clientId !== activeClientId) {
      try { await setActiveClient(post.clientId); } catch { /* best-effort; open with whatever client ends up active */ }
    }
    setSelectedKey({ campaign: post.campaign, id: post.id });
    setTriageKeys(orderedList ? orderedList.map((p) => ({ campaign: p.campaign, id: p.id })) : null);
  };
  const closePost = () => { setSelectedKey(null); setTriageKeys(null); };
  // Navigate to a page, optionally focusing a specific Setup lane (from an Activity
  // error's "Fix in Setup" or a PlatformBlockers "Set up X"). The platform is
  // resolved to its setup id (facebook/instagram -> meta) for the card to match.
  // `opts.action` ('reconnect', from a post's fix button) rides along so Setup starts that
  // lane's reconnect on arrival: setupFocus becomes { lane, action }, a fresh object per call.
  // Settings that sit on the page they change (owner's pick 29.12.2026): which of their windows is
  // open. A second arg on the Planner, Radar or Projects opens it on arrival.
  const [placeOpen, setPlaceOpen] = useState(null);
  const navigateTo = (page_, platform, opts = null, then = null) => leaveComposer(() => {
    // Links from before the settings moved still arrive.
    const moved = page_ === 'settings' && platform ? movedSetting(platform) : null;
    const p = moved?.page || page_;
    closePost();
    setPlaceOpen(moved?.place || (['planner', 'radar', 'clients'].includes(p) && platform) || null);
    setSetupFocus(p === 'setup' && platform
      ? (opts?.action ? { lane: setupIdOf(platform), action: opts.action } : setupIdOf(platform))
      : null);
    // A second arg on a Settings navigation is a section token to scroll to (e.g. the
    // Radar page's settings link passes 'radar'), mirroring the Setup deep-link above.
    setSettingsFocus(p === 'settings' && platform ? platform : null);
    // Plain navigation never lands on a pre-filtered page: a leftover status
    // filter (e.g. the Ueberfaellig chip's ['overdue']) once emptied the Planner
    // on arrival. Deep-links that WANT a filter (showOverdue) set it after this.
    setStatusFilter([]);
    setPage(p);
    then?.();
  });
  // A number at a post in the Planner: Radar opens on that post's message that has waited longest.
  const openReplies = (post) => navigateTo('radar', `replies:${post}`);
  // "Show me" from What's new (lib/spotJump.js): open the spot's page the way a sidebar
  // click does, and the List when the spot lives there. The jump itself then finds the
  // [data-spot] element and pulses it.
  const navigateRef = useRef(navigateTo);
  navigateRef.current = navigateTo;
  useEffect(() => {
    const onSpot = (e) => {
      const { page: p, view: v } = e.detail || {};
      if (!PAGES.includes(p)) return;
      navigateRef.current(p, null, null, () => { if (v) setView(v); });
    };
    window.addEventListener(SPOT_EVENT, onSpot);
    return () => window.removeEventListener(SPOT_EVENT, onSpot);
  }, []);
  // Composer is a full page (not a slide-over): remember where we came from so
  // closing returns there, and clear the detail overlay when editing from it.
  // B9: an optional seed (e.g. from an asset card's "Attach to a post" CTA) pre-
  // fills the create-mode composer with a media path (and a starting type). It is
  // a plain pre-fill - post creation still goes through the gated createPost path.
  const openComposer = (seed) => {
    // onNew is also wired directly to button onClick (passing a DOM event), so only
    // accept a real seed shape (a media path, or a caption text - the Radar "answer as a
    // post" path) - never a SyntheticEvent.
    // U: a mediaItems seed (the library's multi-select attach) is an ARRAY, and this
    // whitelist dropped any seed without a string mediaPath - so an album attach opened a
    // BLANK composer. That is the worst failure mode here, because it looks like a no-op
    // rather than an error.
    const validSeed = seed && (typeof seed.mediaPath === 'string' || Array.isArray(seed.mediaItems) || typeof seed.caption === 'string' || typeof seed.scheduledAt === 'string')
      ? {
        ...(typeof seed.mediaPath === 'string' ? { mediaPath: seed.mediaPath } : {}),
        ...(Array.isArray(seed.mediaItems) ? { mediaItems: seed.mediaItems } : {}),
        ...(typeof seed.caption === 'string' ? { caption: seed.caption } : {}),
        ...(typeof seed.scheduledAt === 'string' ? { scheduledAt: seed.scheduledAt } : {}),
        type: seed.type,
      }
      : undefined;
    leaveComposer(() => {
      setComposer({ n: (composerCount.current += 1), mode: 'create', seed: validSeed });
      setComposerReturn(PAGES.includes(page) ? page : 'planner');
      setPage('composer');
    });
  };
  // A click on a day of the calendar: the form opens with that day, at its first free posting time.
  const dayClick = useRef(false);
  const newOnDay = async (day) => {
    if (dayClick.current) return; // a double click opens one form
    dayClick.current = true;
    try {
      const scheduledAt = await firstFreeOn(day, { campaign: pickedCampaign?.id || null });
      openComposer(scheduledAt ? { scheduledAt } : undefined);
    } finally { dayClick.current = false; }
  };
  // Thread composer: an X-only multi-tweet authoring surface that shares the
  // composer page slot via a `mode: 'thread'` discriminator. An optional seed
  // pre-fills the opener (e.g. from the single composer's "make a thread" hint).
  const openThreadComposer = (seed) => {
    const validSeed = seed && typeof seed.text === 'string' ? { text: seed.text } : undefined;
    leaveComposer(() => {
      setComposer({ n: (composerCount.current += 1), mode: 'thread', seed: validSeed });
      setComposerReturn(PAGES.includes(page) ? page : 'planner');
      setPage('composer');
    });
  };
  // Duplicate: the composer opens as a new draft with everything of this post in it, and asks for
  // a time. Nothing is created before Save, and the original is never touched.
  const duplicatePost = (target) => leaveComposer(() => {
    setComposer({ n: (composerCount.current += 1), mode: 'create', seed: { copyOf: target } });
    setComposerReturn(PAGES.includes(page) ? page : 'planner');
    setSelectedKey(null);
    setPage('composer');
  });
  const editComposer = (target) => leaveComposer(() => {
    setComposer({ n: (composerCount.current += 1), mode: 'edit', post: target });
    setComposerReturn(PAGES.includes(page) ? page : 'planner');
    setSelectedKey(null);
    setPage('composer');
  });
  const closeComposer = () => {
    setComposer(null);
    setPage(composerReturn);
  };
  // Dirty flag mirrored up from Composer/ThreadComposer (onDirtyChange). A ref,
  // not state: the guard only samples it at the moment a switch is attempted,
  // and keystrokes in the composer must never re-render this tree.
  const composerDirtyRef = useRef(false);
  // Every way out of a form goes through here. Text the browser keeps ('kept') is there again
  // later, so he leaves at once; text it could not keep would be gone, so he is asked first.
  const leaveComposer = (go) => {
    if (page !== 'composer' || composerDirtyRef.current !== true) { go(); return; }
    confirm({
      title: t('composer.discard.title'),
      body: t('composer.discard.body'),
      confirmLabel: t('composer.discard.confirm'),
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      composerDirtyRef.current = false;
      go();
    });
  };
  // "Keep writing" on the line that says a text is kept: opens the same form again.
  const composerResume = useRef(null);
  if (composer) composerResume.current = composer.mode === 'edit' ? () => editComposer(composer.post)
      : composer.mode === 'thread' ? () => openThreadComposer() : () => openComposer();
  const setComposerDirty = useCallback((d) => { composerDirtyRef.current = d; }, []);
  const confirm = useConfirm();
  // The ONE dirty-composer guard both client-switch paths run (sidebar
  // ClientSwitcher via onBeforeSwitch, Cmd-K palette via onSwitchClient below):
  // a dirty draft must be explicitly discarded before the app re-scopes, so a
  // Save can never land it in another client's identically-named campaign
  // (docs/specs/multi-client.md anti-goal; ux-audit dim 4 gap 1). Confirm
  // discards the composer FIRST, then the caller switches; cancel stays put.
  const guardClientSwitch = makeClientSwitchGuard({
    isComposerDirty: () => (page === 'composer' ? composerDirtyRef.current : false),
    confirmDiscard: () => confirm({
      title: t('app.switchGuard.title'),
      body: t('app.switchGuard.body', { client: activeClient?.displayName || t('clientSwitcher.noClient') }),
      confirmLabel: t('app.switchGuard.confirm'),
      danger: true,
    }),
    // The line that says the text is kept offers no way back here: it belongs to the other project.
    discardComposer: () => { composerResume.current = null; setComposerDirty(false); closeComposer(); },
  });
  // A direct pick of one project, wherever it is made (palette, whose report): the guard first, and
  // the all-projects scope ends (ClientSwitcher's own rule).
  const pickOneProject = async (id) => {
    if (!(await guardClientSwitch())) return;
    setAllClients(false);
    setActiveClient(id).catch(() => {});
  };
  // One-shot intent from the client switcher's "Neues Projekt": the Projekte
  // page opens with the create form already showing, then consumes the flag.
  const [clientsCreateIntent, setClientsCreateIntent] = useState(false);
  // The sidebar "Overdue" button jumps to the chronological list, filtered
  // to overdue, so the owner lands on exactly what needs attention. The chip counts
  // every project, so a late post in another project opens the all-projects scope
  // (which already names each post's project) instead of an empty single-project list.
  const showOverdue = () => leaveComposer(() => {
    if (!allClients && crossPosts.some((p) => p.clientId !== activeClientId && isLate(p))) setAllClients(true);
    setStatusFilter(['overdue']);
    setView('list');
    setCampaignFilter('all');
    setPage('planner');
  });
  // The one fix a cloud issue row offers (header popover + Cloud page): 'reconnect' opens
  // Setup focused on that lane, 'open' opens the post. An issue can belong to a project the
  // owner is not viewing (the roll-up spans every always-on project), so re-scope first via
  // the same guarded switch the sidebar and palette use - never over a dirty draft.
  const onCloudIssue = async (issue, action) => {
    if (!issue) return;
    if (issue.clientId && issue.clientId !== activeClientId) {
      if (!(await guardClientSwitch())) return;
      try {
        await setActiveClient(issue.clientId);
        // The issue belongs to another project, so acting on it re-scopes the Studio. Say
        // so with the switcher's own words and the shared toast, never silently.
        showToast({ text: t('clientSwitcher.switched', { name: issue.clientName || issue.clientId }) });
      } catch { /* best-effort; act in whatever project ends up active */ }
    }
    if (action === 'reconnect') navigateTo('setup', issue.lane);
    else if (action === 'open' && issue.campaign && issue.postId) {
      setSelectedKey({ campaign: issue.campaign, id: issue.postId });
      setTriageKeys(null);
    }
  };

  // A fix or a tray line can belong to a project the owner is not viewing (the tray and the
  // badge span every project). Acting on it re-scopes first, through the same guarded switch
  // and toast as a cloud issue, so Setup or the post opens for THAT project, never silently
  // for the active one.
  const switchToProject = async (clientId, clientName) => {
    if (!clientId || clientId === activeClientId || allClients) return true;
    if (!(await guardClientSwitch())) return false;
    try {
      await setActiveClient(clientId);
      showToast({ text: t('clientSwitcher.switched', { name: clientName || clientId }) });
    } catch { /* best-effort; act in whatever project ends up active */ }
    return true;
  };
  const navigateForProject = async (p, platform, opts, clientId) => {
    if (clientId && clientId !== activeClientId) {
      if (allClients) {
        leaveComposer(async () => {
          try { await setActiveClient(clientId); } catch { /* best-effort */ }
          navigateTo(p, platform, opts);
        });
        return;
      } else if (!(await switchToProject(clientId))) return;
    }
    navigateTo(p, platform, opts);
  };
  const openFromTray = async (post, list) => {
    if (!allClients && post?.clientId && post.clientId !== activeClientId) {
      if (!(await switchToProject(post.clientId, post.clientName))) return;
      setSelectedKey({ campaign: post.campaign, id: post.id });
      setTriageKeys(list ? list.map((x) => ({ campaign: x.campaign, id: x.id })) : null);
      return;
    }
    openPost(post, list);
  };

  // Drag-drop reschedule: same wall-clock time, new day. moveToDayTarget refuses
  // a past-day drop (matching the List picker's disablePast, compared on the
  // local day-key) and the existing unchanged-time no-op, returning null for
  // both. The shared hook handles native handoffs (FB scheduled post / YouTube
  // publishAt) escalating to a confirm.
  const moveToDay = async (post, day) => {
    const next = moveToDayTarget(post.scheduledAt, day);
    if (!next) return;
    await reschedule(post, next.toISOString());
  };

  // FR1: the active client's Meta lane signals, normalized for timeChipTone. A
  // recorded 368 block (block.blockedUntil) or a paused Meta lane halts any post
  // that targets a Meta surface (Facebook / Instagram). Both are client-scoped.
  const lane = useMemo(
    () => ({
      metaBlockedUntil: accounts?.meta?.block?.blockedUntil || null,
      metaPaused: Boolean(accounts?.meta?.paused),
    }),
    [accounts],
  );

  const weekStart = view === 'week' ? anchor : null;
  // One project only: a slot belongs to a project's own times and clock.
  const slotsOn = weekSlots && page === 'planner' && view === 'week' && !allClients;
  const weekSlotsQuery = useNextSlot(
    { campaign: pickedCampaign?.id || null, date: weekStart ? localDayKey(weekStart) : null, days: 7, strict: true },
    { enabled: slotsOn && Boolean(weekStart) },
  );
  const freeSlots = useMemo(
    () => (slotsOn ? (weekSlotsQuery.data?.slots || []).filter((s) => !s.taken) : []),
    [slotsOn, weekSlotsQuery.data],
  );
  // Campaigns exist, but none of them is active: the planner says so and offers the way on.
  const noneActive = page === 'planner' && campaignFilter === 'active' && !isLoading && campaigns.length > 0 && !scopedCampaigns.length;
  // No post anywhere in this project: the first free slot instead of "check the filters".
  const nothingPlanned = !allClients && !isLoading && campaigns.length > 0 && campaigns.every((c) => !(c.posts || []).length);
  const navigate = (dir) => {
    if (view === 'week') setAnchor((a) => addDays(a, dir * 7));
    else setAnchor((a) => new Date(a.getFullYear(), a.getMonth() + dir, 1));
  };
  const goToday = () => setAnchor(view === 'week' ? startOfWeek(new Date()) : new Date());

  const rangeLabel =
    view === 'week' && weekStart ? fmtRange(weekStart, addDays(weekStart, 6)) : fmtMonthYear(anchor);
  // Narrow-width form: the week range collapses to all-numeric DD.MM so the toolbar
  // stays on one line; the month form is already compact, so it is reused as-is.
  const rangeLabelShort =
    view === 'week' && weekStart ? fmtRangeShort(weekStart, addDays(weekStart, 6)) : fmtMonthYear(anchor);
  const showTypeChips = (page === 'planner' || page === 'freigaben') && presentTypes.length > 0;
  // Status filters the Planner always, and Freigaben only on its "All posts" tab. On the
  // default "To review" tab the mode toggle already scopes to undecided work, so a Status
  // dropdown there does nothing (the list forces statusFilter to [] in pending mode) and
  // duplicates the tab. Gating it here removes the dead, redundant control.
  const showStatusChips = page === 'planner' || (page === 'freigaben' && freigabenMode === 'all');
  // Outcome/action chips are the activity feed's own dimensions (C7): gate them
  // to the activity page so they never bleed onto planner/freigaben/published/
  // insights, which share the filter bar but not entry.ok/entry.action.
  const isActivity = page === 'activity';
  const showFilterBar = page === 'planner' || page === 'freigaben' || page === 'activity' || page === 'published';
  // Approvals and Radar carry no header card (UX round 10, F1): there it held only the page
  // title, the drawer trigger and the "..." menu, a whole panel of chrome above the page's own
  // first row. The title stays as an sr-only <h1> (the heading outline is unchanged) and the
  // two controls ride the page's first row instead: the FilterBar on Approvals, the Radar
  // title row on Radar. Every other page keeps its header. Radar keeps it while the server is
  // unreachable: the error panel replaces the page, and with it the row the controls ride.
  const bareHeader = page === 'freigaben' || ((page === 'radar' || page === 'insights') && !isError);

  // Narrow-only trigger for the off-canvas sidebar drawer; hidden on the lg+ rail. Controls the
  // #app-sidebar drawer. `cls` lets a host row add its own spacing.
  const drawerButton = (cls = '') => (
    <>
    <button
      type="button"
      onClick={() => setSidebarOpen(true)}
      aria-label={replyCounts.total ? `${t('app.nav.openMenu')}, ${tCount(t, 'radar.one.waiting', replyCounts.total)}` : t('app.nav.openMenu')}
      aria-expanded={sidebarOpen}
      aria-controls="app-sidebar"
      className={`${TAP_TARGET} flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60 lg:hidden ${cls}`}
    >
      <Menu size={18} aria-hidden="true" />
      {replyCounts.total ? <span data-menu-replies="" aria-hidden="true" className={`${COUNT} pointer-events-none absolute -right-1.5 -top-1.5 !min-w-4 !px-1 !text-[10px] !leading-4`}>{fmtInt(replyCounts.total)}</span> : null}
    </button>
    {allClients ? null : <FullPermissionSign phone onDid={() => navigateTo('planner', 'messages')} />}
    </>
  );

  // Many posts at once (a table, an agent's drafts, one change): stands in the place of the list.
  const bulk = useBulk({
    clientId: activeClientId, project: activeClient?.displayName || null, campaigns, picked: pickedCampaign?.id || null, posting, accounts, allClients,
    clients: clientsData?.clients || [], posts: allPosts, setupFor: issueSetup,
    showWaiting: () => navigateTo('freigaben'),
    onPlanner: page === 'planner',
    toPlanner: (then) => { if (page === 'planner') then(); else navigateTo('planner', null, null, then); },
    showDrafts: (into, status = 'draft') => {
      const shown = campaigns.filter((c) => into.includes(c.id));
      clearFilters();
      setView('list');
      setStatusFilter([status]);
      if (into.length && !(campaignFilter === 'active' && shown.every((c) => c.active)) && campaignFilter !== 'all' && !(into.length === 1 && into[0] === campaignFilter)) setCampaignFilter(into.length === 1 ? into[0] : 'all');
    },
    drawer: drawerButton('order-first'),
  });

  // The app's ONE overflow menu (owner decision 8, Nov 2026): run-now and card density on the
  // planner, then the delivery status, language and theme on every page. The delivery popover
  // opens under this same button and its dot rides the trigger, so a delivery problem stays
  // visible. It sits in the header, or in the first row of a page without one (bareHeader).
  // `pageItems` lets a page fold its own overflow entries into this one menu (Radar, round 10
  // R1): they lead, and a divider sets the app's own entries apart, so a page never shows two
  // "..." buttons side by side.
  const renderMoreMenu = (pageItems = []) => (
    <ConnectionStatus
      allClients={allClients}
      onNavigate={setPage}
      onShowAtRisk={showOverdue}
      onIssueAction={onCloudIssue}
      anchor={({ open: openStatus, Icon: DeliveryIcon, label: deliveryLabel, dot }) => (
        <CalendarAppPopover open={calendarOpen && page === 'planner'} onOpenChange={setCalendarOpen} project={clientsData?.clients?.length > 1 ? activeClient?.displayName : null} clientId={activeClientId}>
        <div className="shrink-0">
          <RowMenu
            label={t('app.more')}
            stopPropagation={false}
            dot={dot}
            triggerClassName={`flex h-8 w-8 items-center justify-center rounded-xl bg-zinc-200/60 text-zinc-600 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60`}
            items={[
              ...pageItems,
              ...(page === 'planner' ? runNow.items : []),
              page === 'planner' && view === 'week' && {
                key: 'density',
                label: t(density === 'compact' ? 'app.density.toComfortable' : 'app.density.toCompact'),
                Icon: density === 'compact' ? Rows2 : Rows3,
                run: () => {
                  setPlannerDensity(density === 'compact' ? 'comfortable' : 'compact');
                  setDensity(getPlannerDensity());
                },
              },
              page === 'planner' && view === 'week' && !allClients && {
                key: 'week-slots',
                label: t(weekSlots ? 'cal.week.hide' : 'cal.week.show'),
                Icon: CalendarPlus,
                run: () => { setWeekSlots(!weekSlots); setWeekSlotsState(!weekSlots); },
              },
              // After the menu has closed: its own outside click would close the popover again.
              page === 'planner' && { key: 'calendar-app', label: t('ics.menu'), Icon: CalendarClock, run: () => { setTimeout(() => setCalendarOpen(true), 0); } },
              { key: 'delivery', label: deliveryLabel, Icon: DeliveryIcon, divider: page === 'planner' || pageItems.some(Boolean), run: openStatus },
              { key: 'language', label: locale === 'de-CH' ? t('app.lang.toEnglish') : t('app.lang.toGerman'), Icon: Languages, run: () => setLocale(locale === 'de-CH' ? 'en' : 'de-CH') },
              { key: 'theme', label: dark ? t('app.theme.toLight') : t('app.theme.toDark'), Icon: dark ? Sun : Moon, run: toggleDark },
            ]}
          />
        </div>
        </CalendarAppPopover>
      )}
    />
  );
  const moreMenu = renderMoreMenu();

  return (
    <TooltipProvider>
    <ReplyNumbers counts={replyCounts} onOpen={openReplies}>
      <div className="relative min-h-dvh">
        <AuroraBackground />
        <NoiseOverlay />
        {/* In-app updater: a branded "preparing"/"reload" nudge when a background
            rebuild swaps in a new bundle. Fixed overlay, so placement is cosmetic. */}
        <UpdateToast />
        {/* R6b: the quiet post-save humanizer receipt. Renders nothing when the
            last save was clean. Reuses UpdateToast's bottom-right glass pattern. */}
        <HumanizerReceipt fixes={humanizerReceipt?.fixes} onDismiss={() => setHumanizerReceipt(null)} />
        {/* The generic transient outcome notice (showToast): fired by surfaces that
            close before the server answers - e.g. the one-motion post delete. */}
        <AppToast />
        {/* dev:live read/compose-only marker (renders only when PENDPOST_DEV_READONLY=1). */}
        <DevReadonlyBadge />
        <div className="relative z-10 mx-auto flex h-dvh max-w-none gap-4 overflow-hidden p-4">
          {/* Narrow-only scrim for the off-canvas sidebar drawer (mirrors the
              PostDetailMissing overlay pattern below); tapping it closes the drawer.
              Never rendered on lg+, where the sidebar is a permanent rail. */}
          {sidebarOpen ? (
            <button
              type="button"
              aria-label={t('app.action.close')}
              onClick={closeSidebar}
              className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden"
            />
          ) : null}
          <Sidebar
            accounts={accounts}
            posting={posting}
            pendingCount={pendingCount}
            nextPost={nextPost}
            nextPostIssue={nextPostIssue}
            setupReady={pendpostHealth?.setup?.ready}
            setupIncomplete={setupAttentionCount(pendpostHealth?.setup)}
            activePage={page}
            open={sidebarOpen}
            onNavigate={(p, place) => { closeSidebar(); navigateTo(p, place); }}
            onNew={(seed) => { closeSidebar(); openComposer(seed); }}
            onNewThread={(seed) => { closeSidebar(); openThreadComposer(seed); }}
            onOpenPost={(post, list) => { closeSidebar(); openPost(post, list); }}
            fromTable={bulk.fromTable && { ...bulk.fromTable, onOpen: (s) => { closeSidebar(); bulk.fromTable.onOpen(s); } }}
            fromAgent={bulk.fromAgent && { ...bulk.fromAgent, onOpen: () => { closeSidebar(); bulk.fromAgent.onOpen(); } }}
            onCreateProject={() => { closeSidebar(); leaveComposer(() => { setClientsCreateIntent(true); navigateTo('clients'); }); }}
            onBeforeSwitchClient={guardClientSwitch}
            allClients={allClients}
            onAllClientsChange={setAllClients}
          />

          {/* Drag handle for the rail width. Sits inside the gap-4 above, so it
              costs no layout width; hidden below lg, where the rail is a drawer. */}
          <SidebarResizer />

          <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto scrollbar-soft">
            <AgentBar onNavigate={navigateTo} allClients={allClients} />
            {/* The "Needs you" tray (studio fix flow, package C; it replaced the Readiness
                panel here): one line per thing the owner must do, each with its fix, and
                nothing when there is nothing to do. The zero-campaign first-run panel below
                keeps its own readiness checklist, unless ANOTHER project needs the owner: since
                the header pill went (Nov 2026 header diet) the tray is where that shows.
                It sits FIRST on the planner, above the header (UX round 10): what needs the owner
                reads before the week nav, and the filter bar then sits right on the calendar
                it filters. */}
            {trayHasPlace && !trayFold.collapsed && !bulk.view ? (
              <NeedsYouTray
                groups={trayGroupsInView}
                system={traySystem}
                posts={trayPostsInView}
                setupReady={pendpostHealth?.setup?.ready}
                allClients={allClients}
                activeClientId={activeClientId}
                otherCauses={ownerCauses.others}
                onNavigate={navigateForProject}
                onOpenPost={openFromTray}
                onEdit={editComposer}
                onReview={() => navigateTo('freigaben')}
                onCollapse={trayFold.collapse}
              />
            ) : null}
            {bulk.view || (<>
            {bareHeader ? (
              // Insights writes its own title in its first row.
              page === 'insights' ? null : <h1 className="sr-only">{pageTitle(page)}</h1>
            ) : page !== 'composer' ? (
            // Below sm the header WRAPS (title row, then the icon row right-aligned): at
            // 375px the planner's controls overran one line, so the menu button and the
            // theme toggle were clipped and opening the cloud popover scrolled the page
            // sideways. Desktop keeps its single line.
            // gap-3, not gap-2: the menu button and the planner's back button each carry a 44px
            // TAP_TARGET box on a 32px button, and two such boxes only stay apart at 12px - across
            // (menu -> back below lg) and down (the wrapped title row -> control row on a phone).
            <header className="glass-panel relative z-20 flex items-center gap-3 rounded-2xl px-4 py-3 max-sm:flex-wrap">
              {drawerButton()}
              {page === 'planner' ? (
                // gap-1.5: Zurück/Weiter (32px) reach 6px past each side to their 44px box; Heute is
                // already 55px wide, so 6px between them is exactly where the boxes meet.
                <div className="flex min-w-0 shrink-0 items-center gap-1.5">
                  <button type="button" onClick={() => navigate(-1)} aria-label={t('app.cal.back')} className={`${TAP_TARGET} flex h-8 w-8 items-center justify-center rounded-xl transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60`}>
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  <button type="button" onClick={goToday} className={`${TAP_TARGET} flex h-8 items-center rounded-xl px-2 text-xs font-bold transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60`}>
                    {t('app.cal.today')}
                  </button>
                  <button type="button" onClick={() => navigate(1)} aria-label={t('app.cal.next')} className={`${TAP_TARGET} flex h-8 w-8 items-center justify-center rounded-xl transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60`}>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                  <h1 className="whitespace-nowrap font-display text-base font-bold">
                    {view === 'list' ? (
                      t('approvals.view.all')
                    ) : (
                      <>
                        <span className="lg:hidden">{rangeLabelShort}</span>
                        <span className="hidden lg:inline">{rangeLabel}</span>
                      </>
                    )}
                  </h1>
                </div>
              ) : (
                <h1 className="min-w-0 truncate font-display text-base font-bold">{pageTitle(page)}</h1>
              )}

              {/* max-sm:gap-y-3: on a phone this cluster wraps into rows of 32px buttons with 44px
                  boxes, which only clear each other 12px apart. */}
              <div className="ml-auto flex min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:justify-end max-sm:gap-x-1.5 max-sm:gap-y-3">
                {/* The active client is named by the always-visible sidebar
                    ClientSwitcher (and Cmd-K); on the base shell the header no
                    longer repeats it. The per-client ClientBand signage lives in
                    the Composer / PostDetail overlays, which cover the sidebar. */}
                {/* Activity "Check now" (publish_due_run): a real publish path,
                    now gated by an in-app confirm that NAMES the active client
                    before any publish (B4). Fail-closed - cancel publishes nothing. */}
                {page === 'activity' ? <ActivityCheckNow /> : null}
                {page === 'planner' ? (
                  <>
                    <div className="flex h-8 shrink-0 items-center rounded-xl bg-zinc-200/60 p-0.5 dark:bg-zinc-800/60" role="group" aria-label={t('app.view.label')}>
                      {[
                        ['week', t('app.view.week'), CalendarDays],
                        ['month', t('app.view.month'), LayoutGrid],
                        ['list', t('app.view.list'), List],
                      ].map(([key, label, Icon]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setView(key)}
                          aria-label={label}
                          aria-pressed={view === key}
                          className={`${TAP_TARGET_Y} flex h-full min-w-11 items-center justify-center gap-1.5 rounded-[10px] px-2.5 text-xs font-bold transition ${
                            view === key ? 'bg-white text-brand shadow dark:bg-zinc-700 dark:text-brand-light' : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <Icon size={14} aria-hidden="true" className="lg:hidden" />
                          <span className="hidden lg:inline">{label}</span>
                        </button>
                      ))}
                    </div>
                    <CampaignMenu
                      campaigns={campaigns}
                      filter={campaignFilter}
                      onFilter={setCampaignFilter}
                      showInternal={showInternal}
                      onShowInternal={(on) => {
                        setShowInternal(on);
                        if (!on && pickedCampaign?.internal) setCampaignFilter('active');
                      }}
                      manage={!allClients}
                      open={campaignMenuOpen}
                      onOpenChange={setCampaignMenuOpen}
                    />
                  </>
                ) : null}
                {/* The ONE overflow menu (moreMenu, above). The old needs-you pill is gone: the
                    planner's "Needs you" tray and the sidebar counts carry it. A folded tray leaves
                    its one icon here, beside the menu, and it opens the tray again. */}
                {trayHasPlace && trayFold.collapsed ? (
                  <NeedsYouToggle
                    groups={trayGroupsInView}
                    system={traySystem}
                    posts={trayPostsInView}
                    allClients={allClients}
                    activeClientId={activeClientId}
                    seen={trayFold.seen}
                    onOpen={trayFold.open}
                  />
                ) : null}
                {page === 'planner' ? (
                  <>
                    <MessagesPopover open={placeOpen === 'messages'} onOpenChange={(on) => setPlaceOpen(on ? 'messages' : null)} activeClientId={activeClientId} onNavigate={navigateTo} />
                    {/* The planner's settings are one project's, so all projects at once have no gear. */}
                    {allClients ? null : <PlannerGear open={placeOpen === 'planner'} onOpenChange={(on) => setPlaceOpen(on ? 'planner' : null)} project={activeClient?.displayName || null} onLook={() => { setWeekSlotsState(getWeekSlots()); setLook((n) => n + 1); }} />}
                  </>
                ) : null}
                {moreMenu}
              </div>
            </header>
            ) : null}
            {runNow.dialog}

            {/* The shared filter bar (FilterBar.jsx): status tabs with live counts where a status
                filter applies, then platform icons, Type, reset and the "?" legend. */}
            {showFilterBar ? (
              <FilterBar
                platforms={chipPlatforms}
                platformFilter={platformFilter}
                onTogglePlatform={(p) => toggleFilter(setPlatformFilter, p)}
                types={presentTypes}
                typeFilter={typeFilter}
                onToggleType={(k) => toggleFilter(setTypeFilter, k)}
                showTypes={showTypeChips}
                showStatus={showStatusChips}
                status={statusFilter[0] || null}
                onStatus={(key) => setStatusFilter(key ? [key] : [])}
                counts={statusTabCounts}
                hasActive={Boolean(platformFilter.length || typeFilter.length || statusFilter.length || failuresOnly || actionGroups.length)}
                onReset={clearFilters}
                // Approvals' and the Planer List's keyboard shortcuts ride the "?" popover under
                // the status legend.
                helpExtra={page === 'freigaben' ? <KeyboardShortcuts /> : page === 'planner' && view === 'list' ? <ListKeyboardShortcuts /> : null}
                // Approvals has no header card (bareHeader): its drawer trigger and "..." menu
                // ride this, its first row.
                lead={page === 'freigaben' ? drawerButton('mr-1') : null}
                trail={page === 'freigaben' ? moreMenu : null}
                extra={isActivity ? (
                  <>
                    <span className="h-4 w-px bg-zinc-300 dark:bg-zinc-700" aria-hidden="true" />
                    {/* Activity-page-only filters (C7): the failures-only outcome chip (entry.ok)
                        and the curated action groups (entry.action) in ONE multi-select dropdown,
                        the same idiom Type uses. US-ACT-20: the icon stays NEUTRAL while the
                        filter is off; red is spent on actual failure rows. */}
                    <FilterChip
                      active={failuresOnly}
                      onClick={() => setFailuresOnly((v) => !v)}
                      icon={XCircle}
                      color="text-zinc-500 dark:text-zinc-400"
                      label={t('activity.filter.failures')}
                    />
                    <MultiSelectDropdown
                      label={t('app.filter.action')}
                      options={ACTION_GROUPS.map((g) => ({ key: g.key, label: t(g.label) }))}
                      selected={actionGroups}
                      onToggle={(k) => toggleFilter(setActionGroups, k)}
                    />
                  </>
                ) : null}
              />
            ) : null}

            {!allClients && plansData?.manifestError ? (
              <div
                role="alert"
                className="glass-panel flex items-start gap-2 rounded-2xl px-4 py-3 ring-1 ring-amber-500/40"
              >
                <TriangleAlert size={15} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300">{t('app.error.manifestInvalid')}</p>
                  <p className="break-words text-[11px] text-amber-700/80 dark:text-amber-300/80">{plansData.manifestError}</p>
                </div>
              </div>
            ) : null}

            {/* Issue 6 edge case: a per-client failure in all-clients mode never
                blocks the merged list (the other clients' cards render regardless) -
                it gets ONE quiet inline notice per failed client, with its own retry
                link, never a page-level error. */}
            {allClients && allClientsFailed.length ? (
              <div className="glass-panel space-y-1 rounded-2xl px-4 py-2.5">
                {allClientsFailed.map(({ q, client }) => (
                  <p key={client.id} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span>{t('clientSwitcher.loadFailed', { name: client.displayName })}</span>
                    <button
                      type="button"
                      onClick={() => q.refetch()}
                      className="font-bold text-brand hover:underline dark:text-brand-light"
                    >
                      {t('clientSwitcher.retry')}
                    </button>
                  </p>
                ))}
              </div>
            ) : null}

            {/* The content canvas GROWS with its content; <main> above is the one vertical
                scroller, so the header and filter bar scroll away with the page (owner rule:
                never a fixed header over a cramped inner scroll box). `grow` keeps a short page
                filling the viewport (the goal of 45c4e0f2, which got there by capping the height
                and scrolling inside - the rejected model); `shrink-0` stops the cap coming back.
                overflow-x-CLIP, not -auto: clip is no scroll container, so a `sticky` child
                (the Freigaben bulk bar, the Composer preview) pins to <main>, and nothing wide
                can scroll the page sideways. The week/month grids scroll sideways in their own
                wrapper below. */}
            <div className={`flex shrink-0 grow flex-col ${page === 'insights' && !isError ? '' : 'glass-panel overflow-x-clip rounded-2xl p-4'}`}>
              {/* The at-risk strip is GONE. It only ever appeared once the owner had
                  already filtered to overdue, so it restated the filter they had just
                  chosen; it carried no control (two <p> tags); its count already lives in
                  the sidebar; and its one sentence covered three unrelated situations at
                  once - a post a platform refused, a post nobody approved, and a post that
                  missed its slot - in the same red. Each post now says which it is on its
                  own row (format.js publish-failed) and carries the reason and the way out
                  in its detail view. The count and the filter are unchanged. */}
              {page === 'planner' && !composer && !allClients && placeOpen !== 'planner' ? <LeftPosts project={activeClientId} className="mb-3" /> : null}
              {isError ? (
                <div className="grid h-full place-items-center">
                  <div className="max-w-sm space-y-2 text-center">
                    <ServerOff className="mx-auto text-zinc-500" size={28} aria-hidden="true" />
                    <p className="text-sm font-bold">{t('app.error.serverUnreachable')}</p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {t('app.error.startWith')}
                    </p>
                  </div>
                </div>
              ) : page === 'activity' ? (
                <ActivityView active={page === 'activity'} platformFilter={platformFilter} failuresOnly={failuresOnly} actionGroups={actionGroups} campaigns={campaigns} allClients={activityAll} allRows={activityAllRows} allFailed={activityAllFailed} allLoading={activityAllLoading} agentDrafts={bulk.fromAgent} onOpenPost={openPost} onNavigate={navigateTo} onShowSystem={() => setActionGroups(['system'])} onClearFilters={clearFilters} />
              ) : page === 'published' ? (
                <Published campaigns={visibleCampaigns} onOpen={openPost} platformFilter={platformFilter} isLoading={isLoading} evergreen={insightsData?.evergreen || []} onDuplicate={duplicatePost} />
              ) : page === 'freigaben' ? (
                <Freigaben campaigns={visibleCampaigns} onOpen={openPost} onEdit={editComposer} platformFilter={platformFilter} typeFilter={effectiveTypeFilter} statusFilter={statusFilter} isLoading={isLoading} clientName={activeClient?.displayName} onNavigate={navigateForProject} onModeChange={setFreigabenMode} allProjects={allClients} />
              ) : page === 'insights' ? (
                <Insights active={page === 'insights'} allClients={allClients} onOneProject={pickOneProject} onOpenPost={openPost} onNavigate={navigateTo} lead={drawerButton('mr-1')} trail={moreMenu} />
              ) : page === 'assets' ? (
                <Assets onAttach={openComposer} />
              ) : page === 'setup' ? (
                <Setup focus={setupFocus} onNavigate={navigateTo} activeClientId={activeClientId} />
              ) : page === 'settings' ? (
                <Settings focus={settingsFocus} onNavigate={navigateTo} />
              ) : page === 'clients' ? (
                <Clients createIntent={clientsCreateIntent} onCreateIntentConsumed={() => setClientsCreateIntent(false)} setupFor={issueSetup} system={traySystem} place={placeOpen} onNavigate={navigateTo} />
              ) : page === 'cloud' ? (
                <Cloud
                  checkoutReturn={cloudReturn}
                  onReturnDismiss={() => setCloudReturn(false)}
                  deepLinkPlan={cloudLaunch.plan}
                  deepLinkInterval={cloudLaunch.interval}
                  deepLinkClaim={cloudLaunch.claim}
                  onIssueAction={onCloudIssue}
                />
              ) : page === 'radar' ? (
                <Radar active={page === 'radar'} place={placeOpen} onPlace={setPlaceOpen} campaigns={campaigns} allClients={radarAll} allSignals={radarAllSignals} allFailed={radarAllFailed} allLoading={radarAllLoading} allInbox={radarInboxAll} allInboxFailed={radarInboxAllFailed} allInboxLoading={radarInboxAllLoading} onNavigate={navigateTo} onNewPost={openComposer} onOpenPost={openPost} lead={drawerButton('mr-1')} trail={renderMoreMenu} />
              ) : page === 'composer' && composer?.mode === 'thread' ? (
                <ThreadComposer
                  key={`${composer.n}:${activeClientId || ''}`}
                  seed={composer.seed}
                  accounts={accounts}
                  campaigns={campaigns}
                  onClose={closeComposer}
                  onDirtyChange={setComposerDirty}
                  resume={composerResume}
                  onSaved={(campaign, id) => setSelectedKey({ campaign, id })}
                />
              ) : page === 'composer' && composer ? (
                <Composer
                  key={composer.mode === 'edit' ? composer.n : `${composer.n}:${activeClientId || ''}`}
                  mode={composer.mode}
                  post={composer.post}
                  seed={composer.seed}
                  campaigns={campaigns}
                  accounts={accounts}
                  accountsLoading={accountsLoading}
                  posting={posting}
                  onClose={closeComposer}
                  onSaved={(campaign, id, humanizer) => {
                    setSelectedKey({ campaign, id });
                    // Present-when-telly: only raise the receipt when the gate
                    // actually rewrote something (fixes present).
                    setHumanizerReceipt(humanizer?.fixes?.length ? humanizer : null);
                  }}
                  onNavigate={(p) => leaveComposer(() => { setComposer(null); setPage(p); })}
                  onStartThread={(text) => { composerDirtyRef.current = false; openThreadComposer({ text }); }} // the text goes along
                  onDirtyChange={setComposerDirty}
                  resume={composerResume}
                />
              ) : campaigns.length === 0 && !isLoading ? (
                // First-run / genuinely empty workspace (US-ONB-03): welcome +
                // mock framing + create-first-campaign, even under a manifest error.
                <FirstRunEmptyState onNavigate={setPage} />
              ) : noneActive ? (
                <div className="grid min-h-64 place-items-center">
                  <div className="max-w-sm space-y-3 text-center">
                    <Folder className="mx-auto text-zinc-500" size={26} aria-hidden="true" />
                    <p className="text-sm font-bold">{t('camp.none.title')}</p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('camp.none.body')}</p>
                    <button type="button" onClick={() => setCampaignMenuOpen(true)} className={`${BTN_PRIMARY} mx-auto`}>{t('camp.title')}</button>
                  </div>
                </div>
              ) : nothingPlanned ? (
                <NothingPlanned onNew={() => openComposer()} />
              ) : view === 'week' || view === 'month' ? (
                // The 7-column grid is 840px wide at minimum, so on a narrow screen it (and only
                // it) scrolls sideways. -m-4 p-4 hands it the canvas padding as room for the card
                // hover lift and borders; it never caps its height, so it never scrolls down.
                <div className="-m-4 overflow-x-auto rounded-2xl p-4">
                  {view === 'week' ? (
                    <WeekView posts={posts} weekStart={weekStart} onSelect={openPost} onEdit={editComposer} onMoveToDay={moveToDay} loading={isLoading} lane={lane} density={density} freeSlots={freeSlots} onNewAt={(scheduledAt) => openComposer({ scheduledAt })} onNewDay={newOnDay} onNew={() => openComposer()} onJump={(d) => setAnchor(startOfWeek(d))} />
                  ) : (
                    <MonthView posts={posts} monthAnchor={anchor} onSelect={openPost} onMoveToDay={moveToDay} loading={isLoading} lane={lane} onNewDay={newOnDay} onNew={() => openComposer()} onJump={(d) => setAnchor(d)} onShowDay={(day) => { setAnchor(startOfWeek(day)); setView('week'); }} />
                  )}
                </div>
              ) : (
                <ListView posts={posts} onSelect={openPost} onEdit={editComposer} onNavigate={navigateForProject} loading={isLoading} showAllDays={statusFilter.length > 0} setupFor={issueSetup} threadPool={scopedPosts} onEditText={bulk.editText} />
              )}
            </div>
            </>)}
          </main>
        </div>

        {selectedPost ? (
          <PostDetail
            post={selectedPost}
            posts={allPosts}
            triage={triagePosts}
            triageIndex={triageIndex}
            posting={posting}
            onClose={closePost}
            onEdit={editComposer}
            onDuplicate={duplicatePost}
            onNavigate={navigateTo}
            onOpenPost={openPost}
          />
        ) : null}
        {selectedKey && !selectedPost && !isLoading ? (
          // The selected post vanished from the plan (deleted / campaign error).
          <PostDetailMissing onClose={closePost} />
        ) : null}
        <CommandPalette
          posts={allPosts}
          onNavigate={setPage}
          onNew={openComposer}
          onNewThread={openThreadComposer}
          onToggleTheme={toggleDark}
          onRecheckHealth={recheckStatus}
          onOpenPost={openPost}
          dark={dark}
          clients={clientsData?.clients || []}
          activeClientId={activeClientId}
          allClients={allClients}
          onSwitchClient={pickOneProject}
        />
      </div>
    </ReplyNumbers>
    </TooltipProvider>
  );
}

function PostDetailMissing({ onClose }) {
  const t = useT();
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={t('app.gone.title')}>
      <button type="button" aria-label={t('app.action.close')} onClick={onClose} className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div className="glass-panel absolute right-0 top-0 flex h-full w-[440px] max-w-full flex-col items-center justify-center gap-2 rounded-l-2xl p-5 animate-slide-in motion-reduce:animate-none">
        <p className="text-sm font-bold">{t('app.gone.title')}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('app.gone.body')}</p>
        <button type="button" onClick={onClose} className={HEADER_BTN}>
          {t('app.action.close')}
        </button>
      </div>
    </div>
  );
}
