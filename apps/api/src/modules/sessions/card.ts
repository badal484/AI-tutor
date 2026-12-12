import { one, type Queryable } from "../../db/db.js";

/** What the tutor knows about the learner at the start of a session (LLD learner card). */
export interface LearnerCard {
  name: string | null;
  goal: string | null;
  cefr: string | null;
  target_band: number | null;
  exam_date: string | null;
  first_language: string | null;
  target_variety: string;
  voice_accent: string | null;
  facts: { kind: string; text: string }[]; // learner memory (interests, goals, context)
  focus_mistakes: { key: string; example: string | null }[];
}

/** The learner-memory module supplies a richer card; this one reads the profile only. */
export interface LearnerCards {
  card(q: Queryable, userId: string): Promise<LearnerCard>;
}

export class ProfileCards implements LearnerCards {
  async card(q: Queryable, userId: string): Promise<LearnerCard> {
    const r = await one<{
      display_name: string | null;
      goal: string | null;
      cefr: string | null;
      target_band: number | null;
      exam_date: string | Date | null;
      first_language: string | null;
      target_variety: string;
      voice_accent: string | null;
    }>(
      q,
      `select u.display_name, p.goal, p.cefr, p.target_band, p.exam_date, p.first_language, u.target_variety, u.voice_accent
       from users u left join learner_profiles p on p.user_id = u.id where u.id = $1`,
      [userId],
    );
    const exam =
      r?.exam_date instanceof Date ? r.exam_date.toISOString().slice(0, 10) : (r?.exam_date ?? null);
    return {
      name: r?.display_name ?? null,
      goal: r?.goal ?? null,
      cefr: r?.cefr ?? null,
      target_band: r?.target_band === null || r?.target_band === undefined ? null : Number(r.target_band),
      exam_date: exam,
      first_language: r?.first_language ?? null,
      target_variety: r?.target_variety ?? "international",
      voice_accent: r?.voice_accent ?? null,
      facts: [],
      focus_mistakes: [],
    };
  }
}
