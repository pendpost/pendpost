#!/usr/bin/env node
// test/x-media-upload.test.mjs - X media upload speaks X's CURRENT protocol.
//
// On 19.11.2026 every X post with media failed with "X media upload: HTTP 400 - One or
// more parameters to your request was invalid." The engine still sent the retired
// command=INIT|APPEND|FINALIZE multipart protocol to /2/media/upload (and to the retired
// v1.1 upload.twitter.com under OAuth 1.0a). X's docs now name dedicated endpoints:
//   POST /2/media/upload/initialize      JSON { media_type, total_bytes, media_category }
//   POST /2/media/upload/{id}/append     multipart { segment_index, media }
//   POST /2/media/upload/{id}/finalize   no body
//   GET  /2/media/upload?command=STATUS&media_id={id}
//   POST /2/media/metadata               JSON { id, metadata: { alt_text: { text } } }
// These tests stub fetch and assert the exact endpoint sequence and bodies for one image,
// a four-image carousel and a chunked video, plus how an upload refusal is reported.
//
// Layers:
//   1. In-process: uploadMedia / setMediaAltText against a recording fetch stub, in both
//      auth modes (OAuth 2.0 Bearer, OAuth 1.0a signed).
//   2. Spawned engine: the real `publish-due` path on a carousel plan, with fetch replaced
//      by test/fixtures/x-media-fetch-mock.mjs (--import): the happy path posts one tweet
//      with four media ids in order, and a 400 on image 2 records media_upload_rejected
//      with a message that names the step and the image, and never creates a tweet.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); console.log(`  ok - ${msg}`); pass += 1; };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-xmedia-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;
const ENV_FILE = path.join(WS, '.env');
// Dummy credentials (never real): the .env shape each auth mode needs, nothing more.
const envFile = (pairs) => `${pairs.map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
const OAUTH2_ENV = envFile([['X_ACCESS_TOKEN', 'dummy'], ['X_TOKEN_EXPIRES_AT', String(Date.now() + 24 * 3600 * 1000)], ['X_CLIENT_ID', 'dummy'], ['X_CLIENT_SECRET', 'dummy'], ['X_REFRESH_TOKEN', 'dummy']]);
const OAUTH1_ENV = envFile([['X_API_KEY', 'dummyck'], ['X_API_SECRET', 'dummy'], ['X_ACCESS_TOKEN', 'dummy'], ['X_ACCESS_TOKEN_SECRET', 'dummy']]);
fs.writeFileSync(ENV_FILE, OAUTH2_ENV);

const media = path.join(WS, 'data', 'media');
fs.mkdirSync(media, { recursive: true });
const write = (name, bytes) => { const p = path.join(media, name); fs.writeFileSync(p, Buffer.alloc(bytes, 7)); return p; };
const PNG_A = write('slide-1.png', 168 * 1024);
const PNG_B = write('slide-2.png', 200 * 1024);
const PNG_C = write('slide-3.png', 230 * 1024);
const PNG_D = write('slide-4.png', 256 * 1024);
const VIDEO = write('clip.mp4', 9 * 1024 * 1024 + 123); // 3 chunks at 4 MB

const x = await import('../scripts/x-social.mjs');
x.setPollWaitForTests(() => 0);

// ---- recording fetch stub -------------------------------------------------------
let calls = [];
let routes = null;
const realFetch = globalThis.fetch;
function json(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const call = { method: (init.method || 'GET').toUpperCase(), url, path: url.pathname, host: url.host, headers: init.headers || {}, rawBody: init.body };
  if (typeof init.body === 'string') call.json = JSON.parse(init.body);
  if (init.body instanceof FormData) {
    call.form = {};
    for (const [k, v] of init.body.entries()) call.form[k] = typeof v === 'string' ? v : { size: v.size, type: v.type };
  }
  calls.push(call);
  return routes(call);
};
let idSeq = 5000;
const defaultRoutes = ({ finalizeProcessing = null, statusStates = [] } = {}) => (call) => {
  if (call.path === '/2/media/upload/initialize') { idSeq += 1; return json(200, { data: { id: String(idSeq), media_key: `3_${idSeq}`, expires_after_secs: 86400 } }); }
  if (/\/append$/.test(call.path)) return json(200, { data: { expires_at: 1900000000 } });
  if (/\/finalize$/.test(call.path)) {
    const id = call.path.split('/')[4];
    const data = { id, media_key: `3_${id}`, size: 1, expires_after_secs: 86400 };
    if (finalizeProcessing) data.processing_info = finalizeProcessing;
    return json(200, { data });
  }
  if (call.path === '/2/media/upload' && call.method === 'GET') {
    const state = statusStates.shift() || 'succeeded';
    return json(200, { data: { id: call.url.searchParams.get('media_id'), processing_info: { state, check_after_secs: 1, progress_percent: state === 'succeeded' ? 100 : 40 } } });
  }
  if (call.path === '/2/media/metadata') return json(200, { data: { id: call.json.id, associated_metadata: {} } });
  return json(404, { title: 'Not Found' });
};
const reset = (r) => { calls = []; routes = r; };
const noCommandAnywhere = () => calls.every((c) => !c.url.searchParams.has('command') || c.method === 'GET')
  && calls.every((c) => !c.form || !('command' in c.form))
  && calls.every((c) => !c.json || !('command' in c.json));

try {
  // ---- 1a. one image, OAuth 2.0 --------------------------------------------------
  {
    reset(defaultRoutes());
    const id = await x.uploadMedia(PNG_A, 'dummy');
    ok(id === String(idSeq), 'single image: returns the id from initialize');
    ok(calls.map((c) => `${c.method} ${c.path}`).join(' | ') === `POST /2/media/upload/initialize | POST /2/media/upload/${id}/append | POST /2/media/upload/${id}/finalize`,
      'single image: exactly initialize -> append -> finalize, in that order');
    ok(calls.every((c) => c.host === 'api.x.com'), 'single image: every call goes to api.x.com (no upload.twitter.com, no v1.1)');
    const [init, append, fin] = calls;
    ok(init.headers['Content-Type'] === 'application/json', 'initialize: sends a JSON body, not multipart');
    assert.deepStrictEqual(init.json, { media_type: 'image/png', total_bytes: 168 * 1024, media_category: 'tweet_image' });
    ok(true, 'initialize: body is exactly { media_type, total_bytes, media_category }');
    ok(append.form && append.form.segment_index === '0' && append.form.media.size === 168 * 1024 && Object.keys(append.form).sort().join(',') === 'media,segment_index',
      'append: multipart with only segment_index=0 and the media bytes');
    ok(fin.rawBody === undefined, 'finalize: sends no body');
    ok(noCommandAnywhere(), 'no command=INIT/APPEND/FINALIZE anywhere');
    ok(calls.every((c) => c.headers.Authorization === 'Bearer dummy'), 'OAuth 2.0: every call carries the Bearer token');
  }

  // ---- 1b. alt text -------------------------------------------------------------
  {
    reset(defaultRoutes());
    const id = await x.uploadMedia(PNG_B, 'tok', 'A ledger on a desk');
    const meta = calls[calls.length - 1];
    ok(meta.method === 'POST' && meta.path === '/2/media/metadata' && meta.host === 'api.x.com', 'alt text: POST /2/media/metadata after finalize');
    assert.deepStrictEqual(meta.json, { id, metadata: { alt_text: { text: 'A ledger on a desk' } } });
    ok(true, 'alt text: body is { id, metadata: { alt_text: { text } } } (v2 shape, not media_id)');
  }

  // ---- 1c. four images (carousel slides), each its own sequence --------------------
  {
    reset(defaultRoutes());
    const ids = [];
    const files = [PNG_A, PNG_B, PNG_C, PNG_D];
    for (let i = 0; i < files.length; i++) ids.push(await x.uploadMedia(files[i], 'tok', null, 'd00-x-en', { kind: 'image', index: i + 1, total: 4 }));
    ok(new Set(ids).size === 4, 'four images: four distinct media ids');
    const seq = calls.map((c) => c.path.replace(/\/upload\/\d+\//, '/upload/{id}/'));
    assert.deepStrictEqual(seq, Array(4).fill(['/2/media/upload/initialize', '/2/media/upload/{id}/append', '/2/media/upload/{id}/finalize']).flat());
    ok(true, 'four images: initialize/append/finalize repeated per image, 12 calls, nothing else');
    const inits = calls.filter((c) => c.path.endsWith('/initialize')).map((c) => c.json.total_bytes);
    assert.deepStrictEqual(inits, [168, 200, 230, 256].map((k) => k * 1024));
    ok(true, 'four images: each initialize declares its own total_bytes');
  }

  // ---- 1d. video: chunked append + status poll -----------------------------------
  {
    reset(defaultRoutes({ finalizeProcessing: { state: 'pending', check_after_secs: 1 }, statusStates: ['in_progress', 'succeeded'] }));
    const id = await x.uploadMedia(VIDEO, 'tok');
    const seq = calls.map((c) => `${c.method} ${c.path}`);
    assert.deepStrictEqual(seq, [
      'POST /2/media/upload/initialize',
      `POST /2/media/upload/${id}/append`, `POST /2/media/upload/${id}/append`, `POST /2/media/upload/${id}/append`,
      `POST /2/media/upload/${id}/finalize`,
      'GET /2/media/upload', 'GET /2/media/upload',
    ]);
    ok(true, 'video: initialize -> 3 appends -> finalize -> status polls until succeeded');
    assert.deepStrictEqual(calls[0].json, { media_type: 'video/mp4', total_bytes: 9 * 1024 * 1024 + 123, media_category: 'tweet_video' });
    ok(true, 'video: initialize declares video/mp4 + tweet_video + the full size');
    const segs = calls.filter((c) => c.path.endsWith('/append')).map((c) => [c.form.segment_index, c.form.media.size]);
    assert.deepStrictEqual(segs, [['0', 4 * 1024 * 1024], ['1', 4 * 1024 * 1024], ['2', 1024 * 1024 + 123]]);
    ok(true, 'video: segment_index counts 0,1,2 and the chunks add up to the file');
    const st = calls.filter((c) => c.method === 'GET');
    ok(st.every((c) => c.url.searchParams.get('command') === 'STATUS' && c.url.searchParams.get('media_id') === id), 'video: status GET carries command=STATUS&media_id');
  }

  // ---- 1e. OAuth 1.0a routes to the same v2 endpoints, signed -------------------
  {
    fs.writeFileSync(ENV_FILE, OAUTH1_ENV);
    reset(defaultRoutes({ finalizeProcessing: { state: 'pending', check_after_secs: 1 } }));
    await x.uploadMedia(PNG_A, '__oauth1__', 'alt');
    ok(calls.every((c) => c.host === 'api.x.com' && c.path.startsWith('/2/media/')), 'OAuth 1.0a: same v2 endpoints, never upload.twitter.com/1.1');
    ok(calls.every((c) => /^OAuth oauth_consumer_key="dummyck"/.test(c.headers.Authorization) && /oauth_signature_method="HMAC-SHA1"/.test(c.headers.Authorization)),
      'OAuth 1.0a: every call is HMAC-SHA1 signed');
    fs.writeFileSync(ENV_FILE, OAUTH2_ENV);
  }

  // ---- 1f. error mapping: a refused step names itself and the image -----------------
  {
    reset((call) => (call.path.endsWith('/initialize')
      ? json(400, { title: 'Invalid Request', detail: 'One or more parameters to your request was invalid.' })
      : json(500, {})));
    let err = null;
    try { await x.uploadMedia(PNG_B, 'tok', null, 'p', { kind: 'image', index: 2, total: 4 }); } catch (e) { err = e; }
    ok(err && err.message === 'X media upload failed at initialize for image 2 of 4: HTTP 400 - One or more parameters to your request was invalid.',
      'a 400 at initialize: message names the step, the image (2 of 4) and keeps X\'s own detail');
    ok(err.status === 400 && err.detail === 'One or more parameters to your request was invalid.', 'the error carries status 400 and the raw X detail');
    assert.deepStrictEqual(err.mediaUpload, { step: 'initialize', kind: 'image', index: 2, total: 4 });
    ok(true, 'the error carries the structured stage { step, kind, index, total }');

    let call = 0;
    reset((c) => { call += 1; return c.path.endsWith('/append') ? json(413, { detail: 'Payload too large' }) : defaultRoutes()(c); });
    err = null;
    try { await x.uploadMedia(VIDEO, 'tok'); } catch (e) { err = e; }
    ok(err && /^X media upload failed at append for video 1 of 1: HTTP 413 - Payload too large$/.test(err.message), 'a 413 at append: "at append for video 1 of 1"');

    reset(defaultRoutes({ finalizeProcessing: { state: 'pending', check_after_secs: 1 }, statusStates: ['failed'] }));
    err = null;
    try { await x.uploadMedia(VIDEO, 'tok'); } catch (e) { err = e; }
    ok(err && /^X media upload failed at processing for video 1 of 1: HTTP 400 - media processing failed/.test(err.message) && err.status === 400,
      'processing state "failed": reported as the processing step');

    reset((c) => json(503, { title: 'Service Unavailable' }));
    err = null;
    try { await x.uploadMedia(PNG_A, 'tok'); } catch (e) { err = e; }
    ok(err && /HTTP 503/.test(err.message) && err.status === 503, 'a 503 keeps "HTTP 503" in the message, so the scheduler still treats it as transient');
  }

  globalThis.fetch = realFetch;

  // ---- 2. spawned publish-due on a 4-slide carousel -------------------------------
  const planDir = path.join(WS, 'data', 'plans', 'launch');
  fs.mkdirSync(planDir, { recursive: true });
  const planPath = path.join(planDir, 'post-plan.json');
  const writePlan = () => fs.writeFileSync(planPath, JSON.stringify({
    campaign: 'launch', folder: 'data/media',
    posts: [{
      id: 'd00-x-en', type: 'carousel', platforms: ['x'], caption: 'Four slides.', altText: 'Slide',
      executionMode: 'fully-scheduled', status: 'planned', approval: 'approved', scheduledAt: '2020-01-01T08:30:00Z',
      mediaItems: [{ file: 'slide-1.png' }, { file: 'slide-2.png' }, { file: 'slide-3.png' }, { file: 'slide-4.png' }],
    }],
  }, null, 2));
  const runPublish = (env) => new Promise((resolve) => {
    const log = path.join(WS, `fetch-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
    fs.writeFileSync(log, '');
    execFile(process.execPath, ['--import', path.join(REPO, 'test', 'fixtures', 'x-media-fetch-mock.mjs'), 'scripts/x-social.mjs', 'publish-due', '--plan', planPath, '--json'],
      { cwd: REPO, env: { ...process.env, PENDPOST_ROOT: WS, X_MOCK_LOG: log, ...env } },
      (error, stdout, stderr) => {
        let envelope = null;
        try { envelope = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { /* none */ }
        const fetches = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        resolve({ envelope, fetches, stderr: String(stderr), plan: JSON.parse(fs.readFileSync(planPath, 'utf8')) });
      });
  });

  {
    writePlan();
    const { envelope, fetches, plan, stderr } = await runPublish({});
    const row = envelope?.results?.find((r) => r.action === 'publish');
    ok(row && row.ok === true, `engine carousel: publish-due succeeds end-to-end${row ? '' : ` (stderr: ${stderr.slice(-300)})`}`);
    const seq = fetches.map((f) => `${f.method} ${new URL(f.url).pathname.replace(/\/upload\/\d+\//, '/upload/{id}/')}`);
    assert.deepStrictEqual(seq, [
      ...Array(4).fill(['POST /2/media/upload/initialize', 'POST /2/media/upload/{id}/append', 'POST /2/media/upload/{id}/finalize', 'POST /2/media/metadata']).flat(),
      'POST /2/tweets',
    ]);
    ok(true, 'engine carousel: 4 x (initialize, append, finalize, metadata), then one POST /2/tweets');
    const tweet = fetches[fetches.length - 1];
    const initIds = fetches.filter((f) => f.url.endsWith('/finalize')).map((f) => new URL(f.url).pathname.split('/')[4]);
    assert.deepStrictEqual(tweet.json.media.media_ids, initIds);
    ok(true, 'engine carousel: the tweet carries the four media ids in slide order');
    ok(plan.posts[0].status === 'posted', 'engine carousel: the plan records the post as posted');
  }

  {
    writePlan();
    const { envelope, fetches, plan } = await runPublish({ X_MOCK_FAIL_INIT_N: '2' });
    const row = envelope?.results?.find((r) => r.action === 'publish');
    ok(row && row.ok === false && row.errorCode === 'media_upload_rejected', 'engine carousel, 400 on image 2: errorCode media_upload_rejected');
    ok(row.errorMessage === 'X media upload failed at initialize for image 2 of 4: HTTP 400 - One or more parameters to your request was invalid.',
      'engine carousel, 400 on image 2: the message names the upload step and image 2 of 4');
    ok(!fetches.some((f) => new URL(f.url).pathname === '/2/tweets'), 'engine carousel, 400 on image 2: no tweet is created (no half-post)');
    const attempt = plan.posts[0].attempts?.[plan.posts[0].attempts.length - 1];
    ok(attempt && attempt.errorCode === 'media_upload_rejected' && /image 2 of 4/.test(attempt.errorMessage) && plan.posts[0].status === 'planned',
      'engine carousel, 400 on image 2: the attempt row is recorded, the post stays planned');
  }

  console.log(`\nx-media-upload: ${pass} passed`);
} finally {
  globalThis.fetch = realFetch;
  fs.rmSync(WS, { recursive: true, force: true });
}
