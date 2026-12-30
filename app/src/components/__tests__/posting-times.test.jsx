import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import AppToast, { hideToast } from '../AppToast.jsx';
import PlannerGear from '../PlannerGear.jsx';
import PostingTimes, { LeftPosts, whyText } from '../PostingTimes.jsx';
import { PostSuggestion } from '../TimeHints.jsx';
import { SlotField, SlotLines, useSlotSchedule } from '../SlotSchedule.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';
import { daysText, hoursAhead, slotOf, zoneName } from '../../lib/zone.js';
import { dropLeft } from '../../lib/postingTimes.js';

// "Posting times" and "Suggest a time" in the Studio against a small fake server that keeps the times
// (rows T and B of docs/ux/s3-times-frame.md; the rules themselves are tested on the engine).
const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.toISOString(); };
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const FIVE = ['mon', 'tue', 'wed', 'thu', 'fri'];
const ACCOUNTS = { meta: { configured: true, authenticated: true, pageId: '1', igUserId: '2' }, linkedin: { configured: true, authenticated: true } };
let server;
let sent;
const reset = () => {
  sent = [];
  server = {
    down: false,
    on: { slots: true, bestTime: false },
    planner: {},
    zone: HERE,
    times: { instagram: { '09:00': FIVE, '17:30': ['tue', 'thu'] }, linkedin: { '12:30': ['tue'] } },
    source: { instagram: 'fixed', linkedin: 'fixed' },
    guess: 'project',
    best: {},
    left: [],
    slots: { ok: true, at: at(1, 9), source: 'fixed', networks: ['instagram'], slots: [] },
    posts: [],
  };
};
const view = (n) => ({ network: n, source: server.source[n], guess: server.guess, times: server.times[n], perWeek: Object.values(server.times[n]).flat().length, ...(server.best[n] ? { best: server.best[n] } : {}) });
function answer(path, body, q) {
  if (path === '/api/accounts') return ACCOUNTS;
  if (path === '/api/config') return { rev: 'r', posting: { beta: server.on, planner: server.planner } };
  if (path === '/api/plans') return { campaigns: [{ id: 'winter', posts: server.posts }] };
  if (path === '/api/slots/times' && !body) return { ok: true, project: 'alp', on: server.on, timeZone: server.zone, firstTime: '09:00', networks: Object.keys(server.times).map(view) };
  if (path === '/api/slots/times') {
    const undo = [];
    for (const c of body.changes) {
      undo.push({ network: c.network, rows: server.source[c.network] === 'fixed' ? server.times[c.network] : null });
      c.set = Object.fromEntries(Object.entries(c.days || {}).map(([time, { add = [], remove = [] }]) => [time, ALL.filter((d) => add.includes(d) || (server.times[c.network][time]?.includes(d) && !remove.includes(d)))]));
      if (c.rows === null) server.source[c.network] = 'project';
      else {
        server.source[c.network] = 'fixed';
        const next = c.rows ? { ...c.rows } : { ...server.times[c.network] };
        for (const [time, days] of Object.entries(c.set || {})) { if (days.length) next[time] = days; else delete next[time]; }
        server.times[c.network] = next;
      }
    }
    return { ok: true, project: 'alp', changed: true, networks: body.changes.map((c) => view(c.network)), left: server.left, undo: { changes: undo } };
  }
  if (path === '/api/slots/moves') return { ok: true, moves: body.posts.map((p, i) => ({ ...p, scheduledAt: at(3 + i, 9), from: at(2, 17, 30) })), skipped: [] };
  if (path === '/api/slots') return { timeZone: server.zone, ...server.slots, ...(server.clash && q.after ? { clash: server.clash } : {}) };
  return { ok: true, ...(server.clash && body?.scheduledAt === at(3, 9) ? { clashes: [{ postId: 'a', clash: server.clash }] } : {}) };
}
beforeEach(() => {
  reset();
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(String(url), 'http://x');
    const body = init.body ? JSON.parse(init.body) : null;
    if (server.down && body) throw new TypeError('Failed to fetch');
    if (body) sent.push([pathname, structuredClone(body)]);
    return new Response(JSON.stringify(answer(pathname, body, Object.fromEntries(searchParams))), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { dropLeft('alp', [{ campaign: 'winter', postId: 'a' }, { campaign: 'winter', postId: 'b' }, { campaign: 'winter', postId: 'c' }]); hideToast(); vi.unstubAllGlobals(); });

function show(ui, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>{ui}<AppToast /></ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>);
}
const Window = (props) => <Popover open><PopoverTrigger>open</PopoverTrigger><PopoverContent aria-label="Posting times"><PostingTimes {...props} /></PopoverContent></Popover>;
const button = (name) => screen.findByRole('button', { name });
const changes = () => sent.filter(([p]) => p === '/api/slots/times').map(([, b]) => b.changes);

describe('the timetable (T-2)', () => {
  it('a day is one click, stored at once as the owner, with Undo', async () => {
    show(<Window />);
    await userEvent.click(await button('Friday 17:30'));
    await waitFor(() => expect(changes()).toEqual([[{ network: 'instagram', days: { '17:30': { add: ['fri'] } } }]]));
    expect(sent[0][1].actor).toBe('owner');
    expect(await screen.findByText('Instagram: Friday 17:30 added')).toBeInTheDocument();
    await userEvent.click(await button('Undo'));
    await waitFor(() => expect(server.times.instagram['17:30']).toEqual(['tue', 'thu']));
    await axeClean(document.body);
  });
  it('two quick clicks both count (T-2.5)', async () => {
    show(<Window />);
    const [wed, fri] = [await button('Wednesday 17:30'), await button('Friday 17:30')];
    wed.click(); fri.click();
    await waitFor(() => expect(server.times.instagram['17:30']).toEqual(['tue', 'wed', 'thu', 'fri']));
  });
  it('a time is changed in its field; a click elsewhere in the row takes it along', async () => {
    show(<Window />);
    const field = await screen.findByRole('textbox', { name: 'Time 17:30' });
    await userEvent.clear(field);
    await userEvent.type(field, '18.15{Enter}');
    await waitFor(() => expect(server.times.instagram).toEqual({ '09:00': FIVE, '18:15': ['tue', 'thu'] }));
    const again = await screen.findByRole('textbox', { name: 'Time 18:15' });
    await userEvent.clear(again);
    await userEvent.type(again, '19');
    await userEvent.click(await button('Friday 18:15'));
    await waitFor(() => expect(server.times.instagram).toEqual({ '09:00': FIVE, '19:00': ['tue', 'thu', 'fri'] }));
    expect(changes()).toHaveLength(2);
  });
  it('adds for Monday to Friday, says no to nonsense (T-2.3) and to a time that is there (T-2.2)', async () => {
    show(<Window />);
    const field = await screen.findByRole('textbox', { name: 'New time' });
    await userEvent.type(field, '25:00{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('For example 14:45');
    await userEvent.clear(field);
    await userEvent.type(field, '9{Enter}');
    expect(await screen.findByText('09:00 is there already')).toBeInTheDocument();
    expect(changes()).toEqual([]);
    await userEvent.type(field, '12:30{Enter}');
    await waitFor(() => expect(server.times.instagram['12:30']).toEqual(FIVE));
  });
  it('the first change to guessed times says that they are fixed now, and can be handed back', async () => {
    server.source.instagram = 'project';
    show(<Window />);
    expect(await screen.findByText(/Worked out from your posts/)).toBeInTheDocument();
    await userEvent.click(await button('Take 09:00 away'));
    expect(await screen.findByText('Instagram: these times are fixed now. Instagram: 09:00 taken away')).toBeInTheDocument();
    await userEvent.click(await button('Work it out from my posts again'));
    await waitFor(() => expect(changes().at(-1)).toEqual([{ network: 'instagram', rows: null }]));
  });
  it('the last time taken away says so (T-2.6)', async () => {
    server.times.instagram = {};
    show(<Window />);
    expect(await screen.findByText('Instagram has no time now, so there is no free slot.')).toBeInTheDocument();
  });
  it('not saved: says so in the window, times as before, Try again sends the same (T-2.4)', async () => {
    show(<Window />);
    const fri = await button('Friday 17:30');
    server.down = true;
    await userEvent.click(fri);
    expect(await screen.findByText(/Not saved, pendpost does not answer/)).toBeInTheDocument();
    expect(await button('Friday 17:30')).toHaveAttribute('aria-pressed', 'false');
    server.down = false;
    await userEvent.click(await button('Try again'));
    await waitFor(() => expect(server.times.instagram['17:30']).toContain('fri'));
    await waitFor(() => expect(screen.queryByText(/Not saved/)).toBeNull());
  });
  it('names the zone where this computer has another one (T-7)', async () => {
    server.zone = HERE === 'Asia/Tokyo' ? 'Europe/Zurich' : 'Asia/Tokyo';
    show(<Window />);
    expect(await screen.findByText(new RegExp(`Times in ${zoneName(server.zone)}\\. This computer is \\d+ hours`))).toBeInTheDocument();
  });
  it('shows what each time brought, and why a network has no suggestion', async () => {
    server.best = {
      instagram: { time: '17:30', ratio: 1.4, posts: 14, measured: 32, need: 10, byTime: { '09:00': { time: '09:00', posts: 18, ratio: 0.8 }, '17:30': { time: '17:30', posts: 14, ratio: 1.4 } } },
      linkedin: { silent: true, why: 'few', measured: 3, need: 20, byTime: { '12:30': { time: '12:30', posts: 3 } } },
    };
    show(<Window />);
    expect(await screen.findByText('1.4×')).toBeInTheDocument();
    await userEvent.click(await button(/^LinkedIn, 1 a week/));
    expect(await screen.findByText('No suggestion for LinkedIn yet: 3 posts, all times together, have numbers. It needs two times with 20 posts each.')).toBeInTheDocument();
    for (const why of ['billed', 'no_numbers', 'none', 'stale', 'few', 'one', 'even', 'usual']) for (const l of ['en', 'de-CH']) expect(whyText('x', { silent: true, why, measured: 4, need: 10, since: at(-20, 9) }, makeT(l))).toMatch(/X/);
  });
  it('a better time that is not one of his is added with one click (B-1.2)', async () => {
    server.best.instagram = { time: '19:00', ratio: 1.5, posts: 12, measured: 40, need: 10, byTime: {} };
    show(<Window />);
    await userEvent.click(await button('Add to my times'));
    await waitFor(() => expect(server.times.instagram['19:00']).toEqual(FIVE));
  });
});

describe('planned posts at a time that is gone (T-5)', () => {
  const left = (id, approved) => ({ campaign: 'winter', postId: id, title: id, scheduledAt: at(2, 17, 30), approved, networks: ['instagram'], time: '17:30', day: 'tue' });
  const take = async (list) => {
    server.left = list;
    server.posts = list.map((p) => ({ id: p.postId, scheduledAt: p.scheduledAt, status: 'planned', approval: p.approved ? 'approved' : 'draft' }));
    show(<Window />);
    await userEvent.click(await button('Take 17:30 away'));
  };
  it('counts them, names the approved ones, moves only the others unless he includes them (T-5.1)', async () => {
    await take([left('a', false), left('b', false), left('c', true)]);
    expect(await screen.findByText(/3 planned Instagram posts stay at 17:30, a time you took away\. 1 is approved\./)).toBeInTheDocument();
    expect(sent.some(([p]) => /reschedule/.test(p))).toBe(false);
    await userEvent.click(await button('Move the 2 not approved'));
    await waitFor(() => expect(sent.find(([p]) => p === '/api/slots/moves')[1].posts.map((p) => p.postId)).toEqual(['a', 'b']));
    expect(await screen.findByText(/^2 posts moved to free slots/)).toBeInTheDocument();
  });
  it('leaves them on request, and a time that comes back clears the line', async () => {
    await take([left('a', false)]);
    await userEvent.click(await button('Leave'));
    expect(screen.queryByText(/1 planned Instagram post stays/)).toBeNull();
    await userEvent.click(await button('Undo'));
    expect(await screen.findByText(/1 planned Instagram post stays at 17:30/)).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'New time' });
    await userEvent.type(field, '17:30{Enter}');
    await waitFor(() => expect(screen.queryByText(/1 planned Instagram post stays/)).toBeNull());
  });
  it('a thread with one approved part counts as approved, a post that left the network not at all', async () => {
    server.left = [left('a', false), left('b', false), left('c', false)];
    server.posts = [
      { id: 'a', scheduledAt: at(2, 17, 30), approval: 'draft', platforms: ['instagram'] },
      { id: 'a2', xReplyTo: 'a', scheduledAt: at(2, 17, 30), approval: 'approved', platforms: ['instagram'] },
      { id: 'b', scheduledAt: at(2, 17, 30), approval: 'draft', platforms: ['instagram'] },
      { id: 'c', scheduledAt: at(2, 17, 30), approval: 'draft', platforms: ['linkedin'] },
    ];
    show(<Window />);
    await userEvent.click(await button('Take 17:30 away'));
    expect(await screen.findByText(/2 planned Instagram posts stay at 17:30, a time you took away\. 1 is approved\./)).toBeInTheDocument();
    await userEvent.click(await button('Move the one not approved'));
    await waitFor(() => expect(sent.find(([p]) => p === '/api/slots/moves')[1].posts.map((p) => p.postId)).toEqual(['b']));
  });
  it('a slot somebody took in the meantime: the post goes on to the next free one', async () => {
    server.clash = [{ campaign: 'winter', postId: 'z', title: 'z', platforms: ['instagram'] }];
    server.slots = { ...server.slots, at: at(9, 9) };
    await take([left('a', false)]);
    await userEvent.click(await button('Move it'));
    await waitFor(() => expect(sent.filter(([, b]) => b.scheduledAt).map(([, b]) => b.scheduledAt)).toEqual([at(3, 9), at(9, 9)]));
  });
  it('shows nothing where there is nothing', () => {
    const { container } = show(<LeftPosts project="alp" />);
    expect(container.querySelector('[data-left-posts]')).toBeNull();
  });
});

