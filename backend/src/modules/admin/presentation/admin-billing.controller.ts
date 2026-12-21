import {
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import { buildAuditContext } from '../application/admin-audit';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  PlatformRoleGuard,
  RequirePlatformRole,
} from '../../auth/presentation/guards/platform-role.guard';
import { AdminBillingService } from '../application/admin-billing.service';
import {
  AdminOrdersQueryDto,
  AdminPaymentsQueryDto,
  AdminSubscriptionsQueryDto,
  AdminWebhookEventsQueryDto,
} from './dto/admin-billing.dto';

/** Platform-wide billing visibility (read-only) plus webhook reconciliation replay. ADMIN only. */
@ApiTags('admin')
@Controller('admin/billing')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class AdminBillingController {
  constructor(
    private readonly billing: AdminBillingService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'Subscription, order and payment totals (ADMIN)' })
  overview() {
    return this.billing.overview();
  }

  @Get('subscriptions')
  @ApiOperation({ summary: 'List Protect subscriptions (ADMIN, read-only)' })
  subscriptions(@Query() q: AdminSubscriptionsQueryDto) {
    return this.billing.listSubscriptions(q.page, q.limit, q.status, q.search);
  }

  @Get('payments')
  @ApiOperation({ summary: 'List payments (ADMIN, read-only)' })
  payments(@Query() q: AdminPaymentsQueryDto) {
    return this.billing.listPayments(q.page, q.limit, q.status, q.search);
  }

  @Get('orders')
  @ApiOperation({ summary: 'List Done for You orders (ADMIN, read-only)' })
  orders(@Query() q: AdminOrdersQueryDto) {
    return this.billing.listOrders(q.page, q.limit, q.status, q.search);
  }

  @Get('webhook-events')
  @ApiOperation({
    summary:
      'Stripe webhook events needing or having had reconciliation (ADMIN)',
  })
  webhookEvents(@Query() q: AdminWebhookEventsQueryDto) {
    return this.billing.listWebhookEvents(
      q.page,
      q.limit,
      q.reconciliationStatus,
    );
  }

  @Post('webhook-events/:eventId/replay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Replay a NEEDS_REVIEW webhook event after fixing its cause (ADMIN, audited)',
  })
  async replayWebhookEvent(
    @Param('eventId', new ParseUUIDPipe()) eventId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    if (this.rateLimit) {
      const rate = await this.rateLimit.consume(
        `ratelimit:admin:replay_webhook:${ctx.userId}`,
        30,
        3600,
      );
      if (!rate.allowed) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: 'Too many admin write requests. Please try again later.',
            retryAfterSeconds: rate.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    return this.billing.replayWebhookEvent(
      eventId,
      ctx.userId,
      buildAuditContext(req, this.config),
    );
  }
}
