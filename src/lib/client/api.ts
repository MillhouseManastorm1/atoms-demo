import type {
  ApiErrorBody,
  BootstrapResponse,
  ProjectDetail,
  ProjectSummary,
  PublishResponse,
  SaveFilesResponse,
} from '@/lib/types';

/** Typed client for the M1 REST surface (§3.2). Always same-origin + cookies. */

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    cache: 'no-store',
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const body = payload as ApiErrorBody | null;
    throw new ApiClientError(
      response.status,
      body?.error?.code ?? 'INTERNAL',
      body?.error?.message ?? `Request failed with status ${response.status}`,
      body?.error?.requestId,
    );
  }

  return payload as T;
}

export function bootstrapWorkspace(): Promise<BootstrapResponse> {
  return request<BootstrapResponse>('/api/bootstrap', { method: 'POST' });
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const body = await request<{ projects: ProjectSummary[] }>('/api/projects');
  return body.projects;
}

export function getProject(id: string): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`);
}

export function createProject(input: { title: string; mode?: 'engineer' | 'team' }): Promise<ProjectDetail> {
  return request<ProjectDetail>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteProject(id: string): Promise<{ deleted: string }> {
  return request<{ deleted: string }>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/**
 * Change a project's execution mode (QA P0#3). Returns the refreshed detail, so the
 * caller replaces `detail` with the server's answer instead of patching local state.
 */
export function updateProjectMode(
  id: string,
  mode: 'engineer' | 'team',
): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ mode }),
  });
}

export function saveProjectFiles(
  id: string,
  files: Record<string, string>,
  label?: string,
): Promise<SaveFilesResponse> {
  return request<SaveFilesResponse>(`/api/projects/${encodeURIComponent(id)}/files`, {
    method: 'POST',
    body: JSON.stringify({ files, label }),
  });
}

export type RestoreResponse = SaveFilesResponse & {
  restoredFrom: { id: string; number: number };
};

/** M3: append-only restore (copies the snapshot into `Version N+1 (restore)`). */
export function restoreVersion(id: string, versionId: string): Promise<RestoreResponse> {
  return request<RestoreResponse>(
    `/api/projects/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST' },
  );
}

/** M3: fork a snapshot into an independent project with a clean conversation. */
export function remixProject(
  id: string,
  input: { versionId?: string; title?: string } = {},
): Promise<ProjectDetail> {
  return request<ProjectDetail>(`/api/projects/${encodeURIComponent(id)}/remix`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * S15-05/S15-07: publish, or move the live pointer to another version.
 *
 * Omitting `versionId` publishes the project's current version; passing one moves
 * the public link to exactly that version. Re-publishing an unpublished project
 * reuses its slug, so `Update` and "publish again" are the same call.
 */
export function publishProject(id: string, versionId?: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/projects/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
    body: JSON.stringify(versionId === undefined ? {} : { versionId }),
  });
}

/** S15-05/S15-07: soft unpublish — the slug survives, `/p/[slug]` starts 404ing. */
export function unpublishProject(id: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/projects/${encodeURIComponent(id)}/publish`, {
    method: 'DELETE',
  });
}

/* -------------------------------------------------------------------------- */
/* Tier 1 — project data (workbench `Data` panel, §T1-D3 / §T1-D5 / §T1-D6)   */
/* -------------------------------------------------------------------------- */

/**
 * The two data domains of §T1-D3.
 *
 * `preview` is what the author's own sandbox writes through the Runtime Bridge;
 * `public` is what anonymous visitors of the published `/p/[slug]` write. The
 * panel shows both, but every predicate is scoped, so neither domain can ever
 * surface the other's rows.
 */
export type DataScope = 'preview' | 'public';

/**
 * One stored record exactly as `records.ts` serialises it: the payload stays in
 * its own `data` envelope instead of being flattened into `{ id, ...data }`,
 * because generated apps may legitimately use `id` / `createdAt` / `data` as
 * their own field names (see `docs/evidence/tier1-02-README.md` §Wire shape).
 */
export type ProjectRecordDto = {
  id: string;
  collection: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

/** One row of the per-collection census (`GET /api/projects/:id/data`). */
export type CollectionStat = {
  collection: string;
  count: number;
  latestAt: string | null;
};

/** `GET /api/projects/:id/data?scope=` — census + the §T1-D5 ceilings to render. */
export type RecordsOverview = {
  scope: DataScope;
  totalRecords: number;
  collectionCount: number;
  limits: { records: number; collections: number; dataBytes: number; listLimit: number };
  collections: CollectionStat[];
};

/** `GET /api/projects/:id/data/:collection?scope=&limit=` — one page, newest first. */
export type RecordList = {
  scope: DataScope;
  collection: string;
  /** The effective limit — the server clamps it to §T1-D5's `MAX_LIST_LIMIT = 100`. */
  limit: number;
  records: ProjectRecordDto[];
};

/**
 * §T1-D6: every read and write below goes through the workspace data API, which
 * resolves the caller's workspace from the HttpOnly cookie (`requireWorkspaceId`)
 * and answers 404 for a project that belongs to another workspace — the panel
 * never builds a data path of its own and never talks to PostgreSQL directly.
 */

/** Census of one domain (§T1-D5 limits included, so the UI never hardcodes them). */
export function getDataOverview(id: string, scope: DataScope): Promise<RecordsOverview> {
  const query = new URLSearchParams({ scope });
  return request<RecordsOverview>(
    `/api/projects/${encodeURIComponent(id)}/data?${query.toString()}`,
  );
}

/**
 * One collection, newest first. `limit` is optional and the server clamps it to
 * 100 (default 50, §T1-D5); the effective value comes back in the body.
 */
export function listDataRecords(
  id: string,
  collection: string,
  options: { scope: DataScope; limit?: number } = { scope: 'preview' },
): Promise<RecordList> {
  const query = new URLSearchParams({ scope: options.scope });
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  return request<RecordList>(
    `/api/projects/${encodeURIComponent(id)}/data/${encodeURIComponent(collection)}?${query.toString()}`,
  );
}

/**
 * Delete one record (§T1-D6, workspace side).
 *
 * No `scope` is sent on purpose: §T1-D3 pins every workspace WRITE to
 * `preview` inside `requireWorkspaceWriteScope()`, and naming `public` there is
 * a 400. The panel therefore only offers this on the `preview` domain.
 */
export function deleteDataRecord(
  id: string,
  collection: string,
  recordId: string,
): Promise<{ scope: DataScope; deleted: { id: string; collection: string } }> {
  return request<{ scope: DataScope; deleted: { id: string; collection: string } }>(
    `/api/projects/${encodeURIComponent(id)}/data/${encodeURIComponent(collection)}/${encodeURIComponent(recordId)}`,
    { method: 'DELETE' },
  );
}

/**
 * Empty one collection in one call (§T1-D3 "清理测试记录").
 *
 * Idempotent — an empty or unknown collection answers `{ deleted: 0 }` — and
 * pinned to `preview` for the same reason as `deleteDataRecord()`.
 */
export function clearDataCollection(
  id: string,
  collection: string,
): Promise<{ scope: DataScope; collection: string; deleted: number }> {
  return request<{ scope: DataScope; collection: string; deleted: number }>(
    `/api/projects/${encodeURIComponent(id)}/data/${encodeURIComponent(collection)}`,
    { method: 'DELETE' },
  );
}
