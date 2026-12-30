// bulk-edit.mjs - one change of words or links in many posts (docs/ux/s3-bulk-frame.md, C).
//
// One check for the Studio, the API and an agent: every post with each place before and after, what
// keeps a post out, and how many approvals the change costs, before anything is written. The write
// needs that number back. Never a changed text in a post a network already holds, that is out, that
// is going out this minute, or that may be out. Behind posting.beta.bulkEdit; only the way back
// (undoEdit) works without the switch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot, withClient } from './context.mjs';
import { ERROR_CODES, atomicWriteJson, breather, errorBody, logLine } from './util.mjs';
import { betaOn, getContentLocale, getPosting } from './config.mjs';
import { BULK_DEFAULTS } from './bulk-settings.mjs';
import { POST_PROSE_FIELDS, humanizeFields } from './humanize.mjs';
import { tagPostLinks } from './utm.mjs';
import { WORDS_MAX, changePost, fieldsWith, linksOf, placesOf, readChange } from './text-change.mjs';
import { normalizePost, postContentHash, postRev } from './plans.mjs';
import { mutatePlan } from './planWrite.mjs';
import { nativeHolds, postLabel } from './slots.mjs';
import { BULK_LIMIT, LATE_HELD_NOTE, ID_RE, alreadyStarted, backToDraft, bulkWrite, clearFailureStamps, findPlanEntry, gateAfterEdit, inFlightGuard, isUnconfirmedHold, lanePreflight, preflightContext, requireActor, validateFieldValues } from './writes.mjs';
import { pendingLane } from './publish-hold.mjs';
import { isLateApproval } from './late-approval.mjs';
import { appendActivity, getActivity } from './scheduler.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { clientRoot } from './multi-client.mjs';

export const BULK_EDIT_MAX = 500;
export const CHANGE_DAYS = 30;

const keyOf = (campaign, postId) => `${campaign}/${postId}`;
const fail = (code, message, extra) => Object.assign(new Error(message), { body: errorBody(code, message, extra) });

// ---------- judging one post ----------

// What keeps every change of its text away from a post, whatever the change is.
function closed(campaign, post) {
  if (post.status === 'posted') return { code: 'posted', params: {} };
  if (inFlightGuard(campaign, post.id)) return { code: 'sending', params: {} };
  // Nobody knows whether it is out: a send that never got its answer, or the hold that follows.
  if (isUnconfirmedHold(post.publishHold) || pendingLane(post)) return { code: 'unconfirmed', params: {} };
  const holds = nativeHolds(post).map((h) => h.lane);
  if (holds.length) return { code: 'held', params: { networks: [...new Set(holds)] } };
  if (alreadyStarted(post)) return { code: 'partly', params: {} };
  return null;
}

const tooLong = (entry, plan, post, ctx) => {
  const out = new Map();
  const view = normalizePost(entry, plan, post, ctx.now);
  for (const lane of post.platforms || []) {
    for (const p of lanePreflight(view, lane, { ...ctx, captionLen: (view.caption || '').length }).problemCodes.filter(Boolean)) {
      if (!/TooLong/.test(p.code)) continue;
      const length = Number(p.params.length ?? p.params.bytes);
      out.set(`${lane} ${p.code}`, { network: lane, length, max: Number(p.params.max), over: length - Number(p.params.max), problem: p.code });
    }
  }
  return out;
};

