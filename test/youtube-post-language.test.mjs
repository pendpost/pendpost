#!/usr/bin/env node
// test/youtube-post-language.test.mjs - the per-post language for YouTube uploads, and the
// caption fields on create (both found 2026-12-11).
//
// A brand that posts in two languages from one channel had no way to say which language
// one video is in: buildMeta() took defaultLanguage/defaultAudioLanguage from the brand's
// content language only, so a German film of an English brand was declared English.
// post.language (a BCP-47 tag such as 'de' or 'de-CH') now wins for that one post. Proves:
//   HASH: the new content field does not move the hash of a post that never set it (the
//     upgrade trap, see test/youtube-category-synthetic.test.mjs); setting it does.
//   WRITE: createPost and updatePost keep the field, the DTO round-trips it, a value that
//     is not a language tag is refused with invalid_input naming the field, and setting it
//     on an approved post raises editedSinceApproval.
//   CAPTIONS: captionPath and captionLang were validated on create but dropped by the
//     create whitelist, so only a later update kept them. Create stores them now and the
//     DTO surfaces them; the captionPath file-shape rule still applies on create.
//   ENGINE: unset sends the brand language exactly as before; set wins for both snippet
//     fields (primary subtag); a real schedule dry run prints it; an edit of a published
//     video sends the post's language only when the post sets one.
//   CHECK: platform_validate carries advise.youtubeLanguage naming the tag that is sent.
//   MCP: plan_create_post lists language, captionPath and captionLang.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
let failures = 0;
function ok(cond, msg) {
  if (cond) { pass += 1; console.log(`  ok - ${msg}`); } else { failures += 1; console.error(`  FAIL - ${msg}`); }
}

const WS = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-yt-post-lang-'));
process.env.PENDPOST_ROOT = WS;
delete process.env.PENDPOST_MODE;

// The golden content hash of a representative LEGACY post, computed on develop @ 6fff9e25
// (the same post and value test/youtube-category-synthetic.test.mjs pins). It must not move.
const LEGACY = {
  id: 'legacy-yt-1', type: 'youtube-short', platforms: ['youtube', 'instagram'], caption: 'Legacy caption #pendpost',
  title: 'Legacy title', description: 'Legacy description', tags: 'a,b', file: 'legacy.mp4', firstComment: null,
  publishAsDraft: null, scheduledAt: '2026-07-01T07:00:00Z', approval: 'approved', status: 'planned',
};
const GOLDEN_SHORT = '4b4a0554e770';
const GOLDEN_SHA256 = 'edcc93c19ca6c1a0744d749fe77e633815143d52b068478603864335f7cd10a9';

