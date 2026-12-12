import { AsyncLocalStorage } from "node:async_hooks";
import type { UsageKind } from "../modules/usage/service.js";

/**
 * Provider calls report what they used here (tokens, audio seconds), and the job or request that made
 * them writes it to the usage ledger with the learner's id. A call made outside a collector reports to
 * no one, which keeps providers free of database and learner details.
 */
export interface MeteredUse {
  kind: UsageKind;
  provider: string;
  model: string;
  quantity: number;
}

const store = new AsyncLocalStorage<MeteredUse[]>();

export function meterUsage(u: MeteredUse): void {
  if (!(u.quantity > 0)) return;
  store.getStore()?.push(u);
}

/** Runs fn and collects every use its provider calls report into `uses`, even when fn fails. */
export function collectUsage<T>(uses: MeteredUse[], fn: () => Promise<T>): Promise<T> {
  return store.run(uses, fn);
}

/** Adds up uses of the same kind, provider and model, so a job writes one ledger row per kind. */
export function sumUses(uses: MeteredUse[]): MeteredUse[] {
  const out = new Map<string, MeteredUse>();
  for (const u of uses) {
    const key = `${u.kind}|${u.provider}|${u.model}`;
    const prev = out.get(key);
    if (prev) prev.quantity += u.quantity;
    else out.set(key, { ...u });
  }
  return [...out.values()];
}
