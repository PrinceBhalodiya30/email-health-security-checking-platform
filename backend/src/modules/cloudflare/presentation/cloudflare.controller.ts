import { StrictBoolean } from '../../../common/dto/strict-boolean.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transform } from 'class-transformer';
import type { Response } from 'express';
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { AuthService } from '../../auth/application/auth.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  ACCESS_COOKIE_NAME,
  AuthenticatedRequest,
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  CLOUDFLARE_ACTIONS,
  CloudflareAction,
  CloudflareService,
} from '../application/cloudflare.service';
import { FixParamsDto, toFixRequest } from './fix-params.dto';

export class ConnectCloudflareDto {
  @ApiProperty({ description: 'Cloudflare API token with Zone:DNS:Edit' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().replace(/^Bearer\s+/i, '') : value,
  )
  @IsString()
  @Length(20, 200)
  @Matches(/^[A-Za-z0-9_-]+$/)
  token!: string;

  @ApiPropertyOptional({ description: 'A name for this connection' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}

export class ConnectionQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  connectionId?: string;
}

export class OAuthStartQuery {
  @ApiPropertyOptional({ description: 'A name for this connection' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}

export class OAuthCallbackQuery {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  error?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  error_description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  error_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  scope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  iss?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  session_state?: string;
}

export class SelectZoneDto {
  @ApiProperty({ description: 'Cloudflare zone id from the zone list' })
  @IsString()
  @Matches(/^[A-Za-z0-9]{16,64}$/)
  zoneId!: string;

  @ApiPropertyOptional({
    description: 'Which workspace connection holds the zone',
  })
  @IsOptional()
  @IsUUID()
  connectionId?: string;
}

export class CloudflareFixDto extends FixParamsDto {
  @ApiProperty({ enum: CLOUDFLARE_ACTIONS })
  @IsIn([...CLOUDFLARE_ACTIONS])
  action!: CloudflareAction;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 40)
  service?: string;
}

export class CloudflareApplyDto extends CloudflareFixDto {
  @ApiProperty()
  @StrictBoolean()
  confirm!: boolean;
}

@ApiTags('cloudflare')
@Controller('workspaces/:workspaceId/cloudflare')
@UseGuards(AuthGuard, CsrfGuard)
export class CloudflareConnectionController {
  constructor(private readonly cf: CloudflareService) {}

  @Get()
  @ApiOperation({
    summary: 'Cloudflare connection status (never returns the token)',
  })
  status(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.status(ctx.userId, id);
  }

  @Put()
  @ApiOperation({ summary: 'Connect a Cloudflare API token (OWNER/ADMIN)' })
  connect(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: ConnectCloudflareDto,
  ) {
    return this.cf.connect(ctx.userId, id, dto.token, dto.label);
  }

  @Delete()
  @ApiOperation({
    summary: 'Disconnect and delete the stored secrets (OWNER/ADMIN)',
  })
  disconnect(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() q: ConnectionQuery,
  ) {
    return this.cf.disconnect(ctx.userId, id, q.connectionId);
  }

  @Get('oauth/start')
  @ApiOperation({
    summary:
      'Start Sign in with Cloudflare (OWNER/ADMIN); returns the URL to open',
  })
  oauthStart(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() q: OAuthStartQuery,
  ) {
    return this.cf.oauthStart(ctx.userId, id, q.label);
  }
}

/**
 * Where Cloudflare sends the browser back after sign-in. It carries only the
 * one-time `state`; the signed-in session must match the user who started it.
 */
@ApiTags('cloudflare')
@Controller('cloudflare/oauth')
export class CloudflareOAuthCallbackController {
  constructor(
    private readonly cf: CloudflareService,
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Get('callback')
  @ApiOperation({ summary: 'Sign in with Cloudflare redirect target' })
  async callback(
    @Req() req: AuthenticatedRequest,
    @Query() q: OAuthCallbackQuery,
    @Res() res: Response,
  ) {
    let base = this.config.get<string>(
      'APP_PUBLIC_URL',
      'http://localhost:3001',
    );
    while (base.endsWith('/')) {
      base = base.slice(0, -1);
    }
    const url = new URL(`${base}/dashboard/cloudflare`);

    const rawToken = this.extractCallbackToken(req);

    const session = rawToken
      ? await this.authService.authenticateAccessToken(rawToken)
      : null;

    if (!session) {
      url.searchParams.set('oauth', 'error');
      url.searchParams.set('reason', 'session_expired');
      res.redirect(302, url.toString());
      return;
    }

    const result = await this.cf.oauthCallback(session.user.id, q);
    url.searchParams.set('oauth', result.status);
    if (result.workspaceId) {
      url.searchParams.set('workspaceId', result.workspaceId);
    }
    if (result.reason) {
      url.searchParams.set('reason', result.reason);
    }
    res.redirect(302, url.toString());
  }

  private extractCallbackToken(req: AuthenticatedRequest): string | null {
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.length > 0) {
      return cookieToken;
    }
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice('Bearer '.length).trim();
    }
    return null;
  }
}

@ApiTags('cloudflare')
@Controller('domains/:domainId/cloudflare')
@UseGuards(AuthGuard, CsrfGuard)
export class CloudflareFixController {
  constructor(private readonly cf: CloudflareService) {}

  @Get()
  @ApiOperation({
    summary: 'Cloudflare connection and bound zone for a domain (no token)',
  })
  state(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.domainState(ctx.userId, id);
  }

  @Get('zones')
  @ApiOperation({
    summary: 'Zones the connected token can see that could hold this domain',
  })
  zones(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() q: ConnectionQuery,
  ) {
    return this.cf.zonesFor(ctx.userId, id, q.connectionId);
  }

  @Put('zone')
  @ApiOperation({
    summary:
      'Bind a Cloudflare zone to this domain after checking ownership and permissions',
  })
  selectZone(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: SelectZoneDto,
  ) {
    return this.cf.selectZone(ctx.userId, id, dto.zoneId, dto.connectionId);
  }

  @Get('fixes')
  @ApiOperation({ summary: 'Supported one-click DNS fixes for this domain' })
  fixes(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.fixes(ctx.userId, id);
  }

  @Get('history')
  @ApiOperation({ summary: 'DNS changes applied through Cloudflare' })
  history(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.history(ctx.userId, id);
  }

  @Post('plan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview a one-click DNS fix (no changes made)' })
  plan(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CloudflareFixDto,
  ) {
    return this.cf.plan(ctx.userId, id, toFixRequest(dto));
  }

  @Post('apply')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Apply a one-click DNS fix (requires confirm=true)',
  })
  apply(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CloudflareApplyDto,
  ) {
    if (dto.confirm !== true) {
      throw new BadRequestException(
        'Set confirm to true to apply this change.',
      );
    }
    return this.cf.apply(ctx.userId, id, toFixRequest(dto));
  }

  @Post('changes/:changeId/rollback')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Roll back an applied DNS change to its recorded previous state (OWNER/ADMIN)',
  })
  rollback(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @Param('changeId', new ParseUUIDPipe()) changeId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.rollback(ctx.userId, id, changeId);
  }
}
