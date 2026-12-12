/**
 * Import blind grades from a CSV, for trainers who grade in a spreadsheet instead of the grading page.
 *   npm run import-grades -- --file grades.csv
 * Columns: item_id, grader_id, fc, lr, gra, pron, and optionally blind (default true) and note.
 * Set blind=false for any row graded after seeing the AI score; those rows are kept but never used
 * by the harness or for calibration.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { boot, fail, parseCsv } from "./common.js";

const { values } = parseArgs({
  options: { file: { type: "string" }, "dry-run": { type: "boolean", default: false } },
});
if (!values.file) fail("pass --file grades.csv");
const { c } = await boot();
const rows = parseCsv(await readFile(values.file, "utf8"));
let ok = 0;
const errors: string[] = [];
for (const [i, r] of rows.entries()) {
  const line = i + 2;
  if (!r.item_id || !r.grader_id) {
    errors.push(`line ${line}: item_id and grader_id are required`);
    continue;
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(r.grader_id)) {
    errors.push(`line ${line}: grader_id may use letters, digits, ., - and _`);
    continue;
  }
  const body = {
    fc: Number(r.fc),
    lr: Number(r.lr),
    gra: Number(r.gra),
    pron: Number(r.pron),
    ...(r.note ? { note: r.note } : {}),
  };
  try {
    if (!values["dry-run"]) {
      const label = await c.pilot.saveLabel(r.item_id, r.grader_id, body);
      if (r.blind && r.blind.toLowerCase() === "false") await c.store.putLabel({ ...label, blind: false });
    }
    ok++;
  } catch (err) {
    errors.push(`line ${line}: ${(err as Error).message}`);
  }
}
for (const e of errors) console.error(e);
console.log(`${values["dry-run"] ? "checked" : "imported"} ${ok} of ${rows.length} rows`);
process.exit(errors.length ? 2 : 0);
