import { aiCost } from "../../platform/metrics.js";
import { one, type Queryable } from "../../db/db.js";
import { newId } from "../../lib/ids.js";
import { collectUsage, sumUses, type MeteredUse } from "../../platform/usage-meter.js";
import { normalizeProvider, PriceBook } from "./prices.js";

export type UsageKind =
  "voice_s" | "llm_in_tok" | "llm_out_tok" | "tts_chars" | "stt_s" | "assess_s" | "grant_s" | "topup_s";

export interface UsageEntry {
  userId: string;
  sessionId?: string | null;
  kind: UsageKind;
  quantity: number;
  idemKey: string; // natural key: a retried write with the same key and time is dropped
  at?: Date;
  unitCostUsd?: number | null;
  provider?: string | null;
  model?: string | null;
  reason?: string | null;
}

export interface Entitlement {
  user_id: string;
  plan_code: string;
  voice_minutes: number;
  mock_tests: number;
  provider: string | null;
  period_start: Date | null;
  period_end: Date | null;
  status: string | null;
}

/** The billing period minutes count against: the subscription's, or the calendar month (UTC) on Free. */
export function currentPeriod(
  e: Pick<Entitlement, "period_start" | "period_end">,
  now: Date,
): { start: Date; end: Date } {
  if (e.period_start && e.period_end && e.period_end > now)
    return { start: e.period_start, end: e.period_end };
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

/**
 * The append-only usage ledger and the minute balance (LLD minute limits):
 * remaining = plan minutes × 60 + grants + top-ups − voice seconds used this period.
 */
export class UsageService {
  constructor(
    private readonly now: () => Date = () => new Date(),
    readonly prices: PriceBook = new PriceBook(now),
  ) {}

  /**
   * Writes one row. An entry with a provider and no unit cost is priced from the price book; an unknown
   * provider or model is written with no cost, so the row still counts and shows up as unpriced.
   */
  async record(q: Queryable, e: UsageEntry): Promise<boolean> {
    if (e.unitCostUsd === undefined && e.provider) {
      e = { ...e, provider: normalizeProvider(e.provider) };
      e.unitCostUsd = await this.prices.unitCost(q, e.provider!, e.model, e.kind);
    }
    const r = await q.query(
      `insert into usage_ledger (id, user_id, session_id, kind, quantity, unit_cost_usd, provider, model, reason, idem_key, at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict do nothing
       returning (select plan_code from entitlements where user_id = $2) as plan_code`,
      [
        newId(),
        e.userId,
        e.sessionId ?? null,
        e.kind,
        Math.round(e.quantity),
        e.unitCostUsd ?? null,
        e.provider ?? null,
        e.model ?? null,
        e.reason ?? null,
        e.idemKey,
        e.at ?? this.now(),
      ],
    );
    const written = r.rowCount > 0;
    if (written && e.unitCostUsd && e.provider) {
      const plan = (r.rows[0] as { plan_code?: string | null } | undefined)?.plan_code ?? "free";
      aiCost.inc({ provider: e.provider, kind: e.kind, plan }, Math.round(e.quantity) * e.unitCostUsd);
    }
    return written;
  }

  /**
   * Writes what a job or request's provider calls used (see usage-meter). `runKey` names this one run,
   * so each run's calls are written once even if the write is retried.
   */
  async recordUses(
    q: Queryable,
    who: { userId: string; sessionId?: string | null; reason: string },
    runKey: string,
    uses: MeteredUse[],
  ): Promise<number> {
    let n = 0;
    const since = new Date(this.now().getTime() - 2 * 86_400_000);
    for (const u of uses) {
      const quantity = Math.ceil(u.quantity);
      if (quantity <= 0) continue;
      const idemKey = `${runKey}:${u.kind}:${normalizeProvider(u.provider)}:${u.model}`.slice(0, 300);
      // The ledger's unique key includes the time (it is partitioned by it), so a write retried a moment
      // later is caught here instead.
      const seen = await q.query("select 1 from usage_ledger where idem_key = $1 and at >= $2 limit 1", [
        idemKey,
        since,
      ]);
      if (seen.rowCount > 0) continue;
      const wrote = await this.record(q, {
        userId: who.userId,
        sessionId: who.sessionId ?? null,
        kind: u.kind,
        quantity,
        provider: u.provider,
        model: u.model,
        reason: who.reason,
        idemKey,
      });
      if (wrote) n += 1;
    }
    return n;
  }

  async entitlement(q: Queryable, userId: string): Promise<Entitlement> {
    const e = await one<Entitlement>(q, "select * from entitlements where user_id = $1", [userId]);
    return (
      e ?? {
        user_id: userId,
        plan_code: "free",
        voice_minutes: 0,
        mock_tests: 0,
        provider: null,
        period_start: null,
        period_end: null,
        status: null,
      }
    );
  }

  async balance(
    q: Queryable,
    userId: string,
  ): Promise<{
    remainingSeconds: number;
    usedSeconds: number;
    allowanceSeconds: number;
    entitlement: Entitlement;
    period: { start: Date; end: Date };
  }> {
    const entitlement = await this.entitlement(q, userId);
    const period = currentPeriod(entitlement, this.now());
    const sums = await one<{ used: number | null; extra: number | null }>(
      q,
      `select coalesce(sum(quantity) filter (where kind = 'voice_s'), 0) as used,
              coalesce(sum(quantity) filter (where kind in ('grant_s','topup_s')), 0) as extra
       from usage_ledger where user_id = $1 and at >= $2 and at < $3`,
      [userId, period.start, period.end],
    );
    const allowanceSeconds = entitlement.voice_minutes * 60 + Number(sums?.extra ?? 0);
    const usedSeconds = Number(sums?.used ?? 0);
    return {
      remainingSeconds: Math.max(0, allowanceSeconds - usedSeconds),
      usedSeconds,
      allowanceSeconds,
      entitlement,
      period,
    };
  }

  async remainingSeconds(q: Queryable, userId: string): Promise<number> {
    return (await this.balance(q, userId)).remainingSeconds;
  }

  /** Mock tests started this period, for plans that cap them. */
  async mockTestsUsed(q: Queryable, userId: string, since: Date): Promise<number> {
    const r = await one<{ n: number }>(
      q,
      "select count(*)::int as n from sessions where user_id = $1 and mode = 'ielts_mock' and status in ('live','ended') and created_at >= $2",
      [userId, since],
    );
    return Number(r?.n ?? 0);
  }
}

/**
 * Runs fn, then writes what its provider calls used to the ledger for the learner, also when fn fails
 * (a failed answer still cost its transcription). Inside a transaction, pass its client as q.
 */
export async function metered<T>(
  usage: UsageService,
  q: Queryable,
  who: { userId: string; sessionId?: string | null; reason: string },
  fn: () => Promise<T>,
): Promise<T> {
  const uses: MeteredUse[] = [];
  try {
    return await collectUsage(uses, fn);
  } finally {
    if (uses.length > 0) await usage.recordUses(q, who, `${who.reason}:${newId()}`, sumUses(uses));
  }
}
