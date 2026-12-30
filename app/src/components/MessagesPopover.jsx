// What pendpost tells the owner, and where (owner's pick 29.12.2026, "Where it happens"): a bell on
// the Planner, the page where problems show. It counts for all projects (lib/messages.mjs keeps one
// file for the installation), so it says so on top. Connecting Telegram happens here too: the owner
// presses Start at the bot, and nothing is stored before "Yes, that is me".
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Loader2, Send, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import {
  confirmTelegram, findTelegram, resendMessage, saveMessages, testMessage, useMessages, useSay, useStore,
} from '../lib/ownerData.js';
import { AgentsToday } from './AgentPermission.jsx';
import { Button } from './ui/Button.jsx';
import { PlacePopover } from './ui/PlacePopover.jsx';
import { HINT, NOTICE, NOTICE_TONES, SettingRow, SwitchRow } from './ui/SettingRow.jsx';
import { SettingGroup, SettingsPanel } from './ui/SettingsPanel.jsx';
import { Switch } from './ui/Switch.jsx';
import { TAP_TARGET } from './ui/recipes.js';

export const HEADER_ICON = `${TAP_TARGET} grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-zinc-200/60 text-zinc-700 transition hover:bg-zinc-300/60 dark:bg-zinc-800/60 dark:text-zinc-200 dark:hover:bg-zinc-700/60`;

// The places that are on, in words: "on this Mac and in Telegram".
export function placesText(t, places) {
  return places.map((p) => t(`msgs.at.${p}`)).join(` ${t('msgs.and')} `);
}

// Change message settings: the control moves at once and goes back when it was not stored.
export function useMessageSettings() {
  const queryClient = useQueryClient();
  const store = useStore();
  const show = (set) => queryClient.setQueryData(['messages'], (d) => (d ? { ...d, settings: { ...d.settings, ...set } } : d));
  const after = () => queryClient.invalidateQueries({ queryKey: ['messages'] });
  return async (set, { done, undo = null }) => {
    const before = queryClient.getQueryData(['messages'])?.settings;
    show(set);
    const ok = await store(() => saveMessages(set), { done, after, undo: undo ? () => { show(undo); return saveMessages(undo); } : null });
    // Back to what is stored, also while pendpost does not answer and nothing can be read again.
    if (!ok) { if (before) show(before); after(); }
    return ok;
  };
}