// One row of the answer, and `after`: the post as it would be stored (null = nothing to write).
function judge(campaign, entry, plan, post, { change, texts, tracking, actor, ctx }) {
  const row = {
    campaign, postId: post.id, title: postLabel(post), networks: post.platforms || [], type: post.type || null, scheduledAt: post.scheduledAt || null,
    approval: post.editedSinceApproval ? 'edited' : post.approval || 'draft', rev: postRev(post), places: [], hits: 0, inside: 0, locked: 0, cost: 0, again: 0, why: null,
  };
  const no = (code, params = {}) => { row.why = { code, params }; return { row, after: null }; };
  const got = change ? changePost(post, change, { tracking }) : { values: {}, hits: 0, inside: 0, locked: 0, has: false };
  Object.assign(row, { hits: got.hits, inside: got.inside, locked: got.locked });
  // The words he typed himself for this post stand above what the change made of it.
  const mine = texts?.[keyOf(campaign, post.id)];
  const places = new Map(placesOf(post).map((p) => [p.key, p]));
  if (mine) {
    for (const [key, value] of Object.entries(mine)) {
      if (places.get(key)?.kind !== 'text') return no('invalid', { message: `${key} is no text of this post` });
      if (value === places.get(key).value) delete got.values[key]; else got.values[key] = value;
    }
  }
  const shut = closed(campaign, post);
  if (!Object.keys(got.values).length) return no(shut && change === null ? shut.code : got.has ? 'has' : 'none', shut && change === null ? shut.params : {});

  // As an edit of this post would store it: cleaned, and tracking on links that are new in the text. A
  // changed link carries exactly what the setting says and nothing is added to it.
  let fields = fieldsWith(post, got.values);
  const bad = validateFieldValues(fields);
  if (bad) return no('invalid', { message: bad.message });
  humanizeFields(fields, POST_PROSE_FIELDS, getContentLocale());
  const restored = Boolean(post.approvedContentHash) && postContentHash({ ...post, ...fields }) === post.approvedContentHash;
  if (change?.kind !== 'link' && !restored) fields = tagPostLinks(fields, getPosting().utm, { before: post, keepRemoved: actor === 'owner' });
  const after = { ...structuredClone(post), ...fields };
  const now = new Map(placesOf(after).map((p) => [p.key, p.value]));
  row.places = Object.keys(got.values).map((key) => ({ place: key, before: places.get(key).value, after: now.get(key) ?? '' })).filter((p) => p.before !== p.after);
  if (shut) return no(shut.code, shut.params);
  if (!row.places.length) return no('none');
  const gone = row.places.find((p) => !p.after.trim());
  if (gone) return no('empty', { place: gone.place });
  const contentBefore = postContentHash(post);
  clearFailureStamps(after);
  gateAfterEdit(after, contentBefore);
  const waits = (p) => p.approval === 'approved' && p.editedSinceApproval !== true;
  row.cost = waits(post) && !waits(after) ? 1 : 0;
  // The approved words are back, and the approval with them. That is the owner's to do, and never for a
  // post whose time has passed: it would go out at once.
  if (!waits(post) && waits(after)) { if (actor === 'owner' && !isLateApproval(after)) row.again = 1; else after.editedSinceApproval = true; }
  // Too long for a network only counts when this change made it so.
  const was = tooLong(entry, plan, post, ctx);
  const long = [...tooLong(entry, plan, after, ctx)].filter(([k, v]) => !was.has(k) || v.length > was.get(k).length).map(([, v]) => v);
  if (long.length) return no('long', { ...long[0], all: long });
  return { row, after };
}

// ---------- the check ----------

function readAsk({ posts, edit, texts, skip }) {
  if (!Array.isArray(posts) || !posts.length || posts.length > BULK_EDIT_MAX) return { problem: `posts must be a list of 1 to ${BULK_EDIT_MAX} { campaign, postId }` };
  const seen = new Set();
  for (const p of posts) {
    if (!p || typeof p !== 'object' || typeof p.campaign !== 'string' || !ID_RE.test(p.campaign) || typeof p.postId !== 'string' || !ID_RE.test(p.postId)) return { problem: 'each post must be { campaign, postId }' };
    seen.add(keyOf(p.campaign, p.postId));
  }
  const plain = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (texts != null && !(plain(texts) && Object.values(texts).every((t) => plain(t) && Object.values(t).every((v) => typeof v === 'string' && v.length <= 100_000)))) return { problem: 'texts must be { "campaign/postId": { place: text } }' };
  if (skip != null && !(Array.isArray(skip) && skip.every((x) => typeof x === 'string'))) return { problem: 'skip must be a list of "campaign/postId"' };
  let change = null;
  if (edit !== undefined && edit !== null) {
    change = readChange(edit);
    if (change.problem) return { problem: change.problem, field: change.field };
  }
  if (change?.kind === 'append') {
    // Cleaned first, so that "is it there already" compares what would be stored.
    const box = { caption: change.words };
    humanizeFields(box, ['caption'], getContentLocale());
    if (!box.caption.trim() || box.caption.length > WORDS_MAX * 2) return { problem: 'append is empty' };
    change.words = box.caption;
  }
  return { change, keys: [...seen], skip: new Set(skip || []) };
}

