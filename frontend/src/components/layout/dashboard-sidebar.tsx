'use client';

import {
  Bell,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Radar,
  Settings,
  ShieldAlert,
  X,
  Users,
  Cloud,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  useAuthSession,
  useLogoutMutation,
} from '@/features/auth/use-auth';
import { canSeeNavItem, type NavAccess } from '@/features/workspaces/nav-access';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { useUnreadAlertCount } from '@/features/notifications/use-unread-alerts';
import { formatBadgeCount } from '@/features/live/polling';
import { ThemeSelector } from '@/components/theme/theme-provider';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import { cn } from '@/lib/utils/cn';

const NAV_ITEMS: ReadonlyArray<{
  href: string;
  label: string;
  icon: typeof Bell;
  access: NavAccess;
}> = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard, access: 'any' },
  { href: '/dashboard/scans', label: 'Scans', icon: History, access: 'any' },
  { href: '/dashboard/domains', label: 'Managed Domains', icon: Globe, access: 'any' },
  { href: '/dashboard/clients', label: 'Clients', icon: Users, access: 'any' },
  { href: '/dashboard/notifications', label: 'Alerts', icon: Bell, access: 'any' },
  // Connecting Cloudflare and applying DNS changes need OWNER/ADMIN.
  { href: '/dashboard/cloudflare', label: 'Cloudflare', icon: Cloud, access: 'admin' },
  { href: '/dashboard/settings', label: 'Settings', icon: Settings, access: 'any' },
  { href: '/', label: 'Public Scanner', icon: Radar, access: 'any' },
];

export function DashboardSidebar() {
  const pathname = usePathname();
  const { data: user } = useAuthSession();
  const logout = useLogoutMutation();
  const { role } = useActiveWorkspace();
  const unreadQuery = useUnreadAlertCount(user?.id);
  const unreadAlerts = unreadQuery.data?.unreadCount ?? 0;
  const alertBadge = formatBadgeCount(unreadAlerts);
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        mobileToggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen]);

  return (
    <aside className="flex w-full flex-col border-b border-outline-subtle bg-surface lg:h-full lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
      <div className="flex h-16 items-center justify-between border-b border-outline-subtle px-4 lg:px-5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-on-primary">
            <SendoraLogoMark className="h-4 w-4" />
          </span>
          <span className="font-display text-[17px] font-bold">
            Sendora
          </span>
        </div>
        <div className="flex items-center gap-2">
          <ThemeSelector />
          <button
            ref={mobileToggleRef}
            type="button"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            aria-controls="dashboard-sidebar-nav"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-outline-subtle text-on-surface hover:bg-surface-muted lg:hidden"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <div
        id="dashboard-sidebar-nav"
        className={cn(
          'flex-col justify-between lg:flex lg:flex-1',
          mobileOpen ? 'flex' : 'hidden',
        )}
      >
        <div className="p-4">
          <nav aria-label="Dashboard navigation" className="space-y-1">
            {NAV_ITEMS.filter((item) => canSeeNavItem(item.access, role)).map((item) => {
              const Icon = item.icon;
              const active =
                item.href === '/dashboard'
                  ? pathname === '/dashboard'
                  : pathname.startsWith(item.href) && item.href !== '/';
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={cn(
                    'flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] font-medium transition-all active:scale-[0.98]',
                    active
                      ? 'bg-primary-container text-on-primary-container'
                      : 'text-on-surface-subtle hover:bg-surface-muted hover:text-on-surface active:bg-surface-muted',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                  {item.href === '/dashboard/notifications' && alertBadge && (
                    <output
                      aria-label={`${unreadAlerts} unread alert${unreadAlerts === 1 ? '' : 's'}`}
                      className="ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full bg-error px-1.5 text-[11px] font-bold leading-5 text-on-error"
                    >
                      <span aria-hidden="true">{alertBadge}</span>
                    </output>
                  )}
                </Link>
              );
            })}
            {user?.platformRole === 'ADMIN' && (
              <Link
                href="/admin"
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex min-h-[44px] items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] font-medium transition-colors',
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
              className="mt-3 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-outline bg-surface px-3 py-1.5 text-[12px] font-semibold text-on-surface-subtle transition-colors hover:bg-surface-muted hover:text-on-surface cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{logout.isPending ? 'Signing out...' : 'Sign out'}</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
