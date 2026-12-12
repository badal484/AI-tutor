import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registry } from "../src/platform/metrics.js";
import { makeCore, type TestCore } from "./core-helpers.js";

/**
 * The Grafana dashboards in ops/grafana are JSON nobody runs in CI, so check them here: every
 * Prometheus query names a metric the API or worker really exports, and every SQL query runs against
 * the real schema once Grafana's macros and variables are filled in.
 */
const DIR = join(import.meta.dirname, "../../../ops/grafana/dashboards");

interface Target {
  datasource?: { uid?: string };
  expr?: string;
  rawSql?: string;
}
interface Panel {
  id: number;
  type: string;
  title: string;
  datasource?: { uid?: string };
  gridPos: { x: number; y: number; w: number; h: number };
  targets?: Target[];
}
interface Dashboard {
  uid: string;
  title: string;
  panels: Panel[];
  templating: { list: { name: string; query: unknown; datasource?: { uid?: string } }[] };
}

const dashboards = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ file: f, d: JSON.parse(readFileSync(join(DIR, f), "utf8")) as Dashboard }));

const targets = dashboards.flatMap(({ file, d }) =>
  d.panels.flatMap((p) => (p.targets ?? []).map((t) => ({ file, panel: p.title, t }))),
);

/** Grafana's macros and this repo's dashboard variables, as plain SQL for a 30-day range. */
function fillSql(q: string): string {
  return q
    .replace(/\$__timeFilter\(([^)]+)\)/g, "$1 between now() - interval '30 days' and now()")
    .replace(/\$__timeFrom\(\)/g, "(now() - interval '30 days')")
    .replace(/\$__timeTo\(\)/g, "now()")
    .replace(/\$release/g, "00000000-0000-4000-8000-000000000000")
    .replace(/\$inr_per_usd/g, "85");
}

/** Metric names in a PromQL expression: identifiers with an underscore that a selector or range follows. */
function metricNames(expr: string): string[] {
  return [...expr.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*(?=[{[)])/g)].map((m) => m[1]!);
}

describe("Grafana dashboards", () => {
  let tc: TestCore;
  beforeAll(async () => {
    tc = await makeCore();
  });
  afterAll(async () => {
    await tc?.cleanup();
  });

  it("has the four dashboards, each with unique panel ids that fit the grid", () => {
    expect(dashboards.map((x) => x.d.title).sort()).toEqual([
      "Business",
      "Eval and release",
      "Live quality",
      "Scoring health",
    ]);
    for (const { d } of dashboards) {
      const ids = d.panels.map((p) => p.id);
      expect(new Set(ids).size, d.title).toBe(ids.length);
      for (const p of d.panels) {
        expect(p.gridPos.x + p.gridPos.w, `${d.title}: ${p.title}`).toBeLessThanOrEqual(24);
        if (p.type !== "row") expect(p.targets?.length, `${d.title}: ${p.title}`).toBeGreaterThan(0);
      }
    }
  });

  it("only uses the provisioned data sources", () => {
    for (const { t, panel } of targets)
      expect(["prometheus", "postgres"], panel).toContain(t.datasource?.uid);
    for (const { d } of dashboards)
      for (const v of d.templating.list)
        if (v.datasource) expect(["prometheus", "postgres"]).toContain(v.datasource.uid);
  });

  it("asks Prometheus only for metrics the API and worker export", async () => {
    const exported = new Set<string>();
    for (const m of await registry.getMetricsAsJSON()) {
      exported.add(m.name);
      if (String(m.type) === "histogram")
        for (const s of ["_bucket", "_sum", "_count"]) exported.add(`${m.name}${s}`);
    }
    const promTargets = targets.filter((x) => x.t.expr);
    expect(promTargets.length).toBeGreaterThan(20);
    for (const { t, panel } of promTargets) {
      const names = metricNames(t.expr!);
      expect(names.length, `${panel}: ${t.expr}`).toBeGreaterThan(0);
      for (const n of names) expect(exported.has(n), `${panel} uses ${n}, which nothing exports`).toBe(true);
    }
  });

  it("runs every SQL query against the real schema", async () => {
    const sqlTargets = targets.filter((x) => x.t.rawSql);
    const queries = [
      ...sqlTargets.map((x) => ({ where: x.panel, sql: x.t.rawSql! })),
      ...dashboards.flatMap(({ d }) =>
        d.templating.list
          .filter((v) => v.datasource?.uid === "postgres" && typeof v.query === "string")
          .map((v) => ({ where: `variable ${v.name}`, sql: v.query as string })),
      ),
    ];
    expect(queries.length).toBeGreaterThan(25);
    for (const q of queries) {
      const filled = fillSql(q.sql);
      expect(filled, q.where).not.toMatch(/\$[a-z_]/);
      await expect(tc.core.db.query(filled), q.where).resolves.toBeDefined();
    }
  });
});
