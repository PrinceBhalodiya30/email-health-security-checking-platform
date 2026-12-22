import { timingSafeEqual } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveIpHashSecret } from '../../../config/env.validation';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';
import {
  CAPTCHA_VERIFIER,
  CaptchaVerifier,
} from '../../../infrastructure/rate-limit/captcha-verifier.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import {
  AuthCaptchaRequiredError,
  AuthRateLimitError,
  EmailDeliveryFailedError,
  EmailDeliveryNotConfiguredError,
  GoogleOAuthFailedError,
  GoogleOAuthNotConfiguredError,
  InvalidMagicLinkError,
  RefreshTokenReuseError,
} from '../domain/auth.errors';
import {
  ActiveSessionRecord,
  AUTH_REPOSITORY,
  AuthenticatedUserProfileRecord,
  AuthRepositoryPort,
} from '../domain/auth.repository.port';
import {
  generateNumericOtp,
  generateAccessToken,
  generateOpaqueToken,
  getAccessTokenIssuedAt,
  hashIp,
  isValidOpaqueTokenFormat,
  SessionCredentials,
  sha256Hex,
} from '../domain/auth.types';
import { DisposableEmailService } from './disposable-email.service';
import { EmailNormalisationService } from './email-normalisation.service';

export interface RequestMagicLinkInput {
  email: string;
  clientIp: string;
  captchaToken?: string;
  correlationId?: string;
}

export interface VerifyMagicLinkInput {
  token?: string;
  email?: string;
  otp?: string;
  clientIp: string;
  userAgent: string | null;
}

export interface AuthSessionResult {
  session: ActiveSessionRecord;
  credentials: SessionCredentials;
}

