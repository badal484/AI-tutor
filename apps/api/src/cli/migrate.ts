import { loadEnv } from "../config/env.js";
import { migrate, MIGRATIONS_DIR, openDb } from "../db/migrate.js";
import { seedContent } from "../modules/content/repo.js";

/** npm run migrate: apply pending migrations and upsert the launch content (questions, lessons, Free plan). */
const env = loadEnv();
const db = await openDb(env.DATABASE_URL, 2);
try {
  const applied = await migrate(db, MIGRATIONS_DIR);
  const seeded = await seedContent(db);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "schema up to date");
  console.log(`content: ${seeded.questions} questions, ${seeded.lessons} lessons`);
} finally {
  await db.close();
}
