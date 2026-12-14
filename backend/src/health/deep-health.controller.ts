import {
  Controller,
  Get,
  Headers,
  HttpStatus,
  NotFoundException,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { Response } from 'express';
import { DeepHealthDto, HealthService } from './health.service';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

@ApiTags('health')
@Controller('health')
export class DeepHealthController {
  constructor(
    private readonly healthService: HealthService,
    private readonly configService: ConfigService,
  ) {}

  @Get('deep')
  @ApiOperation({
    summary:
      'Deep health for uptime monitors: database, Redis, live worker, failed jobs. Requires x-health-token.',
  })
  async getDeepHealth(
    @Headers('x-health-token') token: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DeepHealthDto> {
    const expected = this.configService
      .get<string>('HEALTH_CHECK_TOKEN', '')
      .trim();
    // Disabled until a token is configured, so the endpoint never exposes internals openly.
    if (!expected) throw new NotFoundException();
    if (!token || !safeEqual(token, expected)) {
      throw new UnauthorizedException();
    }
    const health = await this.healthService.getDeepHealth();
    if (health.status !== 'ok') res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return health;
  }
}
