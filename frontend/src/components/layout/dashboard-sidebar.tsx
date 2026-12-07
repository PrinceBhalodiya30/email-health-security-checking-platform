'use client';

import {
  Bell,
  FileBarChart2,
  Globe,
  LayoutDashboard,
  LogOut,
  Radar,
  Settings,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  useAuthSession,
  useLogoutMutation,
  useSwitchOrganisationMutation,
} from '@/features/auth/use-auth';
import { cn } from '@/lib/utils/cn';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Overview & History', icon: LayoutDashboard },
  { href: '/dashboard/domains', label: 'Managed Domains', icon: Globe },
  { href: '/dashboard/dmarc', label: 'DMARC Reports', icon: FileBarChart2 },
  {
    href: '/dashboard/notifications',
    label: 'Alerts & Notifications',
    icon: Bell,
  },
  { href: '/dashboard/settings', label: 'Team & Settings', icon: Settings },
  { href: '/', label: 'Public Scanner', icon: Radar },
];

export function DashboardSidebar() {
  const pathname = usePathname();
  const { data: user } = useAuthSession();
  const switchOrg = useSwitchOrganisationMutation();
  const logout = useLogoutMutation();

  const memberships = user?.memberships ?? [];
  const activeOrgId =
    user?.activeOrganisationId ??
    user?.defaultOrganisationId ??
    memberships[0]?.organisationId ??
    '';

  return (
    <aside className="flex w-full flex-col justify-between border-b border-outline-subtle bg-surface lg:h-full lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div>
        <div className="flex h-16 items-center gap-2.5 border-b border-outline-subtle px-5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-on-primary">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="font-display text-[17px] font-bold">DomainPulse</span>
        </div>

        <div className="p-4">
          <div className="mb-4 rounded-lg border border-outline-subtle bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Organisation
            </p>
            {memberships.length > 0 ? (
              <select
                aria-label="Active organisation"
                value={activeOrgId}
                onChange={(e) => switchOrg.mutate(e.target.value)}
                disabled={switchOrg.isPending}
                className="mt-1.5 w-full rounded-md border border-outline bg-surface px-2.5 py-1.5 text-[13px] font-semibold text-on-surface focus:border-primary focus:outline-none"
              >
                {memberships.map((m) => (
                  <option key={m.organisationId} value={m.organisationId}>
                    {m.organisationName} ({m.role})
                  </option>
                ))}
              </select>
            ) : (
              <p className="mt-1 text-[13px] font-medium text-on-surface-muted">
                {user ? 'Loading workspace...' : 'Not signed in'}
              </p>
            )}
            {switchOrg.isError && (
              <p role="alert" className="mt-1.5 text-[11px] font-medium text-error">
                {switchOrg.error instanceof Error
                  ? switchOrg.error.message
                  : 'Unable to switch organisation.'}
              </p>
            )}
          </div>

          <nav aria-label="Dashboard navigation" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === '/dashboard'
                  ? pathname === '/dashboard'
                  : pathname.startsWith(item.href) && item.href !== '/';
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] font-medium transition-all active:scale-[0.98]',
                    active
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-on-surface-subtle hover:bg-surface-muted hover:text-on-surface active:bg-surface-muted',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            {user?.platformRole === 'ADMIN' && (
              <Link
                href="/admin"
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] font-medium transition-colors',
                  pathname.startsWith('/admin')
                    ? 'bg-primary-container text-on-primary-container'
                    : 'text-primary hover:bg-surface-muted',
                )}
              >
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Admin Console</span>
              </Link>
            )}
          </nav>
        </div>
      </div>

      {user && (
        <div className="border-t border-outline-subtle p-4">
          <p className="truncate text-[12px] font-medium text-on-surface">
            {user.name || user.email}
          </p>
          <p className="truncate text-[11px] text-on-surface-muted">
            {user.email}
          </p>
          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-outline bg-surface px-3 py-1.5 text-[12px] font-semibold text-on-surface-subtle transition-colors hover:bg-surface-muted hover:text-on-surface cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{logout.isPending ? 'Signing out...' : 'Sign out'}</span>
          </button>
        </div>
      )}
    </aside>
  );
}
