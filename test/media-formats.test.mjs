#!/usr/bin/env node
// media-gif: webp and gif can be uploaded, and the check says before the approval which network
// does not take them.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-formats-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const PLAN = path.join(WS, 'data/plans/c/post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.mkdirSync(path.join(WS, 'data/media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ platforms: { facebook: true } }));
fs.writeFileSync(path.join(WS, 'data/plans/active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));

const GIF = Buffer.from('47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b', 'hex');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([26, 0, 0, 0]), Buffer.from('WEBPVP8L'), Buffer.alloc(18)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.alloc(16)]);
const ALL = ['x', 'linkedin', 'instagram', 'facebook', 'telegram', 'discord', 'mastodon', 'reddit'];
const post = (id, over) => ({ id, type: 'image', platforms: ALL, approval: 'draft', status: 'planned', scheduledAt: '2099-01-01T09:00:00Z', caption: 'Hi', ...over });
const posts = [
  post('gif', { path: 'data/media/a.gif', imageUrl: 'https://a.example/a.gif?v=1' }),
  post('webp', { path: 'data/media/a.webp', imageUrl: 'https://a.example/a.webp' }),
  post('jpglink', { path: 'data/media/a.webp', platforms: ['instagram'], imageUrl: 'https://a.example/a.jpg' }),
  post('album', { type: 'carousel', path: undefined, mediaItems: [{ path: 'data/media/a.gif' }, { path: 'data/media/b.jpg' }] }),
  post('jpg', { path: 'data/media/b.jpg', imageUrl: 'https://a.example/b.jpg' }),
];
fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', timezone: 'UTC', folder: '', posts }));

try {
  const { uploadAsset, platformValidate } = await import('../lib/writes.mjs');
  const { mediaBytesMatchExtension, scanAssets, sanitizeAssetName } = await import('../lib/assets.mjs');
  const up = (filename, buf) => uploadAsset({ filename, base64: buf.toString('base64'), actor: 'owner' });
  for (const [name, buf] of [['a.gif', GIF], ['a.webp', WEBP], ['b.jpg', JPG]]) {
    const r = await up(name, buf);
    ok(r.ok === true && fs.existsSync(path.join(WS, 'data/media', name)), `${name} is taken in (${r.message || 'ok'})`);
  }
  ok(mediaBytesMatchExtension('a.gif', GIF) && mediaBytesMatchExtension('a.webp', WEBP), 'a real gif and webp are recognised');
  ok(!mediaBytesMatchExtension('a.gif', JPG) && !mediaBytesMatchExtension('a.webp', Buffer.from('RIFF0000WAVEfmt ')), 'another file with that name is not');
  assert.throws(() => sanitizeAssetName('a.svg'), /webp, \.gif/); ok(true, 'the refusal of another format names all that are taken');
  const files = (await scanAssets()).assets.map((a) => a.file);
  ok(files.includes('a.gif') && files.includes('a.webp'), 'both are in the media library');

  const codes = async (id) => {
    const r = (await platformValidate({ campaign: 'c', postId: id })).platforms;
    return Object.fromEntries(Object.entries(r).map(([p, v]) => [p, (v.problemCodes || []).map((c) => c?.code).find((c) => /fileFormat|gifInAlbum|fbPhotoFormat/.test(c || '')) || null]));
  };
  const gif = await codes('gif');
  ok(gif.instagram === 'validate.fileFormat' && Object.entries(gif).every(([p, c]) => p === 'instagram' || c === null), `gif: only Instagram refuses it (${JSON.stringify(gif)})`);
  const webp = await codes('webp');
  ok(webp.instagram === 'validate.fileFormat' && webp.linkedin === 'validate.fileFormat' && webp.facebook === 'validate.fbPhotoFormat', 'webp: Instagram, LinkedIn and Facebook refuse it');
  ok(['x', 'telegram', 'discord', 'mastodon', 'reddit'].every((p) => webp[p] === null), 'webp: the others take it');
  ok((await codes('jpglink')).instagram === null, 'Instagram is judged by the link it fetches, not by the local file');
  const album = await codes('album');
  ok(album.x === 'validate.gifInAlbum' && album.telegram === 'validate.gifInAlbum' && album.discord === null && album.mastodon === null, 'a gif between other slides: X and Telegram take it only alone');
  ok(Object.values(await codes('jpg')).every((c) => c === null), 'a jpg is untouched');

  const { checkPost, formatProblem } = await import('../lib/preflight.mjs');
  const abs = path.join(WS, 'data/media/a.webp');
  const rows = await checkPost({ type: 'image', platforms: ['linkedin'], media: { path: abs, exists: true, file: 'a.webp' } }, {
    lanePreflight: () => { const f = formatProblem('linkedin', [abs]); return { problems: [f.text], problemCodes: [{ code: f.code, params: f.params }] }; },
    ctx: {}, probeLane: async () => null, probeFile: async () => ({ kind: 'image' }),
  });
  ok(rows.length === 1, 'the check before the time slot says it once, not twice');

  const { mediaField } = await import('../scripts/telegram-social.mjs');
  ok(mediaField('a.gif').method === 'sendAnimation' && mediaField('a.webp').method === 'sendPhoto', 'Telegram gets a gif as an animation, so it moves');
  console.log(`\n[media-formats] OK - ${pass} assertions.`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
