import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { axeClean } from '../../test-utils/axe.js';
import { Folds } from '../insights/Folds.jsx';
import { useWords } from '../insights/words.js';
import { TooltipProvider } from '../ui/Tooltip.jsx';
import { I18nProvider } from '../../lib/i18n.js';

// "Summary as text", folded at the end of the Insights page. Copy writes the text to the clipboard,
// Download makes a file of it. jsdom has neither, so both are stubbed.
let digestData;
function Part() {
  return <Folds w={useWords({})} on={{ audience: false, digest: true }} onHide={() => {}} account={{}} digest={digestData?.digest} digestAt={digestData?.generatedAt} />;
}
const renderDigest = () => render(<I18nProvider locale="en"><TooltipProvider><Part /></TooltipProvider></I18nProvider>);
async function openDigest() {
  const r = renderDigest();
  await userEvent.click(screen.getByRole('button', { name: /^Summary as text/ }));
  return r;
}

describe('the summary as text: Copy and Download', () => {
  let writeText;
  let createObjectURL;
  let revokeObjectURL;
  let realCreateElement;

  beforeEach(() => {
    digestData = { digest: '# Weekly digest\n- one\n- two', generatedAt: '2026-06-16T08:00:00.000Z' };

    writeText = vi.fn(() => Promise.resolve());

    createObjectURL = vi.fn(() => 'blob:mock-url');
    revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    realCreateElement = document.createElement.bind(document);
  });

  afterEach(() => {
    // Always restore document.createElement so a failed Download test never
    // leaks a self-referential spy into the next test (infinite recursion).
    vi.restoreAllMocks();
  });

  it('is not there when there is no summary', () => {
    digestData = null;
    renderDigest();
    expect(screen.queryByRole('button', { name: /^Summary as text/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /download/i })).not.toBeInTheDocument();
  });

  it('Copy writes the digest text to navigator.clipboard', async () => {
    const user = userEvent.setup();
    // userEvent.setup() installs its own clipboard stub, so override AFTER setup
    // to assert the component's writeText call lands on our spy.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    await openDigest();
    await user.click(screen.getByRole('button', { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('# Weekly digest\n- one\n- two'));
  });

  it('Download creates an object URL, clicks a synthesized <a download>, then revokes the URL', async () => {
    const clicks = [];
    const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = realCreateElement(tag);
      if (tag === 'a') {
        el.click = vi.fn(() => clicks.push({ href: el.href, download: el.download }));
      }
      return el;
    });

    const user = userEvent.setup();
    await openDigest();
    await user.click(screen.getByRole('button', { name: /download/i }));

    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    // The Blob handed to createObjectURL is a text/markdown blob.
    const blobArg = createObjectURL.mock.calls[0][0];
    expect(blobArg).toBeInstanceOf(Blob);
    expect(blobArg.type).toMatch(/markdown/);
    // A synthesized <a download> was clicked with the date-stamped filename...
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe('pendpost-digest-2026-06-16.md');
    // ...and the object URL was revoked afterwards (no leak).
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');

    createElementSpy.mockRestore();
  });

  it('has no axe violations with the digest controls present', async () => {
    const { container } = await openDigest();
    expect(await axeClean(container)).toHaveNoViolations();
  });
});
