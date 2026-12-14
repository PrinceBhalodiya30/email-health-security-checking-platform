'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';

/**
 * Destructive-action dialog: requires a written reason (audited server-side)
 * and, optionally, typing the exact target name back before it enables.
 */
export function TypedConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  expectedText,
  expectedLabel,
  pending,
  error,
  onCancel,
  onConfirm,
}: Readonly<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  /** When set, the admin must type this exact text (case-insensitive). */
  expectedText?: string;
  expectedLabel?: string;
  pending?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (input: { reason: string; typed: string }) => void;
}>) {
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const titleId = useId();
  const firstRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setTyped('');
    firstRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pending, onCancel]);

  if (!open) return null;

  const reasonOk = reason.trim().length >= 5;
  const typedOk =
    !expectedText || typed.trim().toLowerCase() === expectedText.toLowerCase();

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-on-surface/40" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-[61] w-full max-w-md space-y-4 rounded-xl border border-outline bg-surface p-6 shadow-xl"
      >
        <h2 id={titleId} className="text-h3 font-semibold text-on-surface">
          {title}
        </h2>
        <p className="text-body-sm text-on-surface-subtle">{description}</p>

        <label className="block text-caption font-semibold text-on-surface">
          Reason (recorded in the audit log)
          <textarea
            ref={firstRef}
            value={reason}
            maxLength={240}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            className="mt-1 block w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
          />
        </label>

        {expectedText && (
          <label className="block text-caption font-semibold text-on-surface">
            {expectedLabel ?? 'Type to confirm'}:{' '}
            <span className="font-mono">{expectedText}</span>
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              className="mt-1 block w-full rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-body-sm font-normal"
            />
          </label>
        )}

        {error && (
          <p role="alert" className="text-caption text-error">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2.5">
          <Button variant="secondary" size="sm" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={pending || !reasonOk || !typedOk}
            onClick={() => onConfirm({ reason: reason.trim(), typed: typed.trim() })}
          >
            {pending ? 'Working...' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
