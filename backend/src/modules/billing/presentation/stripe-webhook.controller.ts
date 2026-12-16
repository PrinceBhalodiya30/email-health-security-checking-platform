import {
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { StripeWebhookService } from '../application/stripe-webhook.service';

/**
 * Public endpoint called by Stripe. No session/CSRF (Stripe has none); authenticity is the
 * signature over the raw body (the body is mounted as a Buffer in main.ts for this path only).
 * A processing failure returns 500 so Stripe retries; an unused event type returns 200.
 */
@ApiExcludeController()
@Controller('webhooks/stripe')
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(private readonly webhooks: StripeWebhookService) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: Request,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    const event = this.webhooks.verify(req.body, signature);
    const outcome = await this.webhooks.process(event);
    this.logger.log(
      `stripe event ${event.type} id=${event.id} handled=${outcome.handled}${outcome.reason ? ` (${outcome.reason})` : ''}`,
    );
    return { received: true };
  }
}