async function judgeAll({ keys, change, skip, texts, actor }) {
  const breathe = breather();
  const tracking = getPosting().bulk?.tracking || BULK_DEFAULTS.tracking;
  const ctx = { ...preflightContext({}), now: Date.now() };
  const plans = new Map();
  const rows = []; const links = new Map();
  for (const key of keys) {
    await breathe(); // eslint-disable-line no-await-in-loop
    const [campaign, postId] = key.split('/');
    if (!plans.has(campaign)) {
      const found = findPlanEntry(campaign);
      let plan = null;
      if (!found.error) try { plan = JSON.parse(fs.readFileSync(found.absPlan, 'utf8')); } catch { /* every post of it is gone */ }
      plans.set(campaign, { ...found, plan });
    }
    const { entry, plan } = plans.get(campaign);
    const post = (plan?.posts || []).find((p) => p?.id === postId);
    if (!post) { rows.push({ row: { campaign, postId, title: null, places: [], hits: 0, inside: 0, locked: 0, cost: 0, again: 0, why: { code: 'gone', params: {} } }, post: null, after: null }); continue; }
    const j = judge(campaign, entry, plan, post, { change, texts, tracking, actor, ctx });
    if (!closed(campaign, post)) for (const l of linksOf(post)) links.set(l.key, { url: links.get(l.key)?.url || l.url, posts: (links.get(l.key)?.posts || 0) + 1 });
    const skipped = skip.has(key);
    rows.push({ row: { ...j.row, skipped }, post, after: skipped ? null : j.after });
  }
  return { rows, links: [...links.values()].sort((a, b) => b.posts - a.posts), plans };
}

const markOf = (rows) => crypto.createHash('sha256').update(JSON.stringify(rows.map((r) => [r.row.campaign, r.row.postId, r.row.rev ?? null, r.after ? r.row.places.map((p) => p.after) : null]))).digest('hex').slice(0, 20);
function answer(judged) {
  const go = judged.rows.filter((r) => r.after);
  const paid = go.filter((r) => r.row.cost);
  const firstAt = paid.map((r) => Date.parse(r.row.scheduledAt || '')).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const sum = (k) => judged.rows.reduce((n, r) => n + (r.row.why?.code === 'gone' ? 0 : r.row[k]), 0);
  return {
    posts: judged.rows.map((r) => r.row), change: go.length, approvals: paid.length, firstAt: firstAt === undefined ? null : new Date(firstAt).toISOString(),
    inside: sum('inside'), locked: sum('locked'), again: go.filter((r) => r.row.again).length, links: judged.links, mark: markOf(judged.rows),
  };
}

// posts: [{ campaign, postId }], edit: see lib/text-change.mjs, texts: his own words for single posts,
// skip: posts left out, approvals: the number the check named, mark: the check this write answers to.
// strict: one post that cannot take the change stops the whole call (the agent's plan_bulk_write).
// changeId: an id the caller made for this one change. Sent again, after an answer that got lost, it says
// what was changed the first time and changes nothing. An agent has no such id: its same call within ten
// minutes counts as the same change.
const running = new Map();
export async function bulkEdit(args = {}, seams = {}) {
  const { changeId, check } = args;
  if (check === true || changeId == null) return doEdit({ ...args, changeId: null }, seams);
  if (typeof changeId !== 'string' || !ID_OF_CHANGE.test(changeId)) return errorBody('invalid_input', 'changeId must be 16 signs of 0-9 and a-f. Nothing was written.');
  const key = `${activeRoot()} ${changeId}`;
  if (running.has(key)) return running.get(key);
  const run = doEdit(args, seams).finally(() => running.delete(key));
  running.set(key, run);
  return run;
}

