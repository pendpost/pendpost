// When the login of a connected network ends, on its Setup card, and whether the owner is told
// before it does (lib/messages.mjs: 14, 5 and 1 days ahead). A login without an end date can still be
// withdrawn at the network, so it never reads as "for good".
import { Bell, BellOff } from 'lucide-react';
import { tCount, useLocale, useT } from '../lib/i18n.js';
import { useMessages } from '../lib/ownerData.js';
import { Button } from './ui/Button.jsx';
import { TAP_TARGET } from './ui/recipes.js';

// Networks whose logins carry no end date (lib/accounts.mjs tokenExpiry). `meta` is Facebook and Instagram.
export const NO_END_LANES = ['meta', 'telegram', 'discord', 'mastodon', 'wordpress', 'ghost', 'nostr', 'reddit'];
const LINE = 'text-[11px] text-zinc-600 dark:text-zinc-400';

export default function LoginEnd({ platform, account = null, clientId = null, onNavigate }) {
  const t = useT();
  const locale = useLocale();
  const { data: messages } = useMessages();
  const toMessages = () => onNavigate?.('planner', 'messages');
  const ends = account && !account.canAutoRenew ? Date.parse(account.tokenExpiresAt || '') : NaN;
  if (Number.isFinite(ends)) {
    const told = messages?.settings?.failures === true && (messages.settings.mac || messages.settings.telegram);
    const day = new Intl.DateTimeFormat(locale === 'de-CH' ? 'de-CH' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(ends);
    // The planned posts behind that day and who else uses this login, once it is close.
    const soon = (messages?.causes || []).filter((c) => c.kind === 'login' && c.lane === platform);
    const own = soon.find((c) => c.project == null || c.project === clientId);
    const more = own ? [
      own.count ? tCount(t, 'msgs.cause.login.posts', own.count) : '',
      own.also?.length ? tCount(t, 'msgs.cause.login.also', own.also.length, { names: own.also.join(', ') }) : '',
    ].filter(Boolean).join(' ') : '';
    const Icon = told ? Bell : BellOff;
    return (
      <div className="space-y-1.5">
        {ends > Date.now() ? <p className={LINE}>{t('setup.login.until', { day })}{more ? ` ${more}` : ''}</p> : null}
        {messages ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`min-w-0 flex-1 basis-48 ${LINE}`}>{t(told ? 'setup.login.told' : 'setup.login.notTold')}</p>
            <Button size="sm" className={TAP_TARGET} onClick={toMessages}><Icon size={14} aria-hidden="true" />{t('msgs.title')}</Button>
          </div>
        ) : null}
      </div>
    );
  }
  if (!NO_END_LANES.includes(platform)) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={`min-w-0 flex-1 basis-48 ${LINE}`}>{t('setup.login.noEnd')}</p>
      {platform === 'telegram' ? <Button size="sm" className={TAP_TARGET} onClick={toMessages}>{t('setup.login.phone')}</Button> : null}
    </div>
  );
}
