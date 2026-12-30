// The tab "Report" (docs/ux/s3-reports-frame.md): one test per row of the matrix that lives in the
// Studio. The answer is a real one of lib/report.mjs over invented posts. The paper itself is tried in
// test/report.test.mjs; here its frame is a stand-in that speaks the same messages.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NOV from './report-answer.fixture.json';
import YEAR from './numbers-answer.fixture.json';
import Insights from '../Insights.jsx';
import AppToast, { hideToast } from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

const SECTIONS = { answer: true, networks: true, best: true, posts: true, tiles: false, chart: false, brought: false, table: false, audience: true, digest: true };
let S; let calls;
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() });
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) if (v && typeof v === 'object' && !Array.isArray(v)) { a[k] = { ...a[k] }; merge(a[k], v); } else a[k] = v; return a; };
function report(q) {
  const r = structuredClone(S.report); const p = q.get('period');
  if (p && p !== 'last_month' && p !== '2026-11') { r.key = p; r.name = /^\d{4}-/.test(p) ? p : null; }
  if (q.get('from')) { r.key = `${q.get('from')}_${q.get('to')}`; r.name = null; }
  const c = S.posting.report || {}; r.settings = merge(r.settings, { ...c, words: undefined }); r.followersOn = S.posting.beta.followers === true;
  r.parts.words = (c.words?.[r.key] || '').trim() || null; r.empty = Object.values(r.settings.parts).every((v) => !v); return r;
}
async function answer(url, init) {
  const u = new URL(url, 'http://x'); const body = init?.body ? JSON.parse(init.body) : null;
  if (init?.method === 'POST') calls.push([u.pathname, body]);
  if (u.pathname === '/api/view-settings') return json({ ok: true, page: 'numbers', sections: SECTIONS, period: '30', first: 'views', defaults: { sections: SECTIONS, period: '30', first: 'views' } });
  if (u.pathname === '/api/report') { calls.push(['report', Object.fromEntries(u.searchParams)]); return S.down ? json({ code: 'engine_failure' }, 500) : json(report(u.searchParams)); }
  if (u.pathname === '/api/report/pdf') return typeof S.pdf === 'function' ? S.pdf() : S.pdf;
  if (u.pathname === '/api/config' && body && S.refuse) throw new TypeError('Failed to fetch');
  if (u.pathname === '/api/config') { if (body) merge(S.posting, body.set.posting); const id = u.searchParams.get('clientId'); return json({ ok: true, rev: 1, posting: id && S.of?.[id] ? S.of[id] : S.posting }); }
  if (u.pathname === '/api/insights') return json([...u.searchParams].length ? YEAR : { items: [], account: {}, metricLabels: {} });
  if (u.pathname === '/api/followers') return json({ ok: true, networks: [], projects: [] });
  if (u.pathname === '/api/clients') return json({ activeClientId: 'default', clients: S.clients });
  if (u.pathname === '/api/plans') return json({ campaigns: [] });
  if (/health/.test(u.pathname)) return json({ setup: { platforms: [] } });
  return json({ ok: true });
}
let wide;
beforeEach(() => {
  calls = []; wide = 1152;
  S = { report: structuredClone(NOV), posting: { beta: { reports: true, followers: true }, insights: {} }, clients: [{ id: 'default', displayName: 'Alpenrad', status: 'active' }, { id: 'berg', displayName: 'Bergbäckerei', status: 'active' }], pdf: json({ ok: true, name: 'alpenrad_report_2026-11.pdf', pages: 3 }) };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => answer(String(url), init)));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => wide);
});
afterEach(() => { hideToast(); cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const go = vi.fn(); const pickProject = vi.fn();
function page({ locale = 'en', all = false } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { qc, ...render(<I18nProvider locale={locale}><QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider><Insights active allClients={all} onNavigate={go} onOpenPost={() => {}} onOneProject={pickProject} /><AppToast /></ConfirmProvider></TooltipProvider></QueryClientProvider></I18nProvider>) };
}
const press = (name, at = screen) => fireEvent.click(at.getByRole('button', { name }));
const frames = () => [...document.querySelectorAll('iframe')];
const paper = () => frames().at(-1);
const tell = (m, f = paper()) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { pendpostReport: new URL(f.src).searchParams.get('id'), ...m }, source: f.contentWindow })); });
const open = async (o) => { const r = page(o); fireEvent.click(await screen.findByRole('button', { name: o?.locale === 'de-CH' ? 'Bericht' : 'Report' })); if (!o?.all) { await waitFor(() => expect(paper()).toBeTruthy()); tell({ kind: 'size', height: 3400 }); tell({ kind: 'ready', pages: 3 }); } return r; };
const saved = () => calls.filter(([p, b]) => p === '/api/config' && b?.set).map(([, b]) => b.set.posting);
const asked = () => calls.filter(([p]) => p === 'report').map(([, q]) => q);
const toast = (text) => screen.findByText(text);