function TelegramConnect({ projects, activeClientId, failuresOn, onSwitchOn, onTest }) {
  const t = useT();
  const say = useSay();
  const store = useStore();
  const queryClient = useQueryClient();
  const project = (projects.find((p) => p.id === activeClientId) || projects[0])?.id ?? null;
  const [open, setOpen] = useState(false);
  // found: the last answer of Telegram; asked: how many of its chats were answered with No.
  const [state, setState] = useState({ busy: false, found: null, pressed: false, asked: 0, error: false });
  const look = async (pressed) => {
    setState((s) => ({ ...s, busy: true, error: false }));
    try {
      const found = await findTelegram(project);
      setState({ busy: false, found, pressed, asked: 0, error: false });
    } catch {
      setState((s) => ({ ...s, busy: false, error: true }));
    }
  };
  useEffect(() => { if (open) { setState({ busy: false, found: null, pressed: false, asked: 0, error: false }); look(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, found, pressed, asked, error } = state;
  const chat = pressed ? found?.chats?.[asked] || null : null;
  const yes = async () => {
    const ok = await store(() => confirmTelegram(chat.ref), {
      done: failuresOn ? t('msgs.tg.done') : t('msgs.tg.doneOff'),
      action: failuresOn ? { label: t('msgs.test'), onClick: onTest } : { label: t('msgs.switchOn'), onClick: onSwitchOn },
      after: () => queryClient.invalidateQueries({ queryKey: ['messages'] }),
    });
    if (ok) setOpen(false);
  };
  return (
    <PlacePopover
      open={open}
      onOpenChange={setOpen}
      title={t('msgs.tg.title')}
      trigger={<Button size="sm" className={TAP_TARGET}>{t('msgs.tg.connect')}</Button>}
    >
      {error ? (
        <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>
          <TriangleAlert size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1">{t('msgs.tg.noAnswer')}</span>
          <Button size="sm" className={TAP_TARGET} onClick={() => look(pressed)}>{t('place.tryAgain')}</Button>
        </div>
      ) : chat ? (
        <>
          <p>{chat.at ? t('msgs.tg.isThisYouAt', { name: chat.name, when: say.when(chat.at) }) : t('msgs.tg.isThisYou', { name: chat.name })}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" className={TAP_TARGET} onClick={yes}>{t('msgs.tg.yes')}</Button>
            <Button size="sm" className={TAP_TARGET} onClick={() => setState((s) => ({ ...s, asked: s.asked + 1 }))}>{t('msgs.tg.no')}</Button>
          </div>
        </>
      ) : (
        <>
          <p>{found?.bot ? t('msgs.tg.open', { bot: `@${found.bot}` }) : t('msgs.tg.openBot')}</p>
          {pressed && !busy ? <p className={HINT} role="status">{asked ? t('msgs.tg.nobodyElse') : t('msgs.tg.nobody')}</p> : null}
          <div>
            <Button size="sm" variant="primary" className={TAP_TARGET} onClick={() => look(true)} disabled={busy} aria-busy={busy || undefined}>
              {busy ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : null}
              {t('msgs.tg.pressed')}
            </Button>
          </div>
        </>
      )}
    </PlacePopover>
  );
}

export function MessagesBody({ data, activeClientId, onNavigate }) {
  const t = useT();
  const store = useStore();
  const queryClient = useQueryClient();
  const change = useMessageSettings();
  const [testing, setTesting] = useState(false);
  const { settings, mac, telegram } = data;
  const toggle = (key, label) => (next) => change({ [key]: next }, {
    done: `${label}: ${t(next ? 'place.on' : 'place.off')}`,
    undo: { [key]: !next },
  });
  const row = (key, hint) => {
    const label = t(`msgs.${key}`);
    return <SwitchRow label={label} hint={hint} checked={settings[key]} onChange={toggle(key, label)} />;
  };
  const on = ['mac', 'telegram'].filter((p) => settings[p] && (p === 'mac' ? mac.available : telegram.connected));
  const test = async () => {
    setTesting(true);
    await store(testMessage, {
      done: ({ places = {} }) => {
        const got = Object.keys(places).filter((p) => places[p].ok);
        const not = Object.keys(places).filter((p) => !places[p].ok);
        return [
          got.length ? t('msgs.testSent', { places: placesText(t, got) }) : '',
          not.length ? t('msgs.testFailed', { places: placesText(t, not) }) : '',
          got.includes('mac') ? t('msgs.testMac') : '',
        ].filter(Boolean).join(' ');
      },
      after: () => queryClient.invalidateQueries({ queryKey: ['messages'] }),
    });
    setTesting(false);
  };
  const again = () => store(resendMessage, {
    done: ({ places = {} }) => t(places.telegram?.ok ? 'msgs.tg.sentAgain' : 'msgs.tg.stillNot'),
    after: () => queryClient.invalidateQueries({ queryKey: ['messages'] }),
  });
  const tgProject = telegram.projectName || telegram.bots.find((b) => b.id === activeClientId)?.name || telegram.bots[0]?.name || null;
  const lost = telegram.connected && settings.telegram && telegram.last && telegram.last.ok === false;
  const testButton = (
    <Button size="sm" className={TAP_TARGET} onClick={test} disabled={!on.length || testing} aria-busy={testing || undefined}>
      {testing ? <Loader2 size={13} className="motion-safe:animate-spin" aria-hidden="true" /> : <Send size={13} aria-hidden="true" />}
      {t('msgs.test')}
    </Button>
  );
  return (
    <>
      <SettingGroup title={t('msgs.when')}>
        {row('failures', t('msgs.failures.hint'))}
        {row('approvals')}
        {row('daily', t('msgs.daily.hint'))}
      </SettingGroup>
      <SettingGroup title={t('msgs.where')} action={testButton}>
        {mac.available ? row('mac', t('msgs.mac.hint')) : null}
        {!telegram.bots.length ? (
          <SettingRow label="Telegram" hint={t('msgs.tg.noBot')}>
            <Button size="sm" className={TAP_TARGET} onClick={() => onNavigate?.('setup', 'telegram')}>{t('msgs.tg.connectBot')}</Button>
          </SettingRow>
        ) : !telegram.connected ? (
          <SettingRow label="Telegram" hint={tgProject ? t('msgs.tg.withBotOf', { project: tgProject }) : t('msgs.tg.withBot')}>
            <TelegramConnect
              projects={telegram.bots}
              activeClientId={activeClientId}
              failuresOn={settings.failures}
              onSwitchOn={() => toggle('failures', t('msgs.failures'))(true)}
              onTest={test}
            />
          </SettingRow>
        ) : (
          <SettingRow
            label="Telegram"
            hint={telegram.name && tgProject ? t('msgs.tg.writesTo', { project: tgProject, name: telegram.name }) : t('msgs.tg.writes')}
            under={lost ? (
              <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>
                <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{t('msgs.tg.lost')} {t(`msgs.tg.why.${telegram.last.code}`)}</span>
                {telegram.unsent ? <Button size="sm" className={TAP_TARGET} onClick={again}>{t('msgs.tg.sendAgain')}</Button> : null}
              </div>
            ) : null}
          >
            <Switch checked={settings.telegram} onChange={toggle('telegram', 'Telegram')} ariaLabel="Telegram" />
          </SettingRow>
        )}
        {on.length ? null : <p className={HINT}>{t('msgs.placeFirst')}</p>}
      </SettingGroup>
    </>
  );
}

// The bell in the Planner's header. The state shows without opening it: a crossed-out bell means
// that failed posts are not told.
export default function MessagesPopover({ open, onOpenChange, activeClientId = null, onNavigate }) {
  const t = useT();
  const { data, isError, refetch } = useMessages();
  const on = data?.settings?.failures === true;
  const Icon = on ? Bell : BellOff;
  const label = t('msgs.title');
  return (
    <SettingsPanel
      open={open}
      onOpenChange={onOpenChange}
      title={label}
      tip={label}
      scope={t('place.allProjects')}
      trigger={<button type="button" aria-label={label} data-spot="messages" data-messages={on ? 'on' : 'off'} className={HEADER_ICON}><Icon size={16} aria-hidden="true" /></button>}
    >
      {open ? <AgentsToday onNavigate={(...a) => { onOpenChange(false); onNavigate?.(...a); }} /> : null}
      {data ? <MessagesBody data={data} activeClientId={activeClientId} onNavigate={(...a) => { onOpenChange(false); onNavigate?.(...a); }} /> : isError ? (
        <div role="alert" className={`${NOTICE} ${NOTICE_TONES.error}`}>
          <span className="min-w-0 flex-1">{t('place.noAnswer')}</span>
          <Button size="sm" className={TAP_TARGET} onClick={() => refetch()}>{t('place.tryAgain')}</Button>
        </div>
      ) : <Loader2 size={16} className="mx-auto my-6 text-zinc-500 motion-safe:animate-spin dark:text-zinc-400" aria-label={t('place.loading')} />}
    </SettingsPanel>
  );
}
