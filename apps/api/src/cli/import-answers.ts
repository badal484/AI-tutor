/**
 * Bulk-add recordings made elsewhere (a phone, a laptop) to the pilot set.
 *   npm run import-answers -- --manifest answers.csv
 * Columns: file, speaker_code, first_language, accent_group, part, question, and optionally
 * reference_transcript and self_reported_band. Paths in "file" are relative to the manifest.
 * Every row asserts the volunteer gave the pilot consent (audio stored, used for research);
 * only import recordings from volunteers who did.
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { NewItemSchema, PILOT_CONSENT_VERSION } from "../modules/pilot/types.js";
import { boot, fail, parseCsv } from "./common.js";

const { values } = parseArgs({ options: { manifest: { type: "string" } } });
if (!values.manifest) fail("pass --manifest answers.csv");
const base = dirname(resolve(values.manifest));
const { c } = await boot();
const rows = parseCsv(await readFile(values.manifest, "utf8"));
let ok = 0;
let failed = 0;
for (const [i, r] of rows.entries()) {
  try {
    const meta = NewItemSchema.parse({
      speakerCode: r.speaker_code,
      firstLanguage: r.first_language,
      accentGroup: r.accent_group,
      part: r.part,
      question: r.question,
      selfReportedBand: r.self_reported_band ?? "",
      ...(r.reference_transcript ? { referenceTranscript: r.reference_transcript } : {}),
      consentAudio: "true",
      consentResearch: "true",
      consentVersion: PILOT_CONSENT_VERSION,
      source: "imported",
    });
    const path = resolve(base, r.file ?? "");
    const item = await c.pilot.createItem(meta, await readFile(path), "application/octet-stream");
    console.log(`✓ line ${i + 2}: ${item.id} (${Math.round(item.audio.durationMs / 1000)} s)`);
    ok++;
  } catch (err) {
    console.error(`✗ line ${i + 2}: ${(err as Error).message}`);
    failed++;
  }
}
console.log(`imported ${ok}, failed ${failed}`);
process.exit(failed ? 2 : 0);
