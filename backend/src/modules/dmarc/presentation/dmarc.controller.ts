import {
  BadRequestException,
  Body,
  Controller,
  Get,
  UnauthorizedException,
  HttpCode,
  Param,
  ParseUUIDPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Headers,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  DmarcService,
  PostmarkInboundPayload,
  UploadedReportFile,
} from '../application/dmarc.service';
import {
  EmailTestingService,
  isEmailTestInboundPayload,
} from '../../email-testing/application/email-testing.service';
import { PostmarkEmailTestInboundDto } from '../../email-testing/presentation/dto/email-testing.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PostmarkInboundDto, UpdateSenderDecisionDto } from './dto/dmarc.dto';
import { DmarcInboundRateLimitGuard } from './inbound-rate-limit.guard';

@ApiTags('dmarc')
@Controller('domains/:domainId/dmarc')
@UseGuards(AuthGuard, CsrfGuard)
export class DmarcController {
  constructor(private readonly dmarcService: DmarcService) {}

  @Get('reporting-address')
  @ApiOperation({ summary: 'Get or create the domain DMARC reporting address' })
  getReportingAddress(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.getReportingAddress(domainId, ctx.userId, false);
  }

  @Post('reports/upload')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload an aggregate DMARC report for processing' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async uploadReport(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @UploadedFile() file: UploadedReportFile | undefined,
  ) {
    if (!file) throw new BadRequestException('A report file is required.');
    return this.dmarcService.uploadReport(domainId, ctx.userId, file);
  }

  @Get('imports')
  @ApiOperation({ summary: 'View aggregate report import status' })
  listImports(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.listImports(domainId, ctx.userId);
  }

  @Get('reports')
  @ApiOperation({ summary: 'List parsed aggregate DMARC reports' })
  listReports(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.listReports(domainId, ctx.userId);
  }

  @Get('senders')
  @ApiOperation({ summary: 'List identified and unknown DMARC senders' })
  listSenders(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.listSenders(domainId, ctx.userId);
  }

  @Patch('senders/:senderId/status')
  @ApiOperation({ summary: 'Approve, block, ignore or reset a DMARC sender' })
  updateSenderDecision(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('senderId', new ParseUUIDPipe()) senderId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateSenderDecisionDto,
  ) {
    return this.dmarcService.updateSenderDecision(
      domainId,
      senderId,
      ctx.userId,
      dto.status,
      dto.reason,
    );
  }

  @Get('readiness')
  @ApiOperation({ summary: 'Get ready-to-enforce DMARC guidance' })
  getReadiness(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.getReadiness(domainId, ctx.userId);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Domain-level DMARC pass statistics' })
  getStats(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query('days', new ParseIntPipe({ optional: true })) days?: number,
  ) {
    return this.dmarcService.getStats(domainId, ctx.userId, days);
  }

  @Get('timeseries')
  @ApiOperation({ summary: 'Daily DMARC volume and pass-rate time series' })
  getTimeSeries(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query('days', new ParseIntPipe({ optional: true })) days?: number,
  ) {
    return this.dmarcService.getTimeSeries(domainId, ctx.userId, days);
  }

  @Get('analytics')
  @ApiOperation({
    summary:
      'DMARC analytics for charts: daily pass/fail, failing sources and unknown senders (days = 7, 30 or 90)',
  })
  getAnalytics(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query('days', new ParseIntPipe({ optional: true })) days?: number,
  ) {
    return this.dmarcService.getAnalytics(domainId, ctx.userId, days);
  }

  @Get('setup')
  @ApiOperation({ summary: 'Generate an updated DMARC TXT rua setup record' })
  getSetup(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query('provider') provider?: string,
  ) {
    return this.dmarcService.getSetupHelper(domainId, ctx.userId, provider);
  }

  @Get('status')
  @ApiOperation({
    summary:
      'Live check: is DMARC published, is our reporting address included, have reports arrived',
  })
  getLiveStatus(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.getLiveStatus(domainId, ctx.userId);
  }
}

@ApiTags('dmarc-inbound')
@Controller('dmarc-inbound')
@UseGuards(DmarcInboundRateLimitGuard)
export class DmarcInboundController {
  constructor(
    private readonly dmarcService: DmarcService,
    @Optional()
    private readonly emailTesting?: EmailTestingService,
  ) {}

  @Post('email')
  @HttpCode(202)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Receive a raw MIME message from the Cloudflare Email Worker (shared-secret authenticated)',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  async receiveEmail(
    @Headers('x-domainpulse-inbound-secret') secret: string | undefined,
    @Headers('x-domainpulse-envelope-to') recipient: string | undefined,
    @UploadedFile() file: UploadedReportFile | undefined,
  ) {
    if (!secret) {
      throw new BadRequestException('Inbound webhook secret is required.');
    }
    if (!recipient) {
      throw new BadRequestException('Envelope recipient is required.');
    }
    if (!file) throw new BadRequestException('A raw message is required.');
    return this.dmarcService.uploadInboundEmail(secret, recipient, file);
  }

  @Post('postmark')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Postmark inbound webhook (HTTP Basic auth; password = shared secret)',
  })
  async receivePostmark(
    @Headers('authorization') authorization: string | undefined,
    // Declared as a plain object so the global pipe (forbidNonWhitelisted)
    // does not reject Postmark's many extra fields; validated just below.
    @Body() body: Record<string, unknown>,
  ) {
    const secret = this.extractBasicPassword(authorization);
    if (!secret) {
      throw new UnauthorizedException('Inbound webhook credentials required.');
    }
    if (this.emailTesting && isEmailTestInboundPayload(body)) {
      const testDto = plainToInstance(PostmarkEmailTestInboundDto, body);
      const testErrors = await validate(testDto, {
        whitelist: true,
        forbidNonWhitelisted: false,
        forbidUnknownValues: true,
      });
      if (testErrors.length > 0) {
        throw new BadRequestException(
          `Invalid inbound payload: ${testErrors.map((e) => e.property).join(', ')}`,
        );
      }
      return this.emailTesting.ingestPostmarkInbound(
        testDto,
        authorization,
        undefined,
      );
    }
    const payload = await this.parsePostmarkPayload(body);
    return this.dmarcService.uploadPostmarkInbound(secret, payload);
  }

  /** Validates the shape (types, sizes, attachment structure); strips unknown fields. */
  private async parsePostmarkPayload(
    body: unknown,
  ): Promise<PostmarkInboundPayload> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid inbound payload.');
    }
    const dto = plainToInstance(PostmarkInboundDto, body);
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: false,
      forbidUnknownValues: true,
    });
    if (errors.length > 0) {
      throw new BadRequestException(
        `Invalid inbound payload: ${errors.map((e) => e.property).join(', ')}`,
      );
    }
    return dto;
  }

  private extractBasicPassword(header: string | undefined): string | null {
    const match = /^Basic\s+(.+)$/i.exec(header ?? '');
    if (!match) return null;
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    return idx >= 0 ? decoded.slice(idx + 1) : null;
  }

  @Post(':domainId')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Receive an authenticated inbound aggregate DMARC report webhook',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async receive(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Headers('x-domainpulse-inbound-secret') secret: string | undefined,
    @UploadedFile() file: UploadedReportFile | undefined,
  ) {
    if (!file) throw new BadRequestException('A report file is required.');
    if (!secret) {
      throw new BadRequestException('Inbound webhook secret is required.');
    }
    return this.dmarcService.uploadInboundReport(domainId, secret, file);
  }
}
