// What the owner's agents may do: seven switches with "Everything" on top (his pick, 29.12.2026,
// docs/ux/s3-agent-frame.md). The card in Settings, the window before full permission, the whole
// list, the sign on every page, the question on top when an agent was refused, and what they did today.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Check, ChevronUp, Clock, Plus, ShieldCheck, TriangleAlert, Undo2, User } from 'lucide-react';
import { approvePost, useAccounts, useActiveClient, useActivity, useAutonomy, useConfig, usePlans } from '../lib/api.js';
import { ABOUT, KINDS, WHOLE_LIST, agentName, useAgentPermission, useChangePermission } from '../lib/agentPermission.js';
import { MANUAL_LANES, fmtTime, visiblePlatforms } from '../lib/format.js';
import { useSay, useStore } from '../lib/ownerData.js';
import { useIsPhone } from '../lib/useIsPhone.js';
import { tCount, useT } from '../lib/i18n.js';
import { ACTION_LABEL } from './Activity.jsx';
import { CloseButton, Modal, PLATFORM_META } from './ui.jsx';
import { Button } from './ui/Button.jsx';
import { PlacePopover } from './ui/PlacePopover.jsx';
import { SettingGroup } from './ui/SettingsPanel.jsx';
import { HINT, NOTICE, NOTICE_TONES, SelectRow, SettingRow } from './ui/SettingRow.jsx';
import { Switch } from './ui/Switch.jsx';
import { Select } from './ui/Select.jsx';
import { FIELD } from './ui/tokens.js';
import { MODAL_SCROLL, TAP_TARGET } from './ui/recipes.js';

const lane = (id) => PLATFORM_META[id]?.label || id;
const SIGN = 'inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-brand/10 font-bold text-brand transition hover:bg-brand/20 dark:bg-brand-light/15 dark:text-brand-light dark:hover:bg-brand-light/25';
const PILL = 'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-bold ring-1 ring-inset transition';
const PILL_ON = 'bg-brand/10 text-zinc-900 ring-brand dark:bg-brand-light/15 dark:text-zinc-50 dark:ring-brand-light';
const PILL_OFF = 'bg-zinc-100 text-zinc-600 ring-zinc-300 hover:bg-zinc-200/70 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-600 dark:hover:bg-zinc-700/70';

// "Since today at 10:00, until you take it back, in Alpenrad"
function useSince() {
  const t = useT();
  const say = useSay();
  return (full, project) => t('agentMay.since', {
    since: say.when(full.since),
    until: full.until ? t('agentMay.until', { when: say.when(full.until) }) : t('agentMay.untilTaken'),
    where: full.reach === 'all' ? t('agentMay.inAll') : t('agentMay.inOne', { project }),
  });
}

// "Taken back. 3 posts wait for you again." with the way to decide otherwise.
function useTakeBack() {
  const t = useT();
  const store = useStore();
  const queryClient = useQueryClient();
  const { change } = useChangePermission();
  const hold = () => change({ posts: 'hold' }, { done: (res) => tCount(t, 'agentMay.waitAgain', res.posts) });
  // The owner approves them himself: from now on they are his.
  const letGo = (posts) => store(() => Promise.all(posts.map((p) => approvePost(p.campaign, p.id, undefined, p.project))), { done: t('agentMay.goAsPlanned'), after: () => ['plans', 'agent-permission'].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] })) });
  return () => change({ full: false }, {
    done: ({ posts, held }) => [t('agentMay.taken'), posts ? tCount(t, held ? 'agentMay.waitAgain' : 'agentMay.stillGo', posts) : ''].filter(Boolean).join(' '),
    action: ({ posts, held, returned }) => (!posts ? null : held ? { label: t('agentMay.letGo'), onClick: () => letGo(returned) } : { label: t('agentMay.holdBack'), onClick: hold }),
  });
}

