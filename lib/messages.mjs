// messages.mjs - the one sender of messages to the owner: a post that failed for good, a login that
// runs out, a backup that does not work, posts that wait for approval, the daily summary.
//
// Two places, each with its own switch: this Mac (a notification) and Telegram (the owner's private
// chat with a project's bot, lib/telegram-owner.mjs). Rules, from docs/ux/messages-frame.md:
//   - it speaks of CAUSES, not of posts. Twenty posts behind one expired login are one line with a
//     number. The cause is named by lib/failure-key.mjs, the rule the Studio folds by as well;
//   - one message per cause, a reminder after 1 day and after 7 days, then silence. A login that
//     cannot renew itself: 14, 5 and 1 days before, and once when it is over;
//   - no message while pendpost still tries on its own, and none when something is repaired;
//   - words come from a fixed list. The raw answer of a platform, the text of a post, a login or a
//     chat id never enters a message or anything this module returns.
//
// Everything here belongs to the installation, not to a project, because one message can name two of
// them: data/messages.json (the switches, owner only) and data/messages-ledger.json (what was told
// and when), beside clients.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, atomicWriteJson, errorBody, logLine, readEnv } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { failureKey } from './failure-key.mjs';
import { getPosting, getConfig, setConfig, CONFIG_OWNER_ACTION } from './config.mjs';
import { makeT } from './i18n.mjs';
import { withClient } from './context.mjs';
import { activeProjectIds, clientRoot, readRegistry } from './multi-client.mjs';
import { loadPlanStore } from './plans.mjs';
import { loadState } from './state.mjs';
import { notifyMac } from './notify-mac.mjs';
import { sendOwnerMessage, ownerBotToken, ownerChatId } from './telegram-owner.mjs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SETTINGS_FILE = () => path.join(DATA_ROOT, 'messages.json');
const LEDGER_FILE = () => path.join(DATA_ROOT, 'messages-ledger.json');
const REMIND_AFTER = [DAY, 7 * DAY];
const LOGIN_DAYS = [14, 5, 1, 0];
// A cause that is away for less than this is the same one: "Try again" that fails once more is no
// news. After it, the same cause is told as a new one.
const GONE_MS = HOUR;
// A cause that comes and goes all day is told this often in 24 hours, then it waits.
const AGAIN_PER_DAY = 3;
// Pause before the next try after the first, second and every later one that arrived nowhere.
const TRY_AFTER = [0, HOUR, 6 * HOUR, DAY];
// More causes than this in one message are counted, not listed: Telegram cuts long texts.
const LINES = 12;
// A failure nobody retries on purpose, but that no rule calls final (a missing file, say), counts
// once its slot is this long past: silence would be the worst answer.
const STALE_MS = 3 * HOUR;

const isMock = () => String(process.env.PENDPOST_MODE || '').toLowerCase() === 'mock';
export const macAvailable = () => process.platform === 'darwin' || isMock();

// ---------- the switches ----------

const SWITCHES = Object.freeze({ failures: false, approvals: true, daily: true, mac: true, telegram: false });

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function writeJson(file, value) {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  atomicWriteJson(file, value);
}

export function messageSettings() {
  const raw = readJson(SETTINGS_FILE());
  const out = {};
  for (const [k, d] of Object.entries(SWITCHES)) out[k] = typeof raw[k] === 'boolean' ? raw[k] : d;
  out.telegramProject = typeof raw.telegramProject === 'string' ? raw.telegramProject : null;
  out.telegramName = typeof raw.telegramName === 'string' ? raw.telegramName : null;
  return out;
}

// Switched off by hand. Other notes (Radar questions, lib/engage-asks.mjs) had no switch before and
// keep going out until the owner switches the place off.
export const placeOff = (place) => readJson(SETTINGS_FILE())[place] === false;

