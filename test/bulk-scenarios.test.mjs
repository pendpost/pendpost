#!/usr/bin/env node
// Many posts at once, on the mock scenarios the Studio is looked at with (docs/ux/s3-bulk-frame.md,
// column "Scenario"): every one starts, and the running server answers what the story says. The
// fixtures live in the workshop folder .claude/, which is not in every copy of this repository.
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../.claude/ui-tests/fixtures/bulk-scenarios.cjs');
if (!fs.existsSync(file)) { console.log('bulk-scenarios: skipped, no .claude/ui-tests in this copy'); process.exit(0); }
const { SCENARIOS, boot } = createRequire(import.meta.url)(file);
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
let port = 8210 + (process.pid % 300);

// As the Studio does it: with its token, because a typed "owner" alone counts as an agent.
const call = (s) => async (route, body) => {
  s.token ||= (await (await fetch(`${s.base}/api/session`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()).token;
  const r = await fetch(`${s.base}${route}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pendpost-Studio-Token': s.token }, body: JSON.stringify({ actor: 'owner', ...body }) } : {});
  return r.json();
};
const read = (s) => ({ campaign: 'winter', name: path.basename(s.table), data: fs.readFileSync(s.table).toString('base64') });
const plan = (s, client = 'alpenrad', c = 'winter') => JSON.parse(fs.readFileSync(path.join(s.ws, `data/clients/${client}/data/plans/${c}/post-plan.json`), 'utf8')).posts;
const n = (r) => [r.counts.add, r.counts.faults, r.counts.looks, r.counts.here + r.counts.published + r.counts.twice];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const change = async (post, edit, ids) => {
  const ask = { posts: ids.map((postId) => ({ campaign: 'winter', postId })), edit };
  const seen = await post('/api/bulk-edit', { ...ask, check: true });
  return { ask, seen, write: () => post('/api/bulk-edit', { ...ask, approvals: seen.approvals, mark: seen.mark }) };
};
const SEL = ['p01', 'p02', 'p03', 'p04', 'p05', 'p06', 'p08', 'p09', 'p11', 'p12', 'p13', 'p15'];
const LINK = { link: { from: 'https://alpenrad.example/winter', to: 'https://alpenrad.example/check' } };

const STORY = {
  async 'imp-clean'(s, post) {
    const r = await post('/api/import', { ...read(s), check: true });
    ok(same(n(r), [12, 0, 0, 0]) && r.rows.some((x) => x.networks.length > 1), 'T-1, T-7.2: twelve clean rows, several networks in one cell');
    const before = plan(s).length;
    const w = await post('/api/import', { ...read(s), mark: r.mark });
    ok(w.added.length === 12 && plan(s).slice(before).every((p) => p.approval === 'draft'), 'T-1: twelve drafts');
    const u = await post('/api/import/undo', { importId: w.importId });
    ok(u.removed.length === 12 && plan(s).length === before, 'T-21: all of them taken back');
  },
  async 'imp-350'(s, post) {
    const r = await post('/api/import', { ...read(s), check: true });
    ok(same(n(r), [344, 5, 3, 1]), `T-2, T-3: 350 rows, 344 can go in, 5 need him, 3 are worth a look (${n(r)})`);
  },
  async 'imp-cols'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(r.code === 'missing_columns' || /column/.test(JSON.stringify(r)), 'T-11.1: other columns are not read, what is missing is named'); },
  async 'imp-order'(s, post) {
    const r = await post('/api/import', { ...read(s), check: true });
    ok(r.asksOrder && r.counts.add < r.counts.rows, 'T-6.2: 03/04 is asked once');
    ok((await post('/api/import', { ...read(s), check: true, order: 'day' })).counts.faults === 0, 'T-6.2: and one answer settles the table');
  },
  async 'imp-xlsx'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(same(n(r), [12, 0, 0, 0]), 'T-9: the same rows out of an Excel file'); },
  async 'imp-numbers'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(!r.ok && /numbers/i.test(JSON.stringify(r)), 'T-9.1: a Numbers file is named'); },
  async 'imp-twice'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(r.counts.here + r.counts.published + r.counts.twice > 0 && r.rows.every((x) => x.state !== 'fault'), `T-13, T-14: what is here stays out (${n(r)})`); },
  async 'imp-empty'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(!r.ok && !r.rows, 'T-19: only a head line'); },
  async 'imp-notime'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(r.rows.some((x) => x.slot) && r.counts.faults === 0, 'T-4: a row without a time gets the next free slot'); },
  async 'imp-full'(s, post) { const r = await post('/api/import', { ...read(s), check: true }); ok(r.rows.some((x) => x.looks.some((l) => l.code === 'day_full')), 'T-16: a full day is named'); },
  async 'imp-agent'(s) { ok(plan(s).filter((p) => p.imported && p.createdBy === 'claude' && p.approval === 'draft').length === 12, 'T-22: an agent brings drafts, never approved ones'); },
  async 'chg-words'(s, post) {
    const { seen, write, ask } = await change(post, { replace: { find: 'winter service', with: 'winter full service' } }, SEL);
    ok(seen.approvals === 2 && seen.posts.some((r) => r.why?.code === 'long' || /long/.test(JSON.stringify(r.why || ''))), 'C-1, C-5, C-6: the cost before, and the text that gets too long');
    const no = await post('/api/bulk-edit', { ...ask, mark: seen.mark });
    ok(!no.ok && plan(s).every((p) => !/full service/.test(p.caption)), 'C-5: nothing is written when the approvals it costs were not said');
    const w = await write();
    ok(w.changed.length === 7 && plan(s).filter((p) => /full service/.test(JSON.stringify(p))).length === 7, 'C-1, C-4: seven posts have the new words');
  },
  async 'chg-link'(s, post) {
    const before = plan(s);
    const { write } = await change(post, LINK, SEL);
    const w = await write();
    ok(w.changed.length === 9 && w.approvals === 4, 'C-2, C-5: nine links changed, four approvals gone');
    const u = await post('/api/bulk-edit/undo', { changeId: w.changeId });
    ok(u.back.length === 9 && !u.stay.length && same(plan(s), before), 'C-10: texts and approvals as before, to the last character');
  },
  async 'chg-stale'(s, post) {
    const { write } = await change(post, LINK, SEL);
    const f = path.join(s.ws, 'data/clients/alpenrad/data/plans/winter/post-plan.json');
    const p = JSON.parse(fs.readFileSync(f, 'utf8')); p.posts.find((x) => x.id === 'p09').caption += ' More.'; fs.writeFileSync(f, JSON.stringify(p, null, 2));
    const w = await write();
    ok(w.code === 'stale_write' && plan(s).every((x) => !/example\/check/.test(JSON.stringify(x))), 'C-9: changed meanwhile, nothing is written');
  },
  async 'chg-later'(s, post) {
    const log = (await post('/api/activity')).activity.find((e) => e.action === 'text-change');
    const u = await post('/api/bulk-edit/undo', { changeId: log.bulkId });
    ok(u.back.length === 7 && u.stay.length === 2, 'C-10.1: later, the published and the edited one stay and are named');
  },
  async 'bulk-one'(s, post) {
    const imp = await post('/api/import', { campaign: 'winter', table: 'Date,Network,Text', check: true });
    const { seen } = await change(post, LINK, SEL);
    ok(imp.code === 'disabled' && seen.ok, 'B-1.1: one on, one off');
    const other = await post('/api/bulk-edit', { clientId: 'bergbaeckerei', posts: [{ campaign: 'bread', postId: 'b1' }], edit: { append: 'x' }, check: true });
    ok(other.code === 'disabled', 'C-12: the other project has it off and says so');
  },
  async 'bulk-off'(s, post) {
    const { activity } = await post('/api/activity');
    ok(plan(s).filter((p) => p.imported).length === 12 && (await post('/api/bulk-edit', { posts: [{ campaign: 'winter', postId: 'p01' }], edit: { append: 'x' }, check: true })).code === 'disabled', 'B-2: off again, the posts stay');
    const c = await post('/api/bulk-edit/undo', { changeId: activity.find((e) => e.action === 'text-change').bulkId });
    const i = await post('/api/import/undo', { importId: activity.find((e) => e.action === 'import').bulkId });
    ok(c.ok && c.back.length === 7 && i.removed.length === 12, 'B-2: both can still be undone');
  },
};

assert.deepEqual([...SCENARIOS].sort(), Object.keys(STORY).sort(), 'every scenario has its story');
for (const [name, story] of Object.entries(STORY)) {
  const s = await boot(name, { port: port += 1 }); // eslint-disable-line no-await-in-loop
  try { await story(s, call(s)); } finally { await s.stop(); } // eslint-disable-line no-await-in-loop
}
console.log(`bulk-scenarios: ${pass} checks passed`);
