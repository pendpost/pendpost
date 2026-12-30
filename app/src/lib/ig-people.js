// People on an Instagram post, as the engine sees them (lib/ig-people.mjs). App code cannot import the
// engine, so the rules stand here a second time; test/ig-people.test.mjs compares both.
export const IG_TAGS_MAX = 20;
export const IG_COAUTHORS_MAX = 3;
export const IG_NAME_MAX = 30;

// What the first part of an instagram.com address is when it is no person.
const NO_PERSON = /^(?:p|reels?|tv|explore|accounts|stories|direct|share|s|about|legal|_u|_n)$/;

export function cleanIgName(raw) {
  const text = String(raw ?? '').trim();
  const address = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?instagram\.com\//i.exec(text);
  const parts = (address ? text.slice(address[0].length) : text).replace(/[?#].*$/, '').toLowerCase().split('/').filter(Boolean);
  if (address && /^(?:stories|_u)$/.test(parts[0] || '') && parts[1] && parts[1] !== 'highlights') parts.shift();
  const name = (parts[0] || '').replace(/^@/, '');
  return address && NO_PERSON.test(name) ? `instagram.com/${name}` : name;
}

export function igNameProblem(name) {
  if (!name) return 'empty';
  if (name.includes('/')) return 'link';
  if (/\s/.test(name)) return 'space';
  if (name.length > IG_NAME_MAX) return 'long';
  if (!/^[a-z0-9._]+$/.test(name)) return 'sign';
  return /\.\.|\.$/.test(name) ? 'dot' : null;
}

export const tagsOf = (post) => post?.igPeople?.tags || [];
export const coauthorsOf = (post) => post?.igPeople?.coauthors || [];
export const hasIgPeople = (post) => tagsOf(post).length + coauthorsOf(post).length > 0;
export const igPeople = (tags, coauthors) => (tags.length || coauthors.length ? { tags, coauthors } : null);

export const isVideoFile = (file) => /\.(mp4|mov|m4v|webm)$/i.test(file || '');
const base = (item) => { const p = typeof item === 'string' ? item : item?.path || item?.file; return p ? p.split(/[\\/]/).pop() : null; };

// files: the names of the files of the post, in order. Which tags go out, which stay behind.
export function sentTags(post, items) {
  const files = items.map(base).map((file) => ({ file, video: isVideoFile(file) }));
  const carousel = post.type === 'carousel';
  const first = files.find((f) => !carousel || !f.video) || null;
  const tags = [];
  const left = [];
  for (const t of tagsOf(post)) {
    const on = t.file && files.some((f) => f.file) ? files.find((f) => f.file === t.file) : first;
    if (!on || (carousel && on.video)) { left.push(t); continue; }
    // A tag without a file means the first picture, where the same person may stand by name already.
    const twin = tags.find((x) => x.name === t.name && x.file === on.file);
    if (!twin) tags.push({ ...t, file: on.file });
    else if (twin.x === undefined && t.x !== undefined) Object.assign(twin, { x: t.x, y: t.y });
  }
  return { tags, left };
}

// Where each name stands on a picture: its place, or the bottom edge side by side.
export function placed(tags) {
  const loose = tags.filter((t) => t.x === undefined);
  return tags.map((t) => (t.x !== undefined ? t : { ...t, x: Math.round(((loose.indexOf(t) + 1) / (loose.length + 1)) * 1000) / 1000, y: 0.92, loose: true }));
}