// Owner only: the API route checks the Studio token, and there is no MCP twin.
export function setMessageSettings(set = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance does not change the messages');
  if (!set || typeof set !== 'object' || Array.isArray(set)) return errorBody('invalid_input', 'set must be an object');
  const keys = Object.keys(set);
  const bad = keys.find((k) => !(k in SWITCHES) || typeof set[k] !== 'boolean');
  if (!keys.length || bad) return errorBody('invalid_input', `set takes ${Object.keys(SWITCHES).join(', ')}, each true or false`);
  if (set.mac === true && !macAvailable()) return errorBody('invalid_input', 'notifications on this computer exist on macOS only');
  if (set.telegram === true && !telegramProject()) return errorBody('not_configured', 'connect your Telegram first');
  const raw = readJson(SETTINGS_FILE());
  writeJson(SETTINGS_FILE(), { ...raw, ...set });
  // Switched off means forgotten: switched on again, what is still broken is told once.
  if (set.failures === false) writeLedger({ entries: {} });
  return { ok: true, ...messagesStatus() };
}

// ---------- projects ----------

const inProject = (id, fn) => (id === null ? fn() : withClient(clientRoot(id), fn));

function projects() {
  const names = new Map((readRegistry()?.clients || []).map((c) => [c.id, c.displayName || c.id]));
  return activeProjectIds().map((id) => ({ id, name: id === null ? null : names.get(id) || id }));
}

// ---------- causes ----------

const LOGIN_LANES = Object.freeze({
  linkedin: { access: 'LINKEDIN_ACCESS_TOKEN', refresh: 'LINKEDIN_REFRESH_TOKEN', expires: 'LINKEDIN_TOKEN_EXPIRES_AT' },
  x: { access: 'X_ACCESS_TOKEN', refresh: 'X_REFRESH_TOKEN', expires: 'X_TOKEN_EXPIRES_AT' },
  pinterest: { access: 'PINTEREST_ACCESS_TOKEN', refresh: 'PINTEREST_REFRESH_TOKEN', expires: 'PINTEREST_TOKEN_EXPIRES_AT' },
  tiktok: { access: 'TIKTOK_ACCESS_TOKEN', refresh: 'TIKTOK_REFRESH_TOKEN', expires: 'TIKTOK_TOKEN_EXPIRES_AT' },
  gbp: { access: 'GBP_ACCESS_TOKEN', refresh: 'GBP_REFRESH_TOKEN', expires: 'GBP_TOKEN_EXPIRES_AT' },
});
const SHARED_LOGIN = Object.freeze({
  linkedin: 'LINKEDIN_ACCESS_TOKEN', x: 'X_REFRESH_TOKEN', instagram: 'META_PAGE_TOKEN', facebook: 'META_PAGE_TOKEN',
  youtube: 'YT_REFRESH_TOKEN', pinterest: 'PINTEREST_REFRESH_TOKEN', tiktok: 'TIKTOK_REFRESH_TOKEN', gbp: 'GBP_REFRESH_TOKEN',
  mastodon: 'MASTODON_ACCESS_TOKEN', telegram: 'TELEGRAM_BOT_TOKEN', bluesky: 'BLUESKY_APP_PASSWORD',
});
// Causes that sit in the login itself: two projects with the same login have the same one.
const LOGIN_CAUSES = new Set(['failure.expired', 'failure.scope', 'failure.accountDisabled', 'failure.keyInvalid', 'renew', 'login']);

// Whether two projects use one login. A fingerprint that lives in memory for one look; it is never
// written, returned or logged.
function loginPrint(lane) {
  const name = SHARED_LOGIN[lane];
  const value = name ? readEnv(name) || (LOGIN_LANES[lane] && readEnv(LOGIN_LANES[lane].access)) : null;
  return value ? crypto.createHash('sha256').update(value).digest('hex') : null;
}

function finalFailure(post, now) {
  const f = post.lastFailure;
  if (!f || post.derivedState !== 'publish-failed' || post.demo || post.publishRetry) return null;
  if (f.terminal || f.halted) return f;
  const due = Date.parse(post.scheduledAt || '');
  return Number.isFinite(due) && now - due > STALE_MS ? f : null;
}

