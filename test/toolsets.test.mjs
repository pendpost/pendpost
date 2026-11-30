#!/usr/bin/env node
// test/toolsets.test.mjs - PENDPOST_TOOLSET (lib/toolsets.mjs): what tools/list advertises.
// Covers: every TOOLS name sits in a group (no silently orphaned tool), every group name is a
// real tool, the core profile's size, spec parsing (full / core / mix / unknown / empty
// fallback), tools/list through handleRpc via env and via ctx, the HTTP `?toolset=` query on
// POST /mcp, the pendpost_health toolset field, and tools/call of a tool OUTSIDE the profile.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-toolsets-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_TOOLSET;
fs.mkdirSync(path.join(WS, 'data', 'plans'), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [] }, null, 2));

const { handleRpc, handleMcp, TOOLS } = await import('../lib/mcp.mjs');
const { TOOLSET_GROUPS, CORE_TOOLS, applyToolset, resolveToolset, toolsetProfile, describeToolset } = await import('../lib/toolsets.mjs');

// Capture stderr warnings from applyToolset.
const warnings = [];
const realError = console.error;
const captureWarnings = (fn) => {
  console.error = (...a) => { const s = a.join(' '); if (s.startsWith('[pendpost] PENDPOST_TOOLSET')) warnings.push(s); else realError(...a); };
  try { return fn(); } finally { console.error = realError; }
};

const names = (tools) => tools.map((t) => t.name);
const listVia = async (ctx) => {
  const out = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, ctx);
  return out.result.tools;
};

// The audit target for core was 25,000 characters. plan_create_post alone serializes to about
// 24.7k (its description plus the per-field post schema), so core cannot meet that target until
// that one description is condensed. Until then core is held under CORE_BUDGET, and every core
// tool OTHER than plan_create_post must fit the 25k target on its own.
const CORE_TARGET = 25000;
const CORE_BUDGET = 55000;

