/* eslint-disable @typescript-eslint/unbound-method -- jest mock doubles asserted by reference */
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PaymentProviderPort } from './payment-provider.port';
import { ProtectActivationRegistry } from './protect-activation.registry';
import { SubscriptionsService } from './subscriptions.service';

function build(over: {
  status?: string;
  everCovered?: number;
  chosen?: string[];
  verified?: string[];
  quantity?: number;
  registered?: boolean;
  enable?: jest.Mock;
}) {
  const prisma = {
    subscriptions: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'sub-1',
        workspace_id: 'ws-1',
        user_id: 'owner-1',
        status: over.status ?? 'ACTIVE',
        domain_count: over.quantity ?? 2,
        provider_subscription_id: 'ps_1',
        stripe_subscription_id: null,
      }),
    },
    monitoring_domains: {
      count: jest.fn().mockResolvedValue(over.everCovered ?? 0),
    },
    domains: {
      findMany: jest
        .fn()
        .mockResolvedValue((over.verified ?? []).map((id) => ({ id }))),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaService;
  const provider = {
    getSelectedDomainIds: jest.fn().mockResolvedValue(over.chosen ?? []),
  } as unknown as PaymentProviderPort;
  const enable = over.enable ?? jest.fn().mockResolvedValue({});
  const registry = new ProtectActivationRegistry();
  if (over.registered !== false) {
    registry.register({ enableProtection: enable });
  }
  const service = new SubscriptionsService(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    provider,
    registry,
  );
  return { service, enable, provider };
}

describe('SubscriptionsService.autoActivateChosenDomains', () => {
  it('protects the domains chosen at checkout on first activation, as the purchaser', async () => {
    const t = build({ chosen: ['d1', 'd2'], verified: ['d1', 'd2'] });
    await expect(t.service.autoActivateChosenDomains('sub-1')).resolves.toBe(2);
    expect(t.enable).toHaveBeenCalledWith('d1', 'owner-1');
    expect(t.enable).toHaveBeenCalledWith('d2', 'owner-1');
  });

  it('never activates more domains than the purchased quantity', async () => {
    const t = build({
      chosen: ['d1', 'd2', 'd3'],
      verified: ['d1', 'd2', 'd3'],
      quantity: 1,
    });
    await expect(t.service.autoActivateChosenDomains('sub-1')).resolves.toBe(1);
  });

  it('does not repeat once the subscription has ever covered a domain', async () => {
    const t = build({ everCovered: 1, chosen: ['d1'], verified: ['d1'] });
    await expect(t.service.autoActivateChosenDomains('sub-1')).resolves.toBe(0);
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('does nothing unless the subscription is paid (ACTIVE/TRIALING)', async () => {
    const t = build({ status: 'INCOMPLETE', chosen: ['d1'], verified: ['d1'] });
    await expect(t.service.autoActivateChosenDomains('sub-1')).resolves.toBe(0);
    expect(t.provider.getSelectedDomainIds).not.toHaveBeenCalled();
  });

  it('ignores unverified or foreign domains and does nothing when monitoring is not registered', async () => {
    const t = build({ chosen: ['d1', 'x'], verified: ['d1'] });
    await t.service.autoActivateChosenDomains('sub-1');
    expect(t.enable).toHaveBeenCalledTimes(1);
    const none = build({ registered: false, chosen: ['d1'], verified: ['d1'] });
    await expect(none.service.autoActivateChosenDomains('sub-1')).resolves.toBe(
      0,
    );
  });

  it('keeps going and never throws when one domain cannot be enabled', async () => {
    const enable = jest
      .fn()
      .mockRejectedValueOnce(new Error('NO_PROTECTED_CAPACITY'))
      .mockResolvedValue({});
    const t = build({ chosen: ['d1', 'd2'], verified: ['d1', 'd2'], enable });
    await expect(t.service.autoActivateChosenDomains('sub-1')).resolves.toBe(1);
  });
});
