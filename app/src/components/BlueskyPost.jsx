// What only Bluesky has: the connect in place, the card under a link, and the post nobody confirmed
// (docs/ux/s3-networks-frame.md, B).
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { fetchLinkCard, markPosted } from '../lib/api.js';
import { retryPost, retryToast } from '../lib/retryPost.js';
import { humanizeAction } from '../lib/failureCopy.js';
import { blueskyCardLink, blueskyLink } from '../lib/bluesky-text.js';
import { CONNECT_FIELDS, ConnectPanel, blueskyNameCheck } from './ConnectPanel.jsx';
import { NetLine } from './NetLines.jsx';
import { LINE_AMBER, LINE_BUTTON, LINE_BUTTON_ROW } from './ClashLine.jsx';
import { INNER_SURFACE, EYEBROW } from './ui.jsx';
import { ToggleRow } from './ui/Switch.jsx';
import { showToast } from './AppToast.jsx';
import ActionError from './ui/ActionError.jsx';

const host = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };

// On Bluesky's own page: what happens to the link of this text.
export function BlueskyLinkField({ post, hasFile, card, onCard }) {
  const t = useT();
  const hint = (key) => <p className="text-xs text-zinc-600 dark:text-zinc-400" data-bsky-link="">{t(key)}</p>;
  if (!blueskyLink(post)) return hint('net.bs.linkHint');
  if (hasFile || post.type !== 'text') return hint('net.bs.linkWithPicture');
  return <ToggleRow label={t('net.bs.card')} checked={card} onChange={onCard} />;
}

// The card as Bluesky shows it. The page is read once he stops typing.
export function BlueskyCard({ post }) {
  const t = useT();
  const link = blueskyCardLink(post);
  const [url, setUrl] = useState(link);
  useEffect(() => { const id = setTimeout(() => setUrl(link), 600); return () => clearTimeout(id); }, [link]);
  const { data } = useQuery({ queryKey: ['link-card', url], queryFn: () => fetchLinkCard(url), enabled: Boolean(url), staleTime: 10 * 60_000, retry: false });
  if (!link) return null;
  const known = url === link && data?.read ? data : null;
  return (
    <div className="max-w-sm space-y-1" data-bsky-card="">
      <p className={EYEBROW}>{t('net.bs.cardTitle')}</p>
      <div className={`space-y-0.5 rounded-xl p-3 ring-1 ring-zinc-900/10 dark:ring-white/10 ${INNER_SURFACE}`}>
        <p className="text-sm font-bold leading-snug [overflow-wrap:anywhere]">{known?.title || host(link)}</p>
        {known?.description ? <p className="line-clamp-2 text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{known.description}</p> : null}
        {known?.title ? <p className="text-[11px] text-zinc-600 dark:text-zinc-400">{host(link)}</p> : null}
      </div>
    </div>
  );
}

// Bluesky is ticked and has no login yet: connect it here, or go on without it.
export function BlueskyConnect({ onLeave }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  if (!open) return <NetLine tone="warn" actions={[{ label: t('net.bs.connect'), onClick: () => setOpen(true) }, onLeave ? { label: t('net.bs.without'), onClick: onLeave } : null]}>{t('net.bs.notConnected')}</NetLine>;
  const def = CONNECT_FIELDS.bluesky;
  return (
    <div className="space-y-2 rounded-2xl p-3 ring-1 ring-zinc-900/10 dark:ring-white/10" data-bsky-connect="">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold">{t('net.bs.connectTitle')}</h3>
        <button type="button" className={LINE_BUTTON} onClick={() => setOpen(false)}>{t('net.bs.cancel')}</button>
      </div>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{t('net.bs.password')}</p>
      <ConnectPanel
        platform="bluesky"
        fields={def.fields}
        interactive={def.interactive}
        submitLabel={t('net.bs.connect')}
        autoFocus
        check={blueskyNameCheck(t)}
        onConnected={() => {
          for (const key of ['accounts', 'pendpost-health', 'plans']) queryClient.invalidateQueries({ queryKey: [key] });
          setOpen(false);
          showToast({ kind: 'success', text: t('net.bs.connected') });
        }}
      />
    </div>
  );
}

// The network took the post and the answer got lost: nobody knows if it is out. He looks, then says.
export function MaybeOut({ post, lane, name, page = null, onDone }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const scope = post.clientId ? [post.clientId] : [];
  // The post's own address where it is known before the answer, else the page it would stand on.
  const look = post.lookUrl || page;
  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) { if (err?.canceled !== true) setError(humanizeAction(err, t, { fallbackKey: 'error.action' })); } finally { setBusy(false); onDone?.(); }
  };
  const there = () => run(async () => {
    await markPosted(post.campaign, post.id, post.lookUrl || undefined, lane, ...scope);
    showToast({ kind: 'success', text: t('net.maybe.thereDone', { platform: name }) });
  });
  // He said it is not there: that is the confirmation the engine asks for.
  const again = () => run(async () => showToast(retryToast(await retryPost(post, { t, confirm: async () => true }), t)));
  return (
    <div role="alert" data-maybe-out="" className={LINE_AMBER}>
      <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_14rem]">{t('net.maybe.text', { platform: name })}</span>
      {look ? <a href={look} target="_blank" rel="noreferrer" className={LINE_BUTTON_ROW}><ExternalLink size={13} aria-hidden="true" /> {t('net.maybe.look', { platform: name })}</a> : null}
      <button type="button" disabled={busy} onClick={there} className={LINE_BUTTON_ROW}><Check size={13} aria-hidden="true" /> {t('net.maybe.there')}</button>
      <button type="button" disabled={busy} onClick={again} className={LINE_BUTTON_ROW}>{t('net.maybe.again')}</button>
      <ActionError error={error} className="w-full" />
    </div>
  );
}
