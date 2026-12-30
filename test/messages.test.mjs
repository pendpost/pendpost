#!/usr/bin/env node
// test/messages.test.mjs - messages to the owner (lib/messages.mjs): one line per cause, a clock per
// cause, two switches per place, and nothing private in any text or answer. Temp folders only, no
// network: the two places are stubs. `node test/messages.test.mjs`
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-messages-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const HOUR = 3600e3; const DAY = 24 * HOUR;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const json = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const root = (c) => path.join(WS, 'data', 'clients', c);

// Planted secrets: none may ever come out.
const SECRET = { token: 'tok-PLANTED-111', chat: '777000111', raw: 'RAW-PLATFORM-ANSWER http://review.example/s/PLANTED', text: 'CAPTION-PLANTED', bot: '99:BOT-PLANTED' };
const clean = (v, m) => { const s = JSON.stringify(v); for (const x of Object.values(SECRET)) assert.ok(!s.includes(x), `${m}: leaked ${x}`); };

const failed = (id, over = {}) => ({
  id, type: 'post', platforms: ['linkedin'], caption: SECRET.text, scheduledAt: iso(NOW - HOUR), approval: 'approved',
  attempts: [{ ts: iso(NOW - HOUR), platform: 'linkedin', ok: false, errorCode: 'publish_failed', errorMessage: `invalid access token ${SECRET.raw}` }],
  publishHold: { at: iso(NOW - HOUR), code: 'publish_failed', message: `invalid access token ${SECRET.raw}` }, ...over,
});
const planned = (id, at, lane = 'linkedin') => ({ id, type: 'post', platforms: [lane], caption: SECRET.text, scheduledAt: iso(at), approval: 'approved' });
const setPosts = (c, posts) => {
  json(path.join(root(c), 'data', 'plans', 'active-plans.json'), { plans: [{ id: 'c1', path: 'data/plans/c1/post-plan.json', active: true }] });
  json(path.join(root(c), 'data', 'plans', 'c1', 'post-plan.json'), { campaign: 'C1', timezone: 'UTC', posts });
};
const setEnv = (c, vars) => { fs.mkdirSync(root(c), { recursive: true }); fs.writeFileSync(path.join(root(c), '.env'), Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n')); };
json(path.join(WS, 'data', 'clients.json'), {
  version: 1, activeClientId: 'one',
  clients: [{ id: 'one', displayName: 'Alpenrad', status: 'active' }, { id: 'two', displayName: 'Backstube', status: 'active' }],
});

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const M = await import('../lib/messages.mjs');
const { withClient } = await import('../lib/context.mjs');
const { loadState } = await import('../lib/state.mjs');
const { getConfig, getPosting, setConfig, CONFIG_OWNER_ACTION } = await import('../lib/config.mjs');
let mac = []; let tg = []; let tgAnswer = { ok: true };
const ledgerFile = path.join(WS, 'data', 'messages-ledger.json');
const look = async (now, opts = {}) => { mac = []; tg = []; return M.messagesTick({ now, notify: (_t, b) => { mac.push(b); }, send: async (b) => { tg.push(b); return tgAnswer; }, ...opts }); };
const fresh = () => { fs.rmSync(ledgerFile, { force: true }); };
const setState = (c, v) => withClient(root(c), () => Object.assign(loadState(), v));

try {
  // --- off by default
  setEnv('one', { LINKEDIN_ACCESS_TOKEN: SECRET.token, LINKEDIN_REFRESH_TOKEN: 'r' }); setEnv('two', {});
  setPosts('one', [failed('p1'), failed('p2'), failed('p3')]); setPosts('two', []);
  await look(NOW);
  ok(mac.length === 0, 'messages about failures are off until the owner switches them on');
  ok(M.setMessageSettings({ failures: true }).ok, 'switched on');
  ok(M.setMessageSettings({ telegram: true }).code === 'not_configured', 'Telegram cannot be on without a chat');
  ok(M.setMessageSettings({ telegramName: 'x' }).code === 'invalid_input' && M.setMessageSettings({ failures: 'yes' }).code === 'invalid_input', 'nothing but the switches is taken');

  // --- one cause, one line, with the number of posts
  await look(NOW);
  ok(mac.length === 1 && mac[0].split('\n').length === 1 && mac[0].startsWith('Alpenrad. 3 posts did not go out on LinkedIn.'), `three posts, one cause, one line (${mac[0]})`);
  clean([mac, fs.readFileSync(ledgerFile, 'utf8'), M.messagesStatus(), M.messagesForAgents()], 'failure message');
  await look(NOW + 5 * 60e3);
  ok(mac.length === 0, 'the next look stays quiet');
  setPosts('one', [failed('p1'), failed('p2'), failed('p3'), failed('p4')]);
  await look(NOW + 10 * 60e3);
  ok(mac.length === 0, 'a fourth post with the same cause is no new message');

  // --- the clock: 1 day, 7 days, silence
  await look(NOW + DAY - 1); ok(mac.length === 0, 'nothing before a day has passed');
  await look(NOW + DAY); ok(mac.length === 1 && /Still open/.test(mac[0]), 'a reminder after 1 day');
  await look(NOW + 2 * DAY); ok(mac.length === 0, 'quiet in between');
  await look(NOW + 7 * DAY); ok(mac.length === 1, 'a reminder after 7 days');
  await look(NOW + 30 * DAY); ok(mac.length === 0 && M.messagesStatus().causes[0].nextAt === null, 'then silence');

  // --- repaired: no message, and the same cause within the hour is not new
  fresh(); await look(NOW);
  setPosts('one', []); await look(NOW + 60e3);
  ok(mac.length === 0 && M.messagesStatus().causes.length === 0, 'repaired sends nothing and leaves the list');
  setPosts('one', [failed('p1')]); await look(NOW + 30 * 60e3);
  ok(mac.length === 0, 'back within the hour is the same cause');
  setPosts('one', []); await look(NOW + 60 * 60e3); await look(NOW + 121 * 60e3);
  setPosts('one', [failed('p1')]); await look(NOW + 122 * 60e3);
  ok(mac.length === 1, 'back later is told again');

  // --- no more reminders
  const key = M.messagesStatus().causes[0].key;
  ok(M.muteCause({ key }).ok && M.messagesStatus().causes[0].nextAt === null, '"No more reminders" for this cause');
  await look(NOW + 3 * DAY); ok(mac.length === 0, 'and none comes');
  ok(M.muteCause({ key: '__proto__' }).code === 'invalid_input', 'an unknown cause is refused');

  // --- still trying, not approved, stopped, not final
  fresh();
  setPosts('one', [failed('a', { publishHold: undefined, publishRetry: { at: iso(NOW), count: 1 } }), failed('b', { approval: 'draft' })]);
  await look(NOW); ok(mac.length === 0, 'silent while pendpost still tries, and for a post nobody approved');
  setPosts('one', [failed('a')]);
  setState('one', { scheduler: { enabled: false } });
  const stopped = await look(NOW);
  ok(stopped.causes === 0 && mac.length === 0, 'a stopped project sends nothing');
  setState('one', { scheduler: { enabled: true } });

  // --- the Mac slept: the message comes at the first look after waking and says since when
  fresh();
  setPosts('one', [failed('a')]);
  await look(NOW + 8 * HOUR);
  ok(mac.length === 1 && /Since \d+ \w+/.test(mac[0]), 'after a night asleep it is told once, with the time it began');

  // --- two causes at once: one message, two lines
  fresh();
  setPosts('one', [failed('a'), failed('m', { platforms: ['x'], attempts: [{ ts: iso(NOW - HOUR), platform: 'x', ok: false, errorCode: 'media_missing', errorMessage: 'media file missing' }], publishHold: { at: iso(NOW - HOUR), code: 'media_missing', message: 'media file missing' } })]);
  await look(NOW);
  ok(mac.length === 1 && mac[0].split('\n').length === 2, 'two causes are one message with two lines');

  // --- one login in two projects
  fresh();
  setPosts('one', [failed('a')]); setPosts('two', []);
  setEnv('two', { LINKEDIN_ACCESS_TOKEN: SECRET.token, LINKEDIN_REFRESH_TOKEN: 'r' });
  await look(NOW);
  ok(mac.length === 1 && mac[0].startsWith('Alpenrad and Backstube. 1 post did'), `a login that two projects use is one line with both names (${mac[0]})`);
  setPosts('two', [failed('b')]); await look(NOW + 60e3);
  ok(mac.length === 0, 'the second project failing on the same login is no news');
  ok(M.muteCause({ key: 'two|linkedin|failure.expired' }).causes.every((c) => c.muted), 'no more reminders counts for both projects of that login');
  await look(NOW + 2 * DAY); ok(mac.length === 0, 'and none comes from the other one');
  clean(fs.readFileSync(ledgerFile, 'utf8'), 'ledger');

  // --- a plan that cannot be read is not "repaired"
  fs.writeFileSync(path.join(root('one'), 'data', 'plans', 'active-plans.json'), '{');
  await look(NOW + 2 * 60e3); await look(NOW + 3 * HOUR);
  setPosts('one', [failed('a')]); await look(NOW + 3 * HOUR + 1);
  ok(mac.length === 0, 'an unreadable plan keeps what was told');

  // --- login dates
  fresh(); setEnv('two', {}); setPosts('two', []);
  const ends = NOW + 20 * DAY;
  setEnv('one', { LINKEDIN_ACCESS_TOKEN: SECRET.token, LINKEDIN_TOKEN_EXPIRES_AT: String(ends) });
  setPosts('one', [planned('late', ends + DAY), planned('early', NOW + DAY), planned('other', ends + DAY, 'x')]);
  const told = [];
  for (let d = 0; d <= 21; d += 0.25) { await look(NOW + d * DAY); if (mac.length) told.push([20 - d, mac[0]]); }
  ok(JSON.stringify(told.map((x) => x[0])) === '[14,5,1,0]', `14, 5 and 1 days before, and when it is over (${told.map((x) => x[0])})`);
  ok(/runs out on/.test(told[0][1]) && /1 planned post comes after that/.test(told[0][1]) && /has run out/.test(told[3][1]), 'it names the day and the posts behind it');
  fresh(); setEnv('one', { LINKEDIN_ACCESS_TOKEN: SECRET.token, LINKEDIN_REFRESH_TOKEN: 'r', LINKEDIN_TOKEN_EXPIRES_AT: String(NOW + DAY) }); setPosts('one', []);
  await look(NOW); ok(mac.length === 0, 'a login that renews itself is no message');
  setState('one', { activity: [{ ts: iso(NOW - HOUR), action: 'token-refresh', platform: 'linkedin', ok: false, errorCode: 'token_refresh_failed', errorMessage: SECRET.raw }] });
  await look(NOW); ok(mac.length === 1 && /could not renew/.test(mac[0]), 'a renewal that failed is one');
  clean(mac, 'renewal'); setState('one', { activity: [] });

  // --- Telegram: search, confirm, send, fail, send again
  fresh(); setPosts('one', [failed('a')]);
  setEnv('one', { LINKEDIN_ACCESS_TOKEN: SECRET.token, TELEGRAM_BOT_TOKEN: SECRET.bot });
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); return { json: async () => ({ ok: true, result: /getMe/.test(url) ? { username: 'demo_bot' } : [
    { update_id: 1, message: { chat: { id: Number(SECRET.chat), type: 'private', first_name: 'Nora', last_name: 'Keller' } } },
    { update_id: 2, message: { chat: { id: -100, type: 'supergroup', title: 'Group' } } }] }) }; };
  const found = await M.findTelegramChats({ fetchImpl });
  ok(found.ok && found.chats.length === 1 && found.chats[0].name === 'Nora Keller', 'only private chats are offered, by name');
  ok(!urls.some((u) => /offset/.test(u)), 'the search marks nothing as read');
  clean(found, 'chat search');
  ok(M.messageSettings().telegram === false, 'finding a chat stores nothing');
  ok(M.confirmTelegramChat({ ref: 'x' }).code === 'invalid_input', 'an invented reference is refused');
  const conf = M.confirmTelegramChat({ ref: found.chats[0].ref });
  ok(conf.ok && conf.telegram.connected && conf.telegram.name === 'Nora Keller' && conf.settings.telegram, 'confirmed: stored and on');
  clean(conf, 'status after connecting');
  ok(withClient(root('one'), () => getPosting().notify.telegramChatId) === SECRET.chat, 'the chat lives in its project');
  const bad = await M.findTelegramChats({ fetchImpl: async (u) => { throw new Error(`failed ${u}`); } });
  ok(bad.code === 'engine_failure', 'a bot that does not answer is an error'); clean(bad, 'bot error');

  tgAnswer = { ok: false, code: 'send_failed', message: `Forbidden: bot was blocked by the user ${SECRET.raw}` };
  await look(NOW);
  ok(mac.length === 1 && tg.length === 1 && /Open pendpost on your/.test(tg[0]) && !/http/.test(tg[0]), 'both places get it, Telegram without a link');
  let st = M.messagesStatus();
  ok(st.telegram.last.ok === false && st.telegram.last.code === 'blocked' && st.telegram.unsent && st.mac.last.ok, 'one place failing does not hide it, nor stop the other');
  clean([st, fs.readFileSync(ledgerFile, 'utf8')], 'failed Telegram');
  await look(NOW + 60e3); ok(mac.length === 0 && tg.length === 0, 'what arrived in one place is not repeated');
  tgAnswer = { ok: true };
  const again = await M.resendTelegram({ send: async (b) => { tg.push(b); return tgAnswer; } });
  ok(again.places.telegram.ok && tg.length === 1 && !M.messagesStatus().telegram.unsent, 'send again delivers the same text once');
  ok((await M.resendTelegram({})).code === 'invalid_input', 'and only once');

  // --- Telegram only, and the answer is lost every time: no new message every few minutes
  fresh(); let tries = 0; tgAnswer = { ok: false, code: 'send_failed', message: 'timeout' };
  M.setMessageSettings({ mac: false });
  for (let i = 0; i < 24 * 12; i += 1) { await look(NOW + i * 5 * 60e3); tries += tg.length; }
  ok(tries <= 5, `an answer that never comes is not hammered (${tries} tries in a day)`);
  tgAnswer = { ok: true }; M.setMessageSettings({ mac: true });

  // --- a cause that comes and goes all day
  fresh(); let flaps = 0;
  for (let i = 0; i < 20; i += 1) { setPosts('one', [failed('p1')]); await look(NOW + i * 70 * 60e3); flaps += mac.length; setPosts('one', []); await look(NOW + i * 70 * 60e3 + 60e3); await look(NOW + i * 70 * 60e3 + 62 * 60e3); }
  ok(flaps <= 4, `a cause that comes and goes is told a few times, not every hour (${flaps})`);

  // --- a damaged line in the ledger, a clock that was wrong
  fresh(); setPosts('one', [failed('p1')]);
  json(ledgerFile, { entries: { broken: null, other: 5 }, again: [] });
  await look(NOW); ok(mac.length === 1, 'a damaged line does not silence the rest');
  await look(NOW + 900 * DAY); setPosts('one', []); await look(NOW + 900 * DAY + 60e3);
  await look(NOW + 2 * DAY); await look(NOW + 2 * DAY + 61 * 60e3); setPosts('one', [failed('p1')]); await look(NOW + 2 * DAY + 62 * 60e3);
  ok(mac.length === 1, 'after a wrong date a cause that returns is told');

  // --- what the owner does while a message is on its way stands
  fresh(); let sendingKey = null;
  await look(NOW, { notify: () => { sendingKey = Object.keys(JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).entries)[0]; M.muteCause({ key: sendingKey }); } });
  ok(JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).entries[sendingKey].muted === true, '"No more reminders" pressed meanwhile is kept');
  fresh(); await look(NOW, { notify: () => { M.setMessageSettings({ failures: false }); } });
  ok(!Object.keys(JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).entries).length, 'and so is switching the messages off');
  M.setMessageSettings({ failures: true });

  // --- very many causes are counted, not cut off
  fresh();
  const lanes = ['linkedin', 'x', 'instagram', 'facebook', 'youtube', 'mastodon', 'nostr', 'telegram', 'discord', 'reddit', 'pinterest', 'tiktok', 'bluesky', 'gbp', 'ghost'];
  setPosts('one', lanes.map((l, i) => failed(`q${i}`, { platforms: [l], attempts: [{ ts: iso(NOW - HOUR), platform: l, ok: false, errorCode: 'media_missing', errorMessage: 'media file missing' }], publishHold: { at: iso(NOW - HOUR), code: 'media_missing', message: 'media file missing' } })));
  await look(NOW);
  ok(mac[0].split('\n').length === 12 && /And \d+ more/.test(mac[0]), 'the twelfth line says how many more there are');
  setPosts('one', [failed('p1')]);

  // --- nowhere arrived: told on the next look
  fresh(); M.setMessageSettings({ mac: false }); tgAnswer = { ok: false, code: 'send_failed', message: 'x' };
  await look(NOW); tgAnswer = { ok: true }; await look(NOW + 60e3);
  ok(tg.length === 1 && mac.length === 0, 'a message that arrived nowhere is tried again at the next look');

  // --- off means off and forgotten
  M.setMessageSettings({ failures: false }); await look(NOW + 2 * DAY); ok(tg.length === 0, 'off is off');
  const seen = await M.messagesOverview(NOW + 2 * DAY);
  ok(seen.causes.length >= 1 && seen.causes.every((c) => c.toldAt === null && c.nextAt === null) && seen.settings.failures === false, 'the Studio still sees every cause while messages are off, and that nobody was told');
  clean(seen, 'overview');
  M.setMessageSettings({ failures: true }); await look(NOW + 2 * DAY); ok(tg.length === 1, 'on again tells once what is still broken');
  const heard = (await M.messagesOverview(NOW + 2 * DAY)).causes.find((c) => c.toldAt);
  ok(heard && heard.places.includes('telegram') && heard.nextAt && heard.muted === false, 'and then when, where and when next');

  // --- the daily summary and approvals obey their switches; a project with its own digest off stays off
  const N = await import('../lib/notify.mjs');
  M.setMessageSettings({ daily: false, approvals: false });
  ok(N.flushDigestBatch([{ line: 'x' }]).delivered === false, 'the daily summary has a switch');
  const appr = []; N.approvalTick({ execImpl: (_t, b) => appr.push(b) });
  setPosts('two', [{ ...planned('w', NOW + DAY), approval: 'draft' }]); N.approvalTick({ execImpl: (_t, b) => appr.push(b) });
  ok(appr.length === 0, 'posts that wait for approval have a switch');

  // --- German
    const setLoc = withClient(root('one'), () => setConfig({ ifRev: getConfig().rev, actor: 'owner', [CONFIG_OWNER_ACTION]: true, set: { posting: { locale: 'de-CH' } } }));
  ok(setLoc.ok, 'language set'); fresh(); await look(NOW);
  ok(/Beitrag ging auf LinkedIn nicht raus/.test(tg[0]) && !/ß/.test(tg[0]), `in the language of the open project (${tg[0]})`);
  console.log(`\n${pass} passed`);
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
