// Proves the SSH tunnel reaches the deployed PostgreSQL (no secrets printed).
// Reads demo/.env directly so the credential never appears on a command line.
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const envText = readFileSync(new URL('../.env', import.meta.url), 'utf8');
const url = envText
  .split(/\r?\n/)
  .find((line) => line.startsWith('DATABASE_URL='))
  ?.slice('DATABASE_URL='.length)
  .trim();

if (!url) {
  console.log('DATABASE_URL missing');
  process.exit(1);
}

const sql = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => {} });
try {
  const rows = await sql`select current_user as "user", current_database() as db,
    (select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE')::int as tables,
    (select count(*) from workspaces)::int as workspaces,
    (select count(*) from projects)::int as projects,
    (select count(*) from versions)::int as versions`;
  console.log(JSON.stringify(rows[0]));
} catch (err) {
  console.log('CONNECT_FAILED: ' + err.message);
} finally {
  await sql.end({ timeout: 5 });
}
