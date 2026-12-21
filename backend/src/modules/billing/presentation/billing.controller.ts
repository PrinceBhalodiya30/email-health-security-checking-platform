import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { ProtectCheckoutConfirmationService } from '../application/protect-checkout-confirmation.service';
import { SubscriptionsService } from '../application/subscriptions.service';
import {
  ChangeProtectedQuantityDto,
  ConfirmCheckoutDto,
  PaymentHistoryQueryDto,
  RetryProtectIntentDto,
  StartProtectCheckoutDto,
} from './dto/billing.dto';

@ApiTags('billing')
@Controller('workspaces/:workspaceId/billing')
@UseGuards(AuthGuard, CsrfGuard)
export class BillingController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly checkoutConfirmation: ProtectCheckoutConfirmationService,
  ) {}

  @Get('entitlements')
  @ApiOperation({
    summary:
      'What this workspace may do (any member). Server-derived, never client-supplied.',
  })
  entitlements(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.getEntitlements(ctx.userId, workspaceId);
  }

  @Get()
  @ApiOperation({ summary: 'Billing summary and usage (OWNER or ADMIN)' })
  summary(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.getBillingSummary(ctx.userId, workspaceId);
  }

  @Post('checkout')
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Start a Protect checkout (OWNER). 503 PAYMENT_PROVIDER_NOT_CONFIGURED until a provider is approved.',
  })
  checkout(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Body() dto: StartProtectCheckoutDto,
  ) {
    return this.subscriptions.startCheckout(
      ctx.userId,
      workspaceId,
      dto.quantity,
      dto.domainIds,
    );
  }

  @Post('confirm-checkout')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Confirm a Protect checkout on return from Stripe (OWNER). Reads the session from Stripe and syncs idempotently; returns entitlements.',
  })
  confirmCheckout(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Body() dto: ConfirmCheckoutDto,
  ) {
    return this.checkoutConfirmation.confirm(
      ctx.userId,
      workspaceId,
      dto.sessionId,
    );
  }

  @Get('selected-domains')
  @ApiOperation({
    summary:
      'Domains the owner chose before paying (OWNER or ADMIN). A hint only; never grants protection.',
  })
  selectedDomains(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.getSelectedDomains(ctx.userId, workspaceId);
  }

  @Put('quantity')
  @ApiOperation({ summary: 'Change the protected-domain quantity (OWNER)' })
  quantity(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Body() dto: ChangeProtectedQuantityDto,
  ) {
    return this.subscriptions.changeQuantity(
      ctx.userId,
      workspaceId,
      dto.quantity,
      dto.domainId,
    );
  }

  @Get('protect-intent')
  @ApiOperation({
    summary:
      'The open (or just-activated) request to protect a domain with an extra paid slot (OWNER or ADMIN).',
  })
  protectIntent(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.getActivationIntent(ctx.userId, workspaceId);
  }

  @Post('protect-intents/:intentId/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Browser return after paying for an extra protected domain (OWNER). Re-reads Stripe and activates idempotently.',
  })
  confirmProtectIntent(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('intentId', new ParseUUIDPipe()) intentId: string,
  ) {
    return this.checkoutConfirmation.confirmActivationIntent(
      ctx.userId,
      workspaceId,
      intentId,
    );
  }

  @Post('protect-intents/:intentId/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Cancel an unpaid request to protect a domain after backing out of Stripe (OWNER).',
  })
  cancelProtectIntent(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('intentId', new ParseUUIDPipe()) intentId: string,
  ) {
    return this.checkoutConfirmation.cancelActivationIntent(
      ctx.userId,
      workspaceId,
      intentId,
    );
  }

  @Post('protect-intents/:intentId/retry')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Retry switching on a paid-for domain (OWNER). Never charges again; may pick another domain.',
  })
  retryProtectIntent(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('intentId', new ParseUUIDPipe()) intentId: string,
    @Body() dto: RetryProtectIntentDto,
  ) {
    return this.checkoutConfirmation.retryActivationIntent(
      ctx.userId,
      workspaceId,
      intentId,
      dto.domainId,
    );
  }

  @Post('cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel at the end of the paid period (OWNER)' })
  cancel(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.cancelAtPeriodEnd(ctx.userId, workspaceId);
  }

  @Post('reactivate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Undo a pending cancel-at-period-end (OWNER)',
  })
  reactivate(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.reactivate(ctx.userId, workspaceId);
  }

  @Post('cancel-now')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Cancel the subscription immediately; protection stops now, no refund is issued (OWNER)',
  })
  cancelNow(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.cancelImmediately(ctx.userId, workspaceId);
  }

  @Post('portal')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a Stripe Customer Portal session (OWNER)' })
  portal(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.createPortalSession(ctx.userId, workspaceId);
  }

  @Get('payments')
  @ApiOperation({
    summary: 'Payment and refund history for the workspace (OWNER or ADMIN)',
  })
  payments(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Query() query: PaymentHistoryQueryDto,
  ) {
    return this.subscriptions.listPayments(
      ctx.userId,
      workspaceId,
      query.limit ?? 50,
      query.cursor,
    );
  }

  @Get('invoices')
  @ApiOperation({
    summary: 'Invoice history read from Stripe (OWNER or ADMIN)',
  })
  invoices(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.subscriptions.listInvoices(ctx.userId, workspaceId);
  }
}
