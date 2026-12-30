// The numbers page (docs/ux/numbers-frame.md): one test per row of the story matrix that lives in the
// Studio. The answer is a real one of lib/numbers.mjs over invented posts, cut to a few rows; only
// the network is replaced, so the hooks, the stored choice and the way back are the real ones.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YEAR from './numbers-answer.fixture.json';
import Insights from '../Insights.jsx';
import AppToast, { hideToast } from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

const FIRST = { answer: true, networks: true, best: true, posts: true, tiles: false, chart: false, brought: false, table: false, audience: true, digest: true };
const copy = (o) => structuredClone(o);
let S; let calls;
const view = () => ({ ok: true, page: 'numbers', sections: { ...S.sections }, period: S.period, first: S.first, defaults: { sections: FIRST, period: '30', first: 'views' } });
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() });
function answer(url, init) {
  const u = new URL(url, 'http://x'); const body = init?.body ? JSON.parse(init.body) : null;
  if (init?.method === 'POST') calls.push([u.pathname, body]);
  if (S.down?.(u, body)) throw new TypeError('fetch failed');
  if (u.pathname === '/api/view-settings') {
    if (body) { if (body.reset) S.sections = { ...FIRST }; Object.assign(S.sections, body.sections); for (const k of ['period', 'first']) if (body[k]) S[k] = body[k]; }
    return json(view());
  }
  if (u.pathname === '/api/insights/table') return S.table;
  if (u.pathname === '/api/insights/refresh' || u.pathname === '/api/insights/fetch') return json(S.read);
  if (u.pathname === '/api/insights') {
    if (u.searchParams.has('course')) return json({ ok: true, course: [{ at: '2026-12-18T05:00:00.000Z', views: 900, reactions: 9 }, { at: '2026-12-29T05:00:00.000Z', views: 3381, reactions: 64 }] });
    if ([...u.searchParams].length) { calls.push(['numbers', Object.fromEntries(u.searchParams)]); return json(S.numbers); }
    return json(S.stored);
  }
  if (u.pathname === '/api/config') { if (body) S.posting = { ...S.posting, insights: { ...S.posting.insights, ...body.set.posting.insights } }; return json({ ok: true, rev: 1, posting: S.posting }); }
  if (u.pathname === '/api/digest') return json({ digest: '# Week', generatedAt: '2026-12-29T05:00:00Z' });
  if (u.pathname === '/api/plans') return json({ campaigns: [{ id: 'posts', posts: [{ ids: { xPostId: '1' }, postedAt: new Date().toISOString() }] }] });
  if (/health/.test(u.pathname)) return json({ setup: { platforms: S.platforms } });
  return json({ ok: true });
}
beforeEach(() => {
  calls = [];
  S = { sections: { ...FIRST }, period: '30', first: 'views', numbers: copy(YEAR), stored: { items: [], account: {}, metricLabels: {} }, posting: { insights: { meteredAuto: ['x'], countAfterDays: 7 } }, platforms: [{ platform: 'x', status: 'connected' }], read: { ok: true, results: [], failedLanes: [] }, table: json({ ok: true, name: 'numbers.csv', posts: 48 }) };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => answer(String(url), init)));
});
afterEach(() => { hideToast(); cleanup(); vi.unstubAllGlobals(); });

const go = vi.fn(); const openPost = vi.fn();
function page({ locale = 'en', all = false } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (l = locale) => <I18nProvider locale={l}><QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider><Insights active allClients={all} onNavigate={go} onOpenPost={openPost} /><AppToast /></ConfirmProvider></TooltipProvider></QueryClientProvider></I18nProvider>;
  const r = render(tree());
  return { ...r, qc };
}
const ready = () => screen.findByRole('region', { name: 'Networks, typical post' });
const section = (name) => screen.queryByRole('region', { name });
const net = (p) => S.numbers.networks.find((n) => n.platform === p);
const only = (...k) => { S.sections = Object.fromEntries(Object.keys(FIRST).map((x) => [x, k.includes(x)])); };
const row = (name) => screen.getByRole('region', { name: 'Networks, typical post' }).querySelector(`[data-net="${name}"]`);
const press = (name, at = screen) => fireEvent.click(at.getByRole('button', { name }));

