import { Module } from '@nestjs/common';
import { DoneForYouModule } from '../done-for-you/done-for-you.module';
import { StripeWebhookService } from './application/stripe-webhook.service';
import { BillingController } from './presentation/billing.controller';
import { PricingController } from './presentation/pricing.controller';
import { StripeWebhookController } from './presentation/stripe-webhook.controller';

/** HTTP surface of billing. Imported by the API process only; the worker never exposes routes. */
@Module({
  imports: [DoneForYouModule],
  controllers: [BillingController, PricingController, StripeWebhookController],
  providers: [StripeWebhookService],
  exports: [StripeWebhookService],
})
export class BillingApiModule {}
