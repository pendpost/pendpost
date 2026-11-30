// cli-command.mjs - the ONE table of engine lanes the `pendpost` bin can run, and the
// pure function family that turns a canonical ceremony command into the form the
// operator can actually paste.
//
// WHY: every surfaced ceremony command (pendpost_health blockers, setup connectAction,
// validation.fix, missing[].action, playbook step `cli`, account hints) is authored in
// the historical checkout form `node scripts/<x>-social.mjs <sub> ...`. In an `npx`
// install those scripts are not in the operator's folder, so the copied command fails
// with MODULE_NOT_FOUND. `pendpost connect <platform>` and `pendpost run <platform>
// <sub>` (bin/pendpost.mjs) run the same scripts from the install root, from any folder.
//
// The source strings stay canonical (node form) everywhere; cliCommand() rewrites them
// at the output boundary, according to PENDPOST_CLI_STYLE:
//   auto (default)  node when the install root is a git checkout (has a `.git` entry),
//                   else npx
//   npx             `npx -y pendpost connect <platform> ...` / `npx -y pendpost run <platform> <sub> ...`
//   node            the historical `node scripts/<x>-social.mjs <sub> ...` form, unchanged
// In npx style, when PENDPOST_ROOT is set, the command carries `--root <that dir>` so the
// credential lands in that workspace's .env.
//
// Zero-dep on purpose (node:fs + node:path only, no lib/util.mjs): bin/pendpost.mjs
// imports this before anything boots, and it must stay import-cycle free.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Canonical platform -> engine script, its connect ceremony subcommand (null = no
// ceremony, `run` only) and accepted aliases. Each connect subcommand is the one the
// script's own COMMANDS table exposes (meta exchanges a System User token, every other
// lane names its ceremony `auth`).
export const CLI_LANES = {
  youtube: { script: 'yt-social.mjs', connect: 'auth', aliases: ['yt'] },
  meta: { script: 'meta-social.mjs', connect: 'setup-system-user', aliases: ['facebook', 'fb', 'instagram', 'ig'] },
  linkedin: { script: 'linkedin-social.mjs', connect: 'auth', aliases: ['li'] },
  x: { script: 'x-social.mjs', connect: 'auth', aliases: ['twitter'] },
  telegram: { script: 'telegram-social.mjs', connect: 'auth', aliases: [] },
  discord: { script: 'discord-social.mjs', connect: 'auth', aliases: [] },
  reddit: { script: 'reddit-social.mjs', connect: 'auth', aliases: [] },
  pinterest: { script: 'pinterest-social.mjs', connect: 'auth', aliases: [] },
  tiktok: { script: 'tiktok-social.mjs', connect: 'auth', aliases: [] },
  mastodon: { script: 'mastodon-social.mjs', connect: 'auth', aliases: [] },
  wordpress: { script: 'wordpress-social.mjs', connect: 'auth', aliases: ['wp'] },
  ghost: { script: 'ghost-social.mjs', connect: 'auth', aliases: [] },
  nostr: { script: 'nostr-social.mjs', connect: 'auth', aliases: [] },
  gbp: { script: 'gbp-social.mjs', connect: 'auth', aliases: ['google-business'] },
  // Radar (listening) lanes. bluesky has an app-password check (`auth`); the others need
  // no ceremony and are reachable through `run` only.
  bluesky: { script: 'bluesky-social.mjs', connect: 'auth', aliases: [], radar: true },
  'hacker-news': { script: 'hacker-news-social.mjs', connect: null, aliases: ['hn'], radar: true },
  github: { script: 'github-radar.mjs', connect: null, aliases: [], radar: true },
  feed: { script: 'feed-radar.mjs', connect: null, aliases: [], radar: true },
};

// The 14 publish lanes `pendpost connect` covers (the setup.mjs PLATFORMS set).
export const CONNECT_PLATFORMS = Object.keys(CLI_LANES).filter((p) => CLI_LANES[p].connect && !CLI_LANES[p].radar);

const ALIAS_INDEX = new Map();
for (const [platform, lane] of Object.entries(CLI_LANES)) {
  ALIAS_INDEX.set(platform, platform);
  for (const a of lane.aliases) ALIAS_INDEX.set(a, platform);
}

