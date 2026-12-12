import { readFile } from "node:fs/promises";
import { shortHash } from "../../../lib/hash.js";

/** Function words, left out of content-word measures (lexical repetition, CEFR share). */
export const FUNCTION_WORDS = new Set(
  `a about above after again against all am an and any are as at be because been before being below between
both but by can could did do does doing down during each few for from further had has have having he her here
hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of
off on once only or other our ours ourselves out over own same she should so some such than that the their
theirs them themselves then there these they this those through to too under until up very was we were what
when where which while who whom why will with would you your yours yourself yourselves i'm it's don't i've
that's there's can't didn't doesn't isn't wasn't won't we're they're you're he's she's let's
um uh er erm ah hmm mm yeah yes okay ok oh well like`
    .split(/\s+/)
    .filter(Boolean),
);

/** Spoken fillers Deepgram keeps with filler_words=true, plus common spellings. */
export const FILLERS = new Set(["um", "uh", "er", "erm", "ah", "hmm", "mm", "uhm", "umm", "uhh"]);

/** Linking words and phrases for discourse_markers, longest first so phrases win over single words. */
export const DISCOURSE_MARKERS = [
  "on the other hand",
  "as a result",
  "in addition",
  "in contrast",
  "for example",
  "for instance",
  "in conclusion",
  "to be honest",
  "after that",
  "as well as",
  "apart from",
  "in fact",
  "first of all",
  "however",
  "although",
  "though",
  "because",
  "therefore",
  "moreover",
  "furthermore",
  "also",
  "firstly",
  "secondly",
  "finally",
  "actually",
  "whereas",
  "besides",
  "overall",
  "anyway",
  "meanwhile",
  "nevertheless",
  "despite",
  "consequently",
  "instead",
  "otherwise",
  "especially",
  "basically",
  "so",
  "then",
  "while",
  "since",
  "unless",
  "but",
].sort((a, b) => b.split(" ").length - a.split(" ").length);

/** Words that open a subordinate clause; used by the clause heuristic. */
export const SUBORDINATORS = new Set([
  "because",
  "although",
  "though",
  "if",
  "when",
  "whenever",
  "while",
  "whereas",
  "since",
  "unless",
  "until",
  "after",
  "before",
  "which",
  "who",
  "whom",
  "whose",
  "where",
  "whether",
  "once",
  "wherever",
]);
export const COORDINATORS = new Set(["and", "but", "so", "or", "yet"]);
export const SUBJECT_PRONOUNS = new Set([
  "i",
  "you",
  "he",
  "she",
  "it",
  "we",
  "they",
  "there",
  "this",
  "that",
]);

export type CefrLevel = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";
export type CefrLexicon = Map<string, CefrLevel>;

/**
 * Load a word list for above_b1_share: one "word,level" (or tab-separated) pair per line, level A1 to C2.
 * No list ships with the repo, because the good ones (English Vocabulary Profile, Oxford 3000/5000) are
 * licensed; without one, above_b1_share is reported as null and the rubric relies on the LLM for range.
 */
export async function loadCefrLexicon(path: string | undefined): Promise<CefrLexicon | null> {
  if (!path) return null;
  return parseCefrLexicon(await readFile(path, "utf8"));
}

export function parseCefrLexicon(text: string): CefrLexicon {
  const lex: CefrLexicon = new Map();
  for (const line of text.split(/\r?\n/)) {
    const [word, level] = line.split(/[,\t]/).map((s) => s?.trim());
    if (!word || !level || word.startsWith("#")) continue;
    const lv = level.toUpperCase();
    if (!/^(A1|A2|B1|B2|C1|C2)$/.test(lv)) continue;
    const key = word.toLowerCase();
    const existing = lex.get(key);
    // A word listed at several levels counts at its lowest one (its most basic sense).
    if (!existing || lv < existing) lex.set(key, lv as CefrLevel);
  }
  return lex;
}

/**
 * Content fingerprint of a word list, for cache keys and engine versions. Two lists with the same
 * number of entries but different words or levels must not share cached features, so this hashes the
 * sorted entries rather than counting them.
 */
export function lexiconFingerprint(lex: CefrLexicon | null | undefined): string {
  if (!lex) return "nolex";
  const body = [...lex.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([w, l]) => `${w}\t${l}`)
    .join("\n");
  return `lex:${shortHash(body)}`;
}
