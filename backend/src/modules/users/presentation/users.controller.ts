import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import type { CookieOptions, Response } from 'express';
import { DataExportService } from '../application/data-export.service';
import { UsersService } from '../application/users.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  ACCESS_COOKIE_NAME,
  AuthGuard,
  CSRF_COOKIE_NAME,
  CurrentUser,
  REFRESH_COOKIE_NAME,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  DeleteAccountDto,
  UpdateUserProfileDto,
  UserProfileViewDto,
  UserSessionViewDto,
} from './dto/users.dto';

@ApiTags('users')
@Controller('users')
@UseGuards(AuthGuard, CsrfGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly dataExportService: DataExportService,
    private readonly configService: ConfigService,
  ) {}

  @Get('me/export')
  @ApiOperation({
    summary:
      'Download a JSON export of your own personal data (3 per day, audited)',
  })
  async exportMyData(
    @CurrentUser() ctx: AuthenticatedContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.dataExportService.exportForUser(ctx.userId);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sendora-my-data-${data.exportedAt.slice(0, 10)}.json"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return data;
  }

  @Get('me')
  @ApiOperation({ summary: 'Retrieve current authenticated user profile' })
  async getMe(
    @CurrentUser() ctx: AuthenticatedContext,
  ): Promise<UserProfileViewDto> {
    const user = await this.usersService.getProfile(ctx.userId);

    return plainToInstance(
      UserProfileViewDto,
      {
        id: user.id,
        email: user.email,
        name: user.name,
        companyName: user.company_name,
        platformRole: user.role,
        marketingOptIn: user.marketing_opt_in,
        emailVerifiedAt: user.email_verified_at?.toISOString() ?? null,
        lastLoginAt: user.last_login_at?.toISOString() ?? null,
      },
      { excludeExtraneousValues: true },
    );
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update permitted profile fields for current user' })
  async updateMe(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateUserProfileDto,
  ): Promise<UserProfileViewDto> {
    const updated = await this.usersService.updateProfile(ctx.userId, dto);

    return plainToInstance(
      UserProfileViewDto,
      {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        companyName: updated.company_name,
        platformRole: updated.role,
        marketingOptIn: updated.marketing_opt_in,
        emailVerifiedAt: updated.email_verified_at?.toISOString() ?? null,
        lastLoginAt: updated.last_login_at?.toISOString() ?? null,
      },
      { excludeExtraneousValues: true },
    );
  }

  @Get('me/sessions')
  @ApiOperation({ summary: 'List active sessions for current user' })
  async listSessions(
    @CurrentUser() ctx: AuthenticatedContext,
  ): Promise<UserSessionViewDto[]> {
    const rows = await this.usersService.listActiveSessions(ctx.userId);

    return rows.map((row) =>
      plainToInstance(
        UserSessionViewDto,
        {
          id: row.id,
          userAgent: row.user_agent,
          createdAt: row.created_at.toISOString(),
          lastSeenAt: row.last_seen_at?.toISOString() ?? null,
          expiresAt: row.expires_at.toISOString(),
          isCurrent: row.id === ctx.sessionId,
        },
        { excludeExtraneousValues: true },
      ),
    );
  }

  @Delete('me/sessions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke all active sessions except the current session',
  })
  async revokeOtherSessions(
    @CurrentUser() ctx: AuthenticatedContext,
  ): Promise<{ revokedCount: number }> {
    return this.usersService.revokeOtherSessions(ctx.userId, ctx.sessionId);
  }

  @Delete('me/sessions/:sessionId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a specific session owned by current user' })
  async revokeSession(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ): Promise<{ revoked: true }> {
    await this.usersService.revokeSession(ctx.userId, sessionId);
    return { revoked: true };
  }

  @Delete('me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Soft-delete the authenticated account and revoke access',
  })
  async deleteAccount(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.usersService.deleteAccount(
      ctx.userId,
      dto.confirm,
    );
    this.clearSessionCookies(res);
    return result;
  }

  /** Mirrors AuthController.clearSessionCookies (same names, paths, flags). */
  private clearSessionCookies(res: Response): void {
    const base = (httpOnly: boolean): CookieOptions => {
      const domain = this.configService
        .get<string>('AUTH_COOKIE_DOMAIN', '')
        .trim();
      return {
        httpOnly,
        secure:
          this.configService.get<string>('NODE_ENV', 'development') ===
          'production',
        sameSite: 'lax',
        ...(domain ? { domain } : {}),
      };
    };
    res.clearCookie(ACCESS_COOKIE_NAME, { ...base(true), path: '/api' });
    res.clearCookie(REFRESH_COOKIE_NAME, {
      ...base(true),
      path: '/api/auth',
    });
    res.clearCookie(CSRF_COOKIE_NAME, { ...base(false), path: '/' });
  }
}
