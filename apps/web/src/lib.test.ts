import { describe, expect, it } from "vitest";
import { extensionFor, formatClock, HALF_BANDS, pickMimeType, speakerCodeProblem } from "./lib.js";

describe("web helpers", () => {
  it("formats the countdown", () => {
    expect(formatClock(120)).toBe("2:00");
    expect(formatClock(59.2)).toBe("1:00");
    expect(formatClock(-3)).toBe("0:00");
  });
  it("accepts codes and refuses names", () => {
    expect(speakerCodeProblem("SA-014")).toBeNull();
    expect(speakerCodeProblem("Priya Sharma")).toMatch(/not a name/);
    expect(speakerCodeProblem(" ")).toMatch(/Enter/);
  });
  it("offers every half band from 0 to 9", () => {
    expect(HALF_BANDS).toHaveLength(19);
    expect(HALF_BANDS.at(-1)).toBe(9);
  });
  it("picks a supported recording type and a matching extension", () => {
    expect(pickMimeType((t) => t === "audio/mp4")).toBe("audio/mp4");
    expect(pickMimeType(() => false)).toBeUndefined();
    expect(extensionFor("audio/webm;codecs=opus")).toBe("webm");
    expect(extensionFor("audio/mp4")).toBe("m4a");
  });
});

describe("the pilot pages' colours", () => {
  it("keep their own light text colours, so dark mode can't put pale labels on white cards", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("./pilot.css", import.meta.url), "utf8");
    const pilot = /\.pilot \{([^}]*)\}/.exec(css)?.[1] ?? "";
    for (const v of ["--ink", "--ink-2", "--surface", "--line"])
      expect(pilot).toMatch(new RegExp(`${v}:\\s*#`));
  });
});
