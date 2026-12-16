import { getTableName } from 'drizzle-orm';
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { projectRecords, projects } from '../schema';

/**
 * T1-01 — the `project_records` schema contract, pinned without a database.
 *
 * The behavioural proof (illegal `scope` / `collection` rejected by PostgreSQL
 * itself, `ON DELETE CASCADE` wiping a project's records, the composite index
 * being used for the newest-first listing) lives in
 * docs/evidence/tier1-01-checks.log, produced against a real PostgreSQL 18.7.
 * These assertions keep the drizzle declaration from drifting away from the DDL
 * that evidence proves, so a future edit cannot quietly weaken §T1-D3, §T1-D5 or
 * §T1-D7 between migrations.
 */

const dialect = new PgDialect();

function checkSql(name: string): string {
  const found = getTableConfig(projectRecords).checks.find((c) => c.name === name);
  expect(found, `check constraint ${name} is missing`).toBeDefined();
  return dialect.sqlToQuery(found!.value).sql;
}

describe('T1-01 project_records schema', () => {
  it('is the sixth table and keeps the frozen column contract in order', () => {
    const cfg = getTableConfig(projectRecords);
    expect(getTableName(projectRecords)).toBe('project_records');
    expect(cfg.columns.map((c) => c.name)).toEqual([
      'id',
      'project_id',
      'scope',
      'collection',
      'data_json',
      'created_at',
      'updated_at',
    ]);
    // id TEXT PRIMARY KEY
    expect(cfg.columns.find((c) => c.name === 'id')?.primary).toBe(true);
    expect(cfg.columns.find((c) => c.name === 'id')?.getSQLType()).toBe('text');
    // every other column is NOT NULL
    for (const name of ['project_id', 'scope', 'collection', 'data_json']) {
      expect(cfg.columns.find((c) => c.name === name)?.notNull, `${name} must be NOT NULL`).toBe(true);
    }
    // data_json JSONB NOT NULL, no default (the caller always supplies it)
    const dataJson = cfg.columns.find((c) => c.name === 'data_json');
    expect(dataJson?.getSQLType()).toBe('jsonb');
    expect(dataJson?.hasDefault).toBe(false);
    // created_at / updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    for (const name of ['created_at', 'updated_at']) {
      const col = cfg.columns.find((c) => c.name === name);
      expect(col?.getSQLType()).toBe('timestamp with time zone');
      expect(col?.notNull).toBe(true);
      expect(col?.hasDefault, `${name} must default so inserts need no timestamp`).toBe(true);
    }
  });

  it('§T1-D7: project_id references projects(id) ON DELETE CASCADE', () => {
    const cfg = getTableConfig(projectRecords);
    expect(cfg.foreignKeys).toHaveLength(1);
    const fk = cfg.foreignKeys[0];
    const ref = fk.reference();
    expect(ref.columns.map((c) => c.name)).toEqual(['project_id']);
    expect(getTableName(ref.foreignTable)).toBe(getTableName(projects));
    expect(getTableName(ref.foreignTable)).toBe('projects');
    expect(ref.foreignColumns.map((c) => c.name)).toEqual(['id']);
    expect(fk.onDelete).toBe('cascade');
  });

  it('§T1-D3: scope is pinned to preview/public in the database, not in app code', () => {
    const cfg = getTableConfig(projectRecords);
    // Exactly two table-level checks, both named, both present in the DDL.
    expect(cfg.checks.map((c) => c.name).sort()).toEqual([
      'project_records_collection_check',
      'project_records_scope_check',
    ]);
    const scopeSql = checkSql('project_records_scope_check');
    expect(scopeSql).toContain('"scope"');
    expect(scopeSql).toContain("'preview'");
    expect(scopeSql).toContain("'public'");
    // A third value must not be expressible: no other literal appears.
    expect(scopeSql.match(/'[a-z]+'/g)).toEqual(["'preview'", "'public'"]);
  });

  it('§T1-D5: collection is pinned to /^[a-z0-9_-]{1,40}$/ in the database', () => {
    const collSql = checkSql('project_records_collection_check');
    expect(collSql).toContain('"collection"');
    expect(collSql).toContain('~');
    // Anchored, restricted character class, bounded 1..40 — the frozen regex.
    expect(collSql).toContain('^[a-z0-9_-]{1,40}$');
    // No widening: uppercase, dot, slash and whitespace never appear in the class.
    expect(collSql).not.toMatch(/\[[^\]]*A-Z/);
    expect(collSql).not.toMatch(/\[[^\]]*[./\s]/);
  });

  it('§T1-D4: the composite index is (project_id, scope, collection, created_at DESC)', () => {
    const cfg = getTableConfig(projectRecords);
    expect(cfg.indexes).toHaveLength(1);
    const idx = cfg.indexes[0];
    expect(idx.config.name).toBe('project_records_project_scope_collection_created_idx');
    const cols = idx.config.columns as Array<{
      name?: string;
      indexConfig?: { order?: string; nulls?: string };
    }>;
    expect(cols.map((c) => c.name)).toEqual(['project_id', 'scope', 'collection', 'created_at']);
    // Newest-first inside a collection: the created_at key must sort descending.
    expect(cols[3].indexConfig?.order).toBe('desc');
    // …and NULLS FIRST, because bare `DESC` in PostgreSQL means NULLS FIRST and
    // NULLS LAST would force the planner to add a Sort node on top of the scan.
    expect(cols[3].indexConfig?.nulls).toBe('first');
    // The leading keys inherit the defaults: asc, and PostgreSQL's ASC default NULLS LAST.
    expect(cols[0].indexConfig?.order).toBe('asc');
    expect(cols[0].indexConfig?.nulls).toBe('last');
  });
});
