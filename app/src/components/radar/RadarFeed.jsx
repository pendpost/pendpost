import { useState, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink, Reply, CircleSlash, Pencil, Radio, Globe, Pin, Bot, ChevronDown,
  Search, Check, FileText, Loader2, MessageSquareReply, Copy, Sprout, AtSign, Link2,
  MessageCircleQuestion, Clock, CircleDashed, Undo2, AlertTriangle, Pause, Ban,
  Trash2, ThumbsUp, ThumbsDown, Rss, CircleDot, FilePlus, Eye,
} from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from '../ui/Popover.jsx';
import { fmtRelative, fmtTime, mastodonThreadUrl, isAbsoluteHttpUrl, agentNoteIsForeign, agentNoteExcerpt, AGENT_JOB_CAP_MINUTES } from '../../lib/format.js';
import { radarBacklogTriage, radarMarkCopyPosted, radarDraftComparison, markPosted, engageCancel, engageUndo, engageCommunityRecheck, errAlert, errReason } from '../../lib/api.js';
import { PLATFORM_META, INNER_SURFACE, FIELD, FIELD_MULTILINE, EYEBROW } from '../ui.jsx';
import { PILL_BASE, PILL_TONES, BTN_PRIMARY, BTN_QUIET, BTN_GHOST, BTN_ICON, PROJECT_CHIP, TAP_TARGET } from '../ui/recipes.js';
import { RowMenu } from '../ui/RowMenu.jsx';
import { DISABLED_PRIMARY } from '../ui/tokens.js';
import { ClientAvatar } from '../ClientSwitcher.jsx';
import { Tip } from '../ui/Tooltip.jsx';
import LinkCaptureRow from '../ui/LinkCaptureRow.jsx';
import HistoryChip from '../HistoryChip.jsx';
import { Select } from '../ui/Select.jsx';
import { useLint, LintPanel } from '../Composer.jsx';
import { useLocale } from '../../lib/i18n.js';
import InfoTip from '../ui/InfoTip.jsx';
import useRecheck from '../../lib/useRecheck.js';

// A failed Radar action is { text, raw, known } from lib/api.js errAlert (or errReason for a
// "<verb> ging nicht. {reason}" line): one plain sentence, with the server's or the engine's raw
// line behind the "?" only, never inline. The page shell (../Radar.jsx) uses the same two.
// An agent job's reason line. t() returns the KEY itself for a missing string (lib/i18n.js makeT),
// so `t(key) || job.reason` never fell back and a reason the engine names before the locale does
// printed "radar.agent.job.reason.<x>". A missing one reads as `fallbackKey`'s plain sentence, or
// nothing when there is none: never the raw key, never the raw reason code.
function jobReason(t, reason, fallbackKey, vars) {
  const key = `radar.agent.job.reason.${reason}`;
  const text = t(key, vars);
  if (text !== key) return text;
  return fallbackKey ? t(fallbackKey, vars) : '';
}
// A sentence the feed writes itself (an invalid link, the drafting threshold): no raw line.
const plainAlert = (text) => ({ text, raw: null });
// The alert line itself: the sentence, then the shared "?" for the raw line when there is one.
function ActionError({ error, className = 'text-xs text-red-600 dark:text-red-400' }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-1">
      <p role="alert" className={className}>{error.text}</p>
      <InfoTip label={error.raw && error.raw !== error.text ? error.raw : null} />
    </div>
  );
}
// LinkCaptureRow renders its `error` as given, so it gets the sentence plus the "?" as a node.
const linkError = (err) => (err ? <><span>{err.text}</span><InfoTip label={err.raw && err.raw !== err.text ? err.raw : null} /></> : null);

// Radar FEED cluster (split out of the former ~1850-line Radar.jsx monolith, 2026-08-05).
// The ranked signal feed and its row machinery: the scored SignalRow (with its R12 relationship
// HistoryChip), the count-filters bar, the per-row overflow menu, the agent-scan JobRow, the GEO
// comparison-page BacklogRow, and the shared row helpers (source glyphs, thread pill, copy path,
// live elapsed clock, intent tier). Pure structural extraction: no behaviour change. The GEO
// cluster lives in ./RadarGeo.jsx; the thin composing shell is ../Radar.jsx.

// The four Radar sources - all now have a brand glyph in the shared PLATFORM_META
// (spec 33 added bluesky + hackernews marks). The human label is externalized via the
// radar.source.* locale keys (see the sourceLabel helper), not hard-coded here.
const SOURCE_META = {
  reddit: PLATFORM_META.reddit,
  hackernews: PLATFORM_META.hackernews,
  bluesky: PLATFORM_META.bluesky,
  mastodon: PLATFORM_META.mastodon,
  // Spec 38: an agent-ingested open-web thread. A Globe glyph reads as "from the web",
  // never the generic Radio fallback (which also marks the empty state / research option).
  web: { Icon: Globe, color: 'text-sky-500' },
  // Spec 45: X + YouTube are reply-capable, agent-INGESTED sources (search:false) - so they
  // get a brand glyph for a signal row, but are DELIBERATELY absent from SOURCE_IDS below
  // (the query editor's selectable SEARCH sources): the agent finds and ingests them, they are
  // never an engine search target. Mirrors how `web` renders without being a search source.
  x: PLATFORM_META.x,
  youtube: PLATFORM_META.youtube,
  // WP7: nostr is agent-found like x/youtube; answers travel the copy path (no reply lane yet).
  nostr: PLATFORM_META.nostr,
  // 2026-08-19: LinkedIn + Instagram are agent-found like x - no stranger-reply API, so answers
  // travel the copy path. Brand glyph on a signal row; never a search source (search:false).
  linkedin: PLATFORM_META.linkedin,
  instagram: PLATFORM_META.instagram,
  // 2026-08-26: Quora is agent-found and copy-only like linkedin/instagram. It is not a pendpost
  // publish lane, so it has no PLATFORM_META brand mark - a question glyph carries "a Q&A thread",
  // the same way `web` carries "from the open web" with a Globe.
  quora: { Icon: MessageCircleQuestion, color: 'text-rose-600' },
  // Radar 2.0 step 3: the opt-in engine sources. No brand mark: a feed glyph for any RSS/Atom/JSON
  // feed, the open-issue glyph for GitHub issues and discussions.
  feed: { Icon: Rss, color: 'text-orange-600' },
  github: { Icon: CircleDot, color: 'text-zinc-700 dark:text-zinc-200' },
};
// The "where from" label for a signal row: the community/subreddit when the source carried
// one, else (spec 38) the url's domain for a web signal - so an open-web result always shows
// where it came from without adding any new element (reuses the community span).
function signalWhere(signal) {
  if (signal && signal.community) return signal.community;
  if (signal && signal.source === 'web' && signal.url) {
    try { return new URL(signal.url).hostname.replace(/^www\./, ''); } catch { return null; }
  }
  return null;
}
// The proper-noun label for a source, externalized so both locales carry it.
const sourceLabel = (t, id) => t(`radar.source.${id}`);
// A feed item a relay (a self-hosted RSSHub) served from a known platform carries `platform`
// (lib/radar-feed.mjs feedLinkPlatform, validated server-side against the same set). The row
// then speaks that platform: its brand glyph where the Studio has one (Threads has no brand mark
// yet, so it keeps the feed glyph) and its name in every label ("Open on Threads", not "Open on
// Feeds"). `source` stays 'feed' for filters, grouping and scan accounting.
const FEED_PLATFORM_IDS = ['threads', 'tiktok', 'youtube', 'linkedin', 'pinterest', 'instagram', 'facebook', 'bluesky', 'x', 'reddit', 'hackernews', 'github'];
const signalOrigin = (signal) => (signal && signal.source === 'feed' && FEED_PLATFORM_IDS.includes(signal.platform) ? signal.platform : signal && signal.source);
const signalMeta = (signal) => SOURCE_META[signalOrigin(signal)] || PLATFORM_META[signalOrigin(signal)] || SOURCE_META[signal && signal.source] || { Icon: Radio, color: '' };
const signalLabel = (t, signal) => sourceLabel(t, signalOrigin(signal));

// Reusable button treatments for the signal card's action bar. ONE primary per card (canon #4)
// gets BTN_PRIMARY (filled brand); everything else is BTN_QUIET (ring) or BTN_GHOST (text). The
// old card had three flat text buttons and no clear lead - the owner's word was "chaotic".
// UX issue 10: promoted to the shared ui/recipes.js tokens (imported above) so every surface
// speaks the same status/action language; these three names stay as local aliases only in the
// history above this line - the file now imports, never redefines, them.

// The thread link, once, as a real pill (the owner: "make it a pill", "more clearly than the
// little link icon"). Primary when opening the post IS the card's move (replied / surface-only /
// already-cleared draft); quiet otherwise. The author line no longer doubles as this link.
// R4 (round 10): a card has exactly one text button, its primary. When opening the thread IS the
// move it keeps its words; beside another primary it is a glyph whose Tip and name say the same.
function OpenPill({ signal, accounts, t, primary }) {
  if (!signal.url) return null;
  const label = t('radar.signal.openOn', { platform: signalLabel(t, signal) });
  const href = mastodonThreadUrl(signal, accounts);
  return primary ? (
    <Tip label={t('radar.signal.openThread')}>
      <a href={href} target="_blank" rel="noreferrer" className={BTN_PRIMARY}>
        <ExternalLink size={13} aria-hidden="true" />
        {label}
      </a>
    </Tip>
  ) : (
    <Tip label={label}>
      <a href={href} target="_blank" rel="noreferrer" aria-label={label} className={`${BTN_ICON} ${TAP_TARGET}`}>
        <ExternalLink size={15} aria-hidden="true" />
      </a>
    </Tip>
  );
}

