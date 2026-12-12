import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { PilotConfig } from "./api.js";
import { CONSENT_VERSION } from "./consent.js";
import { GradePage } from "./pages/GradePage.js";
import { RecordPage } from "./pages/RecordPage.js";

beforeAll(() => {
  const mem = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});

const config: PilotConfig = {
  consentVersion: CONSENT_VERSION,
  accentGroups: ["south_asian", "west_african"],
  questions: [
    { id: "p2", part: 2, question: "Describe a journey you remember well.", bullets: ["where you went"] },
  ],
};

describe("pages render", () => {
  it("record page shows consent, metadata fields and the Part 2 start button", () => {
    const html = renderToString(<RecordPage config={config} mode="record" />);
    expect(html).toContain("Speaker code");
    expect(html).toContain("South Asian");
    expect(html).toContain("withdraw at any time");
    expect(html).toContain("one minute to prepare");
  });
  it("upload page offers the file picker and a reference transcript", () => {
    const html = renderToString(<RecordPage config={config} mode="upload" />);
    expect(html).toContain("Human transcript");
    expect(html).toContain('type="file"');
  });
  it("grade page asks for the grader code", () => {
    expect(renderToString(<GradePage />)).toContain("Grader access code");
  });
});
