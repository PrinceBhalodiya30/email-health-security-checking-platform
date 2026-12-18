import { StrictBoolean } from '../../../common/dto/strict-boolean.decorator';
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
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import {
  
  IsIn,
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
import { FixPackGeneratorService } from '../application/fix-pack-generator.service';
import { FixPlanService } from '../application/fix-plan.service';
import { DNS_PROVIDER_IDS } from '../application/dns-provider-guides';

export class UpdateFixStepProgressDto {
  @StrictBoolean()
  userConfirmed!: boolean;
}

/** Optional DNS provider override (defaults to the detected provider). */
export class FixPlanProviderQueryDto {
  @IsOptional()
  @IsString()
  @IsIn(DNS_PROVIDER_IDS as string[])
  provider?: string;
}

export class FixPackQueryDto extends FixPlanProviderQueryDto {
  @IsOptional()
  @IsString()
  @IsIn(['TXT', 'CSV', 'JSON', 'txt', 'csv', 'json'])
  format?: string;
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
    private readonly fixPackGenerator: FixPackGeneratorService,
  ) {}

  @Post('from-scan/:scanId')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create or retrieve an authorised Fix Plan from a scan',
  })
  async createFromScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: FixPlanProviderQueryDto,
  ) {
    return this.fixPlanService.createOrGetFixPlan(
      scanId,
      ctx.userId,
      query.provider,
    );
  }

  @Get('by-scan/:scanId')
  @ApiOperation({ summary: 'Retrieve an authorised Fix Plan for a scan' })
  async getByScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: FixPlanProviderQueryDto,
  ) {
    return this.fixPlanService.getFixPlan(scanId, ctx.userId, query.provider);
  }

  @Get('by-scan/:scanId/fix-pack')
  @ApiOperation({
    summary:
      'Download the fix pack (TXT, CSV or JSON) for a scan. Read-only; DNS is never modified.',
  })
  async downloadFixPack(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: FixPackQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const plan = await this.fixPlanService.getFixPackPlan(
      scanId,
      ctx.userId,
      query.provider,
    );
    const { buffer, fileName, mimeType } = this.fixPackGenerator.render(
      plan,
      query.format ?? 'TXT',
    );
    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Length': String(buffer.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(buffer);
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
