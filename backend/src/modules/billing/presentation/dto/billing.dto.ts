import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ProtectedQuantityDto {
  @ApiProperty({
    minimum: 1,
    maximum: 25,
    description: 'Number of protected domains',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  quantity!: number;
}

export class ChangeProtectedQuantityDto extends ProtectedQuantityDto {
  @ApiProperty({
    required: false,
    description:
      'Domain the owner wants to protect with the extra slot. Remembered server-side and switched on once payment is confirmed.',
  })
  @IsOptional()
  @IsUUID('all')
  domainId?: string;
}

export class RetryProtectIntentDto {
  @ApiProperty({
    required: false,
    description: 'Switch on a different domain instead (revalidated).',
  })
  @IsOptional()
  @IsUUID('all')
  domainId?: string;
}

export class StartProtectCheckoutDto extends ProtectedQuantityDto {
  @ApiProperty({
    required: false,
    type: [String],
    description:
      'Domains the owner chose to protect. Optional; when sent, its length must equal quantity. ' +
      'Remembered with the subscription so they can be switched on after payment is confirmed.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  domainIds?: string[];
}

export class PaymentHistoryQueryDto {
  @ApiProperty({ required: false, minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiProperty({
    required: false,
    description: 'nextCursor of the previous page',
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  cursor?: string;
}

export class ConfirmCheckoutDto {
  @ApiProperty({
    description: 'Stripe Checkout Session id from the return URL',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  sessionId!: string;
}
