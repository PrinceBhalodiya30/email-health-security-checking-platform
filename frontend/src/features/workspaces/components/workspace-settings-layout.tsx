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

  const account: SettingsNavItem[] = [
    { label: 'Profile & notifications', href: '/dashboard/settings', access: 'any' },
  ];
  const workspace: SettingsNavItem[] = [
    // Agency feature: hidden for single-workspace sellers (still reachable by URL, and shown once
    // there is more than one workspace or while on the page itself).
    ...(workspaces.length > 1 || pathname === '/dashboard/clients'
      ? [{ label: 'Client workspaces', href: '/dashboard/clients', access: 'any' as const }]
      : []),
    ...(current
      ? [
          { label: 'Team', href: `/dashboard/workspaces/${current.id}/team`, access: 'any' as const },
          { label: 'Billing & plans', href: '/dashboard/billing', access: 'admin' as const },
          { label: 'Branding', href: `/dashboard/workspaces/${current.id}/branding`, access: 'admin' as const },
        ]
      : []),
  ];
  const sections = [
    { heading: 'Your account', items: account.filter((i) => canSeeNavItem(i.access, role)) },
    {
      heading: current ? `Workspace: ${current.name}` : 'Workspace',
      items: workspace.filter((i) => canSeeNavItem(i.access, role)),
    },
  ].filter((section) => section.items.length > 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Settings" data-testid="settings-side-nav" className="space-y-4">
        {sections.map((section) => (
          <div key={section.heading}>
            <p className="mb-1 truncate px-3 text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              {section.heading}
            </p>
            <ul className="flex gap-1 overflow-x-auto lg:flex-col">
              {section.items.map((item) => {
                const active = pathname === item.href;
                return (
                  <li key={item.href} className="shrink-0">
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'block rounded-lg px-3 py-2 text-body-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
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
          </div>
        ))}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
