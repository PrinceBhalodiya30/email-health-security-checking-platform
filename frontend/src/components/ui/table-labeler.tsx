'use client';

import { useEffect } from 'react';

/**
 * Copies each column header into a data-label attribute on the cells below it, for tables with
 * the "responsive-table" class (see styles/globals.css). Mounted once at the app root; a
 * MutationObserver keeps labels right when rows load, change or paginate.
 */
function labelTable(table: HTMLTableElement): void {
  const heads = Array.from(table.querySelectorAll('thead th')).map(
    (th) => th.textContent?.trim() ?? '',
  );
  table.querySelectorAll('tbody tr').forEach((row) => {
    let column = 0;
    Array.from(row.children).forEach((cell) => {
      if (!(cell instanceof HTMLElement)) return;
      const span = Number(cell.getAttribute('colspan') ?? '1');
      if (span > 1) {
        column += span;
        return;
      }
      const label = heads[column];
      if (label && cell.dataset.label !== label) cell.dataset.label = label;
      // Short values (e.g. "Reject", "0") must not be broken mid-word to make a table fit.
      cell.toggleAttribute('data-short', (cell.textContent ?? '').trim().length <= 10);
      column += 1;
    });
  });
}

function labelAllTables(): void {
  document
    .querySelectorAll<HTMLTableElement>('table.responsive-table, table.fit-table')
    .forEach(labelTable);
}

export function TableLabeler() {
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(labelAllTables);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return null;
}
