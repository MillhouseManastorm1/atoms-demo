// Read-only inventory of workspaces/projects/versions for the M2 pre-cleanup gate.
// Reads demo/.env directly so the credential never appears on a command line.
// Prints one line per workspace plus per-project rows; never prints secrets.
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

const asJson = process.argv.includes('--json');

try {
  const ws = await sql`
    select w.id,
           w.created_at,
           (select count(*) from projects p where p.workspace_id = w.id)::int as projects,
           (select count(*) from messages m
              join projects p on p.id = m.project_id
             where p.workspace_id = w.id)::int as messages,
           (select count(*) from versions v
              join projects p on p.id = v.project_id
             where p.workspace_id = w.id)::int as versions
      from workspaces w
     order by w.created_at asc, w.id asc`;

  const proj = await sql`
    select p.workspace_id, p.id, p.title, p.seed_key, p.mode, p.created_at,
           (select count(*) from versions v where v.project_id = p.id)::int as versions
      from projects p
     order by p.workspace_id asc, p.created_at asc`;

  const totals = await sql`
    select (select count(*) from workspaces)::int as workspaces,
           (select count(*) from projects)::int as projects,
           (select count(*) from versions)::int as versions,
           (select count(*) from messages)::int as messages`;

  if (asJson) {
    console.log(JSON.stringify({ totals: totals[0], workspaces: ws, projects: proj }, null, 2));
  } else {
    console.log('TOTALS ' + JSON.stringify(totals[0]));
    for (const row of ws) {
      const created = new Date(row.created_at).toISOString();
      const titles = proj
        .filter((p) => p.workspace_id === row.id)
        .map((p) => `${p.seed_key ?? '-'}:${p.title}`)
        .join(' | ');
      console.log(
        `WS ${row.id} created=${created} projects=${row.projects} versions=${row.versions} messages=${row.messages} :: ${titles}`,
      );
    }
  }
} catch (err) {
  console.log('QUERY_FAILED: ' + err.message);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