function Choice({ label, value, options, onChange }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div role="group" aria-label={label} className="flex min-h-8 flex-wrap items-center rounded-xl bg-zinc-200/60 p-0.5 max-sm:w-full dark:bg-zinc-800">
        {options.map(([v, text]) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`min-h-7 rounded-[10px] px-2.5 text-xs font-bold transition max-sm:min-h-10 max-sm:flex-1 ${value === v ? 'bg-white text-brand shadow dark:bg-zinc-600 dark:text-white' : 'text-zinc-600 dark:text-zinc-300'}`}>{text}</button>
        ))}
      </div>
    </div>
  );
}

// The window before full permission: what it covers, the risk, for how long and where.
export function GiveFullPermission({ project, clientId = null, cost = 'inc', onClose, onGiven = null }) {
  const t = useT();
  const { change } = useChangePermission();
  const [lasts, setLasts] = useState('ever');
  const [reach, setReach] = useState('one');
  const [busy, setBusy] = useState(false);
  const give = async () => {
    setBusy(true);
    const ok = await change({ full: true, lasts, reach, ...(clientId ? { clientId } : {}) }, { done: t('agentMay.given') });
    setBusy(false);
    if (ok) { onClose(); onGiven?.(); }
  };
  return (
    <Modal onClose={onClose} label={t('agentMay.give')} width="max-w-xl">
      <div className={`${MODAL_SCROLL} space-y-4`}>
        <div className="flex items-start gap-3">
          <h2 className="min-w-0 flex-1 font-display text-lg font-bold leading-tight">{t('agentMay.ask.title')}</h2>
          <CloseButton onClose={onClose} label={t('app.action.close')} />
        </div>
        <p className="text-sm">{t('agentMay.ask.lead')}</p>
        <ul className="m-0 grid list-none gap-x-4 gap-y-2.5 p-0 sm:grid-cols-2">
          {['a', 't', 'p', 'd', 'm'].map((k) => {
            const asks = k === 'm' && cost === 'ask';
            const Icon = asks ? User : k === 'd' ? Clock : Check;
            return (
              <li key={k} className="flex gap-2.5 text-sm">
                <Icon size={15} className="mt-0.5 shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
                <span className="min-w-0"><b className="block font-semibold">{t(`agentMay.kind.${k}`)}</b><span className={HINT}>{t(asks ? 'agentMay.asksFirst' : `agentMay.kind.${k}.hint`)}</span></span>
              </li>
            );
          })}
        </ul>
        <p className={HINT}>{t('agentMay.ask.keeps')}</p>
        <p className="flex gap-2.5 rounded-xl bg-amber-500/10 px-3 py-2.5 text-sm leading-relaxed">
          <TriangleAlert size={16} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <span><b>{t('agentMay.risk')}</b> {t('agentMay.risk.text')}</span>
        </p>
        <Choice label={t('agentMay.lasts')} value={lasts} onChange={setLasts} options={['ever', 'night', 'week'].map((v) => [v, t(`agentMay.lasts.${v}`)])} />
        <Choice label={t('agentMay.counts')} value={reach} onChange={setReach} options={[['one', t('agentMay.counts.one', { project })], ['all', t('agentMay.counts.all')]]} />
      </div>
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('ui.confirm.cancel')}</Button>
        <Button variant="primary" onClick={give} disabled={busy} aria-busy={busy || undefined}>{t('agentMay.give')}</Button>
      </div>
    </Modal>
  );
}

