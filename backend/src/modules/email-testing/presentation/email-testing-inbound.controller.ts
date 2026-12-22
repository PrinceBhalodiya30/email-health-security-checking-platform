import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Optional,
  Post,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { EmailTestingService } from '../application/email-testing.service';
import { PostmarkEmailTestInboundDto } from './dto/email-testing.dto';

/**
 * Public inbound webhook called by Postmark for Real Email Testing messages.
 * Authenticated via constant-time shared secret (Basic auth password or x-webhook-secret).
 */
@ApiExcludeController()
@Controller('email-test-inbound')
export class EmailTestingInboundController {
  constructor(
    private readonly emailTesting: EmailTestingService,
    @Optional()
    private readonly rateLimit?: RateLimitService,
  ) {}

  @Post('postmark')
  @HttpCode(200)
  async receivePostmark(
    @Req() req: Request,
    // Declared as a plain object so the global ValidationPipe (forbidNonWhitelisted)
    // does not reject Postmark's many extra fields (FromName, TextBody, HtmlBody, etc.).
    @Body() body: Record<string, unknown>,
    @Headers('authorization') authHeader: string | undefined,
    @Headers('x-webhook-secret') secretHeader: string | undefined,
  ) {
    if (this.rateLimit) {
      const ip = req.ip ?? 'unknown';
      const rate = await this.rateLimit.consume(
        `ratelimit:email_test_inbound:${ip}`,
        60,
        60,
      );
      if (!rate.allowed) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: 'Too many inbound webhook requests. Please try again shortly.',
            retryAfterSeconds: rate.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Invalid inbound payload.');
    }
    const dto = plainToInstance(PostmarkEmailTestInboundDto, body);
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: false,
      forbidUnknownValues: true,
    });
    if (errors.length > 0) {
      throw new BadRequestException(
        `Invalid inbound payload: ${errors.map((e) => e.property).join(', ')}`,
      );
    }
    return this.emailTesting.ingestPostmarkInbound(
      dto,
      authHeader,
      secretHeader,
    );
  }
}
