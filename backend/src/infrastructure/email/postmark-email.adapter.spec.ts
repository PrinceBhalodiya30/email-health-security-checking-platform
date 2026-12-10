import { ConfigService } from '@nestjs/config';
import { PostmarkEmailAdapter } from './postmark-email.adapter';

describe('PostmarkEmailAdapter', () => {
  it('returns NOT_CONFIGURED instead of fake success', async () => {
    const adapter = new PostmarkEmailAdapter(
      new ConfigService({ POSTMARK_SERVER_TOKEN: '' }),
    );
    await expect(
      adapter.sendEmail({
        to: 'user@example.com',
        subject: 'Test',
        textBody: 'Body',
      }),
    ).resolves.toEqual({
      providerMessageId: 'postmark-not-configured',
      accepted: false,
      status: 'NOT_CONFIGURED',
    });
  });
});
