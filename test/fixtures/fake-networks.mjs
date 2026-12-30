// Fake YouTube, Facebook, Mastodon, WordPress and Ghost behind the real engine CLIs (the other
// networks: more-networks.mjs). Loaded into every
// engine process with NODE_OPTIONS=--import, it answers globalThis.fetch from one JSON file
// (FAKE_NET_FILE), so a test runs the live code path end to end with no network.
//   objects  { id: { net, state: 'scheduled'|'live'|'parked', text, at, ... } }
//   calls    [{ net, method, path }]
//   down     [net]             the network does not answer
//   fail     { 'net METHOD': http status }  that one kind of call is refused
//   lost     { net, method, path, how }  the network does this one call, but the answer never
//            arrives: how 'drop' (the line drops), 'gateway' (HTTP 502) or 'kill' (the engine dies);
//            status: that code instead of 502; cause: { code, syscall } of the broken line;
//            'before': the line drops on the way there, so the network never does it
//   slow     { net, method, path, ms }  this one call takes its time before the network does it
//   dropAfterTime  YouTube takes the next publish time, then the line drops and stays down
// Time is the file's own: a scheduled object whose time has passed is live on the next read.
import fs from 'node:fs';
import { MORE_HOSTS, moreNetworks } from './more-networks.mjs';

