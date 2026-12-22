import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';

/** Per source IP and route. Legitimate senders (Postmark, the Cloudflare worker) use few IPs. */
export const DMARC_INBOUND_LIMIT = 120;
export const DMARC_INBOUND_WINDOW_SECONDS = 60;

/**
 * Throttles the shared-secret DMARC inbound endpoints. It is a guard (not
 * handler code) so it runs BEFORE the multipart interceptor buffers up to 10 MB
 * and before any secret comparison, which also throttles secret guessing.
 */
@Injectable()
export class DmarcInboundRateLimitGuard implements CanActivate {
  constructor(private readonly rateLimit: RateLimitService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    // Group by route template so :domainId values cannot mint fresh buckets.
    const routePath =
      (req.route as { path?: string } | undefined)?.path ?? req.path;
    const route = String(routePath).replace(/:\w+/g, ':id');
    const result = await this.rateLimit.consume(
      `dmarc-inbound:${route}:${ip}`,
      DMARC_INBOUND_LIMIT,
      DMARC_INBOUND_WINDOW_SECONDS,
    );
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many inbound DMARC requests. Try again later.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
