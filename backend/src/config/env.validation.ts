import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  validateSync,
} from 'class-validator';

import { resolveStripeConfig } from '../modules/billing/infrastructure/stripe/stripe-config';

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

  /** pino level; defaults: production=info, development=debug, test=silent. */
  @IsOptional()
  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  LOG_LEVEL?: string;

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

  /** Enable TLS for managed Redis (rediss://-style); off for local Redis. */
  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  REDIS_TLS: boolean = false;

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
  PUBLIC_SCAN_RATE_LIMIT_PER_IP_PER_HOUR: number = 20;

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

  /** Internal incoming webhook (accepts a JSON `text` field) for critical operational alerts to the Sendora team. */
  @IsString()
  @IsOptional()
  ALERT_WEBHOOK_URL: string = '';

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  ALERT_COOLDOWN_SECONDS: number = 900;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  /** Alert when this many jobs failed within the last hour (one queue). */
  ALERT_FAILED_JOBS_THRESHOLD: number = 5;

  /** Shared secret the uptime monitor sends as `x-health-token` to read /api/health/deep. */
  @IsString()
  @IsOptional()
  HEALTH_CHECK_TOKEN: string = '';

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

  /** Hourly scan quota for a signed-in user (POST /api/scans, no CAPTCHA). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  @IsOptional()
  AUTH_SCAN_RATE_LIMIT_PER_USER_PER_HOUR: number = 60;

  @IsString()
  @IsOptional()
  IP_HASH_SECRET: string = DEV_IP_HASH_SECRET_DEFAULT;

  /**
   * Optional dedicated signing secret for shared report links. When empty the
   * links are signed with a key derived from IP_HASH_SECRET (so rotating one
   * invalidates the other). Setting it decouples the two; links signed before
   * it is set stop verifying, so set it before or together with a rotation.
   */
  @IsString()
  @IsOptional()
  SHARE_LINK_SECRET: string = '';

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
  SCAN_MX_PROBE_EHLO_HOSTNAME: string = 'scanner.sendora.local';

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

  /**
   * Scope decision: hosted DNS is NOT part of the Free/Protect launch scope.
   * Off by default (routes 404); enable only with a real delegated zone.
   */
  @Transform(({ obj, key }) => {
    const raw = (obj as Record<string, unknown>)[key];
    return raw === true || raw === 'true';
  })
  @IsBoolean()
  @IsOptional()
  HOSTED_DNS_ENABLED: boolean = false;

  /** Zone DomainPulse is authoritative for; customers CNAME/redirect into it. */
  @IsString()
  @IsOptional()
  HOSTED_DNS_ZONE: string = 'hosted.domainpulse.example';

  @IsString()
  @IsOptional()
  HOSTED_DNS_BIND: string = '127.0.0.1';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  @IsOptional()
  HOSTED_DNS_PORT: number = 5300;

  /** AES-256-GCM key (32 bytes, base64) for stored Cloudflare API tokens. */
  @IsString()
  @IsOptional()
  CLOUDFLARE_TOKEN_ENCRYPTION_KEY?: string;

  @IsString()
  @IsOptional()
  CLOUDFLARE_API_BASE: string = 'https://api.cloudflare.com/client/v4';

  /**
   * Cloudflare OAuth (Authorization Code + PKCE). The integration is switched
   * off until the client id and secret are both set.
   */
  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_CLIENT_ID?: string;

  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_CLIENT_SECRET?: string;

  /** Defaults to `${API_PUBLIC_URL}/api/cloudflare/oauth/callback`. */
  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_REDIRECT_URI?: string;

  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_AUTHORIZE_URL: string =
    'https://dash.cloudflare.com/oauth2/auth';

  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_TOKEN_URL: string =
    'https://dash.cloudflare.com/oauth2/token';

  @IsString()
  @IsOptional()
  CLOUDFLARE_OAUTH_SCOPES: string =
    'zone.read dns.read dns.write offline_access';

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

  /** Optional: where Done for You SLA alerts (job not started / over time) are emailed. */
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsEmail()
  @IsOptional()
  DFY_STAFF_ALERT_EMAIL?: string;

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

  /** Minimum messages (last 30 days) before DMARC enforcement readiness can be judged. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  DMARC_READINESS_MIN_MESSAGES: number = 100;

  /** Stored reports re-parsed per reprocess batch (1-500). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  @IsOptional()
  DMARC_REPROCESS_BATCH_SIZE: number = 100;

  @IsString()
  @IsOptional()
  DMARC_INBOUND_WEBHOOK_SECRET: string = '';

  /** Shared-mailbox hash (e.g. Postmark inbound hash); addresses become prefix+token@domain. */
  @IsString()
  @IsOptional()
  DMARC_INBOUND_ADDRESS_PREFIX: string = '';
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

  // Stripe (the only payment provider). STRIPE_MODE=test|live (default test) selects the
  // STRIPE_TEST_* or STRIPE_LIVE_* credential set; validated by resolveStripeConfig() below.
  // Unset credentials => payments stay unavailable (503 PAYMENT_PROVIDER_NOT_CONFIGURED).

  // Billing & entitlements
  /** Days past_due keeps Protect access, counted from the date the unpaid renewal fell due. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  @IsOptional()
  BILLING_PAYMENT_GRACE_DAYS: number = 7;

  /** Approved Protect unit price in minor units (GBP pence). The Stripe Price must match it. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  BILLING_PROTECT_UNIT_MINOR: number = 900;

  /** Approved Done for You one-time price in minor units (GBP pence). The Stripe Price must match it. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  BILLING_DONE_FOR_YOU_MINOR: number = 9900;

  /** Manual DMARC report uploads allowed per domain per rolling 24h on Free. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  @IsOptional()
  DMARC_MANUAL_UPLOAD_DAILY_LIMIT: number = 20;

  /** Comma-separated domain DNSBL providers (overrides default domain blocklists). */
  @IsString()
  @IsOptional()
  DOMAIN_BLOCKLIST_PROVIDERS?: string;

  /** Optional dedicated Postmark inbound settings for Real Email Testing (falls back to DMARC_INBOUND_*). */
  @IsString()
  @IsOptional()
  EMAIL_TEST_INBOUND_DOMAIN?: string;

  @IsString()
  @IsOptional()
  EMAIL_TEST_INBOUND_ADDRESS_PREFIX?: string;

  @IsString()
  @IsOptional()
  EMAIL_TEST_INBOUND_WEBHOOK_SECRET?: string;

  // Data retention (worker job retention.purge)
  /** Days to keep expired/revoked sessions. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  RETENTION_SESSIONS_DAYS: number = 30;

  /** Days to keep used/expired magic-link tokens. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  @IsOptional()
  RETENTION_MAGIC_LINK_DAYS: number = 1;

  /** Days to keep finished (accepted/revoked/expired) workspace invitations. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  RETENTION_INVITATIONS_DAYS: number = 30;

  /** Days before raw test-email message content is blanked. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  RETENTION_TEST_EMAIL_RAW_DAYS: number = 30;

  /** Days to keep notification delivery logs. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  RETENTION_NOTIFICATION_LOGS_DAYS: number = 180;

  /** Days to keep monitoring history and scan recheck results. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  RETENTION_MONITORING_HISTORY_DAYS: number = 400;

  /** Days to keep audit logs; 0 (default) disables audit-log purging. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(36500)
  @IsOptional()
  RETENTION_AUDIT_LOGS_DAYS: number = 0;

  /** OPERATIONAL-tier audit rows; 0 falls back to RETENTION_AUDIT_LOGS_DAYS. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(36500)
  @IsOptional()
  RETENTION_AUDIT_OPERATIONAL_DAYS: number = 0;

  /** SECURITY-tier audit rows; 0 falls back to RETENTION_AUDIT_LOGS_DAYS. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(36500)
  @IsOptional()
  RETENTION_AUDIT_SECURITY_DAYS: number = 0;

  /** Rows deleted per batch by retention.purge. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  @IsOptional()
  RETENTION_PURGE_BATCH_SIZE: number = 500;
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

  // Throws on mode/credential/price mismatches so a bad Stripe setup fails at startup.
  resolveStripeConfig(config);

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

  if (validatedConfig.NODE_ENV === NodeEnvironment.Production) {
    const problems = collectProductionConfigErrors(config, validatedConfig);
    if (problems.length > 0) {
      throw new Error(
        `Environment configuration validation failed for production: ${problems.join(' | ')}`,
      );
    }
    warnOnProductionRisks(config, validatedConfig);
  }

  return validatedConfig;
}

/**
 * Non-fatal production checks. Payments are allowed to stay unconfigured (the API then fails
 * closed with 503), but running that way by accident is worth a loud log line.
 */