// The causes of the project in scope. Throws when its plans cannot be read, so that the caller
// keeps what it knew instead of taking silence for "repaired".
function projectCauses(project, now) {
  const { campaigns, manifestError } = loadPlanStore();
  if (manifestError) throw new Error('plans unreadable');
  const state = loadState();
  // A project whose publishing is stopped sends nothing on purpose.
  if (state.scheduler?.enabled === false) return [];
  const posts = campaigns.filter((c) => c.active).flatMap((c) => c.posts || []);
  const found = new Map();
  const add = (lane, cause, at) => {
    const key = `${project.id || ''}|${lane || ''}|${cause}`;
    const c = found.get(key) || { key, project, lane, cause, kind: 'failure', count: 0, since: null, print: LOGIN_CAUSES.has(cause) ? loginPrint(lane) : null };
    const ms = Date.parse(at || '');
    if (Number.isFinite(ms) && (!c.since || ms < Date.parse(c.since))) c.since = new Date(ms).toISOString();
    found.set(key, c);
    return c;
  };
  for (const post of posts) {
    if (post.approval !== 'approved') continue;
    const f = finalFailure(post, now);
    if (!f) continue;
    const lane = f.lane || (post.platforms || [])[0] || null;
    add(lane, failureKey({ message: f.message, code: f.code, haltCode: f.haltCode }) || 'failure.generic', f.at).count += 1;
  }
  for (const [lane, names] of Object.entries(LOGIN_LANES)) {
    if (!readEnv(names.access)) continue;
    if (readEnv(names.refresh)) {
      // It renews itself. Only a renewal that failed is news.
      const last = (state.activity || []).find((a) => a.action === 'token-refresh' && a.platform === lane);
      if (last && last.ok === false && last.errorCode === 'token_refresh_failed' && !found.has(`${project.id || ''}|${lane}|failure.expired`)) add(lane, 'renew', last.ts);
      continue;
    }
    const ends = Number(readEnv(names.expires) || 0);
    if (!ends || ends - now > LOGIN_DAYS[0] * DAY) continue;
    // Over, and posts already fail because of it: that line says it all.
    if (ends <= now && found.has(`${project.id || ''}|${lane}|failure.expired`)) continue;
    const c = add(lane, 'login', new Date(now).toISOString());
    c.kind = 'login';
    c.key += `|${ends}`;
    c.ends = new Date(ends).toISOString();
    c.count = posts.filter((p) => p.approval === 'approved' && p.derivedState !== 'posted' && (p.platforms || []).includes(lane) && Date.parse(p.scheduledAt || '') >= ends).length;
  }
  return [...found.values()];
}

// Every cause of the installation. `unread` names the projects that could not be read.
async function collectCauses(now) {
  const causes = [];
  const unread = new Set();
  for (const project of projects()) {
    try { causes.push(...inProject(project.id, () => projectCauses(project, now))); } catch (err) {
      unread.add(project.id || '');
      logLine('warn', `messages: ${project.id || 'the workspace'} could not be read: ${err.message}`);
    }
  }
  const backup = await backupCause();
  if (backup) causes.push(backup);
  return { causes, unread };
}

async function backupCause() {
  try {
    const { backupProblem } = await import('./backup.mjs');
    const p = backupProblem();
    return p ? { key: `|backup|${p.code}`, project: null, lane: null, cause: `backup.${p.code}`, kind: 'failure', count: 0, since: p.since, print: null } : null;
  } catch { return null; }
}

// ---------- the ledger ----------

function readLedger() {
  const v = readJson(LEDGER_FILE());
  const map = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  // One damaged line must not silence the rest.
  return { ...v, entries: Object.fromEntries(Object.entries(map(v.entries)).filter(([, e]) => e && typeof e === 'object' && !Array.isArray(e))), again: map(v.again) };
}
const writeLedger = (v) => writeJson(LEDGER_FILE(), v);

// The step of a login that is due now: the smallest of 14, 5, 1 and 0 days it has reached.
const loginStep = (ends, now) => {
  const left = Date.parse(ends) - now;
  return [...LOGIN_DAYS].reverse().find((d) => left <= d * DAY);
};

