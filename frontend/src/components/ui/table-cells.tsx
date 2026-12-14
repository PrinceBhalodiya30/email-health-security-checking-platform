'use client';

import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/utils/cn';

/**
 * Small building blocks shared by every table so dates, scores, long text and row actions look
 * the same on the admin and user sides.
 */

/** Date and time on two lines ("14/12/2026" / "09:30"); one line when `inline`. Never breaks mid-value. */
export function DateCell({
  value,
  inline = false,
  fallback = '—',
}: Readonly<{ value: string | Date | null | undefined; inline?: boolean; fallback?: string }>) {
  if (!value) return <span className="text-on-surface-muted">{fallback}</span>;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return <span className="text-on-surface-muted">{fallback}</span>;
  const day = date.toLocaleDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <time dateTime={date.toISOString()} className="tabular-nums text-on-surface-muted">
      {inline ? (
        <span className="whitespace-nowrap">
          {day} {time}
        </span>
      ) : (
        <>
          <span className="block whitespace-nowrap">{day}</span>
          <span className="block whitespace-nowrap text-caption">{time}</span>
        </>
      )}
    </time>
  );
}

/** "82/100 (B)" in one consistent style. */
export function ScoreCell({
  score,
  grade,
}: Readonly<{ score: number | null | undefined; grade?: string | null }>) {
  if (score === null || score === undefined) return <span className="text-on-surface-muted">—</span>;
  return (
    <span className="whitespace-nowrap font-mono font-semibold tabular-nums text-on-surface">
      {score}
      <span className="font-normal text-on-surface-muted">/100</span>
      {grade ? <span className="ml-1 text-on-surface-muted">({grade})</span> : null}
    </span>
  );
}

/** Long text (errors, subjects, file names): wraps up to `lines` lines, full text in the tooltip. Never hides data silently. */
export function ClampText({
  children,
  title,
  lines = 2,
  className,
}: Readonly<{ children: string; title?: string; lines?: 1 | 2 | 3; className?: string }>) {
  const clamp = { 1: 'line-clamp-1', 2: 'line-clamp-2', 3: 'line-clamp-3' }[lines];
  return (
    <span title={title ?? children} className={cn('block min-w-0 break-words', clamp, className)}>
      {children}
    </span>
  );
}

export interface RowMenuItem {
  label: string;
  icon?: ReactNode;
  href?: string;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/**
 * A "⋯" button that opens a small menu. Positioned with `fixed` so the table's horizontal-scroll
 * wrapper cannot clip it; closes on outside click, Escape, scroll and resize.
 */
export function RowMenu({
  label,
  items,
}: Readonly<{ label: string; items: RowMenuItem[] }>) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  if (items.length === 0) return null;

  const toggle = () => {
    if (!open && buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      setPos({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) });
    }
    setOpen((v) => !v);
  };

  const itemClass = (item: RowMenuItem) =>
    cn(
      'flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left text-body-sm font-medium outline-none hover:bg-surface-muted focus-visible:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50',
      item.danger ? 'text-error' : 'text-on-surface',
    );

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-outline bg-surface text-on-surface-subtle hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && pos && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          style={{ position: 'fixed', top: pos.top, right: pos.right }}
          className="z-50 min-w-48 max-w-[calc(100vw-1rem)] rounded-lg border border-outline bg-surface p-1 shadow-lg"
        >
          {items.map((item) =>
            item.href && !item.disabled ? (
              <Link
                key={item.label}
                href={item.href}
                role="menuitem"
                onClick={close}
                className={itemClass(item)}
              >
                {item.icon}
                <span>{item.label}</span>
              </Link>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  close();
                  item.onSelect?.();
                }}
                className={itemClass(item)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
