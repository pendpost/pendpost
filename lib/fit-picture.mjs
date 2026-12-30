// fit-picture.mjs - a picture as a network takes it: small enough, and without what the camera wrote
// into it. Bluesky hands out the very file it was given, with the place it was taken at if that is
// still in there. The file in the library is never touched.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { probeMedia } from './assets.mjs';
import { resolveBin } from './util.mjs';

const run = promisify(execFile);
const SIDES = [2000, 1600, 1200, 800];

export function pictureType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (/^GIF8/.test(b.toString('latin1', 0, 4))) return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const NOTES = /Exif\0\0|http:\/\/ns\.adobe\.com\/xap|Photoshop 3\.0|eXIf|EXIF|XMP |iTXtXML:com\.adobe\.xmp/;
export const hasCameraNotes = (b) => NOTES.test(b.toString('latin1', 0, 300_000)) || (pictureType(b) !== 'image/jpeg' && NOTES.test(b.toString('latin1', Math.max(0, b.length - 300_000))));

// `source` is a path or the bytes. { bytes, type, width, height } or { problem }.
export async function fitPicture(source, maxBytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-fit-'));
  try {
    let file = source;
    if (Buffer.isBuffer(source)) { file = path.join(dir, 'in'); fs.writeFileSync(file, source); }
    const bytes = fs.readFileSync(file);
    const type = pictureType(bytes);
    if (type && bytes.length <= maxBytes && !hasCameraNotes(bytes)) return { bytes, type, ...(await sizeOf(file)) };
    const out = path.join(dir, 'out.jpg');
    for (const side of SIDES) {
      for (const q of ['2', '5', '9']) {
        // Turned as the camera said, on white where the picture is see-through.
        const filter = `[0:v]scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease,split[a][b];[a]drawbox=color=white:t=fill:replace=1[bg];[bg][b]overlay,format=yuvj420p`;
        try {
          await run(resolveBin('ffmpeg'), ['-y', '-v', 'error', '-i', file, '-filter_complex', filter, '-frames:v', '1', '-map_metadata', '-1', '-q:v', q, out], { timeout: 60_000 }); // eslint-disable-line no-await-in-loop
        } catch (err) {
          return { problem: err.code === 'ENOENT' ? 'ffmpeg is not installed, so the picture cannot be made ready' : 'the picture cannot be read' };
        }
        if (fs.statSync(out).size <= maxBytes) return { bytes: fs.readFileSync(out), type: 'image/jpeg', ...(await sizeOf(out)) }; // eslint-disable-line no-await-in-loop
      }
    }
    return { problem: 'the picture cannot be made small enough' };
  } catch (err) {
    return { problem: err.code === 'ENOENT' ? 'the picture is not on the disk' : 'the picture cannot be read' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function sizeOf(file) {
  const p = await probeMedia(file);
  return p?.width && p?.height ? { width: p.width, height: p.height } : {};
}