try {
  // --- coverage -------------------------------------------------------------------------
  const toolNames = new Set(TOOLS.map((t) => t.name));
  const grouped = new Set(Object.values(TOOLSET_GROUPS).flat());
  const orphans = [...toolNames].filter((n) => !grouped.has(n));
  ok(orphans.length === 0, `every TOOLS name is in at least one toolset group${orphans.length ? ` (orphans: ${orphans.join(', ')})` : ''}`);
  const ghosts = [...grouped].filter((n) => !toolNames.has(n));
  ok(ghosts.length === 0, `every grouped name is a real tool${ghosts.length ? ` (unknown: ${ghosts.join(', ')})` : ''}`);
  ok(TOOLSET_GROUPS.core === CORE_TOOLS, 'core is a group like any other');
  ok(CORE_TOOLS.length >= 12 && CORE_TOOLS.length <= 18, `core has 12 to 18 tools (has ${CORE_TOOLS.length})`);
  ok(!CORE_TOOLS.includes('approve_post') && !CORE_TOOLS.includes('reject_post'), 'core does not steer an agent toward approving or rejecting (owner verbs)');
  ok(!CORE_TOOLS.includes('publish_due_run'), 'core does not list the publish-now sweep');
  for (const g of Object.keys(TOOLSET_GROUPS)) {
    ok(!toolNames.has(g) && g !== 'full', `group name "${g}" collides with no tool name and is not "full"`);
  }

  // --- spec parsing -----------------------------------------------------------------------
  const full = await listVia({ toolset: 'full' });
  ok(full.length === TOOLS.length, `full lists every tool (${full.length})`);
  for (const spec of [undefined, '', '  ', 'full', 'FULL', 'core,full']) {
    ok(applyToolset(full, spec) === full, `spec ${JSON.stringify(spec)} = the full list, unchanged`);
  }
  const core = applyToolset(full, 'core');
  ok(core.length === CORE_TOOLS.length && names(core).every((n) => CORE_TOOLS.includes(n)), 'core lists exactly CORE_TOOLS');
  const order = names(full);
  const inOrder = (list) => names(list).every((n, i, a) => i === 0 || order.indexOf(a[i - 1]) < order.indexOf(n));
  ok(inOrder(core), 'the filtered list keeps TOOLS order');

  const mix = applyToolset(full, ' Core , comments,approve_post ');
  const want = new Set([...CORE_TOOLS, ...TOOLSET_GROUPS.comments, 'approve_post']);
  ok(mix.length === want.size && names(mix).every((n) => want.has(n)), 'a mix of groups and tool names is their union (case and spaces ignored)');
  ok(inOrder(mix), 'the union keeps TOOLS order');
  ok(toolsetProfile(' Core , comments,approve_post ') === 'core,comments,approve_post', 'the profile label is normalized');

  warnings.length = 0;
  const withUnknown = captureWarnings(() => applyToolset(full, 'core,nope,radar_typo'));
  ok(withUnknown.length === CORE_TOOLS.length, 'unknown tokens are ignored');
  ok(warnings.length === 1 && /nope/.test(warnings[0]) && /radar_typo/.test(warnings[0]), 'unknown tokens raise ONE stderr warning naming them');
  captureWarnings(() => applyToolset(full, 'core,nope,radar_typo'));
  ok(warnings.length === 1, 'the same spec does not warn again');

  warnings.length = 0;
  const empty = captureWarnings(() => applyToolset(full, 'nothing,here'));
  ok(empty === full, 'a spec that resolves to nothing falls back to the full list');
  ok(warnings.length === 1 && /full toolset/.test(warnings[0]), 'the fallback warns once');
  ok(resolveToolset(full, 'nothing').fallback === true, 'resolveToolset flags the fallback');

  // --- size -------------------------------------------------------------------------------
  const fullChars = JSON.stringify(full).length;
  const coreChars = JSON.stringify(core).length;
  const coreRest = JSON.stringify(core.filter((t) => t.name !== 'plan_create_post')).length;
  console.log(`  [size] full: ${full.length} tools, ${fullChars} chars (~${Math.round(fullChars / 4)} tokens); core: ${core.length} tools, ${coreChars} chars (~${Math.round(coreChars / 4)} tokens); core without plan_create_post: ${coreRest} chars`);
  ok(coreChars < CORE_BUDGET, `core tools/list JSON is under ${CORE_BUDGET} chars (${coreChars})`);
  ok(coreRest < CORE_TARGET, `core minus plan_create_post is under the ${CORE_TARGET}-char target (${coreRest})`);
  ok(coreChars < fullChars / 4, 'core is under a quarter of the full listing');

  // --- tools/list via env and via ctx -----------------------------------------------------
  process.env.PENDPOST_TOOLSET = 'core';
  const viaEnv = await listVia(undefined);
  ok(viaEnv.length === CORE_TOOLS.length, 'stdio face (no ctx): PENDPOST_TOOLSET=core lists core');
  const ctxWins = await listVia({ toolset: 'insights' });
  ok(names(ctxWins).join() === TOOLSET_GROUPS.insights.filter((n) => toolNames.has(n)).join(), 'ctx.toolset overrides the env');
  const ctxFull = await listVia({ toolset: 'full' });
  ok(ctxFull.length === TOOLS.length, 'ctx.toolset "full" lists everything even with the env set');
  ok(viaEnv.every((t) => t.annotations && typeof t.annotations.readOnlyHint === 'boolean'), 'filtered tools keep their annotations');

  // --- tools/call is not gated by the listing ---------------------------------------------
  ok(!CORE_TOOLS.includes('read_insights'), 'read_insights is outside core');
  const call = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_insights', arguments: {} } });
  ok(call.result && !call.result.isError, 'tools/call of a tool outside the active profile still works (read_insights, mock mode)');

  // --- pendpost_health reports the toolset ------------------------------------------------
  const h = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pendpost_health', arguments: {} } });
  const ts = h.result?.structuredContent?.toolset;
  ok(ts && ts.profile === 'core' && ts.listed === CORE_TOOLS.length && ts.total === TOOLS.length, `pendpost_health carries toolset { profile, listed, total } (${JSON.stringify(ts)})`);
  ok(JSON.parse(h.result.content[0].text).toolset?.profile === 'core', 'the text payload mirrors the toolset field');
  delete process.env.PENDPOST_TOOLSET;
  const h2 = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pendpost_health', arguments: {} } });
  ok(h2.result.structuredContent.toolset?.profile === 'full' && h2.result.structuredContent.toolset.listed === TOOLS.length, 'with no toolset set, health reports full');
  ok(captureWarnings(() => describeToolset(full, 'nothing')).profile === 'full', 'a fallback spec is reported as full');

  // --- HTTP face: ?toolset= on POST /mcp --------------------------------------------------
  process.env.PENDPOST_TOOLSET = 'core';
  const server = http.createServer((req, res) => { handleMcp(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const post = async (q, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/mcp${q}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  };
  try {
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const q = await post('?toolset=core', list);
    ok(q.result.tools.length === CORE_TOOLS.length, 'POST /mcp?toolset=core lists core');
    const plain = await post('', list);
    ok(plain.result.tools.length === TOOLS.length, 'POST /mcp without a query lists every tool, whatever PENDPOST_TOOLSET says (agent jobs reach the daemon here)');
    const batch = await post('?toolset=media,campaigns', [list, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'plan_list', arguments: {} } }]);
    const mc = new Set([...TOOLSET_GROUPS.media, ...TOOLSET_GROUPS.campaigns]);
    ok(Array.isArray(batch) && batch[0].result.tools.length === mc.size, 'a batch honours the query for every message');
    ok(batch[1].result && !batch[1].result.isError, 'tools/call in the same batch still works');
  } finally {
    server.close();
    delete process.env.PENDPOST_TOOLSET;
  }
} catch (err) {
  failures += 1;
  realError(`  FAIL - threw: ${err.stack || err.message}`);
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}

if (failures) {
  realError(`[toolsets] FAILED - ${failures} failure(s), ${pass} passed.`);
  process.exit(1);
}
console.log(`[toolsets] OK - ${pass} assertions.`);
process.exit(0);
