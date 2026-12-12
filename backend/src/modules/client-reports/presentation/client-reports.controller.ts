import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  PublicBrandedReport,
  REPORT_LINK_MAX_DAYS,
  ReportLinksService,
} from '../application/report-links.service';

export class CreateReportLinkDto {
  @ApiPropertyOptional({ minimum: 1, maximum: REPORT_LINK_MAX_DAYS })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(REPORT_LINK_MAX_DAYS)
  expiresInDays?: number;
}

@ApiTags('report-links')
@Controller('domains/:domainId/report-links')
@UseGuards(AuthGuard, CsrfGuard)
export class DomainReportLinksController {
  constructor(private readonly links: ReportLinksService) {}

  @Get()
  @ApiOperation({ summary: 'List white-label report links for a domain' })
  list(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.links.list(ctx.userId, domainId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a public branded read-only report link' })
  create(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CreateReportLinkDto,
  ) {
    return this.links.create(ctx.userId, domainId, dto.expiresInDays);
  }

  @Delete(':linkId')
  @ApiOperation({ summary: 'Revoke a report link' })
  revoke(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('linkId', new ParseUUIDPipe()) linkId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.links.revoke(ctx.userId, domainId, linkId);
  }
}

@ApiTags('public-reports')
@Controller('public/reports')
export class PublicReportsController {
  constructor(
    private readonly links: ReportLinksService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get(':token')
  @ApiOperation({ summary: 'View a branded report through a revocable link' })
  async get(
    @Param('token') token: string,
    @Req() req: Request,
  ): Promise<PublicBrandedReport> {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await this.rateLimit.consume(
      `ratelimit:branded_report:${ip}`,
      60,
      60,
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many requests. Please wait a moment and try again.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.links.getPublic(token);
  }
}
