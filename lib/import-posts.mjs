// import-posts.mjs - posts from a table (docs/ux/s3-bulk-frame.md, T and "Proposed engine rules").
//
// One check for the Studio, the API and an agent: `check: true` answers with every row, what it would
// become, what stops it and what is worth a look, and writes nothing and asks no server. Without it the
// good rows go into the plan as drafts, the others stay out and are named. A post that is here already is
// never changed. Behind posting.beta.bulkImport; only the way back (undoImport) works without the switch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import { ERROR_CODES, REPO_ROOT, breather, errorBody, logLine } from './util.mjs';
import { betaOn, getPosting } from './config.mjs';
import { BULK_DEFAULTS } from './bulk-settings.mjs';
import { TABLE_MAX_BYTES, TABLE_MAX_ROWS, readTable, writeXlsx } from './table-read.mjs';
import { COLUMNS, OWN_FIELDS, TEMPLATE_COLUMNS, headScore, isExcelError, readHead, readRows } from './import-table.mjs';
import { fetchPicture, isWebAddress, keepPicture, pictureAddressProblem } from './web-picture.mjs';
import { rendersDir } from './assets.mjs';
import { effectiveLaneText } from './capabilities.mjs';
import { bare, eachLink } from './utm.mjs';
import { postPlatforms } from './network-betas.mjs';
import { ALL_PLATFORM_ID_FIELDS, loadManifest, normalizePost, postContentHash, postRev } from './plans.mjs';
import { mutatePlan } from './planWrite.mjs';
import { isUnconfirmedHold, pendingLane } from './publish-hold.mjs';
import { appendActivity } from './scheduler.mjs';
import { clashKept, clashWarningOn, dropKept, projectBook, withSlotLock } from './slot-store.mjs';
import { postLabel, slotKey, validZone, wallClock, zonedInstant } from './slots.mjs';
import { readUploadSource } from './studio-token.mjs';
import {
  ID_RE, TRASH_TTL_MS, archivedCampaign, findPlanEntry, inFlightGuard, lanePreflight, newPlanPost, preflightContext, preparePost,
  readTrash, requireActor, trashEntryFor, trashPathFor, writeTrash,
} from './writes.mjs';

const PICTURES_AT_ONCE = 6;
const PICTURES_TIME_MS = 120_000;
const PICTURES_TOTAL_BYTES = 500 * 1024 * 1024;
// A text no network takes (the reader cuts a cell there, so it may not be whole), and more text than a year of posts: an .xlsx can name one long text a thousand times.
const TEXT_MAX = 100_000;
const TABLE_TEXT_MAX = 5_000_000;
const VIDEO = /\.(?:mp4|mov)$/i;
const MEDIA = /\.(?:mp4|mov|jpe?g|png|webp|gif)$/i;

const OFF = () => errorBody('disabled', 'importing posts from a table is switched off for this project (Planner, settings, "Import posts from a table"). Nothing was read or written.');
const bulkSettings = () => ({ ...BULK_DEFAULTS, ...(getPosting().bulk || {}) });

// ---------- reading what was sent ----------

const TABLE_WORDS = {
  empty: 'the table is empty: there is no row under the column names',
  numbers: 'a Numbers file cannot be read: in Numbers choose File, Export To, CSV',
  old_excel: 'this Excel file is locked with a password or in the old .xls format: save it as .xlsx or CSV',
  too_large: 'the file is too large: 3 MB is the limit, an Excel file may not unpack to more than 40 MB',
  too_many_rows: `the table has more than ${TABLE_MAX_ROWS} rows, nothing was read: split it up`,
  unreadable: 'this file is no table pendpost can read: send CSV or .xlsx',
};
const refused = (reason, message, extra = {}) => ({ error: errorBody('invalid_input', `${message}. Nothing was written.`, { reason, ...extra }) });
const FIELD_NAMES = Object.keys(COLUMNS);

