import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { createHash } from 'node:crypto';
import { Request } from 'express';
import { RateLimitService } from '../infrastructure/rate-limit/rate-limit.service';

export class ClientErrorDto {
  @IsString()
  @MaxLength(500)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  stack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  page?: string;

  @IsOptional()
  @IsIn(['render', 'window', 'promise'])
  kind?: 'render' | 'window' | 'promise';
}

/**
 * Receives browser-side errors so frontend failures are visible next to backend logs.
 * Unauthenticated by design (errors can happen before sign-in), so it is strictly
 * rate-limited per client and only writes a capped, structured log line: no storage,
 * no cookies/headers/bodies are recorded.
 */
@ApiTags('health')
@Controller('client-errors')
export class ClientErrorsController {
  private readonly logger = new Logger('FrontendError');

  constructor(private readonly rateLimit: RateLimitService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Report a frontend error (rate limited)' })
  async report(
    @Body() dto: ClientErrorDto,
    @Req() req: Request,
  ): Promise<void> {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const who = createHash('sha256').update(ip).digest('hex').slice(0, 16);
    const limit = await this.rateLimit.consume(
      `ratelimit:client-error:${who}`,
      20,
      600,
    );
    if (!limit.allowed) {
      throw new HttpException('Too many reports', HttpStatus.TOO_MANY_REQUESTS);
    }
    const clean = (v?: string) => v?.replace(/[\r\n]+/g, ' ⏎ ');
    this.logger.error(
      `kind=${dto.kind ?? 'window'} page=${clean(dto.page) ?? '-'} message=${clean(dto.message)}`,
      clean(dto.stack),
    );
  }
}