// The copy-path primary (north star: an answer for every source). Hacker News has no reply
// API, so the scan's draft lands ON the signal ({ mode:'copy' }) and this one button does the
// whole remaining move: copy the text, open the thread, the operator pastes it under the post.
// The transient "Copied" state is announced (aria-live), not colour-only.
// R5 piece 2 (dim-2 G2/N1): the copy path had no way to record that the copied text was
// actually posted, so a copy draft counted "answered" the moment it was drafted. After Copy
// & open, this reveals ONE inline "Posted" control (with an optional link paste) that writes
// the durable markCopyPosted marker - no new panel. Once recorded, the whole control collapses
// to a single confirmation pill (the same emerald treatment as a posted reply's repliedUrl).
function CopyOpenBtn({ signal, accounts, text, t }) {
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const posted = signal.copyPosted || null;
  const go = async () => {
    try { await navigator.clipboard.writeText(text); } catch { /* copy blocked -> still open the thread */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
    // The whole remaining move once they leave for the thread is to record it went out.
    setReveal(true);
    if (signal.url) window.open(mastodonThreadUrl(signal, accounts), '_blank', 'noopener');
  };
  const mark = async () => {
    // The link stays optional here, but a PRESENT link must be an absolute http(s)
    // URL - refused client-side with the localized message (the raw English engine
    // string never reaches this German-capable surface). The typed value survives.
    if (url.trim() && !isAbsoluteHttpUrl(url)) { setErr(plainAlert(t('radar.copyPosted.linkInvalid'))); return; }
    setSaving(true);
    setErr(null);
    try {
      await radarMarkCopyPosted(signal.source, signal.externalId, url.trim() || undefined, signal.clientId);
      queryClient.invalidateQueries({ queryKey: ['radar'] });
      // The invalidation re-renders this row with signal.copyPosted set -> the posted pill.
    } catch (e) {
      setErr(errAlert(e, t, 'radar.copyPosted.failed'));
      setSaving(false);
    }
  };
  // The shared link-capture row (ui/LinkCaptureRow): paste the live post's URL,
  // save the marker/correction. The link stays optional here - the honest marker
  // "I posted it" exists without proof and stays repairable.
  const linkRow = (
    <LinkCaptureRow
      value={url}
      onChange={setUrl}
      onSave={mark}
      saving={saving}
      error={linkError(err)}
      placeholder={t('radar.copyPosted.linkPlaceholder')}
      inputLabel={t('radar.copyPosted.linkLabel')}
      label={t('radar.copyPosted.mark')}
    />
  );
  // Already recorded: collapse to the confirmation pill (link when we have one). A LINKLESS
  // mark stays honest and repairable: the pill renders plain plus a quiet add-a-link
  // affordance - the server upsert corrects the marker without wiping anything.
  if (posted) {
    // UX issue 10: re-expressed on the shared status-pill tokens (tone ok). The link variant is
    // the one allowed exception (a pill MAY be a link when its sole behaviour is "open the thing
    // it names") - cursor-pointer + underline-on-hover make that affordance visible.
    const cls = `${PILL_BASE} ${PILL_TONES.ok}`;
    if (posted.postedUrl) {
      return <a href={posted.postedUrl} target="_blank" rel="noreferrer" className={`${cls} cursor-pointer underline-offset-2 hover:underline`}><Check size={13} aria-hidden="true" />{t('radar.copyPosted.done')}</a>;
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className={cls}><Check size={13} aria-hidden="true" />{t('radar.copyPosted.done')}</span>
        {reveal ? linkRow : (
          <button type="button" onClick={() => setReveal(true)} className={`${BTN_GHOST} ${TAP_TARGET}`}>
            <Link2 size={13} aria-hidden="true" />{t('radar.copyPosted.addLink')}
          </button>
        )}
      </span>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tip label={t('radar.reply.copyOpen.tip', { platform: signalLabel(t, signal) })}>
        <button type="button" onClick={go} className={BTN_PRIMARY} aria-live="polite">
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? t('radar.reply.copied') : t('radar.reply.copyOpen')}
        </button>
      </Tip>
      {reveal ? linkRow : null}
    </div>
  );
}

// The repair path for a claim without proof: a reply marked posted by hand with NO link
// (replied.via 'manual'). One quiet affordance pastes the live answer's URL; the server's
// one legal mark-posted re-entry stores it and the next read upgrades the badge to a real
// "Beantwortet" link. No new write, no new panel - the same inline row the copy path uses.
function AttachAnswerLink({ replied, t }) {
  const queryClient = useQueryClient();
  const [reveal, setReveal] = useState(false);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const save = async () => {
    if (!url.trim()) return;
    // Client-side gate: same absolute-http(s) rule the server enforces, localized.
    if (!isAbsoluteHttpUrl(url)) { setErr(plainAlert(t('radar.copyPosted.linkInvalid'))); return; }
    setSaving(true);
    setErr(null);
    try {
      await markPosted(replied.campaign, replied.postId, url.trim());
      queryClient.invalidateQueries({ queryKey: ['radar'] });
      queryClient.invalidateQueries({ queryKey: ['plans'] });
    } catch (e) {
      setErr(errAlert(e, t, 'radar.copyPosted.failed'));
      setSaving(false);
    }
  };
  if (!reveal) {
    return (
      <button type="button" onClick={() => setReveal(true)} className={`${BTN_GHOST} ${TAP_TARGET}`}>
        <Link2 size={13} aria-hidden="true" />{t('radar.copyPosted.addLink')}
      </button>
    );
  }
  return (
    <LinkCaptureRow
      value={url}
      onChange={setUrl}
      onSave={save}
      saving={saving}
      error={linkError(err)}
      placeholder={t('radar.copyPosted.linkPlaceholder')}
      inputLabel={t('radar.copyPosted.linkLabel')}
      label={t('radar.copyPosted.mark')}
      requireValue
    />
  );
}

// The feed's at-a-glance counts double as filters (they used to be a dead text line in the
// header). Each is a toggle over the ranked list: all / to-act (reply + comparison-page) /
// watched - so a number is never just a number, it opens the signals behind it.
// A live elapsed count. A research job runs for minutes and spends real money; a spinner that
// says nothing about how long it has been going is how an operator ends up wondering whether
// anything is happening at all - which is the exact complaint this whole spec answers.
function Elapsed({ startedAt, t }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const secs = Math.max(0, Math.round((now - Date.parse(startedAt)) / 1000));
  const mins = Math.floor(secs / 60);
  return <span className="tabular-nums">{t('radar.agent.job.elapsed', { time: mins ? `${mins}m ${secs % 60}s` : `${secs}s` })}</span>;
}

// One backlog row. Spec 42 S7: it used to be the only Radar result you could not act on - a title,
// some phrases, and homework. Now, when a blog + agent are connected, it drafts the page in one
// press. When they are NOT, the row stays quiet: the "connect a blog" fix is the card's, not each
// row's, so it renders ONCE at the card level (GeoSection) rather than repeating on every row.
function BacklogRow({ b, canDraft, t }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState(null);
  const draft = async () => {
    setBusy(true);
    setErr(null);
    try { await radarDraftComparison(b.key); setDone(true); } catch (e) { setErr(errAlert(e, t, 'radar.geo.backlog.failed')); }
    finally { setBusy(false); }
  };
  // G8: the third outcome. A backlog row used to offer draft-it or stare-at-it-forever;
  // Dismiss (the signal row's own overflow pattern) declines it DURABLY - the server drops
  // it from the persisted backlog and ledgers the key, so a re-scan never re-mints it.
  const dismiss = async () => {
    setErr(null);
    try {
      await radarBacklogTriage(b.key, 'dismiss');
      queryClient.invalidateQueries({ queryKey: ['radar'] });
    } catch (e) { setErr(errAlert(e, t, 'radar.geo.backlog.failed')); }
  };
  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="text-sm font-semibold">{b.title}</p>
        {done ? (
          <span className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${PILL_TONES.ok}`}>
            <Check size={10} aria-hidden="true" />
            {t('radar.geo.backlog.drafted')}
          </span>
        ) : canDraft ? (
          <button type="button" onClick={draft} disabled={busy} className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand ring-1 ring-brand/30 transition hover:bg-brand/5 disabled:opacity-50">
            {busy ? <Loader2 size={11} className="animate-spin" aria-hidden="true" /> : <Bot size={11} aria-hidden="true" />}
            {busy ? t('radar.geo.backlog.drafting') : t('radar.geo.backlog.draft')}
          </button>
        ) : null}
        <div className={done || canDraft ? '' : 'ml-auto'}>
          <RowMenu label={t('radar.signal.more')} items={[{ key: 'dismiss', label: t('radar.signal.dismiss'), Icon: CircleSlash, danger: true, run: dismiss }]} />
        </div>
      </div>
      {b.buyerPhrases && b.buyerPhrases.length ? <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{t('radar.geo.backlog.phrases', { phrases: b.buyerPhrases.join(', ') })}</p> : null}
      {b.examples && b.examples.length ? (
        <div className="mt-1 flex flex-wrap gap-2">
          {b.examples.map((u, i) => {
            // US-RAD-32: the visible label IS the source (canon: humanize the
            // machine label) - "reddit.com", "news.ycombinator.com" - never a bare
            // "#n" the reader has to gamble on. An unparseable url falls back to
            // the numbered pill rather than a blank link.
            let domain = null;
            try { domain = new URL(u).hostname.replace(/^www\./, ''); } catch { domain = null; }
            return (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline dark:text-brand-light">
                <ExternalLink size={11} aria-hidden="true" />{domain || `#${i + 1}`}
              </a>
            );
          })}
        </div>
      ) : null}
      {err ? <div className="mt-1"><ActionError error={err} className="text-[11px] text-rose-600 dark:text-rose-400" /></div> : null}
    </li>
  );
}

// THE JOB ROW (spec 41 §6). One row, three states, and it is the only additive element in the
// spec: `running` (elapsed + a way out), `done` (what it found), `failed` (why, in the child's
// own words, plus the way to fix it). Absent when no job has ever run.
// One transcript entry, humanized. The server stores language-neutral {kind, text|n};
// the verbs are localized HERE so the same state.json reads right in every locale.
function activityText(a, t) {
  // `x` = consecutive repeats collapsed server-side ("Reading reddit.com x3").
  const rep = a.x > 1 ? ` ×${a.x}` : '';
  switch (a.kind) {
    case 'search': return t('radar.agent.activity.search', { q: a.text }) + rep;
    case 'fetch': return t('radar.agent.activity.fetch', { domain: a.text }) + rep;
    case 'found': return a.n === 1 ? t('radar.agent.activity.found.one') : t('radar.agent.activity.found.other', { n: a.n });
    case 'queued': return t('radar.agent.activity.queued');
    default: return a.text || '';
  }
}
const ACTIVITY_ICON = { search: Search, fetch: Globe, found: Radio, queued: Reply, note: Bot };

// H4 (lane honesty, 2026-09-04): the agent's own closing words, READABLE. They used to sit
// behind a one-line truncate + tooltip - unreachable on touch, and the owner's screenshot
// showed the one sentence that explained the whole run cut off after eight words. A note that
// fits renders whole; a longer one is a native <details>: the summary carries the byline + the
// first ~120 characters, opening it shows the full text with nothing clipped. The byline says
// when the words are not in the surface's language (agentNoteIsForeign) - quoted, never
// presented as pendpost's voice. Shared by the job row and the empty state's promotion.
// J2 + K2 (fresh-eyes rounds 1 and 2, 2026-09-04): on a run that was CUT OFF (`stopped` - a
// timeout, a sleep, a stop) the note is what the agent said BEFORE the cut ("Three research
// agents are now running ... I'll report back"), which read as a live promise under a red
// failure - and, with the excerpt still on the closed row, it STAYED on screen under a caption.
// So a cut-off note is closed by default and shows ONE muted summary line only, "Agent's note,
// written before the run stopped" + the toggle; the quote appears when opened. That summary IS
// the attribution: no second "Your agent's note:" byline (one attribution line, never two). A
// finished run - done, or a failure whose tail is the failure's own words - keeps the byline +
// excerpt shape. ONE disclosure control either way: the summary is the toggle, "Show all / Show
// less" its trailing label, no chevron glyph.
function AgentNote({ text, t, className = '', stopped = false }) {
  const locale = useLocale();
  const foreign = agentNoteIsForeign(text, locale);
  const body = 'text-[11px] text-zinc-500 dark:text-zinc-400';
  const summaryCls = `-my-3.5 -mx-2 block cursor-pointer list-none rounded-lg px-2 py-3.5 ${body} [&::-webkit-details-marker]:hidden`;
  const toggle = (
    <>
      <span className="ml-1 font-bold text-brand group-open:hidden dark:text-brand-light">{t('radar.agent.job.note.more')}</span>
      <span className="ml-1 hidden font-bold text-brand group-open:inline dark:text-brand-light">{t('radar.agent.job.note.less')}</span>
    </>
  );
  if (stopped) {
    return (
      <div className={`min-w-0 ${className}`}>
        <details className="group min-w-0" data-radar-note-stopped="">
          <summary className={summaryCls}>
            <p className="min-w-0 break-words italic">
              {t(foreign ? 'radar.agent.job.note.beforeStop.foreign' : 'radar.agent.job.note.beforeStop')}
              {toggle}
            </p>
          </summary>
          <p className={`${body} mt-1 whitespace-pre-wrap break-words`}>{text}</p>
        </details>
      </div>
    );
  }
  const byline = t(foreign ? 'radar.agent.job.note.foreign' : 'radar.agent.job.note');
  const { excerpt, truncated } = agentNoteExcerpt(text);
  if (!truncated) {
    return (
      <div className={`min-w-0 ${className}`}>
        <p className={`${body} min-w-0 break-words`}>
          <span className="font-semibold">{byline}:</span>{' '}{text}
        </p>
      </div>
    );
  }
  return (
    <div className={`min-w-0 ${className}`}>
      <details className="group min-w-0">
        {/* J4: the summary is the one toggle - padded to a 44px tap area, the negative margin
            hands the space back so the row does not grow. */}
        <summary className={summaryCls}>
          <p className="min-w-0 break-words">
            <span className="font-semibold">{byline}:</span>{' '}
            <span className="group-open:hidden">{excerpt}</span>
            {toggle}
          </p>
        </summary>
        <p className={`${body} mt-1 whitespace-pre-wrap break-words`}>{text}</p>
      </details>
    </div>
  );
}

// J1 (fresh-eyes 2026-09-04): the run-outcome reasons lib/writes.mjs stamps onto every
// agent-only lane (capabilities search:false) a job did not finish. Shared by the degrade card
// (which collapses such rows into one line per reason, H1) and the job row (which OWNS the
// newest job's own group, so one failed run is never narrated twice).
const JOB_OWNED_LANE_REASONS = ['timeout', 'sleep', 'partial_timeout', 'agent_error', 'exit', 'limit', 'stopped', 'spawn_failed'];
// K2: the reasons under which the run was CUT OFF from outside - the agent's tail then predates
// the stop (a plan, a promise) and gets the "written before the run stopped" disclosure. Every
// other failure's tail IS the failure detail ("weekly limit - resets 5am", "Not logged in"),
// which must stay readable on the row, under the byline.
const CUT_OFF_REASONS = ['timeout', 'sleep', 'partial_timeout', 'stopped'];
// K1: the retry names the lanes it will rescan; at five or more, the first three + "and N more".
const RETRY_NAMED_LANES = 3;
function retryLaneList(names, t) {
  if (names.length <= RETRY_NAMED_LANES + 1) return names.join(', ');
  return t('radar.agent.job.retry.more', { lanes: names.slice(0, RETRY_NAMED_LANES).join(', '), n: names.length - RETRY_NAMED_LANES });
}

// J4: the ONE inline action for a row-level move (the job row's retry / connect, every degrade
// line's rescan / connect, the create-campaign link). One accent token in both themes: text-brand
// on light, the DESIGN.md dark slot (brand-light, #5eead4) on dark - the retry used to keep the
// light seed on a dark ground and read as disabled next to a bright card link. The vertical
// padding buys a 44px tap target (WCAG 2.5.8: 16px line + 2 x 14px); the matching negative margin hands the space back
// to the layout, so no line grows and nothing shifts.
const INLINE_ACTION = 'inline-flex items-center gap-1 rounded-lg -mx-2 -my-3.5 px-2 py-3.5 font-bold text-brand underline-offset-2 hover:underline disabled:opacity-50 disabled:no-underline dark:text-brand-light';

