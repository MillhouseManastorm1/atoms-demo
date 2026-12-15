import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * M3 gate — the version chain against a REAL PostgreSQL.
 *
 * Restore and Remix are decided by SQL semantics (row lock, `MAX(number)+1`,
 * append-only inserts, FK cascade), so a mocked database would prove nothing
 * here. The suite runs only when `TEST_DATABASE_URL` points at a throwaway
 * database:
 *
 *   TEST_DATABASE_URL=postgresql://…  npx vitest run
 *
 * Everything it creates lives under one workspace id minted in `beforeAll`, and
 * `afterAll` removes exactly that id (the schema's FK cascade takes the projects,
 * versions and messages with it). No `DROP`, no `TRUNCATE`, no unfiltered delete.
 */

const TEST_URL = process.env.TEST_DATABASE_URL?.trim();
if (TEST_URL) process.env.DATABASE_URL = TEST_URL;

const describeDb = TEST_URL ? describe : describe.skip;

type ProjectsApi = typeof import('@/lib/db/projects');
type SchemaModule = typeof import('@/lib/db/schema');
type ClientModule = typeof import('@/lib/db/client');

describeDb('version chain — append-only restore + remix isolation (M3)', () => {
  const workspaceId = `w_it_${randomUUID()}`;
  let api: ProjectsApi;
  let schema: SchemaModule;
  let client: ClientModule;
  let projectId = '';
  let v1Id = '';
  let v2Id = '';
  let v1Files: Record<string, string> = {};
  let v2Files: Record<string, string> = {};

  beforeAll(async () => {
    api = await import('@/lib/db/projects');
    schema = await import('@/lib/db/schema');
    client = await import('@/lib/db/client');

    await client
      .getDb()
      .insert(schema.workspaces)
      .values({ id: workspaceId, tokenHash: randomUUID().replace(/-/g, '') });

    const created = await api.createProject(workspaceId, { title: 'IT chain', mode: 'engineer' });
    projectId = created.project.id;
    v1Id = created.versions[0]?.id ?? '';
    v1Files = created.files;

    const edited = {
      ...v1Files,
      'index.html': `${v1Files['index.html'] ?? ''}\n<!-- edited once -->\n`,
    };
    const saved = await api.saveManualVersion(workspaceId, projectId, {
      files: edited,
      label: 'edited once',
    });
    v2Id = saved.version.id;
    v2Files = edited;
  });

  afterAll(async () => {
    if (!TEST_URL) return;
    try {
      // Exact id only; the FK cascade removes projects -> versions -> messages.
      await client.getDb().delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
    } finally {
      await client.closeDb();
    }
  });

  it('restore appends N+1 with source "restore" and copies the snapshot', async () => {
    const before = await api.getProjectDetail(workspaceId, projectId);
    expect(before.versions.map((version) => version.number)).toEqual([1, 2]);

    const restored = await api.restoreVersion(workspaceId, projectId, v1Id);

    expect(restored.version.number).toBe(3);
    expect(restored.version.source).toBe('restore');
    expect(restored.restoredFrom).toEqual({ id: v1Id, number: 1 });
    expect(restored.files).toEqual(v1Files);

    const after = await api.getProjectDetail(workspaceId, projectId);
    expect(after.versions.map((version) => version.number)).toEqual([1, 2, 3]);
    expect(after.project.currentVersionId).toBe(restored.version.id);
    expect(after.files).toEqual(v1Files);
    expect(after.diff?.from?.number).toBe(2);
  });

  it('restoring again never reuses or renumbers an existing version', async () => {
    const second = await api.restoreVersion(workspaceId, projectId, v1Id);
    expect(second.version.number).toBe(4);

    const third = await api.restoreVersion(workspaceId, projectId, v2Id);
    expect(third.version.number).toBe(5);
    expect(third.files).toEqual(v2Files);

    const detail = await api.getProjectDetail(workspaceId, projectId);
    expect(detail.versions.map((version) => version.number)).toEqual([1, 2, 3, 4, 5]);
    expect(detail.versions.map((version) => version.id)).toEqual([
      v1Id,
      v2Id,
      `${projectId}__v3`,
      `${projectId}__v4`,
      `${projectId}__v5`,
    ]);

    // The earlier snapshots are still byte-identical, not overwritten by the restore.
    const v1 = await api.getVersionSnapshot(workspaceId, projectId, v1Id);
    const v2 = await api.getVersionSnapshot(workspaceId, projectId, v2Id);
    expect(v1.files).toEqual(v1Files);
    expect(v2.files).toEqual(v2Files);
  });

  it('remix forks into a new project with a clean conversation', async () => {
    const source = await api.getProjectDetail(workspaceId, projectId);
    const forked = await api.remixProject(workspaceId, projectId, {
      versionId: source.project.currentVersionId ?? undefined,
    });

    expect(forked.project.id).not.toBe(projectId);
    expect(forked.versions).toHaveLength(1);
    expect(forked.versions[0]?.number).toBe(1);
    expect(forked.versions[0]?.source).toBe('remix');
    expect(forked.files).toEqual(source.files);
    // The conversation is deliberately empty so the copied context cannot leak.
    expect(forked.messages).toHaveLength(0);

    const rows = await client
      .getDb()
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, forked.project.id));
    expect(rows[0]?.remixOfProjectId).toBe(projectId);
    expect(rows[0]?.workspaceId).toBe(workspaceId);
  });

  it('editing and restoring the remix leaves the source project byte-identical', async () => {
    const projects = await client
      .getDb()
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.workspaceId, workspaceId));
    const forkedId = projects.find((row) => row.id !== projectId)?.id;
    expect(forkedId).toBeTypeOf('string');
    if (!forkedId) throw new Error('the remix project is missing');

    const snapshot = (detail: Awaited<ReturnType<ProjectsApi['getProjectDetail']>>) =>
      JSON.stringify({
        files: detail.files,
        currentVersionId: detail.project.currentVersionId,
        versions: detail.versions.map((version) => ({
          id: version.id,
          number: version.number,
          source: version.source,
          label: version.label,
          summary: version.summary,
        })),
      });

    const before = snapshot(await api.getProjectDetail(workspaceId, projectId));

    const forkedDetail = await api.getProjectDetail(workspaceId, forkedId);
    await api.saveManualVersion(workspaceId, forkedId, {
      files: { ...forkedDetail.files, 'styles.css': 'body { color: rebeccapurple; }' },
      label: 'remix edit',
    });
    await api.restoreVersion(workspaceId, forkedId, forkedDetail.versions[0]?.id ?? '');

    const after = snapshot(await api.getProjectDetail(workspaceId, projectId));
    expect(after).toBe(before);

    // …while the fork did move on in the way it should.
    const forkedAfter = await api.getProjectDetail(workspaceId, forkedId);
    expect(forkedAfter.versions.map((version) => version.number)).toEqual([1, 2, 3]);
    expect(forkedAfter.versions[2]?.source).toBe('restore');
  });
});
