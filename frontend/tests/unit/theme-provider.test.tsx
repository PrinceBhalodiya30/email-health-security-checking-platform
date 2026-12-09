import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  ThemeProvider,
  ThemeSelector,
} from '@/components/theme/theme-provider';

const STORAGE_KEY = 'domainpulse-theme';

describe('theme preference', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('restores a saved theme preference', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'dark');

    render(
      <ThemeProvider>
        <ThemeSelector />
      </ThemeProvider>,
    );

    const toggle = await screen.findByRole('switch', { name: 'Dark mode' });
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('toggles between light and dark and persists the selection', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'light');

    render(
      <ThemeProvider>
        <ThemeSelector />
      </ThemeProvider>,
    );

    const toggle = await screen.findByRole('switch', { name: 'Dark mode' });
    await waitFor(() => {
      expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveAttribute('title', 'Switch to light mode');

    fireEvent.click(toggle);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(toggle).toHaveAttribute('title', 'Switch to dark mode');
  });
});
