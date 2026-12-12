import { describe, expect, it } from "vitest";
import { fitIsotonic, predictIsotonic } from "../src/modules/assessment/calibration/isotonic.js";
import {
  applyCalibration,
  CalibrationRegistry,
  conformalHalfWidth,
  fitCalibrationModel,
  provisionalBand,
} from "../src/modules/assessment/calibration/model.js";
import { writeJsonAtomic } from "../src/lib/fsutil.js";
import { join } from "node:path";
import { shiftModel, tempDir } from "./helpers.js";

describe("isotonic regression", () => {
  it("pools adjacent violators into a non-decreasing fit", () => {
    const m = fitIsotonic([1, 2, 3, 4], [1, 3, 2, 4]);
    const fitted = [1, 2, 3, 4].map((x) => predictIsotonic(m, x));
    expect(fitted).toEqual([1, 2.5, 2.5, 4]);
    for (let i = 1; i < m.ys.length; i++) expect(m.ys[i]!).toBeGreaterThanOrEqual(m.ys[i - 1]!);
  });
  it("interpolates between blocks and stays flat beyond the ends", () => {
    const m = fitIsotonic([0, 10], [4, 8]);
    expect(predictIsotonic(m, 5)).toBe(6);
    expect(predictIsotonic(m, -5)).toBe(4);
    expect(predictIsotonic(m, 50)).toBe(8);
  });
  it("respects weights", () => {
    const m = fitIsotonic([1, 2], [5, 3], [3, 1]);
    expect(predictIsotonic(m, 1)).toBe(4.5);
  });
});

describe("calibration models", () => {
  it("uses a clearly provisional mapping with a ±1 interval before human grades exist", () => {
    expect(provisionalBand("pron", 50)).toBe(4);
    expect(provisionalBand("pron", 100)).toBe(9);
    expect(provisionalBand("pron", 75)).toBe(6.5);
    expect(provisionalBand("fc", 6.5)).toBe(6.5);
    expect(applyCalibration("gra", 6, null)).toEqual({
      band: 6,
      ciLow: 5,
      ciHigh: 7,
      calibrated: false,
      modelId: null,
    });
  });

  it("sizes intervals by the 80th percentile of calibration errors, at least half a band", () => {
    expect(conformalHalfWidth([0, 0, 0, 0, 0])).toBe(0.5);
    expect(conformalHalfWidth([0, 0.5, 0.5, 1, 1, 1, 1.5, 1.5, 2, 2])).toBe(2); // rank ceil(11*0.8)=9 → 2
    expect(conformalHalfWidth([0.2, 0.7])).toBe(1); // rounds up to a half band
  });

  it("fits a model that corrects a model that scores high", () => {
    // The AI says one band too high, consistently.
    const rows = Array.from({ length: 40 }, (_, i) => {
      const human = 4 + (i % 9) * 0.5;
      return { itemId: `i${i}`, raw: human + 1, human };
    });
    const m = fitCalibrationModel(
      "lr",
      rows.slice(0, 30),
      rows.slice(30),
      "train-x",
      new Date("2026-12-12T00:00:00Z"),
    );
    expect(m.id).toMatch(/^cal_lr_[0-9a-f]{12}$/);
    expect(m.metrics).toMatchObject({ nTrain: 30, nCalibration: 10 });
    expect(m.metrics.maeCalibration).toBe(0);
    const c = applyCalibration("lr", 7, m);
    expect(c).toMatchObject({ band: 6, calibrated: true, modelId: m.id });
    expect(c.ciHigh - c.ciLow).toBe(1);
  });

  it("refuses to fit on too few answers", () => {
    expect(() => fitCalibrationModel("fc", [{ itemId: "a", raw: 6, human: 6 }], [], "t")).toThrow(
      /at least 10/,
    );
  });

  it("reads the live models named in live.json", async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const reg = new CalibrationRegistry(dir);
      expect(await reg.live()).toEqual({});
      const m = shiftModel("fc", -0.5);
      await writeJsonAtomic(join(dir, "models", `${m.id}.json`), m);
      await writeJsonAtomic(join(dir, "live.json"), { fc: m.id });
      expect((await reg.live()).fc?.id).toBe(m.id);
      expect(await reg.list()).toContain(m.id);
    } finally {
      await cleanup();
    }
  });
});
