import { useState } from 'react';
import { ChevronsUpDown, Check, Settings2, Archive, Ban, Loader2, AlertTriangle, Plus, LayoutGrid } from 'lucide-react';
import { useActiveClient, useClientsOverview, useSetActiveClient } from '../lib/api.js';
import { fmtInt } from '../lib/format.js';
import { useT, tCount } from '../lib/i18n.js';
import { clientAccent, logoUrl, monogram, DEFAULT_ACCENT } from '../lib/theme.js';
import { Popover, PopoverTrigger, PopoverContent } from './ui/Popover.jsx';
import { Skeleton, INNER_SURFACE, EYEBROW } from './ui.jsx';
import InfoTip from './ui/InfoTip.jsx';
import { COUNT } from './radar/ReplyNumbers.jsx';

// Client logo, or a monogram tile on the client accent when logo is null.
// Logos are served client-scoped via /media (traversal-rejected server-side).
function ClientAvatar({ client, size = 28 }) {
  const accent = clientAccent(client) || DEFAULT_ACCENT;
  const url = logoUrl(client);
  const style = { width: size, height: size };
  // Which address failed: a logo chosen after that one gets its own try.
  const [failed, setFailed] = useState(null);
  if (url && failed !== url) {
    return <img src={url} alt="" onError={() => setFailed(url)} className="shrink-0 rounded-lg object-contain" style={{ height: size, width: 'auto', minWidth: size, maxWidth: Math.round(size * 2.25) }} />;
  }
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-lg font-bold text-white"
      style={{ ...style, backgroundColor: accent, fontSize: Math.round(size * 0.4), letterSpacing: '-0.02em', lineHeight: 1 }}
    >
      {monogram(client?.displayName)}
    </span>
  );
}

// B5 health signal: a non-color action-blocked indicator (icon + sr-only text),
// shown only when a client's Meta-368 breaker is armed. Icon carries meaning, not
// color alone (anti-slop / a11y). Booleans-only roll-up - no blockedUntil/reason.
function ClientHealthDot({ client, t }) {
  if (!client?.actionBlocked) return null;
  return (
    <span className="inline-flex shrink-0 items-center text-zinc-600 dark:text-zinc-300" title={t('clientSwitcher.health.blocked')}>
      <Ban size={13} aria-hidden="true" />
      <span className="sr-only">{t('clientSwitcher.health.blocked')}</span>
    </span>
  );
}

