import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  emailEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  criticalAlerts?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  warningAlerts?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  dailySummary?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  weeklySummary?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  slackEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  teamsEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Slack incoming webhook HTTPS URL' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  slackWebhookUrl?: string;

  @ApiPropertyOptional({
    description: 'Microsoft Teams incoming webhook HTTPS URL',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  teamsWebhookUrl?: string;
}

export class MarkAllAlertsReadDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  domainId?: string;
}

export class SendTestAlertDto {
  @ApiPropertyOptional({ enum: ['EMAIL', 'SLACK', 'TEAMS'] })
  @IsIn(['EMAIL', 'SLACK', 'TEAMS'])
  channel!: 'EMAIL' | 'SLACK' | 'TEAMS';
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
