import type { Features, Transcript, Word } from "../types.js";
import {
  COORDINATORS,
  DISCOURSE_MARKERS,
  FILLERS,
  FUNCTION_WORDS,
  SUBJECT_PRONOUNS,
  SUBORDINATORS,
  type CefrLexicon,
} from "./lexicon.js";
import { mtld } from "./mtld.js";

export const FEATURES_VERSION = "features@1";

/** Pause thresholds from the LLD feature table. */
export const RUN_PAUSE_MS = 250;
export const LONG_PAUSE_MS = 500;

const round = (x: number, d = 3): number => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : 0);
const BOUNDARY = /[.,;:?!]$/;

const norm = (w: string): string => w.toLowerCase().replace(/[^a-z0-9']/g, "");

export function isFiller(words: Word[], i: number): boolean {
  const word = words[i];
  if (!word) return false;
  const w = norm(word.w);
  if (FILLERS.has(w)) return true;
  if (w !== "like") return false;
  // "like" is a filler when it is set off by a comma or a pause, not when it is a verb or preposition.
  const prev = words[i - 1];
  const next = words[i + 1];
  if (word.punctuated.endsWith(",")) return true;
  if (prev && prev.punctuated.endsWith(",")) return true;
  if (prev && word.startMs - prev.endMs > RUN_PAUSE_MS) return true;
  if (next && next.startMs - word.endMs > RUN_PAUSE_MS) return true;
  return false;
}

/** "you know" used as a filler: set off by a comma or a pause. */
function youKnowFillers(words: Word[]): number {
  let n = 0;
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i]!;
    const b = words[i + 1]!;
    if (norm(a.w) !== "you" || norm(b.w) !== "know") continue;
    const next = words[i + 2];
    const prev = words[i - 1];
    const setOff =
      b.punctuated.endsWith(",") ||
      (prev?.punctuated.endsWith(",") ?? false) ||
      (next ? next.startMs - b.endMs > RUN_PAUSE_MS : true);
    if (setOff) n += 1;
  }
  return n;
}

export interface FeatureOptions {
  lexicon?: CefrLexicon | null;
  answerRelevance?: number | null;
}