const ID_OF_CHANGE = /^[0-9a-f]{16}$/;
const SAME_CALL_MS = 10 * 60_000;
const readStore = (id) => { try { return JSON.parse(fs.readFileSync(changeFile(id), 'utf8')); } catch { return null; } };
const storeIds = () => { try { return fs.readdirSync(changesDir()).filter((f) => /^[0-9a-f]{16}\.json$/.test(f)).map((f) => f.slice(0, 16)); } catch { return []; } };
function madeBefore(changeId, ask, strict) {
  if (changeId) { const s = readStore(changeId); return s ? { ...(s.result || healChange(s)), repeated: true } : null; }
  if (!strict) return null;
  for (const id of storeIds()) {
    try { if (Date.now() - fs.statSync(changeFile(id)).mtimeMs > SAME_CALL_MS) continue; } catch { continue; }
    const s = readStore(id);
    if (s?.result && s.ask === ask && !s.partly && Date.now() - Date.parse(s.at) < SAME_CALL_MS) return { ...s.result, repeated: true };
  }
  return null;
}

async function doEdit({ posts, edit, texts, skip, check = false, approvals, mark = null, strict = false, changeId = null, actor } = {}, seams = {}) {
  if (!betaOn('bulkEdit')) return errorBody('disabled', 'changing many posts at once is switched off for this project (Planner, settings, "Change many posts"). Nothing was read or written.');
  const bad = requireActor(actor);
  if (bad) return bad;
  const who = actor.trim();
  const ask = readAsk({ posts, edit, texts, skip });
  if (ask.problem) return errorBody('invalid_input', `${ask.problem}. Nothing was written.`, ask.field ? { field: ask.field } : {});
  const look = () => judgeAll({ ...ask, texts, actor: who });
  const same = crypto.createHash('sha256').update(JSON.stringify([who, [...ask.keys].sort(), edit ?? null, texts ?? null, [...ask.skip].sort()])).digest('hex');
  const before = check === true ? null : madeBefore(changeId, same, strict);
  if (before) return before;
  const judged = await look();
  if (check === true) return { ok: true, check: true, ...answer(judged) };
  if (!ask.change && !texts) return errorBody('invalid_input', 'nothing to change: pass edit. Nothing was written.');
  const stale = (j) => errorBody('stale_write', 'a post changed since the check. Nothing was written: look at the new answer and send it again.', answer(j));
  if (mark && mark !== markOf(judged.rows)) return stale(judged);
  if (strict) {
    const stop = judged.rows.filter((r) => r.row.why && !r.row.skipped && !['none', 'has'].includes(r.row.why.code));
    if (stop.length) return errorBody('invalid_input', `${stop.length} of ${judged.rows.length} posts cannot take this change, nothing was written. ${stop.slice(0, 5).map((r) => `${r.row.postId}: ${WHY[r.row.why.code] || r.row.why.code}`).join('; ')}${stop.length > 5 ? `; and ${stop.length - 5} more in posts` : ''}`, answer(judged));
  }
  const go = judged.rows.filter((r) => r.after);
  if (!go.length) return errorBody('invalid_input', 'no post changes, nothing was written. posts says why.', { reason: 'nothing', ...answer(judged) });
  const cost = go.filter((r) => r.row.cost).length;
  if (cost !== (approvals ?? 0)) return errorBody('needs_confirm', `this change takes back ${cost} approval${cost === 1 ? '' : 's'}: those posts wait until a person approves them again. Nothing was written. Send the same call with approvals: ${cost} if that is meant.`, answer(judged));

  // The way back is on the disk before the first text changes.
  const id = changeId || crypto.randomBytes(8).toString('hex');
  const { replace, link, append } = edit || {};
  const what = replace ? { from: short(replace.find), to: short(replace.with) } : link ? { from: short(link.from), to: short(link.to) } : append ? { to: short(append) } : {};
  const store = {
    id, at: new Date().toISOString(), actor: who, kind: ask.change?.kind || 'texts', what, ask: same,
    posts: go.map((r) => ({ campaign: r.row.campaign, postId: r.row.postId, title: r.row.title, before: r.post, after: postRev(r.after), cost: r.row.cost })),
  };
  try { keepChange(store); } catch (err) { return errorBody('engine_failure', `the way back could not be saved (${err.message}). Nothing was changed.`); }
  const written = [];
  try {
    for (const [campaign, rows] of byCampaign(go)) {
      seams.beforeWrite?.(campaign);
      await mutatePlan(judged.plans.get(campaign).absPlan, (plan) => {
        for (const r of rows) {
          const i = (plan.posts || []).findIndex((p) => p?.id === r.row.postId);
          if (i < 0 || postRev(plan.posts[i]) !== r.row.rev || inFlightGuard(campaign, r.row.postId)) throw Object.assign(new Error('stale'), { stale: true });
          plan.posts[i] = r.after;
        }
      });
      written.push([campaign, rows]);
    }
  } catch (err) {
    // All or nothing, also across campaigns.
    const stuck = [];
    for (const [campaign, rows] of written) {
      try {
        await mutatePlan(judged.plans.get(campaign).absPlan, (plan) => {
          for (const r of rows) {
            const i = plan.posts.findIndex((p) => p?.id === r.row.postId);
            if (i >= 0 && postRev(plan.posts[i]) === postRev(r.after)) plan.posts[i] = r.post;
          }
        });
      } catch { stuck.push(campaign); }
    }
    if (stuck.length) return errorBody('engine_failure', `${err.stale ? 'a post changed meanwhile' : err.message}. The posts of ${stuck.join(', ')} are changed already and could not be put back: undo the change ${id}.`, { changeId: id });
    dropChange(id);
    if (err.stale) return stale(await look());
    return errorBody(ERROR_CODES.has(err.code) ? err.code : 'engine_failure', `${err.message}. Nothing was changed.`);
  }
  log(go, 'text-change', who, id, (list) => ({ change: { kind: store.kind, ...what }, cost: list.filter((r) => r.row.cost).length }));
  const out = answer(judged);
  const result = {
    ok: true, changeId: id, undoUntil: new Date(Date.now() + CHANGE_DAYS * 86_400_000).toISOString(), changed: go.map((r) => ({ campaign: r.row.campaign, postId: r.row.postId, rev: postRev(r.after), waits: r.row.cost === 1 })),
    approvals: cost, firstAt: out.firstAt, left: judged.rows.filter((r) => !r.after).map(({ row }) => ({ campaign: row.campaign, postId: row.postId, title: row.title, skipped: row.skipped === true, why: row.why })),
    ...(out.again ? { again: out.again } : {}),
  };
  try { atomicWriteJson(changeFile(id), { ...store, result }); } catch (err) { logLine('warn', `change ${id}: answer not kept (${err.message})`); }
  return result;
}
const short = (t) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > 60 ? `${x.slice(0, 59)}\u2026` : x; };

