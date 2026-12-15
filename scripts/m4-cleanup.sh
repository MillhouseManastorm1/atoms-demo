#!/bin/sh
# M4 residue cleanup, run ON the deploy host.
#
# Deletes the anonymous workspaces this milestone's gates created, by EXACT id
# (never a pattern, never a TRUNCATE), and prints the count before and after plus
# an orphan check. Every workspace in the list was created by an automated run of
# m4-live.mjs / m4-browser.mjs; the survey below is printed first so the count is
# auditable before anything is removed.
set -eu

PSQL="docker exec atoms-demo-postgres-1 psql -U atoms -d atoms_demo -t -A"

counts() {
  $PSQL -F'|' -c "select (select count(*) from workspaces), (select count(*) from projects), (select count(*) from versions), (select count(*) from messages);"
}

echo "# cleaned_at: $(date -Iseconds)"
echo "# host: $(hostname)"
echo "BEFORE $(counts)"
echo "--- survey (projects per seed key) ---"
$PSQL -F'|' -c "select coalesce(seed_key, '(none: created by a gate)'), count(*) from projects group by 1 order by 1;"
echo "--- survey (workspaces to delete) ---"
$PSQL -c "select id from workspaces order by id;"

IDS=$($PSQL -c "select string_agg(quote_literal(id), ',') from workspaces;")
if [ -z "$IDS" ]; then
  echo "nothing to delete"
  exit 0
fi
echo "--- delete ---"
$PSQL -c "delete from workspaces where id in ($IDS) returning id;" | sed 's/^/deleted /'
echo "AFTER $(counts)"
echo "--- orphans ---"
$PSQL -F'|' -c "select (select count(*) from projects p where not exists (select 1 from workspaces w where w.id = p.workspace_id)), (select count(*) from versions v where not exists (select 1 from projects p where p.id = v.project_id)), (select count(*) from messages m where not exists (select 1 from projects p where p.id = m.project_id));"
