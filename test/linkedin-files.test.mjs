#!/usr/bin/env node
// test/linkedin-files.test.mjs - a picture and a PDF on LinkedIn, up to the approval: what is off
// while the switch is off, what a PDF has to be, what an approval covers, and that the cloud never
// gets such a post. The sending is in linkedin-files-engine.test.mjs.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePdf } from './fixtures/make-pdf.mjs';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-lifiles-'));
after(() => fs.rmSync(WS, { recursive: true, force: true }));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const planFile = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
const MEDIA = path.join(WS, 'data', 'media');
fs.mkdirSync(path.dirname(planFile), { recursive: true });
fs.mkdirSync(MEDIA, { recursive: true });
fs.writeFileSync(planFile, JSON.stringify({ campaign: 'c', posts: [] }));
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
fs.writeFileSync(path.join(WS, '.env'), 'LINKEDIN_ACCESS_TOKEN=t\nLINKEDIN_CLIENT_ID=i\nLINKEDIN_CLIENT_SECRET=s\nLINKEDIN_ORG_URN=urn:li:organization:1\nLINKEDIN_TOKEN_EXPIRES_AT=99999999999999\n', { mode: 0o600 });
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
fs.writeFileSync(path.join(MEDIA, 'pic.jpg'), JPG);

const W = await import('../lib/writes.mjs');
const { getConfig, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
const { checkPdf, inspectPdf, PDF_MAX_PAGES } = await import('../lib/pdf-check.mjs');
const { loadPlanStore, clearPlanStoreCache, postMediaPaths } = await import('../lib/plans.mjs');
const { scanAssets } = await import('../lib/assets.mjs');
const { cloudFiresPost } = await import('../lib/cloud-client.mjs');
const { cloudWithdrawReason, eligibleDuePosts } = await import('../lib/scheduler.mjs');
const { handleRpc } = await import('../lib/mcp.mjs');

const beta = (on) => assert.ok(setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { linkedinFiles: on } } }, [CONFIG_OWNER_ACTION]: true }).ok);
const later = () => new Date(Date.now() + 86400000).toISOString();
const raw = (id) => JSON.parse(fs.readFileSync(planFile, 'utf8')).posts.find((p) => p.id === id);
const view = (id) => { clearPlanStoreCache(); return loadPlanStore().campaigns[0].posts.find((p) => p.id === id); };
const create = (post) => W.createPost({ campaign: 'c', actor: 'agent:test', post: { type: 'text', platforms: ['linkedin'], caption: 'Hello', scheduledAt: later(), ...post } });
const edit = (id, fields) => W.updatePost({ campaign: 'c', postId: id, ifRev: view(id).rev, fields, actor: 'owner' });
const approve = (id, more) => W.approvePost({ campaign: 'c', postId: id, actor: 'owner', ...more });
const check = async (id) => (await W.platformValidate({ campaign: 'c', postId: id })).platforms.linkedin;
const codes = (r) => r.problemCodes.map((c) => c?.code);
const upload = (filename, bytes) => W.uploadAsset({ filename, bytes, actor: 'owner' });

