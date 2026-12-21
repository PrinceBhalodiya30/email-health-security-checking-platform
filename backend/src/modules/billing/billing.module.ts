import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { BillingCustomerService } from './application/billing-customer.service';
import { EntitlementsService } from './application/entitlements.service';
import { PAYMENT_PROVIDER } from './application/payment-provider.port';
import { ProtectActivationIntentsService } from './application/protect-activation-intents.service';
import { ProtectActivationRegistry } from './application/protect-activation.registry';
import { ProtectCheckoutConfirmationService } from './application/protect-checkout-confirmation.service';
import { SubscriptionsService } from './application/subscriptions.service';
import { StripePaymentProvider } from './infrastructure/stripe/stripe-payment.provider';
import {
  resolveStripeConfig,
  STRIPE_CONFIG,
  STRIPE_ENV_VARS,
  StripeConfig,
} from './infrastructure/stripe/stripe-config';
import { STRIPE_CLIENT } from './infrastructure/stripe/stripe.constants';
import { UnconfiguredPaymentProvider } from './infrastructure/unconfigured-payment.provider';

/**
 * Entitlements + subscription lifecycle. Global and controller-free so the API process and the
 * worker process share the exact same rules (no duplicated plan checks).
 * Payments: Stripe (mode from STRIPE_MODE, default test) when the active secret key and Protect price id are set,
 * otherwise the unconfigured provider that fails closed with 503.
 */
@Global()
@Module({
  providers: [
    EntitlementsService,
    ProtectActivationRegistry,
    ProtectActivationIntentsService,
    SubscriptionsService,
    ProtectCheckoutConfirmationService,
    BillingCustomerService,
    {
      provide: STRIPE_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService): StripeConfig | null =>
        resolveStripeConfig(
          Object.fromEntries(
            STRIPE_ENV_VARS.map((n) => [n, config.get<string>(n)]),
          ),
        ),
    },
    {
      provide: STRIPE_CLIENT,
      inject: [STRIPE_CONFIG],
      useFactory: (cfg: StripeConfig | null): Stripe | null =>
        cfg
          ? new Stripe(cfg.secretKey, {
              maxNetworkRetries: 2,
              timeout: 20_000,
              appInfo: { name: 'Sendora' },
            })
          : null,
    },
    {
      provide: PAYMENT_PROVIDER,
      inject: [ConfigService, STRIPE_CONFIG, STRIPE_CLIENT],
      useFactory: (
        config: ConfigService,
        cfg: StripeConfig | null,
        stripe: Stripe | null,
      ) =>
        stripe && cfg
          ? new StripePaymentProvider(
              stripe,
              cfg.protectPriceId,
              config.get<string>('APP_PUBLIC_URL', 'http://localhost:3001'),
              {
                unitMinor: config.get<number>(
                  'BILLING_PROTECT_UNIT_MINOR',
                  900,
                ),
                currency: 'GBP',
              },
              cfg.doneForYouPriceId
                ? {
                    priceId: cfg.doneForYouPriceId,
                    amountMinor: config.get<number>(
                      'BILLING_DONE_FOR_YOU_MINOR',
                      14900,
                    ),
                    currency: 'GBP',
                  }
                : null,
            )
          : new UnconfiguredPaymentProvider(),
    },
  ],
  exports: [
    EntitlementsService,
    ProtectActivationRegistry,
    SubscriptionsService,
    ProtectCheckoutConfirmationService,
    BillingCustomerService,
    PAYMENT_PROVIDER,
    STRIPE_CLIENT,
    STRIPE_CONFIG,
  ],
})
export class BillingModule {}
