import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCsv } from "../src/cli/common.js";
import { engineVersions } from "../src/modules/assessment/pipeline.js";
import { collectCalibrationRows, fitAll } from "../src/modules/evals/calibrate.js";
import { evaluate, isLocked } from "../src/modules/evals/harness.js";
import { PilotService } from "../src/modules/pilot/service.js";
import { PilotStore } from "../src/modules/pilot/store.js";
import { NewItemSchema, PILOT_CONSENT_VERSION } from "../src/modules/pilot/types.js";
import { LocalStorage } from "../src/modules/storage/local.js";
import type { StorageProvider, StoredObject } from "../src/modules/storage/types.js";
import { FakeLlm, fakeDeps, pronResult, rubricOut, tempDir, toneWav } from "./helpers.js";
import { spawnSync } from "node:child_process";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => ({ dir, cleanup } = await tempDir()));
afterEach(async () => cleanup());

const meta = (speakerCode: string) =>
  NewItemSchema.parse({
    speakerCode,
    firstLanguage: "Yoruba",
    accentGroup: "west_african",
    part: 2,
    question: "Describe a place you like to visit.",
    consentAudio: "true",
    consentResearch: "true",
    consentVersion: PILOT_CONSENT_VERSION,
    source: "uploaded",
  });

describe("pilot store", () => {
  it("refuses ids and names that could escape its folder", async () => {
    const store = new PilotStore(dir);
    expect(await store.getItem("../../etc/passwd")).toBeNull();
    await expect(store.get("../x", "k")).rejects.toThrow(/Not an item id/);
  });
  it("replays idempotent work", async () => {
    const store = new PilotStore(dir);
    let n = 0;
    const run = () => store.idempotent("s", "key", async () => ++n);
    expect(await run()).toBe(1);
    expect(await run()).toBe(1);
    expect(await store.idempotent("s", undefined, async () => ++n)).toBe(2);
  });
});