// The most safety-critical control: the active client must be unmistakable so
// the operator never acts on the wrong client. Three redundant non-color signals
// (name + logo, "active client" sublabel, browser title set in App.jsx) plus a
// supplementary 4px accent rail.
export default function ClientSwitcher({ onManage, onCreate, onBeforeSwitch, allClients = false, onAllClientsChange }) {
  const t = useT();
  const { activeClient, data, isLoading, isError, error } = useActiveClient();
  const setActive = useSetActiveClient();
  const [open, setOpen] = useState(false);
  const { data: overview } = useClientsOverview(open);
  const waiting = new Map((overview?.clients || []).map((c) => [c.id, c.repliesWaiting || 0]));
  const [showArchived, setShowArchived] = useState(false);
  const [switching, setSwitching] = useState(null); // id being switched to
  const [status, setStatus] = useState(null); // { tone: 'ok' | 'error', msg, raw? } announced via live region

  if (isLoading) {
    return (
      <div className={`flex items-center gap-2.5 rounded-xl p-2 ${INNER_SURFACE}`}>
        <Skeleton className="h-7 w-7 rounded-lg" />
        <div className="min-w-0 flex-1 space-y-1">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-2 w-16" />
        </div>
      </div>
    );
  }

  // The registry is corrupt (manifest_error): surface a blocking banner, never
  // silently pick a client. Mirrors the campaign-manifest error contract.
  if (isError || data?.error) {
    return (
      // The registry's own parse or read error (English, often a JSON parser line) rides the
      // "?" beside the plain cause, never inline and never inside the alert.
      <div className="flex items-start gap-1 rounded-xl bg-red-500/10 px-3 py-2 ring-1 ring-red-500/30">
        <div role="alert" className="text-[11px] font-bold text-red-700 dark:text-red-300">
          {t('clientSwitcher.registryUnreadable')}
          <span className="block font-medium text-red-700/80 dark:text-red-300/80">
            {t('clientSwitcher.registryFallback')}
          </span>
        </div>
        <InfoTip label={data?.error?.message || error?.message || null} />
      </div>
    );
  }

  const clients = data?.clients || [];
  const active = activeClient || clients[0] || null;
  const activeAccent = clientAccent(active) || DEFAULT_ACCENT;
  // Mandate H: once a real project exists, an EMPTY "default" workspace is dormant
  // (server-derived isDormantDefault). Tuck it out of the primary picker - but
  // never the one currently active, and keep it switchable under the reveal so no
  // data is ever stranded. The registry is untouched; this is presentation only.
  const isHiddenDefault = (c) => Boolean(c.isDormantDefault) && c.id !== data?.activeClientId;
  const listed = clients.filter((c) => (c.status || 'active') === 'active' && !isHiddenDefault(c));
  const tucked = clients.filter((c) => c.status === 'archived' || isHiddenDefault(c));

  const pick = async (id) => {
    if (id === data?.activeClientId && !allClients) {
      setOpen(false);
      return;
    }
    // Shared dirty-composer guard (App's makeClientSwitchGuard): an unsaved
    // draft must be explicitly discarded before the app re-scopes. A refusal
    // means the operator cancelled - stay put, popover open, nothing switched.
    if (onBeforeSwitch && !(await onBeforeSwitch())) return;
    // Picking any single client always CLEARS the all-clients mode (issue 6),
    // even when it is already the active client (the mode was showing every
    // project's cards; a direct pick is the unambiguous "just this one" intent).
    onAllClientsChange?.(false);
    if (id === data?.activeClientId) {
      setOpen(false);
      return;
    }
    const target = clients.find((c) => c.id === id);
    setSwitching(id);
    setStatus(null);
    try {
      await setActive(id);
      setStatus({ tone: 'ok', msg: t('clientSwitcher.switched', { name: target?.displayName || t('clientSwitcher.noClient') }) });
      setOpen(false);
    } catch (err) {
      // The switch failed: the operator is still on the prior client. Keep the
      // popover open and surface the failure (role=alert) so they never believe
      // they re-scoped when they did not - the most safety-critical control.
      // The plain sentence is the whole alert; the server's own (English) line rides the
      // house "?" beside it, never inline.
      const generic = t('clientSwitcher.switchFailed', { name: target?.displayName || t('clientSwitcher.noClient') });
      const detail = typeof err?.message === 'string' ? err.message.trim() : '';
      setStatus({ tone: 'error', msg: generic, raw: detail || null });
    } finally {
      setSwitching(null);
    }
  };

  const goManage = () => {
    setOpen(false);
    if (onManage) onManage();
    else window.location.hash = '#clients';
  };

  return (
    <Popover open={open} onOpenChange={(o) => { if (o) setStatus(null); setOpen(o); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={allClients ? t('clientSwitcher.all') : t('clientSwitcher.aria.switch', { name: active?.displayName || t('clientSwitcher.noClient') })}
          className={`relative flex w-full shrink-0 items-center gap-2.5 overflow-hidden rounded-xl py-2 pl-3 pr-2 text-left transition hover:bg-zinc-200/50 dark:hover:bg-zinc-800/50 ${INNER_SURFACE}`}
        >
          {/* 4px accent rail: the supplementary, color-only signal. Neutral (no
              single client's accent) while every project is in view. */}
          <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: allClients ? undefined : activeAccent }} />
          {allClients ? (
            <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-zinc-500/15 text-zinc-600 dark:text-zinc-300">
              <LayoutGrid size={15} aria-hidden="true" />
            </span>
          ) : (
            <ClientAvatar client={active} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-sm font-bold leading-tight">{allClients ? t('clientSwitcher.all') : (active?.displayName || t('clientSwitcher.noClient'))}</span>
              {allClients ? null : <ClientHealthDot client={active} t={t} />}
            </span>
            <span data-switcher-sub="" className="block text-[11px] text-zinc-600 dark:text-zinc-400">
              {allClients ? t('clientSwitcher.allSub', { n: listed.length }) : t('clientSwitcher.activeSublabel')}
            </span>
          </span>
          <ChevronsUpDown size={15} className="shrink-0 text-zinc-600" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60" aria-labelledby="clients-switcher-heading">
        <p id="clients-switcher-heading" className={`px-2 pb-1 pt-0.5 ${EYEBROW}`}>{t('clientSwitcher.heading')}</p>
        {status?.tone === 'error' ? (
          <div className="mb-1 flex items-start gap-1.5 rounded-lg bg-red-500/10 px-2 py-1.5 text-[11px] font-bold text-red-700 dark:text-red-300">
            <AlertTriangle size={13} className="mt-px shrink-0" aria-hidden="true" />
            <span>{status.msg}</span>
            <InfoTip label={status.raw} />
          </div>
        ) : null}
        {/* Issue 6: the "All projects" mode row, styled like a client row but with
            a LayoutGrid glyph instead of an avatar. Selecting it is PURELY a UI mode
            switch - the active client stays what it was, so no server call, no
            switching spinner, no guard (nothing dirty is at risk). */}
        <button
          type="button"
          onClick={() => { onAllClientsChange?.(true); setOpen(false); }}
          aria-current={allClients ? 'true' : undefined}
          className="mb-0.5 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60"
        >
          <span aria-hidden="true" className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-lg bg-zinc-500/15 text-zinc-600 dark:text-zinc-300">
            <LayoutGrid size={13} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-bold">{t('clientSwitcher.all')}</span>
          {allClients ? <Check size={15} className="shrink-0 text-brand dark:text-brand-light" aria-label={t('clientSwitcher.active')} /> : null}
        </button>
        <div className="my-1 h-px bg-zinc-200/70 dark:bg-zinc-700/70" aria-hidden="true" />
        <ul className="space-y-0.5" role="list">
          {listed.map((c) => {
            // No single client reads as "the" active one while all-clients mode is
            // on - mode legibility must never leave an ambiguous middle state.
            const isActive = !allClients && c.id === data?.activeClientId;
            const isBusy = c.id === switching;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => pick(c.id)}
                  disabled={Boolean(switching)}
                  aria-busy={isBusy || undefined}
                  aria-current={isActive ? 'true' : undefined}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-200/60 disabled:opacity-60 dark:hover:bg-zinc-700/60"
                >
                  <ClientAvatar client={c} size={22} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">{c.displayName}</span>
                  <ClientHealthDot client={c} t={t} />
                  {waiting.get(c.id) ? <span className={COUNT} data-replies-waiting=""><span aria-hidden="true">{fmtInt(waiting.get(c.id))}</span><span className="sr-only">{tCount(t, 'replies.waiting', waiting.get(c.id))}</span></span> : null}
                  {isBusy ? (
                    <Loader2 size={15} className="shrink-0 animate-spin text-zinc-500 dark:text-zinc-400" aria-label={t('clientSwitcher.switching')} />
                  ) : isActive ? (
                    <Check size={15} className="shrink-0 text-brand dark:text-brand-light" aria-label={t('clientSwitcher.active')} />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>

        {tucked.length ? (
          <>
            <button
              type="button"
              onClick={() => setShowArchived((s) => !s)}
              aria-expanded={showArchived}
              aria-controls="client-switcher-archived"
              className="mt-1 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-bold text-zinc-500 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60"
            >
              <Archive size={12} aria-hidden="true" />
              {showArchived ? t('clientSwitcher.hideArchived') : t('clientSwitcher.showArchived', { count: tucked.length })}
            </button>
            {showArchived ? (
              <ul id="client-switcher-archived" className="space-y-0.5" role="list">
                {tucked.map((c) => {
                  const dormant = c.status !== 'archived';
                  const isBusy = dormant && c.id === switching;
                  // An archived client can NEVER be switched to (the server always
                  // refuses); its row is a quiet navigation affordance to the
                  // Projects page, where Restore lives - no click-trap dead end.
                  // Dormant defaults stay real switch targets (Mandate H).
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={dormant ? () => pick(c.id) : goManage}
                        disabled={dormant ? Boolean(switching) : undefined}
                        aria-busy={isBusy || undefined}
                        title={dormant ? t('clientSwitcher.defaultTip') : t('clientSwitcher.archivedTip')}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-200/60 disabled:opacity-60 dark:hover:bg-zinc-700/60"
                      >
                        <ClientAvatar client={c} size={22} />
                        <span className="min-w-0 flex-1 truncate text-sm">{c.displayName}</span>
                        <ClientHealthDot client={c} t={t} />
                        {isBusy ? (
                          <Loader2 size={15} className="shrink-0 animate-spin text-zinc-500 dark:text-zinc-400" aria-label={t('clientSwitcher.switching')} />
                        ) : (
                          <span className="shrink-0 text-[10px] font-bold tracking-tight text-zinc-500 dark:text-zinc-400">
                            {dormant ? t('clientSwitcher.defaultHint') : t('clientSwitcher.archived')}
                          </span>
                        )}
                        {!dormant ? <span className="sr-only">{t('clientSwitcher.archivedTip')}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        ) : null}

        <div className="my-1 h-px bg-zinc-200/70 dark:bg-zinc-700/70" aria-hidden="true" />
        {/* Creating a project is reachable where projects are switched - not
            only via the Projekte page (the switcher is where the need arises). */}
        {onCreate ? (
          <button
            type="button"
            onClick={() => { setOpen(false); onCreate(); }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-bold text-zinc-600 transition hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60"
          >
            <Plus size={15} aria-hidden="true" />
            {t('clientSwitcher.create')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={goManage}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-bold text-zinc-600 transition hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60"
        >
          <Settings2 size={15} aria-hidden="true" />
          {t('clientSwitcher.manage')}
        </button>
      </PopoverContent>
      {/* Live regions live outside PopoverContent so a success announcement
          survives the popover closing on a switch. Success is polite (role=status);
          a failed switch is assertive (role=alert) - the operator must learn the
          re-scope did NOT happen before acting on the prior client. */}
      <span className="sr-only" role="status" aria-live="polite">{status?.tone === 'ok' ? status.msg : ''}</span>
      <span className="sr-only" role="alert">{status?.tone === 'error' ? status.msg : ''}</span>
    </Popover>
  );
}

export { ClientAvatar };
