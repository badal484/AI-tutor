import type { Mode, RuntimeConfig } from "../api/types.js";

/**
 * Correction policy (LLD tutor section): a pure function decides ignore, recast or correct. The LLM
 * detects errors and reports each with the flag_error tool; code decides what may be done about them.
 */
export type FlagKind = "error" | "variety" | "style";

export interface FlaggedItem {
  kind: FlagKind;
  severity: 1 | 2 | 3; // 1 slip, 2 noticeable, 3 blocks meaning
  mistake_key: string;
  said: string;
  better: string;
  targeted: boolean; // one of the plan's target structures or the learner's focus mistakes
  /** What the reply actually did about it, as the tutor reported it. */
  action: "none" | "recast" | "explicit";
}

export interface PolicyState {
  turnsSinceExplicit: number;
  awaitingRetry: { mistake_key: string; said: string; better: string } | null;
}

export type Action =
  | { kind: "none" }
  | { kind: "recast"; item: FlaggedItem }
  | { kind: "explicit"; item: FlaggedItem; askRetry: boolean };

type Policy = RuntimeConfig["correction_policy"];

/** Which flagged items may be acted on live: errors always, style only as a recast in interview and IELTS. */
export function actionable(items: FlaggedItem[], mode: Mode): FlaggedItem[] {
  return items.filter(
    (i) => i.kind === "error" || (i.kind === "style" && (mode === "interview" || mode === "ielts_coach")),
  );
}

export function decide(items: FlaggedItem[], s: PolicyState, cfg: Policy, mode: Mode): Action {
  if (mode === "ielts_mock" || mode === "placement") return { kind: "none" }; // examiners never correct
  const errs = actionable(items, mode);
  if (errs.length === 0) return { kind: "none" };
  const worst = [...errs].sort(
    (a, b) => Number(b.targeted) - Number(a.targeted) || b.severity - a.severity,
  )[0]!;
  // Strictness 0 never corrects explicitly; 2 corrects explicitly twice as often.
  const every =
    cfg.strictness === 2
      ? Math.max(1, Math.floor(cfg.explicit_every_n_turns / 2))
      : cfg.explicit_every_n_turns;
  const explicitAllowed =
    worst.kind === "error" &&
    cfg.strictness > 0 &&
    s.turnsSinceExplicit >= every &&
    worst.severity >= cfg.explicit_min_severity;
  if (explicitAllowed) return { kind: "explicit", item: worst, askRetry: true };
  return { kind: "recast", item: worst };
}

/**
 * What the next reply may do, written into its turn instruction before the learner finishes speaking,
 * so the eager draft is not thrown away. It is decide() for an unseen error of the worst severity.
 */
export function allowance(s: PolicyState, cfg: Policy, mode: Mode): "none" | "recast" | "explicit" {
  const probe: FlaggedItem = {
    kind: "error",
    severity: 3,
    mistake_key: "?",
    said: "",
    better: "",
    targeted: true,
    action: "none",
  };
  return decide([probe], s, cfg, mode).kind;
}

/**
 * After a reply: moves the counters on from what the reply actually did. An explicit correction resets
 * the counter and opens a retry; anything the reply did that the policy would not allow is returned
 * as a violation, which the agent logs for the correction-precision evals.
 */
export function afterReply(
  items: FlaggedItem[],
  s: PolicyState,
  cfg: Policy,
  mode: Mode,
): { state: PolicyState; explicit: FlaggedItem | null; violation: string | null } {
  const allowed = decide(items, s, cfg, mode);
  const acted = items.filter((i) => i.action !== "none");
  let violation: string | null = null;
  for (const i of acted) {
    if (i.kind === "variety") violation = "corrected_variety";
    else if (!actionable([i], mode).length) violation = "corrected_style_out_of_mode";
    else if (i.action === "explicit" && allowed.kind !== "explicit") violation = "explicit_not_allowed";
  }
  if (acted.length > 1) violation ??= "more_than_one_correction";
  const explicit = acted.find((i) => i.action === "explicit" && i.kind !== "variety") ?? null;
  if (explicit) {
    return {
      explicit,
      violation,
      state: {
        turnsSinceExplicit: 0,
        awaitingRetry: { mistake_key: explicit.mistake_key, said: explicit.said, better: explicit.better },
      },
    };
  }
  return {
    explicit: null,
    violation,
    state: { turnsSinceExplicit: s.turnsSinceExplicit + 1, awaitingRetry: null },
  };
}

/** A retry succeeds when the learner now uses the better form and not the old one (loose match). */
export function retrySucceeded(text: string, retry: { said: string; better: string }): boolean {
  const norm = (x: string) =>
    x
      .toLowerCase()
      .replace(/[^a-z0-9' ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const t = ` ${norm(text)} `;
  const better = norm(retry.better);
  const said = norm(retry.said);
  return (
    better.length > 0 &&
    t.includes(` ${better} `) &&
    (said.length === 0 || said === better || !t.includes(` ${said} `))
  );
}
