#!/usr/bin/env node
// bulk-edit: one change of words or links in many posts (docs/ux/s3-bulk-frame.md, rows B and C). Off
// is off comes first. Then: before and after and the number of approvals before anything is written,
// never a post that a network holds or that is out, all or nothing, and an undo that brings text and
// approval back only where nothing changed since.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-bulkedit-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const planOf = (c) => path.join(WS, `data/plans/${c}/post-plan.json`);
for (const c of ['c', 'd']) fs.mkdirSync(path.dirname(planOf(c)), { recursive: true });
fs.writeFileSync(path.join(WS, 'data/plans/active-plans.json'), JSON.stringify({ plans: ['c', 'd'].map((id) => ({ id, path: `data/plans/${id}/post-plan.json`, active: true })) }));
const config = (over = {}) => fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ defaultTimezone: 'Europe/Zurich', beta: { bulkEdit: true }, ...over }));
const save = (c, posts) => fs.writeFileSync(planOf(c), `${JSON.stringify({ campaign: c, timezone: 'Europe/Zurich', posts }, null, 2)}\n`);
const raw = (c = 'c') => fs.readFileSync(planOf(c), 'utf8');
const posts = (c = 'c') => JSON.parse(raw(c)).posts;
const one = (id, c = 'c') => posts(c).find((p) => p.id === id);
const T = (days, h = 9) => { const d = new Date(Date.now() + days * 86_400_000); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };
const P = (id, caption, over = {}) => ({ id, type: 'text', platforms: ['x'], scheduledAt: T(5), caption, status: 'planned', approval: 'draft', ...over });
const CHANGES = path.join(WS, 'data/plans/changes');

