import { isNewVersion, startUpdate } from './UpdateToast.jsx';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Modal, CloseButton, EYEBROW, INNER_SURFACE, FIELD, FIELD_MULTILINE } from './ui.jsx';
import { TAP_TARGET } from './ui/recipes.js';
import { Select } from './ui/Select.jsx';
import { Tip } from './ui/Tooltip.jsx';
import { WhatsNewList } from './WhatsNew.jsx';
import { useWhatsNew } from '../lib/whatsNew.js';
import { jumpToSpot } from '../lib/spotJump.js';
import { useT } from '../lib/i18n.js';
import { useBuildStatus } from '../lib/api.js';
import { buildFeedbackTarget, FEEDBACK_EMAIL } from '../lib/feedback.js';

// In-app "Help & feedback" dialog. KISS + local-first: it stores and transmits
// nothing itself (no telemetry). The user picks a type and writes a message, then
// the submit control is a real <a> that opens a PRE-FILLED GitHub issue (bug /
// feature) or a mailto: (general). buildFeedbackTarget() owns all URL logic; this
// component just collects input and renders the link. Bug reports show the exact
// diagnostics that will be included, so the hand-off is transparent.
// Its footer names the running version with "What's new", which swaps the dialog
// body to the recent release notes (no second dialog on top) and back.

// Mirrors the button/field tokens used across the dialogs (ui/confirm.jsx).
const BTN = 'rounded-xl px-3 py-1.5 text-sm font-bold transition';
const BTN_GHOST = `${BTN} text-zinc-600 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-700/60`;
const BTN_BRAND = `${BTN} bg-brand text-white dark:bg-brand-light dark:text-zinc-900`;
const BTN_DISABLED = `${BTN} cursor-not-allowed bg-zinc-200 text-zinc-500 dark:bg-zinc-700 dark:text-zinc-400`;

function DiagRow({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="truncate font-mono text-zinc-700 dark:text-zinc-200">{value}</dd>
    </div>
  );
}