function isDue(e, now) {
  if (e.muted) return false;
  // Nothing arrived last time. Perhaps it did and only the answer was lost, so do not hammer.
  if (e.tryAt && Date.parse(e.tryAt) > now && Date.parse(e.tryAt) - now <= DAY) return false;
  if (e.kind === 'login') { const s = loginStep(e.ends, now); return s !== undefined && (e.step === undefined || s < e.step); }
  if (!e.toldAt) return true;
  const wait = REMIND_AFTER[e.reminders || 0];
  return wait !== undefined && now - Date.parse(e.toldAt) >= wait;
}

// When the next message about it comes, or null when there is none.
export function nextMessageAt(e, now = Date.now()) {
  if (e.muted || !e.toldAt) return null;
  if (e.kind === 'login') {
    const next = LOGIN_DAYS.find((d) => d < e.step);
    return next === undefined ? null : new Date(Math.max(now, Date.parse(e.ends) - next * DAY)).toISOString();
  }
  const wait = REMIND_AFTER[e.reminders || 0];
  return wait === undefined ? null : new Date(Date.parse(e.toldAt) + wait).toISOString();
}

// ---------- the words ----------

const laneName = (t, lane) => { const k = `platform.${lane}`; const s = t(k); return s === k ? lane : s; };
const joinNames = (t, names) => (names.length < 2 ? names[0] || '' : `${names.slice(0, -1).join(', ')} ${t('msg.and')} ${names[names.length - 1]}`);

function when(iso, { locale, timeZone }, withTime) {
  const opts = { timeZone, day: 'numeric', month: 'long', ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : { weekday: 'long' }) };
  try { return new Date(iso).toLocaleString(locale === 'en' ? 'en-GB' : locale, opts); } catch { return new Date(iso).toLocaleString('en-GB', { ...opts, timeZone: 'UTC' }); }
}

// One line for one cause. `names`: every project it concerns.
function line(c, names, { t, now, reminder, ...loc }) {
  const who = names.filter(Boolean).length ? `${joinNames(t, names.filter(Boolean))}. ` : '';
  if (c.cause.startsWith('backup.')) return `${t(`msg.${c.cause}`)}${c.since ? ` ${t('msg.since', { when: when(c.since, loc, true) })}` : ''}`;
  const lane = c.lane ? laneName(t, c.lane) : t('msg.network');
  if (c.kind === 'login') {
    const over = Date.parse(c.ends) <= now;
    const head = over ? t('msg.login.over', { lane }) : t('msg.login.ends', { lane, day: when(c.ends, loc, false) });
    const wait = c.count ? ` ${t(c.count === 1 ? 'msg.login.posts.one' : 'msg.login.posts.many', { n: c.count })}` : '';
    return `${who}${head}${wait}`;
  }
  if (c.cause === 'renew') return `${who}${t('msg.renew', { lane })}`;
  const key = `msg.why.${c.cause.replace(/^failure\.|^issue\./, '')}`;
  const why = t(key, { lane }) === key ? '' : ` ${t(key, { lane })}`;
  const old = c.since && now - Date.parse(c.since) > 2 * HOUR;
  const head = t(`msg.failed.${c.count === 1 ? 'one' : 'many'}`, { n: c.count, lane });
  return `${who}${reminder ? `${t('msg.still')} ` : ''}${head}${why}${old ? ` ${t('msg.since', { when: when(c.since, loc, true) })}` : ''}`;
}

function words() {
  let posting = {};
  try { posting = getPosting() || {}; } catch { /* defaults */ }
  const locale = posting.locale || 'en';
  return { t: makeT(locale), locale, timeZone: posting.defaultTimezone || 'UTC' };
}

const openOn = (t) => t(process.platform === 'darwin' || isMock() ? 'msg.open.mac' : 'msg.open.computer');

// ---------- the two places ----------

