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
} from '@/features/auth/use-auth';
import { ThemeSelector } from '@/components/theme/theme-provider';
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
  { href: '/dashboard/settings', label: 'Settings', icon: Settings },
  { href: '/', label: 'Public Scanner', icon: Radar },
];

export function DashboardSidebar() {
  const pathname = usePathname();
  const { data: user } = useAuthSession();
  const logout = useLogoutMutation();

  return (
    <aside className="flex w-full flex-col justify-between border-b border-outline-subtle bg-surface lg:h-full lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-outline-subtle px-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-on-primary">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-display text-[17px] font-bold">
              DomainPulse
            </span>
          </div>
          <ThemeSelector />
        </div>

        <div className="p-4">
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
