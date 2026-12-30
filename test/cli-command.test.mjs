#!/usr/bin/env node
// test/cli-command.test.mjs - surfaced ceremony commands must be runnable where the
// operator is (audit F1).
//
// WHY: every surfaced ceremony command (setup connectAction, validation.fix,
// missing[].action, playbook step `cli`, account hints, health blockers) was authored as
// `node scripts/<x>-social.mjs auth`. In an `npx` install those scripts are not in the
// operator's folder, so the copied command died with MODULE_NOT_FOUND. lib/cli-command.mjs
// renders them per PENDPOST_CLI_STYLE (auto|npx|node) as `npx -y pendpost connect ...` /
// `npx -y pendpost run ...`, and bin/pendpost.mjs must accept every platform it emits.
// This pins: the style matrix, --client and --root carrying, passthrough of anything
// unmapped, the lane table against the real scripts, the bin verbs (spawned from a folder
// outside the repo) and the setup signal under npx style for all 14 lanes.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const BIN = path.join(REPO, 'bin', 'pendpost.mjs');

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-cli-command-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
delete process.env.PENDPOST_CLI_STYLE;
delete process.env.PENDPOST_DISABLED_PLATFORMS;

const {
  cliCommand, resolveCliStyle, resolveLane, CLI_LANES, CONNECT_PLATFORMS, SCRIPT_TO_PLATFORM, playbookForDisplay, shellQuote,
} = await import('../lib/cli-command.mjs');

const PUBLISH_14 = ['meta', 'linkedin', 'x', 'youtube', 'telegram', 'discord', 'reddit', 'pinterest', 'tiktok', 'mastodon', 'wordpress', 'ghost', 'nostr', 'gbp'];

