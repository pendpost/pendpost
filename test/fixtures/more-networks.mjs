// The networks that take a post when it is due and give no way to take it back: Instagram, X,
// LinkedIn, Telegram, Discord, Reddit, Pinterest, TikTok, Google, Bluesky (all over fetch) and
// Nostr (over a WebSocket). Same store and same controls as fake-networks.mjs, which calls this.
import fs from 'node:fs';

export const MORE_HOSTS = {
  'api.x.com': 'x', 'api.twitter.com': 'x', 'api.linkedin.com': 'linkedin', 'api.telegram.org': 'telegram', 'discord.com': 'discord',
  'www.reddit.com': 'reddit', 'oauth.reddit.com': 'reddit', 'api.pinterest.com': 'pinterest', 'open.tiktokapis.com': 'tiktok',
  'upload.tiktok.test': 'tiktok', 'mybusiness.googleapis.com': 'gbp', 'bsky.test': 'bluesky', 'img.test': 'image',
};

export function moreNetworks({ net, db, url, method, path, init, body, done, mint, obj, last }) {
  const live = (text) => mint({ state: 'live', text, at: new Date().toISOString() });
  const form = init.body instanceof FormData || init.body instanceof URLSearchParams ? init.body : new URLSearchParams(typeof init.body === 'string' ? init.body : '');

  if (net === 'image') return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { 'content-type': 'image/png' } });

  if (net === 'x' && path === '/2/tweets') return done(201, { data: { id: live(body.text).replace(/\D/g, '').padStart(10, '1') } });

  // LinkedIn answers with the id in a header.
  if (net === 'linkedin' && path === '/rest/posts' && method === 'POST') return done(201, {}, { 'x-restli-id': `urn:li:share:${live(body.commentary)}` });

  // The page's own posts, as a finder answers them.
  if (net === 'linkedin' && path === '/rest/posts') return done(200, { elements: Object.entries(db.objects).filter(([, o]) => o.net === 'linkedin' && o.state === 'live').map(([id, o]) => ({ id: `urn:li:share:${id}`, commentary: o.text, createdAt: Date.parse(o.at) })) });

  if (net === 'telegram') return done(200, { ok: true, result: { message_id: Number(live(body.text || form.get('caption')).replace(/\D/g, '')) } });

  if (net === 'discord') return done(200, { id: live(body.content) });

  if (net === 'reddit') {
    if (path.endsWith('/access_token')) return done(200, { access_token: 'tok', expires_in: 3600 });
    if (path === '/api/submit') return done(200, { json: { errors: [], data: { name: `t3_${live(form.get('title'))}`, url: 'https://www.reddit.com/r/t/comments/1/' } } });
    if (path === '/api/comment') return done(200, { json: { errors: [], data: { things: [{ data: { name: `t1_${live(form.get('text'))}` } }] } } });
    return done(200, { name: 'me', data: { children: [] } });
  }

  if (net === 'pinterest' && path === '/v5/pins') return done(201, { id: live(`${body.title} ${body.description}`) });

  if (net === 'gbp') return done(200, { name: `accounts/1/locations/2/localPosts/${live(body.summary)}` });

  // A publish_id becomes a video only once its bytes have arrived.
  if (net === 'tiktok') {
    db.tiktok = db.tiktok || {};
    if (path.endsWith('/init/')) {
      const id = `v_pub_${(db.seq = (db.seq || 100) + 1)}`;
      db.tiktok[id] = { text: body.post_info?.title, status: 'PROCESSING_UPLOAD' };
      return done(200, { data: { publish_id: id, upload_url: `https://upload.tiktok.test/${id}` }, error: { code: 'ok' } });
    }
    if (method === 'PUT') { const t = db.tiktok[last]; t.video = live(t.text); t.status = 'PUBLISH_COMPLETE'; return done(201, {}); }
    if (path.endsWith('/status/fetch/')) {
      const t = db.tiktok[body.publish_id];
      return t ? done(200, { data: { status: t.status, ...(t.video ? { publicaly_available_post_id: [t.video] } : {}) }, error: { code: 'ok' } }) : done(400, { error: { code: 'invalid_publish_id', message: 'gone' } });
    }
  }

  // One container makes one post. Its status says whether that happened.
  if (net === 'instagram') {
    if (path.endsWith('/media') && method === 'POST') {
      const sent = Object.fromEntries(form);
      delete sent.access_token;
      const people = [...JSON.parse(sent.user_tags || '[]').map((t) => t.username), ...JSON.parse(sent.collaborators || '[]')];
      // badNames: names Instagram does not take, said by the container or (badAt: 'publish') by the publish.
      // busyAt: { from, to, code } the container calls answered with a passing no.
      db.nth = (db.nth || 0) + 1;
      if (db.busyAt && db.nth >= db.busyAt.from && db.nth <= db.busyAt.to) return done(400, { error: { code: db.busyAt.code, message: 'Please try again' } });
      if (db.badAt !== 'publish' && people.some((n) => (db.badNames || []).includes(n))) return done(400, { error: db.badSays || { code: 110, message: 'Invalid user id' } });
      const id = `igc${(db.seq = (db.seq || 100) + 1)}`;
      db.containers = { ...(db.containers || {}), [id]: { status: 'FINISHED', text: sent.caption, sent, people } };
      return done(200, { id });
    }
    if (path.endsWith('/media_publish')) {
      const c = db.containers?.[form.get('creation_id')];
      if (!c || c.status !== 'FINISHED') return done(400, { error: { code: 9007, message: 'The media is not ready for publishing' } });
      const bad = db.badAt === 'publish' && c.people?.find((n) => (db.badNames || []).includes(n));
      if (bad) return done(400, { error: { code: 100, message: `Cannot tag user ${bad}: invalid username` } });
      c.status = 'PUBLISHED';
      const id = live(c.text);
      db.objects[id].sent = c.sent;
      return done(200, { id });
    }
    if (path.endsWith('/collaborators')) return db.answers ? done(200, { data: db.answers }) : done(400, { error: { code: 10, message: 'no permission' } });
    if (path.startsWith('/ig-api-upload/')) return done(200, { success: true });
    if (path.endsWith('/media')) return done(200, { data: Object.entries(db.objects).filter(([, o]) => o.net === 'instagram').map(([id, o]) => ({ id, caption: o.text, timestamp: o.at })) });
    if (last.startsWith('igc')) { const c = db.containers?.[last]; return c ? done(200, { id: last, status_code: c.status }) : done(400, { error: { code: 100, message: 'does not exist' } }); }
    return done(200, { id: last });
  }

  if (net === 'bluesky') {
    if (path.endsWith('createSession')) return done(200, { accessJwt: 'j', did: 'did:plc:me' });
    if (path.endsWith('getPosts')) return done(200, { posts: [{ uri: url.searchParams.get('uris'), cid: 'c1', record: {} }] });
    const key = body.rkey || url.searchParams.get('rkey');
    const uri = `at://did:plc:me/app.bsky.feed.post/${key}`;
    db.records = db.records || {};
    if (path.endsWith('getRecord')) return db.records[key] ? done(200, { uri }) : done(400, { error: 'RecordNotFound' });
    if (path.endsWith('createRecord')) { if (db.records[key]) return done(400, { error: 'exists' }); db.records[key] = live(body.record.text); return done(200, { uri }); }
  }
  return obj && null;
}

