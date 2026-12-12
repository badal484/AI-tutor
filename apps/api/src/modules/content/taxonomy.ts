/**
 * The fixed mistake taxonomy (LLD learner memory): every assessed error is merged into one of these
 * category:pattern keys, so the same error always lands on the same mistake row and FSRS card. Each
 * family also has a catch-all `<family>:other` key; a drill then works from the learner's own sentence.
 *
 * Only kind "error" items reach the taxonomy. Variety items (standard in a major variety of English) and
 * accent are never mistakes (Global-readiness review). The pron: keys are listed now so that keys stay
 * stable; the pronunciation step does not feed them yet.
 */

/** About 25 sub-skills the planner tracks mastery for. Question bank skills use the same names. */
export const SKILLS = [
  "present_habits",
  "past_narrative",
  "past_habits",
  "present_perfect",
  "future_plans",
  "hypotheticals",
  "comparisons",
  "opinions",
  "giving_reasons",
  "giving_examples",
  "speculating",
  "cause_effect",
  "linking",
  "descriptive_language",
  "self_presentation",
  "star_structure",
  "reflection",
  "polite_requests",
  "describing_problems",
  "articles_determiners",
  "agreement",
  "prepositions",
  "question_forms",
  "word_choice",
  "word_form",
  "pronunciation_sounds",
  "word_stress",
] as const;
export type Skill = (typeof SKILLS)[number];

/** Plain-language names for skills, used in plans, objectives and the learner's progress screen. */
export const SKILL_LABELS: Record<Skill, string> = {
  present_habits: "talking about routines",
  past_narrative: "telling a story in the past",
  past_habits: "past habits with used to and would",
  present_perfect: "experiences and changes with the present perfect",
  future_plans: "plans and predictions",
  hypotheticals: "imagining with if and would",
  comparisons: "comparing things",
  opinions: "giving opinions",
  giving_reasons: "giving reasons",
  giving_examples: "giving examples",
  speculating: "speculating with might and could",
  cause_effect: "explaining causes and effects",
  linking: "linking ideas",
  descriptive_language: "describing people and places",
  self_presentation: "introducing yourself",
  star_structure: "structured answers (situation, task, action, result)",
  reflection: "reflecting on what you learned",
  polite_requests: "polite requests",
  describing_problems: "describing a problem",
  articles_determiners: "a, an, the and other determiners",
  agreement: "subject and verb agreement",
  prepositions: "prepositions",
  question_forms: "asking questions",
  word_choice: "choosing the right word",
  word_form: "word forms",
  pronunciation_sounds: "clear sounds",
  word_stress: "word stress",
};

/** A grammar point to aim for, per skill (the plan's target_structures). */
export const SKILL_STRUCTURES: Partial<Record<Skill, string>> = {
  present_habits: "present simple with frequency words (I usually..., I hardly ever...)",
  past_narrative: "past simple for finished events, past continuous for background",
  past_habits: "used to + verb for past habits",
  present_perfect: "present perfect for experience and change (I've never..., It has become...)",
  future_plans: "going to for plans, will for predictions",
  hypotheticals: "second conditional (If I had..., I would...)",
  comparisons: "comparatives and superlatives (bigger than, the most interesting)",
  opinions: "opinion phrases (In my view..., I'd say that...)",
  giving_reasons: "because, since and that's why",
  giving_examples: "for example, such as, take ... for instance",
  speculating: "might, could and may for possibility",
  cause_effect: "as a result, which means that, leads to",
  linking: "linking words (however, on top of that, in the end)",
  descriptive_language: "a range of precise adjectives",
  star_structure: "situation, task, action, result in the past simple",
  polite_requests: "Could you..., Would you mind...",
  describing_problems: "present perfect for problems (It has stopped working)",
  articles_determiners: "a, an and the with singular and plural nouns",
  agreement: "he, she and it take -s in the present simple",
  prepositions: "in, on and at for time and place",
  question_forms: "question word order (Where do you live?)",
};

export interface TaxonomyEntry {
  key: string;
  category: string;
  skill: Skill;
  description: string;
  example: string; // "wrong -> right"
}

type Row = [pattern: string, skill: Skill, description: string, example: string];

