import { render, screen, waitFor } from '@testing-library/react';
import { chooseOption, optionValues } from '../../test-utils/select.js';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Settings from '../Settings.jsx';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { ConfirmProvider } from '../ui/confirm.jsx';
import { I18nProvider } from '../../lib/i18n.js';
import en from '../../locales/en.json';
import de from '../../locales/de-CH.json';

// The workspace's agent switches for the first look at every failure (owner's pick 12.12.2026):
// "Agent looks at every new failure" (posting.agent.autoDiagnose, default on) and "Agent looks per
// day, at most" (posting.agent.diagnosePerDay, 5 / 10 / 20 / 50, default 20). Partial writes of
// the agent subtree; a refusal reverts.
const saveConfigMock = vi.fn(() => Promise.resolve({ ok: true }));
let posting;

vi.mock('../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useConfig: () => ({ data: { ok: true, rev: 'rev-1', posting }, isLoading: false }),
  saveConfig: (...a) => saveConfigMock(...a),
}));
vi.mock('../AutonomyLedger.jsx', () => ({ default: () => <div /> }));
vi.mock('../RadarSearches.jsx', () => ({ default: () => <div />, RadarGeo: () => <div />, RadarBrand: () => <div /> }));

function renderSettings(focus = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en">
        <ConfirmProvider>
          <TooltipProvider>
            <Settings focus={focus} />
          </TooltipProvider>
        </ConfirmProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const SWITCH = en.strings['agentDiagnose.setting.label'];
const PER_DAY = en.strings['agentDiagnose.perDay.label'];

beforeEach(() => {
  saveConfigMock.mockReset();
  saveConfigMock.mockImplementation(() => Promise.resolve({ ok: true }));
  posting = { locale: 'en', defaultTimezone: 'UTC', radar: {} };
});

describe('Settings: the agent looks at every new failure', () => {
  it('defaults: on, 20 a day, the four choices', () => {
    renderSettings();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    const select = screen.getByLabelText(PER_DAY);
    expect(select).toHaveAttribute('data-value', '20');
    expect(optionValues(select)).toEqual(['5', '10', '20', '50']);
  });

  it('reads the saved values', () => {
    posting.agent = { autoDiagnose: false, diagnosePerDay: 50 };
    renderSettings();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText(PER_DAY)).toHaveAttribute('data-value', '50');
    expect(screen.getByLabelText(PER_DAY)).toBeDisabled();
  });

  it('saves partial writes of posting.agent', async () => {
    const user = userEvent.setup();
    renderSettings();
    await chooseOption(user, screen.getByLabelText(PER_DAY), '5');
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith('rev-1', { posting: { agent: { diagnosePerDay: 5 } } }));
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledWith('rev-1', { posting: { agent: { autoDiagnose: false } } }));
  });

  it('reverts when the server refuses', async () => {
    const user = userEvent.setup();
    saveConfigMock.mockImplementation(() => Promise.reject(Object.assign(new Error('nope'), { code: 'invalid_input' })));
    renderSettings();
    await chooseOption(user, screen.getByLabelText(PER_DAY), '50');
    await waitFor(() => expect(screen.getByLabelText(PER_DAY)).toHaveAttribute('data-value', '20'));
  });

  it('the copy exists in both locales', () => {
    for (const key of ['agentDiagnose.setting.label', 'agentDiagnose.setting.hint', 'agentDiagnose.perDay.label', 'tray.gear.title', 'tray.gear.placement', 'tray.gear.glyph', 'tray.gear.reset', 'tray.gear.all']) {
      expect(en.strings[key], key).toBeTruthy();
      expect(de.strings[key], key).toBeTruthy();
    }
  });
});
