import { StrictBoolean } from '../../../../common/dto/strict-boolean.decorator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DFY_MAX_PLATFORMS, DFY_PLATFORMS } from '../../domain/dfy-scope';

export class ListOrdersQueryDto {
  @ApiProperty({
    required: false,
    description:
      'Return orders created before this ISO time (the last item of the previous page).',
  })
  @IsOptional()
  @IsISO8601()
  before?: string;
}

export class CreateOrderDto {
  @ApiProperty()
  @IsUUID()
  domainId!: string;

  @ApiProperty({
    description: 'Sending platforms to set up (up to 2 are included).',
    enum: DFY_PLATFORMS,
    isArray: true,
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one sending platform.' })
  @ArrayMaxSize(DFY_MAX_PLATFORMS, {
    message: `Done for You covers up to ${DFY_MAX_PLATFORMS} sending platforms. Contact us for a fixed quote for more.`,
  })
  @ArrayUnique()
  @IsIn(DFY_PLATFORMS, { each: true })
  platforms!: string[];

  @ApiProperty({
    required: false,
    description: 'Name of the one unlisted platform. Required with OTHER.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  otherPlatformName?: string;

  @ApiProperty({
    description:
      'The customer authorises Sendora to change email authentication DNS records for this domain.',
  })
  @StrictBoolean()
  @Equals(true, {
    message: 'You must authorise DNS changes for this domain before ordering.',
  })
  authorisationAccepted!: boolean;
}

export class JobDetailsDto {
  @ApiProperty({
    required: false,
    description: 'Where DNS is hosted, e.g. Cloudflare',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  dnsHost?: string;

  @ApiProperty({
    required: false,
    description: 'Notes for the team. Never include passwords or API keys.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  customerNotes?: string;
}

export const JOB_STATUSES = [
  'QUEUED',
  'AWAITING_ACCESS',
  'IN_PROGRESS',
  'AWAITING_CUSTOMER',
  'DONE',
  'CANCELED',
] as const;

export class StaffJobsQueryDto {
  @IsOptional()
  @IsEnum(JOB_STATUSES)
  status?: (typeof JOB_STATUSES)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 25;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class PlatformEvidenceDto {
  @IsIn([...DFY_PLATFORMS])
  platform!: (typeof DFY_PLATFORMS)[number];

  @IsString()
  @MaxLength(500)
  note!: string;
}

export class ReopenJobDto {
  @ApiProperty({
    description: 'Why the completed job is being re-opened (audited).',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;
}

export class StaffUpdateJobDto {
  @IsOptional()
  @IsEnum(JOB_STATUSES)
  status?: (typeof JOB_STATUSES)[number];

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  assignedToUserId?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  internalNotes?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  teamNotes?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^[0-9a-fA-F-]{36}$/)
  beforeScanId?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^[0-9a-fA-F-]{36}$/)
  afterScanId?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^[0-9a-fA-F-]{36}$/)
  fixPlanId?: string | null;

  @ApiProperty({
    required: false,
    description: 'Fixes agreed with the customer',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  agreedFixes?: string[];

  @ApiProperty({
    required: false,
    description:
      'What staff confirmed in each sending platform (one entry per platform). Shown in the completion report.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => PlatformEvidenceDto)
  platformEvidence?: PlatformEvidenceDto[];

  @ApiProperty({
    required: false,
    description:
      'Audited reason for completing without a platform evidence note for every in-scope platform.',
  })
  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  platformEvidenceWaiver?: string;
}
