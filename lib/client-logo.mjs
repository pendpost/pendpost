// client-logo.mjs - the logo of a project is a file in that project's own data/media.
//   logo: { path, url? }   path = the file name there. `url` is only the place it was uploaded to: while a
//   project is being created it has no folder yet, so the file waits in the project that was open.
import fs from 'node:fs';
import path from 'node:path';
import { clientRoot } from './multi-client.mjs';

const OK = /\.(png|jpe?g)$/i;
const fileIn = (root, p) => {
  if (typeof p !== 'string' || !OK.test(p) || p.split(/[/\\]/).some((x) => x.startsWith('.')) || path.isAbsolute(p)) return null;
  const f = path.resolve(root, 'data', 'media', p);
  try { return fs.statSync(f).isFile() ? f : null; } catch { return null; }
};

// The file of a project's logo, or null. Never looks into another project: the same file name there
// is another client's logo.
export const logoFile = (root, logo) => fileIn(root, logo?.path);

// Brings a logo that was uploaded elsewhere into the project's own folder. Returns what is stored.
export function adoptLogo(root, logo) {
  if (fileIn(root, logo.path)) return { path: logo.path };
  let from = null;
  try { from = clientRoot(new URL(logo.url || '', 'http://x').searchParams.get('clientId') || ''); } catch { /* no other place named */ }
  const file = from && fileIn(from, logo.path);
  if (!file) return logo;
  const to = path.join(root, 'data', 'media', logo.path);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(file, to);
  return { path: logo.path };
}
