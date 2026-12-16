'use client';

import {
  BadgeCheck,
  Bell,
  ClipboardList,
  Cloud,
  CreditCard,
  Globe,
  History,
  LayoutDashboard,
  Menu,
  Radar,
  Receipt,
  Settings,
  ShieldCheck,
  Tag,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import { Dialog } from '@/components/ui/dialog';
import { useAuthSession } from '@/features/auth/use-auth';
import { formatBadgeCount } from '@/features/live/polling';
import { useUnreadAlertCount } from '@/features/notifications/use-unread-alerts';
import { canSeeNavItem, type NavAccess } from '@/features/workspaces/nav-access';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { NavList, type NavEntry, type NavGroup } from './nav-list';

interface GroupDef {
  label: string;
  items: ReadonlyArray<NavEntry & { access: NavAccess }>;
}

// Grouped by job: what protects the domain, what connects to it, and workspace admin.
const NAV_GROUPS: ReadonlyArray<GroupDef> = [
  {
    label: 'Protect',
    items: [
      { href: '/dashboard', label: 'Overview', icon: LayoutDashboard, exact: true, access: 'any' },
      { href: '/dashboard/domains', label: 'Domains', icon: Globe, access: 'any' },
      { href: '/dashboard/scans', label: 'Scans', icon: History, access: 'any' },
      { href: '/dashboard/notifications', label: 'Alerts', icon: Bell, access: 'any' },
      { href: '/dashboard/trust-badge', label: 'Trust badge', icon: BadgeCheck, access: 'any' },
    ],
  },
  {
    label: 'Plans & billing',
    items: [
      // Plans, billing, protected domains, payment history and orders are visible to OWNER/ADMIN.
      { href: '/dashboard/billing', label: 'Billing & Plans', icon: CreditCard, exact: true, access: 'admin' },
      { href: '/dashboard/pricing', label: 'Plans & pricing', icon: Tag, access: 'admin' },
      { href: '/dashboard/protected-domains', label: 'Protected domains', icon: ShieldCheck, access: 'admin' },
      { href: '/dashboard/billing/payments', label: 'Payment history', icon: Receipt, access: 'admin' },
      { href: '/dashboard/orders', label: 'Done for You orders', icon: ClipboardList, access: 'admin' },
    ],
  },
  {
    label: 'Integrations',
    items: [
      // Connecting Cloudflare and applying DNS changes need OWNER/ADMIN.
      { href: '/dashboard/cloudflare', label: 'Cloudflare', icon: Cloud, access: 'admin' },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { href: '/dashboard/clients', label: 'Clients', icon: Users, access: 'any' },
      { href: '/dashboard/settings', label: 'Settings', icon: Settings, access: 'any' },
    ],
  },
];

function Brand() {
  return (
    <Link
      href="/dashboard"
      className="flex min-h-10 items-center gap-2.5 rounded-lg text-on-surface hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-on-primary">
        <SendoraLogoMark className="h-4 w-4" />
      </span>
      <span className="font-display text-h3 font-bold">Sendora</span>
    </Link>
  );
}

function useDashboardNavGroups(): NavGroup[] {
  const { data: user } = useAuthSession();
  const { role } = useActiveWorkspace();
  const unread = useUnreadAlertCount(user?.id).data?.unreadCount ?? 0;
  const alertBadge = formatBadgeCount(unread);

  return useMemo(
    () =>
      NAV_GROUPS.map((group) => ({
        label: group.label,
        items: group.items
          .filter((item) => canSeeNavItem(item.access, role))
          .map((item) => ({
            href: item.href,
            label: item.label,
            icon: item.icon,
            exact: item.exact,
            badge:
              item.href === '/dashboard/notifications' && alertBadge ? (
                <output
                  aria-label={`${unread} unread alert${unread === 1 ? '' : 's'}`}
                  className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-error px-1.5 text-caption font-bold leading-5 text-on-error"
                >
                  <span aria-hidden="true">{alertBadge}</span>
                </output>
              ) : undefined,
          })),
      })).filter((group) => group.items.length > 0),
    [role, alertBadge, unread],
  );
}

function ScannerLink() {
  return (
    <Link
      href="/"
      className="flex min-h-10 items-center gap-2.5 rounded-lg px-3 py-2 text-body font-medium text-on-surface-subtle transition-colors hover:bg-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Radar className="h-4 w-4 shrink-0" aria-hidden="true" />
      Free public scanner
    </Link>
  );
}

/** Desktop sidebar (lg+) and a mobile top bar that opens the same navigation in an off-canvas drawer. */
export function DashboardSidebar({ mobileActions }: Readonly<{ mobileActions?: ReactNode }> = {}) {
  const pathname = usePathname();
  const groups = useDashboardNavGroups();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  return (
    <>
      {/* Single mobile/tablet header: menu, brand and (when provided) workspace + account controls. */}
      <div className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-outline-subtle bg-surface px-3 lg:hidden">
        <button
          type="button"
          aria-label="Open navigation menu"
          aria-haspopup="dialog"
          onClick={() => setDrawerOpen(true)}
          className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-outline-subtle text-on-surface hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Menu className="h-5 w-5" aria-hidden="true" />
        </button>
        <div className="hidden sm:block">
          <Brand />
        </div>
        {mobileActions && (
          <div className="ml-auto flex min-w-0 items-center gap-2">{mobileActions}</div>
        )}
      </div>

      <Dialog open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Navigation" side="left" hideTitle>
        <NavList groups={groups} ariaLabel="Dashboard navigation (mobile)" onNavigate={() => setDrawerOpen(false)} />
        <div className="mt-5 border-t border-outline-subtle pt-3">
          <ScannerLink />
        </div>
      </Dialog>

      <aside className="hidden w-64 shrink-0 flex-col border-r border-outline-subtle bg-surface lg:sticky lg:top-0 lg:flex lg:h-screen lg:overflow-y-auto">
        <div className="flex h-16 items-center border-b border-outline-subtle px-5">
          <Brand />
        </div>
        <div className="flex flex-1 flex-col p-4">
          <NavList groups={groups} ariaLabel="Dashboard navigation" />
          <div className="mt-5 border-t border-outline-subtle pt-3">
            <ScannerLink />
          </div>
        </div>
      </aside>
    </>
  );
}
