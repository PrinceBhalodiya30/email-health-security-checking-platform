import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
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
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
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

@ApiTags('hosted-dns')
@Controller('domains/:domainId/hosted-dns')
@UseGuards(AuthGuard, CsrfGuard)
export class HostedDnsController {
  constructor(private readonly hosted: HostedDnsService) {}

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
