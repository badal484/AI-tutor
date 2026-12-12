import type { Queryable } from "../../db/db.js";
import type { BillingProviderId } from "./types.js";

export interface PlanRow {
  id: string;
  code: string;
  name: string;
  region: string;
  price_minor: number;
  currency: string;
  interval: "month" | "year" | "none";
  voice_minutes: number;
  mock_tests: number;
  features: Record<string, unknown>;
  provider_plan_ids: Partial<Record<BillingProviderId, string>>;
  active: boolean;
}

/** Plan code → provider id, from settings written as "plus_month_in=price_123,plus_year_in=price_456". */
export type PlanIdMap = Partial<Record<BillingProviderId, Record<string, string>>>;

export function parsePlanIds(spec: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (spec ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i <= 0) continue;
    const code = pair.slice(0, i).trim();
    const id = pair.slice(i + 1).trim();
    if (code && id) out[code] = id;
  }
  return out;
}

/** The price region a country buys in: India has its own prices; everyone else pays the global ones. */
export const regionFor = (country: string | null | undefined): "IN" | "global" =>
  country?.toUpperCase() === "IN" || country?.toUpperCase() === "IND" ? "IN" : "global";

/**
 * Plans live in the plans table; which Stripe price, App Store product or Play base plan sells each one
 * comes from settings (they differ between test and live accounts), falling back to the table's own
 * provider_plan_ids.
 */
/** Plans, read through the caller's transaction when one is open (PGlite has a single connection). */
export class PlanCatalog {
  constructor(
    private readonly q: Queryable,
    private readonly ids: PlanIdMap = {},
  ) {}

  private withIds(p: PlanRow): PlanRow {
    const merged = { ...(p.provider_plan_ids ?? {}) };
    for (const [provider, map] of Object.entries(this.ids) as [BillingProviderId, Record<string, string>][]) {
      if (map[p.code]) merged[provider] = map[p.code];
    }
    return { ...p, provider_plan_ids: merged };
  }

  async all(q: Queryable = this.q): Promise<PlanRow[]> {
    const { rows } = await q.query<PlanRow>(
      "select * from plans where active order by region, interval, price_minor",
    );
    return rows.map((p) => this.withIds(p));
  }

  async byCode(code: string, q: Queryable = this.q): Promise<PlanRow | null> {
    const { rows } = await q.query<PlanRow>("select * from plans where code = $1", [code]);
    return rows[0] ? this.withIds(rows[0]) : null;
  }

  async byId(id: string, q: Queryable = this.q): Promise<PlanRow | null> {
    const { rows } = await q.query<PlanRow>("select * from plans where id = $1", [id]);
    return rows[0] ? this.withIds(rows[0]) : null;
  }

  /** The plan a provider's price or product id sells. Google ids may come with or without the base plan. */
  async forProvider(
    provider: BillingProviderId,
    providerPlanId: string | null,
    q: Queryable = this.q,
  ): Promise<PlanRow | null> {
    if (!providerPlanId) return null;
    const { rows } = await q.query<PlanRow>("select * from plans");
    const plans = rows.map((p) => this.withIds(p));
    return (
      plans.find((p) => p.provider_plan_ids[provider] === providerPlanId) ??
      (provider === "google_play"
        ? (plans.find(
            (p) =>
              p.provider_plan_ids[provider]?.split(":")[0] === providerPlanId.split(":")[0] &&
              !p.provider_plan_ids[provider]?.includes(":"),
          ) ?? null)
        : null)
    );
  }
}
