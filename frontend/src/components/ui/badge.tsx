import { cn } from '@/lib/utils/cn';

const STATUS_STYLE: Record<
  string,
  { container: string; dot: string; label: string }
> = {
  PASS: {
    container: 'bg-pass-container text-on-pass-container',
    dot: 'bg-pass',
    label: 'PASS',
  },
  COMPLETE: {
    container: 'bg-pass-container text-on-pass-container',
    dot: 'bg-pass',
    label: 'COMPLETE',
  },
  WARN: {
    container: 'bg-warn-container text-on-warn-container',
    dot: 'bg-warn',
    label: 'WARN',
  },
  PARTIAL: {
    container: 'bg-warn-container text-on-warn-container',
    dot: 'bg-warn',
    label: "Some checks couldn't be completed",
  },
  VERIFIED: {
    container: 'bg-pass-container text-on-pass-container',
    dot: 'bg-pass',
    label: 'VERIFIED',
  },
  UNVERIFIED: {
    container: 'bg-warn-container text-on-warn-container',
    dot: 'bg-warn',
    label: 'UNVERIFIED',
  },
  FAIL: {
    container: 'bg-error-container text-on-error-container',
    dot: 'bg-error',
    label: 'FAIL',
  },
  FAILED: {
    container: 'bg-error-container text-on-error-container',
    dot: 'bg-error',
    label: 'FAILED',
  },
  ERROR: {
    container: 'bg-error-container text-on-error-container',
    dot: 'bg-error',
    label: 'ERROR',
  },
  SKIPPED: {
    container: 'bg-unassessed-container text-on-unassessed-container',
    dot: 'bg-unassessed',
    label: 'NOT ASSESSED',
  },
  NOT_ASSESSED: {
    container: 'bg-unassessed-container text-on-unassessed-container',
    dot: 'bg-unassessed',
    label: 'NOT ASSESSED',
  },
  INFO: {
    container: 'bg-info-container text-on-info-container',
    dot: 'bg-info',
    label: 'INFO',
  },
  OPEN: {
    container: 'bg-warn-container text-on-warn-container',
    dot: 'bg-warn',
    label: 'NEW',
  },
  ACKNOWLEDGED: {
    container: 'bg-info-container text-on-info-container',
    dot: 'bg-info',
    label: 'SEEN',
  },
  SENT: {
    container: 'bg-info-container text-on-info-container',
    dot: 'bg-info',
    label: 'SENT',
  },
  DELIVERED: {
    container: 'bg-pass-container text-on-pass-container',
    dot: 'bg-pass',
    label: 'DELIVERED',
  },
  BOUNCED: {
    container: 'bg-warn-container text-on-warn-container',
    dot: 'bg-warn',
    label: 'BOUNCED',
  },
  QUEUED: {
    container: 'bg-primary-container text-on-primary-container',
    dot: 'bg-primary',
    label: 'WAITING TO START',
  },
  RUNNING: {
    container: 'bg-primary-container text-on-primary-container',
    dot: 'bg-primary',
    label: 'CHECKING NOW',
  },
};

export function StatusBadge({
  status,
  className,
}: Readonly<{
  status: string;
  className?: string;
}>) {
  const normalized = status.toUpperCase();
  const style = STATUS_STYLE[normalized] ?? {
    container: 'bg-unassessed-container text-on-unassessed-container',
    dot: 'bg-unassessed',
    label: normalized.replaceAll('_', ' '),
  };

  return (
    <output
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption font-semibold uppercase tracking-[0.3px] whitespace-normal sm:whitespace-nowrap',
        style.container,
        className,
      )}
    >
      <span
        className={cn('h-1.5 w-1.5 rounded-full', style.dot)}
        aria-hidden="true"
      />
      <span>{style.label}</span>
    </output>
  );
}

/** Container/on-container classes for an A–F score grade (single source of truth). */
export function gradeToneClasses(grade: string | null): string {
  switch (grade) {
    case 'A':
      return 'bg-pass-container text-on-pass-container';
    case 'B':
    case 'C':
      return 'bg-warn-container text-on-warn-container';
    case 'D':
    case 'E':
    case 'F':
      return 'bg-error-container text-on-error-container';
    default:
      return 'bg-surface-muted text-on-surface-muted';
  }
}
