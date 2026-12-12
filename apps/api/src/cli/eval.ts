/**
 * Agreement report: AI bands against blind human grades.
 *   npm run eval                               current engine, all items
 *   npm run eval -- --split locked             only the locked 20% test set
 *   npm run eval -- --engine "<version>"       a specific engine version (see --list)
 *   npm run eval -- --baseline reports/x.json  add the offline-gate comparison against a stable run
 *   npm run eval -- --split locked --publish   write the within-half agreement used by the public gate
 *                                              (refused unless the split is locked and the gate passed)
 * Writes reports/eval-<time>.json and .md under DATA_DIR. Exit code 0 if the gate passed, 3 if not.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeJsonAtomic } from "../lib/fsutil.js";
import { engineVersions } from "../modules/assessment/pipeline.js";
import type { Transcript } from "../modules/assessment/types.js";
import { evaluate, type EvalReport, type Split } from "../modules/evals/harness.js";
import { publishRefusal } from "../modules/evals/publish.js";
import { renderMarkdown } from "../modules/evals/report.js";
import { writeFile, mkdir } from "node:fs/promises";
import { boot, fail } from "./common.js";

const { values } = parseArgs({
  options: {
    split: { type: "string", default: "all" },
    engine: { type: "string" },
    baseline: { type: "string" },
    list: { type: "boolean", default: false },
    publish: { type: "boolean", default: false },
  },
});

const { env, c, pipeline } = await boot();
if (values.list) {
  for (const v of await c.store.engineVersions()) console.log(v);
  process.exit(0);
}
if (!["all", "locked", "train"].includes(values.split!)) fail("--split must be all, locked or train");

const deps = await pipeline();
const engine = values.engine ?? engineVersions(deps).engineVersion;
const items = await c.store.listItems();
const labels = await c.store.allLabels();
const scores = await c.store.scoresFor(engine);
if (scores.size === 0)
  fail(`no scores for engine ${engine}; run npm run score -- --all first, or pick one from --list`);

// Transcripts for the word error rate, from the cached transcribe step.
const transcripts = new Map<string, string>();
const key = engineVersions(deps).stepKeys.transcribe;
for (const item of items) {
  const t = await c.store.get<Transcript>(item.id, key);
  if (t) transcripts.set(item.id, t.text);
}

const baseline = values.baseline ? (JSON.parse(await readFile(values.baseline, "utf8")) as EvalReport) : null;
const report = evaluate(items, labels, scores, { split: values.split as Split, baseline, transcripts });

const dir = join(resolve(env.DATA_DIR), "reports");
const stamp = report.generatedAt.replace(/[:.]/g, "-");
await writeJsonAtomic(join(dir, `eval-${stamp}.json`), report);
await mkdir(dir, { recursive: true });
await writeFile(join(dir, `eval-${stamp}.md`), renderMarkdown(report));
if (values.publish) {
  const refusal = publishRefusal(report);
  if (refusal) fail(refusal);
  await writeJsonAtomic(join(resolve(env.CALIBRATION_DIR), "published_agreement.json"), {
    engineVersion: engine,
    split: report.split,
    generatedAt: report.generatedAt,
    agreement: report.publishedAgreement,
  });
}

console.log(renderMarkdown(report).split("\n## By accent group")[0]);
console.log(`\nfull report: ${join(dir, `eval-${stamp}.md`)}`);
process.exit(report.gate.passed ? 0 : 3);
