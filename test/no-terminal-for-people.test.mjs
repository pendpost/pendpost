#!/usr/bin/env node
// test/no-terminal-for-people.test.mjs - nobody is asked to run a command (Dominic, 29.12.2026).
// The order for anything that needs one: a button that does it after a question, a form for what
// only the person has, a text for their own AI, and only then the command, folded away under
// "For developers". A new sentence with a command in it fails here.
//
// An answer for an agent may carry a command, but in a field of its own (COMMAND_FIELDS); the
// sentence beside it names the place in the Studio.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-no-terminal-'));
process.env.PENDPOST_ROOT = WS;

const COMMAND = /\bnpx\b|\bnpm (?:run|start|i|install)\b|\bnode [\w./-]+\.mjs|\bscripts\/[\w-]+\.mjs|\bsetup-token\b|\bdocker (?:run|compose)\b|\bcurl -|\bterminal\b|\bcommand line\b|\bKommandozeile\b|\bengine CLI\b/i;
const problems = [];
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const files = (dir, ext) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(String)
  .filter((f) => ext.test(f) && !/__tests__|test-utils/.test(f)).map((f) => path.join(dir, f));

// 1. Every text of the Studio, in every language. The short list holds what stands under
// "For developers" in Setup, and the text a person gives their own agent, which connects itself
// with it (setup.agent.prompt).
const TEXTS = new Set(['setup.secret.runHint', 'setup.agent.step1', 'setup.agent.step2', 'setup.agent.http.hint', 'setup.agent.prompt']);
const used = new Set();
for (const file of files('app/src/locales', /\.json$/)) {
  const walk = (o) => { for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object') walk(v);
    else if (COMMAND.test(String(v))) { if (TEXTS.has(k)) used.add(k); else problems.push(`${file} ${k}: ${v}`); }
  } };
  walk(JSON.parse(read(file)));
}
for (const k of TEXTS) if (!used.has(k)) problems.push(`the list names ${k}, which holds no command any more: take it off`);

// 2. Commands written straight into a component. [file, the lines that may hold one]
const LINES = [
  ['app/src/components/Setup.jsx', /const mintCmd = /], // shown under "For developers"
  ['app/src/components/AgentLogin.jsx', /open a terminal window .* for me/], // the text for the person's AI
  ['app/src/lib/agent-connect.js', /stdio: 'npx -y pendpost --stdio'|command: 'npx'|"npx"/],
];
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1');
for (const file of files('app/src', /\.jsx?$/)) {
  code(read(file)).split('\n').forEach((line, i) => {
    if (/\bfrom '|import\(/.test(line) || !/\bnpx\b|\bnode [\w./-]+\.mjs|setup-token|terminal window|your terminal/.test(line)) return;
    if (!LINES.some(([f, ok]) => f === file.split(path.sep).join('/') && ok.test(line))) problems.push(`${file}:${i + 1}: ${line.trim()}`);
  });
}
// The two "For developers" texts and the command itself stay inside that fold.
const setup = read('app/src/components/Setup.jsx');
const FOLDED = /<ForDevelopers[\s\S]*?<\/ForDevelopers>/g;
const folds = (setup.match(FOLDED) || []).join('\n');
const open = setup.replace(FOLDED, '');
for (const s of ["t('setup.agent.step1')", '{mintCmd}', "t('setup.agent.http')", 'AGENT_CONNECT.stdio', '<SecretRow']) {
  assert.ok(folds.includes(s) && !open.includes(s), `${s} stands under "For developers" and nowhere else`);
}

// 3. What the engine says about a workspace where nothing is connected, and its notifications.
const COMMAND_FIELDS = new Set(['command', 'cli', 'action', 'connectAction', 'authCmd', 'how']);
const sentences = (o, at) => {
  if (typeof o === 'string') { if (COMMAND.test(o)) problems.push(`${at}: ${o}`); return; }
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (!COMMAND_FIELDS.has(k)) sentences(v, `${at}.${k}`);
};
try {
  const { setupStatus } = await import('../lib/setup.mjs');
  const { accountStatus } = await import('../lib/accounts.mjs');
  const { PLAYBOOKS } = await import('../lib/playbooks.mjs');
  const { STRINGS } = await import('../lib/i18n.mjs');
  sentences(setupStatus(), 'setup');
  sentences(accountStatus(), 'accounts');
  sentences(PLAYBOOKS, 'playbooks');
  sentences(STRINGS, 'i18n');
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}

// 4. The website: a command stands under <ForDevelopers>, or in the two tabs of the download page
// that are for developers and servers. (The public repository has no website.)
if (fs.existsSync(path.join(ROOT, 'web/src/pages'))) {
  const FOLD = /<ForDevelopers[\s\S]*?<\/ForDevelopers>/g;
  const TABS = /<div class="dl-panel" id="(?:terminal|selfhost)"[\s\S]*?(?=<div class="dl-panel"|<p class="dl-after">)/g;
  for (const file of [...files('web/src/pages', /\.astro$/), ...files('web/src/components', /\.astro$/)]) {
    if (/ForDevelopers|CopyCommand/.test(path.basename(file))) continue;
    const page = read(file).replace(/^---[\s\S]*?\n---/, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(FOLD, '').replace(TABS, '');
    if (/<CopyCommand|\b(?:RUN|DOCKER|GHCR_RUN|STDIO|BRIDGE)_CMD\b|\bin a terminal\b|\byour terminal\b/i.test(page)) problems.push(`${file}: a command outside "For developers"`);
  }
}
// 5. The README: the first way in is complete before the first command.
const readme = read('README.md');
const start = readme.slice(0, readme.indexOf('### For developers'));
assert.ok(readme.includes('### For developers'), 'README has its developer part');
if (/```|\bnpx\b/.test(start)) problems.push('README.md: a command before "For developers"');

assert.equal(problems.length, 0, `a person is asked to run a command:\n${problems.join('\n')}`);
console.log('[no-terminal-for-people] OK - buttons, forms and texts; commands only under "For developers"');
