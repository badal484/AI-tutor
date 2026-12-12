import { v5 } from "uuid";
import type { Db, Queryable } from "../../db/db.js";
import { LESSONS, QUESTION_BANK, type Bank } from "./bank.js";
import { MISTAKE_TAXONOMY } from "./taxonomy.js";

const NS = "7b7f6a2e-3c1d-4f3e-9a51-2a6d1c0e8f41";
/** Stable ids from codes, so seeding twice (or on two machines) gives the same rows. */
export const contentId = (code: string): string => v5(code, NS);

export async function seedContent(db: Db): Promise<{ questions: number; lessons: number; mistakes: number }> {
  await db.tx(async (q) => {
    for (const it of QUESTION_BANK) {
      await q.query(
        `insert into questions (id, bank, topic, text, cue_card, difficulty, skills) values ($1,$2,$3,$4,$5::jsonb,$6,$7)
         on conflict (id) do update set bank = excluded.bank, topic = excluded.topic, text = excluded.text,
           cue_card = excluded.cue_card, difficulty = excluded.difficulty, skills = excluded.skills,
           version = case when questions.text is distinct from excluded.text then questions.version + 1 else questions.version end`,
        [
          contentId(it.code),
          it.bank,
          it.topic,
          it.text,
          JSON.stringify(it.cue ?? null),
          it.difficulty,
          it.skills,
        ],
      );
    }
    for (const l of LESSONS) {
      await q.query(
        `insert into lessons (id, code, mode, title, level, skills) values ($1,$2,$3,$4,$5,$6)
         on conflict (code) do update set title = excluded.title, mode = excluded.mode, skills = excluded.skills`,
        [contentId(`lesson:${l.code}`), l.code, l.mode, l.title, l.level, [...l.skills]],
      );
    }
    for (const t of MISTAKE_TAXONOMY) {
      await q.query(
        `insert into mistake_taxonomy (key, category, description, example, skill) values ($1,$2,$3,$4,$5)
         on conflict (key) do update set category = excluded.category, description = excluded.description,
           example = excluded.example, skill = excluded.skill, active = true`,
        [t.key, t.category, t.description, t.example === "-" ? null : t.example, t.skill],
      );
    }
    // The Free plan: the entitlements view falls back to it for anyone without a subscription.
    await q.query(
      `insert into plans (id, code, name, region, price_minor, currency, interval, voice_minutes, mock_tests, features)
       values ($1, 'free', 'Free', 'global', 0, 'USD', 'none', 10, 1, '{"reports": true}'::jsonb)
       on conflict (code) do nothing`,
      [contentId("plan:free")],
    );
  });
  return { questions: QUESTION_BANK.length, lessons: LESSONS.length, mistakes: MISTAKE_TAXONOMY.length };
}

export interface QuestionRow {
  id: string;
  bank: Bank;
  topic: string;
  text: string;
  cue_card: string[] | null;
  difficulty: number;
  skills: string[];
}

export async function questionsIn(q: Queryable, banks: Bank[]): Promise<QuestionRow[]> {
  const { rows } = await q.query<QuestionRow>(
    "select id, bank, topic, text, cue_card, difficulty, skills from questions where status = 'active' and bank = any($1) order by bank, topic, id",
    [banks],
  );
  return rows;
}
