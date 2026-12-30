#!/usr/bin/env node
// test/desktop-electron.test.mjs - the Linux and Windows desktop shell's pure parts.
//
// The window shows remote content (feed items, comments), so where a link may lead is
// the security boundary; the workspace path is the data-safety one (see lib.mjs). Starting
// the real app is smoke.mjs's job, in release-desktop.yml. Zero-dep, network-free.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyNavigation, isPendpostHealth, messageHtml, resolveConfig,
} from '../packaging/desktop/electron/lib.mjs';
import { studioTokenFile } from '../lib/studio-token.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); console.log(`  ok - ${msg}`); pass += 1; };

// ---- navigation ----
for (const [url, want] of [
  ['http://127.0.0.1:8090/', 'studio'],
  ['http://localhost:8090/#/planner', 'studio'],
  ['http://127.0.0.1:9999/', 'external'],
  ['http://127.0.0.1.evil.example:8090/', 'external'],
  ['http://127.0.0.1:8090@evil.example/', 'external'],
  ['https://127.0.0.1:8090/', 'external'],
  ['https://pendpost.com/', 'external'],
  ['mailto:hello@pendpost.com', 'external'],
  ['pendpost-app://restart', 'restart'],
  ['pendpost-app://other', 'block'],
  ['file:///etc/passwd', 'block'],
  ['smb://host/share', 'block'],
  ['ms-settings:privacy', 'block'],
  ['javascript:alert(1)', 'block'],
  ['not a url', 'block'],
]) eq(classifyNavigation(url, 8090), want, `${url} -> ${want}`);

// ---- configuration ----
const home = path.resolve('/home/someone');
const defaults = resolveConfig({ env: {}, home });
eq(defaults.port, 8090, 'the default port is 8090');
eq(defaults.root, path.join(home, '.pendpost', 'workspace'), 'the workspace is ~/.pendpost/workspace');
eq(resolveConfig({ env: { APPDATA: '/x/AppData', PENDPOST_PORT: '0' }, home }), defaults, 'APPDATA and an invalid port change nothing');
// The app reads the token file the server writes, so both must agree on its name.
for (const port of ['8090', '9000']) {
  process.env.PENDPOST_STUDIO_TOKEN_DIR = path.resolve('/tokens');
  eq(resolveConfig({ env: { ...process.env, PENDPOST_PORT: port }, home }).tokenFile, studioTokenFile(port), `the token file for port ${port} matches the server's`);
}
const custom = resolveConfig({ env: { PENDPOST_ROOT: '/srv/pp', PENDPOST_PORT: '9000' }, home });
eq([custom.root, custom.port], [path.resolve('/srv/pp'), 9000], 'PENDPOST_ROOT and PENDPOST_PORT win');

// ---- only pendpost is ever loaded ----
eq(isPendpostHealth({ ok: true, version: '2.17.0', pid: 1, schedulerRunning: false }), true, 'a pendpost health answer is recognised');
for (const other of [null, 'ok', {}, { ok: true }, { ok: true, version: '1' }]) {
  eq(isPendpostHealth(other), false, `${JSON.stringify(other)} is not pendpost`);
}

// ---- the message page ----
eq(messageHtml('<b>', '"&"', '<i>').includes('<b>'), false, 'the message page escapes its text');

// ---- packaging stays consistent ----
const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/release-desktop.yml'), 'utf8');
const builder = fs.readFileSync(path.join(REPO, 'packaging/desktop/electron/electron-builder.config.cjs'), 'utf8');
for (const asset of ['pendpost-linux-x86_64.AppImage', 'pendpost-linux-amd64.deb', 'pendpost-windows-setup.exe']) {
  eq(workflow.includes(asset) && builder.includes(asset), true, `${asset} has one name in the builder and the workflow`);
}
const desktopPkg = JSON.parse(fs.readFileSync(path.join(REPO, 'packaging/desktop/electron/package.json'), 'utf8'));
eq(desktopPkg.dependencies, undefined, 'the desktop shell ships no npm dependency');

console.log(`[desktop-electron] OK (${pass} assertions).`);
