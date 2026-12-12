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
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  CLOUDFLARE_ACTIONS,
  CloudflareAction,
  CloudflareService,
} from '../application/cloudflare.service';

export class ConnectCloudflareDto {
  @ApiProperty({ description: 'Cloudflare API token with Zone:DNS:Edit' })
  @IsString()
  @Length(20, 200)
  @Matches(/^[A-Za-z0-9_-]+$/)
  token!: string;
}

export class CloudflareFixDto {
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
  @IsBoolean()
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
    return this.cf.connect(ctx.userId, id, dto.token);
  }

  @Delete()
  @ApiOperation({
    summary: 'Disconnect and delete the stored token (OWNER/ADMIN)',
  })
  disconnect(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.cf.disconnect(ctx.userId, id);
  }
}

@ApiTags('cloudflare')
@Controller('domains/:domainId/cloudflare')
@UseGuards(AuthGuard, CsrfGuard)
export class CloudflareFixController {
  constructor(private readonly cf: CloudflareService) {}

  @Post('plan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview a one-click DNS fix (no changes made)' })
  plan(
    @Param('domainId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CloudflareFixDto,
  ) {
    return this.cf.plan(ctx.userId, id, dto);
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
    return this.cf.apply(ctx.userId, id, dto);
  }
}
