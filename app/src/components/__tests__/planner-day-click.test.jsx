import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WeekView, MonthView } from '../Planner.jsx';
import FilterBar from '../FilterBar.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { addDays, localDayKey, startOfWeek } from '../../lib/format.js';
import { firstFreeOn, plainTimeOn } from '../../lib/slots.js';

// Owner, 29.12.2026: posts of all days stand on one line, an empty place is no larger than a post,
// a click on it opens a new post on that day, and the platform logos have no name tooltip.
const NOW = new Date('2026-06-16T12:00:00'); // a Tuesday
const monday = startOfWeek(NOW);
const post = (id, day, h) => ({ campaign: 'c', id, type: 'text', platforms: ['x'], title: id, caption: id, scheduledAt: new Date(new Date(addDays(monday, day)).setHours(h, 0, 0, 0)).toISOString(), derivedState: 'scheduled', approval: 'approved' });
const show = (ui) => render(<QueryClientProvider client={new QueryClient()}><ConfirmProvider><TooltipProvider>{ui}</TooltipProvider></ConfirmProvider></QueryClientProvider>);
const base = { onSelect: () => {}, onMoveToDay: () => {}, loading: false, lane: {} };
const places = (c) => [...c.querySelectorAll('[data-new-on-day]')].map((el) => el.dataset.newOnDay);
const keys = (...n) => n.map((i) => localDayKey(addDays(monday, i)));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('week', () => {
  it('offers a place from today on, also under posts, and none on a day that is over', () => {
    const { container } = show(<WeekView {...base} posts={[post('a', 1, 17), post('b', 2, 17)]} weekStart={monday} onNewDay={() => {}} />);
    expect(places(container)).toEqual(keys(1, 2, 3, 4, 5, 6));
  });
  it('a click hands over the day', async () => {
    const onNewDay = vi.fn();
    const { container } = show(<WeekView {...base} posts={[post('a', 1, 17)]} weekStart={monday} onNewDay={onNewDay} />);
    await userEvent.click(container.querySelector(`[data-new-on-day="${keys(3)[0]}"]`));
    expect(onNewDay.mock.calls.map(([d]) => localDayKey(d))).toEqual(keys(3));
  });
  it('the header of today is as tall as the others: its underline takes no height', () => {
    const { container } = show(<WeekView {...base} posts={[post('a', 1, 17)]} weekStart={monday} />);
    const size = (el) => el.className.split(/\s+/).filter((c) => /^(m|p)[btxy]?-/.test(c)).join(' ');
    expect(new Set([...container.querySelectorAll('header')].map(size)).size).toBe(1);
    expect(container.querySelector('[aria-current="date"] .bg-brand.rounded-full').className).toContain('absolute');
  });
  it('a free slot stands at its own time between the posts, and replaces the place', () => {
    const at = post('x', 2, 12).scheduledAt;
    const { container } = show(<WeekView {...base} density="compact" posts={[post('early', 2, 9), post('late', 2, 17)]} weekStart={monday} freeSlots={[{ at, networks: [] }]} onNewAt={() => {}} onNewDay={() => {}} />);
    const names = [...container.querySelectorAll('section')][2].querySelectorAll('button');
    expect([...names].map((b) => b.getAttribute('aria-label').split(',')[0])).toEqual(['early', expect.stringMatching(/^New post/), 'late']);
    expect(places(container)).not.toContain(keys(2)[0]);
  });
  it('an empty coming week keeps its days, an empty past one does not', () => {
    const props = { ...base, posts: [post('a', 1, 17)], onNew: () => {}, onJump: () => {}, onNewDay: () => {} };
    const coming = show(<WeekView {...props} weekStart={addDays(monday, 7)} />);
    expect(coming.container.querySelectorAll('section.hidden')).toHaveLength(0);
    expect(places(coming.container)).toHaveLength(7);
    expect(screen.getByRole('button', { name: /go to/i })).toBeInTheDocument();
    coming.unmount();
    const past = show(<WeekView {...props} weekStart={addDays(monday, -7)} />);
    expect(past.container.querySelectorAll('section.hidden')).toHaveLength(7);
  });
});

it('month: every cell from today on opens a new post on its day', async () => {
  const onNewDay = vi.fn();
  const { container } = show(<MonthView {...base} posts={[post('a', 1, 17)]} monthAnchor={NOW} onNewDay={onNewDay} />);
  expect(places(container)[0]).toBe(localDayKey(NOW));
  await userEvent.click(container.querySelector(`[data-new-on-day="${keys(3)[0]}"]`));
  expect(localDayKey(onNewDay.mock.calls[0][0])).toBe(keys(3)[0]);
});

it('a platform logo keeps its name for screen readers and shows no tooltip', async () => {
  show(<FilterBar platforms={['instagram']} onTogglePlatform={() => {}} />);
  await userEvent.hover(screen.getByRole('button', { name: 'Instagram' }));
  await new Promise((r) => { setTimeout(r, 300); });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

describe('the time of a new post on a day', () => {
  const day = addDays(monday, 3);
  const h = (n, m = 0, d = day) => new Date(new Date(d).setHours(n, m, 0, 0)).toISOString();
  const answer = (slots) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, slots }), { status: 200, headers: { 'content-type': 'application/json' } })));
  it('is the first posting time nobody holds', async () => {
    answer([{ at: h(9), taken: { campaign: 'c', postId: 'a' } }, { at: h(17), taken: null }]);
    expect(await firstFreeOn(day)).toBe(h(17));
  });
  it('is nine when every posting time is held, or pendpost does not answer', async () => {
    answer([{ at: h(17), taken: { campaign: 'c', postId: 'a' } }]);
    expect(await firstFreeOn(day)).toBe(h(9));
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    expect(await firstFreeOn(day, { waitMs: 10 })).toBe(h(9));
  });
  it('today: a quarter of an hour that is still ahead, and none just before midnight', () => {
    expect(plainTimeOn(NOW, NOW.getTime())).toBe(h(12, 15, NOW));
    expect(plainTimeOn(NOW, Date.parse(h(23, 50, NOW)))).toBeNull();
  });
});
