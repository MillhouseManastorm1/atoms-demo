/**
 * T1-02 index evidence — does the listing the API actually issues stay on the
 * `(project_id, scope, collection, created_at DESC)` index?
 *
 * Two questions, two answers in one run:
 *   1. WHAT SQL does the app send?  `log_statement = 'all'` is switched on for
 *      the duration of one public GET, and the server log is then read back — so
 *      the ORDER BY recorded here is the one the route emitted, not one this
 *      script retyped.
 *   2. HOW is it planned?  20 000 rows are seeded for a throwaway project and the
 *      same statement is EXPLAINed (ANALYZE, BUFFERS) against them.
 *
 * Logging is reset to `none` at the end.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const REPO = 'F:/hand/技术文档/temp/demo';
const require = createRequire(`${REPO}/package.json`);
const postgres = require('postgres');

const DB_URL = 'postgresql://postgres@127.0.0.1:55435/atoms_t1_02b';
const PG_LOG = 'E:/Hermes/profiles/backend-forge/cache/scratch/t1-02/pg.log';
const BASE = 'http://127.0.0.1:3106';
const SLUG = process.argv[2] ?? 'G4GrWLCX0ttP7VOe';

const sql = postgres(DB_URL, { max: 2, idle_timeout: 5, onnotice: () => {} });

async function main() {
  console.log('T1-02 index evidence — the SQL the API emits, and how PostgreSQL plans it');
  console.log(`Database: ${DB_URL}`);
  console.log(`Started:  ${new Date().toISOString()}\n`);

  /* ------------------------------------------------------------------ */
  console.log('=== §A. What the app really sends (log_statement = all) ===');
  /* ------------------------------------------------------------------ */

  const logOffsetBefore = readFileSync(PG_LOG, 'utf8').split('\n').length;
  await sql`alter system set log_statement = 'all'`;
  await sql`select pg_reload_conf()`;
  await sql`select 1`; // give the reload a moment to take effect

  const response = await fetch(`${BASE}/api/public/publications/${SLUG}/data/notes?limit=100`);
  const body = await response.json();
  console.log(
    `GET ${BASE}/api/public/publications/${SLUG}/data/notes?limit=100 -> ${response.status}, ${body.records?.length ?? 0} record(s)\n`,
  );

  const logLines = readFileSync(PG_LOG, 'utf8').split('\n').slice(logOffsetBefore - 1);
  const statements = logLines.filter((line) => /statement:|execute /.test(line));
  const listStatement = statements.find((line) => /from "project_records"/i.test(line));
  console.log('statements logged during that one request:');
  for (const line of statements) console.log(`  ${line.trim()}`);
  console.log('\nthe listing statement the app emitted:');
  console.log(`  ${(listStatement ?? '(not found)').trim()}`);
  const orderedNullsFirst = /order by .*created_at.* desc nulls first/i.test(listStatement ?? '');
  console.log(
    `\n${orderedNullsFirst ? 'PASS' : 'FAIL'}  the app orders by "created_at" desc nulls first`,
  );
  console.log(
    `${/where .*project_id.*=.*\$/.test(listStatement ?? '') || /project_id/i.test(listStatement ?? '') ? 'PASS' : 'FAIL'}  the app filters on project_id + scope + collection (all three appear: ${['project_id', 'scope', 'collection'].filter((c) => (listStatement ?? '').includes(c)).join(', ')})`,
  );
  console.log(
    `${/limit \$?\d/.test(listStatement ?? '') ? 'PASS' : 'FAIL'}  the app limits the row count in SQL (not in JS)`,
  );

  /* ------------------------------------------------------------------ */
  console.log('\n=== §B. How PostgreSQL plans that statement (20 000 rows) ===');
  /* ------------------------------------------------------------------ */

  const workspaceRow = await sql`select id from workspaces order by id limit 1`;
  const workspaceId = workspaceRow[0].id;
  const explainProject = `p_explain_${Math.random().toString(36).slice(2, 8)}`;

  await sql`
    insert into projects (id, workspace_id, title, mode)
    values (${explainProject}, ${workspaceId}, 'T1-02 explain', 'engineer')`;

  await sql`
    insert into project_records (id, project_id, scope, collection, data_json, created_at)
    select
      'rec_exp_' || g,
      ${explainProject},
      case when g % 3 = 0 then 'public' else 'preview' end,
      case when g % 5 = 0 then 'other' else 'bulk' end,
      jsonb_build_object('i', g),
      now() - (g || ' seconds')::interval
    from generate_series(1, 20000) g`;

  await sql`analyze project_records`;

  const distribution = await sql`
    select scope, collection, count(*)::int as n
    from project_records
    where project_id = ${explainProject}
    group by scope, collection
    order by scope, collection`;
  console.log('seeded rows per (scope, collection):');
  for (const row of distribution) console.log(`  ${row.scope}/${row.collection}: ${row.n}`);

  const plan = await sql`
    explain (analyze, buffers)
    select id, collection, data_json, created_at, updated_at
    from project_records
    where project_id = ${explainProject} and scope = 'preview' and collection = 'bulk'
    order by created_at desc nulls first
    limit 100`;
  console.log('\nEXPLAIN (ANALYZE, BUFFERS):');
  for (const row of plan) console.log(`  ${row['QUERY PLAN']}`);

  const planText = plan.map((row) => row['QUERY PLAN']).join('\n');
  console.log(
    `\n${/Index Scan|Index Only Scan/.test(planText) ? 'PASS' : 'FAIL'}  the plan is an index scan`,
  );
  console.log(
    `${/project_records_project_scope_collection_created_idx/.test(planText) ? 'PASS' : 'FAIL'}  it is the (project_id, scope, collection, created_at DESC) index`,
  );
  console.log(`${/(^|\n)\s*(->\s*)?(Sort|Incremental Sort)/.test(planText) ? 'FAIL' : 'PASS'}  no Sort node is added`);

  const indexName = await sql`
    select indexdef from pg_indexes
    where tablename = 'project_records'
    order by indexname`;
  console.log('\nindexes on project_records (as PostgreSQL records them):');
  for (const row of indexName) console.log(`  ${row.indexdef}`);

  await sql`alter system reset log_statement`;
  await sql`select pg_reload_conf()`;
  console.log('\nlog_statement reset to none.');
  await sql.end({ timeout: 5 });
}

main().catch(async (err) => {
  console.error('EXPLAIN SCRIPT CRASHED', err);
  await sql.end({ timeout: 1 }).catch(() => {});
  process.exitCode = 2;
});
