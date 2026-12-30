// lib/ics.mjs - the plan as a calendar file (RFC 5545), for the calendar address and the file for
// Google or Outlook. Pure: no I/O, no config reads.
import { openLanes, postLabel } from './slots.mjs';

const MINUTES = 15; // a post is a moment; a quarter of an hour can be read and clicked
const PAST_DAYS = 60;

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const text = (v) => String(v).toWellFormed().replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '')
  .replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');

// A content line is at most 75 octets; a longer one goes on after CRLF and a space. Never cut
// inside a character.
function fold(line) {
  const out = [];
  let part = '';
  let size = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (size + n > 75) { out.push(part); part = ' '; size = 1; }
    part += c;
    size += n;
  }
  out.push(part);
  return out.join('\r\n');
}

// What the calendar shows: every post that will go out by itself and what went out in the last 60
// days. Not what is paused, turned down, a reply, or in an internal campaign. The parts of a thread
// are one entry. [{ campaign, post, ms, lanes, state: 'published' | 'approved' | 'draft' }]
export function calendarEntries(campaigns, { drafts = true, now = Date.now() } = {}) {
  const out = [];
  for (const c of campaigns) {
    if (c.internal === true) continue;
    const byId = new Map(c.posts.map((p) => [p?.id, p]));
    // A part stands behind the part it answers, unless that one is out and this one still waits.
    const behind = (p) => { const up = p.xReplyTo && byId.get(p.xReplyTo); return Boolean(up) && !(up.status === 'posted' && p.status !== 'posted'); };
    for (const p of c.posts) {
      if (!p || p.radarReplyTo || behind(p)) continue;
      const ms = Date.parse(p.scheduledAt || '');
      if (!Number.isFinite(ms) || ms < now - PAST_DAYS * 86_400_000) continue;
      const published = p.status === 'posted';
      const lanes = published ? p.platforms || [] : openLanes(p);
      if (!lanes.length) continue;
      const state = published ? 'published' : p.approval === 'approved' ? 'approved' : 'draft';
      if (state === 'draft' && !drafts) continue;
      out.push({ campaign: c.id, post: p, ms, lanes, state });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// `t(key)` gives the words, `full` puts the whole text into the entry.
export function buildCalendar(entries, { name, projectId, full = false, t, now = Date.now() }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//pendpost//Plan//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${text(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT15M', 'X-PUBLISHED-TTL:PT15M',
  ];
  for (const { campaign, post, ms, lanes, state } of entries) {
    const words = full ? [post.caption || post.body || '', t(`calendar.${state}`)].filter(Boolean).join('\n\n') : t(`calendar.${state}`);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${text(`${projectId}/${campaign}/${post.id}`)}@pendpost`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(ms)}`,
      `DTEND:${stamp(ms + MINUTES * 60_000)}`,
      `SUMMARY:${text(`${lanes.map((l) => t(`platform.${l}`)).join(', ')}: ${postLabel(post)}${state === 'draft' ? ` (${t('calendar.draft')})` : ''}`)}`,
      `DESCRIPTION:${text(words)}`,
      `STATUS:${state === 'draft' ? 'TENTATIVE' : 'CONFIRMED'}`,
      'TRANSP:TRANSPARENT', // the owner is not busy while a post goes out
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
