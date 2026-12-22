import { StrictBoolean } from '../../../../common/dto/strict-boolean.decorator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional()
  @IsOptional()
  @StrictBoolean()
  emailEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @StrictBoolean()
  criticalAlerts?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @StrictBoolean()
  warningAlerts?: boolean;

  @ApiPropertyOptional({
    deprecated: true,
    description:
      'Deprecated: no daily summary email job is scheduled. Preserved for backward compatibility; use weeklySummary instead.',
  })
  @IsOptional()
  @StrictBoolean()
  dailySummary?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @StrictBoolean()
  weeklySummary?: boolean;
}

export class MarkAllAlertsReadDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  domainId?: string;
}

export class SendTestAlertDto {
  @ApiPropertyOptional({ enum: ['EMAIL'] })
  @IsIn(['EMAIL'])
  channel!: 'EMAIL';
}

export class ListAlertsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @ApiPropertyOptional({ enum: ['PENDING', 'SENT', 'FAILED', 'SUPPRESSED'] })
  @IsOptional()
  @IsIn(['PENDING', 'SENT', 'FAILED', 'SUPPRESSED'])
  status?: 'PENDING' | 'SENT' | 'FAILED' | 'SUPPRESSED';

  @ApiPropertyOptional({
    enum: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'],
  })
  @IsOptional()
  @IsIn(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'])
  lifecycleStatus?: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'DISMISSED';

  @ApiPropertyOptional({ enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] })
  @IsOptional()
  @IsIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
  severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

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