describe('the tab', () => {
  it('B-1: off means no tab, and the switch stands in the gear', async () => {
    S.posting.beta = {}; page(); await screen.findByRole('region', { name: 'Networks, typical post' });
    expect(screen.queryByRole('button', { name: 'Report' })).toBeNull(); expect(asked()).toEqual([]);
    press('Settings of this page'); const s = await screen.findByRole('switch', { name: 'Reports' }); expect(s).not.toBeChecked(); fireEvent.click(s);
    await waitFor(() => expect(saved()).toEqual([{ beta: { reports: true } }])); expect(await screen.findByRole('button', { name: 'Report' })).toBeVisible();
  });
  it('R-1: opens with last month, on the paper of this project and nothing else', async () => {
    const { container } = await open(); const q = new URL(paper().src).searchParams;
    expect(asked()[0]).toEqual({ period: 'last_month' }); expect([q.get('clientId'), q.get('period'), q.get('language')]).toEqual(['default', '2026-11', 'en']); expect(paper().style.height).toBe('3400px');
    expect(screen.getByRole('button', { name: 'Period: November 2026' })).toBeVisible(); expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
    await axeClean(container, { iframes: false });
  });
  it('his box: one press takes a month or a quarter, the running ones say until today', async () => {
    await open(); const box = within(screen.getByRole('navigation', { name: 'Months and quarters' }));
    expect(box.getByRole('button', { name: 'November' })).toHaveAttribute('aria-pressed', 'true'); expect(box.getByRole('button', { name: /^December/ })).toHaveTextContent('until today');
    press('October', box); await waitFor(() => expect(asked().at(-1)).toEqual({ period: '2026-10' })); await waitFor(() => expect(box.getByRole('button', { name: 'October' })).toHaveAttribute('aria-pressed', 'true'));
    press('3rd quarter', box); await waitFor(() => expect(asked().at(-1)).toEqual({ period: '2026-Q3' })); expect(await screen.findByRole('button', { name: 'Period: 3rd quarter 2026' })).toBeVisible();
  });
  it('without room beside the paper the same months stand in the period field, once', async () => {
    wide = 812; await open(); expect(screen.queryByRole('navigation', { name: 'Months and quarters' })).toBeNull();
    press('Period: November 2026'); const w = within(await screen.findByRole('dialog', { name: 'Period' })); expect(w.getByRole('button', { name: 'November 2026' })).toHaveAttribute('aria-pressed', 'true');
    press('4th quarter 2026', w); await waitFor(() => expect(asked().at(-1)).toEqual({ period: '2026-Q4' }));
  });
  it('the period goes along to the numbers', async () => {
    await open(); press('October', within(screen.getByRole('navigation', { name: 'Months and quarters' }))); await waitFor(() => expect(asked().at(-1).period).toBe('2026-10'));
    press('Numbers'); expect(await screen.findByRole('button', { name: 'Period: October 2026' })).toBeVisible();
  });
  it('German', async () => { await open({ locale: 'de-CH' }); expect(screen.getByRole('navigation', { name: 'Monate und Quartale' })).toHaveTextContent('4. Quartal'); expect(new URL(paper().src).searchParams.get('language')).toBe('de'); expect(screen.getByText('Nicht im Bericht')).toBeVisible(); });
  it('pendpost does not answer: said, with a way on', async () => {
    S.down = true; page(); fireEvent.click(await screen.findByRole('button', { name: 'Report' })); expect(await screen.findByText('The report could not be loaded', {}, { timeout: 4000 })).toBeVisible();
    S.down = false; press('Try again'); await waitFor(() => expect(paper()).toBeTruthy());
  });
});

