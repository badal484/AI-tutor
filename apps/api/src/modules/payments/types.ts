/**
 * Payments are not part of the scoring module. This is the seam they will plug into, so the rest of
 * the API never imports a payment SDK directly. The planned implementation is Stripe (Checkout for
 * subscriptions, the Customer Portal for changes, webhooks as the source of truth for entitlements).
 * Nothing in this module charges anyone.
 */
export interface CheckoutRequest {
  userId: string;
  planId: string; // our plan id, mapped to a provider price id in configuration
  successUrl: string;
  cancelUrl: string;
}

export interface Entitlement {
  userId: string;
  planId: string | null;
  status: "active" | "trialing" | "past_due" | "canceled" | "none";
  currentPeriodEnd: string | null;
}

export interface PaymentProvider {
  readonly id: "stripe";
  /** A hosted checkout page for the user to pay on; returns its URL. */
  createCheckout(req: CheckoutRequest): Promise<{ url: string }>;
  /** A hosted page where the user manages or cancels their plan. */
  createPortalSession(userId: string, returnUrl: string): Promise<{ url: string }>;
  /** Verify a webhook's signature and turn it into the entitlement it changes (null if irrelevant). */
  handleWebhook(rawBody: Buffer, signatureHeader: string): Promise<Entitlement | null>;
}
