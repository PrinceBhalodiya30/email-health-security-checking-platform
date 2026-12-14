import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

const VARIANTS = {
  info: { box: 'border-info/30 bg-info-container text-on-info-container', icon: Info, role: 'status' },
  success: { box: 'border-pass/30 bg-pass-container text-on-pass-container', icon: CheckCircle2, role: 'status' },
  warning: { box: 'border-warn/30 bg-warn-container text-on-warn-container', icon: TriangleAlert, role: 'status' },
  error: { box: 'border-error/30 bg-error-container text-on-error-container', icon: AlertCircle, role: 'alert' },
} as const;

export function Alert({
  variant = 'info',
  title,
  children,
  action,
  className,
}: Readonly<{
  variant?: keyof typeof VARIANTS;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}>) {
  const v = VARIANTS[variant];
  const Icon = v.icon;
  return (
    <div role={v.role} className={cn('flex items-start gap-3 rounded-lg border px-4 py-3 text-body-sm', v.box, className)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
