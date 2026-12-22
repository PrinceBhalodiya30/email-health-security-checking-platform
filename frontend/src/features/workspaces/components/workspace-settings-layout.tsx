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

  const allItems: SettingsNavItem[] = [
    { label: 'Profile & notifications', href: '/dashboard/settings', access: 'any' },
    // Only for people who manage more than one workspace (e.g. agencies); solo owners are not shown it.
    // Everyone can still reach it from the link on the Profile tab.
    ...(workspaces.length > 1 || pathname === '/dashboard/clients'
      ? [{ label: 'Client workspaces', href: '/dashboard/clients', access: 'any' as const }]
      : []),
    ...(current
      ? [
          { label: 'Team', href: `/dashboard/workspaces/${current.id}/team`, access: 'any' as const },
          { label: 'Branding', href: `/dashboard/workspaces/${current.id}/branding`, access: 'admin' as const },
        ]
      : []),
  ];
  const items = allItems.filter((item) => canSeeNavItem(item.access, role));

  return (
    <div className="space-y-6">
      <nav aria-label="Settings" className="flex flex-wrap gap-1 border-b border-outline-subtle">
        {items.map((item) => {
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-body-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                active
                  ? 'border-primary text-primary'
                  : 'border-transparent text-on-surface-muted hover:text-on-surface',
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
