// ig-people.mjs - people on an Instagram post (beta, posting.beta.instagramPeople):
//   igPeople { tags: [{ name, x?, y?, file? }], coauthors: [name] }
// A tag belongs to a picture: `file` names it, x and y (0 to 1) say where the person is. Facts about
// Instagram with their sources: docs/ux/s3-networks-frame.md, I1 to I7.
//
// pendpost cannot look a name up. Instagram judges it when the post goes out, and before anything is
// public: the container is refused. Which name it was is found by asking for one container per name.
import path from 'node:path';
import { betaOn } from './config.mjs';
import { betaOffMessage } from './network-betas.mjs';

export const IG_TAGS_MAX = 20;
export const IG_COAUTHORS_MAX = 3;
export const IG_NAME_MAX = 30;
export const IG_NAME_REFUSED = 'ig_name_refused';

// What the first part of an instagram.com address is when it is no person.
const NO_PERSON = /^(?:p|reels?|tv|explore|accounts|stories|direct|share|s|about|legal|_u|_n)$/;

// "@Luca", "instagram.com/luca/" and "luca" are one name.
export function cleanIgName(raw) {
  const text = String(raw ?? '').trim();
  const address = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?instagram\.com\//i.exec(text);
  const parts = (address ? text.slice(address[0].length) : text).replace(/[?#].*$/, '').toLowerCase().split('/').filter(Boolean);
  if (address && /^(?:stories|_u)$/.test(parts[0] || '') && parts[1] && parts[1] !== 'highlights') parts.shift();
  const name = (parts[0] || '').replace(/^@/, '');
  return address && NO_PERSON.test(name) ? `instagram.com/${name}` : name;
}

// Why a name cannot exist: 'empty' | 'link' | 'space' | 'long' | 'sign' | 'dot' | null. Twin: app/src/lib/ig-people.js
export function igNameProblem(name) {
  if (!name) return 'empty';
  if (name.includes('/')) return 'link';
  if (/\s/.test(name)) return 'space';
  if (name.length > IG_NAME_MAX) return 'long';
  if (!/^[a-z0-9._]+$/.test(name)) return 'sign';
  return /\.\.|\.$/.test(name) ? 'dot' : null;
}

const SAID = {
  empty: 'a name is empty', link: 'is the address of a post or a page, not of a person', dot: 'ends with a dot or has two in a row, Instagram names do not', space: 'has a space, Instagram names have none', long: `is longer than ${IG_NAME_MAX} characters`,
  sign: 'may only have letters without accents, digits, dots and underscores',
};
const place = (v) => Math.round(v * 1000) / 1000;
const isPlace = (v) => typeof v === 'number' && v >= 0 && v <= 1;
const bad = (message) => ({ error: { ok: false, code: 'invalid_input', message } });
const people = (post) => ({ tags: post?.igPeople?.tags || [], coauthors: post?.igPeople?.coauthors || [] });

export const hasIgPeople = (post) => people(post).tags.length + people(post).coauthors.length > 0;

// What a caller sent, in the one form that is stored: { value } (null = nobody) or { error }.
export function takeIgPeople(raw, stored = null) {
  if (raw === null || raw === undefined) return { value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return bad('igPeople must be { tags: [{ name, x, y, file }], coauthors: [name] } (or null)');
  const odd = Object.keys(raw).find((k) => k !== 'tags' && k !== 'coauthors');
  if (odd) return bad(`igPeople has tags and coauthors, not ${odd}`);
  const lists = { tags: raw.tags ?? [], coauthors: raw.coauthors ?? [] };
  for (const k of ['tags', 'coauthors']) if (!Array.isArray(lists[k])) return bad(`igPeople.${k} must be a list`);
  // Far too many: said before anything is compared.
  const most = { tags: IG_TAGS_MAX, coauthors: IG_COAUTHORS_MAX };
  for (const k of ['tags', 'coauthors']) if (lists[k].length > most[k] * 5) return bad(`igPeople.${k} has ${lists[k].length} names, the most is ${most[k]}`);
  const named = (n) => { const name = cleanIgName(n); const why = igNameProblem(name); return why ? { why: why === 'empty' ? SAID.empty : `"${name.slice(0, 40)}" ${SAID[why]}` } : { name }; };
  const tags = [];
  for (const row of lists.tags) {
    const t = typeof row === 'string' ? { name: row } : row;
    if (!t || typeof t !== 'object') return bad('a tag must be { name, x, y, file }');
    const { name, why } = named(t.name);
    if (why) return bad(`igPeople.tags: ${why}`);
    const placed = t.x !== undefined && t.x !== null;
    if (placed !== (t.y !== undefined && t.y !== null) || (placed && !(isPlace(t.x) && isPlace(t.y)))) return bad(`igPeople.tags: x and y of ${name} must both be numbers from 0 to 1, or both be left out`);
    if (t.file !== undefined && t.file !== null && typeof t.file !== 'string') return bad(`igPeople.tags: file of ${name} must be the name of a picture on this post`);
    const file = t.file ? path.basename(t.file) : null;
    // A person stands once on a picture.
    if (tags.some((x) => x.name === name && (x.file || null) === file)) continue;
    tags.push({ name, ...(placed ? { x: place(t.x), y: place(t.y) } : {}), ...(file ? { file } : {}) });
  }
  const coauthors = [];
  for (const n of lists.coauthors) {
    const { name, why } = named(n);
    if (why) return bad(`igPeople.coauthors: ${why}`);
    if (!coauthors.includes(name)) coauthors.push(name);
  }
  if (tags.length > IG_TAGS_MAX) return bad(`igPeople.tags has ${tags.length} tags, the most is ${IG_TAGS_MAX}`);
  if (coauthors.length > IG_COAUTHORS_MAX) return bad(`igPeople.coauthors has ${coauthors.length} names, Instagram takes ${IG_COAUTHORS_MAX}`);
  const value = tags.length || coauthors.length ? { tags, coauthors } : null;
  // Switched off: names can be taken away, none can be added or moved.
  if (value && !betaOn('instagramPeople')) {
    const was = people({ igPeople: stored });
    const known = tags.every((t) => was.tags.some((x) => JSON.stringify(x) === JSON.stringify(t))) && coauthors.every((n) => was.coauthors.includes(n));
    if (!known) return { error: { ok: false, code: 'disabled', message: betaOffMessage('instagramPeople') } };
  }
  return { value };
}

const isVideo = (file) => /\.(mp4|mov|m4v|webm)$/i.test(file || '');
const fileOf = (item) => (item?.path || item?.file ? path.basename(item.path || item.file) : null);

// The files Instagram gets with this post, each { file, video }. Works on a raw post and on the read model.
function filesOf(post) {
  const items = post.type === 'carousel' ? (Array.isArray(post.mediaItems) ? post.mediaItems : post.media?.items || []) : [{ path: post.path || post.file || post.media?.path || post.media?.file }];
  return items.map(fileOf).map((file) => ({ file, video: isVideo(file) }));
}

// Who goes to Instagram with this post, and which tags stay behind: those on a file that is not sent,
// and those on a video in a carousel (I2). { tags: [{ ...tag, file }], coauthors, left: [tag] }
export function igPeopleOf(post) {
  const all = people(post);
  const files = filesOf(post);
  const carousel = post.type === 'carousel';
  const first = files.find((f) => !carousel || !f.video) || null;
  const tags = [];
  const left = [];
  for (const t of all.tags) {
    const on = t.file && files.some((f) => f.file) ? files.find((f) => f.file === t.file) : first;
    if (!on || (carousel && on.video)) { left.push(t); continue; }
    // A tag without a file means the first picture, where the same person may stand by name already.
    const twin = tags.find((x) => x.name === t.name && x.file === on.file);
    if (!twin) tags.push({ ...t, file: on.file });
    else if (twin.x === undefined && t.x !== undefined) Object.assign(twin, { x: t.x, y: t.y });
  }
  return { tags, coauthors: post.type === 'story' ? [] : all.coauthors, left, uninvited: post.type === 'story' ? all.coauthors : [] };
}

// Instagram's user_tags for one file. A picture in the feed needs a place for everybody: who has none
// stands at the bottom edge, side by side. A video takes no place, in a story it is optional.
export function userTags(tags, { video = false, story = false } = {}) {
  const loose = tags.filter((t) => t.x === undefined);
  return tags.map((t) => {
    if (video) return { username: t.name };
    if (t.x !== undefined) return { username: t.name, x: t.x, y: t.y };
    return story ? { username: t.name } : { username: t.name, x: place((loose.indexOf(t) + 1) / (loose.length + 1)), y: 0.92 };
  });
}

// ---- sending (scripts/meta-social.mjs) ----

const AUTH_OR_LIMIT = new Set([-1, 1, 2, 4, 10, 17, 32, 102, 190, 341, 368, 613, 9004, 9007]);
const isRefusal = (err) => err?.httpStatus >= 400 && err.httpStatus < 500 && err.fbCode && !AUTH_OR_LIMIT.has(err.fbCode) && !(err.fbCode >= 200 && err.fbCode < 300)
  && !(err.fbCode >= 80000 && err.fbCode < 81000); // the limits per account
const words = (err) => `${err?.fbUserTitle || ''} ${err?.fbUserMsg || ''} ${err?.message || ''}`;
// Meta documents no answer for a wrong name. Others report "Invalid user id" with code 110.
const aboutNames = (err) => isRefusal(err) && (err.fbCode === 110 || /invalid user|user_?names?\b|user_?tags?\b|tagged|collaborator/i.test(words(err)));

// Is this name in what Instagram said? A person can be called "user": then only with @ or in quotes.
const PLAIN = /^(?:users?|user_?names?|accounts?|names?|tags?|tagged|media|instagram|invalid|errors?|pages?|people|person|collaborators?|public|private|post|posts|photo|image|video|id|the|an?|is|are|was|not|no|can|cannot|be|to|of|on|in|by|and|or|for|this|that|with)$/;
const saidIn = (err, name) => {
  const n = name.replace(/\./g, '\\.');
  return new RegExp(`${PLAIN.test(name) ? '[@\'"“‘]' : '(?<![a-z0-9._])'}${n}(?![a-z0-9_]|\\.[a-z0-9_])`, 'i').test(words(err));
};

export function nameRefused(names, cause = null) {
  const who = names.slice(0, 5).map((n) => `@${n}`).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
  const message = names.length
    ? `Instagram did not accept ${who}: the name does not exist, or the account is private. Nothing was posted on Instagram.`
    : 'Instagram did not accept one of the people on this post: a name does not exist, or an account is private. Nothing was posted on Instagram.';
  return Object.assign(new Error(message, cause ? { cause } : undefined), { fbCode: IG_NAME_REFUSED, httpStatus: 400, retriable: false, names, refused: true });
}

const params = (tags, coauthors, how) => ({
  ...(tags.length ? { user_tags: JSON.stringify(userTags(tags, how)) } : {}),
  ...(coauthors.length ? { collaborators: JSON.stringify(coauthors) } : {}),
});

// Make one container with people. A container is not public and lapses after a day, so when it is
// refused more of them can say why: does it work with nobody, and with each person alone?
export async function namedContainer(create, base, { tags = [], coauthors = [], ...how } = {}) {
  if (!tags.length && !coauthors.length) return create(base);
  try { return await create({ ...base, ...params(tags, coauthors, how) }); } catch (err) {
    if (!isRefusal(err)) throw err;
    try { await create(base); } catch { throw err; }
    // One no can be a passing one: a name is refused when Instagram says so twice.
    const refuses = async (people) => {
      for (let i = 0; i < 2; i += 1) {
        try { await create({ ...base, ...people }); return false; } catch (one) { if (!isRefusal(one)) throw one; }
      }
      return true;
    };
    const names = [];
    const alone = [...tags.map((t) => [t.name, [t], []]), ...coauthors.map((n) => [n, [], [n]])];
    for (const [name, t, c] of alone) if (!names.includes(name) && await refuses(params(t, c, how))) names.push(name);
    if (names.length) throw nameRefused(names, err);
    // Everybody is fine alone: then together once more. Refused again, nobody knows who it is.
    try { return await create({ ...base, ...params(tags, coauthors, how) }); } catch (again) { throw isRefusal(again) ? nameRefused([], again) : again; }
  }
}

// Send with the people of the post. run(people) puts it out once (sendOnce) and throws when it was
// refused. `drop`: the owner prefers it to go out without a refused name; when Instagram does not say
// which one it is, the post waits, or people who are fine would be lost. onDrop(names) keeps who was
// left out before anything is public. Returns { media, without }.
export async function withIgPeople({ post, drop = false, run, onDrop = async () => {} }) {
  let { tags, coauthors } = igPeopleOf(post);
  const without = [];
  for (;;) {
    const names = [...new Set([...tags.map((t) => t.name), ...coauthors])];
    try { return { media: await run({ tags, coauthors }), without }; } catch (err) {
      if (!names.length || (err.fbCode !== IG_NAME_REFUSED && !aboutNames(err))) throw err;
      const refused = err.fbCode === IG_NAME_REFUSED ? err : nameRefused(names.length === 1 ? names : names.filter((n) => saidIn(err, n)), err);
      if (!drop || !refused.names.length) throw refused;
      const out = refused.names;
      without.push(...out);
      tags = tags.filter((t) => !out.includes(t.name));
      coauthors = coauthors.filter((n) => !out.includes(n));
      await onDrop(without);
    }
  }
}

// What each co-author answered: 'accepted' or 'open'. Instagram has no word for "declined" (I4), and
// a name it does not list any more says nothing either. Meta's own example spells it "Accpeted".
export async function readCoauthors({ graph, id, token, post }) {
  const asked = people(post).coauthors;
  if (!asked.length || post.type === 'story') return null;
  const rows = (await graph('GET', `/${id}/collaborators`, { access_token: token })).data || [];
  return { at: new Date().toISOString(), list: asked.map((name) => ({ name, state: rows.some((r) => String(r.username || '').toLowerCase() === name && /^acc/i.test(r.invite_status || '')) ? 'accepted' : 'open' })) };
}