try {
  // ===== style resolution =====
  const gitRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-cli-git-'));
  fs.writeFileSync(path.join(gitRoot, '.git'), 'gitdir: elsewhere\n'); // a worktree's .git is a FILE
  const npxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-cli-npx-'));
  ok(resolveCliStyle({ env: {}, installRoot: gitRoot }) === 'node', 'auto (unset) + a .git entry at the install root -> node');
  ok(resolveCliStyle({ env: {}, installRoot: npxRoot }) === 'npx', 'auto (unset) + no .git -> npx');
  ok(resolveCliStyle({ env: { PENDPOST_CLI_STYLE: 'auto' }, installRoot: npxRoot }) === 'npx', 'explicit auto behaves as unset');
  ok(resolveCliStyle({ env: { PENDPOST_CLI_STYLE: 'NPX' }, installRoot: gitRoot }) === 'npx', 'npx overrides a git checkout (case-insensitive)');
  ok(resolveCliStyle({ env: { PENDPOST_CLI_STYLE: 'node' }, installRoot: npxRoot }) === 'node', 'node overrides an npx install');
  ok(resolveCliStyle({ env: { PENDPOST_CLI_STYLE: 'bogus' }, installRoot: npxRoot }) === 'npx', 'an unknown value falls back to auto');

  // ===== the rendering matrix =====
  const LI = 'node scripts/linkedin-social.mjs auth --client acme';
  const noRoot = { root: '' };
  ok(cliCommand(LI, { style: 'node' }) === LI, 'node style: the canonical command is returned unchanged');
  ok(cliCommand(LI, { style: 'npx', ...noRoot }) === 'npx -y pendpost connect linkedin --client acme', 'npx style: auth -> connect <platform>, --client carried');
  ok(cliCommand(LI, { env: { PENDPOST_CLI_STYLE: 'npx' }, root: '' }) === 'npx -y pendpost connect linkedin --client acme', 'style read from env when not passed');
  ok(cliCommand(LI, { style: 'auto', installRoot: gitRoot }) === LI, 'auto style in a git checkout -> node form');
  ok(cliCommand(LI, { style: 'auto', installRoot: npxRoot, root: '' }) === 'npx -y pendpost connect linkedin --client acme', 'auto style in an npx install -> npx form');
  ok(cliCommand('node scripts/nostr-social.mjs keygen --save', { style: 'npx', ...noRoot }) === 'npx -y pendpost run nostr keygen --save', 'a non-ceremony verb -> run <platform> <sub>');
  ok(cliCommand('node scripts/meta-social.mjs setup-system-user --system-user-token <T>', { style: 'npx', ...noRoot }) === 'npx -y pendpost connect meta --system-user-token <T>', 'meta: setup-system-user is its connect ceremony');
  ok(cliCommand('node scripts/meta-social.mjs setup', { style: 'npx', ...noRoot }) === 'npx -y pendpost run meta setup', 'meta: plain setup is a run verb, not the ceremony');
  ok(cliCommand('node scripts/yt-social.mjs auth', { style: 'npx', ...noRoot }) === 'npx -y pendpost connect youtube', 'script name -> canonical platform (yt-social -> youtube)');
  ok(cliCommand('node scripts/hacker-news-social.mjs radar --query \'{"keywords":["a b"]}\'', { style: 'npx', ...noRoot }) === 'npx -y pendpost run hacker-news radar --query \'{"keywords":["a b"]}\'', 'radar lane with a quoted JSON arg is carried verbatim');
  ok(cliCommand('node scripts/telegram-social.mjs owner-chat --client <id>', { style: 'npx', ...noRoot }) === 'npx -y pendpost run telegram owner-chat --client <id>', 'telegram owner-chat -> run telegram owner-chat');

  // --root carrying
  ok(cliCommand(LI, { style: 'npx', root: '/srv/ws' }) === 'npx -y pendpost connect linkedin --client acme --root /srv/ws', 'npx + a workspace root -> --root <dir> appended');
  ok(cliCommand(LI, { style: 'npx', env: { PENDPOST_ROOT: '/srv/ws' } }) === 'npx -y pendpost connect linkedin --client acme --root /srv/ws', 'root defaults to PENDPOST_ROOT');
  ok(cliCommand(LI, { style: 'npx', env: {} }) === 'npx -y pendpost connect linkedin --client acme', 'no PENDPOST_ROOT -> no --root');
  ok(cliCommand(LI, { style: 'node', root: '/srv/ws' }) === LI, 'node style never adds --root');
  ok(cliCommand(`${LI} --root /a`, { style: 'npx', root: '/b' }) === `npx -y pendpost connect linkedin --client acme --root /a`, 'an explicit --root in the command is not doubled');
  ok(cliCommand('node scripts/x-social.mjs auth', { style: 'npx', root: '/my ws/it\'s' }).endsWith(` --root ${shellQuote('/my ws/it\'s')}`), 'a root with spaces/quotes is shell-quoted');
  ok(shellQuote('/my ws', 'linux') === "'/my ws'" && shellQuote('/plain/dir') === '/plain/dir', 'shellQuote quotes only when needed');

  // passthrough
  ok(cliCommand('claude setup-token', { style: 'npx' }) === 'claude setup-token', 'a non-engine command passes through unchanged');
  ok(cliCommand('node scripts/engage-browser.mjs connect --client a', { style: 'npx' }) === 'node scripts/engage-browser.mjs connect --client a', 'an unmapped script passes through unchanged');
  ok(cliCommand('command -v claude', { style: 'npx' }) === 'command -v claude', 'shell probes pass through');
  ok(cliCommand(null, { style: 'npx' }) === null && cliCommand(undefined, { style: 'npx' }) === undefined, 'non-strings pass through');

  // playbook display rewrite keeps the source canonical
  const pb = { steps: [{ title: 'a', cli: 'node scripts/x-social.mjs auth --client <client-id>' }, { title: 'b' }] };
  const shown = playbookForDisplay(pb, { style: 'npx', root: '' });
  ok(shown.steps[0].cli === 'npx -y pendpost connect x --client <client-id>' && shown.steps[1] === pb.steps[1], 'playbookForDisplay rewrites step cli');
  ok(pb.steps[0].cli === 'node scripts/x-social.mjs auth --client <client-id>', 'playbookForDisplay does not mutate the source');
  ok(playbookForDisplay(pb, { style: 'node' }) === pb, 'node style returns the playbook by reference');

  // ===== the lane table against the real scripts =====
  ok(PUBLISH_14.every((p) => CONNECT_PLATFORMS.includes(p)) && CONNECT_PLATFORMS.length === 14, 'CONNECT_PLATFORMS is exactly the 14 setup publish lanes');
  const ALIASES = { yt: 'youtube', facebook: 'meta', fb: 'meta', instagram: 'meta', ig: 'meta', li: 'linkedin', twitter: 'x', wp: 'wordpress', 'google-business': 'gbp', hn: 'hacker-news', HN: 'hacker-news' };
  ok(Object.entries(ALIASES).every(([a, p]) => resolveLane(a)?.platform === p), 'every contract alias resolves to its platform');
  ok(['bluesky', 'hacker-news', 'github', 'feed'].every((p) => resolveLane(p)?.radar === true), 'the radar lanes are runnable');
  ok(resolveLane('nosuch') === null && resolveLane('') === null, 'an unknown platform resolves to null');
  for (const [platform, lane] of Object.entries(CLI_LANES)) {
    const file = path.join(REPO, 'scripts', lane.script);
    assert.ok(fs.existsSync(file), `${lane.script} exists`);
    if (lane.connect) {
      const src = fs.readFileSync(file, 'utf8');
      const at = src.indexOf('const COMMANDS = {');
      const block = at < 0 ? '' : src.slice(at, src.indexOf('};', at));
      assert.ok(new RegExp(`[\\s{,]'?${lane.connect}'?\\s*:`).test(block), `${platform}: ${lane.connect} is in ${lane.script} COMMANDS`);
    }
    assert.ok(SCRIPT_TO_PLATFORM[lane.script] === platform, `${lane.script} maps back to ${platform}`);
  }
  ok(true, 'every lane script exists, maps back, and exposes its connect subcommand');

  // ===== the setup signal, rendered both ways =====
  fs.mkdirSync(path.join(WS, 'data'), { recursive: true });
  const { setupStatus } = await import('../lib/setup.mjs');
  const { accountStatus } = await import('../lib/accounts.mjs');
  process.env.PENDPOST_CLI_STYLE = 'node';
  const nodeForm = setupStatus();
  for (const p of nodeForm.platforms) {
    const m = /^node scripts\/(\S+\.mjs) (\S+)/.exec(p.connectAction);
    assert.ok(m, `${p.platform}: node-style connectAction is the canonical form (${p.connectAction})`);
    const lane = CLI_LANES[SCRIPT_TO_PLATFORM[m[1]]];
    assert.ok(lane && lane.connect === m[2], `${p.platform}: PLATFORM_SETUP connect ${m[1]} ${m[2]} maps to a lane the bin connects`);
  }
  ok(nodeForm.platforms.length === 14, 'node style: all 14 PLATFORM_SETUP connect strings map to a connect lane the bin accepts');

  process.env.PENDPOST_CLI_STYLE = 'npx';
  const npxForm = setupStatus();
  for (const p of npxForm.platforms) {
    const want = `npx -y pendpost connect ${p.platform}`;
    assert.ok(p.connectAction.startsWith(`${want} `) || p.connectAction === want || p.connectAction.startsWith(`${want} --`), `${p.platform}: npx connectAction (${p.connectAction})`);
    assert.ok(p.connectAction.endsWith(`--root ${WS}`), `${p.platform}: npx connectAction carries --root (${p.connectAction})`);
    assert.ok(p.validation.command === p.connectAction, `${p.platform}: validation.command is the npx command`);
    assert.ok(/Setup/.test(p.validation.fix) && !/npx |node /.test(p.validation.fix), `${p.platform}: validation.fix names the place in the Studio, never a command`);
    const secret = p.missing.find((x) => x.kind === 'secret');
    assert.ok(secret && secret.action === p.connectAction, `${p.platform}: missing[].action is the npx command`);
    for (const s of (p.playbook && p.playbook.steps) || []) {
      if (typeof s.cli !== 'string') continue;
      assert.ok(!/^node scripts\//.test(s.cli), `${p.platform}: playbook step cli rendered (${s.cli})`);
      const v = /^npx -y pendpost (connect|run) (\S+)/.exec(s.cli);
      assert.ok(v && resolveLane(v[2]), `${p.platform}: playbook step names a lane the bin accepts (${s.cli})`);
    }
  }
  ok(npxForm.platforms.length === 14, 'npx style: connectAction, validation.command, missing action and playbook cli are npx commands for all 14 lanes');
  ok(npxForm.agent.playbook.steps[0].cli === 'claude setup-token', 'npx style: the agent playbook `claude setup-token` passes through');
  ok(npxForm.notify.telegram.command.startsWith('npx -y pendpost connect telegram'), 'npx style: the notify command is the npx command');
  const acct = accountStatus();
  ok(/^npx -y pendpost connect linkedin --root /.test(acct.linkedin.command) && !/npx /.test(acct.linkedin.hint), 'npx style: accounts command carries the npx command');
  ok(/npx -y pendpost run nostr keygen --save --root .* && npx -y pendpost connect nostr/.test(acct.nostr.command), 'npx style: nostr command renders keygen as run and auth as connect');
  const { PLAYBOOKS } = await import('../lib/playbooks.mjs');
  ok(/^node scripts\/linkedin-social\.mjs auth/.test(PLAYBOOKS.linkedin.steps.find((s) => s.cli).cli), 'the PLAYBOOKS source keeps the canonical node form');

  // ===== the bin verbs, spawned from a folder OUTSIDE the repo =====
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-cli-cwd-'));
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: outside, encoding: 'utf8', env: { ...process.env, PENDPOST_ROOT: path.join(outside, 'ws') }, timeout: 30000 });
  const list = run('connect');
  ok(list.status === 0, '`pendpost connect` with no platform exits 0');
  ok(PUBLISH_14.every((p) => new RegExp(`^\\s+${p}(\\||$)`, 'm').test(list.stdout)), '`pendpost connect` lists all 14 platforms');
  const bad = run('connect', 'nosuch');
  ok(bad.status === 1 && /unknown platform 'nosuch'/.test(bad.stderr), '`pendpost connect nosuch` exits 1 with the platform list');
  ok(run('run', 'nosuch', 'radar').status === 1, '`pendpost run nosuch` exits 1');
  ok(run('connect', 'feed').status === 1, '`pendpost connect feed` (no ceremony) exits 1 and points at run');
  const usage = run('run', 'nostr');
  ok(!/MODULE_NOT_FOUND|Cannot find module/.test(usage.stderr) && /Usage: node scripts\/nostr-social\.mjs/.test(usage.stderr), '`pendpost run nostr` reaches the engine usage from outside the repo');
  const tg = run('connect', 'telegram', '--root', path.join(outside, 'ws2'));
  ok(!/MODULE_NOT_FOUND|Cannot find module/.test(tg.stderr) && /TELEGRAM_BOT_TOKEN missing/.test(tg.stderr), '`pendpost connect telegram --root` reaches the ceremony (no MODULE_NOT_FOUND)');
  fs.mkdirSync(path.join(outside, 'ws3'));
  fs.writeFileSync(path.join(outside, 'ws3', '.env'), 'TELEGRAM_BOT_TOKEN=\nTELEGRAM_CHANNEL_ID=\n');
  const viaRoot = spawnSync(process.execPath, [BIN, 'run', 'telegram', 'auth', `--root=${path.join(outside, 'ws3')}`], { cwd: outside, encoding: 'utf8', env: { ...process.env, PENDPOST_ROOT: '' }, timeout: 30000 });
  ok(/TELEGRAM_BOT_TOKEN missing/.test(viaRoot.stderr), '`--root=<dir>` is stripped from the passthrough and the engine runs');
  fs.rmSync(outside, { recursive: true, force: true });
  fs.rmSync(gitRoot, { recursive: true, force: true });
  fs.rmSync(npxRoot, { recursive: true, force: true });

  console.log(`[cli-command] OK - surfaced ceremony commands render per PENDPOST_CLI_STYLE and the bin runs every lane they name (${pass} assertions).`);
} catch (err) {
  console.error(`[cli-command] FAIL: ${err.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
