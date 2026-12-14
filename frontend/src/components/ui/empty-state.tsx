import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: Readonly<{
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}>) {
  return (
    <div className={cn('flex flex-col items-center gap-3 px-4 py-10 text-center', className)}>
      {Icon && (
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary-container text-on-primary-container">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
      )}
      <h3 className="text-h3 font-semibold text-on-surface">{title}</h3>
      {description && <p className="max-w-md text-body-sm text-on-surface-muted">{description}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}
