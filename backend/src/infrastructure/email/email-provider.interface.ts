export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

export interface SendEmailInput {
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  /** Where replies should go (for example the user who asked us to send on their behalf). */
  replyTo?: string;
  correlationId?: string;
  /**
   * Stable key for one logical send (e.g. `notify-<logId>`). Adapters that support provider-side
   * idempotency may use it; adapters that do not must ignore it.
   */
  idempotencyKey?: string;
}

export type EmailDeliveryStatus =
  'SENT' | 'DEV_NOOP' | 'NOT_CONFIGURED' | 'FAILED';

export interface SendEmailResult {
  providerMessageId: string;
  accepted: boolean;
  status?: EmailDeliveryStatus;
}

export interface EmailProvider {
  sendEmail(input: SendEmailInput): Promise<SendEmailResult>;
}
