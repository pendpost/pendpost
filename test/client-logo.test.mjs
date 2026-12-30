// test/client-logo.test.mjs - the logo of a project stands in the project's own folder and is never
// another project's file of the same name (lib/client-logo.mjs).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-logo-'));
process.env.PENDPOST_ROOT = WS; process.env.PENDPOST_MODE = 'mock';
let pass = 0; const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
try {
  const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs'); initMultiClient();
  const { createClient, updateClient } = await import('../lib/clients.mjs');
  const { logoFile } = await import('../lib/client-logo.mjs');
  const media = (id) => path.join(clientRoot(id), 'data', 'media');
  const put = (id, name, text) => { fs.mkdirSync(media(id), { recursive: true }); fs.writeFileSync(path.join(media(id), name), text); };
  put('default', 'logo.png', 'of alpenrad');
  const made = createClient({ id: 'alpenrad', displayName: 'Alpenrad', logo: { path: 'logo.png', url: '/media?p=data%2Fmedia%2Flogo.png&clientId=default' }, actor: 'owner' });
  ok(made.ok && made.client.logo.path === 'logo.png' && !made.client.logo.url, 'a project can be created with its logo');
  ok(fs.readFileSync(logoFile(clientRoot('alpenrad'), made.client.logo), 'utf8') === 'of alpenrad', 'the file was brought into its own folder');
  const other = createClient({ id: 'berg', displayName: 'Bergbäckerei', actor: 'owner' });
  const set = updateClient({ id: 'berg', ifRev: other.client.rev, logo: 'logo.png', actor: 'owner' });
  ok(set.ok && logoFile(clientRoot('berg'), set.client.logo) === null, "a name that exists only elsewhere is not another client's logo");
  put('berg', 'wide.jpg', 'x');
  const again = updateClient({ id: 'berg', ifRev: set.rev, logo: { path: 'wide.jpg' }, actor: 'owner' });
  ok(again.ok && logoFile(clientRoot('berg'), again.client.logo), 'a file of its own is taken as it is');
  ok(!createClient({ id: 'x1', displayName: 'X', logo: { path: '../../secret.png' }, actor: 'owner' }).ok, 'a path out of the folder is refused');
  ok(logoFile(clientRoot('berg'), { path: '.studio-token' }) === null && logoFile(clientRoot('berg'), { path: 'a/../../x.png' }) === null, 'no dot file, no way out');
  console.log(`\n${pass} passed, 0 failed`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
