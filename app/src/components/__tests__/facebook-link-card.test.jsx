import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { PostPreview } from '../ui.jsx';
import { I18nProvider } from '../../lib/i18n.js';

const show = (post) => render(<I18nProvider><PostPreview post={{ type: 'text', caption: 'Hi', ...post }} /></I18nProvider>).container.textContent;

describe('net-fb: the preview of a Facebook text post', () => {
  it('names the linked page and does not invent a title', () => {
    const text = show({ platforms: ['facebook'], link: 'https://www.a.example/x', title: 'Mine' });
    expect(text).toContain('a.example');
    expect(text).not.toContain('Mine');
    expect(text).not.toMatch(/LinkedIn/);
  });
  it('shows a card for each network that builds one', () => {
    expect(show({ platforms: ['facebook', 'linkedin'], link: 'https://a.example/x', title: 'Mine' })).toMatch(/LinkedIn.*Facebook/s);
  });
  it('shows nothing for plain text', () => {
    expect(show({ platforms: ['facebook'] })).toBe('');
  });
});