function warnOnProductionRisks(
  raw: Record<string, unknown>,
  env: EnvironmentVariables,
): void {
  const logger = new Logger('EnvValidation');
  if (resolveStripeConfig(raw as never) === null) {
    logger.warn(
      'Stripe is not configured: Protect and Done for You checkout will return 503 PAYMENT_PROVIDER_NOT_CONFIGURED and the app will show "not open for orders yet".',
    );
  }
  if (isLocalHost(env.REDIS_HOST)) {
    logger.warn(
      'REDIS_HOST points at localhost in production. The API and worker must share the same Redis (queues, rate limits).',
    );
  }
}

function isLocalHost(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(
    host.trim().toLowerCase(),
  );
}

function isLocalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'].includes(
        url.hostname,
      ) || url.hostname.endsWith('.local')
    );
  } catch {
    return true;
  }
}

/**
 * Settings that silently degrade into an outage or an insecure default if left
 * unset. Development stays permissive; production refuses to boot.
 * Returns human-readable problems (never secret values).
 */
function extractEmailDomain(from: string): string {
  const atIndex = from.lastIndexOf('@');
  if (atIndex === -1) return '';
  return from
    .slice(atIndex + 1)
    .trim()
    .replace(/>$/, '')
    .trim();
}

function checkEmailAndCloudflareConfig(
  env: EnvironmentVariables,
  problems: string[],
): void {
  const provider = env.EMAIL_PROVIDER.trim().toLowerCase();
  const smtpConfigured = (env.SMTP_HOST ?? '').trim().length > 0;
  if (provider === 'postmark') {
    if (!(env.POSTMARK_SERVER_TOKEN ?? '').trim()) {
      problems.push(
        'POSTMARK_SERVER_TOKEN is required when EMAIL_PROVIDER=postmark',
      );
    }
  } else if (!smtpConfigured) {
    problems.push(
      'An email provider must be configured (EMAIL_PROVIDER=postmark with POSTMARK_SERVER_TOKEN, or SMTP_HOST): magic-link login cannot work without it',
    );
  }

  const cfOauthId = (env.CLOUDFLARE_OAUTH_CLIENT_ID ?? '').trim();
  const cfOauthSecret = (env.CLOUDFLARE_OAUTH_CLIENT_SECRET ?? '').trim();
  if (Boolean(cfOauthId) !== Boolean(cfOauthSecret)) {
    problems.push(
      'CLOUDFLARE_OAUTH_CLIENT_ID and CLOUDFLARE_OAUTH_CLIENT_SECRET must be set together',
    );
  }
  if (cfOauthId && !(env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY ?? '').trim()) {
    problems.push(
      'CLOUDFLARE_TOKEN_ENCRYPTION_KEY is required when Cloudflare OAuth is configured',
    );
  }

  const cfKey = (env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY ?? '').trim();
  if (cfKey && Buffer.from(cfKey, 'base64').length !== 32) {
    problems.push(
      'CLOUDFLARE_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes (base64)',
    );
  }
}

