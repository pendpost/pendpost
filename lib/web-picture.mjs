// web-picture.mjs - one picture from a web address into the project's library.
//
// The address comes from a table, so from outside: https only, no private address at any hop (the
// guard of lib/radar-feed.mjs, checked again when the socket connects), a size cap, a time cap, and
// only bytes that really are a picture. Never called while a table is only checked.
import fs from 'node:fs';
import path from 'node:path';
import { checkFeedUrl, guardedGet, guardedLookup } from './radar-feed.mjs';
import { rendersDir } from './assets.mjs';

export const PICTURE_MAX_BYTES = 15 * 1024 * 1024;
const PICTURE_TIMEOUT_MS = 15_000;
const MAX_HOPS = 4;

const kindOf = (b) => {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return '.png';
  if (/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return '.gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  return null;
};

const httpsOnly = (raw) => /^https:\/\//i.test(String(raw || '').trim());
export const isWebAddress = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(s || '').trim());

// Could this address be fetched at all? Looks at the address only, asks no server, not even for a name.
export async function pictureAddressProblem(raw) {
  if (!httpsOnly(raw)) return 'only https addresses';
  const check = await checkFeedUrl(raw, { resolve: async () => ['1.1.1.1'] });
  return check.ok ? null : check.reason;
}

// { ok: true, bytes, ext, name } or { ok: false, reason }. `resolve` and `get` are the test seams.
export async function fetchPicture(raw, { resolve, get = guardedGet, maxBytes = PICTURE_MAX_BYTES, timeoutMs = PICTURE_TIMEOUT_MS } = {}) {
  let current = String(raw || '').trim();
  const seam = resolve ? { resolve } : {};
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    if (!httpsOnly(current)) return { ok: false, reason: 'only https addresses' };
    const check = await checkFeedUrl(current, seam);
    if (!check.ok) return { ok: false, reason: check.reason };
    const res = await get(check.url, { lookup: guardedLookup(seam), timeoutMs, maxBytes, raw: true, headers: { 'User-Agent': 'pendpost (+https://pendpost.com)', Accept: 'image/*' } });
    if (res.error) return { ok: false, reason: res.error };
    if (res.status >= 300 && res.status < 400) {
      const to = res.header('location');
      if (!to) return { ok: false, reason: `HTTP ${res.status}` };
      try { current = new URL(to, check.url).toString(); } catch { return { ok: false, reason: 'bad redirect' }; }
      continue;
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: `HTTP ${res.status}` };
    if (res.tooBig) return { ok: false, reason: `larger than ${Math.round(maxBytes / 1024 / 1024)} MB` };
    const bytes = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body || '');
    const ext = kindOf(bytes);
    if (!ext) return { ok: false, reason: 'not a picture (jpg, png, gif or webp)' };
    let name = '';
    try { name = decodeURIComponent(path.posix.basename(new URL(raw).pathname)); } catch { /* named below */ }
    name = name.replace(/\.[a-z0-9]{1,5}$/i, '').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return { ok: true, bytes, ext, name: name || 'picture' };
  }
  return { ok: false, reason: 'too many redirects' };
}

// Into data/media, never over a file that is there. The same picture under the same name is used again.
// -> { file, fresh }: fresh = this call wrote it, so a write that fails later can take it away.
export function keepPicture({ bytes, ext, name }) {
  const dir = rendersDir();
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i < 1000; i += 1) {
    const file = `${name}${i > 1 ? `-${i}` : ''}${ext}`;
    const abs = path.join(dir, file);
    try {
      fs.writeFileSync(abs, bytes, { flag: 'wx' });
      return { file, fresh: true };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const st = fs.statSync(abs);
      if (st.isFile() && st.size === bytes.length && fs.readFileSync(abs).equals(bytes)) return { file, fresh: false };
    }
  }
  throw new Error('no free name for the picture');
}
