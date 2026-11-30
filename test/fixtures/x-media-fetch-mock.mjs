// test/fixtures/x-media-fetch-mock.mjs - a --import preload for test/x-media-upload.test.mjs.
// Replaces globalThis.fetch in a spawned scripts/x-social.mjs with a fake X API, so the
// real publish-due path runs end-to-end with zero network. Every call is appended to
// X_MOCK_LOG as one JSON line ({ method, url, auth, json, form }).
//
// X_MOCK_FAIL_INIT_N=<n> makes the n-th initialize call (1-based) answer HTTP 400 with
// X's own refusal text, the shape seen on 19.11.2026.
import fs from 'node:fs';

const LOG = process.env.X_MOCK_LOG;
const FAIL_INIT_N = Number(process.env.X_MOCK_FAIL_INIT_N || 0);
let inits = 0;
let nextId = 1000;

function reply(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = (init.method || 'GET').toUpperCase();
  const entry = { method, url: url.toString(), auth: String(init.headers?.Authorization || '').split(' ')[0] };
  if (typeof init.body === 'string') entry.json = JSON.parse(init.body);
  else if (init.body instanceof FormData) {
    entry.form = {};
    for (const [k, v] of init.body.entries()) entry.form[k] = typeof v === 'string' ? v : { blobBytes: v.size };
  }
  fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`);

  if (url.pathname === '/2/media/upload/initialize') {
    inits += 1;
    if (inits === FAIL_INIT_N) return reply(400, { title: 'Invalid Request', detail: 'One or more parameters to your request was invalid.', type: 'https://api.twitter.com/2/problems/invalid-request' });
    nextId += 1;
    return reply(200, { data: { id: String(nextId), media_key: `3_${nextId}`, expires_after_secs: 86400 } });
  }
  if (/^\/2\/media\/upload\/\d+\/append$/.test(url.pathname)) return reply(200, { data: { expires_at: 1900000000 } });
  if (/^\/2\/media\/upload\/\d+\/finalize$/.test(url.pathname)) {
    const id = url.pathname.split('/')[4];
    return reply(200, { data: { id, media_key: `3_${id}`, size: 1, expires_after_secs: 86400, image: { image_type: 'image/png', w: 1, h: 1 } } });
  }
  if (url.pathname === '/2/media/metadata') return reply(200, { data: { id: entry.json?.id, associated_metadata: {} } });
  if (url.pathname === '/2/tweets' && method === 'POST') return reply(201, { data: { id: '1990000000000000001', text: entry.json?.text } });
  return reply(404, { title: 'Not Found', detail: `mock has no route for ${method} ${url.pathname}` });
};