test('off is off: no upload, no PDF on a post, no picture for LinkedIn, and the answer names the switch', async () => {
  const before = fs.readdirSync(MEDIA).join();
  const up = await upload('plan.pdf', makePdf(3));
  assert.equal(up.code, 'disabled');
  assert.match(up.message, /posting\.beta\.linkedinFiles/);
  assert.equal(fs.readdirSync(MEDIA).join(), before, 'nothing was written');
  fs.writeFileSync(path.join(MEDIA, 'by-hand.pdf'), makePdf(2));
  assert.equal((await create({ id: 'off1', liDocument: { path: 'by-hand.pdf' } })).code, 'disabled');
  assert.equal(raw('off1'), undefined);
  assert.ok((await create({ id: 'off2' })).ok);
  assert.equal((await edit('off2', { liDocument: { path: 'by-hand.pdf' } })).code, 'disabled');
  assert.equal(raw('off2').liDocument, undefined);
  const bulk = await W.bulkWrite({ campaign: 'c', actor: 'agent:test', create: [{ id: 'off3', type: 'text', platforms: ['linkedin'], caption: 'x', scheduledAt: later(), liDocument: { path: 'by-hand.pdf' } }] });
  assert.equal(bulk.results[0].code, 'disabled');
  assert.ok(!(await scanAssets()).assets.some((a) => a.kind === 'pdf'), 'the library shows what it showed before');
  // A picture could be saved for LinkedIn before and was refused at the check. That stays.
  assert.ok((await create({ id: 'offpic', type: 'image', path: 'data/media/pic.jpg' })).ok);
  assert.ok(codes(await check('offpic')).includes('validate.imageTypeLane'));
  const rpc = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan_create_post', arguments: { campaign: 'c', actor: 'agent:test', post: { id: 'off4', type: 'text', platforms: ['linkedin'], caption: 'x', scheduledAt: later(), liDocument: { path: 'by-hand.pdf' } } } } });
  assert.match(JSON.stringify(rpc), /disabled/);
});

