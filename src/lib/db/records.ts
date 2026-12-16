import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { AppError } from '@/lib/errors';
import { isPublicSlug } from '@/lib/public/storage';
import { getDb, type Database } from './client';
import { projectRecords, projects, publications } from './schema';

/**
 * Tier 1 §T1-D3 / §T1-D5 / §T1-D6 / §T1-D7 — controlled project data
 * (`project_records`).
 *
 * This module is the ONLY writer of `project_records`. It owns two things that
 * are contract, not preference:
 *
 *  - **the two domains (§T1-D3)**. `scope` is never taken from a request body or
 *    from a URL segment: the two API families pin it themselves
 *    (`WORKSPACE_RECORD_SCOPE` / `PUBLIC_RECORD_SCOPE` below), so a preview
 *    write can never land in the public domain and a public read can never see a
 *    preview row. The database CHECK constraint is the second lock on that door.
 *  - **the hard red lines (§T1-D5)**. Collection shape, the 16 KB serialised
 *    ceiling on one record, 500 records and 10 collections per
 *    `(project_id, scope)`, and `limit <= 100` on a listing. All of them are
 *    enforced here (not only in the route handlers) so a new caller cannot skip
 *    them.
 *
 * Quota checks run inside a transaction that starts with `SELECT … FOR UPDATE`
 * on the project row, so two concurrent creates of the same project queue up
 * instead of both reading "499 records" and both inserting. That is the same
 * serialisation point `appendVersionInTx()` and `publishProject()` use.
 */

/* -------------------------------------------------------------------------- */
/* Contract constants (§T1-D3 / §T1-D5)                                        */
/* -------------------------------------------------------------------------- */

/** §T1-D3: the workbench data API writes this domain and only this domain. */
export const WORKSPACE_RECORD_SCOPE = 'preview' as const;
/** §T1-D3: the public data API writes this domain and only this domain. */
export const PUBLIC_RECORD_SCOPE = 'public' as const;

/** §T1-D5: `collection` must match this exactly (mirrors the PG CHECK). */
export const RECORD_COLLECTION_RE = /^[a-z0-9_-]{1,40}$/;
/** §T1-D5: one serialised `data_json` document, hard ceiling in UTF-8 bytes. */
export const MAX_RECORD_DATA_BYTES = 16 * 1024;
/** §T1-D5: rows per `(project_id, scope)`. */
export const MAX_RECORDS_PER_SCOPE = 500;
/** §T1-D5: distinct collections per `(project_id, scope)`. */
export const MAX_COLLECTIONS_PER_SCOPE = 10;
/** §T1-D5: rows returned by one listing when the caller does not ask. */
export const DEFAULT_LIST_LIMIT = 50;
/** §T1-D5: rows returned by one listing at most. */
export const MAX_LIST_LIMIT = 100;
/** The bridge's own id ceiling (`ID_MAX = 120` in `bridge.ts`). */
export const RECORD_ID_MAX_LENGTH = 120;

/**
 * Transport guard, not part of §T1-D5: a body that is already bigger than this
 * (by `Content-Length`) is rejected before `req.json()` turns it into memory.
 * One record cannot exceed 16 KB, so 64 KB is ~4× the legitimate maximum.
 */
export const MAX_RECORD_BODY_BYTES = 64 * 1024;

/**
 * Keys the sandboxed SDK already refuses (`bridge.ts` `FORBIDDEN_KEYS`). JSON
 * cannot express a prototype chain, but a stored `__proto__`/`constructor` key
 * would later be merged into an object in this process, so the data layer
 * refuses them too instead of trusting the one caller that checks.
 */
export const FORBIDDEN_DATA_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

/* -------------------------------------------------------------------------- */
/* Wire types                                                                  */
/* -------------------------------------------------------------------------- */

export type RecordScope = typeof WORKSPACE_RECORD_SCOPE | typeof PUBLIC_RECORD_SCOPE;

/**
 * One stored record on the wire.
 *
 * The payload keeps the envelope `{ id, data, createdAt, updatedAt }` instead of
 * being flattened into `{ id, ...data }`, because `data` is opaque app data: a
 * generated app is free to use a field called `id`, `createdAt` or `data`, and
 * flattening would silently overwrite either the app's field or its own id.
 * The Runtime Bridge mapping (T1-04) is therefore exactly
 * `{ id: record.id, ...record.data }`.
 */
