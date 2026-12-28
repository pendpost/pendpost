// The house dropdown (ui/Select.jsx): a select-only combobox whose list opens below the field.
import { useState } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Select } from '../Select.jsx';
import { FIELD } from '../tokens.js';
import { Modal } from '../../ui.jsx';
import { TooltipProvider } from '../Tooltip.jsx';
import { axeClean } from '../../../test-utils/axe.js';

function Field({ initial = 'reel', onPick, children, ...props }) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <label htmlFor="fmt">Format</label>
      <Select id="fmt" value={value} onChange={(e) => { setValue(e.target.value); onPick?.(e.target.value); }} className={FIELD} {...props}>
        {children || (
          <>
            <option value="reel">Reel</option>
            <option value="story">Story</option>
            <option value="old" disabled>Retired</option>
            {['Text', 'Video'].map((l) => <option key={l} value={l.toLowerCase()}>{l}</option>)}
          </>
        )}
      </Select>
      <button type="button">after</button>
    </div>
  );
}
const field = () => screen.getByRole('combobox', { name: 'Format' });
const activeText = () => document.getElementById(field().getAttribute('aria-activedescendant'))?.textContent;

afterEach(() => { vi.restoreAllMocks(); });

describe('Select', () => {
  it('is named by its label, shows the chosen words and wears the text field surface', () => {
    render(<Field initial="story" />);
    expect(field()).toHaveTextContent('Story');
    expect(field()).toHaveAttribute('aria-expanded', 'false');
    for (const c of FIELD.split(' ')) expect(field()).toHaveClass(c);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens a labelled list below the field, outside any clipping parent, and picks by click', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<div data-testid="clip" className="overflow-hidden"><Field onPick={onPick} /></div>);
    await user.click(field());
    const list = screen.getByRole('listbox', { name: 'Format' });
    expect(list).toHaveAttribute('data-side', 'bottom');
    expect(screen.getByTestId('clip')).not.toContainElement(list);
    expect(within(list).getByRole('option', { selected: true })).toHaveTextContent('Reel');
    await user.click(within(list).getByRole('option', { name: 'Video' }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith('video');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field()).toHaveFocus();
  });

  it('works by keyboard: arrows skip a disabled option, Enter picks, focus stays on the field', async () => {
    const user = userEvent.setup();
    render(<Field />);
    await user.tab();
    await user.keyboard('{ArrowDown}');
    expect(activeText()).toBe('Reel');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(activeText()).toBe('Text');
    await user.keyboard('{End}{ArrowDown}');
    expect(activeText()).toBe('Video');
    await user.keyboard('{Home}{ArrowDown}{Enter}');
    expect(field()).toHaveTextContent('Story');
    expect(field()).toHaveFocus();
  });

  it('type-ahead finds a label, also from the closed field, and Space picks it', async () => {
    const user = userEvent.setup();
    render(<Field />);
    await user.tab();
    await user.keyboard('vi');
    expect(activeText()).toBe('Video');
    await new Promise((r) => { setTimeout(r, 650); });
    await user.keyboard(' ');
    expect(field()).toHaveTextContent('Video');
  });

  it('Tab picks the active option and moves on; choosing the same value changes nothing', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Field onPick={onPick} />);
    await user.click(field());
    await user.keyboard('{Enter}');
    expect(onPick).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown}{ArrowDown}{Tab}');
    expect(onPick).toHaveBeenCalledExactlyOnceWith('story');
    expect(screen.getByRole('button', { name: 'after' })).toHaveFocus();
  });

  it('Escape closes the list and leaves the dialog and the value alone', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onPick = vi.fn();
    render(<TooltipProvider><Modal onClose={onClose} label="Dialog"><Field onPick={onPick} /></Modal></TooltipProvider>);
    await user.click(field());
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps its letters: a page shortcut never fires from the field', async () => {
    const user = userEvent.setup();
    const shortcut = vi.fn();
    document.addEventListener('keydown', shortcut);
    render(<Field />);
    field().focus();
    await user.keyboard('r');
    document.removeEventListener('keydown', shortcut);
    expect(shortcut).not.toHaveBeenCalled();
  });

  it('a disabled option cannot be picked and a disabled field does not open', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const { rerender } = render(<Field onPick={onPick} />);
    await user.click(field());
    await user.click(screen.getByRole('option', { name: 'Retired' }));
    expect(onPick).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    rerender(<Field disabled />);
    await user.click(field());
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('names option groups and shows the first choice for an unknown value, as a native select does', async () => {
    const user = userEvent.setup();
    render(<Field initial="nope"><option value="d">Device</option><optgroup label="Europe"><option value="z">Zurich</option></optgroup></Field>);
    expect(field()).toHaveTextContent('Device');
    await user.click(field());
    expect(screen.getByText('Europe')).toBeInTheDocument();
  });

  it('has no axe violations, closed or open', async () => {
    const user = userEvent.setup();
    const { baseElement } = render(<main><Field /></main>);
    expect(await axeClean(baseElement)).toHaveNoViolations();
    await user.click(field());
    expect(await axeClean(screen.getByRole('listbox'))).toHaveNoViolations();
  });
});
