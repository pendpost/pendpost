#!/usr/bin/env node
// bulk-csv: posts from a table (docs/ux/s3-bulk-frame.md, rows B and T). The first thing it proves is
// that off is off. Then: every row is judged and nothing is written by a check, drafts only, never a
// post twice, never a post changed, all or nothing across campaigns, and the way back.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-import-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const planOf = (c) => path.join(WS, `data/plans/${c}/post-plan.json`);
for (const c of ['c', 'd', 'old']) fs.mkdirSync(path.dirname(planOf(c)), { recursive: true });
fs.mkdirSync(path.join(WS, 'data/media'), { recursive: true });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
fs.writeFileSync(path.join(WS, 'data/media/noon.jpg'), Buffer.from('ffd8ffe000104a464946000101', 'hex'));
fs.writeFileSync(path.join(WS, 'data/plans/active-plans.json'), JSON.stringify({ plans: [
  { id: 'c', path: 'data/plans/c/post-plan.json', active: true }, { id: 'd', path: 'data/plans/d/post-plan.json', active: true }, { id: 'old', path: 'data/plans/old/post-plan.json', active: false },
] }));
const config = (over = {}) => fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ defaultTimezone: 'Europe/Zurich', beta: { bulkImport: true }, autoApprove: { enabled: true, platforms: ['x', 'linkedin'], requireLintClean: false }, ...over }));
const save = (c, posts = [], over = {}) => fs.writeFileSync(planOf(c), JSON.stringify({ campaign: c, name: `Campaign ${c}`, timezone: 'Europe/Zurich', posts, ...over }, null, 2) + '\n');
const seed = () => { save('c'); save('d'); save('old'); };
const raw = (c = 'c') => fs.readFileSync(planOf(c), 'utf8');
const posts = (c = 'c') => JSON.parse(raw(c)).posts;
const HEAD = 'Date,Time,Network,Text,Picture,First comment';
const csv = (...rows) => [HEAD, ...rows].join('\r\n');
const Y = new Date().getUTCFullYear() + 2;

