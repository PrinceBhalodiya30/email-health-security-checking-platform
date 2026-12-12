import { ConfigService } from '@nestjs/config';
import { WebhookChannelService } from './webhook-channel.service';

describe('WebhookChannelService', () => {
  it('encrypts and decrypts webhook URLs', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const config = {
      get: jest.fn().mockReturnValue(key),
    } as unknown as ConfigService;
    const service = new WebhookChannelService(config);
    const encrypted = service.encryptWebhookUrl(
      'https://hooks.example.com/test',
    );

    expect(encrypted).not.toContain('hooks.example.com');
    expect(service.decryptWebhookUrl(encrypted)).toBe(
      'https://hooks.example.com/test',
    );
  });

  it('rejects non-HTTPS and private webhook destinations', async () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const config = {
      get: jest.fn().mockReturnValue(key),
    } as unknown as ConfigService;
    const service = new WebhookChannelService(config);

    await expect(
      service.validateWebhookUrl('http://hooks.slack.com/hook', 'SLACK'),
    ).rejects.toThrow('Webhook URL must use HTTPS.');
    await expect(
      service.validateWebhookUrl('https://127.0.0.1/hook', 'SLACK'),
    ).rejects.toThrow('Webhook destination is not permitted.');
  });

  it.each([
    ['SLACK', 'https://hooks.slack.com/services/T000/B000/XXXX', true],
    ['SLACK', 'https://hooks.slack.com.evil.example/services/x', false],
    ['SLACK', 'https://evilhooks.slack.com.example.net/x', false],
    ['SLACK', 'https://webhook.office.com/webhookb2/x', false],
    ['TEAMS', 'https://contoso.webhook.office.com/webhookb2/x', true],
    ['TEAMS', 'https://outlook.office.com/webhook/x', true],
    ['TEAMS', 'https://prod-12.westeurope.logic.azure.com/workflows/x', true],
    ['TEAMS', 'https://webhook.office.com/x', false],
    ['TEAMS', 'https://webhook.office.com.attacker.io/x', false],
    ['TEAMS', 'https://hooks.slack.com/services/x', false],
  ] as const)('allow-list: %s %s -> %s', async (channel, url, ok) => {
    const { isAllowedWebhookHost } = await import('./webhook-channel.service');
    expect(isAllowedWebhookHost(channel, new URL(url).hostname)).toBe(ok);
  });

  it('rejects non-443 ports and credentials even on an allowed host', async () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const service = new WebhookChannelService({
      get: jest.fn().mockReturnValue(key),
    } as unknown as ConfigService);
    await expect(
      service.validateWebhookUrl('https://hooks.slack.com:8443/x', 'SLACK'),
    ).rejects.toThrow('not permitted');
    await expect(
      service.validateWebhookUrl('https://u:p@hooks.slack.com/x', 'SLACK'),
    ).rejects.toThrow('credentials');
    await expect(
      service.validateWebhookUrl('https://example.com/x', 'TEAMS'),
    ).rejects.toThrow('Microsoft Teams webhook URL');
  });

  describe('delivery confirmation (a bare 2xx is not proof of delivery)', () => {
    const slack = 'hooks.slack.com';
    const legacy = 'contoso.webhook.office.com';
    const flow = 'prod-12.westeurope.logic.azure.com';
    it.each([
      ['SLACK', slack, 200, 'ok', true],
      ['SLACK', slack, 200, '', false],
      ['SLACK', slack, 404, 'no_service', false],
      ['SLACK', slack, 200, 'invalid_payload', false],
      ['TEAMS', legacy, 200, '1', true],
      ['TEAMS', legacy, 200, '', false],
      ['TEAMS', legacy, 400, 'Webhook message delivery failed', false],
      ['TEAMS', flow, 202, '', true],
      ['TEAMS', flow, 200, '', true],
      ['TEAMS', flow, 500, '', false],
    ] as const)(
      '%s %s HTTP %i %j -> %s',
      async (channel, host, status, body, ok) => {
        const { isConfirmedWebhookDelivery } =
          await import('./webhook-channel.service');
        expect(isConfirmedWebhookDelivery(channel, host, status, body)).toBe(
          ok,
        );
      },
    );
  });

  it.each([
    [400, true],
    [401, true],
    [403, true],
    [404, true],
    [410, true],
    [408, false],
    [429, false],
    [500, false],
    [503, false],
  ])('HTTP %i is permanent=%s', async (status, permanent) => {
    const { isPermanentHttpFailure } =
      await import('./webhook-channel.service');
    expect(isPermanentHttpFailure(status)).toBe(permanent);
  });
});