describe('what is in it', () => {
  it('R-2: the cross on the paper leaves a part out, Undo brings it back, and so does the button below', async () => {
    await open(); tell({ kind: 'leave', part: 'networks' }); await toast('Left out: Networks'); expect(saved().at(-1)).toEqual({ report: { parts: { networks: false } } });
    press('Undo'); await waitFor(() => expect(saved().at(-1)).toEqual({ report: { parts: { networks: true } } }));
    tell({ kind: 'leave', part: 'best' }); const out = within(screen.getByRole('region', { name: 'Not in the report' })); fireEvent.click(await out.findByRole('button', { name: 'Best posts' })); await waitFor(() => expect(saved().at(-1)).toEqual({ report: { parts: { best: true } } }));
  });
  it('the old pages stay until the new ones are drawn', async () => {
    await open(); const old = paper(); tell({ kind: 'leave', part: 'networks' }); await waitFor(() => expect(frames()).toHaveLength(2));
    expect(old).not.toHaveAttribute('aria-hidden'); expect(paper()).toHaveAttribute('aria-hidden', 'true'); const next = paper(); tell({ kind: 'ready', pages: 2 }, next); expect(frames()).toEqual([next]); expect(next).not.toHaveAttribute('aria-hidden');
  });
  it('a message that is not from the paper is nothing', async () => { await open(); act(() => { window.dispatchEvent(new MessageEvent('message', { data: { pendpostReport: new URL(paper().src).searchParams.get('id'), kind: 'leave', part: 'networks' }, source: window })); }); expect(saved()).toEqual([]); });
  it('his words are stored for their month while he writes, and the paper is not drawn again', async () => {
    await open(); const f = paper(); for (const text of ['Good', 'Good month', 'Good month ']) tell({ kind: 'words', text });
    await waitFor(() => expect(saved()).toEqual([{ report: { words: { '2026-11': 'Good month ' } } }]), { timeout: 3000 }); const n = asked().length; await waitFor(() => expect(asked().length).toBeGreaterThan(n - 1));
    await act(async () => { await new Promise((r) => { setTimeout(r, 100); }); }); expect(frames()).toEqual([f]);
  });
  it('words still on their way are stored before the paper changes or he takes another month', async () => {
    await open(); tell({ kind: 'words', text: 'Thanks' }); tell({ kind: 'leave', part: 'sum' }); await waitFor(() => expect(saved()).toEqual([{ report: { words: { '2026-11': 'Thanks' } } }, { report: { parts: { sum: false } } }]));
    tell({ kind: 'ready' }); tell({ kind: 'words', text: 'Thanks a lot' }); press('October', within(screen.getByRole('navigation', { name: 'Months and quarters' }))); await waitFor(() => expect(saved().at(-1)).toEqual({ report: { words: { '2026-11': 'Thanks a lot' } } }));
  });
  it('typed on the sheet of November while October is drawn: they are the words of November', async () => {
    await open(); const nov = paper(); press('October', within(screen.getByRole('navigation', { name: 'Months and quarters' }))); await waitFor(() => expect(frames()).toHaveLength(2));
    tell({ kind: 'words', text: 'For November' }, nov); await waitFor(() => expect(saved()).toEqual([{ report: { words: { '2026-11': 'For November' } } }]), { timeout: 3000 });
  });
  it('closed while he types: they go out when the page is opened again', async () => {
    localStorage.setItem('pendpost.report.unsent', JSON.stringify({ 'default|2026-11': { key: '2026-11', client: 'default', text: 'Half a sent' } })); await open();
    await waitFor(() => expect(saved()).toEqual([{ report: { words: { '2026-11': 'Half a sent' } } }])); await waitFor(() => expect(localStorage.getItem('pendpost.report.unsent')).toBeNull());
  });
  it('typed words lie in the browser until pendpost has them', async () => {
    await open(); tell({ kind: 'words', text: 'Hello' }); expect(localStorage.getItem('pendpost.report.unsent')).toContain('Hello'); await waitFor(() => expect(localStorage.getItem('pendpost.report.unsent')).toBeNull(), { timeout: 3000 });
  });
  it('words that could not be stored: no PDF without them, the next press sends them again', async () => {
    await open(); S.refuse = true; tell({ kind: 'words', text: 'Thanks' }); press('Save PDF'); await toast(/not saved/i); expect(calls.some(([p]) => p === '/api/report/pdf')).toBe(false);
    S.refuse = false; press('Save PDF'); await toast('alpenrad_report_2026-11.pdf is in Downloads'); expect(saved().at(-1)).toEqual({ report: { words: { '2026-11': 'Thanks' } } });
  });
  it('Undo writes into the project it is about, also after another one was opened', async () => {
    await open(); tell({ kind: 'leave', part: 'networks' }); await toast('Left out: Networks'); press('Undo'); await waitFor(() => expect(calls.filter(([p, b]) => p === '/api/config' && b?.set).map(([, b]) => b.clientId)).toEqual(['default', 'default']));
  });
  it('a period without a name of its own is asked for the way he chose it', async () => {
    S.report.period = 'this_year'; S.report.name = null; S.report.key = '2026'; await open(); expect(new URL(paper().src).searchParams.get('period')).toBe('this_year');
  });
  it('R-2.1: nothing chosen, no PDF; one press goes back to the default', async () => {
    S.posting.report = { parts: { words: false, sum: false, networks: false, followers: false, best: false } }; await open(); expect(screen.getByRole('button', { name: 'Save PDF' })).toBeDisabled();
    press('Back to the default'); await toast(/back to the default/); expect(saved().at(-1).report).toEqual(NOV.defaults); expect(saved().at(-1).report).not.toHaveProperty('words');
  });
  it('B-2: followers are off: said where the part would be, and switched on there', async () => {
    S.posting.beta.followers = false; await open(); fireEvent.click(await screen.findByRole('button', { name: /^Followers\s*is off$/ })); await waitFor(() => expect(saved().at(-1)).toEqual({ beta: { followers: true }, report: { parts: { followers: true } } }));
  });
  it('the settings of the report: language, best posts, colour, logo', async () => {
    await open(); press('Settings of the report'); expect(await screen.findByRole('dialog', { name: 'Settings of the report' })).toHaveTextContent('For Alpenrad'); for (const n of ['Language', 'Number of best posts', 'Colour', 'Logo on']) expect(screen.getByLabelText(n)).toBeVisible();
  });
});

