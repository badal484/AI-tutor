import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type FSRS,
  type Grade,
} from "ts-fsrs";

/**
 * FSRS for speaking mistakes (LLD FSRS settings). ts-fsrs 5 implements FSRS-6, the same 21-weight model
 * as py-fsrs 6.3.4. Mistakes are reviewed in sessions days apart, so there are no minute-level learning
 * or relearning steps (short-term off gives a one-day floor), retention defaults to 0.85 and fuzzing is
 * off so a schedule can be replayed exactly from review_logs.
 */
export const FSRS_DEFAULTS = { desiredRetention: 0.85, maximumIntervalDays: 365 } as const;

const schedulers = new Map<number, FSRS>();
export function scheduler(desiredRetention: number = FSRS_DEFAULTS.desiredRetention): FSRS {
  const r = Math.round(Math.min(0.95, Math.max(0.8, desiredRetention)) * 100) / 100;
  let s = schedulers.get(r);
  if (!s) {
    s = fsrs(
      generatorParameters({
        request_retention: r,
        enable_short_term: false,
        enable_fuzz: false,
        maximum_interval: FSRS_DEFAULTS.maximumIntervalDays,
      }),
    );
    schedulers.set(r, s);
  }
  return s;
}

export type Evidence = {
  recurred_spontaneously: boolean; // made the same error in free talk (or failed a retry or drill)
  correct_after_hint: boolean; // retry succeeded after a correction
  correct_in_drill: boolean; // drill correct first time
  correct_spontaneous_use: boolean; // used the structure right unprompted (rubric pattern check)
};

export const noEvidence = (): Evidence => ({
  recurred_spontaneously: false,
  correct_after_hint: false,
  correct_in_drill: false,
  correct_spontaneous_use: false,
});

/** The rating a session's evidence earns, checked in this order; null means not practised, no review. */
export function ratingFor(e: Evidence): Grade | null {
  if (e.recurred_spontaneously) return Rating.Again;
  if (e.correct_after_hint) return Rating.Hard;
  if (e.correct_in_drill) return Rating.Good;
  if (e.correct_spontaneous_use) return Rating.Easy;
  return null;
}

/** A card as stored in review_cards.card: ISO dates, so it round-trips through jsonb. */
export interface StoredCard {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  learning_steps: number;
  state: number;
  last_review: string | null;
}

export const toStored = (c: Card): StoredCard => ({
  due: c.due.toISOString(),
  stability: c.stability,
  difficulty: c.difficulty,
  elapsed_days: c.elapsed_days,
  scheduled_days: c.scheduled_days,
  reps: c.reps,
  lapses: c.lapses,
  learning_steps: c.learning_steps,
  state: c.state,
  last_review: c.last_review ? c.last_review.toISOString() : null,
});

export const fromStored = (s: StoredCard): Card => ({
  due: new Date(s.due),
  stability: s.stability,
  difficulty: s.difficulty,
  elapsed_days: s.elapsed_days,
  scheduled_days: s.scheduled_days,
  reps: s.reps,
  lapses: s.lapses,
  learning_steps: s.learning_steps ?? 0,
  state: s.state as State,
  last_review: s.last_review ? new Date(s.last_review) : undefined,
});

export const newCard = (now: Date): StoredCard => toStored(createEmptyCard(now));

export type MistakeStatus = "open" | "practising" | "fixed";

export interface ReviewOutcome {
  card: StoredCard;
  goodStreak: number;
  status: MistakeStatus;
}

/**
 * Review one card. A mistake becomes fixed after three consecutive Good or Easy ratings with stability of
 * at least 21 days, and goes back to practising on any Again (the blueprint's rule, kept with FSRS).
 */
export function review(
  stored: StoredCard,
  rating: Grade,
  now: Date,
  goodStreak: number,
  status: MistakeStatus,
  desiredRetention?: number,
): ReviewOutcome {
  const next = scheduler(desiredRetention).next(fromStored(stored), now, rating).card;
  const streak = rating === Rating.Good || rating === Rating.Easy ? goodStreak + 1 : 0;
  let nextStatus: MistakeStatus = status === "open" ? "practising" : status;
  if (rating === Rating.Again) nextStatus = "practising";
  else if (streak >= 3 && next.stability >= 21) nextStatus = "fixed";
  return { card: toStored(next), goodStreak: streak, status: nextStatus };
}

/** Chance the learner still gets it right now (0 to 1); a new card counts as 0, the most in need. */
export function retrievability(stored: StoredCard, now: Date): number {
  if (stored.state === State.New) return 0;
  return scheduler().get_retrievability(fromStored(stored), now, false);
}

export { Rating };
