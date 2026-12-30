#!/usr/bin/env node
// test/replies-transport.test.mjs - what each network's answer call says when the connection breaks
// (docs/ux/replies-frame.md A-2, A-2.1): "maybe sent" is never called "failed". fetch is replaced;
// nothing leaves this computer.
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-reply-transport-'));
process.env.PENDPOST_ROOT = WS;
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const { envPath } = await import('../lib/util.mjs');
const env = (o) => fs.writeFileSync(envPath(), Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n'));
const KEYS = {
  META_PAGE_TOKEN: 't', LINKEDIN_ACCESS_TOKEN: 't', LINKEDIN_ORG_URN: 'urn:li:organization:1',
  YT_CLIENT_ID: 'c', YT_CLIENT_SECRET: 's', YT_REFRESH_TOKEN: 'r', YOUTUBE_CLIENT_ID: 'c', YOUTUBE_CLIENT_SECRET: 's', YOUTUBE_REFRESH_TOKEN: 'r',
  WORDPRESS_SITE_URL: 'https://blog.example', WORDPRESS_USERNAME: 'u', WORDPRESS_APP_PASSWORD: 'p',
  MASTODON_INSTANCE_URL: 'https://social.example', MASTODON_ACCESS_TOKEN: 't',
  REDDIT_CLIENT_ID: 'c', REDDIT_CLIENT_SECRET: 's', REDDIT_USERNAME: 'u', REDDIT_PASSWORD: 'p',
  TIKTOK_ACCESS_TOKEN: 't', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_DISCUSSION_CHAT_ID: '1', DISCORD_BOT_TOKEN: 't', DISCORD_CHANNEL_ID: '1',
};
const { runLaneReply } = await import('../lib/comments.mjs');
const real = globalThis.fetch;
const broke = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
let sent = null;
// Signing in works; the answer itself meets `how`.
const stub = (how) => { sent = null; globalThis.fetch = async (url, init = {}) => {
  if (/token/.test(new URL(url).pathname)) return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
  sent = { url: String(url), body: String(init.body) };
  return how();
}; };
const say = (lane) => runLaneReply(lane, { 'comment-id': '11', text: 'Hi @everyone', id: '22', only: 'p' });

try {
  env(KEYS);
  for (const lane of ['meta', 'linkedin', 'youtube', 'wordpress', 'mastodon', 'reddit', 'tiktok', 'telegram', 'discord']) {
    const code = async (how) => { stub(how); const r = await say(lane); assert.ok(sent, `${lane}: the call was made (${r.error})`); return r.code; };
    ok(await code(() => { throw broke('ECONNRESET'); }) === 'reply_unconfirmed'
      && await code(() => { throw broke('UND_ERR_SOCKET'); }) === 'reply_unconfirmed'
      && await code(() => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }) === 'reply_unconfirmed'
      && await code(() => new Response('{}', { status: 500 })) === 'reply_unconfirmed'
      && await code(() => new Response('<html>', { status: 503 })) === 'reply_unconfirmed', `${lane}: broken off, timed out or an error on their side: maybe sent`);
    ok(await code(() => { throw broke('ECONNREFUSED'); }) === 'engine_failure'
      && await code(() => { throw broke('ENOTFOUND'); }) === 'engine_failure'
      && await code(() => new Response('{}', { status: 422 })) === 'engine_failure', `${lane}: never reached, or refused: failed`);
  }
  stub(() => new Response('{"id":"1"}')); await say('discord');
  ok(JSON.stringify(JSON.parse(sent.body).allowed_mentions.parse) === '["users"]', 'an answer on Discord never rings everybody');

  // A real server that takes the text and hangs up.
  globalThis.fetch = real;
  let got = 0;
  const srv = http.createServer((req) => { req.on('data', () => {}); req.on('end', () => { got += 1; req.socket.destroy(); }); });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  env({ ...KEYS, MASTODON_INSTANCE_URL: `http://127.0.0.1:${srv.address().port}` });
  const r = await say('mastodon'); srv.close();
  ok(got === 1 && r.code === 'reply_unconfirmed', `a server that took it and hung up: maybe sent (${r.error})`);
  console.log(`\nreplies-transport: ${pass} checks passed`);
} finally { globalThis.fetch = real; fs.rmSync(WS, { recursive: true, force: true }); }
