'use client';

import {
  BadgeCheck,
  Bell,
  ClipboardList,
  CreditCard,
  Globe,
  History,
  LayoutDashboard,
  MailCheck,
  Menu,
  Radar,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { SendoraLogoMark } from '@/components/brand/sendora-logo';
import { Dialog } from '@/components/ui/dialog';
import { useAuthSession } from '@/features/auth/use-auth';
import { formatBadgeCount } from '@/features/live/polling';
import { useUnreadAlertCount } from '@/features/notifications/use-unread-alerts';
import {
  billingNavStatus,
  resolveNavAvailability,
  type NavContext,
  type NavRule,
} from '@/features/workspaces/nav-access';
import { useEntitlements } from '@/features/billing/use-billing';
import { apiRequest } from '@/lib/api/client';
import type { PaginatedResponse } from '@/components/ui/pagination';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { NavList, type NavEntry, type NavGroup } from './nav-list';

interface GroupDef {
  label: string;
  items: ReadonlyArray<NavEntry & NavRule>;
}

// Grouped by job. Visibility comes from role + backend entitlements (see resolveNavAvailability);
// the API remains the real authorisation boundary. Entries are not duplicated: Clients, Team and
// Branding are reached from Settings, and Plan/Payments/Pricing from Billing & plans.
const NAV_GROUPS: ReadonlyArray<GroupDef> = [
  {
    label: 'Get started',
    items: [
      { href: '/dashboard', label: 'Overview', icon: LayoutDashboard, exact: true, access: 'any' },
    ],
  },
  {
    label: 'Email security',
    items: [
      { href: '/dashboard/domains', label: 'Domains', icon: Globe, access: 'any' },
      { href: '/dashboard/scans', label: 'Scans & reports', icon: History, access: 'any' },
      { href: '/dashboard/email-test', label: 'Email test', icon: MailCheck, access: 'any', plan: 'protect' },
      { href: '/dashboard/fix-recommendations', label: 'Fix my email', icon: Wrench, access: 'any', needsDomains: true },
      { href: '/dashboard/dmarc', label: 'Fake-email protection', icon: ShieldAlert, access: 'any', needsDomains: true },
      // Alerts come from monitoring: shown once the plan includes them or alerts already exist.
      {
        href: '/dashboard/notifications',
        label: 'Security alerts',
        icon: Bell,
        access: 'any',
        needsAlertActivity: true,
      },
      // One entry for the same page: management for Protect, the upgrade path for Free owners.
      {
        href: '/dashboard/protected-domains',
        label: 'Protected domains',
        icon: ShieldCheck,
        access: 'admin',
        plan: 'protect',
      },
      {
        href: '/dashboard/protected-domains',
        label: 'Protect',
        icon: ShieldCheck,
        access: 'admin',
        plan: 'upgrade',
      },
    ],
  },
  {
    label: 'Services and billing',
    items: [
      // Independent of Protect. The API allows OWNER/ADMIN to read orders.
      { href: '/dashboard/orders', label: 'Done for You', icon: ClipboardList, access: 'admin' },
      // One entry; Plan, Payment history and Plans & pricing are tabs inside (BillingTabs).
      { href: '/dashboard/billing', label: 'Billing & plans', icon: CreditCard, access: 'admin' },
    ],
  },
  {
    // Extras that only make sense once a domain exists. Still one click away, not front and centre.
    label: 'Extras',
    items: [
      { href: '/dashboard/trust-badge', label: 'Trust badge', icon: BadgeCheck, access: 'any', needsDomains: true },
      // Cloudflare is reached from the Fix Wizard, domain page, and Done for You order page, not the main menu.
    ],
  },
  {
    // Account, client workspaces, team and branding live inside Settings.
    label: 'Account',
    items: [{ href: '/dashboard/settings', label: 'Settings', icon: Settings, access: 'any' }],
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
  const { role, activeWorkspace } = useActiveWorkspace();
  const unread = useUnreadAlertCount(user?.id).data?.unreadCount ?? 0;
  const alertBadge = formatBadgeCount(unread);
  const entitlements = useEntitlements(activeWorkspace?.id).data;
  // Same key and request as the overview page, so this is one shared call, not a duplicate.
  const domainCount = useQuery({
    queryKey: ['domains', user?.id, activeWorkspace?.id ?? ''],
    queryFn: () => apiRequest<PaginatedResponse<{ id: string }>>('/domains?page=1&limit=100'),
    enabled: Boolean(user?.id),
  }).data?.total;

  return useMemo(() => {
    const ctx: NavContext = { role, entitlements, domainCount, unreadAlerts: unread };
    const billingStatus = billingNavStatus(ctx);
    return NAV_GROUPS.map((group) => ({
      label: group.label,
      items: group.items.flatMap((item) => {
        const availability = resolveNavAvailability(item, ctx);
        if (availability === 'hidden') return [];
        let badge: ReactNode;
        if (item.href === '/dashboard/notifications' && alertBadge) {
          badge = (
            <output
              aria-label={`${unread} unread alert${unread === 1 ? '' : 's'}`}
              className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-error px-1.5 text-caption font-bold leading-5 text-on-error"
            >
              <span aria-hidden="true">{alertBadge}</span>
            </output>
          );
        } else if (item.href === '/dashboard/protected-domains' && item.label === 'Protect') {
          badge = (
            <span className="rounded-full bg-primary-container px-2 text-caption font-semibold text-on-primary-container">
              Upgrade
            </span>
          );
        } else if (item.href === '/dashboard/billing' && billingStatus) {
          badge = (
            <span className="rounded-full bg-warn-container px-2 text-caption font-semibold text-on-warn-container">
              {billingStatus}
            </span>
          );
        }
        return [
          {
            href: item.href,
            label: item.label,
            icon: item.icon,
            exact: item.exact,
            locked: availability === 'locked',
            badge,
          },
        ];
      }),
    })).filter((group) => group.items.length > 0);
  }, [role, entitlements, domainCount, alertBadge, unread]);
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

      <aside className="hidden w-64 shrink-0 flex-col border-r border-outline-subtle bg-surface lg:sticky lg:top-0 lg:flex lg:h-screen lg:overflow-hidden">
        <div className="flex h-16 shrink-0 items-center border-b border-outline-subtle px-5">
          <Brand />
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          <NavList groups={groups} ariaLabel="Dashboard navigation" />
          <div className="mt-5 border-t border-outline-subtle pt-3">
            <ScannerLink />
          </div>
        </div>
      </aside>
    </>
  );
}
