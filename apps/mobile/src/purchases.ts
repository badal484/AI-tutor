import type { PurchaseReceipt } from "@ai-tutor/core";

/** A subscription as the phone's store sells it, with the price in the learner's own currency. */
export interface StoreProduct {
  id: string;
  price: string;
}

/** A finished store purchase: what the server needs to confirm it, and the store's own record. */
export interface StorePurchase {
  productId: string;
  receipt: PurchaseReceipt;
  /** Handed back to the store to finish the transaction once the server has the purchase. */
  raw: unknown;
}

/**
 * The App Store or Google Play, behind one small interface so screens and tests don't touch the native
 * module. The server, not the phone, decides what a purchase is worth: the phone only passes it on.
 */
export interface PurchaseStore {
  readonly provider: "apple" | "google_play";
  products(ids: string[]): Promise<StoreProduct[]>;
  /** Opens the store's payment sheet. Null when the learner closed it without buying. */
  buy(productId: string, accountId: string): Promise<StorePurchase | null>;
  /** Tells the store the purchase was delivered, so it isn't refunded or shown again. */
  finish(p: StorePurchase): Promise<void>;
  /** Purchases already on this store account, for "Restore purchases" and unfinished ones. */
  owned(): Promise<StorePurchase[]>;
  /** The store's own subscriptions page, where a learner changes or cancels. */
  manage(productId?: string): Promise<void>;
}
