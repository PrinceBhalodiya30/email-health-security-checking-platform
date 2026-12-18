'use client';

import { AlertTriangle, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusTrap } from '@/lib/hooks/use-dialog-focus-trap';
import { Button } from './button';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  /** Optional extra content (e.g. a link) shown under the description. */
  children?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  isPending?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  isPending = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: Readonly<ConfirmDialogProps>) {
  const [mounted, setMounted] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleEscape = useCallback(() => {
    if (!isPending) {
      onCancel();
    }
  }, [isPending, onCancel]);

  useDialogFocusTrap(open && mounted, dialogRef, handleEscape);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      data-modal-portal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      role="presentation"
      onClick={() => {
        if (!isPending) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-description"
        className="w-full max-w-md rounded-xl border border-outline bg-surface p-6 shadow-xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            {variant === 'danger' && (
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-error-container text-on-error-container">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </div>
            )}
            <div>
              <h2
                id="confirm-dialog-title"
                className="text-h3 font-semibold text-on-surface"
              >
                {title}
              </h2>
              <p
                id="confirm-dialog-description"
                className="mt-1.5 text-body-sm leading-relaxed text-on-surface-subtle"
              >
                {description}
              </p>
              {children}
            </div>
          </div>
          <button
            type="button"
            disabled={isPending}
            aria-label="Close dialog"
            onClick={onCancel}
            className="rounded-lg p-1 text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-6 flex flex-wrap justify-end gap-2.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={isPending}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            size="sm"
            variant={variant}
            disabled={isPending || confirmDisabled}
            onClick={onConfirm}
          >
            {isPending ? 'Processing...' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
