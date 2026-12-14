'use client';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils/cn';

/**
 * Canonical shape returned by every paginated list endpoint.
 * Mirrors `PaginatedResult<T>` on the backend.
 */
export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface PaginationProps {
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
  /** When provided (along with `pageSizeOptions`), renders a "Per page" selector. */
  onPageSizeChange?: (limit: number) => void;
  pageSizeOptions?: number[];
  isLoading?: boolean;
  className?: string;
}

/**
 * Single shared pagination control for both the admin and user (dashboard)
 * sides. Renders nothing when there is no data.
 */
export function Pagination({
  page,
  limit,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  isLoading = false,
  className,
}: Readonly<PaginationProps>) {
  if (total <= 0) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const rangeStart = (safePage - 1) * limit + 1;
  const rangeEnd = Math.min(safePage * limit, total);
  const showPageSize = Boolean(onPageSizeChange && pageSizeOptions?.length);

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-t border-outline-subtle px-5 py-3 text-body-sm',
        className,
      )}
    >
      <span className="text-on-surface-muted">
        Showing {rangeStart}–{rangeEnd} of {total} (Page {safePage} of{' '}
        {totalPages})
      </span>
      <div className="flex flex-wrap items-center gap-3">
        {showPageSize && (
          <label className="flex items-center gap-1.5 text-caption text-on-surface-muted">
            <span>Per page</span>
            <select
              aria-label="Items per page"
              value={limit}
              onChange={(e) => onPageSizeChange?.(Number(e.target.value))}
              className="h-8 rounded-md border border-outline bg-surface px-2 text-caption text-on-surface focus:border-primary focus:outline-none"
            >
              {pageSizeOptions?.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={safePage <= 1 || isLoading}
            onClick={() => onPageChange(safePage - 1)}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={safePage >= totalPages || isLoading}
            onClick={() => onPageChange(safePage + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