function JobRow({ job, queries = [], onStop, stopping, t, onNavigate, onFind = null, onRetry, retryBusy, laneNames = [] }) {
  // Hooks before the early return (rules of hooks): the disclosure survives the job settling,
  // so a transcript opened mid-run stays open on the finished row.
  const [logOpen, setLogOpen] = useState(false);
  // The transcript reads CHRONOLOGICALLY (a record, not a stack), so the open log pins to
  // its end - the newest entry stays in view as the child works, top-down reading intact.
  const logRef = useRef(null);
  const activityLen = Array.isArray(job?.activity) ? job.activity.length : 0;
  useEffect(() => {
    if (logOpen && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logOpen, activityLen]);
  if (!job) return null;
  const running = job.state === 'running';
  const failed = job.state === 'failed';
  // A promoted partial (Stage 2/4): a done run where some sources did not finish, or a timeout that
  // still ingested signals. It reads as an AMBER caveat + retry, never a red dead-end - the results
  // that landed are real. `retrying` is true only during the auto-retry backoff (Stage 3).
  const partial = job.partial === true;
  // J1: this row OWNS its failed run when Radar.jsx hands it the lanes the run did not finish
  // (the agent-only lanes whose degrade rows carry this job's own reason). The reason line then
  // names the lanes and what survived, and the single retry is labelled with the lane count -
  // the degrade card says nothing about them, so the outcome is narrated exactly once.
  const ownsLanes = !running && (failed || partial) && Array.isArray(laneNames) && laneNames.length > 0 && JOB_OWNED_LANE_REASONS.includes(job.reason);
  const kept = Number.isFinite(job.accepted) && job.accepted > 0 ? t('radar.agent.job.kept', { n: job.accepted }) : t('radar.agent.job.kept.none');
  // K5: "time limit" alone did not say whose limit - the reason line quotes the cap in minutes
  // (AGENT_JOB_CAP_MINUTES, one constant, mirrored from the runner's AGENT_TIMEOUT_MS).
  const reasonText = ownsLanes
    ? `${jobReason(t, `lanes.${job.reason}`, 'radar.agent.job.reason.lanes.agent_error', { platforms: laneNames.join(', '), minutes: AGENT_JOB_CAP_MINUTES })} ${kept}`
    : jobReason(t, job.reason, 'radar.agent.job.reason.failed');
  // K1: the retry names the lanes, never a count ("Retry X, YouTube, LinkedIn, Instagram").
  const retryLabel = ownsLanes
    ? t('radar.agent.job.retry.lanes', { lanes: retryLaneList(laneNames, t) })
    : t('radar.agent.job.retry');
  const cutOff = (failed || partial) && CUT_OFF_REASONS.includes(job.reason);
  const showRetry = !!onRetry && ((failed && ['exit', 'limit', 'timeout', 'sleep', 'partial_timeout', 'agent_error', 'failed', 'spawn_failed', 'declined', 'stale'].includes(job.reason)) || partial || ownsLanes || (job.state === 'done' && job.reason === 'no_results'));
  // The standalone KI-Sichtbarkeit recheck (scope:'geo') reads differently: it researches no
  // sources and ingests no signals, so the source-named phase and the "N gemeldet/verworfen" tally
  // would both be nonsense on it. It gets its own lead, phase, and done line.
  const isGeo = job.scope === 'geo';
  // Spec 42 gave the running job a phase: research -> drafting. Naming it is the answer to
  // "what is it doing?" - and research names the REAL sources the server stamped on the job,
  // because "Researching threads" read as Meta's Threads to the one person it was written for.
  const sourceNames = (job.sources || []).map((id) => (id === 'web' ? t('radar.source.web') : (PLATFORM_META[id]?.label || id)));
  const phaseText = isGeo
    ? t('radar.agent.job.phase.geo')
    : job.phase === 'drafting'
      ? t('radar.agent.job.phase.drafting')
      : sourceNames.length
        ? t('radar.agent.job.phase.research', { sources: sourceNames.join(', ') })
        : t('radar.agent.job.phase.research.generic');
  // The scope, by NAME when one saved search is scanned - "this search" made the operator
  // look up which one themselves (recognition over recall).
  const queryLabel = job.queryId ? (queries.find((q) => q.id === job.queryId)?.label || '').trim() : '';
  const lead = isGeo
    ? t('radar.agent.job.geo')
    // The operator's draft-this-signal tap (scope:'draft-one'): no research, one held draft.
    : job.scope === 'draft-one'
      ? t('radar.agent.job.draftOne')
      : job.queryId
        ? (queryLabel ? t('radar.agent.job.one.named', { name: queryLabel }) : t('radar.agent.job.one'))
        : t('radar.agent.job.all');
  const activity = Array.isArray(job.activity) ? job.activity : [];
  // The live line carries what the child is DOING; the found-tally already lives in the
  // header ("n found so far"). Echoing a per-call "1 finding reported" beside that total
  // read as two numbers disagreeing (fresh-eyes finding), so 'found' events stay in the
  // log only.
  const latest = [...activity].reverse().find((a) => a.kind !== 'found') || null;
  // B11: per-reply draft refusals (below_threshold / fence / copy-lane) tallied onto the row.
  // Defensive by design: rendered only when the engine landed a per-code object of numeric
  // counts. The humanized total leads; the raw codes survive in the tooltip (never bare on
  // the row - humanize-machine-labels).
  const refusals = job.draftRefusals && typeof job.draftRefusals === 'object' && !Array.isArray(job.draftRefusals)
    ? Object.entries(job.draftRefusals).filter(([, n]) => typeof n === 'number' && n > 0)
    : [];
  const refusedTotal = refusals.reduce((sum, [, n]) => sum + n, 0);
  return (
    <section aria-label={t('radar.agent.job.label')} className={`rounded-xl px-3 py-2 text-sm ${INNER_SURFACE}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Bot size={14} className={`shrink-0 ${failed ? 'text-red-500' : partial ? 'text-amber-500' : 'text-brand dark:text-brand-light'}`} aria-hidden="true" />
        <span className="font-semibold text-zinc-600 dark:text-zinc-300">
          {lead}
        </span>
        {/* WHEN, on a settled job - LABELED ("finished ..."), because this clock sits one line
            under "last result ..." (feed.lastScan) and the two legitimately disagree: results
            can arrive from engine scans after the research job ended. A bare time here read
            as the same clock contradicting itself (fresh-eyes finding). */}
        {!running && job.finishedAt ? (
          // "finished 9 days ago" beside a red failure reason said two opposite things about
          // one event (fresh-eyes finding). A failed run is labeled failed; a stopped run
          // still "finished" - the operator ended it, it did not fail on them. K4: the whole-set
          // title is the honest minimum, "Scan", so the row reads "Scan · failed 10 minutes ago".
          <>
            <span className="-mx-1.5 text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
            <span className="text-xs text-zinc-600 dark:text-zinc-400">{t(failed && job.reason !== 'stopped' ? 'radar.agent.job.failedAt' : 'radar.agent.job.finishedAt', { time: fmtRelative(job.finishedAt) })}</span>
          </>
        ) : null}
        {running ? (
          <>
            {/* The phase, in words, + a live elapsed count. */}
            <span className="text-zinc-600 dark:text-zinc-400">{phaseText}</span>
            <span className="text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
            <span className="text-zinc-600 dark:text-zinc-400"><Elapsed startedAt={job.startedAt} t={t} /></span>
            {/* LIVE counts: radar_ingest tallies onto the running job, so research can say what
                it has found SO FAR, and drafting names how many threads were picked. A number
                beats a bar that only promises one. */}
            {job.phase !== 'drafting' && job.accepted > 0 ? (
              <>
                <span className="text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
                <span className="text-zinc-600 dark:text-zinc-400">{t('radar.agent.job.found', { n: job.accepted })}</span>
              </>
            ) : null}
            {job.phase === 'drafting' && job.draftTargets ? (
              <>
                <span className="text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
                <span className="text-zinc-600 dark:text-zinc-400">{t('radar.agent.job.picked', { n: job.draftTargets })}</span>
              </>
            ) : null}
            {/* Stage 3: the auto-retry backoff, so a transient blip does not read as a stall. */}
            {job.retrying ? (
              <>
                <span className="text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
                <span className="text-amber-700 dark:text-amber-400">{t('radar.agent.job.retrying')}</span>
              </>
            ) : null}
            {/* A job spends the operator's subscription. Anything spending money needs a way
                out before the 10-minute timeout. */}
            <button type="button" onClick={onStop} disabled={stopping} className="ml-auto rounded-lg px-2 py-1 text-xs font-semibold text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 disabled:opacity-50 dark:text-zinc-400 dark:ring-white/10 dark:hover:bg-white/5">
              {t('radar.agent.job.stop')}
            </button>
          </>
        ) : null}
        {job.state === 'done' ? (
          // `accepted` is what the ingest accepted, which is NOT the same as rows added to the feed
          // (it counts pre-dedupe). The copy says "reported", not "new". autoPosted (spec C) is
          // appended only when the auto-reply gate actually fired, so nothing posts invisibly. A geo
          // recheck ingested no signals, so it reports "AI visibility checked", not a 0/0/0 tally.
          <span className="text-zinc-600 dark:text-zinc-400">
            {isGeo
              ? t('radar.agent.job.geo.done')
              : t('radar.agent.job.done', { accepted: job.accepted, dropped: job.dropped, deduped: job.deduped })}
            {!isGeo && job.autoPosted ? ` ${t('radar.agent.job.autoPosted', { n: job.autoPosted })}` : ''}
          </span>
        ) : null}
        {/* B11: refusal suffix on the done tally - one quiet number, codes in the tooltip. */}
        {job.state === 'done' && !isGeo && refusedTotal ? (
          <Tip label={refusals.map(([code, n]) => `${code}: ${n}`).join(' · ')}>
            <span className="cursor-help text-zinc-600 dark:text-zinc-400">{t('radar.agent.job.refused', { n: refusedTotal })}</span>
          </Tip>
        ) : null}
        {failed ? (
          <span className="text-red-600 dark:text-red-400">{reasonText}</span>
        ) : null}
        {/* Stage 2/4: the partial caveat rides beside the done tally, in amber and role=status
            (informative, not an alert): the results DID land, some sources just did not finish.
            A settled done row can carry a reason too (A8/B6 `no_results`: the run was clean but
            the child never ingested anything) - that is the same quiet-amber class, never red:
            nothing failed, the operator just needs to know "done, 0" was not a shrug. */}
        {!failed && job.reason && (partial || job.state === 'done') ? (
          <span role="status" className="text-amber-700 dark:text-amber-400">{ownsLanes ? reasonText : jobReason(t, job.reason, partial ? 'radar.agent.job.reason.partial' : null)}</span>
        ) : null}
        {/* B9: research succeeded but drafting was skipped - no active campaign to file replies
            under. Amber caveat plus the one move that fixes it, through the SAME planner seam as
            the inline reply editor's no-campaign link (no dead ends, no new surface). */}
        {!running && job.draftSkipped === 'no_campaign' ? (
          <span role="status" className="text-amber-700 dark:text-amber-400">
            {t('radar.agent.job.draftSkipped.no_campaign')}{' '}
            <button type="button" onClick={() => onNavigate?.('planner')} className={INLINE_ACTION}>
              {t('radar.agent.job.createCampaign')}
            </button>
          </span>
        ) : null}
        {/* THE ACTION SLOT (settled rows), right-aligned: the transcript disclosure as the quiet
            link ("space is earned": its old home was a whole row holding one small button), then
            the row's ONE retry as the house secondary button (K1) - no inline text link at the
            foot of the row. The retry names the lanes it will rescan. min-h-11 keeps the 44px
            tap target (WCAG 2.5.8) the round-1 measure established. A row that owns lanes always
            offers it - even a run you stopped yourself left lanes unfinished, and the degrade
            card no longer offers their rescan. Setup-shaped failures keep the Setup link below
            instead: a retry cannot mint a token. A clean done run that ingested nothing (reason
            no_results) retries too - a rescan or a tweaked search is its whole recovery. */}
        {!running && (activity.length || showRetry) ? (
          <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            {activity.length ? (
              <button
                type="button"
                aria-expanded={logOpen}
                onClick={() => setLogOpen((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-zinc-600 transition hover:bg-zinc-900/5 dark:text-zinc-400 dark:hover:bg-white/5"
              >
                {t('radar.agent.activity.label', { n: activity.length })}
                <ChevronDown size={12} className={`transition ${logOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            ) : null}
            {showRetry ? (
              <button type="button" onClick={onRetry} disabled={retryBusy} className={`${BTN_QUIET} min-h-11`} data-radar-retry="">
                {retryLabel}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {/* THE LOADING BAR: indeterminate on a FIXED track (an LLM research job has no honest
          percentage, so no fabricated aria-valuenow). The layout never jumps; only the fill moves,
          and it holds still under reduced-motion (see .radar-scan-bar in index.css). */}
      {running ? (
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700" role="progressbar" aria-busy="true" aria-label={phaseText}>
          <div className="radar-scan-bar h-full rounded-full text-brand dark:text-brand-light" />
        </div>
      ) : null}
      {/* THE TRANSCRIPT. While the job runs, the latest entry is one live line - what the
          child is doing RIGHT NOW (a search it ran, a page it is reading, findings it
          reported). The full log sits behind one quiet disclosure (progressive disclosure:
          the row stays calm, the depth is one click away) and is KEPT on the settled job,
          so a finished run reads back like a subagent transcript. Fixed layout: the line
          truncates, only its words change - nothing jumps. */}
      {activity.length && (running || logOpen) ? (
        <div className="mt-1.5 min-w-0">
          {running ? (
            <div className="flex items-center gap-2">
              {latest ? (
                <p aria-live="polite" className="min-w-0 flex-1 truncate text-[11px] text-zinc-600 dark:text-zinc-400">
                  {activityText(latest, t)}
                </p>
              ) : null}
              <button
                type="button"
                aria-expanded={logOpen}
                onClick={() => setLogOpen((v) => !v)}
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold text-zinc-600 transition hover:bg-zinc-900/5 dark:text-zinc-400 dark:hover:bg-white/5"
              >
                {t('radar.agent.activity.label', { n: activity.length })}
                <ChevronDown size={12} className={`transition ${logOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {logOpen ? (
            <ol ref={logRef} className="mt-1 max-h-44 space-y-0.5 overflow-y-auto rounded-lg bg-zinc-900/[0.03] px-2 py-1.5 dark:bg-white/5">
              {activity.map((a, i) => {
                const Icon = ACTIVITY_ICON[a.kind] || Bot;
                // A "finding reported" line links to the signal it announced (the server logs
                // the ingest keys). Without one that is still there the line is plain text.
                const jump = a.kind === 'found' && Array.isArray(a.keys) && onFind ? onFind(a.keys) : null;
                return (
                  <li key={`${a.ts}-${i}`} className="flex min-w-0 items-start gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                    <Icon size={11} className="mt-0.5 shrink-0" aria-hidden="true" />
                    {jump ? (
                      <button type="button" onClick={jump} className="min-w-0 flex-1 break-words text-left underline-offset-2 hover:underline">
                        {activityText(a, t)}
                      </button>
                    ) : (
                      <span className="min-w-0 flex-1 break-words">{activityText(a, t)}</span>
                    )}
                    <span className="shrink-0 tabular-nums text-zinc-600 dark:text-zinc-400">
                      {fmtTime(a.ts)}
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : null}
        </div>
      ) : null}
      {/* The agent's own closing line / the failure detail. Load-bearing when it found nothing:
          "done, 0" alone cannot tell an honest empty result from a broken run, and the operator
          just paid for the difference. A real tooltip, never title= (unreachable on touch/keyboard). */}
      {/* The byline rides FAILED tails too: a failure detail is the CLI's own words (often
          English) - quoted under the agent's byline, never presented bare as if it were
          pendpost's voice on a localized surface. On a failed row the reason (above, in the
          header line) stays above the note. */}
      {!running && job.tail ? <AgentNote text={job.tail} t={t} className="mt-1" stopped={cutOff} /> : null}
      {/* A credential failure is the one that has a fix: name it and go there. */}
      {failed && (job.reason === 'no_credential' || job.reason === 'not_installed') ? (
        <p className="mt-1 text-xs">
          <button type="button" onClick={() => onNavigate?.('setup', 'agent')} className={INLINE_ACTION}>
            {t('radar.scan.connectFirst')}
          </button>
        </p>
      ) : null}
    </section>
  );
}

// The query tuner's lines under a search (relevance plan 1e): one per open PROPOSAL (broadening the
// tuner may not apply on its own: Apply / Dismiss) and one per recent AUTO-APPLIED change
// (narrowing it did apply: Undo). What a line says is derived from the change's kind, never a raw
// enum. States: nothing to show renders nothing; a tap shows a spinner on that button and holds
// the line's other button; a refusal stays inline under the line and the change is not applied.
const TUNE_KINDS = ['excludeKeywords', 'minScore', 'disable', 'muteAuthor', 'muteDomain', 'keywords', 'sources', 'hashtags', 'subreddits', 'newQuery'];
function tuneText(item, t) {
  if (!TUNE_KINDS.includes(item.kind)) return null;
  const list = (xs) => (Array.isArray(xs) ? xs : []).map((v) => (item.kind === 'sources' ? sourceLabel(t, v) : v)).join(', ');
  return t(`radar.tune.kind.${item.kind}`, {
    values: list(item.added || item.add),
    value: item.after ?? item.value ?? '',
    label: item.query?.label || '',
  });
}
function TuneLine({ item, mode, onAction, t }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const text = tuneText(item, t);
  if (!text) return null;
  const run = async (action) => {
    setBusy(action);
    setError(null);
    try {
      await onAction(action, item.id);
    } catch (err) {
      setError(errReason(err, t, 'radar.tune.error'));
    } finally { setBusy(null); }
  };
  const spin = (action) => (busy === action ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null);
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
      <Bot size={12} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
      <span className="text-zinc-500 dark:text-zinc-400">{t(mode === 'proposal' ? 'radar.tune.proposal' : 'radar.tune.tuned')}</span>
      <span className="min-w-0 break-words">{text}</span>
      {mode === 'proposal' ? (
        <>
          <button type="button" disabled={Boolean(busy)} onClick={() => run('apply')} className={`${BTN_QUIET} ${TAP_TARGET}`}>{spin('apply')}{t('radar.tune.apply')}</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => run('dismiss')} className={`${BTN_GHOST} ${TAP_TARGET}`}>{spin('dismiss')}{t('radar.tune.dismiss')}</button>
        </>
      ) : (
        <button type="button" disabled={Boolean(busy)} onClick={() => run('undo')} className={`${BTN_GHOST} ${TAP_TARGET}`}>{spin('undo')}{t('radar.done.undo')}</button>
      )}
      {error ? <div className="basis-full"><ActionError error={error} /></div> : null}
    </li>
  );
}

// The "By search" lens (owner ask: "a lot of results are low quality - let me see which query
// found them"). Instead of a flat feed, ONE row per saved search, most-signals-first, so a
// junk-producing query is obvious by its volume. Each row closes the loop: TUNE it in Settings, or DISMISS all of them at once (watched are never swept). This
// turns "hide bad rows one by one" into "fix the source of the noise".
// Relevance plan 1d/1e: the count line also carries the search's precision (since Radar 2.0 step 1:
// the share of the finds the owner rated that they acted on, from the server's per-search
// counters; unrated finds count neither way), and under it sit
// the tuner's lines for that search (TuneLine). No new screen: the loop lives where the noise is read.
export function QueryQualityList({ groups, onTune, onDismissAll, onTuneAction, clearing, t }) {
  if (!groups.length) return <p className="px-1 py-3 text-xs text-zinc-500 dark:text-zinc-400">{t('radar.byQuery.empty')}</p>;
  return (
    <ol className="space-y-2">
      {groups.map((g) => {
        const clearable = g.signals.filter((s) => s.watched !== true).length;
        // Radar 2.0 step 1: only the owner's actions count, the same rule as the server's
        // queryPrecision (lib/radar-tuner.mjs). Acted = done + replied; rated adds not relevant +
        // skipped; an unrated find counts neither way.
        const n = (k) => Math.max(0, Number(g.stats?.[k]) || 0);
        const acted = n('done') + n('replied');
        const rated = acted + n('less') + n('skipped');
        const precision = rated ? Math.round((acted / rated) * 100) : null;
        const proposals = onTuneAction ? (g.proposals || []) : [];
        const tuned = onTuneAction ? (g.tuned || []) : [];
        return (
          <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl p-3 ring-1 ring-zinc-900/5 transition hover:bg-zinc-900/[0.02] dark:ring-white/10 dark:hover:bg-white/[0.03]">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <Search size={13} className="shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
                <span className="truncate text-sm font-bold">{g.label}</span>
              </div>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {t('radar.byQuery.count', { n: g.signals.length })}
                {precision != null ? (
                  <>
                    <span aria-hidden="true"> · </span>
                    <Tip label={t('radar.byQuery.precision.tip', { acted, rated })}>
                      <span tabIndex={0} className="cursor-help rounded">{t('radar.byQuery.precision', { p: precision })}</span>
                    </Tip>
                  </>
                ) : null}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {g.tunable ? <button type="button" onClick={() => onTune(g.id)} className={`${BTN_GHOST} ${TAP_TARGET}`}>{t('radar.byQuery.tune')}</button> : null}
              {clearable ? (
                <button type="button" disabled={clearing} onClick={() => onDismissAll(g.signals)} className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-zinc-500 transition hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-red-300 ${TAP_TARGET}`}>
                  <Trash2 size={12} aria-hidden="true" />{t('radar.byQuery.dismissAll', { n: clearable })}
                </button>
              ) : null}
            </div>
            {proposals.length || tuned.length ? (
              <ul className="basis-full space-y-1" aria-label={t('radar.tune.label', { label: g.label })}>
                {proposals.map((p) => <TuneLine key={p.id} item={p} mode="proposal" onAction={onTuneAction} t={t} />)}
                {tuned.map((e) => <TuneLine key={e.id} item={e} mode="tuned" onAction={onTuneAction} t={t} />)}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

// ---- S5: what "Respond for me" did or will do with this signal (spec 50 §4) --------------
// The closed vocabularies the screen may render. A kind or a reason outside them is NEVER
// printed raw: kinds fall away, an unknown skip reason degrades to "no reason given". The
// enum names in the store are internal words and stay there.
const ENGAGE_KINDS = ['reply', 'like', 'upvote', 'follow', 'repost', 'dm', 'post', 'undo'];
const ENGAGE_SKIP_REASONS = ['outrage', 'promo_spam', 'already_answered', 'target_gone', 'community_rule', 'unrelated', 'below_threshold', 'owner'];
const kindWords = (kinds, t) => (Array.isArray(kinds) ? kinds : []).filter((k) => ENGAGE_KINDS.includes(k)).map((k) => t(`radar.engage.kind.${k}`));
const skipWord = (reason, t) => t(`radar.engage.skipReason.${ENGAGE_SKIP_REASONS.includes(reason) ? reason : 'unknown'}`);
const clock = (iso) => { try { return iso ? fmtTime(iso) : ''; } catch { return ''; } };

// One row's engage state, resolved to ONE line of visible text plus the facts that belong in
// the focus-reachable detail. Every waiting reason, every outcome and every skip has its own
// words (the canon check's "state legibility" finding); nothing here is hover-only and
// nothing is carried by colour alone - each state ships an icon AND a word.
function engageStateOf(signal, t) {
  const e = signal.engage || null;
  const decision = signal.decision || null;
  const platform = signalLabel(t, signal);
  // A skip decision never becomes an action row, so the decision itself carries the state.
  if (!e) {
    if (decision && decision.kind === 'skip') {
      return decision.reason === 'owner'
        ? { Icon: CircleSlash, text: t('radar.signal.engage.skipped.byYou'), detail: [] }
        : { Icon: CircleSlash, text: t('radar.signal.engage.skipped', { reason: skipWord(decision.reason, t) }), detail: [], communityRule: decision.reason === 'community_rule' };
    }
    return null;
  }
  const kinds = kindWords(e.kinds, t);
  const detail = [];
  if (kinds.length) detail.push(t('radar.signal.engage.detail.kinds', { kinds: kinds.join(', ') }));
  if (e.releaseAt) detail.push(t('radar.signal.engage.detail.releaseAt', { time: clock(e.releaseAt) }));
  if (Number.isFinite(Number(e.rung)) && Number(e.rung) > 1) {
    detail.push(t('radar.signal.engage.detail.tried', { what: t('radar.signal.engage.detail.attempts', { n: e.rung }) }));
  }

  if (e.waitingOn) {
    const time = clock(e.releaseAt);
    const byReason = {
      cap: () => t('radar.signal.engage.waiting.cap', { time }),
      hours: () => t('radar.signal.engage.waiting.hours', { time }),
      catchup: () => t('radar.signal.engage.waiting.catchup', { time }),
      chrome: () => t('radar.signal.engage.waiting.chrome'),
      lane: () => t('radar.signal.engage.waiting.lane'),
      lanePaused: () => t('radar.signal.engage.waiting.lanePaused', { time }),
      paused: () => t('radar.signal.engage.waiting.paused'),
    };
    if (byReason[e.waitingOn]) {
      return { Icon: e.waitingOn === 'paused' ? Pause : Clock, text: byReason[e.waitingOn](), detail };
    }
  }
  switch (e.status) {
    case 'releasing':
      return { Icon: Loader2, spin: true, text: t('radar.signal.engage.postingNow'), detail };
    case 'posting_soon': {
      const min = e.graceUntil ? Math.max(0, Math.round((Date.parse(e.graceUntil) - Date.now()) / 60000)) : 0;
      return { Icon: Clock, text: t('radar.signal.engage.postingSoon', { min }), detail };
    }
    case 'done': {
      const extra = kinds.filter((_, i) => (e.kinds || [])[i] !== 'reply');
      return {
        Icon: Check,
        text: t('radar.signal.engage.done', { time: clock(e.doneAt || e.releaseAt) }),
        extra: extra.length ? t('radar.signal.engage.done.extra', { kinds: extra.join(', ') }) : null,
        href: e.result?.permalink || null,
        detail: [...detail, t('radar.signal.engage.detail.done', { time: clock(e.doneAt || e.releaseAt) })],
      };
    }
    case 'dry_run':
      // D19: a browser row is only "would have replied" when the post box was actually
      // reached. Anything else says what really happened - a hollow mark, never a claim.
      return {
        Icon: CircleDashed,
        text: e.result?.composerFound === false
          ? t('radar.signal.engage.dryRun.noComposer', { platform })
          : t('radar.signal.engage.dryRun'),
        detail: [...detail, t('radar.signal.engage.detail.dryRun')],
      };
    case 'skipped':
      return e.reason === 'owner' || decision?.reason === 'owner'
        ? { Icon: CircleSlash, text: t('radar.signal.engage.skipped.byYou'), detail }
        : {
          Icon: CircleSlash,
          text: t('radar.signal.engage.skipped', { reason: skipWord(e.reason || decision?.reason, t) }),
          detail,
          communityRule: (e.reason || decision?.reason) === 'community_rule',
        };
    case 'cancelled':
      return { Icon: Ban, text: t('radar.signal.engage.cancelled'), detail };
    case 'undone':
      return { Icon: Undo2, text: t('radar.signal.engage.undone', { time: clock(e.undoneAt || e.releaseAt) }), detail };
    case 'failed':
      return { Icon: AlertTriangle, text: t('radar.signal.engage.handed', { platform }), href: e.askUrl || null, detail };
    case 'queued':
    default:
      return { Icon: Clock, text: t('radar.signal.engage.queued', { kinds: kinds.join(', '), time: clock(e.releaseAt) }), detail };
  }
}

// ONE state per card (R3, round 10): the row's status slot shows a single chip, and the latest
// action wins. Before, a card could stack "Übersprungen · zu wenig Wert" beside "Freigegeben,
// geht raus": a verdict the scan made beside the step the owner took afterwards. Precedence,
// first match wins:
//   1. drafting      - the agent is writing this reply right now (a live job)
//   2. draftFailed   - the newest draft attempt failed, with its retry
//   3. engage, in flight (queued, waiting, posting soon, posting now) - "Respond for me" is
//      acting on the thread right now, newer than anything already on it
//   4. authorReplied - the author answered us back (newer than our own reply)
//   5. engage, acted (done, dry run) - "Respond for me" answered
//   6. replied       - our reply is posted
//   7. approved      - our draft is cleared and goes out
//   8. engage, settled without acting (skipped, cancelled, undone, handed back) or a skip
//      decision - a verdict, so any owner action above outranks it
//   9. willAutoPost  - a heads-up about what may happen, never an event yet
// An engage state that loses (a skip verdict under an approved draft) is returned as
// `superseded`: its words move into the row's reason glyph tooltip, so nothing is lost.
// Pure: every input is plain data, which keeps the precedence unit-testable.
const ENGAGE_IN_FLIGHT = ['queued', 'posting_soon', 'releasing'];
const ENGAGE_ACTED = ['done', 'dry_run'];
export function cardStateOf({ signal, replied = null, draftApproved = false, draftingNow = false, draftFailed = false, willAutoPost = false, t }) {
  const engage = engageStateOf(signal, t);
  const status = signal.engage?.status || null;
  const engageTier = !engage ? null
    : signal.engage && (signal.engage.waitingOn || ENGAGE_IN_FLIGHT.includes(status) || !status) ? 'inFlight'
      : ENGAGE_ACTED.includes(status) ? 'acted'
        : 'settled';
  const pick = (kind) => ({ kind, engage: kind === 'engage' ? engage : null, superseded: kind === 'engage' ? null : engage });
  if (draftingNow) return pick('drafting');
  if (draftFailed) return pick('draftFailed');
  if (engageTier === 'inFlight') return pick('engage');
  if (signal.authorReplied) return pick('authorReplied');
  if (engageTier === 'acted') return pick('engage');
  if (replied) return pick('replied');
  if (draftApproved) return pick('approved');
  if (engage) return pick('engage');
  if (willAutoPost) return pick('willAutoPost');
  return pick(null);
}

// The status itself: icon + words, with the facts one focus away. aria-describedby points at
// a visually hidden node so the detail reaches a keyboard and a screen reader, not only a
// mouse; the same text rides the house Tip for pointer users.
function EngageStatus({ signal, t, onRecheckRules, recheckBusy, recheckNote = '' }) {
  const state = engageStateOf(signal, t);
  if (!state) return null;
  const { Icon } = state;
  const id = `engage-detail-${encodeURIComponent(`${signal.source} ${signal.externalId}`)}`;
  const detailText = (state.detail || []).join(' · ');
  const body = (
    <span
      tabIndex={0}
      aria-describedby={detailText ? id : undefined}
      className="inline-flex items-center gap-1 rounded-full text-[11px] text-zinc-600 dark:text-zinc-300"
    >
      <Icon size={11} aria-hidden="true" className={state.spin ? 'animate-spin' : undefined} />
      {state.text}
      {state.href ? <ExternalLink size={10} aria-hidden="true" /> : null}
    </span>
  );
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Tip label={detailText || undefined}>
        {state.href
          ? <a href={state.href} target="_blank" rel="noreferrer" aria-describedby={detailText ? id : undefined} className="inline-flex items-center gap-1 rounded-full text-[11px] text-zinc-600 underline-offset-2 hover:underline dark:text-zinc-300">
            <Icon size={11} aria-hidden="true" />{state.text}<ExternalLink size={10} aria-hidden="true" />
          </a>
          : body}
      </Tip>
      {detailText ? <span id={id} className="sr-only">{detailText}</span> : null}
      {state.extra ? <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{state.extra}</span> : null}
      {state.communityRule && onRecheckRules ? (
        // No dead end: a cached "this community bans automation" rule can be re-checked.
        <button type="button" onClick={onRecheckRules} disabled={recheckBusy} aria-busy={recheckBusy || undefined} className={`${BTN_GHOST} ${TAP_TARGET} inline-flex items-center gap-1`}>
          {recheckBusy ? <Loader2 size={11} className="motion-safe:animate-spin" aria-hidden="true" /> : null}
          {t('radar.signal.engage.checkRules')}
        </button>
      ) : null}
      {state.communityRule && recheckNote ? <span role="status" className="text-[11px] text-zinc-500 dark:text-zinc-400">{recheckNote}</span> : null}
    </span>
  );
}

// Which saved search surfaced a signal. A saved query opens a small popover (the existing ui
// Popover) with its label, keywords and the two things the owner does about a junk-producing
// search: edit it (deep link to its editor in Settings) or delete it. An orphan (the search was
// deleted) or a foreign project's signal in the all-projects view stays the quiet static chip.
function QueryChip({ id, label, query, onEdit, onDelete, t }) {
  const chip = (
    <>
      <Search size={11} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </>
  );
  if (!query || !onEdit || !onDelete) {
    return (
      <Tip label={t('radar.signal.query.tip', { query: label })}>
        <span className="inline-flex max-w-[10rem] cursor-help items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">{chip}</span>
      </Tip>
    );
  }
  const keywords = Array.isArray(query.keywords) ? query.keywords.filter(Boolean) : [];
  return (
    <Popover>
      <PopoverTrigger asChild>
        {/* The interactive chip reads as a control, not as meta text: the BTN_QUIET hairline
            ring + hover wash (the house "this does something" affordance), at meta density so
            the row does not grow. TAP_TARGET carries the 44px hit area invisibly. */}
        <button type="button" aria-label={t('radar.signal.query.tip', { query: label })} className={`inline-flex max-w-[10rem] items-center gap-1 rounded-lg px-1.5 py-0.5 text-xs text-zinc-600 ring-1 ring-zinc-900/10 transition hover:bg-zinc-900/5 hover:text-zinc-800 dark:text-zinc-300 dark:ring-white/10 dark:hover:bg-white/5 dark:hover:text-zinc-100 ${TAP_TARGET}`}>
          {chip}
        </button>
      </PopoverTrigger>
      {/* Clicks inside the portal still bubble through React to the row, whose click toggles the
          card; stop them here so reading the popover never expands the card underneath. */}
      <PopoverContent align="start" className="w-64 space-y-2 p-3" aria-label={t('radar.signal.query.tip', { query: label })} onClick={(e) => e.stopPropagation()}>
        <p className="text-sm font-semibold">{query.label || id}</p>
        {keywords.length ? (
          <p className="text-xs text-zinc-600 dark:text-zinc-300">{keywords.join(', ')}</p>
        ) : (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('radar.signal.query.noKeywords')}</p>
        )}
        <div className="flex items-center gap-2 pt-1">
          <PopoverClose asChild>
            <button type="button" onClick={() => onEdit(id)} className={`${BTN_QUIET} ${TAP_TARGET}`}>
              <Pencil size={13} aria-hidden="true" />{t('radar.signal.query.edit')}
            </button>
          </PopoverClose>
          <PopoverClose asChild>
            <button type="button" onClick={() => onDelete(id)} className={`${BTN_QUIET} ${TAP_TARGET}`}>
              <Trash2 size={13} aria-hidden="true" />{t('radar.signal.query.delete')}
            </button>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// One scored signal, rebuilt (redesign 2026-07-16) into THREE legible zones over an action bar
// with exactly ONE primary. The old card stacked ~10 header chips + two lookalike paragraphs
// (the agent's reasoning and the original post, near-identical grey) over three flat text
// buttons - the owner's word was "chaotic". Now:
//   ZONE 1 META   - who / where / when + one score chip + one status pill (author is plain text;
//                   the thread URL lives once, as the Open pill below).
//   ZONE 2 QUOTE  - the original post as a blockquote: unmistakably the thing we react to.
//   ZONE 3 REPLY  - the scan's drafted reply, collapsed to a preview (expand for the full text +
//                   the agent's WHY). Absent when there is no draft.
// The action bar resolves one PRIMARY by state: Approve & post (a pending draft) / Draft reply
// (reply-capable, nothing drafted) / Open on {platform} (replied, already-cleared, or surface-
// only). Colour is spent only on status, each status carries its own word + icon (WCAG 1.4.1).
// The intent-tag vocabulary the fact row can humanize (lib/radar.mjs spec 32 §4); an
// unknown tag renders nothing rather than a raw enum (canon: humanize machine labels).
const SIGNAL_TAGS = ['buying-question', 'alternative-seeking', 'competitor-mention', 'pain-described'];
function SignalRow({ signal, accounts, watched, replyIncapable, copyCapable, isKarma = false, isPostIdea = false, isMention = false, campaigns, radarReplies, draftMinScore = 30, queryLabel, queryOf, onDeleteQuery, onQueueReply, onApproveDraft, onDismiss, onLess, onMore, onWatch, accountWatched = null, onWatchAccount = null, onNavigate, onNewPost, onOpenPost, onDraftNow, draftingNow = false, draftFailed = false, agentBusy = false, agentReady = false, t }) {
  const src = signalMeta(signal);
  const SrcIcon = src.Icon;
  const [replyOpen, setReplyOpen] = useState(false);
  // The card's OVERVIEW state (the owner: "click on an item and see everything"). Collapsed, the
  // quote clamps to three lines; expanded, the full quote + the full draft + every action is on
  // one card - never a separate screen or modal (canon: reuse the surface).
  const [expanded, setExpanded] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [campaign, setCampaign] = useState((campaigns && campaigns[0] && campaigns[0].id) || '');
  const [queuing, setQueuing] = useState(false);
  const [approving, setApproving] = useState(false);
  // The approval THIS session's queue-reply landed on (optimistic), until the feed refetches and
  // signal.draft carries the server truth. Never assume 'pending': an owner with auto-reply on
  // for this lane gets 'approved' back, and hard-coding "waiting for you" over that would be a UI
  // lying about an autonomous action.
  const [queuedAs, setQueuedAs] = useState(null);
  const [replyError, setReplyError] = useState(null);
  const [showDraft, setShowDraft] = useState(false); // the suggested-reply block: collapsed by default
  // Spec 50 row 11: Undo deletes something that is already public, so the row asks first,
  // in place - "Delete this reply on X? [Delete] [Keep]" - before any reverse action runs.
  const [undoOpen, setUndoOpen] = useState(false);
  const [engageBusy, setEngageBusy] = useState(false);
  const [engageError, setEngageError] = useState(null);
  const queryClient = useQueryClient();
  // "Check rules again" drops the cached community rule; the skipped row itself only changes on
  // the next scan, so the click says what it did (held for the minimum busy time), and a repeat,
  // also a repeated identical failure, is dated by useRecheck.
  const rulesCheck = useRecheck();
  const [rulesCheckedAt, setRulesCheckedAt] = useState(null);
  const recheckRules = async () => {
    setEngageError(null);
    setRulesCheckedAt(null);
    const out = await rulesCheck.run(async () => {
      try {
        await engageCommunityRecheck(signal.source, signal.community);
        queryClient.invalidateQueries({ queryKey: ['radar'] });
        queryClient.invalidateQueries({ queryKey: ['engage'] });
        return { key: 'cleared' };
      } catch (err) {
        return { error: errReason(err, t, 'radar.signal.engage.checkRules.error'), key: `error:${err?.message || ''}` };
      }
    });
    if (out.error) setEngageError({ ...out.error, rules: true });
    else setRulesCheckedAt(new Date().toISOString());
  };
  // R11: when set, the inline editor is a ROUND-2 reply threaded under the author's follow-up
  // comment (this id), not a fresh root reply. Null = the ordinary "Draft reply" path.
  const [threadTo, setThreadTo] = useState(null);
  const replyLint = useLint(draftText, signal.source);

  // S3(b) joins the signal's own reply-post back onto it: a POSTED reply -> `replied`
  // {url, via, postId, campaign} (the loop closed - url is the ANSWER's own permalink or
  // null when nothing is provable, never the signal thread; via = published|external|manual
  // says what the state can prove), an OPEN drafted reply -> signal.draft {text, approval,
  // postId, campaign}. repliedUrl is the server's deprecated alias, kept as a fallback only.
  const replied = signal.replied || (signal.repliedUrl ? { url: signal.repliedUrl, via: 'external', postId: null, campaign: null } : null);
  const repliedUrl = replied?.url || null;
  // Spec 44: the author of the thread we replied into answered us back -> authorReplied
  // {author, text, permalink, ts}. The payoff state - it SUPERSEDES the muted "Replied" chip.
  const authorReplied = signal.authorReplied || null;
  const draft = signal.draft || null;
  // The copy-path draft ({ mode:'copy' }, hackernews): same suggested-reply block, but the move
  // is copy + open, and there is no approval state because there is no post.
  const copyDraft = draft && draft.mode === 'copy' ? draft : null;
  const draftPending = (!copyDraft && draft && draft.approval === 'pending') || (!draft && queuedAs === 'pending');
  const draftApproved = (!copyDraft && draft && draft.approval === 'approved') || (!draft && queuedAs === 'approved');
  const hasDraft = draftPending || draftApproved || Boolean(copyDraft);
  const draftBody = draft?.text || '';
  // R11 "reply to their reply": once the author answered, their comment id (captured server-side
  // on authorReplied.commentId) becomes the next reply's target. Only on a reply-capable lane
  // that actually threaded an id back - otherwise the badge just links out (no broken target).
  const canReplyToReply = Boolean(authorReplied && authorReplied.commentId && !replyIncapable && !copyDraft);
  // Open the inline editor as a round-2 reply (threaded) or a fresh root reply.
  const openReply = (parent = null) => { setThreadTo(parent); setReplyOpen((v) => (parent ? true : !v)); };

  const submitReply = async () => {
    if (!draftText.trim() || !campaign) return;
    setQueuing(true);
    setReplyError(null);
    try {
      // parentExternalId threads this turn UNDER the author's follow-up; null = a root reply.
      setQueuedAs(await onQueueReply(signal, { campaign, text: draftText.trim(), parentExternalId: threadTo || undefined }));
      setReplyOpen(false);
      setThreadTo(null);
    } catch (err) {
      // Map the KNOWN refusal by its stable code, never by matching English prose
      // (F3): below_threshold is the drafting gate - both numbers are already on
      // the client (the signal's own agent score + the owner's drafting.minScore),
      // so the localized template states them. Everything else is the plain reply
      // sentence, the server message behind the "?".
      setReplyError(err?.code === 'below_threshold'
        ? plainAlert(t('radar.reply.belowThreshold', { score: signal.intentScore, min: draftMinScore }))
        : errAlert(err, t, 'radar.reply.error'));
    } finally {
      setQueuing(false);
    }
  };
  const approveDraft = async () => {
    if (!draft) return;
    setApproving(true);
    try { await onApproveDraft(draft, signal); } catch (err) { setReplyError(errAlert(err, t, 'radar.reply.error')); }
    finally { setApproving(false); }
  };
  // Issue 7 step 2/4: the willAutoPost badge and the failed-draft retry link both funnel through
  // here so their refusal renders in THIS card's own replyError slot, humanized by code (never
  // raw prose) - never the page-level banner, which is reserved for page-level failures.
  const runDraftNow = async () => {
    if (!onDraftNow) return;
    setReplyError(null);
    try { await onDraftNow(signal); } catch (err) { setReplyError(errAlert(err, t, 'radar.error.save')); }
  };

  // Exactly one PRIMARY, resolved by state (canon #4): a pending draft -> Approve & post; nothing
  // drafted on a reply-capable source -> Draft reply; otherwise (replied / already-cleared /
  // surface-only) opening the thread IS the move.
  const primaryIsApprove = draftPending;
  // Spec 50 S5: what "Respond for me" is doing with this row. Read HERE rather than beside its
  // controls further down, because the primary-action resolution just below depends on it.
  const engageRow = signal.engage || null;
  // Spec 50 P5a coherence fix. "Respond for me" OWNS this row the moment it has a live engage
  // state: it drafted, queued, posted or is about to post the answer itself. Offering "Draft
  // reply" beside that would be two hands on the same thread, and the copy-by-hand hint below
  // ("reply by hand, drafts land here as copy text") would be flatly untrue - the whole point
  // of the feature is that the owner does not do that any more. Only the three states where
  // the policy GAVE UP - it failed, the owner cancelled it, or an undo reversed it - hand the
  // row back, and those are exactly the states where a human move is the right offer again.
  const engageHandles = Boolean(engageRow) && !['failed', 'cancelled', 'undone'].includes(engageRow.status);
  // `replied`, not `repliedUrl`: an answered signal whose reply has no provable link (a
  // manual mark) must still never re-offer "Draft reply" as if it were unanswered.
  const primaryIsDraft = !hasDraft && !replied && !replyIncapable && !engageHandles;
  const primaryIsOpen = !primaryIsApprove && !primaryIsDraft;

  // Expanding the card is "show me everything": the draft opens with it, and collapsing
  // re-collapses the draft so the collapsed card stays the calm three-zone preview.
  const toggleExpanded = () => {
    setExpanded((v) => {
      setShowDraft(!v);
      return !v;
    });
  };
  // The "answer this with a post of ours" seed: the thread's first line, quoted, plus the link.
  // A plain caption pre-fill for the composer - nothing is created until the operator saves.
  const asPostSeed = () => {
    const line = String(signal.text || '').split('\n')[0].trim().slice(0, 200);
    return [line ? `"${line}"` : '', signal.url || ''].filter(Boolean).join('\n\n');
  };

  // Spec C: the PRE-FIRE marker. An un-drafted signal that already clears the owner's auto-reply
  // threshold (agent-scored, at/above minScore, on an enabled lane) is ELIGIBLE to auto-post once
  // drafted - say so BEFORE it fires, not only after, so an outbound reply is never a surprise.
  // It is a BUTTON now, not a prophecy: tapping it drafts the reply for THIS signal immediately,
  // held pending for review (no auto-approve), so "see the answer before it goes out" is one tap.
  // Suppressed once the agent examined the thread and declined to reply (signal.agentDeclined) -
  // a badge promising an auto-post the agent already refused was a live contradiction.
  const willAutoPost = primaryIsDraft
    && radarReplies?.enabled === true
    && Array.isArray(radarReplies?.lanes) && radarReplies.lanes.includes(signal.source)
    && signal.scoredBy === 'agent'
    && !signal.agentDeclined
    && Number.isFinite(radarReplies?.minScore)
    && Number(signal.intentScore) >= radarReplies.minScore;
  // UX issue 10: the split status pill (zone 1) and its paired "Jetzt entwerfen" action (the
  // action bar) must appear and disappear TOGETHER - both only when willAutoPost is the header's
  // actual state, i.e. neither the busy spinner nor the failed-draft outcome already owns that
  // slot (they are mutually exclusive branches of the same ternary below). Without this, a
  // failed-draft card would show BOTH "Nochmal versuchen" and "Jetzt entwerfen" - two controls
  // for the same retry.
  // R3: the ONE status the card shows (cardStateOf, above: the latest action wins). The paired
  // action follows the resolved state, so a skip verdict that outranks the heads-up hides both.
  const cardState = cardStateOf({ signal, replied, draftApproved, draftingNow, draftFailed, willAutoPost, t });
  const showAutoPostAction = cardState.kind === 'willAutoPost';
  // The agent's WHY (no draft to carry it) and any engage verdict a later action outranked share
  // the one reason glyph, so the verdict's words stay a hover away instead of a second chip.
  const whyLines = [
    signal.reason && !hasDraft ? t('radar.signal.reason.tip', { reason: signal.reason }) : null,
    cardState.superseded ? cardState.superseded.text : null,
  ].filter(Boolean);

  // --- Spec 50 S5: the engage row's own controls -------------------------------------
  const engageKind = kindWords(engageRow?.kinds, t)[0] || t('radar.engage.kind.reply');
  const enginePlatform = signalLabel(t, signal);
  const runEngage = async (fn, fallbackKey) => {
    setEngageBusy(true);
    setEngageError(null);
    try {
      await fn();
      queryClient.invalidateQueries({ queryKey: ['radar'] });
      queryClient.invalidateQueries({ queryKey: ['engage'] });
    } catch (err) {
      setEngageError(errReason(err, t, fallbackKey));
    } finally { setEngageBusy(false); }
  };
  const canCancel = Boolean(engageRow?.actionId) && (engageRow.status === 'queued' || engageRow.status === 'posting_soon');
  const canUndo = Boolean(engageRow?.actionId) && engageRow.status === 'done';
  // Never a fake undo: where the platform cannot recall the kind, the row says so and the
  // Delete control is absent (data honesty, spec §13 risk 5).
  const noRecall = engageRow?.result?.recallable === false;
  const engageMenuItems = [
    ...(canCancel ? [{ key: 'engage-cancel', label: t('radar.engage.cancel'), Icon: Ban, run: () => runEngage(() => engageCancel(engageRow.actionId), 'radar.engage.cancel.error') }] : []),
    ...(canUndo ? [{ key: 'engage-undo', label: t('radar.undo.action'), Icon: Undo2, run: () => setUndoOpen(true) }] : []),
    // Steering: "Mehr davon" teaches the next scan to find threads like this one; the row stays.
    ...(onMore ? [{ key: 'feedback-more', label: t('radar.signal.feedback.more'), Icon: ThumbsUp, run: () => onMore(signal) }] : []),
  ];
  // The row's overflow (the shared ui/RowMenu): Watch first, then the engage verbs and "Mehr
  // davon". Both dismiss verbs are first-class row actions (Erledigt and the thumbs-down), so
  // the overflow carries no dismiss.
  const rowMenuItems = [
    { key: 'watch', label: watched ? t('radar.signal.watching') : t('radar.signal.watch'), Icon: Pin, run: () => onWatch(signal) },
    ...engageMenuItems,
  ];
  // One icon-button look for every glyph in the action bar (ui/recipes.js BTN_ICON), with the
  // 44px hit box. Each carries a Tip and an aria-label with the same words.
  const ICON_ACTION = `${BTN_ICON} ${TAP_TARGET}`;

  return (
    // The DOM id is the jump target for the transcript's "finding reported" lines
    // (same `source externalId` key the server logs on the activity entry).
    // The WHOLE card toggles the expansion (owner round 3, point 5): the chevron stays as the
    // keyboard-reachable control with aria-expanded, this is pointer sugar over the full
    // surface. Guards: never on a click that landed on a real control, never on a text
    // selection. Deliberately NOT a <button> - that would nest the card's own controls
    // inside an interactive element (Tier 1 nested-interactive).
    <li
      id={`radar-sig-${encodeURIComponent(`${signal.source} ${signal.externalId}`)}`}
      onClick={(e) => {
        if (e.target.closest('button, a, input, select, textarea, label')) return;
        if (window.getSelection()?.toString()) return;
        toggleExpanded();
      }}
      className={`space-y-2 rounded-xl p-3 ring-1 transition ${watched ? 'bg-brand/5 ring-brand/30' : 'ring-zinc-900/5 hover:bg-zinc-900/[0.02] dark:ring-white/10 dark:hover:bg-white/[0.03]'}`}
    >
      {/* ZONE 1 - META. Author is plain text; the thread link is the Open pill below (one URL,
          one control). Status sits right-aligned, one pill, always a next step. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <SrcIcon size={14} className={src.color} aria-hidden="true" />
        <span className="sr-only">{signalLabel(t, signal)}</span>
        {/* Found since your last visit: the row's brand wash says it (R3 retired the "Frisch"
            chip as a second voice for the same fact). A screen reader gets the word, since the
            wash is colour only. */}
        <span className="text-sm font-bold">{signal.author || t('radar.signal.unknownAuthor')}</span>
        {/* Relationship memory (spec 49 R12): the "Nth exchange" chip beside the signal
            author, keyed on this lane (S2a). An 'unknown'/empty author never keys (S2b). */}
        {signal.author ? <HistoryChip lane={signal.source} handle={signal.author} slot="author" /> : null}
        {/* Watching the ACCOUNT lifts everything it writes. Keeping this one post for later is in the
            menu, under its own word. */}
        {onWatchAccount ? (
          <button type="button" onClick={() => onWatchAccount(signal)} aria-pressed={accountWatched === true} aria-label={t(accountWatched ? 'radar.watch.remove' : 'radar.watch.addOne', { name: signal.author })} className={`${BTN_QUIET} ${TAP_TARGET}`}>
            {accountWatched ? <Check size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
            {t(accountWatched ? 'radar.watch.on' : 'radar.watch.do')}
          </button>
        ) : null}
        {/* All-projects overview: which project this signal belongs to. Stamped by App
            only in that mode (single-client mode never sets clientName, so nothing
            renders). The avatar carries the accent, the name carries the meaning -
            never colour-only - matching the Planner/Freigaben card chip exactly. */}
        {signal.clientName ? (
          <span className={`${PROJECT_CHIP} max-w-[8rem]`}>
            <ClientAvatar client={{ displayName: signal.clientName, accent: signal.accent, logo: null }} size={14} />
            <span className="truncate">{signal.clientName}</span>
          </span>
        ) : null}
        {signalWhere(signal) ? <span className="text-xs text-zinc-500 dark:text-zinc-400">{signalWhere(signal)}</span> : null}
        {/* Karma builder: a warm-up item, pinned with a Sprout pill (icon + word, never colour
            alone) whose hover explains WHY it is here - comment genuinely to warm the account, or,
            for a post idea, submit the drafted non-promo post yourself. Brand tint keeps it chrome,
            distinct from the plain-text "New" word and the amber auto-post warning. */}
        {isKarma ? (
          <Tip label={t(isPostIdea ? 'radar.signal.karma.postIdea.tip' : 'radar.signal.karma.comment.tip')}>
            <span className={`${PILL_BASE} ${PILL_TONES.accent} cursor-help`}>
              <Sprout size={11} aria-hidden="true" />{t(isPostIdea ? 'radar.signal.karma.postIdea' : 'radar.signal.karma')}
            </span>
          </Tip>
        ) : null}
        {/* R9 brand mention: a reputation signal (someone talking ABOUT the brand, not buying
            intent). Same quiet brand-tint pill treatment as the karma Sprout pill (icon + word,
            never colour alone), its hover explaining what it is. Conditional, so it adds no
            permanent chrome on ordinary buying-intent rows. */}
        {isMention ? (
          <Tip label={t('radar.signal.mention.tip')}>
            <span className={`${PILL_BASE} ${PILL_TONES.accent} cursor-help`}>
              <AtSign size={11} aria-hidden="true" />{t('radar.signal.mention')}
            </span>
          </Tip>
        ) : null}
        {/* The post's own age. An undated find (the agent could not determine a date - common
            for quora/web) is KEPT by the lookback fence and says so, rather than rendering an
            empty slot the reader mistakes for "fresh". */}
        {/* D13 (phase 3): ONE clock per row. The second "found {time}" stamp is cut; when
            Radar surfaced a signal stays answerable through the "Found when" filter. */}
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{signal.ts ? fmtRelative(signal.ts) : t('radar.signal.ageUnknown')}</span>
        {/* Which saved search surfaced this (owner ask: "so much low-quality, let me see which
            query found it"). A quiet muted chip on the collapsed row, glyph + the search's LABEL
            (never the raw matchedQuery id); the hover spells it out. This is the per-row twin of
            the "By search" view - the operator can spot a junk-producing query at a glance. */}
        {signal.matchedQuery ? (
          <QueryChip
            id={signal.matchedQuery}
            label={queryLabel ? queryLabel(signal.matchedQuery) : signal.matchedQuery}
            query={queryOf ? queryOf(signal.matchedQuery) : null}
            onEdit={onNavigate ? (id) => onNavigate('settings', `radar:${id}`) : null}
            onDelete={onDeleteQuery || null}
            t={t}
          />
        ) : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {/* ONE status chip (R3): cardState picked it, the latest action winning. */}
          {/* Spec 50 S5: what "Respond for me" did or will do with this signal, as visible
              text in the row's existing status slot - never a hover, never colour alone. */}
          {cardState.kind === 'engage' ? (
            <EngageStatus
              signal={signal}
              t={t}
              recheckBusy={engageBusy || rulesCheck.busy}
              recheckNote={rulesCheckedAt ? (rulesCheck.again || t('radar.signal.engage.checkRules.done', { time: fmtTime(rulesCheckedAt) })) : ''}
              onRecheckRules={signal.community ? recheckRules : null}
            />
          ) : null}
          {cardState.kind === 'drafting' ? (
            // The tap's busy state: the agent is writing this signal's reply right now. The
            // spinner is not colour-only (word + motion), and the finished draft arrives on
            // the card via the running-job poll.
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300" aria-live="polite">
              <Loader2 size={11} className="animate-spin" aria-hidden="true" />{t('radar.signal.draftingNow')}
            </span>
          ) : cardState.kind === 'draftFailed' ? (
            // Issue 7 step 3: the card's own outcome. The badge went quiet before with no trace
            // beyond the JobRow line - this says so, in the card, with the one recovery move.
            <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              {t('radar.signal.draftFailed')}
              <button type="button" onClick={runDraftNow} disabled={agentBusy} className="font-semibold text-brand underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline dark:text-brand-light">
                {t('radar.signal.draftRetry')}
              </button>
            </span>
          ) : cardState.kind === 'willAutoPost' ? (
            // UX issue 10: the heads-up, BEFORE it fires - this clears the auto-reply threshold,
            // so its draft can post without waiting for you. It is now a non-interactive STATUS
            // pill (round-full = state, never an action): amber = attention (an autonomous
            // action can happen). Tapping used to double as the drafting trigger; that action now
            // lives as its own named BTN_QUIET ("Jetzt entwerfen") in the card's action bar below,
            // so a status and a control no longer share one body.
            <Tip label={t('radar.signal.willAutoPost.tip', { score: signal.intentScore, min: radarReplies?.minScore })}>
              <span className={`${PILL_BASE} ${PILL_TONES.attention}`}>
                <Bot size={11} aria-hidden="true" />{t('radar.signal.willAutoPost')}
              </span>
            </Tip>
          ) : null}
          {cardState.kind === 'authorReplied' ? (
            // The payoff: the buyer answered us. This is the one genuinely notable state in the
            // feed, so it earns the loudest treatment (filled success, an arrow that says "go
            // see it") and links straight to their response. It supersedes the muted "Replied".
            // R12: the "Nth exchange" chip rides this follow-up state too (S2a), as a SIBLING of
            // the badge (never nested inside the anchor - Tier 1 nested-interactive).
            <>
              <Tip label={t('radar.signal.authorReplied.tip', { author: authorReplied.author || signal.author })}>
                {/* The allowed exception (UX issue 10): a status pill MAY be a link when its sole
                    behaviour is "open the thing it names" - cursor-pointer + underline-on-hover
                    make that affordance visible instead of implying a plain status word. */}
                <a href={authorReplied.permalink || repliedUrl || signal.url} target="_blank" rel="noreferrer" className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white underline-offset-2 ring-1 ring-emerald-600/40 transition hover:bg-emerald-700 hover:underline dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-400">
                  <MessageSquareReply size={11} aria-hidden="true" />{t('radar.signal.authorReplied')}<ExternalLink size={10} aria-hidden="true" />
                </a>
              </Tip>
              {(authorReplied.author || signal.author) ? <HistoryChip lane={signal.source} handle={authorReplied.author || signal.author} slot="replied" /> : null}
            </>
          ) : cardState.kind === 'replied' ? (
            // Evidence decides the badge, never the claim alone (data honesty):
            //  - a provable link -> "Beantwortet" linking the ANSWER (the old code fell back to
            //    the question's own thread url here, a lie with a green checkmark on it);
            //  - published with no derivable link -> the same emerald word, no href, the tooltip
            //    says why ("Antwort öffnen" in the action bar still opens the reply itself);
            //  - a bare manual mark -> a visibly DIFFERENT muted claim ("Manuell als beantwortet
            //    markiert") plus the add-a-link repair in the action bar.
            replied.url ? (
              // The allowed exception (UX issue 10): opens the ANSWER, nothing else - cursor-
              // pointer + underline-on-hover make the link affordance visible on the pill shape.
              <a href={replied.url} target="_blank" rel="noreferrer" className={`${PILL_BASE} ${PILL_TONES.ok} cursor-pointer underline-offset-2 hover:underline`}>
                <Reply size={11} aria-hidden="true" />{t('radar.reply.posted')}<ExternalLink size={10} aria-hidden="true" />
              </a>
            ) : replied.via === 'manual' ? (
              <Tip label={t('radar.reply.manualMarked.tip')}>
                <span className={`${PILL_BASE} ${PILL_TONES.neutral} cursor-help`}>
                  <Reply size={11} aria-hidden="true" />{t('radar.reply.manualMarked')}
                </span>
              </Tip>
            ) : (
              <Tip label={t('radar.reply.posted.noLink.tip')}>
                <span className={`${PILL_BASE} ${PILL_TONES.ok} cursor-help`}>
                  <Reply size={11} aria-hidden="true" />{t('radar.reply.posted')}
                </span>
              </Tip>
            )
          ) : cardState.kind === 'approved' ? (
            // Cleared by the auto-reply policy and going out - opens THE draft itself
            // (PostDetail) so the operator can still read, edit or catch it; the whole
            // Freigaben queue is the fallback when the draft's address is not at hand (an
            // optimistic row right after queueing). The tooltip says WHEN it fires (fresh-eyes:
            // "cleared to fire" without a when reads as a surprise), and the action bar carries
            // a visible Bearbeiten twin - a status badge must never be the only door.
            // The allowed exception (UX issue 10): this pill's only behaviour is "open the draft",
            // so it stays a button-shaped pill with cursor-pointer + underline-on-hover.
            <Tip label={draft?.scheduledAt ? t('radar.reply.autoApproved.tip', { time: fmtRelative(draft.scheduledAt) }) : t('radar.reply.autoApproved.tip.generic')}>
              <button type="button" onClick={() => (draft?.postId && onOpenPost ? onOpenPost({ campaign: draft.campaign, id: draft.postId }) : onNavigate?.('freigaben'))} className={`${PILL_BASE} ${PILL_TONES.ok} cursor-pointer underline-offset-2 transition hover:underline`}>
                <Check size={11} aria-hidden="true" />{t('radar.reply.autoApproved')}
              </button>
            </Tip>
          ) : null}
          {/* No tier chip (R3): priority is carried by the feed's order, and the exact score and
              who scored it sit in the expanded card's fact row. */}
          {whyLines.length ? (
            // The agent's WHY, folded behind its glyph (the owner: "not important, hide it behind
            // the icon"). With a draft it already lives inside the expanded draft block, so the
            // glyph only carries it when there is no draft to carry it instead. An engage verdict
            // a later action outranked (cardState.superseded) rides here too.
            <Tip label={whyLines.join(' · ')}>
              <span className="inline-flex cursor-help items-center text-zinc-500 dark:text-zinc-400">
                <Bot size={13} aria-hidden="true" />
                <span className="sr-only">{whyLines.join(' · ')}</span>
              </span>
            </Tip>
          ) : null}
          <button
            type="button"
            onClick={toggleExpanded}
            aria-expanded={expanded}
            aria-label={t(expanded ? 'radar.signal.collapse' : 'radar.signal.expand')}
            className={`${BTN_GHOST} px-1 ${TAP_TARGET}`}
          >
            <ChevronDown size={14} className={`transition ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ZONE 2 - THE QUOTED POST: a blockquote, so it can never again be confused with the reply.
          Clamped to three lines until the card is expanded. The card-level click handles the
          expand (its selection guard covers copying quote text); the clamp keeps the pointer
          affordance. */}
      <blockquote className="border-l-2 border-zinc-300 pl-3 dark:border-zinc-600">
        <p className={`whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-200 ${expanded ? '' : 'line-clamp-3 cursor-pointer'}`}>
          {signal.text}
        </p>
      </blockquote>

      {/* THE FACT ROW (owner round 3, point 5): expanding reveals the data the card already
          carries but never showed - which saved search matched, the exact score and who
          scored it, and the humanized intent tags. One muted line, facts only. */}
      {expanded ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          {/* matchedQuery is stored as the query ID; show the saved search's LABEL (the raw
              id survives nowhere on screen - humanize machine labels). */}
          {signal.matchedQuery ? <span>{t('radar.signal.facts.search', { query: queryLabel ? queryLabel(signal.matchedQuery) : signal.matchedQuery })}</span> : null}
          {Number.isFinite(Number(signal.intentScore)) && signal.intentScore !== null ? (
            <span className="tabular-nums">{t(signal.scoredBy === 'agent' ? 'radar.signal.facts.scoreAgent' : 'radar.signal.facts.scoreEngine', { score: signal.intentScore })}</span>
          ) : null}
          {(signal.intentTags || []).filter((tag) => SIGNAL_TAGS.includes(tag)).map((tag) => (
            <span key={tag} className="rounded-full bg-zinc-500/10 px-1.5 py-0.5 text-[10px]">{t(`radar.signal.tag.${tag}`)}</span>
          ))}
        </p>
      ) : null}

      {/* ZONE 3 - THE SUGGESTED REPLY. The scan already drafted one; show it here (it used to live
          only in Freigaben). Collapsed to a preview so a feed of 15-20 rows is not a wall of draft
          blocks; expand for the full text + the agent's WHY. */}
      {hasDraft && draftBody ? (
        <div className="rounded-xl bg-brand/5 p-2.5 ring-1 ring-brand/15 dark:bg-brand/10">
          <button type="button" onClick={() => setShowDraft((v) => !v)} aria-expanded={showDraft} className="flex w-full items-center gap-1.5 text-left">
            <Bot size={12} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" />
            <span className="shrink-0 text-[11px] font-bold text-brand dark:text-brand-light">{t('radar.reply.suggested')}</span>
            {!showDraft ? <span className="min-w-0 flex-1 truncate text-xs text-zinc-500 dark:text-zinc-400">{draftBody}</span> : null}
            <ChevronDown size={13} className={`ml-auto shrink-0 text-zinc-500 transition dark:text-zinc-400 ${showDraft ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          {showDraft ? (
            <div className="mt-2 space-y-1.5">
              <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-200">{draftBody}</p>
              {signal.reason ? <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('radar.reply.why', { why: signal.reason })}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* THE ACTION BAR - one text primary, every other action a glyph (R4), the dismiss verbs
          pushed right so the lead is unmistakable. gap-4 both ways: a 28px glyph's 44px hit box
          reaches 8px past each side, so neighbours and wrapped rows need 16px to keep theirs. */}
      <div className="flex flex-wrap items-center gap-4">
        {isPostIdea ? (
          // A karma POST IDEA: the drafted post IS the signal text (no thread to reply to), and a
          // cold account should submit it by hand. So the one move is copy + open the subreddit -
          // the same copy path hackernews uses, pointed at the drafted post instead of a reply.
          <CopyOpenBtn signal={signal} accounts={accounts} text={signal.text} t={t} />
        ) : copyDraft ? (
          // Copy path: ONE primary does the whole remaining move (copy + open); a second Open
          // pill beside it would be the same door twice.
          <CopyOpenBtn signal={signal} accounts={accounts} text={draftBody} t={t} />
        ) : primaryIsApprove ? (
          <>
            <Tip label={t('radar.reply.approve.tip')}>
              <button type="button" onClick={approveDraft} disabled={approving} className={BTN_PRIMARY}>
                <Check size={13} aria-hidden="true" />{approving ? t('radar.reply.approving') : t('radar.reply.approve')}
              </button>
            </Tip>
            <Tip label={t('radar.reply.edit')}>
              <button type="button" onClick={() => (draft?.postId && onOpenPost ? onOpenPost({ campaign: draft.campaign, id: draft.postId }) : onNavigate?.('freigaben'))} aria-label={t('radar.reply.edit')} className={ICON_ACTION}>
                <Pencil size={15} aria-hidden="true" />
              </button>
            </Tip>
            <OpenPill signal={signal} accounts={accounts} t={t} primary={false} />
          </>
        ) : primaryIsDraft ? (
          <>
            <button type="button" onClick={() => openReply(null)} aria-expanded={replyOpen} className={BTN_PRIMARY}>
              <Reply size={13} aria-hidden="true" />{t('radar.reply.draft')}
            </button>
            {/* UX issue 10: willAutoPost used to be the badge's OWN onClick; the badge is now
                a non-interactive status pill (zone 1, above), and the action it carried moves
                here as a named, quiet secondary - status and control no longer share one body. */}
            {showAutoPostAction ? (
              <Tip label={agentBusy ? t('radar.busy.tip') : t('radar.action.draftNow')}>
                <button type="button" onClick={() => (agentReady && onDraftNow ? runDraftNow() : openReply(null))} disabled={agentBusy} aria-label={t('radar.action.draftNow')} className={ICON_ACTION}>
                  <Bot size={15} aria-hidden="true" />
                </button>
              </Tip>
            ) : null}
            <OpenPill signal={signal} accounts={accounts} t={t} primary={false} />
          </>
        ) : (
          // primaryIsOpen. When there is no url (rare) the pill self-hides; nothing dead renders.
          // US-RAD-31: a copy-capable source with no draft yet says WHY there is no
          // Draft reply (derived from the capability table, never hardcoded) - the
          // missing button must never look broken beside reply-capable neighbours.
          <>
            {/* A8: with the author having answered (canReplyToReply), continuing the
                conversation IS the move - R11 below takes the primary treatment and
                this pill demotes to quiet. A swap, never two primaries on one row. */}
            <OpenPill signal={signal} accounts={accounts} t={t} primary={primaryIsOpen && !!signal.url && !canReplyToReply} />
            {draftApproved && draft?.postId ? (
              // The VISIBLE door to the auto-approved draft (fresh-eyes: the badge alone was a
              // secret primary). Same quiet Bearbeiten the pending branch offers, same target.
              // It follows the Open pill so the text primary leads every card (UX round 10).
              <Tip label={t('radar.reply.edit')}>
                <button type="button" onClick={() => (onOpenPost ? onOpenPost({ campaign: draft.campaign, id: draft.postId }) : onNavigate?.('freigaben'))} aria-label={t('radar.reply.edit')} className={ICON_ACTION}>
                  <Pencil size={15} aria-hidden="true" />
                </button>
              </Tip>
            ) : null}
            {replied?.postId && onOpenPost ? (
              // The answer itself, one tap away IN the product (no dead ends): opens the posted
              // reply's PostDetail - its text, its attempts, its permalink - even when no public
              // link was derivable for the badge.
              <Tip label={t('radar.reply.openAnswer.tip')}>
                <button type="button" onClick={() => onOpenPost({ campaign: replied.campaign, id: replied.postId })} aria-label={t('radar.reply.openAnswer')} className={ICON_ACTION}>
                  <FileText size={15} aria-hidden="true" />
                </button>
              </Tip>
            ) : null}
            {replied?.via === 'manual' && !replied.url && replied.postId ? (
              <AttachAnswerLink replied={replied} t={t} />
            ) : null}
            {copyCapable && !hasDraft && !replied && !engageHandles ? (
              // Hidden while the policy handles this row (above): the hint tells the owner to
              // go and paste the answer themselves, which is the exact chore engage removed.
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{t('radar.copy.byHand', { source: signalLabel(t, signal) })}</span>
            ) : null}
          </>
        )}
        {canReplyToReply ? (
          // R11: the buyer answered - continue the conversation. One quiet action that opens the
          // SAME inline drafter pre-targeted at their follow-up comment (parentExternalId). Every
          // turn is a distinct pending post through the same approval gate: no new surface, no
          // autonomy change - the payoff badge simply becomes actionable.
          <Tip label={t('radar.reply.toReply.tip', { author: authorReplied.author || signal.author })}>
            {/* A8: the row's PRIMARY when opening-the-thread would otherwise lead
                (the buyer answered - answering back outranks re-reading the thread);
                quiet when a pending draft's Approve already owns the primary. */}
            {primaryIsOpen ? (
              <button type="button" onClick={() => openReply(authorReplied.commentId)} aria-expanded={replyOpen && !!threadTo} className={BTN_PRIMARY}>
                <MessageSquareReply size={13} aria-hidden="true" />{t('radar.reply.toReply')}
              </button>
            ) : (
              <button type="button" onClick={() => openReply(authorReplied.commentId)} aria-expanded={replyOpen && !!threadTo} aria-label={t('radar.reply.toReply')} className={ICON_ACTION}>
                <MessageSquareReply size={15} aria-hidden="true" />
              </button>
            )}
          </Tip>
        ) : null}
        {expanded && onNewPost ? (
          // The overview's second door (the owner: "start a new post to answer"): answer with a
          // post of OUR OWN instead of a reply in their thread. Quiet, expanded-state only - the
          // collapsed card keeps its one primary.
          <Tip label={t('radar.reply.asPost.tip')}>
            <button type="button" onClick={() => onNewPost({ type: 'text', caption: asPostSeed() })} aria-label={t('radar.reply.asPost')} className={ICON_ACTION}>
              <FilePlus size={15} aria-hidden="true" />
            </button>
          </Tip>
        ) : null}
        {/* Right cluster: mark-processed (first-class, mirrors the inbox's "Als erledigt
            markieren"), the one-tap "Nicht relevant" glyph, and the overflow (Watch, Mehr davon),
            all three glyphs now (R4). gap-4: each 28px glyph's TAP_TARGET box reaches 8px past
            its side, so 16px between them lets every one keep its full 44px. */}
        <div className="ml-auto flex items-center gap-4">
          {/* Owner ask: "Erledigt" is ONE tap - no confirm guard in the way. The row leaves
              instantly; forgiveness comes from the Undo toast the handler fires (onDismiss),
              not a two-step confirm, mirroring the comment inbox's one-click mark-handled. */}
          <Tip label={t('radar.signal.done.tip')}>
            <button type="button" onClick={() => onDismiss(signal)} aria-label={t('radar.signal.done')} className={ICON_ACTION}>
              <Check size={15} aria-hidden="true" />
            </button>
          </Tip>
          {/* "Nicht relevant" (relevance plan 1d): promoted out of the overflow to one visible tap.
              It hides the row like Erledigt AND teaches Radar (the example steers the scans, two taps
              on one author mute them), so the two tooltips spell out the difference (handled vs not
              relevant). Glyph-only in the neutral tone, never red: it is undoable feedback, not a
              loss. TAP_TARGET gives the 16px glyph its 44px hit area without growing the row. */}
          {onLess ? (
            <Tip label={t('radar.signal.feedback.less.tip')}>
              <button type="button" aria-label={t('radar.signal.feedback.less')} onClick={() => onLess(signal)} className={ICON_ACTION}>
                <ThumbsDown size={15} aria-hidden="true" />
              </button>
            </Tip>
          ) : null}
          <RowMenu label={t('radar.signal.more')} items={rowMenuItems} triggerClassName={BTN_ICON} />
        </div>
      </div>

      {/* Row 11: the inline undo confirm. Deleting a public reply is irreversible, so the
          question is asked here, in the row, before anything runs - and where the platform
          cannot recall the action at all, the row says so and offers no Delete. */}
      {undoOpen ? (
        <div role="group" aria-label={t('radar.undo.action')} className="flex flex-wrap items-center gap-2 text-[11px]">
          {noRecall ? (
            <span className="font-bold text-zinc-600 dark:text-zinc-300">{t('radar.undo.noRecall', { platform: enginePlatform })}</span>
          ) : (
            <>
              <span className="font-bold text-zinc-600 dark:text-zinc-300">{t('radar.undo.confirm', { kind: engageKind, platform: enginePlatform })}</span>
              <button
                type="button"
                disabled={engageBusy}
                onClick={() => runEngage(() => engageUndo(engageRow.actionId), 'radar.undo.error').then(() => setUndoOpen(false))}
                className={`inline-flex items-center gap-1 rounded-lg bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white transition hover:opacity-90 ${DISABLED_PRIMARY} ${TAP_TARGET}`}
              >
                {t('radar.undo.delete')}
              </button>
            </>
          )}
          <button type="button" onClick={() => { setUndoOpen(false); setEngageError(null); }} className={`${BTN_GHOST} ${TAP_TARGET}`}>
            {t('radar.undo.keep')}
          </button>
        </div>
      ) : null}
      <ActionError error={engageError?.rules && rulesCheck.again ? { ...engageError, text: `${engageError.text} ${rulesCheck.again}` } : engageError} />

      {/* The inline draft editor - the "Draft reply" (new reply) path only; reused verbatim. An
          existing draft is edited in Freigaben (its full editor), so no duplicate reply is queued. */}
      {replyOpen && !replyIncapable ? (
        <div className={`space-y-2 rounded-xl p-2.5 ${INNER_SURFACE}`}>
          {/* R11: in threaded mode the editor says WHOSE reply this continues, so the operator
              knows this turn lands under the author's answer, not at the thread root. */}
          <p className="text-[11px] text-zinc-600 dark:text-zinc-400">{threadTo ? t('radar.reply.toReply.hint', { author: authorReplied?.author || signal.author }) : t('radar.reply.humanOnly')}</p>
          <label className="sr-only" htmlFor={`radar-reply-${signal.source}-${signal.externalId}`}>{t('radar.reply.draft')}</label>
          <textarea
            id={`radar-reply-${signal.source}-${signal.externalId}`}
            className={`${FIELD_MULTILINE} w-full min-h-[64px]`}
            value={draftText}
            placeholder={t('radar.reply.placeholder')}
            onChange={(e) => setDraftText(e.target.value)}
          />
          <LintPanel lint={replyLint} />
          <div className="flex flex-wrap items-center gap-2">
            {campaigns && campaigns.length ? (
              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                {/* A visible label, not sr-only: a bare dropdown showing a campaign name told the
                    operator nothing about what the control selects. The word is on screen now. */}
                <span className={EYEBROW}>{t('radar.reply.campaign')}</span>
                <Select value={campaign} onChange={(e) => setCampaign(e.target.value)} wrapClassName="w-auto" className={`${FIELD} w-auto`} aria-label={t('radar.reply.campaign')}>
                  {campaigns.map((c) => <option key={c.id} value={c.id}>{c.displayName || c.id}</option>)}
                </Select>
              </label>
            ) : (
              // No campaign yet is routine setup, not a failure: muted body text, not amber
              // (colour is spent only on attention). And no dead ends - the fix is offered,
              // not just described: this navigates to the planner, where an empty workspace
              // shows the create-a-campaign form (mirrors the GEO backlog's "connect a blog").
              <button type="button" onClick={() => onNavigate?.('planner')} className="text-xs font-semibold text-zinc-600 underline-offset-2 transition hover:text-zinc-700 hover:underline dark:text-zinc-400 dark:hover:text-zinc-200">
                {t('radar.reply.noCampaign')}
              </button>
            )}
            <button type="button" onClick={submitReply} disabled={queuing || !draftText.trim() || !campaign} className={BTN_PRIMARY}>
              <Reply size={12} aria-hidden="true" />
              {queuing ? t('radar.reply.queuing') : t('radar.reply.queue')}
            </button>
          </div>
        </div>
      ) : null}
      {/* Issue 7 step 4: EVERY card action's refusal (queue reply, approve & post, draft now)
          renders HERE, at the card - never the page-level banner, which the JobRow/badge/banner
          "three truths" bug came from. Unconditional (not gated on replyOpen): approve & post and
          draft now never open the inline editor, so their error needs a home even when it stays
          closed. */}
      <ActionError error={replyError} />
    </li>
  );
}


// RowMenu + sourceLabel are exported for the "Needs you" strip (spec 50 P5a): an ask row and a
// signal row must carry the SAME overflow and the same platform words, and a second copy of
// either is how two surfaces drift apart.
export { SignalRow, JobRow, BacklogRow, sourceLabel, signalMeta, signalLabel, SOURCE_META, JOB_OWNED_LANE_REASONS, INLINE_ACTION };
