// What does not fit between the file and the ticked platforms, said where he writes, each with the
// way out beside it (docs/ux/s3-networks-frame.md).
import { Info, TriangleAlert } from 'lucide-react';
import { useT } from '../lib/i18n.js';
import { PLATFORM_META } from './ui.jsx';
import { LINE_AMBER, LINE_BUTTON, LINE_INFO, LINE_ROSE } from './ClashLine.jsx';
import { showToast } from './AppToast.jsx';
import { BLUESKY_MAX_PICTURES } from '../lib/bluesky-text.js';
import { BlueskyConnect } from './BlueskyPost.jsx';

const TEXT_ONLY = ['facebook', 'x', 'mastodon', 'telegram', 'discord', 'nostr', 'bluesky'];

export function NetLine({ tone = 'info', children, actions = [] }) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  return (
    <div className={tone === 'info' ? LINE_INFO : tone === 'error' ? LINE_ROSE : LINE_AMBER} role={tone === 'error' ? 'alert' : undefined} data-net-line="">
      <Icon size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-[1_1_12rem]">{children}</span>
      {actions.filter(Boolean).map(({ label, onClick, busy }) => <button key={label} type="button" disabled={busy} onClick={onClick} className={LINE_BUTTON}>{label}</button>)}
    </div>
  );
}

export default function NetLines({ platforms, type, typed, hasFile, pdf, betas, onToggle, onRemovePdf, onAddPicture, canAddPicture, slides = [], bskyConnected = true }) {
  const t = useT();
  const has = (p) => platforms.includes(p);
  const without = (p) => ({ label: t(`net.${{ linkedin: 'li', bluesky: 'bs' }[p] || 'ig'}.without`), onClick: () => onToggle(p) });
  const switchOn = async (feature) => {
    if (await betas.set(feature, true)) showToast({ text: t('net.beta.isOn', { name: t(`net.beta.${feature}`) }), duration: 10_000, action: { label: t('kept.undo'), onClick: () => betas.set(feature, false) } });
  };
  const lines = [];
  if (has('linkedin') && type === 'image' && hasFile && !pdf && !betas.on('linkedinFiles') && betas.ready) {
    lines.push(<NetLine key="li" tone="warn" actions={[{ label: t('net.beta.switchOn'), busy: betas.busy === 'linkedinFiles', onClick: () => switchOn('linkedinFiles') }, without('linkedin')]}>{t('net.li.noPicture')}</NetLine>);
  }
  if (pdf && !has('linkedin')) {
    lines.push(<NetLine key="pdf" actions={[{ label: t('net.li.add'), onClick: () => onToggle('linkedin') }, { label: t('net.pdf.removeLong'), onClick: onRemovePdf }]}>{t('net.li.pdfOnlyLinkedin')}</NetLine>);
  }
  if (has('instagram') && !hasFile && type !== 'poll' && (typed || pdf)) {
    const withPdf = pdf && has('linkedin');
    lines.push(<NetLine key="ig" tone="warn" actions={[canAddPicture && withPdf ? { label: t('net.media.add'), onClick: onAddPicture } : null, without('instagram')]}>{t(withPdf ? 'net.ig.noPdf' : 'net.ig.needsFile')}</NetLine>);
  }
  const textOnly = platforms.filter((p) => TEXT_ONLY.includes(p));
  if (pdf && has('linkedin') && !hasFile && textOnly.length) {
    lines.push(<NetLine key="text">{t(textOnly.length > 1 ? 'net.li.textOnlyMany' : 'net.li.textOnlyOne', { platforms: textOnly.map((p) => PLATFORM_META[p]?.label || p).join(', ') })}</NetLine>);
  }
  if (has('bluesky')) {
    const pictures = slides.filter((s) => /\.(png|jpe?g|gif|webp)$/i.test(s));
    if (betas.ready && !betas.on('blueskyPosts')) lines.push(<NetLine key="bs-off" tone="warn" actions={[{ label: t('net.beta.switchOnAgain'), busy: betas.busy === 'blueskyPosts', onClick: () => switchOn('blueskyPosts') }, without('bluesky')]}>{t('net.bs.off')}</NetLine>);
    if (!['text', 'image', 'carousel'].includes(type)) lines.push(<NetLine key="bs-type" tone="warn" actions={[without('bluesky')]}>{t('net.bs.noFormat')}</NetLine>);
    else if (pictures.length && pictures.length < slides.length) lines.push(<NetLine key="bs-mix">{t(pictures.length === 1 ? 'net.bs.noMixOne' : 'net.bs.noMix', { n: Math.min(pictures.length, BLUESKY_MAX_PICTURES) })}</NetLine>);
    else if (pictures.length > BLUESKY_MAX_PICTURES) lines.push(<NetLine key="bs-four">{t('net.bs.firstFour', { n: BLUESKY_MAX_PICTURES, count: pictures.length })}</NetLine>);
    if (!bskyConnected) lines.push(<BlueskyConnect key="bs-connect" onLeave={() => onToggle('bluesky')} />);
  }
  if (betas.problem) lines.push(<NetLine key="problem" tone="error">{betas.problem}</NetLine>);
  return lines.length ? <div className="space-y-2">{lines}</div> : null;
}