// Nostr: a relay keeps an event under its id and answers "duplicate" to a second copy of it.
const FILE = process.env.FAKE_NET_FILE;
globalThis.WebSocket = class extends EventTarget {
  constructor() { super(); this.open = true; setTimeout(() => this.dispatchEvent(new Event('open')), 1); }

  close() { this.open = false; }

  say(...frames) { for (const f of frames) setTimeout(() => { if (this.open) this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(f) })); }, 1); }

  send(raw) {
    const db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 1));
    const [kind, a, b] = JSON.parse(raw);
    if (kind === 'REQ') {
      const e = db.hideReads ? null : db.events?.[b.ids?.[0]];
      db.calls.push({ net: 'nostr', method: 'REQ' }); save();
      return this.say(...(e ? [['EVENT', a, e]] : []), ['EOSE', a]);
    }
    if (kind !== 'EVENT') return undefined;
    db.calls.push({ net: 'nostr', method: 'EVENT' });
    if (db.fail?.['nostr EVENT']) { save(); return this.say(['OK', a.id, false, 'invalid: refused']); }
    const lost = db.lost?.net === 'nostr' ? db.lost.how || 'drop' : null;
    const twice = Boolean(db.events?.[a.id]);
    if (!twice && lost !== 'before') { db.events = { ...(db.events || {}), [a.id]: a }; db.objects[`no${a.id.slice(0, 8)}`] = { net: 'nostr', state: 'live', text: a.content, at: new Date().toISOString() }; }
    if (lost) delete db.lost;
    save();
    if (lost === 'kill') process.kill(process.pid, 'SIGKILL');
    if (lost) { this.open = false; return setTimeout(() => this.dispatchEvent(new Event('close')), 1); }
    return this.say(['OK', a.id, true, twice ? 'duplicate: already have this event' : '']);
  }
};