describe('what only the owner reads', () => {
  it('R-3: the month still runs, the one before is one press away', async () => { Object.assign(S.report, { key: '2026-12', name: '2026-12', running: true, next: '2026-11' }); await open(); expect(screen.getByText('December is still running. The report shows it until today.')).toBeVisible(); press('Take November'); await waitFor(() => expect(asked().at(-1)).toEqual({ period: '2026-11' })); });
  it('R-5: nothing before the first month is offered', async () => { Object.assign(S.report, { key: '2026-12', name: '2026-12', running: true, next: '2026-11', periods: [{ key: '2026-Q4', months: ['2026-12'] }] }); await open(); expect(screen.queryByRole('button', { name: 'Take November' })).toBeNull(); });
  it('R-7: a network stopped, with the way to connect it', async () => { S.report.stopped = [{ platform: 'linkedin', since: '2026-11-10T05:00:00.000Z', reason: 'token' }]; await open(); expect(screen.getByText(/LinkedIn has given no numbers since/)).toBeVisible(); press('Connect again'); expect(go).toHaveBeenCalledWith('setup', 'linkedin'); });
  it('R-11: no logo, with the way to add one', async () => { S.report.project.logo = null; await open(); expect(screen.getByText('Alpenrad has no logo, so the name stands there.')).toBeVisible(); press('Add a logo'); expect(go).toHaveBeenCalledWith('clients'); });
  it('R-19: who made it, and the file', async () => { S.report.made = { at: '2026-12-01T08:12:00.000Z', by: 'agent:claude', file: 'alpenrad_report_2026-11.pdf' }; await open(); expect(screen.getByText(/^Claude made this report /)).toBeVisible(); press('Show the PDF'); await waitFor(() => expect(calls).toContainEqual(['/api/report/reveal', { clientId: 'default', made: '2026-11' }])); });
});