const WHY = {
  gone: 'no such post', posted: 'it is published', sending: 'it is being published right now', unconfirmed: 'nobody confirmed whether it is out', held: 'a network holds it already and would publish the old text: use plan_update_post for it alone',
  partly: 'it is out on one of its networks', long: 'the new text is too long for a network', empty: 'a text would be empty', invalid: 'the new text is not valid',
};
function byCampaign(rows) {
  const out = new Map();
  for (const r of rows) { if (!out.has(r.row.campaign)) out.set(r.row.campaign, []); out.get(r.row.campaign).push(r); }
  return out;
}
function log(rows, action, actor, id, more = null) {
  for (const [campaign, list] of byCampaign(rows)) {
    try { appendActivity({ campaign, postId: null, platform: null, action, ok: true, errorCode: null, errorMessage: null, lateMin: null, actor, posts: list.length, bulkId: id, ...(more ? more(list) : {}) }); } catch (err) { logLine('warn', `change ${id}: activity not saved (${err.message})`); }
  }
}

// ---------- the way back ----------

const changesDir = () => path.join(activeRoot(), 'data', 'plans', 'changes');
const changeFile = (id) => path.join(changesDir(), `${id}.json`);
function keepChange(store) {
  const dir = changesDir();
  fs.mkdirSync(dir, { recursive: true });
  const old = Date.now() - CHANGE_DAYS * 86_400_000;
  for (const f of fs.readdirSync(dir)) {
    if (!/^[0-9a-f]{16}\.json$/.test(f)) continue;
    try { if (fs.statSync(path.join(dir, f)).mtimeMs < old) fs.rmSync(path.join(dir, f)); } catch { /* next time */ }
  }
  atomicWriteJson(changeFile(store.id), store);
}
const dropChange = (id) => { try { fs.rmSync(changeFile(id), { force: true }); } catch { /* it is cleared away after 30 days */ } };