export type ProjectRecordDto = {
  id: string;
  collection: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CollectionStat = {
  collection: string;
  count: number;
  /** ISO timestamp of the newest record in the collection, or null when empty. */
  latestAt: string | null;
};

/** `GET /api/projects/:id/data` — collection statistics for one domain. */
export type RecordsOverview = {
  scope: RecordScope;
  totalRecords: number;
  collectionCount: number;
  limits: {
    records: number;
    collections: number;
    dataBytes: number;
    listLimit: number;
  };
  collections: CollectionStat[];
};

/** `GET …/data/[collection]` — one page of one collection, newest first. */
export type RecordList = {
  scope: RecordScope;
  collection: string;
  /** The effective limit (already clamped to `MAX_LIST_LIMIT`). */
  limit: number;
  records: ProjectRecordDto[];
};

/* -------------------------------------------------------------------------- */
/* Pure validation (§T1-D5)                                                    */
/* -------------------------------------------------------------------------- */

type RecordRow = typeof projectRecords.$inferSelect;
type LockedProjectRow = { id: string };
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function isRecordCollection(value: unknown): value is string {
  return typeof value === 'string' && RECORD_COLLECTION_RE.test(value);
}

/**
 * §T1-D5 — a malformed collection name is a client error (400), not a miss:
 * `/^[a-z0-9_-]{1,40}$/` is the whole rule and PostgreSQL enforces it natively
 * as well (`project_records_collection_check`).
 */
export function assertRecordCollection(value: unknown): string {
  if (!isRecordCollection(value)) {
    throw new AppError(
      'BAD_REQUEST',
      'collection must match /^[a-z0-9_-]{1,40}$/ (lowercase letters, digits, underscore or dash).',
      400,
      { collection: typeof value === 'string' ? value.slice(0, 60) : null },
    );
  }
  return value;
}

export function isValidRecordId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= RECORD_ID_MAX_LENGTH
  );
}

export function assertRecordId(value: unknown): string {
  if (!isValidRecordId(value)) {
    throw new AppError(
      'BAD_REQUEST',
      `recordId must be 1..${RECORD_ID_MAX_LENGTH} characters.`,
    );
  }
  return value;
}

/** §T1-D5: the ceiling is measured on the serialised document, in UTF-8 bytes. */
export function serializedByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  // JSON.parse yields Object.prototype; reject class instances / Map / Date.
  return proto === Object.prototype || proto === null;
}

/**
 * §T1-D5 — one record payload:
 *   1. a JSON plain object (never an array, scalar, class instance or null);
 *   2. no `__proto__` / `constructor` / `prototype` key (see FORBIDDEN_DATA_KEYS);
 *   3. at most 16 KB once serialised.
 *
 * Returns the payload unchanged so callers can hand the very object they
 * validated to the insert.
 */
export function normaliseRecordData(value: unknown, label = 'data'): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new AppError('BAD_REQUEST', `${label} must be a JSON plain object.`, 400, {
      received: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value,
    });
  }
  for (const key of FORBIDDEN_DATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      throw new AppError(
        'BAD_REQUEST',
        `${label} must not contain the reserved key "${key}".`,
        400,
      );
    }
  }
  const bytes = serializedByteLength(value);
  if (bytes > MAX_RECORD_DATA_BYTES) {
    throw new AppError(
      'BAD_REQUEST',
      `${label} is ${bytes} bytes when serialised; the hard limit is ${MAX_RECORD_DATA_BYTES} bytes (16 KB).`,
      400,
      { bytes, limit: MAX_RECORD_DATA_BYTES },
    );
  }
  return value;
}

/**
 * PATCH semantics for one record: a shallow merge of the stored document with
 * the supplied fields (a field the caller does not send is kept, a field it
 * sends replaces the stored value). `atomsDb.update()` sends the fields it
 * changed, so replacing the whole document here would delete every key the app
 * did not repeat. The merged result is what the 16 KB rule is checked against.
 */
export function mergeRecordData(
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return { ...existing, ...patch };
}

