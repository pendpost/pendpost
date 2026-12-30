#!/usr/bin/env node
// test/own-text-blank.test.mjs - an own text of nothing but blanks is none: it is not stored, and
// a stored one from before does not stop the shared text (the Studio shows that text already).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-blank-'));
process.env.PENDPOST_ROOT = WS;
process.env.PENDPOST_MODE = 'mock';
const PLAN = path.join(WS, 'data', 'plans', 'c', 'post-plan.json');
fs.mkdirSync(path.dirname(PLAN), { recursive: true });
fs.writeFileSync(path.join(WS, 'data', 'plans', 'active-plans.json'), JSON.stringify({ plans: [{ id: 'c', path: 'data/plans/c/post-plan.json', active: true }] }));
const setPosts = (posts) => fs.writeFileSync(PLAN, JSON.stringify({ campaign: 'c', timezone: 'UTC', posts }));
const stored = (id) => JSON.parse(fs.readFileSync(PLAN, 'utf8')).posts.find((p) => p.id === id);

let pass = 0; let failures = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ok - ${m}`); } else { failures += 1; console.error(`  FAIL - ${m}`); } };
const { LANE_CAPTION_OVERRIDES: OWN, effectiveLaneText } = await import('../lib/capabilities.mjs');
const { createPost, updatePost } = await import('../lib/writes.mjs');
const { clearPlanStoreCache } = await import('../lib/plans.mjs');
const FUTURE = '2035-01-01T10:00:00Z';

try {
  for (const [lane, field] of Object.entries(OWN)) {
    ok(effectiveLaneText({ caption: 'all', [field]: ' \n\t ' }, lane) === 'all', `${lane}: blanks mean the shared text`);
    ok(effectiveLaneText({ caption: 'all', [field]: 'mine' }, lane) === 'mine', `${lane}: an own text stays`);
  }
  setPosts([]); clearPlanStoreCache?.();
  const blanks = Object.fromEntries(Object.values(OWN).map((f) => [f, '  \n ']));
  let r = await createPost({ campaign: 'c', actor: 'agent:x', post: { id: 'a', type: 'text', platforms: ['telegram', 'x'], scheduledAt: FUTURE, caption: 'all', ...blanks } });
  ok(r.ok && Object.values(OWN).every((f) => !(f in stored('a'))), 'an agent creates a post with blanks: nothing is stored');
  r = await updatePost({ campaign: 'c', postId: 'a', ifRev: r.rev, actor: 'agent:x', fields: { tgCaption: 'for Telegram' } });
  ok(r.ok && stored('a').tgCaption === 'for Telegram', 'a real own text is stored');
  r = await updatePost({ campaign: 'c', postId: 'a', ifRev: r.rev, actor: 'agent:x', fields: { tgCaption: '   ', xCaption: ' ' } });
  ok(r.ok && !('tgCaption' in stored('a')) && !('xCaption' in stored('a')), 'and blanks take it away again');

  r = await updatePost({ campaign: 'c', postId: 'a', ifRev: r.rev, actor: 'agent:x', fields: { xCaption: ' \u200b\u2800 ' } });
  ok(r.ok && !('xCaption' in stored('a')), 'characters nobody can see are blanks too');
  // Blanks an approved post has held for long, sent back as they were: the approval stays.
  setPosts([{ ...stored('a'), xCaption: '   ', approval: 'draft' }]);
  const { approvePost } = await import('../lib/writes.mjs');
  const { loadPlanStore } = await import('../lib/plans.mjs');
  const view = () => loadPlanStore().campaigns.find((c) => c.id === 'c').posts[0];
  await approvePost({ campaign: 'c', postId: 'a', actor: 'owner', force: true });
  ok(view().approval === 'approved', 'control: approved');
  r = await updatePost({ campaign: 'c', postId: 'a', ifRev: view().rev, actor: 'agent:x', fields: { xCaption: '   ', scheduledAt: '2031-01-01T00:00:00Z' } });
  ok(r.ok && view().approval === 'approved' && !view().editedSinceApproval, 'sent back unchanged with a new time, the post stays approved');

  // Stored before this rule: what each engine says it would send.
  const env = { ...process.env, X_ACCESS_TOKEN: 'x', X_TOKEN_EXPIRES_AT: String(Date.now() + 9e8), TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_CHANNEL_ID: '@x', DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/x', MASTODON_ACCESS_TOKEN: 'x', MASTODON_INSTANCE_URL: 'https://m.example' };
  delete env.PENDPOST_MODE;
  fs.writeFileSync(path.join(WS, '.env'), Object.entries(env).filter(([k]) => /^(X_|TELEGRAM_|DISCORD_|MASTODON_)/.test(k)).map(([k, v]) => `${k}=${v}\n`).join(''));
  for (const lane of ['x', 'telegram', 'discord', 'mastodon']) {
    setPosts([{ id: 'old', type: 'text', platforms: [lane], scheduledAt: '2020-01-01T00:00:00Z', approval: 'approved', status: 'planned', executionMode: 'fully-scheduled', caption: 'the shared text', [OWN[lane]]: '   ' }]);
    const out = spawnSync(process.execPath, [path.join(REPO, 'scripts', `${lane}-social.mjs`), 'publish-due', '--plan', PLAN, '--dry-run', '--actor', 'pendpost'], { cwd: REPO, env, encoding: 'utf8' });
    const said = out.stdout + out.stderr;
    ok(/\[dry\] old/.test(said) && !/no (tweet )?text/.test(said), `${lane}: a post stored with blanks sends the shared text (${(said.match(/.*old.*/) || [said.slice(0, 120)])[0]})`);
  }
  // The other four share the one resolver.
  for (const lane of Object.keys(OWN).filter((l) => !['instagram', 'facebook', 'linkedin'].includes(l))) {
    // Bluesky's words are chosen in lib/bluesky-post.mjs, for the check and the sending alike.
    const src = ['scripts/' + lane + '-social.mjs', ...(lane === 'bluesky' ? ['lib/bluesky-post.mjs'] : [])].map((f) => fs.readFileSync(path.join(REPO, f), 'utf8')).join('\n');
    ok(!new RegExp(`post\\.${OWN[lane]} \\|\\| post\\.caption`).test(src) && src.includes('effectiveLaneText'), `${lane}: the engine asks lib/capabilities.mjs`);
  }
  assert.ok(failures === 0, `${failures} assertion(s) failed`);
  console.log(`[own-text-blank] OK (${pass} assertions).`);
} catch (err) {
  console.error(`[own-text-blank] FAIL - ${err.stack || err.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(WS, { recursive: true, force: true });
}