const family = (category: string, rows: Row[]): TaxonomyEntry[] =>
  rows.map(([pattern, skill, description, example]) => ({
    key: `${category}:${pattern}`,
    category,
    skill,
    description,
    example,
  }));

export const MISTAKE_TAXONOMY: TaxonomyEntry[] = [
  ...family("article", [
    [
      "missing_before_singular_count_noun",
      "articles_determiners",
      "No a/an before a singular countable noun",
      "I have car -> I have a car",
    ],
    [
      "a_vs_an",
      "articles_determiners",
      "a and an swapped before a vowel or consonant sound",
      "a apple -> an apple",
    ],
    [
      "missing_the_known_or_unique",
      "articles_determiners",
      "No the before something already known or unique",
      "sun was hot -> the sun was hot",
    ],
    [
      "the_with_general_plural",
      "articles_determiners",
      "the before a plural or uncountable noun used in general",
      "the people like money -> people like money",
    ],
    [
      "the_with_proper_name",
      "articles_determiners",
      "the before a name that takes no article",
      "the India -> India",
    ],
    [
      "a_with_uncountable",
      "articles_determiners",
      "a/an before an uncountable noun",
      "a good news -> good news",
    ],
    [
      "missing_the_superlative",
      "articles_determiners",
      "No the before a superlative",
      "it is best place -> it is the best place",
    ],
    [
      "extra_with_institutions",
      "articles_determiners",
      "the before school, work, bed or home used for their purpose",
      "go to the bed -> go to bed",
    ],
    ["other", "articles_determiners", "Another article error", "-"],
  ]),
  ...family("tense", [
    [
      "present_for_past",
      "past_narrative",
      "Present form for a finished past event",
      "yesterday I go -> yesterday I went",
    ],
    ["past_form_after_did", "past_narrative", "Past form after did or didn't", "did you went -> did you go"],
    ["irregular_past", "past_narrative", "Regular ending on an irregular verb", "I buyed -> I bought"],
    [
      "present_perfect_with_finished_time",
      "present_perfect",
      "Present perfect with a finished time",
      "I have seen it yesterday -> I saw it yesterday",
    ],
    [
      "present_for_present_perfect",
      "present_perfect",
      "Present simple for a state that started in the past",
      "I live here since 2010 -> I have lived here since 2010",
    ],
    [
      "past_participle_form",
      "present_perfect",
      "Wrong past participle after have",
      "I have went -> I have gone",
    ],
    [
      "progressive_with_stative",
      "present_habits",
      "Continuous form of a state verb",
      "I am knowing him -> I know him",
    ],
    [
      "continuous_for_habit",
      "present_habits",
      "Continuous form for a habit or routine",
      "every day I am going -> every day I go",
    ],
    [
      "will_after_when_if",
      "future_plans",
      "will in a time or if clause about the future",
      "when I will finish -> when I finish",
    ],
    ["future_form", "future_plans", "Wrong future form", "I will to go -> I will go"],
    [
      "second_conditional_form",
      "hypotheticals",
      "Wrong verb forms in a second conditional",
      "if I will have money -> if I had money",
    ],
    [
      "third_conditional_form",
      "hypotheticals",
      "Wrong verb forms in a third conditional",
      "if I knew, I would come -> if I had known, I would have come",
    ],
    ["used_to_form", "past_habits", "Wrong form of used to", "I use to play -> I used to play"],
    [
      "past_perfect_missing",
      "past_narrative",
      "No past perfect for the earlier of two past events",
      "when I arrived the train left -> when I arrived the train had left",
    ],
    [
      "inconsistent_sequence",
      "past_narrative",
      "Tense switching inside one story",
      "I went in and he says -> I went in and he said",
    ],
    ["other", "past_narrative", "Another tense error", "-"],
  ]),
  ...family("agreement", [
    [
      "third_person_s_missing",
      "agreement",
      "No -s on a present verb after he, she or it",
      "she work -> she works",
    ],
    ["third_person_s_extra", "agreement", "-s on a verb after I, you, we or they", "they goes -> they go"],
    [
      "there_is_plural",
      "agreement",
      "there is before a plural noun",
      "there is many shops -> there are many shops",
    ],
    ["was_were", "agreement", "was and were swapped", "we was -> we were"],
    ["do_does", "agreement", "do and does swapped", "he don't -> he doesn't"],
    ["people_singular", "agreement", "people used with a singular verb", "people is -> people are"],
    ["have_has", "agreement", "have and has swapped", "she have -> she has"],
    ["other", "agreement", "Another agreement error", "-"],
  ]),
  ...family("plural", [
    ["missing_after_number", "agreement", "No plural ending after a number or many", "two year -> two years"],
    [
      "uncountable_plural",
      "articles_determiners",
      "Plural ending on an uncountable noun",
      "informations -> information",
    ],
    ["irregular_plural", "word_form", "Regular ending on an irregular plural", "childs -> children"],
    ["one_of_singular", "agreement", "Singular noun after one of", "one of my friend -> one of my friends"],
    ["other", "agreement", "Another plural error", "-"],
  ]),
  ...family("preposition", [
    ["time_in_on_at", "prepositions", "in, on and at for time", "in Monday -> on Monday"],
    ["place_in_on_at", "prepositions", "in, on and at for place", "at the bus -> on the bus"],
    [
      "missing_after_verb",
      "prepositions",
      "Missing preposition after a verb",
      "listen music -> listen to music",
    ],
    ["extra_after_verb", "prepositions", "Extra preposition after a verb", "discuss about it -> discuss it"],
    ["extra_before_home", "prepositions", "to before home", "go to home -> go home"],
    ["since_for", "prepositions", "since and for swapped", "since three years -> for three years"],
    ["during_for", "prepositions", "during and for swapped", "during two hours -> for two hours"],
    ["dependent_on", "prepositions", "Wrong preposition after depend or rely", "depends of -> depends on"],
    ["adjective_preposition", "prepositions", "Wrong preposition after an adjective", "good in -> good at"],
    [
      "arrive_in_at",
      "prepositions",
      "arrive to instead of arrive in or at",
      "arrive to Delhi -> arrive in Delhi",
    ],
    [
      "married_to",
      "prepositions",
      "married with instead of married to",
      "married with her -> married to her",
    ],
    ["other", "prepositions", "Another preposition error", "-"],
  ]),
  ...family("verb_form", [
    [
      "gerund_after_verb",
      "word_form",
      "Infinitive where the verb needs -ing",
      "I enjoy to swim -> I enjoy swimming",
    ],
    [
      "infinitive_after_verb",
      "word_form",
      "-ing where the verb needs to + verb",
      "I want going -> I want to go",
    ],
    ["modal_plus_to", "word_form", "to after a modal verb", "I can to swim -> I can swim"],
    ["modal_plus_form", "word_form", "Wrong verb form after a modal", "she can swims -> she can swim"],
    ["missing_be", "agreement", "No be before an adjective, noun or -ing", "I very happy -> I am very happy"],
    ["missing_auxiliary", "question_forms", "Missing auxiliary verb", "you like it? -> do you like it?"],
    ["make_let_to", "word_form", "to after make or let + object", "made me to wait -> made me wait"],
    [
      "suggest_pattern",
      "word_form",
      "Wrong pattern after suggest or recommend",
      "suggest him to go -> suggest that he go",
    ],
    [
      "look_forward_to_ing",
      "word_form",
      "Base verb after look forward to",
      "look forward to meet -> look forward to meeting",
    ],
    [
      "passive_form",
      "word_form",
      "Active form where a passive is needed",
      "the house built in 1990 -> the house was built in 1990",
    ],
    ["other", "word_form", "Another verb form error", "-"],
  ]),
  ...family("question", [
    [
      "no_inversion",
      "question_forms",
      "Statement word order in a question",
      "where you live? -> where do you live?",
    ],
    [
      "embedded_inversion",
      "question_forms",
      "Question word order inside a statement",
      "I don't know where is it -> I don't know where it is",
    ],
    [
      "subject_question_do",
      "question_forms",
      "do in a question about the subject",
      "who did call you? -> who called you?",
    ],
    [
      "tag_form",
      "question_forms",
      "Wrong question tag",
      "you are coming, isn't it? -> you are coming, aren't you?",
    ],
    ["other", "question_forms", "Another question form error", "-"],
  ]),
  ...family("word_order", [
    ["adverb_position", "linking", "Adverb of frequency in the wrong place", "I go always -> I always go"],
    [
      "adjective_order",
      "descriptive_language",
      "Adjectives in the wrong order",
      "a red big car -> a big red car",
    ],
    ["enough_position", "descriptive_language", "enough before an adjective", "enough big -> big enough"],
    ["other", "linking", "Another word order error", "-"],
  ]),
  ...family("pronoun", [
    ["he_she_confusion", "agreement", "he and she swapped", "my sister, he is -> my sister, she is"],
    ["missing_subject", "agreement", "No subject pronoun", "is very nice -> it is very nice"],
    ["missing_object", "agreement", "No object pronoun after a verb that needs one", "I like -> I like it"],
    ["relative_which_for_people", "linking", "which for a person", "the man which -> the man who"],
    ["reflexive_misuse", "word_form", "Wrong reflexive pronoun", "I hurt me -> I hurt myself"],
    ["other", "agreement", "Another pronoun error", "-"],
  ]),
  ...family("comparison", [
    ["double_comparative", "comparisons", "more or most with an -er or -est form", "more better -> better"],
    ["than_then", "comparisons", "then instead of than", "bigger then -> bigger than"],
    ["more_with_short_adjective", "comparisons", "more with a short adjective", "more cheap -> cheaper"],
    ["superlative_form", "comparisons", "Wrong superlative form", "the most big -> the biggest"],
    ["as_as_form", "comparisons", "Wrong as ... as pattern", "as big than -> as big as"],
    ["other", "comparisons", "Another comparison error", "-"],
  ]),
  ...family("determiner", [
    ["much_many", "articles_determiners", "much and many swapped", "much people -> many people"],
    ["few_little", "articles_determiners", "few and little swapped", "a few money -> a little money"],
    [
      "every_each_plural",
      "articles_determiners",
      "Plural noun after every or each",
      "every students -> every student",
    ],
    ["other_others", "articles_determiners", "other and others swapped", "others people -> other people"],
    [
      "some_any",
      "articles_determiners",
      "some in a negative or any in a positive sentence",
      "I don't have some -> I don't have any",
    ],
    ["possessive_form", "word_form", "Missing possessive 's", "my father car -> my father's car"],
    ["other", "articles_determiners", "Another determiner error", "-"],
  ]),
  ...family("negation", [
    [
      "double_negative",
      "agreement",
      "Two negatives in one clause",
      "I don't know nothing -> I don't know anything",
    ],
    ["no_for_not", "agreement", "no instead of not or don't", "I no like it -> I don't like it"],
    [
      "also_for_either",
      "linking",
      "also in a negative sentence",
      "I don't like it also -> I don't like it either",
    ],
    ["other", "agreement", "Another negation error", "-"],
  ]),
  ...family("linking", [
    [
      "although_but",
      "linking",
      "although and but in the same sentence",
      "although it rained, but we went -> although it rained, we went",
    ],
    [
      "because_of_clause",
      "giving_reasons",
      "because of before a clause",
      "because of it was late -> because it was late",
    ],
    ["despite_clause", "linking", "despite before a clause", "despite it was hard -> despite it being hard"],
    [
      "on_the_other_hand_form",
      "linking",
      "Wrong form of on the other hand",
      "in the other hand -> on the other hand",
    ],
    [
      "so_that_result",
      "cause_effect",
      "Wrong result linker",
      "it was so cold so I stayed -> it was so cold that I stayed",
    ],
    ["other", "linking", "Another linking error", "-"],
  ]),
  ...family("word_choice", [
    ["make_do", "word_choice", "make and do swapped", "make homework -> do homework"],
    ["say_tell", "word_choice", "say and tell swapped", "she said me -> she told me"],
    ["borrow_lend", "word_choice", "borrow and lend swapped", "lend me your pen? -> can I borrow your pen?"],
    ["fun_funny", "word_choice", "funny for something enjoyable", "the trip was funny -> the trip was fun"],
    [
      "hear_listen",
      "word_choice",
      "hear and listen swapped",
      "I hear music every day -> I listen to music every day",
    ],
    ["see_watch", "word_choice", "see and watch swapped", "I see TV -> I watch TV"],
    ["learn_teach", "word_choice", "learn and teach swapped", "she learned me -> she taught me"],
    [
      "remember_remind",
      "word_choice",
      "remember and remind swapped",
      "remember me to call -> remind me to call",
    ],
    ["rob_steal", "word_choice", "rob and steal swapped", "they robbed my phone -> they stole my phone"],
    ["work_job", "word_choice", "work used as a countable noun", "a good work -> a good job"],
    [
      "collocation_adjective_noun",
      "word_choice",
      "Adjective that doesn't go with the noun",
      "strong rain -> heavy rain",
    ],
    [
      "collocation_verb_noun",
      "word_choice",
      "Verb that doesn't go with the noun",
      "do a mistake -> make a mistake",
    ],
    [
      "false_friend",
      "word_choice",
      "A word that looks right but means something else",
      "I'm sensible to noise -> I'm sensitive to noise",
    ],
    [
      "actually_currently",
      "word_choice",
      "actually for currently",
      "actually I work in Pune -> currently I work in Pune",
    ],
    ["other", "word_choice", "Another word choice error", "-"],
  ]),
  ...family("word_form", [
    ["ed_ing_adjective", "word_form", "-ed and -ing adjectives swapped", "I was boring -> I was bored"],
    [
      "adjective_for_adverb",
      "word_form",
      "Adjective where an adverb is needed",
      "drive careful -> drive carefully",
    ],
    [
      "noun_for_adjective",
      "word_form",
      "Noun where an adjective is needed",
      "a success person -> a successful person",
    ],
    [
      "adjective_for_noun",
      "word_form",
      "Adjective where a noun is needed",
      "the important of -> the importance of",
    ],
    ["noun_for_verb", "word_form", "Noun where a verb is needed", "I want to success -> I want to succeed"],
    ["other", "word_form", "Another word form error", "-"],
  ]),
  ...family("relative", [
    [
      "missing_pronoun",
      "linking",
      "No relative pronoun for a subject",
      "I have a friend lives there -> I have a friend who lives there",
    ],
    [
      "resumptive_pronoun",
      "linking",
      "An extra pronoun inside a relative clause",
      "the book that I read it -> the book that I read",
    ],
    [
      "what_for_that",
      "linking",
      "what instead of that or which",
      "the thing what I like -> the thing that I like",
    ],
    ["other", "linking", "Another relative clause error", "-"],
  ]),
  ...family("pron", [
    ["th_as_t", "pronunciation_sounds", "th said as t, so think sounds like tink", "tink -> think"],
    ["th_as_d", "pronunciation_sounds", "th said as d, so they sounds like day", "dey -> they"],
    ["v_w_merge", "pronunciation_sounds", "v and w sound the same, so vest sounds like west", "west -> vest"],
    ["p_f_merge", "pronunciation_sounds", "p and f sound the same", "pan -> fan"],
    ["l_r_merge", "pronunciation_sounds", "l and r sound the same", "light -> right"],
    ["final_consonant_dropped", "pronunciation_sounds", "A word's last consonant is dropped", "wor -> world"],
    [
      "cluster_extra_vowel",
      "pronunciation_sounds",
      "An extra vowel added to a consonant cluster",
      "estudent -> student",
    ],
    [
      "ed_ending",
      "pronunciation_sounds",
      "-ed ending missing or said as a full syllable",
      "walk-ed -> walked",
    ],
    ["short_long_vowel", "pronunciation_sounds", "Short and long vowels merged", "ship -> sheep"],
    [
      "word_stress",
      "word_stress",
      "Stress on the wrong syllable, so the word is hard to recognise",
      "deVElop -> deVElop",
    ],
    ["other", "pronunciation_sounds", "Another sound that makes a word hard to understand", "-"],
  ]),
];

export const TAXONOMY_BY_KEY: ReadonlyMap<string, TaxonomyEntry> = new Map(
  MISTAKE_TAXONOMY.map((t) => [t.key, t]),
);
export const TAXONOMY_FAMILIES: readonly string[] = [...new Set(MISTAKE_TAXONOMY.map((t) => t.category))];
