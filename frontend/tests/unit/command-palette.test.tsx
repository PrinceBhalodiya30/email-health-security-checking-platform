import { act, fireEvent, render, screen } from '@testing-library/react';
import { Globe } from 'lucide-react';
import { CommandPalette, filterCommands, type PaletteCommand } from '@/components/layout/command-palette';
import { ThemeProvider } from '@/components/theme/theme-provider';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/dashboard' }));

const cmd = (id: string, label: string, hint = 'Go to'): PaletteCommand => ({ id, label, hint, run: jest.fn() });

describe('filterCommands', () => {
  const all = [cmd('a', 'Domains', 'Go to · Protect'), cmd('b', 'Scans', 'Go to · Protect'), cmd('c', 'Settings', 'Go to · Workspace')];
  it('returns everything for an empty query', () => expect(filterCommands(all, '  ')).toHaveLength(3));
  it('matches every word in label or hint, case-insensitively', () => {
    expect(filterCommands(all, 'work set').map((c) => c.id)).toEqual(['c']);
    expect(filterCommands(all, 'SCANS').map((c) => c.id)).toEqual(['b']);
    expect(filterCommands(all, 'zzz')).toHaveLength(0);
  });
});

describe('CommandPalette', () => {
  const groups = [{ label: 'Protect', items: [{ href: '/dashboard/domains', label: 'Domains', icon: Globe }] }];
  const mount = () => render(<ThemeProvider><CommandPalette groups={groups} /></ThemeProvider>);

  beforeEach(() => {
    push.mockClear();
    window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never);
  });

  it('opens on Ctrl+K, filters, and navigates on Enter', () => {
    mount();
    expect(screen.queryByRole('combobox')).toBeNull();
    act(() => { fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'dom' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/dashboard/domains');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('shows an empty state when nothing matches', () => {
    mount();
    act(() => { fireEvent.keyDown(document, { key: 'k', metaKey: true }); });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'qqq' } });
    expect(screen.getByText('No matches.')).toBeTruthy();
  });
});