function WholeList({ onClose }) {
  const t = useT();
  return (
    <Modal onClose={onClose} label={t('agentMay.list')} width="max-w-2xl">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-bold leading-tight">{t('agentMay.list.title')}</h2>
          <p className={HINT}>{t('agentMay.list.hint')}</p>
        </div>
        <CloseButton onClose={onClose} label={t('app.action.close')} />
      </div>
      <div className={`${MODAL_SCROLL} space-y-4`}>
        {KINDS.map((k) => (
          <section key={k} aria-label={t(`agentMay.kind.${k}`)}>
            <h3 className="text-sm font-bold">{t(`agentMay.kind.${k}`)}</h3>
            <ul className="m-0 list-none divide-y divide-zinc-900/5 p-0 dark:divide-white/10">
              {WHOLE_LIST.filter(([of]) => of === k).map(([, key, stays]) => {
                const Icon = stays === 'later' ? Clock : stays ? User : Check;
                return (
                  <li key={key} className="flex items-start justify-between gap-4 py-1.5 text-sm">
                    <span className="min-w-0 flex-1">{t(`agentMay.list.${key}`)}</span>
                    <span className={`flex max-w-[45%] shrink-0 items-center gap-1.5 text-xs ${stays ? 'text-zinc-600 dark:text-zinc-400' : 'font-semibold text-brand dark:text-brand-light'}`}><Icon size={13} aria-hidden="true" />{t(`agentMay.worth.${stays || 'works'}`)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}

// The card in Settings.
export function AgentPermissionCard({ onNavigate, className, before = null }) {
  const t = useT();
  const since = useSince();
  const takeBack = useTakeBack();
  const { change } = useChangePermission();
  const { data, isError, refetch } = useAgentPermission();
  const { data: config } = useConfig(true);
  const { data: accounts } = useAccounts();
  const { data: autonomy } = useAutonomy(config?.rev, Boolean(config));
  const { activeClient } = useActiveClient();
  const phone = useIsPhone();
  const [open, setOpen] = useState(null); // 'full' | 'list'
  const project = activeClient?.displayName || t('agentMay.thisProject');
  const offered = visiblePlatforms(accounts, config?.posting).filter((id) => !MANUAL_LANES.has(id));
  const full = data?.full || null;
  const kinds = data?.kinds || {};
  const networks = data?.networks || [];
  // Only an agent with its own key gets more than writing (lib/agent-permission.mjs).
  const keyless = data && !Object.keys(data.names).length && ['a', 't', 'p', 'd', 'm'].some((k) => kinds[k]);

  const toggle = async (k, on) => {
    if (on && KINDS.every((x) => x === k || kinds[x])) { setOpen('full'); return; }
    // Approving starts with every connected network; the owner takes away what he does not want.
    if (k === 'a' && on && !networks.length) await change({ networks: offered.filter((n) => !data.asked.includes(n)) });
    const label = t(`agentMay.kind.${k}`);
    await change({ kind: k, on }, {
      done: (res) => [`${label}: ${t(on ? 'place.on' : 'place.off')}`, res.posts ? tCount(t, 'agentMay.waitAgain', res.posts) : ''].filter(Boolean).join('. '),
      undo: full || (k === 'a' && !on) ? null : { kind: k, on: !on },
    });
    if (k === 'a' && !on) before?.();
  };
  const costField = data ? (
    <Select aria-label={t('agentMay.kind.m')} value={data.cost} onChange={(e) => change({ cost: e.target.value })} wrapClassName={phone ? 'w-full' : 'w-auto'} className={`${FIELD} ${phone ? 'w-full' : 'w-auto'}`}>
      {['inc', 'ask'].map((v) => <option key={v} value={v}>{t(`agentMay.cost.${v}`)}</option>)}
    </Select>
  ) : null;
  const pick = (id) => {
    const next = networks.includes(id) ? networks.filter((n) => n !== id) : [...networks, id];
    change({ networks: next });
  };

  return (
    <section className={className} aria-labelledby="settings-grp-agents" id="settings-agents">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="settings-grp-agents" className="font-display text-base font-bold">{t('agentMay.title')}</h2>
        {data ? <span className={HINT}>{full?.reach === 'all' ? t('agentMay.everyProject') : t('place.onlyProject', { project })}</span> : null}
      </div>
      {!data ? (
        isError ? (
          <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>
            <span className="min-w-0 flex-1">{t('place.noAnswer')}</span>
            <Button size="sm" className={TAP_TARGET} onClick={() => refetch()}>{t('place.tryAgain')}</Button>
          </div>
        ) : <p className={HINT}>{t('settings.loading')}</p>
      ) : (
        <>
          {data.broken ? <p role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>{t('agentMay.broken')}</p> : null}
          {data.ended ? (
            <div className={`${NOTICE} bg-zinc-500/10`}>
              <Clock size={14} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{t('agentMay.ended')}</span>
              <Button size="sm" className={TAP_TARGET} onClick={() => setOpen('full')}>{t('agentMay.giveAgain')}</Button>
            </div>
          ) : null}
          <SettingRow label={t('agentMay.all')} hint={t('agentMay.full')} under={full ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-xs font-semibold text-brand dark:text-brand-light">
              <ShieldCheck size={15} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 basis-48">{since(full, project)}</span>
              <Button size="sm" className={TAP_TARGET} onClick={() => takeBack()}>{t('agentMay.takeBack')}</Button>
            </div>
          ) : null}
          >
            <Switch checked={Boolean(full)} onChange={(on) => (on ? setOpen('full') : takeBack())} ariaLabel={t('agentMay.all')} />
          </SettingRow>
          <div className="space-y-4 border-t border-zinc-200/70 pt-4 dark:border-zinc-700/60">
            {KINDS.map((k) => (
              <SettingRow
                key={k}
                label={t(`agentMay.kind.${k}`)}
                hint={['w', 'c'].includes(k) ? null : t(`agentMay.kind.${k}.hint`)}
                under={k === 'a' && kinds.a && !full ? (
                  <div className="space-y-2">
                    {offered.length ? (
                      <div role="group" aria-label={t('agentMay.approvesOn')} className="flex flex-wrap items-center gap-1.5">
                        <span className={HINT}>{t('agentMay.approvesOn')}</span>
                        {offered.map((id) => {
                          const on = networks.includes(id);
                          const Icon = PLATFORM_META[id]?.Icon;
                          return (
                            <button key={id} type="button" aria-pressed={on} onClick={() => pick(id)} className={`${PILL} ${on ? PILL_ON : PILL_OFF} max-sm:h-9`}>
                              {Icon ? <Icon size={13} aria-hidden="true" className={PLATFORM_META[id].color} /> : null}{lane(id)}
                            </button>
                          );
                        })}
                      </div>
                    ) : <p className={HINT}>{t('settings.automation.platforms.noneConnected')} <button type="button" onClick={() => onNavigate?.('setup')} className={`font-semibold text-brand underline-offset-2 hover:underline dark:text-brand-light ${TAP_TARGET}`}>{t('settings.automation.platforms.setupLink')}</button></p>}
                    {offered.length && !networks.length ? <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t('settings.automation.platforms.none')}</p> : null}
                    {networks.length ? <p className={HINT}>{t('agentMay.approvesOn.hint')}{autonomy?.dryRun?.total ? ` ${t('autonomy.dryRun.line', { matched: autonomy.dryRun.matched, total: autonomy.dryRun.total })}` : ''}</p> : null}
                  </div>
                ) : k === 'm' && kinds.m && phone ? costField : null}
              >
                <span className="inline-flex items-center gap-3">
                  {k === 'm' && kinds.m && !phone ? costField : null}
                  <Switch checked={kinds[k] === true} onChange={(on) => toggle(k, on)} ariaLabel={t(`agentMay.kind.${k}`)} />
                </span>
              </SettingRow>
            ))}
          </div>
          {full ? (
            <div className="border-t border-zinc-200/70 pt-4 dark:border-zinc-700/60">
              <SelectRow label={t('agentMay.back')} value={data.back} options={['wait', 'go'].map((v) => [v, t(`agentMay.back.${v}`)])} onChange={(v) => change({ back: v })} />
            </div>
          ) : null}
          {keyless ? <p className={HINT}>{t('agentMay.keyless')}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-3 dark:border-zinc-700/60">
            <Button size="sm" className={TAP_TARGET} onClick={() => onNavigate?.('setup', 'agent')}><Plus size={14} aria-hidden="true" />{t('agentMay.connect')}</Button>
            <button type="button" onClick={() => setOpen('list')} className={`text-xs font-semibold text-brand underline-offset-2 hover:underline dark:text-brand-light ${TAP_TARGET}`}>{t('agentMay.list')}</button>
          </div>
        </>
      )}
      {open === 'full' ? <GiveFullPermission project={project} cost={data?.cost} onClose={() => setOpen(null)} /> : null}
      {open === 'list' ? <WholeList onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

// The sign at the project's name while full permission is on; on a phone in the page's first row.
export function FullPermissionSign({ phone = false, onDid }) {
  const t = useT();
  const since = useSince();
  const takeBack = useTakeBack();
  const { data } = useAgentPermission();
  const { activeClient } = useActiveClient();
  const [open, setOpen] = useState(false);
  if (!data?.full) return null;
  return (
    <PlacePopover
      open={open}
      onOpenChange={setOpen}
      title={t('agentMay.given')}
      align="start"
      trigger={<button type="button" data-agent-sign="" className={phone ? `${SIGN} ${TAP_TARGET} h-8 shrink-0 px-2.5 text-xs lg:hidden` : `${SIGN} min-h-8 w-full shrink-0 px-3 text-xs`}><ShieldCheck size={14} aria-hidden="true" />{t('agentMay.full')}</button>}
    >
      <p className={HINT}>{since(data.full, activeClient?.displayName || t('agentMay.thisProject'))}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className={TAP_TARGET} onClick={() => { setOpen(false); onDid?.(); }}>{t('agentMay.did')}</Button>
        <Button size="sm" className={TAP_TARGET} onClick={async () => { if (await takeBack()) setOpen(false); }}>{t('agentMay.takeBack')}</Button>
      </div>
    </PlacePopover>
  );
}

// What an agent asked for, in one sentence without a tool name.
export function requestText(t, group) {
  const { title, tool, about } = group.calls[0];
  const top = String(about || '').split('.')[0];
  if (title && group.kind === 'a') return t('agentMay.wants.approve', { title });
  if (title && group.kind === 'w') return t('agentMay.wants.write', { title });
  if (tool === 'client_create') return t('agentMay.wants.project');
  if (/^reviewer_/.test(tool)) return t('agentMay.wants.reviewer');
  if (tool === 'config_set' && ABOUT.includes(top)) return t('agentMay.wants.setting', { setting: t(`agentMay.about.${top}`) });
  return t(`agentMay.wants.${group.kind}`);
}

const BAR = 'glass-panel flex flex-wrap items-center gap-x-3 gap-y-2.5 rounded-2xl px-4 py-3 text-sm';

function Request({ group, projects, activeId, kinds, onNavigate, onFull }) {
  const t = useT();
  const { answer } = useChangePermission();
  const [busy, setBusy] = useState(false);
  const more = group.calls.length - 1;
  const toFull = group.fullOnly || (group.project === activeId && !group.asksCost && KINDS.every((k) => k === group.kind || kinds[k]));
  const means = [t(`agentMay.kind.${group.kind}`), group.networks?.length ? t('agentMay.on', { networks: group.networks.map(lane).join(', ') }) : ''].filter(Boolean).join(', ');
  const elsewhere = group.project !== activeId ? projects?.find((p) => p.id === group.project)?.displayName || group.project : null;
  const give = async (what, done) => { setBusy(true); await answer({ id: group.id, answer: what }, { done }); setBusy(false); };
  return (
    <div role="group" aria-label={group.name} className={BAR} data-agent-request={group.kind}>
      <Bot size={18} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-64 text-pretty">
        {t('agentMay.request', { agent: agentName(group.agent, { [group.agent]: group.keyed ? group.name : undefined }), what: requestText(t, group) })}
        {more > 0 ? ` ${tCount(t, 'agentMay.more', more)}` : ''}
        {elsewhere ? <span className={`block ${HINT}`}>{t('agentMay.inProject', { project: elsewhere })}</span> : null}
        {!group.keyed ? <span className={`block ${HINT}`}>{t('agentMay.noKey')}</span> : null}
        {group.asksCost ? <span className={`block ${HINT}`}>{t('agentMay.costs')}</span> : group.keyed && !toFull ? <span className={`block ${HINT}`}>{t('agentMay.alwaysMeans', { kind: means })}</span> : null}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className={TAP_TARGET} disabled={busy} onClick={() => give('no', null)}>{t('agentMay.no')}</Button>
        <Button size="sm" variant="primary" className={TAP_TARGET} disabled={busy} onClick={() => give('once', t('agentMay.onceDone'))}>{t('agentMay.once')}</Button>
        {group.keyed ? (
          <Button size="sm" className={TAP_TARGET} disabled={busy} onClick={() => (toFull ? onFull(group) : give('always', t('agentMay.alwaysDone')))}>{t(toFull ? 'agentMay.full' : 'agentMay.always')}</Button>
        ) : (
          <Button size="sm" className={TAP_TARGET} onClick={() => onNavigate('setup', 'agent')}>{t('agentMay.withKey')}</Button>
        )}
      </div>
    </div>
  );
}

// On top of every page: a refused call first, then the one-time question of an existing project, then
// the question per network of a new one. Nothing when there is nothing to ask.
export function AgentBar({ onNavigate, allClients = false }) {
  const t = useT();
  const { data } = useAgentPermission();
  const { data: config } = useConfig(true);
  const { data: accounts } = useAccounts();
  const { activeClient, data: clients } = useActiveClient();
  const { change } = useChangePermission();
  const [all, setAll] = useState(false);
  const [full, setFull] = useState(null); // { project, clientId, group }
  const { answer } = useChangePermission();
  if (!data) return null;
  const project = activeClient?.displayName || t('agentMay.thisProject');
  const requests = data.requests || [];
  const shown = all ? requests : requests.slice(0, 1);
  const networks = visiblePlatforms(accounts, config?.posting).filter((id) => !MANUAL_LANES.has(id) && !data.asked.includes(id) && !data.networks.includes(id));
  const askNetworks = data.askNetworks && data.hasAgent && !data.full && networks.length > 0;
  const window = full ? (
    <GiveFullPermission
      project={full.name}
      clientId={full.clientId}
      cost={data.cost}
      onClose={() => setFull(null)}
      onGiven={() => { if (full.group) answer({ id: full.group.id, answer: 'once' }); }}
    />
  ) : null;
  if (requests.length) {
    return (
      <div className="space-y-2" role="region" aria-label={t('agentMay.requests')}>
        {shown.map((group) => (
          <Request
            key={group.id}
            group={group}
            projects={clients?.clients}
            activeId={data.project}
            kinds={data.kinds}
            onNavigate={onNavigate}
            onFull={(g) => setFull({ group: g, clientId: g.project, name: clients?.clients?.find((c) => c.id === g.project)?.displayName || project })}
          />
        ))}
        {requests.length > 1 ? (
          <button type="button" onClick={() => setAll(!all)} className={`px-4 text-xs font-semibold text-brand hover:underline dark:text-brand-light ${TAP_TARGET}`}>
            {all ? <><ChevronUp size={13} className="mr-1 inline" aria-hidden="true" />{t('agentMay.fewer')}</> : tCount(t, 'agentMay.moreRequests', requests.length - 1)}
          </button>
        ) : null}
        {window}
      </div>
    );
  }
  if (allClients) return null;
  if (data.showIntro && data.hasAgent) {
    return (
      <div role="region" aria-label={t('agentMay.intro.title')} className={BAR} data-agent-intro="">
        <Bot size={18} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-72">
          <p className="font-bold">{t('agentMay.intro.title', { project })}</p>
          <p className={`${HINT} text-pretty`}>{t(data.kinds.a ? 'agentMay.intro.rule' : 'agentMay.intro.now')} {t('agentMay.intro.advice')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={TAP_TARGET} onClick={() => setFull({ clientId: null, name: project })}>{t('agentMay.full')}</Button>
          <Button size="sm" className={TAP_TARGET} onClick={() => { change({ told: true }); onNavigate('settings', 'agents'); }}>{t('agentMay.intro.choose')}</Button>
          <Button size="sm" variant="primary" className={TAP_TARGET} onClick={() => change({ told: true }, { done: t('agentMay.intro.kept') })}>{t('agentMay.intro.keep')}</Button>
        </div>
        {window}
      </div>
    );
  }
  if (askNetworks) {
    const id = networks[0];
    const Icon = PLATFORM_META[id]?.Icon;
    return (
      <div role="region" aria-label={t('agentMay.network.title', { network: lane(id) })} className={BAR} data-agent-network={id}>
        {Icon ? <Icon size={18} className={`shrink-0 ${PLATFORM_META[id].color}`} aria-hidden="true" /> : <Bot size={18} aria-hidden="true" />}
        <div className="min-w-0 flex-1 basis-72">
          <p className="font-bold">{t('agentMay.network.title', { network: lane(id) })}</p>
          <p className={`${HINT} text-pretty`}>{t('agentMay.network.hint')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className={TAP_TARGET} onClick={() => change({ network: id, allow: true }, { done: t('agentMay.network.yes', { network: lane(id) }) })}>{t('agentMay.network.allow')}</Button>
          <Button size="sm" variant="primary" className={TAP_TARGET} onClick={() => change({ network: id, allow: false })}>{t('agentMay.network.deny')}</Button>
        </div>
      </div>
    );
  }
  return null;
}

// In the daily summary behind the Planner's bell: what the agents did today, newest first.
export function AgentsToday({ onNavigate }) {
  const t = useT();
  const { data } = useAgentPermission();
  const { data: feed } = useActivity(true);
  const { data: plans } = usePlans();
  const { activeClient } = useActiveClient();
  const { change } = useChangePermission();
  if (!data?.hasAgent) return null;
  const titleOf = (e) => { const p = (plans?.campaigns || []).find((c) => c.id === e.campaign)?.posts?.find((x) => x.id === e.postId); return p ? p.title || p.caption?.split('\n')[0] || '' : ''; };
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const rows = (feed?.activity || []).filter((e) => /^agent:/.test(e.actor || '') && e.ok !== false && Date.parse(e.ts) >= start.getTime());
  return (
    <SettingGroup title={t('agentMay.today')} scope={activeClient?.displayName ? t('place.onlyProject', { project: activeClient.displayName }) : null}>
      {rows.length ? rows.slice(0, 12).map((e, i) => {
        const undo = e.action === 'approve' && data.approved.some((p) => p.campaign === e.campaign && p.postId === e.postId)
          && rows.findIndex((r) => r.action === 'approve' && r.postId === e.postId && r.campaign === e.campaign) === i;
        return (
          <div key={`${e.ts}-${i}`} className="flex items-center gap-3">
            <time className="shrink-0 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">{fmtTime(e.ts)}</time>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{ACTION_LABEL[e.action] ? t(ACTION_LABEL[e.action]) : t('agentMay.changed')}{titleOf(e) ? `: ${titleOf(e)}` : ''}</p>
              <p className={HINT}>{agentName(e.actor, data.names)}</p>
            </div>
            {undo ? <Button size="sm" className={TAP_TARGET} onClick={() => change({ undo: { campaign: e.campaign, postId: e.postId } }, { done: tCount(t, 'agentMay.waitAgain', 1) })}><Undo2 size={13} aria-hidden="true" />{t('tray.undo')}</Button> : null}
          </div>
        );
      }) : <p className={HINT}>{t('agentMay.today.none')}</p>}
      {rows.length > 12 ? <button type="button" onClick={() => onNavigate?.('activity')} className={`text-xs font-semibold text-brand hover:underline dark:text-brand-light ${TAP_TARGET}`}>{t('agentMay.today.all')}</button> : null}
    </SettingGroup>
  );
}