// The engine was stopped in the middle of a change: its file is there without an answer. What did change
// gets its line in Activity, and with it the way back. Answers as the change would have.
function healChange(store) {
  const plans = new Map();
  const nowOf = (c, id) => {
    if (!plans.has(c)) { const f = findPlanEntry(c); let plan = null; if (!f.error) try { plan = JSON.parse(fs.readFileSync(f.absPlan, 'utf8')); } catch { /* gone */ } plans.set(c, plan); }
    return (plans.get(c)?.posts || []).find((p) => p?.id === id);
  };
  const went = (p) => { const now = nowOf(p.campaign, p.postId); return Boolean(now) && postRev(now) !== postRev(p.before); };
  const done = store.posts.filter(went);
  const result = {
    ok: true, changeId: store.id, undoUntil: new Date(Date.parse(store.at) + CHANGE_DAYS * 86_400_000).toISOString(), broken: true,
    changed: done.map((p) => ({ campaign: p.campaign, postId: p.postId, rev: postRev(nowOf(p.campaign, p.postId)), waits: p.cost === 1 })), approvals: done.filter((p) => p.cost).length, firstAt: null,
    left: store.posts.filter((p) => !done.includes(p)).map((p) => ({ campaign: p.campaign, postId: p.postId, title: p.title, skipped: false, why: { code: 'none', params: {} } })),
  };
  if (!done.length) { dropChange(store.id); return result; }
  if (!getActivity(500).some((e) => e.bulkId === store.id && e.action === 'text-change')) log(done.map((p) => ({ row: p })), 'text-change', store.actor, store.id, (list) => ({ change: { kind: store.kind, ...store.what }, cost: list.filter((r) => r.row.cost).length }));
  atomicWriteJson(changeFile(store.id), { ...store, posts: done, result });
  return result;
}
export function healChanges() {
  let healed = 0;
  for (const id of storeIds()) {
    if (running.has(`${activeRoot()} ${id}`)) continue;
    const s = readStore(id);
    if (s && !s.result && Array.isArray(s.posts)) { healChange(s); healed += 1; }
  }
  return healed;
}
// At the start of the engine, for every project.
export async function bootChangeHeal(clientIds) {
  if (isDevReadonly()) return;
  for (const id of clientIds) {
    const run = () => { try { const n = healChanges(); if (n) logLine('ok', `bulk change: ${n} broken off when the engine stopped, now in Activity with an undo`); } catch (err) { logLine('warn', `bulk change: could not look for broken-off changes (${err.message})`); } };
    if (id === null) run(); else await withClient(clientRoot(id), run); // eslint-disable-line no-await-in-loop
  }
}