// Telegram's answer as one of a few codes. Its own words stay in the daemon log.
function telegramCode(res) {
  if (res.code === 'no_chat_id' || res.code === 'no_token') return 'not_connected';
  const m = String(res.message || '');
  if (/blocked by the user|deactivated/i.test(m)) return 'blocked';
  if (/chat not found/i.test(m)) return 'chat_gone';
  if (/unauthorized|not found/i.test(m)) return 'bot_refused';
  return 'unreachable';
}

// Which project's bot writes: the chosen one, else the first with a bot and a stored chat.
function telegramProject() {
  const ready = (id) => { try { return inProject(id, () => Boolean(ownerBotToken() && ownerChatId())); } catch { return false; } };
  const ids = activeProjectIds();
  const chosen = messageSettings().telegramProject;
  if (chosen && ids.includes(chosen) && ready(chosen)) return { id: chosen };
  const id = ids.find(ready);
  return id === undefined ? null : { id };
}

// Send one text to every place that is on. Never throws. A Telegram message that did not arrive is
// remembered, so that the Studio can say so and offer to send it again.
export async function deliver(text, { send = null, notify = null, only = null } = {}) {
  const s = messageSettings();
  const { t } = words();
  const out = {};
  if (s.mac && macAvailable() && only !== 'telegram') {
    try {
      if (notify) await notify('pendpost', text); else if (!isMock()) notifyMac('pendpost', text);
      out.mac = { ok: true };
    } catch (err) { out.mac = { ok: false, code: 'failed' }; logLine('warn', `message on this computer failed: ${err.message}`); }
  }
  if (s.telegram) {
    const p = telegramProject();
    const body = `${text}\n${openOn(t)}`;
    let res;
    try {
      if (!p) res = { ok: false, code: 'no_chat_id' };
      else if (!send && isMock()) res = { ok: true };
      else res = await inProject(p.id, () => (send || sendOwnerMessage)(body));
    } catch (err) { res = { ok: false, code: 'send_failed', message: err.message }; }
    out.telegram = res && res.ok ? { ok: true } : { ok: false, code: telegramCode(res || {}) };
    if (!out.telegram.ok) logLine('warn', `message to Telegram failed (${out.telegram.code})`);
  }
  if (Object.keys(out).length) {
    const at = new Date().toISOString();
    const ledger = readLedger();
    ledger.last = { ...(ledger.last || {}) };
    for (const [place, r] of Object.entries(out)) ledger.last[place] = { at, ...r };
    if (out.telegram) { if (out.telegram.ok) delete ledger.unsent; else ledger.unsent = { at, text }; }
    try { writeLedger(ledger); } catch (err) { logLine('warn', `message ledger failed: ${err.message}`); }
  }
  return out;
}

const arrived = (out) => Object.values(out).some((r) => r.ok);

export async function sendTestMessage(opts = {}) {
  const { t } = words();
  const places = await deliver(t('msg.test'), opts);
  return { ok: true, places, ...(Object.keys(places).length ? {} : { nowhere: true }) };
}

export async function resendTelegram(opts = {}) {
  const { unsent } = readLedger();
  if (!unsent) return errorBody('invalid_input', 'nothing is waiting to be sent again');
  const places = await deliver(unsent.text, { ...opts, only: 'telegram' });
  return { ok: true, places };
}

// ---------- one look ----------

let running = false;

