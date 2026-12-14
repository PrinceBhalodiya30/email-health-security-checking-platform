import { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'outlined' | 'elevated';
  /** Adds a hover border. Only use on cards that are clickable as a whole. */
  interactive?: boolean;
}

export function Card({
  className,
  variant = 'outlined',
  interactive = false,
  ...props
}: Readonly<CardProps>) {
  return (
    <div
      className={cn(
        'rounded-xl border border-outline-subtle bg-surface p-4 sm:p-6',
        variant === 'elevated' && 'shadow-sm',
        interactive && 'transition-colors duration-150 hover:border-outline',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  description,
  actions,
  as: Heading = 'h2',
  className,
}: Readonly<{
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  as?: 'h2' | 'h3';
  className?: string;
}>) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0 space-y-1">
        <Heading className="text-h3 font-semibold text-on-surface">{title}</Heading>
        {description && <p className="text-body-sm text-on-surface-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
