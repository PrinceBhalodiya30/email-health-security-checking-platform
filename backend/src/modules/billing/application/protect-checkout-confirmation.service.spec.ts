import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { EntitlementsService } from './entitlements.service';
import { ProtectCheckoutConfirmationService } from './protect-checkout-confirmation.service';
import { SubscriptionsService } from './subscriptions.service';

const SUB = {
  id: 'sub_1',
  status: 'active',
  customer: 'cus_1',
  cancel_at_period_end: false,
  canceled_at: null,
  metadata: { workspaceId: 'ws-1', purchaserUserId: 'u-1' },
  items: {
    data: [
      {
        quantity: 2,
        price: { id: 'price_1' },
        current_period_start: 1_800_000_000,
        current_period_end: 1_802_592_000,
      },
    ],
  },
};

function build(
  session: Record<string, unknown>,
  role: 'OWNER' | 'ADMIN' = 'OWNER',
) {
  const sessionsRetrieve = jest.fn().mockResolvedValue(session);
  const subRetrieve = jest.fn().mockResolvedValue(SUB);
  const stripe = {
    checkout: { sessions: { retrieve: sessionsRetrieve } },
    subscriptions: { retrieve: subRetrieve },
  } as unknown as Stripe;
  const applyProviderState = jest
    .fn()
    .mockResolvedValue({ created: true, subscriptionId: 'sub-1' });
  const getWorkspaceEntitlements = jest.fn().mockResolvedValue({ tier: 'X' });
  const assertPerm = jest
    .fn()
    .mockImplementation(() =>
      role === 'OWNER'
        ? Promise.resolve()
        : Promise.reject(new ForbiddenException('Only the owner')),
    );
  const service = new ProtectCheckoutConfirmationService(
    {
      assertWorkspaceBillingPermission: assertPerm,
      getWorkspaceEntitlements,
    } as unknown as EntitlementsService,
    {
      withProviderSubscriptionLock: (_id: string, fn: () => Promise<unknown>) =>
        fn(),
      expectedProtectPriceId: () => null,
      applyProviderState,
      autoActivateChosenDomains: jest.fn().mockResolvedValue(0),
      fulfilActivationIntents: jest.fn().mockResolvedValue(null),
    } as unknown as SubscriptionsService,
    stripe,
  );
  return { service, sessionsRetrieve, applyProviderState, assertPerm };
}

const paidSession = (over: Record<string, unknown> = {}) => ({
  id: 'cs_1',
  mode: 'subscription',
  status: 'complete',
  payment_status: 'paid',
  subscription: 'sub_1',
  metadata: { workspaceId: 'ws-1' },
  ...over,
});

describe('ProtectCheckoutConfirmationService', () => {
  it('returns entitlements (no 500) when it loses the first-row race to the webhook', async () => {
    const { service, applyProviderState } = build(paidSession());
    applyProviderState.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).resolves.toEqual({
      tier: 'X',
    });
  });

  it('still surfaces non-race errors', async () => {
    const { service, applyProviderState } = build(paidSession());
    applyProviderState.mockRejectedValueOnce(new Error('db down'));
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).rejects.toThrow(
      'db down',
    );
  });

  it('activates from a paid session read from Stripe and returns entitlements', async () => {
    const { service, applyProviderState, sessionsRetrieve } =
      build(paidSession());
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).resolves.toEqual({
      tier: 'X',
    });
    expect(sessionsRetrieve).toHaveBeenCalledWith('cs_1');
    expect(applyProviderState).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        providerSubscriptionId: 'sub_1',
        status: 'ACTIVE',
        quantity: 2,
      }),
    );
  });

  it('is idempotent: a repeat call re-applies the same state', async () => {
    const { service, applyProviderState } = build(paidSession());
    await service.confirm('u-1', 'ws-1', 'cs_1');
    await service.confirm('u-1', 'ws-1', 'cs_1');
    expect(applyProviderState).toHaveBeenCalledTimes(2);
    expect(applyProviderState.mock.calls[0]).toEqual(
      applyProviderState.mock.calls[1],
    );
  });

  it('rejects a session that belongs to another workspace', async () => {
    const { service, applyProviderState } = build(
      paidSession({ metadata: { workspaceId: 'ws-other' } }),
    );
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(applyProviderState).not.toHaveBeenCalled();
  });

  it('rejects a non-subscription session', async () => {
    const { service, applyProviderState } = build(
      paidSession({ mode: 'payment' }),
    );
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(applyProviderState).not.toHaveBeenCalled();
  });

  it('does not activate an unpaid session; still returns entitlements', async () => {
    const { service, applyProviderState } = build(
      paidSession({ status: 'open', payment_status: 'unpaid' }),
    );
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).resolves.toEqual({
      tier: 'X',
    });
    expect(applyProviderState).not.toHaveBeenCalled();
  });

  it('is owner-only and never calls Stripe for a non-owner', async () => {
    const { service, sessionsRetrieve } = build(paidSession(), 'ADMIN');
    await expect(service.confirm('u-1', 'ws-1', 'cs_1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(sessionsRetrieve).not.toHaveBeenCalled();
  });
});
