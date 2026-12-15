import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { TrustBadgeService } from '../application/trust-badge.service';
import {
  renderBadgeSvg,
  renderUnavailableBadgeSvg,
} from '../domain/trust-badge.logic';

const PUBLIC_RATE_LIMIT = 120;
const PUBLIC_RATE_WINDOW_SECONDS = 60;
const ACTIVE_CACHE = 'public, max-age=300, s-maxage=300';
const UNAVAILABLE_CACHE = 'public, max-age=60, s-maxage=60';

/**
 * Unauthenticated badge endpoints. They expose ONLY: domain, grade, score and
 * scan date (plus a freshness label). No user, workspace, scan id, findings or
 * email data. Every unavailable case is indistinguishable from every other.
 */
@ApiTags('public-badges')
@Controller('public/badges')
export class PublicBadgesController {
  constructor(
    private readonly service: TrustBadgeService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get(':badgeId/badge.svg')
  @ApiOperation({ summary: 'Public trust badge image (SVG)' })
  async svg(
    @Param('badgeId') badgeId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.enforceRateLimit(req);
    const view = await this.service.getPublicBadge(badgeId);
    this.applyImageHeaders(res, view ? ACTIVE_CACHE : UNAVAILABLE_CACHE);
    res
      .status(HttpStatus.OK)
      .send(view ? renderBadgeSvg(view) : renderUnavailableBadgeSvg());
  }

  @Get(':badgeId/badge.json')
  @ApiOperation({ summary: 'Public trust badge data (minimal JSON)' })
  async json(
    @Param('badgeId') badgeId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.enforceRateLimit(req);
    const view = await this.service.getPublicBadge(badgeId);
    if (!view) {
      res.setHeader('Cache-Control', UNAVAILABLE_CACHE);
      throw new NotFoundException('Badge not available.');
    }
    res.setHeader('Cache-Control', ACTIVE_CACHE);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(HttpStatus.OK).json({
      domain: view.domain,
      grade: view.grade,
      score: view.score,
      scannedAt: view.scannedAt.toISOString(),
      freshness: view.freshness,
      ageDays: view.ageDays,
    });
  }

  private applyImageHeaders(res: Response, cacheControl: string): void {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Helmet defaults to same-origin, which would block <img> on customer sites.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }

  private async enforceRateLimit(req: Request): Promise<void> {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await this.rateLimit.consume(
      `public-badge:${ip}`,
      PUBLIC_RATE_LIMIT,
      PUBLIC_RATE_WINDOW_SECONDS,
    );
    if (!result.allowed) {
      throw new HttpException(
        'Too many requests.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