describe('the page as it opens', () => {
  it('shows what he picked and nothing of the other two options', async () => {
    const { container } = page(); await ready();
    expect(screen.getByText(/a typical post does better on Instagram and YouTube, worse on Facebook, LinkedIn, X and Google\./)).toBeTruthy();
    expect(section('The posts')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Audience and Google searches/ }).getAttribute('aria-expanded')).toBe('false');
    for (const s of ['What came in, per network', 'What came in, over time', 'Where it came from', 'One table']) expect(section(s)).toBeNull();
    expect(await axeClean(container)).toHaveNoViolations();
  });
  it('P-2, P-7, P-7.2: what does not count says why, and a number that is not given is never 0', async () => {
    page(); await ready();
    expect(row('linkedin').textContent).toContain('3 count, 1 too young, 1 no number');
    expect(row('mastodon').textContent).toContain('Mastodon gives no views.');
    expect(row('mastodon').textContent).not.toMatch(/\b0\b/);
    const posts = section('The posts');
    expect(within(posts).getAllByText(/^so far, counts from/).length).toBeGreaterThan(3);
    expect(within(posts).getByText('no number')).toBeTruthy();
    expect(posts.querySelector('[class*="red-"]')).toBeNull();
  });
  it('P-7: reactions stand where views are not given', async () => {
    page(); await ready(); fireEvent.click(screen.getByRole('button', { name: 'Reactions' }));
    await waitFor(() => expect(row('mastodon').textContent).toContain('300% more'));
    expect(row('gbp').textContent).toContain('Google gives no reactions.');
  });
  it('P-1.1: another period is asked for, and the answer names what it is compared with', async () => {
    page(); await ready(); press(/^Period/);
    expect(await screen.findByText('Compared with Oct 31 to Nov 29.')).toBeTruthy();
    press(/Last 90 days/);
    await waitFor(() => expect(calls.some((c) => c[0] === 'numbers' && c[1].period === '90')).toBe(true));
  });
  it('P-1.2: an end before the start moves the other date along; a day to come is not taken', async () => {
    page(); await ready(); press(/^Period/); const [from, to] = [await screen.findByLabelText(/^From/), screen.getByLabelText(/^To/)];
    const asked = () => calls.filter((c) => c[0] === 'numbers' && c[1].from).map((c) => [c[1].from, c[1].to]);
    expect(from.max).toBe(S.numbers.today);
    fireEvent.change(to, { target: { value: '2026-11-10' } });
    await waitFor(() => expect(asked()).toEqual([['2026-11-10', '2026-11-10']]));
    fireEvent.change(to, { target: { value: '2027-05-01' } }); fireEvent.change(to, { target: { value: '' } });
    expect(asked()).toHaveLength(1);
  });
  it('L-3: many posts come 50 at a time, with how many there are', async () => {
    const [p] = S.numbers.posts; S.numbers.posts = Array.from({ length: 2000 }, (_, i) => ({ ...copy(p), id: `m${i}` })); only('posts');
    page(); const box = await screen.findByRole('region', { name: 'The posts' });
    expect(box.querySelectorAll('article')).toHaveLength(50); press(/50 more.*2,000/, within(box));
    expect(box.querySelectorAll('article')).toHaveLength(100);
  });
  it('P-10: a post of a campaign that is not active keeps its number and says it is no longer read', async () => {
    S.numbers.posts = [{ ...S.numbers.posts[0], campaignOff: true }]; page(); await ready();
    const art = section('The posts').querySelector('article'); fireEvent.click(within(art).getAllByRole('button')[0]);
    expect(await within(art).findByText(/The campaign is not active, so this post is no longer read/)).toBeTruthy();
  });
  it('P-3.1, P-3.2, P-9: no comparison without its reason', async () => {
    Object.assign(net('instagram').views, { state: 'no_post_before', percent: null, before: null });
    Object.assign(net('facebook').views, { state: 'few', percent: null });
    Object.assign(net('youtube').views, { state: 'before_unknown', why: 'before_build', percent: null, countedBefore: 1 });
    page(); await ready();
    expect(row('instagram').textContent).toContain('no post before');
    expect(row('facebook').textContent).toContain('too few to compare');
    expect(row('youtube').textContent).toContain('before: only 1 of 4 known');
    for (const p of ['instagram', 'facebook', 'youtube']) expect(row(p).textContent).not.toContain('%');
  });
  it('P-6: a post deleted on the network keeps its number and says so', async () => {
    page(); await ready();
    expect(within(section('The posts')).getByText(/deleted on Instagram/)).toBeTruthy();
  });
  it('L-1, L-4: best first, beside what is usual; a title keeps its own direction', async () => {
    page(); await ready(); const rows = [...section('The posts').querySelectorAll('article')];
    const times = within(section('The posts')).getAllByText(/^[\d.]+ times typical$/).map((e) => parseFloat(e.textContent));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(rows.every((r) => r.querySelector('[dir="auto"]'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Newest' }));
    await waitFor(() => expect(section('The posts').querySelector('article').textContent).toContain('Dec 28'));
  });
  it('L-2: a post opens to its course, its numbers and the way to it', async () => {
    page(); await ready(); const art = section('The posts').querySelector('article');
    fireEvent.click(within(art).getAllByRole('button')[0]);
    expect(await within(art).findByRole('img', { name: /so far/ })).toBeTruthy();
    press('Open the post', within(art)); expect(openPost).toHaveBeenCalled();
    expect(within(art).getByRole('link', { name: /Open on/ }).getAttribute('href')).toMatch(/^https:/);
  });
  it('a click on a network filters the posts, and one click brings all back', async () => {
    page(); await ready(); const all = section('The posts').querySelectorAll('article').length;
    fireEvent.click(row('facebook'));
    await waitFor(() => expect(section('The posts').querySelectorAll('article').length).toBe(2));
    press('Show all networks'); await waitFor(() => expect(section('The posts').querySelectorAll('article').length).toBe(all));
  });
});

describe('what stands in the way', () => {
  it('P-5: a stopped network is named with day, cause and the way out, also when everything is off', async () => {
    for (const all of [false, true]) {
      if (all) only();
      net('linkedin').stale = [{ project: 'default', since: '2026-12-11T05:00:00.000Z', reason: 'token' }];
      page();
      expect(await screen.findByText(/LinkedIn has given no numbers since Dec 11\. The login has expired\. The other networks are not affected\./)).toBeTruthy();
      press('Connect again'); expect(go).toHaveBeenLastCalledWith('setup', 'linkedin'); cleanup();
    }
  });
  it('P-8: X off is no number and no 0; switching on names the cost first and can be refused', async () => {
    const x = net('x'); x.off = true; for (const m of ['views', 'reactions']) x[m] = { typical: null, before: null, counted: 0, countedBefore: 0, missing: { off: 9 }, percent: null, state: 'off' };
    S.posting.insights.meteredAuto = [];
    page(); await ready();
    expect(row('x').textContent).toContain('X is off, because reading it costs X credit.');
    await waitFor(() => press('Switch on', within(row('x'))));
    let ask = await screen.findByRole('dialog'); expect(ask.textContent).toContain('uses X credit each day'); press('Not now', within(ask));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(calls.some((c) => c[0] === '/api/config')).toBe(false);
    press('Switch on', within(row('x'))); ask = await screen.findByRole('dialog'); press('Switch on', within(ask));
    await waitFor(() => expect(S.posting.insights.meteredAuto).toEqual(['x']));
    expect(calls.some((c) => /refresh|fetch/.test(c[0]))).toBe(false);
  });
  it('P-8: without a login at X the way goes to Setup', async () => {
    const x = net('x'); x.off = true; x.views = { ...x.views, state: 'off', typical: null }; S.platforms = [];
    page(); await ready(); press('Connect X', within(row('x'))); expect(go).toHaveBeenLastCalledWith('setup', 'x');
  });
  it('no answer: says so, keeps nothing half, and tries again', async () => {
    S.down = (u) => u.pathname === '/api/insights'; page();
    expect(await screen.findByText('The numbers could not be loaded', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryAllByText(/fetch failed|HTTP/).every((e) => e.classList.contains('sr-only'))).toBe(true);
    S.down = null; press('Try again'); expect(await ready()).toBeTruthy();
  });
  it('no post at all, and no post in this period', async () => {
    S.numbers = { ...S.numbers, total: 0, posts: [], networks: [] }; page();
    expect(await screen.findByText('No numbers yet')).toBeTruthy(); cleanup();
    S.numbers = { ...copy(YEAR), posts: [] }; page();
    expect(await screen.findByText('Nothing published in this period')).toBeTruthy();
    press('Show the last 90 days'); await waitFor(() => expect(calls.some((c) => c[1]?.period === '90')).toBe(true));
  });
  it('P-11: over all projects each post names its project; what belongs to one project is not offered', async () => {
    S.numbers.projects.push({ ...S.numbers.projects[0], id: 'b', name: 'Bakery' }); S.numbers.posts[0].project = 'b'; S.numbers.failed = [{ id: 'c', name: 'Courier' }];
    page({ all: true }); await ready();
    expect(section('The posts').textContent).toMatch(/· Bakery/);
    expect(screen.getByText(/The numbers of Courier could not be read/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Summary as text/ })).toBeNull();
    press('Settings of this page'); expect(await screen.findByText(/are set per project/)).toBeTruthy();
    expect(calls.find((c) => c[0] === 'numbers')[1].all).toBe('1');
  });
});

describe('reading now', () => {
  const read = async (what) => { press('Read the numbers now'); fireEvent.click(await screen.findByRole('button', { name: what })); };
  it('the free reading leaves X out and asks nothing', async () => {
    page(); await ready(); await read(/Free networks only/);
    await waitFor(() => expect(calls.find((c) => /insights\/(fetch|refresh)/.test(c[0]))[1].scope).toBe('free'));
    expect(await screen.findByText('The numbers are up to date.')).toBeTruthy();
  });
  it('everything names the cost first; refused, it reads nothing', async () => {
    page(); await ready(); await read(/Everything, X too/);
    const ask = await screen.findByRole('dialog', { name: /./ }); fireEvent.click(within(ask).getAllByRole('button').find((b) => b.textContent !== 'Read everything' && b.textContent));
    await waitFor(() => expect(screen.queryByText('Read everything')).toBeNull());
    expect(calls.some((c) => /insights\/(fetch|refresh)/.test(c[0]))).toBe(false);
    await read(/Everything, X too/); fireEvent.click(await screen.findByRole('button', { name: 'Read everything' }));
    await waitFor(() => expect(calls.find((c) => /insights\/(fetch|refresh)/.test(c[0]))[1].scope).toBe('all'));
  });
  it('what could not be read is named and never passed over with a "done"', async () => {
    S.read = { ok: true, results: [{ platform: 'youtube', ok: false, error: 'api_disabled', helpUrl: 'https://console.cloud.google.com/x' }], failedLanes: [{ lane: 'linkedin', reason: 'error' }] };
    page(); await ready(); await read(/Free networks only/);
    const notes = await waitFor(() => { const l = document.querySelectorAll('[data-note="read"]'); expect(l.length).toBe(2); return [...l].map((x) => x.textContent).join(' '); });
    expect(notes).toContain('LinkedIn'); expect(document.querySelector('a[href="https://console.cloud.google.com/x"]')).toBeTruthy();
    expect(screen.queryByText('The numbers are up to date.')).toBeNull();
  });
});

describe('a Google programming interface that is switched off', () => {
  it('without the exact address the way goes to the list of all of them', async () => {
    S.read = { ok: true, results: [{ platform: 'youtube', ok: false, error: 'api_disabled' }] };
    page(); await ready(); press('Read the numbers now'); fireEvent.click(await screen.findByRole('button', { name: /Free networks only/ }));
    expect((await screen.findByRole('link', { name: /turn on in google cloud/i })).getAttribute('href')).toBe('https://console.cloud.google.com/apis/library');
  });
});

describe('what this user wants to see', () => {
  const NAMES = { answer: 'The answer in one sentence', networks: 'Networks, typical post', best: 'Worked best', posts: 'The posts', tiles: 'What came in, per network', chart: 'What came in, over time', brought: 'Where it came from', table: 'One table', audience: 'Audience and Google searches', digest: 'Summary as text' };
  it('every section has its switch, a change shows at once and is stored by itself', async () => {
    page(); await ready(); press('Settings of this page');
    const box = await screen.findByRole('region', { name: 'What this page shows' });
    expect(within(box).getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual(Object.values(NAMES));
    fireEvent.click(within(box).getByRole('switch', { name: NAMES.tiles }));
    await waitFor(() => expect(section(NAMES.tiles)).toBeTruthy());
    expect(calls.filter((c) => c[0] === '/api/view-settings')).toEqual([['/api/view-settings', { page: 'numbers', sections: { tiles: true } }]]);
    fireEvent.click(within(box).getByRole('switch', { name: NAMES.tiles })); await waitFor(() => expect(section(NAMES.tiles)).toBeNull());
    expect(S.sections).toEqual(FIRST);
  });
  it('each section alone: it shows, and the others are gone', async () => {
    for (const k of Object.keys(NAMES)) {
      only(k); page();
      if (k === 'audience' || k === 'digest') expect(await screen.findByRole('button', { name: NAMES[k] })).toBeTruthy();
      else await waitFor(() => expect(section(NAMES[k])).toBeTruthy());
      expect(screen.queryByText('You have switched off every section of this page.')).toBeNull();
      for (const x of Object.keys(NAMES)) if (x !== k && x !== 'audience' && x !== 'digest') expect(section(NAMES[x])).toBeNull();
      cleanup();
    }
  });
  it('put away where it stands, with Undo', async () => {
    page(); await ready(); press('Put away: The posts');
    await waitFor(() => expect(section('The posts')).toBeNull());
    expect(await screen.findByText(/You find it in the settings of this page/)).toBeTruthy();
    press('Undo'); await waitFor(() => expect(section('The posts')).toBeTruthy()); expect(S.sections.posts).toBe(true);
  });
  it('everything off: one line with the way back', async () => {
    only(); page();
    expect(await screen.findByText('You have switched off every section of this page.')).toBeTruthy();
    press('Back to the default'); expect(await ready()).toBeTruthy(); expect(S.sections).toEqual(FIRST);
  });
  it('two windows: a change names only its own section, so the other window keeps its own', async () => {
    page(); await ready(); S.sections.table = true; // the other window
    press('Put away: Worked best');
    await waitFor(() => expect(section('One table')).toBeTruthy());
    expect(S.sections).toEqual({ ...FIRST, best: false, table: true });
  });
  it('cannot be stored: the section comes back and one line says so, with another try', async () => {
    page(); await ready(); S.down = (u, body) => u.pathname === '/api/view-settings' && Boolean(body);
    press('Put away: The posts');
    const again = await screen.findByRole('button', { name: 'Try again' }); expect(section('The posts')).toBeTruthy();
    S.down = null; fireEvent.click(again); await waitFor(() => expect(section('The posts')).toBeNull());
  });
  it('the settings do not answer: the page stands as it is at first', async () => {
    S.down = (u) => u.pathname === '/api/view-settings'; page();
    expect(await screen.findByRole('region', { name: 'The posts' }, { timeout: 4000 })).toBeTruthy(); expect(section('One table')).toBeNull();
  });
  it('period at the start and what is shown first are his, 3 or 7 days belong to the project', async () => {
    S.period = '90'; S.first = 'reactions'; page(); await ready();
    expect(calls.find((c) => c[0] === 'numbers')[1].period).toBe('90');
    expect(screen.getByText('Typical post after 7 days, in reactions')).toBeTruthy();
    press('Settings of this page'); fireEvent.click(await screen.findByRole('combobox', { name: /Count a post after/ })); fireEvent.click(await screen.findByRole('option', { name: '3 days' }));
    await waitFor(() => expect(S.posting.insights.countAfterDays).toBe(3));
  });
});

describe('what came in', () => {
  it('says what it counts, and gives no number where there is none', async () => {
    only('tiles'); page(); const s = await screen.findByRole('region', { name: 'What came in, per network' });
    expect(s.textContent).toContain('counts every post, old ones too');
    expect(s.textContent).toContain('Mastodon gives no views.'); expect(s.textContent).toContain('Gives only the sum of the last 30 days, so what came in is not known.');
    expect(within(s).queryAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'))).toEqual([]);
  });
  it('a tile chooses the network of the sections below', async () => {
    only('tiles', 'chart', 'brought'); page(); await screen.findByRole('heading', { name: /Instagram per day/ });
    fireEvent.click(screen.getByRole('button', { name: /^YouTube/ }));
    expect(await screen.findByRole('heading', { name: /YouTube per day/ })).toBeTruthy(); expect(screen.getByText('Where it came from on YouTube')).toBeTruthy();
  });
  it('without the tiles the sections carry their own choice, once', async () => {
    only('chart', 'brought'); page(); await screen.findByRole('heading', { name: /Instagram per day/ });
    expect(screen.getAllByRole('group', { name: 'Network' })).toHaveLength(1);
    press('Facebook'); expect(await screen.findByText('Where it came from on Facebook')).toBeTruthy(); cleanup();
    only('brought'); page(); await screen.findByText('Where it came from on Instagram'); expect(screen.getAllByRole('group', { name: 'Network' })).toHaveLength(1);
  });
  it('a day that was not read is hatched and named, never 0, and the table says the same', async () => {
    only('chart'); const list = net('instagram').over.list; list[0] = { ...list[0], views: null, reactions: null, why: 'not_read' };
    page(); const s = await screen.findByRole('region', { name: 'What came in, over time' });
    expect(s.querySelectorAll('[data-gap]')).toHaveLength(1);
    press('Show as numbers', within(s));
    const cells = [...s.querySelectorAll('tbody tr')].map((r) => r.children[1].textContent);
    expect(cells[0]).toBe('not read'); expect(cells.at(-1)).toBe('the day is not over yet');
  });
  it('part of the period, new network, before not known: each in words, without a percent', async () => {
    only('tiles'); const set = (p, o) => { net(p).cameIn.views = { now: 500, percent: null, ...o }; };
    set('instagram', { state: 'part', why: 'not_read', days: 3 }); set('facebook', { state: 'joined', from: '2026-12-12' }); set('youtube', { state: 'before_unknown', why: 'before_build' }); set('x', { state: 'part', why: 'not_read', days: 9, until: '2026-12-10' });
    page(); const s = await screen.findByRole('region', { name: 'What came in, per network' });
    for (const x of ['3 days not read', 'new since Dec 12', 'before: not known', 'until Dec 10']) expect(s.textContent).toContain(x);
    expect([...s.querySelectorAll('strong')].filter((x) => x.textContent === '500')).toHaveLength(4);
  });
  it('compared per day, a post not read, a campaign no longer read, projects known in part: each says so', async () => {
    only('tiles'); const set = (p, o) => { net(p).cameIn.views = { now: 500, percent: null, ...o }; };
    set('instagram', { before: 400, state: 'up', percent: 12, perDay: true }); set('facebook', { state: 'part', why: 'not_read', days: 1, missed: 3 }); set('youtube', { before: 900, state: 'campaign_off' }); set('x', { state: 'part', why: 'starts', days: 0, projects: 1 });
    net('linkedin').cameIn.views = { state: 'not_over' };
    page(); const s = await screen.findByRole('region', { name: 'What came in, per network' });
    for (const x of ['12% more per day', 'not every post was read', 'a campaign is no longer read', '1 project known only in part', 'What came in shows after the next daily reading.']) expect(s.textContent).toContain(x);
    expect(s.textContent).not.toMatch(/numbers\.|posts could not/);
  });
  it('"Where it came from" alone says that the period is only partly known', async () => {
    only('brought'); net('instagram').cameIn.views = { ...net('instagram').cameIn.views, percent: null, state: 'part', why: 'not_read', days: 3 };
    page(); expect((await screen.findByRole('region', { name: 'Where it came from' })).textContent).toContain('3 days not read');
  });
});

describe('numbers that are only partly known', () => {
  it('no percentage, and the reason in the row and in the sentence', async () => {
    const all = (o) => { for (const n of S.numbers.networks) if (n.views.state !== 'not_given') n.views = { ...n.views, percent: null, ...o }; };
    all({ state: 'now_part', counted: 3, missing: { not_read: 6, campaign_off: 1 } });
    Object.assign(net('youtube').views, { state: 'zero_before', before: 0, missing: {} });
    page(); await ready();
    expect(row('instagram').textContent).toContain('only 3 of 10 known'); expect(row('instagram').textContent).toContain('1 in a campaign that is not active');
    expect(row('youtube').textContent).toContain('before: 0');
    expect(screen.getByText('This cannot be compared, because part of the numbers was not read.')).toBeTruthy();
  });
  it('a percentage beside unknown posts before says how many are known', async () => {
    Object.assign(net('instagram').views, { state: 'up', percent: 20, countedBefore: 8, unknownBefore: 2 });
    page(); await ready(); expect(row('instagram').textContent).toContain('before: only 8 of 10 known');
  });
  it('the last known number of a post never reads like one that is still running', async () => {
    const p = S.numbers.posts.find((x) => x.platform === 'instagram');
    p.title = 'Lost one'; p.views = { after: null, why: 'not_read', times: null, soFar: 87 };
    page(); await ready(); press('Newest');
    expect(screen.getByText('Lost one').closest('article').textContent).toContain('last known, not read on day 7');
  });
});

describe('one table and the file', () => {
  it('shows every number of a network, folds the others, sorts; a missing number stands last both ways', async () => {
    only('table'); page(); const s = await screen.findByRole('region', { name: 'One table' });
    const rows = () => [...s.querySelectorAll('[role="row"]')].map((r) => r.textContent).filter((x) => /Dec/.test(x));
    expect(rows().length).toBeGreaterThan(4);
    press(/^Views/, within(within(s).getAllByRole('columnheader', { name: 'Views' })[0])); const down = rows();
    press(/^Views/, within(within(s).getAllByRole('columnheader', { name: 'Views' })[0])); const up = rows();
    expect(down[0]).not.toBe(up[0]); expect(down.at(-1)).toContain('counts from'); expect(up.at(-1)).toContain('counts from');
  });
  it('T-1, T-1.1: this period or everything, one click, and where it lies', async () => {
    page(); await ready(); press('Download as table'); fireEvent.click(await screen.findByRole('button', { name: /This period/ }));
    expect(await screen.findByText('numbers.csv, 48 posts, is in your Downloads.')).toBeTruthy();
    expect(calls.find((c) => c[0] === '/api/insights/table')[1]).toMatchObject({ period: '30' });
    press('Download as table'); fireEvent.click(await screen.findByRole('button', { name: /^Everythingsince/ }));
    await waitFor(() => expect(calls.filter((c) => c[0] === '/api/insights/table').at(-1)[1].period).toBe('all'));
  });
  it('T-6 and a full disk: no empty file, and the reason in words', async () => {
    S.table = json({ code: 'engine_failure', message: 'x', error: 'full' }, 507); page(); await ready(); press('Download as table'); fireEvent.click(await screen.findByRole('button', { name: /This period/ }));
    expect(await screen.findByText('The disk is full. The file was not saved.')).toBeTruthy(); cleanup(); hideToast();
    S.numbers = { ...copy(YEAR), posts: [] }; page(); await screen.findByText('Nothing published in this period'); press('Download as table');
    expect(await screen.findByText(/There is no post in this period/)).toBeTruthy(); expect(screen.queryByRole('button', { name: /This period/ })).toBeNull();
  });
});

describe('phone and German', () => {
  it('on a phone: fewer bars are asked for and the table has its own order choice', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: /max-width/.test(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    only('table', 'posts'); const { container } = page(); await screen.findByRole('combobox', { name: 'Sort by' });
    expect(calls.find((c) => c[0] === 'numbers')[1].narrow).toBe('1'); expect(await axeClean(container)).toHaveNoViolations();
  });
  it('de-CH: whole sentences, no English left', async () => {
    S.sections = Object.fromEntries(Object.keys(FIRST).map((k) => [k, true])); const { container } = page({ locale: 'de-CH' });
    expect(await screen.findByText(/Ein typischer Beitrag läuft im Vergleich zu vorher besser auf Instagram und YouTube/)).toBeTruthy();
    container.querySelectorAll('[dir="auto"]').forEach((e) => e.remove()); // the posts' own titles
    expect(container.textContent.match(/.{20}(ß|\b(posts|before|typical|counts)\b).{9}/)).toBeNull();
  });
});
