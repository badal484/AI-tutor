/**
 * Prompts for collecting pilot answers. Written for this project in the IELTS Speaking format
 * (Part 2: a cue card with one minute to prepare and up to two minutes to speak); not taken from
 * any official or commercial test.
 */
export interface PilotQuestion {
  id: string;
  part: 1 | 2 | 3;
  question: string;
  bullets?: string[];
}

export const PILOT_QUESTIONS: PilotQuestion[] = [
  {
    id: "p2-skill",
    part: 2,
    question: "Describe a skill you learned outside school or college.",
    bullets: [
      "what the skill is",
      "how you learned it",
      "how long it took",
      "and explain how it has helped you",
    ],
  },
  {
    id: "p2-journey",
    part: 2,
    question: "Describe a journey you remember well.",
    bullets: [
      "where you went",
      "who you were with",
      "what happened on the way",
      "and explain why you remember it",
    ],
  },
  {
    id: "p2-advice",
    part: 2,
    question: "Describe a piece of advice that someone gave you.",
    bullets: ["who gave it", "when you got it", "what the advice was", "and explain whether it was useful"],
  },
  {
    id: "p2-place",
    part: 2,
    question: "Describe a quiet place where you like to spend time.",
    bullets: ["where it is", "how often you go there", "what you do there", "and explain why you like it"],
  },
  {
    id: "p2-change",
    part: 2,
    question: "Describe a change in your town or city that you have noticed.",
    bullets: [
      "what changed",
      "when you noticed it",
      "how people reacted",
      "and explain how you feel about it",
    ],
  },
  {
    id: "p2-object",
    part: 2,
    question: "Describe an object you use every day that you could not easily live without.",
    bullets: ["what it is", "when you got it", "how you use it", "and explain why it matters to you"],
  },
  { id: "p1-routine", part: 1, question: "What do you usually do in the morning before work or study?" },
  {
    id: "p1-weekend",
    part: 1,
    question: "How do you like to spend your weekends, and has that changed in recent years?",
  },
  {
    id: "p3-skills",
    part: 3,
    question:
      "Do you think practical skills are valued as much as academic qualifications in your country? Why?",
  },
  {
    id: "p3-cities",
    part: 3,
    question: "What problems do fast-growing cities face, and who should be responsible for solving them?",
  },
];
