import { HTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'outlined' | 'elevated';
}

export function Card({
  className,
  variant = 'outlined',
  ...props
}: Readonly<CardProps>) {
  return (
    <div
      className={cn(
        'rounded-xl border border-outline-subtle bg-surface p-4 transition-colors sm:p-6 duration-150',
        variant === 'elevated' ? 'shadow-sm' : 'hover:border-outline',
        className,
      )}
      {...props}
    />
  );
}
