/**
 * @module @zenith/adapters/billing/types
 * Contract of the billing (payments) adapters that BillingTrait uses. Stripe is the one implemented
 * (`stripe.adapter.ts`).
 */

/** An invoice, reduced to what Zenith shows. Amounts in the currency's minor unit. */
export interface BillingInvoice {
  id: string;
  status: string | null;
  currency: string;
  amountDue: number;
  amountPaid: number;
  /** What was given back of it. Without it, nobody says. */
  amountRefunded?: number;
  created: number;
  hostedInvoiceUrl?: string | null;
}

/** A recurring price that can be subscribed to. The amount in the currency's minor unit; null when it is by tiers. */
export interface BillingPrice {
  id: string;
  name: string;
  amount: number | null;
  currency: string;
  interval: "day" | "week" | "month" | "year";
  intervalCount: number;
  /** Charged by what is used, not a fixed amount. */
  metered: boolean;
}

export interface BillingAdapter {
  /** Kept for adapters that need a late setup; Stripe receives its key at creation. */
  init(config: Record<string, unknown>): Promise<void>;

  /**
   * Creates a customer at the provider and returns its id.
   * @param userId The Zenith user's objectId (stored in the customer's metadata)
   */
  createCustomer(
    userId: string,
    data: { email?: string; name?: string; metadata?: Record<string, string> },
  ): Promise<string>;

  /**
   * Subscribes a customer to a price.
   * @param customerId Customer id at the provider
   * @param planId Price (plan) id at the provider
   */
  createSubscription(
    customerId: string,
    planId: string,
    options?: { trialDays?: number },
  ): Promise<{ subscriptionId: string; status: string; currentPeriodEnd: Date | null }>;

  /**
   * One-off charge to the customer's saved default payment method.
   * @param amount In the currency's minor unit (cents)
   * @returns The transaction (PaymentIntent) id
   */
  charge(
    customerId: string,
    amount: number,
    currency: string,
    description?: string,
  ): Promise<string>;

  /**
   * Reports usage of a metered metric. With Stripe it is a billing meter event: `customerId` is the
   * customer and `metricName` the meter's event name.
   */
  reportUsage(
    customerId: string,
    metricName: string,
    quantity: number,
    options?: { timestamp?: number; identifier?: string },
  ): Promise<void>;

  /** Ends a subscription when the period already paid is over. */
  cancelSubscription?(
    subscriptionId: string,
  ): Promise<{ status: string; currentPeriodEnd: Date | null }>;

  /**
   * Moves a subscription to another price. The difference for the days left is charged now, or kept as credit for the
   * next invoices when the new price is lower. If the card says no, it throws and nothing changes.
   */
  changePrice?(
    subscriptionId: string,
    priceId: string,
  ): Promise<{ status: string; currentPeriodEnd: Date | null }>;

  /** Gives back `amount` (minor unit) of a paid invoice, to the card that paid it. */
  refundInvoice?(invoiceId: string, amount: number): Promise<{ refundId: string }>;

  /**
   * The customer's subscriptions that have not ended, as the provider's own objects. Without it, one whose answer never
   * arrived (the process died) is known only by the webhook.
   */
  listSubscriptions?(customerId: string): Promise<Record<string, unknown>[]>;

  /** The recurring prices on offer, at most 100. */
  listPrices?(): Promise<BillingPrice[]>;

  /** The customer's invoices, newest first. */
  listInvoices(customerId: string, options?: { limit?: number }): Promise<BillingInvoice[]>;

  /**
   * Whether `signature` (the provider's signature header) signs `payload`, the raw request body.
   * Fails closed: any doubt is `false`.
   */
  verifyWebhookSignature(payload: string, signature: string): Promise<boolean>;
}
