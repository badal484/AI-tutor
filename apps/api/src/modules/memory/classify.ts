import { TAXONOMY_BY_KEY, TAXONOMY_FAMILIES } from "../content/taxonomy.js";

/**
 * Deterministic merge of an assessed error into a taxonomy key (LLD learner memory). The rubric and the
 * live tutor both suggest a key; when the suggestion is not a taxonomy key, the change between what was
 * said and the fix decides, and failing that the error's category picks the family's catch-all key.
 * Returns null when nothing places the error in any family.
 */
export interface ErrorForKey {
  key?: string | null; // rubric mistake_key or the tutor's flag_error mistake_key
  category?: string | null; // rubric category, e.g. "verb tense"
  said: string;
  better: string;
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

const MODALS = new Set(["can", "could", "should", "must", "will", "would", "may", "might", "shall"]);
const TIME_WORDS =
  /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|night|weekend|weekends|january|february|march|april|may|june|july|august|september|october|november|december|summer|winter|spring|autumn|\d{4}|\d{1,2}|o'clock|noon|midnight|christmas|diwali|birthday)$/;
const UNCOUNTABLE =
  /^(informations|advices|furnitures|equipments|homeworks|knowledges|luggages|baggages|evidences|researches|feedbacks|staffs|news's|traffics)$/;
const STATIVE =
  /^(knowing|liking|wanting|believing|understanding|needing|loving|hating|owning|belonging|preferring|meaning|seeming)$/;
const PAIRS: [string, string, string][] = [
  ["make", "do", "word_choice:make_do"],
  ["made", "did", "word_choice:make_do"],
  ["say", "tell", "word_choice:say_tell"],
  ["said", "told", "word_choice:say_tell"],
  ["borrow", "lend", "word_choice:borrow_lend"],
  ["fun", "funny", "word_choice:fun_funny"],
  ["hear", "listen", "word_choice:hear_listen"],
  ["see", "watch", "word_choice:see_watch"],
  ["learn", "teach", "word_choice:learn_teach"],
  ["learned", "taught", "word_choice:learn_teach"],
  ["remember", "remind", "word_choice:remember_remind"],
  ["rob", "steal", "word_choice:rob_steal"],
  ["robbed", "stole", "word_choice:rob_steal"],
  ["much", "many", "determiner:much_many"],
  ["few", "little", "determiner:few_little"],
  ["other", "others", "determiner:other_others"],
  ["some", "any", "determiner:some_any"],
  ["then", "than", "comparison:than_then"],
  ["since", "for", "preposition:since_for"],
  ["during", "for", "preposition:during_for"],
  ["was", "were", "agreement:was_were"],
  ["is", "are", "agreement:there_is_plural"],
  ["do", "does", "agreement:do_does"],
  ["don't", "doesn't", "agreement:do_does"],
  ["have", "has", "agreement:have_has"],
  ["he", "she", "pronoun:he_she_confusion"],
  ["which", "who", "pronoun:relative_which_for_people"],
  ["a", "an", "article:a_vs_an"],
  ["work", "job", "word_choice:work_job"],
  ["actually", "currently", "word_choice:actually_currently"],
];
const PAIR_MAP = new Map<string, string>();
for (const [a, b, key] of PAIRS) {
  PAIR_MAP.set(`${a}>${b}`, key);
  PAIR_MAP.set(`${b}>${a}`, key);
}

interface Diff {
  removed: string[];
  added: string[];
  /** Word before the first change in `said`, and the word after it. */
  before: string | null;
  after: string | null;
  said: string[];
  fix: string[];
}

/** Common prefix and suffix stripped; what is left in the middle is the change. */
function diff(said: string, better: string): Diff {
  const a = words(said);
  const b = words(better);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return {
    removed: a.slice(i, a.length - j),
    added: b.slice(i, b.length - j),
    before: i > 0 ? (a[i - 1] ?? null) : null,
    after: a[a.length - j] ?? null,
    said: a,
    fix: b,
  };
}

function byDiff(d: Diff): string | null {
  const { removed: r, added: a } = d;
  const one = (xs: string[]) => (xs.length === 1 ? xs[0]! : null);
  const r1 = one(r);
  const a1 = one(a);

  // Swapped single words.
  if (r1 && a1) {
    const pair = PAIR_MAP.get(`${r1}>${a1}`);
    if (pair) return pair;
    if (/^(in|on|at)$/.test(r1) && /^(in|on|at)$/.test(a1)) {
      return d.after && TIME_WORDS.test(d.after) ? "preposition:time_in_on_at" : "preposition:place_in_on_at";
    }
    if (r1 === "to" && /^(in|at)$/.test(a1) && d.before?.startsWith("arriv"))
      return "preposition:arrive_in_at";
    if (r1 === "with" && a1 === "to" && d.before?.startsWith("married")) return "preposition:married_to";
    if (/^(of|from|in)$/.test(r1) && a1 === "on" && d.before && /^(depend|rely|relie)/.test(d.before))
      return "preposition:dependent_on";
    if (/^(in|on|for)$/.test(r1) && a1 === "at" && d.before === "good")
      return "preposition:adjective_preposition";
    if (UNCOUNTABLE.test(r1)) return "plural:uncountable_plural";
    if (STATIVE.test(r1) && d.before && /^(am|is|are|was|were|'m)$/.test(d.before))
      return "tense:progressive_with_stative";
    if (r1.endsWith("ing") && a1.endsWith("ed") && r1.slice(0, -3) === a1.slice(0, -2))
      return "word_form:ed_ing_adjective";
    if (r1.endsWith("ed") && a1.endsWith("ing") && r1.slice(0, -2) === a1.slice(0, -3))
      return "word_form:ed_ing_adjective";
    if (a1 === `${r1}ly` || a1 === `${r1.replace(/y$/, "i")}ly` || a1 === `${r1.replace(/le$/, "")}ly`)
      return "word_form:adjective_for_adverb";
    if (a1 === `${r1}s` || a1 === `${r1}es` || a1 === `${r1.replace(/y$/, "")}ies`) {
      if (d.before && /^(he|she|it|everyone|everybody|nobody|somebody|someone)$/.test(d.before))
        return "agreement:third_person_s_missing";
      if (
        d.before &&
        (/^\d+$/.test(d.before) ||
          /^(two|three|four|five|six|seven|eight|nine|ten|many|several|few|these|those)$/.test(d.before))
      )
        return "plural:missing_after_number";
      if (d.said.join(" ").includes("one of")) return "plural:one_of_singular";
    }
    if (r1 === `${a1}s` || r1 === `${a1}es`) {
      if (d.before && /^(i|you|we|they)$/.test(d.before)) return "agreement:third_person_s_extra";
      if (d.before && /^(every|each)$/.test(d.before)) return "determiner:every_each_plural";
    }
    if (
      r1 === "childs" ||
      r1 === "mans" ||
      r1 === "womans" ||
      r1 === "peoples" ||
      r1 === "foots" ||
      r1 === "tooths"
    )
      return "plural:irregular_plural";
    if (r1.endsWith("ed") && d.before && /^(did|didn't)$/.test(d.before)) return "tense:past_form_after_did";
    if (
      d.before &&
      /^(have|has|had|'ve|'s)$/.test(d.before) &&
      r1 !== a1 &&
      /(went|came|ate|saw|did|took|wrote|spoke|gave|began|ran|drank|broke)$/.test(r1)
    )
      return "tense:past_participle_form";
    if (
      /ed$/.test(r1) &&
      /^(bought|thought|caught|taught|went|came|ran|ate|saw|took|made|gave|told|said|knew|grew|wrote|spoke|drove|left|felt|kept|slept|met|paid|sent|spent|built|lost|won|sold)$/.test(
        a1,
      )
    )
      return "tense:irregular_past";
    if (r1 === "use" && a1 === "used") return "tense:used_to_form";
    if (r1 === "more" && a1 === "most") return "comparison:superlative_form";
    if (r1 === "than" && a1 === "as") return "comparison:as_as_form";
  }

  // Removed words only.
  if (r.length > 0 && a.length === 0) {
    if (r1 === "the") return "article:the_with_general_plural";
    if (r1 === "a" || r1 === "an") return "article:a_with_uncountable";
    if (r1 === "to" && d.before && MODALS.has(d.before)) return "verb_form:modal_plus_to";
    if (r1 === "to" && d.after === "home") return "preposition:extra_before_home";
    if (r1 === "to" && d.before && /^(made|make|makes|let|lets)$/.test(d.before))
      return "verb_form:make_let_to";
    if (
      r1 &&
      /^(about|to|for)$/.test(r1) &&
      d.before &&
      /^(discuss|discussed|discussing|reach|reached|enter|entered|marry|married|contact|contacted|attend|attended)$/.test(
        d.before,
      )
    )
      return "preposition:extra_after_verb";
    if (r1 === "more" || r1 === "most") return "comparison:double_comparative";
    if (r1 === "but" && d.said.includes("although")) return "linking:although_but";
    if (r1 === "of" && d.before === "because") return "linking:because_of_clause";
    if (r1 === "also") return "negation:also_for_either";
    if (r1 === "will" && d.said.some((w) => /^(when|if|after|before|until|as)$/.test(w)))
      return "tense:will_after_when_if";
    if (r1 && /^(it|him|her|them)$/.test(r1)) return "relative:resumptive_pronoun";
    if (r1 === "did" || r1 === "do") return "question:subject_question_do";
  }

  // Added words only.
  if (a.length > 0 && r.length === 0) {
    if (a1 === "a" || a1 === "an") return "article:missing_before_singular_count_noun";
    if (a1 === "the") {
      const next = d.after;
      if (next && /(est|most|best|worst|biggest)$/.test(next)) return "article:missing_the_superlative";
      return "article:missing_the_known_or_unique";
    }
    if (
      a1 === "to" &&
      d.before &&
      /^(listen|listening|listened|listens|talk|talked|reply|replied|belong|belongs)$/.test(d.before)
    )
      return "preposition:missing_after_verb";
    if (a1 && /^(am|is|are|was|were|'m|'s|'re)$/.test(a1)) return "verb_form:missing_be";
    if (a1 && /^(do|does|did)$/.test(a1)) return "verb_form:missing_auxiliary";
    if (a1 && /^(it|they|there)$/.test(a1)) return "pronoun:missing_subject";
    if (a1 && /^(who|which|that)$/.test(a1)) return "relative:missing_pronoun";
    if (a1 === "had") return "tense:past_perfect_missing";
    if (a1 === "'s") return "determiner:possessive_form";
  }

  // Multi-word patterns.
  const said = d.said.join(" ");
  const fix = d.fix.join(" ");
  if (
    /\b(if i|if you|if we|if they|if he|if she) will\b/.test(said) &&
    /\bif \w+ (had|were|was|knew|could)\b/.test(fix)
  )
    return "tense:second_conditional_form";
  if (
    /\bhave \w+ (yesterday|last \w+|ago)\b/.test(said) ||
    /\b(have|has) (been|seen|visited|gone|done) .*\b(yesterday|ago|last)\b/.test(said)
  )
    return "tense:present_perfect_with_finished_time";
  if (/\bsince\b/.test(said) && /\b(have|has|'ve) \w+/.test(fix) && !/\b(have|has)\b/.test(said))
    return "tense:present_for_present_perfect";
  if (
    /\b(where|what|when|why|how|who) is (it|he|she|that|this)\b/.test(said) &&
    /\b(where|what|when|why|how|who) (it|he|she|that|this) is\b/.test(fix)
  )
    return "question:embedded_inversion";
  if (/\benjoy(s|ed)? to\b|\bfinish(es|ed)? to\b|\bavoid(s|ed)? to\b|\bmind to\b/.test(said))
    return "verb_form:gerund_after_verb";
  if (/\bwant(s|ed)? (going|doing|being|having)\b|\bdecide(d)? (going|doing)\b/.test(said))
    return "verb_form:infinitive_after_verb";
  if (/\blook(ing)? forward to \w+\b/.test(said) && /\blook(ing)? forward to \w+ing\b/.test(fix))
    return "verb_form:look_forward_to_ing";
  if (/\bsuggest(ed)? (him|her|me|them|us) to\b/.test(said)) return "verb_form:suggest_pattern";
  if (/\bthere is\b/.test(said) && /\bthere are\b/.test(fix)) return "agreement:there_is_plural";
  if (/\bpeople is\b/.test(said)) return "agreement:people_singular";
  if (/\bdon't \w+ (nothing|nobody|never|no)\b/.test(said)) return "negation:double_negative";
  if (/\bi no\b/.test(said)) return "negation:no_for_not";
  if (/\bmore \w+er\b/.test(said)) return "comparison:double_comparative";
  if (/\bmore (cheap|big|small|fast|easy|hot|cold|old|young|nice|tall|short|long|happy|busy)\b/.test(said))
    return "comparison:more_with_short_adjective";
  if (/\bin the other hand\b/.test(said)) return "linking:on_the_other_hand_form";
  if (/\bdespite (it|he|she|they|i|we) (was|were|is|are)\b/.test(said)) return "linking:despite_clause";
  if (/\balthough\b.*\bbut\b/.test(said) && !/\bbut\b/.test(fix)) return "linking:although_but";
  if (
    /\b(always|usually|often|never|sometimes) /.test(fix) &&
    words(said).sort().join(" ") === words(fix).sort().join(" ")
  )
    return "word_order:adverb_position";
  if (/\benough \w+\b/.test(said) && /\b\w+ enough\b/.test(fix)) return "word_order:enough_position";
  return null;
}

const FAMILY_HINTS: [RegExp, string][] = [
  [/article/, "article"],
  [/tense|past|present perfect|conditional|future|aspect|used to/, "tense"],
  [/agreement|subject.?verb|concord/, "agreement"],
  [/plural|countab|number/, "plural"],
  [/preposition/, "preposition"],
  [/gerund|infinitive|verb form|modal|passive|auxiliary/, "verb_form"],
  [/question|inversion/, "question"],
  [/word order/, "word_order"],
  [/pronoun/, "pronoun"],
  [/compar|superlative/, "comparison"],
  [/determiner|quantifier|possessive/, "determiner"],
  [/negat/, "negation"],
  [/link|conjunction|connector|discourse/, "linking"],
  [/collocation|word choice|lexical|vocabulary|wrong word|idiom/, "word_choice"],
  [/word form|part of speech|derivation|adjective|adverb/, "word_form"],
  [/relative/, "relative"],
  [/pronunciation|sound|stress|phon/, "pron"],
];

/** A taxonomy key, or a free-form key the tutor or rubric invented, mapped onto a family. */
export function familyOf(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = text.toLowerCase().replace(/[_-]+/g, " ");
  const head = t.split(":")[0]!.trim();
  if (TAXONOMY_FAMILIES.includes(head.replace(/ /g, "_"))) return head.replace(/ /g, "_");
  for (const [re, fam] of FAMILY_HINTS) if (re.test(t)) return fam;
  return null;
}

export function mistakeKeyFor(e: ErrorForKey): string | null {
  const hint = e.key?.trim().toLowerCase() ?? "";
  if (TAXONOMY_BY_KEY.has(hint) && !hint.endsWith(":other")) return hint;
  const fromDiff = byDiff(diff(e.said, e.better));
  if (fromDiff && TAXONOMY_BY_KEY.has(fromDiff)) return fromDiff;
  if (TAXONOMY_BY_KEY.has(hint)) return hint; // the suggester's own catch-all
  const fam = familyOf(hint) ?? familyOf(e.category);
  return fam ? `${fam}:other` : null;
}
