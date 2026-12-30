// A workspace with every network connected to its fake (fake-networks.mjs), and the steps the
// lost-answer tests share. Import it before anything from lib/.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export let pass = 0;
export const failures = [];
export const ok = (cond, msg) => { if (cond) { console.log(`  ok - ${msg}`); pass += 1; } else { console.log(`  NOT OK - ${msg}`); failures.push(msg); } };

export const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-lostanswer-'));
export const NET = path.join(WS, 'net.json');
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;
process.env.FAKE_NET_FILE = NET;
process.env.NODE_OPTIONS = `--import=${path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-networks.mjs')}`;
export const FAR = String(Date.now() + 90 * 86_400_000);
export const CREDS = {
  YT_CLIENT_ID: 'cid', YT_CLIENT_SECRET: 'csec', YT_REFRESH_TOKEN: 'rtok',
  MASTODON_INSTANCE_URL: 'https://masto.test', MASTODON_ACCESS_TOKEN: 'mt',
  WORDPRESS_SITE_URL: 'https://blog.test', WORDPRESS_USERNAME: 'u', WORDPRESS_APP_PASSWORD: 'p',
  META_PAGE_ID: 'page', META_PAGE_TOKEN: 'pt', META_IG_USER_ID: 'ig', META_IG_TOKEN: 'it',
  GHOST_SITE_URL: 'https://ghost.test', GHOST_ADMIN_API_KEY: `${'a'.repeat(24)}:${'b'.repeat(64)}`,
  X_API_KEY: 'k', X_API_SECRET: 's', X_ACCESS_TOKEN: 't', X_ACCESS_TOKEN_SECRET: 'ts',
  LINKEDIN_ACCESS_TOKEN: 't', LINKEDIN_TOKEN_EXPIRES_AT: FAR, LINKEDIN_ORG_URN: 'urn:li:organization:1',
  TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHANNEL_ID: '@c', DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/t',
  REDDIT_CLIENT_ID: 'c', REDDIT_CLIENT_SECRET: 's', REDDIT_USERNAME: 'me', REDDIT_PASSWORD: 'p', REDDIT_SUBREDDIT: 'test',
  PINTEREST_ACCESS_TOKEN: 't', PINTEREST_TOKEN_EXPIRES_AT: FAR, PINTEREST_BOARD_ID: '1',
  TIKTOK_CLIENT_KEY: 'k', TIKTOK_CLIENT_SECRET: 's', TIKTOK_ACCESS_TOKEN: 't', TIKTOK_REFRESH_TOKEN: 'r', TIKTOK_TOKEN_EXPIRES_AT: FAR,
  NOSTR_PRIVATE_KEY: '1'.repeat(64), NOSTR_RELAYS: 'wss://relay.test',
  GBP_CLIENT_ID: 'c', GBP_CLIENT_SECRET: 's', GBP_REFRESH_TOKEN: 'r', GBP_ACCESS_TOKEN: 't', GBP_TOKEN_EXPIRES_AT: FAR, GBP_ACCOUNT_ID: '1', GBP_LOCATION_ID: '2',
  BLUESKY_IDENTIFIER: 'me.test', BLUESKY_APP_PASSWORD: 'p', BLUESKY_PDS_URL: 'https://bsky.test',
};
fs.writeFileSync(path.join(WS, '.env'), `${Object.entries(CREDS).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
fs.writeFileSync(path.join(WS, 'data', 'media', 'clip.mp4'), Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
fs.writeFileSync(path.join(WS, 'data', 'media', 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(NET, JSON.stringify({ objects: {}, calls: [] }));

const { getConfig, setConfig } = await import('../../lib/config.mjs');
const { PLATFORM_ID_FIELDS } = await import('../../lib/plans.mjs');
const cfg = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { youtube: { dailyUploadCap: 500 }, platforms: Object.fromEntries(Object.keys(PLATFORM_ID_FIELDS).map((p) => [p, true])) } } });
assert.ok(cfg.ok, JSON.stringify(cfg));
export const w = await import('../../lib/writes.mjs');
const { runDueExclusive } = await import('../../lib/scheduler.mjs');

export const planAbs = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
export const readPlan = () => JSON.parse(fs.readFileSync(planAbs, 'utf8'));
export const postOf = (id) => readPlan().posts.find((p) => p.id === id);
export const edit = (id, fn) => { const d = readPlan(); fn(d.posts.find((p) => p.id === id)); fs.writeFileSync(planAbs, JSON.stringify(d, null, 2)); };
export const net = () => JSON.parse(fs.readFileSync(NET, 'utf8'));
export const setNet = (fn) => { const d = net(); fn(d); fs.writeFileSync(NET, JSON.stringify(d)); };
export const run = () => runDueExclusive('owner');
export const going = (tag) => Object.values(net().objects).filter((o) => String(o.text).includes(tag) && ['scheduled', 'live'].includes(o.state));
export const idOf = (p, lane) => (PLATFORM_ID_FIELDS[lane] || []).map((f) => p[f]).find(Boolean) || null;

export const video = (tag) => ({ type: 'video', path: 'data/media/clip.mp4', title: tag, description: 'D', caption: tag });
export const text = (tag) => ({ type: 'text', caption: tag, title: tag });
export const article = (tag) => ({ type: 'text', title: tag, body: 'body', caption: 'x' });
export const image = (tag) => ({ type: 'image', path: 'data/media/pic.png', title: tag, caption: tag, imageUrl: 'https://img.test/p.png', pinDescription: tag });
// net/method/path: the call that puts the post out. ahead: the network takes it before its time.
export const LANES = {
  youtube: { shape: video, ahead: true, method: 'PUT', path: '/put-session' },
  wordpress: { shape: article, ahead: true, method: 'POST', path: '/posts/' },
  ghost: { shape: article, ahead: true, method: 'PUT', path: '/posts/' },
  mastodon: { shape: text, ahead: true, method: 'POST', path: '/statuses' },
  facebook: { shape: text, method: 'POST', path: '/feed' },
  instagram: { shape: image, method: 'POST', path: '/media_publish' },
  x: { shape: text, method: 'POST', path: '/2/tweets' },
  linkedin: { shape: text, method: 'POST', path: '/rest/posts' },
  telegram: { shape: text, method: 'POST', path: 'sendMessage' },
  discord: { shape: text, method: 'POST', path: '/webhooks/' },
  reddit: { shape: text, method: 'POST', path: '/api/submit' },
  pinterest: { shape: image, method: 'POST', path: '/v5/pins' },
  tiktok: { shape: video, method: 'PUT', path: '' },
  nostr: { shape: text, method: 'EVENT' },
  gbp: { shape: text, method: 'POST', path: '/localPosts' },
};
export const DAY = 86_400_000;
export let n = 0;
export async function newPost(lane, extra = {}, { due = !LANES[lane]?.ahead } = {}) {
  n += 1;
  const id = `p${n}-${lane}`;
  const tag = `T${n}T`;
  const c = await w.createPost({ campaign: 'c', post: { id, platforms: [lane], scheduledAt: new Date(Date.now() + (n + 2) * DAY).toISOString(), ...LANES[lane].shape(tag), ...extra }, actor: 'agent:claude' });
  assert.ok(c.ok, `${lane}: ${JSON.stringify(c)}`);
  const a = await w.approvePost({ campaign: 'c', postId: id, actor: 'owner' });
  assert.ok(a.ok, `${lane}: ${JSON.stringify(a)}`);
  if (due) edit(id, (p) => { p.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
  return { id, tag, lane };
}
export const lose = (lane, how, over = {}) => setNet((d) => { d.lost = { net: lane, method: LANES[lane].method, path: LANES[lane].path, how, ...over }; });
// Time passes: every wait before the next try is over.
export const later = (id, min = 20) => edit(id, (p) => {
  if (p.publishRetry) p.publishRetry.nextAt = new Date(0).toISOString();
  for (const m of [p.fbPublishPending, ...Object.values(p.publishSent || {})]) if (m?.at) {
    delete m.nextAt;
    for (const k of ['at', 'lost']) if (m[k]) m[k] = new Date(Date.parse(m[k]) - min * 60_000).toISOString();
  }
});
export async function retries(id, times = 4) { for (let i = 0; i < times; i += 1) { later(id); await run(); } }
export const asked = (p, lane) => p.publishHold?.code === 'publish_unconfirmed' && p.publishHold.lane === lane;
export const say = (p) => JSON.stringify({ status: p.status, hold: p.publishHold, sent: p.publishSent, last: p.attempts?.at(-1) });

assert.ok((await w.createCampaign({ id: 'c', note: 'c', timezone: 'UTC', actor: 'owner' })).ok);
export function finish(name) {
  if (!process.env.KEEP) fs.rmSync(WS, { recursive: true, force: true });
  console.log(`\n${name}: ${pass} ok, ${failures.length} not ok`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(failures.length ? 1 : 0);
}
