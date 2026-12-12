import type { EvalReport } from "./harness.js";

/**
 * The published agreement is what the public gate reads before any learner sees an overall band, so it
 * may only come from the honest number: the locked test set, on a run that passed the scoring gate.
 * Returns the reason publishing must be refused, or null when the report may be published.
 */
export function publishRefusal(report: Pick<EvalReport, "split" | "gate">): string | null {
  if (report.split !== "locked")
    return `--publish needs --split locked (this run used "${report.split}"); only the locked test set is published`;
  if (!report.gate.passed)
    return "--publish refused: this run failed the scoring gate, so its agreement must not reach learners";
  return null;
}
