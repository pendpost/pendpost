import { render, screen, fireEvent, act } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { Modal } from '../ui.jsx';
import { RowMenu } from '../ui/RowMenu.jsx';
import { Popover, PopoverTrigger, PopoverContent } from '../ui/Popover.jsx';
import { ConfirmProvider, useConfirm } from '../ui/confirm.jsx';
import { openEscapeLayers } from '../ui/escapeLayer.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';

// P2 (owner, 19.11.2026): in the post detail, one Escape on the open "..." menu closed the
// menu AND the whole post detail. Escape must close only the topmost layer: the menu first,
// then the dialog. The rule lives in the shared primitive (ui/escapeLayer.js), so every
// menu, popover or confirm opened inside a Modal behaves the same.

const esc = (el = document.activeElement || document.body) => fireEvent.keyDown(el, { key: 'Escape' });

// Every test unmounts and then checks the stack is empty again: no layer leaks.
const done = (unmount) => { unmount(); expect(openEscapeLayers()).toBe(0); };

function DialogWithRowMenu({ onClose }) {
  return (
    <Modal onClose={onClose} label="Post">
      <RowMenu items={[{ key: 'del', label: 'Delete', run: () => {} }]} label="More" />
    </Modal>
  );
}

function DialogWithPopoverMenu({ onClose }) {
  return (
    <Modal onClose={onClose} label="Post">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button">More</button>
        </PopoverTrigger>
        <PopoverContent>
          <button type="button">Delete</button>
        </PopoverContent>
      </Popover>
    </Modal>
  );
}

describe('Escape closes one layer', () => {
  it('a RowMenu inside a Modal: first Escape closes the menu, the second the dialog', () => {
    const onClose = vi.fn();
    const { unmount } = render(<TooltipProvider><DialogWithRowMenu onClose={onClose} /></TooltipProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeTruthy();

    const item = screen.getByRole('menuitem', { name: 'Delete' });
    item.focus();
    esc(item);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
    done(unmount);
  });

  it('a Radix popover menu inside a Modal (the post detail "..." menu): menu first, then the dialog', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<DialogWithPopoverMenu onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    await screen.findByRole('button', { name: 'Delete' });

    esc(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
    done(unmount);
  });

  it('a confirm opened over a dialog: Escape cancels the confirm and leaves the dialog open', async () => {
    const onClose = vi.fn();
    let answer;
    function Host() {
      const confirm = useConfirm();
      const [open] = useState(true);
      return open ? (
        <Modal onClose={onClose} label="Post">
          <button type="button" onClick={async () => { answer = await confirm({ title: 'Delete it?' }); }}>Delete</button>
        </Modal>
      ) : null;
    }
    const { unmount } = render(<ConfirmProvider><Host /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await screen.findByRole('dialog', { name: 'Delete it?' });

    await act(async () => { esc(); });
    expect(screen.queryByRole('dialog', { name: 'Delete it?' })).toBeNull();
    expect(answer).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
    done(unmount);
  });

  it('an Escape a field already handled (inline revert) does not also close the dialog', () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <Modal onClose={onClose} label="Post">
        <input aria-label="Name" onKeyDown={(e) => { if (e.key === 'Escape') e.preventDefault(); }} />
      </Modal>,
    );
    esc(screen.getByLabelText('Name'));
    expect(onClose).not.toHaveBeenCalled();
    done(unmount);
  });
});
