import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DEFAULT_MAX_SAVED_DOMAINS } from '../domain/entitlements';
import {
  STRIPE_CONFIG,
  StripeConfig,
} from '../infrastructure/stripe/stripe-config';

/** Public price list. Amounts come from configuration; availability from what is set up. */
@ApiTags('billing')
@Controller('billing/pricing')
export class PricingController {
  constructor(
    private readonly config: ConfigService,
    @Inject(STRIPE_CONFIG) private readonly stripe: StripeConfig | null,
  ) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Public GBP price list and payment availability' })
  pricing() {
    return {
      currency: 'GBP',
      free: { maxSavedDomains: DEFAULT_MAX_SAVED_DOMAINS },
      protect: {
        unitAmountMinor: this.config.get<number>(
          'BILLING_PROTECT_UNIT_MINOR',
          900,
        ),
        interval: 'month',
        maxDomains: DEFAULT_MAX_SAVED_DOMAINS,
        available: Boolean(this.stripe?.protectPriceId),
      },
      doneForYou: {
        amountMinor: this.config.get<number>(
          'BILLING_DONE_FOR_YOU_MINOR',
          14900,
        ),
        available: Boolean(this.stripe?.doneForYouPriceId),
      },
      mode: this.stripe?.mode ?? null,
    };
  }
}
