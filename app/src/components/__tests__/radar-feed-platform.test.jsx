import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import { SignalRow, signalMeta, signalLabel, SOURCE_META } from '../radar/RadarFeed.jsx';
import { PLATFORM_META } from '../ui.jsx';
import { I18nProvider, useT, makeT } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';

// A feed item a relay (a self-hosted RSSHub) served from Threads or TikTok carries `platform`
// (lib/radar-feed.mjs feedLinkPlatform). The row speaks that platform: "Open on Threads", the
// TikTok brand glyph, instead of "Open on Feeds" and the generic RSS glyph. A feed item with no
// platform renders exactly as before.

vi.mock('../../lib/api.js', async (importOriginal) => { const real = await importOriginal(); return {
  ...real,
  // SignalRow renders a HistoryChip, which reads useEngager. No record -> no chip.
  useEngager: () => ({ data: undefined }),
}; });

const base = { source: 'feed', author: 'acme_studio', text: 'Any scheduler that posts to Threads?', intentScore: 40, intentTags: [], suggestedAction: 'ignore', ts: '2026-12-08T10:00:00.000Z' };
const threads = { ...base, externalId: 'f1', url: 'https://www.threads.com/@acme_studio/post/DAbC123', community: null, platform: 'threads' };
const tiktok = { ...base, externalId: 'f2', url: 'https://www.tiktok.com/@acme.shop/video/7400000000000000001', community: null, platform: 'tiktok', author: 'acme.shop' };
const plain = { ...base, externalId: 'f3', url: 'https://mastodon.social/@jane/113', community: 'mastodon.social', author: 'jane@mastodon.social' };

function Row({ signal }) {
  const t = useT();
  return <ol><SignalRow signal={signal} accounts={{}} watched={false} campaigns={[]} onDismiss={() => {}} onLess={() => {}} onMore={() => {}} onWatch={() => {}} t={t} /></ol>;
}
function renderRow(signal, locale = 'en') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale={locale}>
        <TooltipProvider>
          <Row signal={signal} />
        </TooltipProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('feed signals relayed from a known platform', () => {
  it('a Threads item says "Open on Threads" and names Threads for a screen reader', () => {
    renderRow(threads);
    const open = screen.getByRole('link', { name: 'Open on Threads' });
    expect(open.getAttribute('href')).toBe(threads.url);
    expect(screen.queryByText(/Open on Feeds/)).toBeNull();
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Threads', { selector: '.sr-only' })).toBeTruthy();
    // No relay host as the "where": the engine sends community null for a relayed item.
    expect(within(row).queryByText(/localhost/)).toBeNull();
  });

  it('a TikTok item says "Open on TikTok" and draws the TikTok brand mark', () => {
    const { container } = renderRow(tiktok);
    expect(screen.getByRole('link', { name: 'Open on TikTok' })).toBeTruthy();
    expect(container.querySelector('svg[data-brand="tiktok"]')).not.toBeNull();
  });

  it('a feed item with no platform keeps the feed glyph and the feed label', () => {
    const { container } = renderRow(plain);
    expect(screen.getByRole('link', { name: 'Open on Feeds' })).toBeTruthy();
    expect(container.querySelector('svg[data-brand]')).toBeNull();
    expect(screen.getByText('mastodon.social')).toBeTruthy();
  });

  it('de-CH carries the platform names too', () => {
    renderRow(threads, 'de-CH');
    const t = makeT('de-CH');
    expect(screen.getByRole('link', { name: t('radar.signal.openOn', { platform: 'Threads' }) })).toBeTruthy();
  });
});

describe('signalMeta / signalLabel', () => {
  const t = makeT('en');
  it('a known platform on a feed signal wins; Threads (no brand mark yet) keeps the feed glyph', () => {
    expect(signalMeta(tiktok)).toBe(PLATFORM_META.tiktok);
    expect(signalMeta({ ...base, platform: 'linkedin' })).toBe(PLATFORM_META.linkedin);
    expect(signalMeta(threads)).toBe(SOURCE_META.feed);
    expect(signalLabel(t, threads)).toBe('Threads');
    expect(signalLabel(t, { ...base, platform: 'pinterest' })).toBe('Pinterest');
    expect(signalLabel(t, { ...base, platform: 'facebook' })).toBe('Facebook');
  });
  it('an unknown platform, or platform on a non-feed signal, is ignored', () => {
    expect(signalMeta({ ...base, platform: '<img>' })).toBe(SOURCE_META.feed);
    expect(signalLabel(t, { ...base, platform: 'myspace' })).toBe('Feeds');
    expect(signalMeta({ ...base, source: 'reddit', platform: 'tiktok' })).toBe(SOURCE_META.reddit);
    expect(signalLabel(t, { ...base, source: 'reddit', platform: 'tiktok' })).toBe('Reddit');
  });
});