try {
  const { importPosts, undoImport, importTemplate } = await import('../lib/import-posts.mjs');
  const { getConfig, setConfig } = await import('../lib/config.mjs');
  const { readTable } = await import('../lib/table-read.mjs');
  const { updatePost, approvePost, restorePost } = await import('../lib/writes.mjs');
  const { postRev } = await import('../lib/plans.mjs');
  const { getActivity } = await import('../lib/scheduler.mjs');
  let calls = 0;
  const net = { picture: { resolve: async () => ['93.184.216.34'], get: async () => { calls += 1; return { status: 200, header: () => null, body: PNG, tooBig: false }; } } };
  const run = (over, seams = net) => importPosts({ campaign: 'c', actor: 'owner', ...over }, seams);
  const check = (over) => run({ check: true, ...over });
  const codes = (r, n, key = 'faults') => (r.rows.find((x) => x.n === n)?.[key] || []).map((f) => f.code);

  // --- B: off is off
  seed();
  config({ beta: { bulkEdit: true } });
  const before = [raw('c'), raw('d'), fs.readFileSync(path.join(WS, 'config.json'), 'utf8')].join();
  for (const args of [{ table: csv(`04.01.${Y},09:00,X,Hello,https://pictures.example/a.png,`) }, { check: true, table: csv('x') }, {}, { actor: undefined }]) {
    const r = await run(args);
    ok(r.code === 'disabled' && !r.ok, 'switched off: the answer is "disabled"');
  }
  ok(calls === 0 && [raw('c'), raw('d'), fs.readFileSync(path.join(WS, 'config.json'), 'utf8')].join() === before && !fs.existsSync(path.join(WS, 'state.json')), 'and nothing is written, nothing is fetched, also while the other switch is on');
  config({ beta: {} });
  const agentTry = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { beta: { bulkImport: true } } } });
  ok(agentTry.code === 'owner_token_required', 'nobody switches it on without the owner\'s own token, not even as "owner"');
  config();

  // --- settings
  ok(JSON.stringify(getConfig().posting.bulk) === JSON.stringify({ noTime: 'next', dayMax: 3, approved: 'take', tracking: 'keep' }), 'the settings have their defaults');
  ok(setConfig({ ifRev: getConfig().rev, actor: 'agent:a', set: { posting: { bulk: { dayMax: 5 } } } }).posting?.bulk.dayMax === 5 && getConfig().posting.bulk.noTime === 'next', 'one setting is saved, the others stay');
  for (const bad of [{ dayMax: 4 }, { noTime: 'x' }, { other: 1 }, []]) ok(setConfig({ ifRev: getConfig().rev, actor: 'agent:a', set: { posting: { bulk: bad } } }).code === 'invalid_input', `refused: ${JSON.stringify(bad)}`);
  config();

  // --- T-1, T-7.2: a clean table
  seed();
  const clean = csv(
    `04.01.${Y},12:30,"Instagram, Facebook","January light: ride at noon.\n\nNot at five.",noon.jpg,Lights are at the till.`,
    `${Y}-01-05,17:30,LinkedIn,"We say ""hello"", twice.",,`,
    `06.01.${Y},09:00,Instagram / Facebook + X,Three at once,Noon.JPG,`,
  );
  const c1 = await check({ table: clean, name: 'plan.csv' });
  ok(c1.ok && c1.counts.add === 3 && c1.counts.faults === 0 && posts().length === 0 && !fs.existsSync(path.join(WS, 'state.json')), 'a check judges all rows and writes nothing');
  ok(c1.rows[0].networks.join() === 'instagram,facebook' && c1.rows[2].networks.join() === 'instagram,facebook,x', 'several networks in one cell are split');
  ok(c1.rows[0].scheduledAt === `${Y}-01-04T11:30:00.000Z`, 'a time is read in the clock of the campaign');
  ok(c1.rows[2].pictures[0].file === 'noon.jpg', 'a picture is found by its name, whatever its capitals');
  const w1 = await run({ table: clean, mark: c1.mark });
  ok(w1.ok && w1.added.length === 3 && posts().length === 3, `the same call without check adds them (${w1.message || 'ok'})`);
  ok(posts().every((p) => p.approval === 'draft' && p.status === 'planned' && !p.approvalBy), 'as drafts, also where the auto-approval would allow more');
  const p0 = posts()[0];
  ok(p0.type === 'image' && p0.path === 'data/media/noon.jpg' && p0.caption.includes('\n\n') && p0.firstComment === 'Lights are at the till.' && posts()[1].type === 'text' && posts()[1].caption === 'We say "hello", twice.', 'with picture, line breaks, quotes and first comment');
  ok(getActivity(50).filter((a) => a.action === 'import' && a.posts === 3 && a.bulkId === w1.importId).length === 1 && getActivity(50).length === 1, 'one line in the activity, not one per post');

  // --- T-13: the same table again
  const again = await check({ table: clean });
  ok(again.counts.here === 3 && again.counts.add === 0, 'the same table twice: every post is here already');
  ok((await run({ table: clean })).code === 'invalid_input' && posts().length === 3, 'and nothing is added');
  const edited = await updatePost({ campaign: 'c', postId: posts()[1].id, ifRev: postRev(posts()[1]), fields: { caption: 'Mended by hand' }, actor: 'owner' });
  ok(edited.ok && (await check({ table: clean })).counts.here === 3, 'also when one of them was mended since');

  // --- T-21: the way back
  await approvePost({ campaign: 'c', postId: posts()[2].id, actor: 'owner', force: true });
  config({ beta: {} });
  const undo = await undoImport({ importId: w1.importId, actor: 'owner' });
  ok(undo.ok && undo.removed.length === 1 && undo.stay.map((s) => s.why).sort().join() === 'approved,changed', `undo takes the untouched draft back, the approved and the changed one stay and are named (${JSON.stringify(undo.stay?.map((s) => s.why) || undo)}), also when the switch is off again`);
  ok(posts().length === 2, 'both are still in the plan');
  config();
  ok((await restorePost({ campaign: 'c', postId: undo.removed[0].postId, actor: 'owner' })).ok && posts().length === 3, 'what was taken back lies in the trash and can be put back');
  ok((await undoImport({ importId: 'zz', actor: 'owner' })).code === 'invalid_input' && (await undoImport({ importId: '0123456789abcdef', actor: 'owner' })).code === 'not_in_trash', 'an unknown import is named');

  // --- faults, row by row
  seed();
  const bad = csv(
    `04.01.${Y},09:00,Instagramm,Typo in the network,,`, // 2
    '01.01.2020,09:00,X,Gone by,,', // 3
    `31.02.${Y},09:00,X,No such day,,`, // 4
    `next week,09:00,X,No date,,`, // 5
    ',10:00,X,Only a time,,', // 6
    `04.01.${Y},09:00,X,#NAME?,,`, // 7
    `04.01.${Y},09:00,X,,,`, // 8
    `04.01.${Y},09:00,,No network,,`, // 9
    `04.01.${Y},25:00,X,No such time,,`, // 10
    `05.01.${Y},09:00,X,The good one,,`, // 11
  );
  const f = await check({ table: bad });
  ok([[2, 'network'], [3, 'past'], [4, 'date'], [5, 'date'], [6, 'date'], [7, 'excel_error'], [8, 'no_text'], [9, 'no_network'], [10, 'date']].every(([n, c]) => codes(f, n)[0] === c), `every bad row has its reason (${f.rows.map((r) => `${r.n}:${codes(f, r.n)}`).join(' ')})`);
  ok(f.rows[0].faults[0].params.suggestion === 'instagram' && f.rows[2].faults[0].params.value === `31.02.${Y} 09:00`, 'with a suggestion, and with what stands in the cell');
  ok(f.counts.add === 1 && f.counts.faults === 9, 'one bad row does not stop the good ones');
  const fixedAll = await check({ table: bad, networks: { Instagramm: 'instagram' }, fixes: { 4: { date: `28.02.${Y}`, time: '09:00' }, 8: { text: 'Now with words' }, 9: { networks: ['mastodon'] }, 10: { date: `${Y}-01-04T10:15` } } });
  ok(fixedAll.counts.add === 6, `mended rows come in (${fixedAll.counts.add})`);
  const w2 = await run({ table: bad, skip: [] });
  ok(w2.ok && w2.added.length === 1 && w2.left.length === 9 && posts().length === 1, 'the good one goes in, the others are named');
  ok((await check({ table: bad, skip: [11] })).counts.add === 0, 'a row he leaves out stays out');

  // --- dates readable two ways
  seed();
  const two = csv(`03/04/${Y},09:00,X,One,,`, `05/05/${Y},09:00,X,Two,,`);
  const q = await check({ table: two });
  ok(q.asksOrder && codes(q, 2)[0] === 'date_order' && q.rows[0].faults[0].params.dayAt === `${Y}-04-03T07:00:00.000Z` && q.rows[0].faults[0].params.monthAt === `${Y}-03-04T08:00:00.000Z` && q.counts.add === 1, '03/04 is never guessed: the row asks, with both results. 05/05 reads one way');
  ok((await check({ table: two, order: 'month' })).rows[0].scheduledAt.startsWith(`${Y}-03-04`), 'one answer settles the table');
  const settled = await check({ table: csv(`03/04/${Y},09:00,X,One,,`, `25/04/${Y},09:00,X,Two,,`) });
  ok(settled.settledBy === 'day' && settled.rows[0].scheduledAt.startsWith(`${Y}-04-03`), 'a day above 12 in the column settles it');
  const torn = await check({ table: csv(`03/04/${Y},09:00,X,One,,`, `25/04/${Y},09:00,X,Two,,`, `04/25/${Y},09:00,X,Three,,`) });
  ok(torn.asksOrder && codes(torn, 2)[0] === 'date_order' && torn.counts.add === 2, 'two spellings that contradict each other settle nothing');

  // --- no time
  seed();
  const none = csv(',,X,No date at all,,', `12.02.${Y},,X,Only a day,,`, `12.02.${Y},,X,The same day again,,`);
  const n1 = await check({ table: none });
  ok(n1.counts.add === 2 && n1.rows[0].slot && codes(n1, 2, 'notes').includes('slot') && n1.rows[1].scheduledAt.startsWith(`${Y}-02-12`), 'a row without a time takes the next free slot, one with a day a free time on that day');
  ok(codes(n1, 4)[0] === 'no_free_time', 'a day without a free time is named, never moved to another day');
  config({ bulk: { noTime: 'out' } });
  ok(codes(await check({ table: none }), 2)[0] === 'no_time', 'the setting "stays out" keeps it out');
  config();
  await run({ table: none });
  const n2 = await check({ table: none });
  ok(n2.rows[0].state === 'here' && n2.rows[1].state === 'here', 'a second import does not add a row without a time again');

  // --- looks and notes
  seed();
  config({ bulk: { dayMax: 2 } });
  const looks = csv(
    `10.02.${Y},08:00,X,${'Long words '.repeat(40)},,`, `10.02.${Y},09:00,X,B,snow.jpg,`, `10.02.${Y},09:00,X,C,,`, `11.02.${Y},09:00,Instagram,No picture,,`,
    `11.02.${Y},09:00,Instagram,No picture,,`, `11.02.${Y},10:00,X,=HYPERLINK("http://x.example"),,`,
  );
  const l = await check({ table: looks });
  const long = l.rows[0].looks.find((x) => x.code === 'too_long');
  ok(long?.params.network === 'x' && long.params.over > 100, 'too long: for which network and by how much');
  ok(codes(l, 3, 'looks').includes('picture_missing') && l.rows[1].pictures[0].missing, 'a picture that is not there');
  ok(codes(l, 4, 'looks').includes('same_minute') && codes(l, 4, 'looks').includes('day_full'), 'two posts at one minute, and more on a day than he wants');
  ok(codes(l, 5, 'looks').includes('needs_picture') && codes(l, 5, 'notes').includes('not_connected'), 'a text for Instagram, and a network that is not connected');
  ok(l.rows[4].state === 'twice' && l.rows[4].where.row === 5, 'the same row twice in one table: the second stays out, both are named');
  ok(l.counts.add === 5, 'none of it keeps a row out');
  const w3 = await run({ table: looks });
  ok(w3.ok && posts().find((p) => p.caption.startsWith('=HYPERLINK')) && posts().find((p) => p.caption === 'B').type === 'image' && !posts().find((p) => p.caption === 'B').path, 'a cell a spreadsheet would run is text and nothing else; a post without its picture stays one that needs a picture');
  const lane = await check({ table: csv(`14.02.${Y},09:00,"LinkedIn, X",With a picture,noon.jpg,`, `15.02.${Y},09:00,Mastodon,Lost ? here,,`) });
  ok(codes(lane, 2, 'looks').includes('no_image') && lane.counts.add === 2, 'a picture for a network that takes none says so before it comes in');
  const win = await check({ data: Buffer.from(csv(`15.02.${Y},09:00,X,Grüezi ?? bis morn,,`, `16.02.${Y},09:00,X,Fährst du?,,`), 'latin1').toString('base64'), name: 'old.csv' });
  ok(codes(win, 2, 'looks').includes('emoji_lost') && !codes(win, 3, 'looks').includes('emoji_lost') && win.rows[1].text === 'Fährst du?', 'an emoji the file has lost is named, a real question mark is not');
  const free = await check({ table: csv(`10.02.2020,08:00,X,Long gone,,`), fixes: { 2: { date: 'next', time: null } } });
  ok(free.rows[0].state === 'add' && free.rows[0].slot && Date.parse(free.rows[0].scheduledAt) > Date.now(), 'the next free slot as an answer to a time that has passed');
  config();

  // --- pictures from the web
  seed(); calls = 0;
  const web = csv(`10.03.${Y},08:00,X,A,https://pictures.example/snow%20day.jpg,`, `11.03.${Y},08:00,X,B,http://pictures.example/b.png,`, `12.03.${Y},08:00,X,C,https://127.0.0.1/c.png,`, `13.03.${Y},08:00,X,D,https://localhost/c.png,`);
  const wc = await check({ table: web });
  ok(calls === 0 && codes(wc, 2, 'notes').includes('web_picture') && [3, 4, 5].every((n) => codes(wc, n, 'looks').includes('picture_missing')), 'a check fetches nothing; http and private addresses count as missing');
  const ww = await run({ table: web, mark: wc.mark });
  ok(ww.ok && calls === 1 && posts()[0].path === 'data/media/snow-day.png' && fs.existsSync(path.join(WS, 'data/media/snow-day.png')), `the picture is fetched after the button, under a clean name and by what it really is (${posts()[0]?.path})`);
  seed();
  const lost = await run({ table: csv(`10.03.${Y},08:00,X,A,https://pictures.example/a.png,`) }, { picture: { resolve: async () => ['10.0.0.5'], get: net.picture.get } });
  ok(lost.ok && !posts()[0].path && posts()[0].type === 'image' && lost.looks[0].looks[0].code === 'picture_missing' && calls === 1, 'a name that leads to a private address is never fetched; the draft comes in without it, marked');
  const { fetchPicture } = await import('../lib/web-picture.mjs');
  const hop = async (to) => fetchPicture('https://a.example/x.png', { resolve: async () => ['93.184.216.34'], get: async (u) => (u.hostname === 'a.example' ? { status: 302, header: () => to, body: '' } : { status: 200, header: () => null, body: PNG }) });
  ok(!(await hop('http://b.example/x.png')).ok && !(await hop('https://192.168.1.1/x.png')).ok && (await hop('https://b.example/x.png')).ok, 'a redirect is judged like the first address');
  ok(!(await fetchPicture('https://a.example/x.png', { resolve: async () => ['93.184.216.34'], get: async () => ({ status: 200, header: () => null, body: Buffer.from('<html>not a picture</html>') }) })).ok, 'what is no picture is refused, whatever its name');

  // --- all or nothing across campaigns, and "Your data" (T-14)
  const { tables } = await import('../lib/export.mjs');
  const T = `${Y}-05-01T09:00:00+02:00`;
  const mine = [
    { id: 'p1', type: 'text', platforms: ['x', 'linkedin'], scheduledAt: T, caption: '-10% on all lights', liCaption: 'Own words for LinkedIn', title: 'Lights', firstComment: 'First', status: 'planned', approval: 'approved' },
    { id: 'p2', type: 'text', platforms: ['x'], scheduledAt: T, caption: 'Out already', status: 'posted', approval: 'approved', xPostId: '1' },
    { id: 'p3', type: 'text', platforms: ['mastodon'], scheduledAt: `${Y}-05-02T09:00:00+02:00`, caption: 'Still here', status: 'planned', approval: 'draft' },
  ];
  const file = tables({ campaigns: [{ id: 'c', plan: { name: 'Campaign c', timezone: 'Europe/Zurich', posts: mine } }, { id: 'd', plan: { name: 'Campaign d', timezone: 'Europe/Zurich', posts: [{ ...mine[0], id: 'q1', caption: 'In the other one', liCaption: undefined }] } }, { id: 'gone', plan: { name: 'Gone', timezone: 'Europe/Zurich', posts: [{ ...mine[2], id: 'g1', caption: 'From a campaign that is gone' }] } }], activity: [] }).posts;
  seed(); save('c', [{ ...mine[2], caption: 'Still here, and changed' }]);
  const data = file.toString('base64');
  const e = await check({ data, name: 'posts.csv' });
  const byId = (id) => e.rows.find((r) => r.postId === id || r.where?.postId === id);
  ok(e.format === 'export' && e.how.encoding === 'utf-16le' && e.how.separator === '\t', '"Your data" is read: UTF-16 with tabs');
  ok(byId('p1').lines.length === 2 && byId('p1').networks.join() === 'x,linkedin' && byId('p1').text === '-10% on all lights' && byId('p1').own.linkedin === 'Own words for LinkedIn', 'the lines of one post are one post again, with its own texts, and the mark in front of -10% is gone');
  ok(e.counts.published === 1 && byId('p3').state === 'here' && byId('p3').differs === true, 'a published one stays out, one that is here stays out and is said to differ');
  ok(byId('q1').campaign === 'd' && byId('g1').campaign === 'c' && byId('g1').notes.some((n) => n.code === 'campaign'), 'each goes to its own campaign, or to the chosen one when that is gone');
  const was = [raw('c'), raw('d')].join();
  const broke = await run({ data, name: 'posts.csv' }, { ...net, beforeWrite: (c) => { if (c === 'd') throw new Error('the disk is full'); } });
  ok(!broke.ok && /Nothing was added/.test(broke.message) && [raw('c'), raw('d')].join() === was, 'a write that fails in the second campaign takes the first one back, byte for byte');
  const good = await run({ data, name: 'posts.csv' });
  ok(good.ok && posts('c').length === 3 && posts('d').length === 1 && posts('c').every((p) => p.approval === 'draft'), `the same file then comes in, approved in the table or not (${good.message || 'ok'})`);
  ok(posts('c').find((p) => p.id === 'p3').caption === 'Still here, and changed', 'and the post that was here is as it was');
  ok((await check({ data, name: 'posts.csv' })).counts.add === 0, 'a second time adds nothing');

  // --- what was seen is what goes in
  seed();
  const small = csv(`10.04.${Y},08:00,X,Seen,,`, ',,X,Next free,,');
  const seen = await check({ table: small });
  save('c', [{ id: 'z', type: 'text', platforms: ['x'], scheduledAt: seen.rows[1].scheduledAt, caption: 'Quicker', status: 'planned', approval: 'draft' }]);
  const stale = await run({ table: small, mark: seen.mark });
  ok(stale.code === 'stale_write' && posts().length === 1 && stale.mark && stale.mark !== seen.mark, 'if the plan changed since the check nothing is written, and the new answer comes along');
  ok((await run({ table: small, mark: stale.mark })).ok, 'with the new answer it goes in');

  // --- two at the same time
  seed();
  const both = await Promise.all([run({ table: small }), run({ table: small })]);
  ok(both.filter((r) => r.ok).length === 1 && posts().length === 2, 'the same table sent twice at once goes in once');

  // --- shape, limits, sources
  seed();
  ok((await check({ table: 'When,Where,Words\n1,2,3' })).missing?.join() === 'date,network,text', 'other columns: nothing is read, and the missing ones are named');
  const extra = await check({ table: `Datum;Netzwerk;Text;Freigabe\n04.01.${Y} 09:00;X;Hallo;approved` });
  ok(extra.counts.add === 1 && extra.unused.join() === 'Freigabe' && extra.how.separator === ';', 'German names and semicolons; a column that is not used is named, and "approved" in it does nothing');
  const reason = async (over) => (await check(over)).reason;
  ok(await reason({ table: HEAD }) === 'empty' && await reason({ table: '' }) === 'empty', 'an empty table');
  ok(await reason({ table: csv(...Array.from({ length: 501 }, (_, i) => `04.01.${Y},09:00,X,Row ${i},,`)) }) === 'too_many_rows', 'more than 500 rows: none is read');
  ok(await reason({ data: PNG.toString('base64'), name: 'plan.numbers' }) === 'numbers' && await reason({ data: PNG.toString('base64') }) === 'unreadable', 'a Numbers file, and a picture');
  ok(await reason({}) === 'source' && await reason({ table: 'x', rows: [] }) === 'source', 'exactly one source');
  const big = csv(...Array.from({ length: 500 }, (_, i) => `${String(1 + (i % 28)).padStart(2, '0')}.${String(1 + (i % 12)).padStart(2, '0')}.${Y},${String(6 + (i % 16)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')},X,Row ${i},,`));
  const t0 = Date.now();
  ok((await check({ table: big })).counts.add === 500, `500 rows are judged (${Date.now() - t0} ms)`);

  // --- T-22: an agent
  const rows = [{ date: `${Y}-06-01`, time: '09:00', network: ['x', 'linkedin'], text: 'From an agent' }, { date: 'x', network: 'x', text: 'Bad' }];
  const a = await run({ rows, actor: 'agent:claude' });
  ok(a.ok && a.added.length === 1 && a.left[0].n === 2 && posts()[0].createdBy === 'agent:claude' && posts()[0].approval === 'draft', 'an agent hands over rows and gets every fault with its row number; drafts only');
  ok((await approvePost({ campaign: 'c', postId: posts()[0].id, actor: 'agent:claude' })).ok !== true, 'and cannot approve them');
  ok(await reason({ rows: [{ date: '1', approval: 'approved' }] }) === 'columns', 'a field that is none of the six is refused');
  const outside = path.join(os.tmpdir(), `outside-${process.pid}.csv`);
  fs.writeFileSync(outside, clean); fs.writeFileSync(path.join(WS, 'list.csv'), clean); fs.writeFileSync(path.join(WS, '.env'), 'X=1');
  fs.symlinkSync(outside, path.join(WS, 'link.csv')); fs.mkdirSync(path.join(WS, '.hidden')); fs.writeFileSync(path.join(WS, '.hidden/a.csv'), clean);
  for (const p of [outside, '../x.csv', 'link.csv', '.env', '.hidden/a.csv', '/etc/passwd', 'config.json']) ok(await reason({ file: p }) === 'file', `an agent cannot name ${path.basename(p)}`);
  ok((await check({ file: 'list.csv' })).counts.add === 3, 'a table in the project\'s folder is read');
  fs.rmSync(outside);
  ok((await run({ campaign: 'old', table: clean })).code === 'campaign_archived' && (await run({ campaign: 'nope', table: clean })).code === 'unknown_campaign', 'an archived or unknown campaign is refused');
  for (const odd of [{ order: 'x' }, { networks: [] }, { fixes: { 2: { approval: 'approved' } } }, { fixes: { 2: { networks: 'x' } } }, { skip: 'x' }]) ok((await check({ table: clean, ...odd })).code === 'invalid_input', `refused: ${JSON.stringify(odd)}`);
  ok((await check({ table: clean, fixes: { 2: { networks: ['__proto__', 'nope'] } } })).rows[0].faults[0].code === 'no_network', 'an invented network is no network');

  // --- the template reads itself
  for (const lang of ['en', 'de-CH']) {
    const tpl = importTemplate(lang);
    const t = await check({ data: tpl.bytes.toString('base64'), name: tpl.name });
    ok(t.counts?.add === 1 && t.how.kind === 'xlsx' && readTable(tpl.bytes).ok, `the template (${tpl.name}) is a table pendpost reads`);
  }

  // --- found by trying to break it (docs/ux/s3-bulk-built/README.md)
  {
    seed();
    const mend = csv(`${Y - 5}-01-05,09:00,X,Old date,,`, `${Y}-03-15,09:00,X,Good one,,`, `${Y}-03-16,,X,Stays out,,`);
    const ask = { table: mend, fixes: { 2: { date: 'next' } }, skip: [4], importId: 'ab'.repeat(8) };
    const q1 = await run(ask); const q2 = await run(ask);
    ok(q1.added.length === 2 && q2.repeated && q2.added.map((a) => a.postId).join() === q1.added.map((a) => a.postId).join() && q2.counts.add === 2 && q2.counts.skipped === 1, 'an answer that got lost: the same import sent again says what came in and adds nothing');
    const q3 = await check({ ...ask, importId: undefined });
    ok(q3.counts.here === 2 && q3.counts.add === 0, 'a row mended with "next free slot" is known when it is looked at again');
    const both = await Promise.all([run({ table: csv(`${Y}-05-15,09:00,X,At once,,`), importId: 'cd'.repeat(8) }), run({ table: csv(`${Y}-05-15,09:00,X,At once,,`), importId: 'cd'.repeat(8) })]);
    ok(both.every((r) => r.ok && r.added.length === 1) && both[0].importId === both[1].importId, 'also sent twice at once');
    const t0 = Date.now();
    const slow = await check({ table: csv(`${Y}-05-15,09:00,${':'.repeat(100_000)}x,a,,`, `${'1 '.repeat(50_000)}x,,X,b,,`, `${Y}-05-15,09:00,X,c,a${' '.repeat(100_000)}b,`) });
    ok(slow.rows[0].faults[0].code === 'network' && slow.rows[1].faults[0].code === 'date' && Date.now() - t0 < 1500, 'cells made to hold up the engine are read in a moment');
    let turns = 0; const tick = setInterval(() => { turns += 1; }, 5);
    await check({ table: csv(...Array.from({ length: 200 }, (_, i) => `${Y}-05-15,09:00,X,${i} ${'word '.repeat(1500)},,`)) });
    clearInterval(tick);
    ok(turns > 3, 'a long table lets publishing have its turn');
    ok((await check({ table: csv(`${Y}-05-15,09:00,X,${'a'.repeat(100_001)},,`) })).rows[0].faults[0].code === 'invalid', 'a text no network takes stays out');
    ok((await check({ rows: [{ date: `${Y}-05-15`, time: '09:00', network: 'x', text: 'a\u0000b' }] })).rows[0].text === 'ab', 'signs nobody can see fall away');
    const night = (await check({ table: csv(`28.03.2027,02:30,X,Night,,`) })).rows[0];
    ok(night.notes.some((n) => n.code === 'clock') || night.faults.length, 'the hour that does not exist is named');
  }
  console.log(`\n${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
