// export.mjs - "Download this project": one zip with the posts and the history as tables, the pictures
// and videos, and a text that says what is in it. For the owner to read and to keep elsewhere; the copy
// that pendpost itself can read back is lib/backup.mjs. Both take what lib/project-copy.mjs lets in.
//
// One download at a time, in the background: publishing goes on. The half file carries .part and is
// removed when the download stops for any reason.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blueskyWebUrl } from './bluesky-post.mjs';
import { spawn } from 'node:child_process';
import { WORKSPACE_ROOT, errorBody, logLine } from './util.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { withClient } from './context.mjs';
import { clientRoot, readRegistry } from './multi-client.mjs';
import { getPosting } from './config.mjs';
import { ACTIVITY_CAP } from './scheduler.mjs';
import { makeT } from './i18n.mjs';
import { snapshotProject } from './project-copy.mjs';
import { writeZip } from './zip.mjs';
import { tableOfEverything } from './numbers-table.mjs';
import { followerRows } from './followers.mjs';

const isMock = () => String(process.env.PENDPOST_MODE || '').toLowerCase() === 'mock';
export function downloadsDir() {
  if (isMock()) { const d = path.join(WORKSPACE_ROOT, 'Downloads'); fs.mkdirSync(d, { recursive: true }); return d; }
  const d = path.join(os.homedir(), 'Downloads');
  return fs.existsSync(d) ? d : os.homedir();
}

export function projectEntry(id) {
  return (readRegistry()?.clients || []).find((c) => c.id === id) || (id === 'default' ? { id, displayName: 'Default' } : null);
}

