// One change of words or links in many posts (docs/ux/s3-bulk-frame.md, C): what the open change
// holds and what its rows say. The engine finds the places, says what it costs and writes
// (POST /api/bulk-edit); a selection across projects is one call per project (C-12), and a project
// where the switch is off is left out and named.
import { postJson } from './api.js';
import { OVERRIDE_FIELD } from './format.js';
import { forgetIds, onceId } from './onceId.js';

export const linkOk = (u) => /^https?:\/\/[^\s/]+\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(String(u || '').trim());
export const noHttp = (u) => String(u || '').replace(/^https?:\/\//, '');
export const keyOf = (p) => `${p.campaign}/${p.postId}`;
const idOf = (clientId, p) => `${clientId || ''}/${keyOf(p)}`;

let made = 0;
// posts: the selected posts as the list has them, at most 500 (the engine's limit).
export function newEdit({ posts, clientId, all = false, takeApproved = true }) {
  return {
    kind: 'edit', id: `e${made += 1}`, clientId, all, mode: 'replace', find: '', to: '', inside: false, from: '', link: '', append: '',
    posts: posts.slice(0, 500).map((p) => ({ campaign: p.campaign, postId: p.id, clientId: p.clientId || clientId })), cut: Math.max(0, posts.length - 500),
    texts: {}, skip: [], takeApproved, rev: 0, answered: -1, answers: null, seen: null, staysOpen: false, cap: 60,
  };
}
export const projects = (s) => [...new Set(s.posts.map((p) => p.clientId))];
export const changeEdit = (s, patch) => ({ ...s, ...patch, seen: null, rev: s.rev + 1 });
// A new word or link is a new change: what was left out or typed for the old one no longer fits.
export const changeWhat = (s, patch) => changeEdit(s, { ...patch, skip: [], texts: {} });

export function editOf(s) {
  if (s.mode === 'replace') return s.find.trim() && s.find.trim() !== s.to.trim() ? { replace: { find: s.find.trim(), with: s.to.trim(), ...(s.inside ? { inside: true } : {}) } } : null;
  if (s.mode === 'link') return s.from && linkOk(s.link) && s.link.trim() !== s.from ? { link: { from: s.from, to: s.link.trim() } } : null;
  return s.append.trim() ? { append: s.append.trim() } : null;
}

// Which posts are left out: his own choice, and the approved ones where he keeps those.
const wantsApproval = (r) => r.approval === 'approved';
export function skipsOf(s, clientId) {
  const own = new Set(s.skip);
  if (!s.takeApproved) for (const r of s.answers?.[clientId]?.posts || []) if (wantsApproval(r)) own.add(idOf(clientId, r));
  return s.posts.filter((p) => p.clientId === clientId && own.has(idOf(clientId, p))).map(keyOf);
}
const bodyOf = (s, clientId) => {
  const texts = Object.fromEntries(Object.entries(s.texts).filter(([k]) => k.startsWith(`${clientId}/`)).map(([k, v]) => [k.slice(clientId.length + 1), v]));
  const edit = editOf(s);
  return {
    posts: s.posts.filter((p) => p.clientId === clientId).map(({ campaign, postId }) => ({ campaign, postId })),
    ...(edit ? { edit } : {}), ...(edit && Object.keys(texts).length ? { texts } : {}), skip: skipsOf(s, clientId), actor: 'owner', clientId,
  };
};
// { [project]: answer | { off: true } }. One project that does not answer fails the whole check.
export async function checkEdit(s) {
  const one = async (clientId) => {
    const ask = (x) => postJson('/api/bulk-edit', { ...bodyOf(x, clientId), check: true });
    try {
      const got = await ask(s);
      // The approved ones are known only now: a first check with them left out asks once more.
      if (!s.takeApproved && !s.answers?.[clientId] && got.posts.some(wantsApproval)) return await ask({ ...s, answers: { ...s.answers, [clientId]: got } });
      return got;
    } catch (err) {
      if (err?.code === 'disabled') return { off: true };
      throw err;
    }
  };
  const ids = projects(s);
  const got = await Promise.all(ids.map(one));
  return Object.fromEntries(ids.map((id, i) => [id, got[i]]));
}
export function writeEdit(s, clientId) {
  const body = bodyOf(s, clientId);
  return postJson('/api/bulk-edit', { ...body, approvals: s.answers[clientId].approvals, mark: s.answers[clientId].mark, changeId: onceId(`${s.id} ${JSON.stringify(body)}`) }, { timeoutMs: 120_000 });
}
export async function undoEdit(changeId, clientId) {
  const done = await postJson('/api/bulk-edit/undo', { changeId, actor: 'owner', clientId }, { timeoutMs: 120_000 });
  forgetIds();
  return done;
}

export const settledEdit = (s) => s.rev === s.answered;
export function takeEdit(s, answers, rev) {
  if (rev !== s.rev) return s;
  const next = { ...s, answers, answered: rev, offline: false, problem: null };
  // The link most of them have is the one to change, unless he has chosen.
  if (s.mode === 'link' && !s.from) { const [first] = linksOf(next); if (first) return { ...next, from: first.url, rev: s.link ? rev + 1 : rev }; }
  return next;
}
// Every link of the selection with the number of posts that have it.
export function linksOf(s) {
  const sum = new Map();
  for (const a of Object.values(s.answers || {})) for (const l of a.links || []) sum.set(l.url, (sum.get(l.url) || 0) + l.posts);
  return [...sum].map(([url, posts]) => ({ url, posts })).sort((a, b) => b.posts - a.posts);
}

// The rows of all projects by their time, and the sums over them.
export function editRows(s) {
  const rows = Object.entries(s.answers || {}).flatMap(([clientId, a]) => (a.posts || []).map((r) => ({ ...r, clientId, key: idOf(clientId, r) })));
  return rows.sort((a, b) => (Date.parse(a.scheduledAt || '') || 0) - (Date.parse(b.scheduledAt || '') || 0));
}
export const canChange = (r) => !r.why || ['long', 'empty', 'invalid'].includes(r.why.code);
export function editSums(s) {
  const all = Object.values(s.answers || {}).filter((a) => a.posts);
  const n = (k) => all.reduce((x, a) => x + (a[k] || 0), 0);
  const rows = editRows(s);
  return {
    change: n('change'), cost: n('approvals'), inside: n('inside'), locked: n('locked'), again: n('again'), firstAt: all.map((a) => a.firstAt).filter(Boolean).sort()[0] || null,
    approved: rows.filter((r) => !r.why && wantsApproval(r) && r.places.length).length,
    off: Object.entries(s.answers || {}).filter(([, a]) => a.off).map(([id]) => id),
  };
}
// The place whose text a too long post has to shorten: the network's own text, else the shared one.
export function placeToMend(r) {
  const has = (k) => r.places.some((p) => p.place === k);
  const own = OVERRIDE_FIELD[r.why?.params?.network];
  return own && has(own) ? own : r.why?.params?.place && has(r.why.params.place) ? r.why.params.place : has('caption') ? 'caption' : r.places[0]?.place || null;
}

// ---------- before and after ----------

const TOKENS = 'https?:\\/\\/[^\\s<>"]+|[\\p{L}\\p{N}_]+|\\s+|[^\\p{L}\\p{N}_\\s]';
const W = '[\\p{L}\\p{N}_]';
// `phrase` stays in one piece where it stands as whole words (or anywhere, for a change inside words).
function cut(s, phrase = '', inside = false) {
  const p = phrase.split(/\s+/).map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('\\s+');
  return s.match(new RegExp(`${p ? `${inside ? '' : `(?<!${W})`}${p}${inside ? '' : `(?!${W})`}|` : ''}${TOKENS}`, p ? 'giu' : 'gu')) || [];
}
// [['=' | '-' | '+', text], ...]: what falls away and what comes, word by word.
export function diff(before, after, change = null) {
  const a = cut(before, change?.find, change?.inside); const b = cut(after, change?.to, change?.inside);
  let from = 0; while (from < a.length && from < b.length && a[from] === b[from]) from += 1;
  let end = 0; while (end < a.length - from && end < b.length - from && a.at(-1 - end) === b.at(-1 - end)) end += 1;
  const x = a.slice(from, a.length - end); const y = b.slice(from, b.length - end);
  const out = [];
  const put = (k, v) => { if (!v) return; if (out.at(-1)?.[0] === k) out.at(-1)[1] += v; else out.push([k, v]); };
  put('=', a.slice(0, from).join(''));
  if (x.length * y.length > 250_000) { put('-', x.join('')); put('+', y.join('')); } else {
    const m = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i -= 1) for (let j = y.length - 1; j >= 0; j -= 1) m[i][j] = x[i] === y[j] ? m[i + 1][j + 1] + 1 : Math.max(m[i + 1][j], m[i][j + 1]);
    let i = 0; let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { put('=', x[i]); i += 1; j += 1; } else if (i < x.length && (j === y.length || m[i + 1][j] >= m[i][j + 1])) { put('-', x[i]); i += 1; } else { put('+', y[j]); j += 1; }
    }
  }
  put('=', end ? a.slice(-end).join('') : '');
  return out.flatMap(([k, v], i) => (k === '-' && out[i + 1]?.[0] === '+' && out[i + 1][1] === v ? [['=', v]] : k === '+' && out[i - 1]?.[0] === '-' && out[i - 1][1] === v ? [] : [[k, v]]));
}
// Long stretches without a change are cut in the middle: the change is what has to be seen.
export function around(parts, keep = 90) {
  return parts.map(([k, v], i) => {
    if (k !== '=' || v.length <= keep * 2 + 40) return [k, v];
    const first = i === 0; const last = i === parts.length - 1;
    return [k, `${first && !last ? '' : v.slice(0, keep).replace(/\S*$/, '')}\u2026${last && !first ? '' : v.slice(-keep).replace(/^\S*/, '')}`];
  });
}

const PLACE = { caption: null, firstComment: 'bulk.d.comment', link: 'bulk.p.link', title: 'bulk.p.title', canonicalUrl: 'bulk.p.link', altText: 'bulk.p.alt' };
export function placeText(r, place, t, label) {
  if (place === 'caption') return r.places.length > 1 ? t('bulk.d.shared') : null;
  const network = Object.keys(OVERRIDE_FIELD).find((n) => OVERRIDE_FIELD[n] === place) || (place === 'ytDescription' ? 'youtube' : null);
  if (network) return t('bulk.d.own', { network: label(network) });
  return t(PLACE[place] || (/url$|link$/i.test(place) ? 'bulk.p.link' : 'bulk.p.other'));
}
// Why a post stays as it is.
export function whyText(r, mode, t, label) {
  const { code, params = {} } = r.why;
  if (code === 'held') return t('bulk.y.held', { network: params.networks.map(label).join(', ') });
  if (code === 'none') return t(r.inside ? 'bulk.y.inside' : r.locked ? 'bulk.y.locked' : 'bulk.y.none');
  return t(`bulk.y.${code === 'partly' ? 'posted' : code}`);
}
