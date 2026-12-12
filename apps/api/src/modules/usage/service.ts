import { aiCost } from "../../platform/metrics.js";
import { one, type Queryable } from "../../db/db.js";
import { newId } from "../../lib/ids.js";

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
  constructor(private readonly now: () => Date = () => new Date()) {}

  async record(q: Queryable, e: UsageEntry): Promise<boolean> {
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
