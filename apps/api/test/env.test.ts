import { describe, expect, it } from "vitest";
import { loadEnv, parseGraderTokens } from "../src/config/env.js";

describe("environment", () => {
  it("starts with no keys at all, using safe defaults", () => {
    const env = loadEnv({});
    expect(env.PORT).toBe(8080);
    expect(env.STORAGE_PROVIDER).toBe("local");
    expect(env.DEEPGRAM_MODEL).toBe("nova-3");
    expect(env.DEEPGRAM_API_KEY).toBeUndefined();
    expect(env.ADMIN_TOKEN).toBeUndefined();
  });
  it("treats blank values as unset and trims keys", () => {
    const env = loadEnv({ GEMINI_API_KEY: "  ", AZURE_SPEECH_KEY: " abc " });
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.AZURE_SPEECH_KEY).toBe("abc");
  });
  it("rejects bad values with the setting's name", () => {
    expect(() => loadEnv({ STORAGE_PROVIDER: "s3" })).toThrow(/STORAGE_PROVIDER/);
    expect(() => loadEnv({ PORT: "abc" })).toThrow(/PORT/);
  });
  it("parses grader tokens and refuses short ones", () => {
    const m = parseGraderTokens("trainer_a:aaaaaaaaaaaaaaaa1, trainer_b:bbbbbbbbbbbbbbbb2");
    expect(m.get("aaaaaaaaaaaaaaaa1")).toBe("trainer_a");
    expect(m.get("bbbbbbbbbbbbbbbb2")).toBe("trainer_b");
    expect(() => parseGraderTokens("trainer_a:short")).toThrow();
  });
});

describe("consent text", () => {
  it("the recording page and the API name the same consent version", async () => {
    const { readFile } = await import("node:fs/promises");
    const { PILOT_CONSENT_VERSION } = await import("../src/modules/pilot/types.js");
    const page = await readFile(new URL("../../web/src/consent.ts", import.meta.url), "utf8");
    expect(page).toContain(`CONSENT_VERSION = "${PILOT_CONSENT_VERSION}"`);
  });
});
