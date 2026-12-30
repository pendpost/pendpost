#!/usr/bin/env node
// test/followers.test.mjs - followers over time (lib/followers.mjs, posting.beta.followers): off is
// off, one count a day, what is missing is named and never 0, and what each real engine sends and
// understands. The networks are made up: a fetch that answers from a table, no login, no network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-followers-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE; // the real engines, with a made-up fetch
let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const same = (a, b, m) => { const x = JSON.stringify(a); const y = JSON.stringify(b); ok(x === y, `${m}${x === y ? '' : ` (${x}, wanted ${y})`}`); };

const CALLS = path.join(WS, 'calls.txt'); const ANSWERS = path.join(WS, 'answers.json'); const STUB = path.join(WS, 'stub.mjs');
// Every engine that starts and every address it asks leaves a line. An answer: [status, body] by a part of the address.
fs.writeFileSync(STUB, `import fs from 'node:fs';
if (/-social\\.mjs$/.test(process.argv[1] || '')) fs.appendFileSync(${JSON.stringify(CALLS)}, 'start ' + process.argv[1].split('/').pop() + ' ' + process.argv[2] + '\\n');
globalThis.fetch = async (url, init = {}) => {
  fs.appendFileSync(${JSON.stringify(CALLS)}, (init.method || 'GET') + ' ' + String(url).replace(/access_token=[^&]+/, 'access_token=-') + '\\n');
  const table = JSON.parse(fs.readFileSync(${JSON.stringify(ANSWERS)}, 'utf8'));
  const hit = Object.entries(table).find(([k]) => String(url).includes(k));
  if (!hit || hit[1] === 'offline') { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }); throw e; }
  return new Response(JSON.stringify(hit[1][1]), { status: hit[1][0], headers: { 'content-type': 'application/json' } });
};
`);
process.env.NODE_OPTIONS = `--import=${STUB}`;
const calls = () => { try { return fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
const fresh = () => fs.rmSync(CALLS, { force: true });
const answers = (o) => fs.writeFileSync(ANSWERS, JSON.stringify(o));

const ZONE = 'Europe/Zurich';
const root = (id) => path.join(WS, 'data', 'clients', id);
fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'clients.json'), JSON.stringify({ activeClientId: 'one', clients: ['one', 'two'].map((id) => ({ id, displayName: id, status: 'active', timezone: ZONE })) }));
const config = (id, posting) => fs.writeFileSync(path.join(root(id), 'config.json'), JSON.stringify(posting));
const FAR = String(Date.UTC(2100, 0, 1));
const LOGIN = ['META_PAGE_TOKEN=p', 'META_PAGE_ID=77', 'META_IG_USER_ID=88', 'LINKEDIN_ACCESS_TOKEN=a', `LINKEDIN_TOKEN_EXPIRES_AT=${FAR}`, 'LINKEDIN_ORG_URN=urn:li:organization:5', 'YT_CLIENT_ID=c', 'YT_CLIENT_SECRET=s', 'YT_REFRESH_TOKEN=r', 'PINTEREST_ACCESS_TOKEN=a', `PINTEREST_TOKEN_EXPIRES_AT=${FAR}`, 'MASTODON_INSTANCE_URL=https://m.example', 'MASTODON_ACCESS_TOKEN=t', 'TELEGRAM_BOT_TOKEN=1:abc', 'TELEGRAM_CHANNEL_ID=@c', 'GHOST_SITE_URL=https://ghost.example', 'GHOST_ADMIN_API_KEY=507f191e810c19729de860ea:5ffec8ccd8db22b478bcb9d15ffec8ccd8db22b478bcb9d15ffec8ccd8db22b1', 'BLUESKY_HANDLE=me.bsky.social', 'BLUESKY_APP_PASSWORD=x', 'X_CLIENT_ID=c', 'X_ACCESS_TOKEN=a', `X_TOKEN_EXPIRES_AT=${FAR}`, ''].join('\n');
for (const id of ['one', 'two']) { fs.mkdirSync(path.join(root(id), 'data', 'plans'), { recursive: true }); fs.writeFileSync(path.join(root(id), 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] })); }
const GOOD = {
  '/88?': [200, { followers_count: 4812 }], '/77?': [200, { followers_count: 2140 }], networkSizes: [200, { firstDegreeSize: 1311 }], 'oauth2.googleapis': [200, { access_token: 't' }],
  '/channels': [200, { items: [{ id: 'UC1', statistics: { subscriberCount: '4310', hiddenSubscriberCount: false } }] }], user_account: [200, { username: 'u', follower_count: 95 }],
  verify_credentials: [200, { id: '9', acct: 'me', followers_count: 0 }], getChatMemberCount: [200, { ok: true, result: 640 }], '/members/': [200, { meta: { pagination: { total: 212 } } }], getProfile: [200, { did: 'did:1', followersCount: 330 }],
};