describe('the PDF', () => {
  const save = async () => { await open(); press('Save PDF'); };
  it('R-1: saved, with its name and a way to see it', async () => { await save(); await toast('alpenrad_report_2026-11.pdf is in Downloads'); expect(calls.find(([p]) => p === '/api/report/pdf')[1]).toEqual({ clientId: 'default', period: '2026-11', actor: 'owner' }); press('Show'); await waitFor(() => expect(calls).toContainEqual(['/api/report/reveal', { clientId: 'default' }])); });
  it('can be stopped while it is made', async () => { let end; S.pdf = () => new Promise((r) => { end = r; }); await save(); fireEvent.click(await screen.findByRole('button', { name: 'Making the PDF, stop' })); await waitFor(() => expect(calls.some(([p]) => p === '/api/report/stop')).toBe(true)); end(json({ code: 'engine_failure', error: 'stopped' }, 502)); await toast('Stopped. No PDF was saved.'); expect(await screen.findByRole('button', { name: 'Save PDF' })).toBeEnabled(); });
  it('R-17: no Chrome: said, and the print page opens', async () => { S.pdf = json({ code: 'not_configured', error: 'no_browser' }, 409); const w = vi.spyOn(window, 'open').mockReturnValue(null); await save(); await toast(/found no Chrome on this computer/); press('Open the print page'); const u = new URL(w.mock.calls[0][0], 'http://x'); expect([u.pathname, u.searchParams.get('period'), u.searchParams.has('id')]).toEqual(['/api/report/page', '2026-11', false]); });
  it.each([['full', 'The disk is full, so the PDF was not saved.'], ['denied', /may not write to your Downloads/], ['failed', 'The PDF could not be made.'], ['busy', /being made already/]])('R-17.1: %s, in one sentence, and once more', async (error, text) => { S.pdf = json({ code: 'engine_failure', error }, 502); await save(); await toast(text); S.pdf = json({ ok: true, name: 'x.pdf' }); press('Try again'); await toast('x.pdf is in Downloads'); });
});

it('R-18: over all projects he says whose, only those with reports on', async () => {
  S.of = { default: { beta: { reports: true } }, berg: { beta: {} } }; await open({ all: true }); expect(await screen.findByText('Whose report?')).toBeVisible(); expect(frames()).toEqual([]); expect(asked()).toEqual([]);
  expect(screen.queryByRole('button', { name: /Bergbäckerei/ })).toBeNull(); press(/^.*Alpenrad/); expect(pickProject).toHaveBeenCalledWith('default');
});
