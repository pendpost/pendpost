#!/usr/bin/env node
// test/saved-texts.test.mjs - saved blocks and templates (lib/saved-texts.mjs, frame B1 to B8).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-saved-'));
process.env.PENDPOST_ROOT = WS;
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ hashtagPresets: ['#alpenrad #winter', '', '#alpenrad #service'] }));
const { listSavedTexts, saveText, deleteText } = await import('../lib/saved-texts.mjs');
const { withClient } = await import('../lib/context.mjs');
const FILE = path.join(WS, 'data', 'saved-texts.json');
const names = (l) => l.map((x) => x.name);
const own = { actor: 'owner' };
const wait = () => new Promise((r) => { setTimeout(r, 4); });

// B8
ok(names(listSavedTexts().blocks).join() === '#alpenrad,#alpenrad 2' && !fs.existsSync(FILE), 'old hashtag presets show as blocks, named after the first hashtag; reading writes nothing');

// B1, B2
const hours = await saveText({ kind: 'block', name: ' Opening hours ', text: 'Tue to Fri 9:00 to 18:00', ...own });
ok(hours.ok && hours.item.name === 'Opening hours' && hours.item.by === 'owner', 'a block is saved with its name and who saved it');
ok(listSavedTexts().blocks.length === 3, 'the presets stay after the first save');
await deleteText({ id: 'preset-1', ...own });
ok(!names(listSavedTexts().blocks).includes('#alpenrad'), 'a deleted preset does not come back from the settings file');
ok((await saveText({ kind: 'block', name: 'opening HOURS', text: 'x', ...own })).code === 'name_taken', 'a taken name is refused, whatever its capitals');
await wait();
const again = await saveText({ kind: 'block', name: 'Opening hours', text: 'New hours', replace: true, ...own });
ok(again.ok && again.replaced === hours.item.id && listSavedTexts({ q: 'hours' }).blocks.length === 1, 'replace takes the place of the old one');
for (const bad of [{ kind: 'x', name: 'a', text: 'b' }, { kind: 'block', name: '', text: 'b' }, { kind: 'block', name: 'a', text: '  ' }, { kind: 'block', name: 'a'.repeat(81), text: 'b' }]) {
  assert.equal((await saveText({ ...bad, ...own })).code, 'invalid_input');
}
ok((await saveText({ kind: 'block', name: 'a', text: 'b' })).code === 'invalid_input', 'nothing is saved without a name, a text or an actor');
await wait();
await saveText({ id: 'preset-2', used: true, ...own });
ok(listSavedTexts().blocks[0].id === 'preset-2', 'the last used one comes first');
ok(listSavedTexts({ q: 'NEW h' }).blocks[0].name === 'Opening hours', 'search reads the text too');

// B3
const id = again.item.id;
await saveText({ id, text: 'Changed', ...own });
ok(listSavedTexts({ q: 'changed' }).blocks[0].name === 'Opening hours', 'a change keeps the name');
await deleteText({ id, ...own });
ok(listSavedTexts({ q: 'changed' }).blocks.length === 0 && (await saveText({ id, restore: true, ...own })).item.text === 'Changed', 'a deleted one can be brought back');
ok((await saveText({ id: 'nope', name: 'x', ...own })).code === 'not_found', 'an unknown one is named as gone');

// B4, B5
const tpl = await saveText({ kind: 'template', name: 'Service offer', post: { caption: '[What] until [date]', xCaption: 'short', igCaption: null, firstComment: '', platforms: ['instagram', 'x', 'x'], type: 'image' }, ...own });
assert.deepEqual(tpl.item.post, { caption: '[What] until [date]', xCaption: 'short', platforms: ['instagram', 'x'], type: 'image' });
ok(listSavedTexts({ kind: 'template' }).templates.length === 1 && !listSavedTexts({ kind: 'template' }).blocks.length, 'a template holds text, own texts, platforms and format');
ok((await saveText({ kind: 'template', name: 't', post: { caption: 'x', scheduledAt: '2030-01-01T10:00:00Z' }, ...own })).code === 'invalid_input', 'a template never holds a time');
ok((await saveText({ kind: 'template', name: 't', post: { platforms: ['x'] }, ...own })).code === 'invalid_input', 'a template without a text is refused');

