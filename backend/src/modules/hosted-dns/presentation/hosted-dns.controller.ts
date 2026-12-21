import {
  Body,
  CanActivate,
  Injectable,
  NotFoundException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import { ConfigService } from '@nestjs/config';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { HostedConnectionService } from '../application/hosted-connection.service';
import {
  DMARC_POLICIES,
  DmarcPolicy,
  HostedDnsService,
} from '../application/hosted-dns.service';
import { SPF_SERVICES } from '../domain/spf-builder';

export class UpsertHostedDmarcDto {
  @ApiProperty({ enum: DMARC_POLICIES })
  @IsIn([...DMARC_POLICIES])
  policy!: DmarcPolicy;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  rua?: string;
}

export class UpsertHostedSpfDto {
  @ApiProperty({
    type: [String],
    description: `One of: ${Object.keys(SPF_SERVICES).join(', ')}`,
  })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  services!: string[];

  @ApiProperty({ type: [String], example: ['203.0.113.0/24'] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  ipRanges!: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('all', { each: true })
  linkedRecordIds?: string[];
}

/**
 * Scope decision (audit P1-4): hosted DNS is outside the Free/Protect launch
 * scope, so every route fails closed (404) unless HOSTED_DNS_ENABLED=true.
 */
@Injectable()
export class HostedDnsEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    const raw: unknown = this.config.get('HOSTED_DNS_ENABLED', false);
    if (raw !== true && raw !== 'true') {
      throw new NotFoundException('Hosted DNS is not enabled.');
    }
    return true;
  }
}

@ApiTags('hosted-dns')
@Controller('domains/:domainId/hosted-dns')
@UseGuards(HostedDnsEnabledGuard, AuthGuard, CsrfGuard)
export class HostedDnsController {
  constructor(
    private readonly hosted: HostedDnsService,
    private readonly connection: HostedConnectionService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List hosted DMARC/SPF records and setup instructions',
  })
  list(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.hosted.list(ctx.userId, domainId);
  }

  @Get('services')
  @ApiOperation({ summary: 'Sending services available for hosted SPF' })
  services() {
    return Object.entries(SPF_SERVICES).map(([key, v]) => ({
      key,
      label: v.label,
    }));
  }

  @Put('dmarc')
  @ApiOperation({ summary: 'Create/update the hosted DMARC record' })
  putDmarc(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpsertHostedDmarcDto,
  ) {
    return this.hosted.upsertDmarc(ctx.userId, domainId, dto);
  }

  @Put('spf')
  @ApiOperation({ summary: 'Create/update the hosted SPF record' })
  putSpf(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpsertHostedSpfDto,
  ) {
    return this.hosted.upsertSpf(ctx.userId, domainId, {
      services: dto.services,
      ipRanges: dto.ipRanges,
      linkedRecordIds: dto.linkedRecordIds ?? [],
    });
  }

  @Post(':kind/check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check right now whether DNS points at the hosted record',
  })
  check(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('kind', new ParseEnumPipe({ DMARC: 'DMARC', SPF: 'SPF' }))
    kind: 'DMARC' | 'SPF',
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.connection.checkNow(ctx.userId, domainId, kind);
  }

  @Delete(':kind')
  @ApiOperation({ summary: 'Stop serving a hosted record' })
  disable(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('kind', new ParseEnumPipe({ DMARC: 'DMARC', SPF: 'SPF' }))
    kind: 'DMARC' | 'SPF',
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.hosted.disable(ctx.userId, domainId, kind);
  }
}
