// Radar, where it happens: "Respond for me" (rows R1), the gear, and the watched accounts (rows R2).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { chooseOption } from '../../test-utils/select.js';
import { axeClean } from '../../test-utils/axe.js';
import RespondForMe, { QUEUED_LANES } from '../radar/RespondForMe.jsx';
import WatchedAccounts from '../radar/WatchedAccounts.jsx';
import RadarGear from '../radar/RadarGear.jsx';
import AppToast from '../AppToast.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import { isAccountName, watchedOn, WATCH_LANES, WATCH_MAX } from '../../lib/watchlist.js';
import * as engine from '../../../../lib/radar-watchlist.mjs';
import de from '../../locales/de-CH.json';

const saveConfig = vi.fn();
const engagePause = vi.fn();
const engageProbe = vi.fn();
let posting, feed, runtime;

vi.mock('../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useConfig: () => ({ data: { ok: true, rev: 'r1', posting } }),
  fetchConfig: () => Promise.resolve({ ok: true, rev: 'r1', posting }),
  saveConfig: (...a) => saveConfig(...a),
  useSignals: () => ({ data: feed }),
  useAccounts: () => ({ data: {} }),
  useEngage: () => ({ data: runtime }),
  usePendpostHealth: () => ({ data: { setup: { agent: { validation: { state: 'live' } } } } }),
  useActiveClient: () => ({ activeClient: { id: 'alpenrad', displayName: 'Alpenrad' } }),
  engagePause: (...a) => engagePause(...a),
  engageProbe: (...a) => engageProbe(...a),
}));

