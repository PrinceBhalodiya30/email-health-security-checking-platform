import { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

export function DomainChip({
  className,
  ...props
}: Readonly<ButtonHTMLAttributes<HTMLButtonElement>>) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-full border border-outline-subtle bg-surface px-3.5 py-2 font-mono text-caption font-medium text-on-surface-subtle transition-all duration-150 ease-out hover:border-primary hover:bg-primary-container hover:text-on-primary-container active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}
