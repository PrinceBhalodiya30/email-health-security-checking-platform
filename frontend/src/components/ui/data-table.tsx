'use client';

import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { Fragment, ReactNode, useMemo, useState } from 'react';
import { cn } from '@/lib/utils/cn';
import { Alert } from './alert';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { SkeletonRows } from './skeleton';

export type SortDirection = 'asc' | 'desc';
export interface SortState {
  id: string;
  direction: SortDirection;
}

export interface DataTableColumn<Row> {
  id: string;
  /** Column heading. Also used as the stacked-card label on small screens. */
  header: string;
  cell: (row: Row) => ReactNode;
  align?: 'left' | 'right';
  /** Makes the heading a sort button. */
  sortable?: boolean;
  /** Value for client-side sorting. Omit when sorting happens on the server (use `onSortChange`). */
  sortValue?: (row: Row) => string | number | null;
  className?: string;
  /** Card layout (small screens): this column becomes the card title, shown without a label. */
  primary?: boolean;
  /** Card layout: long text goes under its label, left-aligned, instead of beside it. */
  block?: boolean;
  /** Text shown when the cell renders nothing. `null` leaves it blank and hides it in card layout (use for action columns). Default "—". */
  emptyText?: string | null;
}

function isEmptyContent(value: ReactNode): boolean {
  return value === null || value === undefined || value === false || value === '';
}

function compare(a: string | number | null, b: string | number | null): number {
  if (a === b) return 0;
  if (a === null) return 1; // nulls always last
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Shared table: consistent header, `aria-sort`, sortable headings, loading / error / empty rows,
 * optional expandable detail row, and the stacked-card layout on small screens
 * (the `responsive-table` class and each cell's `data-label` drive the card CSS in globals.css).
 *
 * Sorting is controlled when `onSortChange` is given (server-side sorting: pass already-sorted
 * rows). Otherwise rows are sorted in the browser using each column's `sortValue`. Pagination,
 * filters and the surrounding Card stay with the caller.
 */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  getRowKey,
  isLoading = false,
  error = null,
  onRetry,
  loadingLabel = 'Loading',
  emptyTitle = 'Nothing to show',
  emptyDescription,
  emptyAction,
  sort,
  onSortChange,
  expandedRowId = null,
  renderExpanded,
  rowClassName,
  stickyHeader = false,
}: Readonly<{
  caption: string;
  columns: DataTableColumn<Row>[];
  rows: Row[];
  getRowKey: (row: Row) => string;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  loadingLabel?: string;
  emptyTitle?: string;
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
  sort?: SortState | null;
  onSortChange?: (next: SortState | null) => void;
  expandedRowId?: string | null;
  renderExpanded?: (row: Row) => ReactNode;
  rowClassName?: (row: Row) => string | undefined;
  stickyHeader?: boolean;
}>) {
  const [localSort, setLocalSort] = useState<SortState | null>(null);
  const controlled = onSortChange !== undefined;
  const activeSort = controlled ? (sort ?? null) : localSort;

  const visibleRows = useMemo(() => {
    if (controlled || !activeSort) return rows;
    const column = columns.find((c) => c.id === activeSort.id);
    if (!column?.sortValue) return rows;
    const get = column.sortValue;
    const dir = activeSort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      // Keep nulls last regardless of direction.
      if (av === null || bv === null) return compare(av, bv);
      return compare(av, bv) * dir;
    });
  }, [rows, columns, activeSort, controlled]);

  const requestSort = (id: string) => {
    // none -> asc -> desc -> none
    let next: SortState | null;
    if (activeSort?.id !== id) next = { id, direction: 'asc' };
    else if (activeSort.direction === 'asc') next = { id, direction: 'desc' };
    else next = null;
    if (controlled) onSortChange(next);
    else setLocalSort(next);
  };

  const colSpan = columns.length;
  const messageRow = (content: ReactNode) => (
    <tr>
      <td colSpan={colSpan} className="px-4 py-6 sm:px-6">
        {content}
      </td>
    </tr>
  );

  let body: ReactNode;
  if (isLoading) {
    body = messageRow(<SkeletonRows rows={4} label={loadingLabel} />);
  } else if (error) {
    body = messageRow(
      <Alert
        variant="error"
        action={
          onRetry && (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          )
        }
      >
        {error}
      </Alert>,
    );
  } else if (visibleRows.length === 0) {
    body = messageRow(<EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />);
  } else {
    body = visibleRows.map((row) => {
      const key = getRowKey(row);
      return (
        <Fragment key={key}>
          <tr className={cn('hover:bg-surface-subtle', rowClassName?.(row))}>
            {columns.map((column) => {
              const content = column.cell(row);
              const empty = isEmptyContent(content);
              const emptyText = column.emptyText === undefined ? '—' : column.emptyText;
              return (
                <td
                  key={column.id}
                  data-label={column.header}
                  data-primary={column.primary ? '' : undefined}
                  data-block={column.block ? '' : undefined}
                  data-empty={empty && emptyText === null ? '' : undefined}
                  className={cn(
                    'px-4 py-3.5 align-middle first:pl-6 last:pr-6',
                    column.align === 'right' && 'text-right',
                    column.className,
                  )}
                >
                  <div className="dt-cell">
                    {empty ? <span className="text-on-surface-muted">{emptyText}</span> : content}
                  </div>
                </td>
              );
            })}
          </tr>
          {renderExpanded && expandedRowId === key && (
            <tr id={`${key}-detail`} className="bg-surface-subtle">
              <td colSpan={colSpan} className="px-4 py-3 sm:px-6">
                {renderExpanded(row)}
              </td>
            </tr>
          )}
        </Fragment>
      );
    });
  }

  return (
    <div className="overflow-x-auto">
      <table className="responsive-table w-full border-collapse text-left text-body-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className={cn(stickyHeader && 'sticky top-0 z-10')}>
          <tr className="border-b border-outline-subtle bg-surface-subtle text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            {columns.map((column) => {
              const isSorted = activeSort?.id === column.id;
              const ariaSort = column.sortable
                ? isSorted
                  ? activeSort.direction === 'asc'
                    ? 'ascending'
                    : 'descending'
                  : 'none'
                : undefined;
              const Icon = isSorted ? (activeSort.direction === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
              return (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={ariaSort}
                  className={cn('px-4 py-3 first:pl-6 last:pr-6', column.align === 'right' && 'text-right', stickyHeader && 'bg-surface-subtle')}
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      onClick={() => requestSort(column.id)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1 rounded uppercase tracking-wide hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        isSorted && 'text-on-surface',
                      )}
                    >
                      {column.header}
                      <Icon className="h-3 w-3" aria-hidden="true" />
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-outline-subtle">{body}</tbody>
      </table>
    </div>
  );
}
