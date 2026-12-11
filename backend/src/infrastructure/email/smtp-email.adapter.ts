import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import {
  EmailProvider,
  SendEmailInput,
  SendEmailResult,
} from './email-provider.interface';

@Injectable()
export class SmtpEmailAdapter implements EmailProvider {
  private readonly logger = new Logger(SmtpEmailAdapter.name);
  private readonly transporter: nodemailer.Transporter;
  private readonly fromAddress: string;

  constructor(private readonly configService: ConfigService) {
    const host = this.configService.get<string>('SMTP_HOST', '').trim();
    const rawPort = this.configService.get<number | string>('SMTP_PORT', 587);
    const port = Number(rawPort) || 587;
    const rawSecure = this.configService.get<boolean | string>(
      'SMTP_SECURE',
      false,
    );
    const secure =
      rawSecure === true || String(rawSecure).trim().toLowerCase() === 'true';
    const user = this.configService.get<string>('SMTP_USER')?.trim();
    const pass = this.configService.get<string>('SMTP_PASS')?.trim();
    this.fromAddress = this.configService
      .get<string>('SMTP_FROM', 'no-reply@emailhealth.local')
      .trim();

    SmtpEmailAdapter.assertTestSafe(
      this.configService.get<string>('NODE_ENV', ''),
      host,
      this.configService.get<string>('ALLOW_EXTERNAL_SMTP_IN_TESTS', ''),
    );

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 10_000,
    });
  }

  /**
   * Automated tests (NODE_ENV=test) must never reach a real relay: a developer
   * .env that points at Brevo would otherwise send real mail from a test run.
   * Only loopback hosts are allowed unless ALLOW_EXTERNAL_SMTP_IN_TESTS=true.
   */
  static assertTestSafe(nodeEnv: string, host: string, override: string): void {
    if (nodeEnv !== 'test' || override.trim().toLowerCase() === 'true') return;
    const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;
    if (!loopback.test(host.trim())) {
      throw new Error(
        'Refusing to use a non-loopback SMTP host while NODE_ENV=test. Point SMTP_HOST at the local sink (127.0.0.1:2525) or set ALLOW_EXTERNAL_SMTP_IN_TESTS=true deliberately.',
      );
    }
  }

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    const recipientDomain = input.to.includes('@')
      ? input.to.split('@')[1]
      : 'unknown';

    try {
      const info = await this.transporter.sendMail({
        from: this.fromAddress,
        to: input.to,
        subject: input.subject,
        text: input.textBody,
        html: input.htmlBody,
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      });

      this.logger.log(
        `Email dispatched via SmtpEmailAdapter (recipientDomain=${recipientDomain}, correlationId=${input.correlationId ?? 'none'}, messageId=${info.messageId})`,
      );

      return {
        providerMessageId: info.messageId,
        accepted: true,
        status: 'SENT',
      };
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : 'SMTP delivery failed';
      this.logger.error(
        `SMTP delivery failed (recipientDomain=${recipientDomain}, correlationId=${input.correlationId ?? 'none'}): ${reason}`,
      );
      return {
        providerMessageId: 'smtp-failed',
        accepted: false,
        status: 'FAILED',
      };
    }
  }
}