function show(ui, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <ConfirmProvider><TooltipProvider>{ui}<AppToast /></TooltipProvider></ConfirmProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const stored = () => saveConfig.mock.calls.map((c) => c[1].posting);
const ready = { credential: 'live', usable: true };
const respond = (ui = {}) => show(<RespondForMe posting={posting} runtime={runtime} ready={['mastodon', 'bluesky']} {...ui} />);
const choice = (name) => screen.getByRole('button', { name });

beforeEach(() => {
  for (const m of [saveConfig, engagePause, engageProbe]) { m.mockReset(); m.mockResolvedValue({ ok: true }); }
  posting = { radar: { enabled: true, queries: [], engage: { mode: 'off', lanes: {} } } };
  feed = { ok: true, items: [] };
  runtime = { mode: 'off', paused: false, lanes: { mastodon: ready, bluesky: ready }, dry: [] };
});

describe('Respond for me', () => {
  it('off says who sends; there is nothing to pause', () => {
    respond();
    expect(choice('Off')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Radar only drafts. You send.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('dry run starts at once, keeps each network as it was, checks it, and one undo takes it back', async () => {
    posting.radar.engage.lanes = { mastodon: { enabled: true, handle: 'velowerk' }, reddit: { enabled: false, handle: 'x' } };
    respond();
    await userEvent.click(choice('Dry run'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0]).toEqual({ radar: { engage: { mode: 'dry_run', paused: false, lanes: { mastodon: { enabled: true, handle: 'velowerk' }, reddit: { enabled: false, handle: 'x' } } } } });
    await waitFor(() => expect(engageProbe).toHaveBeenCalledWith('mastodon'));
    expect(engageProbe).not.toHaveBeenCalledWith('bluesky');
    await userEvent.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => expect(stored()).toHaveLength(2));
    expect(stored()[1].radar.engage.mode).toBe('off');
  });

  it('live asks once and names where and how much; "Not now" changes nothing', async () => {
    posting.radar.engage.caps = { reply: 4 };
    respond();
    await userEvent.click(choice('Live'));
    const ask = await screen.findByRole('dialog');
    expect(ask).toHaveTextContent('Really post from now on?');
    expect(ask).toHaveTextContent('on Mastodon and Bluesky, at most 4 a day per network');
    await userEvent.click(within(ask).getByRole('button', { name: 'Not now' }));
    await act(async () => {});
    expect(saveConfig).not.toHaveBeenCalled();
    expect(choice('Off')).toHaveAttribute('aria-pressed', 'true');
  });

  it('live, answered with yes, stores the networks and that their replies go out unread', async () => {
    respond();
    await userEvent.click(choice('Live'));
    await userEvent.click(await screen.findByRole('button', { name: 'Go live' }));
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0]).toEqual({
      radar: { engage: { mode: 'live', paused: false, lanes: { mastodon: { enabled: true }, bluesky: { enabled: true } } } },
      autoApprove: { radarReplies: { enabled: true, lanes: ['mastodon', 'bluesky'] } },
    });
  });

  it('a network the owner switched off is not switched on again', async () => {
    posting.radar.engage.lanes = { mastodon: { enabled: true }, bluesky: { enabled: false } };
    respond();
    await userEvent.click(choice('Live'));
    await userEvent.click(await screen.findByRole('button', { name: 'Go live' }));
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0].radar.engage.lanes.bluesky).toEqual({ enabled: false });
    expect(stored()[0].autoApprove.radarReplies.lanes).toEqual(['mastodon']);
  });

  it.each(['Off', 'Dry run'])('from live to "%s": drafts no longer go out unread, and no toast offers to go live again', async (name) => {
    posting.radar.engage = { mode: 'live', lanes: { mastodon: { enabled: true } } };
    posting.autoApprove = { radarReplies: { enabled: true, lanes: ['mastodon'], minScore: 40 } };
    respond();
    expect(screen.getByText(/Answers go out for you on Mastodon, at most 10 a day per network\./)).toBeInTheDocument();
    await userEvent.click(choice(name));
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(stored()[0].autoApprove).toEqual({ radarReplies: { enabled: false, lanes: ['mastodon'], minScore: 40 } });
    await screen.findByRole('status');
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
  });

  it('drafts that still go out unread from an earlier choice are said, with the way to stop them', async () => {
    posting.autoApprove = { radarReplies: { enabled: true, lanes: ['reddit'] } };
    respond();
    expect(screen.getByText('Drafts on Reddit still go out without you, from an earlier choice.')).toBeInTheDocument();
    expect(screen.queryByText('Radar only drafts. You send.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Stop that' }));
    await waitFor(() => expect(stored()).toEqual([{ autoApprove: { radarReplies: { enabled: false, lanes: ['reddit'] } } }]));
  });

  it('live without a network that can answer says so', () => {
    posting.radar.engage = { mode: 'live', lanes: { mastodon: { enabled: true } } };
    posting.autoApprove = { radarReplies: { enabled: true, lanes: ['mastodon'] } };
    runtime.lanes = { mastodon: { credential: 'none', reason: 'no_credential' } };
    respond();
    expect(screen.getByText('No network can answer right now, so nothing goes out.')).toBeInTheDocument();
  });

  it('the dry run shows what would have gone out today', async () => {
    posting.radar.engage.mode = 'dry_run';
    runtime = { ...runtime, mode: 'dry_run', dry: [
      { id: 'a', lane: 'mastodon', to: 'lea_faehrt', at: '2026-12-29T09:12:00.000Z', text: 'Bring the bike in, we look at it.' },
      { id: 'b', lane: 'bluesky', to: null, at: '2026-12-29T08:00:00.000Z', text: 'Spiked tyres help on ice.' },
    ] };
    const { container } = respond();
    const more = screen.getByRole('button', { name: '2 answers would have gone out today' });
    expect(screen.queryByText('Bring the bike in, we look at it.')).toBeNull();
    await userEvent.click(more);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText(/lea_faehrt/)).toBeInTheDocument();
    expect(screen.getByText('Spiked tyres help on ice.')).toBeInTheDocument();
    await axeClean(container);
  });

  it('a dry run without an answer says none, one says one', () => {
    posting.radar.engage.mode = 'dry_run';
    const { unmount } = respond();
    expect(screen.getByText('No answer would have gone out today.')).toBeInTheDocument();
    unmount();
    runtime = { ...runtime, dry: [{ id: 'a', lane: 'mastodon', text: 'Yes.' }] };
    respond();
    expect(screen.getByRole('button', { name: '1 answer would have gone out today' })).toBeInTheDocument();
  });

  it('paused says so, and Resume goes on', async () => {
    posting.radar.engage = { mode: 'live', paused: true, lanes: { mastodon: { enabled: true } } };
    runtime = { ...runtime, mode: 'live', paused: true };
    respond();
    expect(screen.getByText('Paused. Nothing goes out until you resume.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(engagePause).toHaveBeenCalledWith(false);
  });

  it('a change that did not arrive goes back and is said', async () => {
    saveConfig.mockRejectedValue(Object.assign(new Error('HTTP 500 internal'), { status: 500 }));
    respond();
    await userEvent.click(choice('Dry run'));
    const said = await screen.findByRole('alert');
    expect(said).not.toHaveTextContent('HTTP 500');
    await waitFor(() => expect(choice('Off')).toHaveAttribute('aria-pressed', 'true'));
    expect(engageProbe).not.toHaveBeenCalled();
  });

  it('knows the same networks of the post queue as the engine', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(`${process.cwd()}/../lib/config.mjs`, 'utf8');
    const list = source.match(/const RADAR_AUTO_REPLY_LANES = \[([^\]]+)\]/)[1].match(/\w+/g);
    expect(QUEUED_LANES).toEqual(list);
  });
});

