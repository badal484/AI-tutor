import { LearnerCoreApi } from "@ai-tutor/core";
import { FakeAuth, FakeLive, type FakeServer } from "@ai-tutor/core/testing";
import { render } from "@testing-library/react-native";
import { App } from "./App";
import type { PurchaseStore, StoreProduct, StorePurchase } from "./purchases";
import type { Services } from "./state";

export { FakeAuth, FakeLive, FakeServer, me } from "@ai-tutor/core/testing";

/** What the app did on the phone: links it opened, text it shared, device-local flags. */
export class FakeDevice {
  opened: string[] = [];
  shared: { title: string; text: string }[] = [];
  settingsOpened = 0;
  flags = new Map<string, string>();
}

/** A pretend App Store: products with prices, a payment sheet that buys or is closed, and what it owns. */
export class FakeStore implements PurchaseStore {
  readonly provider = "apple" as const;
  bought: { productId: string; accountId: string }[] = [];
  finished: string[] = [];
  managed = 0;
  /** What the next payment sheet does: buy, or the learner closes it. */
  next: "buy" | "cancel" = "buy";
  constructor(
    public catalog: StoreProduct[] = [],
    public held: StorePurchase[] = [],
  ) {}
  products = async (ids: string[]) => this.catalog.filter((p) => ids.includes(p.id));
  buy = async (productId: string, accountId: string) => {
    this.bought.push({ productId, accountId });
    if (this.next === "cancel") return null;
    const p: StorePurchase = {
      productId,
      receipt: { provider: "apple", signed_transaction: `jws.${productId}.signed-by-apple` },
      raw: { id: `tx-${productId}` },
    };
    this.held.push(p);
    return p;
  };
  finish = async (p: StorePurchase) => void this.finished.push(p.productId);
  owned = async () => this.held;
  manage = async () => void this.managed++;
}

/** Services backed by fakes: the API talks to `server`, the phone is `device`. */
export async function services(
  server: FakeServer,
  opts: {
    auth?: FakeAuth;
    live?: FakeLive;
    device?: FakeDevice;
    now?: () => number;
    purchases?: PurchaseStore;
  } = {},
): Promise<Services> {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const device = opts.device ?? new FakeDevice();
  let n = 0;
  return {
    api: new LearnerCoreApi({
      token: () => auth.token(),
      base: "http://api.test",
      device: "android",
      fetcher: server.fetcher as typeof fetch,
      newId: () => `key-${++n}`,
    }),
    live: () => live,
    openUrl: async (url) => void device.opened.push(url),
    share: async (title, text) => void device.shared.push({ title, text }),
    openSettings: async () => void device.settingsOpened++,
    store: {
      get: async (k) => device.flags.get(k) ?? null,
      set: async (k, v) => void device.flags.set(k, v),
    },
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.purchases ? { purchases: opts.purchases } : {}),
  };
}

export async function renderApp(opts: {
  server: FakeServer;
  auth?: FakeAuth;
  live?: FakeLive;
  device?: FakeDevice;
  now?: () => number;
  purchases?: PurchaseStore;
}) {
  const auth = opts.auth ?? new FakeAuth();
  const live = opts.live ?? new FakeLive();
  const device = opts.device ?? new FakeDevice();
  const svc = await services(opts.server, {
    auth,
    live,
    device,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.purchases ? { purchases: opts.purchases } : {}),
  });
  const r = await render(<App auth={auth} services={svc} />);
  return { ...r, auth, live, device, api: svc.api };
}