const { withClient } = await import('../lib/context.mjs');
const F = await import('../lib/followers.mjs');
const { getConfig, setConfig } = await import('../lib/config.mjs');
const inside = (id, fn) => withClient(root(id), fn);
const FILE = (id = 'one') => path.join(root(id), 'followers.json');
const read = (id = 'one') => JSON.parse(fs.readFileSync(FILE(id), 'utf8'));
const at = (day, time = '10:00') => Date.parse(`${day}T${time}:00Z`);
const NOW = at('2026-12-29');
const ask = (o = {}, id = 'one') => inside(id, () => F.followersFor({ now: NOW, ...o }));
const net = (r, p) => r.networks.find((n) => n.platform === p);
const cut = (o, ...k) => k.map((x) => o[x] ?? null);
// Counts day by day, by the real keeper: [day, count, account] or [day, { why }].
const keep = (platform, list, { id = 'one', rounded = false } = {}) => { for (const [day, count, account = 'a1'] of list) inside(id, () => F.keepFollowers([typeof count === 'number' ? { platform, ok: true, account, count, rounded } : { platform, ok: false, ...count }], at(day))); };
const clean = (id = 'one') => { for (const f of fs.readdirSync(root(id))) if (f.startsWith('followers.json')) fs.rmSync(path.join(root(id), f)); };