export default function FeedbackDialog({ onClose }) {
  const t = useT();
  // health is already polled app-wide; react-query dedupes by key, so this is
  // instant and adds no network traffic.
  const { data: health } = useBuildStatus();
  const [type, setType] = useState('feedback');
  const [message, setMessage] = useState('');
  const [view, setView] = useState('form'); // 'form' | 'news'
  const { data: news } = useWhatsNew();
  const version = news?.version || health?.version;
  // The running commit, for debugging only: a plain title on the version line. Read from the
  // update toast's own poll (same key), without a second poll of its own.
  const { data: updateStatus } = useQuery({ queryKey: ['dashboard-update'], enabled: false });
  const commit = typeof updateStatus?.update?.running?.commit === 'string' ? updateStatus.update.running.commit.slice(0, 7) : undefined;
  // A change of the same version shows no notice (UpdateToast). It waits here, beside the
  // version, with a new version whose notice was closed.
  const update = updateStatus?.update;
  const updateWaits = Boolean(update?.available && update?.canApply && !update?.quiet && !update?.state);
  // "Show me" in the notes: close this dialog, then jump to the spot.
  const go = (key) => { onClose(); jumpToSpot(key); };

  const diagnostics = {
    version: health?.version,
    os: health?.os,
    node: health?.node,
    mode: health?.mode,
  };
  const unknown = t('feedback.diagnostics.unknown');
  const target = buildFeedbackTarget({ type, message, diagnostics });
  const ready = message.trim().length > 0;
  const isGithub = target.kind === 'github';
  const submitLabel = isGithub ? t('feedback.continueGithub') : t('feedback.openEmail');

  if (view === 'news') {
    return (
      <Modal onClose={onClose} label={t('whatsNew.title')} width="max-w-lg">
        <div className="flex items-center gap-1.5">
          <Tip label={t('whatsNew.back')}>
            <button
              type="button"
              onClick={() => setView('form')}
              aria-label={t('whatsNew.back')}
              className="-ml-1.5 rounded-full p-1.5 text-zinc-500 transition hover:bg-zinc-200/60 dark:text-zinc-400 dark:hover:bg-zinc-700/60"
            >
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
          </Tip>
          <h2 className="font-display text-lg font-bold">{t('whatsNew.title')}</h2>
          <span className="-mr-1.5 ml-auto"><CloseButton onClose={onClose} label={t('ui.action.close')} /></span>
        </div>
        <WhatsNewList entries={news?.recent} releasesUrl={news?.releasesUrl} onGo={go} />
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} label={t('feedback.title')} width="max-w-lg">
      <div>
        <h2 className="font-display text-lg font-bold">{t('feedback.title')}</h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">{t('feedback.subtitle')}</p>
      </div>

      <div className="space-y-3">
        <div>
          <label htmlFor="feedback-type" className={EYEBROW}>{t('feedback.type.label')}</label>
          <Select id="feedback-type" value={type} onChange={(e) => setType(e.target.value)} wrapClassName="mt-1 w-full" className={`${FIELD} w-full`}>
            <option value="feedback">{t('feedback.type.feedback')}</option>
            <option value="bug">{t('feedback.type.bug')}</option>
            <option value="feature">{t('feedback.type.feature')}</option>
          </Select>
        </div>

        <label className="block">
          <span className={EYEBROW}>{t('feedback.message.label')}</span>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t('feedback.message.placeholder')}
            rows={5}
            className={`mt-1 w-full resize-y ${FIELD_MULTILINE}`}
          />
        </label>

        {type === 'bug' ? (
          <div className={`rounded-xl p-3 ${INNER_SURFACE}`}>
            <p className={EYEBROW}>{t('feedback.diagnostics.label')}</p>
            <dl className="mt-1.5 space-y-0.5 text-xs">
              <DiagRow label={t('feedback.diagnostics.version')} value={diagnostics.version || unknown} />
              <DiagRow label={t('feedback.diagnostics.os')} value={diagnostics.os || unknown} />
              <DiagRow label={t('feedback.diagnostics.node')} value={diagnostics.node || unknown} />
              <DiagRow
                label={t('feedback.diagnostics.mode')}
                value={diagnostics.mode ? t(`mode.${diagnostics.mode}`) : unknown}
              />
            </dl>
          </div>
        ) : null}

        {/* A mailto: does nothing on machines without a mail app (webmail users), so the
            address is always shown in plain text, selectable, as the fallback. */}
        {!isGithub ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400" data-testid="feedback-email-fallback">
            {t('feedback.emailFallback', { email: FEEDBACK_EMAIL })}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {version ? (
          <p className="w-full text-xs text-zinc-500 sm:mr-auto sm:w-auto dark:text-zinc-400">
            <span className="tabular-nums" title={commit}>{t('whatsNew.versionLine', { version })}</span>
            {' '}
            <button type="button" onClick={() => setView('news')} className={`rounded text-zinc-700 underline underline-offset-2 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white ${TAP_TARGET}`}>
              {t('whatsNew.open')}
            </button>
            {updateWaits ? (
              <>
                {' · '}
                <button type="button" onClick={() => { onClose(); startUpdate(); }} className={`rounded text-zinc-700 underline underline-offset-2 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white ${TAP_TARGET}`}>
                  {!isNewVersion(update) ? t('update.getSmall') : update.target?.version ? t('update.getVersion', { version: update.target.version }) : t('update.get')}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        <button type="button" onClick={onClose} className={BTN_GHOST}>{t('feedback.cancel')}</button>
        {ready ? (
          <a
            href={target.url}
            target={isGithub ? '_blank' : undefined}
            rel={isGithub ? 'noopener noreferrer' : undefined}
            onClick={onClose}
            className={BTN_BRAND}
          >
            {submitLabel}
          </a>
        ) : (
          <button type="button" disabled className={BTN_DISABLED}>{submitLabel}</button>
        )}
      </div>
    </Modal>
  );
}
