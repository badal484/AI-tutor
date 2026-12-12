/**
 * The launch question bank, written for this project in the IELTS Speaking, job-interview and
 * everyday-conversation formats; not taken from any official or commercial test. Seeded into the
 * questions table by `npm run migrate` (upsert by code, so edits ship as new versions).
 */
export type Bank = "ielts_p1" | "ielts_p2" | "ielts_p3" | "interview" | "everyday" | "placement";

export interface BankQuestion {
  code: string;
  bank: Bank;
  topic: string;
  text: string;
  cue?: string[]; // Part 2 cue-card bullets
  difficulty: number; // 0..1, the item difficulty the mastery update compares against
  skills: string[];
}

const p1 = (
  code: string,
  topic: string,
  text: string,
  difficulty = 0.3,
  skills: string[] = ["present_habits"],
): BankQuestion => ({
  code,
  bank: "ielts_p1",
  topic,
  text,
  difficulty,
  skills,
});

export const QUESTION_BANK: BankQuestion[] = [
  // Part 1: familiar topics
  p1("p1-home-1", "home", "Do you live in a house or a flat?"),
  p1("p1-home-2", "home", "What do you like most about the place where you live?", 0.35, ["giving_reasons"]),
  p1("p1-home-3", "home", "Would you like to move somewhere else in the future?", 0.45, [
    "future_plans",
    "hypotheticals",
  ]),
  p1("p1-work-1", "work_study", "Do you work or are you a student?"),
  p1("p1-work-2", "work_study", "What do you enjoy most about your work or studies?", 0.35, [
    "giving_reasons",
  ]),
  p1("p1-work-3", "work_study", "Is there anything you would like to change about it?", 0.45, [
    "hypotheticals",
  ]),
  p1("p1-food-1", "food", "What kind of food do you usually eat at home?"),
  p1("p1-food-2", "food", "Did you eat different food when you were a child?", 0.4, [
    "past_habits",
    "comparisons",
  ]),
  p1("p1-food-3", "food", "Do you prefer eating out or cooking for yourself?", 0.4, [
    "comparisons",
    "giving_reasons",
  ]),
  p1("p1-free-1", "free_time", "What do you usually do at the weekend?"),
  p1("p1-free-2", "free_time", "Have your hobbies changed since you were younger?", 0.45, [
    "past_habits",
    "present_perfect",
  ]),
  p1("p1-free-3", "free_time", "Is there a new hobby you would like to try?", 0.45, ["future_plans"]),
  p1("p1-music-1", "music", "How often do you listen to music?"),
  p1("p1-music-2", "music", "What kind of music did you like as a teenager?", 0.4, ["past_habits"]),
  p1("p1-weather-1", "weather", "What's the weather usually like where you live?"),
  p1("p1-weather-2", "weather", "Does the weather ever change your plans?", 0.4, ["giving_examples"]),
  p1("p1-transport-1", "transport", "How do you usually travel to work or college?"),
  p1("p1-transport-2", "transport", "Would you like public transport to be better where you live?", 0.5, [
    "hypotheticals",
  ]),
  p1("p1-phone-1", "technology", "How much time do you spend on your phone each day?"),
  p1("p1-phone-2", "technology", "Do you think you use your phone too much?", 0.45, ["opinions"]),

  // Part 2: cue cards (one minute to prepare, up to two to speak)
  {
    code: "p2-skill",
    bank: "ielts_p2",
    topic: "learning",
    text: "Describe a skill you learned outside school or college.",
    cue: ["what the skill is", "how you learned it", "how long it took", "and explain how it has helped you"],
    difficulty: 0.55,
    skills: ["past_narrative", "linking", "giving_reasons"],
  },
  {
    code: "p2-journey",
    bank: "ielts_p2",
    topic: "travel",
    text: "Describe a journey you remember well.",
    cue: [
      "where you went",
      "who you were with",
      "what happened on the way",
      "and explain why you remember it",
    ],
    difficulty: 0.55,
    skills: ["past_narrative", "linking", "descriptive_language"],
  },
  {
    code: "p2-person",
    bank: "ielts_p2",
    topic: "people",
    text: "Describe a person who has influenced you.",
    cue: [
      "who the person is",
      "how you know them",
      "what they are like",
      "and explain how they have influenced you",
    ],
    difficulty: 0.6,
    skills: ["descriptive_language", "past_narrative", "giving_reasons"],
  },
  {
    code: "p2-place",
    bank: "ielts_p2",
    topic: "places",
    text: "Describe a place in your town or city that you like to visit.",
    cue: ["where it is", "how often you go there", "what you do there", "and explain why you like it"],
    difficulty: 0.5,
    skills: ["descriptive_language", "present_habits", "giving_reasons"],
  },
  {
    code: "p2-decision",
    bank: "ielts_p2",
    topic: "life_choices",
    text: "Describe an important decision you made.",
    cue: [
      "what the decision was",
      "when you made it",
      "how you made it",
      "and explain how you felt about it afterwards",
    ],
    difficulty: 0.65,
    skills: ["past_narrative", "hypotheticals", "giving_reasons"],
  },
  {
    code: "p2-object",
    bank: "ielts_p2",
    topic: "possessions",
    text: "Describe something you own that is important to you.",
    cue: [
      "what it is",
      "how you got it",
      "how long you have had it",
      "and explain why it is important to you",
    ],
    difficulty: 0.5,
    skills: ["descriptive_language", "present_perfect", "giving_reasons"],
  },

  // Part 3: discussion, linked to the Part 2 topics
  {
    code: "p3-learning-1",
    bank: "ielts_p3",
    topic: "learning",
    text: "Do you think practical skills are more useful than academic knowledge?",
    difficulty: 0.7,
    skills: ["opinions", "comparisons", "linking"],
  },
  {
    code: "p3-learning-2",
    bank: "ielts_p3",
    topic: "learning",
    text: "How has the way people learn new skills changed in recent years?",
    difficulty: 0.75,
    skills: ["present_perfect", "comparisons", "speculating"],
  },
  {
    code: "p3-travel-1",
    bank: "ielts_p3",
    topic: "travel",
    text: "Why do some people prefer to travel alone?",
    difficulty: 0.65,
    skills: ["giving_reasons", "speculating"],
  },
  {
    code: "p3-travel-2",
    bank: "ielts_p3",
    topic: "travel",
    text: "What effects can tourism have on a local community?",
    difficulty: 0.75,
    skills: ["cause_effect", "linking"],
  },
  {
    code: "p3-people-1",
    bank: "ielts_p3",
    topic: "people",
    text: "Who has more influence on young people today, family or friends?",
    difficulty: 0.7,
    skills: ["opinions", "comparisons"],
  },
  {
    code: "p3-places-1",
    bank: "ielts_p3",
    topic: "places",
    text: "How could cities be made better places to live?",
    difficulty: 0.75,
    skills: ["hypotheticals", "giving_examples"],
  },
  {
    code: "p3-life-1",
    bank: "ielts_p3",
    topic: "life_choices",
    text: "Should young people make big decisions on their own or ask their parents?",
    difficulty: 0.7,
    skills: ["opinions", "hypotheticals"],
  },
  {
    code: "p3-possessions-1",
    bank: "ielts_p3",
    topic: "possessions",
    text: "Do you think people today own too many things?",
    difficulty: 0.7,
    skills: ["opinions", "giving_examples"],
  },

  // Job interviews (STAR answers get a probe when a part is missing)
  {
    code: "int-intro",
    bank: "interview",
    topic: "introduction",
    text: "Tell me a little about yourself.",
    difficulty: 0.4,
    skills: ["self_presentation", "linking"],
  },
  {
    code: "int-strength",
    bank: "interview",
    topic: "strengths",
    text: "What would you say is your greatest strength?",
    difficulty: 0.45,
    skills: ["giving_examples", "self_presentation"],
  },
  {
    code: "int-conflict",
    bank: "interview",
    topic: "teamwork",
    text: "Tell me about a time you disagreed with a colleague. What did you do?",
    difficulty: 0.65,
    skills: ["past_narrative", "star_structure"],
  },
  {
    code: "int-failure",
    bank: "interview",
    topic: "growth",
    text: "Describe a mistake you made at work and what you learned from it.",
    difficulty: 0.65,
    skills: ["past_narrative", "star_structure", "reflection"],
  },
  {
    code: "int-pressure",
    bank: "interview",
    topic: "pressure",
    text: "Tell me about a time you had to meet a tight deadline.",
    difficulty: 0.6,
    skills: ["past_narrative", "star_structure"],
  },
  {
    code: "int-why",
    bank: "interview",
    topic: "motivation",
    text: "Why do you want this role?",
    difficulty: 0.5,
    skills: ["giving_reasons", "future_plans"],
  },
  {
    code: "int-5years",
    bank: "interview",
    topic: "motivation",
    text: "Where do you see yourself in five years?",
    difficulty: 0.5,
    skills: ["future_plans"],
  },

  // Everyday conversation and role plays
  {
    code: "ev-restaurant",
    bank: "everyday",
    topic: "roleplay_restaurant",
    text: "Role play: you're ordering dinner and want to change one dish.",
    difficulty: 0.35,
    skills: ["polite_requests"],
  },
  {
    code: "ev-doctor",
    bank: "everyday",
    topic: "roleplay_doctor",
    text: "Role play: you're describing a health problem to a doctor.",
    difficulty: 0.5,
    skills: ["describing_problems", "present_perfect"],
  },
  {
    code: "ev-weekend",
    bank: "everyday",
    topic: "chat_weekend",
    text: "Chat: tell me about your last weekend.",
    difficulty: 0.35,
    skills: ["past_narrative"],
  },
  {
    code: "ev-plans",
    bank: "everyday",
    topic: "chat_plans",
    text: "Chat: what are you planning for your next holiday?",
    difficulty: 0.4,
    skills: ["future_plans"],
  },
  {
    code: "ev-complaint",
    bank: "everyday",
    topic: "roleplay_complaint",
    text: "Role play: a delivery arrived broken and you're calling the shop.",
    difficulty: 0.55,
    skills: ["polite_requests", "describing_problems"],
  },

  // Placement: three short Part 1 questions and a 60-second long turn
  {
    code: "pl-1",
    bank: "placement",
    topic: "introduction",
    text: "Could you tell me where you're from and what you do?",
    difficulty: 0.3,
    skills: ["present_habits"],
  },
  {
    code: "pl-2",
    bank: "placement",
    topic: "free_time",
    text: "What do you enjoy doing in your free time, and why?",
    difficulty: 0.4,
    skills: ["giving_reasons"],
  },
  {
    code: "pl-3",
    bank: "placement",
    topic: "change",
    text: "How is your life different now from five years ago?",
    difficulty: 0.55,
    skills: ["comparisons", "past_habits"],
  },
  {
    code: "pl-long",
    bank: "placement",
    topic: "memory",
    text: "Talk for about a minute about a happy memory from your childhood.",
    cue: ["what happened", "who was there", "and why you remember it"],
    difficulty: 0.55,
    skills: ["past_narrative", "linking"],
  },
];

export const LESSONS = [
  {
    code: "mock-full",
    mode: "ielts_mock",
    title: "Full IELTS Speaking mock test",
    level: null,
    skills: [] as string[],
  },
  {
    code: "coach-daily",
    mode: "ielts_coach",
    title: "IELTS coaching: today's practice",
    level: null,
    skills: [] as string[],
  },
  {
    code: "interview-behavioural",
    mode: "interview",
    title: "Behavioural interview practice",
    level: null,
    skills: ["star_structure"],
  },
  {
    code: "everyday-chat",
    mode: "everyday",
    title: "Everyday conversation",
    level: null,
    skills: [] as string[],
  },
  {
    code: "placement",
    mode: "placement",
    title: "Five-minute placement",
    level: null,
    skills: [] as string[],
  },
] as const;
