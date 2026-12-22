import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { CookieOptions, Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthService } from '../application/auth.service';
import {
  AuthCaptchaRequiredError,
  AuthRateLimitError,
  EmailDeliveryFailedError,
  EmailDeliveryNotConfiguredError,
  GoogleOAuthFailedError,
  GoogleOAuthNotConfiguredError,
  InvalidEmailError,
  InvalidMagicLinkError,
  RefreshTokenReuseError,
} from '../domain/auth.errors';
import { AuthenticatedContext, SessionCredentials } from '../domain/auth.types';
import {
  ACCESS_COOKIE_NAME,
  AuthenticatedRequest,
  AuthGuard,
  CSRF_COOKIE_NAME,
  CurrentUser,
  REFRESH_COOKIE_NAME,
} from './guards/auth.guard';
import { CsrfGuard } from './guards/csrf.guard';
import {
  AuthUserViewDto,
  GoogleOAuthCallbackQueryDto,
  RequestMagicLinkDto,
  VerifyMagicLinkDto,
} from './dto/auth.dto';
import { DeleteAccountDto } from '../../users/presentation/dto/users.dto';

const OAUTH_STATE_COOKIE = 'ehp_oauth_state';
const OAUTH_WINDOW_SECONDS = 60;
const OAUTH_IP_LIMIT = 20;
const REFRESH_WINDOW_SECONDS = 60;
const REFRESH_IP_LIMIT = 60;
const REFRESH_SESSION_LIMIT = 10;

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly rateLimitService: RateLimitService,
  ) {}

  @Post('magic-link')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a passwordless magic link and 6-digit code',
  })
  async requestMagicLink(
    @Body() dto: RequestMagicLinkDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ message: string }> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    try {
      return await this.authService.requestMagicLink({
        email: dto.email,
        clientIp,
        captchaToken: dto.captchaToken,
      });
    } catch (error) {
      if (
        error instanceof InvalidEmailError ||
        error instanceof AuthCaptchaRequiredError
      ) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof AuthRateLimitError) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: error.message,
            retryAfterSeconds: error.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (
        error instanceof EmailDeliveryNotConfiguredError ||
        error instanceof EmailDeliveryFailedError
      ) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a magic-link token or 6-digit OTP code' })
  @ApiTooManyRequestsResponse({
    description: 'Too many verification attempts; Retry-After header included',
  })
  async verifyMagicLink(
    @Body() dto: VerifyMagicLinkDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUserViewDto; csrfToken: string }> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const userAgent = req.headers['user-agent'] ?? null;

    try {
      const result = await this.authService.verifyMagicLink({
        token: dto.token,
        email: dto.email,
        otp: dto.otp,
        clientIp,
        userAgent,
      });

      this.setSessionCookies(res, result.credentials, result.session.expiresAt);

      const userView = plainToInstance(
        AuthUserViewDto,
        {
          id: result.session.user.id,
          email: result.session.user.email,
          name: result.session.user.name,
          companyName: result.session.user.companyName,
          platformRole: result.session.user.role,
          emailVerifiedAt:
            result.session.user.emailVerifiedAt?.toISOString() ?? null,
        },
        { excludeExtraneousValues: true },
      );

      return { user: userView, csrfToken: result.credentials.csrfToken };
    } catch (error) {
      if (error instanceof AuthRateLimitError) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: error.message,
            retryAfterSeconds: error.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (
        error instanceof InvalidMagicLinkError ||
        error instanceof InvalidEmailError
      ) {
        throw new UnauthorizedException(error.message);
      }
      throw error;
    }
  }

  @Get('google')
  @ApiOperation({ summary: 'Start Google OAuth 2.0 / OIDC login' })
  @ApiTooManyRequestsResponse({
    description: 'Too many Google OAuth attempts; Retry-After header included',
  })
  async startGoogleOAuth(
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.enforceOAuthRateLimit(req, res, 'start');
    try {
      const { url, state } = this.authService.buildGoogleOAuthAuthorizeUrl();
      res.cookie(OAUTH_STATE_COOKIE, state, {
        ...this.baseCookieOptions(true),
        path: '/api/auth/google',
        maxAge: 5 * 60 * 1000,
      });
      res.redirect(url);
    } catch (error) {
      if (error instanceof GoogleOAuthNotConfiguredError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  @Get('google/callback')
  @ApiOperation({ summary: 'Handle Google OAuth callback and issue session' })
  @ApiTooManyRequestsResponse({
    description: 'Too many Google OAuth attempts; Retry-After header included',
  })
  async googleOAuthCallback(
    @Query() query: GoogleOAuthCallbackQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    await this.enforceOAuthRateLimit(req, res, 'callback');
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const userAgent = req.headers['user-agent'] ?? null;
    const expectedState = req.cookies?.[OAUTH_STATE_COOKIE];

    res.clearCookie(OAUTH_STATE_COOKIE, {
      ...this.baseCookieOptions(true),
      path: '/api/auth/google',
    });

    const loginErrorRedirect = (code: string): void => {
      const appUrl = this.configService.get<string>(
        'APP_PUBLIC_URL',
        'http://localhost:3001',
      );
      res.redirect(
        `${appUrl.replace(/\/$/, '')}/login?error=${encodeURIComponent(code)}`,
      );
    };

    if (!query.code || !query.state) {
      loginErrorRedirect('google_incomplete');
      return;
    }

    try {
      const result = await this.authService.completeGoogleOAuth({
        code: query.code,
        state: query.state,
        expectedState,
        clientIp,
        userAgent,
      });
      this.setSessionCookies(res, result.credentials, result.session.expiresAt);

      const appUrl = this.configService.get<string>(
        'APP_PUBLIC_URL',
        'http://localhost:3001',
      );
      const targetPath =
        result.session.user.role === 'ADMIN' ? '/admin' : '/dashboard';
      res.redirect(`${appUrl.replace(/\/$/, '')}${targetPath}`);
    } catch (error) {
      if (error instanceof GoogleOAuthNotConfiguredError) {
        loginErrorRedirect('google_unavailable');
        return;
      }
      if (error instanceof GoogleOAuthFailedError) {
        loginErrorRedirect('google_failed');
        return;
      }
      throw error;
    }
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  @ApiOperation({
    summary: 'Rotate refresh token and issue new session cookies',
  })
  async refresh(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ refreshed: true; csrfToken: string }> {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token is missing.');
    }

    await this.enforceRefreshRateLimit(req, res, refreshToken);

    try {
      const result = await this.authService.refreshSession(
        refreshToken,
        req.headers['x-user-activity'] === 'true',
      );
      this.setSessionCookies(res, result.credentials, result.session.expiresAt);
      return { refreshed: true, csrfToken: result.credentials.csrfToken };
    } catch (error) {
      this.clearSessionCookies(res);
      if (error instanceof RefreshTokenReuseError) {
        throw new UnauthorizedException(error.message);
      }
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, CsrfGuard)
  @ApiOperation({ summary: 'Revoke current session and clear auth cookies' })
  async logout(
    @CurrentUser() user: AuthenticatedContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ loggedOut: true }> {
    await this.authService.logout(user.sessionId, user.userId);
    this.clearSessionCookies(res);
    return { loggedOut: true };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiOperation({
    summary: 'Get authenticated user profile',
  })
  async me(@CurrentUser() ctx: AuthenticatedContext): Promise<AuthUserViewDto> {
    const user = await this.authService.getCurrentUserProfile(ctx.userId);

    return plainToInstance(
      AuthUserViewDto,
      {
        id: user.id,
        email: user.email,
        name: user.name,
        companyName: user.companyName,
        platformRole: user.role,
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      },
      { excludeExtraneousValues: true },
    );
  }

  @Delete('me')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, CsrfGuard)
  @ApiOperation({
    summary: 'Soft-delete current user account and revoke all active sessions',
  })
  async deleteMe(
    @CurrentUser() user: AuthenticatedContext,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ deleted: true }> {
    if (dto.confirm !== true) {
      throw new BadRequestException(
        'Explicit confirmation (confirm: true) is required to delete your account.',
      );
    }
    await this.authService.deleteAccount(user.userId);
    this.clearSessionCookies(res);
    return { deleted: true };
  }

  /**
   * Per-IP throttle for Google OAuth initiation and callback endpoints.
   */
  private async enforceOAuthRateLimit(
    req: Request,
    res: Response,
    action: 'start' | 'callback',
  ): Promise<void> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await this.rateLimitService.consume(
      `ratelimit:auth:google:${action}:${clientIp}`,
      OAUTH_IP_LIMIT,
      OAUTH_WINDOW_SECONDS,
    );
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many Google sign-in attempts. Please retry shortly.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Per-IP and per-session throttle for token rotation. The session bucket is
   * keyed by a hash of the refresh token so the raw credential never reaches
   * Redis keys or logs.
   */
  private async enforceRefreshRateLimit(
    req: Request,
    res: Response,
    refreshToken: string,
  ): Promise<void> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const sessionKey = createHash('sha256')
      .update(refreshToken)
      .digest('hex')
      .slice(0, 32);
    const checks = [
      await this.rateLimitService.consume(
        `ratelimit:auth:refresh:ip:${clientIp}`,
        REFRESH_IP_LIMIT,
        REFRESH_WINDOW_SECONDS,
      ),
      await this.rateLimitService.consume(
        `ratelimit:auth:refresh:session:${sessionKey}`,
        REFRESH_SESSION_LIMIT,
        REFRESH_WINDOW_SECONDS,
      ),
    ];
    const blocked = checks.find((c) => !c.allowed);
    if (blocked) {
      res.setHeader('Retry-After', String(blocked.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many session refresh attempts. Please retry shortly.',
          retryAfterSeconds: blocked.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private baseCookieOptions(httpOnly: boolean): CookieOptions {
    const isProd =
      this.configService.get<string>('NODE_ENV', 'development') ===
      'production';
    const domain = this.configService
      .get<string>('AUTH_COOKIE_DOMAIN', '')
      .trim();

    return {
      httpOnly,
      secure: isProd,
      sameSite: 'lax',
      ...(domain ? { domain } : {}),
    };
  }

  private setSessionCookies(
    res: Response,
    credentials: SessionCredentials,
    sessionExpiresAt?: Date,
  ): void {
    const accessMinutes = this.configService.get<number>(
      'AUTH_ACCESS_TOKEN_TTL_MINUTES',
      15,
    );
    const refreshDays = this.configService.get<number>(
      'AUTH_REFRESH_TOKEN_TTL_DAYS',
      30,
    );
    const maxRefreshMs = refreshDays * 24 * 3600 * 1000;
    const remainingSessionMs = sessionExpiresAt
      ? Math.max(
          0,
          Math.min(maxRefreshMs, sessionExpiresAt.getTime() - Date.now()),
        )
      : maxRefreshMs;

    res.cookie(ACCESS_COOKIE_NAME, credentials.accessToken, {
      ...this.baseCookieOptions(true),
      path: '/api',
      maxAge: accessMinutes * 60 * 1000,
    });

    res.cookie(REFRESH_COOKIE_NAME, credentials.refreshToken, {
      ...this.baseCookieOptions(true),
      path: '/api/auth',
      maxAge: remainingSessionMs,
    });

    res.cookie(CSRF_COOKIE_NAME, credentials.csrfToken, {
      ...this.baseCookieOptions(false),
      path: '/',
      maxAge: remainingSessionMs,
    });
  }

  private clearSessionCookies(res: Response): void {
    res.clearCookie(ACCESS_COOKIE_NAME, {
      ...this.baseCookieOptions(true),
      path: '/api',
    });
    res.clearCookie(REFRESH_COOKIE_NAME, {
      ...this.baseCookieOptions(true),
      path: '/api/auth',
    });
    res.clearCookie(CSRF_COOKIE_NAME, {
      ...this.baseCookieOptions(false),
      path: '/',
    });
  }
}
