import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";
import { PgDb } from "./pg.js";
import { PgliteDb } from "./pglite.js";

export const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../migrations");

/** Any fixed number: every process that migrates takes the same transaction-level lock. */
const MIGRATION_LOCK = 72_741_001;

/**
 * Apply every migrations/NNNN_name.sql not yet recorded in schema_migrations, in name order, each in
 * its own transaction. CI runs this against a fresh database on every push; staging then prod in deploys.
 * Two processes starting at once (the API and the worker) take turns on an advisory lock: the second
 * one's copy of a migration the first just applied fails on its schema_migrations row and rolls back
 * whole, and it carries on once it sees the row.
 */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set(
    (await db.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
  );
  const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(join(dir, f), "utf8");
    try {
      await db.exec(
        `begin;\nselect pg_advisory_xact_lock(${MIGRATION_LOCK});\n${sql}\n;insert into schema_migrations (name) values ('${f}');\ncommit;`,
      );
    } catch (err) {
      await db.exec("rollback").catch(() => undefined);
      const other = await db.query("select 1 from schema_migrations where name = $1", [f]);
      if (other.rows.length > 0) continue; // another process applied it while this one waited
      throw err;
    }
    applied.push(f);
  }
  return applied;
}

/** Open the database DATABASE_URL names: postgres://… for Postgres, pglite://memory or pglite://<dir>. */
export async function openDb(url: string | undefined, poolMax = 10): Promise<Db> {
  if (!url) throw new Error("DATABASE_URL is not set");
  if (url.startsWith("pglite://")) {
    const where = url.slice("pglite://".length);
    return PgliteDb.open(where === "memory" || where === "" ? undefined : where);
  }
  return new PgDb(url, poolMax);
}