// B7
const bot = { actor: 'claude' };
const his = await saveText({ kind: 'block', name: 'From the agent', text: 'a', ...bot });
ok(his.item.by === 'claude', 'what an agent saves carries its name');
ok((await saveText({ id, text: 'overwritten', ...bot })).code === 'invalid_input' && (await deleteText({ id, ...bot })).code === 'invalid_input'
  && (await saveText({ kind: 'block', name: 'Opening hours', text: 'z', replace: true, ...bot })).code === 'invalid_input'
  && listSavedTexts({ q: 'changed' }).blocks.length === 1, 'an agent cannot change, delete or replace what a person saved');
ok((await saveText({ id: his.item.id, text: 'b', ...bot })).ok && (await deleteText({ id: his.item.id, ...own })).ok, 'it changes its own, and the owner may delete it');
ok((await saveText({ kind: 'block', name: 'q', text: 'q', actor: 'reviewer:a/b' })).code === 'invalid_input', 'a client reviewer cannot be named as the one who saved');

// B6
const other = path.join(WS, 'other');
fs.mkdirSync(other, { recursive: true });
await withClient(other, async () => {
  ok(!listSavedTexts().blocks.length && !listSavedTexts().templates.length, 'another project sees none of them');
  await saveText({ kind: 'block', name: 'Opening hours', text: 'theirs', ...own });
});
ok(!listSavedTexts({ q: 'theirs' }).blocks.length, 'and its own stay there');

// Settings: agentSave and share, owner-only.
const cfg = await import('../lib/config.mjs');
const set = async (savedTexts, actor = 'owner') => cfg.setConfig({ ifRev: cfg.getConfig().rev, set: { posting: { savedTexts } }, actor });
assert.deepEqual(cfg.getPosting().savedTexts, { share: false, agentSave: true });
ok(!(await set({ agentSave: false }, 'claude')).ok && !(await set({ share: true }, 'claude')).ok, 'an agent cannot change these settings');
ok(!(await set({ share: 'yes' })).ok && !(await set({ other: true })).ok, 'only yes or no, only known keys');
ok((await set({ agentSave: false })).ok && !(await saveText({ kind: 'block', name: 'bot', text: 'x', ...bot })).ok
  && (await saveText({ kind: 'block', name: 'mine', text: 'x', ...own })).ok, 'turned off: the agent saves nothing, the owner still does');
assert.deepEqual(cfg.getPosting().savedTexts, { share: false, agentSave: false });
await set({ agentSave: true });

// Ten at once: none is lost.
const before = listSavedTexts().blocks.length;
await Promise.all(Array.from({ length: 10 }, (_, i) => saveText({ kind: 'block', name: `n${i}`, text: 'x', ...own })));
ok(listSavedTexts().blocks.length === before + 10, 'ten saves at the same time all stay');

fs.writeFileSync(FILE, '{ broken');
ok(listSavedTexts().code === 'store_unreadable' && (await saveText({ kind: 'block', name: 'z', text: 'z', ...own })).code === 'store_unreadable'
  && fs.readFileSync(FILE, 'utf8') === '{ broken', 'a file that cannot be read is said so and never written over');
fs.rmSync(FILE);

// Two projects of one workspace, one of them sharing.
const reg = { version: 1, activeClientId: 'a', clients: [{ id: 'a', name: 'Alpenrad', status: 'active' }, { id: 'b', name: 'Bergbrot', status: 'active' }] };
fs.writeFileSync(path.join(WS, 'data', 'clients.json'), JSON.stringify(reg));
const { clientRoot } = await import('../lib/multi-client.mjs');
const { invalidateRegistryCache } = await import('../lib/context.mjs');
invalidateRegistryCache();
const inside = (c, fn) => { fs.mkdirSync(path.join(clientRoot(c), 'data'), { recursive: true }); return withClient(clientRoot(c), fn); };
await inside('a', () => saveText({ kind: 'block', name: 'A hours', text: 'a', ...own }));
await inside('b', async () => {
  ok(listSavedTexts().blocks.length === 0, 'not shared: project B sees nothing of A');
});
fs.writeFileSync(path.join(clientRoot('a'), 'config.json'), JSON.stringify({ savedTexts: { share: true } }));
await inside('b', async () => {
  const [x] = listSavedTexts().blocks;
  assert.deepEqual([x.name, x.project], ['A hours', { id: 'a', name: 'Alpenrad' }]);
  ok((await deleteText({ id: x.id, ...own })).code === 'not_found' && (await saveText({ id: x.id, text: 'z', ...own })).code === 'not_found', 'shared: B may use it, not change it');
});
fs.rmSync(WS, { recursive: true, force: true });
console.log(`\nsaved-texts: ${pass} assertions passed`);
