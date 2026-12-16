import { ApiError } from '@/lib/api/client';
import type { WorkspaceEntitlements } from '@/features/billing/api/billing.api';
import { billingErrorMessage, classifyBillingError } from '@/features/billing/billing-errors';
import { billingPermission, deriveProtectionState } from '@/features/billing/billing-state';
import { describeProtectionChange } from '@/features/billing/components/workspace-protection-panel';
import { isSafeCheckoutUrl } from '@/features/billing/components/workspace-billing';

const free: WorkspaceEntitlements = {
  workspaceId: 'w', tier: 'FREE', maxSavedDomains: 25, manualScans: true, reportsAndHistory: true,
  scheduledMonitoring: false, continuousDmarc: false, lookalikeMonitoring: false, automatedAlerts: false,
  protectedDomainQuantity: 0, subscription: null,
};
const protect: WorkspaceEntitlements = { ...free, tier: 'PROTECT', scheduledMonitoring: true, protectedDomainQuantity: 2 };

describe('deriveProtectionState', () => {
  it('manual only when verified without a monitor', () => {
    expect(deriveProtectionState(free, { isVerified: true, monitoring: { enabled: false, active: false } })).toBe('MANUAL_ONLY');
  });
  it('pending activation when unverified', () => {
    expect(deriveProtectionState(protect, { isVerified: false, monitoring: undefined })).toBe('PENDING_ACTIVATION');
  });
  it('protected only when the backend says Protect is active and the monitor is active', () => {
    expect(deriveProtectionState(protect, { isVerified: true, monitoring: { enabled: true, active: true } })).toBe('PROTECTED');
    expect(deriveProtectionState(protect, { isVerified: true, monitoring: { enabled: true, active: false } })).toBe('PAUSED');
  });
  it('unavailable when a monitor exists but the workspace is no longer entitled or entitlements are unknown', () => {
    expect(deriveProtectionState(free, { isVerified: true, monitoring: { enabled: true, active: true } })).toBe('UNAVAILABLE');
    expect(deriveProtectionState(undefined, { isVerified: true, monitoring: { enabled: true, active: true } })).toBe('UNAVAILABLE');
  });
});

describe('billingPermission', () => {
  it('maps roles to UI hints', () => {
    expect(billingPermission('OWNER')).toBe('MANAGE');
    expect(billingPermission('ADMIN')).toBe('VIEW');
    expect(billingPermission('MEMBER')).toBe('NONE');
    expect(billingPermission('VIEWER')).toBe('NONE');
    expect(billingPermission(null)).toBe('NONE');
  });
});

describe('classifyBillingError', () => {
  it('uses status codes and prefers the backend message', () => {
    const e402 = new ApiError(402, 'Upgrade this workspace.');
    expect(classifyBillingError(e402)).toBe('PLAN_REQUIRED');
    expect(billingErrorMessage(e402)).toBe('Upgrade this workspace.');
    expect(classifyBillingError(new ApiError(503, 'x'))).toBe('PAYMENTS_UNAVAILABLE');
    expect(billingErrorMessage(new ApiError(503, 'x'))).toMatch(/not available yet/);
    expect(classifyBillingError(new ApiError(429, 'x'))).toBe('RATE_LIMITED');
    expect(classifyBillingError(new ApiError(403, 'x'))).toBe('FORBIDDEN');
    expect(classifyBillingError(new Error('boom'))).toBe('OTHER');
  });
  it('honours an explicit code when the backend supplies one', () => {
    expect(classifyBillingError(new ApiError(500, 'x', undefined, 'PAYMENT_PROVIDER_NOT_CONFIGURED'))).toBe('PAYMENTS_UNAVAILABLE');
  });
});

describe('describeProtectionChange', () => {
  const base = { tier: 'PROTECT' as const, quantity: 2, protectedCount: 1, isOwner: false };
  it('uses a free slot without changing the subscription', () => {
    const r = describeProtectionChange({ ...base, kind: 'add' });
    expect(r.blocked).toBeNull();
    expect(r.needsQuantityIncrease).toBe(false);
    expect(r.text).toMatch(/1 → 2 of 2/);
  });
  it('requires an owner quantity increase when slots are full', () => {
    const full = { ...base, protectedCount: 2 };
    expect(describeProtectionChange({ ...full, kind: 'add' }).blocked).toMatch(/Only the workspace owner/);
    const owner = describeProtectionChange({ ...full, isOwner: true, kind: 'add' });
    expect(owner.needsQuantityIncrease).toBe(true);
    expect(owner.text).toMatch(/from 2 to 3/);
    expect(owner.text).not.toMatch(/[£$€]\s?\d/);
  });
  it('blocks selection when Protect is not active', () => {
    expect(describeProtectionChange({ ...base, tier: 'FREE', kind: 'add' }).blocked).toMatch(/not active/);
  });
  it('removal never claims the bill changes automatically', () => {
    expect(describeProtectionChange({ ...base, kind: 'remove' }).text).toMatch(/quantity stays at 2/);
  });
});

describe('isSafeCheckoutUrl', () => {
  it('accepts only https URLs', () => {
    expect(isSafeCheckoutUrl('https://pay.example.com/x')).toBe(true);
    expect(isSafeCheckoutUrl('http://pay.example.com/x')).toBe(false);
    expect(isSafeCheckoutUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeCheckoutUrl('nonsense')).toBe(false);
  });
});
