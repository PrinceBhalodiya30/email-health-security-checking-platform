'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { canSeeNavItem, type NavAccess } from '@/features/workspaces/nav-access';
import { cn } from '@/lib/utils/cn';

interface SettingsNavItem {
  label: string;
  href: string;
  access: NavAccess;
}

/** Existing routes only; nothing moves. Team and Branding need an active workspace. */
export function WorkspaceSettingsLayout({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  const params = useParams<{ workspaceId?: string }>();
  const { activeWorkspace, workspaces } = useActiveWorkspace();
  // On /workspaces/[workspaceId]/* the URL is the source of truth, not the active workspace.
  const current =
    (params?.workspaceId ? workspaces.find((w) => w.id === params.workspaceId) : undefined) ??
    activeWorkspace;
  const role = current?.role ?? null;

  const items: SettingsNavItem[] = [
    { label: 'Profile & notifications', href: '/dashboard/settings', access: 'any' },
    { label: 'Clients', href: '/dashboard/clients', access: 'any' },
    ...(current
      ? [
          { label: 'Team', href: `/dashboard/workspaces/${current.id}/team`, access: 'any' as const },
          { label: 'Plan & billing', href: `/dashboard/workspaces/${current.id}/billing`, access: 'any' as const },
          { label: 'Branding', href: `/dashboard/workspaces/${current.id}/branding`, access: 'admin' as const },
        ]
      : []),
  ];
  const visible = items.filter((i) => canSeeNavItem(i.access, role));

  return (
    <div className="grid gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
      <nav aria-label="Workspace settings" data-testid="settings-side-nav">
        <ul className="flex gap-1 overflow-x-auto lg:flex-col">
          {visible.map((item) => {
            const active = pathname === item.href;
            return (
              <li key={item.href} className="shrink-0">
                <Link
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'block rounded-lg px-3 py-2 text-body-sm font-medium transition-colors',
                    active
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface',
                  )}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
