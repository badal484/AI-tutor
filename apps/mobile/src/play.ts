/**
 * Google Play subscriptions are a product with base plans. The server names a plan's Play product as
 * "productId:basePlanId" (or just "productId"), and Play Billing needs the product id plus the offer
 * token of that base plan to start a purchase.
 */
export interface PlayOffer {
  id: string;
  basePlanIdAndroid?: string | null;
  offerTokenAndroid?: string | null;
  displayPrice: string;
}

export function splitPlayId(id: string): { productId: string; basePlanId: string | null } {
  const [productId = id, basePlanId] = id.split(":", 2);
  return { productId, basePlanId: basePlanId || null };
}

/**
 * The offer to buy for a base plan: the base plan's own offer (no introductory pricing), else any
 * offer on that base plan. With no base plan named, the product's first offer.
 */
export function pickOffer(offers: PlayOffer[], basePlanId: string | null): PlayOffer | null {
  const usable = offers.filter((o) => o.offerTokenAndroid);
  if (!basePlanId) return usable[0] ?? null;
  const onPlan = usable.filter((o) => o.basePlanIdAndroid === basePlanId);
  return onPlan.find((o) => !o.id || o.id === basePlanId) ?? onPlan[0] ?? null;
}
