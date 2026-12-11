import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  validateSync,
} from 'class-validator';

export const DEV_IP_HASH_SECRET_DEFAULT =
  'dev-ip-hash-secret-change-in-production';

export enum NodeEnvironment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

export class EnvironmentVariables {
  @IsEnum(NodeEnvironment)
  NODE_ENV: NodeEnvironment = NodeEnvironment.Development;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  API_PORT: number = 3000;

  @IsString()
  @IsNotEmpty({ message: 'DATABASE_URL must be provided' })
  DATABASE_URL!: string;

  @IsString()
  @IsNotEmpty({ message: 'REDIS_HOST must be provided' })
  REDIS_HOST!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number = 6379;

  @IsString()
  @IsOptional()
  REDIS_PASSWORD?: string;

  /** Logical Redis database index; lets integration tests isolate their queues. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(15)
  REDIS_DB: number = 0;

  @IsString()
  @IsOptional()
  CORS_ORIGINS?: string;

  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  TRUST_PROXY: boolean = false;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  @IsOptional()
  PUBLIC_SCAN_RATE_LIMIT_PER_IP_PER_HOUR: number = 40;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  @IsOptional()
  PUBLIC_SCAN_RATE_LIMIT_PER_DOMAIN_PER_HOUR: number = 10;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  @IsOptional()
  PUBLIC_SCAN_MAX_CONCURRENT_SCANS: number = 5;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  PUBLIC_SCAN_TTL_HOURS: number = 72;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  @IsOptional()
  PUBLIC_SCAN_REUSE_WINDOW_MINUTES: number = 0;

  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  CAPTCHA_ENABLED: boolean = false;

  @IsString()
  @IsOptional()
  CAPTCHA_PROVIDER: string = '';

  @IsString()
  @IsOptional()
  CAPTCHA_SITE_KEY: string = '';

  @IsString()
  @IsOptional()
  CAPTCHA_SECRET_KEY: string = '';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  @IsOptional()
  PUBLIC_SCAN_CAPTCHA_THRESHOLD_PER_HOUR: number = 20;

  @IsString()
  @IsOptional()
  IP_HASH_SECRET: string = DEV_IP_HASH_SECRET_DEFAULT;

  @Type(() => Number)
  @IsInt()
  @Min(500)
  @Max(30000)
  @IsOptional()
  DNS_TIMEOUT_MS: number = 5000;

  @IsString()
  @IsOptional()
  DNS_FALLBACK_SERVERS?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  @IsOptional()
  SCANNER_CONCURRENCY: number = 4;

  @IsString()
  @IsOptional()
  SCANNER_RULES_VERSION: string = 'v1.1.0';

  @IsString()
  @IsOptional()
  DKIM_SELECTORS: string =
    'default,google,selector1,selector2,k1,s1,s2,dkim,mail,zoho';

  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === undefined ? true : raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  RDAP_ENABLED: boolean = true;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  @IsOptional()
  RDAP_CACHE_TTL_HOURS: number = 24;

  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === undefined ? true : raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  SCAN_MX_STARTTLS_ENABLED: boolean = true;

  @IsString()
  @IsOptional()
  SCAN_MX_PROBE_EHLO_HOSTNAME: string = 'domainpulse-scanner.local';

  @IsString()
  @IsOptional()
  BLOCKLIST_PROVIDERS: string = '';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(72)
  @IsOptional()
  BLOCKLIST_CACHE_TTL_HOURS: number = 6;

  @IsString()
  @IsOptional()
  DOH_DNSSEC_URL: string = '';

  @IsString()
  @IsOptional()
  NOTIFICATION_WEBHOOK_ENCRYPTION_KEY?: string;

  // Phase 7: Authentication, OAuth, Email Delivery & Disposable Email Policy
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  @IsOptional()
  AUTH_MAGIC_LINK_TTL_MINUTES: number = 15;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  @IsOptional()
  AUTH_VERIFY_RATE_LIMIT_PER_IP: number = 30;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  @IsOptional()
  AUTH_VERIFY_RATE_LIMIT_PER_EMAIL: number = 10;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  AUTH_VERIFY_MAX_FAILED_ATTEMPTS_PER_CODE: number = 5;

  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(120)
  @IsOptional()
  AUTH_ACCESS_TOKEN_TTL_MINUTES: number = 15;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  AUTH_REFRESH_TOKEN_TTL_DAYS: number = 30;

  @IsString()
  @IsOptional()
  AUTH_COOKIE_DOMAIN?: string;

  @IsString()
  @IsOptional()
  APP_PUBLIC_URL: string = 'http://localhost:3001';

  @IsString()
  @IsOptional()
  API_PUBLIC_URL: string = 'http://localhost:3000';

  @IsString()
  @IsOptional()
  SMTP_HOST?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  SMTP_PORT: number = 587;

  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  SMTP_SECURE: boolean = false;

  @IsString()
  @IsOptional()
  SMTP_USER?: string;

  @IsString()
  @IsOptional()
  SMTP_PASS?: string;

  @IsString()
  @IsOptional()
  SMTP_FROM: string = 'no-reply@emailhealth.local';

  @IsString()
  @IsOptional()
  EMAIL_PROVIDER: string = '';

  @IsString()
  @IsOptional()
  POSTMARK_SERVER_TOKEN?: string;

  @IsString()
  @IsOptional()
  GOOGLE_CLIENT_ID?: string;

  @IsString()
  @IsOptional()
  GOOGLE_CLIENT_SECRET?: string;

  @IsString()
  @IsOptional()
  GOOGLE_REDIRECT_URI?: string;

  @IsString()
  @IsOptional()
  DISPOSABLE_EMAIL_FALLBACK_POLICY: string = 'ALLOW_WITH_RATE_LIMIT';

  @IsString()
  @IsOptional()
  ADMIN_EMAILS: string = '';

  // PROTECT: Continuous Domain Monitoring & DMARC Ingestion
  @IsString()
  @IsOptional()
  DMARC_INBOUND_DOMAIN: string = '';

  @IsString()
  @IsOptional()
  DMARC_INBOUND_WEBHOOK_SECRET: string = '';
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  DOMAIN_VERIFICATION_TTL_HOURS: number = 48;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  @IsOptional()
  VERIFICATION_FAILURE_THRESHOLD: number = 3;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  VERIFICATION_GRACE_HOURS: number = 72;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  @IsOptional()
  MONITORING_INTERVAL_HOURS: number = 24;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  @IsOptional()
  ALERT_COOLDOWN_MINUTES: number = 1440;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const details = errors
      .map((err) => {
        const constraints = err.constraints
          ? Object.values(err.constraints).join('; ')
          : 'invalid value';
        return `${err.property}: ${constraints}`;
      })
      .join(' | ');

    throw new Error(`Environment configuration validation failed: ${details}`);
  }

  if (validatedConfig.CAPTCHA_ENABLED) {
    const provider = validatedConfig.CAPTCHA_PROVIDER.trim().toLowerCase();
    if (!['turnstile', 'hcaptcha'].includes(provider)) {
      throw new Error(
        'CAPTCHA_PROVIDER must be turnstile or hcaptcha when CAPTCHA_ENABLED=true.',
      );
    }
    if (
      validatedConfig.CAPTCHA_SITE_KEY.trim().length === 0 ||
      validatedConfig.CAPTCHA_SECRET_KEY.trim().length === 0
    ) {
      throw new Error(
        'CAPTCHA_SITE_KEY and CAPTCHA_SECRET_KEY are required when CAPTCHA_ENABLED=true.',
      );
    }
  }

  const rawIpSecret = config.IP_HASH_SECRET;
  const trimmedIpSecret =
    typeof rawIpSecret === 'string' ? rawIpSecret.trim() : '';

  if (validatedConfig.NODE_ENV === NodeEnvironment.Production) {
    if (
      !trimmedIpSecret ||
      trimmedIpSecret === DEV_IP_HASH_SECRET_DEFAULT ||
      trimmedIpSecret.length < 32
    ) {
      throw new Error(
        'Environment configuration validation failed: IP_HASH_SECRET must be set to a non-default random value of at least 32 characters when NODE_ENV=production',
      );
    }
  } else if (
    !trimmedIpSecret ||
    trimmedIpSecret === DEV_IP_HASH_SECRET_DEFAULT
  ) {
    new Logger('EnvValidation').warn(
      'Using development default for IP_HASH_SECRET; set a random 32+ character value before deploying to production.',
    );
  }

  if (
    validatedConfig.NODE_ENV === NodeEnvironment.Production &&
    !validatedConfig.CAPTCHA_ENABLED
  ) {
    new Logger('EnvValidation').warn(
      'CAPTCHA is disabled. Public scans rely on rate limits only.',
    );
  }

  return validatedConfig;
}

export function resolveIpHashSecret(configService: ConfigService): string {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const raw = configService.get<string>('IP_HASH_SECRET', '');
  const trimmed = typeof raw === 'string' ? raw.trim() : '';

  if (nodeEnv === String(NodeEnvironment.Production)) {
    if (
      !trimmed ||
      trimmed === DEV_IP_HASH_SECRET_DEFAULT ||
      trimmed.length < 32
    ) {
      throw new Error(
        'IP_HASH_SECRET must be set to a non-default random value of at least 32 characters in production',
      );
    }
    return trimmed;
  }

  return trimmed || DEV_IP_HASH_SECRET_DEFAULT;
}
