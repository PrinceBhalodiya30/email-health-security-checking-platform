/**
 * Single source of truth for what happens when the protected-domain quantity is reduced.
 * Backend behaviour (StripePaymentProvider.updateSubscriptionQuantity): a decrease is applied
 * immediately with `proration_behavior: 'none'`, so there is no charge and no credit.
 */
export const QUANTITY_REDUCTION_COPY =
  "Reducing the quantity takes effect immediately. Nothing is charged now and no credit is given for the current billing period; your next invoice reflects the lower quantity.";
