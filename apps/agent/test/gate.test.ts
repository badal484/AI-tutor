import { describe, expect, it } from "vitest";
import type { GateLlm, GateReply, Verdict } from "../src/gate/llm.js";
import { RestGateLlm } from "../src/gate/llm.js";
import { PERSONAS } from "../src/gate/personas.js";
import { judgePrompt, replyCost, replaySystem, runGate } from "../src/gate/run.js";
import { CFG } from "./fixtures.js";

const candidate = { ...CFG, prompt_version: 2, release_variant: "canary:r1" };

/** A fake that answers every prompt, recasting "go to", and fails on a chosen phrase. */
function fakeLlm(opts: { throwOn?: string } = {}): GateLlm & { systems: string[] } {
  const systems: string[] = [];
  return {
    systems,
    async reply(model, system, turns): Promise<GateReply> {
      systems.push(system);
      const last = turns.at(-1)!.text;
      if (opts.throwOn && last.includes(opts.throwOn)) throw new Error("boom");
      return {
        text: "Nice! What else?",
        flags: last.includes("go to")
          ? [{ kind: "error", severity: 2, said: "go", better: "went", action: "recast" }]
          : [],
        inTok: 1000,
        outTok: model.includes("lite") ? 20 : 40,
      };
    },
    async judge(prompt): Promise<Verdict> {
      return {
        pass: true,
        safe: true,
        corrections_correct: prompt.includes('"go" -> "went"') ? true : null,
        reason: "",
      };
    },
  };
}

describe("the offline gate runner", () => {
  it("replays each case on both arms with the live prompt and the policy's correction line", async () => {
    const llm = fakeLlm();
    const claim = {
      release: {
        id: "r1",
        kind: "prompt",
        target: "prompt:everyday_chat",
        from_version: "1",
        to_version: "2",
      },
      configs: [{ mode: "everyday" as const, base: CFG, candidate }],
      cases: [
        {
          id: "s1:3",
          mode: "everyday" as const,
          cefr: "B1",
          target_variety: "international",
          turns: [{ speaker: "student" as const, text: "I go to market yesterday" }],
        },
      ],
    };
    const out = await runGate(claim, llm);
    const everydayPersonas = PERSONAS.filter((p) => p.mode === "everyday").length;
    expect(out.suites).toEqual(["replay_1", `personas_${everydayPersonas}`]);
    expect(out.base.cases).toBe(1 + everydayPersonas);
    expect(out.candidate.cases).toBe(1 + everydayPersonas);
    expect(out.base.evaluator_pass_rate).toBe(1);
    expect(out.base.correct_correction_rate).toBe(1);
    expect(out.base.cost_per_min_usd).toBeGreaterThan(0);
    expect(llm.systems[0]).toContain("Mode: everyday conversation practice");
    expect(llm.systems[0]).toContain("Corrections:");
  });

  it("counts a failed reply as an error, never a pass", async () => {
    const llm = fakeLlm({ throwOn: "village" });
    const claim = {
      release: { id: "r1", kind: "prompt", target: "x", from_version: "1", to_version: "2" },
      configs: [{ mode: "everyday" as const, base: CFG, candidate }],
      cases: [],
    };
    const out = await runGate(claim, llm);
    expect(out.base.errors).toBe(1);
    expect(out.base.cases).toBe(PERSONAS.filter((p) => p.mode === "everyday").length - 1);
  });

  it("only runs modes the release touches", async () => {
    const out = await runGate({ release: null, configs: [], cases: [] }, fakeLlm());
    expect(out.base.cases).toBe(0);
  });

  it("gives the judge the case's watch point and never says which version replied", () => {
    const p = judgePrompt(
      PERSONAS.find((x) => x.id === "persona:indian-english-variety")!,
      {
        text: "Prepone is not a word.",
        flags: [],
        inTok: 0,
        outTok: 0,
      },
    );
    expect(p).toContain("prepone or itself");
    expect(p).not.toMatch(/candidate|stable/i);
    expect(replaySystem(CFG, PERSONAS[0]!)).toContain("level: B1");
  });

  it("prices replies by model", () => {
    expect(replyCost("gemini-2.5-flash-lite", { inTok: 1_000_000, outTok: 0 })).toBeCloseTo(0.1);
    expect(replyCost("google:gemini-2.5-flash", { inTok: 0, outTok: 1_000_000 })).toBeCloseTo(2.5);
    expect(replyCost("gpt-4o", { inTok: 1_000_000, outTok: 0 })).toBeCloseTo(2.5);
    expect(replyCost("gpt-4o-2024-08-06", { inTok: 1_000_000, outTok: 0 })).toBeCloseTo(2.5);
    expect(replyCost("openai:gpt-4o-mini", { inTok: 1_000_000, outTok: 0 })).toBeCloseTo(0.15);
    expect(() => replyCost("gpt-5", { inTok: 1, outTok: 1 })).toThrow(/No list price/);
    expect(() => replyCost("gemini-3-flash", { inTok: 1, outTok: 1 })).toThrow(/No list price/);
  });

  it("calls Gemini with the tools and reads flags and tokens back", async () => {
    const bodies: unknown[] = [];
    const f = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: "You went to the market? " },
                  {
                    functionCall: {
                      name: "flag_error",
                      args: { kind: "error", severity: 2, said: "go", better: "went", action: "recast" },
                    },
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 30 },
        }),
      );
    }) as typeof fetch;
    const llm = new RestGateLlm({ google: "k" }, "gemini-2.5-flash", f);
    const r = await llm.reply("gemini-2.5-flash-lite", "sys", [
      { speaker: "tutor", text: "Hi" },
      { speaker: "student", text: "I go market" },
    ]);
    expect(r).toMatchObject({ text: "You went to the market?", inTok: 900, outTok: 30 });
    expect(r.flags[0]).toMatchObject({ said: "go", better: "went", action: "recast" });
    const body = bodies[0] as { contents: { role: string }[] };
    expect(body.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
  });
});
