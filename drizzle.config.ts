import { defineConfig } from 'drizzle-kit';

/**
 * Used by `npm run db:generate` (emit SQL into ./drizzle) and
 * `npm run db:migrate` (apply them to DATABASE_URL).
 */
export default defineConfig({
  schema: './src/lib/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true,
  verbose: true,
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      'postgresql://atoms:atoms_change_me@localhost:5432/atoms_demo',
  },
});
