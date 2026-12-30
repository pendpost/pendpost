import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import { Folds } from '../insights/Folds.jsx';
import { useWords } from '../insights/words.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// "Audience and Google searches", folded at the end of the Insights page: what a network says about the
// people of an account. Google first (calls, directions, search words).
// The page itself, with its answer and its switches, is in numbers-page.test.jsx.
let insightsData;
function Part() {
  return <Folds w={useWords({})} on={{ audience: true, digest: false }} onHide={() => {}} account={insightsData.account || {}} labels={insightsData.metricLabels} />;
}
const renderInsights = () => render(<I18nProvider locale="en"><TooltipProvider><Part /></TooltipProvider></I18nProvider>);

const GBP_ACCOUNT = {
  gbp: {
    performance: {
      calls: 42, websiteClicks: 128, directions: 63, bookings: 7, conversations: 19, impressions: 3400,
      searchKeywords: [{ keyword: 'coffee near me', count: 320 }, { keyword: 'cafe open now', count: 95 }],
    },
    fetchedAt: '2026-07-10T00:00:00.000Z',
  },
};

const toggle = () => screen.getByRole('button', { name: /^Audience and Google searches/ });

describe('Insights "Audience and Google searches" collapsible (spec 04)', () => {
  it('renders the collapsible when an account.gbp block exists', () => {
    insightsData = { lastFetch: new Date().toISOString(), items: [], metricLabels: {}, account: GBP_ACCOUNT };
    renderInsights();
    expect(toggle()).toBeInTheDocument();
  });

  it('shows the local metric chips + search keywords once expanded', async () => {
    insightsData = { lastFetch: new Date().toISOString(), items: [], metricLabels: {}, account: GBP_ACCOUNT };
    renderInsights();
    // Collapsed by default - the chips are not mounted until the disclosure opens.
    expect(screen.queryByText('Calls')).not.toBeInTheDocument();
    await userEvent.click(toggle());
    // The metric labels resolve via the shared metric.* locale keys.
    expect(screen.getByText('Calls')).toBeInTheDocument();
    expect(screen.getByText('Directions')).toBeInTheDocument();
    expect(screen.getByText('Bookings')).toBeInTheDocument();
    expect(screen.getByText('Conversations')).toBeInTheDocument();
    // Values + the top search keywords render.
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('coffee near me')).toBeInTheDocument();
    expect(screen.getByText('cafe open now')).toBeInTheDocument();
  });

  it('says so when no network gives anything about the people', async () => {
    for (const account of [{}, undefined, { someday: { metrics: { a: 1 } } }]) {
      insightsData = { metricLabels: {}, account };
      const { unmount } = renderInsights();
      await userEvent.click(toggle());
      expect(screen.getByText(/^No network/)).toBeInTheDocument();
      unmount();
    }
  });

  it('is accessible when expanded (axeClean)', async () => {
    insightsData = { lastFetch: new Date().toISOString(), items: [], metricLabels: {}, account: GBP_ACCOUNT };
    const { container } = renderInsights();
    await userEvent.click(toggle());
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
