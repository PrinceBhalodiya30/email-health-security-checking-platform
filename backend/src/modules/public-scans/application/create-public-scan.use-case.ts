import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getCorrelationId } from '../../../common/context/request-context';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import {
  CAPTCHA_VERIFIER,
  CaptchaVerifier,
} from '../../../infrastructure/rate-limit/captcha-verifier.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import {
  generateCapabilityToken,
  hashClientIp,
  PublicScanStatus,
} from '../domain/public-scan.entity';
import {
  CaptchaChallengeRequiredError,
  PublicScanQueueError,
  PublicScanRateLimitError,
} from '../domain/public-scan.errors';
import {
  PUBLIC_SCAN_QUEUE_PORT,
  PublicScanQueuePort,
} from '../domain/public-scan-queue.port';
import {
  PUBLIC_SCAN_REPOSITORY,
  PublicScanRepositoryPort,
} from '../domain/public-scan.repository.port';
import { RedisService } from '../../../infrastructure/redis/redis.service';

export interface CreatePublicScanCommand {
  domain: string;
  clientIp: string;
  captchaToken?: string;
  /**
   * Set only by the authenticated scan route (session already verified by
   * AuthGuard). Replaces the anonymous CAPTCHA and per-IP gates with a
   * per-user quota; per-domain and concurrency limits still apply.
   */
  authenticatedUserId?: string;
}

export interface CreatePublicScanResult {
  scanId: string;
  domain: string;
  enteredDomain?: string;
  status: PublicScanStatus;
  accessToken: string;
  expiresAt: string;
  createdAt: string;
}

@Injectable()
export class CreatePublicScanUseCase {
  private readonly logger = new Logger(CreatePublicScanUseCase.name);