describe("the whole pilot loop: record, grade, score, calibrate, evaluate", () => {
  it("fits calibration from stored raw outputs and the locked split stays out of training", async () => {
    const store = new PilotStore(dir);
    let raw = 7;
    const steps = store;
    const deps = () =>
      fakeDeps({
        steps,
        rubricLlm: new FakeLlm("gemini", "flash", [rubricOut({ fc: raw, lr: raw, gra: raw })]),
      });
    let current = deps();
    const svc = new PilotService({
      store,
      storage: new LocalStorage(`${dir}/audio`),
      ffmpegPath: "ffmpeg",
      pipeline: async () => current,
    });

    // 60 answers; the AI says one band higher than the trainers.
    for (let i = 0; i < 60; i++) {
      const it = await svc.createItem(meta(`WA-${i}`), toneWav(6), "audio/wav");
      const human = 4.5 + (i % 7) * 0.5;
      raw = Math.min(9, human + 1);
      current = deps();
      current.pron.result = pronResult(50 + (human - 4) * 10 + 10); // pron also a band high on the provisional map
      await svc.saveLabel(it.id, "trainer_a", { fc: human, lr: human, gra: human, pron: human });
      await svc.saveLabel(it.id, "trainer_b", { fc: human, lr: human, gra: human, pron: human });
      const s = await svc.scoreItem(it.id);
      expect(s.status).toBe("done");
    }
    const { stepKeys, engineVersion } = engineVersions(current);
    const items = await store.listItems();
    const before = evaluate(items, await store.allLabels(), await store.scoresFor(engineVersion));
    expect(before.criteria.fc.ai.bias).toBeCloseTo(1, 1);

    const rows = await collectCalibrationRows(store, stepKeys);
    const lockedIds = new Set(items.filter(isLocked).map((i) => i.id));
    expect(lockedIds.size).toBeGreaterThan(0);
    expect(rows.fc.some((r) => lockedIds.has(r.itemId))).toBe(false);

    const models = fitAll(rows, new Date("2026-12-12T00:00:00Z"));
    // Rescoring with the new models reuses every provider result and removes the bias.
    const calibrated = fakeDeps({
      steps,
      calibration: models,
      rubricLlm: new FakeLlm("gemini", "flash", [new Error("must not be called")]),
    });
    const svc2 = new PilotService({
      store,
      storage: new LocalStorage(`${dir}/audio`),
      ffmpegPath: "ffmpeg",
      pipeline: async () => calibrated,
    });
    for (const it of items) await svc2.scoreItem(it.id);
    expect(calibrated.stt.calls + calibrated.pron.calls + calibrated.rubricLlm.calls).toBe(0);
    const after = evaluate(
      items,
      await store.allLabels(),
      await store.scoresFor(engineVersions(calibrated).engineVersion),
      {
        split: "locked",
      },
    );
    expect(after.criteria.fc.ai.withinHalf).toBe(1);
    expect(after.criteria.pron.ai.withinHalf).toBe(1);
    expect(after.items.uncalibrated).toBe(0);
  });

  it("deletes the audio and every record when consent is withdrawn", async () => {
    const store = new PilotStore(dir);
    const deleted: string[] = [];
    const local = new LocalStorage(`${dir}/audio`);
    const storage: StorageProvider = {
      id: "local",
      archiveFormat: "wav",
      put: (k, b, t) => local.put(k, b, t),
      get: (o) => local.get(o),
      signedUrl: async () => null,
      delete: async (o: Pick<StoredObject, "key">) => {
        deleted.push(o.key);
        await local.delete(o);
      },
    };
    const current = fakeDeps({ steps: store });
    const svc = new PilotService({ store, storage, ffmpegPath: "ffmpeg", pipeline: async () => current });
    const it = await svc.createItem(meta("WA-x"), toneWav(6), "audio/wav");
    await svc.saveLabel(it.id, "trainer_a", { fc: 6, lr: 6, gra: 6, pron: 6 });
    await svc.scoreItem(it.id);
    expect(await svc.deleteItem(it.id)).toBe(true);
    expect(deleted).toEqual([it.audio.key]);
    expect(await store.getItem(it.id)).toBeNull();
    expect(await store.labelsFor(it.id)).toEqual([]);
    expect(await store.get(it.id, engineVersions(current).stepKeys.transcribe)).toBeNull();
  });

  it.skipIf(!hasFfmpeg)(
    "archives m4a where the storage provider doesn't take WAV, and scores from it",
    async () => {
      const store = new PilotStore(dir);
      const local = new LocalStorage(`${dir}/audio`);
      const puts: string[] = [];
      const storage: StorageProvider = {
        id: "imagekit",
        archiveFormat: "m4a",
        put: (k, b, t) => (puts.push(`${k} ${t}`), local.put(k, b, t)),
        get: (o) => local.get(o),
        signedUrl: async (o) => `https://ik.example/${o.key}?ik-s=x`,
        delete: (o) => local.delete(o),
      };
      const current = fakeDeps({ steps: store });
      const svc = new PilotService({ store, storage, ffmpegPath: "ffmpeg", pipeline: async () => current });
      const it = await svc.createItem(meta("WA-m"), toneWav(6), "audio/webm");
      expect(puts[0]).toMatch(/\.m4a audio\/mp4$/);
      expect(await svc.playback(it)).toEqual({ url: `https://ik.example/${it.audio.key}?ik-s=x` });
      expect((await svc.scoreItem(it.id)).status).toBe("done");
    },
  );
});

describe("CSV reader", () => {
  it("reads quoted fields, escaped quotes and CRLF", () => {
    const rows = parseCsv('Item_ID,grader_id,note\r\na,b,"one, two"\r\nc,d,"say ""hi"""\r\n\r\n');
    expect(rows).toEqual([
      { item_id: "a", grader_id: "b", note: "one, two" },
      { item_id: "c", grader_id: "d", note: 'say "hi"' },
    ]);
  });
});
