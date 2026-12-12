import { z } from "zod";
import { isHalfBand } from "../../lib/bands.js";
import { CRITERIA, type Criterion } from "../assessment/types.js";

/** Accent groups from the Global-readiness review; every eval item carries one. */
export const ACCENT_GROUPS = [
  "south_asian",
  "west_african",
  "east_african",
  "southeast_asian",
  "middle_eastern",
  "east_asian",
  "european",
  "north_american",
  "british_irish",
  "australian_nz",
  "other",
] as const;
export type AccentGroup = (typeof ACCENT_GROUPS)[number];

/** Version of the consent text volunteers agree to; bump when the text in the web app changes. */
export const PILOT_CONSENT_VERSION = "pilot-consent-2026-12";

export const NewItemSchema = z.object({
  speakerCode: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/, "use letters, digits, - or _ (a code, not a name)"),
  firstLanguage: z.string().trim().min(2).max(40),
  accentGroup: z.enum(ACCENT_GROUPS),
  part: z.coerce.number().int().min(1).max(3),
  question: z.string().trim().min(5).max(1000),
  selfReportedBand: z
    .union([z.literal(""), z.coerce.number()])
    .optional()
    .transform((v) => (v === "" || v === undefined ? undefined : v))
    .refine((v) => v === undefined || isHalfBand(v), "must be a half band between 0 and 9"),
  referenceTranscript: z.string().trim().max(20_000).optional(),
  consentAudio: z.union([z.literal("true"), z.literal(true)]).transform(() => true),
  consentResearch: z.union([z.literal("true"), z.literal(true)]).transform(() => true),
  consentVersion: z.literal(PILOT_CONSENT_VERSION),
  source: z.enum(["recorded", "uploaded", "imported"]).default("uploaded"),
});
export type NewItem = z.infer<typeof NewItemSchema>;

export interface StoredAudio {
  provider: "local" | "imagekit";
  key: string; // path within the provider
  fileId?: string; // ImageKit fileId, needed to delete
  durationMs: number;
  sampleRate: number;
  bytes: number;
  originalContentType: string;
}

/** One recorded answer in the pilot set: the file form of an eval_items row. */
export interface PilotItem {
  id: string;
  createdAt: string;
  speakerCode: string;
  firstLanguage: string;
  accentGroup: AccentGroup;
  part: 1 | 2 | 3;
  question: string;
  selfReportedBand?: number;
  referenceTranscript?: string;
  consent: { audio: true; research: true; version: string; at: string };
  source: "recorded" | "uploaded" | "imported";
  audio: StoredAudio;
}

const halfBand = (c: Criterion) => z.number().refine(isHalfBand, `${c} must be a half band between 0 and 9`);
export const LabelSchema = z.object({
  fc: halfBand("fc"),
  lr: halfBand("lr"),
  gra: halfBand("gra"),
  pron: halfBand("pron"),
  note: z.string().trim().max(2000).optional(),
});

/** One grader's bands for one item: the file form of four human_labels rows. */
export interface HumanLabel {
  itemId: string;
  graderId: string;
  bands: Record<Criterion, number>;
  blind: boolean;
  createdAt: string;
  note?: string;
}
