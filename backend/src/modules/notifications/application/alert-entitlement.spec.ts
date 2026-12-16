/* eslint-disable @typescript-eslint/unbound-method -- jest mock doubles asserted by reference */
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WebhookChannelService } from './webhook-channel.service';
import { NotificationsService } from './notifications.service';

function build(
  alertType: string,
  entitled: boolean,
  domainId: string | null = 'dom-1',
) {
  const alert = {
    id: 'al-1',
    status: 'PENDING',
    type: alertType,
    domain_id: domainId,
    user_id: 'u1',
  };
  const prisma = {
    alerts: { findUnique: jest.fn().mockResolvedValue(alert) },
    users: { findUnique: jest.fn().mockResolvedValue(null) },
  } as unknown as PrismaService;
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canSendAutomatedAlerts: jest.fn().mockResolvedValue({ allowed: entitled }),
  } as unknown as EntitlementsService;
  const webhooks = {} as WebhookChannelService;
  const service = new NotificationsService(
    prisma,
    { add: jest.fn() } as never,
    webhooks,
    undefined,
    undefined,
    entitlements,
  );
  const resolveRecipients = jest.fn().mockResolvedValue([]);
  (
    service as unknown as { resolveAlertRecipientIds: unknown }
  ).resolveAlertRecipientIds = resolveRecipients;
  return { service, entitlements, resolveRecipients };
}

describe('automated alert delivery entitlements', () => {
  it('security/monitoring alerts are not delivered to Free workspaces', async () => {
    const { service, resolveRecipients } = build('SCORE_DROPPED', false);
    expect(await service.dispatchAlertNotifications('al-1')).toBe(0);
    expect(await service.dispatchWebhookNotifications('al-1')).toBe(0);
    expect(resolveRecipients).not.toHaveBeenCalled();
  });

  it('security/monitoring alerts are delivered when Protect is active', async () => {
    const { service, resolveRecipients } = build('LOOKALIKE_DOMAIN', true);
    await service.dispatchAlertNotifications('al-1');
    expect(resolveRecipients).toHaveBeenCalled();
  });

  it('operational alerts (verification lost, DNS-fix workflow) stay available on Free', async () => {
    for (const type of [
      'VERIFICATION_LOST',
      'DNS_FIX_PROPOSED',
      'DNS_CHANGE_VERIFICATION_FAILED',
      'HOSTED_CONNECTION_LOST',
    ]) {
      const { service, resolveRecipients, entitlements } = build(type, false);
      await service.dispatchAlertNotifications('al-1');
      expect(resolveRecipients).toHaveBeenCalled();
      expect(entitlements.canSendAutomatedAlerts).not.toHaveBeenCalled();
    }
  });

  it('a Protect-only alert with no domain fails closed', async () => {
    const { service, resolveRecipients } = build('BLOCKLISTED', true, null);
    expect(await service.dispatchAlertNotifications('al-1')).toBe(0);
    expect(resolveRecipients).not.toHaveBeenCalled();
  });
});