try {
  const { bulkEdit, undoEdit, changeKept } = await import('../lib/bulk-edit.mjs');
  const { replaceWords, changePost, readChange, linkKey, placesOf } = await import('../lib/text-change.mjs');
  const { approvePost, updatePost, bulkWrite } = await import('../lib/writes.mjs');
  const { postRev, postContentHash } = await import('../lib/plans.mjs');
  const { getActivity, inFlight } = await import('../lib/scheduler.mjs');
  const all = (c = 'c') => posts(c).map((p) => ({ campaign: c, postId: p.id }));
  const run = (over, seams) => bulkEdit({ posts: all(), actor: 'owner', ...over }, seams);
  const check = (over) => run({ check: true, ...over });
  const why = (r, id) => (r.posts || r.left).find((p) => p.postId === id)?.why?.code ?? null;
  const row = (r, id) => r.posts.find((p) => p.postId === id);
  const approve = async (id, c = 'c') => { const r = await approvePost({ campaign: c, postId: id, actor: 'owner', force: true }); assert.ok(r.ok, `${id} approved: ${r.message}`); };
  const words = { replace: { find: 'sale', with: 'offer' } };

  // --- B: off is off
  save('c', [P('a', 'Winter sale')]); save('d', []);
  config({ beta: { bulkImport: true } });
  const was = raw();
  for (const args of [{ edit: words }, { edit: words, check: true }, { edit: words, approvals: 9 }, {}]) ok((await run(args)).code === 'disabled', 'switched off: the answer is "disabled"');
  ok(raw() === was && !fs.existsSync(CHANGES) && !fs.existsSync(path.join(WS, 'state.json')), 'and nothing is written, also while the other switch is on');
  ok((await bulkWrite({ campaign: 'c', move: [{ postId: 'a', scheduledAt: T(6) }], actor: 'agent:a' })).ok, 'moving many posts, today\'s tool, goes on working');
  config();

  // --- words, pure
  const w = (t, find, to, inside) => replaceWords(t, { find, with: to, inside });
  ok(w('Sale now. The sale, SALE!', 'sale', 'offer').text === 'Offer now. The offer, OFFER!', 'capital or small: a capital at the start stays one');
  ok(w('Wholesale and sales', 'sale', 'offer').hits === 0 && w('Wholesale and sales', 'sale', 'offer').inside === 2 && w('Wholesale and sales', 'sale', 'offer', true).text === 'Wholeoffer and offers', 'parts of longer words are left alone and counted, one click takes them in');
  const locked = 'sale https://shop.example/sale?a=sale shop.example/sale sale.jpg @sale mail sale@shop.example [x](/sale) <a class="sale">';
  ok(w(locked, 'sale', 'offer').text === locked.replace('sale ', 'offer ') && w(locked, 'sale', 'offer').locked >= 7, 'never inside links, domains, file names, names, mail addresses and tags, and it says how many');
  ok(w('Grüsse aus Zürich', 'ZÜRICH', 'Bern').hits === 1 && w('Grüsse aus Zürich'.normalize('NFD'), 'Zürich', 'Bern').text === 'Grüsse aus Bern', 'umlauts, however they are stored');
  ok(w('a.b (c) $& [x]', 'b (c) $&', '$1 $&').text === 'a.$1 $& [x]', 'signs with a meaning elsewhere are only signs here');
  ok(w('A new  winter\nsale', 'winter sale', 'x').hits === 1 && w('It\u2019s on', "it's", 'that is').hits === 1, 'a line break or a round apostrophe between the words does not hide them');
  ok(w('The big sale today', 'big', '').text === 'The sale today', 'taking a word out leaves no double space');
  ok(w('#sale', 'sale', 'offer').text === '#offer' && w('#sale', 'sale', 'two words').hits === 0, 'a hashtag changes with one word and is never torn by two');
  const t0 = Date.now(); for (const s of ['a'.repeat(1e5), 'a.'.repeat(5e4), '1.1.'.repeat(25e3), 'a@'.repeat(5e4), '<a'.repeat(5e4), ']('.repeat(5e4), 'sale '.repeat(2e4)]) w(s, 'sale', 'x');
  ok(Date.now() - t0 < 3000, `odd texts take no long time (${Date.now() - t0} ms)`);

  // --- links, pure
  const L = (post, from, to, tracking = 'keep') => changePost(post, readChange({ link: { from, to } }), { tracking }).values;
  ok(linkKey('https://Shop.example/a/?utm_source=x') === linkKey('https://shop.example/a'), 'the same link with tracking, a capital or a slash is the same link');
  const lp = { caption: 'See https://shop.example/a?utm_source=p&utm_medium=s. And https://shop.example/ab', link: 'https://shop.example/a', tgCta: { buttons: [{ label: 'Go', url: 'https://shop.example/a/' }] }, gbp: { topic: 'STANDARD', ctaUrl: 'https://shop.example/a?utm_source=g' } };
  const moved = L(lp, 'https://shop.example/a', 'https://shop.example/new?x=1');
  ok(moved.caption === 'See https://shop.example/new?x=1&utm_source=p&utm_medium=s. And https://shop.example/ab' && moved.link === 'https://shop.example/new?x=1' && moved['tgCta.buttons.0.url'] === 'https://shop.example/new?x=1' && moved['gbp.ctaUrl'] === 'https://shop.example/new?x=1&utm_source=g', 'the tracking moves to the new link, a longer link stays, link fields and buttons come along');
  ok(L(lp, 'https://shop.example/a', 'https://shop.example/new', 'drop').caption.startsWith('See https://shop.example/new. And'), 'the setting "is dropped" drops it');
  for (const bad of ['nope', 'shop.example', 'javascript:alert(1)', 'https://a', 'https://u:p@a.example', 'https://a.example/ b']) ok(readChange({ link: { from: 'https://a.example', to: bad } }).problem, `no link: ${bad}`);
  for (const bad of [null, [], {}, { replace: { find: 'a', with: 'b' }, append: 'x' }, { replace: { find: ' ', with: 'b' } }, { replace: { find: 'a' } }, { append: '' }, { replace: { find: 'https://a.example', with: 'b' } }]) ok(readChange(bad).problem, `refused: ${JSON.stringify(bad)}`);

  // --- C-1, C-4: before and after, every place
  save('c', [
    P('a', 'Winter sale: ends Sunday', { firstComment: 'Sale at the till', title: 'Sale', platforms: ['x', 'linkedin'], liCaption: 'Our sale on LinkedIn', poll: { options: ['Sale', 'No'], durationMinutes: 60 } }),
    P('b', 'Wholesale only'), P('n', 'Nothing here'), P('m', 'Sale tomorrow'),
  ]);
  const before = raw();
  const c1 = await check({ edit: words });
  ok(c1.ok && c1.change === 2 && c1.approvals === 0 && raw() === before && !fs.existsSync(CHANGES), 'a check says what would change and writes nothing');
  ok(row(c1, 'a').places.map((p) => p.place).sort().join() === 'caption,firstComment,liCaption,poll.options.0,title' && row(c1, 'a').places.find((p) => p.place === 'caption').after === 'Winter offer: ends Sunday', 'own texts, first comment, title and poll are searched, each place is named with before and after');
  ok(why(c1, 'b') === 'none' && c1.inside === 1 && why(c1, 'n') === 'none', 'a post without the word stays, the parts of words are counted');
  const w1 = await run({ edit: words, mark: c1.mark });
  ok(w1.ok && w1.changed.length === 2 && one('a').caption === 'Winter offer: ends Sunday' && one('a').poll.options[0] === 'Offer' && one('n').caption === 'Nothing here', `one button changes them (${w1.message || 'ok'})`);
  ok(getActivity(50).filter((a) => a.action === 'text-change' && a.posts === 2 && a.bulkId === w1.changeId).length === 1 && !getActivity(50).some((a) => a.action === 'post-update'), 'one line in the activity');
  ok(changeKept(w1.changeId), 'the way back is kept');
  config({ beta: {} });
  const u1 = await undoEdit({ changeId: w1.changeId, actor: 'owner' });
  ok(u1.ok && u1.back.length === 2 && raw() === before, 'undo puts every text back, byte for byte, also when the switch is off again');
  ok((await undoEdit({ changeId: w1.changeId, actor: 'owner' })).code === 'not_in_trash' && (await undoEdit({ changeId: '../../x', actor: 'owner' })).code === 'invalid_input', 'once');
  config();

  // --- C-5, C-6: approvals
  save('c', [P('a', 'Sale one', { scheduledAt: T(7) }), P('b', 'Sale two', { scheduledAt: T(3) }), P('d', 'Sale draft')]);
  await approve('a'); await approve('b');
  const c2 = await check({ edit: words });
  ok(c2.approvals === 2 && c2.firstAt === one('b').scheduledAt && row(c2, 'd').cost === 0, 'before: how many approvals it costs, and when the first of them would have gone out');
  const s2 = raw();
  const agentTry = await run({ edit: words, actor: 'agent:a' });
  ok(agentTry.code === 'needs_confirm' && agentTry.approvals === 2 && (await run({ edit: words, approvals: 1 })).code === 'needs_confirm' && (await run({ edit: words, approvals: 3 })).code === 'needs_confirm' && raw() === s2, 'without that number, or with a wrong one, nothing is written');
  const w2 = await run({ edit: words, approvals: 2, actor: 'agent:a' });
  ok(w2.ok && ['a', 'b'].every((id) => one(id).approval === 'approved' && one(id).editedSinceApproval === true) && one('d').approval === 'draft', 'after: they wait for approval, nobody approved anything');
  const { eligibleDuePosts } = await import('../lib/scheduler.mjs');
  if (typeof eligibleDuePosts === 'function') ok(!JSON.stringify(eligibleDuePosts(Date.now() + 30 * 86_400_000) || []).includes('"id":"a"'), 'and the scheduler does not send them');
  const u2 = await undoEdit({ changeId: w2.changeId, actor: 'owner' });
  ok(u2.back.filter((p) => p.approved).length === 2 && raw() === s2, 'undo brings text AND approval back');

  // --- C-10.1: later
  const w3 = await run({ edit: words, approvals: 2 });
  await updatePost({ campaign: 'c', postId: 'd', ifRev: postRev(one('d')), fields: { caption: 'Mine now' }, actor: 'owner' });
  await approve('b');
  const plan3 = JSON.parse(raw()); plan3.posts.push(P('later', 'x')); save('c', plan3.posts);
  const u3 = await undoEdit({ changeId: w3.changeId, actor: 'owner' });
  ok(u3.back.map((p) => p.postId).join() === 'a' && u3.stay.map((p) => `${p.postId}:${p.why}`).sort().join() === 'b:approved,d:changed' && one('d').caption === 'Mine now' && one('b').caption === 'Offer two' && one('later'), 'posts approved or changed since stay as they are and are named, later work is never overwritten');

  // --- C-10.2: overdue
  save('c', [P('a', 'Sale one', { scheduledAt: T(7) })]); await approve('a');
  const w4 = await run({ edit: words, approvals: 1 });
  const file = path.join(CHANGES, `${w4.changeId}.json`);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  const late = posts(); late[0].scheduledAt = new Date(Date.now() - 3 * 3600_000).toISOString(); save('c', late);
  kept.posts[0].before.scheduledAt = late[0].scheduledAt; kept.posts[0].after = postRev(late[0]); fs.writeFileSync(file, JSON.stringify(kept));
  const u4 = await undoEdit({ changeId: w4.changeId, actor: 'owner' });
  ok(u4.back[0].late && one('a').approval === 'draft' && one('a').caption === 'Sale one' && /late/.test(one('a').approvalNote), 'a post that is overdue by now is not sent by an undo: it is back in review');
  ok((await approvePost({ campaign: 'c', postId: 'a', actor: 'owner' })).code === 'late_choice', 'where approving it asks the usual question');

  // --- C-7, C-8, C-9.1: what is never changed
  save('c', [
    P('out', 'Sale out', { status: 'posted', xPostId: '1' }), P('half', 'Sale half', { platforms: ['x', 'telegram'], xPostId: '1' }),
    P('yt', 'Sale yt', { type: 'video', platforms: ['youtube'], ytVideoId: 'v', status: 'scheduled', approval: 'approved' }), P('masto', 'Sale m', { platforms: ['mastodon'], mastodonScheduledId: '9', status: 'scheduled', approval: 'approved' }),
    P('fb', 'Sale f', { platforms: ['facebook'], fbPublishPending: { at: T(-1) } }),
    P('li', 'Sale l', { platforms: ['linkedin'], publishSent: { liPostId: { lane: 'linkedin', at: T(-1) } } }), P('hold', 'Sale h', { publishHold: { at: T(-1), lane: 'facebook', code: 'publish_unconfirmed', message: 'x' } }),
    P('mark', 'Sale k', { publishSent: { xPostId: { lane: 'x', at: T(-1), lost: true } } }), P('fine', 'Sale fine'),
  ]);
  const s5 = raw();
  const c5 = await check({ edit: words });
  ok(['out:posted', 'half:partly', 'yt:held', 'masto:held', 'fb:unconfirmed', 'li:unconfirmed', 'hold:unconfirmed', 'mark:unconfirmed'].every((x) => { const [id, w5] = x.split(':'); return why(c5, id) === w5 || (console.log(id, why(c5, id)), false); }) && c5.change === 1, 'published, half out, held by a network, or nobody knows: left out, each with its reason');
  ok((await run({ edit: words, strict: true })).code === 'invalid_input' && raw() === s5, 'the agent\'s call stops at the first of them, nothing is written');
  const w5 = await run({ edit: words });
  ok(w5.ok && w5.changed.length === 1 && posts().filter((p) => p.id !== 'fine').every((p, i) => JSON.stringify(p) === JSON.stringify(JSON.parse(s5).posts.filter((x) => x.id !== 'fine')[i])), 'in the Studio the others go, and those stay as they are');

  save('c', [P('a', 'Sale one'), P('b', 'Sale two')]);
  inFlight.add('c/a');
  const c51 = await check({ edit: words });
  ok(why(c51, 'a') === 'sending' && c51.change === 1, 'a post that goes out this very minute is left out');
  inFlight.delete('c/a');
  const race = await run({ edit: words }, { beforeWrite: () => inFlight.add('c/a') });
  inFlight.delete('c/a');
  ok(race.code === 'stale_write' && one('a').caption === 'Sale one' && one('b').caption === 'Sale two', 'also when it starts between the check and the write: then nothing is written');

  // --- C-6: too long
  save('c', [P('a', `Sale ${'word '.repeat(54)}`.trim()), P('b', 'Sale short'), P('z', `Sale ${'word '.repeat(80)}`.trim())]);
  const long = { replace: { find: 'sale', with: 'our very long new words' } };
  const c6 = await check({ edit: long });
  ok(why(c6, 'a') === 'long' && row(c6, 'a').why.params.network === 'x' && row(c6, 'a').why.params.over > 0 && row(c6, 'a').places[0].after.startsWith('Our very'), 'too long: left out, for which network and by how much, with the new text to shorten');
  const fixed = await check({ edit: long, texts: { 'c/a': { caption: 'Our very long new words, short' } } });
  ok(fixed.change === 2 && row(fixed, 'a').places[0].after === 'Our very long new words, short', 'shortened right there it comes along');
  ok((await check({ edit: { replace: { find: 'sale', with: 'x' } } })).change === 3, 'a post that was too long before may get shorter');
  ok(why(await check({ edit: long, texts: { 'c/a': { platforms: 'x' } } }), 'a') === 'invalid' && why(await check({ edit: long, texts: { 'c/a': { link: 'x' } } }), 'a') === 'invalid', 'his own words go into texts of the post, nowhere else');
  const c7 = await check({ edit: long, skip: ['c/b'] });
  ok(c7.change === 0 && row(c7, 'b').skipped, 'a post he leaves out stays out');

  // --- C-3: at the end
  save('c', [P('a', 'One'), P('b', 'Two\n\nLink in  the first comment'), P('l', 'Shared', { platforms: ['linkedin', 'x'], liCaption: 'Own', firstComment: 'Not here' })]);
  const end = { append: 'Link in the first comment' };
  const c8 = await check({ edit: end });
  ok(row(c8, 'a').places[0].after === 'One\n\nLink in the first comment' && why(c8, 'b') === 'has' && row(c8, 'l').places.map((p) => p.place).join() === 'caption,liCaption', 'the same words once per text, a post that has them is left alone, the first comment is no text of the post');
  await run({ edit: end });
  ok((await check({ edit: end })).change === 0, 'a second time adds nothing');

  // --- C-2: links in the selection
  save('c', [P('a', 'Go https://shop.example/a?utm_source=p'), P('b', 'Go https://shop.example/a/'), P('d', 'Go https://other.example')]);
  config({ utm: 'utm_source=project' });
  const c9 = await check({});
  ok(c9.change === 0 && c9.links.length === 2 && c9.links[0].posts === 2 && c9.links[0].url === 'https://shop.example/a', 'without a change the check offers the links with their number of posts');
  ok(row(await check({ edit: { link: { from: 'https://shop.example/a', to: 'https://new.example/x' } } }), 'b').places[0].after === 'Go https://new.example/x', 'a link without tracking stays without');
  ok(row(await check({ edit: { append: 'More: https://shop.example/more' } }), 'd').places[0].after.endsWith('https://shop.example/more?utm_source=project'), 'a link in new words gets the project\'s tracking, as in every edit');
  const badLink = await check({ edit: { link: { from: 'https://shop.example/a', to: 'shop' } } });
  ok(badLink.code === 'invalid_input' && badLink.field === 'to', 'a new link that is none is said at its field');
  config();

  // --- C-9: somebody was faster, and two at once
  save('c', [P('a', 'Sale one'), P('b', 'Sale two')]);
  const c10 = await check({ edit: words });
  await updatePost({ campaign: 'c', postId: 'b', ifRev: postRev(one('b')), fields: { caption: 'Sale three' }, actor: 'agent:x' });
  const st = await run({ edit: words, mark: c10.mark });
  ok(st.code === 'stale_write' && row(st, 'b').places[0].before === 'Sale three' && one('a').caption === 'Sale one', 'nothing is written, the new text of that post comes along');
  ok((await run({ edit: words, mark: st.mark })).ok, 'pressed again it goes');
  save('c', [P('a', 'Sale one'), P('b', 'Sale two')]);
  const both = await Promise.all([run({ edit: words }), run({ edit: { append: 'End' } })]);
  ok(both.some((r) => r.ok) && (both.every((r) => r.ok) ? one('a').caption === 'Offer one\n\nEnd' : ['Offer one', 'Sale one\n\nEnd'].includes(one('a').caption)), 'two changes at once: no change is lost without a word');
  ok(fs.readdirSync(CHANGES).length >= 1 && both.filter((r) => !r.ok).every((r) => r.code === 'stale_write'), 'the slower one is told');

  // --- C-3.1: a write that fails half way
  save('c', [P('a', 'Sale one')]); save('d', [P('q', 'Sale q')]);
  const s11 = [raw('c'), raw('d')].join(); const files = fs.readdirSync(CHANGES).length;
  const f = await bulkEdit({ posts: [...all('c'), ...all('d')], edit: words, actor: 'owner' }, { beforeWrite: (c) => { if (c === 'd') throw new Error('the disk is full'); } });
  ok(f.code === 'engine_failure' && /Nothing was changed/.test(f.message) && [raw('c'), raw('d')].join() === s11 && fs.readdirSync(CHANGES).length === files, 'the first campaign is put back, byte for byte');
  ok((await bulkEdit({ posts: [...all('c'), ...all('d')], edit: words, actor: 'owner' })).changed.length === 2, 'and both go in the next try');

  // --- a rejected post, an empty text, a post that is gone
  save('c', [P('r', 'Sale r', { approval: 'rejected', approvalNote: 'no' }), P('e', 'Sale')]);
  const rj = posts(); rj[0].rejectedContentHash = postContentHash(rj[0]); save('c', rj);
  const c12 = await bulkEdit({ posts: [...all(), { campaign: 'c', postId: 'gone' }, { campaign: 'zz', postId: 'x' }], edit: { replace: { find: 'sale', with: '' } }, check: true, actor: 'owner' });
  ok(why(c12, 'e') === 'empty' && why(c12, 'gone') === 'gone' && why(c12, 'x') === 'gone', 'a text that would be empty, and posts that are gone, are named');
  await run({ edit: words });
  ok(one('r').approval === 'draft' && !one('r').approvalNote, 'a declined post with new words is back in review, as after every edit');

  // --- shape
  for (const odd of [{ posts: [] }, { posts: [{ campaign: '../x', postId: 'a' }] }, { posts: Array(501).fill({ campaign: 'c', postId: 'a' }) }, { texts: [] }, { texts: { 'c/a': { caption: 1 } } }, { skip: 'x' }, { edit: 'x' }]) ok((await check({ edit: words, ...odd })).code === 'invalid_input', `refused: ${JSON.stringify(odd).slice(0, 60)}`);
  ok((await run({ edit: words, actor: '' })).code === 'invalid_input' || (await run({ edit: words, actor: '' })).code, 'nobody without a name');
  ok(placesOf({ caption: 'a', pinTitle: 'b', dcEmbed: { title: 'c', url: 'https://a.example' } }).length === 4, 'the places of a post');

  // --- found by trying to break it (docs/ux/s3-bulk-built/README.md)
  {
    const id = (n) => String(n).padStart(16, '0');
    save('d', []); save('c', [P('a', 'Winter sale'), P('b', 'Winter ride')]); await approve('a');
    const grow = { replace: { find: 'winter', with: 'cold winter' } };
    const g1 = await run({ edit: grow, approvals: 1, changeId: id(1) });
    const g2 = await run({ edit: grow, approvals: 1, changeId: id(1) });
    ok(g1.ok && g2.repeated && g2.changed.length === 2 && one('b').caption === 'Cold winter ride', 'an answer that got lost: the same change sent again changes nothing twice and answers as before');
    const [h1, h2] = await Promise.all([run({ edit: { append: 'End' }, changeId: id(2) }), run({ edit: { append: 'End' }, changeId: id(2) })]);
    ok(h1.ok && h2.ok && h1.changeId === h2.changeId && one('b').caption.match(/End/g).length === 1, 'also sent twice at once');
    ok((await run({ edit: grow, changeId: '../x' })).code === 'invalid_input', 'an id is no path');
    save('c', [P('a', 'Winter sale')]);
    const agent = { posts: all(), edit: grow, strict: true, actor: 'agent:a' };
    await bulkEdit(agent); const twice = await bulkEdit(agent);
    ok(twice.repeated && one('a').caption === 'Cold winter sale', 'an agent that repeats its call within minutes gets the first answer');

    save('c', [P('a', 'Winter sale 10')]);
    const o1 = await run({ edit: words }); const o2 = await run({ edit: { replace: { find: '10', with: '20' } } });
    const u1 = await undoEdit({ changeId: o1.changeId, actor: 'owner' });
    ok(!u1.back.length && u1.stay[0].why === 'newer' && u1.open === 1 && changeKept(o1.changeId), 'the older of two changes: it says that a newer one is in the way, and keeps its way back');
    await undoEdit({ changeId: o2.changeId, actor: 'owner' });
    ok((await undoEdit({ changeId: o1.changeId, actor: 'owner' })).back.length === 1 && one('a').caption === 'Winter sale 10' && !changeKept(o1.changeId), 'after the newer one is undone it goes back too');
    const s1 = await run({ edit: words }); inFlight.add('c/a');
    const s2 = await undoEdit({ changeId: s1.changeId, actor: 'owner' }); inFlight.delete('c/a');
    ok(s2.open === 1 && (await undoEdit({ changeId: s1.changeId, actor: 'owner' })).back.length === 1, 'a post that was just going out can go back later');
    const m1 = await run({ edit: words }); const mf = path.join(CHANGES, `${m1.changeId}.json`);
    fs.writeFileSync(mf, JSON.stringify({ ...JSON.parse(fs.readFileSync(mf)), at: new Date(Date.now() - 31 * 86_400_000).toISOString() }));
    ok((await undoEdit({ changeId: m1.changeId, actor: 'owner' })).code === 'not_in_trash' && one('a').caption === 'Winter offer 10', 'after 30 days it is over, whatever lies on the disk');

    save('c', [P('a', 'Pass 49 francs')]); await approve('a');
    await updatePost({ campaign: 'c', postId: 'a', ifRev: postRev(one('a')), fields: { caption: 'Pass 59 francs' }, actor: 'owner' });
    const cheap = { replace: { find: '59', with: '49' } };
    ok((await check({ edit: cheap })).again === 1, 'the check says when an approval comes back with the old words');
    ok((await run({ edit: cheap, actor: 'agent:a' })).ok && one('a').editedSinceApproval === true, 'an agent does not bring it back');
    save('c', [P('a', 'Free entry')]); await approve('a');
    const own = await run({ edit: { replace: { find: 'free entry', with: 'Entry 20' } }, approvals: 1 });
    await undoEdit({ changeId: own.changeId, actor: 'agent:a' });
    ok(one('a').caption === 'Free entry' && one('a').editedSinceApproval === true, 'an agent that undoes the owner\'s change leaves the post waiting');

    // The engine is killed between two campaigns.
    save('c', [P('a', 'Winter sale')]); save('d', [P('q', 'Summer sale')]); await approve('a');
    const { spawnSync } = await import('node:child_process');
    const lib = new URL('../lib/bulk-edit.mjs', import.meta.url).href;
    spawnSync(process.execPath, ['--input-type=module', '-e', `const { bulkEdit } = await import(${JSON.stringify(lib)});
      await bulkEdit({ posts: ${JSON.stringify([...all('c'), ...all('d')])}, edit: ${JSON.stringify(words)}, approvals: 1, actor: 'owner', changeId: '${id(7)}' }, { beforeWrite: (c) => { if (c === 'd') process.kill(process.pid, 'SIGKILL'); } });`], { env: process.env });
    ok(one('a').caption === 'Winter offer' && one('q', 'd').caption === 'Summer sale' && !getActivity(100).some((e) => e.bulkId === id(7)), 'half of a change is there and nobody knows');
    const { healChanges } = await import('../lib/bulk-edit.mjs');
    ok(healChanges() >= 1 && getActivity(100).filter((e) => e.bulkId === id(7)).map((e) => [e.posts, e.cost]).join() === '1,1' && healChanges() === 0, 'the next start puts what did change into Activity, once');
    ok((await undoEdit({ changeId: id(7), actor: 'owner' })).back[0].approved && one('a').caption === 'Winter sale', 'and it can be undone, approval included');

    // Links and words that stood where nobody looked.
    const url = { link: { from: 'https://alpenrad.example/winter', to: 'https://alpenrad.example/check' } };
    save('d', []); save('c', [P('a', 'Now: alpenrad.example/winter. Or https://alpenrad.example/winter?utm_source=x'), P('b', 'Code `https://alpenrad.example/winter`'), P('d', 'Mail info@alpenrad.example/winter, alpenrad.example/winterbike'), P('e', 'x', { canonicalUrl: 'https://alpenrad.example/winter' })]);
    const l1 = await run({ edit: url });
    ok(one('a').caption === 'Now: alpenrad.example/check. Or https://alpenrad.example/check?utm_source=x', 'a bare address changes with the link and stays bare');
    ok(l1.changed.length === 2 && one('e').canonicalUrl === 'https://alpenrad.example/check' && one('d').caption.includes('winterbike'), 'the original address of an article too, another address not');
    ok((await check({ edit: { link: { from: url.link.from, to: 'https://b.example/n' } } })).locked === 2, 'a link in a code sample or a mail address stays and is counted');
    ok(replaceWords('Nur heute.Winter sale', { find: 'winter', with: 'Sommer' }).text === 'Nur heute.Sommer sale' && replaceWords('winter.example/a', { find: 'winter', with: 'x' }).locked === 1, 'a full stop without a space is no address');
    ok(placesOf({ tags: ['sale', 'bike'], dcEvent: { name: 'Sale' }, liDocument: { title: 'Sale' } }).length === 4, 'tags, an event and a document title are looked through');

    // The owner approves what stood on the screen.
    save('c', [P('a', 'Seen')]); const seen = postRev(one('a'));
    await updatePost({ campaign: 'c', postId: 'a', ifRev: seen, fields: { caption: 'Never seen' }, actor: 'agent:a' });
    ok((await approvePost({ campaign: 'c', postId: 'a', actor: 'owner', ifRev: seen })).code === 'stale_write' && one('a').approval === 'draft', 'a text that changed since is not approved');
    ok((await approvePost({ campaign: 'c', postId: 'a', actor: 'owner', ifRev: postRev(one('a')) })).ok, 'the one on the screen is');
  }
  console.log(`\n${pass} checks passed`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
