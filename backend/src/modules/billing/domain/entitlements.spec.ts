import {
  computeWorkspaceEntitlements,
  evaluateRecurringAccess,
  isProtectOnlyAlertType,
  PlanDefinition,
  SubscriptionSnapshot,
} from './entitlements';

const NOW = new Date('2026-12-16T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const FREE: PlanDefinition = {
  code: 'FREE',
  maxDomains: 25,
  features: { manualScans: true, scheduledMonitoring: false },
};
const PROTECT: PlanDefinition = {
  code: 'PROTECT',
  maxDomains: 25,
  features: {
    scheduledMonitoring: true,
    continuousDmarc: true,
    lookalikeMonitoring: true,
    alerts: true,
  },
};
const sub = (
  over: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot => ({
  id: 'sub-1',
  status: 'ACTIVE',
  quantity: 3,
  currentPeriodEnd: day(10),
  cancelAtPeriodEnd: false,
  canceledAt: null,
  ...over,
});
const compute = (subscription: SubscriptionSnapshot | null, graceDays = 7) =>
  computeWorkspaceEntitlements({
    workspaceId: 'ws-1',
    freePlan: FREE,
    subscriptionPlan: subscription ? PROTECT : null,
    subscription,
    now: NOW,
    graceDays,
  });

describe('workspace entitlements (pure rules)', () => {
  it('Free: manual scans + history, 25 domains, no recurring features', () => {
    const e = compute(null);
    expect(e.tier).toBe('FREE');
    expect(e.maxSavedDomains).toBe(25);
    expect(e.manualScans).toBe(true);
    expect(e.reportsAndHistory).toBe(true);
    expect(e.scheduledMonitoring).toBe(false);
    expect(e.continuousDmarc).toBe(false);
    expect(e.lookalikeMonitoring).toBe(false);
    expect(e.automatedAlerts).toBe(false);
    expect(e.protectedDomainQuantity).toBe(0);
  });

  it.each(['ACTIVE', 'TRIALING'] as const)(
    '%s grants all Protect features',
    (status) => {
      const e = compute(sub({ status }));
      expect(e.tier).toBe('PROTECT');
      expect(
        e.scheduledMonitoring &&
          e.continuousDmarc &&
          e.lookalikeMonitoring &&
          e.automatedAlerts,
      ).toBe(true);
      expect(e.protectedDomainQuantity).toBe(3);
    },
  );

  it('past_due keeps access inside the grace window and loses it after', () => {
    const inGrace = compute(
      sub({ status: 'PAST_DUE', currentPeriodEnd: day(-3) }),
    );
    expect(inGrace.scheduledMonitoring).toBe(true);
    expect(inGrace.subscription?.inGracePeriod).toBe(true);
    const expired = compute(
      sub({ status: 'PAST_DUE', currentPeriodEnd: day(-8) }),
    );
    expect(expired.scheduledMonitoring).toBe(false);
    expect(expired.tier).toBe('FREE');
    expect(expired.subscription?.reason).toBe('PAST_DUE_GRACE_EXPIRED');
  });

  describe('past_due_since anchors the grace (Stripe advances current_period_end on failure)', () => {
    // Realistic Stripe shape: renewal due 2027-01-10 failed; Stripe already moved the period to
    // 2027-02-10 -> 2027-03-10. Anchoring on current_period_end would give ~37 days of grace.
    const failedAt = new Date('2027-01-10T09:00:00Z');
    const advancedEnd = new Date('2027-02-10T09:00:00Z');
    const at = (iso: string) => new Date(iso);
    const evaluate = (nowIso: string, over: Partial<SubscriptionSnapshot>) =>
      evaluateRecurringAccess(
        sub({
          status: 'PAST_DUE',
          currentPeriodEnd: advancedEnd,
          pastDueSince: failedAt,
          ...over,
        }),
        at(nowIso),
        7,
      );

    it('is in grace for 7 days from the failure, not from the advanced period end', () => {
      const r = evaluate('2027-01-16T09:00:00Z', {});
      expect(r.active).toBe(true);
      expect(r.reason).toBe('PAST_DUE_IN_GRACE');
      expect(r.accessEndsAt?.toISOString()).toBe('2027-01-17T09:00:00.000Z');
    });

    it('expires 7 days after the failure even though current_period_end is still in the future', () => {
      const r = evaluate('2027-01-18T09:00:00Z', {});
      expect(r.active).toBe(false);
      expect(r.reason).toBe('PAST_DUE_GRACE_EXPIRED');
    });

    it('legacy PAST_DUE rows without past_due_since fall back to current_period_end', () => {
      const r = evaluate('2027-02-12T09:00:00Z', { pastDueSince: null });
      expect(r.active).toBe(true);
      expect(r.accessEndsAt?.toISOString()).toBe('2027-02-17T09:00:00.000Z');
    });

    it('fails closed when neither anchor exists', () => {
      const r = evaluate('2027-01-11T09:00:00Z', {
        pastDueSince: null,
        currentPeriodEnd: null,
      });
      expect(r.active).toBe(false);
      expect(r.accessEndsAt).toBeNull();
    });

    it('exposes pastDueSince in the entitlements subscription view', () => {
      const e = compute(
        sub({
          status: 'PAST_DUE',
          currentPeriodEnd: day(30),
          pastDueSince: day(-2),
        }),
      );
      expect(e.subscription?.pastDueSince).toEqual(day(-2));
      expect(e.subscription?.inGracePeriod).toBe(true);
    });
  });

  it('grace length is configurable', () => {
    expect(
      compute(sub({ status: 'PAST_DUE', currentPeriodEnd: day(-8) }), 14)
        .scheduledMonitoring,
    ).toBe(true);
    expect(
      compute(sub({ status: 'PAST_DUE', currentPeriodEnd: day(-1) }), 0)
        .scheduledMonitoring,
    ).toBe(false);
  });

  it('past_due without a due date fails closed', () => {
    expect(
      compute(sub({ status: 'PAST_DUE', currentPeriodEnd: null }))
        .scheduledMonitoring,
    ).toBe(false);
  });

  it.each([
    'CANCELED',
    'INCOMPLETE',
    'INCOMPLETE_EXPIRED',
    'UNPAID',
    'PAUSED',
  ] as const)(
    '%s grants no recurring entitlement but history stays readable',
    (status) => {
      const e = compute(sub({ status, canceledAt: day(-1) }));
      expect(e.scheduledMonitoring).toBe(false);
      expect(e.continuousDmarc).toBe(false);
      expect(e.reportsAndHistory).toBe(true);
      expect(e.manualScans).toBe(true);
    },
  );

  it('an ACTIVE subscription whose period ended long ago (missed webhook) lapses', () => {
    const e = compute(sub({ currentPeriodEnd: day(-30) }));
    expect(e.scheduledMonitoring).toBe(false);
    expect(
      evaluateRecurringAccess(sub({ currentPeriodEnd: day(-30) }), NOW, 7)
        .reason,
    ).toBe('PERIOD_LAPSED');
  });

  it('cancel_at_period_end keeps access until the provider moves the status', () => {
    expect(compute(sub({ cancelAtPeriodEnd: true })).scheduledMonitoring).toBe(
      true,
    );
  });

  it('missing plan rows fail closed for paid features and fall back to 25 domains', () => {
    const e = computeWorkspaceEntitlements({
      workspaceId: 'ws-1',
      freePlan: null,
      subscriptionPlan: null,
      subscription: sub(),
      now: NOW,
      graceDays: 7,
    });
    expect(e.scheduledMonitoring).toBe(false);
    expect(e.maxSavedDomains).toBe(25);
  });

  it('plan feature flags are authoritative (a Protect plan without a flag does not grant it)', () => {
    const e = computeWorkspaceEntitlements({
      workspaceId: 'ws-1',
      freePlan: FREE,
      subscription: sub(),
      now: NOW,
      graceDays: 7,
      subscriptionPlan: {
        code: 'PROTECT',
        maxDomains: 25,
        features: { scheduledMonitoring: true },
      },
    });
    expect(e.scheduledMonitoring).toBe(true);
    expect(e.continuousDmarc).toBe(false);
  });

  it('classifies alerts: security findings are Protect-only, operational alerts stay Free', () => {
    for (const t of [
      'SCORE_DROPPED',
      'LOOKALIKE_DOMAIN',
      'BLOCKLISTED',
      'DMARC_POLICY_CHANGED',
      'DMARC_READY_TO_ENFORCE',
    ]) {
      expect(isProtectOnlyAlertType(t)).toBe(true);
    }
    for (const t of [
      'VERIFICATION_LOST',
      'HOSTED_CONNECTION_LOST',
      'DNS_FIX_PROPOSED',
      'DNS_CHANGE_VERIFICATION_FAILED',
    ]) {
      expect(isProtectOnlyAlertType(t)).toBe(false);
    }
  });
});
