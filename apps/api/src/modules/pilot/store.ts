import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { readJsonOrNull, writeJsonAtomic } from "../../lib/fsutil.js";
import { shortHash } from "../../lib/hash.js";
import { isUuid } from "../../lib/ids.js";
import type { StepStore } from "../assessment/pipeline.js";
import type { AnswerScore } from "../assessment/types.js";
import type { HumanLabel, PilotItem } from "./types.js";

/**
 * The pilot data set on disk. Layout under DATA_DIR:
 *   items/<id>.json                    one recorded answer (eval_items)
 *   labels/<id>/<grader>.json          one grader's four bands for it (human_labels)
 *   steps/<id>/<stepKey>.json          per-step pipeline results (assessment_steps)
 *   scores/<engineHash>/<id>.json      the scored answer per engine version (assessments)
 *   scores/<engineHash>/ENGINE.json    the full engine version string for that folder
 *   idempotency/<hash>.json            Idempotency-Key replays
 * Every write is atomic (temp file + rename). Postgres replaces this once the API has a database;
 * the interface stays the same.
 */
export class PilotStore implements StepStore {
  constructor(readonly root: string) {}

  private safeId(id: string): string {
    if (!isUuid(id)) throw new Error(`Not an item id: ${id}`);
    return id;
  }

  private safeName(s: string): string {
    if (!/^[A-Za-z0-9_.-]+$/.test(s)) throw new Error(`Unsafe name: ${s}`);
    return s;
  }

  // ---- items ----
  async putItem(item: PilotItem): Promise<void> {
    await writeJsonAtomic(join(this.root, "items", `${this.safeId(item.id)}.json`), item);
  }

  async getItem(id: string): Promise<PilotItem | null> {
    if (!isUuid(id)) return null;
    return readJsonOrNull<PilotItem>(join(this.root, "items", `${id}.json`));
  }

  async listItems(): Promise<PilotItem[]> {
    const dir = join(this.root, "items");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    const items = await Promise.all(files.map((f) => readJsonOrNull<PilotItem>(join(dir, f))));
    return items.filter((i): i is PilotItem => !!i).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Remove everything held for an item except the audio, which the caller deletes from storage first. */
  async deleteItemData(id: string): Promise<void> {
    this.safeId(id);
    await rm(join(this.root, "labels", id), { recursive: true, force: true });
    await rm(join(this.root, "steps", id), { recursive: true, force: true });
    for (const dir of await this.scoreDirs())
      await rm(join(this.root, "scores", dir, `${id}.json`), { force: true });
    await rm(join(this.root, "items", `${id}.json`), { force: true });
  }

  // ---- human labels ----
  async putLabel(label: HumanLabel): Promise<void> {
    await writeJsonAtomic(
      join(this.root, "labels", this.safeId(label.itemId), `${this.safeName(label.graderId)}.json`),
      label,
    );
  }

  async labelsFor(itemId: string): Promise<HumanLabel[]> {
    const dir = join(this.root, "labels", this.safeId(itemId));
    try {
      const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
      const ls = await Promise.all(files.map((f) => readJsonOrNull<HumanLabel>(join(dir, f))));
      return ls.filter((l): l is HumanLabel => !!l);
    } catch {
      return [];
    }
  }

  async allLabels(): Promise<HumanLabel[]> {
    const items = await this.listItems();
    return (await Promise.all(items.map((i) => this.labelsFor(i.id)))).flat();
  }

  // ---- step results ----
  async get<T>(answerId: string, stepKey: string): Promise<T | null> {
    return readJsonOrNull<T>(
      join(this.root, "steps", this.safeId(answerId), `${this.safeName(stepKey)}.json`),
    );
  }

  async save(answerId: string, stepKey: string, output: unknown): Promise<void> {
    await writeJsonAtomic(
      join(this.root, "steps", this.safeId(answerId), `${this.safeName(stepKey)}.json`),
      output,
    );
  }

  async deleteSteps(answerId: string): Promise<void> {
    await rm(join(this.root, "steps", this.safeId(answerId)), { recursive: true, force: true });
  }

  // ---- scores ----
  static engineDir(engineVersion: string): string {
    return `engine-${shortHash(engineVersion)}`;
  }

  async putScore(score: AnswerScore): Promise<void> {
    const dir = join(this.root, "scores", PilotStore.engineDir(score.engineVersion));
    await writeJsonAtomic(join(dir, `${this.safeId(score.answerId)}.json`), score);
    const marker = join(dir, "ENGINE.json");
    if (!(await readJsonOrNull(marker)))
      await writeJsonAtomic(marker, { engineVersion: score.engineVersion });
  }

  async getScore(engineVersion: string, id: string): Promise<AnswerScore | null> {
    return readJsonOrNull<AnswerScore>(
      join(this.root, "scores", PilotStore.engineDir(engineVersion), `${this.safeId(id)}.json`),
    );
  }

  async scoresFor(engineVersion: string): Promise<Map<string, AnswerScore>> {
    const dir = join(this.root, "scores", PilotStore.engineDir(engineVersion));
    const out = new Map<string, AnswerScore>();
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".json") && f !== "ENGINE.json");
    } catch {
      return out;
    }
    for (const f of files) {
      const s = await readJsonOrNull<AnswerScore>(join(dir, f));
      if (s) out.set(s.answerId, s);
    }
    return out;
  }

  private async scoreDirs(): Promise<string[]> {
    try {
      return await readdir(join(this.root, "scores"));
    } catch {
      return [];
    }
  }

  /** Every engine version that has scores, newest folder first by modification order of ids. */
  async engineVersions(): Promise<string[]> {
    const out: string[] = [];
    for (const d of await this.scoreDirs()) {
      const m = await readJsonOrNull<{ engineVersion: string }>(join(this.root, "scores", d, "ENGINE.json"));
      if (m) out.push(m.engineVersion);
    }
    return out;
  }

  // ---- idempotency ----
  async idempotent<T>(scope: string, key: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!key) return fn();
    const path = join(this.root, "idempotency", `${shortHash(`${scope}:${key}`)}.json`);
    const prior = await readJsonOrNull<{ response: T }>(path);
    if (prior) return prior.response;
    const response = await fn();
    await writeJsonAtomic(path, { response, at: new Date().toISOString() });
    return response;
  }
}
