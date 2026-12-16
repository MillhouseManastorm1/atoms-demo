import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@/lib/errors';

/**
 * §T1-D5 / §T1-D6 / §T1-D3 / §T1-D7 — the data layer against a REAL PostgreSQL.
 *
 * The rules this file covers are decided by SQL semantics that a mocked database
 * would not reproduce: the `FOR UPDATE` lock the quota checks ride on, the
 * `count(distinct …)` census, the `ON DELETE CASCADE` that cleans records up with
 * the project, and the fact that `scope` really does keep the two domains apart
 * on disk. So the suite only runs when `TEST_DATABASE_URL` points at a throwaway
 * (migrated) database:
 *
 *   TEST_DATABASE_URL=postgresql://…  npx vitest run
 *
 * Everything it creates lives under one workspace id minted in `beforeAll`, and
 * `afterAll` removes exactly that id (the FK cascade takes the projects and their
 * records with it). No DROP, no TRUNCATE, no unfiltered delete.
 */

const TEST_URL = process.env.TEST_DATABASE_URL?.trim();
if (TEST_URL) process.env.DATABASE_URL = TEST_URL;

const describeDb = TEST_URL ? describe : describe.skip;

type RecordsApi = typeof import('@/lib/db/records');
type ProjectsApi = typeof import('@/lib/db/projects');
type SchemaModule = typeof import('@/lib/db/schema');
type ClientModule = typeof import('@/lib/db/client');

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describeDb('project_records — data layer (Tier 1)', () => {
  const workspaceId = `w_it_rec_${randomUUID()}`;
  let api: RecordsApi;
  let projectsApi: ProjectsApi;
  let schema: SchemaModule;
  let client: ClientModule;
  let projectA = '';
  let projectB = '';
  let projectC = '';

  async function makeProject(label: string): Promise<string> {
    const id = `p_it_${label}_${randomUUID()}`;
    await client
      .getDb()
      .insert(schema.projects)
      .values({ id, workspaceId, title: `IT ${label}`, mode: 'engineer' });
    return id;
  }

  async function countRecords(projectId: string): Promise<number> {
    const rows = await client
      .getDb()
      .select()
      .from(schema.projectRecords)
      .where(eq(schema.projectRecords.projectId, projectId));
    return rows.length;
  }

  beforeAll(async () => {
    api = await import('@/lib/db/records');
    projectsApi = await import('@/lib/db/projects');
    schema = await import('@/lib/db/schema');
    client = await import('@/lib/db/client');

    await client
      .getDb()
      .insert(schema.workspaces)
      .values({ id: workspaceId, tokenHash: randomUUID().replace(/-/g, '') });

    projectA = await makeProject('a');
    projectB = await makeProject('b');
    projectC = await makeProject('c');
  });

  afterAll(async () => {
    if (!client) return;
    await client.getDb().delete(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
    await client.closeDb();
  });

  it('creates a record and lists it back newest-first with the id in the envelope', async () => {
    const first = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'todos',
      data: { title: 'first', done: false },
    });
    await sleep(5);
    const second = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'todos',
      data: { title: 'second', done: false },
    });
    await sleep(5);
    const third = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'todos',
      data: { title: 'third', done: false },
    });

    expect(first.id).toMatch(/^rec_/);
    expect(first.collection).toBe('todos');
    expect(first.data).toEqual({ title: 'first', done: false });
    expect(typeof first.createdAt).toBe('string');
    expect(new Date(first.createdAt).toISOString()).toBe(first.createdAt);

    const listed = await api.listProjectRecords({
      projectId: projectA,
      scope: 'preview',
      collection: 'todos',
      limit: 50,
    });
    expect(listed.map((record) => record.id)).toEqual([third.id, second.id, first.id]);
  });

  it('honours the list limit', async () => {
    for (let i = 0; i < 4; i += 1) {
      await api.createProjectRecord({
        projectId: projectA,
        scope: 'preview',
        collection: 'limited',
        data: { i },
      });
      await sleep(3);
    }
    const two = await api.listProjectRecords({
      projectId: projectA,
      scope: 'preview',
      collection: 'limited',
      limit: 2,
    });
    expect(two).toHaveLength(2);
    // newest first: the last two writes
    expect(two.map((record) => record.data.i)).toEqual([3, 2]);
  });

  it('keeps preview and public strictly apart (§T1-D3)', async () => {
    await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'notes',
      data: { domain: 'preview' },
    });
    await api.createProjectRecord({
      projectId: projectA,
      scope: 'public',
      collection: 'notes',
      data: { domain: 'public' },
    });

    const preview = await api.listProjectRecords({
      projectId: projectA,
      scope: 'preview',
      collection: 'notes',
      limit: 50,
    });
    const published = await api.listProjectRecords({
      projectId: projectA,
      scope: 'public',
      collection: 'notes',
      limit: 50,
    });
    expect(preview.map((record) => record.data.domain)).toEqual(['preview']);
    expect(published.map((record) => record.data.domain)).toEqual(['public']);

    // A record id is only meaningful inside (project, scope, collection): the
    // same id addressed through the other domain is a plain 404 and writes nothing.
    await expect(
      api.updateProjectRecord({
        projectId: projectA,
        scope: 'public',
        collection: 'notes',
        recordId: preview[0]!.id,
        patch: { leaked: true },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      api.deleteProjectRecord({
        projectId: projectA,
        scope: 'public',
        collection: 'notes',
        recordId: preview[0]!.id,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const stillThere = await api.listProjectRecords({
      projectId: projectA,
      scope: 'preview',
      collection: 'notes',
      limit: 50,
    });
    expect(stillThere).toHaveLength(1);
    expect(stillThere[0]!.data).toEqual({ domain: 'preview' });

    const previewOverview = await api.getRecordsOverview({ projectId: projectA, scope: 'preview' });
    const publicOverview = await api.getRecordsOverview({ projectId: projectA, scope: 'public' });
    expect(previewOverview.collections.map((c) => c.collection)).toContain('notes');
    expect(publicOverview.collections.map((c) => c.collection)).toContain('notes');
    expect(publicOverview.collections.find((c) => c.collection === 'notes')?.count).toBe(1);
  });

  it('reports the overview census and the limits it enforces', async () => {
    const overview = await api.getRecordsOverview({ projectId: projectA, scope: 'preview' });
    expect(overview.scope).toBe('preview');
    expect(overview.limits).toEqual({
      records: 500,
      collections: 10,
      dataBytes: 16 * 1024,
      listLimit: 100,
    });
    expect(overview.collectionCount).toBe(overview.collections.length);
    expect(overview.totalRecords).toBe(
      overview.collections.reduce((sum, collection) => sum + collection.count, 0),
    );
    expect(overview.collections.map((c) => c.collection)).toEqual(
      [...overview.collections.map((c) => c.collection)].sort(),
    );
  });

  it('PATCH merges shallowly and bumps updated_at', async () => {
    const created = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'merged',
      data: { a: 1, b: 2, nested: { keep: true } },
    });
    await sleep(5);
    const updated = await api.updateProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'merged',
      recordId: created.id,
      patch: { b: 9, c: 3 },
    });
    expect(updated.data).toEqual({ a: 1, b: 9, nested: { keep: true }, c: 3 });
    expect(updated.createdAt).toBe(created.createdAt);
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(
      new Date(created.updatedAt).getTime(),
    );
  });

  it('404s an update or delete of an unknown record, collection or project', async () => {
    const created = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'guarded',
      data: { a: 1 },
    });

    await expect(
      api.updateProjectRecord({
        projectId: projectA,
        scope: 'preview',
        collection: 'guarded',
        recordId: 'rec_does_not_exist',
        patch: { a: 2 },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    await expect(
      api.updateProjectRecord({
        projectId: projectA,
        scope: 'preview',
        collection: 'other-collection',
        recordId: created.id,
        patch: { a: 2 },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      api.updateProjectRecord({
        projectId: projectB,
        scope: 'preview',
        collection: 'guarded',
        recordId: created.id,
        patch: { a: 2 },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      api.deleteProjectRecord({
        projectId: projectA,
        scope: 'preview',
        collection: 'guarded',
        recordId: 'rec_does_not_exist',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('deletes one record and is then a 404 for the same id', async () => {
    const created = await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'deletable',
      data: { a: 1 },
    });
    const deleted = await api.deleteProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'deletable',
      recordId: created.id,
    });
    expect(deleted).toEqual({ id: created.id, collection: 'deletable' });
    await expect(
      api.deleteProjectRecord({
        projectId: projectA,
        scope: 'preview',
        collection: 'deletable',
        recordId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('empties one collection only, and is idempotent', async () => {
    await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'clearable',
      data: { n: 1 },
    });
    await api.createProjectRecord({
      projectId: projectA,
      scope: 'preview',
      collection: 'clearable',
      data: { n: 2 },
    });
    const survivor = await api.createProjectRecord({
      projectId: projectA,
      scope: 'public',
      collection: 'clearable',
      data: { n: 3 },
    });

    const cleared = await api.clearProjectCollection({
      projectId: projectA,
      scope: 'preview',
      collection: 'clearable',
    });
    expect(cleared).toBe(2);

    expect(
      await api.listProjectRecords({
        projectId: projectA,
        scope: 'preview',
        collection: 'clearable',
        limit: 50,
      }),
    ).toHaveLength(0);
    // The other domain was untouched.
    const publicRows = await api.listProjectRecords({
      projectId: projectA,
      scope: 'public',
      collection: 'clearable',
      limit: 50,
    });
    expect(publicRows.map((record) => record.id)).toEqual([survivor.id]);

    expect(
      await api.clearProjectCollection({
        projectId: projectA,
        scope: 'preview',
        collection: 'clearable',
      }),
    ).toBe(0);
  });

  it('refuses the 501st record of one (project, scope) with 409 (§T1-D5)', async () => {
    const bulk = Array.from({ length: 499 }, (_, i) => ({
      id: `rec_bulk_${randomUUID()}_${i}`,
      projectId: projectB,
      scope: 'preview' as const,
      collection: 'bulk',
      dataJson: { i },
    }));
    await client.getDb().insert(schema.projectRecords).values(bulk);

    const fiveHundredth = await api.createProjectRecord({
      projectId: projectB,
      scope: 'preview',
      collection: 'bulk',
      data: { i: 499 },
    });
    expect(fiveHundredth.id).toMatch(/^rec_/);

    let thrown: unknown;
    try {
      await api.createProjectRecord({
        projectId: projectB,
        scope: 'preview',
        collection: 'bulk',
        data: { i: 500 },
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('CONFLICT');
    expect((thrown as AppError).status).toBe(409);
    expect(await countRecords(projectB)).toBe(500);

    // The other domain of the same project is a separate quota, and still empty.
    const publicRecord = await api.createProjectRecord({
      projectId: projectB,
      scope: 'public',
      collection: 'bulk',
      data: { i: 0 },
    });
    expect(publicRecord.collection).toBe('bulk');
  });

  it('refuses an 11th collection with 409 but keeps existing collections writable (§T1-D5)', async () => {
    const seed = Array.from({ length: 10 }, (_, i) => ({
      id: `rec_coll_${randomUUID()}_${i}`,
      projectId: projectC,
      scope: 'preview' as const,
      collection: `c${i}`,
      dataJson: { i },
    }));
    await client.getDb().insert(schema.projectRecords).values(seed);

    const intoExisting = await api.createProjectRecord({
      projectId: projectC,
      scope: 'preview',
      collection: 'c0',
      data: { extra: true },
    });
    expect(intoExisting.collection).toBe('c0');

    let thrown: unknown;
    try {
      await api.createProjectRecord({
        projectId: projectC,
        scope: 'preview',
        collection: 'c10',
        data: { nope: true },
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('CONFLICT');
    expect((thrown as AppError).status).toBe(409);
    expect((thrown as AppError).message).toContain('collections');
    expect(await countRecords(projectC)).toBe(11);
  });

  it('remix copies the code snapshot and zero records, and deleting the project cascades (§T1-D7)', async () => {
    const source = await projectsApi.createProject(workspaceId, {
      title: 'D7 source',
      mode: 'engineer',
    });
    const sourceId = source.project.id;

    await api.createProjectRecord({
      projectId: sourceId,
      scope: 'preview',
      collection: 'todos',
      data: { domain: 'preview' },
    });
    await api.createProjectRecord({
      projectId: sourceId,
      scope: 'public',
      collection: 'todos',
      data: { domain: 'public' },
    });
    expect(await countRecords(sourceId)).toBe(2);

    const clone = await projectsApi.remixProject(workspaceId, sourceId, {});
    expect(clone.project.id).not.toBe(sourceId);
    expect(Object.keys(clone.files).length).toBeGreaterThan(0);
    expect(await countRecords(clone.project.id)).toBe(0);

    // The source project still owns its data; remixing changed nothing there.
    expect(await countRecords(sourceId)).toBe(2);

    await projectsApi.deleteProject(workspaceId, sourceId);
    expect(await countRecords(sourceId)).toBe(0);
  });
});