describe('the gear (T-1)', () => {
  const Gear = () => <PlannerGear open onOpenChange={() => {}} project="Alpenrad" />;
  it('off: two switches with their "Beta", the old rows as today, nothing else', async () => {
    server.on = {};
    show(<Gear />);
    expect(await screen.findByRole('switch', { name: 'Fixed posting times' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Suggest a time' })).not.toBeChecked();
    expect(screen.getByText('What counts as a posting time')).toBeInTheDocument();
    expect(screen.queryByText('Set times')).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Fixed posting times' }));
    await waitFor(() => expect(sent[0][1].set || sent[0][1]).toMatchObject({ posting: { beta: { slots: true } } }));
    expect(await screen.findByText('Fixed posting times: On. Planned posts stay where they are.')).toBeInTheDocument();
  });
  it('on: the guess rows leave, and "Set times" opens the timetable in the same place', async () => {
    show(<Gear />);
    await userEvent.click(await button('Set times'));
    expect(screen.queryByText('What counts as a posting time')).toBeNull();
    expect(await button('Friday 17:30')).toBeInTheDocument();
  });
});

function Write({ platforms = ['instagram'], out = {} }) {
  const slot = useSlotSchedule({ campaign: 'winter', platforms });
  out.slot = slot;
  return <><SlotField slot={slot} campaign="winter" platforms={platforms} label="Schedule" /><SlotLines slot={slot} campaign="winter" /></>;
}
describe('under the time of a new post', () => {
  it('B-1: offers the better time with its count, takes it only on a click', async () => {
    const out = {};
    server.slots.suggestion = { at: at(2, 17, 30), time: '17:30', networks: ['instagram'], ratio: 1.4, posts: 14 };
    show(<Write out={out} />);
    expect(await screen.findByText(/did better so far on Instagram: 1\.4 times the usual reactions, from 14 posts\./)).toBeInTheDocument();
    expect(out.slot.toSend).toBe('next');
    await userEvent.click(await button('Take this time'));
    expect(out.slot.toSend).toBe(at(2, 17, 30));
    expect(screen.queryByRole('button', { name: 'Take this time' })).toBeNull();
  });
  it('B-1.1: the free slot is that time already: the reason, no button', async () => {
    server.slots.suggestion = { at: at(1, 9), time: '09:00', networks: ['instagram'], ratio: 1.4, posts: 14, same: true };
    show(<Write />);
    expect(await screen.findByText(/did better so far/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take this time' })).toBeNull();
  });
  it('B-2: silent is silent', async () => {
    server.slots.suggestion = { silent: true, why: { instagram: 'few' } };
    const { container } = show(<Write />);
    await screen.findByText('Schedule: next free slot');
    expect(container.querySelector('[data-suggestion], [data-slot-note]')).toBeNull();
  });
  it('T-3.1: another network: nothing is said about the old one while the answer is on its way', async () => {
    server.slots.suggestion = { at: at(2, 17, 30), time: '17:30', networks: ['instagram'], ratio: 1.4, posts: 14 };
    const out = {};
    const { rerender } = show(<Write out={out} />);
    await button('Take this time');
    const wrap = (ui) => rerender(ui);
    wrap(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nProvider locale="en"><TooltipProvider><ConfirmProvider><Write out={out} platforms={[]} /></ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>);
    expect(screen.queryByRole('button', { name: 'Take this time' })).toBeNull();
  });
  it('T-3.2: no shared time: says whose it is, and adds it to the other network on its other days too', async () => {
    const { time, day } = slotOf(server.slots.at, HERE);
    server.times.linkedin = { [time]: [day === 'mon' ? 'tue' : 'mon'] };
    show(<Write platforms={['instagram', 'linkedin']} />);
    expect(await screen.findByText('Instagram and LinkedIn never share a time. This one is from Instagram.')).toBeInTheDocument();
    await userEvent.click(await button(new RegExp(`^Also use .* ${time} for LinkedIn`)));
    await waitFor(() => expect(server.times.linkedin[time]).toHaveLength(2));
  });
  it('T-3.5: all taken: until when, and a way to add a time', async () => {
    server.slots = { ...server.slots, at: at(15, 9), full: true };
    show(<Write />);
    expect(await screen.findByText(/^Every Instagram time is taken until /)).toBeInTheDocument();
    await userEvent.click(await button('Add a time'));
    expect(await button('Add for Mon to Fri')).toBeInTheDocument();
  });
  it('T-2.6, T-3: no time at all: says so, sends nothing by itself', async () => {
    const out = {};
    server.slots = { ok: true, at: null, source: 'fixed', networks: [], noTimes: true };
    show(<Write out={out} />);
    expect(await screen.findByText(/^No free time for Instagram\./)).toBeInTheDocument();
    expect(out.slot.toSend).toBe(null);
  });
  it('T-3.4: a day without a time says so; the link opens the timetable', async () => {
    show(<Write />);
    await userEvent.click(await button(/Tomorrow · /));
    expect(await screen.findByText(/^No time on \w+days$/)).toBeInTheDocument();
    await userEvent.click(await button('Change my posting times'));
    expect(await button('Add for Mon to Fri')).toBeInTheDocument();
  });
  it('T-7: both clocks show where they differ', async () => {
    server.zone = HERE === 'Asia/Tokyo' ? 'Europe/Zurich' : 'Asia/Tokyo';
    show(<Write />);
    expect(await screen.findByText(new RegExp(`\\d\\d:\\d\\d.* in ${zoneName(server.zone)}$`))).toBeInTheDocument();
    expect(hoursAhead(HERE)).toBe(0);
  });
});

describe('a planned post', () => {
  const post = { id: 'p', campaign: 'winter', platforms: ['instagram'], approval: 'draft', scheduledAt: at(3, 9) };
  it('moves to the suggested time on a click, and hears nothing when it stands there already', async () => {
    server.slots.suggestion = { at: at(2, 17, 30), time: '17:30', networks: ['instagram'], ratio: 1.4, posts: 14 };
    const { unmount } = show(<PostSuggestion post={post} platforms={['instagram']} />);
    await userEvent.click(await button('Take this time'));
    await waitFor(() => expect(sent.some(([, b]) => b.scheduledAt === at(2, 17, 30))).toBe(true));
    unmount();
    const { container } = show(<PostSuggestion post={{ ...post, scheduledAt: at(5, 17, 30) }} platforms={['instagram']} />);
    await new Promise((r) => { setTimeout(r, 50); });
    expect(container.querySelector('[data-suggestion]')).toBeNull();
  });
});

it('weekdays in words', () => {
  const [en, de] = [makeT('en'), makeT('de-CH')];
  expect(daysText(FIVE, en)).toBe('Mon to Fri');
  expect(daysText(['thu', 'tue'], de)).toBe('Di, Do');
  expect(daysText([...FIVE, 'sat', 'sun'], de)).toBe('jeden Tag');
});