// Text and approval of every post go back to what they were, where nothing changed since. A post that
// was approved, edited, moved, sent or deleted since stays as it is and is named. A post whose time
// passed while it waited is not sent late by this: it goes back to review, where approving it asks the
// usual question. A post that a newer change holds keeps its way back until that one is undone. An agent
// brings no approval back that the owner's own change took. Works while the switch is off.
export async function undoEdit({ changeId, actor } = {}) {
  const bad = requireActor(actor);
  if (bad) return bad;
  if (typeof changeId !== 'string' || !/^[0-9a-f]{16}$/.test(changeId)) return errorBody('invalid_input', 'changeId is the id the change answered with');
  let store;
  try { store = JSON.parse(fs.readFileSync(changeFile(changeId), 'utf8')); } catch { /* gone */ }
  if (!store || !(Date.now() - Date.parse(store.at) < CHANGE_DAYS * 86_400_000)) { if (store) dropChange(changeId); return errorBody('not_in_trash', `this change cannot be undone any more: it was undone already, or it is older than ${CHANGE_DAYS} days`); }
  const newer = new Set();
  for (const id of storeIds()) if (id !== changeId) for (const p of readStore(id)?.posts || []) newer.add(`${p.campaign}/${p.postId} ${p.after}`);
  const mayApprove = actor.trim() === 'owner' || actor.trim() === store.actor;
  const back = []; const stay = [];
  const rows = store.posts.map((p) => ({ ...p, row: { campaign: p.campaign } }));
  for (const [campaign, list] of byCampaign(rows)) {
    const found = findPlanEntry(campaign);
    if (found.error) { for (const p of list) stay.push({ campaign, postId: p.postId, title: p.title, why: 'gone' }); continue; }
    const done = []; const left = [];
    try {
      await mutatePlan(found.absPlan, (plan) => {
        for (const p of list) {
          const i = (plan.posts || []).findIndex((x) => x?.id === p.postId);
          const now = plan.posts?.[i];
          const why = !now ? 'gone' : now.status === 'posted' ? 'posted' : inFlightGuard(campaign, p.postId) ? 'sending'
            : postRev(now) === p.after ? null : newer.has(`${campaign}/${p.postId} ${postRev(now)}`) ? 'newer' : now.approval === 'approved' && now.editedSinceApproval !== true ? 'approved' : 'changed';
          // A first try that broke off had put this one back already.
          if (why && now && postRev(now) === postRev(p.before)) { done.push({ campaign, postId: p.postId, rev: postRev(now), approved: now.approval === 'approved' && now.editedSinceApproval !== true }); continue; }
          if (why) { left.push({ campaign, postId: p.postId, title: p.title, why }); continue; }
          const post = structuredClone(p.before);
          if (!mayApprove && post.approval === 'approved') post.editedSinceApproval = true;
          const late = post.approval === 'approved' && post.editedSinceApproval !== true && isLateApproval(post);
          if (late) { backToDraft(post); post.approvalNote = LATE_HELD_NOTE; }
          plan.posts[i] = post;
          done.push({ campaign, postId: p.postId, rev: postRev(post), approved: post.approval === 'approved' && post.editedSinceApproval !== true, ...(late ? { late: true } : {}) });
        }
      });
    } catch (err) {
      return errorBody('engine_failure', `${err.message}. ${back.length ? `${back.length} posts are as before already, the others still changed` : 'Nothing was undone'}: try again.`, { back, stay });
    }
    back.push(...done); stay.push(...left);
    if (done.length) log(done.map((d) => ({ row: d })), 'text-change-undo', actor.trim(), changeId, () => ({ open: left.filter(canLater).length }));
  }
  const later = new Set(stay.filter(canLater).map((p) => keyOf(p.campaign, p.postId)));
  if (later.size) { try { atomicWriteJson(changeFile(changeId), { ...store, partly: true, posts: store.posts.filter((p) => later.has(keyOf(p.campaign, p.postId))) }); } catch { /* the whole file stays: what is back already is known by its text */ } } else dropChange(changeId);
  return { ok: true, changeId, back, stay, open: later.size };
}

// What stays only for now: a post on its way out, or one that a newer change holds.
const canLater = (p) => p.why === 'sending' || p.why === 'newer';

// Can this change still be undone? For the entry in Activity.
export const changeKept = (id) => /^[0-9a-f]{16}$/.test(String(id)) && fs.existsSync(changeFile(id));

// ---------- plan_bulk_write ----------

// The agent's call for many posts of one campaign: create and move as ever, or a change of words or
// links (edit), or taking one back (undo). An edit stands alone, because its undo must be whole.
export async function planBulkWrite(args = {}) {
  const { campaign, create, move, edit, undo, check, approvals, actor } = args;
  if (edit === undefined && undo === undefined) {
    if (check !== undefined || approvals !== undefined) return errorBody('invalid_input', 'check and approvals belong to edit. Nothing was written.');
    return bulkWrite({ campaign, create, move, actor });
  }
  if ((edit !== undefined && undo !== undefined) || create?.length || move?.length) return errorBody('invalid_input', 'edit or undo stands alone in a call, without create and move. Nothing was written.');
  if (undo !== undefined) return undoEdit({ changeId: undo, actor });
  if (!betaOn('bulkEdit')) return bulkEdit({});
  const { postIds, ...change } = edit && typeof edit === 'object' && !Array.isArray(edit) ? edit : {};
  if (!Array.isArray(postIds) || !postIds.length || postIds.length > BULK_LIMIT) return errorBody('invalid_input', `edit.postIds must be a list of 1 to ${BULK_LIMIT} post ids. Nothing was written.`);
  if (postIds.some((id) => typeof id !== 'string' || !ID_RE.test(id)) || typeof campaign !== 'string' || !ID_RE.test(campaign)) return errorBody('invalid_input', 'edit.postIds and campaign must be [a-zA-Z0-9_-]+ ids. Nothing was written.');
  return bulkEdit({ posts: postIds.map((postId) => ({ campaign, postId })), edit: change, check: check === true, approvals, strict: true, actor });
}
