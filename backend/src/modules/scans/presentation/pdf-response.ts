import { HttpException, HttpStatus, StreamableFile } from '@nestjs/common';
import { Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';

export const PDF_RATE_LIMIT = 10;
export const PDF_RATE_WINDOW_SECONDS = 60;

/** Report PDFs are CPU-bound to render, so each caller gets a small budget. */
export async function enforcePdfRateLimit(
  rateLimit: RateLimitService | undefined,
  key: string,
): Promise<void> {
  if (!rateLimit) return;
  const result = await rateLimit.consume(
    `ratelimit:report_pdf:${key}`,
    PDF_RATE_LIMIT,
    PDF_RATE_WINDOW_SECONDS,
  );
  if (!result.allowed) {
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: 'Too many PDF downloads. Please wait a moment and try again.',
        retryAfterSeconds: result.retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** Sets attachment headers (filename is already sanitised) and wraps the file. */
export function sendPdf(
  res: Pick<Response, 'set'>,
  buffer: Buffer,
  fileName: string,
): StreamableFile {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Content-Length': String(buffer.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return new StreamableFile(buffer);
}
