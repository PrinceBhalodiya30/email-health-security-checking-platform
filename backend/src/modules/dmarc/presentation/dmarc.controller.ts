import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { DmarcService } from '../application/dmarc.service';

export class IngestDmarcReportDto {
  @IsString()
  contentBase64!: string;

  @IsOptional()
  @IsBoolean()
  isGzip?: boolean;

  @IsOptional()
  @IsString()
  filename?: string;
}

const DMARC_SOURCE_CLASSIFICATIONS = [
  'KNOWN_LEGITIMATE',
  'NEW_SOURCE',
  'AUTHENTICATION_FAILURE',
  'SUSPICIOUS_SOURCE',
  'UNCLASSIFIED',
] as const;

export class UpdateDmarcSourceClassificationDto {
  @IsIn(DMARC_SOURCE_CLASSIFICATIONS)
  classification!: (typeof DMARC_SOURCE_CLASSIFICATIONS)[number];
}

@ApiTags('dmarc')
@Controller('domains/:domainId/dmarc')
@UseGuards(AuthGuard, CsrfGuard)
export class DmarcController {
  constructor(private readonly dmarcService: DmarcService) {}

  @Get('setup')
  @ApiOperation({ summary: 'Get DMARC aggregate reporting address setup' })
  async getSetup(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.dmarcService.getSetup(ctx.userId, domainId);
  }

  @Post('setup/rotate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate DMARC aggregate reporting address token' })
  async rotateSetup(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.rotateReportingAddress(domainId, ctx.userId);
  }

  @Post('ingest')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Ingest a DMARC aggregate XML/gzip/zip report for a verified domain',
  })
  async ingestReport(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: IngestDmarcReportDto,
  ) {
    let buffer: Buffer;
    try {
      buffer = Buffer.from(dto.contentBase64, 'base64');
    } catch {
      throw new BadRequestException('Invalid base64 payload.');
    }

    return this.dmarcService.ingestReport({
      domainId,
      userId: ctx.userId,
      payload: buffer,
      isGzip: Boolean(dto.isGzip),
      filenameOrMime: dto.filename,
    });
  }

  @Get('reports')
  @ApiOperation({ summary: 'List ingested DMARC aggregate reports for domain' })
  async listReports(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.listReports(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('sources')
  @ApiOperation({ summary: 'List classified DMARC sending sources for domain' })
  async listSources(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.listSources(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('summary')
  @ApiOperation({ summary: 'Get DMARC aggregate report statistics for domain' })
  async getSummary(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.getSummary(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Delete('reports/:reportId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete an ingested DMARC aggregate report' })
  async deleteReport(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('reportId', new ParseUUIDPipe()) reportId: string,
  ) {
    return this.dmarcService.deleteReport(ctx.userId, domainId, reportId);
  }

  @Patch('sources/:sourceId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update DMARC sending source classification' })
  async updateSourceClassification(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('sourceId', new ParseUUIDPipe()) sourceId: string,
    @Body() dto: UpdateDmarcSourceClassificationDto,
  ) {
    return this.dmarcService.updateSourceClassification(
      ctx.userId,
      domainId,
      sourceId,
      dto.classification,
    );
  }
}
