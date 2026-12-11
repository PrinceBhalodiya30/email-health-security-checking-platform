import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ClaimScanDto {
  @ApiProperty({ description: 'Original anonymous scan capability token' })
  @IsString()
  @MaxLength(256)
  capabilityToken!: string;
}

export class LinkScanDomainDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  domainId!: string;
}

export class ListScanHistoryQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(253)
  domain?: string;

  @ApiPropertyOptional({
    enum: ['QUEUED', 'RUNNING', 'COMPLETE', 'PARTIAL', 'FAILED'],
  })
  @IsOptional()
  @IsIn(['QUEUED', 'RUNNING', 'COMPLETE', 'PARTIAL', 'FAILED'])
  status?: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';

  @ApiPropertyOptional({ enum: ['A', 'B', 'C', 'D', 'E', 'F'] })
  @IsOptional()
  @IsIn(['A', 'B', 'C', 'D', 'E', 'F'])
  grade?: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class CompareScansQueryDto {
  @ApiProperty({ description: 'Baseline (older) scan UUID' })
  @IsUUID()
  baselineScanId!: string;

  @ApiProperty({ description: 'Target (newer) scan UUID' })
  @IsUUID()
  targetScanId!: string;
}

export class CreateShareLinkDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 30, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  expiresInDays?: number;
}
