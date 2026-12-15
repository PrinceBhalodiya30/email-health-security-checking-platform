import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { TrustBadgeService } from '../application/trust-badge.service';
import { SetTrustBadgeDto } from './dto/trust-badge.dto';

/** Authenticated owner endpoints for managing a domain's public trust badge. */
@ApiTags('trust-badge')
@Controller()
@UseGuards(AuthGuard, CsrfGuard)
export class TrustBadgeController {
  constructor(private readonly service: TrustBadgeService) {}

  @Get('trust-badges')
  @ApiOperation({ summary: 'List trust-badge state for the active workspace' })
  list(@CurrentUser() ctx: AuthenticatedContext) {
    return this.service.listForUser(ctx.userId);
  }

  @Get('domains/:domainId/trust-badge')
  @ApiOperation({
    summary: 'Get trust-badge state and embed code for a domain',
  })
  get(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.service.getForOwner(ctx.userId, domainId);
  }

  @Put('domains/:domainId/trust-badge')
  @ApiOperation({ summary: 'Enable or disable the public trust badge' })
  set(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Body() dto: SetTrustBadgeDto,
  ) {
    return this.service.setEnabled(ctx.userId, domainId, dto.enabled);
  }
}
