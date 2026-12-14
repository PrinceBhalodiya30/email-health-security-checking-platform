'use client';

import {
  Activity,
  BellRing,
  Cloud,
  Cpu,
  Globe,
  Mail,
  ShieldQuestion,
  Loader2,
  LogOut,
  Menu,
  X,
  Radar,
  ShieldAlert,
  ShieldEllipsis,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ThemeSelector } from '@/components/theme/theme-provider';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import { CurrentUserContext } from '@/features/auth/current-user';
import {
  useAuthSession,
  useLogoutMutation,
} from '@/features/auth/use-auth';
import { cn } from '@/lib/utils/cn';

function AdminSidebarNav() {
  const pathname = usePathname();

  const items = [
    {
      href: '/admin',
      label: 'Platform Overview',
      icon: Activity,
      active: pathname === '/admin',
    },
    {
      href: '/admin/scans',
      label: 'Domain Scans',
      icon: Radar,
      active: pathname === '/admin/scans',
    },
    {
      href: '/admin/users',
      label: 'Users & Roles',
      icon: Users,
      active: pathname === '/admin/users',
    },
    {
      href: '/admin/domains',
      label: 'Domains',
      icon: Globe,
      active: pathname === '/admin/domains',
    },
    {
      href: '/admin/notifications',
      label: 'Notification Delivery',
      icon: Mail,
      active: pathname === '/admin/notifications',
    },
    {
      href: '/admin/dmarc',
      label: 'DMARC Reports',
      icon: ShieldQuestion,
      active: pathname === '/admin/dmarc',
    },
    {
      href: '/admin/monitoring',
      label: 'Monitoring',
      icon: BellRing,
      active: pathname === '/admin/monitoring',
    },
    {
      href: '/admin/dns-fixes',
      label: 'DNS Fix Requests',
      icon: Cloud,
      active: pathname === '/admin/dns-fixes',
    },
    {
      href: '/admin/abuse',
      label: 'Abuse & Traffic',
      icon: ShieldAlert,
      active: pathname === '/admin/abuse',
    },
    {
      href: '/admin/audit-logs',
      label: 'Audit Logs',
      icon: ShieldEllipsis,
      active: pathname === '/admin/audit-logs',
    },
    {
      href: '/admin/system',
      label: 'System & Queues',
      icon: Cpu,
      active: pathname === '/admin/system',
    },
  ];

  return (
    <nav aria-label="Platform admin navigation" className="flex flex-col gap-1">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={item.active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors',
              item.active
                ? 'bg-primary-container text-on-primary-container'
                : 'text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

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
  const mobileToggleRef = useRef<HTMLButtonElement>(null);

  // Close the mobile menu after navigating.
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        mobileToggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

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
      <div className="flex min-h-screen items-center justify-center bg-surface-subtle">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:h-screen lg:flex-row lg:overflow-hidden">
      {/* Left Sidebar (256px) */}
      <aside className="flex w-full shrink-0 flex-col justify-between border-b border-outline-subtle bg-surface p-4 lg:h-full lg:w-64 lg:overflow-y-auto lg:border-b-0 lg:border-r lg:p-5">
        <div className="flex flex-col gap-4 lg:gap-6">
          <div className="flex flex-col gap-2 px-1">
            <div className="flex items-center justify-between gap-2">
              <Link
                href="/"
                className="inline-flex items-center gap-2.5 text-on-surface hover:opacity-90"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary">
                  <SendoraLogoMark className="h-4 w-4" />
                </span>
                <span className="font-display text-[18px] font-bold tracking-tight">
                  Sendora
                </span>
              </Link>
              <div className="flex items-center gap-2">
                <ThemeSelector />
                <button
                  ref={mobileToggleRef}
                  type="button"
                  aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
                  aria-expanded={mobileOpen}
                  aria-controls="admin-sidebar-nav"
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
            <span className="inline-flex self-start rounded bg-on-surface px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-surface">
              PLATFORM ADMIN
            </span>
          </div>

          <div id="admin-sidebar-nav" className={cn('lg:block', mobileOpen ? 'block' : 'hidden')}>
            <Suspense fallback={<div className="h-40" />}>
              <AdminSidebarNav />
            </Suspense>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
        <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-outline-subtle bg-surface/95 px-4 backdrop-blur sm:px-8">
          <h1 className="min-w-0 truncate font-display text-[16px] font-semibold text-on-surface sm:text-[18px]">
            {title}
          </h1>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <span className="hidden font-mono text-[12px] text-on-surface-subtle sm:inline">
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

        <main className="flex-1 p-4 sm:p-8 lg:overflow-y-auto">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
            <CurrentUserContext.Provider value={user}>
              {children}
            </CurrentUserContext.Provider>
          </div>
        </main>
      </div>
    </div>
  );
}
