// "Ignore" on somebody Radar found: when it hides the person (posting.commentWatch.ignoreHides, or
// hidePerson for one call), that the feed names who is hidden, and that one can be shown again.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-radar-ignore-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }));
const now = new Date().toISOString();
const sig = (id, author, extra = {}) => ({ source: 'mastodon', externalId: id, url: `https://m.example/@x/${id}`, author, text: `Text ${id}`, matchedQuery: 'q1', ts: now, intentScore: 40, scoredBy: 'agent', suggestedAction: 'reply', ...extra });
const signals = [sig('a1', 'ann@one.example', { authorDomain: 'one.example' }), sig('a2', 'ann@one.example', { authorDomain: 'one.example' }), sig('b1', 'bea@two.example', { authorDomain: 'two.example' }), sig('c1', 'cy@three.example', { authorDomain: 'three.example' }), sig('c2', 'cy@three.example', { authorDomain: 'three.example' })];
const Q = { enabled: true, queries: [{ id: 'q1', label: 'q', keywords: ['x'], sources: ['mastodon'] }] };
const config = (ignoreHides) => fs.writeFileSync(path.join(WS, 'config.json'), JSON.stringify({ radar: Q, ...(ignoreHides ? { commentWatch: { ignoreHides } } : {}) }));
config();
fs.writeFileSync(path.join(WS, 'state.json'), JSON.stringify({ radar: { seen: [], signals } }));

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n += 1; console.log(`  ok - ${m}`); };
try {
  const { triageSignal, restoreSignals, listRadar } = await import('../lib/writes.mjs');
  const { loadState } = await import('../lib/state.mjs');
  const ignore = (externalId, x = {}) => triageSignal({ source: 'mastodon', externalId, feedback: 'less', actor: 'owner', ...x });
  const people = async () => (await listRadar({})).people.map((p) => p.value);
  const domains = () => loadState().radar.muted.domains.map((d) => d.value);

  let r = await ignore('b1', { hidePerson: true });
  ok(r.muted?.some((m) => m.kind === 'author') && (await people()).includes('bea@two.example'), 'never show this person again hides at the first time, and the feed names them');
  ok(!domains().includes('two.example'), 'and hides only the person, never everybody at that place');
  await ignore('c1', { hidePerson: false });
  r = await ignore('c2', { hidePerson: false });
  ok(!r.muted && !(await people()).includes('cy@three.example'), 'hidePerson false never hides, however often');
  r = await restoreSignals({ author: 'bea@two.example', source: 'mastodon', actor: 'owner' });
  ok(r.ok && r.restored === 1 && !(await people()).includes('bea@two.example'), 'a hidden person is shown again');
  r = await restoreSignals({ author: 'bea@two.example', actor: 'owner' });
  ok(r.ok && r.restored === 0, 'showing somebody who is not hidden changes nothing');
  ok((await restoreSignals({ author: '', actor: 'owner' })).ok !== true, 'an empty name is refused');
  await ignore('a1');
  ok(!(await people()).length, 'by default one "Ignore" hides nobody');
  await ignore('a2');
  ok((await people()).includes('ann@one.example'), 'the second one does');
  const taken = async () => (await listRadar({})).ignored.map((e) => `${e.by} ${e.signal.externalId}`);
  ok((await taken()).join() === 'less a2,less a1,less c2,less c1,less b1', 'what was ignored is listed, newest first');
  const c1 = (await listRadar({})).ignored.find((e) => e.signal.externalId === 'c1').signal;
  await restoreSignals({ signals: [c1], actor: 'owner' });
  const after = await listRadar({});
  ok(after.items.some((s) => s.externalId === 'c1') && !after.ignored.some((e) => e.signal.externalId === 'c1'), 'and comes back into the feed when it is brought back');
} finally { fs.rmSync(WS, { recursive: true, force: true }); }
console.log(`radar-ignore-person: ${n} assertions passed`);