describe('Watched accounts', () => {
  const add = async (name) => {
    const field = screen.getByRole('textbox', { name: 'Account' });
    await userEvent.clear(field);
    await userEvent.type(field, `${name}{Enter}`);
  };

  it('adds on the chosen network, removes with one click, both with one undo', async () => {
    posting.radar.watchlist = { github: ['openbike-tools'] };
    show(<WatchedAccounts />);
    await add('@werkstattfunk@social.example');
    await waitFor(() => expect(stored()[0]).toEqual({ radar: { watchlist: { mastodon: ['werkstattfunk@social.example'] } } }));
    await userEvent.click(await screen.findByRole('button', { name: /undo/i }));
    await waitFor(() => expect(stored()[1]).toEqual({ radar: { watchlist: { mastodon: [] } } }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop watching openbike-tools' }));
    await waitFor(() => expect(stored()[2]).toEqual({ radar: { watchlist: { github: [] } } }));
  });

  it('a name that cannot exist there shows what one looks like, and stays in the field', async () => {
    show(<WatchedAccounts />);
    await chooseOption(userEvent, screen.getByRole('combobox', { name: 'Network' }), 'GitHub');
    await add('not a name');
    expect(screen.getByRole('alert')).toHaveTextContent('On GitHub an account looks like this: name');
    expect(screen.getByRole('textbox', { name: 'Account' })).toHaveValue('not a name');
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('an account already watched, in any spelling, is not added twice; a full list says so', async () => {
    posting.radar.watchlist = { mastodon: ['Lea@social.example'] };
    const { unmount } = show(<WatchedAccounts />);
    await add('@lea');
    expect(screen.getByRole('alert')).toHaveTextContent('You already watch this account.');
    unmount();
    posting.radar.watchlist = { mastodon: Array.from({ length: WATCH_MAX }, (_, i) => `konto${i}`) };
    show(<WatchedAccounts />);
    await add('noch_eins');
    expect(screen.getByRole('alert')).toHaveTextContent('up to 100 accounts per network');
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('offers the people the owner answered, never adds them by itself (defect 4)', async () => {
    feed.watchlistSuggestions = [{ source: 'mastodon', author: 'lea_faehrt', at: 't', from: 'reply' }, { source: 'reddit', author: 'nope', at: 't', from: 'reply' }];
    show(<WatchedAccounts />);
    expect(screen.getByText('You answered them:')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Watch nope' })).toBeNull();
    expect(saveConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Watch lea_faehrt' }));
    await waitFor(() => expect(stored()).toEqual([{ radar: { watchlist: { mastodon: ['lea_faehrt'] } } }]));
  });

  it('takes the names the engine takes, and calls the same accounts the same', () => {
    expect(WATCH_LANES.slice().sort()).toEqual([...engine.RADAR_WATCHLIST_LANES].sort());
    expect(WATCH_MAX).toBe(engine.RADAR_WATCHLIST_MAX_PER_LANE);
    const names = ['jane', '@jane', 'Jane@mastodon.example', 'jane.bsky.example', 'jane-doe', '-jane', 'jane_doe', 'a b', 'sixteen_letters_x', 'jane@', 'jane.doe@x.example', 'ü'];
    for (const lane of WATCH_LANES) {
      for (const name of names) {
        expect(isAccountName(lane, name), `${lane} ${name}`).toBe(engine.isRadarWatchlist({ [lane]: [name] }));
        for (const other of names) expect(watchedOn({ [lane]: [other] }, lane, name), `${lane} ${name} ${other}`).toBe(engine.isWatchedAuthor({ source: lane, author: name }, { [lane]: [other] }));
      }
    }
  });
});

describe('the gear', () => {
  it('holds searches, watched accounts, brand, questions and the networks, for one project', async () => {
    const onPlace = vi.fn();
    const { rerender } = show(<RadarGear onPlace={onPlace} />);
    await userEvent.click(screen.getByRole('button', { name: 'Radar settings' }));
    expect(onPlace).toHaveBeenCalledWith('gear');
    rerender(<div />);
    show(<RadarGear place="engage" onPlace={onPlace} />, 'de-CH');
    const window_ = await screen.findByRole('dialog', { name: de.strings['radar.settingsLink'] });
    expect(window_).toHaveTextContent('Nur für Alpenrad');
    for (const key of ['radar.watch.title', 'autonomy.engage.title']) expect(within(window_).getByRole('region', { name: de.strings[key] })).toBeInTheDocument();
    await axeClean(window_);
  });
});
