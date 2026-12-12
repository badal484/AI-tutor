import { shortHash, unitHash } from "../../lib/hash.js";
import {
  fitCalibrationModel,
  type CalibrationModel,
  type TrainingRow,
} from "../assessment/calibration/model.js";
import { CRITERIA, type Criterion, type PronResult, type RubricResult } from "../assessment/types.js";
import type { PilotStore } from "../pilot/store.js";
import { isLocked } from "./harness.js";

export type CalibrationRows = Record<Criterion, (TrainingRow & { speaker: string })[]>;

/**
 * Training rows for stage A calibration: the raw AI output (rubric band, or Azure PronScore) against
 * the average of the blind human grades. The locked 20% test set is never used. Raw outputs come from
 * the stored rubric and pronunciation steps, so fitting never calls a provider.
 */
export async function collectCalibrationRows(
  store: PilotStore,
  stepKeys: { rubric: string; pronounce: string },
): Promise<CalibrationRows> {
  const rows: CalibrationRows = { fc: [], lr: [], gra: [], pron: [] };
  for (const item of (await store.listItems()).filter((i) => !isLocked(i))) {
    const labels = (await store.labelsFor(item.id)).filter((l) => l.blind);
    if (labels.length === 0) continue;
    const rubric = await store.get<RubricResult>(item.id, stepKeys.rubric);
    const pron = await store.get<PronResult>(item.id, stepKeys.pronounce);
    if (!rubric || !pron) continue;
    for (const crit of CRITERIA) {
      const human = labels.reduce((s, l) => s + l.bands[crit], 0) / labels.length;
      const raw = crit === "pron" ? pron.pronScore : rubric.out[crit].band;
      rows[crit].push({ itemId: item.id, raw, human, speaker: item.speakerCode });
    }
  }
  return rows;
}

/** A quarter of the train speakers size the conformal intervals; the rest fit the isotonic curve. */
export const isCalibrationSpeaker = (speaker: string): boolean => unitHash(`calib:${speaker}`) < 0.25;

export function fitAll(rows: CalibrationRows, now = new Date()): Record<Criterion, CalibrationModel> {
  const trainSetVersion = `train-${shortHash(
    rows.fc
      .map((r) => r.itemId)
      .sort()
      .join(","),
  )}`;
  const out = {} as Record<Criterion, CalibrationModel>;
  for (const crit of CRITERIA) {
    const all = rows[crit];
    if (all.length < 10)
      throw new Error(`${crit}: only ${all.length} graded, scored answers in the train split (need 10)`);
    out[crit] = fitCalibrationModel(
      crit,
      all.filter((r) => !isCalibrationSpeaker(r.speaker)),
      all.filter((r) => isCalibrationSpeaker(r.speaker)),
      trainSetVersion,
      now,
    );
  }
  return out;
}
