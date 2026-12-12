/**
 * Adds up what the live lesson's own provider calls use (LLM tokens, speech seconds, voice characters)
 * and hands it to the API in numbered batches on each heartbeat and at the end, where it lands in the
 * usage ledger with its cost. A batch stays pending until the API has answered, and is sent again with
 * the same number, so a lost answer never counts it twice.
 */
export type AgentUsageKind = "llm_in_tok" | "llm_out_tok" | "stt_s" | "tts_chars";

export interface UsageItem {
  kind: AgentUsageKind;
  provider: string;
  model: string;
  quantity: number;
}

export interface UsageBatch {
  batch: number;
  items: UsageItem[];
}

const MAX_ITEMS = 24;
const clean = (s: string | undefined, max: number, pattern: RegExp) =>
  (s ?? "").toLowerCase().replace(pattern, "-").slice(0, max);

export class UsageMeter {
  private totals = new Map<string, UsageItem>();
  private pending: UsageBatch | null = null;
  private seq = 0;

  add(kind: AgentUsageKind, provider: string | undefined, model: string | undefined, quantity: number): void {
    if (!(quantity > 0) || !Number.isFinite(quantity)) return;
    const p = clean(provider, 40, /[^a-z0-9_.-]/g) || "unknown";
    const m = clean(model, 80, /[^a-z0-9_.:/-]/g);
    const key = `${kind}|${p}|${m}`;
    const cur = this.totals.get(key);
    if (cur) cur.quantity += quantity;
    else this.totals.set(key, { kind, provider: p, model: m, quantity });
  }

  /** The batch to send now: the unanswered one again, or a new one from whole units used so far. */
  next(): UsageBatch | undefined {
    if (this.pending) return this.pending;
    const items: UsageItem[] = [];
    for (const [key, u] of this.totals) {
      const whole = Math.floor(u.quantity);
      if (whole <= 0) continue;
      items.push({ ...u, quantity: whole });
      u.quantity -= whole; // keep the fraction of a second for the next batch
      if (u.quantity <= 0) this.totals.delete(key);
      if (items.length === MAX_ITEMS) break;
    }
    if (items.length === 0) return undefined;
    this.pending = { batch: ++this.seq, items };
    return this.pending;
  }

  /** The API wrote this batch. */
  ack(batch: number): void {
    if (this.pending?.batch === batch) this.pending = null;
  }

  /** At the end: the unanswered batch and one with everything left, fractions rounded up. */
  final(): UsageBatch[] {
    const out: UsageBatch[] = [];
    if (this.pending) out.push(this.pending);
    for (const u of this.totals.values()) u.quantity = Math.ceil(u.quantity);
    this.pending = null;
    const rest = this.next();
    if (rest) out.push(rest);
    return out;
  }
}