/** §T1-D5 `limit <= 100` (default 50). Absent parameter keeps the default. */
export function parseListLimit(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_LIST_LIMIT;
  if (!/^\d+$/.test(raw)) {
    throw new AppError('BAD_REQUEST', `limit must be a positive integer, got ${JSON.stringify(raw)}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AppError('BAD_REQUEST', 'limit must be a positive integer.');
  }
  return Math.min(value, MAX_LIST_LIMIT);
}

/**
 * Which domain a READ targets. §T1-D3: the workbench `Data` panel shows both the
 * `preview` and the `public` domain, so a workspace read may name either one;
 * `preview` is the default.
 */
export function parseRecordScope(raw: string | null | undefined): RecordScope {
  if (raw === null || raw === undefined || raw === '') return WORKSPACE_RECORD_SCOPE;
  if (raw === WORKSPACE_RECORD_SCOPE || raw === PUBLIC_RECORD_SCOPE) return raw;
  throw new AppError('BAD_REQUEST', 'scope must be "preview" or "public".', 400, {
    scope: raw.slice(0, 20),
  });
}

/**
 * §T1-D3 — which domain a WORKSPACE WRITE targets: always `preview`.
 *
 * A request that explicitly asks to write `public` from the workspace API is
 * refused (400) rather than quietly served from the other domain: the public
 * domain is written by the public page's own API, and a silent switch would make
 * the two domains indistinguishable in the logs.
 */
export function requireWorkspaceWriteScope(raw: string | null | undefined): typeof WORKSPACE_RECORD_SCOPE {
  if (raw === null || raw === undefined || raw === '' || raw === WORKSPACE_RECORD_SCOPE) {
    return WORKSPACE_RECORD_SCOPE;
  }
  throw new AppError(
    'BAD_REQUEST',
    `The workspace data API writes scope='${WORKSPACE_RECORD_SCOPE}' only (§T1-D3); read the public domain with GET ?scope=${PUBLIC_RECORD_SCOPE}.`,
    400,
  );
}

/**
 * Reads `{ "data": { … } }` out of a write request body and applies the §T1-D5
 * rules to the payload. The envelope itself must be an object; anything else —
 * unparsable JSON, an array, a bare scalar — is a 400 before any query runs.
 */
export async function readRecordDataBody(req: Request): Promise<Record<string, unknown>> {
  const declaredLength = req.headers.get('content-length');
  if (declaredLength !== null) {
    const bytes = Number(declaredLength);
    if (Number.isFinite(bytes) && bytes > MAX_RECORD_BODY_BYTES) {
      throw new AppError(
        'BAD_REQUEST',
        `Request body is ${bytes} bytes; the limit for one record write is ${MAX_RECORD_BODY_BYTES}.`,
        400,
      );
    }
  }

  const parsed = (await req.json().catch(() => undefined)) as unknown;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError('BAD_REQUEST', 'Request body must be a JSON object: { "data": { … } }.');
  }
  const envelope = parsed as { data?: unknown };
  return normaliseRecordData(envelope.data);
}

/* -------------------------------------------------------------------------- */
/* Ownership / domain resolution (§T1-D6)                                      */
/* -------------------------------------------------------------------------- */

/**
 * A project id that belongs to another workspace is reported as 404 — the caller
 * never learns that the id exists. Same predicate and same message as
 * `findProjectRow()` in `projects.ts`.
 */
export async function assertProjectInWorkspace(
  workspaceId: string,
  projectId: string,
): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  if (!rows[0]) {
    throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
  }
}

/**
 * `[slug]` → `project_id`, for the public data API (§T1-D6).
 *
 * Only an ACTIVE publication resolves: an unpublished (soft-deleted) publication
 * and a slug that never existed are indistinguishable here, so both answer 404
 * exactly like `getPublicPageSnapshot()` does for `/p/[slug]`. A malformed slug
 * short-circuits without touching PostgreSQL.
 */
export async function resolvePublicProjectId(slug: string): Promise<string> {
  if (!isPublicSlug(slug)) {
    throw new AppError('NOT_FOUND', 'Published app not found.');
  }
  const db = getDb();
  const rows = await db
    .select({ projectId: publications.projectId })
    .from(publications)
    .where(and(eq(publications.slug, slug), eq(publications.isActive, true)))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Published app not found.');
  }
  return row.projectId;
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                       */
/* -------------------------------------------------------------------------- */

function toDto(row: RecordRow): ProjectRecordDto {
  return {
    id: row.id,
    collection: row.collection,
    data: row.dataJson,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/**
 * `GET …/data/[collection]` — newest first.
 *
 * The ordering is spelled out as `created_at DESC NULLS FIRST`, i.e. exactly what
 * the index `project_records_project_scope_collection_created_idx` stores (a bare
 * `DESC` inside an index is `NULLS FIRST` in PostgreSQL; the column is NOT NULL
 * so both orderings return the same rows). drizzle's standalone `desc()` renders
 * no NULLS clause at all, so the fragment is written out to keep the planner on
 * the index scan instead of adding a Sort node.
 */
export async function listProjectRecords(params: {
  projectId: string;
  scope: RecordScope;
  collection: string;
  limit: number;
}): Promise<ProjectRecordDto[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(projectRecords)
    .where(
      and(
        eq(projectRecords.projectId, params.projectId),
        eq(projectRecords.scope, params.scope),
        eq(projectRecords.collection, params.collection),
      ),
    )
    .orderBy(sql`${projectRecords.createdAt} desc nulls first`)
    .limit(params.limit);
  return rows.map(toDto);
}

/** `GET /api/projects/:id/data` — per-collection statistics for one domain. */
export async function getRecordsOverview(params: {
  projectId: string;
  scope: RecordScope;
}): Promise<RecordsOverview> {
  const db = getDb();
  const rows = await db
    .select({
      collection: projectRecords.collection,
      count: sql<number>`count(*)::int`,
      latestAt: sql<Date | string | null>`max(${projectRecords.createdAt})`,
    })
    .from(projectRecords)
    .where(
      and(
        eq(projectRecords.projectId, params.projectId),
        eq(projectRecords.scope, params.scope),
      ),
    )
    .groupBy(projectRecords.collection)
    .orderBy(asc(projectRecords.collection));

  return {
    scope: params.scope,
    totalRecords: rows.reduce((sum, row) => sum + Number(row.count), 0),
    collectionCount: rows.length,
    limits: {
      records: MAX_RECORDS_PER_SCOPE,
      collections: MAX_COLLECTIONS_PER_SCOPE,
      dataBytes: MAX_RECORD_DATA_BYTES,
      listLimit: MAX_LIST_LIMIT,
    },
    collections: rows.map((row) => ({
      collection: row.collection,
      count: Number(row.count),
      latestAt: row.latestAt === null || row.latestAt === undefined ? null : iso(row.latestAt),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Serialisation point for every write to one project (§T1-D5 quotas).
 *
 * With `workspaceId` the lock doubles as the ownership check (a foreign project
 * is a 404); without it the caller has already resolved the project from an
 * active publication slug (§T1-D6) and the lock only serialises writers.
 */
async function lockProjectRow(
  tx: Transaction,
  projectId: string,
  workspaceId?: string,
): Promise<void> {
  const rows = (await (workspaceId
    ? tx.execute(
        sql`SELECT id FROM projects WHERE id = ${projectId} AND workspace_id = ${workspaceId} FOR UPDATE`,
      )
    : tx.execute(sql`SELECT id FROM projects WHERE id = ${projectId} FOR UPDATE`))) as unknown as LockedProjectRow[];
  if (!rows[0]) {
    throw new AppError(
      'NOT_FOUND',
      workspaceId ? 'Project not found in this workspace.' : 'Published app not found.',
    );
  }
}

/**
 * `POST …/data/[collection]` (§T1-D5 + §T1-D6).
 *
 * Inside one transaction:
 *   1. lock the project row — concurrent creates queue here, so the two counts
 *      below cannot both be computed against the same under-quota snapshot;
 *   2. 500-record ceiling for `(project_id, scope)` → `409 CONFLICT`;
 *   3. 10-collection ceiling, checked only when the collection is NEW (writing a
 *      501st row into an existing collection is item 2's business) → `409`;
 *   4. insert and return the stored row, id included.
 */
export async function createProjectRecord(params: {
  projectId: string;
  scope: RecordScope;
  collection: string;
  data: Record<string, unknown>;
  workspaceId?: string;
}): Promise<ProjectRecordDto> {
  const db = getDb();

  return db.transaction(async (tx) => {
    await lockProjectRow(tx, params.projectId, params.workspaceId);

    const totals = await tx
      .select({
        total: sql<number>`count(*)::int`,
        collections: sql<number>`count(distinct ${projectRecords.collection})::int`,
      })
      .from(projectRecords)
      .where(
        and(
          eq(projectRecords.projectId, params.projectId),
          eq(projectRecords.scope, params.scope),
        ),
      );
    const total = Number(totals[0]?.total ?? 0);
    const collectionCount = Number(totals[0]?.collections ?? 0);

    if (total >= MAX_RECORDS_PER_SCOPE) {
      throw new AppError(
        'CONFLICT',
        `This ${params.scope} data store already holds ${total} records (limit ${MAX_RECORDS_PER_SCOPE}). Delete some before adding more.`,
        409,
        { scope: params.scope, records: total, limit: MAX_RECORDS_PER_SCOPE },
      );
    }

    if (collectionCount >= MAX_COLLECTIONS_PER_SCOPE) {
      const existing = await tx
        .select({ id: projectRecords.id })
        .from(projectRecords)
        .where(
          and(
            eq(projectRecords.projectId, params.projectId),
            eq(projectRecords.scope, params.scope),
            eq(projectRecords.collection, params.collection),
          ),
        )
        .limit(1);
      if (!existing[0]) {
        throw new AppError(
          'CONFLICT',
          `This ${params.scope} data store already holds ${collectionCount} collections (limit ${MAX_COLLECTIONS_PER_SCOPE}). Delete one before creating another.`,
          409,
          { scope: params.scope, collections: collectionCount, limit: MAX_COLLECTIONS_PER_SCOPE },
        );
      }
    }

    const [row] = await tx
      .insert(projectRecords)
      .values({
        id: `rec_${randomUUID()}`,
        projectId: params.projectId,
        scope: params.scope,
        collection: params.collection,
        dataJson: params.data,
      })
      .returning();
    if (!row) {
      throw new AppError('INTERNAL', 'Record row was not returned by the insert.');
    }
    return toDto(row);
  });
}

/**
 * `PATCH …/data/[collection]/[recordId]` (§T1-D5 + §T1-D6).
 *
 * The lookup is the full `(id, project_id, scope, collection)` tuple, so a record
 * id from another project, another domain or another collection is a plain 404 —
 * a record id is only meaningful inside the four-way key. The written payload is
 * the shallow merge of the stored document with the patch, and the 16 KB ceiling
 * is re-checked on the merged result (§T1-D5).
 */
export async function updateProjectRecord(params: {
  projectId: string;
  scope: RecordScope;
  collection: string;
  recordId: string;
  patch: Record<string, unknown>;
  workspaceId?: string;
}): Promise<ProjectRecordDto> {
  const db = getDb();

  return db.transaction(async (tx) => {
    await lockProjectRow(tx, params.projectId, params.workspaceId);

    const existingRows = await tx
      .select()
      .from(projectRecords)
      .where(
        and(
          eq(projectRecords.id, params.recordId),
          eq(projectRecords.projectId, params.projectId),
          eq(projectRecords.scope, params.scope),
          eq(projectRecords.collection, params.collection),
        ),
      )
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Record not found in this collection.');
    }

    const merged = normaliseRecordData(
      mergeRecordData(existing.dataJson ?? {}, params.patch),
      'merged data',
    );

    const [row] = await tx
      .update(projectRecords)
      .set({ dataJson: merged, updatedAt: new Date() })
      .where(
        and(
          eq(projectRecords.id, params.recordId),
          eq(projectRecords.projectId, params.projectId),
          eq(projectRecords.scope, params.scope),
          eq(projectRecords.collection, params.collection),
        ),
      )
      .returning();
    if (!row) {
      throw new AppError('INTERNAL', 'Record row vanished while being updated.');
    }
    return toDto(row);
  });
}

/** `DELETE …/data/[collection]/[recordId]` — one statement, full-key predicate. */
export async function deleteProjectRecord(params: {
  projectId: string;
  scope: RecordScope;
  collection: string;
  recordId: string;
}): Promise<{ id: string; collection: string }> {
  const db = getDb();
  const deleted = await db
    .delete(projectRecords)
    .where(
      and(
        eq(projectRecords.id, params.recordId),
        eq(projectRecords.projectId, params.projectId),
        eq(projectRecords.scope, params.scope),
        eq(projectRecords.collection, params.collection),
      ),
    )
    .returning({ id: projectRecords.id, collection: projectRecords.collection });
  const row = deleted[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Record not found in this collection.');
  }
  return row;
}

/**
 * `DELETE /api/projects/:id/data/[collection]` — empty one collection.
 *
 * The workbench `Data` panel needs a one-call "clear the test data" action
 * (§T1-D3 / §T1-D5 T1-05). It is idempotent: clearing an empty or unknown
 * collection deletes 0 rows and still answers 200. The predicate is
 * `(project_id, scope, collection)`, i.e. it can never reach another project or
 * the other domain.
 */
export async function clearProjectCollection(params: {
  projectId: string;
  scope: RecordScope;
  collection: string;
}): Promise<number> {
  const db = getDb();
  const deleted = await db
    .delete(projectRecords)
    .where(
      and(
        eq(projectRecords.projectId, params.projectId),
        eq(projectRecords.scope, params.scope),
        eq(projectRecords.collection, params.collection),
      ),
    )
    .returning({ id: projectRecords.id });
  return deleted.length;
}
