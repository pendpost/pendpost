import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import { Folds } from '../insights/Folds.jsx';
import { useWords } from '../insights/words.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// The plain numbers of an account (Telegram subscribers) inside "Audience and Google searches".
// The page itself, with its answer and its switches, is in numbers-page.test.jsx.
let insightsData;
function Part() {
  return <Folds w={useWords({})} on={{ audience: true, digest: false }} onHide={() => {}} account={insightsData.account || {}} labels={insightsData.metricLabels} />;
}
const renderInsights = () => render(<I18nProvider locale="en"><TooltipProvider><Part /></TooltipProvider></I18nProvider>);

const TELEGRAM_ACCOUNT = {
  telegram: { metrics: { subscribers: 4213 }, fetchedAt: '2026-07-10T00:00:00.000Z' },
};

const toggle = () => screen.getByRole('button', { name: /^Audience and Google searches/ });

describe('Insights "Audience and Google searches" scalar sub-render (spec 08)', () => {
  it('renders the telegram subscribers chip once expanded', async () => {
    insightsData = { lastFetch: new Date().toISOString(), items: [], metricLabels: {}, account: TELEGRAM_ACCOUNT };
    renderInsights();
    expect(screen.queryByText('Subscribers')).not.toBeInTheDocument();
    await userEvent.click(toggle());
    expect(screen.getByText('Subscribers')).toBeInTheDocument();
    expect(screen.getByText('4,213')).toBeInTheDocument();
  });

  it('omits the block entirely when the lane has no metrics (no phantom chip row)', async () => {
    insightsData = {
      lastFetch: new Date().toISOString(), items: [], metricLabels: {},
      account: { telegram: { metrics: {}, fetchedAt: '2026-07-10T00:00:00.000Z' } },
    };
    renderInsights();
    await userEvent.click(toggle());
    expect(screen.queryByText('Subscribers')).not.toBeInTheDocument();
  });

  it('composes alongside a gbp performance block in the SAME panel (no rewrite of the container)', async () => {
    insightsData = {
      lastFetch: new Date().toISOString(), items: [], metricLabels: {},
      account: {
        gbp: { performance: { calls: 4, websiteClicks: 8, directions: 2, bookings: 0, conversations: 1, impressions: 90 }, fetchedAt: '2026-07-10T00:00:00.000Z' },
        ...TELEGRAM_ACCOUNT,
      },
    };
    renderInsights();
    await userEvent.click(toggle());
    expect(screen.getByText('Calls')).toBeInTheDocument(); // gbp block
    expect(screen.getByText('Subscribers')).toBeInTheDocument(); // telegram block
  });

  it('is accessible when expanded (axeClean)', async () => {
    insightsData = { lastFetch: new Date().toISOString(), items: [], metricLabels: {}, account: TELEGRAM_ACCOUNT };
    const { container } = renderInsights();
    await userEvent.click(toggle());
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