// { rows, head, how } or { error }. Exactly one source: data (base64), table (text), rows (objects), file (a path in
// the project's folder, for an agent).
function readSource({ name = '', data, table, rows, file, encoding, separator }) {
  const given = [data, table, rows, file].filter((x) => x !== undefined && x !== null);
  if (given.length !== 1) return refused('source', 'send exactly one of rows, table, data or file');
  if (rows != null) {
    if (!Array.isArray(rows) || !rows.length) return refused('empty', 'rows must be a list with at least one row');
    if (rows.length > TABLE_MAX_ROWS) return refused('too_many_rows', TABLE_WORDS.too_many_rows, { max: TABLE_MAX_ROWS, rows: rows.length });
    const odd = rows.findIndex((r) => !r || typeof r !== 'object' || Array.isArray(r) || Object.entries(r).some(([k, v]) => !FIELD_NAMES.includes(k)
      || !(v === null || typeof v === 'string' || (k === 'network' && Array.isArray(v) && v.every((x) => typeof x === 'string')))));
    if (odd >= 0) return refused('columns', `rows[${odd}] must be an object with only these texts: ${FIELD_NAMES.join(', ')}`);
    const map = Object.fromEntries(FIELD_NAMES.map((f, i) => [f, i]));
    return {
      head: { format: 'template', map, missing: [], unused: [] },
      rows: rows.map((r, i) => ({ n: i + 1, cells: FIELD_NAMES.map((f) => (Array.isArray(r[f]) ? r[f].join(', ') : r[f] ?? '')) })),
      how: { kind: 'rows', encoding: null, separator: null },
    };
  }
  let buf;
  if (table != null) {
    if (typeof table !== 'string') return refused('unreadable', 'table must be a text');
    buf = Buffer.from(table, 'utf8');
  } else if (data != null) {
    if (typeof data !== 'string' || data.length > TABLE_MAX_BYTES * 1.4) return refused('too_large', TABLE_WORDS.too_large);
    buf = Buffer.from(data, 'base64');
  } else {
    const got = projectFile(file);
    if (got.error) return got;
    buf = got.buf;
    name = name || path.basename(String(file));
  }
  const got = readTable(buf, { name: String(name), encoding, separator, score: headScore });
  if (!got.ok) return refused(got.code, TABLE_WORDS[got.code] || TABLE_WORDS.unreadable, got.params);
  const head = readHead(got.rows[0].cells);
  if (head.missing.length) {
    const words = head.missing.map((f) => TEMPLATE_COLUMNS.en[FIELD_NAMES.indexOf(f)]).join(', ');
    return refused('columns', `the table has no column named ${words}. pendpost reads one format: ${TEMPLATE_COLUMNS.en.join(', ')} (or in German ${TEMPLATE_COLUMNS.de.join(', ')}). For any other table an agent sends rows`, { missing: head.missing, found: got.rows[0].cells.map((c) => c.trim().slice(0, 60)).filter(Boolean) });
  }
  if (got.rows.length < 2) return refused('empty', TABLE_WORDS.empty);
  let size = 0;
  for (const r of got.rows) for (const c of r.cells) size += String(c ?? '').length;
  if (size > TABLE_TEXT_MAX) return refused('too_large', TABLE_WORDS.too_large);
  return { head, rows: got.rows.slice(1), how: got.how };
}

// An agent may name a table that lies in this project's folder, and nothing else on the computer.
function projectFile(file) {
  const no = () => refused('file', 'that file is not a table in this project\'s folder: send the rows instead');
  if (typeof file !== 'string' || !file || file.includes('\u0000') || !/\.(?:csv|tsv|txt|xlsx)$/i.test(file)) return no();
  const root = activeRoot();
  let real;
  try {
    real = fs.realpathSync(path.resolve(root, file));
    if (!real.startsWith(fs.realpathSync(root) + path.sep)) return no();
    if (fs.statSync(real).size > TABLE_MAX_BYTES) return refused('too_large', TABLE_WORDS.too_large);
  } catch { return no(); }
  const got = readUploadSource(real, [root, REPO_ROOT]);
  return got.ok ? { buf: got.buf } : no();
}

// ---------- judging every row ----------

// The words of a post on each of its networks, without tracking: what makes two posts the same.
const words = (post) => [...(post.platforms || [])].sort().map((lane) => {
  const own = lane === 'youtube' ? post.description : '';
  return `${lane}\u0000${eachLink(own || effectiveLaneText(post, lane) || post.body || '', bare).replace(/\s+/g, ' ').trim()}`;
}).join('\u0001');
const minute = (iso) => { const ms = Date.parse(iso || ''); return Number.isFinite(ms) ? Math.floor(ms / 60_000) : null; };

function loadPlans() {
  const { plans, error } = loadManifest();
  if (error) return { error: errorBody('manifest_error', error) };
  const out = new Map();
  for (const entry of plans) {
    const absPlan = path.resolve(activeRoot(), entry.path);
    let plan = null;
    try { plan = JSON.parse(fs.readFileSync(absPlan, 'utf8')); } catch { /* named when it is the one to write to */ }
    out.set(entry.id, { entry, absPlan, plan });
  }
  return { plans: out };
}

// The library by name, so a table that says "Noon.JPG" finds noon.jpg. Only a bare name is looked up:
// a path in a cell never leads anywhere.
function library() {
  const files = new Map();
  try { for (const f of fs.readdirSync(rendersDir())) if (MEDIA.test(f) && !f.startsWith('.')) files.set(f.normalize('NFC').toLowerCase(), f); } catch { /* no library yet */ }
  return files;
}

