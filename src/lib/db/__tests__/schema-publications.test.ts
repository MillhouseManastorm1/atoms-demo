import { getTableName } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { publications, versions } from '../schema';

/**
 * S15-04 — the publish schema contract, pinned without a database.
 *
 * The behavioural proof (cross-project live_version_id rejected by PostgreSQL
 * itself) lives in docs/evidence/s15-04-fk.log, produced against a real PG 18.7.
 * These assertions keep the drizzle declaration from drifting away from that
 * proven DDL between migrations.
 */

function uniqueConstraint(table: Parameters<typeof getTableConfig>[0], name: string) {
  const cfg = getTableConfig(table);
  return cfg.uniqueConstraints.find((u) => u.name === name);
}

describe('S15-04 publications schema', () => {
  it('versions keeps the unique(project_id, id) pair the live pointer targets', () => {
    const byId = uniqueConstraint(versions, 'versions_project_id_id_key');
    expect(byId?.columns.map((c) => c.name)).toEqual(['project_id', 'id']);
    // The pre-existing version-number uniqueness is untouched.
    expect(uniqueConstraint(versions, 'versions_project_id_number_key')?.columns.map((c) => c.name)).toEqual([
      'project_id',
      'number',
    ]);
  });

  it('publications carries exactly the contract columns', () => {
    const cfg = getTableConfig(publications);
    expect(cfg.columns.map((c) => c.name)).toEqual([
      'project_id',
      'slug',
      'live_version_id',
      'title',
      'is_active',
      'published_at',
      'updated_at',
      'unpublished_at',
    ]);
    // project_id UNIQUE — it is the primary key, i.e. unique by construction.
    expect(cfg.columns.find((c) => c.name === 'project_id')?.primary).toBe(true);
    // is_active defaults to true.
    expect(cfg.columns.find((c) => c.name === 'is_active')?.hasDefault).toBe(true);
  });

  it('pins the composite foreign key (project_id, live_version_id) -> versions(project_id, id) ON DELETE RESTRICT', () => {
    const cfg = getTableConfig(publications);
    // drizzle does not expose the DDL constraint name on the builder object, so the
    // FK is located by its shape; the emitted name lives in the migration SQL.
    const fk = cfg.foreignKeys.find((f) => {
      const ref = f.reference();
      return (
        ref.columns.map((c) => c.name).join(',') === 'project_id,live_version_id' &&
        getTableName(ref.foreignTable) === 'versions' &&
        ref.foreignColumns.map((c) => c.name).join(',') === 'project_id,id'
      );
    });
    expect(fk).toBeDefined();
    expect(fk!.reference().columns.map((c) => c.name)).toEqual(['project_id', 'live_version_id']);
    expect(getTableName(fk!.reference().foreignTable)).toBe('versions');
    expect(fk!.reference().foreignColumns.map((c) => c.name)).toEqual(['project_id', 'id']);
    expect(fk!.onDelete).toBe('restrict');
  });

  it('guards the 16-character slug in the database, not only in app code', () => {
    const cfg = getTableConfig(publications);
    const check = cfg.checks.find((c) => c.name === 'publications_slug_length_check');
    expect(check?.value).toBeDefined();
    // Column-level .unique() -> isUnique with the DDL constraint name; the plain
    // uniqueness is what lets a soft-deleted slug be reused later.
    const slug = cfg.columns.find((c) => c.name === 'slug');
    expect(slug?.isUnique).toBe(true);
    expect(slug?.uniqueName).toBe('publications_slug_unique');
  });
});
