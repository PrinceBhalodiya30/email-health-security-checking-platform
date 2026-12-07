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
import {
  OrgMemberGuard,
  RequireOrgRole,
} from '../../organisations/presentation/guards/org-member.guard';
import { DomainVerificationService } from '../application/domain-verification.service';
import { DomainsService } from '../application/domains.service';
import { AddDomainDto, UpdateDomainMetadataDto } from './dto/domains.dto';

@ApiTags('domains')
@Controller('organisations/:orgId/domains')
@UseGuards(AuthGuard, CsrfGuard, OrgMemberGuard)
export class DomainsController {
  constructor(
    private readonly domainsService: DomainsService,
    private readonly verificationService: DomainVerificationService,
  ) {}

  @Post()
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Explicitly add a domain to an organisation' })
  async addDomain(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: AddDomainDto,
  ) {
    try {
      return await this.domainsService.addDomain({
        organisationId: orgId,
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
  @ApiOperation({ summary: 'List managed domains in an organisation' })
  async listDomains(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.domainsService.listDomains(orgId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get(':domainId')
  @ApiOperation({ summary: 'Get managed domain details and recent scans' })
  async getDomain(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.domainsService.getDomain(domainId, orgId);
  }

  @Patch(':domainId')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @ApiOperation({ summary: 'Update display metadata for a managed domain' })
  async updateDomain(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateDomainMetadataDto,
  ) {
    return this.domainsService.updateDomainMetadata(
      domainId,
      orgId,
      ctx.userId,
      dto,
    );
  }

  @Delete(':domainId')
  @RequireOrgRole('OWNER', 'ADMIN')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a managed domain from an organisation' })
  async removeDomain(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.domainsService.removeDomain(domainId, orgId, ctx.userId);
  }

  @Get(':domainId/verification')
  @ApiOperation({ summary: 'Get domain DNS TXT ownership verification status' })
  async getVerificationStatus(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.verificationService.getVerificationStatus(domainId, orgId);
  }

  @Post(':domainId/verify/challenge')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Generate a DNS TXT ownership verification challenge',
  })
  async issueVerificationChallenge(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.verificationService.issueChallenge(domainId, orgId, ctx.userId);
  }

  @Post(':domainId/verification/regenerate')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Revoke active challenges and generate a fresh DNS TXT verification token',
  })
  async regenerateVerificationChallenge(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.verificationService.regenerateChallenge(
      domainId,
      orgId,
      ctx.userId,
    );
  }

  @Post(':domainId/verify')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify domain ownership via live DNS TXT lookup' })
  async verifyDomainOwnership(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    return this.verificationService.verifyOwnership(
      domainId,
      orgId,
      ctx.userId,
      clientIp,
    );
  }

  @Post(':domainId/monitoring/preflight')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ownership gate check required before enabling monitoring',
  })
  async monitoringPreflight(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.domainsService.checkMonitoringEligibility(domainId, orgId);
  }
}