try {
  // ---- off is off (B-1, B-4)
  fs.writeFileSync(path.join(root('one'), '.env'), LOGIN); answers(GOOD);
  for (const posting of [{}, { beta: { followers: false, reports: true } }]) {
    config('one', posting); fresh();
    same((await inside('one', () => F.readFollowers({ force: true, now: NOW }))).code, 'disabled', 'off: reading says so');
    same([await inside('one', () => F.dailyFollowers({ now: NOW })), ask().code], [null, 'disabled'], 'off: the daily hook does nothing, the reader answers disabled');
    ok(!calls().length && !fs.existsSync(FILE()), 'off: no engine started, no network asked, no file');
  }
  { const { handleRpc } = await import('../lib/mcp.mjs');
    const r = await inside('one', () => handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_followers', arguments: {} } }));
    ok(r.result.isError && /disabled/.test(r.result.content[0].text), 'off: the agent hears disabled'); }
  { const r = inside('one', () => setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { followers: true } } } })); ok(r.code === 'owner_token_required' && inside('one', () => F.followersFor()).code === 'disabled', `an agent cannot switch it on (${r.code})`); }

  // ---- what each engine asks and understands
  config('one', { beta: { followers: true }, platforms: { facebook: true } }); fresh();
  let r = await inside('one', () => F.readFollowers({ now: NOW }));
  same([...r.read].sort(), ['bluesky', 'facebook', 'ghost', 'instagram', 'linkedin', 'mastodon', 'pinterest', 'telegram', 'youtube'], 'every connected network gave a count');
  const k = read().live; same(['instagram', 'facebook', 'linkedin', 'youtube', 'pinterest', 'mastodon', 'telegram', 'ghost', 'bluesky'].map((n) => k[n].days[0][1]), [4812, 2140, 1311, 4310, 95, 0, 640, 212, 330], 'as the networks gave them, a real 0 of Mastodon too');
  same(k.youtube.days[0].length, 5, 'YouTube is marked as rounded'); same(k.pinterest.days[0].length, 4, 'the others are not');
  const asked = calls();
  ok(!asked.some((c) => /x-social|api\.x\.com|twitter/.test(c)), 'X is never asked, though it is connected');
  ok(asked.filter((c) => !c.startsWith('start')).every((c) => /^GET /.test(c) || /oauth2\.googleapis|getChatMemberCount/.test(c)), 'nothing but questions goes out');
  ok(asked.some((c) => /networkSizes\/urn%3Ali%3Aorganization%3A5\?edgeType=COMPANY_FOLLOWED_BY_MEMBER/.test(c)) && asked.some((c) => /\/88\?fields=followers_count/.test(c)), 'LinkedIn and Instagram are asked for the number of the account');
  ok(!/urn:li|me\.bsky|@c|m\.example/.test(fs.readFileSync(FILE(), 'utf8')), 'the file names no account');
  fresh(); await inside('one', () => F.readFollowers({ now: NOW + 60e3 })); ok(!calls().length, 'the same day is not read twice');
  await inside('one', () => F.readFollowers({ force: true, now: NOW + 120e3 })); same([read().live.instagram.days.length, read().live.instagram.days[0][2]], [1, Math.floor((NOW + 120e3) / 1000)], 'read by hand: the newest count of the day stays, still one line');
  await inside('one', () => F.readFollowers({ now: at('2026-12-29', '23:30') })); same(read().live.instagram.days.map((d) => d[0]), ['2026-12-29', '2026-12-30'], 'the day is the one of the clock of the project');

  // ---- what they say when there is no count
  clean(); answers({ ...GOOD, '/88?': [400, { error: { message: 'no permission', code: 10 } }], '/77?': [200, {}], networkSizes: [403, { message: 'Not enough permissions' }], '/channels': [200, { items: [{ id: 'UC1', statistics: { hiddenSubscriberCount: true, subscriberCount: '0' } }] }], user_account: [401, { message: 'Authentication failed' }], verify_credentials: 'offline', getChatMemberCount: [500, { ok: false, description: 'down' }] });
  r = await inside('one', () => F.readFollowers({ now: NOW }));
  same(Object.fromEntries(r.failed.map((f) => [f.platform, f.why])), { instagram: 'needs_scope', facebook: 'not_given', linkedin: 'needs_scope', youtube: 'hidden', pinterest: 'token', telegram: 'error', mastodon: 'offline' }, 'each says why');
  ok(Object.values(read().live).flatMap((n) => n.days).every((d) => d[1] > 0), 'and none of them left a 0');
  same(cut(net(ask({ period: '30' }), 'youtube'), 'state', 'why', 'count'), ['unknown', 'hidden', null], 'the reader names the reason and gives no count');
  same(net(ask(), 'linkedin').problem.needs, 'rw_organization_admin', 'and which right LinkedIn asks for (F-8)');
  fresh(); await inside('one', () => F.readFollowers({ now: NOW + 3600e3 })); ok(!calls().length, 'a failure is not asked again within 3 hours');
  await inside('one', () => F.readFollowers({ now: NOW + 4 * 3600e3 })); ok(calls().some((c) => /start meta/.test(c)) && !calls().some((c) => /start ghost/.test(c)), 'later the same day it is, only what failed');
  // Never connected: no trace of it.
  config('two', { beta: { followers: true } }); r = await inside('two', () => F.readFollowers({ now: NOW })); same([r.ok, r.read, r.failed, fs.existsSync(FILE('two'))], [true, [], [], false], 'a project without a login leaves no file and no failure');
  // Facebook is off by default.
  config('two', { beta: { followers: true } }); fs.writeFileSync(path.join(root('two'), '.env'), LOGIN); answers(GOOD); r = await inside('two', () => F.readFollowers({ now: NOW })); ok(!r.read.includes('facebook') && r.read.includes('instagram'), 'a Facebook page that is not switched on for this project is not asked');

  // ---- a period (F-1 to F-7)
  clean();
  const DAYS = (from, n, f) => Array.from({ length: n }, (_, i) => { const d = new Date(Date.parse(`${from}T00:00:00Z`) + i * 864e5).toISOString().slice(0, 10); return [d, f(i)]; });
  keep('instagram', DAYS('2026-11-01', 30, (i) => 4000 + i * 2));
  same(cut(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'instagram'), 'count', 'change', 'state', 'missing'), [4058, 58, 'up', 0], 'F-1: now, the change and which way');
  same(cut(net(ask({ from: '2026-10-01', to: '2026-10-31' }), 'instagram'), 'state', 'why', 'since', 'count'), ['unknown', 'before_first', '2026-11-01', null], 'F-2: before the first reading there is no number, and it says since when');
  { const n = net(ask({ from: '2026-10-25', to: '2026-11-05' }), 'instagram'); same([n.first, n.change, n.days[0], n.days[7]], [{ day: '2026-11-01', count: 4000 }, 8, { day: '2026-10-25', count: null, why: 'before_first' }, { day: '2026-11-01', count: 4000, account: 0 }], 'F-2, F-3.1: the change counts from the first known day, and gives its date'); }
  same(cut(net(ask(), 'instagram'), 'state', 'change', 'count'), ['one_day', null, 4058], 'one reading at the edge of the period: a count, no change');
  same(net(ask({ from: '2026-12-10', to: '2026-12-29' }), 'instagram').why, 'not_read', 'a period after the last reading: not read');
  keep('linkedin', [...DAYS('2026-11-01', 11, (i) => 100 + i), ...DAYS('2026-11-16', 15, (i) => 120 + i)]);
  { const n = net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'linkedin'); same([n.missing, n.change, n.days.filter((d) => d.count === null).map((d) => d.day).join()], [4, 34, '2026-11-12,2026-11-13,2026-11-14,2026-11-15'], 'F-3: four days without a reading are a gap, the change stands'); }
  keep('facebook', [['2026-11-01', 500], ['2026-11-30', 460]]); same(cut(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'facebook'), 'change', 'state'), [-40, 'down'], 'F-4: they can fall');
  keep('youtube', [['2026-11-01', 4310], ['2026-11-30', 4310]], { rounded: true }); same(cut(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'youtube'), 'change', 'state', 'rounded'), [0, 'under_step', 10], 'F-5: YouTube says how far it is rounded');
  keep('mastodon', [['2026-11-07', 5]]); same(cut(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'mastodon'), 'count', 'change', 'state'), [5, null, 'one_day'], 'one day only: a count and no change');
  keep('telegram', [['2026-11-01', 900, 'a1'], ['2026-11-10', 910, 'a1'], ['2026-11-11', 40, 'b2'], ['2026-11-20', 52, 'b2']]);
  { const n = net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'telegram'); same([n.count, n.change, n.first.day, n.otherAccountUntil, new Set(n.days.filter((d) => d.count !== null).map((d) => d.account)).size], [52, 12, '2026-11-11', '2026-11-10', 2], 'F-7: another account is another line, never joined'); }
  same([ask().without.x, ask().without.gbp], ['costs', 'none'], 'F-6: why X and Google have none');
  ok(ask({ period: '30' }).networks.every((n) => !('total' in n)) && !('total' in ask()), 'nothing is added over networks');
  for (const bad of [{ period: '31' }, { from: '2026-02-30', to: '2026-03-01' }, { from: '2026-03-02', to: '2026-03-01' }]) same(ask(bad).code, 'invalid_input', `refused: ${JSON.stringify(bad)}`);
  same([ask({ period: 'all' }).from, ask({ from: '2026-12-20', to: '2027-02-01' }).networks[0].days?.length ?? null], ['2026-11-01', null], 'all begins with the first reading, and a day to come has no line');
  // Switched off and on: everything stays (B-3).
  config('one', { beta: { followers: false } }); same(ask().code, 'disabled', 'off again'); config('one', { beta: { followers: true } }); same(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'instagram').count, 4058, 'on again: what was read is still there');
  same(read('two').live.instagram.days.map((d) => d[1]), [4812], 'F-10: the other project has its own readings');

  // ---- the file
  const before = fs.readFileSync(FILE(), 'utf8');
  const doc = JSON.parse(before); doc.live.instagram.days.push(['2027-06-01', 9, 1, 0]); fs.writeFileSync(FILE(), JSON.stringify(doc)); same(net(ask({ from: '2026-11-01', to: '2026-11-30' }), 'instagram').count, 4058, 'a line from a clock in the future does not count');
  keep('instagram', [['2026-12-01', 4060]]); ok(!read().live.instagram.days.some((d) => d[0] > '2026-12-01'), 'and goes with the next reading');
  fs.writeFileSync(FILE(), JSON.stringify({ ...doc, v: 2 })); ok(inside('one', () => F.keepFollowers([{ platform: 'ghost', ok: true, account: 'a', count: 1 }], NOW)) === false && read().v === 2, 'the file of a newer pendpost is left alone');
  fs.writeFileSync(FILE(), '{ broken'); ok(ask().ok && ask().networks.length === 0, 'a broken file does not stop the page'); keep('ghost', [['2026-12-01', 3]]); ok(fs.readdirSync(root('one')).some((f) => f.startsWith('followers.json.corrupt-')), 'it is put aside, not overwritten');
  fs.writeFileSync(FILE(), JSON.stringify({ v: 1, live: { instagram: { accounts: ['a'], days: [['2026-11-31', 5, 1, 0], ['2026-11-02', -4, 1, 0], ['2026-11-03', 5.5, 1, 0], ['2026-11-04', 7, 1, 3], ['2026-11-05', 7, 1, 0]] }, '../x': { accounts: [], days: [] } } })); same(inside('one', () => F.followersToCopy()), { v: 1, live: { instagram: { accounts: ['a'], days: [['2026-11-05', 7, 1, 0]] } }, mock: {} }, 'only sound lines are read or go into a copy');

  // ---- the daily hook
  fs.writeFileSync(FILE(), before); fresh(); answers(GOOD); ok((await inside('one', () => F.dailyFollowers({ now: NOW }))).ok, 'the hook reads');
  fresh(); same(await inside('one', () => F.dailyFollowers({ now: NOW + 60e3 })), null, 'and is quiet the next minute'); ok(!calls().length, 'without starting anything');
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
console.log(failures ? `\n[FAIL] followers: ${failures} failed, ${pass} passed` : `\n[ok] followers: ${pass} passed`);
process.exit(failures ? 1 : 0);
