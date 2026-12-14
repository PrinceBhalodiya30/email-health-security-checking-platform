import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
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
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export const ADMIN_WINDOWS = ['24h', '7d', '30d', 'all'] as const;
export type AdminWindow = (typeof ADMIN_WINDOWS)[number];
export type BoolString = 'true' | 'false';

export class AdminPaginationDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class AdminSearchPaginationDto extends AdminPaginationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class AdminOverviewQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_WINDOWS, default: '7d' })
  @IsOptional()
  @IsIn(ADMIN_WINDOWS)
  window?: AdminWindow;

  @ApiPropertyOptional({
    description: 'A user is "active" if they signed in within this many days.',
    default: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  activeDays?: number;
}

export class AdminUsersQueryDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional({ enum: ['USER', 'ADMIN'] })
  @IsOptional()
  @IsIn(['USER', 'ADMIN'])
  role?: 'USER' | 'ADMIN';

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  emailVerified?: BoolString;

  @ApiPropertyOptional({
    enum: ['created_at', 'last_login_at', 'email', 'role'],
    default: 'created_at',
  })
  @IsOptional()
  @IsIn(['created_at', 'last_login_at', 'email', 'role'])
  sort: 'created_at' | 'last_login_at' | 'email' | 'role' = 'created_at';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: 'asc' | 'desc' = 'desc';
}

export class AdminActivityQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class AdminScansQueryDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional({
    enum: ['QUEUED', 'RUNNING', 'COMPLETE', 'PARTIAL', 'FAILED'],
  })
  @IsOptional()
  @IsIn(['QUEUED', 'RUNNING', 'COMPLETE', 'PARTIAL', 'FAILED'])
  status?: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';

  @ApiPropertyOptional({ enum: ['anonymous', 'user'] })
  @IsOptional()
  @IsIn(['anonymous', 'user'])
  scope?: 'anonymous' | 'user';
}

export class AdminAuditLogsQueryDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  action?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  entityType?: string;
}

export class AdminMonitoringQueryDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  failingOnly?: BoolString;
}

export class AdminDeleteUserDto {
  @ApiProperty({ description: 'Why the account is being deleted (audited).' })
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(240)
  reason!: string;

  @ApiProperty({ description: 'Must equal the target user email.' })
  @Transform(trim)
  @IsString()
  @MaxLength(320)
  confirmEmail!: string;
}

export class AdminDomainsQueryDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  verified?: BoolString;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: 'true = monitoring enabled and active',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  monitoring?: BoolString;

  @ApiPropertyOptional({
    enum: ['true'],
    description: 'true = monitoring has consecutive failures',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  failing?: BoolString;

  @ApiPropertyOptional({
    enum: ['name', 'current_score', 'last_scanned_at', 'created_at'],
  })
  @IsOptional()
  @IsIn(['name', 'current_score', 'last_scanned_at', 'created_at'])
  sort?: 'name' | 'current_score' | 'last_scanned_at' | 'created_at';

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export class AdminDeleteDomainDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(240)
  reason!: string;

  @ApiProperty({ description: 'Must equal the domain name.' })
  @Transform(trim)
  @IsString()
  @MaxLength(253)
  confirmDomain!: string;
}

/** Optional note when lifting a suspension. */
export class AdminReactivateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(240)
  reason?: string;
}

/** Mandatory written reason for abuse actions (audited). */
export class AdminReasonDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(240)
  reason!: string;
}

export class AdminDmarcReprocessDto extends AdminReasonDto {
  @ApiPropertyOptional({
    description: 'Limit to one domain; omit to reprocess every domain.',
  })
  @IsOptional()
  @IsUUID()
  domainId?: string;
}

export class AdminRetryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(240)
  reason?: string;
}

export class AdminDateRangeDto extends AdminSearchPaginationDto {
  @ApiPropertyOptional({ description: 'ISO-8601, inclusive' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'ISO-8601, inclusive' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AdminNotificationLogsQueryDto extends AdminDateRangeDto {
  @ApiPropertyOptional({ enum: ['EMAIL', 'SLACK', 'TEAMS'] })
  @IsOptional()
  @IsIn(['EMAIL', 'SLACK', 'TEAMS'])
  channel?: 'EMAIL' | 'SLACK' | 'TEAMS';

  @ApiPropertyOptional({
    enum: ['QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'FAILED'],
  })
  @IsOptional()
  @IsIn(['QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'FAILED'])
  status?: 'QUEUED' | 'SENT' | 'DELIVERED' | 'BOUNCED' | 'FAILED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  domainId?: string;
}

export class AdminAlertsQueryDto extends AdminDateRangeDto {
  @ApiPropertyOptional({ enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] })
  @IsOptional()
  @IsIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
  severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

  @ApiPropertyOptional({
    enum: ['PENDING', 'SENT', 'FAILED', 'SUPPRESSED'],
    description: 'Delivery status',
  })
  @IsOptional()
  @IsIn(['PENDING', 'SENT', 'FAILED', 'SUPPRESSED'])
  status?: 'PENDING' | 'SENT' | 'FAILED' | 'SUPPRESSED';

  @ApiPropertyOptional({
    enum: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'],
  })
  @IsOptional()
  @IsIn(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'])
  lifecycleStatus?: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'DISMISSED';

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Z_]{3,40}$/)
  type?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;
}

export class AdminDmarcWindowQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_WINDOWS, default: '30d' })
  @IsOptional()
  @IsIn(ADMIN_WINDOWS)
  window?: AdminWindow;
}

export class AdminDmarcImportsQueryDto extends AdminDateRangeDto {
  @ApiPropertyOptional({
    enum: [
      'RECEIVED',
      'QUEUED',
      'PROCESSING',
      'PROCESSED',
      'DUPLICATE',
      'FAILED',
    ],
  })
  @IsOptional()
  @IsIn([
    'RECEIVED',
    'QUEUED',
    'PROCESSING',
    'PROCESSED',
    'DUPLICATE',
    'FAILED',
  ])
  status?:
    'RECEIVED' | 'QUEUED' | 'PROCESSING' | 'PROCESSED' | 'DUPLICATE' | 'FAILED';

  @ApiPropertyOptional({
    description: 'Failure reason code, e.g. INVALID_REPORT',
  })
  @IsOptional()
  @Matches(/^[A-Z_]{3,60}$/)
  errorCode?: string;
}

export class AdminSuspiciousSendersQueryDto extends AdminPaginationDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  minMessages: number = 1;
}
