import { createHash } from "node:crypto";
import { one, type Queryable } from "../../db/db.js";
import { DEFAULT_RUNTIME, RuntimeConfigSchema, type Mode, type RuntimeConfig } from "./runtime.js";

export interface Release {
  id: string;
  kind: "prompt" | "config" | "calibration" | "policy";
  target: string;
  from_version: string;
  to_version: string;
  status: string;
  canary_pct: number;
  salt: string;
}

/**
 * Sticky canary assignment by user, not by session (Recommended change 4): the same user always lands
 * in the same arm of a release, and guard metrics compare people.
 */
export function inCanary(userId: string, rel: Pick<Release, "salt" | "canary_pct">): boolean {
  const h = createHash("sha256").update(`${rel.salt}:${userId}`).digest();
  return h.readBigUInt64BE(0) % 1000n < BigInt(rel.canary_pct * 10);
}

/**
 * Apply one release's candidate to a lesson type's config. Targets: prompt:<name> (to_version is the
 * prompt version), config:<field> (to_version is the field's JSON value) and policy:correction (to_version
 * is the policy as JSON). Any target may end in :<mode> to change one lesson type only.
 * Calibration releases go through shadow scoring, not the live config.
 */
export function applyRelease(cfg: RuntimeConfig, rel: Release, mode: Mode): RuntimeConfig {
  const [kind, name, only] = rel.target.split(":") as [string, string | undefined, string | undefined];
  if (only !== undefined && only !== mode) return cfg;
  const next = structuredClone(cfg);
  if (kind === "prompt" && name === cfg.prompt_name) {
    next.prompt_version = Number(rel.to_version);
  } else if (kind === "config" && name && name in next) {
    (next as Record<string, unknown>)[name] = JSON.parse(rel.to_version);
  } else if (kind === "policy" && name === "correction") {
    next.correction_policy = { ...next.correction_policy, ...JSON.parse(rel.to_version) };
  } else {
    return cfg; // the release does not touch this mode's config
  }
  next.release_variant = `canary:${rel.id}`;
  return RuntimeConfigSchema.parse(next);
}

interface Cached<T> {
  value: T;
  at: number;
}

/**
 * Versioned config (app_config, feature_flags, releases) with a 60-second cache, so a rollback reaches
 * new sessions within a minute. The runtime reads only from Postgres (Langfuse outages can't break a call).
 */
export class ConfigRegistry {
  private readonly cache = new Map<string, Cached<unknown>>();

  constructor(
    private readonly q: Queryable,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value as T;
    const value = await load();
    this.cache.set(key, { value, at: this.now() });
    return value;
  }

  invalidate(): void {
    this.cache.clear();
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    return this.cached(`cfg:${key}`, async () => {
      const row = await one<{ value: T }>(this.q, "select value from app_config where key = $1", [key]);
      return row ? row.value : fallback;
    });
  }

  /** A kill switch is on when feature_flags has the key with rule {"on": true}. */
  async kill(name: string): Promise<boolean> {
    return this.cached(`kill:${name}`, async () => {
      const row = await one<{ rule: { on?: boolean } }>(
        this.q,
        "select rule from feature_flags where key = $1",
        [`kill:${name}`],
      );
      return row?.rule?.on === true;
    });
  }

  async activeReleases(): Promise<Release[]> {
    return this.cached("releases:active", async () => {
      const { rows } = await this.q.query<Release>(
        "select id, kind, target, from_version, to_version, status, canary_pct, salt from releases where status = 'canary'",
      );
      return rows;
    });
  }

  async resolve(userId: string, mode: Mode): Promise<RuntimeConfig> {
    const override = await this.get<Partial<RuntimeConfig>>(`runtime:${mode}`, {});
    let cfg = RuntimeConfigSchema.parse({ ...DEFAULT_RUNTIME[mode], ...override });
    for (const rel of await this.activeReleases()) {
      if (inCanary(userId, rel)) cfg = applyRelease(cfg, rel, mode);
    }
    if (await this.kill("llm:gemini")) cfg = { ...cfg, llm_primary: cfg.llm_fallback };
    if (await this.kill("stt:flux")) cfg = { ...cfg, stt: cfg.stt_fallback, eager_eot: false };
    if (await this.kill("tts:aura")) cfg = { ...cfg, tts_voice: cfg.tts_fallback };
    return cfg;
  }
}

/** Agent regions (Global-readiness review 1): one at launch; more are rows in app_config. */
export interface AgentRegion {
  region: string;
  agent_name: string;
  countries: string[]; // ISO codes served by this region; "*" for the default
}

export const DEFAULT_REGIONS = (agentName: string): AgentRegion[] => [
  { region: "ap-south", agent_name: agentName, countries: ["*"] },
];

export function pickRegion(regions: AgentRegion[], country: string | null | undefined): AgentRegion {
  const c = (country ?? "").toUpperCase();
  return (
    regions.find((r) => c && r.countries.includes(c)) ??
    regions.find((r) => r.countries.includes("*")) ??
    regions[0]!
  );
}
