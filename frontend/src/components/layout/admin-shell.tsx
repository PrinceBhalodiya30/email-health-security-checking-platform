'use client';

import {
  Activity,
  BellRing,
  Cloud,
  Cpu,
  Globe,
  Mail,
  ShieldQuestion,
  LogOut,
  Menu,
  Radar,
  ShieldAlert,
  ShieldEllipsis,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import { CurrentUserContext } from '@/features/auth/current-user';
import {
  useAuthSession,
  useLogoutMutation,
} from '@/features/auth/use-auth';
import { ThemeSelector } from '@/components/theme/theme-provider';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { CommandPalette } from './command-palette';
import { NavList, type NavGroup } from './nav-list';

const ADMIN_NAV_GROUPS: NavGroup[] = [
  {
    items: [{ href: '/admin', label: 'Platform Overview', icon: Activity, exact: true }],
  },
  {
    label: 'Customers',
    items: [
      { href: '/admin/users', label: 'Users & Roles', icon: Users },
      { href: '/admin/domains', label: 'Domains', icon: Globe },
      { href: '/admin/scans', label: 'Domain Scans', icon: Radar },
    ],
  },
  {
    label: 'Pipeline',
    items: [
      { href: '/admin/dmarc', label: 'DMARC Reports', icon: ShieldQuestion },
      { href: '/admin/monitoring', label: 'Monitoring', icon: BellRing },
      { href: '/admin/dns-fixes', label: 'DNS Fix Requests', icon: Cloud },
      { href: '/admin/notifications', label: 'Notification Delivery', icon: Mail },
    ],
  },
  {
    label: 'Platform',
    items: [
      { href: '/admin/system', label: 'System & Queues', icon: Cpu },
      { href: '/admin/abuse', label: 'Abuse & Traffic', icon: ShieldAlert },
      { href: '/admin/audit-logs', label: 'Audit Logs', icon: ShieldEllipsis },
    ],
  },
];

const ADMIN_TITLES: Record<string, string> = {
  '/admin': 'Platform Overview',
  '/admin/abuse': 'Abuse & Traffic',
  '/admin/dns-fixes': 'DNS Fix Requests',
  '/admin/audit-logs': 'Platform Audit Logs',
  '/admin/monitoring': 'Monitoring Operations',
  '/admin/scans': 'Domain Scans',
  '/admin/system': 'System & Queue Health',
  '/admin/users': 'Users & Platform Roles',
  '/admin/domains': 'Domains',
  '/admin/notifications': 'Notification Delivery',
  '/admin/dmarc': 'DMARC Reports',
};

function AdminBrand() {
  return (
    <Link
      href="/admin"
      className="inline-flex min-h-10 items-center gap-2.5 rounded-lg text-on-surface hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary">
        <SendoraLogoMark className="h-4 w-4" />
      </span>
      <span className="font-display text-[18px] font-bold tracking-tight">Sendora</span>
    </Link>
  );
}

export function AdminShell({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const router = useRouter();
  const pathname = usePathname();
  const title = ADMIN_TITLES[pathname.replace(/\/$/, '')] ?? 'Admin';
  const { data: user, isLoading, isError } = useAuthSession();
  const logout = useLogoutMutation();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Close the mobile drawer after navigating.
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (isLoading) return;
    if (isError || !user) {
      router.replace('/login');
      return;
    }
    if (user.platformRole !== 'ADMIN') {
      router.replace('/dashboard');
    }
  }, [isLoading, isError, user, router]);

  const isAdmin = user?.platformRole === 'ADMIN';

  if (isLoading || !isAdmin || !user) {
    return (
      <div role="status" className="flex min-h-screen items-center justify-center bg-surface-subtle">
        <span className="sr-only">Checking admin access…</span>
        <Skeleton className="h-24 w-64" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:h-screen lg:flex-row lg:overflow-hidden">
      <a href="#main-content" className="skip-link">Skip to main content</a>

      <div className="flex h-14 items-center justify-between border-b border-outline-subtle bg-surface px-4 lg:hidden">
        <AdminBrand />
        <button
          type="button"
          aria-label="Open navigation menu"
          aria-haspopup="dialog"
          onClick={() => setMobileOpen(true)}
          className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg border border-outline-subtle text-on-surface hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Menu className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <CommandPalette groups={ADMIN_NAV_GROUPS} />

      <Dialog open={mobileOpen} onClose={() => setMobileOpen(false)} title="Admin navigation" side="left" hideTitle>
        <NavList groups={ADMIN_NAV_GROUPS} ariaLabel="Platform admin navigation (mobile)" onNavigate={() => setMobileOpen(false)} />
      </Dialog>

      <aside className="hidden w-64 shrink-0 flex-col gap-5 border-r border-outline-subtle bg-surface p-5 lg:flex lg:h-full lg:overflow-y-auto">
        <div className="flex flex-col gap-2 px-1">
          <AdminBrand />
          <span className="inline-flex self-start rounded bg-on-surface px-2.5 py-0.5 text-caption font-semibold uppercase tracking-wide text-surface">
            Platform admin
          </span>
        </div>
        <NavList groups={ADMIN_NAV_GROUPS} ariaLabel="Platform admin navigation" />
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
        <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-outline-subtle bg-surface/95 px-4 backdrop-blur sm:px-8">
          <h1 className="min-w-0 truncate font-display text-h3 font-semibold text-on-surface sm:text-[18px]">
            {title}
          </h1>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <ThemeSelector />
            <Link href="/dashboard" className="hidden text-body-sm font-medium text-primary hover:underline sm:inline">
              My dashboard
            </Link>
            <span className="hidden font-mono text-caption text-on-surface-subtle md:inline">
              {user.email}
            </span>
            <Button
              variant="secondary"
              size="sm"
              aria-label="Sign out"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 p-4 outline-none sm:p-8 lg:overflow-y-auto">
          <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
            <CurrentUserContext.Provider value={user}>
              {children}
            </CurrentUserContext.Provider>
          </div>
        </main>
      </div>
    </div>
  );
}
