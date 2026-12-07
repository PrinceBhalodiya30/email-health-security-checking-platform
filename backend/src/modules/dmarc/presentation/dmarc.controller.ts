import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  OrgMemberGuard,
  RequireOrgRole,
} from '../../organisations/presentation/guards/org-member.guard';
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

@ApiTags('dmarc')
@Controller('organisations/:orgId/domains/:domainId/dmarc')
@UseGuards(AuthGuard, CsrfGuard, OrgMemberGuard)
export class DmarcController {
  constructor(private readonly dmarcService: DmarcService) {}

  @Get('setup')
  @ApiOperation({ summary: 'Get DMARC aggregate reporting address setup' })
  async getSetup(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.dmarcService.getSetup(orgId, domainId);
  }

  @Post('setup/rotate')
  @RequireOrgRole('OWNER', 'ADMIN')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate DMARC aggregate reporting address token' })
  async rotateSetup(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.dmarcService.rotateReportingAddress(
      orgId,
      domainId,
      ctx.userId,
    );
  }

  @Post('ingest')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Ingest a DMARC aggregate XML/gzip/zip report for a verified domain',
  })
  async ingestReport(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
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
      organisationId: orgId,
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
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.listReports(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('sources')
  @ApiOperation({ summary: 'List classified DMARC sending sources for domain' })
  async listSources(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.listSources(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('summary')
  @ApiOperation({ summary: 'Get DMARC aggregate report statistics for domain' })
  async getSummary(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.dmarcService.getSummary(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }
}