const realFetch = globalThis.fetch;
try {
  // ===== HASH =====
  const { postContentHash, contentSha256, POST_CONTENT_FIELDS, LATE_OPTIONAL_FIELDS, loadPlanStore, postRev } = await import('../lib/plans.mjs');
  ok(POST_CONTENT_FIELDS.includes('language') && typeof LATE_OPTIONAL_FIELDS.language === 'function', 'language is a content field, kept out of the hash while unset');
  ok(postContentHash(LEGACY) === GOLDEN_SHORT && contentSha256(LEGACY) === GOLDEN_SHA256, `a post that never set language hashes as before (got ${postContentHash(LEGACY)})`);
  ok(postContentHash({ ...LEGACY, language: null }) === GOLDEN_SHORT && postContentHash({ ...LEGACY, language: '' }) === GOLDEN_SHORT, 'language null or empty hashes like unset');
  ok(postContentHash({ ...LEGACY, language: 'de' }) !== GOLDEN_SHORT && contentSha256({ ...LEGACY, language: 'de' }) !== GOLDEN_SHA256, 'setting language changes the hash (re-fingerprints)');

  // ===== WRITE =====
  const plansDir = path.join(WS, 'data', 'plans');
  fs.mkdirSync(path.join(plansDir, 'yt'), { recursive: true });
  fs.mkdirSync(path.join(WS, 'data', 'media'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'data', 'media', 'clip.mp4'), Buffer.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
  fs.writeFileSync(path.join(plansDir, 'active-plans.json'), JSON.stringify({ plans: [{ id: 'yt', path: 'data/plans/yt/post-plan.json', active: true }] }));
  const planAbs = path.join(plansDir, 'yt', 'post-plan.json');
  fs.writeFileSync(planAbs, JSON.stringify({ campaign: 'YT', timezone: 'UTC', posts: [] }));
  const w = await import('../lib/writes.mjs');
  const rawPost = (id) => JSON.parse(fs.readFileSync(planAbs, 'utf8')).posts.find((p) => p.id === id);
  const dto = (id) => loadPlanStore().campaigns.find((c) => c.id === 'yt').posts.find((p) => p.id === id);
  const base = { type: 'youtube-short', platforms: ['youtube'], title: 'T', description: 'D', path: 'data/media/clip.mp4', scheduledAt: '2099-01-01T09:00:00Z' };

  const created = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'de1', language: 'de-CH' } });
  ok(created.ok === true, `createPost accepts language (got ${JSON.stringify(created).slice(0, 200)})`);
  ok(rawPost('de1').language === 'de-CH', 'createPost persists language as written');
  ok(dto('de1').language === 'de-CH', 'the DTO round-trips language');
  const plain = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'plain' } });
  ok(plain.ok === true && !('language' in rawPost('plain')), 'an unset language is not persisted');
  ok(dto('plain').language === null, 'DTO default: language null (the brand language applies)');

  for (const [bad, why] of [['german', 'a word, not a tag'], ['d', 'one letter'], ['de CH', 'a space'], ['!!', 'punctuation'], ['de-', 'a dangling separator']]) {
    const res = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'bad', language: bad } });
    ok(res.ok !== true && res.code === 'invalid_input' && /language/.test(res.message) && /de-CH/.test(res.message), `create refuses language ${JSON.stringify(bad)} (${why}) naming the field and an example (got ${JSON.stringify(res)})`);
  }
  const badType = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'bad', language: 7 } });
  ok(badType.ok !== true && badType.code === 'invalid_input' && /language must be a string/.test(badType.message), 'a non-string language is refused');
  ok(!rawPost('bad'), 'a refused create writes nothing');
  for (const good of ['de', 'DE', 'pt-BR', 'pt_BR', 'zh-Hans', 'fil']) {
    ok(w.validateFieldValues({ language: good }) === null, `language ${JSON.stringify(good)} is accepted`);
  }
  ok(w.validateFieldValues({ language: '' }) === null && w.validateFieldValues({ language: null }) === null, 'empty or null language is accepted (it clears the field)');

  const upd = await w.updatePost({ campaign: 'yt', postId: 'plain', ifRev: postRev(rawPost('plain')), actor: 'owner', fields: { language: 'fr' } });
  ok(upd.ok === true && rawPost('plain').language === 'fr' && dto('plain').language === 'fr', `updatePost sets language (got ${JSON.stringify(upd).slice(0, 200)})`);
  const updBad = await w.updatePost({ campaign: 'yt', postId: 'plain', ifRev: upd.rev, actor: 'owner', fields: { language: 'not a tag' } });
  ok(updBad.ok !== true && updBad.code === 'invalid_input' && rawPost('plain').language === 'fr', 'updatePost refuses an invalid language and keeps the stored one');
  const cleared = await w.updatePost({ campaign: 'yt', postId: 'plain', ifRev: upd.rev, actor: 'owner', fields: { language: null } });
  ok(cleared.ok === true && !rawPost('plain').language && dto('plain').language === null, 'language null clears the field back to the brand language');

  // An approved post that gains a language re-fingerprints (editedSinceApproval).
  const planJson = JSON.parse(fs.readFileSync(planAbs, 'utf8'));
  const approved = planJson.posts.find((p) => p.id === 'plain');
  approved.approval = 'approved'; approved.approvalBy = 'owner'; approved.approvedContentHash = postContentHash(approved);
  fs.writeFileSync(planAbs, JSON.stringify(planJson));
  const edited = await w.updatePost({ campaign: 'yt', postId: 'plain', ifRev: postRev(approved), actor: 'owner', fields: { language: 'de' } });
  ok(edited.ok === true && edited.post.editedSinceApproval === true, `setting language on an approved post raises editedSinceApproval (got ${JSON.stringify(edited).slice(0, 200)})`);
  const reverted = await w.updatePost({ campaign: 'yt', postId: 'plain', ifRev: edited.rev, actor: 'owner', fields: { language: null } });
  ok(reverted.ok === true && reverted.post.editedSinceApproval !== true, 'clearing it again restores the approved fingerprint');

  // ===== CAPTIONS on create =====
  const capped = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'cap1', captionPath: 'data/captions/clip.de.srt', captionLang: 'de' } });
  ok(capped.ok === true, `createPost accepts captionPath + captionLang (got ${JSON.stringify(capped).slice(0, 200)})`);
  ok(rawPost('cap1').captionPath === 'data/captions/clip.de.srt' && rawPost('cap1').captionLang === 'de', `createPost stores captionPath + captionLang (got ${JSON.stringify(rawPost('cap1'))})`);
  ok(dto('cap1').captionPath === 'data/captions/clip.de.srt' && dto('cap1').captionLang === 'de', 'the DTO surfaces captionPath + captionLang');
  ok(!('captionPath' in rawPost('de1')) && !('captionLang' in rawPost('de1')) && dto('de1').captionPath === null && dto('de1').captionLang === null, 'unset caption fields are not persisted; the DTO reads null');
  const capBad = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'cap2', captionPath: '.env' } });
  ok(capBad.ok !== true && capBad.code === 'invalid_input' && /captionPath/.test(capBad.message) && !rawPost('cap2'), 'create still refuses a captionPath that is not a subtitle file');
  const capDot = await w.createPost({ campaign: 'yt', actor: 'agent:test', post: { ...base, id: 'cap2', captionPath: '.secrets/x.srt' } });
  ok(capDot.ok !== true && capDot.code === 'invalid_input', 'create still refuses a captionPath inside a dot directory');
  const capUpd = await w.updatePost({ campaign: 'yt', postId: 'cap1', ifRev: postRev(rawPost('cap1')), actor: 'owner', fields: { captionLang: 'en' } });
  ok(capUpd.ok === true && rawPost('cap1').captionLang === 'en' && rawPost('cap1').captionPath === 'data/captions/clip.de.srt', 'a later update still works and keeps the other caption field');

  // ===== CHECK (preflight advice) =====
  const pv = await w.platformValidate({ campaign: 'yt', postId: 'de1' });
  const yv = pv.platforms.youtube;
  const idx = (yv.warnings || []).findIndex((x) => /YouTube language de will be sent/.test(x));
  ok(idx >= 0, `Check names the language that will be sent, as the tag YouTube gets (got ${JSON.stringify(yv.warnings)})`);
  ok(idx >= 0 && yv.warningCodes[idx]?.code === 'advise.youtubeLanguage' && yv.warningCodes[idx]?.params?.language === 'de', 'the line carries the advise.youtubeLanguage code with the language param');
  const pvPlain = await w.platformValidate({ campaign: 'yt', postId: 'cap1' });
  ok(!(pvPlain.platforms.youtube.warnings || []).some((x) => /language/i.test(x)), 'a post without its own language gets no language line (the brand language stays silent)');
  ok(yv.ready === pvPlain.platforms.youtube.ready, 'the language line is advisory (never changes readiness)');
  const en = JSON.parse(fs.readFileSync(new URL('../app/src/locales/en.json', import.meta.url), 'utf8'));
  const de = JSON.parse(fs.readFileSync(new URL('../app/src/locales/de-CH.json', import.meta.url), 'utf8'));
  const copy = (pack, key) => pack[key] ?? Object.values(pack).find((v) => v && typeof v === 'object' && key in v)?.[key];
  ok(/\{language\}/.test(copy(en, 'blockers.advise.youtubeLanguage') || '') && /\{language\}/.test(copy(de, 'blockers.advise.youtubeLanguage') || ''), 'the advice has en + de-CH copy that names the language');

  // ===== ENGINE =====
  const { initMultiClient, clientRoot } = await import('../lib/multi-client.mjs');
  initMultiClient();
  const yt = await import('../scripts/yt-social.mjs');
  const cap = await import('../lib/capabilities.mjs');
  ok(yt.ytLanguageTag === cap.ytLanguageTag, 'the engine and authoring share one ytLanguageTag');
  ok(cap.isLanguageTag('de-CH') && cap.isLanguageTag('de') && !cap.isLanguageTag('') && !cap.isLanguageTag(null) && !cap.isLanguageTag('english!'), 'isLanguageTag accepts tags and refuses the rest');

  const brandOnly = yt.buildMeta({ title: 'T' }, { language: 'en' });
  ok(brandOnly.snippet.defaultLanguage === 'en' && brandOnly.snippet.defaultAudioLanguage === 'en', 'buildMeta: language unset sends the brand language in both fields (as before)');
  ok(JSON.stringify(yt.buildMeta({ title: 'T', language: null }, { language: 'fr' })) === JSON.stringify(yt.buildMeta({ title: 'T' }, { language: 'fr' }))
    && JSON.stringify(yt.buildMeta({ title: 'T', language: '' }, { language: 'fr' })) === JSON.stringify(yt.buildMeta({ title: 'T' }, { language: 'fr' })),
  'buildMeta: language null or empty is byte-identical to unset');
  const own = yt.buildMeta({ title: 'T', language: 'de-CH' }, { language: 'en' });
  ok(own.snippet.defaultLanguage === 'de' && own.snippet.defaultAudioLanguage === 'de', `buildMeta: the post language wins over the brand language, as its primary subtag (got ${own.snippet.defaultLanguage})`);
  const handEdited = yt.buildMeta({ title: 'T', language: 'not a tag' }, { language: 'de' });
  ok(handEdited.snippet.defaultLanguage === 'de', `buildMeta: an unusable language on a hand-edited plan falls back to the brand language, not to en (got ${handEdited.snippet.defaultLanguage})`);

  // A real schedule run (in-process dry run): English brand, one German film, one plain.
  const { getConfig, setConfig } = await import('../lib/config.mjs');
  const setRes = setConfig({ ifRev: getConfig().rev, actor: 'owner', set: { posting: { locale: 'en' } } });
  ok(setRes && setRes.ok !== false, 'config set: the brand posts in English');
  const root = clientRoot('default');
  const schedDir = path.join(root, 'data', 'plans', 'sched');
  fs.mkdirSync(schedDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'media'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'media', 'clip.mp4'), Buffer.alloc(1024));
  const schedPlan = path.join(schedDir, 'post-plan.json');
  const sched = { type: 'youtube-short', platforms: ['youtube'], scheduledAt: '2099-06-29T07:00:00Z', file: 'clip.mp4', path: 'data/media/clip.mp4', status: 'planned', executionMode: 'fully-scheduled', approval: 'approved', title: 'Hello', description: 'Words' };
  fs.writeFileSync(schedPlan, JSON.stringify({ campaign: 'sched', timezone: 'UTC', posts: [{ ...sched, id: 'film-de', language: 'de' }, { ...sched, id: 'film-en' }] }));
  const dryRun = async (only) => {
    const lines = [];
    const orig = console.log;
    console.log = (...a) => lines.push(a.join(' '));
    const prevRoot = process.env.PENDPOST_ROOT;
    process.env.PENDPOST_ROOT = root; // the scheduler spawns engines with the client root
    try { await yt.cmdSchedule({ plan: schedPlan, only, 'dry-run': true }); } finally { console.log = orig; process.env.PENDPOST_ROOT = prevRoot; }
    return lines.join('\n');
  };
  const outDe = await dryRun('film-de');
  ok(/language=de,/.test(outDe), `schedule sends the post language de for the German film of an English brand (got ${JSON.stringify(outDe.slice(-300))})`);
  const outEn = await dryRun('film-en');
  ok(/language=en,/.test(outEn), `the film without its own language keeps the brand language en (got ${JSON.stringify(outEn.slice(-300))})`);

  // Edit of a published video: the post's language goes out only when the post sets one.
  const current = { title: 'old', categoryId: '24', defaultLanguage: 'en', defaultAudioLanguage: 'en' };
  const editOwn = yt.editSnippet({ title: 'T', description: 'D', language: 'de-CH' }, current, { language: 'en' });
  ok(editOwn.defaultLanguage === 'de' && editOwn.defaultAudioLanguage === 'de', 'edit: a language set on the post corrects the published video');
  const editKeep = yt.editSnippet({ title: 'T', description: 'D' }, { ...current, defaultLanguage: 'fr', defaultAudioLanguage: 'fr' }, { language: 'en' });
  ok(editKeep.defaultLanguage === 'fr' && editKeep.defaultAudioLanguage === 'fr', "edit: without a post language the video's own language is kept (not the brand language)");
  const editNone = yt.editSnippet({ title: 'T', description: 'D' }, { title: 'old', categoryId: '24' }, { language: 'en' });
  ok(!('defaultLanguage' in editNone) && !('defaultAudioLanguage' in editNone), 'edit: without a post language a video that has none gets none');

  // ===== MCP =====
  const { TOOLS } = await import('../lib/mcp.mjs');
  const props = TOOLS.find((t) => t.name === 'plan_create_post').inputSchema.properties.post.properties;
  ok(props.language?.type === 'string' && /BCP-47/.test(props.language.description) && /de-CH/.test(props.language.description), 'plan_create_post lists language as a BCP-47 tag');
  ok(props.captionPath?.type === 'string' && props.captionLang?.type === 'string', 'plan_create_post lists captionPath and captionLang');
  const update = TOOLS.find((t) => t.name === 'plan_update_post');
  ok(/\blanguage\b/.test(update.description) && /captionPath/.test(update.description) && /captionLang/.test(update.description), 'plan_update_post names language, captionPath and captionLang');
} catch (e) {
  failures += 1;
  console.error('FAIL -', e.stack || e.message);
} finally {
  globalThis.fetch = realFetch;
  fs.rmSync(WS, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${failures} failed.`);
process.exit(failures ? 1 : 0);
