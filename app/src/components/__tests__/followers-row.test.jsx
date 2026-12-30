// Followers in the network rows (docs/ux/s3-reports-frame.md, F rows and the owner's pick "row").
// The answer has the form of followersFor in lib/followers.mjs (test/followers.test.mjs proves the form).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YEAR from './numbers-answer.fixture.json';
import Insights from '../Insights.jsx';
import AppToast, { hideToast } from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';

const DAYS = Array.from({ length: 10 }, (_, i) => `2026-12-${20 + i}`);
const net = (platform, counts, more = {}) => {
  const days = DAYS.map((day, i) => (counts[i] === null ? { day, count: null, why: 'not_read' } : { day, count: counts[i], account: 0 }));
  const k = days.filter((d) => d.count !== null); const change = k.at(-1).count - k[0].count;
  return { platform, since: '2026-09-01', count: k.at(-1).count, first: k[0], last: k.at(-1), change, state: change > 0 ? 'up' : change < 0 ? 'down' : 'same', missing: days.filter((d) => d.count === null).length, days, ...more };
};
const LIST = () => [
  net('instagram', [4754, 4760, null, null, 4771, 4780, 4790, 4800, 4805, 4812]),
  net('facebook', [2160, 2159, 2158, 2157, 2156, 2155, 2154, 2153, 2152, 2151]),
  net('youtube', Array(10).fill(4310), { rounded: 10 }),
  { platform: 'linkedin', since: null, problem: { why: 'needs_scope', needs: 'r_organization_social', at: null }, state: 'unknown', why: 'needs_scope' },
  net('telegram', [120, 120, 120, 121, 121, 122, 122, 122, 123, 123]),
];
let S; let calls;
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() });
beforeEach(() => {
  calls = [];
  S = { beta: { followers: true }, networks: LIST() };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const u = new URL(url, 'http://x'); const body = init?.body ? JSON.parse(init.body) : null;
    calls.push([u.pathname, body, u.search]);
    if (u.pathname === '/api/view-settings') { const s = { answer: true, networks: true, best: true, posts: true, tiles: false, chart: false, brought: false, table: false, audience: true, digest: true }; return json({ ok: true, page: 'numbers', sections: s, period: '30', first: 'views', defaults: { sections: s, period: '30', first: 'views' } }); }
    if (u.pathname === '/api/insights') return json(u.search ? structuredClone(YEAR) : { items: [], account: {}, metricLabels: {} });
    if (u.pathname === '/api/followers') return json({ ok: true, since: '2026-09-01', networks: S.networks, without: { x: 'costs', gbp: 'none' } });
    if (u.pathname === '/api/config') { if (body) Object.assign(S.beta, body.set.posting.beta); return json({ ok: true, rev: 1, posting: { insights: { meteredAuto: [] }, beta: { ...S.beta } } }); }
    if (/health/.test(u.pathname)) return json({ setup: { platforms: [] } });
    if (u.pathname === '/api/plans') return json({ campaigns: [] });
    return json({ ok: true });
  }));
});
afterEach(() => { hideToast(); cleanup(); vi.unstubAllGlobals(); });

const go = vi.fn();
const page = ({ locale = 'en', all = false } = {}) => render(<I18nProvider locale={locale}><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><ConfirmProvider><Insights active allClients={all} onNavigate={go} /><AppToast /></ConfirmProvider></TooltipProvider></QueryClientProvider></I18nProvider>);
const nets = () => screen.findByRole('region', { name: /Networks, typical post|Netzwerke, typischer Beitrag/ });
const row = async (p) => { const r = await nets(); await waitFor(() => expect(r.querySelector(`[data-followers]`)).toBeTruthy()); return r.querySelector(`[data-net="${p}"]`); };

describe('followers in the network rows', () => {
  it('B-1: off, nothing is asked and nothing stands there; the switch is in the gear', async () => {
    S.beta = {};
    page(); await nets();
    fireEvent.click(await screen.findByRole('button', { name: 'Settings of this page' }));
    const sw = await screen.findByRole('switch', { name: 'Followers over time' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(calls.some(([p]) => p === '/api/followers')).toBe(false);
    expect(document.querySelector('[data-followers]')).toBeNull();
    await waitFor(() => expect(sw.disabled).toBe(false));
    fireEvent.click(sw);
    await waitFor(() => expect(calls.find(([p, b]) => p === '/api/config' && b)?.[1].set.posting).toEqual({ beta: { followers: true } }));
    expect(await screen.findByText('pendpost reads your followers once a day from now on.')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-followers]')).toBeTruthy());
  });
  it('F-1, F-4, F-5: the count and its change, a fall with a minus, YouTube as "about"', async () => {
    const { container } = page();
    expect((await row('instagram')).textContent).toContain("4'812 followers, +58".replace("'", ','));
    expect((await row('facebook')).textContent).toContain('2,151 followers, \u22129');
    expect((await row('youtube')).textContent).toContain('about 4,310 followers');
    expect(await axeClean(container)).toHaveNoViolations();
  });
  it('F-6, F-8: a network without a count says why and never 0; one without a row still shows its followers', async () => {
    page();
    expect((await row('linkedin')).textContent).toContain('Followers: a permission is missing');
    expect((await row('gbp')).querySelector('[data-followers]')).toBeNull();
    expect((await row('telegram')).textContent).toContain('123 followers, +3');
    expect((await row('telegram')).textContent).toContain('pendpost reads no post numbers on Telegram.');
    fireEvent.click(await row('linkedin'));
    fireEvent.click(await screen.findByRole('button', { name: 'Connect again' }));
    expect(go).toHaveBeenCalledWith('setup', 'linkedin');
  });
  it('F-3, F-7: the chosen network shows its line, broken where a day was not read or the account changed', async () => {
    S.networks[0].days = S.networks[0].days.map((d, i) => (i > 7 ? { ...d, account: 1 } : d)); S.networks[0].otherAccountUntil = '2026-12-27';
    page();
    fireEvent.click(await row('instagram'));
    const card = await screen.findByRole('region', { name: 'Followers on Instagram' });
    expect(card.querySelectorAll('[data-line]').length).toBe(3);
    expect(card.querySelectorAll('[data-gap]').length).toBe(1);
    expect(card.textContent).toContain('2 days were not read.');
    expect(card.textContent).toMatch(/Another account was connected until (27 Dec|Dec 27)\./);
  });
  it('F-2: known only since last week says since when', async () => {
    const f = S.networks[0]; f.since = '2026-12-24'; f.days = f.days.map((d, i) => (i < 4 ? { day: d.day, count: null, why: 'before_first' } : d)); f.first = f.days[4]; f.missing = 0;
    page({ locale: 'de-CH' });
    fireEvent.click(await row('instagram'));
    expect((await screen.findByRole('region', { name: 'Follower auf Instagram' })).textContent).toMatch(/Gezählt seit 24\.12\. Frühere Zahlen gibt es nicht\./);
  });
  it('over all projects there is no count, and none is asked for', async () => {
    page({ all: true }); await nets();
    expect(document.querySelector('[data-followers]')).toBeNull();
    expect(calls.some(([p]) => p === '/api/followers')).toBe(false);
  });
});
