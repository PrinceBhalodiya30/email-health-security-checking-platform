import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/presentation/guards/auth.guard';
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
} from './dto/admin-billing.dto';

/** Platform-wide, read-only billing visibility. ADMIN only; no mutations. */
@ApiTags('admin')
@Controller('admin/billing')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class AdminBillingController {
  constructor(private readonly billing: AdminBillingService) {}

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
}
