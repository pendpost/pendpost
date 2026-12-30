import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import AppToast, { hideToast } from '../AppToast.jsx';
import CalendarAppPopover from '../CalendarAppPopover.jsx';
import CampaignMenu from '../CampaignMenu.jsx';
import ClashLine, { NextSlotButton } from '../ClashLine.jsx';
import PlannerSettings from '../PlannerSettings.jsx';
import { NothingPlanned, TimeChip, WeekView } from '../Planner.jsx';
import { SlotField, SlotLines, useSlotSchedule, savedToast } from '../SlotSchedule.jsx';
import { DateTimePicker } from '../ui/DateTimePicker.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider, makeT } from '../../lib/i18n.js';
import { axeClean } from '../../test-utils/axe.js';
import { openSelect } from '../../test-utils/select.js';
import { canUndoTo, useMoves } from '../../lib/useMoves.js';
import { fmtWhenIn } from '../../lib/format.js';

// The calendar's pieces against a small fake server (docs/ux/calendar-frame.md, the N, K, C and X
// rows). Every write is recorded in `sent`; `answers` says what the server replies.
const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.toISOString(); };
let sent;
let answers;
beforeEach(() => {
  sent = [];
  answers = {};
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(String(url), 'http://x');
    const body = init.body ? JSON.parse(init.body) : null;
    if (init.method && init.method !== 'GET') sent.push([pathname, body]);
    const key = Object.keys(answers).find((k) => pathname.startsWith(k));
    const out = key ? (typeof answers[key] === 'function' ? answers[key]({ pathname, body, q: Object.fromEntries(searchParams) }) : answers[key]) : { ok: true };
    if (out instanceof Error) throw out;
    return new Response(JSON.stringify(out), { status: out.status || 200, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { hideToast(); vi.unstubAllGlobals(); });

function show(ui, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}><I18nProvider locale={locale}><TooltipProvider><ConfirmProvider>
      {ui}<AppToast />
    </ConfirmProvider></TooltipProvider></I18nProvider></QueryClientProvider>,
  );
}
const button = (name) => screen.findByRole('button', { name });
const post = (over = {}) => ({ id: 'p', campaign: 'winter', title: 'Last ride', platforms: ['instagram'], approval: 'draft', scheduledAt: at(3, 9), ...over });

describe('the time field (N1)', () => {
  const free = { at: at(3, 9), taken: null };
  const taken = { at: at(3, 12, 30), taken: { campaign: 'spring', postId: 'q', title: 'Cargo day', platforms: ['instagram'] } };
  const open = async (props = {}) => {
    const onChange = vi.fn();
    answers['/api/slots'] = { ok: true, at: at(1, 9), slots: [free, taken] };
    show(<DateTimePicker value={at(3, 9)} onChange={onChange} disablePast slots={{ campaign: 'winter', platforms: ['instagram'] }} {...props} />);
    await userEvent.click(screen.getByRole('button'));
    return onChange;
  };
  it('names who holds a time, and still lets him take it (K1)', async () => {
    const onChange = await open();
    await userEvent.click(await button(/12:30.*taken by "Cargo day"/));
    expect(onChange.mock.calls[0][0]).toBe(taken.at);
  });
  it('one press takes the next free slot and says that it is the offer', async () => {
    const onChange = await open();
    await userEvent.click(await button(/^Next free slot: tomorrow/));
    expect(onChange).toHaveBeenCalledWith(at(1, 9), { next: true });
  });
  it('takes an exact time, and says why it cannot take one', async () => {
    const onChange = await open();
    const field = await screen.findByRole('textbox', { name: 'Exact time' });
    await userEvent.clear(field);
    await userEvent.type(field, '25:00{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('For example 14:45');
    await userEvent.clear(field);
    await userEvent.type(field, '14.45{Enter}');
    expect(onChange).toHaveBeenCalledWith(at(3, 14, 45), undefined);
  });
  it('the exact time never saves the form it stands in', async () => {
    const save = vi.fn((e) => e.preventDefault());
    show(<form onSubmit={save}><DateTimePicker value={at(3, 9)} onChange={() => {}} /></form>);
    await userEvent.click(screen.getByRole('button'));
    await userEvent.click(await button('Use this time'));
    expect(save).not.toHaveBeenCalled();
  });
});

function Write({ campaign = 'winter', platforms = ['instagram'], out, edited = null }) {
  const slot = useSlotSchedule({ campaign, platforms, post: edited });
  out.slot = slot;
  return <><SlotField slot={slot} campaign={campaign} platforms={platforms} label="Schedule" /><SlotLines slot={slot} campaign={campaign} /></>;
}
describe('a new post stands on the next free slot (N1)', () => {
  it('shows it, and saves "next" so that a slot taken meanwhile is not used twice (N1.4)', async () => {
    const out = {};
    answers['/api/slots'] = { ok: true, at: at(1, 9), source: 'campaign' };
    show(<Write out={out} />);
    expect(await screen.findByText('Schedule: next free slot')).toBeInTheDocument();
    expect(await button(/Tomorrow · /)).toBeInTheDocument();
    expect(out.slot.toSend).toBe('next');
    const t = makeT('en');
    expect(savedToast(out.slot, at(1, 9), t).text).toMatch(/^Draft saved for tomorrow/);
    expect(savedToast(out.slot, at(1, 12, 30), t).text).toMatch(/was taken in the meantime\. The draft is now on tomorrow/);
  });
  it('says where the time comes from when the campaign has none (N1.2)', async () => {
    answers['/api/slots'] = { ok: true, at: at(1, 9), source: 'project' };
    const { unmount } = show(<Write out={{}} />);
    expect(await screen.findByText(/no times yet\. The time comes from your other campaigns/)).toBeInTheDocument();
    unmount();
    answers['/api/slots'] = { ok: true, at: at(1, 9), source: 'first' };
    show(<Write out={{}} />);
    expect(await screen.findByText(/Your first post\./)).toBeInTheDocument();
  });
  it('60 days full: says until when, sends nothing by itself (N1.5)', async () => {
    const out = {};
    answers['/api/slots'] = { ok: true, at: null, source: 'campaign' };
    show(<Write out={out} />);
    expect(await screen.findByText(/^No free slot until /)).toBeInTheDocument();
    expect(out.slot.toSend).toBe(null);
  });
  it('pendpost does not answer: says so, takes a time by hand, tries again (N1.6)', async () => {
    const out = {};
    answers['/api/slots'] = new TypeError('Failed to fetch');
    show(<Write out={out} />);
    expect(await screen.findByText(/pendpost does not answer/)).toBeInTheDocument();
    await userEvent.click(await button('Pick a time'));
    await userEvent.click(await button('Use this time'));
    await waitFor(() => expect(out.slot.toSend).toBe(at(1, 9)));
    answers['/api/slots'] = { ok: true, at: at(1, 9), source: 'campaign' };
  });
  it('a picked time stays when the network changes; its clash is named with both ways out (N1.1, K1)', async () => {
    const out = {};
    const clash = [{ campaign: 'spring', postId: 'q', title: 'Cargo day', platforms: ['instagram'] }];
    answers['/api/slots'] = ({ q }) => (q.after ? { ok: true, at: at(1, 17, 30), clash } : { ok: true, at: at(1, 9), source: 'campaign' });
    show(<Write out={out} />);
    await userEvent.click(await button(/Tomorrow · /));
    await userEvent.click(await button('Use this time'));
    expect(await screen.findByText('Same minute on Instagram as "Cargo day" (spring)', { exact: false })).toBeInTheDocument();
    await userEvent.click(await button('Keep both'));
    expect(screen.queryByText(/Same minute/)).toBeNull();
    expect(out.slot.toSend).toBe(at(1, 9));
    await out.slot.saveKept(at(1, 9), { campaign: 'winter', id: 'new' });
    expect(sent).toContainEqual(['/api/slots/keep', expect.objectContaining({ campaign: 'winter', postId: 'new', other: { campaign: 'spring', postId: 'q' } })]);
  });
});

describe('a clash on a post (K2)', () => {
  const clash = [{ campaign: 'spring', postId: 'q', title: 'Cargo day', platforms: ['instagram'] }, { campaign: 'winter', postId: 'r', title: 'Third', platforms: ['instagram'] }];
  it('one line with the count of the others; keeping both tells the server for each (K2.1, K2.2)', async () => {
    answers['/api/slots'] = { ok: true, at: at(3, 12, 30) };
    const { container } = show(<ClashLine post={post({ clash })} />);
    expect(container.querySelector('[data-clash]')).toHaveTextContent('+1');
    await userEvent.click(await button('Keep both'));
    await waitFor(() => expect(sent.filter(([p]) => p === '/api/slots/keep')).toHaveLength(2));
    expect(await axeClean(container)).toHaveNoViolations();
  });
  it('moves on, never back, and Undo returns it', async () => {
    const p = post({ clash });
    answers['/api/slots/moves'] = { ok: true, moves: [{ campaign: 'winter', postId: 'p', from: p.scheduledAt, scheduledAt: at(3, 12, 30) }], skipped: [] };
    answers['/api/slots'] = { ok: true, at: at(3, 12, 30) };
    answers['/api/plans'] = { ok: true, post: {} };
    show(<ClashLine post={p} />);
    await userEvent.click(await button(/^Move to /));
    await waitFor(() => expect(sent[0][1]).toMatchObject({ mode: 'next', forward: true }));
    await userEvent.click(await button('Undo'));
    await waitFor(() => expect(sent.at(-1)[1]).toMatchObject({ scheduledAt: p.scheduledAt }));
  });
  it('the time on a card counts the posts that share the minute', () => {
    const { container } = show(<TimeChip post={post({ clash })} variant="inline" />);
    expect(container.querySelector('[data-clash-count]')).toHaveTextContent('×3');
    expect(screen.getByRole('img')).toHaveAccessibleName(/clash/);
  });
  it('no clash, no line; a free post gets the one-press move (N2)', async () => {
    answers['/api/slots'] = { ok: true, at: at(1, 9) };
    show(<><ClashLine post={post()} /><NextSlotButton post={post()} platforms={['instagram']} /></>);
    expect(await button(/^Next free slot: tomorrow/)).toBeInTheDocument();
    expect(screen.queryByText(/Same minute/)).toBeNull();
  });
  it('never offers Undo to a time that has passed for an approved post', () => {
    expect(canUndoTo(post({ approval: 'approved' }), at(-1, 9))).toBe(false);
    expect(canUndoTo(post({ approval: 'approved' }), at(1, 9))).toBe(true);
    expect(canUndoTo(post(), at(-1, 9))).toBe(true);
  });
});

function Drop({ p, iso, result }) {
  const { sayMoved } = useMoves();
  return <button type="button" onClick={() => sayMoved(p, iso, result)}>drop</button>;
}
describe('dropping a post on another day (K4)', () => {
  it('the drop holds; the toast names the clash, the next slot and Undo', async () => {
    const p = post();
    answers['/api/slots/moves'] = { ok: true, moves: [{ campaign: 'winter', postId: 'p', from: at(4, 9), scheduledAt: at(4, 12, 30) }], skipped: [] };
    show(<Drop p={p} iso={at(4, 9)} result={{ clashes: [{ postId: 'p', clash: [{ campaign: 'spring', postId: 'q', title: 'Cargo day', platforms: ['instagram'] }] }] }} />);
    await userEvent.click(await button('drop'));
    expect(await screen.findByText(/Same minute on Instagram as "Cargo day"/)).toBeInTheDocument();
    expect(await button('Undo')).toBeInTheDocument();
    await userEvent.click(await button('Next free slot'));
    await waitFor(() => expect(sent.at(-1)[1]).toMatchObject({ scheduledAt: at(4, 12, 30) }));
    // Undo goes back to where the post stood before the drop, not to the clash.
    await userEvent.click(await button('Undo'));
    await waitFor(() => expect(sent.at(-1)[1]).toMatchObject({ scheduledAt: p.scheduledAt }));
  });
});

describe('the campaign menu (C1 to C4)', () => {
  const CAMPS = [
    { id: 'winter', active: true, posts: [post(), post({ id: 'done', derivedState: 'posted', status: 'posted' })] },
    { id: 'black-friday', active: false, posts: [] },
    { id: 'check', active: true, internal: true, posts: [] },
  ];
  const menu = (props = {}) => {
    const onFilter = vi.fn();
    show(<CampaignMenu open onOpenChange={() => {}} campaigns={CAMPS} filter="active" onFilter={onFilter} showInternal={false} onShowInternal={() => {}} {...props} />);
    return onFilter;
  };
  const type = async (name) => userEvent.type(await screen.findByRole('textbox', { name: 'Name of the new campaign' }), `${name}{Enter}`);
  it('a name and Enter create it and show it (C1)', async () => {
    answers['/api/campaigns'] = { ok: true, campaign: { id: 'fruehling' } };
    const onFilter = menu();
    await type('Frühling');
    await waitFor(() => expect(onFilter).toHaveBeenCalledWith('fruehling'));
    expect(sent[0]).toEqual(['/api/campaigns', expect.objectContaining({ name: 'Frühling' })]);
  });
  it('a name that exists is shown, one in the archive is brought back (C1.1, C1.2)', async () => {
    answers['/api/campaigns/black-friday/active'] = { ok: true, autoUnparked: 0, moved: [] };
    answers['/api/campaigns'] = { status: 409, code: 'campaign_exists', message: 'x', campaign: { id: 'black-friday', active: false } };
    const onFilter = menu();
    await type('Black Friday');
    expect(await screen.findByText('This name is in the archive.')).toBeInTheDocument();
    await userEvent.click(await button('Bring it back'));
    await waitFor(() => expect(onFilter).toHaveBeenCalledWith('black-friday'));
    expect(sent.at(-1)).toEqual(['/api/campaigns/black-friday/active', expect.objectContaining({ active: true })]);
  });
  it('a failed create says so at the field and keeps the name (C1.4)', async () => {
    answers['/api/campaigns'] = { status: 500, code: 'manifest_error', message: 'bad json' };
    menu();
    await type('Spring sale');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name of the new campaign' })).toHaveValue('Spring sale');
  });
  it('archives at once when no platform holds a post, with Undo (C2)', async () => {
    answers['/api/campaigns/winter/active'] = ({ body }) => (body.check ? { ok: true, check: true, pausing: 1, stillScheduled: [] } : { ok: true, autoParked: 1, stopped: [], stillScheduled: [], moved: [] });
    menu();
    await userEvent.click(await button(/^Archive: winter$/i));
    expect(await screen.findByText(/"winter" archived\. 1 post paused/i)).toBeInTheDocument();
    await userEvent.click(await button('Undo'));
    await waitFor(() => expect(sent.at(-1)[1]).toMatchObject({ active: true }));
  });
  it('says first what a platform still sends out, and can stop it (C2.1)', async () => {
    const held = [{ postId: 'yt', title: 'Tyres', lanes: ['youtube'], scheduledAt: at(2, 12, 30) }];
    answers['/api/campaigns/winter/active'] = ({ body }) => (body.check ? { ok: true, check: true, pausing: 2, stillScheduled: held } : { ok: true, autoParked: 3, stopped: held, stillScheduled: [] });
    menu();
    await userEvent.click(await button(/^Archive: winter$/i));
    expect(await screen.findByRole('alert')).toHaveTextContent(/2 posts will pause\. "Tyres" is already on YouTube and still goes out/);
    expect(sent).toHaveLength(1);
    await userEvent.click(await button('Archive and stop the video'));
    expect(await screen.findByText(/3 posts paused, "Tyres" is off YouTube/)).toBeInTheDocument();
    expect(sent.at(-1)[1]).toMatchObject({ active: false, stopScheduled: true });
  });
  it('names a video whose only copy is on the platform', async () => {
    answers['/api/campaigns/winter/active'] = ({ body }) => (body.check
      ? { ok: true, check: true, pausing: 0, stillScheduled: [{ postId: 'yt', title: 'Tyres', lanes: ['youtube'], scheduledAt: at(2, 12) }] }
      : { status: 409, code: 'media_missing', error: 'only_copy_on_platform', message: 'x', lanes: ['youtube'] });
    menu();
    await userEvent.click(await button(/^Archive: winter$/i));
    await userEvent.click(await button('Archive and stop the video'));
    expect(await screen.findByText(/The only copy of this video is on YouTube/)).toBeInTheDocument();
  });
  it('brings one back and names the post whose time had passed (C3.1)', async () => {
    answers['/api/campaigns/black-friday/active'] = { ok: true, autoUnparked: 2, moved: [{ postId: 'l', title: 'Rest stock', from: at(-2, 9), scheduledAt: at(1, 9) }], review: ['l'], held: [] };
    menu();
    await userEvent.click(await button('Archive (1)'));
    await userEvent.click(await button(/^Bring back: /));
    expect(await screen.findByText(/is active again\. "Rest stock" had passed and moved to tomorrow.*1 post needs your approval again/)).toBeInTheDocument();
  });
  it('All projects only filters', () => {
    menu({ manage: false });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Archive/ })).toBeNull();
  });
});

