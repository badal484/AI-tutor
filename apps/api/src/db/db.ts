/**
 * The one database interface every module uses. Two drivers implement it: node-postgres for Supabase
 * and real Postgres, and PGlite (Postgres compiled to WebAssembly) for tests and keyless local runs.
 * Modules write plain SQL with $1 parameters; nothing depends on the driver.
 */
export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Db extends Queryable {
  /** Run fn in one transaction; a throw rolls it back. Nested calls reuse the outer transaction. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Run a script of several statements (migrations only). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** First row or null. */
export async function one<T>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await q.query<T>(sql, params);
  return r.rows[0] ?? null;
}

/** First row, or throw: for statements that always return a row (insert ... returning). */
export async function must<T>(q: Queryable, sql: string, params: unknown[] = []): Promise<T> {
  const row = await one<T>(q, sql, params);
  if (!row) throw new Error(`query returned no row: ${sql.slice(0, 80)}`);
  return row;
}

/** jsonb parameters: node-postgres and PGlite both take a JSON string cast with ::jsonb. */
export const json = (v: unknown): string => JSON.stringify(v ?? null);