  constructor(
    private readonly domainValidator: DomainValidatorService,
    private readonly rateLimitService: RateLimitService,
    private readonly configService: ConfigService,
    @Inject(CAPTCHA_VERIFIER)
    private readonly captchaVerifier: CaptchaVerifier,
    @Inject(PUBLIC_SCAN_REPOSITORY)
    private readonly scanRepository: PublicScanRepositoryPort,
    @Inject(PUBLIC_SCAN_QUEUE_PORT)
    private readonly scanQueue: PublicScanQueuePort,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  async execute(
    command: CreatePublicScanCommand,
  ): Promise<CreatePublicScanResult> {
    const normalizedDomain = this.domainValidator.validateAndNormalize(
      command.domain,
    );
    const enteredDomain = normalizedDomain;

    const ipHashSecret = resolveIpHashSecret(this.configService);
    const requesterIpHash = hashClientIp(command.clientIp, ipHashSecret);

    if (command.authenticatedUserId) {
      // Signed-in users are identified, so abuse is bounded per user rather
      // than per shared IP, and no CAPTCHA is needed. The default (60/h) lets
      // a Free workspace (25 domains) scan all its domains within an hour.
      const userLimit = this.configService.get<number>(
        'AUTH_SCAN_RATE_LIMIT_PER_USER_PER_HOUR',
        60,
      );
      const userRate = await this.rateLimitService.consume(
        `ratelimit:public_scan:user:${command.authenticatedUserId}`,
        userLimit,
        3600,
      );
      if (!userRate.allowed) {
        this.logger.warn(
          `Authenticated scan quota exceeded (userIdPrefix=${command.authenticatedUserId.slice(0, 8)})`,
        );
        throw new PublicScanRateLimitError(
          'Too many scan requests from your account. Please try again later.',
          userRate.retryAfterSeconds,
        );
      }
    } else {
      await this.enforceAnonymousGates(command, requesterIpHash);
    }

    // Reuse lookup runs only after the CAPTCHA and per-IP gates above, so a
    // cached result can never be used to bypass either of them (BE-08).
    const reuseWindowMinutes = this.configService.get<number>(
      'PUBLIC_SCAN_REUSE_WINDOW_MINUTES',
      0,
    );
    if (reuseWindowMinutes > 0 && this.redisService) {
      const reusedKey = `public-scan:reuse:${requesterIpHash}:${normalizedDomain}`;
      const cached = await this.redisService
        .getClient()
        .get(reusedKey)
        .catch(() => null);
      if (cached) {
        try {
          const parsed = JSON.parse(cached) as CreatePublicScanResult;
          this.logger.log(
            `Reused recent anonymous scan scanId=${parsed.scanId} domain=${normalizedDomain}`,
          );
          return parsed;
        } catch {
          await this.redisService
            .getClient()
            .del(reusedKey)
            .catch(() => undefined);
        }
      }
    }

    const domainLimit = this.configService.get<number>(
      'PUBLIC_SCAN_RATE_LIMIT_PER_DOMAIN_PER_HOUR',
      10,
    );
    const domainRate = await this.rateLimitService.consume(
      `ratelimit:public_scan:domain:${normalizedDomain}`,
      domainLimit,
      3600,
    );
    if (!domainRate.allowed) {
      this.logger.warn(
        `Public scan domain quota exceeded (domain=${normalizedDomain})`,
      );
      throw new PublicScanRateLimitError(
        'Too many recent scans for this domain. Please try again later.',
        domainRate.retryAfterSeconds,
      );
    }

    const maxConcurrent = this.configService.get<number>(
      'PUBLIC_SCAN_MAX_CONCURRENT_SCANS',
      5,
    );
    const activeForIp =
      await this.scanRepository.countActiveAnonymousScansByIpHash(
        requesterIpHash,
      );
    if (activeForIp >= maxConcurrent) {
      throw new PublicScanRateLimitError(
        'Maximum concurrent scans reached for your session. Please wait for current scans to finish.',
        60,
      );
    }

    const ttlHours = this.configService.get<number>(
      'PUBLIC_SCAN_TTL_HOURS',
      72,
    );
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
    // Inherit the HTTP request's id so the worker's logs trace back to it.
    const correlationId = getCorrelationId() ?? randomUUID();
    const { rawToken, tokenHash } = generateCapabilityToken();

    // Durable record is created BEFORE enqueueing the background job
    const createdScan = await this.scanRepository.createAnonymousScan({
      normalizedDomain,
      requesterIpHash,
      accessTokenHash: tokenHash,
      correlationId,
      expiresAt,
    });

    try {
      await this.scanQueue.enqueueScan({
        scanId: createdScan.id,
        normalizedDomain: createdScan.normalizedDomain,
        correlationId,
        requestedAt: createdScan.createdAt.toISOString(),
      });
    } catch (error) {
      const reason =
        error instanceof Error ? error.name : 'QueueSubmissionError';
      this.logger.error(
        `Failed to enqueue public scan=${createdScan.id} correlationId=${correlationId} reason=${reason}`,
      );
      await this.scanRepository.markFailed(
        createdScan.id,
        'Unable to queue scan for background processing',
      );
      throw new PublicScanQueueError();
    }

    this.logger.log(
      `Queued anonymous public scan=${createdScan.id} domain=${normalizedDomain} correlationId=${correlationId}`,
    );

    const result: CreatePublicScanResult = {
      scanId: createdScan.id,
      domain: createdScan.normalizedDomain,
      enteredDomain,
      status: createdScan.status,
      accessToken: rawToken,
      expiresAt: expiresAt.toISOString(),
      createdAt: createdScan.createdAt.toISOString(),
    };
    if (reuseWindowMinutes > 0 && this.redisService) {
      const reusedKey = `public-scan:reuse:${requesterIpHash}:${normalizedDomain}`;
      await this.redisService
        .getClient()
        .set(reusedKey, JSON.stringify(result), 'EX', reuseWindowMinutes * 60)
        .catch(() => undefined);
    }
    return result;
  }

  /** CAPTCHA escalation and per-IP limit for anonymous callers only. */
  private async enforceAnonymousGates(
    command: CreatePublicScanCommand,
    requesterIpHash: string,
  ): Promise<void> {
    const captchaEnabled = this.configService.get<boolean>(
      'CAPTCHA_ENABLED',
      false,
    );
    const captchaThreshold = this.configService.get<number>(
      'PUBLIC_SCAN_CAPTCHA_THRESHOLD_PER_HOUR',
      20,
    );
    let captchaRequired = captchaEnabled;
    if (captchaEnabled) {
      const captchaActivation = await this.rateLimitService.consume(
        `ratelimit:public_scan:captcha_activation:${requesterIpHash}`,
        captchaThreshold,
        3600,
      );
      captchaRequired = !captchaActivation.allowed;
    }
    if (captchaRequired) {
      const captchaResult = await this.captchaVerifier.verify(
        command.captchaToken,
        command.clientIp,
      );
      if (!captchaResult.passed) {
        throw new CaptchaChallengeRequiredError(
          captchaResult.reason ?? 'CAPTCHA verification failed',
        );
      }
    }

    const ipLimit = this.configService.get<number>(
      'PUBLIC_SCAN_RATE_LIMIT_PER_IP_PER_HOUR',
      20,
    );
    const ipRate = await this.rateLimitService.consume(
      `ratelimit:public_scan:ip:${requesterIpHash}`,
      ipLimit,
      3600,
    );
    if (!ipRate.allowed) {
      this.logger.warn(
        `Public scan IP rate limit exceeded (ipHashPrefix=${requesterIpHash.slice(0, 8)})`,
      );
      throw new PublicScanRateLimitError(
        'Too many scan requests from this IP address. Please try again later.',
        ipRate.retryAfterSeconds,
      );
    }
  }
}
