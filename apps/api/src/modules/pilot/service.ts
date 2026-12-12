import { encodeM4a, normalizeAudio } from "../../lib/audio.js";
import { ApiError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { scoreAnswer, type PipelineDeps } from "../assessment/pipeline.js";
import type { AnswerScore } from "../assessment/types.js";
import type { StorageProvider } from "../storage/types.js";
import type { PilotStore } from "./store.js";
import { LabelSchema, type HumanLabel, type NewItem, type PilotItem } from "./types.js";

export interface PilotServiceDeps {
  store: PilotStore;
  storage: StorageProvider;
  ffmpegPath: string;
  /** Built lazily, so the server runs (recording, grading) before any provider key exists. */
  pipeline: () => Promise<PipelineDeps>;
  now?: () => Date;
}

/** Recording, grading and scoring for the 50-answer pilot set. */
export class PilotService {
  constructor(private readonly d: PilotServiceDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  async createItem(meta: NewItem, audio: Buffer, contentType: string): Promise<PilotItem> {
    let norm;
    try {
      norm = await normalizeAudio(audio, this.d.ffmpegPath);
    } catch (err) {
      throw new ApiError(422, "audio_unreadable", (err as Error).message);
    }
    if (norm.info.durationMs < 5_000)
      throw new ApiError(422, "audio_too_short", "Recordings must be at least 5 seconds");
    if (norm.info.durationMs > 6 * 60_000)
      throw new ApiError(422, "audio_too_long", "Recordings must be under 6 minutes");

    const id = newId();
    const asM4a = this.d.storage.archiveFormat === "m4a";
    const body = asM4a ? await encodeM4a(norm.wav, this.d.ffmpegPath) : norm.wav;
    const stored = await this.d.storage.put(
      `${id}.${asM4a ? "m4a" : "wav"}`,
      body,
      asM4a ? "audio/mp4" : "audio/wav",
    );
    const at = this.now().toISOString();
    const item: PilotItem = {
      id,
      createdAt: at,
      speakerCode: meta.speakerCode,
      firstLanguage: meta.firstLanguage,
      accentGroup: meta.accentGroup,
      part: meta.part as 1 | 2 | 3,
      question: meta.question,
      ...(meta.selfReportedBand !== undefined ? { selfReportedBand: meta.selfReportedBand } : {}),
      ...(meta.referenceTranscript ? { referenceTranscript: meta.referenceTranscript } : {}),
      consent: { audio: true, research: true, version: meta.consentVersion, at },
      source: meta.source,
      audio: {
        provider: this.d.storage.id,
        key: stored.key,
        ...(stored.fileId ? { fileId: stored.fileId } : {}),
        durationMs: norm.info.durationMs,
        sampleRate: norm.info.sampleRate,
        bytes: stored.bytes,
        originalContentType: contentType,
      },
    };
    try {
      await this.d.store.putItem(item);
    } catch (err) {
      await this.d.storage.delete(stored).catch(() => undefined); // don't leave orphaned audio
      throw err;
    }
    return item;
  }

  /** The answer as scoring WAV, decoded from whatever the storage provider archives. */
  async wavFor(item: PilotItem): Promise<Buffer> {
    const bytes = await this.d.storage.get(item.audio);
    return (await normalizeAudio(bytes, this.d.ffmpegPath)).wav;
  }

  async playback(item: PilotItem): Promise<{ url: string } | { bytes: Buffer; contentType: string }> {
    const url = await this.d.storage.signedUrl(item.audio, 600);
    if (url) return { url };
    return {
      bytes: await this.d.storage.get(item.audio),
      contentType: item.audio.key.endsWith(".m4a") ? "audio/mp4" : "audio/wav",
    };
  }

  /** Consent withdrawn or a bad recording: delete the audio first, then every record that refers to it. */
  async deleteItem(id: string): Promise<boolean> {
    const item = await this.d.store.getItem(id);
    if (!item) return false;
    await this.d.storage.delete(item.audio);
    await this.d.store.deleteItemData(id);
    return true;
  }

  async saveLabel(itemId: string, graderId: string, body: unknown): Promise<HumanLabel> {
    const item = await this.d.store.getItem(itemId);
    if (!item) throw new ApiError(404, "not_found", "No such item");
    const parsed = LabelSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(422, "invalid_label", parsed.error.issues.map((i) => i.message).join("; "));
    const { note, ...bands } = parsed.data;
    const label: HumanLabel = {
      itemId,
      graderId,
      bands,
      blind: true, // the grading endpoints never expose AI scores
      createdAt: this.now().toISOString(),
      ...(note ? { note } : {}),
    };
    await this.d.store.putLabel(label);
    return label;
  }

  /** Items this grader hasn't graded yet, with no AI score and no other grader's bands. */
  async gradingQueue(graderId: string): Promise<BlindItem[]> {
    const items = await this.d.store.listItems();
    const out: BlindItem[] = [];
    for (const item of items) {
      const labels = await this.d.store.labelsFor(item.id);
      if (labels.some((l) => l.graderId === graderId)) continue;
      out.push(blindView(item));
    }
    return out;
  }

  async scoreItem(id: string, opts: { force?: boolean } = {}): Promise<AnswerScore> {
    const item = await this.d.store.getItem(id);
    if (!item) throw new ApiError(404, "not_found", "No such item");
    const deps = await this.d.pipeline();
    if (opts.force) {
      // A forced rescore drops this item's cached step results so every provider runs again.
      await this.d.store.deleteSteps(id);
    }
    const score = await scoreAnswer(deps, {
      answerId: item.id,
      wav: await this.wavFor(item),
      context: { part: item.part, question: item.question },
    });
    await this.d.store.putScore(score);
    return score;
  }
}

export interface BlindItem {
  id: string;
  part: number;
  question: string;
  durationMs: number;
  createdAt: string;
}

export const blindView = (i: PilotItem): BlindItem => ({
  id: i.id,
  part: i.part,
  question: i.question,
  durationMs: i.audio.durationMs,
  createdAt: i.createdAt,
});