export function computeFeatures(transcript: Transcript, opts: FeatureOptions = {}): Features {
  const words = transcript.words.filter((w) => norm(w.w) !== "");
  const fillerFlags = words.map((_, i) => isFiller(words, i));
  const lexical = words.filter((_, i) => !fillerFlags[i]);
  const tokens = lexical.map((w) => norm(w.w));
  const n = tokens.length;

  const first = words[0];
  const last = words[words.length - 1];
  const spanMs = first && last ? Math.max(0, last.endMs - first.startMs) : 0;
  const minutes = spanMs / 60000;

  // Pauses between consecutive words (fillers included: an "um" fills a pause, it is not one).
  const gaps: { ms: number; after: Word }[] = [];
  for (let i = 1; i < words.length; i++) {
    gaps.push({ ms: Math.max(0, words[i]!.startMs - words[i - 1]!.endMs), after: words[i - 1]! });
  }
  const runPauses = gaps.filter((g) => g.ms > RUN_PAUSE_MS);
  const longPauses = gaps.filter((g) => g.ms > LONG_PAUSE_MS);
  const speakingMs = spanMs - runPauses.reduce((s, g) => s + g.ms, 0);

  // Runs: words between pauses over 250 ms.
  const runs: number[] = [];
  let run = 0;
  for (let i = 0; i < words.length; i++) {
    if (i > 0 && gaps[i - 1]!.ms > RUN_PAUSE_MS) {
      if (run > 0) runs.push(run);
      run = 0;
    }
    if (!fillerFlags[i]) run += 1;
  }
  if (run > 0) runs.push(run);

  const midClause = longPauses.filter((g) => !BOUNDARY.test(g.after.punctuated)).length;
  const fillerCount = fillerFlags.filter(Boolean).length + youKnowFillers(words);

  // Self-repairs: an immediate repeat ("I I think") or a repeated two-word restart within 3 words.
  let repairs = 0;
  for (let i = 1; i < n; i++) {
    if (tokens[i] === tokens[i - 1]) repairs += 1;
    else if (i >= 3 && tokens[i - 1] === tokens[i - 3] && tokens[i] === tokens[i - 2]) repairs += 1;
  }

  const lowerText = " " + tokens.join(" ") + " ";
  const markers = new Set<string>();
  let remaining = lowerText;
  for (const m of DISCOURSE_MARKERS) {
    const needle = ` ${m} `;
    if (remaining.includes(needle)) {
      markers.add(m);
      remaining = remaining.split(needle).join(" ");
    }
  }

  const content = tokens.filter((t) => !FUNCTION_WORDS.has(t) && !/^\d+$/.test(t));
  const distinctContent = new Set(content).size;

  let aboveB1: number | null = null;
  if (opts.lexicon) {
    const listed = content.filter((t) => opts.lexicon!.has(t));
    aboveB1 = listed.length
      ? listed.filter((t) => ["B2", "C1", "C2"].includes(opts.lexicon!.get(t)!)).length / listed.length
      : 0;
  }

  const syntax = clauseStats(lexical);

  return {
    duration_s: round(spanMs / 1000, 2),
    word_count: n,
    speech_rate_wpm: round(minutes > 0 ? n / minutes : 0, 1),
    articulation_rate: round(speakingMs > 0 ? n / (speakingMs / 60000) : 0, 1),
    mean_length_of_run: round(runs.length ? runs.reduce((a, b) => a + b, 0) / runs.length : 0, 2),
    long_pauses_per_min: round(minutes > 0 ? longPauses.length / minutes : 0, 2),
    mean_long_pause_s: round(
      longPauses.length ? longPauses.reduce((s, g) => s + g.ms, 0) / longPauses.length / 1000 : 0,
      2,
    ),
    mid_clause_pause_ratio: round(longPauses.length ? midClause / longPauses.length : 0),
    filler_rate: round(n ? (fillerCount / n) * 100 : 0, 2),
    self_repair_rate: round(n ? (repairs / n) * 100 : 0, 2),
    discourse_markers: markers.size,
    distinct_words: new Set(tokens).size,
    mtld: round(mtld(tokens), 2),
    repeated_content_word_share: round(content.length ? 1 - distinctContent / content.length : 0),
    above_b1_share: aboveB1 === null ? null : round(aboveB1),
    sentences: syntax.sentences,
    clauses_per_sentence: round(syntax.clausesPerSentence, 2),
    subordinate_share: round(syntax.subordinateShare),
    answer_relevance: opts.answerRelevance ?? null,
  };
}

/**
 * Clause counts from punctuation and clause-opening words. This is a heuristic stand-in for the
 * dependency parse the LLD specifies (spaCy in Python): a clause starts at the sentence start, at each
 * subordinator, and at each coordinator followed by a subject pronoun ("and I", "but it").
 */
export function clauseStats(words: Word[]): {
  sentences: number;
  clausesPerSentence: number;
  subordinateShare: number;
} {
  const sentences: string[][] = [];
  let cur: string[] = [];
  for (const w of words) {
    const t = norm(w.w);
    if (t) cur.push(t);
    if (/[.?!]$/.test(w.punctuated) && cur.length) {
      sentences.push(cur);
      cur = [];
    }
  }
  if (cur.length) sentences.push(cur);
  if (!sentences.length) return { sentences: 0, clausesPerSentence: 0, subordinateShare: 0 };

  let clauses = 0;
  let withSubordinate = 0;
  for (const s of sentences) {
    let c = 1;
    let sub = false;
    for (let i = 0; i < s.length; i++) {
      const t = s[i]!;
      // "that" and "so" are too ambiguous alone; "so that" counts once below via "so".
      if (i > 0 && SUBORDINATORS.has(t)) {
        c += 1;
        sub = true;
      } else if (i > 0 && COORDINATORS.has(t) && SUBJECT_PRONOUNS.has(s[i + 1] ?? "")) {
        c += 1;
      } else if (i === 0 && SUBORDINATORS.has(t) && s.length > 3) {
        sub = true; // "Because I was tired, I ..." opens with the subordinate clause
        c += 1;
      }
    }
    clauses += c;
    if (sub) withSubordinate += 1;
  }
  return {
    sentences: sentences.length,
    clausesPerSentence: clauses / sentences.length,
    subordinateShare: withSubordinate / sentences.length,
  };
}
