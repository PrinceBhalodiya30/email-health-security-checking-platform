'use client';

import { Lock, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

export interface NavEntry {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Exact match only (use for section roots such as /dashboard and /admin). */
  exact?: boolean;
  badge?: ReactNode;
  /** Shown but not included in the current plan; the link leads to the upgrade path. */
  locked?: boolean;
}

export interface NavGroup {
  label?: string;
  items: NavEntry[];
}

export function isNavActive(pathname: string, entry: Pick<NavEntry, 'href' | 'exact'>): boolean {
  const path = pathname.replace(/\/$/, '') || '/';
  if (entry.exact) return path === entry.href;
  return path === entry.href || path.startsWith(`${entry.href}/`);
}

/** Grouped sidebar navigation shared by the dashboard and admin shells (desktop aside and mobile drawer). */
export function NavList({
  groups,
  ariaLabel,
  onNavigate,
}: Readonly<{ groups: NavGroup[]; ariaLabel: string; onNavigate?: () => void }>) {
  const pathname = usePathname();
  return (
    <nav aria-label={ariaLabel} className="space-y-5">
      {groups.map((group, index) => (
        <div key={group.label ?? index} className="space-y-1">
          {group.label && (
            <p className="px-3 pb-1 text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              {group.label}
            </p>
          )}
          {group.items.map((item) => {
            const active = isNavActive(pathname, item);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:min-h-[44px]',
                  active
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-on-surface-subtle hover:bg-surface-muted hover:text-on-surface',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.locked && (
                  <span className="inline-flex items-center gap-1 text-caption font-semibold text-on-surface-muted">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    <span className="sr-only">Requires Protect</span>
                    <span aria-hidden="true">Upgrade</span>
                  </span>
                )}
                {item.badge}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
