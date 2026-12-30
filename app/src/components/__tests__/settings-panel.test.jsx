import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { I18nProvider } from '../../lib/i18n.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { SelectRow } from '../ui/SettingRow.jsx';
import { SettingGroup, SettingsPanel } from '../ui/SettingsPanel.jsx';
import { axeClean } from '../../test-utils/axe.js';

function Page({ onBack = null }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('a');
  return (
    <I18nProvider locale="en"><TooltipProvider>
      <SettingsPanel open={open} onOpenChange={setOpen} title="Page settings" scope="Only for Alpenrad" tip="Page settings" onBack={onBack} trigger={<button type="button" aria-label="Page settings">gear</button>}>
        <SettingGroup title="Times"><SelectRow id="f" label="Field" value={value} onChange={setValue} options={[['a', 'First'], ['b', 'Second']]} /></SettingGroup>
      </SettingsPanel>
      <p>the page</p>
      <div data-app-toast=""><button type="button">Undo</button></div>
    </TooltipProvider></I18nProvider>
  );
}
const gear = () => screen.getByRole('button', { name: 'Page settings' });
const panel = () => screen.queryByRole('dialog', { name: 'Page settings' });

describe('the settings panel', () => {
  it('opens from its button, says for whom it counts, and gives the focus back on Escape', async () => {
    render(<Page />);
    await userEvent.click(gear());
    expect(panel()).toHaveTextContent('Only for Alpenrad');
    expect(screen.getByRole('region', { name: 'Times' })).toBeInTheDocument();
    await axeClean(panel());
    await userEvent.keyboard('{Escape}');
    expect(panel()).toBeNull();
    expect(gear()).toHaveFocus();
  });
  it('a press on the page closes it, a press on a toast does not', async () => {
    render(<Page />);
    await userEvent.click(gear());
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(panel()).not.toBeNull();
    await userEvent.click(screen.getByText('the page'));
    expect(panel()).toBeNull();
  });
  it('its button closes it again', async () => {
    render(<Page />);
    await userEvent.click(gear());
    await userEvent.click(gear());
    expect(panel()).toBeNull();
  });
  it('Escape in an open list closes the list only, and a choice keeps the panel', async () => {
    render(<Page />);
    await userEvent.click(gear());
    await userEvent.click(screen.getByRole('combobox', { name: 'Field' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(panel()).not.toBeNull();
    await userEvent.click(screen.getByRole('combobox', { name: 'Field' }));
    await userEvent.click(screen.getByRole('option', { name: 'Second' }));
    expect(panel()).not.toBeNull();
    expect(screen.getByRole('combobox', { name: 'Field' })).toHaveTextContent('Second');
  });
  it('a page inside it has a way back', async () => {
    const onBack = vi.fn();
    render(<Page onBack={onBack} />);
    await userEvent.click(gear());
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
  });
});
