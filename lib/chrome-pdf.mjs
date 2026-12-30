// chrome-pdf.mjs - a page of HTML as a PDF, with the Chrome that is installed. No window, no network, a
// profile of its own that is thrown away. Chrome is spoken to over a pipe (its own remote protocol, no
// port), so the page can say when it is finished; the simple switch --print-to-pdf cannot wait.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LIMIT_MS = 60_000;
const fail = (code, message) => Object.assign(new Error(message), { code });

// pendpost can be stopped while Chrome prints. What that left behind goes away with the next report.
function sweep() {
  try {
    for (const f of fs.readdirSync(os.tmpdir())) if (f.startsWith('pendpost-report-')) {
      const dir = path.join(os.tmpdir(), f); try { if (Date.now() - fs.statSync(dir).mtimeMs > 10 * 60_000) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* somebody else's */ }
    }
  } catch { /* no reason to refuse a report */ }
}

// html: the page, `ready`: an expression whose promise says it is finished. Returns { pdf, value }.
export async function htmlToPdf({ bin, html, ready, signal = null, limitMs = LIMIT_MS }) {
  if (signal?.aborted) throw fail('stopped', 'stopped');
  sweep(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendpost-report-'));
  let chrome = null; let timer = null; let stop = null;
  try {
    const page = path.join(dir, 'report.html'); fs.writeFileSync(page, html, { mode: 0o600 });
    chrome = spawn(bin, [
      '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${path.join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--allow-file-access-from-files', '--password-store=basic', '--use-mock-keychain', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const [, , , to, back] = chrome.stdio; const waiting = new Map(); const events = new Map(); let id = 0; let rest = [];
    let broken; const gone = new Promise((_, reject) => {
      broken = () => reject(fail('failed', 'Chrome answered something unreadable'));
      chrome.on('error', (err) => reject(fail('no_browser', err.message))); chrome.on('exit', () => reject(fail('failed', 'Chrome closed before the PDF was finished')));
      to.on('error', () => {}); back.on('error', () => {});
      timer = setTimeout(() => reject(fail('failed', 'Chrome took too long')), limitMs);
      stop = () => reject(fail('stopped', 'stopped')); signal?.addEventListener('abort', stop, { once: true });
    });
    gone.catch(() => {});
    back.on('data', (chunk) => {
      let from = 0; let at;
      while ((at = chunk.indexOf(0, from)) >= 0) {
        let m; try { m = JSON.parse(Buffer.concat([...rest, chunk.subarray(from, at)]).toString('utf8')); } catch { broken(); return; } rest = []; from = at + 1;
        if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w?.reject(fail('failed', m.error.message)); else w?.resolve(m.result); } else events.get(m.method)?.();
      }
      if (from < chunk.length) rest.push(chunk.subarray(from));
    });
    let sessionId;
    const ask = (method, params = {}) => Promise.race([gone, new Promise((resolve, reject) => { id += 1; waiting.set(id, { resolve, reject }); to.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); })]);
    const { targetId } = await ask('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true }));
    await ask('Page.enable');
    const loaded = new Promise((r) => { events.set('Page.loadEventFired', r); });
    await ask('Page.navigate', { url: pathToFileURL(page).href });
    await Promise.race([loaded, gone]);
    const done = await ask('Runtime.evaluate', { expression: ready, awaitPromise: true, returnByValue: true });
    if (done.exceptionDetails) throw fail('failed', done.exceptionDetails.exception?.description || 'the page failed');
    const { data } = await ask('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, generateTaggedPDF: true });
    sessionId = undefined; ask('Browser.close').catch(() => {});
    await new Promise((r) => { const late = setTimeout(r, 3000); chrome.once('exit', () => { clearTimeout(late); r(); }); });
    return { pdf: Buffer.from(data, 'base64'), value: done.result.value };
  } finally {
    clearTimeout(timer); if (stop) signal?.removeEventListener('abort', stop);
    if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) await new Promise((r) => { const late = setTimeout(r, 3000); chrome.once('exit', () => { clearTimeout(late); r(); }); chrome.kill('SIGKILL'); });
    // Its helpers may still write for a moment. Whatever happens here, the PDF is not lost over it.
    for (let i = 0; i < 20; i += 1) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => { setTimeout(r, 150); }); } }
  }
}
