// pdf-check.mjs - is this file a PDF that LinkedIn and the people there can open? A PDF comes from
// outside, so it is only read: the header, the lock, the page tree. Nothing in it is run, opened or
// fetched. The reading runs in a worker with a time and memory limit (inspectPdf), so a hostile file
// can neither block the server nor fill it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

// LinkedIn Documents API: 100 MB, 300 pages.
export const PDF_MAX_BYTES = 100 * 1024 * 1024;
export const PDF_MAX_PAGES = 300;
const TIME_LIMIT_MS = 20_000;
const INFLATE_LIMIT = 64 * 1024 * 1024;
const NODE_LIMIT = 20_000;

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
const ref = (text, key) => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(text); return m ? Number(m[1]) : null; };
const isType = (text, type) => new RegExp(`/Type\\s*/${type}(?![A-Za-z])`).test(text);

// A name can be written in codes (/#45ncrypt) and a comment can stand in between.
const LOCK = /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/;

// Every object of the file as text, streams left out. The last one with a number wins (a PDF is
// changed by appending). Objects packed into streams are unpacked, within a limit.
function readObjects(buf, s) {
  const objects = new Map();
  const at = new Map(); // where each one was written, so a later one wins, packed or not
  const packed = [];
  const trailers = [];
  const stream = /\bstream\r?\n/g;
  let st = null; // the next stream from here on: looked for once, not once per object
  let last = false;
  const re = /(\d{1,10})\s+\d{1,5}\s+obj\b|\btrailer\b/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const from = m.index + m[0].length;
    if (!m[1]) { trailers.push(s.slice(from, from + 65536).split('startxref')[0]); continue; }
    const end = s.indexOf('endobj', from);
    if (!last && (!st || st.index < from)) { stream.lastIndex = from; st = stream.exec(s); last = !st; }
    if (st && (end === -1 || st.index < end)) {
      const dict = s.slice(from, Math.min(st.index, from + 65536));
      const start = st.index + st[0].length;
      const len = Number(/\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)?.[1]);
      const byLength = Number.isFinite(len) && /^\s*endstream/.test(s.slice(start + len, start + len + 20)) ? start + len : -1;
      const stop = byLength !== -1 ? byLength : s.indexOf('endstream', start);
      if (stop === -1) return { objects, trailers, cut: true };
      if (isType(dict, 'ObjStm')) packed.push({ dict, start, stop });
      else if (isType(dict, 'XRef')) trailers.push(dict);
      objects.set(Number(m[1]), dict);
      at.set(Number(m[1]), m.index);
      re.lastIndex = stop;
    } else if (end !== -1) {
      objects.set(Number(m[1]), s.slice(from, end));
      at.set(Number(m[1]), m.index);
      re.lastIndex = end;
    } else return { objects, trailers, cut: true };
  }
  if (trailers.some((t) => LOCK.test(t) || LOCK.test(t.replace(/%[^\r\n]*/g, ' ').replace(/#([\da-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))))) return { objects, trailers, locked: true };
  let room = INFLATE_LIMIT;
  for (const { dict, start, stop } of packed) {
    if (room <= 0) break;
    let text;
    try {
      const raw = buf.subarray(start, stop);
      const out = /\/FlateDecode/.test(dict) ? zlib.inflateSync(raw, { maxOutputLength: room, finishFlush: zlib.constants.Z_SYNC_FLUSH }) : raw;
      room -= out.length;
      text = out.toString('latin1');
    } catch { continue; }
    const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1]);
    if (!Number.isFinite(first)) continue;
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const next = i + 3 < nums.length ? first + nums[i + 3] : text.length;
      if ((at.get(nums[i]) ?? -1) > start) continue;
      objects.set(nums[i], text.slice(first + nums[i + 1], next));
      at.set(nums[i], start);
    }
  }
  return { objects, trailers };
}

// The pages the page tree really holds, not the number the file claims.
function countPages(objects, rootNum) {
  const seen = new Set();
  const todo = [rootNum];
  let pages = 0;
  while (todo.length) {
    const n = todo.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    if (seen.size > NODE_LIMIT) return pages;
    const node = objects.get(n);
    if (node === undefined) return null;
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(node)?.[1] ?? (ref(node, 'Kids') !== null ? objects.get(ref(node, 'Kids')) : null);
    if (kids === null || kids === undefined) { pages += 1; continue; }
    for (const k of kids.matchAll(/(\d+)\s+\d+\s+R/g)) todo.push(Number(k[1]));
  }
  return pages;
}

// { ok: true, pages } or { ok: false, reason: not_pdf | too_big | locked | broken | too_many_pages }.
export function checkPdf(buf) {
  if (!buf.subarray(0, 1024).includes('%PDF-')) return fail('not_pdf');
  if (buf.length > PDF_MAX_BYTES) return fail('too_big', { bytes: buf.length });
  const { objects, trailers, cut, locked } = readObjects(buf, buf.toString('latin1'));
  if (locked) return fail('locked');
  if (cut) return fail('broken');
  const roots = trailers.map((t) => ref(t, 'Root')).filter((n) => n !== null && objects.has(n));
  let catalog = roots.length ? objects.get(roots[roots.length - 1]) : null;
  if (!catalog || ref(catalog, 'Pages') === null) catalog = [...objects.values()].filter((o) => isType(o, 'Catalog')).pop() || null;
  const top = catalog ? ref(catalog, 'Pages') : null;
  const pages = top === null ? null : countPages(objects, top);
  if (!pages) return fail('broken');
  if (pages > PDF_MAX_PAGES) return fail('too_many_pages', { pages });
  return { ok: true, pages };
}

const known = new Map(); // path, size and time of a file -> what was read

// The check for a file on disk or for bytes, with the fingerprint of the content:
// { ok, pages, bytes, sha256 } or { ok: false, reason, ... }.
export async function inspectPdf(source) {
  let key = null;
  if (typeof source === 'string') {
    let st;
    try { st = fs.statSync(source); } catch { return fail('missing'); }
    if (st.size > PDF_MAX_BYTES) return fail('too_big', { bytes: st.size });
    key = `${source}\0${st.ino}\0${st.size}\0${st.mtimeMs}`;
    if (known.has(key)) return known.get(key);
  } else if (source.length > PDF_MAX_BYTES) return fail('too_big', { bytes: source.length });
  const result = await new Promise((resolve) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { pdfCheck: source }, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    const timer = setTimeout(() => { worker.terminate(); resolve(fail('broken')); }, TIME_LIMIT_MS);
    const done = (r) => { clearTimeout(timer); resolve(r); };
    worker.once('message', done);
    worker.once('error', () => done(fail('broken')));
    worker.once('exit', () => done(fail('broken')));
  });
  if (key) { if (known.size > 200) known.clear(); known.set(key, result); }
  return result;
}

if (!isMainThread && workerData?.pdfCheck) {
  const src = workerData.pdfCheck;
  const buf = typeof src === 'string' ? fs.readFileSync(src) : Buffer.from(src);
  const r = checkPdf(buf);
  parentPort.postMessage(r.ok ? { ...r, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') } : r);
}
