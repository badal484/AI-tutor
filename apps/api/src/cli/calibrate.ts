/**
 * Fit stage A calibration (isotonic per criterion) from raw AI outputs and blind human grades.
 *   npm run calibrate                 fit on the train split, write candidate models, print metrics
 *   npm run calibrate -- --promote    also point live.json at the new models (scoring uses them next)
 *
 * In production, propose a calibration release with the printed version instead of --promote: after
 * the gate and approval it scores in shadow for 7 days, and the shadow guard promotes it.
 *
 * The locked 20% test set is never used. Within the train split, a quarter of the speakers size the
 * conformal intervals. Raw inputs come from the stored rubric and pronunciation steps, so the
 * providers are not called again. Rescore afterwards (npm run score -- --all) to apply the models.
 */
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readJsonOrNull, writeJsonAtomic } from "../lib/fsutil.js";
import { engineVersions } from "../modules/assessment/pipeline.js";
import { CRITERIA, type Criterion } from "../modules/assessment/types.js";
import { collectCalibrationRows, fitAll } from "../modules/evals/calibrate.js";
import { boot, fail } from "./common.js";

const { values } = parseArgs({ options: { promote: { type: "boolean", default: false } } });
const { env, c, pipeline } = await boot();
// Raw outputs don't depend on calibration, so the step keys of the current engine find them.
const { stepKeys } = engineVersions(await pipeline());
const rows = await collectCalibrationRows(c.store, stepKeys);

let models;
try {
  models = fitAll(rows);
} catch (err) {
  fail((err as Error).message);
}
const dir = resolve(env.CALIBRATION_DIR);
const live = (await readJsonOrNull<Partial<Record<Criterion, string>>>(join(dir, "live.json"))) ?? {};
for (const crit of CRITERIA) {
  const m = models[crit];
  await writeJsonAtomic(join(dir, "models", `${m.id}.json`), m);
  console.log(
    `${crit}: ${m.id}  train ${m.metrics.nTrain}  calib ${m.metrics.nCalibration}  calib MAE ${m.metrics.maeCalibration}  ±${m.defaultHalfWidth}`,
  );
  live[crit] = m.id;
}
const version = CRITERIA.map((crit) => models[crit].id).join(",");
console.log(`calibration release version: ${version}`);
if (values.promote) {
  await writeJsonAtomic(join(dir, "live.json"), live);
  console.log("live.json updated: rescore with npm run score -- --all, then npm run eval -- --split locked");
} else {
  console.log(
    "candidates written. To ship them: propose a calibration release with that version on the Releases page " +
      "(it runs in shadow for 7 days after approval), or rerun with --promote to use them now",
  );
}