export async function messagesTick({ now = Date.now(), send = null, notify = null } = {}) {
  if (running || isDevReadonly()) return { sent: 0 };
  if (!messageSettings().failures) return { sent: 0 };
  running = true;
  try {
    const { causes, unread } = await collectCauses(now);
    const ledger = readLedger();
    const seen = new Map(causes.map((c) => [c.key, c]));
    for (const [key, e] of Object.entries(ledger.entries)) {
      if (seen.has(key) || unread.has(key.split('|')[0])) { delete e.goneAt; continue; }
      if (!e.goneAt || Date.parse(e.goneAt) > now) e.goneAt = new Date(now).toISOString();
      else if (now - Date.parse(e.goneAt) >= GONE_MS) delete ledger.entries[key];
    }
    // A login that was renewed has another end date, so another key: its old line goes at once.
    for (const key of Object.keys(ledger.entries)) if (ledger.entries[key].kind === 'login' && !seen.has(key) && !unread.has(key.split('|')[0])) delete ledger.entries[key];
    for (const c of causes) {
      const e = ledger.entries[c.key] || (ledger.entries[c.key] = {});
      // Told "in the future": the clock was wrong then. Count from now.
      for (const k of ['toldAt', 'lastAt']) if (e[k] && Date.parse(e[k]) > now + HOUR) e[k] = new Date(now).toISOString();
      Object.assign(e, { kind: c.kind, project: c.project?.id ?? null, lane: c.lane, cause: c.cause, count: c.count, since: e.since || c.since || new Date(now).toISOString(), ...(c.ends ? { ends: c.ends } : {}) });
    }
    // One login in two projects is one line that names both. `mates`: the causes that share it.
    const mates = (c) => (c.print ? causes.filter((o) => o.print === c.print && o.lane === c.lane && o.cause === c.cause) : [c]);
    const due = [];
    const covered = new Set();
    for (const c of causes) {
      if (covered.has(c.key)) continue;
      const group = mates(c);
      group.forEach((g) => covered.add(g.key));
      const entries = group.map((g) => ledger.entries[g.key]);
      // A project that joins a login already told keeps that login's clock and stays quiet.
      const told = entries.find((e) => e.toldAt);
      if (told) for (const e of entries) if (!e.toldAt) Object.assign(e, { toldAt: told.toldAt, reminders: told.reminders, step: told.step, muted: told.muted });
      const recent = (ledger.again[group[0].key] || []).filter((t) => now - t < DAY && t <= now);
      if (!told && recent.length >= AGAIN_PER_DAY) continue;
      if (entries.some((e) => isDue(e, now))) due.push({ group, entries, reminder: Boolean(told) });
    }
    let sent = 0;
    if (due.length) {
      const w = words();
      const shared = new Map();
      for (const { group } of due) if (group[0].print) shared.set(group[0].key, sharingProjects(group[0]));
      const lines = due.map(({ group, reminder }) => {
        const names = [...new Set([...group.map((g) => g.project?.name), ...(shared.get(group[0].key) || [])])];
        const c = { ...group[0], count: group.reduce((n, g) => n + g.count, 0) };
        return line(c, names, { ...w, now, reminder });
      });
      if (lines.length > LINES) lines.splice(LINES - 1, lines.length, w.t('msg.more', { n: lines.length - LINES + 1 }));
      // The ledger first, in memory: deliver() writes its own part of the file.
      writeLedger(ledger);
      const wasMuted = new Map(Object.entries(ledger.entries).map(([k, e]) => [k, e.muted]));
      const out = await deliver(lines.join('\n'), { send, notify });
      // What the owner did while it was being sent stands.
      if (!messageSettings().failures) return { sent: arrived(out) ? 1 : 0, causes: causes.length };
      for (const [k, e] of Object.entries(readLedger().entries)) if (ledger.entries[k] && e.muted !== wasMuted.get(k)) ledger.entries[k].muted = e.muted;
      if (arrived(out)) {
        const at = new Date(now).toISOString();
        const fresh = readLedger();
        for (const { entries, reminder } of due) for (const e of entries) {
          delete e.tries; delete e.tryAt;
          if (e.kind === 'login') { e.step = loginStep(e.ends, now); e.toldAt = at; }
          else if (reminder) e.reminders = (e.reminders || 0) + 1;
          else e.toldAt = at;
          e.lastAt = at;
          e.places = Object.keys(out).filter((p) => out[p].ok);
        }
        for (const { group, reminder } of due) if (!reminder) ledger.again[group[0].key] = [...(ledger.again[group[0].key] || []).filter((t) => now - t < DAY && t <= now), now];
        ledger.last = fresh.last;
        if (fresh.unsent) ledger.unsent = fresh.unsent; else delete ledger.unsent;
        sent = 1;
      } else {
        const fresh = readLedger();
        ledger.last = fresh.last;
        if (fresh.unsent) ledger.unsent = fresh.unsent;
        for (const { entries } of due) for (const e of entries) {
          e.tries = (e.tries || 0) + 1;
          e.tryAt = new Date(now + TRY_AFTER[Math.min(e.tries, TRY_AFTER.length) - 1]).toISOString();
        }
      }
    }
    for (const [k, list] of Object.entries(ledger.again)) if (!Array.isArray(list) || !list.some((t) => now - t < DAY && t <= now)) delete ledger.again[k];
    writeLedger(ledger);
    return { sent, causes: causes.length };
  } catch (err) {
    logLine('warn', `messages failed: ${err.message}`);
    return { sent: 0, error: true };
  } finally { running = false; }
}