function mediaOf(row, files) {
  const pics = row.pictures.map((name) => {
    if (isWebAddress(name)) return { name, url: name };
    const file = files.get(path.basename(name.replace(/\\/g, '/')).normalize('NFC').toLowerCase());
    return file ? { name, file } : { name, missing: true };
  });
  const here = pics.filter((p) => p.file);
  const isVideo = pics.length === 1 && VIDEO.test(pics[0].file || pics[0].name.split(/[?#]/)[0]);
  const reel = row.networks.some((n) => ['instagram', 'facebook', 'tiktok'].includes(n));
  const type = !pics.length ? 'text' : pics.length > 1 ? 'carousel' : isVideo ? (reel ? 'reel' : 'video') : 'image';
  const fields = {};
  if (type === 'carousel') { if (here.length) fields.mediaItems = here.map((p) => ({ path: `data/media/${p.file}` })); } else if (here.length) fields.path = `data/media/${here[0].file}`;
  return { pics, type, fields };
}
const EXPORT_TYPES = ['reel', 'story', 'video', 'text', 'youtube-short', 'youtube-longform', 'carousel', 'image', 'nostr-longform'];

async function judge(source, opts) {
  const { campaign, actor, order, networks, fixes, now = Date.now(), fetched = new Map() } = opts;
  const skip = new Set((opts.skip || []).map(String));
  const loaded = loadPlans();
  if (loaded.error) return { error: loaded.error };
  const { plans } = loaded;
  const target = plans.get(campaign);
  if (!target) return { error: errorBody('unknown_campaign', `unknown campaign: ${campaign}`) };
  const archived = archivedCampaign(target.entry);
  if (archived) return { error: archived };
  if (!target.plan) return { error: errorBody('manifest_error', `the plan of ${campaign} cannot be read`) };

  const known = postPlatforms();
  const read = readRows({ rows: source.rows, head: source.head, encoding: source.how.encoding, order, networks, fixes, known });
  const settings = bulkSettings();
  const book = projectBook({ now });
  const files = library();

  // What is here already.
  const ids = new Map([...plans].map(([id, p]) => [id, new Map((p.plan?.posts || []).filter((x) => x && typeof x === 'object').map((x) => [x.id, x]))]));
  const byKey = new Map(); const byWords = new Map();
  for (const [c, posts] of ids) for (const p of posts.values()) {
    if (p.imported?.key) byKey.set(p.imported.key, { campaign: c, post: p });
    const w = words(p);
    if (!byWords.has(w)) byWords.set(w, []);
    byWords.get(w).push({ campaign: c, post: p });
  }
  const dayIn = (ms, zone) => { const w = wallClock(ms, zone); return `${w.y}-${w.m}-${w.d}`; };

  const seen = new Map(); // key or words+minute -> row number
  const taken = new Map([...ids].map(([c, posts]) => [c, new Set(posts.keys())]));
  const out = [];
  const breathe = breather();
  for (const row of read.rows) {
    await breathe(); // eslint-disable-line no-await-in-loop
    const faults = []; const looks = []; const notes = [];
    const fault = (code, params = {}) => faults.push({ code, params });
    const look = (code, params = {}) => looks.push({ code, params });
    const note = (code, params = {}) => notes.push({ code, params });

    // The campaign: the chosen one. A table from "Your data" names its own, if that one still takes posts.
    let to = campaign;
    if (row.campaign) {
      const own = [...plans.values()].find((p) => p.plan && (p.plan.name || p.entry.id) === row.campaign) || plans.get(row.campaign);
      if (own?.plan && !archivedCampaign(own.entry)) to = own.entry.id; else note('campaign', { name: row.campaign.slice(0, 80) });
    }
    const zone = (row.zone && validZone(row.zone) === row.zone && row.zone) || book.zoneOf(to);
    const instant = (w) => zonedInstant({ y: w.y, m: w.m, d: w.d, hh: w.hh, mm: w.mm }, zone);
    const iso = (w) => (w.hh === undefined ? null : new Date(instant(w)).toISOString());

    for (const b of row.badNetworks) fault('network', b);
    if (!row.networks.length && !row.badNetworks.length) fault('no_network');
    if (isExcelError(row.text)) fault('excel_error', { value: row.text });
    const { pics, type: guessed, fields: media } = mediaOf(row, files);
    const type = row.type && EXPORT_TYPES.includes(row.type) && !row.fixed.networks ? row.type : guessed;
    if (!row.text && !(type === 'story' && pics.length)) fault('no_text');
    const { when } = row;
    let at = null; let day = null;
    if (when.kind === 'bad') fault('date', { value: row.whenRaw });
    else if (when.kind === 'order') fault('date_order', { value: row.whenRaw, day: when.day, month: when.month, dayAt: iso(when.day), monthAt: iso(when.month) });
    else if (when.kind === 'at') at = when.ms;
    else if (when.kind === 'clock') at = instant(when);
    else if (when.kind === 'day') day = { y: when.y, m: when.m, d: when.d };

    // The night the clocks change has an hour that does not exist: say which one it became.
    if (when.kind === 'clock') { const c = wallClock(at, zone); if (c.hh !== when.hh || c.mm !== when.mm) note('clock', { at: new Date(at).toISOString() }); }

    // The post as it would be stored: cleaned and with link tracking, by the gates of every new post.
    const long = [row.text, row.firstComment, ...Object.values(row.own)].some((x) => x.length >= TEXT_MAX);
    if (long) fault('invalid', { message: `a text has ${TEXT_MAX} or more characters` });
    const text = long || isExcelError(row.text) ? '' : row.text;
    const fields = { type, platforms: row.networks, caption: text, ...media };
    if (row.firstComment) fields.firstComment = isExcelError(row.firstComment) ? '' : row.firstComment;
    if (row.title) fields.title = row.title;
    if (row.link) fields.link = row.link;
    if (row.altText) fields.altText = row.altText;
    for (const [lane, t] of Object.entries(row.own)) if (row.networks.includes(lane)) fields[OWN_FIELDS[lane]] = t;
    let id = row.id && ID_RE.test(row.id) ? row.id : `t-${row.key}`;
    if (taken.get(to).has(id)) id = `t-${row.key}`;
    for (let i = 2; taken.get(to).has(id); i += 1) id = `t-${row.key}-${i}`;
    let post = null;
    if (row.networks.length && !long) {
      const prepared = preparePost({ id, ...fields, scheduledAt: new Date(at ?? now).toISOString() }, to);
      if (prepared.error) fault('invalid', { message: prepared.error.message });
      else try { post = newPlanPost(prepared.post, actor); } catch (err) { fault('invalid', { message: err.message }); }
    }

    // Here already: the same post of "Your data", the same row of an earlier import, or the same
    // networks, minute and words. A row mended here and added is the same row when it is asked again.
    let state = null; let where = null; let differs = false;
    const w = post ? words(post) : null;
    const same = w ? byWords.get(w) || [] : [];
    const hit = (h) => { state = 'here'; where = { campaign: h.campaign, postId: h.post.id }; };
    if (row.published) state = 'published';
    else if (row.id && ids.get(to).has(row.id)) { const p = ids.get(to).get(row.id); hit({ campaign: to, post: p }); differs = Boolean(w) && words(p) !== w; }
    else if (byKey.has(row.key)) { const h = byKey.get(row.key); hit(h); differs = (row.fixed.text || row.fixed.networks) && Boolean(w) && words(h.post) !== w; }
    else if (at !== null) { const m = Math.floor(at / 60_000); const h = same.find((x) => minute(x.post.scheduledAt) === m); if (h) hit(h); }
    else if (day) { const d = `${day.y}-${day.m}-${day.d}`; const h = same.find((x) => Number.isFinite(Date.parse(x.post.scheduledAt || '')) && dayIn(Date.parse(x.post.scheduledAt), zone) === d); if (h) hit(h); }
    else if (when.kind === 'none' && !when.asked && text && same.length) hit(same[0]);
    if (!state && text) {
      const marks = [`w ${w}@${at !== null ? Math.floor(at / 60_000) : day ? `${day.y}-${day.m}-${day.d}` : ''}`];
      if (!row.fixed.text && !row.fixed.when) marks.push(`k ${row.key}`);
      const first = marks.map((k) => seen.get(k)).find((x) => x !== undefined);
      if (first !== undefined && w && when.kind !== 'bad' && when.kind !== 'order') { state = 'twice'; where = { row: first }; } else if (w) for (const k of marks) seen.set(k, row.n);
    }

    if (!state) {
      if (at !== null && at <= now) fault('past', { at: new Date(at).toISOString() });
      if (day) { const t = wallClock(now, zone); if (Date.UTC(day.y, day.m - 1, day.d) < Date.UTC(t.y, t.m - 1, t.d)) fault('past', { value: row.whenRaw }); }
      if (at === null && (day || when.kind === 'none') && !when.asked && settings.noTime === 'out') fault('no_time');
    }
    for (const p of pics) {
      if (p.url) {
        const problem = fetched.has(p.url) ? fetched.get(p.url).reason : await pictureAddressProblem(p.url);
        if (problem) { p.missing = true; look('picture_missing', { name: p.name.slice(0, 200), reason: problem }); } else note('web_picture', { url: p.url.slice(0, 300) });
      } else if (p.missing) look('picture_missing', { name: p.name.slice(0, 200) });
    }
    if (row.lostEmoji) look('emoji_lost');
    const skipped = !state && (skip.has(String(row.n)) || skip.has('all'));
    const good = !state && !faults.length && !skipped && post;
    if (good) taken.get(to).add(id);
    out.push({ row, post, to, zone, at, day, pics, faults, looks, notes, state, where, differs, skipped, good: Boolean(good), slot: false });
  }

  // Times of their own stand first, then the others take what is free, in the order of the table.
  const put = (r) => book.put({ campaign: r.to, postId: r.post.id, lanes: r.post.platforms, ms: r.at, label: postLabel(r.post) });
  for (const r of out) if (r.good && r.at !== null) put(r);
  for (const r of out) {
    if (!r.good || r.at !== null) continue;
    const free = r.day
      ? book.slotsOf({ date: r.day, campaign: r.to, platforms: r.post.platforms }).find((s) => !s.taken)?.at
      : book.next({ campaign: r.to, platforms: r.post.platforms })?.at;
    if (!free) { r.faults.push({ code: 'no_free_time', params: { value: r.row.whenRaw } }); r.good = false; continue; }
    r.at = Date.parse(free); r.slot = true;
    r.notes.push({ code: 'slot', params: { at: free } });
    put(r);
  }

  // What is worth a look. None of it keeps a row out.
  const perDay = new Map();
  const dayKey = (lane, ms, zone) => `${lane} ${dayIn(ms, zone)}`;
  for (const [c, posts] of ids) for (const p of posts.values()) {
    const ms = Date.parse(p.scheduledAt || '');
    if (!Number.isFinite(ms) || p.radarReplyTo || p.approval === 'rejected' || p.executionMode === 'parked') continue;
    for (const lane of p.platforms || []) { const k = dayKey(lane, ms, book.zoneOf(c)); perDay.set(k, (perDay.get(k) || 0) + 1); }
  }
  const kept = clashKept();
  const ctx = preflightContext({});
  for (const r of out.filter((x) => x.good).sort((a, b) => a.at - b.at)) {
    await breathe(); // eslint-disable-line no-await-in-loop
    r.post.scheduledAt = new Date(r.at).toISOString();
    const view = normalizePost(plans.get(r.to).entry, plans.get(r.to).plan, r.post, now);
    const off = [];
    for (const lane of r.post.platforms) {
      const { problemCodes, needsSetup } = lanePreflight(view, lane, { ...ctx, now, captionLen: (view.caption || '').length });
      if (needsSetup) off.push(lane);
      for (const p of problemCodes.filter(Boolean)) {
        if (/TooLong/.test(p.code)) r.looks.push({ code: 'too_long', params: { network: lane, ...p.params, over: Number(p.params.length ?? p.params.bytes) - Number(p.params.max), problem: p.code } });
        else if (p.code === 'validate.igNeedsMedia') r.looks.push({ code: 'needs_picture', params: { network: lane } });
        // A draft all the same, but it could not be approved like this, so it says so before it comes in.
        else if (p.code === 'validate.imageTypeLane') r.looks.push({ code: 'no_image', params: { network: lane } });
        else if (p.code === 'validate.carouselLaneUnsupported') r.looks.push({ code: 'no_carousel', params: { network: lane } });
      }
    }
    if (off.length) r.notes.push({ code: 'not_connected', params: { networks: off } });
    const clash = clashWarningOn() ? book.clashesOf(slotKey(r.to, r.post.id), kept)[0] : null;
    if (clash) r.looks.push({ code: 'same_minute', params: { campaign: clash.campaign, postId: clash.postId, title: clash.title ?? clash.label ?? null } });
    let full = null;
    for (const lane of r.post.platforms) {
      const k = dayKey(lane, r.at, r.zone);
      const count = (perDay.get(k) || 0) + 1;
      perDay.set(k, count);
      if (count > settings.dayMax && !full) full = { network: lane, count, max: settings.dayMax, day: k.slice(lane.length + 1) };
    }
    if (full) r.looks.push({ code: 'day_full', params: full });
  }
  return { rows: out, read, plans };
}

// ---------- the answer ----------

const stateOf = (r) => r.state || (r.faults.length ? 'fault' : 'add');
function view(r) {
  const p = r.post || {};
  const own = Object.fromEntries(Object.keys(r.row.own).filter((lane) => p[OWN_FIELDS[lane]]).map((lane) => [lane, p[OWN_FIELDS[lane]]]));
  return {
    n: r.row.n, lines: r.row.lines, state: stateOf(r), skipped: r.skipped, campaign: r.to, postId: p.id || null, type: p.type || null,
    networks: r.row.networks, scheduledAt: r.at !== null && !(r.faults.length && r.slot) ? new Date(r.at).toISOString() : null, slot: r.slot, whenText: r.row.whenRaw,
    text: p.caption ?? r.row.text, own, firstComment: p.firstComment ?? r.row.firstComment, title: p.title || null,
    pictures: r.pics.map((x) => ({ name: x.name, file: x.file || null, url: x.url || null, missing: x.missing === true })),
    faults: r.faults, looks: r.looks, notes: r.notes, ...(r.where ? { where: r.where } : {}), ...(r.differs ? { differs: true } : {}),
  };
}
const counts = (rows) => {
  const n = (f) => rows.filter(f).length;
  return {
    rows: rows.length, add: n((r) => r.good), faults: n((r) => stateOf(r) === 'fault' && !r.skipped), looks: n((r) => r.good && r.looks.length > 0),
    here: n((r) => r.state === 'here'), published: n((r) => r.state === 'published'), twice: n((r) => r.state === 'twice'), skipped: n((r) => r.skipped),
  };
};
// What exactly would be written. The same mark on the write means: what was seen is what goes in.
const markOf = (rows) => crypto.createHash('sha256').update(JSON.stringify(rows.map((r) => [r.row.n, stateOf(r), r.good, r.to, r.good ? [r.post.id, r.at, postContentHash(r.post)] : null]))).digest('hex').slice(0, 20);
const answer = (source, judged, name) => ({
  name: String(name || '').slice(0, 200) || null, how: source.how, format: source.head.format, unused: source.head.unused,
  order: judged.read.order, settledBy: judged.read.settledBy, asksOrder: judged.read.asks,
  counts: counts(judged.rows), rows: judged.rows.map(view), mark: markOf(judged.rows),
});

const shapeError = ({ order, networks, fixes, skip }) => {
  const plain = (o) => o === undefined || o === null || (typeof o === 'object' && !Array.isArray(o));
  if (order != null && !['day', 'month'].includes(order)) return "order must be 'day' or 'month' (which number comes first in 03/04/2027)";
  if (!plain(networks) || Object.values(networks || {}).some((v) => typeof v !== 'string')) return 'networks must be an object { "word in the table": "network id" }';
  if (skip != null && !(Array.isArray(skip) && skip.length <= TABLE_MAX_ROWS)) return 'skip must be a list of row numbers';
  if (!plain(fixes)) return 'fixes must be an object { "row number": { date, time, networks, text, own, picture, firstComment } }';
  for (const [n, f] of Object.entries(fixes || {})) {
    const texts = ['date', 'time', 'text', 'picture', 'firstComment'];
    const okFix = f && plain(f) && Object.entries(f).every(([k, v]) => (texts.includes(k) ? v === null || (typeof v === 'string' && v.length <= 100_000)
      : k === 'networks' ? v === null || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
        : k === 'own' && plain(v) && Object.values(v || {}).every((x) => x === null || (typeof x === 'string' && x.length <= 100_000))));
    if (!okFix) return `fixes.${String(n).slice(0, 20)} may hold date, time, text, picture, firstComment (texts), networks (a list) and own ({ network: text })`;
  }
  return null;
};

// The same import sent twice at once waits for the first one.
const running = new Map();

// importId: an id the caller made for this one import. Sent again, after an answer that got lost, it
// says what came in the first time and adds nothing.
export async function importPosts(args = {}, seams = {}) {
  const { importId } = args;
  if (args.check === true || importId == null) return doImport({ ...args, importId: null }, seams);
  if (typeof importId !== 'string' || !/^[0-9a-f]{16}$/.test(importId)) return errorBody('invalid_input', 'importId must be 16 signs of 0-9 and a-f. Nothing was written.');
  const key = `${activeRoot()} ${importId}`;
  if (running.has(key)) return running.get(key);
  const run = doImport(args, seams).finally(() => running.delete(key));
  running.set(key, run);
  return run;
}

// What an import brought in, read from the plans.
function addedBefore(importId, judged) {
  const added = [];
  for (const [c, { plan }] of judged.plans) for (const p of plan?.posts || []) if (p?.imported?.id === importId) added.push({ n: p.imported.row ?? null, campaign: c, postId: p.id, scheduledAt: p.scheduledAt, slot: p.imported.slot === true, rev: postRev(p) });
  if (!added.length) return null;
  const went = new Set(added.map((a) => a.n));
  const rest = judged.rows.filter((r) => !went.has(r.row.n));
  const c = counts(rest);
  return { ok: true, importId, repeated: true, added: added.sort((a, b) => a.n - b.n), left: leftOf(rest), looks: [], counts: { ...c, rows: judged.rows.length, add: added.length } };
}
const leftOf = (rows) => rows.map((r) => ({ n: r.row.n, lines: r.row.lines, state: stateOf(r), skipped: r.skipped, faults: r.faults, ...(r.where ? { where: r.where } : {}) }));

async function doImport(args, seams) {
  if (!betaOn('bulkImport')) return OFF();
  const { campaign, name, check = false, mark = null, actor } = args;
  const bad = requireActor(actor);
  if (bad) return bad;
  if (typeof campaign !== 'string' || !ID_RE.test(campaign)) return errorBody('invalid_input', 'campaign must be a [a-zA-Z0-9_-]+ id');
  const odd = shapeError(args);
  if (odd) return errorBody('invalid_input', odd);
  const source = readSource(args);
  if (source.error) return source.error;
  const opts = { campaign, actor: actor.trim(), order: args.order || null, networks: args.networks || {}, fixes: args.fixes || {}, skip: args.skip || [] };
  const first = await judge(source, opts);
  if (first.error) return first.error;
  if (check === true) return { ok: true, check: true, ...answer(source, first, name) };
  const before = args.importId ? addedBefore(args.importId, first) : null;
  if (before) return before;
  const stale = (judged) => errorBody('stale_write', 'the plan changed since the check, so other posts would come in than the ones you saw. Nothing was written: look at the new answer and send it again.', answer(source, judged, name));
  if (mark && mark !== markOf(first.rows)) return stale(first);
  const nothing = (judged) => errorBody('invalid_input', 'no row can be added, nothing was written. rows says why.', { reason: 'nothing', ...answer(source, judged, name) });
  if (!first.rows.some((r) => r.good)) return nothing(first);

  // Pictures from the web, now that somebody said yes. One that cannot be fetched is missing, no more.
  const fetched = await fetchAll(first.rows.filter((r) => r.good).flatMap((r) => r.pics.filter((p) => p.url && !p.missing).map((p) => p.url)), seams);
  const importId = args.importId || crypto.randomBytes(8).toString('hex');
  const written = [];
  let judged;
  try {
    judged = await withSlotLock(async () => {
      const again = await judge(source, { ...opts, now: Date.now(), fetched: new Map([...fetched].filter(([, f]) => f.reason)) });
      if (again.error) throw Object.assign(new Error(again.error.message), { body: again.error });
      if (mark && mark !== markOf(again.rows)) throw Object.assign(new Error('stale'), { body: stale(again) });
      if (!again.rows.some((r) => r.good)) throw Object.assign(new Error('nothing'), { body: nothing(again) });
      const groups = new Map();
      for (const r of again.rows) {
        if (!r.good) continue;
        attachPictures(r, fetched);
        r.post.imported = { id: importId, key: r.row.key, at: new Date().toISOString(), row: r.row.n, ...(r.slot ? { slot: true } : {}) };
        r.post.imported.hash = postContentHash(r.post);
        r.post.imported.time = r.post.scheduledAt;
        if (!groups.has(r.to)) groups.set(r.to, []);
        groups.get(r.to).push(r.post);
      }
      for (const [c, posts] of groups) {
        seams.beforeWrite?.(c);
        await mutatePlan(again.plans.get(c).absPlan, (plan) => {
          plan.posts = plan.posts || [];
          const have = new Set(plan.posts.map((p) => p.id));
          const clash = posts.find((p) => have.has(p.id));
          if (clash) throw Object.assign(new Error(`post ${clash.id} was added to ${c} meanwhile`), { code: 'stale_write' });
          plan.posts.push(...posts);
        });
        written.push(c);
      }
      return again;
    });
  } catch (err) {
    // All or nothing, also across campaigns: what is written goes again, and so do the pictures.
    const stuck = [];
    for (const c of written) {
      try { await mutatePlan(findPlanEntry(c).absPlan, (plan) => { plan.posts = plan.posts.filter((p) => p.imported?.id !== importId); }); } catch { stuck.push(c); }
    }
    if (!stuck.length) for (const f of fetched.values()) if (f.fresh) fs.rmSync(path.join(rendersDir(), f.file), { force: true });
    if (err.body) return err.body;
    if (stuck.length) return errorBody('engine_failure', `${err.message}. The posts for ${stuck.join(', ')} are in the plan already and could not be taken out again: undo the import ${importId}.`, { importId });
    return errorBody(ERROR_CODES.has(err.code) ? err.code : 'engine_failure', `${err.message}. Nothing was added.`);
  }
  const added = judged.rows.filter((r) => r.good);
  for (const c of written) {
    try { appendActivity({ campaign: c, postId: null, platform: null, action: 'import', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim(), posts: added.filter((r) => r.to === c).length, bulkId: importId, ...(name ? { file: String(name).slice(0, 120) } : {}) }); } catch (err) { logLine('warn', `import ${importId}: activity not saved (${err.message})`); }
  }
  return {
    ok: true, importId, added: added.map((r) => ({ n: r.row.n, campaign: r.to, postId: r.post.id, scheduledAt: r.post.scheduledAt, slot: r.slot, rev: postRev(r.post) })),
    left: leftOf(judged.rows.filter((r) => !r.good)),
    looks: added.filter((r) => r.looks.length).map((r) => ({ n: r.row.n, postId: r.post.id, looks: r.looks })),
    counts: counts(judged.rows),
  };
}

function attachPictures(r, fetched) {
  const files = r.pics.map((p) => p.file || fetched.get(p.url)?.file).filter(Boolean);
  if (!r.pics.some((p) => p.url) || !files.length) return;
  if (r.post.type === 'carousel') r.post.mediaItems = files.map((f) => ({ path: `data/media/${f}` }));
  else r.post.path = `data/media/${files[0]}`;
}

async function fetchAll(urls, seams) {
  const list = [...new Set(urls)];
  const got = new Map();
  const until = Date.now() + PICTURES_TIME_MS;
  let total = 0; let next = 0;
  const one = async () => {
    while (next < list.length) {
      const url = list[next]; next += 1;
      if (Date.now() > until || total > PICTURES_TOTAL_BYTES) { got.set(url, { reason: 'too many pictures at once' }); continue; }
      const res = await fetchPicture(url, seams.picture);
      if (!res.ok) { got.set(url, { reason: res.reason }); continue; }
      total += res.bytes.length;
      try { got.set(url, keepPicture(res)); } catch (err) { got.set(url, { reason: err.message }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PICTURES_AT_ONCE, list.length) }, one));
  return got;
}

// ---------- taking an import back ----------

// Every draft of this import goes to the trash, in one write per campaign. A post that was approved,
// changed or moved since stays and is named. Works while the switch is off: it is the way back.
export async function undoImport({ importId, actor } = {}) {
  const bad = requireActor(actor);
  if (bad) return bad;
  if (typeof importId !== 'string' || !/^[0-9a-f]{16}$/.test(importId)) return errorBody('invalid_input', 'importId is the id the import answered with');
  const loaded = loadPlans();
  if (loaded.error) return loaded.error;
  const removed = []; const stay = [];
  for (const [campaign, { absPlan, plan }] of loaded.plans) {
    if (!(plan?.posts || []).some((p) => p?.imported?.id === importId)) continue;
    const gone = []; const kept = [];
    try {
      await mutatePlan(absPlan, (fresh) => {
        const at = new Date();
        const go = [];
        fresh.posts.forEach((p, index) => {
          if (p?.imported?.id !== importId) return;
          const why = p.status !== 'planned' || ALL_PLATFORM_ID_FIELDS.some((f) => p[f]) || pendingLane(p) || isUnconfirmedHold(p.publishHold) || inFlightGuard(campaign, p.id) ? 'published'
            : (p.approval || 'draft') !== 'draft' ? 'approved'
              : postContentHash(p) !== p.imported.hash ? 'changed' : p.scheduledAt !== p.imported.time || (p.executionMode && p.executionMode !== 'fully-scheduled') || p.cover ? 'moved' : null;
          if (why) kept.push({ campaign, postId: p.id, title: postLabel(p), why }); else go.push({ p, index });
        });
        if (!go.length) return;
        const file = trashPathFor(absPlan);
        const trash = readTrash(file);
        const restorableUntil = new Date(at.getTime() + TRASH_TTL_MS).toISOString();
        for (const { p, index } of go) trash.entries.push(trashEntryFor(p, { index, handoffs: [], trashedAt: at.toISOString(), restorableUntil, actor: actor.trim() }));
        writeTrash(file, campaign, trash.entries);
        const ids = new Set(go.map((g) => g.p.id));
        fresh.posts = fresh.posts.filter((p) => !(ids.has(p?.id) && p?.imported?.id === importId));
        gone.push(...go.map((g) => ({ campaign, postId: g.p.id })));
      });
    } catch (err) {
      return errorBody('engine_failure', `${err.message}. ${removed.length ? `${removed.length} posts are in the trash already, the others are still in the plan` : 'Nothing was taken back'}: try again.`, { removed, stay });
    }
    removed.push(...gone); stay.push(...kept);
    if (gone.length) {
      try {
        dropKept(gone.map((g) => slotKey(campaign, g.postId)));
        appendActivity({ campaign, postId: null, platform: null, action: 'import-undo', ok: true, errorCode: null, errorMessage: null, lateMin: null, actor: actor.trim(), posts: gone.length, bulkId: importId });
      } catch (err) { logLine('warn', `undo of import ${importId}: activity not saved (${err.message})`); }
    }
  }
  if (!removed.length && !stay.length) return errorBody('not_in_trash', 'no post of this import is in the plan any more: it was taken back already, or its posts were deleted');
  return { ok: true, importId, removed, stay };
}

// ---------- plan_import ----------

// The agent's call: rows, a table as text, or a table in the project's folder; or taking an import back
// (undo). The answer names what needs somebody and leaves out the texts the agent has sent itself.
export async function planImport({ campaign, rows, table, file, order, networks, skip, check, mark, undo, actor } = {}) {
  if (undo !== undefined) return undoImport({ importId: undo, actor });
  const res = await importPosts({ campaign, rows, table, file, order, networks, skip, check, mark, actor });
  if (!Array.isArray(res.rows)) return res;
  return {
    ...res,
    rows: res.rows.map((r) => ({
      n: r.n, state: r.state, campaign: r.campaign, networks: r.networks, scheduledAt: r.scheduledAt,
      ...Object.fromEntries(['faults', 'looks', 'notes'].filter((k) => r[k].length).map((k) => [k, r[k]])), ...(r.where ? { where: r.where } : {}), ...(r.skipped ? { skipped: true } : {}),
    })),
  };
}

// ---------- the template ----------

export function importTemplate(lang = 'en') {
  const de = String(lang).toLowerCase().startsWith('de');
  const y = new Date().getUTCFullYear() + 1;
  const rows = de
    ? [TEMPLATE_COLUMNS.de, [`15.01.${y}`, '09:00', 'Instagram, Facebook', 'Hier steht der Text des Beitrags. Lösche diese Zeile und schreib deine eigenen darunter.', 'bild.jpg', 'Hier steht der erste Kommentar, wenn du einen willst.']]
    : [TEMPLATE_COLUMNS.en, [`${y}-01-15`, '09:00', 'Instagram, Facebook', 'This is the text of the post. Delete this row and write your own below.', 'picture.jpg', 'This is the first comment, if you want one.']];
  return { name: de ? 'pendpost-vorlage.xlsx' : 'pendpost-template.xlsx', bytes: writeXlsx(rows, { sheet: de ? 'Beiträge' : 'Posts', widths: [14, 9, 24, 60, 22, 40] }) };
}
