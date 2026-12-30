// What a saved post carries for one network only: the PDF on LinkedIn. Its sign in the lists, its pages
// in the detail, and its line in that network's row (docs/ux/s3-networks-frame.md).
import { useState } from 'react';
import { FileText, Info } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { useBetas } from '../lib/betas.js';
import PdfPages from './PdfPages.jsx';
import { pdfSize } from './LinkedInFile.jsx';
import { LINE_BUTTON, LINE_INFO, LINE_ROSE } from './ClashLine.jsx';
import { PeopleSign } from './InstagramPeople.jsx';

const SIGN = 'rounded bg-zinc-900/10 px-1 text-[10px] font-bold leading-4 text-zinc-700 dark:bg-white/15 dark:text-zinc-200';

export const hasNetFiles = (post) => Boolean(post?.liDocument && post.platforms?.includes('linkedin'));

// "PDF" and "@3" beside the platforms, in every list.
export function PostSigns({ post, people = true }) {
  const t = useT();
  return <>{hasNetFiles(post) ? <span data-post-sign="" className={SIGN}>{t('net.pdf.badge')}</span> : null}{people ? <PeopleSign post={post} className={SIGN} /> : null}</>;
}

// Where he decides about the post: which PDF goes to LinkedIn.
export function PdfSign({ post }) {
  const t = useT();
  if (!hasNetFiles(post) || !post.liDocument.title) return null;
  return <span data-pdf-sign="" className="basis-full text-xs text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">{t('net.post.withPdf', { name: post.liDocument.title, pages: pdfSize({ pages: post.liDocument.pages }, t) }).replace(/, $/, '')}</span>;
}

export function PostPdf({ post, named }) {
  const t = useT();
  const doc = post.liDocument;
  return (
    <div className="space-y-1.5" data-post-pdf="">
      {named ? <p className="text-[11px] font-bold text-zinc-600 dark:text-zinc-400">LinkedIn</p> : null}
      {doc.url && !doc.changed ? <PdfPages url={doc.url} title={doc.title} pages={doc.pages} /> : (
        <p role="alert" className={LINE_ROSE}>
          <FileText size={14} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(doc.changed ? 'blockers.validate.liDocChanged' : 'blockers.validate.liDocMissing', { file: doc.file })}</span>
        </p>
      )}
    </div>
  );
}

// Under LinkedIn's row: what goes there, and the ways on when LinkedIn refused the file.
// change(patch): saves it on the post at once. open: null on a published post.
export function LinkedInLine({ post, refused = false, change, onEdit }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const doc = post.liDocument;
  const out = async () => { setBusy(true); try { await change({ liDocument: null }); } finally { setBusy(false); } };
  const picture = Boolean(post.media?.url);
  return (
    <div className="mt-1 space-y-1.5 pl-[25px] text-[11px] text-zinc-600 dark:text-zinc-400" data-lane-pdf="">
      <p className="[overflow-wrap:anywhere]">{t('net.post.withPdf', { name: doc.title, pages: pdfSize({ pages: doc.pages }, t) })}</p>
      {change && (refused || post.liDocument.changed || !post.liDocument.exists) ? (
        <div className="flex flex-wrap gap-2">
          {onEdit ? <button type="button" className={LINE_BUTTON} onClick={onEdit}>{t('net.pdf.another')}</button> : null}
          <button type="button" className={LINE_BUTTON} disabled={busy} onClick={out}>{t(picture ? 'net.post.sendPicture' : 'net.post.takePdfOut')}</button>
          {refused ? <p className="basis-full">{t('net.post.thenApprove')}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

// The beta was switched off after this post was approved: it still goes out, and says so. What stops
// one that waits for approval stands under "Before publishing".
export function BetaOffLine({ post, change }) {
  const t = useT();
  const { on, set, busy, problem, ready } = useBetas();
  const [wait, setWait] = useState(false);
  const off = (post.heldBetas || []).filter((f) => !on(f));
  if (!ready || !off.length) return null;
  const out = async (patch) => { setWait(true); try { await change(patch); } finally { setWait(false); } };
  const others = post.platforms.filter((p) => p !== 'bluesky');
  return (
    <div className={LINE_INFO} data-beta-off="">
      <Info size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_14rem]">{t('net.post.betaOffApproved', { names: off.map((f) => t(`net.beta.${f}`)).join(', ') })}{problem ? ` ${problem}` : ''}</span>
      <button type="button" className={LINE_BUTTON} disabled={Boolean(busy)} onClick={async () => { for (const f of off) await set(f, true); }}>{t('net.beta.switchOnAgain')}</button>
      {off.includes('linkedinFiles') && post.liDocument && change ? <button type="button" className={LINE_BUTTON} disabled={wait} onClick={() => out({ liDocument: null })}>{t('net.post.takePdfOut')}</button> : null}
      {off.includes('instagramPeople') && change ? <button type="button" className={LINE_BUTTON} disabled={wait} onClick={() => out({ igPeople: null })}>{t('net.ig.withoutAll')}</button> : null}
      {off.includes('blueskyPosts') && others.length && change ? <button type="button" className={LINE_BUTTON} disabled={wait} onClick={() => out({ platforms: others })}>{t('net.bs.without')}</button> : null}
    </div>
  );
}
