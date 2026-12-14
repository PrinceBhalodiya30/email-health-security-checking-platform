'use client';

import { KeyboardEvent, ReactNode, useRef } from 'react';
import { cn } from '@/lib/utils/cn';

export interface TabItem {
  key: string;
  label: string;
  badge?: ReactNode;
}

/**
 * Accessible tab list (roving tabindex, arrow/Home/End). Panels are rendered by the
 * caller with id `${idPrefix}-panel-${key}` and aria-labelledby `${idPrefix}-tab-${key}`.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  idPrefix,
  className,
}: Readonly<{
  items: TabItem[];
  value: string;
  onChange: (key: string) => void;
  label: string;
  idPrefix: string;
  className?: string;
}>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    onChange(items[next].key);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex gap-1 overflow-x-auto border-b border-outline-subtle', className)}
    >
      {items.map((item, index) => {
        const active = item.key === value;
        return (
          <button
            key={item.key}
            ref={(el) => {
              refs.current[index] = el;
            }}
            id={`${idPrefix}-tab-${item.key}`}
            role="tab"
            type="button"
            aria-selected={active}
            aria-controls={`${idPrefix}-panel-${item.key}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.key)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={cn(
              '-mb-px inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3.5 py-2 text-body-sm font-semibold whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              active
                ? 'border-primary text-primary'
                : 'border-transparent text-on-surface-muted hover:text-on-surface',
            )}
          >
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
