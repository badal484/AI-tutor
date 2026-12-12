import { newId } from "../src/lib/ids.js";
import { CRITERIA, type AnswerScore, type Criterion } from "../src/modules/assessment/types.js";
import type { AccentGroup, HumanLabel, PilotItem } from "../src/modules/pilot/types.js";

export function item(over: Partial<PilotItem> = {}): PilotItem {
  const id = over.id ?? newId();
  return {
    id,
    createdAt: "2026-12-12T00:00:00Z",
    speakerCode: over.speakerCode ?? `spk-${id.slice(-6)}`,
    firstLanguage: "Hindi",
    accentGroup: "south_asian",
    part: 2,
    question: "Describe a teacher who influenced you.",
    consent: { audio: true, research: true, version: "pilot-consent-2026-12", at: "2026-12-12T00:00:00Z" },
    source: "recorded",
    audio: {
      provider: "local",
      key: `${id}.wav`,
      durationMs: 120_000,
      sampleRate: 16000,
      bytes: 1,
      originalContentType: "audio/webm",
    },
    ...over,
  };
}

export function label(
  itemId: string,
  graderId: string,
  b: number | Record<Criterion, number>,
  blind = true,
): HumanLabel {
  const bands = typeof b === "number" ? { fc: b, lr: b, gra: b, pron: b } : b;
  return { itemId, graderId, bands, blind, createdAt: "2026-12-12T00:00:00Z" };
}

export function score(
  answerId: string,
  b: number | Record<Criterion, number>,
  flags: string[] = [],
): AnswerScore {
  const bands = typeof b === "number" ? { fc: b, lr: b, gra: b, pron: b } : b;
  return {
    answerId,
    engineVersion: "engine-test",
    durationS: 120,
    status: "done",
    criteria: Object.fromEntries(
      CRITERIA.map((c) => [
        c,
        {
          criterion: c,
          raw: bands[c],
          band: bands[c],
          ciLow: bands[c] - 0.5,
          ciHigh: bands[c] + 0.5,
          calibrated: true,
          evidence: [],
        },
      ]),
    ),
    flags,
    createdAt: "2026-12-12T00:00:00Z",
  };
}

/** n answers in one accent group; the AI is off by `aiOffset` bands; the two graders agree within half a band. */
export function dataset(n: number, group: AccentGroup, aiOffset: number, prefix: string = group) {
  const items: PilotItem[] = [];
  const labels: HumanLabel[] = [];
  const scores = new Map<string, AnswerScore>();
  for (let i = 0; i < n; i++) {
    const it = item({ accentGroup: group, speakerCode: `${prefix}-${i}` });
    const human = 4.5 + (i % 8) * 0.5;
    items.push(it);
    labels.push(label(it.id, "trainer-a", human), label(it.id, "trainer-b", human + (i % 2 ? 0.5 : 0)));
    scores.set(it.id, score(it.id, Math.min(9, human + aiOffset)));
  }
  return { items, labels, scores };
}
