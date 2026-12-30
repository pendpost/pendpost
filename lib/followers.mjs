// followers.mjs - how many people follow each account, one reading a day, kept for good
// (docs/ux/s3-reports-frame.md, engine rule 1). No network hands out the count of an earlier day, so a
// day that is not read can never be read later: what is missing stays missing and is said to be.
//
//   followers.json beside state.json
//   { v: 1, live: { <network>: { accounts: [mark], days: [[day, count, s, account, rounded?]], tried, why?, needs? } }, mock: {...} }
//     day      on the project's clock, YYYY-MM-DD; s = when it was read; account = place in `accounts`
//     tried    the last attempt (s), why it brought no count, and the right the network asks for
//
// Behind posting.beta.followers. Off: nothing is asked, nothing is written, an agent hears `disabled`,
// and what was read stays. X is never asked, every reading there costs money.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import { betaOn } from './config.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { failureClass, fetchInsights } from './insights.mjs';
import { resolveEnginePath, resolveMode } from './mode.mjs';
import { addDays, askedSpan, dayOf, isDay } from './numbers.mjs';
import { projectZone } from './slot-store.mjs';
import { errorBody, logLine, offlineCauseCode } from './util.mjs';
import { execScript } from './writes.mjs';

const VERSION = 1;
const TIMEOUT_MS = 60_000;
// After a failure: asked again the same day, but not every minute.
const RETRY_S = 3 * 3600;
const LANES = {
  meta: ['instagram', 'facebook'], linkedin: ['linkedin'], youtube: ['youtube'], pinterest: ['pinterest'],
  telegram: ['telegram'], mastodon: ['mastodon'], bluesky: ['bluesky'], ghost: ['ghost'],
};
const SCRIPT = { youtube: 'yt' };
export const FOLLOWER_NETWORKS = Object.freeze(Object.values(LANES).flat());
// Why the others have none. reddit: the members of a community are not the followers of an account.
export const WITHOUT_FOLLOWERS = Object.freeze({ x: 'costs', tiktok: 'no_right', gbp: 'none', reddit: 'none', discord: 'none', wordpress: 'none', nostr: 'none' });

export const FOLLOWERS_OFF = () => errorBody('disabled', 'followers over time is switched off for this project (Insights, settings of the page). Nothing was read or written.');
const isObj = (o) => Boolean(o) && typeof o === 'object' && !Array.isArray(o);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const word = (v) => (typeof v === 'string' && /^[\w:.-]{1,60}$/.test(v) ? v : null);