// Every active project that uses this very login, whether or not a post of it failed yet.
function sharingProjects(c) {
  const out = [];
  for (const p of projects()) {
    try { if (inProject(p.id, () => loginPrint(c.lane)) === c.print) out.push(p.name); } catch { /* unreadable: leave it out */ }
  }
  return out;
}

// "No more reminders" for one cause (and "Remind me again").
export function muteCause({ key, muted = true } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance does not change the messages');
  const ledger = readLedger();
  const e = typeof key === 'string' && Object.hasOwn(ledger.entries, key) ? ledger.entries[key] : null;
  if (!e || typeof muted !== 'boolean') return errorBody('invalid_input', 'unknown cause');
  // One login in two projects is one line, so its reminders stop for both.
  const print = (x) => { try { return LOGIN_CAUSES.has(x.cause) && activeProjectIds().includes(x.project) ? inProject(x.project, () => loginPrint(x.lane)) : null; } catch { return null; } };
  const mine = print(e);
  for (const o of Object.values(ledger.entries)) if (o === e || (mine && o.lane === e.lane && o.cause === e.cause && print(o) === mine)) o.muted = muted;
  writeLedger(ledger);
  return { ok: true, ...messagesStatus() };
}

// ---------- connecting the owner's Telegram ----------

// Private chats found on the last look, by a random name. The chat id stays in this process.
const candidates = new Map();
const CANDIDATE_MS = 15 * 60 * 1000;

function botProjects() {
  return projects().map((p) => {
    try { return inProject(p.id, () => ({ id: p.id, name: p.name, bot: Boolean(ownerBotToken()), chat: Boolean(ownerChatId()) })); } catch { return { id: p.id, name: p.name, bot: false, chat: false }; }
  });
}

export async function findTelegramChats({ project = null, fetchImpl = null } = {}) {
  const p = botProjects().find((x) => x.bot && (project === null || x.id === project));
  if (!p) return errorBody('not_configured', 'no project has a Telegram bot');
  if (isMock() && !fetchImpl) {
    const ref = crypto.randomUUID();
    candidates.set(ref, { project: p.id, chatId: '1000001', name: 'Nora Keller', at: Date.now() });
    return { ok: true, bot: 'alpenrad_bot', project: p.id, chats: [{ ref, name: 'Nora Keller', at: new Date().toISOString() }] };
  }
  const token = inProject(p.id, () => ownerBotToken());
  const call = async (method) => {
    const res = await (fetchImpl || fetch)(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(10000) });
    const data = await res.json();
    if (!data || data.ok !== true) throw new Error('refused');
    return data.result;
  };
  try {
    const me = await call('getMe');
    // Read without an offset: nothing is marked as read, so the comment reader still sees it all.
    const updates = await call('getUpdates?allowed_updates=["message"]&limit=100');
    const byChat = new Map();
    for (const u of Array.isArray(updates) ? updates : []) {
      const chat = u?.message?.chat;
      if (chat?.type !== 'private' || !chat.id) continue;
      const name = [chat.first_name, chat.last_name].filter(Boolean).join(' ').slice(0, 80) || (chat.username ? `@${chat.username}` : '?');
      byChat.delete(String(chat.id));
      byChat.set(String(chat.id), { name, at: Number(u.message.date) > 0 ? new Date(u.message.date * 1000).toISOString() : null });
    }
    for (const [ref, c] of candidates) if (Date.now() - c.at > CANDIDATE_MS) candidates.delete(ref);
    const chats = [...byChat].reverse().slice(0, 5).map(([chatId, { name, at }]) => {
      const ref = crypto.randomUUID();
      candidates.set(ref, { project: p.id, chatId, name, at: Date.now() });
      return { ref, name, at };
    });
    return { ok: true, bot: String(me?.username || ''), project: p.id, chats };
  } catch {
    // The token is part of the address, so the error itself is never passed on or logged.
    return errorBody('engine_failure', 'Telegram did not answer for this bot');
  }
}

