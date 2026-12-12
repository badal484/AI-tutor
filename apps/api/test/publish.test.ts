import { describe, expect, it } from "vitest";
import { publishRefusal } from "../src/modules/evals/publish.js";

const gate = (passed: boolean) => ({ passed, checks: [] });

describe("publishing the agreement", () => {
  it("refuses a run on the default all split", () => {
    expect(publishRefusal({ split: "all", gate: gate(true) })).toMatch(/--split locked/);
  });

  it("refuses the train split", () => {
    expect(publishRefusal({ split: "train", gate: gate(true) })).toMatch(/--split locked/);
  });

  it("refuses a locked run that failed the gate", () => {
    expect(publishRefusal({ split: "locked", gate: gate(false) })).toMatch(/failed the scoring gate/);
  });

  it("allows a locked run that passed the gate", () => {
    expect(publishRefusal({ split: "locked", gate: gate(true) })).toBeNull();
  });
});
