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
      service.validateWebhookUrl('http://example.com/hook'),
    ).rejects.toThrow('Webhook URL must use HTTPS.');
    await expect(
      service.validateWebhookUrl('https://127.0.0.1/hook'),
    ).rejects.toThrow('Webhook destination is not permitted.');
  });
});
