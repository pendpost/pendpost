// linkedin-files.mjs - a PDF or a single picture on its way to LinkedIn (Documents API, Images API,
// Microsoft Learn, read 29.12.2026). Uploading publishes nothing: LinkedIn deletes a file that no
// post uses. `api` is the caller's REST helper (scripts/linkedin-social.mjs), so token and version
// live in one place.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { liDocumentPath } from './li-document.mjs';

const fail = (code, message) => Object.assign(new Error(message), { liCode: code });
const POLL_MS = () => Number(process.env.PENDPOST_LINKEDIN_POLL_MS) || 3000;
const POLL_LIMIT_MS = 5 * 60 * 1000;

async function upload(kind, bytes, { api, token, owner }) {
  const { data } = await api('POST', `/${kind}s`, { query: { action: 'initializeUpload' }, body: { initializeUploadRequest: { owner } }, token });
  const { uploadUrl, [kind]: urn } = data.value || {};
  if (!uploadUrl || !urn) throw new Error(`LinkedIn ${kind} upload: no upload address in the answer`);
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: bytes });
  if (!put.ok) throw new Error(`LinkedIn ${kind} upload: HTTP ${put.status}`);
  return urn;
}

// LinkedIn works on a file before a post may use it.
async function whenReady(kind, urn, { api, token }) {
  const until = Date.now() + POLL_LIMIT_MS;
  for (;;) {
    const { data } = await api('GET', `/${kind}s/${encodeURIComponent(urn)}`, { token });
    if (data.status === 'AVAILABLE') return urn;
    if (data.status === 'PROCESSING_FAILED') throw fail('li_file_refused', `LinkedIn could not process the ${kind === 'document' ? 'PDF' : 'picture'}. Nothing was posted.`);
    if (Date.now() > until) throw new Error(`LinkedIn ${kind} ${urn} is still being processed after 5 minutes: HTTP 408`);
    await new Promise((r) => setTimeout(r, POLL_MS()));
  }
}

// The PDF of an approved post. The very file that was approved, or nothing: its content is compared
// with the fingerprint in the plan right before it is sent.
export function approvedPdf(doc) {
  let bytes;
  try { bytes = fs.readFileSync(liDocumentPath(doc)); } catch { throw fail('media_missing', `the PDF for LinkedIn (${path.basename(doc.path)}) is no longer in the library`); }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== doc.sha256) throw fail('invalid_media', `the PDF for LinkedIn (${path.basename(doc.path)}) is another file than the one that was approved: choose it again on the post`);
  return bytes;
}

export const uploadDocument = async (bytes, ctx) => whenReady('document', await upload('document', bytes, ctx), ctx);
export const uploadPicture = async (file, ctx) => whenReady('image', await upload('image', fs.readFileSync(file), ctx), ctx);

export const LI_PICTURE_RE = /\.(jpe?g|png|gif)$/i;
export const LI_ALT_MAX = 4086;
