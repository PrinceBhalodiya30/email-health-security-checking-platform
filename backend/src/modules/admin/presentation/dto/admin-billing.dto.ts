import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { order_status, payment_status, sub_status } from '@prisma/client';

class AdminBillingPageDto {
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

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class AdminSubscriptionsQueryDto extends AdminBillingPageDto {
  @ApiPropertyOptional({ enum: Object.values(sub_status) })
  @IsOptional()
  @IsIn(Object.values(sub_status))
  status?: sub_status;
}

export class AdminPaymentsQueryDto extends AdminBillingPageDto {
  @ApiPropertyOptional({ enum: Object.values(payment_status) })
  @IsOptional()
  @IsIn(Object.values(payment_status))
  status?: payment_status;
}

export class AdminOrdersQueryDto extends AdminBillingPageDto {
  @ApiPropertyOptional({ enum: Object.values(order_status) })
  @IsOptional()
  @IsIn(Object.values(order_status))
  status?: order_status;
}

export class AdminWebhookEventsQueryDto {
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

  @ApiPropertyOptional({ enum: ['NEEDS_REVIEW', 'RESOLVED'] })
  @IsOptional()
  @IsIn(['NEEDS_REVIEW', 'RESOLVED'])
  reconciliationStatus?: 'NEEDS_REVIEW' | 'RESOLVED';
}