// ---------- the file ----------
const file = () => path.join(activeRoot(), 'followers.json');
// Only what has its form: a broken line, or one that somebody wrote into a copy, stays outside.
function sound(section) {
  const out = {};
  for (const [network, n] of Object.entries(isObj(section) ? section : {})) {
    if (!FOLLOWER_NETWORKS.includes(network) || !isObj(n)) continue;
    const accounts = (Array.isArray(n.accounts) ? n.accounts : []).map((a) => word(a) || '');
    const days = (Array.isArray(n.days) ? n.days : [])
      .filter((d) => Array.isArray(d) && isDay(d[0]) && Number.isInteger(d[1]) && d[1] >= 0 && isNum(d[2]) && Number.isInteger(d[3]) && d[3] >= 0 && d[3] < accounts.length)
      .map((d) => [d[0], d[1], d[2], d[3], ...(d[4] ? [1] : [])]);
    out[network] = { accounts, days, ...(isNum(n.tried) ? { tried: n.tried } : {}), ...(word(n.why) ? { why: n.why } : {}), ...(word(n.needs) ? { needs: n.needs } : {}) };
  }
  return out;
}
const EMPTY = () => ({ v: VERSION, live: {}, mock: {} });
const parse = (raw) => { const d = JSON.parse(raw); if (!isObj(d) || !isNum(d.v)) throw new Error('not a file of followers'); return d; };
// For writing. null = there is a file that must not be touched: it cannot be opened, or is from a newer pendpost.
function openFile() {
  let raw;
  try { raw = fs.readFileSync(file(), 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return EMPTY();
    logLine('err', `followers.json cannot be read (${err.message}), left as it is`);
    return null;
  }
  try { const d = parse(raw); return d.v > VERSION ? null : { v: VERSION, live: sound(d.live), mock: sound(d.mock) }; } catch { /* put aside below */ }
  const aside = `${file()}.corrupt-${Date.now()}`;
  try { fs.renameSync(file(), aside); } catch { return null; }
  logLine('err', `followers.json was broken and has been put aside as ${path.basename(aside)}`);
  return EMPTY();
}
function writeFile(doc) {
  const tmp = `${file()}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmp, `${JSON.stringify(doc)}\n`); fs.renameSync(tmp, file()); } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
}
const sectionOf = (network) => (resolveMode(network) === 'mock' ? 'mock' : 'live');
// For reading. Never throws, never writes.
function kept() {
  try { const d = parse(fs.readFileSync(file(), 'utf8')); if (d.v === VERSION) return sound(d[sectionOf('meta')]); } catch { /* nothing kept yet */ }
  return {};
}

// What a copy of the project takes along, and what comes back from one: the days, not the last attempt.
export function pickFollowers(doc) {
  if (!isObj(doc) || doc.v !== VERSION) return null;
  const live = Object.fromEntries(Object.entries(sound(doc.live)).filter(([, n]) => n.days.length).map(([k, n]) => [k, { accounts: n.accounts, days: n.days }]));
  return Object.keys(live).length ? { v: VERSION, live, mock: {} } : null;
}
export function followersToCopy() { try { return pickFollowers(parse(fs.readFileSync(file(), 'utf8'))); } catch { return null; } }

// ---------- the reading ----------
const reasonOf = (r) => (['hidden', 'not_given', 'not_configured'].includes(r.errorCode) ? r.errorCode : offlineCauseCode(r.errorMessage || '') ? 'offline' : failureClass(r));

// Writes down what the engines answered. One line per day and account; the newest reading of a day
// stays. A clock that stood in the future: lines after today would hide the real ones.
export function keepFollowers(rows, now = Date.now()) {
  const doc = openFile();
  if (!doc) return false;
  const s = Math.floor(now / 1000); const today = dayOf(now, projectZone());
  for (const r of rows) {
    if (!FOLLOWER_NETWORKS.includes(r.platform)) continue;
    const section = doc[sectionOf(r.platform)]; const n = section[r.platform] || (section[r.platform] = { accounts: [], days: [] });
    n.tried = s; delete n.why; delete n.needs;
    if (!(r.ok && Number.isInteger(r.count) && r.count >= 0)) { n.why = reasonOf(r); if (word(r.needs)) n.needs = r.needs; continue; }
    const mark = word(r.account) || '';
    let a = n.accounts.indexOf(mark); if (a < 0) a = n.accounts.push(mark) - 1;
    n.days = n.days.filter((d) => d[0] <= today && !(d[0] === today && d[3] === a));
    n.days.push([today, r.count, s, a, ...(r.rounded ? [1] : [])]);
  }
  writeFile(doc);
  return true;
}

const running = new Set();
// Asks every connected network that has no count for today yet. `force`: the owner asked, so also
// those that have one or failed a moment ago.
export async function readFollowers({ force = false, now = Date.now() } = {}) {
  if (!betaOn('followers')) return FOLLOWERS_OFF();
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance reads nothing from the networks');
  const root = activeRoot();
  if (running.has(root)) return errorBody('in_flight', 'the followers are being read already', { retryAfter: 30 });
  running.add(root);
  try {
    const have = kept(); const today = dayOf(now, projectZone());
    const due = (p) => { const n = have[p]; return force || !n || (n.days.at(-1)?.[0] !== today && !(n.why && n.tried <= now / 1000 && now / 1000 - n.tried < RETRY_S)); };
    const rows = (await Promise.all(Object.entries(LANES).filter(([, list]) => list.some(due)).map(async ([lane, list]) => {
      const { err, envelope, stderrTail } = await execScript(resolveEnginePath(lane, `scripts/${SCRIPT[lane] || lane}-social.mjs`), ['followers', '--json', '--actor', 'pendpost'], TIMEOUT_MS);
      const got = (envelope?.results || []).filter((r) => r.action === 'followers' && list.includes(r.platform));
      const said = String(envelope?.error || stderrTail || err?.message || 'no answer').slice(0, 300);
      return list.map((platform) => got.find((r) => r.platform === platform) || { platform, ok: false, errorCode: 'engine_failure', errorMessage: said });
    }))).flat();
    // A network that was never connected leaves no trace.
    const real = rows.filter((r) => r.ok || have[r.platform] || reasonOf(r) !== 'not_configured');
    // Switched off while the networks were answering: then this reading did not happen.
    if (!betaOn('followers')) return FOLLOWERS_OFF();
    if (real.length && !keepFollowers(real, now)) return errorBody('engine_failure', 'the followers cannot be stored');
    return { ok: true, day: today, read: rows.filter((r) => r.ok).map((r) => r.platform), failed: real.filter((r) => !r.ok).map((r) => ({ platform: r.platform, why: reasonOf(r) })) };
  } finally { running.delete(root); }
}

// The scheduler's hook, every minute: cheap while there is nothing to ask.
const asked = new Map();
export async function dailyFollowers({ now = Date.now() } = {}) {
  if (!betaOn('followers')) return null;
  const root = activeRoot(); const today = dayOf(now, projectZone()); const last = asked.get(root);
  if (last && last.day === today && now >= last.at && now - last.at < 30 * 60e3) return null;
  asked.set(root, { day: today, at: now });
  return readFollowers({ now });
}

// "Read now" of the page and of an agent: the numbers of the posts and, where it is on, the followers.
export async function fetchNow(o) {
  const res = await fetchInsights(o);
  if (!res.ok || o.campaign || !betaOn('followers')) return res;
  const f = await readFollowers({ force: true });
  return { ...res, followers: f.ok ? { read: f.read, failed: f.failed } : { read: [], failed: [], code: f.code } };
}

// ---------- the reader ----------
// YouTube gives three figures from 1000 on: 4318 is 4310. A change below that step is not known.
export const stepOf = (count) => (count >= 1000 ? 10 ** (String(count).length - 3) : 1);

function one(network, n, { from, to }, today) {
  const by = new Map();
  for (const d of n.days) if (d[0] <= today && (!by.has(d[0]) || by.get(d[0])[2] <= d[2])) by.set(d[0], d);
  const all = [...by.keys()].sort(); const end = to < today ? to : today;
  const failed = n.why ? { problem: { why: n.why, ...(n.needs ? { needs: n.needs } : {}), at: isNum(n.tried) ? new Date(n.tried * 1000).toISOString() : null } } : {};
  const out = { platform: network, since: all[0] || null, ...failed };
  const known = all.filter((d) => d >= from && d <= end);
  if (!known.length) return { ...out, state: 'unknown', why: !all.length ? n.why || 'not_read' : all[0] > end ? 'before_first' : 'not_read' };
  const last = by.get(known.at(-1));
  // Another account is another line: the change counts within the one that is connected at the end.
  let i = known.length - 1; while (i > 0 && by.get(known[i - 1])[3] === last[3]) i -= 1;
  const first = by.get(known[i]); const change = last[1] - first[1]; const rounded = Boolean(last[4] || first[4]);
  const step = rounded ? Math.max(stepOf(first[1]), stepOf(last[1])) : 1;
  const days = []; for (let d = from; d <= end; d = addDays(d, 1)) { const x = by.get(d); days.push(x ? { day: d, count: x[1], account: x[3] } : { day: d, count: null, why: d < all[0] ? 'before_first' : 'not_read' }); }
  return {
    ...out, count: last[1], ...(rounded ? { rounded: step } : {}), first: { day: first[0], count: first[1] }, last: { day: last[0], count: last[1] },
    change: first[0] === last[0] ? null : change, state: first[0] === last[0] ? 'one_day' : rounded && step > 1 && Math.abs(change) < step ? 'under_step' : change > 0 ? 'up' : change < 0 ? 'down' : 'same',
    // Days between the two that were not read. The change is right without them, the line has a break.
    missing: days.filter((x) => x.count === null && x.day > first[0] && x.day < last[0]).length, ...(i > 0 ? { otherAccountUntil: known[i - 1] } : {}), days,
  };
}

// How the followers of the bound project went in a period (the periods of the numbers page).
export function followersFor({ period = null, from = null, to = null, now = Date.now() } = {}) {
  if (!betaOn('followers')) return FOLLOWERS_OFF();
  const have = kept(); const today = dayOf(now, projectZone());
  const begin = Object.values(have).flatMap((n) => n.days.map((d) => d[0])).sort()[0] || today;
  const span = askedSpan({ period, from, to }, today, begin);
  if (span.code) return span;
  const networks = FOLLOWER_NETWORKS.filter((k) => have[k] && (have[k].days.length || have[k].why !== 'not_configured')).map((k) => one(k, have[k], span, today));
  return { ok: true, period, from: span.from, to: span.to, today, zone: projectZone(), since: networks.map((n) => n.since).filter(Boolean).sort()[0] || null, networks, without: { ...WITHOUT_FOLLOWERS } };
}

// Every reading as rows, for the download of a project.
export const followerRows = () => Object.entries(followersToCopy()?.live || {}).flatMap(([k, n]) => n.days.map((d) => [d[0], k, d[1], Boolean(d[4])])).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
