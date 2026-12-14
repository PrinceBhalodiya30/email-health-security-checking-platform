import { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

/** Placeholder block shown while data loads. Decorative: pair with an sr-only status. */
export function Skeleton({ className, ...props }: Readonly<HTMLAttributes<HTMLDivElement>>) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-md bg-surface-muted', className)}
      {...props}
    />
  );
}

export function SkeletonText({ lines = 3, className }: Readonly<{ lines?: number; className?: string }>) {
  return (
    <div className={cn('space-y-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn('h-3.5', i === lines - 1 ? 'w-2/3' : 'w-full')} />
      ))}
    </div>
  );
}

export function SkeletonCard({ className }: Readonly<{ className?: string }>) {
  return (
    <div className={cn('rounded-xl border border-outline-subtle bg-surface p-4 sm:p-6', className)}>
      <Skeleton className="mb-4 h-5 w-1/3" />
      <SkeletonText lines={3} />
    </div>
  );
}

/** Loading rows for a table body or list. Announces loading once to assistive tech. */
export function SkeletonRows({ rows = 5, label = 'Loading' }: Readonly<{ rows?: number; label?: string }>) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}…</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
