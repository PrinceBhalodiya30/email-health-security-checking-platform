import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateSenderDecisionDto {
  @ApiProperty({ enum: ['UNREVIEWED', 'APPROVED', 'BLOCKED', 'IGNORED'] })
  @IsIn(['UNREVIEWED', 'APPROVED', 'BLOCKED', 'IGNORED'])
  status!: 'UNREVIEWED' | 'APPROVED' | 'BLOCKED' | 'IGNORED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
