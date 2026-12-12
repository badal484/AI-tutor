import pg from "pg";
import type { Db, Queryable, QueryResult } from "./db.js";

// timestamptz comes back as Date by default; keep it, but return int8 (counts, sums) as numbers.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

/**
 * node-postgres pool. On Supabase, point DATABASE_URL at the pooler in transaction mode (LLD
 * deployment topology); prepared statements are not used, so transaction pooling is safe.
 */
export class PgDb implements Db {
  private readonly pool: pg.Pool;

  constructor(url: string, max = 10) {
    this.pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000 });
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const r = await this.pool.query(sql, params);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const q: Queryable = {
      query: async <R>(sql: string, params: unknown[] = []) => {
        const r = await client.query(sql, params);
        return { rows: r.rows as R[], rowCount: r.rowCount ?? 0 };
      },
    };
    try {
      await client.query("begin");
      const out = await fn(q);
      await client.query("commit");
      return out;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async exec(sql: string): Promise<void> {
    // One connection for the whole script, rolled back on error, so a failed migration never hands
    // the pool a connection still inside an aborted transaction.
    const client = await this.pool.connect();
    try {
      await client.query(sql);
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
