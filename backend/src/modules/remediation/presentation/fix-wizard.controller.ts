import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { FixEmailService } from '../application/fix-email.service';
import { FixPlanService } from '../application/fix-plan.service';

export class UpdateFixStepProgressDto {
  @IsBoolean()
  userConfirmed!: boolean;
}

export class EmailFixesDto {
  @IsEmail()
  @MaxLength(254)
  developerEmail!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

@ApiTags('fix-plans')
@Controller('fix-plans')
@UseGuards(AuthGuard, CsrfGuard)
export class FixWizardController {
  constructor(
    private readonly fixPlanService: FixPlanService,
    private readonly fixEmailService: FixEmailService,
  ) {}

  @Post('from-scan/:scanId')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create or retrieve an authorised Fix Plan from a scan',
  })
  async createFromScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.fixPlanService.createOrGetFixPlan(scanId, ctx.userId);
  }

  @Get('by-scan/:scanId')
  @ApiOperation({ summary: 'Retrieve an authorised Fix Plan for a scan' })
  async getByScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.fixPlanService.getFixPlan(scanId, ctx.userId);
  }

  @Patch('by-scan/:scanId/steps/:stepId')
  @ApiOperation({
    summary:
      'Mark user-confirmed step progress (separate from technical rescan verification)',
  })
  async updateStep(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Param('stepId', new ParseUUIDPipe()) stepId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateFixStepProgressDto,
  ) {
    return this.fixPlanService.updateStepProgress(
      scanId,
      stepId,
      ctx.userId,
      dto.userConfirmed,
    );
  }

  @Post('by-scan/:scanId/steps/:stepId/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recheck a fix step after the user marks it as applied',
  })
  async verifyStep(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Param('stepId', new ParseUUIDPipe()) stepId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.fixPlanService.verifyStep(scanId, stepId, ctx.userId);
  }

  @Post('by-scan/:scanId/email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Email all fixes with exact DNS values to a developer (Reply-To is the signed-in user)',
  })
  async emailFixes(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: EmailFixesDto,
  ) {
    return this.fixEmailService.emailFixes({
      scanId,
      userId: ctx.userId,
      developerEmail: dto.developerEmail,
      note: dto.note ?? null,
    });
  }
}
