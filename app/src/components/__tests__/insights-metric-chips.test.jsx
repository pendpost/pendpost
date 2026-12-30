import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { MetricChips } from '../insights/MetricChips.jsx';
import { makeMetricLabel } from '../insights/metricLabel.js';
import { I18nProvider, useT } from '../../lib/i18n.js';

// A post's stored numbers in its detail: the few that say how it did, the rest behind one button.
function Chips({ entry }) { const t = useT(); return <MetricChips entry={entry} t={t} metricLabel={makeMetricLabel(t, { comments: 'Comments' })} />; }
const chips = (entry, locale = 'en') => render(<I18nProvider locale={locale}><Chips entry={entry} /></I18nProvider>);
const IG = { platform: 'instagram', metrics: { views: 87, reach: 77, total_interactions: 6, likes: 6, comments: 0, shares: 0, saved: 0 } };

describe('MetricChips', () => {
  it('shows the first numbers of the network, the rest behind one button and back again', () => {
    chips(IG);
    expect(screen.getByText('Views')).toBeInTheDocument();
    expect(screen.queryByText('Likes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+4 more' })); expect(screen.getByText('Likes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Less' })); expect(screen.queryByText('Likes')).toBeNull();
  });
  it('a network without a list of its own shows its first three', () => {
    chips({ platform: 'elsewhere', metrics: { a: 1, b: 2, c: 3, d: 4 } });
    expect(screen.getByRole('button', { name: '+1 more' })).toBeInTheDocument();
  });
  it('new numbers show by themselves (Nostr zaps)', () => {
    chips({ platform: 'nostr', metrics: { reactions: 3, zaps: 2, zapSats: 210 } });
    expect(screen.getByText('Zaps')).toBeInTheDocument();
  });
  it('speaks the language of the Studio, not the one of the answer (US-I18N-01)', () => {
    chips({ platform: 'youtube', metrics: { views: 9, likes: 2, comments: 7 } }, 'de-CH');
    expect(screen.getByText('Kommentare')).toBeInTheDocument();
    expect(screen.queryByText('Comments')).toBeNull();
  });
});
