import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  OpenSubscriptionCheckout,
  PaymentProviderPort,
  QuantityChangeOutcome,
} from '../application/payment-provider.port';

/** Default binding: payments are not enabled. It never pretends a payment happened. */
@Injectable()
export class UnconfiguredPaymentProvider implements PaymentProviderPort {
  readonly code = null;

  private unavailable(): never {
    throw new ServiceUnavailableException({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Online payments are not available yet.',
      code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
    });
  }

  createCustomer(): Promise<{ customerId: string }> {
    return this.unavailable();
  }

  createSubscriptionCheckout(): Promise<{
    checkoutUrl: string;
    sessionId?: string;
  }> {
    return this.unavailable();
  }

  findOpenSubscriptionCheckout(): Promise<OpenSubscriptionCheckout[]> {
    return this.unavailable();
  }

  getSelectedDomainIds(): Promise<string[]> {
    return this.unavailable();
  }

  createOneTimeCheckout(): Promise<{ checkoutUrl: string; sessionId: string }> {
    return this.unavailable();
  }

  expireCheckoutSession(): Promise<void> {
    return this.unavailable();
  }

  updateSubscriptionQuantity(): Promise<QuantityChangeOutcome> {
    return this.unavailable();
  }

  cancelSubscriptionAtPeriodEnd(): Promise<void> {
    return this.unavailable();
  }

  reactivateSubscription(): Promise<void> {
    return this.unavailable();
  }

  cancelSubscriptionImmediately(): Promise<void> {
    return this.unavailable();
  }

  createPortalSession(): Promise<{ url: string }> {
    return this.unavailable();
  }

  listInvoices(): Promise<never[]> {
    return this.unavailable();
  }
}