// A spreadsheet program runs a cell that starts with one of these as a formula. An apostrophe in
// front keeps it text.
const RISKY = /^[\s\u0000-\u001f\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20|]/;
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (RISKY.test(s) || /^[\t\r\n]/.test(s)) s = `'${s}`;
  return /[",;\r\n\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// Excel splits a .csv at the list separator of the computer: a comma in the US, a semicolon in
// Switzerland and Germany. The one form it splits the same everywhere on a double click is
// UTF-16 (little endian, with its mark) with tabs between the cells.
export const csv = (rows) => Buffer.from(`\ufeff${rows.map((r) => r.map(csvCell).join('\t')).join('\r\n')}\r\n`, 'utf16le');

const OWN_TEXT = { x: 'xCaption', instagram: 'igCaption', facebook: 'fbCaption', linkedin: 'liCaption', bluesky: 'bskyCaption', mastodon: 'mastodonCaption', nostr: 'nostrCaption', telegram: 'tgCaption', discord: 'dcCaption', tiktok: 'ttCaption', reddit: 'redditText', pinterest: 'pinDescription', youtube: 'description' };
export const linkOf = (p, lane) => p.verify?.platforms?.[lane]?.permalink
  || { x: p.xPostId && `https://x.com/i/web/status/${p.xPostId}`, linkedin: p.liPostId && `https://www.linkedin.com/feed/update/${p.liPostId}`, youtube: p.ytVideoId && `https://youtu.be/${p.ytVideoId}`, bluesky: blueskyWebUrl(p.blueskyPostId), facebook: p.fbReelId ? `https://www.facebook.com/reel/${p.fbReelId}` : p.fbPostId && `https://www.facebook.com/${p.fbPostId}` }[lane]
  || ((p.platforms || []).length === 1 ? p.externalUrl : '') || '';
const mediaOf = (p) => [p.path || p.file, p.liDocument?.path, ...(p.mediaItems || []).map((m) => m.path || m.file)].filter(Boolean).map((f) => path.basename(f)).join('; ');

export function tables(snap) {
  const posts = [['campaign', 'post', 'network', 'type', 'planned_at', 'time_zone', 'approval', 'status', 'posted_at', 'link', 'title', 'text', 'post_link', 'first_comment', 'alt_text', 'media', 'last_error']];
  for (const c of snap.campaigns) for (const p of c.plan.posts) {
    for (const lane of (p.platforms || []).length ? p.platforms : ['']) {
      const failed = [...(p.attempts || [])].reverse().find((a) => a.platform === lane);
      posts.push([c.plan.name || c.id, p.id, lane, p.type || '', p.scheduledAt, c.plan.timezone, p.approval || 'draft', p.status || 'planned', p.postedAt, linkOf(p, lane), p.title, p[OWN_TEXT[lane]] || p.caption || p.body, p.link, p.firstComment, p.altText, mediaOf(p), p.status !== 'posted' && failed?.ok === false ? failed.errorCode : '']);
    }
  }
  const history = [['time', 'campaign', 'post', 'network', 'action', 'ok', 'error', 'by']];
  for (const a of snap.activity) history.push([a.ts, a.campaign, a.postId, a.platform, a.action, a.ok === false ? 'no' : 'yes', a.errorCode, a.actor]);
  return { posts: csv(posts), history: csv(history) };
}

// The name of a project as part of a file name.
export const slugOf = ({ id, name }) => (name || id).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id;

let job = null;
const view = (j) => j && ({ project: j.project, media: j.media, state: j.state, doneBytes: j.doneBytes, totalBytes: j.totalBytes, posts: j.posts, files: j.files, missing: j.missing, ...(j.file ? { file: j.file } : {}), ...(j.code ? { code: j.code } : {}), ...(j.needBytes ? { needBytes: j.needBytes } : {}) });

// What a download would hold, before it is made.
export function exportInfo({ project } = {}) {
  const entry = projectEntry(project);
  if (!entry) return errorBody('invalid_input', 'unknown project');
  try {
    const snap = withClient(clientRoot(project), () => snapshotProject(entry));
    const t = tables(snap);
    return {
      ok: true, project, posts: snap.campaigns.reduce((n, c) => n + c.plan.posts.length, 0), files: snap.media.length, missing: snap.missing.length,
      mediaBytes: snap.media.reduce((n, m) => n + m.bytes, 0), textBytes: Buffer.byteLength(t.posts) + Buffer.byteLength(t.history),
      history: snap.activity.length, historyFull: snap.activity.length >= ACTIVITY_CAP, job: job?.project === project ? view(job) : null,
    };
  } catch (err) { logLine('warn', `download of ${project}: ${err.message}`); return errorBody('manifest_error', 'the plans of this project cannot be read'); }
}

export const exportStatus = () => ({ ok: true, job: view(job) });

export function startExport({ project, media = true, dir = null, free = null } = {}) {
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance writes no files');
  if (job?.state === 'running') return errorBody('in_flight', 'another download is being made');
  const entry = projectEntry(project);
  if (!entry) return errorBody('invalid_input', 'unknown project');
  if (typeof media !== 'boolean') return errorBody('invalid_input', 'media must be true or false');
  let snap; let locale; let numbers; let followers;
  try { withClient(clientRoot(project), () => { snap = snapshotProject(entry); locale = getPosting().locale; numbers = tableOfEverything(locale)?.csv || null; const f = followerRows(); followers = f.length ? csv([['day', 'network', 'followers', 'rounded'], ...f.map(([d, n, c, r]) => [d, n, c, r ? 'yes' : 'no'])]) : null; }); } catch (err) {
    logLine('warn', `download of ${project}: ${err.message}`);
    return errorBody('manifest_error', 'the plans of this project cannot be read');
  }
  const t = makeT(locale);
  const files = media ? snap.media : [];
  const used = new Set();
  const name = (m) => { const b = path.basename(m.rel); let n = b; for (let i = 2; used.has(n.toLowerCase()); i += 1) n = b.replace(/(\.[^.]*)?$/, `-${i}$1`); used.add(n.toLowerCase()); return n; };
  const { posts, history } = tables(snap);
  const count = snap.campaigns.reduce((n, c) => n + c.plan.posts.length, 0);
  const missing = media ? [...snap.missing] : [];
  const entries = [
    { name: 'read-me.txt', text: `${t('export.readme', { name: entry.displayName || project, posts: count, history: snap.activity.length, cap: ACTIVITY_CAP, day: new Date().toISOString().slice(0, 10) })}\n${numbers ? `${t('export.readme.numbers')}\n` : ''}${followers ? `${t('export.readme.followers')}\n` : ''}${media ? `${t('export.readme.media')}\n` : ''}` },
    { name: 'posts.csv', text: posts }, { name: 'history.csv', text: history }, ...(numbers ? [{ name: 'numbers.csv', text: numbers }] : []), ...(followers ? [{ name: 'followers.csv', text: followers }] : []),
    // A picture can go while the file is being made (the cleanup after posting): listed, not fatal.
    ...files.map((m) => ({ name: `media/${name(m)}`, file: m.abs, gone: () => { missing.push(path.basename(m.rel)); j.missing += 1; j.files -= 1; j.totalBytes -= m.bytes; } })),
    { name: 'missing.txt', text: () => (missing.length ? `${t('export.missing')}\n\n${missing.join('\n')}\n` : null) },
  ];
  const slug = slugOf({ id: project, name: entry.displayName });
  const abort = new AbortController();
  const j = { project, media, state: 'running', doneBytes: 0, totalBytes: files.reduce((n, m) => n + m.bytes, 0), posts: count, files: files.length, missing: missing.length, abort };
  job = j;
  j.done = (async () => {
    let part = null;
    try {
      const to = dir || downloadsDir();
      const need = j.totalBytes + Buffer.byteLength(posts) + Buffer.byteLength(history) + (numbers?.length || 0) + (followers?.length || 0) + (1 << 20);
      const st = await fs.promises.statfs(to);
      const avail = free ?? Number(st.bavail) * Number(st.bsize);
      if (avail < need) { j.needBytes = need - avail; throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }
      // A half file from a run that was killed: nobody finishes it.
      for (const n of fs.readdirSync(to)) if (n.startsWith(`${slug}-`) && /-\d{4}-\d{2}-\d{2}(-\d+)?\.zip\.part$/.test(n)) await fs.promises.rm(path.join(to, n), { force: true }).catch(() => {});
      const base = `${slug}-${new Date().toISOString().slice(0, 10)}`;
      let file; for (let i = 1; ; i += 1) { file = path.join(to, `${base}${i > 1 ? `-${i}` : ''}.zip`); if (!fs.existsSync(file) && !fs.existsSync(`${file}.part`)) break; }
      part = `${file}.part`;
      await writeZip(part, entries, { signal: abort.signal, onBytes: (n) => { j.doneBytes += n; } });
      abort.signal.throwIfAborted();
      await fs.promises.rename(part, file);
      part = null;
      Object.assign(j, { state: 'done', file });
    } catch (err) {
      if (part) await fs.promises.rm(part, { force: true }).catch(() => {});
      if (abort.signal.aborted) j.state = 'cancelled';
      else { j.state = 'failed'; j.code = err.code === 'ENOSPC' ? 'full' : ['EACCES', 'EPERM', 'EROFS'].includes(err.code) ? 'denied' : 'failed'; logLine('warn', `download of ${project} failed: ${err.code || err.message}`); }
    }
    return view(j);
  })();
  return { ok: true, job: view(j) };
}

export const exportDone = () => job?.done || Promise.resolve(null);
export function cancelExport() { if (job?.state === 'running') job.abort.abort(); else job = null; return exportStatus(); }

// Show the finished file in Finder (or the file manager). Only the file of the last download.
export function revealExport() {
  if (job?.state !== 'done' || !fs.existsSync(job.file)) return errorBody('invalid_input', 'the file is no longer there');
  showFile(job.file);
  return { ok: true };
}
export function showFile(file) {
  if (isMock()) return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', ['-R', file]] : process.platform === 'win32' ? ['explorer', [`/select,${file}`]] : ['xdg-open', [path.dirname(file)]];
  try { const c = spawn(cmd, args, { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch { /* the path is on the screen */ }
}