// script file name -> canonical platform (the reverse of CLI_LANES).
export const SCRIPT_TO_PLATFORM = Object.fromEntries(Object.entries(CLI_LANES).map(([p, l]) => [l.script, p]));

// Resolve a platform name or alias (case-insensitive) to { platform, script, connect,
// radar }, or null when it names no lane.
export function resolveLane(name) {
  const platform = ALIAS_INDEX.get(String(name || '').trim().toLowerCase());
  return platform ? { platform, ...CLI_LANES[platform] } : null;
}

// "youtube|yt, meta|facebook|fb|instagram|ig, ..." for help and error text.
export function laneList({ connectOnly = false } = {}) {
  return Object.entries(CLI_LANES)
    .filter(([, l]) => !connectOnly || l.connect)
    .map(([p, l]) => [p, ...l.aliases].join('|'));
}

const gitCache = new Map();
function isGitCheckout(root) {
  if (!gitCache.has(root)) gitCache.set(root, fs.existsSync(path.join(root, '.git')));
  return gitCache.get(root);
}

// The effective style: 'npx' or 'node'. Read from the env at call time (not cached) so a
// test or a config reload sees the change; an unknown value falls back to auto.
export function resolveCliStyle({ env = process.env, installRoot = INSTALL_ROOT } = {}) {
  const raw = String(env.PENDPOST_CLI_STYLE || '').trim().toLowerCase();
  if (raw === 'npx' || raw === 'node') return raw;
  return isGitCheckout(installRoot) ? 'node' : 'npx';
}

// Quote a path for a copy-paste shell line only when it needs it.
export function shellQuote(s, platform = process.platform) {
  const str = String(s);
  if (/^[A-Za-z0-9_\/.:@%+=,~-]+$/.test(str)) return str;
  if (platform === 'win32') return `"${str.replace(/"/g, '""')}"`;
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

const NODE_FORM = /^node\s+scripts\/([A-Za-z0-9._-]+\.mjs)(?:\s+(\S+))?([\s\S]*)$/;

// Turn ONE canonical command into the chosen style. Anything that is not a
// `node scripts/<mapped script> ...` command (e.g. `claude setup-token`, an unmapped
// script) is returned unchanged, as is every command in node style.
//   style: 'auto' | 'npx' | 'node' (default: PENDPOST_CLI_STYLE)
//   root:  the workspace dir to carry as --root in npx style (default: PENDPOST_ROOT)
export function cliCommand(cmd, { style, root, env = process.env, installRoot = INSTALL_ROOT } = {}) {
  if (typeof cmd !== 'string') return cmd;
  const effective = (style === 'npx' || style === 'node') ? style : resolveCliStyle({ env: style ? { PENDPOST_CLI_STYLE: style } : env, installRoot });
  if (effective !== 'npx') return cmd;
  const m = NODE_FORM.exec(cmd.trim());
  if (!m) return cmd;
  const platform = SCRIPT_TO_PLATFORM[m[1]];
  if (!platform) return cmd;
  const sub = m[2];
  const rest = (m[3] || '').replace(/\s+$/, '');
  const lane = CLI_LANES[platform];
  let out;
  if (!sub) out = `npx -y pendpost run ${platform}`;
  else if (lane.connect && sub === lane.connect) out = `npx -y pendpost connect ${platform}`;
  else out = `npx -y pendpost run ${platform} ${sub}`;
  out += rest;
  const ws = root === undefined ? env.PENDPOST_ROOT : root;
  if (ws && !/(^|\s)--root(\s|=)/.test(rest)) out += ` --root ${shellQuote(path.resolve(String(ws)))}`;
  return out;
}

// Rewrite every `cli` field of a playbook entry ({ steps:[{ cli? }] }) for display,
// leaving the source object untouched. Returns the input as-is when nothing changes.
export function playbookForDisplay(pb, opts) {
  if (!pb || !Array.isArray(pb.steps)) return pb;
  let changed = false;
  const steps = pb.steps.map((s) => {
    if (!s || typeof s.cli !== 'string') return s;
    const cli = cliCommand(s.cli, opts);
    if (cli === s.cli) return s;
    changed = true;
    return { ...s, cli };
  });
  return changed ? { ...pb, steps } : pb;
}
