import {
  deepLinkToSubscriptions,
  ErrorCode,
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  initConnection,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  type Purchase,
  type PurchaseError,
} from "react-native-iap";
import { Platform } from "react-native";
import { config } from "./config";
import { pickOffer, splitPlayId, type PlayOffer } from "./play";
import type { PurchaseStore, StoreProduct, StorePurchase } from "./purchases";

const provider = Platform.OS === "ios" ? "apple" : "google_play";

/** StoreKit 2 on iPhone and Play Billing on Android, through react-native-iap. */
export class IapStore implements PurchaseStore {
  readonly provider = provider;
  private ready: Promise<unknown> | null = null;
  private waiting: { productId: string; done: (p: StorePurchase | null, e?: Error) => void } | null = null;

  private connect() {
    if (!this.ready) {
      this.ready = initConnection().then(() => {
        purchaseUpdatedListener((p) => this.settle(p.productId, toStore(p)));
        purchaseErrorListener((e: PurchaseError) =>
          this.settle(
            e.productId ?? this.waiting?.productId ?? "",
            null,
            e.code === ErrorCode.UserCancelled ? undefined : new Error(e.message),
          ),
        );
      });
      this.ready.catch(() => (this.ready = null));
    }
    return this.ready;
  }

  private settle(productId: string, p: StorePurchase | null, e?: Error) {
    const w = this.waiting;
    if (!w || (productId && w.productId !== productId)) return;
    this.waiting = null;
    w.done(p, e);
  }

  /** Play offer tokens by the server's product id ("productId:basePlanId"). */
  private offers = new Map<string, string>();

  async products(ids: string[]): Promise<StoreProduct[]> {
    if (!ids.length) return [];
    await this.connect();
    if (provider === "apple") {
      const found = (await fetchProducts({ skus: ids, type: "subs" })) ?? [];
      return (found as { id: string; displayPrice: string }[]).map((p) => ({
        id: p.id,
        price: p.displayPrice,
      }));
    }
    const skus = [...new Set(ids.map((id) => splitPlayId(id).productId))];
    const found = ((await fetchProducts({ skus, type: "subs" })) ?? []) as {
      id: string;
      displayPrice: string;
      subscriptionOffers?: PlayOffer[] | null;
    }[];
    const out: StoreProduct[] = [];
    for (const id of ids) {
      const { productId, basePlanId } = splitPlayId(id);
      const product = found.find((p) => p.id === productId);
      const offer = product && pickOffer(product.subscriptionOffers ?? [], basePlanId);
      if (!product || !offer?.offerTokenAndroid) continue;
      this.offers.set(id, offer.offerTokenAndroid);
      out.push({ id, price: offer.displayPrice || product.displayPrice });
    }
    return out;
  }

  async buy(id: string, accountId: string): Promise<StorePurchase | null> {
    await this.connect();
    // On Android the purchase names the Play product, and Play needs the base plan's offer token.
    const { productId } = provider === "apple" ? { productId: id } : splitPlayId(id);
    let offerToken = this.offers.get(id);
    if (provider === "google_play" && !offerToken) {
      await this.products([id]);
      offerToken = this.offers.get(id);
      if (!offerToken) throw new Error(`Google Play has no offer for ${id}`);
    }
    const result = new Promise<StorePurchase | null>((resolve, reject) => {
      this.waiting = { productId, done: (p, e) => (e ? reject(e) : resolve(p)) };
    });
    // The account id ties the purchase to this learner on the server (appAccountToken on iPhone,
    // obfuscatedAccountId on Android), so a purchase can't be claimed by someone else.
    await requestPurchase({
      type: "subs",
      request: {
        apple: { sku: productId, appAccountToken: accountId },
        google: {
          skus: [productId],
          obfuscatedAccountId: accountId,
          ...(offerToken ? { subscriptionOffers: [{ sku: productId, offerToken }] } : {}),
        },
      },
    });
    return result;
  }

  async finish(p: StorePurchase): Promise<void> {
    await finishTransaction({ purchase: p.raw as Purchase, isConsumable: false });
  }

  async owned(): Promise<StorePurchase[]> {
    await this.connect();
    return (await getAvailablePurchases()).map(toStore).filter((p): p is StorePurchase => p !== null);
  }

  async manage(productId?: string): Promise<void> {
    await deepLinkToSubscriptions(
      provider === "google_play"
        ? {
            packageNameAndroid: config.androidPackage,
            ...(productId ? { skuAndroid: splitPlayId(productId).productId } : {}),
          }
        : {},
    );
  }
}

function toStore(p: Purchase): StorePurchase | null {
  if (!p.purchaseToken && provider === "google_play") return null;
  return {
    productId: p.productId,
    raw: p,
    receipt:
      provider === "apple"
        ? p.purchaseToken
          ? { provider: "apple", signed_transaction: p.purchaseToken }
          : { provider: "apple", transaction_id: p.id }
        : { provider: "google_play", purchase_token: p.purchaseToken!, product_id: p.productId },
  };
}
