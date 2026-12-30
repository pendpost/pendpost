// li-document.mjs - a PDF that LinkedIn gets with a post (post.liDocument). It goes to LinkedIn only
// and in place of the shared picture or video; every other network keeps the shared one.
//   stored: { path, title, pages, bytes, sha256 }
// A caller sends path and title. The rest is read from the file here, so what the owner approves is
// that very file: another file under the same name changes the fingerprint and is not sent.
import fs from 'node:fs';
import path from 'node:path';
import { activeRoot } from './context.mjs';
import { inspectPdf } from './pdf-check.mjs';

export const LI_DOC_TITLE_MAX = 400;
const PATH_RE = /^data\/media\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.pdf$/i;

export const PDF_REFUSED = Object.freeze({
  not_pdf: 'this file is not a PDF',
  too_big: 'the PDF is larger than 100 MB, the most LinkedIn takes',
  too_many_pages: 'the PDF has more than 300 pages, the most LinkedIn takes',
  locked: 'the PDF is protected with a password or restrictions: save it without protection first',
  broken: 'the PDF is damaged or not complete: export it again',
  missing: 'the PDF is no longer in the library',
});

const bad = (message, reason) => ({ error: { message, ...(reason ? { reason } : {}) } });
const baseTitle = (rel) => path.basename(rel).replace(/\.pdf$/i, '');
export const isPdfName = (name) => /\.pdf$/i.test(String(name || ''));
export const liDocumentPath = (doc) => (doc?.path && PATH_RE.test(doc.path) ? path.join(activeRoot(), doc.path) : null);

// What is stored for { path, title }: { value } or { error: { message, reason } }. null clears.
export async function readLiDocument(value) {
  if (value === null) return { value: null };
  if (typeof value !== 'object' || Array.isArray(value)) return bad('liDocument must be { path, title } (or null)');
  let rel = typeof value.path === 'string' ? value.path.trim() : '';
  if (rel && !rel.includes('/')) rel = `data/media/${rel}`;
  if (!PATH_RE.test(rel)) return bad('liDocument.path must name a PDF in the library, such as data/media/plan.pdf');
  if (value.title !== undefined && value.title !== null && typeof value.title !== 'string') return bad('liDocument.title must be a string');
  const title = (value.title ?? '').replace(/\s+/g, ' ').trim() || baseTitle(rel);
  if (title.length > LI_DOC_TITLE_MAX) return bad(`liDocument.title is ${title.length} characters, the most is ${LI_DOC_TITLE_MAX}`);
  const read = await inspectPdf(path.join(activeRoot(), rel));
  if (!read.ok) return bad(`${rel}: ${PDF_REFUSED[read.reason]}`, read.reason);
  return { value: { path: rel, title, pages: read.pages, bytes: read.bytes, sha256: read.sha256 } };
}

// Does it name the PDF the post already has (path and title)?
export const sameLiDocument = (value, stored) => Boolean(stored) && value?.path === stored.path && (value.title ?? stored.title) === stored.title;

// The read model of it: what is stored, and whether the very file is still there. The size is
// compared here (cheap, on every read), the whole content right before it is sent.
export function liDocumentView(doc, mediaUrl) {
  if (!doc || typeof doc !== 'object') return null;
  const abs = liDocumentPath(doc);
  let size = null;
  try { size = abs ? fs.statSync(abs).size : null; } catch { /* gone */ }
  return { ...doc, file: path.basename(String(doc.path || '')), exists: size !== null, changed: size !== null && size !== doc.bytes, url: size !== null ? mediaUrl(abs) : null };
}

// The post as LinkedIn gets it: its words and the PDF, without the shared file, poll or link card.
export const asLinkedInDocument = (post) => ({ ...post, type: 'text', poll: null, alsoStory: false, link: '', image: '' });

// Are the files there that this network sends? (LinkedIn needs its PDF, the others the shared file.)
export function laneMediaReady(post, platform, sharedReady) {
  if (platform === 'linkedin' && post.liDocument) return post.liDocument.exists === true;
  return sharedReady;
}