function checkUrlAndHostConfig(
  env: EnvironmentVariables,
  problems: string[],
): void {
  for (const name of ['APP_PUBLIC_URL', 'API_PUBLIC_URL'] as const) {
    const value = env[name];
    if (isLocalUrl(value) || !value.startsWith('https://')) {
      problems.push(
        `${name} must be a public https URL in production (links in emails are built from it)`,
      );
    }
  }

  // P2-4: the frontend reads ehp_csrf from document.cookie, so a cross-origin API needs a shared
  // parent cookie domain (or a same-origin /api reverse proxy, which makes the origins equal).
  if (
    !problems.length &&
    !env.AUTH_COOKIE_DOMAIN &&
    new URL(env.APP_PUBLIC_URL).origin !== new URL(env.API_PUBLIC_URL).origin
  ) {
    problems.push(
      'AUTH_COOKIE_DOMAIN (for example .example.com) is required in production when APP_PUBLIC_URL and API_PUBLIC_URL are different origins; otherwise the frontend cannot read the CSRF cookie. Alternatively serve the API same-origin behind a reverse proxy.',
    );
  }

  const smtpFromDomain = extractEmailDomain(env.SMTP_FROM);
  if (
    !smtpFromDomain ||
    !smtpFromDomain.includes('.') ||
    /\.(local|localhost|example|invalid|test)$/i.test(smtpFromDomain) ||
    /^(gmail|googlemail|yahoo|outlook|hotmail)\./i.test(smtpFromDomain)
  ) {
    problems.push(
      'SMTP_FROM must use a sending domain you control (not .local/.example or a free-mail provider), otherwise mail fails DMARC alignment',
    );
  }
}

