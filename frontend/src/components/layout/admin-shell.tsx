'use client';

import {
  Activity,
  ArrowLeft,
  BellRing,
  Cloud,
  Cpu,
  CreditCard,
  Globe,
  Mail,
  ShieldQuestion,
  LogOut,
  Menu,
  Radar,
  ShieldAlert,
  ShieldEllipsis,
  Users,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { adminFetchDnsFixes } from '@/features/pro/api/pro.api';
import { apiRequest } from '@/lib/api/client';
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
import { NavList, type NavGroup } from './nav-list';

interface PendingCounts {
  dnsFixes: number;
  serviceJobs: number;
}

function PendingBadge({ count, what }: Readonly<{ count: number; what: string }>) {
  if (count <= 0) return null;
  return (
    <span className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-caption font-semibold text-on-primary">
      {count > 99 ? '99+' : count}
      <span className="sr-only"> {what}</span>
    </span>
  );
}

function buildAdminNavGroups(pending: PendingCounts): NavGroup[] {
  return [
  {
    items: [{ href: '/admin', label: 'Platform Overview', icon: Activity, exact: true }],
  },
  {
    label: 'Customers',
    items: [
      { href: '/admin/users', label: 'Users & Roles', icon: Users },
      { href: '/admin/domains', label: 'Domains', icon: Globe },
      { href: '/admin/scans', label: 'Domain Scans', icon: Radar },
      { href: '/admin/billing', label: 'Billing & Payments', icon: CreditCard },
    ],
  },
  {
    label: 'Pipeline',
    items: [
      { href: '/admin/dmarc', label: 'DMARC Reports', icon: ShieldQuestion },
      { href: '/admin/monitoring', label: 'Monitoring', icon: BellRing },
      {
        href: '/admin/dns-fixes',
        label: 'DNS Fix Requests',
        icon: Cloud,
        badge: <PendingBadge count={pending.dnsFixes} what="waiting" />,
      },
      {
        href: '/admin/service-jobs',
        label: 'Done for You Jobs',
        icon: Wrench,
        badge: <PendingBadge count={pending.serviceJobs} what="waiting" />,
      },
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
}

const ADMIN_TITLES: Record<string, string> = {
  '/admin': 'Platform Overview',
  '/admin/abuse': 'Abuse & Traffic',
  '/admin/dns-fixes': 'DNS Fix Requests',
  '/admin/service-jobs': 'Done for You Jobs',
  '/admin/audit-logs': 'Platform Audit Logs',
  '/admin/monitoring': 'Monitoring Operations',
  '/admin/scans': 'Domain Scans',
  '/admin/system': 'System & Queue Health',
  '/admin/users': 'Users & Platform Roles',
  '/admin/billing': 'Billing & Payments',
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
  const { data: user, isLoading, isFetching, isError } = useAuthSession();
  const logout = useLogoutMutation();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Close the mobile drawer after navigating.
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (isLoading || isFetching) return;
    if (isError || !user) {
      router.replace('/login');
      return;
    }
    if (user.platformRole !== 'ADMIN') {
      router.replace('/dashboard');
    }
  }, [isLoading, isFetching, isError, user, router]);

  const isAdmin = user?.platformRole === 'ADMIN';

  // Queue sizes for the nav badges. Light requests (limit 1) refreshed once a minute.
  const pendingQuery = useQuery({
    queryKey: ['admin', 'pending-counts'],
    queryFn: async (): Promise<PendingCounts> => {
      const [fixes, jobs] = await Promise.allSettled([
        adminFetchDnsFixes({ status: 'REQUESTED', page: 1, pageSize: 1 }),
        apiRequest<{ total: number }>('/admin/service-jobs?limit=1&status=QUEUED'),
      ]);
      return {
        dnsFixes: fixes.status === 'fulfilled' ? (fixes.value.counts.REQUESTED ?? 0) : 0,
        serviceJobs: jobs.status === 'fulfilled' ? jobs.value.total : 0,
      };
    },
    enabled: isAdmin,
    refetchInterval: 60_000,
  });
  const navGroups = useMemo(
    () => buildAdminNavGroups(pendingQuery.data ?? { dnsFixes: 0, serviceJobs: 0 }),
    [pendingQuery.data],
  );

  if (isLoading || !isAdmin || !user) {
    return (
      <div role="status" className="flex min-h-screen items-center justify-center bg-surface-subtle">
        <span className="sr-only">Checking admin access…</span>
        <Skeleton className="h-24 w-64" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:flex-row">
      <a href="#main-content" className="skip-link">Skip to main content</a>

      <Dialog open={mobileOpen} onClose={() => setMobileOpen(false)} title="Admin navigation" side="left" hideTitle>
        <NavList groups={navGroups} ariaLabel="Platform admin navigation (mobile)" onNavigate={() => setMobileOpen(false)} />
        <div className="mt-5 border-t border-outline-subtle pt-3">
          <Link
            href="/dashboard"
            onClick={() => setMobileOpen(false)}
            className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-body-sm font-medium text-on-surface-subtle transition-colors hover:bg-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            Back to dashboard
          </Link>
        </div>
      </Dialog>

      <aside className="hidden w-64 shrink-0 flex-col border-r border-outline-subtle bg-surface lg:sticky lg:top-0 lg:flex lg:h-screen lg:overflow-hidden">
        <div className="flex shrink-0 flex-col gap-2 border-b border-outline-subtle p-5 pb-4">
          <AdminBrand />
          <span className="inline-flex self-start rounded bg-on-surface px-2.5 py-0.5 text-caption font-semibold uppercase tracking-wide text-surface">
            Platform admin
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5 pt-4">
          <NavList groups={navGroups} ariaLabel="Platform admin navigation" />
        </div>
        <div className="shrink-0 border-t border-outline-subtle p-5 pt-4">
          <Link
            href="/dashboard"
            className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-body-sm font-medium text-on-surface-subtle transition-colors hover:bg-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            Back to dashboard
          </Link>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-outline-subtle bg-surface/95 px-3 backdrop-blur sm:px-8 lg:h-16 lg:gap-4">
          <button
            type="button"
            aria-label="Open navigation menu"
            aria-haspopup="dialog"
            onClick={() => setMobileOpen(true)}
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-outline-subtle text-on-surface hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:hidden"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <h1 className="min-w-0 flex-1 truncate font-display lg:flex-none text-h3 font-semibold text-on-surface sm:text-[18px]">
            {title}
          </h1>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <ThemeSelector />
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

        <main id="main-content" tabIndex={-1} className="flex-1 p-4 outline-none sm:p-8">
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
