import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import FirstRunEmptyState from '../FirstRunEmptyState.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';

// FirstRunEmptyState (US-ONB-03): a zero-campaign welcome that offers one primary
// action (create the first campaign, US-ONB-04) and embeds the readiness checklist.
// We mock the data + write layer (createCampaign plus the pendpost_health hook the
// embedded checklist reads).
const createCampaign = vi.fn(() => Promise.resolve({ ok: true, campaign: { id: 'spring-launch' } }));

vi.mock('../../lib/api.js', () => ({
  createCampaign: (...a) => createCampaign(...a),
  usePendpostHealth: () => ({
    data: { ok: true, ready: false, schedulerRunning: false, blockers: ['Meta credentials not configured'], nextDue: [] },
    isLoading: false,
    isError: false,
  }),
  setSchedulerRunning: vi.fn(() => Promise.resolve({ ok: true })),
}));

function renderEmpty() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <FirstRunEmptyState />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => createCampaign.mockClear());

describe('FirstRunEmptyState', () => {
  it('welcomes the operator and frames the create-campaign flow (no mock framing)', () => {
    renderEmpty();
    expect(screen.getByText(/create your first campaign/i)).toBeInTheDocument();
    expect(screen.queryByText(/mock/i)).not.toBeInTheDocument();
  });

  it('creates a first campaign as the primary action', async () => {
    const user = userEvent.setup();
    renderEmpty();
    await user.type(screen.getByLabelText('Campaign name'), 'spring-launch');
    await user.click(screen.getByRole('button', { name: /create campaign/i }));
    await waitFor(() => expect(createCampaign).toHaveBeenCalledWith({ name: 'spring-launch' }));
  });

  it('embeds the readiness checklist so blockers are visible up front', () => {
    renderEmpty();
    expect(screen.getByText('Readiness')).toBeInTheDocument();
    expect(screen.getByText('Meta credentials not configured')).toBeInTheDocument();
  });

  it('asks for a name and never mentions an id', () => {
    renderEmpty();
    expect(screen.getByLabelText('Campaign name')).toBeInTheDocument();
    expect(screen.queryByText(/lowercase letters|campaign id/i)).not.toBeInTheDocument();
  });

  it('takes a name as people write it: spaces, umlauts, signs', async () => {
    const user = userEvent.setup();
    renderEmpty();
    expect(screen.getByRole('button', { name: /create campaign/i })).toBeDisabled();
    await user.type(screen.getByLabelText('Campaign name'), '  Frühling & Öffnung 2027! ');
    await user.click(screen.getByRole('button', { name: /create campaign/i }));
    await waitFor(() => expect(createCampaign).toHaveBeenCalledWith({ name: 'Frühling & Öffnung 2027!' }));
  });

  // The raw-error sweep: any other create failure is one plain sentence; the server's English
  // line never renders inline, it rides the house "?" beside the alert.
  it('a message-less create failure still shows the plain sentence', async () => {
    const user = userEvent.setup();
    createCampaign.mockRejectedValueOnce(new Error());
    renderEmpty();
    await user.type(screen.getByLabelText('Campaign name'), 'spring-launch');
    await user.click(screen.getByRole('button', { name: /create campaign/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the campaign');
  });

  it('an English server error is not inline; it is the "?" description', async () => {
    const user = userEvent.setup();
    createCampaign.mockRejectedValueOnce(new Error('HTTP 500 internal'));
    renderEmpty();
    await user.type(screen.getByLabelText('Campaign name'), 'spring-launch');
    await user.click(screen.getByRole('button', { name: /create campaign/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not create the campaign');
    expect(alert).not.toHaveTextContent(/HTTP 500/);
    expect(screen.getByRole('button', { name: /more about this/i })).toHaveAccessibleDescription('HTTP 500 internal');
  });

  it('associates the error with the input for screen readers', async () => {
    const user = userEvent.setup();
    createCampaign.mockRejectedValueOnce(new Error());
    renderEmpty();
    const input = screen.getByLabelText('Campaign name');
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    await user.type(input, 'Bad Id!');
    await user.click(screen.getByRole('button', { name: /create campaign/i }));
    const errorId = (await screen.findByRole('alert')).getAttribute('id');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', errorId);
  });

  it('has no axe violations', async () => {
    const { container } = renderEmpty();
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
