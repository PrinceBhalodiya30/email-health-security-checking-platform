'use client';

import { X } from 'lucide-react';
import { ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusTrap } from '@/lib/hooks/use-dialog-focus-trap';
import { cn } from '@/lib/utils/cn';

/**
 * Generic modal. Focus trap, Esc, scroll lock and focus return come from
 * useDialogFocusTrap. `side="left"` renders an off-canvas drawer (mobile nav).
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  side,
  size = 'md',
  hideTitle = false,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  side?: 'left';
  size?: 'sm' | 'md' | 'lg';
  hideTitle?: boolean;
}>) {
  const [mounted, setMounted] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => setMounted(true), []);
  const handleEscape = useCallback(() => onClose(), [onClose]);
  useDialogFocusTrap(open && mounted, ref, handleEscape);

  if (!open || !mounted) return null;

  const panel = side === 'left'
    ? 'h-full w-[min(20rem,85vw)] overflow-y-auto border-r border-outline bg-surface shadow-xl'
    : cn(
        'max-h-[90vh] w-full overflow-y-auto rounded-xl border border-outline bg-surface p-6 shadow-xl',
        size === 'sm' && 'max-w-sm',
        size === 'md' && 'max-w-md',
        size === 'lg' && 'max-w-2xl',
      );

  return createPortal(
    <div
      data-modal-portal="true"
      role="presentation"
      onClick={onClose}
      className={cn('fixed inset-0 z-50 flex bg-black/50 backdrop-blur-[1px]', side === 'left' ? 'justify-start' : 'items-center justify-center p-4')}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={cn('outline-none', panel)}
      >
        <div className={cn('flex items-start justify-between gap-3', side === 'left' && 'border-b border-outline-subtle px-4 py-3')}>
          <div className={cn(hideTitle && 'sr-only')}>
            <h2 id={titleId} className="text-h3 font-semibold text-on-surface">{title}</h2>
            {description && <p id={descId} className="mt-1 text-body-sm text-on-surface-muted">{description}</p>}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-on-surface-muted hover:bg-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className={cn(side === 'left' ? 'p-4' : 'mt-4')}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}
