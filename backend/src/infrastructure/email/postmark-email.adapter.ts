import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EmailProvider,
  SendEmailInput,
  SendEmailResult,
} from './email-provider.interface';

@Injectable()
export class PostmarkEmailAdapter implements EmailProvider {
  private readonly logger = new Logger(PostmarkEmailAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    const serverToken = this.configService
      .get<string>('POSTMARK_SERVER_TOKEN', '')
      .trim();
    if (!serverToken) {
      return {
        providerMessageId: 'postmark-not-configured',
        accepted: false,
        status: 'NOT_CONFIGURED',
      };
    }

    const from = this.configService
      .get<string>('SMTP_FROM', 'no-reply@emailhealth.local')
      .trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-postmark-server-token': serverToken,
        },
        body: JSON.stringify({
          From: from,
          To: input.to,
          Subject: input.subject,
          TextBody: input.textBody,
          HtmlBody: input.htmlBody,
          ...(input.replyTo ? { ReplyTo: input.replyTo } : {}),
          MessageStream: 'outbound',
        }),
        signal: controller.signal,
      });
      const payload = (await response.json()) as {
        ErrorCode?: number;
        Message?: string;
        MessageID?: string;
      };
      if (!response.ok || payload.ErrorCode) {
        this.logger.error(
          `Postmark delivery failed (recipientDomain=${input.to.split('@')[1] ?? 'unknown'}, correlationId=${input.correlationId ?? 'none'}, error=${payload.ErrorCode ?? 'HTTP'}): ${payload.Message ?? 'Unknown error'}`,
        );
        return {
          providerMessageId: 'postmark-failed',
          accepted: false,
          status: 'FAILED',
        };
      }
      this.logger.log(
        `Email dispatched via Postmark (recipientDomain=${input.to.split('@')[1] ?? 'unknown'}, correlationId=${input.correlationId ?? 'none'}, messageId=${payload.MessageID ?? 'unknown'})`,
      );
      return {
        providerMessageId: payload.MessageID ?? 'postmark',
        accepted: true,
        status: 'SENT',
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Postmark delivery failed (recipientDomain=${input.to.split('@')[1] ?? 'unknown'}, correlationId=${input.correlationId ?? 'none'}): ${reason}`,
      );
      return {
        providerMessageId: 'postmark-failed',
        accepted: false,
        status: 'FAILED',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
