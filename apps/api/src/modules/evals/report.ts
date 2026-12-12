import { CRITERIA, CRITERION_NAMES } from "../assessment/types.js";
import type { EvalReport } from "./harness.js";
import type { PairMetrics } from "./metrics.js";

const f = (x: number | null | undefined, pct = false): string =>
  x === null || x === undefined ? "–" : pct ? `${Math.round(x * 100)}%` : String(x);

const row = (label: string, m: PairMetrics): string =>
  `| ${label} | ${m.n} | ${f(m.exact, true)} | ${f(m.withinHalf, true)} | ${f(m.mae)} | ${f(m.bias)} | ${f(m.qwk)} |`;

const HEAD =
  "| | n | exact | within ½ band | MAE | bias (AI − human) | QWK |\n|---|---:|---:|---:|---:|---:|---:|";

/** A readable report for the founder and the trainers; the JSON next to it is the source of truth. */
export function renderMarkdown(r: EvalReport): string {
  const out: string[] = [];
  out.push(`# Scoring agreement report`);
  out.push("");
  out.push(
    `Generated ${r.generatedAt} on the **${r.split}** split. Engine: \`${r.engineVersion ?? "none"}\`.`,
  );
  out.push("");
  out.push(
    `Items: ${r.items.total} in split, ${r.items.scored} scored, ${r.items.graded} with blind human grades, ` +
      `${r.items.doublyGraded} graded by two trainers, ${r.items.failed} failed to score, ${r.items.uncalibrated} scored without calibration.`,
  );
  out.push("");
  out.push(`## Gate: ${r.gate.passed ? "PASSED" : "NOT PASSED"}`);
  out.push("");
  for (const c of r.gate.checks) out.push(`- ${c.passed ? "✅" : "❌"} ${c.name} (${c.detail})`);
  out.push("");
  out.push("## Agreement with the human average");
  out.push("");
  out.push(HEAD);
  for (const c of CRITERIA) out.push(row(CRITERION_NAMES[c], r.criteria[c].ai));
  out.push(row("Overall band", r.overall));
  out.push("");
  out.push("## Ceiling: trainer A vs trainer B");
  out.push("");
  out.push(HEAD);
  for (const c of CRITERIA) out.push(row(CRITERION_NAMES[c], r.criteria[c].humanCeiling));
  out.push("");
  out.push("## Low band slice (human average 5 or below)");
  out.push("");
  out.push(
    "Score compression shows up here first: a scorer that never gives low bands has a large positive bias.",
  );
  out.push("");
  out.push(HEAD);
  for (const c of CRITERIA) out.push(row(CRITERION_NAMES[c], r.criteria[c].lowBand));
  out.push("");
  out.push("| | AI band spread (sd) | human band spread (sd) |\n|---|---:|---:|");
  for (const c of CRITERIA)
    out.push(`| ${CRITERION_NAMES[c]} | ${f(r.criteria[c].aiStdev)} | ${f(r.criteria[c].humanStdev)} |`);
  out.push("");
  for (const [title, key] of [
    ["By accent group", "byAccentGroup"],
    ["By first language", "byFirstLanguage"],
    ["By human band", "byHumanBand"],
  ] as const) {
    out.push(`## ${title}`);
    out.push("");
    out.push(`Groups with fewer than 30 answers are shown but don't count toward the gate.`);
    out.push("");
    for (const c of CRITERIA) {
      out.push(`**${CRITERION_NAMES[c]}**`);
      out.push("");
      out.push(HEAD);
      for (const g of r.criteria[c][key]) out.push(row(`${g.group}${g.countsForGate ? "" : " *"}`, g));
      out.push("");
    }
  }
  if (r.werByAccentGroup.length) {
    out.push("## Speech-to-text word error rate by accent group");
    out.push("");
    out.push("| group | n | mean WER |\n|---|---:|---:|");
    for (const g of r.werByAccentGroup) out.push(`| ${g.group} | ${g.n} | ${f(g.meanWer, true)} |`);
    out.push("");
  }
  return out.join("\n");
}
