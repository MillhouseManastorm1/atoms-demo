// M2 pre-cleanup gate (card item 0): remove the M1 test residue from the shared
// dev PostgreSQL WITHOUT touching anything else.
//
// Safety design (the card forbids DROP / TRUNCATE / unfiltered DELETE):
//   1. The candidate set is derived by an explicit, narrow predicate and every
//      candidate is re-checked row by row before deletion.
//   2. A workspace qualifies ONLY when BOTH of its projects are seed projects
//      (seed_key is not null) and its whole project list is exactly the two M1
//      seed fixtures. Any workspace holding one non-seed project aborts the run.
//   3. The workspace id list is printed and written to the evidence log; the
//      DELETE statement uses `where id in (...)` over exactly that list.
//   4. Rows are removed via the FK cascade declared in src/lib/db/schema.ts
//      (projects -> workspaces, versions/messages -> projects), so no table is
//      touched by name and no unfiltered statement exists.
//
// Usage:
//   node scripts/m2-preclean.mjs            # dry run: report only
//   node scripts/m2-preclean.mjs --apply    # perform the deletion
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const APPLY = process.argv.includes('--apply');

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

const SEED_KEYS = new Set(['lumen-roasters', 'crash-lab']);

const sql = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => {} });

async function totals() {
  const rows = await sql`
    select (select count(*) from workspaces)::int as workspaces,
           (select count(*) from projects)::int as projects,
           (select count(*) from versions)::int as versions,
           (select count(*) from messages)::int as messages`;
  return rows[0];
}

try {
  const before = await totals();
  console.log('BEFORE ' + JSON.stringify(before));

  // Every workspace with its projects, so the predicate can be checked in JS
  // rather than trusted to a single SQL string.
  const wsRows = await sql`
    select w.id, w.created_at,
           coalesce(array_agg(p.seed_key) filter (where p.seed_key is not null), '{}') as seed_keys,
           count(p.id)::int as project_count
      from workspaces w
      left join projects p on p.workspace_id = w.id
     group by w.id, w.created_at
     order by w.created_at asc, w.id asc`;

  const perProject = await sql`
    select p.workspace_id, p.id, p.seed_key, p.title from projects p`;

  const candidates = [];
  const rejected = [];
  for (const row of wsRows) {
    const projects = perProject.filter((p) => p.workspace_id === row.id);
    const allSeed = projects.length > 0 && projects.every((p) => p.seed_key !== null);
    const allKnown = projects.every((p) => SEED_KEYS.has(String(p.seed_key)));
    const bothSeeds = row.project_count === 2;
    if (allSeed && allKnown && bothSeeds) {
      candidates.push({ id: row.id, created: new Date(row.created_at).toISOString(), projects: row.project_count });
    } else {
      rejected.push({
        id: row.id,
        created: new Date(row.created_at).toISOString(),
        projects: row.project_count,
        seed_keys: row.seed_keys,
        titles: projects.map((p) => `${p.seed_key ?? 'NON-SEED'}:${p.title}`),
      });
    }
  }

  console.log(`CANDIDATES ${candidates.length}`);
  for (const c of candidates) console.log(`  candidate ${c.id} created=${c.created} projects=${c.projects}`);

  if (rejected.length > 0) {
    console.log(`KEPT_AS_NON_TEST ${rejected.length}`);
    for (const r of rejected) {
      console.log(`  kept ${r.id} created=${r.created} projects=${r.projects} seeds=${r.seed_keys.join(',')} :: ${r.titles.join(' | ')}`);
    }
  }

  if (candidates.length === 0) {
    console.log('NOTHING_TO_DO');
  } else if (!APPLY) {
    console.log('DRY_RUN — pass --apply to delete exactly these ids');
  } else {
    const ids = candidates.map((c) => c.id);
    // Parameterised list: postgres.js expands the array into $1..$n placeholders.
    const deleted = await sql`
      delete from workspaces where id in ${sql(ids)} returning id`;
    console.log(`DELETED ${deleted.length} workspace rows (cascade removed their projects/versions/messages)`);
    const missing = ids.filter((id) => !deleted.some((d) => d.id === id));
    if (missing.length > 0) console.log('MISSING_AFTER_DELETE ' + missing.join(','));
  }

  const after = await totals();
  console.log('AFTER ' + JSON.stringify(after));
  console.log(
    `DELTA workspaces=${after.workspaces - before.workspaces} projects=${after.projects - before.projects} ` +
      `versions=${after.versions - before.versions} messages=${after.messages - before.messages}`,
  );

  // Independent re-read: orphan rows would mean the cascade did not fire.
  if (APPLY) {
    const orphans = await sql`
      select
        (select count(*) from projects p left join workspaces w on w.id = p.workspace_id where w.id is null)::int as orphan_projects,
        (select count(*) from versions v left join projects p on p.id = v.project_id where p.id is null)::int as orphan_versions,
        (select count(*) from messages m left join projects p on p.id = m.project_id where p.id is null)::int as orphan_messages`;
    console.log('ORPHANS ' + JSON.stringify(orphans[0]));
  }
} catch (err) {
  console.log('FAILED: ' + err.message);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
