// The lines that stay whatever is switched off: a network that has stopped, a project that cannot be
// read, and what the last reading by hand could not bring.
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { GCP_APIS_CONSOLE_URL, isAbsoluteHttpUrl, setupIdOf } from '../../lib/format.js';
import { laneLabel } from '../../lib/failureCopy.js';
import { NOTICE, NOTICE_TONES } from '../ui/SettingRow.jsx';
import { ACT, LINK } from './parts.jsx';
import { netName } from './words.js';

const LANE = { facebook: 'meta', instagram: 'meta' };
const REASONS = new Set(['token', 'needs_scope', 'api_disabled', 'offline']);

// One line per cause: networks that stopped on the same day for the same reason stand together.
// `lanes` adds what has no post in the numbers (an audience-only lane).
export function stopped(numbers, lanes) {
  const out = new Map();
  const add = (key, name, lane, since, reason, project) => {
    const id = `${lane}|${since.slice(0, 10)}|${reason}|${project || ''}`;
    if (!out.has(id)) out.set(id, { id, names: [], lane, since, reason, project });
    out.get(id).names.push(name);
  };
  const seen = new Set();
  for (const n of numbers?.networks || []) for (const s of n.stale) { const lane = LANE[n.platform] || n.platform; seen.add(lane); add(n.platform, netName(n.platform), lane, s.since, s.reason, s.project); }
  for (const s of lanes || []) if (s?.lane && !seen.has(s.lane)) add(s.lane, laneLabel(s.lane), s.lane, s.since, s.reason, null);
  return [...out.values()];
}

function Line({ children, tone = 'warn', id }) {
  return <div data-note={id} className={`${NOTICE} ${NOTICE_TONES[tone]} text-[13px]`}><TriangleAlert size={14} className="shrink-0" aria-hidden="true" />{children}</div>;
}

export function Stopped({ list, others, projects, w, onNavigate }) {
  return list.map((s) => {
    const name = projects.length > 1 ? projects.find((p) => p.id === s.project)?.name : null;
    const why = REASONS.has(s.reason) ? ` ${w.say(`stopped.${s.reason}`)}` : '';
    return (
      <Line key={s.id} id="stopped">
        <span className="min-w-0 flex-1 basis-60">{name ? `${name}: ` : ''}{w.t(s.names.length > 1 ? 'numbers.stopped.many' : 'numbers.stopped', { networks: w.list(s.names), day: w.dayOfTime(s.since) })}{why}{others ? ` ${w.say('stopped.others')}` : ''}</span>
        {onNavigate && s.reason !== 'offline' && !name ? <button type="button" onClick={() => onNavigate('setup', setupIdOf(s.lane))} className={ACT}>{w.say(['token', 'needs_scope'].includes(s.reason) ? 'stopped.connect' : 'stopped.look')}</button> : null}
      </Line>
    );
  });
}

export function Failed({ list, w, onRetry }) {
  return list.length ? <Line id="failed"><span className="min-w-0 flex-1 basis-60">{w.t('numbers.failed', { projects: w.list(list.map((p) => p.name)) })}</span><button type="button" onClick={onRetry} className={ACT}>{w.t('place.tryAgain')}</button></Line> : null;
}

// What a reading by hand said: { x: credits | needs_scope | error | in_flight, apiUrl, lanes }.
export function ReadNotes({ read, portalUrl, w, onNavigate }) {
  const { t } = w;
  const out = (href, label) => <a href={href} target="_blank" rel="noopener noreferrer" className={`${LINK} inline-flex items-center gap-1`}><ExternalLink size={12} aria-hidden="true" />{label}</a>;
  return (
    <>
      {read.x === 'in_flight' ? <Line id="read"><span>{t('insights.refresh.running')}</span></Line> : null}
      {read.x === 'credits' ? <Line id="read"><span>{t('insights.x.error.credits')}</span>{out(portalUrl, t('action.topUpCredits'))}</Line> : null}
      {read.x === 'needs_scope' ? <Line id="read"><span>{t('insights.x.error.needsScope')}</span>{onNavigate ? <button type="button" onClick={() => onNavigate('setup', 'x')} className={LINK}>{t('insights.x.error.connect')}</button> : null}</Line> : null}
      {read.x === 'error' ? <Line id="read"><span>{t('insights.x.error.generic')}</span></Line> : null}
      {read.lanes?.length ? <Line id="read"><span>{t('insights.refresh.partial', { lanes: read.lanes.join(', ') })}</span></Line> : null}
      {read.apiUrl !== undefined && read.apiUrl !== null ? <Line id="read"><span>{t('insights.apiDisabled.note')}</span>{out(isAbsoluteHttpUrl(read.apiUrl) ? read.apiUrl : GCP_APIS_CONSOLE_URL, t('insights.apiDisabled.cta'))}</Line> : null}
    </>
  );
}