describe('the plan in a calendar app (X1 to X3)', () => {
  const open = () => show(<CalendarAppPopover open onOpenChange={() => {}}><span>menu</span></CalendarAppPopover>);
  beforeEach(() => { answers['/api/config'] = { ok: true, posting: { planner: { calendarDrafts: false } } }; });
  it('one address to follow and one file, with the setting for drafts', async () => {
    answers['/api/calendar'] = ({ q }) => ({ ok: true, posts: q.drafts === '1' ? 12 : 5, address: 'http://127.0.0.1:8090/api/calendar.ics?clientId=default' });
    open();
    expect((await screen.findByRole('link', { name: /Open in Apple Calendar/ })).getAttribute('href')).toBe('webcal://127.0.0.1:8090/api/calendar.ics?clientId=default&drafts=0&lang=en');
    expect(await screen.findByRole('link', { name: /Save a file.*5 posts/ })).toHaveAttribute('href', expect.stringContaining('drafts=0'));
    await userEvent.click(screen.getByRole('switch', { name: 'Include drafts' }));
    expect(await screen.findByRole('link', { name: /12 posts/ })).toBeInTheDocument();
  });
  it('sign-in on: no address, the file stays (X1.3)', async () => {
    answers['/api/calendar'] = { ok: true, posts: 1, address: null, reason: 'sign_in' };
    open();
    expect(await screen.findByText(/Not while pendpost is reachable from outside/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Apple/ })).toBeNull();
    expect(screen.getByRole('link', { name: /1 post, as of now/ })).toBeInTheDocument();
  });
  it('nothing planned: no empty file (X2.1)', async () => {
    answers['/api/calendar'] = { ok: true, posts: 0, address: null };
    open();
    expect(await button(/Nothing planned yet/)).toBeDisabled();
  });
});

