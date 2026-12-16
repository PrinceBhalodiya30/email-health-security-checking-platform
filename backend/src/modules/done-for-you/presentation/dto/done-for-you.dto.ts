import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class CreateOrderDto {
  @ApiProperty()
  @IsUUID()
  domainId!: string;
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
  customerNotes?: string | null;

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
}
