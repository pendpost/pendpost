// Under a line of the Needs you tray: whether, when and where the owner was told about its cause, and
// when he hears of it again. "No more reminders" is for this one cause; the line itself stays.
import { useQueryClient } from '@tanstack/react-query';
import { muteCause, useSay, useStore } from '../lib/ownerData.js';
import { useT } from '../lib/i18n.js';
import { placesText, useMessageSettings } from './MessagesPopover.jsx';
import { TAP_TARGET } from './ui/recipes.js';

const LINK = `${TAP_TARGET} shrink-0 rounded font-semibold text-brand underline-offset-2 hover:underline dark:text-brand-light`;

export default function ToldLine({ cause, messages }) {
  const t = useT();
  const say = useSay();
  const store = useStore();
  const queryClient = useQueryClient();
  const change = useMessageSettings();
  if (!cause || !messages) return null;
  const { settings } = messages;
  const places = ['mac', 'telegram'].filter((p) => settings[p]);
  const mute = (muted) => store(() => muteCause(cause.key, muted), {
    done: t(muted ? 'msgs.told.muted' : 'msgs.told.again'),
    undo: () => muteCause(cause.key, !muted),
    after: () => queryClient.invalidateQueries({ queryKey: ['messages'] }),
  });
  let text;
  let action = null;
  if (!settings.failures) {
    text = t('msgs.told.off');
    action = <button type="button" className={LINK} onClick={() => change({ failures: true }, { done: `${t('msgs.failures')}: ${t('place.on')}`, undo: { failures: false } })}>{t('msgs.switchOn')}</button>;
  } else if (cause.muted) {
    text = t('msgs.told.quiet');
    action = <button type="button" className={LINK} onClick={() => mute(false)}>{t('msgs.told.remind')}</button>;
  } else if (!cause.toldAt) {
    text = t(places.length ? 'msgs.told.soon' : 'msgs.told.nowhere');
  } else {
    text = [
      t('msgs.told.when', { when: say.when(cause.toldAt), places: placesText(t, cause.places?.length ? cause.places : places) }),
      cause.nextAt ? t('msgs.told.next', { when: say.when(cause.nextAt) }) : t('msgs.told.last'),
    ].join(' ');
    if (cause.nextAt) action = <button type="button" className={LINK} onClick={() => mute(true)}>{t('msgs.told.stop')}</button>;
  }
  return (
    <div data-told={cause.key} className="relative z-[1] flex flex-wrap items-baseline gap-x-3 gap-y-1 pb-2 pl-8 text-xs text-zinc-500 dark:text-zinc-400">
      <span>{text}</span>
      {action}
    </div>
  );
}
