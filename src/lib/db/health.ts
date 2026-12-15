import { getSql } from './client';

export type DbHealth = {
  ok: boolean;
  latencyMs: number;
  /** Number of tables in the public schema — proves the §3.1 migration ran. */
  tables: number | null;
  error: string | null;
};

/**
 * Real PostgreSQL round-trip used by GET /api/health.
 * Never throws: a down database is reported, not crashed on.
 */
export async function checkDb(): Promise<DbHealth> {
  const startedAt = Date.now();
  try {
    const sql = getSql();
    await sql`select 1 as ok`;
    const rows = await sql<{ n: number }[]>`
      select count(*)::int as n
      from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
    `;
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      tables: rows[0]?.n ?? 0,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      tables: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
