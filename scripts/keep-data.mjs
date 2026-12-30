#!/usr/bin/env node
// keep-data.mjs - npm runs this before it finishes installing pendpost ("preinstall" in package.json).
//
// Up to 2.18.0 the data of a pendpost started without PENDPOST_ROOT lies in the package's own folder. npm has
// moved that folder aside by now (`.pendpost-Ab12Cd34` beside the new one) and deletes it when it is done, with
// all plans, logins and pictures. So the data is copied into the new folder; at the first start pendpost takes it
// to a folder of its own (lib/npm-folder.mjs). Nothing else happens here: no network, no other file, no build.
// In a checkout and at a first install there is nothing beside it, and it does nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The same list as in lib/npm-folder.mjs; this file stands alone, npm runs it in a half-finished folder.
export const ROOT_FILES = ['.env', 'config.json', 'state.json', 'cloud.json', 'followers.json', 'numbers.json', 'rules.json'];

export function keepData(here) {
  if (!/[/\\]node_modules[/\\]pendpost$/.test(here)) return null;
  const beside = path.dirname(here);
  const old = fs.readdirSync(beside).filter((n) => /^\.pendpost-\w+$/.test(n)).map((n) => path.join(beside, n))
    .find((p) => {
      // A link: the data lies elsewhere already. Without the list of projects no pendpost ever ran here.
      try { return fs.lstatSync(path.join(p, 'data')).isDirectory() && fs.existsSync(path.join(p, 'data', 'clients.json')); } catch { return false; }
    });
  if (!old) return null;
  const owner = fs.statSync(path.join(old, 'data'));
  const mine = (p) => { if (process.getuid?.() === 0) fs.lchownSync(p, owner.uid, owner.gid); };
  const copy = (src, dest) => fs.cpSync(src, dest, { recursive: true, force: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
  copy(path.join(old, 'data'), path.join(here, 'data'));
  const walk = (p) => { mine(p); if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n)); };
  walk(path.join(here, 'data'));
  for (const f of ROOT_FILES) {
    const src = path.join(old, f);
    if (fs.existsSync(src) && fs.statSync(src).mtime.getFullYear() > 1990) { copy(src, path.join(here, f)); mine(path.join(here, f)); }
  }
  return old;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    if (keepData(here)) console.log('pendpost: your plans, logins and files came along from the version before');
  } catch (e) {
    // Going on would let npm delete the only copy. Stopped here, npm puts the old version back with everything in it.
    console.error(`pendpost: the update was stopped, because your plans, logins and files could not be copied (${e.code || e.message}). Nothing is lost: they are in ${path.join(here, 'data')} as before.`);
    process.exit(1);
  }
}