const GENERIC_MAGIC_LINK_RESPONSE = {
  message:
    'If your email address is eligible, a sign-in link and code have been sent.',
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly emailNormalisation: EmailNormalisationService,
    private readonly disposableEmail: DisposableEmailService,
    private readonly rateLimitService: RateLimitService,
    private readonly configService: ConfigService,
    @Inject(CAPTCHA_VERIFIER)
    private readonly captchaVerifier: CaptchaVerifier,
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider: EmailProvider,
    @Inject(AUTH_REPOSITORY)
    private readonly authRepository: AuthRepositoryPort,
  ) {}

  async requestMagicLink(
    input: RequestMagicLinkInput,
  ): Promise<{ message: string }> {
    const normalised = this.emailNormalisation.normalise(input.email);

    const captchaResult = await this.captchaVerifier.verify(
      input.captchaToken,
      input.clientIp,
    );
    if (!captchaResult.passed) {
      throw new AuthCaptchaRequiredError(
        captchaResult.reason ?? 'CAPTCHA verification failed.',
      );
    }

    const ipSecret = resolveIpHashSecret(this.configService);
    const ipHash = hashIp(input.clientIp, ipSecret);
    const emailHash = sha256Hex(normalised.email);

    const ipRate = await this.rateLimitService.consume(
      `ratelimit:auth:ip:${ipHash}`,
      15,
      3600,
    );
    if (!ipRate.allowed) {
      throw new AuthRateLimitError(
        'Too many sign-in requests. Please try again later.',
        ipRate.retryAfterSeconds,
      );
    }

    const emailRate = await this.rateLimitService.consume(
      `ratelimit:auth:email:${emailHash}`,
      5,
      900,
    );
    if (!emailRate.allowed) {
      throw new AuthRateLimitError(
        'Too many sign-in requests for this email. Please try again later.',
        emailRate.retryAfterSeconds,
      );
    }

    const disposable = await this.disposableEmail.checkDomain(
      normalised.domain,
    );
    if (disposable.isDisposable) {
      // Safe non-enumerating response: do not create account, send email, or disclose detection details
      await this.authRepository.recordAuditEvent({
        actorIpHash: ipHash,
        action: 'auth.magic_link_blocked_policy',
        entityType: 'magic_link',
        after: {
          domain: normalised.domain,
          reasonCode: disposable.reasonCode,
          detectionStatus: disposable.detectionStatus,
          listVersion: disposable.listVersion,
        },
      });
      return GENERIC_MAGIC_LINK_RESPONSE;
    }

    if (
      this.authRepository.isUserSuspendedByEmail &&
      (await this.authRepository.isUserSuspendedByEmail(normalised.email))
    ) {
      // Preserve non-enumeration while avoiding sending unusable sign-in emails.
      await this.authRepository.recordAuditEvent({
        actorIpHash: ipHash,
        action: 'auth.magic_link_suppressed_suspended',
        entityType: 'magic_link',
        after: { domain: normalised.domain },
      });
      return GENERIC_MAGIC_LINK_RESPONSE;
    }

    const rawToken = generateOpaqueToken(32);
    const otp = generateNumericOtp();
    const tokenHash = sha256Hex(rawToken);
    const otpHash = sha256Hex(otp);

    const ttlMinutes = this.configService.get<number>(
      'AUTH_MAGIC_LINK_TTL_MINUTES',
      15,
    );
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
    const existingUserId = await this.authRepository.findUserIdByEmail(
      normalised.email,
    );

    await this.authRepository.createMagicLinkToken({
      userId: existingUserId,
      email: normalised.email,
      tokenHash,
      otpHash,
      purpose: 'LOGIN',
      expiresAt,
      ipHash,
    });

    const appUrl = this.configService.get<string>(
      'APP_PUBLIC_URL',
      'http://localhost:3001',
    );
    const verifyUrl = `${appUrl.replace(/\/$/, '')}/login?token=${encodeURIComponent(rawToken)}`;

    const delivery = await this.emailProvider.sendEmail({
      to: normalised.email,
      subject: 'Your sign-in link and verification code',
      textBody: `Sign in using your one-time code: ${otp}\n\nOr open this link (expires in ${ttlMinutes} minutes): ${verifyUrl}\n\nIf you did not request this, you can safely ignore this email.`,
      correlationId: input.correlationId,
    });

    if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
      await this.authRepository.recordAuditEvent({
        actorIpHash: ipHash,
        action: 'auth.magic_link_delivery_failed',
        entityType: 'magic_link',
        after: {
          domain: normalised.domain,
          status: delivery.status ?? 'FAILED',
        },
      });
      if (delivery.status === 'NOT_CONFIGURED') {
        throw new EmailDeliveryNotConfiguredError();
      }
      throw new EmailDeliveryFailedError();
    }

    return GENERIC_MAGIC_LINK_RESPONSE;
  }

  async verifyMagicLink(
    input: VerifyMagicLinkInput,
  ): Promise<AuthSessionResult> {
    const ipSecret = resolveIpHashSecret(this.configService);
    const ipHash = hashIp(input.clientIp, ipSecret);

    const ipLimit = this.configService.get<number>(
      'AUTH_VERIFY_RATE_LIMIT_PER_IP',
      30,
    );
    const ipRate = await this.rateLimitService.consume(
      `ratelimit:auth:verify:ip:${ipHash}`,
      ipLimit,
      900,
    );
    if (!ipRate.allowed) {
      throw new AuthRateLimitError(
        'Too many verification attempts. Please try again later.',
        ipRate.retryAfterSeconds,
      );
    }

    if (input.token) {
      if (!isValidOpaqueTokenFormat(input.token)) {
        throw new InvalidMagicLinkError();
      }
      const credentials = this.generateSessionCredentials();
      const session =
        await this.authRepository.consumeMagicLinkAndCreateSession({
          tokenHash: sha256Hex(input.token),
          purpose: 'LOGIN',
          accessTokenHash: sha256Hex(credentials.accessToken),
          refreshTokenHash: sha256Hex(credentials.refreshToken),
          sessionExpiresAt: credentials.expiresAt,
          userAgent: input.userAgent,
          ipHash,
        });
      return { session, credentials };
    }

    if (input.email && input.otp) {
      return this.verifyOtpChallenge(
        input.email,
        input.otp,
        ipHash,
        input.userAgent,
      );
    }

    throw new InvalidMagicLinkError();
  }

  private async verifyOtpChallenge(
    rawEmail: string,
    rawOtp: string,
    ipHash: string,
    userAgent: string | null,
  ): Promise<AuthSessionResult> {
    let normalisedEmail: string;
    try {
      normalisedEmail = this.emailNormalisation.normalise(rawEmail).email;
    } catch {
      throw new InvalidMagicLinkError();
    }

    const emailLimit = this.configService.get<number>(
      'AUTH_VERIFY_RATE_LIMIT_PER_EMAIL',
      10,
    );
    const emailHash = sha256Hex(normalisedEmail);
    const emailRate = await this.rateLimitService.consume(
      `ratelimit:auth:verify:email:${emailHash}`,
      emailLimit,
      900,
    );
    if (!emailRate.allowed) {
      throw new AuthRateLimitError(
        'Too many verification attempts. Please try again later.',
        emailRate.retryAfterSeconds,
      );
    }

    const trimmedOtp = rawOtp.trim();
    if (!/^\d{6}$/.test(trimmedOtp)) {
      await this.recordOtpVerificationFailure(normalisedEmail);
      throw new InvalidMagicLinkError();
    }

    const credentials = this.generateSessionCredentials();
    try {
      const session =
        await this.authRepository.consumeMagicLinkAndCreateSession({
          email: normalisedEmail,
          otpHash: sha256Hex(trimmedOtp),
          purpose: 'LOGIN',
          accessTokenHash: sha256Hex(credentials.accessToken),
          refreshTokenHash: sha256Hex(credentials.refreshToken),
          sessionExpiresAt: credentials.expiresAt,
          userAgent,
          ipHash,
        });
      return { session, credentials };
    } catch (error) {
      if (error instanceof InvalidMagicLinkError) {
        await this.recordOtpVerificationFailure(normalisedEmail);
      }
      throw error;
    }
  }

  private async recordOtpVerificationFailure(
    normalisedEmail: string,
  ): Promise<void> {
    const activeTokenId =
      await this.authRepository.findLatestActiveMagicLinkIdByEmail?.(
        normalisedEmail,
        'LOGIN',
      );
    if (!activeTokenId) {
      return;
    }

    const maxFailedAttempts = this.configService.get<number>(
      'AUTH_VERIFY_MAX_FAILED_ATTEMPTS_PER_CODE',
      5,
    );
    const ttlMinutes = this.configService.get<number>(
      'AUTH_MAGIC_LINK_TTL_MINUTES',
      15,
    );
    const failResult = await this.rateLimitService.consume(
      `ratelimit:auth:verify:fail:${activeTokenId}`,
      maxFailedAttempts,
      ttlMinutes * 60,
    );
    if (failResult.current >= maxFailedAttempts || !failResult.allowed) {
      await this.authRepository.invalidateMagicLinkTokenById?.(activeTokenId);
    }
  }

  buildGoogleOAuthAuthorizeUrl(): { url: string; state: string } {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID', '');
    const clientSecret = this.configService.get<string>(
      'GOOGLE_CLIENT_SECRET',
      '',
    );
    if (!clientId || !clientSecret) {
      throw new GoogleOAuthNotConfiguredError();
    }

    const redirectUri = this.resolveGoogleRedirectUri();
    const state = generateOpaqueToken(24);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });

    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      state,
    };
  }

  async completeGoogleOAuth(input: {
    code: string;
    state: string;
    expectedState: string | undefined;
    clientIp: string;
    userAgent: string | null;
  }): Promise<AuthSessionResult> {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID', '');
    const clientSecret = this.configService.get<string>(
      'GOOGLE_CLIENT_SECRET',
      '',
    );
    if (!clientId || !clientSecret) {
      throw new GoogleOAuthNotConfiguredError();
    }

    if (
      !input.state ||
      !input.expectedState ||
      input.state.length !== input.expectedState.length ||
      !timingSafeEqual(
        Buffer.from(input.state),
        Buffer.from(input.expectedState),
      )
    ) {
      throw new GoogleOAuthFailedError('Invalid OAuth state parameter.');
    }

    const redirectUri = this.resolveGoogleRedirectUri();
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: input.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!tokenResponse.ok) {
      throw new GoogleOAuthFailedError('Google token exchange failed.');
    }

    const tokenJson = (await tokenResponse.json()) as {
      access_token?: string;
    };
    if (!tokenJson.access_token) {
      throw new GoogleOAuthFailedError('Google access token missing.');
    }

    const userInfoRes = await fetch(
      'https://openidconnect.googleapis.com/v1/userinfo',
      {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!userInfoRes.ok) {
      throw new GoogleOAuthFailedError('Failed to fetch Google user profile.');
    }

    const profile = (await userInfoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    if (!profile.sub || !profile.email || profile.email_verified !== true) {
      throw new GoogleOAuthFailedError(
        'Google account email is missing or unverified.',
      );
    }

    const normalised = this.emailNormalisation.normalise(profile.email);
    const ipSecret = resolveIpHashSecret(this.configService);
    const ipHash = hashIp(input.clientIp, ipSecret);
    const credentials = this.generateSessionCredentials();

    const session = await this.authRepository.loginWithGoogleOAuth({
      email: normalised.email,
      googleSub: profile.sub,
      name: profile.name ?? null,
      accessTokenHash: sha256Hex(credentials.accessToken),
      refreshTokenHash: sha256Hex(credentials.refreshToken),
      sessionExpiresAt: credentials.expiresAt,
      userAgent: input.userAgent,
      ipHash,
    });

    return { session, credentials };
  }

  async refreshSession(
    rawRefreshToken: string,
    recordActivity = false,
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken || !isValidOpaqueTokenFormat(rawRefreshToken)) {
      throw new UnauthorizedException('Invalid refresh token.');
    }

    const credentials = this.generateSessionCredentials();
    const outcome = await this.authRepository.rotateRefreshToken({
      currentRefreshHash: sha256Hex(rawRefreshToken),
      newAccessHash: sha256Hex(credentials.accessToken),
      newRefreshHash: sha256Hex(credentials.refreshToken),
      recordActivity,
    });

    if (outcome === 'REUSE_DETECTED') {
      this.logger.warn(
        'Refresh token reuse detected; affected session revoked.',
      );
      throw new RefreshTokenReuseError();
    }

    if (!outcome) {
      throw new UnauthorizedException('Refresh session expired or revoked.');
    }

    return { session: outcome, credentials };
  }

  async logout(sessionId: string, userId: string): Promise<void> {
    await this.authRepository.revokeSessionById(sessionId, userId);
  }

  async deleteAccount(userId: string): Promise<void> {
    await this.authRepository.softDeleteUserAccount?.(userId);
  }

  getCurrentUserProfile(
    userId: string,
  ): Promise<AuthenticatedUserProfileRecord> {
    return this.authRepository.findUserProfileById(userId);
  }

  async authenticateAccessToken(
    rawAccessToken: string,
    recordActivity = false,
  ): Promise<ActiveSessionRecord | null> {
    if (!rawAccessToken || !isValidOpaqueTokenFormat(rawAccessToken)) {
      return null;
    }

    const issuedAt = getAccessTokenIssuedAt(rawAccessToken);
    if (issuedAt === null) {
      return null;
    }

    const accessTtlMinutes = this.configService.get<number>(
      'AUTH_ACCESS_TOKEN_TTL_MINUTES',
      15,
    );
    const tokenAgeMs = Date.now() - issuedAt;
    if (tokenAgeMs < 0 || tokenAgeMs >= accessTtlMinutes * 60 * 1000) {
      return null;
    }

    return this.authRepository.findActiveSessionByAccessTokenHash(
      sha256Hex(rawAccessToken),
      recordActivity,
    );
  }

  private resolveGoogleRedirectUri(): string {
    const explicit = this.configService.get<string>('GOOGLE_REDIRECT_URI', '');
    if (explicit) {
      return explicit;
    }
    const apiBase = this.configService.get<string>(
      'API_PUBLIC_URL',
      'http://localhost:3000',
    );
    return `${apiBase.replace(/\/$/, '')}/api/auth/google/callback`;
  }

  private generateSessionCredentials(): SessionCredentials {
    const refreshDays = this.configService.get<number>(
      'AUTH_REFRESH_TOKEN_TTL_DAYS',
      30,
    );
    return {
      accessToken: generateAccessToken(),
      refreshToken: generateOpaqueToken(32),
      csrfToken: generateOpaqueToken(24),
      expiresAt: new Date(Date.now() + refreshDays * 24 * 3600 * 1000),
    };
  }
}
