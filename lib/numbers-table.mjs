// numbers-table.mjs - the numbers as a table: one row per post and network. The one function behind
// the file the Insights page saves and numbers.csv in "Your data" (lib/export.mjs), in the same form as
// the other tables there. A number that is not known is an empty cell, and the last column says why.
import fs from 'node:fs';
import path from 'node:path';
import { errorBody, logLine } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { getPosting } from './config.mjs';
import { makeT } from './i18n.mjs';
import { wallClock } from './slots.mjs';
import { csv, downloadsDir, showFile, slugOf } from './export.mjs';
import { numbersFor } from './numbers.mjs';

const NAMES = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', x: 'X', reddit: 'Reddit', mastodon: 'Mastodon', nostr: 'Nostr', pinterest: 'Pinterest', gbp: 'Google', ghost: 'Ghost' };
const COLUMNS = ['project', 'campaign', 'post', 'network', 'format', 'published', 'zone', 'title', 'link', 'viewsAfter', 'reactionsAfter', 'viewsSoFar', 'reactionsSoFar', 'likes', 'comments', 'shares', 'saved', 'clicks', 'lastRead', 'note'];
const FORMATS = new Set(['image', 'reel', 'carousel', 'text', 'video', 'short', 'story', 'article', 'poll']);
const pad = (n) => String(n).padStart(2, '0');
const local = (iso, zone) => { const w = wallClock(Date.parse(iso), zone); return `${w.y}-${pad(w.m)}-${pad(w.d)} ${pad(w.hh)}:${pad(w.mm)}`; };

export function numbersTable(numbers, locale = 'en') {
  const t = makeT(locale); const days = numbers.afterDays;
  const project = Object.fromEntries(numbers.projects.map((p) => [p.id, p.name]));
  const rows = [COLUMNS.map((c) => t(`numbers.col.${c}`, { days }))];
  for (const p of [...numbers.posts].reverse()) {
    const network = NAMES[p.platform] || p.platform;
    const say = (why) => t(`numbers.why.${why}`, { network, days });
    const notes = [];
    if (p.views.why === 'off' || p.reactions.why === 'off') notes.push(say('off'));
    for (const m of ['views', 'reactions']) if (p[m].after === null && p[m].why !== 'off') notes.push(`${t(`numbers.col.${m}After`, { days })}: ${say(p[m].why)}`);
    const now = p.views.soFarWhy && p.views.soFarWhy !== 'not_given' ? p.views.soFarWhy : p.reactions.soFar === null ? p.reactions.soFarWhy : null;
    if (now && !['not_given', 'off'].includes(now)) notes.push(`${t('numbers.now')}: ${say(now)}`);
    if (p.last30Days || ['gbp', 'pinterest'].includes(p.platform)) notes.push(t('numbers.last30'));
    if (p.deletedThere) notes.push(t('numbers.deleted', { network }));
    rows.push([
      project[p.project], p.campaignName, p.id, network, FORMATS.has(p.type) ? t(`numbers.format.${p.type}`) : p.type, local(p.postedAt, p.zone), p.zone, p.title, p.link,
      p.views.after, p.reactions.after, p.views.soFar, p.reactions.soFar, p.parts.likes, p.parts.comments, p.parts.shares, p.parts.saved, p.parts.clicks, p.lastRead ? local(p.lastRead, p.zone) : null, [...new Set(notes)].join('. '),
    ]);
  }
  return { rows: rows.length - 1, csv: csv(rows) };
}

// Everything of the project in scope, for "Your data". null = nothing was published yet.
export function tableOfEverything(locale) {
  const n = numbersFor({ period: 'all' });
  if (!n.ok) throw new Error(n.message);
  return n.posts.length ? numbersTable(n, locale) : null;
}

let last = null;
// The file the page saves, into the same place as the other downloads.
export function saveNumbersTable({ period = null, from = null, to = null, all = false, dir = null, now } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance writes no files');
  const n = numbersFor({ period, from, to, all: all === true, ...(now ? { now } : {}) });
  if (!n.ok) return n;
  if (!n.posts.length) return errorBody('invalid_input', 'there is no post in this period', { error: 'empty' });
  const locale = getPosting().locale; const t = makeT(locale);
  const table = numbersTable(n, locale);
  const name = all ? t('numbers.file.projects') : slugOf(n.projects[0]);
  const base = `${name}_${t('numbers.file.numbers')}_${period === 'all' ? t('numbers.file.everything') : `${n.from}_${n.to}`}`;
  let file = null; let part = null;
  try {
    const to_ = dir || downloadsDir();
    for (let i = 1; ; i += 1) { file = path.join(to_, `${base}${i > 1 ? `-${i}` : ''}.csv`); if (!fs.existsSync(file)) break; }
    part = `${file}.part`;
    fs.writeFileSync(part, table.csv);
    fs.renameSync(part, file);
  } catch (err) {
    if (part) fs.rmSync(part, { force: true });
    logLine('warn', `table of the numbers: ${err.code || err.message}`);
    return errorBody('engine_failure', 'the file could not be written', { error: err.code === 'ENOSPC' ? 'full' : ['EACCES', 'EPERM', 'EROFS'].includes(err.code) ? 'denied' : 'failed' });
  }
  last = file;
  return { ok: true, file, name: path.basename(file), posts: table.rows };
}
export function revealNumbersTable() {
  if (!last || !fs.existsSync(last)) return errorBody('invalid_input', 'the file is no longer there');
  showFile(last);
  return { ok: true };
}
