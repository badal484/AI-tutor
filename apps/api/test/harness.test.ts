import { describe, expect, it } from "vitest";
import { evaluate, isLocked, inSplit } from "../src/modules/evals/harness.js";
import { renderMarkdown } from "../src/modules/evals/report.js";
import { dataset, item, label, score } from "./fixtures.js";

const now = new Date("2026-12-12T00:00:00Z");

describe("locked test split", () => {
  it("locks about 20% of speakers, by speaker, deterministically", () => {
    const codes = Array.from({ length: 2000 }, (_, i) => `speaker-${i}`);
    const locked = codes.filter((c) => isLocked({ speakerCode: c })).length / codes.length;
    expect(locked).toBeGreaterThan(0.17);
    expect(locked).toBeLessThan(0.23);
    const one = { speakerCode: "speaker-7" };
    expect(inSplit(one, "locked")).toBe(isLocked(one));
    expect(inSplit(one, "train")).toBe(!isLocked(one));
    expect(inSplit(one, "all")).toBe(true);
  });
});

describe("evaluate", () => {
  it("passes when the AI matches the human average and beats the human ceiling", () => {
    const d = dataset(40, "south_asian", 0);
    const r = evaluate(d.items, d.labels, d.scores, { now });
    expect(r.items).toMatchObject({ total: 40, scored: 40, graded: 40, doublyGraded: 40 });
    expect(r.criteria.fc.ai.withinHalf).toBe(1);
    expect(r.criteria.fc.humanCeiling.withinHalf).toBe(1);
    expect(r.gate.passed).toBe(true);
    expect(r.publishedAgreement).toEqual({ fc: 1, lr: 1, gra: 1, pron: 1 });
  });

  it("fails the gate when the AI is a band too high, and shows it as bias", () => {
    const d = dataset(40, "south_asian", 1);
    const r = evaluate(d.items, d.labels, d.scores, { now });
    expect(r.gate.passed).toBe(false);
    expect(r.criteria.gra.ai.bias).toBeGreaterThan(0.5);
    expect(r.gate.checks.find((c) => c.name.startsWith("gra: within half"))?.passed).toBe(false);
  });

  it("fails an accent group whose error is more than 0.25 above overall, once it has 30 answers", () => {
    const a = dataset(60, "south_asian", 0);
    const b = dataset(30, "west_african", 1);
    const r = evaluate(
      [...a.items, ...b.items],
      [...a.labels, ...b.labels],
      new Map([...a.scores, ...b.scores]),
      {
        now,
        minWithinHalf: 0.5,
      },
    );
    const check = r.gate.checks.find((c) => c.name === "pron: west_african error within 0.25 of overall");
    expect(check?.passed).toBe(false);
    expect(r.criteria.pron.byAccentGroup.find((g) => g.group === "west_african")?.countsForGate).toBe(true);
  });

  it("shows small groups without letting them decide the gate", () => {
    const a = dataset(40, "south_asian", 0);
    const b = dataset(5, "east_asian", 2);
    const r = evaluate(
      [...a.items, ...b.items],
      [...a.labels, ...b.labels],
      new Map([...a.scores, ...b.scores]),
      {
        now,
        minWithinHalf: 0.5,
      },
    );
    expect(r.criteria.fc.byAccentGroup.find((g) => g.group === "east_asian")).toMatchObject({
      n: 5,
      countsForGate: false,
    });
    expect(r.gate.checks.some((c) => c.name.includes("east_asian"))).toBe(false);
  });

  it("ignores grades given after seeing the AI score", () => {
    const it1 = item();
    const r = evaluate([it1], [label(it1.id, "t", 6, false)], new Map([[it1.id, score(it1.id, 6)]]), { now });
    expect(r.items.graded).toBe(0);
    expect(r.gate.passed).toBe(false);
  });

  it("counts failed and uncalibrated answers", () => {
    const a = item();
    const b = item();
    const failed = { ...score(a.id, 6), status: "failed" as const, criteria: {} };
    const r = evaluate(
      [a, b],
      [],
      new Map([
        [a.id, failed],
        [b.id, score(b.id, 6, ["uncalibrated"])],
      ]),
      { now },
    );
    expect(r.items).toMatchObject({ failed: 1, uncalibrated: 1, scored: 1 });
  });

  it("applies the offline gate against a stable baseline", () => {
    const good = dataset(40, "south_asian", 0, "x");
    const base = evaluate(good.items, good.labels, good.scores, { now });
    const worse = new Map(
      [...good.scores].map(([id, s], i) => [id, i % 4 === 0 ? score(id, s.criteria.fc!.band + 1.5) : s]),
    );
    const r = evaluate(good.items, good.labels, worse, { now, baseline: base, minWithinHalf: 0.5 });
    expect(r.gate.checks.find((c) => c.name.startsWith("fc: within-half drop"))?.passed).toBe(false);
  });

  it("reports word error rate by accent group when reference transcripts exist", () => {
    const it1 = item({ referenceTranscript: "I went to the market" });
    const r = evaluate([it1], [], new Map(), {
      now,
      transcripts: new Map([[it1.id, "I want to the market"]]),
    });
    expect(r.werByAccentGroup).toEqual([{ group: "south_asian", n: 1, meanWer: 0.2 }]);
  });

  it("renders a readable report", () => {
    const d = dataset(12, "south_asian", 0);
    const md = renderMarkdown(evaluate(d.items, d.labels, d.scores, { now }));
    expect(md).toContain("# Scoring agreement report");
    expect(md).toContain("Fluency and coherence");
    expect(md).toContain("## By accent group");
  });
});
