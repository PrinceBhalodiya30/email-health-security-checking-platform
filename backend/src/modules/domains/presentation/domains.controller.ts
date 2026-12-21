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
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { InvalidDomainError } from '../../../common/domain/domain-validator.service';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { DomainVerificationService } from '../application/domain-verification.service';
import { DomainsService } from '../application/domains.service';
import { AddDomainDto, UpdateDomainMetadataDto } from './dto/domains.dto';

@ApiTags('domains')
@Controller('domains')
@UseGuards(AuthGuard, CsrfGuard)
export class DomainsController {
  constructor(
    private readonly domainsService: DomainsService,
    private readonly verificationService: DomainVerificationService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Explicitly add a domain to the current user' })
  async addDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: AddDomainDto,
  ) {
    try {
      return await this.domainsService.addDomain({
        userId: ctx.userId,
        rawDomain: dto.domain,
        dnsProvider: dto.dnsProvider,
        mailProvider: dto.mailProvider,
      });
    } catch (error) {
      if (error instanceof InvalidDomainError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  @Get()
  @ApiOperation({ summary: 'List managed domains for the current user' })
  async listDomains(
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: PaginationQueryDto,
  ) {
    return this.domainsService.listDomains(ctx.userId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get(':domainId')
  @ApiOperation({ summary: 'Get managed domain details and recent scans' })
  async getDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.domainsService.getDomain(domainId, ctx.userId);
  }

  @Patch(':domainId')
  @ApiOperation({ summary: 'Update display metadata for a managed domain' })
  async updateDomain(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateDomainMetadataDto,
  ) {
    return this.domainsService.updateDomainMetadata(domainId, ctx.userId, dto);
  }

  @Delete(':domainId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a managed domain' })
  async removeDomain(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.domainsService.removeDomain(domainId, ctx.userId);
  }

  @Get(':domainId/verification')
  @ApiOperation({ summary: 'Get domain DNS TXT ownership verification status' })
  async getVerificationStatus(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.verificationService.getVerificationStatus(domainId, ctx.userId);
  }

  @Get(':domainId/verification/dns-guidance')
  @ApiOperation({
    summary:
      'Provider-specific steps for publishing the ownership record (read-only)',
  })
  async getDnsGuidance(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query('provider') provider?: string,
  ) {
    return this.verificationService.getDnsGuidance(
      domainId,
      ctx.userId,
      provider,
    );
  }

  @Post(':domainId/verify/challenge')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Generate a DNS TXT ownership verification challenge',
  })
  async issueVerificationChallenge(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.verificationService.issueChallenge(domainId, ctx.userId);
  }

  @Post(':domainId/verification/regenerate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Revoke active challenges and generate a fresh DNS TXT verification token',
  })
  async regenerateVerificationChallenge(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.verificationService.regenerateChallenge(domainId, ctx.userId);
  }

  @Post(':domainId/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify domain ownership via live DNS TXT lookup' })
  async verifyDomainOwnership(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    return this.verificationService.verifyOwnership(
      domainId,
      ctx.userId,
      clientIp,
    );
  }

  @Post(':domainId/monitoring/preflight')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ownership gate check required before enabling monitoring',
  })
  async monitoringPreflight(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.domainsService.checkMonitoringEligibility(domainId, ctx.userId);
  }
}
