import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMAIL_PROVIDER, EmailProvider } from './email-provider.interface';
import { NoopEmailAdapter } from './noop-email.adapter';
import { SmtpEmailAdapter } from './smtp-email.adapter';
import { UnconfiguredEmailAdapter } from './unconfigured-email.adapter';
import { PostmarkEmailAdapter } from './postmark-email.adapter';

@Global()
@Module({
  providers: [
    {
      provide: EMAIL_PROVIDER,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): EmailProvider => {
        const emailProvider = configService
          .get<string>('EMAIL_PROVIDER', '')
          .trim()
          .toLowerCase();
        if (emailProvider === 'postmark') {
          return new PostmarkEmailAdapter(configService);
        }
        const smtpHost = configService.get<string>('SMTP_HOST', '').trim();
        if (smtpHost.length > 0) {
          return new SmtpEmailAdapter(configService);
        }

        const nodeEnv = configService.get<string>('NODE_ENV', 'development');
        if (nodeEnv === 'production') {
          return new UnconfiguredEmailAdapter();
        }

        return new NoopEmailAdapter();
      },
    },
  ],
  exports: [EMAIL_PROVIDER],
})
export class EmailModule {}
