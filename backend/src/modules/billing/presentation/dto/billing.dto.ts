import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';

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