test('what a PDF has to be', async () => {
  for (const packed of [false, true]) {
    assert.deepEqual(checkPdf(makePdf(1, { packed })), { ok: true, pages: 1 }, `packed ${packed}`);
    assert.deepEqual(checkPdf(makePdf(12, { packed })), { ok: true, pages: 12 }, `packed ${packed}`);
    assert.equal(checkPdf(makePdf(2, { packed, trailer: '/Encrypt 9 0 R' })).reason, 'locked', `packed ${packed}`);
    assert.equal(checkPdf(makePdf(PDF_MAX_PAGES + 1, { packed })).reason, 'too_many_pages');
    assert.equal(checkPdf(makePdf(PDF_MAX_PAGES, { packed })).pages, PDF_MAX_PAGES);
  }
  // A script or a link to elsewhere is not run and not fetched, and the file stays usable.
  assert.equal(checkPdf(makePdf(1, { extra: '/OpenAction << /S /JavaScript /JS (app.alert(1)) >>' })).ok, true);
  assert.equal(checkPdf(JPG).reason, 'not_pdf');
  assert.equal(checkPdf(Buffer.from('%PDF-1.7\nnothing here')).reason, 'broken');
  assert.equal(checkPdf(makePdf(5, { cut: 700 })).ok, false);
  // The number the file claims does not count, only the pages that are there.
  assert.equal(checkPdf(Buffer.from(makePdf(3).toString('latin1').replace('/Count 3', '/Count 1'), 'latin1')).pages, 3);
  // A page tree that points at itself ends.
  assert.equal(checkPdf(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R 2 0 R] >>\nendobj\ntrailer << /Root 1 0 R >>')).reason, 'broken');
  assert.equal((await inspectPdf(path.join(MEDIA, 'nope.pdf'))).reason, 'missing');
});

test('upload: a good PDF is stored with its pages, a bad one is named and not stored', async () => {
  beta(true);
  const ok = await upload('plan.pdf', makePdf(7, { packed: true }));
  assert.equal(ok.pages, 7, JSON.stringify(ok));
  for (const [name, bytes, reason] of [['fake.pdf', JPG, 'pdf_not_pdf'], ['locked.pdf', makePdf(1, { trailer: '/Encrypt 9 0 R' }), 'pdf_locked'], ['long.pdf', makePdf(301), 'pdf_too_many_pages']]) {
    const r = await upload(name, bytes);
    assert.equal(r.code, 'invalid_input');
    assert.equal(r.reason, reason);
    assert.ok(!fs.existsSync(path.join(MEDIA, name)));
  }
  const pdf = (await scanAssets()).assets.find((a) => a.file === 'plan.pdf');
  assert.equal(pdf.kind, 'pdf');
  assert.equal(pdf.probe.pages, 7);
});

test('the plan holds what the file says, never what the caller says', async () => {
  const r = await create({ id: 'doc', liDocument: { path: 'plan.pdf', title: '  Our  plan ', pages: 1, sha256: 'made up' } });
  assert.ok(r.ok, JSON.stringify(r));
  const d = raw('doc').liDocument;
  assert.deepEqual([d.path, d.title, d.pages], ['data/media/plan.pdf', 'Our plan', 7]);
  assert.match(d.sha256, /^[a-f0-9]{64}$/);
  const v = view('doc').liDocument;
  assert.deepEqual([v.exists, v.changed, v.file], [true, false, 'plan.pdf']);
  assert.match(v.url, /^\/media\?p=data%2Fmedia%2Fplan\.pdf/);
  assert.ok(postMediaPaths(view('doc')).includes(path.join(MEDIA, 'plan.pdf')), 'the library knows that it is in use');
  assert.equal((await W.deleteAsset({ file: 'plan.pdf', actor: 'owner' })).code, 'needs_confirm');
  for (const bad of ['../x.pdf', '/etc/a.pdf', 'data/media/../../x.pdf', 'data/media/.hid.pdf', 'plan.txt', '']) assert.equal((await edit('doc', { liDocument: { path: bad } })).code, 'invalid_input', bad);
  assert.equal((await edit('doc', { liDocument: { path: 'gone.pdf' } })).reason, 'pdf_missing');
  assert.equal((await edit('doc', { liDocument: 'plan.pdf' })).code, 'invalid_input');
  assert.equal((await edit('doc', { liDocument: { path: 'plan.pdf', title: 'x'.repeat(401) } })).code, 'invalid_input');
});

test('an approval covers this file under this name, and no other', async () => {
  const c = await check('doc');
  assert.deepEqual(codes(c), [], JSON.stringify(c.problems));
  assert.ok(!(c.warnings || []).some((w) => /no image/.test(w)));
  assert.ok((await approve('doc')).ok);
  assert.deepEqual(raw('doc').approvedBetas, ['linkedinFiles']);
  // The whole post sent back as it was read changes nothing.
  const { file, exists, changed, url, ...same } = view('doc').liDocument;
  assert.ok((await edit('doc', { liDocument: { file, exists, changed, url, ...same } })).ok);
  assert.equal(view('doc').editedSinceApproval, false);
  assert.ok((await edit('doc', { liDocument: { ...same, title: 'Another name' } })).ok);
  assert.equal(view('doc').editedSinceApproval, true);
  assert.deepEqual(view('doc').heldBetas, []);
  assert.ok((await edit('doc', { liDocument: same })).ok);
  assert.equal(view('doc').editedSinceApproval, false, 'back to what was approved');
  // Another file under the same name: seen at once, and choosing it needs a new approval.
  const old = fs.readFileSync(path.join(MEDIA, 'plan.pdf'));
  fs.writeFileSync(path.join(MEDIA, 'plan.pdf'), makePdf(9));
  assert.equal(view('doc').liDocument.changed, true);
  assert.ok(codes(await check('doc')).includes('validate.liDocChanged'));
  assert.ok((await edit('doc', { liDocument: { path: same.path, title: same.title } })).ok);
  assert.equal(raw('doc').liDocument.pages, 9);
  assert.equal(view('doc').editedSinceApproval, true);
  fs.writeFileSync(path.join(MEDIA, 'plan.pdf'), old);
  assert.ok((await edit('doc', { liDocument: { path: same.path, title: same.title } })).ok);
  assert.equal(view('doc').editedSinceApproval, false);
});

test('switched off: the approved post still goes, stays editable elsewhere, and nothing new is made', async () => {
  beta(false);
  assert.deepEqual(view('doc').heldBetas, ['linkedinFiles']);
  assert.deepEqual(codes(await check('doc')), []);
  const other = await W.createPost({ campaign: 'c', actor: 'owner', post: { id: 'copy', copyOf: { id: 'doc' }, scheduledAt: later() } });
  assert.equal(other.code, 'disabled');
  assert.equal((await edit('doc', { liDocument: { path: 'by-hand.pdf' } })).code, 'disabled');
  // A changed text ends the approval, and with it what it held: the check says why and what to do.
  const same = raw('doc').liDocument;
  assert.ok((await edit('doc', { caption: 'New words', liDocument: same })).ok);
  assert.deepEqual(codes(await check('doc')), ['validate.betaOff']);
  assert.equal((await approve('doc')).code, 'not_ready');
  assert.ok((await edit('doc', { liDocument: null })).ok, 'taking it off always works');
  assert.equal(raw('doc').liDocument, undefined);
  assert.ok((await approve('doc')).ok);
  assert.equal(raw('doc').approvedBetas, undefined);
  beta(true);
});

test('a copy brings the PDF along and is a draft', async () => {
  assert.ok((await create({ id: 'src', liDocument: { path: 'plan.pdf', title: 'T' } })).ok);
  assert.ok((await approve('src')).ok);
  const r = await W.createPost({ campaign: 'c', actor: 'owner', post: { id: 'src2', copyOf: { id: 'src' }, scheduledAt: later() } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(raw('src2').liDocument, raw('src').liDocument);
  assert.equal(raw('src2').approval, 'draft');
  assert.equal(raw('src2').approvedBetas, undefined);
});

test('a picture for LinkedIn, and the PDF in place of the shared video', async () => {
  assert.ok((await create({ id: 'pic', type: 'image', path: 'data/media/pic.jpg' })).ok);
  assert.deepEqual(codes(await check('pic')), []);
  fs.writeFileSync(path.join(MEDIA, 'p.webp'), 'x');
  assert.ok((await create({ id: 'webp', type: 'image', path: 'data/media/p.webp' })).ok);
  assert.ok(codes(await check('webp')).includes('validate.fileFormat'));
  // The shared video is missing: LinkedIn does not need it, X does.
  assert.ok((await create({ id: 'mix', type: 'reel', platforms: ['linkedin', 'x'], path: 'data/media/none.mp4', liDocument: { path: 'plan.pdf' } })).ok);
  const both = (await W.platformValidate({ campaign: 'c', postId: 'mix' })).platforms;
  assert.deepEqual(codes(both.linkedin), []);
  assert.ok(codes(both.x).includes('validate.mediaMissing'));
  const due = (id, doc) => { clearPlanStoreCache(); const p = { ...view(id), approval: 'approved', scheduledAt: new Date(Date.now() - 1000).toISOString() }; if (doc) p.liDocument = { ...p.liDocument, ...doc }; return [...eligibleDuePosts([{ id: 'c', posts: [p] }])].length; };
  assert.equal(due('mix'), 1, 'LinkedIn can go');
  assert.equal(due('mix', { exists: false }), 0, 'neither file is there');
  fs.rmSync(path.join(MEDIA, 'by-hand.pdf'));
  assert.ok((await create({ id: 'one', liDocument: { path: 'plan.pdf' } })).ok);
  fs.renameSync(path.join(MEDIA, 'plan.pdf'), path.join(MEDIA, 'away.pdf'));
  assert.ok(codes(await check('one')).includes('validate.liDocMissing'));
  fs.renameSync(path.join(MEDIA, 'away.pdf'), path.join(MEDIA, 'plan.pdf'));
});

test('the cloud never gets such a post, and a job it holds is taken back', () => {
  const all = ['instagram', 'facebook', 'linkedin'];
  for (const id of ['src', 'pic']) {
    const p = { ...view(id), approval: 'approved' };
    assert.equal(cloudFiresPost(p, true, true, true, all), false, id);
    assert.equal(cloudWithdrawReason({ ...p, executionMode: 'fully-scheduled' }, 'linkedin', { ownTexts: all, facebookText: true }), 'new_part', id);
    assert.equal(view(id).cloudFires, false, id);
  }
  const plain = view('off2');
  assert.equal(cloudFiresPost(plain, true, true, true, all), true);
  beta(false);
  assert.equal(cloudFiresPost(view('src'), true, true, true, all), false, 'a PDF stays here with the switch off too');
  assert.equal(cloudFiresPost(view('offpic'), true, true, true, all), true, 'a picture post of before is handled as before');
  beta(true);
});
