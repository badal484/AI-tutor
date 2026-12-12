import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { clampBand, roundHalf, roundHalfUp } from "../../../lib/bands.js";
import { readJsonOrNull } from "../../../lib/fsutil.js";
import { shortHash } from "../../../lib/hash.js";
import type { Criterion } from "../types.js";
import { fitIsotonic, predictIsotonic, type IsotonicModel } from "./isotonic.js";

/** One fitted calibration model: the file form of a calibration_models row (LLD schema). */
export interface CalibrationModel {
  id: string;
  criterion: Criterion;
  stage: "isotonic";
  model: IsotonicModel;
  /** Conformal half-widths per predicted-band bucket (80th percentile of absolute error). */
  intervals: { bucketLow: number; bucketHigh: number; halfWidth: number }[];
  defaultHalfWidth: number;
  trainSetVersion: string;
  status: "candidate" | "shadow" | "live" | "retired";
  metrics: { nTrain: number; nCalibration: number; maeCalibration: number };
  createdAt: string;
}

export interface Calibrated {
  band: number;
  ciLow: number;
  ciHigh: number;
  calibrated: boolean;
  modelId: string | null;
}

/**
 * Before any human grades exist there is nothing to calibrate against, so the pipeline uses a fixed,
 * clearly provisional mapping and a wide ±1 band interval. These answers are marked calibrated=false
 * and the public gate never shows their overall band.
 *   fc, lr, gra: the LLM raw band as is.
 *   pron: Azure PronScore 0..100 mapped linearly so 50 → 4 and 100 → 9 (a guess to be replaced by isotonic).
 */
export const PROVISIONAL_HALF_WIDTH = 1.0;

export function provisionalBand(criterion: Criterion, raw: number): number {
  if (criterion === "pron") return roundHalf(clampBand(4 + (raw - 50) / 10));
  return roundHalf(raw);
}

export function applyCalibration(
  criterion: Criterion,
  raw: number,
  model: CalibrationModel | null,
): Calibrated {
  if (!model) {
    const band = provisionalBand(criterion, raw);
    return {
      band,
      ciLow: clampBand(band - PROVISIONAL_HALF_WIDTH),
      ciHigh: clampBand(band + PROVISIONAL_HALF_WIDTH),
      calibrated: false,
      modelId: null,
    };
  }
  const pred = clampBand(predictIsotonic(model.model, raw));
  const band = roundHalf(pred);
  const hw = halfWidthFor(model, band);
  return {
    band,
    ciLow: clampBand(band - hw),
    ciHigh: clampBand(band + hw),
    calibrated: true,
    modelId: model.id,
  };
}

function halfWidthFor(model: CalibrationModel, band: number): number {
  const b = model.intervals.find((i) => band >= i.bucketLow && band < i.bucketHigh);
  return b ? b.halfWidth : model.defaultHalfWidth;
}

/** 80th percentile (nearest-rank, finite-sample corrected) of absolute errors, rounded up to a half band. */
export function conformalHalfWidth(absErrors: number[], coverage = 0.8): number {
  if (absErrors.length === 0) return PROVISIONAL_HALF_WIDTH;
  const sorted = [...absErrors].sort((a, b) => a - b);
  const n = sorted.length;
  const rank = Math.min(n, Math.ceil((n + 1) * coverage));
  return Math.max(0.5, roundHalfUp(sorted[rank - 1]!));
}

export interface TrainingRow {
  itemId: string;
  raw: number;
  human: number; // average of the human graders
}

/**
 * Fit isotonic on the train rows and size the intervals on the calibration rows (split conformal).
 * Buckets: predicted band below 5, 5 to 6, 6 to 7, 7 and above, falling back to the pooled value
 * when a bucket has fewer than 8 rows.
 */
export function fitCalibrationModel(
  criterion: Criterion,
  train: TrainingRow[],
  calib: TrainingRow[],
  trainSetVersion: string,
  now = new Date(),
): CalibrationModel {
  if (train.length < 10)
    throw new Error(`${criterion}: need at least 10 graded answers to fit, got ${train.length}`);
  const model = fitIsotonic(
    train.map((r) => r.raw),
    train.map((r) => r.human),
  );
  const errs = calib.map((r) => ({
    pred: roundHalf(clampBand(predictIsotonic(model, r.raw))),
    err: Math.abs(roundHalf(clampBand(predictIsotonic(model, r.raw))) - r.human),
  }));
  const pooled = conformalHalfWidth(errs.map((e) => e.err));
  const buckets: [number, number][] = [
    [0, 5],
    [5, 6],
    [6, 7],
    [7, 9.01],
  ];
  const intervals = buckets.map(([lo, hi]) => {
    const inBucket = errs.filter((e) => e.pred >= lo && e.pred < hi).map((e) => e.err);
    return {
      bucketLow: lo,
      bucketHigh: hi,
      halfWidth: inBucket.length >= 8 ? conformalHalfWidth(inBucket) : pooled,
    };
  });
  const mae = errs.length ? errs.reduce((s, e) => s + e.err, 0) / errs.length : NaN;
  const body = { criterion, model, intervals, trainSetVersion };
  return {
    id: `cal_${criterion}_${shortHash(JSON.stringify(body))}`,
    criterion,
    stage: "isotonic",
    model,
    intervals,
    defaultHalfWidth: pooled,
    trainSetVersion,
    status: "candidate",
    metrics: {
      nTrain: train.length,
      nCalibration: calib.length,
      maeCalibration: Math.round(mae * 1000) / 1000,
    },
    createdAt: now.toISOString(),
  };
}

/** Calibration models live as JSON files; a "live" pointer file names the model used for each criterion. */
export class CalibrationRegistry {
  constructor(private readonly dir: string) {}

  async live(): Promise<Partial<Record<Criterion, CalibrationModel>>> {
    const pointer = await readJsonOrNull<Partial<Record<Criterion, string>>>(join(this.dir, "live.json"));
    if (!pointer) return {};
    const out: Partial<Record<Criterion, CalibrationModel>> = {};
    for (const [crit, id] of Object.entries(pointer) as [Criterion, string][]) {
      const m = await readJsonOrNull<CalibrationModel>(join(this.dir, "models", `${id}.json`));
      if (!m) throw new Error(`live.json points ${crit} at ${id}, which is missing`);
      out[crit] = m;
    }
    return out;
  }

  async list(): Promise<string[]> {
    try {
      return (await readdir(join(this.dir, "models")))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  }
}
