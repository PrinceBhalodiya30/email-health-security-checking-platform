'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { useThemePreference } from '@/components/theme/theme-provider';
import { cn } from '@/lib/utils/cn';
import type { NavGroup } from './nav-list';

export interface PaletteCommand {
  id: string;
  label: string;
  /** Group heading shown beside the label (for example "Go to · Protect"). */
  hint: string;
  run: () => void;
}

/** Case-insensitive match on every typed word, in label or hint. Empty query returns everything. */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands;
  return commands.filter((c) => {
    const haystack = `${c.label} ${c.hint}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

/**
 * Ctrl/Cmd+K quick navigation. Commands come only from navigation the user can already see
 * (role-filtered by the caller) plus a dark-mode switch, so it grants no extra access.
 */
export function CommandPalette({ groups }: Readonly<{ groups: NavGroup[] }>) {
  const router = useRouter();
  const { preference, setPreference } = useThemePreference();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const nav = groups.flatMap((group) =>
      group.items.map((item) => ({
        id: `nav:${item.href}`,
        label: item.label,
        hint: group.label ? `Go to · ${group.label}` : 'Go to',
        run: () => router.push(item.href),
      })),
    );
    return [
      ...nav,
      {
        id: 'pref:theme',
        label: preference === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
        hint: 'Preferences',
        run: () => setPreference(preference === 'dark' ? 'light' : 'dark'),
      },
    ];
  }, [groups, router, preference, setPreference]);

  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const safeActive = Math.min(active, Math.max(results.length - 1, 0));

  const choose = (command: PaletteCommand | undefined) => {
    if (!command) return;
    setOpen(false);
    command.run();
  };

  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="Command palette" description="Type to find a page or setting." size="lg" hideTitle>
      <input
        ref={inputRef}
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={results.length ? `${listId}-${safeActive}` : undefined}
        aria-label="Search pages and settings"
        placeholder="Search pages and settings…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive(Math.min(safeActive + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive(Math.max(safeActive - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(results[safeActive]);
          }
        }}
        className="h-11 w-full rounded-lg border border-outline bg-surface px-3 text-body text-on-surface focus:border-primary focus:outline-none"
      />
      <ul id={listId} role="listbox" aria-label="Results" className="mt-3 max-h-72 overflow-y-auto">
        {results.map((command, index) => (
          <li
            key={command.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === safeActive}
            onMouseMove={() => setActive(index)}
            onClick={() => choose(command)}
            className={cn(
              'flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-body-sm',
              index === safeActive ? 'bg-primary-container text-on-primary-container' : 'text-on-surface',
            )}
          >
            <span className="font-medium">{command.label}</span>
            <span className="text-caption text-on-surface-muted">{command.hint}</span>
          </li>
        ))}
        {results.length === 0 && (
          <li role="presentation" className="px-3 py-6 text-center text-body-sm text-on-surface-muted">
            No matches.
          </li>
        )}
      </ul>
      <p className="mt-3 text-caption text-on-surface-muted">
        <kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close.
      </p>
    </Dialog>
  );
}
