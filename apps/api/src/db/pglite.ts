import { PGlite } from "@electric-sql/pglite";
import type { Db, Queryable, QueryResult } from "./db.js";

const toNumber = (v: unknown): unknown => (typeof v === "bigint" ? Number(v) : v);

/**
 * Postgres in WebAssembly, in process. Used by the test suite and for running the API locally with
 * no database server (DATABASE_URL=pglite://memory or pglite://./data/pg). It is a single connection,
 * so transactions are serialised; that is fine for tests and local use, never for production.
 */
export class PgliteDb implements Db {
  private constructor(private readonly pg: PGlite) {}

  static async open(dataDir?: string): Promise<PgliteDb> {
    const pg = dataDir ? new PGlite(dataDir) : new PGlite();
    await pg.waitReady;
    return new PgliteDb(pg);
  }

  private wrap(q: { query: PGlite["query"] }): Queryable {
    return {
      query: async <T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> => {
        const r = await q.query<Record<string, unknown>>(sql, params);
        const rows = r.rows.map((row) => {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(row)) out[k] = toNumber(v);
          return out;
        });
        // PGlite reports affectedRows 0 for SELECT; node-postgres counts the rows, so match it.
        return { rows: rows as T[], rowCount: r.affectedRows || rows.length };
      },
    };
  }

  query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.wrap(this.pg).query<T>(sql, params);
  }

  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return this.pg.transaction((t) => fn(this.wrap(t)));
  }

  async exec(sql: string): Promise<void> {
    await this.pg.exec(sql);
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}
