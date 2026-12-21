import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StripeWebhookService } from '../../billing/application/stripe-webhook.service';
import { AdminBillingService } from './admin-billing.service';

function build(row: { reconciliation_status: string | null } | null) {
  const prisma = {
    billing_webhook_events: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          row && { id: 'e1', type: 'checkout.session.completed', ...row },
        ),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  const webhooks = { replayStoredEvent: jest.fn() };
  const service = new AdminBillingService(
    prisma as unknown as PrismaService,
    webhooks as unknown as StripeWebhookService,
  );
  return { service, prisma, webhooks };
}

describe('AdminBillingService webhook replay', () => {
  it('replays a NEEDS_REVIEW event and audits it', async () => {
    const { service, prisma, webhooks } = build({
      reconciliation_status: 'NEEDS_REVIEW',
    });
    webhooks.replayStoredEvent.mockResolvedValue({ handled: true });
    await expect(service.replayWebhookEvent('e1', 'admin-1')).resolves.toEqual({
      id: 'e1',
      handled: true,
    });
    expect(prisma.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('rejects unknown events and events not awaiting review', async () => {
    await expect(
      build(null).service.replayWebhookEvent('e1', 'a'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const resolved = build({ reconciliation_status: 'RESOLVED' });
    await expect(
      resolved.service.replayWebhookEvent('e1', 'a'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(resolved.webhooks.replayStoredEvent).not.toHaveBeenCalled();
  });

  it('audits a failed replay and hides internal errors', async () => {
    const { service, prisma, webhooks } = build({
      reconciliation_status: 'NEEDS_REVIEW',
    });
    webhooks.replayStoredEvent.mockRejectedValue(new Error('trigger blew up'));
    await expect(service.replayWebhookEvent('e1', 'a')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('lists only reconciliation events and never exposes the payload', async () => {
    const { service, prisma } = build(null);
    await service.listWebhookEvents(1, 20);
    const calls = prisma.billing_webhook_events.findMany.mock
      .calls as unknown[][];
    const args = calls[0][0] as {
      where: unknown;
      select: Record<string, unknown>;
    };
    expect(args.where).toEqual({ reconciliation_status: { not: null } });
    expect(args.select.payload).toBeUndefined();
  });
});
