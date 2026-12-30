// The folded end of the page: the audience of the accounts, and the summary as text.
import { useState } from 'react';
import { Copy, Download } from 'lucide-react';
import { useT } from '../../lib/i18n.js';
import ActionButton from '../ui/ActionButton.jsx';
import { ACCOUNT_BLOCKS } from './AccountBlocks.jsx';
import { DigestMarkdown } from './DigestMarkdown.jsx';
import { makeMetricLabel } from './metricLabel.js';
import { Card, Fold, MUTED, PutAway } from './parts.jsx';

function Part({ id, name, w, onHide, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0 flex-[1_1_300px]">
      <div className="flex items-center gap-1">
        <button type="button" aria-expanded={open} aria-controls={`numbers-${id}`} onClick={() => setOpen(!open)} className={`flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-start text-[13px] font-semibold text-zinc-600 transition hover:bg-zinc-500/10 max-md:min-h-11 dark:text-zinc-300`}><Fold open={open} />{name}</button>
        <PutAway id={id} name={name} onHide={onHide} w={w} inline />
      </div>
      {open ? <div id={`numbers-${id}`} role="region" aria-label={name} className="max-w-4xl space-y-3 pb-2.5 pl-8 pr-2 pt-1 text-[13px]">{children}</div> : null}
    </div>
  );
}

function Digest({ digest, at }) {
  const t = useT();
  return (
    <>
      <div className="space-y-2 text-xs leading-relaxed"><DigestMarkdown source={digest} /></div>
      <div className="flex flex-wrap gap-2">
        <ActionButton icon={Copy} labels={{ idle: t('insights.digest.copy'), loading: t('insights.digest.copy'), success: t('insights.digest.copied'), error: t('insights.digest.copyError') }} onAction={() => navigator.clipboard.writeText(digest)} />
        <ActionButton
          icon={Download}
          labels={{ idle: t('insights.digest.download'), loading: t('insights.digest.download'), success: t('insights.digest.downloaded'), error: t('insights.digest.downloadError') }}
          onAction={() => {
            const url = URL.createObjectURL(new Blob([digest], { type: 'text/markdown' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = `pendpost-digest-${new Date(at || Date.now()).toISOString().slice(0, 10)}.md`;
            a.click();
            URL.revokeObjectURL(url);
          }}
        />
      </div>
    </>
  );
}

// `account` and `digest` belong to one project; over all projects neither is there.
export function Folds({ w, on, onHide, account, labels, digest, digestAt }) {
  const t = useT();
  const lanes = Object.entries(account || {}).filter(([lane]) => ACCOUNT_BLOCKS[lane]);
  const audience = on.audience && account !== null;
  const text = on.digest && digest;
  if (!audience && !text) return null;
  const metricLabel = makeMetricLabel(t, labels);
  return (
    <Card label={w.say('folds')} className="flex flex-wrap items-start gap-x-6 gap-y-1 !py-2.5">
      {audience ? <Part id="audience" name={w.say('section.audience')} w={w} onHide={onHide}>{lanes.length ? lanes.map(([lane, block]) => { const Block = ACCOUNT_BLOCKS[lane]; return <Block key={lane} lane={lane} block={block} t={t} metricLabel={metricLabel} />; }) : <p className={MUTED}>{w.say('audience.none')}</p>}</Part> : null}
      {text ? <Part id="digest" name={w.say('section.digest')} w={w} onHide={onHide}><Digest digest={digest} at={digestAt} /></Part> : null}
    </Card>
  );
}
