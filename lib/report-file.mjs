// report-file.mjs - the report as a PDF in Downloads, for the owner and for an agent alike. Always a new
// file: what a client already has stays as it was. One report at a time per project, and it can be stopped.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { activeRoot } from './context.mjs';
import { htmlToPdf } from './chrome-pdf.mjs';
import { betaOn } from './config.mjs';
import { isDevReadonly } from './dev-mode.mjs';
import { chromeExecutable } from './engage-browser.mjs';
import { downloadsDir, showFile, slugOf } from './export.mjs';
import { REPORTS_OFF, reportFor } from './report.mjs';
import { reportPage } from './report-page.mjs';
import { REPORT_DEFAULTS, REPORT_PARTS } from './report-settings.mjs';
import { wordsFor, wrongLanguage } from './report-words.mjs';
import { appendActivity, getActivity } from './scheduler.mjs';
import { errorBody, logLine } from './util.mjs';

const jobs = new Map(); // root -> AbortController
const lastFile = new Map(); // root -> the file the owner saved last

// `owner`: the Studio asked. Anybody else is written into the activity, so the owner sees who made it.
// `dir`, `bin`, `now`: only for tests.
export async function makeReport({ period = null, from = null, to = null, language = null, actor = null, owner = false, dir = null, bin = undefined, now } = {}) {
  if (!betaOn('reports')) return REPORTS_OFF();
  if (isDevReadonly()) return errorBody('dev_readonly', 'the read-only dev instance writes no files');
  if (!owner && (typeof actor !== 'string' || !actor.trim())) return errorBody('invalid_input', 'actor is required: who makes this report');
  const wrong = wrongLanguage(language); if (wrong) return wrong;
  const report = reportFor({ period, from, to, ...(now ? { now } : {}) }); if (!report.ok) return report;
  if (report.empty) return errorBody('invalid_input', 'nothing is chosen for this report, so there is no PDF', { error: 'empty' });
  const chrome = bin === undefined ? chromeExecutable() : bin;
  if (!chrome) return errorBody('not_configured', 'no Chrome was found on this computer. The Studio offers the print page of the browser instead (Insights, Report).', { error: 'no_browser' });
  const root = activeRoot(); if (jobs.has(root)) return errorBody('in_flight', 'a report of this project is being made already', { error: 'busy', retryAfter: 5 });
  const job = new AbortController(); jobs.set(root, job);
  let part = null;
  try {
    const { pdf, value } = await htmlToPdf({ bin: chrome, html: reportPage(report, { language: language || undefined, file: (f) => pathToFileURL(f).href }), ready: 'window.reportDone', signal: job.signal });
    const base = path.join(dir || downloadsDir(), wordsFor(report, language || undefined).fileName(slugOf(report.project).slice(0, 80))); let file = null;
    part = `${base}.${process.pid}.part`; fs.writeFileSync(part, pdf);
    // link() refuses an existing name, so two makers never write over each other.
    for (let i = 1; !file; i += 1) { const name = `${base}${i > 1 ? `-${i}` : ''}.pdf`; if (fs.existsSync(name)) continue; try { fs.linkSync(part, name); } catch (err) { if (err.code === 'EEXIST') continue; if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(err.code)) throw err; fs.renameSync(part, name); } file = name; }
    if (owner) lastFile.set(root, file); else appendActivity({ action: 'report-made', ok: true, actor: actor.trim(), report: report.key, file: path.basename(file) });
    return { ok: true, file, name: path.basename(file), pages: value, period: report.key, from: report.from, to: report.to, project: report.project.name };
  } catch (err) {
    if (err.code === 'stopped') return errorBody('engine_failure', 'stopped, no file was written', { error: 'stopped' });
    logLine('warn', `report: ${err.code || ''} ${err.message}`);
    const error = err.code === 'ENOSPC' ? 'full' : ['EACCES', 'EPERM', 'EROFS'].includes(err.code) ? 'denied' : err.code === 'no_browser' ? 'no_browser' : 'failed';
    return errorBody('engine_failure', { full: 'the disk is full', denied: 'the folder Downloads may not be written', no_browser: 'Chrome could not be started', failed: 'the PDF could not be made' }[error], { error });
  } finally { jobs.delete(root); try { if (part) fs.rmSync(part, { force: true }); } catch { /* the folder refuses that too */ } }
}
export function stopReport() { const job = jobs.get(activeRoot()); job?.abort(); return { ok: true, stopped: Boolean(job) }; }

// What somebody else made of this period last, for the line above the paper.
export const madeByAgent = (key) => { const a = getActivity(1000).find((x) => x.action === 'report-made' && x.report === key); return a ? { at: a.ts, by: a.actor, file: a.file } : null; };
// Shows the owner's last file, or the one an agent made of this period. Never a path from outside.
export function revealReport({ made = null } = {}) {
  const agent = made ? madeByAgent(made) : null; const file = made ? agent && path.join(downloadsDir(), path.basename(agent.file)) : lastFile.get(activeRoot());
  if (!file || !fs.existsSync(file)) return errorBody('invalid_input', 'the file is no longer there', { error: 'gone' });
  showFile(file); return { ok: true };
}

// What the report says, for the tab and for an agent. An agent gets the followers without their single days.
export function readReportFor({ period = null, from = null, to = null } = {}, { rows = false } = {}) {
  const r = reportFor({ period, from, to }); if (!r.ok) return r;
  const made = madeByAgent(r.key);
  return rows ? { ...r, made, defaults: { ...REPORT_DEFAULTS, parts: REPORT_PARTS } } : { ...r, made, parts: { ...r.parts, ...(r.parts.followers ? { followers: r.parts.followers.map(({ days, ...f }) => f) } : {}) } };
}
// The paper itself: the preview of the tab (`edit`), or the page a browser prints without Chrome.
export function reportHtml({ period = null, from = null, to = null, language = null, id = null, dark = false } = {}) {
  const wrong = wrongLanguage(language); if (wrong) return wrong;
  const r = reportFor({ period, from, to }); if (!r.ok) return r;
  return { ok: true, html: reportPage(r, id ? { edit: { id: String(id).slice(0, 40), language: language || undefined, dark } } : { print: true }) };
}
