import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import { ShareLinkService } from '../application/share-link.service';

/** Public, read-only access to a report through a signed, expiring link. */
@ApiTags('shared-reports')
@Controller('public/shared-reports')
export class SharedReportsController {
  constructor(
    private readonly shareLinks: ShareLinkService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get(':token')
  @ApiOperation({ summary: 'View a report through a time-limited share link' })
  async getSharedReport(
    @Param('token') token: string,
    @Req() req: Request,
  ): Promise<PublicScanReportView> {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await this.rateLimit.consume(
      `ratelimit:shared_report:${ip}`,
      60,
      60,
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many requests. Please wait a moment and try again.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.shareLinks.getSharedReport(token);
  }
}
