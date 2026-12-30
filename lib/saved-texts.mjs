// lib/saved-texts.mjs - the texts a project keeps for later (docs/ux/writing-frame.md, B).
// A block is a piece of text that goes in where the cursor stands. A template is a start for a
// whole post: text, own texts, platforms, format and first comment, never a time.
//
// They live with the project in data/saved-texts.json and are COPIED into a post: a post never
// points at one, so changing or deleting one changes no post. Fields carry the names
// plan_create_post takes, so a template's `post` can be passed on as it is.
import { ownerMay } from './agent-permission.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { errorBody } from './util.mjs';
import { activeRoot, boundClientId, withClient } from './context.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { getPosting } from './config.mjs';
import { withPlanLock } from './planWrite.mjs';
import { LANE_CAPTION_OVERRIDES } from './capabilities.mjs';
import { refuseReviewerActor } from './reviewers.mjs';

export const SAVED_KINDS = Object.freeze(['block', 'template']);
const TEXT_FIELDS = Object.freeze(['caption', ...Object.values(LANE_CAPTION_OVERRIDES), 'firstComment']);
export const NAME_MAX = 80;
const TEXT_MAX = 63206; // the longest text any platform takes (Facebook)
const COUNT_MAX = 500;
const TRASH_MAX = 50;

const storePath = () => path.join(activeRoot(), 'data', 'saved-texts.json');
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isOwner = (actor) => String(actor || '').trim() === 'owner';

// The old hashtag presets of the settings file become blocks once, named after their first
// hashtag. Until the first write they are only read along; the write keeps them and says so.
function presetBlocks() {
  const presets = getPosting().hashtagPresets || [];
  const taken = [];
  return presets.map((s) => String(s).trim()).filter(Boolean).map((text, i) => {
    const base = (text.split(/\s+/)[0] || text).slice(0, NAME_MAX - 5);
    let name = base;
    for (let n = 2; taken.some((x) => sameName(x, name)); n++) name = `${base} ${n}`;
    taken.push(name);
    return { id: `preset-${i + 1}`, kind: 'block', name, text, by: 'owner', at: null, usedAt: null };
  });
}

// A file that is there but cannot be read must never be written over: `broken` stops every write.
function load() {
  let raw = null;
  try { raw = fs.readFileSync(storePath(), 'utf8'); } catch (err) { if (err.code !== 'ENOENT') return { broken: true, items: [], trash: [] }; }
  let data = {};
  if (raw !== null) {
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!data || !Array.isArray(data.items)) return { broken: true, items: [], trash: [] };
  }
  const items = data.items || [];
  return { items: data.presetsTaken ? items : [...items, ...presetBlocks()], trash: Array.isArray(data.trash) ? data.trash : [] };
}

const broken = () => errorBody('store_unreadable', 'the saved texts of this project cannot be read (data/saved-texts.json). Nothing was changed.');

