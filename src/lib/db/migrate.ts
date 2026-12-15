import path from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { getDb } from './client';

/**
 * Runs every pending SQL file from the generated `drizzle/` folder.
 * In the container the folder is copied to MIGRATIONS_DIR (/app/drizzle) and
 * applied once at boot through src/instrumentation.ts when AUTO_MIGRATE=1.
 */
export async function runMigrations(): Promise<string> {
  const folder = process.env.MIGRATIONS_DIR ?? path.join(process.cwd(), 'drizzle');
  await migrate(getDb(), { migrationsFolder: folder });
  return folder;
}