const FILE = process.env.FAKE_NET_FILE;
const HOSTS = { 'oauth2.googleapis.com': 'token', 'www.googleapis.com': 'youtube', 'graph.facebook.com': 'facebook', 'rupload.facebook.com': 'instagram', 'masto.test': 'mastodon', 'blog.test': 'wordpress', 'ghost.test': 'ghost', ...MORE_HOSTS };
const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const save = (db) => { fs.writeFileSync(`${FILE}.tmp-${process.pid}`, JSON.stringify(db, null, 1)); fs.renameSync(`${FILE}.tmp-${process.pid}`, FILE); };
const reply = (status, body, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const strip = (html) => String(html || '').replace(/<[^>]+>/g, '').trim();

function settleClock(db) {
  for (const [id, o] of Object.entries(db.objects)) {
    if (o.state !== 'scheduled' || Date.parse(o.at) > Date.now() || (db.stuck || []).includes(o.net)) continue;
    if (o.net === 'mastodon') { delete db.objects[id]; db.objects[`status-${id}`] = { ...o, state: 'live' }; } else o.state = 'live';
  }
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url || input));
  let net = HOSTS[url.hostname];
  if (net === 'facebook' && /^\/v[\d.]+\/(ig|igc|in)(\d+)?(\/|$)/.test(url.pathname)) net = 'instagram';
  if (!net) throw new TypeError(`fake-networks: unexpected host ${url.hostname}`);
  if (net === 'token') return reply(200, { access_token: 'tok', expires_in: 3600 });
  let db = load();
  const method = init.method || 'GET';
  const path = url.pathname;
  if (db.slow && db.slow.net === net && db.slow.method === method && path.endsWith(db.slow.path)) {
    const { ms } = db.slow;
    delete db.slow;
    save(db);
    await new Promise((r) => { setTimeout(r, ms); });
    db = load();
  }
  settleClock(db);
  db.calls.push({ net, method, path, pid: process.pid });
  const done = (status, body, headers) => {
    if (db.dropAfterTime && net === 'youtube' && method === 'PUT' && /"publishAt"/.test(String(init.body))) {
      delete db.dropAfterTime;
      db.down = ['youtube'];
      save(db);
      throw new TypeError('fetch failed');
    }
    const gone = db.lost && db.lost.net === net && db.lost.method === method && path.includes(db.lost.path || '') ? db.lost.how || 'drop' : null;
    const { status: code = 502, cause } = db.lost || {};
    if (gone) delete db.lost;
    save(db);
    if (gone === 'kill') process.kill(process.pid, 'SIGKILL');
    if (gone === 'gateway') return reply(code, { message: 'Bad gateway' });
    if (gone) throw new TypeError('fetch failed', cause ? { cause: Object.assign(new Error(cause.code), cause) } : undefined);
    return reply(status, body, headers);
  };
  if ((db.down || []).includes(net)) { save(db); throw new TypeError('fetch failed'); }
  if (db.lost?.how === 'before' && db.lost.net === net && db.lost.method === method && path.includes(db.lost.path || '')) { delete db.lost; save(db); throw new TypeError('fetch failed'); }
  const refuse = (db.fail || {})[`${net} ${method}`];
  if (refuse) return done(refuse, { error: { message: 'refused' }, errors: [{ message: 'refused' }], message: 'refused' });
  let body = {};
  try { body = JSON.parse(init.body); } catch { /* binary or empty */ }
  const mint = (o) => { db.seq = (db.seq || 100) + 1; const id = `${net.slice(0, 2)}${db.seq}`; db.objects[id] = { net, ...o }; return id; };
  const last = decodeURIComponent(path.split('/').filter(Boolean).at(-1));
  const obj = (id) => (db.objects[id]?.net === net ? db.objects[id] : null);

  const more = moreNetworks({ net, db, url, method, path, init, body, done, mint, obj, last });
  if (more) return more;

  if (net === 'youtube') {
    const view = (id) => { const o = obj(id); return { id, snippet: { title: o.text, description: o.description, tags: o.tags, categoryId: '22' }, status: { uploadStatus: 'processed', privacyStatus: o.state === 'live' ? 'public' : 'private', ...(o.state === 'scheduled' ? { publishAt: o.at } : {}), embeddable: true, license: 'youtube', publicStatsViewable: true, selfDeclaredMadeForKids: false } }; };
    if (path.endsWith('/upload/youtube/v3/videos')) {
      db.sessions = { ...(db.sessions || {}), [(db.seq = (db.seq || 100) + 1)]: { meta: body, video: null } };
      return done(200, {}, { location: `https://www.googleapis.com/put-session?upload_id=${db.seq}` });
    }
    if (path === '/put-session') {
      // A session makes one video. Asked again ("bytes */N") it repeats its answer, or 308 when the
      // file never arrived whole, and 404 once it has expired.
      const s = db.sessions?.[url.searchParams.get('upload_id')];
      if (!s || s.expired) return done(404, {});
      const asks = /^bytes \*\//.test(new Headers(init.headers).get('content-range') || '');
      if (s.video) return done(200, view(s.video));
      if (asks) return done(308, {});
      if (db.cutUpload) { delete db.cutUpload; save(db); throw new TypeError('fetch failed'); }
      const m = s.meta;
      return done(200, view(s.video = mint({ state: 'scheduled', text: m.snippet.title, description: m.snippet.description, tags: m.snippet.tags, at: m.status.publishAt })));
    }
    if (path.endsWith('/commentThreads') && method === 'POST') return done(200, { id: mint({ state: 'live', text: body.snippet.topLevelComment.snippet.textOriginal, at: new Date().toISOString() }) });
    if (path.endsWith('/thumbnails/set')) { const o = obj(url.searchParams.get('videoId')); if (o) o.thumbs = (o.thumbs || 0) + 1; return done(200, {}); }
    if (!path.endsWith('/youtube/v3/videos')) return done(404, { error: { message: 'no such call' } });
    const id = method === 'PUT' ? body.id : url.searchParams.get('id');
    if (method === 'GET') return done(200, { items: String(id).split(',').filter(obj).map(view) });
    if (!obj(id)) return done(404, { error: { message: 'videoNotFound', errors: [{ reason: 'videoNotFound' }] } });
    if (method === 'DELETE') { delete db.objects[id]; return done(204); }
    if (body.snippet) Object.assign(obj(id), { text: body.snippet.title, description: body.snippet.description, tags: body.snippet.tags });
    if (body.status) {
      const o = obj(id);
      if (body.status.privacyStatus === 'public') o.state = 'live';
      else if (body.status.publishAt) { o.state = 'scheduled'; o.at = body.status.publishAt; } else { o.state = 'parked'; delete o.at; }
    }
    return done(200, view(id));
  }

  if (net === 'mastodon') {
    if (path === '/api/v1/statuses' && method === 'POST') {
      // Mastodon keeps an Idempotency-Key for an hour: a repeat answers the object it made
      // first, and 404 when that object is gone (PostStatusService#idempotency_duplicate).
      const key = new Headers(init.headers).get('idempotency-key');
      db.keys = db.keys || {};
      if (key && db.keys[key]) { const o = obj(db.keys[key]); return o ? done(200, { id: db.keys[key], scheduled_at: o.at, params: { text: o.text } }) : done(404, { error: 'Record not found' }); }
      const id = mint({ state: body.scheduled_at ? 'scheduled' : 'live', text: body.status, at: body.scheduled_at || new Date().toISOString() });
      if (key) db.keys[key] = id;
      return done(200, { id, scheduled_at: body.scheduled_at, params: { text: body.status }, url: `https://masto.test/@me/${id}` });
    }
    if (path.startsWith('/api/v1/scheduled_statuses/')) {
      const o = obj(last);
      if (!o || o.state !== 'scheduled') return done(404, { error: 'Record not found' });
      if (method === 'DELETE') { delete db.objects[last]; return done(200, {}); }
      return done(200, { id: last, scheduled_at: o.at, params: { text: o.text } });
    }
    if (path.endsWith('/scheduled_statuses')) return done(200, Object.keys(db.objects).filter((id) => obj(id)?.state === 'scheduled').map((id) => ({ id, scheduled_at: obj(id).at, params: { text: obj(id).text, idempotency: null } })));
    if (path.endsWith('/verify_credentials')) return done(200, { id: 'me', username: 'me' });
    const live = (id) => ({ id, content: `<p>${obj(id).text}</p>`, created_at: obj(id).at, url: `https://masto.test/@me/${id}` });
    if (path.endsWith('/accounts/me/statuses')) return done(200, Object.keys(db.objects).filter((id) => obj(id)?.state === 'live').map(live));
    if (path.startsWith('/api/v1/statuses/')) return obj(last) ? done(200, live(last)) : done(404, { error: 'Record not found' });
    return done(404, { error: 'no such call' });
  }

  if (net === 'wordpress') {
    const view = (id) => { const o = obj(id); return { id, status: { scheduled: 'future', live: 'publish' }[o.state] || o.state, date_gmt: String(o.at).slice(0, 19), title: { raw: o.text }, link: `https://blog.test/?p=${id}` }; };
    if (path.endsWith('/posts') && method === 'POST') return done(201, view(mint({ state: { future: 'scheduled', publish: 'live' }[body.status] || body.status, text: `${body.title} ${strip(body.content)}`, at: body.date_gmt ? `${body.date_gmt}Z` : new Date().toISOString() })));
    if (/\/posts\/[^/]+$/.test(path)) {
      if (!obj(last)) return done(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
      if (method === 'DELETE') { delete db.objects[last]; return done(200, { deleted: true }); }
      if (method === 'POST') {
        const o = obj(last);
        if (body.status) o.state = { future: 'scheduled', publish: 'live' }[body.status] || body.status;
        if (body.title) o.text = `${body.title} ${strip(body.content)}`;
        if (body.date_gmt) o.at = `${body.date_gmt}Z`;
        else if (o.state === 'live') o.at = new Date().toISOString();
      }
      return done(200, view(last));
    }
    return done(200, []);
  }

  if (net === 'facebook') {
    const f = init.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    if (path.endsWith('/feed') && method === 'POST') return done(200, { id: mint(f.get('published') === 'false' ? { state: 'scheduled', text: f.get('message'), at: new Date(f.get('scheduled_publish_time') * 1000).toISOString() } : { state: 'live', text: f.get('message'), at: new Date().toISOString() }) });
    const listed = { posts: 'live', scheduled_posts: 'scheduled' }[last];
    if (listed && method === 'GET') return done(200, { data: Object.entries(db.objects).filter(([, o]) => o.net === net && o.state === listed).map(([id, o]) => ({ id, message: o.text, from: { id: 'page' }, created_time: o.at, scheduled_publish_time: Date.parse(o.at) / 1000 })) });
    if (!obj(last)) return done(400, { error: { code: 100, message: 'Unsupported get request. Object does not exist' } });
    if (method === 'DELETE') { delete db.objects[last]; return done(200, { success: true }); }
    return done(200, { id: last, published: obj(last).state === 'live', permalink_url: `https://facebook.test/${last}` });
  }

  // ghost
  const view = (id) => { const o = obj(id); return { posts: [{ id, status: { live: 'published' }[o.state] || o.state, published_at: o.at, updated_at: 'u', url: `https://ghost.test/${id}/` }] }; };
  const p = body.posts?.[0] || {};
  if (/\/posts\/$/.test(path) && method === 'POST') return done(201, view(mint({ state: 'draft', text: `${p.title} ${strip(p.html)}` })));
  if (/\/posts\/[^/]+\/$/.test(path)) {
    if (!obj(last)) return done(404, { errors: [{ message: 'Resource not found' }] });
    if (method === 'DELETE') { delete db.objects[last]; return done(204); }
    if (method === 'PUT') Object.assign(obj(last), p.title ? { text: `${p.title} ${strip(p.html)}` } : {}, { state: { published: 'live' }[p.status] || p.status, at: p.published_at || new Date().toISOString() });
    return done(200, view(last));
  }
  return done(200, { posts: [], newsletters: [] });
};
