import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CUSTOM_RECORD_TYPES,
  DMARC_POLICIES,
  FixParams,
} from '../application/cloudflare-fix.logic';
import { CloudflareAction } from '../application/cloudflare.service';

/**
 * Flat, optional parameters for the actions that need input. Only the shape and
 * size are checked here; the per-action rules live in `validateFixParams`.
 */
export class FixParamsDto {
  @ApiPropertyOptional({ enum: DMARC_POLICIES })
  @IsOptional()
  @IsIn([...DMARC_POLICIES])
  policy?: (typeof DMARC_POLICIES)[number];

  @ApiPropertyOptional({
    description: 'DMARC report addresses, comma separated',
  })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  rua?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(63)
  selector?: string;

  @ApiPropertyOptional({ enum: CUSTOM_RECORD_TYPES })
  @IsOptional()
  @IsIn([...CUSTOM_RECORD_TYPES])
  recordType?: (typeof CUSTOM_RECORD_TYPES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(253)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2100)
  value?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(65535)
  priority?: number;
}

/** Collects the optional parameters of a DTO into the service's shape. */
export function toFixRequest(
  dto: FixParamsDto & {
    action: CloudflareAction;
    service?: string;
  },
): { action: CloudflareAction; service?: string; params: FixParams } {
  const { policy, rua, selector, recordType, name, value, priority } = dto;
  return {
    action: dto.action,
    service: dto.service,
    params: { policy, rua, selector, recordType, name, value, priority },
  };
}
