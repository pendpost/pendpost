import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentConnect } from '../Setup.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';

// "Connect an agent": the owner copies a text for the agent, with a key only this agent has.
const KEY = 'pp_test-key';
let keys;
const createMock = vi.fn(async (name) => { const agent = { id: 'k1', name, usedAt: null }; keys = [agent]; return { ok: true, agent, key: KEY }; });
const removeMock = vi.fn(async () => { keys = []; return { ok: true }; });
vi.mock('../../lib/ownerData.js', async (orig) => ({
  ...(await orig()),
  useAgentKeys: () => ({ data: { keys }, isError: false }),
  createAgentKey: (...a) => createMock(...a),
  removeAgentKey: (...a) => removeMock(...a),
}));

const show = () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider><ConfirmProvider><AgentConnect /></ConfirmProvider></TooltipProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
};
beforeEach(() => { keys = []; createMock.mockClear(); removeMock.mockClear(); });

describe('Connect an agent', () => {
  it('makes a text to paste, with the key in it', async () => {
    const user = show();
    await user.click(screen.getByText('Connect an agent to pendpost'));
    await user.type(screen.getByLabelText('Name of your agent'), '  Codex ');
    await user.click(screen.getByRole('button', { name: 'Make the text' }));
    expect(createMock).toHaveBeenCalledWith('Codex');
    expect(await screen.findByText('Paste this into Codex')).toBeInTheDocument();
    const text = screen.getByText(/Connect yourself to pendpost/);
    expect(text.textContent).toContain(`X-Pendpost-Agent-Key: ${KEY}`);
    // The terminal lines carry the same key, and only for who asks for them.
    expect(screen.queryByText(/claude mcp add/)).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'For developers' }));
    expect(screen.getByText(/claude mcp add/).textContent).toContain(KEY);
  });

  it('says so when the name is taken, and shows no text', async () => {
    createMock.mockRejectedValueOnce(Object.assign(new Error('taken'), { code: 'conflict' }));
    const user = show();
    await user.type(screen.getByLabelText('Name of your agent'), 'Codex');
    await user.click(screen.getByRole('button', { name: 'Make the text' }));
    expect(await screen.findByText('This name is taken. Choose another one.')).toBeInTheDocument();
    expect(screen.queryByText(/Connect yourself to pendpost/)).toBeNull();
  });

  it('removes a key only after a yes', async () => {
    keys = [{ id: 'k1', name: 'Codex', usedAt: null }];
    const user = show();
    await user.click(screen.getByRole('button', { name: 'Remove Codex' }));
    expect(removeMock).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog').catch(() => screen.findByRole('alertdialog'));
    await user.click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Remove'));
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith('k1'));
  });
});
