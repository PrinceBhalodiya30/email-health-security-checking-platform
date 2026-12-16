import { canSeeNavItem } from '@/features/workspaces/nav-access';

describe('canSeeNavItem', () => {
  it.each(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', null] as const)(
    'shows unrestricted pages to %s',
    (role) => {
      expect(canSeeNavItem('any', role)).toBe(true);
    },
  );

  it.each([
    ['OWNER', true],
    ['ADMIN', true],
    ['MEMBER', false],
    ['VIEWER', false],
    [null, false],
  ] as const)('admin-only pages for %s -> %s', (role, expected) => {
    expect(canSeeNavItem('admin', role)).toBe(expected);
  });
});

import {
  billingNavStatus,
  resolveNavAvailability,
  type NavContext,
} from '@/features/workspaces/nav-access';

const free: NavContext['entitlements'] = { tier: 'FREE', scheduledMonitoring: false, continuousDmarc: false, subscription: null };
const protect: NavContext['entitlements'] = {
  tier: 'PROTECT',
  scheduledMonitoring: true,
  continuousDmarc: true,
  subscription: { status: 'ACTIVE', inGracePeriod: false },
};
const monitoring = { access: 'admin', feature: 'scheduledMonitoring' } as const;
const cloudflare = { access: 'admin', needsDomains: true } as const;

describe('resolveNavAvailability', () => {
  it('locks Monitoring for a Free owner but keeps it reachable for upgrade', () => {
    expect(resolveNavAvailability(monitoring, { role: 'OWNER', entitlements: free, domainCount: 1 })).toBe('locked');
  });
  it('unlocks Monitoring for an entitled Protect owner', () => {
    expect(resolveNavAvailability(monitoring, { role: 'OWNER', entitlements: protect, domainCount: 1 })).toBe('visible');
  });
  it('follows the backend for past-due-in-grace (flag still true) and expired (flag false)', () => {
    const grace = { ...protect!, subscription: { status: 'PAST_DUE', inGracePeriod: true } };
    const expired = { tier: 'FREE', scheduledMonitoring: false, continuousDmarc: false, subscription: { status: 'CANCELED', inGracePeriod: false } } as const;
    expect(resolveNavAvailability(monitoring, { role: 'OWNER', entitlements: grace, domainCount: 1 })).toBe('visible');
    expect(resolveNavAvailability(monitoring, { role: 'OWNER', entitlements: expired, domainCount: 1 })).toBe('locked');
  });
  it('locks DMARC without continuous processing but never hides it from members', () => {
    const dmarc = { access: 'any', feature: 'continuousDmarc' } as const;
    expect(resolveNavAvailability(dmarc, { role: 'MEMBER', entitlements: free, domainCount: 1 })).toBe('locked');
    expect(resolveNavAvailability(dmarc, { role: 'MEMBER', entitlements: protect, domainCount: 1 })).toBe('visible');
  });
  it('does not mark an item locked while entitlements are unknown', () => {
    expect(resolveNavAvailability(monitoring, { role: 'OWNER', entitlements: undefined, domainCount: 1 })).toBe('visible');
  });
  it.each(['MEMBER', 'VIEWER', null] as const)('hides admin-only items from %s', (role) => {
    expect(resolveNavAvailability(monitoring, { role, entitlements: protect, domainCount: 1 })).toBe('hidden');
  });
  it('hides domain-dependent items for a fresh user and while the count is unknown', () => {
    expect(resolveNavAvailability(cloudflare, { role: 'OWNER', entitlements: free, domainCount: 0 })).toBe('hidden');
    expect(resolveNavAvailability(cloudflare, { role: 'OWNER', entitlements: free, domainCount: undefined })).toBe('hidden');
    expect(resolveNavAvailability(cloudflare, { role: 'OWNER', entitlements: free, domainCount: 2 })).toBe('visible');
  });
});

describe('billingNavStatus', () => {
  const sub = (status: string, inGracePeriod = false) => ({ entitlements: { ...protect!, subscription: { status, inGracePeriod } } });
  it('reports nothing for free or healthy subscriptions', () => {
    expect(billingNavStatus({ entitlements: free })).toBeNull();
    expect(billingNavStatus(sub('ACTIVE'))).toBeNull();
    expect(billingNavStatus(sub('CANCELED'))).toBeNull();
  });
  it('flags past-due, unpaid and pending payments', () => {
    expect(billingNavStatus(sub('PAST_DUE', true))).toBe('Payment due');
    expect(billingNavStatus(sub('UNPAID'))).toBe('Payment due');
    expect(billingNavStatus(sub('INCOMPLETE'))).toBe('Pending');
  });
});

describe('plan-aware navigation (Phase 4)', () => {
  const protectedDomains = { access: 'admin', plan: 'protect' } as const;
  const upgrade = { access: 'admin', plan: 'upgrade' } as const;
  const alerts = { access: 'any', needsAlertActivity: true } as const;
  const owner = (entitlements: NavContext['entitlements'], extra: Partial<NavContext> = {}): NavContext => ({
    role: 'OWNER',
    entitlements,
    domainCount: 1,
    ...extra,
  });

  it('shows Protected domains only once the backend confirms Protect', () => {
    expect(resolveNavAvailability(protectedDomains, owner(protect))).toBe('visible');
    expect(resolveNavAvailability(protectedDomains, owner(free))).toBe('hidden');
    expect(resolveNavAvailability(protectedDomains, owner(undefined))).toBe('hidden');
  });

  it('shows the Protect upgrade entry only on the confirmed Free tier, never as locked', () => {
    expect(resolveNavAvailability(upgrade, owner(free))).toBe('visible');
    expect(resolveNavAvailability(upgrade, owner(protect))).toBe('hidden');
    expect(resolveNavAvailability(upgrade, owner(undefined))).toBe('hidden');
  });

  it('keeps both Protect entries away from members and viewers', () => {
    for (const role of ['MEMBER', 'VIEWER'] as const) {
      expect(resolveNavAvailability(upgrade, owner(free, { role }))).toBe('hidden');
      expect(resolveNavAvailability(protectedDomains, owner(protect, { role }))).toBe('hidden');
    }
  });

  it('hides Alerts for Free workspaces without alerts, but keeps existing alerts reachable', () => {
    expect(resolveNavAvailability(alerts, owner(free, { unreadAlerts: 0 }))).toBe('hidden');
    expect(resolveNavAvailability(alerts, owner(free, { unreadAlerts: 2 }))).toBe('visible');
    expect(
      resolveNavAvailability(alerts, owner({ ...protect!, automatedAlerts: true }, { unreadAlerts: 0 })),
    ).toBe('visible');
  });
});
