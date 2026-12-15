import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Database = PostgresJsDatabase<typeof schema>;

type Sql = ReturnType<typeof postgres>;

let sqlClient: Sql | undefined;
let dbClient: Database | undefined;

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url || url.length === 0) {
    throw new Error('DATABASE_URL is not set');
  }
  return url;
}

/** Lazily created singleton postgres.js connection pool. */
export function getSql(): Sql {
  if (!sqlClient) {
    sqlClient = postgres(requireDatabaseUrl(), {
      max: 5,
      idle_timeout: 20,
      connect_timeout: 10,
      onnotice: () => {},
    });
  }
  return sqlClient;
}

/** Lazily created singleton Drizzle client bound to the §3.1 schema. */
export function getDb(): Database {
  if (!dbClient) {
    dbClient = drizzle(getSql(), { schema });
  }
  return dbClient;
}

export async function closeDb(): Promise<void> {
  if (sqlClient) {
    await sqlClient.end({ timeout: 5 });
    sqlClient = undefined;
    dbClient = undefined;
  }
}