export function collectProductionConfigErrors(
  raw: Record<string, unknown>,
  env: EnvironmentVariables,
): string[] {
  const problems: string[] = [];

  // The anonymous scan endpoint triggers outbound DNS, HTTPS and STARTTLS
  // probes against third-party domains; per-IP rate limits alone are not an
  // adequate guard. Key presence is validated separately when enabled.
  if (!env.CAPTCHA_ENABLED) {
    problems.push(
      'CAPTCHA_ENABLED must be true in production (with CAPTCHA_PROVIDER=turnstile and its site/secret keys) to protect the anonymous scan endpoint',
    );
  }

  // Behind a reverse proxy/CDN every client shares the proxy IP unless
  // trust proxy is on, which collapses all per-IP rate limits (login lockout
  // for everyone). The opposite mistake lets clients spoof X-Forwarded-For.
  // There is no safe default, so the operator must choose explicitly.
  const trustProxyRaw = raw.TRUST_PROXY;
  if (
    trustProxyRaw === undefined ||
    trustProxyRaw === null ||
    (typeof trustProxyRaw === 'string' && trustProxyRaw.trim() === '')
  ) {
    problems.push(
      'TRUST_PROXY must be set explicitly (true behind exactly one reverse proxy/load balancer, false when the API is directly exposed)',
    );
  }

  // DMARC archives are written by the API and read by the worker. The default
  // (./storage/artifacts relative to the process cwd) is only shared when both
  // processes happen to start in the same folder, so production must name one
  // absolute directory/volume that both mount.
  const artifactDir =
    typeof raw.ARTIFACT_STORAGE_DIR === 'string'
      ? raw.ARTIFACT_STORAGE_DIR.trim()
      : '';
  if (!artifactDir || !/^([a-zA-Z]:[\\/]|\/)/.test(artifactDir)) {
    problems.push(
      'ARTIFACT_STORAGE_DIR must be an absolute path to a directory/volume shared by the API and worker (DMARC report archives)',
    );
  }

  checkEmailAndCloudflareConfig(env, problems);

  if (
    env.DMARC_INBOUND_DOMAIN.trim() &&
    env.DMARC_INBOUND_WEBHOOK_SECRET.trim().length < 16
  ) {
    problems.push(
      'DMARC_INBOUND_WEBHOOK_SECRET (at least 16 characters) is required when DMARC_INBOUND_DOMAIN is set',
    );
  }

  checkUrlAndHostConfig(env, problems);

  if (
    /\.(local|localhost|invalid|test)$/i.test(env.SCAN_MX_PROBE_EHLO_HOSTNAME)
  ) {
    problems.push(
      'SCAN_MX_PROBE_EHLO_HOSTNAME must be a resolvable FQDN in production (mail servers may refuse .local EHLO names)',
    );
  }

  if (
    env.HOSTED_DNS_ENABLED &&
    /\.(example|local|localhost|invalid|test)$/i.test(env.HOSTED_DNS_ZONE)
  ) {
    problems.push(
      'HOSTED_DNS_ZONE must be a real delegated zone when HOSTED_DNS_ENABLED=true',
    );
  }

  if (!(env.CORS_ORIGINS ?? '').trim()) {
    problems.push('CORS_ORIGINS must list the web app origin(s) in production');
  }

  return problems;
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

/** Secret used to sign shared report links: SHARE_LINK_SECRET, else IP_HASH_SECRET. */
export function resolveShareLinkSecret(configService: ConfigService): string {
  const dedicated = configService.get<string>('SHARE_LINK_SECRET', '');
  const trimmed = typeof dedicated === 'string' ? dedicated.trim() : '';
  if (!trimmed) return resolveIpHashSecret(configService);
  if (trimmed.length < 32) {
    throw new Error(
      'SHARE_LINK_SECRET must be at least 32 characters when set',
    );
  }
  return trimmed;
}