// "Yes, that is me": only now is the chat stored, in its project, and Telegram switched on.
export function confirmTelegramChat({ ref } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance does not change the messages');
  const c = typeof ref === 'string' ? candidates.get(ref) : null;
  if (!c || Date.now() - c.at > CANDIDATE_MS) return errorBody('invalid_input', 'that chat is no longer known, search again');
  const saved = inProject(c.project, () => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { notify: { telegramChatId: c.chatId } } }, [CONFIG_OWNER_ACTION]: true }));
  if (!saved || saved.ok !== true) return saved || errorBody('engine_failure', 'the chat could not be stored');
  candidates.clear();
  writeJson(SETTINGS_FILE(), { ...readJson(SETTINGS_FILE()), telegram: true, telegramProject: c.project, telegramName: c.name });
  return { ok: true, ...messagesStatus() };
}

// ---------- what others may see ----------

function causesView(now = Date.now()) {
  const names = new Map(projects().map((p) => [p.id, p.name]));
  return Object.entries(readLedger().entries).filter(([, e]) => !e.goneAt).map(([key, e]) => ({
    key, kind: e.kind, project: e.project, projectName: names.get(e.project) ?? null, lane: e.lane, cause: e.cause, count: e.count, since: e.since,
    ...(e.ends ? { ends: e.ends } : {}), toldAt: e.lastAt || e.toldAt || null, places: e.places || [], nextAt: nextMessageAt(e, now), muted: e.muted === true,
  }));
}

// What the Studio shows: every cause there is now, whether or not messages are on, each with what the
// ledger knows about it. `also`: the other projects that use the same login.
export async function messagesOverview(now = Date.now()) {
  const { causes } = await collectCauses(now);
  const known = new Map(causesView(now).map((c) => [c.key, c]));
  return {
    ...messagesStatus(),
    causes: causes.map((c) => ({
      ...(known.get(c.key) || { toldAt: null, places: [], nextAt: null, muted: false }),
      key: c.key, kind: c.kind, project: c.project?.id ?? null, projectName: c.project?.name ?? null, lane: c.lane, cause: c.cause, count: c.count, since: known.get(c.key)?.since || c.since,
      ...(c.ends ? { ends: c.ends } : {}),
      ...(c.print ? { also: sharingProjects(c).filter((n) => n !== c.project?.name) } : {}),
    })),
  };
}

export function messagesStatus() {
  const s = messageSettings();
  const ledger = readLedger();
  const bots = botProjects();
  const p = telegramProject();
  return {
    ok: true,
    settings: Object.fromEntries(Object.keys(SWITCHES).map((k) => [k, s[k]])),
    mac: { available: macAvailable(), last: ledger.last?.mac || null },
    telegram: {
      connected: Boolean(p),
      project: p ? p.id : null,
      projectName: p ? (bots.find((b) => b.id === p.id)?.name ?? null) : null,
      name: p && p.id === s.telegramProject ? s.telegramName : null,
      bots: bots.filter((b) => b.bot).map(({ id, name }) => ({ id, name })),
      last: ledger.last?.telegram || null,
      unsent: Boolean(ledger.unsent),
    },
    causes: causesView(),
  };
}

// The agent's view (pendpost_health): what was told, when, and when next. No name, no chat.
export function messagesForAgents() {
  const s = messageSettings();
  return { on: s.failures, places: ['mac', 'telegram'].filter((k) => s[k]), causes: causesView() };
}
