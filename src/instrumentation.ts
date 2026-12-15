import { autoMigrateEnabled } from '@/lib/env';

/**
 * Next.js instrumentation hook: runs once per server process.
 * M0 applies the Drizzle migration so `docker compose up` produces the four
 * §3.1 tables without a manual step (AUTO_MIGRATE=1 in .env).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (!autoMigrateEnabled()) return;

  try {
    const { runMigrations } = await import('@/lib/db/migrate');
    const folder = await runMigrations();
    console.log(`[atoms] drizzle migrations applied from ${folder}`);
  } catch (err) {
    // Never hide the failure: /api/health reports db.ok=false as well.
    console.error('[atoms] drizzle migration failed:', err);
  }
}