describe('the planner around it', () => {
  it('an empty project says when the first post could go out', async () => {
    const onNew = vi.fn();
    answers['/api/slots'] = { ok: true, at: at(1, 9) };
    show(<NothingPlanned onNew={onNew} />);
    expect(await screen.findByText(`The first free slot is ${fmtWhenIn(at(1, 9))}.`)).toBeInTheDocument();
    await userEvent.click(await button('New post'));
    expect(onNew).toHaveBeenCalled();
  });
  it('free slots in the week start a post there', async () => {
    const onNewAt = vi.fn();
    const day = new Date(); day.setHours(0, 0, 0, 0);
    show(<WeekView posts={[post({ scheduledAt: at(0, 23) })]} weekStart={day} onSelect={() => {}} onNewAt={onNewAt} freeSlots={[{ at: at(2, 9) }]} />);
    await userEvent.click(await button(/^New post: /));
    expect(onNewAt).toHaveBeenCalledWith(at(2, 9));
  });
  it('settings: every value is written alone and falls back when the save fails', async () => {
    const onSave = vi.fn(async () => true);
    show(<PlannerSettings planner={{ firstTime: '09:00' }} onSave={onSave} />);
    await userEvent.click(screen.getByRole('switch', { name: /Warn about clashes/ }));
    await userEvent.click(screen.getByRole('switch', { name: 'Drafts in the calendar app' }));
    expect(onSave.mock.calls.map((c) => c[0])).toEqual([{ warnClash: false }, { calendarDrafts: false }]);
    expect(onSave.mock.calls[0].slice(1)).toEqual([expect.stringMatching(/: Off$/), { warnClash: true }]);
    for (const [label, value, key] of [['What counts as a posting time', 'all', 'postingTimes'], ['What a calendar entry shows', 'full', 'calendarEntry']]) {
      const el = screen.getByLabelText(label);
      await userEvent.click(within(openSelect(el)).getByText(makeT('en')(`settings.planner.${key === 'postingTimes' ? 'times' : 'entry'}.${value}`)));
      expect(onSave.mock.lastCall[0]).toEqual({ [key]: value });
    }
    onSave.mockResolvedValueOnce(false);
    const warn = screen.getByRole('switch', { name: /Warn about clashes/ });
    await userEvent.click(warn);
    await waitFor(() => expect(warn).toHaveAttribute('aria-checked', 'false'));
    await userEvent.click(screen.getByRole('switch', { name: 'Show free slots in the week' }));
    expect(localStorage.getItem('pendpost.weekSlots')).toBeTruthy();
    localStorage.removeItem('pendpost.weekSlots');
  });
});
