import type { LearnerCard, Mode, PlannedQuestion } from "../api/types.js";

/**
 * Fixed lines the tutor speaks without the LLM: the examiner's script, notices and closings. Fixed lines
 * cost nothing, add no LLM delay and say exactly the same thing every time, as a real examiner does.
 * The first line always says the tutor is an AI with a synthetic voice (EU AI Act transparency), and a
 * learner's first session also hears that it is recorded and scored (global-readiness review).
 */
export function aiNotice(firstSession: boolean): string {
  const base = "I'm an AI tutor, and my voice is computer-generated.";
  return firstSession ? `${base} This conversation is recorded and scored to give you feedback.` : base;
}

const hello = (card: LearnerCard) => (card.name ? `Hello ${card.name}.` : "Hello.");

export const SCRIPT = {
  mockIntro: (card: LearnerCard, first: boolean) =>
    `${hello(card)} ${aiNotice(first)} This is a practice IELTS Speaking test, and I'll be your examiner. ` +
    "In this first part, I'd like to ask you some questions about yourself.",
  placementIntro: (card: LearnerCard, first: boolean) =>
    `${hello(card)} ${aiNotice(first)} This is a short speaking check of about five minutes, so I can ` +
    "pitch your lessons at the right level. Just answer naturally. There are no wrong answers.",
  newTopic: (topic: string) => `Now let's talk about ${topic.replace(/_/g, " ")}.`,
  p2Intro:
    "Now I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. " +
    "Before you talk, you'll have one minute to think about what you're going to say. " +
    "You can make some notes if you wish. Here is your topic.",
  p2Start:
    "All right? Remember, you have one to two minutes for this, so don't worry if I stop you. " +
    "I'll tell you when the time is up. Can you start speaking now, please?",
  p2Stop: "Thank you.",
  p3Intro: (topic: string) =>
    `We've been talking about ${topic.replace(/_/g, " ")}, and I'd like to discuss with you one or two more general questions related to this.`,
  mockClosing: "Thank you. That is the end of the speaking test. Your report will be ready in a few minutes.",
  placementLongTurnIntro:
    "Thank you. Now I'd like you to talk about one topic for up to a minute. Take a few seconds to think first. Here it is.",
  placementLongTurnStart: "Please start speaking whenever you're ready.",
  placementClosing: "Thank you, that's everything I need. I'll use this to plan your lessons.",
  repeat: (q: string) => `Of course. ${q}`,
  resume: (topic: string | null) =>
    topic
      ? `Sorry, I lost you for a moment. You were telling me about ${topic.replace(/_/g, " ")}.`
      : "Sorry, I lost you for a moment. Let's carry on.",
  welcomeBack: "Welcome back. Let's carry on.",
  lowMinutes: "Just so you know, you have about two minutes left today.",
  closing: {
    minutes_exhausted:
      "That's all your practice time for now, so we'll stop here. Well done today. Your report will be ready soon.",
    max_duration:
      "We've reached the end of our time for this session. Well done. Your report will be ready soon.",
    replaced: "",
    completed: "Thank you, that's the end of our session. Your report will be ready soon.",
    user_left: "",
    agent_error:
      "I'm sorry, something went wrong on my side, so I need to end the session here. Your report will still be ready soon.",
  },
} as const;

/** The cue card as it is read aloud: the task, then the points to cover. */
export function cueCardText(q: PlannedQuestion): string {
  const points = q.cue ?? [];
  if (points.length === 0) return q.text;
  return `${q.text} You should say: ${points.join("; ")}.`;
}

/** "Can you repeat that?" and the like: the examiner repeats the question and does not count it. */
export function isRepeatRequest(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[^a-z' ]+/g, " ")
    .trim();
  if (t.split(/\s+/).length > 12) return false;
  return /\b(repeat|again|pardon|didn't (catch|hear|understand)|did not (catch|hear|understand)|sorry what|say that again|come again)\b/.test(
    t,
  );
}

export const MODE_LABEL: Record<Mode, string> = {
  ielts_mock: "IELTS Speaking mock test",
  ielts_coach: "IELTS Speaking coaching",
  interview: "job interview practice",
  everyday: "everyday conversation practice",
  placement: "placement check",
};
