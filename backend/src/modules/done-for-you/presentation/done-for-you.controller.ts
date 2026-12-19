import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Optional,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { DoneForYouOrdersService } from '../application/done-for-you-orders.service';
import { DoneForYouHandoverPdfService } from '../application/done-for-you-handover-pdf.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import {
  enforcePdfRateLimit,
  sendPdf,
} from '../../scans/presentation/pdf-response';
import { ConfirmCheckoutDto } from '../../billing/presentation/dto/billing.dto';
import {
  CreateOrderDto,
  JobDetailsDto,
  ListOrdersQueryDto,
} from './dto/done-for-you.dto';

/** Customer-facing Done for You. Purchases are OWNER-only; reading is OWNER/ADMIN. */
@ApiTags('done-for-you')
@Controller('workspaces/:workspaceId/done-for-you')
@UseGuards(AuthGuard, CsrfGuard)
export class DoneForYouController {
  constructor(
    private readonly orders: DoneForYouOrdersService,
    @Optional() private readonly handoverPdf?: DoneForYouHandoverPdfService,
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  @Get('orders')
  @ApiOperation({ summary: 'Done for You orders of the workspace' })
  list(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Query() query: ListOrdersQueryDto,
  ) {
    return this.orders.listOrders(
      ctx.userId,
      workspaceId,
      query.before ? new Date(query.before) : undefined,
    );
  }

  @Post('orders')
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Order Done for You for a verified domain and start Checkout (OWNER)',
  })
  create(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Body() dto: CreateOrderDto,
    @Req() req: Request,
  ) {
    return this.orders.createOrder(ctx.userId, workspaceId, dto.domainId, {
      platforms: dto.platforms,
      otherPlatformName: dto.otherPlatformName ?? null,
      authorisationAccepted: dto.authorisationAccepted,
      ip: req.ip || req.socket.remoteAddress || null,
    });
  }

  @Get('orders/:orderId')
  @ApiOperation({
    summary: 'Order detail, job progress, scans and completion report',
  })
  get(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.orders.getOrder(ctx.userId, workspaceId, orderId);
  }

  @Get('orders/:orderId/handover.pdf')
  @ApiOperation({
    summary: 'Download the handover report for a completed job as a PDF',
  })
  async downloadHandover(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!this.handoverPdf) {
      throw new ServiceUnavailableException('PDF reports unavailable.');
    }
    await enforcePdfRateLimit(this.rateLimit, `dfy:${ctx.userId}`);
    // Same OWNER/ADMIN read access and workspace isolation as the order detail.
    const order = await this.orders.getOrder(ctx.userId, workspaceId, orderId);
    if (!order.completionReport) {
      throw new ConflictException(
        'The handover report is available once the job is completed.',
      );
    }
    const buffer = await this.handoverPdf.render(order.completionReport);
    return sendPdf(
      res,
      buffer,
      this.handoverPdf.buildFileName(order.completionReport.domain),
    );
  }

  @Post('orders/:orderId/checkout')
  @HttpCode(201)
  @ApiOperation({ summary: 'New Checkout Session for an unpaid order (OWNER)' })
  checkout(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.orders.resumeCheckout(ctx.userId, workspaceId, orderId);
  }

  @Post('orders/:orderId/confirm-checkout')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Confirm payment on return from Stripe Checkout (OWNER). Reads the session from Stripe; idempotent.',
  })
  confirmCheckout(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ConfirmCheckoutDto,
  ) {
    return this.orders.confirmCheckout(
      ctx.userId,
      workspaceId,
      orderId,
      dto.sessionId,
    );
  }

  @Post('orders/:orderId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an unpaid order (OWNER)' })
  cancel(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.orders.cancelPending(ctx.userId, workspaceId, orderId);
  }

  @Patch('orders/:orderId/job')
  @ApiOperation({ summary: 'Hand-over details for the team (OWNER)' })
  details(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: JobDetailsDto,
  ) {
    return this.orders.updateJobDetails(ctx.userId, workspaceId, orderId, dto);
  }

  @Post('orders/:orderId/approve-fixes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Customer approves the agreed fixes (OWNER)' })
  approveFixes(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: Request,
  ) {
    return this.orders.approveAgreedFixes(ctx.userId, workspaceId, orderId, {
      ip: req.ip || req.socket.remoteAddress || null,
      userAgent: req.get('user-agent') ?? null,
    });
  }
}