async function change(fn) {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return withPlanLock(p, () => {
    const store = load();
    if (store.broken) return broken();
    const result = fn(store);
    if (!result.ok) return result;
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify({ presetsTaken: true, items: store.items, trash: store.trash.slice(0, TRASH_MAX) }, null, 2)}\n`);
    fs.renameSync(tmp, p);
    return result;
  });
}

const lastTouched = (x) => String(x.usedAt && x.usedAt > (x.at || '') ? x.usedAt : x.at || '');

// Texts of the other projects whose owner shares them (posting.savedTexts.share). To use, not to
// change: each carries the project it lives in.
function sharedByOthers() {
  const here = boundClientId();
  const others = (readRegistry()?.clients || []).filter((c) => c && c.id !== here && (c.status || 'active') === 'active');
  return others.flatMap((c) => {
    try {
      return withClient(clientRoot(c.id), () => (getPosting().savedTexts?.share === true
        ? load().items.map((x) => ({ ...x, project: { id: c.id, name: c.name || c.displayName || c.id } })) : []));
    } catch { return []; }
  });
}

// The last used or saved ones first; q searches name and every text.
export function listSavedTexts({ kind = null, q = '' } = {}) {
  if (kind && !SAVED_KINDS.includes(kind)) return errorBody('invalid_input', `kind must be one of ${SAVED_KINDS.join(', ')}`);
  const store = load();
  if (store.broken) return broken();
  const needle = String(q || '').trim().toLowerCase();
  const hit = (x) => !needle || [x.name, x.text, ...TEXT_FIELDS.map((f) => x.post?.[f])].some((s) => String(s || '').toLowerCase().includes(needle));
  const all = [...store.items, ...sharedByOthers()];
  const of = (k) => all.filter((x) => x.kind === k && hit(x)).sort((a, b) => lastTouched(b).localeCompare(lastTouched(a)));
  return { ok: true, blocks: kind === 'template' ? [] : of('block'), templates: kind === 'block' ? [] : of('template') };
}

function cleanPost(post) {
  if (!post || typeof post !== 'object' || Array.isArray(post)) return { error: 'a template needs post: { caption, platforms, type }' };
  const unknown = Object.keys(post).filter((k) => !TEXT_FIELDS.includes(k) && k !== 'platforms' && k !== 'type');
  if (unknown.length) return { error: `a template cannot hold ${unknown.join(', ')}. It takes ${[...TEXT_FIELDS, 'platforms', 'type'].join(', ')}, never a time.` };
  const out = {};
  for (const f of TEXT_FIELDS) {
    const v = post[f];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length > TEXT_MAX) return { error: `${f} must be a text of at most ${TEXT_MAX} characters` };
    if (v.trim()) out[f] = v;
  }
  if (!Object.keys(out).length) return { error: 'a template needs a text' };
  if (post.platforms !== undefined) {
    if (!Array.isArray(post.platforms) || !post.platforms.every((p) => typeof p === 'string' && /^[a-z]+$/.test(p))) return { error: 'platforms must be a list of platform ids' };
    out.platforms = [...new Set(post.platforms)];
  }
  if (post.type !== undefined && post.type !== null) {
    if (typeof post.type !== 'string' || !/^[a-z-]+$/.test(post.type)) return { error: 'type must be a post format' };
    out.type = post.type;
  }
  return { post: out };
}

function checkActor(actor) {
  if (typeof actor !== 'string' || !actor.trim() || actor.trim().toLowerCase() === 'unknown') return errorBody('invalid_input', 'actor is required (who is doing this, e.g. "owner")');
  return refuseReviewerActor(actor);
}
const agentMayNot = (actor) => (getPosting().savedTexts?.agentSave === false && !ownerMay('p', actor)
  ? errorBody('invalid_input', 'the owner turned off saving texts for agents in this project')
  : null);
// An agent adds texts and looks after its own; what a person saved stays as it is.
const notYours = (item, actor) => (!isOwner(actor) && item.by !== actor.trim() && !ownerMay('p', actor)
  ? errorBody('invalid_input', `"${item.name}" was saved by ${item.by}. An agent changes and deletes only the texts it saved itself: save yours under another name.`)
  : null);

// New (kind, name, text | post), change (id + what changes), used (id, used: true) or bring back a
// deleted one (id, restore: true). A taken name is refused; replace: true takes its place.
export async function saveText({ kind, id = null, name, text, post, replace = false, used = false, restore = false, actor } = {}) {
  const bad = checkActor(actor);
  if (bad) return bad;
  if (!(id && used)) { const no = agentMayNot(actor); if (no) return no; }
  return change((store) => {
    const now = new Date().toISOString();
    if (restore) {
      const gone = store.trash.find((x) => x.id === id);
      if (!gone) return errorBody('not_found', 'this saved text cannot be brought back any more');
      const no = notYours(gone, actor);
      if (no) return no;
      if (store.items.some((x) => x.kind === gone.kind && sameName(x.name, gone.name))) return errorBody('name_taken', `there is a ${gone.kind} named "${gone.name}" already`);
      store.trash = store.trash.filter((x) => x !== gone);
      store.items.unshift(gone);
      return { ok: true, item: gone };
    }
    const old = id ? store.items.find((x) => x.id === id) : null;
    if (id && !old) return errorBody('not_found', 'this saved text does not exist any more');
    if (old && used) { old.usedAt = now; return { ok: true, item: old }; }
    if (old) { const no = notYours(old, actor); if (no) return no; }
    const k = old ? old.kind : kind;
    if (!SAVED_KINDS.includes(k)) return errorBody('invalid_input', `kind must be one of ${SAVED_KINDS.join(', ')}`);
    const n = name === undefined && old ? old.name : String(name || '').trim();
    if (!n || n.length > NAME_MAX) return errorBody('invalid_input', `name must be 1 to ${NAME_MAX} characters`);
    const next = { ...(old || { id: crypto.randomUUID(), kind: k, by: actor.trim(), usedAt: null }), name: n, at: now };
    if (k === 'block' && (text !== undefined || !old)) {
      if (typeof text !== 'string' || !text.trim() || text.length > TEXT_MAX) return errorBody('invalid_input', `a block needs a text of at most ${TEXT_MAX} characters`);
      next.text = text;
    }
    if (k === 'template' && (post !== undefined || !old)) {
      const c = cleanPost(post);
      if (c.error) return errorBody('invalid_input', c.error);
      next.post = c.post;
    }
    const twin = store.items.find((x) => x !== old && x.kind === k && sameName(x.name, n));
    if (twin && !replace) return errorBody('name_taken', `there is a ${k} named "${twin.name}" already. Take another name, or pass replace: true.`);
    if (twin) {
      const no = notYours(twin, actor);
      if (no) return no;
      store.trash.unshift(twin);
    }
    if (!old && !twin && store.items.length >= COUNT_MAX) return errorBody('invalid_input', `a project holds at most ${COUNT_MAX} saved texts: delete some first`);
    store.items = [next, ...store.items.filter((x) => x !== old && x !== twin)];
    return { ok: true, item: next, ...(twin ? { replaced: twin.id } : {}) };
  });
}

export async function deleteText({ id, actor } = {}) {
  const bad = checkActor(actor);
  if (bad) return bad;
  const off = agentMayNot(actor);
  if (off) return off;
  return change((store) => {
    const item = store.items.find((x) => x.id === id);
    if (!item) return errorBody('not_found', 'this saved text does not exist any more');
    const no = notYours(item, actor);
    if (no) return no;
    store.items = store.items.filter((x) => x !== item);
    store.trash = [item, ...store.trash];
    return { ok: true, item };
  });
}
