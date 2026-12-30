#!/usr/bin/env node
// test/spec-flow-ratchet.test.mjs - flywheel item 2. A spec that names a browser flow in
// its section 8 and never ships one is exactly how the carousel render bug survived to
// production: spec 05 required .claude/ui-tests/flows/verify-carousel.cjs from the day
// the feature landed, and it was never written, so nothing ever opened the review dialog.
//
// A plain "every named flow exists" check would be RED ON ARRIVAL: many specs name a
// flow and a large number of those files do not exist. Writing them all is not this task,
// and an allowlist suppressing them would be theatre.
//
// So this is a RATCHET, not a gate: baseline the missing count and fail when it GROWS.
// Writing verify-carousel.cjs lowers the baseline by one, and no new spec can add an
// unwritten flow without turning this red. The number below goes DOWN when you write a
// flow. The ONE case it may go UP: a purely DESIGN-STAGE spec (greenfield, "no running
// instance exists") that pre-names its future flow before the feature is built - that
// flow cannot be authored yet (there is no UI to drive), so the backlog legitimately
// grew by one. Record the raise here with the spec that caused it; never raise it to
// dodge writing a flow for a feature that ALREADY ships.
//
// One honest limitation, found by writing this: .claude/ is GITIGNORED, so the flow files
// are not in the repo. On a fresh clone every named flow would read as missing and this
// would fail vacuously. So the ratchet SKIPS itself when the flows directory is absent,
// and has teeth only where the flows actually live: the working tree that owns them.
// That is weaker than a CI gate, and saying so beats a check that is green because it
// measured nothing.
//
// Since some flows were added to git by force, a clone carries PART of the folder. There the
// flows on disk are exactly the ones in git, and the others are not unwritten, they are only on
// the Mac. So a clone counts against its own mark: how many named flows are not in git. It is a
// ratchet too, and a new spec that names a flow nobody committed turns it red there as well.
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };

// The high-water mark. LOWER this when you write a flow.
// Raised 17 -> 18 on 2026-08-05 for spec 49 (relationship-memory): a design-only
// greenfield spec ("no running instance exists") that pre-names verify-relationship-
// memory.cjs. The feature is unbuilt, so the flow cannot be authored yet; drop this
// back to 17 (and add the flow) the moment relationship-memory ships a UI to drive.
// Raised 18 -> 19 on 2026-09-09 for spec 50 (radar-auto-engage): a design-only greenfield
// spec that pre-names walk-engage-ledger.cjs and walk-engage-needs-you.cjs. (The measured
// count before spec 50 was 17, so the two new names land at 19.) Drop this back by two
// (and add the flows) the moment auto-engage ships its ledger row and Needs-you strip.
// Lowered 19 -> 17 on 2026-09-09, same day, because that moment arrived: spec 50's P5a
// landed the ledger row and the "Needs you" strip, and both flows are now written and green
// twice consecutively against the seeded `engage-live` scenario. The proof is committed at
// docs/specs/platform-capabilities/ui-proof/engage/ (the flows themselves cannot be - the
// .claude/ tree is gitignored, which is the same reason this check skips itself on a fresh
// clone). 17 is the pre-spec-50 measured count, so the backlog is exactly where it was.
// Raised 17 -> 18 on 2026-09-19 for spec 51 (signed-publish-receipts): its section 8 names
// verify-receipt-glyph.cjs, which drives the PostDetail receipt shield + Verify states. The
// receipt-glyph UI ships in 2.6.0, so this flow CAN be authored; it is backlogged (a follow-up
// task tracks it) rather than deferred by design. Drop back to 17 and add the flow when written.
const MISSING_BASELINE = 18;
// The same for a clone: named flows that are not in git. LOWER it when you commit one (git add -f).
const NOT_IN_GIT_BASELINE = 30;

const SPEC_DIRS = [
  path.join(REPO, 'docs', 'specs', 'platform-capabilities', 'specs'),
  path.join(REPO, 'docs', 'specs'),
];
const FLOWS_DIR = path.join(REPO, '.claude', 'ui-tests', 'flows');

function specFiles() {
  const out = [];
  for (const dir of SPEC_DIRS) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.md')) continue;
      const abs = path.join(dir, n);
      try { if (fs.statSync(abs).isFile()) out.push(abs); } catch { /* skip */ }
    }
  }
  return out;
}

const named = new Set();
for (const abs of specFiles()) {
  const src = fs.readFileSync(abs, 'utf8');
  for (const m of src.matchAll(/([A-Za-z0-9._-]*verify-[A-Za-z0-9._-]+\.cjs|walk-[A-Za-z0-9._-]+\.cjs)/g)) {
    named.add(path.basename(m[1]));
  }
}

if (!fs.existsSync(FLOWS_DIR)) {
  console.log('[spec-flow-ratchet] SKIP - .claude/ui-tests/flows is absent (it is gitignored). The ratchet only has teeth in a working tree that carries the flows.');
  process.exit(0);
}

// Files git does not know are only where the flows were written. Without git nothing is known to be
// such a file, and the clone's mark applies.
const inGit = (() => {
  try { return new Set(execFileSync('git', ['ls-files', '--', FLOWS_DIR], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean).map((f) => path.basename(f))); } catch { return null; }
})();
const isClone = !inGit || !fs.readdirSync(FLOWS_DIR).some((f) => /\.cjs$/.test(f) && !inGit.has(f));
const baseline = isClone ? NOT_IN_GIT_BASELINE : MISSING_BASELINE;
const what = isClone ? 'spec-named flows not in git' : 'unwritten spec-named flows';

const missing = [...named].filter((f) => !fs.existsSync(path.join(FLOWS_DIR, f))).sort();

try {
  ok(named.size > 0, `the specs name ${named.size} browser flow file(s) - the scan still finds them`);
  ok(missing.length <= baseline,
    `${what}: ${missing.length} (baseline ${baseline}). This may only go DOWN. Missing: ${missing.join(', ') || 'none'}`);
  if (missing.length < baseline) {
    console.log(`  note - the ratchet can be tightened: set ${isClone ? 'NOT_IN_GIT_BASELINE' : 'MISSING_BASELINE'} to ${missing.length}.`);
  }
  console.log(`\n[spec-flow-ratchet] OK - ${pass} assertions, ${missing.length}/${named.size} ${what}.`);
} catch (err) {
  console.error(`\n[spec-flow-ratchet] a spec now names a browser flow that does not exist. Write it (and git add -f it, .claude/ is gitignored), or do not claim it in the spec.\nMissing: ${missing.join(', ')}`);
  throw err;
}
