import { createHash } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { FixPlanService } from './fix-plan.service';
import { renderFixEmail, sanitizeInline } from './fix-email.renderer';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export interface EmailFixesResult {
  status: 'SENT' | 'DEV_NOOP';
  recipient: string;
  replyTo: string;
  stepCount: number;
}

/**
 * Emails a scan's fix plan (exact DNS values) to a developer. Sent by the
 * platform on behalf of the signed-in owner: Reply-To is the owner so the
 * developer's reply reaches them directly. Authenticated, owner-only and rate
 * limited so it cannot be used as a general mail relay.
 */
@Injectable()
export class FixEmailService {
  private readonly logger = new Logger(FixEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fixPlanService: FixPlanService,
    private readonly rateLimit: RateLimitService,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
  ) {}

  async emailFixes(input: {
    scanId: string;
    userId: string;
    developerEmail: string;
    note?: string | null;
  }): Promise<EmailFixesResult> {
    const developerEmail = input.developerEmail.trim().toLowerCase();

    // Ownership first: throws 404/403 for scans the user does not own.
    const plan = await this.fixPlanService.createOrGetFixPlan(
      input.scanId,
      input.userId,
    );
    if (plan.steps.length === 0) {
      throw new NotFoundException('This scan has no fixes to send.');
    }
    const user = await this.prisma.users.findUnique({
      where: { id: input.userId },
      select: { email: true, name: true },
    });
    if (!user) {
      throw new NotFoundException('User not found.');
    }

    await this.enforceLimits(input.userId, developerEmail);

    const rendered = renderFixEmail({
      domain: plan.domain,
      senderName: user.name ? sanitizeInline(user.name, 80) : null,
      senderEmail: user.email,
      note: input.note?.trim() ? input.note.trim().slice(0, 1000) : null,
      dnsHost: plan.dnsHost,
      steps: plan.steps.map((s) => ({
        stepOrder: s.stepOrder,
        title: s.title,
        location: s.location,
        timing: s.timing,
        recordType: s.recordType,
        host: s.host,
        currentValue: s.currentValue,
        recommendedValue: s.recommendedValue,
        ttl: s.ttl,
        copyValue: s.copyValue,
        recordText: s.recordText,
        instructions: s.instructions,
      })),
    });

    const correlationId = `fix-email:${input.scanId}`;
    const result = await this.email.sendEmail({
      to: developerEmail,
      subject: rendered.subject,
      textBody: rendered.textBody,
      htmlBody: rendered.htmlBody,
      replyTo: user.email,
      correlationId,
    });

    if (!result.accepted) {
      this.logger.warn(
        `Fix email not delivered (scanId=${input.scanId}, status=${result.status ?? 'unknown'})`,
      );
      throw new ServiceUnavailableException(
        result.status === 'NOT_CONFIGURED'
          ? 'Email delivery is not configured on this server, so the fixes could not be sent.'
          : 'The email could not be delivered right now. Please try again shortly.',
      );
    }

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: input.userId,
        action: 'fix_plan.emailed_to_developer',
        entity_type: 'scan',
        entity_id: input.scanId,
        // Recipient domain only: the address itself is not stored.
        after: {
          recipientDomain: developerEmail.split('@')[1],
          stepCount: plan.steps.length,
        },
      }),
    });

    return {
      status: result.providerMessageId.startsWith('noop-')
        ? 'DEV_NOOP'
        : 'SENT',
      recipient: developerEmail,
      replyTo: user.email,
      stepCount: plan.steps.length,
    };
  }

  private async enforceLimits(
    userId: string,
    developerEmail: string,
  ): Promise<void> {
    const perUser = await this.rateLimit.consume(
      `ratelimit:fix_email:user:${userId}`,
      10,
      3600,
    );
    const recipientHash = createHash('sha256')
      .update(developerEmail)
      .digest('hex')
      .slice(0, 24);
    const perRecipient = await this.rateLimit.consume(
      `ratelimit:fix_email:recipient:${userId}:${recipientHash}`,
      3,
      86_400,
    );
    let blocked = perUser.allowed ? null : perUser;
    if (!blocked && !perRecipient.allowed) {
      blocked = perRecipient;
    }
    if (blocked) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message:
            'You have sent too many emails recently. Please wait before sending more.',
          retryAfterSeconds: blocked.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
